/**
 * Reliability (RAMS) — "Mauvais acteurs": the equipment that cost the most downtime over the
 * period, laid out like every list of the app: header with count and main action, the indicator
 * strip and the period / site / class filters, then the list, the Pareto or the figures per class.
 * Ticked equipment (or one row's "Analyser") start a study.
 */
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  LayoutList,
  Layers,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import {
  RefreshButton,
  type ViewOption,
  ViewToggle,
} from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { ParetoChart } from "@/components/reliability/ParetoChart";
import { ClassFiguresTable, FleetKpiStrip } from "@/components/reliability/RamsFleetFigures";
import {
  RAMS_PATH,
  RamsScopeBar,
  newStudyHref,
  useRamsScope,
} from "@/components/reliability/rams-nav";
import {
  RAMS_TABLE_FRAME,
  RamsCard,
  RamsScrollFrame,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState, TruncationNotice } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { RELIABILITY_DATA_QUALITY_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { listLinks } from "@/lib/list-links";
import { cn } from "@/lib/utils";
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
  const sortBy = (key: FleetSortKey) =>
    setRanking(key, sortKey === key ? !sortDesc : key !== "mtbf", topOnly);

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
  const pareto = [...rows]
    .filter((r) => r.downtime_hours > 0)
    .sort((a, b) => b.downtime_hours - a.downtime_hours)
    .slice(0, TOP_N)
    .map((r) => ({ label: r.asset_code, hours: r.downtime_hours, share: r.downtime_share }));
  const toggle = (id: number) =>
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const viewOptions: ViewOption<View>[] = [
    { value: "list", label: t("rams.badActors.viewList"), icon: LayoutList },
    { value: "pareto", label: t("rams.badActors.viewPareto"), icon: BarChart3 },
    { value: "classes", label: t("rams.badActors.viewClasses"), icon: Layers },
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
          <RamsCard
            title={t("rams.badActors.paretoTitle")}
            help={t("rams.badActors.paretoHint")}
            headingId="rams-pareto"
          >
            {pareto.length === 0 ? (
              <EmptyState
                title={t("rams.fleet.emptyTitle")}
                description={t("rams.fleet.emptyBody")}
              />
            ) : (
              <ParetoChart bars={pareto} />
            )}
          </RamsCard>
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
              <div className={RAMS_TABLE_FRAME}>
                <RamsScrollFrame label={t("rams.nav.badActors")}>
                  <table className="w-full text-sm" aria-label={t("rams.nav.badActors")}>
                    <thead>
                      <tr className="whitespace-nowrap bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                        <th className="w-8 px-2 py-2">
                          <span className="sr-only">{t("rams.fleet.colSelect")}</span>
                        </th>
                        <th className="px-2 py-2 text-start">{t("rams.fleet.colAsset")}</th>
                        <th className={cn("px-2 py-2 text-start", NARROW_HIDDEN)}>
                          {t("rams.fleet.colClass")}
                        </th>
                        <SortTh
                          label={t("rams.fleet.colFailures")}
                          sortKey="failures"
                          active={sortKey}
                          desc={sortDesc}
                          onSort={sortBy}
                        />
                        <SortTh
                          label={t("rams.fleet.colDowntime")}
                          sortKey="downtime"
                          active={sortKey}
                          desc={sortDesc}
                          onSort={sortBy}
                        />
                        <th className={cn("px-2 py-2 text-start", NARROWER_HIDDEN)}>
                          {t("rams.fleet.colShare")}
                        </th>
                        <SortTh
                          label={t("rams.fleet.colCost")}
                          sortKey="cost"
                          active={sortKey}
                          desc={sortDesc}
                          onSort={sortBy}
                        />
                        <SortTh
                          label={t("rams.fleet.colMtbf")}
                          sortKey="mtbf"
                          active={sortKey}
                          desc={sortDesc}
                          onSort={sortBy}
                        />
                        <th className="px-2 py-2 text-end">{t("rams.fleet.colMttr")}</th>
                        <th className={cn("px-2 py-2 text-start", NARROWER_HIDDEN)}>
                          {t("rams.fleet.colLastStudy")}
                        </th>
                        <th className="px-2 py-2 text-start">{t("rams.fleet.colData")}</th>
                        <th className="px-2 py-2">
                          <span className="sr-only">{t("rams.badActors.colAction")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <FleetRow
                          key={r.equipment_id}
                          row={r}
                          picked={picked.includes(r.equipment_id)}
                          onToggle={() => toggle(r.equipment_id)}
                          canAnalyze={canAnalyze}
                          analyzeReason={analyzeReason}
                          onAnalyze={() =>
                            navigate(
                              newStudyHref({ equipmentId: r.equipment_id, months: scope.months }),
                            )
                          }
                          onOpenStudy={(id) => navigate(RAMS_PATH.study(id))}
                          onOpenAsset={(id) => navigate(listLinks.asset(id))}
                          {...(canOpenOts
                            ? { onOpenFailures: () => navigate(failureOtsHref(r.equipment_id)) }
                            : {})}
                          formatNumber={formatNumber}
                          formatDecimal={formatDecimal}
                          formatPercent={formatPercent}
                          formatDate={formatDate}
                          formatCurrency={formatCurrency}
                        />
                      ))}
                    </tbody>
                  </table>
                </RamsScrollFrame>
              </div>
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

function FleetRow({
  row,
  picked,
  onToggle,
  canAnalyze,
  analyzeReason,
  onAnalyze,
  onOpenStudy,
  onOpenAsset,
  onOpenFailures,
  formatNumber,
  formatDecimal,
  formatPercent,
  formatDate,
  formatCurrency,
}: {
  row: FleetAssetRow;
  picked: boolean;
  onToggle: () => void;
  canAnalyze: boolean;
  analyzeReason: string | undefined;
  onAnalyze: () => void;
  onOpenStudy: (id: number) => void;
  onOpenAsset: (id: number) => void;
  /** Opens the OTs behind this row's failures (absent without the right to read OTs). */
  onOpenFailures?: () => void;
  formatNumber: (v: number) => string;
  formatDecimal: (v: number, dp?: number) => string;
  formatPercent: (v: number) => string;
  formatDate: (v: string) => string;
  formatCurrency: (v: number) => string;
}) {
  const { t } = useTranslation("reliability");
  return (
    <tr
      className={cn(
        // One line per row, all rows the same height: long names and classes are cut, full text on hover.
        "h-11 whitespace-nowrap border-t border-surface-border",
        picked && "bg-primary-bg/60",
      )}
    >
      <td className="px-2">
        {canAnalyze ? (
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={picked}
            aria-label={t("rams.fleet.selectAsset", { code: row.asset_code })}
            onChange={onToggle}
          />
        ) : null}
      </td>
      <td className="px-2">
        <span className="flex min-w-0 items-center gap-f5">
          <button
            type="button"
            className="min-h-f34 shrink-0 font-mono text-xs font-semibold text-tone-info-fg underline underline-offset-2"
            title={t("rams.fleet.openAsset", { code: row.asset_code })}
            onClick={() => onOpenAsset(row.equipment_id)}
          >
            {row.asset_code}
          </button>
          <span className="block max-w-[140px] truncate text-text-secondary" title={row.asset_name}>
            {row.asset_name}
          </span>
        </span>
      </td>
      <td className={cn("px-2 text-text-secondary", NARROW_HIDDEN)}>
        <span className="block max-w-[120px] truncate" title={row.class_name ?? undefined}>
          {row.class_name ?? "—"}
        </span>
      </td>
      <td className="px-2 text-end font-mono tabular-nums">
        {onOpenFailures && row.failures > 0 ? (
          <button
            type="button"
            className="rounded-control px-1 text-tone-info-fg underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={t("rams.fleet.openFailures", { code: row.asset_code })}
            aria-label={t("rams.fleet.openFailures", { code: row.asset_code })}
            onClick={onOpenFailures}
          >
            {formatNumber(row.failures)}
          </button>
        ) : (
          formatNumber(row.failures)
        )}
      </td>
      <td className="px-2 text-end font-mono tabular-nums">
        {formatNumber(Math.max(0, Math.round(row.downtime_hours)))}
      </td>
      <td className={cn("px-2", NARROWER_HIDDEN)}>
        <div className="flex items-center gap-2">
          <div
            className="h-2 min-w-[56px] flex-1 overflow-hidden rounded-full bg-surface-3"
            role="img"
            aria-label={t("rams.fleet.shareLabel", {
              share: formatPercent(row.downtime_share * 100),
            })}
          >
            <span
              className="block h-full bg-primary"
              style={{ width: `${Math.round(row.downtime_share * 100)}%` }}
            />
          </div>
          <span className="w-12 shrink-0 text-end font-mono text-xs tabular-nums text-text-secondary">
            {formatPercent(row.downtime_share * 100)}
          </span>
        </div>
      </td>
      <td className="px-2 text-end font-mono tabular-nums">
        {row.failure_cost == null ? "—" : formatCurrency(row.failure_cost)}
      </td>
      <td className="px-2 text-end font-mono tabular-nums">
        {row.mtbf_hours == null ? "—" : formatNumber(Math.round(row.mtbf_hours))}
      </td>
      <td className="px-2 text-end font-mono tabular-nums">
        {row.mttr_hours == null ? "—" : formatDecimal(row.mttr_hours, 1)}
      </td>
      <td className={cn("px-2", NARROWER_HIDDEN)}>
        {row.last_study_id != null ? (
          <button
            type="button"
            className="min-h-f34 text-start text-sm font-medium text-tone-info-fg underline underline-offset-2"
            onClick={() => {
              if (row.last_study_id != null) onOpenStudy(row.last_study_id);
            }}
          >
            {formatDate(row.last_study_updated_at ?? "")}
          </button>
        ) : (
          <span className="text-text-muted">{t("rams.fleet.noStudy")}</span>
        )}
      </td>
      <td className="px-2">
        <StatusChip
          tone={toneOf(RELIABILITY_DATA_QUALITY_TONE, row.data_quality)}
          label={t(`rams.dataQuality.${row.data_quality}`, { count: row.records_to_check })}
        />
      </td>
      <td className="px-2 text-end">
        <Button
          variant="outline"
          disabled={!canAnalyze}
          title={analyzeReason}
          aria-label={t("rams.badActors.analyzeNamed", { code: row.asset_code })}
          onClick={onAnalyze}
        >
          {t("rams.badActors.analyze")}
        </Button>
      </td>
    </tr>
  );
}

/** A sortable column header: the button orders the ranking, `aria-sort` tells the state. */
function SortTh({
  label,
  sortKey,
  active,
  desc,
  onSort,
}: {
  label: string;
  sortKey: FleetSortKey;
  active: FleetSortKey | null;
  desc: boolean;
  onSort: (key: FleetSortKey) => void;
}) {
  const on = active === sortKey;
  const Icon = !on ? ArrowUpDown : desc ? ArrowDown : ArrowUp;
  return (
    <th
      className="px-2 py-2 text-end"
      aria-sort={on ? (desc ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        className="inline-flex min-h-f34 items-center gap-1 whitespace-nowrap uppercase tracking-wide hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onSort(sortKey)}
      >
        {label}
        <Icon className="h-3 w-3" aria-hidden />
      </button>
    </th>
  );
}
