/**
 * Activity feed (Settings › Activity & audit): what happened in the modules, newest first.
 *
 * FR/EN labels for modules, classes and severities; a summary as readable lines (never raw
 * JSON); filters with plain names; load errors with retry; one page at a time with the
 * pagination stating its position.
 */
import { Save } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import type { SmartFilterDef } from "@/components/filters/SmartFilterBar";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { Timeline } from "@/components/timeline";
import type { TimelineEntry, TimelineTone } from "@/components/timeline";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { ListAccessNote } from "@/components/ui/list-access-note";
import { PanelHeader } from "@/components/ui/panel-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { mfCard } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { describeAppError } from "@/lib/app-error";
import { formatOrgNodeLabel } from "@/lib/display";
import { useCanReadList } from "@/lib/list-access";
import { cn } from "@/lib/utils";
import {
  type ActivityEventSummary,
  type ActivityFilter,
  type SavedActivityFilter,
  getEventChain,
  listActivityEvents,
  listSavedActivityFilters,
  saveActivityFilter,
} from "@/services/activity-service";
import { listOrgTree } from "@/services/org-node-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

import {
  ACTIVITY_CLASS_OPTIONS,
  ACTIVITY_MODULE_OPTIONS,
  ACTIVITY_SEVERITY_OPTIONS,
  eventClassLabel,
  eventLabel,
  humanizeCode,
  moduleLabel,
  payloadLines,
  severityLabel,
  severityTone,
} from "./activity-labels";

const PAGE_SIZE = 40;
const ANY = "__any__";

const TONE_TO_TIMELINE: Record<string, TimelineTone> = {
  danger: "danger",
  warning: "warning",
  attention: "warning",
  info: "info",
  success: "success",
};

interface ActivityFeedPanelProps {
  className?: string;
}

export function ActivityFeedPanel({ className }: ActivityFeedPanelProps) {
  const { t } = useTranslation("activity");
  const { t: tShell } = useTranslation("shell");
  const { can, isLoading: permissionsLoading } = usePermissions();
  const { formatDateTime } = useFormatters();

  const [items, setItems] = useState<ActivityEventSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [expanded, setExpanded] = useState<Record<number, ActivityChainLine[]>>({});
  const [chainLoading, setChainLoading] = useState<Record<number, boolean>>({});
  const [savedViews, setSavedViews] = useState<SavedActivityFilter[]>([]);
  const [saveViewName, setSaveViewName] = useState("");
  const [selectedSavedViewId, setSelectedSavedViewId] = useState("");

  const [eventClass, setEventClass] = useState<string>("");
  const [sourceModule, setSourceModule] = useState<string>("");
  const [severity, setSeverity] = useState<string>("");
  const [entityScopeId, setEntityScopeId] = useState<string>("");
  // Organisation units to filter on, picked from the organisation tree (the filter matches one unit).
  // Without the organisation view right the tree is not requested and the field says why.
  const canReadOrg = useCanReadList("orgNodes");
  const [orgNodes, setOrgNodes] = useState<{ id: string; label: string }[]>([]);
  const [orgNodesError, setOrgNodesError] = useState<unknown>(null);
  const [orgNodesReload, setOrgNodesReload] = useState(0);

  useEffect(() => {
    if (!canReadOrg) return;
    let cancelled = false;
    setOrgNodesError(null);
    listOrgTree()
      .then((rows) => {
        if (cancelled) return;
        setOrgNodes(
          rows.map((r) => ({
            id: String(r.node.id),
            label: `${"  ".repeat(Math.max(0, r.node.depth))}${formatOrgNodeLabel(r.node.code, r.node.name)}`,
          })),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) setOrgNodesError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [canReadOrg, orgNodesReload]);
  const [correlationId, setCorrelationId] = useState<string>("");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  // A filter change applies at once (back to the first page); the pager moves the offset.
  const [offset, setOffset] = useState(0);

  const currentFilter = useMemo<ActivityFilter>(() => {
    const out: ActivityFilter = { limit: PAGE_SIZE, offset: 0 };
    if (eventClass) out.event_class = eventClass;
    if (sourceModule) out.source_module = sourceModule;
    if (severity) out.severity = severity;
    if (correlationId.trim()) out.correlation_id = correlationId.trim();
    if (dateFrom) out.date_from = `${dateFrom}T00:00:00Z`;
    if (dateTo) out.date_to = `${dateTo}T23:59:59Z`;
    if (entityScopeId.trim()) {
      const parsed = Number(entityScopeId);
      if (!Number.isNaN(parsed)) out.entity_scope_id = parsed;
    }
    return out;
  }, [correlationId, dateFrom, dateTo, entityScopeId, eventClass, severity, sourceModule]);
  const appliedFilter = useMemo<ActivityFilter>(
    () => ({ ...currentFilter, offset }),
    [currentFilter, offset],
  );

  const loadSavedViews = useCallback(async () => {
    try {
      setSavedViews(await listSavedActivityFilters());
    } catch {
      // Saved views are a convenience; the feed itself still loads (the IPC toast reports it).
    }
  }, []);

  // Only the latest request may touch the screen: a slower, older reply must not overwrite it.
  const loadSeq = useRef(0);
  const loadData = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await listActivityEvents(appliedFilter);
      if (seq === loadSeq.current) setItems(rows);
    } catch (err) {
      if (seq === loadSeq.current) setLoadError(err);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [appliedFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    void loadSavedViews();
  }, [loadSavedViews]);

  useEffect(() => {
    if (!autoRefresh) return;
    const handle = window.setInterval(() => {
      void loadData();
    }, 30_000);
    return () => window.clearInterval(handle);
  }, [autoRefresh, loadData]);

  const handleExpand = useCallback(
    async (row: ActivityEventSummary) => {
      if (expanded[row.id]) {
        setExpanded((prev) => {
          const next = { ...prev };
          delete next[row.id];
          return next;
        });
        return;
      }
      setChainLoading((prev) => ({ ...prev, [row.id]: true }));
      try {
        const chain = await getEventChain(row.id, "activity_events");
        setExpanded((prev) => ({
          ...prev,
          [row.id]: chain.events.map((e) => ({
            key: `${e.table}-${e.event_id}`,
            at: e.happened_at,
            module: e.source_module,
            code: e.event_code ?? e.action_code ?? null,
            link: e.link_type,
          })),
        }));
      } catch (err) {
        pushAppToast({
          title: t("feed.chainFailed"),
          description: describeAppError(err).title,
          variant: "destructive",
        });
      } finally {
        setChainLoading((prev) => ({ ...prev, [row.id]: false }));
      }
    },
    [expanded, t],
  );

  const timelineEntries = useMemo((): TimelineEntry[] => {
    return items.map((row) => {
      const lines = payloadLines(row.summary_json);
      return {
        id: String(row.id),
        title: (
          <span>
            {moduleLabel(t, row.source_module)}
            <span className="text-text-muted"> — {eventLabel(t, row.event_code)}</span>
          </span>
        ),
        timestamp: row.happened_at,
        actor: row.actor_username ?? t("feed.system"),
        badges: [
          {
            label: severityLabel(t, row.severity),
            tone: TONE_TO_TIMELINE[severityTone(row.severity)] ?? "muted",
          },
          { label: eventClassLabel(t, row.event_class), tone: "muted" },
        ],
        description: (
          <>
            {lines.length > 0 ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-f13 gap-y-f3 text-xs">
                {lines.map((l, i) => (
                  <div key={`${l.key}-${i}`} className="contents">
                    <dt className="text-text-muted">{l.key}</dt>
                    <dd className="break-words text-text-secondary">{l.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <span className="text-xs text-text-muted">{t("feed.noSummary")}</span>
            )}
            {row.from_other_device ? (
              <p className="mt-f5 text-xs text-text-muted">
                {tShell("sync.history.fromOtherDevice")}
              </p>
            ) : null}
          </>
        ),
        details: expanded[row.id] ? (
          <ul className="space-y-f5 text-xs">
            {expanded[row.id]?.map((line) => (
              <li key={line.key} className="flex flex-wrap gap-x-f8">
                <span className="text-text-muted">
                  {line.link
                    ? t(`feed.link.${line.link}`, { defaultValue: humanizeCode(line.link) })
                    : t("feed.link.related")}
                </span>
                <span>{moduleLabel(t, line.module)}</span>
                {line.code ? (
                  <span className="text-text-secondary">{eventLabel(t, line.code)}</span>
                ) : null}
                <time className="text-text-muted" dateTime={line.at}>
                  {formatDateTime(line.at)}
                </time>
              </li>
            ))}
          </ul>
        ) : undefined,
        detailsExpanded: Boolean(expanded[row.id]),
        onDetailsToggle: () => void handleExpand(row),
        detailsLabel: chainLoading[row.id] ? t("feed.chainLoading") : t("feed.chain"),
      };
    });
  }, [items, expanded, chainLoading, handleExpand, t, tShell, formatDateTime]);

  /** A filter setter that also goes back to the first page. */
  const firstPage =
    <V,>(set: (value: V) => void) =>
    (value: V) => {
      set(value);
      setOffset(0);
    };

  const resetFilters = () => {
    setEventClass("");
    setSourceModule("");
    setSeverity("");
    setEntityScopeId("");
    setCorrelationId("");
    setDateFrom("");
    setDateTo("");
    setSelectedSavedViewId("");
    setOffset(0);
  };

  const applySavedView = (id: string) => {
    setSelectedSavedViewId(id);
    const selected = savedViews.find((s) => String(s.id) === id);
    if (!selected || typeof selected.filter_json !== "object" || selected.filter_json === null) {
      return;
    }
    const raw = selected.filter_json as Record<string, unknown>;
    const text = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
    setEventClass(text("event_class"));
    setSourceModule(text("source_module"));
    setSeverity(text("severity"));
    setCorrelationId(text("correlation_id"));
    setEntityScopeId(
      typeof raw["entity_scope_id"] === "number" ? String(raw["entity_scope_id"]) : "",
    );
    setDateFrom(text("date_from").slice(0, 10));
    setDateTo(text("date_to").slice(0, 10));
    setOffset(0);
  };

  const saveView = async () => {
    try {
      await saveActivityFilter({
        view_name: saveViewName.trim(),
        filter_json: currentFilter,
        is_default: false,
      });
      setSaveViewName("");
      await loadSavedViews();
      pushAppToast({ title: t("feed.viewSaved"), variant: "success" });
    } catch {
      // The IPC toast reports the failure.
    }
  };

  const pageStart = offset + 1;
  const pageEnd = offset + items.length;
  const panelClass = cn(mfCard.panel, className);

  if (permissionsLoading) {
    return (
      <div className={panelClass}>
        <LoadingState />
      </div>
    );
  }

  if (!can(P.LOG_VIEW)) {
    return (
      <div className={cn(panelClass, "space-y-f13")}>
        <PanelHeader title={t("tabs.activity")} />
        <p className="text-sm text-text-muted">{t("feed.noPermission")}</p>
      </div>
    );
  }

  /** The options of a filter; a value a saved view set outside the list stays selectable. */
  const optionsOf = (
    codes: readonly string[],
    current: string,
    labelOf: (code: string) => string,
  ) =>
    (current && !codes.includes(current) ? [...codes, current] : [...codes]).map((c) => ({
      value: c,
      label: labelOf(c),
    }));

  const filterDefs: SmartFilterDef[] = [
    {
      id: "module",
      kind: "select",
      label: t("filters.module"),
      options: optionsOf(ACTIVITY_MODULE_OPTIONS, sourceModule, (c) => moduleLabel(t, c)),
      value: sourceModule || null,
      onChange: (v) => firstPage(setSourceModule)(v ?? ""),
    },
    {
      id: "severity",
      kind: "select",
      label: t("filters.severity"),
      options: optionsOf(ACTIVITY_SEVERITY_OPTIONS, severity, (c) => severityLabel(t, c)),
      value: severity || null,
      onChange: (v) => firstPage(setSeverity)(v ?? ""),
    },
    {
      id: "class",
      kind: "select",
      label: t("filters.eventClass"),
      options: optionsOf(ACTIVITY_CLASS_OPTIONS, eventClass, (c) => eventClassLabel(t, c)),
      value: eventClass || null,
      onChange: (v) => firstPage(setEventClass)(v ?? ""),
    },
  ];
  if (canReadOrg || entityScopeId) {
    filterDefs.push({
      id: "org-unit",
      kind: "select",
      label: t("filters.orgUnit"),
      options: optionsOf(
        orgNodes.map((n) => n.id),
        entityScopeId,
        (id) => orgNodes.find((n) => n.id === id)?.label ?? t("filters.orgUnitUnlisted"),
      ),
      value: entityScopeId || null,
      onChange: (v) => firstPage(setEntityScopeId)(v ?? ""),
    });
  }

  return (
    <div className={cn(panelClass, "space-y-f13")}>
      <PanelHeader
        title={t("tabs.activity")}
        actions={
          <>
            <div className="flex h-f34 items-center gap-f8 text-xs">
              <Checkbox
                id="activity-auto-refresh"
                checked={autoRefresh}
                onCheckedChange={(v) => setAutoRefresh(Boolean(v))}
              />
              <label htmlFor="activity-auto-refresh" className="cursor-pointer">
                {t("feed.autoRefresh")}
              </label>
            </div>
            <RefreshButton onRefresh={() => void loadData()} loading={loading} />
          </>
        }
      />

      <SmartFilterBar
        className="border-0 px-0 py-0"
        searchPlaceholder={t("filters.correlation")}
        searchValue={correlationId}
        onSearchChange={firstPage(setCorrelationId)}
        filters={filterDefs}
        onReset={resetFilters}
        extraActiveCount={(dateFrom ? 1 : 0) + (dateTo ? 1 : 0)}
      />
      <div className="flex flex-wrap items-center gap-x-f21 gap-y-f8 text-xs text-text-muted">
        <div className="flex items-center gap-f8">
          <label htmlFor="activity-filter-date-from">{t("filters.dateFrom")}</label>
          <DateField
            id="activity-filter-date-from"
            className="w-36"
            value={dateFrom}
            onChange={firstPage(setDateFrom)}
          />
        </div>
        <div className="flex items-center gap-f8">
          <label htmlFor="activity-filter-date-to">{t("filters.dateTo")}</label>
          <DateField
            id="activity-filter-date-to"
            className="w-36"
            value={dateTo}
            onChange={firstPage(setDateTo)}
          />
        </div>
      </div>
      {!canReadOrg ? <ListAccessNote list="orgNodes" /> : null}
      {orgNodesError != null ? (
        <ErrorState
          className="py-f8"
          error={orgNodesError}
          onRetry={() => setOrgNodesReload((n) => n + 1)}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-f8">
        <Select
          value={selectedSavedViewId || ANY}
          onValueChange={(v) => applySavedView(v === ANY ? "" : v)}
        >
          <SelectTrigger
            id="activity-saved-views"
            className="w-48"
            aria-label={t("feed.savedViews")}
            title={t("feed.savedViews")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{t("feed.noSavedView")}</SelectItem>
            {savedViews.map((view) => (
              <SelectItem key={view.id} value={String(view.id)}>
                {view.is_default ? t("feed.defaultView", { name: view.view_name }) : view.view_name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          id="activity-save-view-name"
          className="w-44"
          aria-label={t("feed.saveViewName")}
          placeholder={t("feed.saveViewName")}
          value={saveViewName}
          onChange={(e) => setSaveViewName(e.target.value)}
        />
        <Button variant="outline" disabled={!saveViewName.trim()} onClick={() => void saveView()}>
          <Save aria-hidden />
          {t("feed.saveView")}
        </Button>
      </div>

      <Timeline
        items={timelineEntries}
        loading={loading}
        error={loadError}
        onRetry={() => void loadData()}
        groupBy="day"
        aria-label={t("tabs.activity")}
        empty={
          <div className="rounded-tile border border-surface-border p-f13 text-center text-sm text-text-muted">
            {t("feed.empty")}
          </div>
        }
      />

      <div className="flex flex-wrap items-center justify-end gap-f8">
        {items.length > 0 ? (
          <span className="text-xs text-text-muted" role="status">
            {t("pager.range", { from: pageStart, to: pageEnd })}
          </span>
        ) : null}
        <Button
          variant="outline"
          disabled={offset === 0 || loading}
          onClick={() => setOffset((current) => Math.max(0, current - PAGE_SIZE))}
        >
          {t("pager.previous")}
        </Button>
        <Button
          variant="outline"
          disabled={items.length < PAGE_SIZE || loading}
          onClick={() => setOffset((current) => current + PAGE_SIZE)}
        >
          {t("pager.next")}
        </Button>
      </div>
    </div>
  );
}

interface ActivityChainLine {
  key: string;
  at: string;
  module: string | null;
  code: string | null;
  link: string | null;
}
