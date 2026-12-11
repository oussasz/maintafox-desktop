/**
 * Audit log (Settings › Activity & audit): the immutable trail of security and compliance
 * actions. FR/EN labels, plain filter names, details as readable lines (hashes under
 * "technical details"), load errors with retry, paging that actually reloads, export through
 * the Save dialog. Search by OT / equipment / permit number (resolved by the backend), actions
 * and people chosen by name from lists read from the trail, the object shown by its code and
 * title, and the fields an event changed as "Champ : ancienne valeur → nouvelle valeur".
 */
import type { TFunction } from "i18next";
import { Download, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AuditChainCheck } from "@/components/activity/AuditChainCheck";
import { AuditChangeList } from "@/components/activity/AuditChangeList";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import type { SmartFilterDef } from "@/components/filters/SmartFilterBar";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { PanelHeader } from "@/components/ui/panel-header";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { mfCard } from "@/design-system/tokens";
import { saveBlobWithDialog } from "@/export/download";
import { isExportCancelled } from "@/export/types";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  type AuditEventDetail,
  type AuditEventSummary,
  type AuditFilter,
  type AuditFilterOptions,
  exportAuditLog,
  getAuditEvent,
  listAuditEvents,
  listAuditFilterOptions,
} from "@/services/activity-service";
import { getSessionInfo } from "@/services/auth-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

import {
  AUDIT_RESULT_OPTIONS,
  AUDIT_RETENTION_OPTIONS,
  authContextLabel,
  eventLabel,
  hasEventLabel,
  payloadChanges,
  payloadChangesUnavailable,
  payloadLines,
  resultLabel,
  resultTone,
  retentionLabel,
  targetTypeLabel,
} from "./activity-labels";

const PAGE_SIZE = 40;
/** Object kinds the backend resolves to a readable code (`commands::audit_log` TARGET_LABEL_SQL). */
const RESOLVED_TARGETS = new Set(["work_order", "equipment", "work_permit", "user_account"]);

/** The object of an event as it reads: "OT-2026-0042 — Fuite pompe", else its kind. */
function objectText(t: TFunction<"activity">, row: AuditEventSummary): string {
  if (row.target_label) return row.target_label;
  if (!row.target_type) return "—";
  const kind = targetTypeLabel(t, row.target_type);
  return RESOLVED_TARGETS.has(row.target_type) && row.target_id && !row.from_other_device
    ? t("audit.detail.objectUnknown", { type: kind })
    : kind;
}

interface AuditLogViewerProps {
  className?: string;
}

export function AuditLogViewer({ className }: AuditLogViewerProps) {
  const { t } = useTranslation("activity");
  const { t: tShell } = useTranslation("shell");
  const { can } = usePermissions();
  const { formatDateTime } = useFormatters();

  const [items, setItems] = useState<AuditEventSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [detailsMap, setDetailsMap] = useState<Record<number, AuditEventDetail>>({});
  const [detailErrors, setDetailErrors] = useState<Record<number, unknown>>({});
  const [detailLoadingMap, setDetailLoadingMap] = useState<Record<number, boolean>>({});
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);

  const [action, setAction] = useState("");
  const [objectSearch, setObjectSearch] = useState("");
  const [options, setOptions] = useState<AuditFilterOptions | null>(null);
  const [optionsError, setOptionsError] = useState<unknown>(null);
  const [result, setResult] = useState("");
  const [actorId, setActorId] = useState("");
  const [retentionClass, setRetentionClass] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [mySecurityOnly, setMySecurityOnly] = useState(false);
  // A filter change applies at once (back to the first page); the pager moves the offset.
  const [offset, setOffset] = useState(0);

  const [exportReason, setExportReason] = useState("");
  const [exporting, setExporting] = useState(false);

  const draftFilter = useMemo<AuditFilter>(() => {
    const out: AuditFilter = { limit: PAGE_SIZE, offset: 0 };
    if (action) out.action = action;
    if (objectSearch.trim()) out.object_search = objectSearch.trim();
    if (result) out.result = result;
    if (retentionClass) out.retention_class = retentionClass;
    if (dateFrom) out.date_from = `${dateFrom}T00:00:00Z`;
    if (dateTo) out.date_to = `${dateTo}T23:59:59Z`;
    // "My security events" owns the actor: the picked actor (its select is hidden) is not sent.
    if (mySecurityOnly) {
      if (typeof currentUserId === "number") out.actor_id = currentUserId;
    } else if (actorId) {
      const parsed = Number(actorId);
      if (!Number.isNaN(parsed)) out.actor_id = parsed;
    }
    return out;
  }, [
    action,
    objectSearch,
    actorId,
    currentUserId,
    dateFrom,
    dateTo,
    mySecurityOnly,
    result,
    retentionClass,
  ]);

  const applied = useMemo<AuditFilter>(() => ({ ...draftFilter, offset }), [draftFilter, offset]);

  /** A filter setter that also goes back to the first page. */
  const firstPage =
    <V,>(set: (value: V) => void) =>
    (value: V) => {
      set(value);
      setOffset(0);
    };

  const visibleItems = useMemo(() => {
    if (!mySecurityOnly) return items;
    return items.filter((row) => row.auth_context === "step_up" || row.auth_context === "password");
  }, [items, mySecurityOnly]);

  // Only the latest request may touch the screen: a slower, older reply must not overwrite it.
  const loadSeq = useRef(0);
  const loadData = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await listAuditEvents(applied);
      if (seq === loadSeq.current) setItems(rows);
    } catch (err) {
      if (seq === loadSeq.current) setLoadError(err);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [applied]);

  const loadOptions = useCallback(async () => {
    setOptionsError(null);
    try {
      setOptions(await listAuditFilterOptions());
    } catch (err) {
      setOptions(null);
      setOptionsError(err);
    }
  }, []);

  useEffect(() => {
    void loadOptions();
  }, [loadOptions]);

  useEffect(() => {
    void getSessionInfo()
      .then((session) => {
        setCurrentUserId(typeof session.user_id === "number" ? session.user_id : null);
      })
      .catch(() => setCurrentUserId(null));
  }, []);

  // Applied filter or page changed: reload (paging used to change nothing on screen).
  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openRow = async (row: AuditEventSummary) => {
    setExpandedId((prev) => (prev === row.id ? null : row.id));
    if (detailsMap[row.id]) return;
    setDetailLoadingMap((prev) => ({ ...prev, [row.id]: true }));
    try {
      const detail = await getAuditEvent(row.id);
      setDetailsMap((prev) => ({ ...prev, [row.id]: detail }));
      setDetailErrors((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
    } catch (err) {
      setDetailErrors((prev) => ({ ...prev, [row.id]: err }));
    } finally {
      setDetailLoadingMap((prev) => ({ ...prev, [row.id]: false }));
    }
  };

  const runExport = async () => {
    setExporting(true);
    try {
      let exported: Awaited<ReturnType<typeof exportAuditLog>>;
      try {
        exported = await exportAuditLog({ filter: applied, export_reason: exportReason.trim() });
      } catch {
        return; // The IPC toast reports it.
      }
      try {
        const path = await saveBlobWithDialog(
          new Blob([JSON.stringify(exported.rows_json, null, 2)], {
            type: "application/json;charset=utf-8",
          }),
          `audit-export-${exported.event_export_run_id}.json`,
          { title: t("audit.export.action"), filters: [{ name: "JSON", extensions: ["json"] }] },
        );
        pushAppToast({
          title: t("audit.export.saved", { count: exported.row_count }),
          description: path,
          variant: "success",
        });
        setExportReason("");
        await loadData();
      } catch (err) {
        if (isExportCancelled(err)) return;
        pushAppToast({
          title: t("audit.export.failed"),
          description: describeAppError(err).title,
          variant: "destructive",
        });
      }
    } finally {
      setExporting(false);
    }
  };

  const optionsOf = (codes: readonly string[], labelOf: (code: string) => string) =>
    codes.map((c) => ({ value: c, label: labelOf(c) }));

  const filterDefs: SmartFilterDef[] = [
    {
      id: "action",
      kind: "select",
      label: t("audit.filters.action"),
      options: optionsOf(
        [...(options?.actions ?? [])].sort((a, b) =>
          eventLabel(t, a).localeCompare(eventLabel(t, b)),
        ),
        (c) => eventLabel(t, c),
      ),
      value: action || null,
      onChange: (v) => firstPage(setAction)(v ?? ""),
    },
    {
      id: "result",
      kind: "select",
      label: t("audit.filters.result"),
      options: optionsOf(AUDIT_RESULT_OPTIONS, (c) => resultLabel(t, c)),
      value: result || null,
      onChange: (v) => firstPage(setResult)(v ?? ""),
    },
    // "My security events" forces the user: the user list steps aside while it is on.
    ...(mySecurityOnly
      ? []
      : [
          {
            id: "actor",
            kind: "select" as const,
            label: t("audit.filters.user"),
            options: (options?.actors ?? []).map((a) => ({ value: String(a.id), label: a.label })),
            value: actorId || null,
            onChange: (v: string | null) => firstPage(setActorId)(v ?? ""),
          },
        ]),
    {
      id: "retention",
      kind: "select",
      label: t("audit.filters.retention"),
      options: optionsOf(AUDIT_RETENTION_OPTIONS, (c) => retentionLabel(t, c)),
      value: retentionClass || null,
      onChange: (v) => firstPage(setRetentionClass)(v ?? ""),
    },
  ];

  return (
    <div className={cn(mfCard.panel, "space-y-f13", className)}>
      <PanelHeader
        title={t("tabs.audit")}
        actions={
          <>
            <Button
              variant={mySecurityOnly ? "default" : "outline"}
              aria-pressed={mySecurityOnly}
              disabled={currentUserId === null && !mySecurityOnly}
              onClick={() => firstPage(setMySecurityOnly)(!mySecurityOnly)}
            >
              <ShieldCheck aria-hidden />
              {t("audit.mySecurityEvents")}
            </Button>
            <RefreshButton onRefresh={() => void loadData()} loading={loading} />
          </>
        }
      />

      {optionsError != null ? (
        <ErrorState
          error={optionsError}
          title={t("audit.filters.optionsLoadError")}
          onRetry={() => void loadOptions()}
          className="py-f8"
        />
      ) : null}

      <SmartFilterBar
        className="border-0 px-0 py-0"
        searchPlaceholder={t("audit.filters.objectSearch")}
        searchValue={objectSearch}
        onSearchChange={firstPage(setObjectSearch)}
        filters={filterDefs}
        extraActiveCount={(dateFrom ? 1 : 0) + (dateTo ? 1 : 0) + (mySecurityOnly ? 1 : 0)}
        onReset={() => {
          setAction("");
          setObjectSearch("");
          setResult("");
          setActorId("");
          setRetentionClass("");
          setDateFrom("");
          setDateTo("");
          setMySecurityOnly(false);
          setOffset(0);
        }}
      />
      <div className="flex flex-wrap items-center gap-x-f21 gap-y-f8 text-xs text-text-muted">
        <div className="flex items-center gap-f8">
          <label htmlFor="audit-filter-date-from">{t("filters.dateFrom")}</label>
          <DateField
            id="audit-filter-date-from"
            className="w-36"
            value={dateFrom}
            onChange={firstPage(setDateFrom)}
          />
        </div>
        <div className="flex items-center gap-f8">
          <label htmlFor="audit-filter-date-to">{t("filters.dateTo")}</label>
          <DateField
            id="audit-filter-date-to"
            className="w-36"
            value={dateTo}
            onChange={firstPage(setDateTo)}
          />
        </div>
      </div>

      {can(P.ADM_AUDIT) && <AuditChainCheck />}

      {can(P.LOG_EXPORT) && (
        <div className="space-y-f8 rounded-tile border border-surface-border p-f13">
          <p className="text-xs text-text-muted">{t("audit.export.help")}</p>
          <div className="flex flex-wrap items-end gap-f8">
            <div className="min-w-[240px] flex-1 space-y-f5">
              <Label htmlFor="audit-export-reason" className="text-xs text-text-muted">
                {t("audit.export.reason")}
              </Label>
              <Textarea
                id="audit-export-reason"
                className="min-h-[64px]"
                value={exportReason}
                onChange={(e) => setExportReason(e.target.value)}
              />
            </div>
            <Button disabled={!exportReason.trim() || exporting} onClick={() => void runExport()}>
              <Download aria-hidden />
              {t("audit.export.action")}
            </Button>
          </div>
        </div>
      )}

      {loadError != null && !loading ? (
        <ErrorState
          error={loadError}
          title={t("audit.loadError")}
          onRetry={() => void loadData()}
        />
      ) : loading && items.length === 0 ? (
        <LoadingState />
      ) : visibleItems.length === 0 ? (
        <EmptyState title={t("audit.empty")} />
      ) : (
        <ul className="divide-y divide-surface-border rounded-tile border border-surface-border">
          {visibleItems.map((row) => {
            const detail = detailsMap[row.id];
            const lines = payloadLines(detail?.details_json, t, {
              hideSummary: hasEventLabel(t, row.action_code),
            });
            const changes = payloadChanges(detail?.details_json);
            return (
              <li key={row.id} className="px-f13 py-f5 text-sm">
                <Button
                  type="button"
                  variant="ghost"
                  aria-expanded={expandedId === row.id}
                  className="grid h-auto min-h-f34 w-full grid-cols-[1fr_auto] items-center justify-normal gap-f8 whitespace-normal px-f8 text-start font-normal sm:grid-cols-[1fr_auto_auto_auto_auto]"
                  onClick={() => void openRow(row)}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-text-primary">
                      {eventLabel(t, row.action_code)}
                    </span>
                    {row.target_type ? (
                      <span className="block truncate text-xs text-text-muted">
                        {objectText(t, row)}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-xs text-text-secondary">
                    {row.actor_display_name ?? row.actor_username ?? t("feed.system")}
                  </span>
                  <StatusChip label={authContextLabel(t, row.auth_context)} tone="neutral" />
                  <StatusChip label={resultLabel(t, row.result)} tone={resultTone(row.result)} />
                  <time className="text-xs tabular-nums text-text-muted" dateTime={row.happened_at}>
                    {formatDateTime(row.happened_at)}
                  </time>
                </Button>
                {expandedId === row.id ? (
                  <div className="mt-f8 space-y-f8 rounded-tile bg-surface-2 p-f13 text-xs">
                    {detailLoadingMap[row.id] ? <LoadingState className="py-f8" /> : null}
                    {detailErrors[row.id] != null ? (
                      <p role="alert" className="text-tone-danger-fg">
                        {describeAppError(detailErrors[row.id]).title}
                      </p>
                    ) : null}
                    <dl className="grid grid-cols-[auto_1fr] gap-x-f13 gap-y-f3">
                      <dt className="text-text-muted">{t("audit.detail.target")}</dt>
                      <dd>
                        {row.target_type ? (
                          <>
                            <span className="text-text-muted">
                              {targetTypeLabel(t, row.target_type)}
                            </span>
                            {row.target_label ? ` · ${row.target_label}` : ""}
                          </>
                        ) : (
                          "—"
                        )}
                      </dd>
                      <dt className="text-text-muted">{t("audit.detail.retention")}</dt>
                      <dd>{retentionLabel(t, row.retention_class)}</dd>
                      {lines.map((l, i) => (
                        <div key={`${l.key}-${i}`} className="contents">
                          <dt className="text-text-muted">{l.key}</dt>
                          <dd className="break-words">{l.value}</dd>
                        </div>
                      ))}
                    </dl>
                    {detail && changes.length > 0 ? <AuditChangeList changes={changes} /> : null}
                    {detail && changes.length === 0 && row.target_type === "work_order" ? (
                      <p className="text-text-muted">
                        {payloadChangesUnavailable(detail.details_json)
                          ? t("audit.detail.changesUnavailable")
                          : t("audit.detail.noChanges")}
                      </p>
                    ) : null}
                    {row.from_other_device ? (
                      <p className="text-text-muted" data-testid="history-from-other-device">
                        {tShell("sync.history.fromOtherDevice")}
                      </p>
                    ) : null}
                    {detail ? (
                      <details>
                        <summary className="cursor-pointer select-none text-text-muted">
                          {t("audit.detail.technical")}
                        </summary>
                        <p className="mt-f5 break-all font-code">
                          {row.action_code}
                          {row.target_type
                            ? ` · ${row.target_type}${row.target_id ? ` #${row.target_id}` : ""}`
                            : ""}
                        </p>
                        <p className="break-all font-code">
                          {t("audit.detail.before")}: {detail.before_hash ?? "—"}
                        </p>
                        <p className="break-all font-code">
                          {t("audit.detail.after")}: {detail.after_hash ?? "—"}
                        </p>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-end gap-f8">
        {items.length > 0 ? (
          <span className="text-xs text-text-muted" role="status">
            {t("pager.range", { from: offset + 1, to: offset + items.length })}
          </span>
        ) : null}
        <Button
          variant="outline"
          disabled={offset === 0 || loading}
          onClick={() => setOffset((cur) => Math.max(0, cur - PAGE_SIZE))}
        >
          {t("pager.previous")}
        </Button>
        <Button
          variant="outline"
          disabled={items.length < PAGE_SIZE || loading}
          onClick={() => setOffset((cur) => cur + PAGE_SIZE)}
        >
          {t("pager.next")}
        </Button>
      </div>
    </div>
  );
}
