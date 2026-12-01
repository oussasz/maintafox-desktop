/**
 * Reliability (RAMS) — worst equipment ("Pires équipements"): the Pareto of downtime and the
 * equipment ranked over the period (10 by default), each with "Analyser" to start a study on it.
 */
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { ParetoChart } from "@/components/reliability/ParetoChart";
import {
  RAMS_PATH,
  RamsPageHeader,
  RamsDataTabs,
  RamsScopeBar,
  scopeSearch,
  newStudyHref,
  useRamsScope,
} from "@/components/reliability/rams-nav";
import { RAMS_TABLE_FRAME, RamsCard, useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState, TruncationNotice } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusChip } from "@/components/ui/status-chip";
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
/** Rows of the default views ("10 with the most downtime", …). */
const TOP_N = 10;
const SORT_KEYS: readonly FleetSortKey[] = ["failures", "downtime", "mtbf", "cost"];
/** The ranking views: key, order and whether only the first 10 are shown. */
const VIEWS = [
  ["topDowntime", "downtime", true],
  ["topFailing", "failures", true],
  ["topCostly", "cost", true],
  ["all", "downtime", false],
] as const;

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
  // Order and view live in the address: opening an equipment or a study and coming back keeps them.
  const sortParam = searchParams.get("sort");
  const sortKey: FleetSortKey = (SORT_KEYS as readonly string[]).includes(sortParam ?? "")
    ? (sortParam as FleetSortKey)
    : "downtime";
  const sortDesc = searchParams.get("dir")
    ? searchParams.get("dir") === "desc"
    : sortKey !== "mtbf";
  const topOnly = searchParams.get("top") !== "all";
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

  const [view, setView] = useState<FleetView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [calculatedAt, setCalculatedAt] = useState<string | null>(null);
  const canOpenOts = can(P.OT_VIEW);
  const canAnalyze = can(P.RAM_ANALYZE);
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
      setView(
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
    if (!view) return;
    setLoadingMore(true);
    try {
      const next = await getReliabilityFleetView({
        ...filter,
        limit: PAGE,
        offset: view.rows.length,
      });
      setView((v) =>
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

  const rows = view?.rows ?? [];
  const pareto = [...rows]
    .filter((r) => r.downtime_hours > 0)
    .sort((a, b) => b.downtime_hours - a.downtime_hours)
    .slice(0, TOP_N)
    .map((r) => ({ label: r.asset_code, hours: r.downtime_hours, share: r.downtime_share }));

  return (
    <ModulePageShell
      headerLeft={
        <RamsPageHeader
          title={t("rams.modules.data.title")}
          backTo={scope.href(RAMS_PATH.home)}
          backLabel={t("rams.module.backLabel")}
        />
      }
      actions={<RefreshButton onRefresh={() => void refresh()} loading={loading} />}
      filterBar={
        <>
          <RamsDataTabs current="badActors" search={scopeSearch(scope)} />
          <RamsScopeBar
            scope={scope}
            orgNodes={view?.org_nodes ?? []}
            classes={view?.equipment_classes ?? []}
          />
        </>
      }
    >
      {error != null && view == null ? (
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      ) : view == null ? (
        <LoadingState />
      ) : (
        <div className="grid gap-4">
          <RamsCard
            title={t("rams.badActors.paretoTitle")}
            subtitle={t("rams.badActors.paretoHint")}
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

          <RamsCard
            title={t("rams.fleet.badActorsTitle")}
            subtitle={t("rams.badActors.tableHint")}
            headingId="rams-bad-actors"
            actions={
              <div
                className="flex flex-wrap gap-2"
                role="group"
                aria-label={t("rams.fleet.viewsLabel")}
              >
                {VIEWS.map(([id, key, top]) => {
                  const active = top === topOnly && (top ? key === sortKey : true);
                  return (
                    <Button
                      key={id}
                      variant={active ? "default" : "outline"}
                      className="h-9"
                      aria-pressed={active}
                      onClick={() => setRanking(key, true, top)}
                    >
                      {t(`rams.badActors.view.${id}`, { count: TOP_N })}
                    </Button>
                  );
                })}
              </div>
            }
          >
            {calculatedAt ? (
              <p className="mb-2 text-xs text-text-muted" data-testid="rams-calculated-at">
                {t("rams.fleet.calculatedAt", {
                  date: formatDate(calculatedAt),
                  time: formatTime(calculatedAt),
                })}
              </p>
            ) : null}
            {rows.length === 0 ? (
              <EmptyState
                title={t("rams.fleet.emptyTitle")}
                description={t("rams.fleet.emptyBody")}
              />
            ) : (
              <div className={RAMS_TABLE_FRAME}>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm" aria-labelledby="rams-bad-actors">
                    <thead>
                      <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colAsset")}</th>
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colClass")}</th>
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
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colShare")}</th>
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
                        <th className="px-3 py-2 text-end">{t("rams.fleet.colMttr")}</th>
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colLastStudy")}</th>
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colData")}</th>
                        <th className="px-3 py-2">
                          <span className="sr-only">{t("rams.badActors.colAction")}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <FleetRow
                          key={r.equipment_id}
                          row={r}
                          canAnalyze={canAnalyze}
                          analyzeReason={reasonFor(P.RAM_ANALYZE)}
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
                </div>
              </div>
            )}
            {topOnly && rows.length < view.total_rows ? (
              <Button
                variant="ghost"
                className="mt-2 h-10"
                onClick={() => setRanking(sortKey, sortDesc, false)}
              >
                {t("rams.badActors.seeAll", { count: view.total_rows })}
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Button>
            ) : null}
            {!topOnly && rows.length < view.total_rows ? (
              <TruncationNotice
                className="mt-3"
                shown={rows.length}
                total={view.total_rows}
                onLoadMore={() => void loadMore()}
                loadingMore={loadingMore}
              />
            ) : null}
          </RamsCard>
        </div>
      )}
    </ModulePageShell>
  );
}

function FleetRow({
  row,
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
    <tr className="h-11 border-t border-surface-border">
      <td className="px-3">
        <span className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="min-h-9 font-mono text-xs font-semibold text-primary underline underline-offset-2"
            title={t("rams.fleet.openAsset", { code: row.asset_code })}
            onClick={() => onOpenAsset(row.equipment_id)}
          >
            {row.asset_code}
          </button>
          <span className="text-text-secondary">{row.asset_name}</span>
        </span>
      </td>
      <td className="px-3 text-text-secondary">{row.class_name ?? "—"}</td>
      <td className="px-3 text-end font-mono tabular-nums">
        {onOpenFailures && row.failures > 0 ? (
          <button
            type="button"
            className="rounded px-1 text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
      <td className="px-3 text-end font-mono tabular-nums">
        {formatNumber(Math.max(0, Math.round(row.downtime_hours)))}
      </td>
      <td className="px-3">
        <div className="flex items-center gap-2">
          <div
            className="h-2 min-w-[90px] flex-1 overflow-hidden rounded bg-surface-3"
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
      <td className="px-3 text-end font-mono tabular-nums">
        {row.failure_cost == null ? "—" : formatCurrency(row.failure_cost)}
      </td>
      <td className="px-3 text-end font-mono tabular-nums">
        {row.mtbf_hours == null ? "—" : formatNumber(Math.round(row.mtbf_hours))}
      </td>
      <td className="px-3 text-end font-mono tabular-nums">
        {row.mttr_hours == null ? "—" : formatDecimal(row.mttr_hours, 1)}
      </td>
      <td className="px-3">
        {row.last_study_id != null ? (
          <button
            type="button"
            className="min-h-9 text-start text-sm font-medium text-primary underline underline-offset-2"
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
      <td className="px-3">
        <StatusChip
          tone={toneOf(RELIABILITY_DATA_QUALITY_TONE, row.data_quality)}
          label={t(`rams.dataQuality.${row.data_quality}`, { count: row.records_to_check })}
        />
      </td>
      <td className="px-3 text-end">
        <Button
          variant="outline"
          className="h-9"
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
      className="px-3 py-2 text-end"
      aria-sort={on ? (desc ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        className="inline-flex min-h-9 items-center gap-1 uppercase tracking-wide hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onSort(sortKey)}
      >
        {label}
        <Icon className="h-3 w-3" aria-hidden />
      </button>
    </th>
  );
}
