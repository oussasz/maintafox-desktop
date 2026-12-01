/**
 * Reliability (RAMS) — indicators: availability, MTBF, MTTR, repair hours, failures and data
 * quality of the scope (EN 13306 / EN 15341 definitions in the hints), then the same figures per
 * equipment class, since a fleet MTBF mixing pumps and conveyors says little on its own.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { KpiTile } from "@/components/metrics/KpiTile";
import {
  RAMS_PATH,
  RamsPageHeader,
  RamsDataTabs,
  RamsScopeBar,
  scopeSearch,
  useRamsScope,
} from "@/components/reliability/rams-nav";
import { RAMS_TABLE_FRAME, RamsCallout, RamsCard } from "@/components/reliability/study/rams-ui";
import { useFleetKpiText } from "@/components/reliability/use-fleet-kpi-text";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { listLinks } from "@/lib/list-links";
import {
  type FleetKpis,
  type FleetView,
  getReliabilityFleetView,
} from "@/services/reliability-study-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

interface ClassFigures {
  id: number;
  label: string;
  kpis: FleetKpis;
}

export function RamsIndicatorsPage() {
  const { t } = useTranslation("reliability");
  const fleetText = useFleetKpiText();
  const { formatNumber, formatDecimal, formatPercent, formatDate, formatTime } = useFormatters();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const scope = useRamsScope();
  const { period, orgNodeId, classId } = scope;
  const [view, setView] = useState<FleetView | null>(null);
  const [byClass, setByClass] = useState<ClassFigures[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [calculatedAt, setCalculatedAt] = useState<string | null>(null);

  const load = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    setError(null);
    const base = { period_start: period.start, period_end: period.end, org_node_id: orgNodeId };
    try {
      const v = await getReliabilityFleetView({ ...base, equipment_class_id: classId, limit: 1 });
      setView(v);
      setCalculatedAt(new Date().toISOString());
      // The same calculation per class (one class chosen: that class only).
      const classes = v.equipment_classes.filter((c) => classId == null || c.id === classId);
      const figures = await Promise.all(
        classes.map(async (c) => ({
          id: c.id,
          label: c.label,
          kpis: (await getReliabilityFleetView({ ...base, equipment_class_id: c.id, limit: 1 }))
            .kpis,
        })),
      );
      setByClass(figures.filter((f) => f.kpis.equipment_count > 0));
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setLoading(false);
    }
  }, [period, orgNodeId, classId]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = async () => {
    if (await load()) {
      pushAppToast({
        title: t("rams.fleet.refreshed", { time: formatTime(new Date().toISOString()) }),
        variant: "success",
      });
    }
  };

  const k = view?.kpis;
  const basisHint = fleetText.basis(k);
  const hours = (v: number | null | undefined) => (v == null ? "—" : formatNumber(Math.round(v)));
  const periodLabel = t("rams.fleet.periodMonths", { count: scope.months });
  const exclusions = fleetText.exclusions;
  const rateHint = (definition: string, excluded: string[]) =>
    k?.window_too_short ? fleetText.tooShort() : [definition, ...excluded].join(" · ");
  const scopeLabel =
    [
      (view?.org_nodes ?? []).find((n) => n.id === orgNodeId)?.label,
      (view?.equipment_classes ?? []).find((c) => c.id === classId)?.label,
    ]
      .filter((x): x is string => x != null)
      .join(" · ") || t("rams.fleet.scopeFleet");
  const failuresHref = listLinks.workOrders({
    ramsFailures: { from: period.start, to: period.end, classId, orgNodeId },
  });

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
          <RamsDataTabs current="indicators" search={scopeSearch(scope)} />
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
          {calculatedAt ? (
            <p className="text-xs text-text-muted" data-testid="rams-calculated-at">
              {t("rams.fleet.calculatedAt", {
                date: formatDate(calculatedAt),
                time: formatTime(calculatedAt),
              })}
            </p>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3">
            <KpiTile
              label={t("rams.kpi.availabilityOf", { scope: scopeLabel })}
              formula={t("rams.kpi.formula.availability")}
              value={
                k?.availability_operational == null
                  ? "—"
                  : formatDecimal(k.availability_operational * 100, 1)
              }
              unit="%"
              hint={rateHint(
                t("rams.kpi.availabilityHint", { period: periodLabel, basis: basisHint }),
                [],
              )}
            />
            <KpiTile
              label={t("rams.kpi.mtbf")}
              formula={t("rams.kpi.formula.mtbf")}
              value={hours(k?.mtbf_hours)}
              unit="h"
              hint={rateHint(
                t("rams.kpi.mtbfHint", { period: periodLabel, basis: basisHint }),
                exclusions([
                  ["outsideService", k?.mtbf_excluded_outside_service ?? 0],
                  ["missingDate", k?.mtbf_excluded_missing_date ?? 0],
                ]),
              )}
            />
            <KpiTile
              label={t("rams.kpi.mttr")}
              formula={t("rams.kpi.formula.mttr")}
              value={k?.mttr_hours == null ? "—" : formatDecimal(k.mttr_hours, 1)}
              unit="h"
              hint={rateHint(
                t("rams.kpi.mttrHint", { period: periodLabel }),
                exclusions([
                  ["failedAt", k?.restore_excluded_missing_failed_at ?? 0],
                  ["restoredAt", k?.restore_excluded_missing_restored_at ?? 0],
                  ["inconsistent", k?.restore_excluded_inconsistent ?? 0],
                ]),
              )}
            />
            <KpiTile
              label={t("rams.kpi.repair")}
              formula={t("rams.kpi.formula.repair")}
              value={
                k?.mean_active_repair_hours == null
                  ? "—"
                  : formatDecimal(k.mean_active_repair_hours, 1)
              }
              unit="h"
              hint={rateHint(
                t("rams.kpi.repairHint", { period: periodLabel }),
                exclusions([["repairHours", k?.repair_excluded_missing_hours ?? 0]]),
              )}
            />
            <KpiTile
              label={t("rams.kpi.failures")}
              formula={t("rams.kpi.formula.failures")}
              value={formatNumber(k?.failure_count ?? 0)}
              hint={t("rams.kpi.failuresHint", {
                period: periodLabel,
                hours: formatNumber(Math.max(0, Math.round(k?.downtime_hours ?? 0))),
              })}
              {...(can(P.OT_VIEW) && (k?.failure_count ?? 0) > 0
                ? { onOpen: () => navigate(failuresHref) }
                : {})}
            />
            <KpiTile
              label={t("rams.kpi.dataQuality")}
              formula={t("rams.kpi.formula.dataQuality")}
              value={k?.data_quality == null ? "—" : formatDecimal(k.data_quality * 100, 0)}
              {...(k?.data_quality == null ? {} : { unit: "%" })}
              {...(k?.data_quality != null && k.data_quality < 0.8
                ? { tone: "warning" as const }
                : {})}
              hint={t("rams.kpi.dataQualityHint", {
                period: periodLabel,
                mode: k?.records_missing_mode ?? 0,
                cause: k?.records_missing_cause ?? 0,
                mechanism: k?.records_missing_mechanism ?? 0,
              })}
              onOpen={() => navigate(scope.href(RAMS_PATH.dataQuality))}
            />
          </div>

          <RamsCard
            title={t("rams.indicators.byClassTitle")}
            subtitle={t("rams.indicators.byClassHint")}
            headingId="rams-by-class"
          >
            {classId == null && (byClass?.length ?? 0) > 1 ? (
              <div className="mb-3">
                <RamsCallout tone="info" title={t("rams.indicators.mixNoteTitle")}>
                  {t("rams.indicators.mixNoteBody")}
                </RamsCallout>
              </div>
            ) : null}
            {byClass == null ? (
              <LoadingState />
            ) : byClass.length === 0 ? (
              <p className="text-sm text-text-muted">{t("rams.fleet.emptyBody")}</p>
            ) : (
              <div className={RAMS_TABLE_FRAME}>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm" aria-labelledby="rams-by-class">
                    <thead>
                      <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colClass")}</th>
                        <th className="px-3 py-2 text-end">{t("rams.indicators.colAssets")}</th>
                        <th className="px-3 py-2 text-end">{t("rams.fleet.colFailures")}</th>
                        <th className="px-3 py-2 text-end">{t("rams.fleet.colMtbf")}</th>
                        <th className="px-3 py-2 text-end">{t("rams.fleet.colMttr")}</th>
                        <th className="px-3 py-2 text-start">
                          {t("rams.indicators.colAvailability")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {byClass.map((c) => {
                        const ao = c.kpis.availability_operational;
                        return (
                          <tr key={c.id} className="h-11 border-t border-surface-border">
                            <td className="px-3">
                              <button
                                type="button"
                                className="min-h-9 text-start font-medium text-primary underline-offset-2 hover:underline"
                                title={t("rams.indicators.filterClass", { label: c.label })}
                                onClick={() => scope.setClassId(c.id)}
                              >
                                {c.label}
                              </button>
                            </td>
                            <td className="px-3 text-end font-mono tabular-nums">
                              {formatNumber(c.kpis.equipment_count)}
                            </td>
                            <td className="px-3 text-end font-mono tabular-nums">
                              {formatNumber(c.kpis.failure_count)}
                            </td>
                            <td className="px-3 text-end font-mono tabular-nums">
                              {c.kpis.window_too_short ? "—" : hours(c.kpis.mtbf_hours)}
                            </td>
                            <td className="px-3 text-end font-mono tabular-nums">
                              {c.kpis.window_too_short || c.kpis.mttr_hours == null
                                ? "—"
                                : formatDecimal(c.kpis.mttr_hours, 1)}
                            </td>
                            <td className="px-3">
                              {ao == null || c.kpis.window_too_short ? (
                                <span className="text-text-muted">—</span>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <div className="h-2 min-w-[90px] flex-1 overflow-hidden rounded bg-surface-3">
                                    <span
                                      className="block h-full bg-primary"
                                      style={{ width: `${Math.round(ao * 100)}%` }}
                                    />
                                  </div>
                                  <span className="w-14 shrink-0 text-end font-mono text-xs tabular-nums text-text-secondary">
                                    {formatPercent(ao * 100)}
                                  </span>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </RamsCard>
        </div>
      )}
    </ModulePageShell>
  );
}
