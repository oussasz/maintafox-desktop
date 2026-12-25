/**
 * Reliability (RAMS) — "Équipements pénalisants": the equipment that cost the most downtime over the
 * period, laid out like every list of the app: header with count and main action, the indicator
 * strip and the period / site / class filters, then the list, the Pareto or the figures per class.
 * Ticked equipment (or one row's "Analyser") start a study.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { BarChart3, LayoutList, Layers, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { DataTable } from "@/components/data/DataTable";
import {
  RefreshButton,
  type ViewOption,
  ViewToggle,
} from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { BadActorsChartCard } from "@/components/reliability/BadActorsChartCard";
import { ClassFiguresTable, FleetKpiStrip } from "@/components/reliability/RamsFleetFigures";
import {
  RAMS_PATH,
  RamsScopeBar,
  newStudyHref,
  useRamsScope,
} from "@/components/reliability/rams-nav";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { useFleetKpiText } from "@/components/reliability/use-fleet-kpi-text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState, LoadingState, TruncationNotice } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { RELIABILITY_DATA_QUALITY_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { listLinks } from "@/lib/list-links";
import {
  type FleetAssetRow,
  type FleetSortKey,
  type FleetView,
  getReliabilityFleetView,
} from "@/services/reliability-study-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

const PAGE = 50;
/** Below a 1400 px window the equipment class goes (the class filter and the by-class view carry it). */
const NARROW_HIDDEN = "max-[1399px]:hidden";
/** Below a 1536 px window the downtime share bar and the last study go too (hours and study list carry them). */
const NARROWER_HIDDEN = "max-[1535px]:hidden";
/** Rows of the default ranking ("10 with the most downtime"). */
const TOP_N = 10;
const SORT_KEYS: readonly FleetSortKey[] = ["failures", "downtime", "mtbf", "cost"];
type View = "list" | "pareto" | "classes";
const VIEWS: readonly View[] = ["list", "pareto", "classes"];

export function RamsBadActorsPage() {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDecimal, formatPercent, formatDate, formatCurrency, formatTime } =
    useFormatters();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const { reasonFor } = useRamsRight();
  const fleetText = useFleetKpiText();
  const scope = useRamsScope();
  const { period, orgNodeId, classId } = scope;
  const [searchParams, setSearchParams] = useSearchParams();
  // View, order and "all rows" live in the address: opening an equipment and coming back keeps them.
  const viewParam = searchParams.get("view");
  const view: View = (VIEWS as readonly string[]).includes(viewParam ?? "")
    ? (viewParam as View)
    : "list";
  const sortParam = searchParams.get("sort");
  const sortKey: FleetSortKey = (SORT_KEYS as readonly string[]).includes(sortParam ?? "")
    ? (sortParam as FleetSortKey)
    : "downtime";
  const sortDesc = searchParams.get("dir")
    ? searchParams.get("dir") === "desc"
    : sortKey !== "mtbf";
  const topOnly = searchParams.get("top") !== "all";
  const setParam = (key: string, value: string | null) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value == null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const setRanking = (key: FleetSortKey, desc: boolean, top: boolean) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key === "downtime" && desc) {
          next.delete("sort");
          next.delete("dir");
        } else {
          next.set("sort", key);
          next.set("dir", desc ? "desc" : "asc");
        }
        if (top) next.delete("top");
        else next.set("top", "all");
        return next;
      },
      { replace: true },
    );

  const [fleet, setFleet] = useState<FleetView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [calculatedAt, setCalculatedAt] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const canOpenOts = can(P.OT_VIEW);
  const canAnalyze = can(P.RAM_ANALYZE);
  const analyzeReason = reasonFor(P.RAM_ANALYZE);
  const failureOtsHref = (equipmentId: number) =>
    listLinks.workOrders({
      equipmentId,
      ramsFailures: { from: period.start, to: period.end, classId, orgNodeId },
    });

  const filter = useMemo(
    () => ({
      period_start: period.start,
      period_end: period.end,
      org_node_id: orgNodeId,
      equipment_class_id: classId,
      sort_by: sortKey,
      sort_desc: sortDesc,
    }),
    [period, orgNodeId, classId, sortKey, sortDesc],
  );

  const load = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      setFleet(
        await getReliabilityFleetView({ ...filter, limit: topOnly ? TOP_N : PAGE, offset: 0 }),
      );
      setCalculatedAt(new Date().toISOString());
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setLoading(false);
    }
  }, [filter, topOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!fleet) return;
    setLoadingMore(true);
    try {
      const next = await getReliabilityFleetView({
        ...filter,
        limit: PAGE,
        offset: fleet.rows.length,
      });
      setFleet((v) =>
        v ? { ...v, rows: [...v.rows, ...next.rows], total_rows: next.total_rows } : next,
      );
    } catch {
      // The global IPC toast reports the failure; the rows already shown stay.
    } finally {
      setLoadingMore(false);
    }
  };

  const refresh = async () => {
    if (await load()) {
      pushAppToast({
        title: t("rams.fleet.refreshed", { time: formatTime(new Date().toISOString()) }),
        variant: "success",
      });
    }
  };

  const rows = fleet?.rows ?? [];
  const paretoRows = [...rows]
    .filter((r) => r.downtime_hours > 0)
    .sort((a, b) => b.downtime_hours - a.downtime_hours)
    .slice(0, TOP_N);
  const toggle = (id: number) =>
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const viewOptions: ViewOption<View>[] = [
    { value: "list", label: t("rams.badActors.viewList"), icon: LayoutList },
    { value: "pareto", label: t("rams.badActors.viewPareto"), icon: BarChart3 },
    { value: "classes", label: t("rams.badActors.viewClasses"), icon: Layers },
  ];

  const numeric = "text-end font-mono tabular-nums";
  const columns: ColumnDef<FleetAssetRow>[] = [
    {
      id: "select",
      header: () => <span className="sr-only">{t("rams.fleet.colSelect")}</span>,
      enableSorting: false,
      cell: ({ row }) =>
        canAnalyze ? (
          <Checkbox
            checked={picked.includes(row.original.equipment_id)}
            aria-label={t("rams.fleet.selectAsset", { code: row.original.asset_code })}
            onCheckedChange={() => toggle(row.original.equipment_id)}
          />
        ) : null,
    },
    {
      id: "asset",
      header: t("rams.fleet.colAsset"),
      enableSorting: false,
      meta: { grow: true, growMinClass: "min-w-[12rem]" },
      cell: ({ row }) => (
        <span
          className="line-clamp-2 whitespace-normal break-words"
          title={row.original.asset_name}
        >
          <Button
            variant="link"
            size="compact"
            className="me-f5 px-0 font-mono text-xs font-semibold"
            title={t("rams.fleet.openAsset", { code: row.original.asset_code })}
            onClick={() => navigate(listLinks.asset(row.original.equipment_id))}
          >
            {row.original.asset_code}
          </Button>
          <span className="text-text-secondary">{row.original.asset_name}</span>
        </span>
      ),
    },
    {
      id: "class",
      header: t("rams.fleet.colClass"),
      enableSorting: false,
      meta: { className: NARROW_HIDDEN },
      cell: ({ row }) => (
        <span
          className="line-clamp-2 min-w-[6rem] max-w-[10rem] whitespace-normal break-words text-text-secondary"
          title={row.original.class_name ?? undefined}
        >
          {row.original.class_name ?? "—"}
        </span>
      ),
    },
    {
      id: "failures",
      accessorFn: (r) => r.failures,
      header: t("rams.fleet.colFailures"),
      sortDescFirst: true,
      meta: { className: numeric },
      cell: ({ row }) => {
        const r = row.original;
        return canOpenOts && r.failures > 0 ? (
          <Button
            variant="link"
            size="compact"
            className="px-f5 font-mono"
            title={t("rams.fleet.openFailures", { code: r.asset_code })}
            aria-label={t("rams.fleet.openFailures", { code: r.asset_code })}
            onClick={() => navigate(failureOtsHref(r.equipment_id))}
          >
            {formatNumber(r.failures)}
          </Button>
        ) : (
          formatNumber(r.failures)
        );
      },
    },
    {
      id: "downtime",
      accessorFn: (r) => r.downtime_hours,
      header: t("rams.fleet.colDowntime"),
      sortDescFirst: true,
      meta: { className: numeric },
      cell: ({ row }) => formatNumber(Math.max(0, Math.round(row.original.downtime_hours))),
    },
    {
      id: "share",
      header: t("rams.fleet.colShare"),
      enableSorting: false,
      meta: { className: NARROWER_HIDDEN },
      cell: ({ row }) => (
        <div className="flex items-center gap-f8">
          <div
            className="h-2 min-w-[56px] flex-1 overflow-hidden rounded-full bg-surface-3"
            role="img"
            aria-label={t("rams.fleet.shareLabel", {
              share: formatPercent(row.original.downtime_share * 100),
            })}
          >
            <span
              className="block h-full bg-primary"
              style={{ width: `${Math.round(row.original.downtime_share * 100)}%` }}
            />
          </div>
          <span className="w-12 shrink-0 text-end font-mono text-xs tabular-nums text-text-secondary">
            {formatPercent(row.original.downtime_share * 100)}
          </span>
        </div>
      ),
    },
    {
      id: "cost",
      accessorFn: (r) => r.failure_cost,
      header: t("rams.fleet.colCost"),
      sortDescFirst: true,
      meta: { className: numeric },
      cell: ({ row }) =>
        row.original.failure_cost == null ? "—" : formatCurrency(row.original.failure_cost),
    },
    {
      id: "mtbf",
      accessorFn: (r) => r.mtbf_hours,
      header: t("rams.fleet.colMtbf"),
      sortDescFirst: false,
      meta: { className: numeric },
      cell: ({ row }) => {
        const { mtbf_hours: mtbf, observed, failures } = row.original;
        const since = observed.too_short
          ? fleetText.availableFrom(observed.rates_available_from)
          : observed.since == null
            ? null
            : t("rams.observed.sinceShort", { date: formatDate(observed.since) });
        // Beside the failures column: say when the MTBF was not divided by all of them.
        const note =
          [since, fleetText.leftOut(failures - observed.mtbf_failures)]
            .filter((part) => part != null)
            .join(" · ") || null;
        return (
          <span title={fleetText.assetNotes(observed, failures).join(" · ")}>
            {mtbf != null ? formatNumber(Math.round(mtbf)) : note == null ? "—" : null}
            {note == null ? null : (
              <span className="ms-auto block max-w-[8.5rem] whitespace-normal font-sans text-xs text-text-muted">
                {note}
              </span>
            )}
          </span>
        );
      },
    },
    {
      id: "mttr",
      header: t("rams.fleet.colMttr"),
      enableSorting: false,
      meta: { className: numeric },
      cell: ({ row }) =>
        row.original.mttr_hours == null ? "—" : formatDecimal(row.original.mttr_hours, 1),
    },
    {
      id: "lastStudy",
      header: t("rams.fleet.colLastStudy"),
      enableSorting: false,
      meta: { className: NARROWER_HIDDEN },
      cell: ({ row }) => {
        const studyId = row.original.last_study_id;
        return studyId != null ? (
          <Button
            variant="link"
            size="compact"
            className="px-0"
            onClick={() => navigate(RAMS_PATH.study(studyId))}
          >
            {formatDate(row.original.last_study_updated_at ?? "")}
          </Button>
        ) : (
          <span className="text-text-muted">{t("rams.fleet.noStudy")}</span>
        );
      },
    },
    {
      id: "data",
      header: t("rams.fleet.colData"),
      enableSorting: false,
      cell: ({ row }) => (
        <StatusChip
          tone={toneOf(RELIABILITY_DATA_QUALITY_TONE, row.original.data_quality)}
          label={t(`rams.dataQuality.${row.original.data_quality}`, {
            count: row.original.records_to_check,
          })}
        />
      ),
    },
    {
      id: "action",
      header: () => <span className="sr-only">{t("rams.badActors.colAction")}</span>,
      enableSorting: false,
      meta: { className: "text-end" },
      cell: ({ row }) => (
        <Button
          variant="outline"
          size="compact"
          disabled={!canAnalyze}
          title={analyzeReason}
          aria-label={t("rams.badActors.analyzeNamed", { code: row.original.asset_code })}
          onClick={() =>
            navigate(newStudyHref({ equipmentId: row.original.equipment_id, months: scope.months }))
          }
        >
          {t("rams.badActors.analyze")}
        </Button>
      ),
    },
  ];

  return (
    <ModulePageShell
      icon={BarChart3}
      title={t("rams.nav.badActors")}
      count={fleet?.total_rows ?? null}
      countLabel={t("rams.fleet.countLabel", { count: fleet?.total_rows ?? 0 })}
      bodyClassName={null}
      actions={
        <>
          <Button
            className={mfLayout.primaryAction}
            disabled={!canAnalyze || picked.length === 0}
            title={analyzeReason ?? (picked.length === 0 ? t("rams.fleet.selectFirst") : undefined)}
            onClick={() => navigate(newStudyHref({ equipmentIds: picked, months: scope.months }))}
          >
            <Search aria-hidden />
            {picked.length === 0
              ? t("rams.badActors.analyzeSelection")
              : t("rams.badActors.analyzeN", { count: picked.length })}
          </Button>
          <ViewToggle
            value={view}
            options={viewOptions}
            onChange={(v) => setParam("view", v === "list" ? null : v)}
          />
          <RefreshButton onRefresh={() => void refresh()} loading={loading} />
        </>
      }
      filterBar={
        <>
          <div className="px-4 pt-3">
            <FleetKpiStrip view={fleet} scope={scope} />
          </div>
          <RamsScopeBar
            scope={scope}
            orgNodes={fleet?.org_nodes ?? []}
            classes={fleet?.equipment_classes ?? []}
          >
            {calculatedAt ? (
              <span className="ms-auto inline-flex items-center gap-f3 text-xs text-text-muted">
                <span data-testid="rams-calculated-at">
                  {t("rams.fleet.calculatedAtShort", {
                    date: formatDate(calculatedAt),
                    time: formatTime(calculatedAt),
                  })}
                </span>
                <HelpHint label={t("rams.fleet.calculatedAtLabel")} align="end">
                  {t("rams.fleet.calculatedAtHelp")}
                </HelpHint>
              </span>
            ) : null}
          </RamsScopeBar>
        </>
      }
    >
      <div className="p-4">
        {error != null && fleet == null ? (
          <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
        ) : fleet == null ? (
          <LoadingState />
        ) : view === "classes" ? (
          <ClassFiguresTable view={fleet} scope={scope} />
        ) : view === "pareto" ? (
          <BadActorsChartCard rows={paretoRows} totalDowntimeHours={fleet.kpis.downtime_hours} />
        ) : (
          <>
            <div
              className="mb-3 flex flex-wrap items-center gap-2"
              role="group"
              aria-label={t("rams.fleet.viewsLabel")}
            >
              {(
                [
                  ["topDowntime", "downtime", true],
                  ["topFailing", "failures", true],
                  ["topCostly", "cost", true],
                  ["all", "downtime", false],
                ] as const
              ).map(([id, key, top]) => {
                const active = top === topOnly && (top ? key === sortKey : true);
                return (
                  <Button
                    key={id}
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    onClick={() => setRanking(key, true, top)}
                  >
                    {t(`rams.badActors.view.${id}`, { count: TOP_N })}
                  </Button>
                );
              })}
            </div>
            {rows.length === 0 ? (
              <EmptyState
                title={t("rams.fleet.emptyTitle")}
                description={t("rams.fleet.emptyBody")}
              />
            ) : (
              <DataTable
                columns={columns}
                data={rows}
                density="compact"
                paginated={false}
                scrollLabel={t("rams.nav.badActors")}
                isRowSelected={(r) => picked.includes(r.equipment_id)}
                serverSorting={{
                  sorting: [{ id: sortKey, desc: sortDesc }],
                  onSortingChange: (next) => {
                    const first = next[0];
                    if (first) setRanking(first.id as FleetSortKey, first.desc, topOnly);
                  },
                }}
              />
            )}
            {topOnly && rows.length < fleet.total_rows ? (
              <Button
                variant="ghost"
                className="mt-2"
                onClick={() => setRanking(sortKey, sortDesc, false)}
              >
                {t("rams.badActors.seeAll", { count: fleet.total_rows })}
              </Button>
            ) : null}
            {!topOnly && rows.length < fleet.total_rows ? (
              <TruncationNotice
                className="mt-3"
                shown={rows.length}
                total={fleet.total_rows}
                onLoadMore={() => void loadMore()}
                loadingMore={loadingMore}
              />
            ) : null}
          </>
        )}
      </div>
    </ModulePageShell>
  );
}
