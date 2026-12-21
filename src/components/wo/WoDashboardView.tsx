/**
 * WoDashboardView.tsx
 *
 * KPI cards + distribution charts + trend + entity breakdown.
 * Charts are the shared dataviz cards (ranking, trend, table view, CSV).
 * Phase 2 – Sub-phase 05 – File 04 – Sprint S4.
 */

import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  LineChart,
  ListOrdered,
  PlayCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { useUrgencyScale } from "@/components/common/urgency/use-urgency-scale";
import { ChartCard, DV, Lollipop, TrendChart } from "@/components/dataviz";
import { KpiTile } from "@/components/metrics/KpiTile";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { WoBacklogHeatmap } from "@/components/wo/WoBacklogHeatmap";
import { useFormatters } from "@/hooks/use-formatters";
import { getWoStats } from "@/services/wo-service";
import { isWoLifecycleState } from "@/utils/wo-lifecycle";
import { statusToI18nKey } from "@/utils/wo-status";
import type { WoStatsPayload } from "@shared/ipc-types";

// ── A ranked distribution card ────────────────────────────────────────────────

/** One distribution: ranked lollipops with the share in the table view, exportable as CSV. */
function RankCard({
  testId,
  title,
  exportName,
  rows,
  total,
  highlight = 0,
}: {
  testId: string;
  title: string;
  exportName: string;
  rows: { label: string; value: number }[];
  total: number;
  highlight?: number;
}) {
  const { t: td } = useTranslation("common");
  const { formatNumber, formatDecimal } = useFormatters();
  const height = Math.min(377, Math.max(89, rows.length * 28 + 8));
  return (
    <ChartCard
      testId={testId}
      title={title}
      unit={td("dataviz.count")}
      height={height}
      exportName={exportName}
      state={rows.length === 0 ? "empty" : "ready"}
      views={[
        {
          id: "ranking",
          label: td("dataviz.views.ranking"),
          icon: ListOrdered,
          render: () => (
            <Lollipop
              items={rows}
              unit=""
              height={height}
              highlight={highlight}
              format={(v) => formatNumber(v)}
            />
          ),
        },
      ]}
      table={{
        columns: [
          { key: "label", label: title },
          { key: "count", label: td("dataviz.count"), align: "end" },
          { key: "share", label: "%", align: "end" },
        ],
        rows: rows.map((r) => ({
          label: r.label,
          count: r.value,
          share: total > 0 ? `${formatDecimal((r.value / total) * 100, 1)} %` : "0 %",
        })),
      }}
    />
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export function WoDashboardView({ reloadSignal = 0 }: { reloadSignal?: number }) {
  const { t } = useTranslation("ot");
  const { t: td } = useTranslation("common");
  const { labelOf: urgencyLabel } = useUrgencyScale();
  const [stats, setStats] = useState<WoStatsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { formatNumber, formatDate } = useFormatters();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getWoStats();
      setStats(data);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reloadSignal` is the page Refresh button.
  useEffect(() => {
    void load();
  }, [load, reloadSignal]);

  if (loading && !stats) {
    return <LoadingState label={t("dashboard.loading")} />;
  }

  if (error != null && !stats) {
    return (
      <div className="p-4">
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      </div>
    );
  }

  if (!stats) return null;

  // The heaviest entity is flagged only when it is really heavier than the next one.
  const entityCounts = stats.by_entity.map((e) => e.count).sort((x, y) => y - x);
  const topEntityStandsOut = (entityCounts[0] ?? 0) > (entityCounts[1] ?? 0);

  return (
    <div className="p-4 space-y-6 overflow-y-auto">
      {/* ── Row 1: KPI tiles ──────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiTile
          label={t("dashboard.total")}
          value={formatNumber(stats.total)}
          icon={ClipboardList}
        />
        <KpiTile
          label={t("dashboard.inProgress")}
          value={formatNumber(stats.in_progress)}
          icon={PlayCircle}
        />
        <KpiTile
          label={t("dashboard.completed")}
          value={formatNumber(stats.completed)}
          icon={CheckCircle2}
        />
        <KpiTile
          label={t("dashboard.overdue")}
          value={formatNumber(stats.overdue)}
          icon={AlertTriangle}
          {...(stats.overdue > 0 ? { tone: "danger" as const } : {})}
        />
      </div>

      {/* ── Row 2: Distributions (ranked, readable as a table, exportable) ─────── */}
      <div className="grid md:grid-cols-2 gap-4 md:[&>*:last-child]:col-span-2">
        <RankCard
          testId="wo-status-card"
          title={t("dashboard.statusDistribution")}
          exportName="ot-par-statut"
          total={stats.total}
          rows={stats.by_status.map((d) => ({
            label: t(`status.${statusToI18nKey(d.status)}`),
            value: d.count,
          }))}
        />
        <RankCard
          testId="wo-lifecycle-card"
          title={t("dashboard.lifecycleDistribution")}
          exportName="ot-par-etat"
          total={stats.total}
          rows={stats.by_lifecycle.map((d) => ({
            label: isWoLifecycleState(d.status) ? t(`lifecycle.${d.status}`) : d.status,
            value: d.count,
          }))}
        />
        <RankCard
          testId="wo-urgency-card"
          title={t("dashboard.urgencyDistribution")}
          exportName="ot-par-urgence"
          total={stats.total}
          rows={stats.by_urgency.map((d) => ({
            label: d.urgency ? urgencyLabel(d.urgency) : t("dashboard.noUrgency"),
            value: d.count,
          }))}
        />
      </div>

      {/* ── Row 3: Completion trend ───────────────────────────────── */}
      <ChartCard
        testId="wo-completion-card"
        title={t("dashboard.completionTrend")}
        unit={td("dataviz.count")}
        height={233}
        exportName="ot-cloturees-par-jour"
        state={stats.daily_completed.length === 0 ? "empty" : "ready"}
        views={[
          {
            id: "trend",
            label: td("dataviz.views.trend"),
            icon: LineChart,
            render: () => (
              <TrendChart
                height={233}
                dots={stats.daily_completed.length <= 14}
                yDomain={[0, Math.max(1, ...stats.daily_completed.map((p) => p.count))]}
                yFormat={(v) => formatNumber(Math.round(v))}
                xTicks={stats.daily_completed
                  .map((p, i) => ({ v: i, label: formatDate(p.date) }))
                  .filter(
                    (_, i) => i % Math.max(1, Math.ceil(stats.daily_completed.length / 5)) === 0,
                  )}
                xLabel={(x) => formatDate(stats.daily_completed[x]?.date ?? "")}
                series={[
                  {
                    id: "completed",
                    label: t("dashboard.completionTrend"),
                    color: DV.series[0],
                    points: stats.daily_completed.map((p, i) => ({ x: i, y: p.count })),
                  },
                ]}
              />
            ),
          },
        ]}
        table={{
          columns: [
            { key: "date", label: td("dataviz.period") },
            { key: "count", label: td("dataviz.count"), align: "end" },
          ],
          rows: stats.daily_completed.map((p) => ({ date: formatDate(p.date), count: p.count })),
        }}
      />

      <WoBacklogHeatmap />

      {/* ── Row 4: Backlog by entity (the heaviest one is the attention point) ── */}
      <RankCard
        testId="wo-entity-card"
        title={t("dashboard.backlogByEntity")}
        exportName="ot-par-entite"
        total={stats.by_entity.reduce((n, e) => n + e.count, 0)}
        highlight={topEntityStandsOut ? 1 : 0}
        rows={[...stats.by_entity]
          .sort((x, y) => y.count - x.count)
          .map((d) => ({ label: d.entity, value: d.count }))}
      />
    </div>
  );
}
