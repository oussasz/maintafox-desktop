/**
 * "Indicateurs SMRP" — maintenance management indicators computed in Rust (`analytics::smrp`).
 * Every tile states its formula, period and unit (info button), shows the figures it was computed
 * from, and opens the module behind it. Missing inputs are said plainly, never estimated.
 */
import { ChevronRight, Info } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { homeLinks } from "@/components/dashboard/home/home-links";
import { KeepGreekCase } from "@/components/metrics/KeepGreekCase";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type Tone, mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { listLinks } from "@/lib/list-links";
import { cn } from "@/lib/utils";
import { useWoOpenRuleText } from "@/lib/wo-open-rule";
import type {
  PmComplianceGroup,
  SmrpKpis,
  SmrpMetric,
} from "@/services/analytics-dashboard-service";
import {
  DEFAULT_KPI_STABLE_BELOW,
  OVERVIEW_KPI_REGISTRY_BY_KEY,
  OVERVIEW_KPI_SEMANTIC_KEYS,
  SMRP_KPI_KEYS,
  smrpStableBelow,
  smrpTrendSense,
} from "@shared/overview-kpi-registry";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

export type SmrpDirection = "up-good" | "up-bad" | "neutral";

export interface PointsTrend {
  points: number;
  tone: Tone | null;
}

/**
 * Change between two percentages, in points; `null` without both values. A move below
 * `stablePoints` reads "stable": the band belongs to the indicator's registry entry
 * (`shared/overview-kpi-registry.ts`), never to this screen.
 */
export function pointsTrend(
  current: number | null | undefined,
  previous: number | null | undefined,
  direction: SmrpDirection,
  stablePoints: number,
): PointsTrend | null {
  if (current == null || previous == null) return null;
  const points = current - previous;
  if (Math.abs(points) < stablePoints) return { points: 0, tone: null };
  if (direction === "neutral") return { points, tone: null };
  const good = direction === "up-good" ? points > 0 : points < 0;
  return { points, tone: good ? "success" : "danger" };
}

interface TileProps {
  id: string;
  title: string;
  value: string;
  available: boolean;
  /** Plain-language reason when not available. */
  unavailableText?: string;
  detail?: ReactNode;
  /** What the figure counts (e.g. "en heures"), shown next to the value, not in small print. */
  basis?: string;
  trend?: { label: string; tone: Tone | null } | null;
  formula: string;
  unit: string;
  period: string;
  /** The indicator's "stable" band, already worded (from the KPI registry). */
  stableText?: string;
  onOpen?: () => void;
  openLabel?: string;
}

function SmrpTile({
  id,
  title,
  value,
  available,
  unavailableText,
  detail,
  basis,
  trend,
  formula,
  unit,
  period,
  stableText,
  onOpen,
  openLabel,
}: TileProps) {
  const { t } = useTranslation("reports");
  return (
    <div
      className="flex flex-col rounded-tile border border-surface-border bg-surface-1 p-3 shadow-sm"
      data-testid={`smrp-${id}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h4
          className="min-w-0 truncate text-xs font-medium uppercase tracking-wide text-text-muted"
          title={title}
        >
          <KeepGreekCase text={title} />
        </h4>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="-mr-1 -mt-1 shrink-0 text-text-muted"
              aria-label={t("smrp.definitionAria", { title })}
            >
              <Info aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 text-sm">
            <p className="font-medium text-text-primary">{title}</p>
            <dl className="mt-2 space-y-1.5 text-xs">
              <div>
                <dt className="font-medium text-text-secondary">{t("smrp.formula")}</dt>
                <dd className="text-text-muted">{formula}</dd>
              </div>
              <div>
                <dt className="font-medium text-text-secondary">{t("smrp.period")}</dt>
                <dd className="text-text-muted">{period}</dd>
              </div>
              <div>
                <dt className="font-medium text-text-secondary">{t("smrp.unit")}</dt>
                <dd className="text-text-muted">{unit}</dd>
              </div>
              {stableText ? (
                <div>
                  <dd className="text-text-muted" data-testid={`smrp-${id}-stable-band`}>
                    {stableText}
                  </dd>
                </div>
              ) : null}
            </dl>
          </PopoverContent>
        </Popover>
      </div>
      {available ? (
        <div className="mt-1 flex flex-wrap items-baseline gap-2">
          <span className="font-mono text-2xl font-semibold tabular-nums text-text-primary">
            {value}
          </span>
          {basis ? (
            <span
              className="text-sm font-medium text-text-secondary"
              data-testid={`smrp-${id}-basis`}
            >
              {basis}
            </span>
          ) : null}
          {trend ? (
            <span
              className={cn(
                "rounded-chip border px-2 py-0.5 text-[11px] font-medium",
                trend.tone ? mfTone[trend.tone].chip : mfTone.neutral.chip,
              )}
            >
              {trend.label}
            </span>
          ) : null}
        </div>
      ) : (
        // Not measurable yet: a dash and one line — the full rule stays in the definition.
        <>
          <span className="mt-1 font-mono text-2xl font-semibold tabular-nums text-text-muted">
            —
          </span>
          {unavailableText ? (
            <p className="mt-1 text-xs text-text-muted">{unavailableText}</p>
          ) : null}
        </>
      )}
      {available && detail ? <div className="mt-1 text-xs text-text-muted">{detail}</div> : null}
      {onOpen ? (
        <Button
          type="button"
          variant="link"
          className="mt-auto justify-start px-0 text-xs"
          onClick={onOpen}
        >
          {openLabel ?? t("smrp.open")}
          <ChevronRight className="ml-0.5" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

/** PM compliance by site and by trade (the plan's team): one line per group, worst first. */
function PmBreakdown({
  breakdown,
}: {
  breakdown: { by_site: PmComplianceGroup[]; by_team: PmComplianceGroup[] };
}) {
  const { t } = useTranslation("reports");
  const { formatPercent, formatNumber } = useFormatters();
  const list = (key: "site" | "team", groups: PmComplianceGroup[]) =>
    groups.length === 0 ? null : (
      <div data-testid={`smrp-pm-by-${key}`}>
        <p className="mt-2 font-medium text-text-secondary">{t(`smrp.pmBy.${key}`)}</p>
        <ul className="mt-0.5 space-y-0.5">
          {[...groups]
            .sort((a, b) => (a.compliance_pct ?? 101) - (b.compliance_pct ?? 101))
            .map((g) => (
              <li key={g.id ?? "none"} className="flex justify-between gap-2">
                <span className="truncate">{g.label ?? t(`smrp.pmBy.no_${key}`)}</span>
                <span className="shrink-0 tabular-nums">
                  {g.compliance_pct == null ? "—" : formatPercent(g.compliance_pct)}{" "}
                  <span className="text-text-muted">
                    ({formatNumber(g.on_time_count)}/{formatNumber(g.due_count)})
                  </span>
                </span>
              </li>
            ))}
        </ul>
      </div>
    );
  if (breakdown.by_site.length === 0 && breakdown.by_team.length === 0) return null;
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-text-secondary">{t("smrp.pmBy.toggle")}</summary>
      {list("site", breakdown.by_site)}
      {list("team", breakdown.by_team)}
    </details>
  );
}

export function SmrpIndicatorsSection({
  smrp,
  can = () => true,
}: {
  smrp: SmrpKpis | null;
  /** The user's rights: a tile opens its module only when the user may enter it. */
  can?: (permission: PermissionName) => boolean;
}) {
  const { t } = useTranslation("reports");
  const navigate = useNavigate();
  const woOpenRuleText = useWoOpenRuleText();
  const { formatPercent, formatDecimal, formatNumber, formatDate, formatCurrency } =
    useFormatters();

  if (!smrp) return null;

  const period = t("smrp.periodValue", {
    days: Math.round(smrp.days),
    from: formatDate(smrp.from),
    to: formatDate(smrp.to),
  });
  const pct = (v: number | null | undefined) => (v == null ? "—" : formatPercent(v));
  const hours = (v: number) => t("smrp.hoursValue", { value: formatDecimal(v, 1) });
  /** The "stable" band of a tile, worded from the registry value. */
  const stableTextOf = (points: number) =>
    t("smrp.stableBand", { points: formatDecimal(points, points < 0.1 ? 2 : 1) });
  const trendOf = (m: SmrpMetric, direction: SmrpDirection, stablePoints: number) => {
    const tr = pointsTrend(m.current.value_pct, m.previous.value_pct, direction, stablePoints);
    if (!tr) return null;
    if (tr.points === 0) return { label: t("smrp.trendStable"), tone: null };
    return {
      label: t("smrp.trendPoints", {
        change: `${tr.points > 0 ? "+" : ""}${formatDecimal(tr.points, 1)}`,
      }),
      tone: tr.tone,
    };
  };

  const tiles: ReactNode[] = [];

  if (smrp.schedule_compliance) {
    const m = smrp.schedule_compliance;
    tiles.push(
      <SmrpTile
        key="schedule"
        id="schedule"
        title={t("smrp.schedule.title")}
        value={pct(m.current.value_pct)}
        available={m.current.value_pct != null}
        unavailableText={t("smrp.schedule.none")}
        detail={t("smrp.schedule.detail", {
          done: hours(m.current.numerator),
          total: hours(m.current.denominator),
        })}
        trend={trendOf(
          m,
          smrpTrendSense(SMRP_KPI_KEYS.SCHEDULE_COMPLIANCE),
          smrpStableBelow(SMRP_KPI_KEYS.SCHEDULE_COMPLIANCE),
        )}
        formula={t("smrp.schedule.formula")}
        unit={t("smrp.unitPercent")}
        period={period}
        stableText={stableTextOf(smrpStableBelow(SMRP_KPI_KEYS.SCHEDULE_COMPLIANCE))}
        {...(can(P.PLAN_VIEW)
          ? {
              onOpen: () => navigate(homeLinks.planningWeek),
              openLabel: t("smrp.schedule.openWeek"),
            }
          : {})}
      />,
    );
  }

  if (smrp.work_mix) {
    const mix = smrp.work_mix;
    const basis = mix.basis === "hours" ? t("smrp.mix.basisHours") : t("smrp.mix.basisCount");
    const basisShort =
      mix.basis === "hours" ? t("smrp.mix.basisHoursShort") : t("smrp.mix.basisCountShort");
    const detail = (m: SmrpMetric) =>
      mix.basis === "hours"
        ? t("smrp.mix.detailHours", {
            part: hours(m.current.numerator),
            total: hours(m.current.denominator),
          })
        : t("smrp.mix.detailCount", {
            part: formatNumber(m.current.numerator),
            total: formatNumber(m.current.denominator),
          });
    for (const [key, m, band] of [
      ["planned", mix.planned, SMRP_KPI_KEYS.WORK_MIX_PLANNED],
      ["reactive", mix.reactive, SMRP_KPI_KEYS.WORK_MIX_REACTIVE],
      ["emergency", mix.emergency, SMRP_KPI_KEYS.WORK_MIX_EMERGENCY],
    ] as const) {
      tiles.push(
        <SmrpTile
          key={key}
          id={key}
          title={t(`smrp.mix.${key}.title`)}
          value={pct(m.current.value_pct)}
          available={m.current.value_pct != null}
          unavailableText={t("smrp.mix.none")}
          basis={basisShort}
          detail={
            <>
              {detail(m)}
              <br />
              {basis}
            </>
          }
          trend={trendOf(m, smrpTrendSense(band), smrpStableBelow(band))}
          formula={t(`smrp.mix.${key}.formula`)}
          unit={t("smrp.unitPercent")}
          period={period}
          stableText={stableTextOf(smrpStableBelow(band))}
          {...(can(P.OT_VIEW)
            ? {
                onOpen: () =>
                  navigate(
                    listLinks.workOrders({
                      mix: key,
                      completedFrom: smrp.from,
                      completedTo: smrp.to,
                    }),
                  ),
              }
            : {})}
        />,
      );
    }
  }

  if (smrp.pm_compliance) {
    const m = smrp.pm_compliance;
    // Same figure as the Overview PM compliance: the band is that entry's.
    const pmEntry = OVERVIEW_KPI_REGISTRY_BY_KEY.get(OVERVIEW_KPI_SEMANTIC_KEYS.PM_COMPLIANCE);
    const pmStableBelow = pmEntry?.stableBelow ?? DEFAULT_KPI_STABLE_BELOW;
    const pmTrendSense = pmEntry?.trendSense ?? "neutral";
    tiles.push(
      <SmrpTile
        key="pm"
        id="pm"
        title={t("smrp.pm.title")}
        value={pct(m.current.value_pct)}
        available={m.current.value_pct != null}
        unavailableText={t("smrp.pm.none")}
        detail={
          <>
            {t("smrp.pm.detail", {
              done: formatNumber(m.current.numerator),
              total: formatNumber(m.current.denominator),
            })}
            {smrp.pm_breakdown ? <PmBreakdown breakdown={smrp.pm_breakdown} /> : null}
          </>
        }
        trend={trendOf(m, pmTrendSense, pmStableBelow)}
        formula={t("smrp.pm.formula")}
        unit={t("smrp.unitPercent")}
        period={period}
        stableText={stableTextOf(pmStableBelow)}
        {...(can(P.PM_VIEW) ? { onOpen: () => navigate("/pm") } : {})}
      />,
    );
  }

  if (smrp.backlog) {
    const b = smrp.backlog;
    const weeks = (v: number | null) =>
      v == null ? "—" : t("smrp.backlog.weeksValue", { value: formatDecimal(v, 1) });
    const change = b.weeks != null && b.previous_weeks != null ? b.weeks - b.previous_weeks : null;
    // The backlog counts one named "open OT" rule: the tile says which and opens the same list.
    const backlogRule = woOpenRuleText(b.open_work_orders_rule);
    tiles.push(
      <SmrpTile
        key="backlog"
        id="backlog"
        title={t("smrp.backlog.title")}
        value={weeks(b.weeks)}
        available={b.weeks != null}
        unavailableText={t("smrp.backlog.noCapacity", { hours: hours(b.backlog_hours) })}
        detail={
          <>
            {t("smrp.backlog.detail", {
              hours: hours(b.backlog_hours),
              count: b.open_work_orders,
              ready: weeks(b.ready_weeks),
            })}
            {backlogRule ? (
              <>
                <br />
                <span title={backlogRule.hint}>{backlogRule.figure}</span>
              </>
            ) : null}
            <br />
            {t("smrp.backlog.capacity", {
              hours: hours(b.weekly_capacity_hours),
              people: b.people_counted,
            })}
            {b.people_without_schedule > 0 ? (
              <>
                <br />
                {t("smrp.backlog.withoutSchedule", { count: b.people_without_schedule })}
              </>
            ) : null}
            {b.by_team.length > 0 ? (
              <>
                <br />
                <span data-testid="smrp-backlog-by-team">
                  {t("smrp.backlog.byTeam", {
                    teams: b.by_team
                      .map((team) =>
                        t("smrp.backlog.teamLine", {
                          team: team.team_name ?? t("smrp.backlog.noTeam"),
                          hours: hours(team.backlog_hours),
                          count: team.work_orders,
                        }),
                      )
                      .join(" · "),
                  })}
                </span>
              </>
            ) : null}
            {b.work_orders_without_estimate > 0 ? (
              <>
                <br />
                {t("smrp.backlog.withoutEstimate", { count: b.work_orders_without_estimate })}
                {b.without_estimate_list.length > 0 ? (
                  <>
                    {" : "}
                    <span data-testid="smrp-backlog-unestimated">
                      {b.without_estimate_list.map((w) => `${w.code} ${w.title}`.trim()).join(", ")}
                      {b.work_orders_without_estimate > b.without_estimate_list.length ? ", …" : ""}
                    </span>
                  </>
                ) : null}
              </>
            ) : null}
          </>
        }
        trend={
          change == null
            ? null
            : Math.abs(change) < 0.05
              ? { label: t("smrp.trendStable"), tone: null }
              : {
                  label: t("smrp.backlog.trend", {
                    change: `${change > 0 ? "+" : ""}${formatDecimal(change, 1)}`,
                  }),
                  tone: null,
                }
        }
        formula={t("smrp.backlog.formula")}
        unit={t("smrp.backlog.unit")}
        period={t("smrp.backlog.period")}
        {...(backlogRule && can(P.OT_VIEW)
          ? { onOpen: () => navigate(listLinks.workOrders({ scope: backlogRule.scope })) }
          : {})}
      />,
    );
  }

  if (smrp.cost_to_rav) {
    const c = smrp.cost_to_rav;
    const tr = pointsTrend(
      c.value_pct,
      c.previous_value_pct,
      smrpTrendSense(SMRP_KPI_KEYS.COST_TO_RAV),
      smrpStableBelow(SMRP_KPI_KEYS.COST_TO_RAV),
    );
    tiles.push(
      <SmrpTile
        key="rav"
        id="rav"
        title={t("smrp.rav.title")}
        value={c.value_pct == null ? "—" : formatPercent(c.value_pct)}
        available={c.value_pct != null}
        unavailableText={t("smrp.rav.needsValue", {
          valued: c.assets_with_value,
          total: c.assets_total,
        })}
        detail={
          c.value_pct == null
            ? undefined
            : t("smrp.rav.detail", {
                cost: formatCurrency(c.annualized_cost),
                rav: formatCurrency(c.replacement_value_total),
                valued: c.assets_with_value,
                total: c.assets_total,
              })
        }
        trend={
          tr == null
            ? null
            : tr.points === 0
              ? { label: t("smrp.trendStable"), tone: null }
              : {
                  label: t("smrp.trendPoints", {
                    change: `${tr.points > 0 ? "+" : ""}${formatDecimal(tr.points, 2)}`,
                  }),
                  tone: tr.tone,
                }
        }
        formula={t("smrp.rav.formula")}
        unit={t("smrp.unitPercentYear")}
        period={period}
        stableText={stableTextOf(smrpStableBelow(SMRP_KPI_KEYS.COST_TO_RAV))}
        {...(can(P.EQ_VIEW) ? { onOpen: () => navigate("/equipment") } : {})}
        openLabel={c.value_pct == null ? t("smrp.rav.openAssets") : t("smrp.open")}
      />,
    );
  }

  if (tiles.length === 0) return null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base font-medium">{t("smrp.title")}</CardTitle>
        <p className="text-xs text-text-muted">{t("smrp.subtitle", { period })}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{tiles}</div>
        <p className="text-xs text-text-muted">{t("smrp.wrenchTime")}</p>
      </CardContent>
    </Card>
  );
}
