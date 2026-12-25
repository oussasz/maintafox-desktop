/**
 * Fleet figures of the reliability (RAMS) screens: the indicator strip (availability, MTBF, MTTR,
 * repair hours, failures, data quality — the live `fleet_kpis` calculation, definitions in the
 * hints) and the same figures per equipment class, since a fleet MTBF mixing pumps and conveyors
 * says little on its own.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { DataTable } from "@/components/data/DataTable";
import { KpiTile } from "@/components/metrics/KpiTile";
import { RAMS_PATH, type RamsScope } from "@/components/reliability/rams-nav";
import { RamsCallout, RamsCard } from "@/components/reliability/study/rams-ui";
import { useFleetKpiText } from "@/components/reliability/use-fleet-kpi-text";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/data-state";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { listLinks } from "@/lib/list-links";
import {
  type FleetKpis,
  type FleetView,
  getReliabilityFleetView,
} from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

interface ClassFigures {
  id: number;
  label: string;
  kpis: FleetKpis;
}

/**
 * The six indicators of the scope, each opening what it counts. Under each value one short line
 * (period, hours basis, how many records were left out); the definition and the detail of each
 * exclusion are behind the card's "?".
 */
export function FleetKpiStrip({ view, scope }: { view: FleetView | null; scope: RamsScope }) {
  const { t } = useTranslation("reliability");
  const fleetText = useFleetKpiText();
  const { formatNumber, formatDecimal } = useFormatters();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const { period, orgNodeId, classId } = scope;
  const k = view?.kpis;
  const basisHint = fleetText.basis(k);
  const basisShort =
    k == null
      ? null
      : k.calendar_basis_count === 0
        ? t("rams.fleet.basisShort.operating")
        : k.operating_basis_count === 0
          ? t("rams.fleet.basisShort.calendar")
          : t("rams.fleet.basisShort.mixed", {
              operating: k.operating_basis_count,
              calendar: k.calendar_basis_count,
            });
  const hours = (v: number | null | undefined) => (v == null ? "—" : formatNumber(Math.round(v)));
  const periodLabel = t("rams.fleet.periodMonths", { count: scope.months });
  const exclusions = fleetText.exclusions;
  /** Short line under a value, and the full definition with each exclusion for its "?". */
  const explain = (
    definition: string,
    excluded: readonly (readonly [string, number])[],
    short: readonly (string | null)[],
    rate = true,
    notes: readonly string[] = [],
  ) => {
    const left = excluded.reduce((n, [, c]) => n + c, 0);
    return {
      hint:
        rate && k?.window_too_short
          ? fleetText.tooShort()
          : rate && k?.observation_too_short
            ? fleetText.availableFrom(k.rates_available_from)
            : [...short, left > 0 ? t("rams.kpi.excludedShort", { count: left }) : null]
                .filter((x): x is string => x != null && x !== "")
                .join(" · "),
      help: (
        <>
          <p>{definition}</p>
          {notes.map((x) => (
            <p key={x}>{x}</p>
          ))}
          {exclusions(excluded).map((x) => (
            <p key={x}>{x}</p>
          ))}
        </>
      ),
    };
  };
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
    // Three by three (labels never cut), six on one row on wide screens; same height, values aligned.
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 min-[1700px]:grid-cols-6">
      <KpiTile
        label={t("rams.kpi.short.availability")}
        fullLabel={t("rams.kpi.availabilityOf", { scope: scopeLabel })}
        formula={t("rams.kpi.formula.availability")}
        value={
          k?.availability_operational == null
            ? "—"
            : formatDecimal(k.availability_operational * 100, 1)
        }
        unit="%"
        {...explain(
          t("rams.kpi.availabilityHint", { period: periodLabel, basis: basisHint }),
          [],
          [periodLabel, basisShort],
          true,
          fleetText.observedNotes(k),
        )}
      />
      <KpiTile
        label={t("rams.kpi.mtbf")}
        formula={t("rams.kpi.formula.mtbf")}
        value={hours(k?.mtbf_hours)}
        unit="h"
        {...explain(
          t("rams.kpi.mtbfHint", { period: periodLabel, basis: basisHint }),
          [
            ["opening", k?.mtbf_excluded_opening ?? 0],
            ["outsideService", k?.mtbf_excluded_outside_service ?? 0],
            ["missingDate", k?.mtbf_excluded_missing_date ?? 0],
          ],
          [periodLabel, basisShort],
          true,
          fleetText.observedNotes(k),
        )}
      />
      <KpiTile
        label={t("rams.kpi.mttr")}
        formula={t("rams.kpi.formula.mttr")}
        value={k?.mttr_hours == null ? "—" : formatDecimal(k.mttr_hours, 1)}
        unit="h"
        {...explain(
          t("rams.kpi.mttrHint", { period: periodLabel }),
          [
            ["failedAt", k?.restore_excluded_missing_failed_at ?? 0],
            ["restoredAt", k?.restore_excluded_missing_restored_at ?? 0],
            ["inconsistent", k?.restore_excluded_inconsistent ?? 0],
          ],
          [periodLabel, t("rams.fleet.basisShort.clock")],
        )}
      />
      <KpiTile
        label={t("rams.kpi.short.repair")}
        fullLabel={t("rams.kpi.repair")}
        formula={t("rams.kpi.formula.repair")}
        value={
          k?.mean_active_repair_hours == null ? "—" : formatDecimal(k.mean_active_repair_hours, 1)
        }
        unit="h"
        {...explain(
          t("rams.kpi.repairHint", { period: periodLabel }),
          [["repairHours", k?.repair_excluded_missing_hours ?? 0]],
          [periodLabel],
        )}
      />
      <KpiTile
        label={t("rams.kpi.failures")}
        formula={t("rams.kpi.formula.failures")}
        value={formatNumber(k?.failure_count ?? 0)}
        {...explain(
          t("rams.kpi.failuresHint", {
            period: periodLabel,
            hours: formatNumber(Math.max(0, Math.round(k?.downtime_hours ?? 0))),
          }),
          [],
          [
            periodLabel,
            t("rams.kpi.downtimeShort", {
              hours: formatNumber(Math.max(0, Math.round(k?.downtime_hours ?? 0))),
            }),
          ],
          false,
        )}
        {...(can(P.OT_VIEW) && (k?.failure_count ?? 0) > 0
          ? { onOpen: () => navigate(failuresHref) }
          : {})}
      />
      <KpiTile
        label={t("rams.kpi.dataQuality")}
        formula={t("rams.kpi.formula.dataQuality")}
        value={k?.data_quality == null ? "—" : formatDecimal(k.data_quality * 100, 0)}
        {...(k?.data_quality == null ? {} : { unit: "%" })}
        {...(k?.data_quality != null && k.data_quality < 0.8 ? { tone: "warning" as const } : {})}
        {...explain(
          t("rams.kpi.dataQualityHint", {
            period: periodLabel,
            mode: k?.records_missing_mode ?? 0,
            cause: k?.records_missing_cause ?? 0,
            mechanism: k?.records_missing_mechanism ?? 0,
          }),
          [],
          [
            periodLabel,
            // One short line: the missing codings in total (the mechanism is optional); the split is
            // behind the "?".
            t("rams.kpi.dataQualityShort", {
              count: (k?.records_missing_mode ?? 0) + (k?.records_missing_cause ?? 0),
            }),
          ],
          false,
        )}
        onOpen={() => navigate(scope.href(RAMS_PATH.dataQuality))}
      />
    </div>
  );
}

/** The fleet figures of each equipment class of the scope (one class chosen: that one). */
export function ClassFiguresTable({ view, scope }: { view: FleetView; scope: RamsScope }) {
  const { t } = useTranslation("reliability");
  const fleetText = useFleetKpiText();
  const { formatNumber, formatDecimal, formatPercent } = useFormatters();
  const { period, orgNodeId, classId } = scope;
  const [byClass, setByClass] = useState<ClassFigures[] | null>(null);
  const hours = (v: number | null | undefined) => (v == null ? "—" : formatNumber(Math.round(v)));
  const classes = view.equipment_classes;

  useEffect(() => {
    let cancelled = false;
    setByClass(null);
    const base = { period_start: period.start, period_end: period.end, org_node_id: orgNodeId };
    void Promise.all(
      classes
        .filter((c) => classId == null || c.id === classId)
        .map(async (c) => ({
          id: c.id,
          label: c.label,
          kpis: (await getReliabilityFleetView({ ...base, equipment_class_id: c.id, limit: 1 }))
            .kpis,
        })),
    )
      .then((figures) => {
        if (!cancelled) setByClass(figures.filter((f) => f.kpis.equipment_count > 0));
      })
      .catch(() => {
        // The global IPC toast reports the failure.
        if (!cancelled) setByClass([]);
      });
    return () => {
      cancelled = true;
    };
  }, [classes, period, orgNodeId, classId]);

  const numeric = { className: "text-end font-mono tabular-nums" };
  const columns: ColumnDef<ClassFigures>[] = [
    {
      id: "class",
      header: t("rams.fleet.colClass"),
      enableSorting: false,
      meta: { grow: true, growMinClass: "min-w-[10rem]" },
      cell: ({ row }) => (
        <Button
          variant="link"
          size="compact"
          className="px-0"
          title={t("rams.indicators.filterClass", { label: row.original.label })}
          onClick={() => scope.setClassId(row.original.id)}
        >
          {row.original.label}
        </Button>
      ),
    },
    {
      id: "assets",
      header: t("rams.indicators.colAssets"),
      enableSorting: false,
      meta: numeric,
      cell: ({ row }) => formatNumber(row.original.kpis.equipment_count),
    },
    {
      id: "failures",
      header: t("rams.fleet.colFailures"),
      enableSorting: false,
      meta: numeric,
      cell: ({ row }) => formatNumber(row.original.kpis.failure_count),
    },
    {
      id: "mtbf",
      header: t("rams.fleet.colMtbf"),
      enableSorting: false,
      meta: numeric,
      cell: ({ row }) => {
        const k = row.original.kpis;
        const leftOut = fleetText.leftOut(k.mtbf_excluded_opening);
        const notes = [
          ...fleetText.observedNotes(k),
          ...fleetText.exclusions([["opening", k.mtbf_excluded_opening]]),
        ];
        return (
          <span title={notes.join(" · ")}>
            {k.observation_too_short ? (
              <span className="ms-auto block w-44 whitespace-normal font-sans text-xs text-text-muted">
                {fleetText.availableFrom(k.rates_available_from)}
              </span>
            ) : (
              hours(k.mtbf_hours)
            )}
            {leftOut == null ? null : (
              <span className="block whitespace-nowrap font-sans text-xs text-text-muted">
                {leftOut}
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
      meta: numeric,
      cell: ({ row }) =>
        row.original.kpis.window_too_short || row.original.kpis.mttr_hours == null
          ? "—"
          : formatDecimal(row.original.kpis.mttr_hours, 1),
    },
    {
      id: "availability",
      header: t("rams.indicators.colAvailability"),
      enableSorting: false,
      cell: ({ row }) => {
        const ao = row.original.kpis.availability_operational;
        return ao == null || row.original.kpis.window_too_short ? (
          <span className="text-text-muted">—</span>
        ) : (
          <div className="flex items-center gap-f8">
            <div className="h-2 min-w-[90px] flex-1 overflow-hidden rounded-full bg-surface-3">
              <span
                className="block h-full bg-primary"
                style={{ width: `${Math.round(ao * 100)}%` }}
              />
            </div>
            <span className="w-14 shrink-0 text-end font-mono text-xs tabular-nums text-text-secondary">
              {formatPercent(ao * 100)}
            </span>
          </div>
        );
      },
    },
  ];

  return (
    <RamsCard
      title={t("rams.indicators.byClassTitle")}
      help={t("rams.indicators.byClassHint")}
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
        <DataTable
          columns={columns}
          data={byClass}
          density="compact"
          paginated={false}
          scrollLabel={t("rams.indicators.byClassTitle")}
        />
      )}
    </RamsCard>
  );
}
