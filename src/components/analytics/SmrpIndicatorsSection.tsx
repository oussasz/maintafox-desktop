/**
 * "Indicateurs SMRP" — maintenance management indicators computed in Rust (`analytics::smrp`).
 * Each tile shows the figure, its unit and one verdict line (the trend); its formula, period,
 * unit, stable band and the figures it was computed from sit behind the tile's "?", and the tile
 * opens the module behind it. Missing inputs are said plainly, never estimated.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { homeLinks } from "@/components/dashboard/home/home-links";
import { KpiTile } from "@/components/metrics/KpiTile";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { HelpHint } from "@/components/ui/help-hint";
import { mfLayout } from "@/design-system/tokens";
import type { Tone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { listLinks } from "@/lib/list-links";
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

/** One labelled block of a tile's help. */
function HelpRow({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="font-medium text-text-secondary">{term}</dt>
      <dd className="text-text-muted">{children}</dd>
    </div>
  );
}

interface TileProps {
  id: string;
  title: string;
  /** The indicator's full name when `title` is a short form (tooltip, help, screen readers). */
  fullTitle?: string;
  value: string;
  /** Shown next to the value: the unit, or what the figure counts (e.g. "en heures"). */
  unit?: string;
  available: boolean;
  /** One short line when not available; the full reason goes to `unavailableHelp`. */
  unavailableText?: string;
  unavailableHelp?: string;
  /** One short line shown when there is no trend to show (e.g. no previous period). */
  hint?: string;
  /** The figures the value was computed from: in the help. */
  figures?: ReactNode;
  trend?: { label: string; tone: Tone | null } | null;
  formula: string;
  /** The unit, worded in full: in the help. */
  unitText: string;
  period: string;
  /** The indicator's "stable" band, already worded (from the KPI registry). */
  stableText?: string;
  onOpen?: () => void;
  openLabel?: string;
}

function SmrpTile({
  id,
  title,
  fullTitle,
  value,
  unit,
  available,
  unavailableText,
  unavailableHelp,
  hint,
  figures,
  trend,
  formula,
  unitText,
  period,
  stableText,
  onOpen,
  openLabel,
}: TileProps) {
  const { t } = useTranslation("reports");
  const help = (
    <dl className="grid gap-f5 text-xs">
      {!available && unavailableHelp ? (
        <dd className="text-text-muted">{unavailableHelp}</dd>
      ) : null}
      <HelpRow term={t("smrp.formula")}>{formula}</HelpRow>
      {available && figures ? <HelpRow term={t("smrp.figures")}>{figures}</HelpRow> : null}
      <HelpRow term={t("smrp.period")}>{period}</HelpRow>
      <HelpRow term={t("smrp.unit")}>{unitText}</HelpRow>
      {stableText ? (
        <dd className="text-text-muted" data-testid={`smrp-${id}-stable-band`}>
          {stableText}
        </dd>
      ) : null}
    </dl>
  );
  const subLine = available ? (trend ? undefined : hint) : unavailableText;
  return (
    <div className="h-full" data-testid={`smrp-${id}`}>
      <KpiTile
        label={title}
        {...(fullTitle ? { fullLabel: fullTitle } : {})}
        value={available ? value : "—"}
        {...(available && unit ? { unit } : {})}
        {...(subLine ? { hint: subLine } : {})}
        trend={available ? (trend ?? null) : null}
        help={help}
        {...(onOpen ? { onOpen, openLabel: openLabel ?? t("smrp.open") } : {})}
      />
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
        <p className="mt-f5 font-medium text-text-secondary">{t(`smrp.pmBy.${key}`)}</p>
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
    <>
      {list("site", breakdown.by_site)}
      {list("team", breakdown.by_team)}
    </>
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
    const detail = t("smrp.schedule.detail", {
      done: hours(m.current.numerator),
      total: hours(m.current.denominator),
    });
    tiles.push(
      <SmrpTile
        key="schedule"
        id="schedule"
        title={t("smrp.schedule.title")}
        value={pct(m.current.value_pct)}
        available={m.current.value_pct != null}
        unavailableText={t("smrp.schedule.noneShort")}
        unavailableHelp={t("smrp.schedule.none")}
        hint={t("smrp.schedule.detailShort", {
          done: hours(m.current.numerator),
          total: hours(m.current.denominator),
        })}
        figures={detail}
        trend={trendOf(
          m,
          smrpTrendSense(SMRP_KPI_KEYS.SCHEDULE_COMPLIANCE),
          smrpStableBelow(SMRP_KPI_KEYS.SCHEDULE_COMPLIANCE),
        )}
        formula={t("smrp.schedule.formula")}
        unitText={t("smrp.unitPercent")}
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
          unit={basisShort}
          available={m.current.value_pct != null}
          unavailableText={t("smrp.mix.none")}
          hint={detail(m)}
          figures={
            <>
              {detail(m)}
              <br />
              {basis}
            </>
          }
          trend={trendOf(m, smrpTrendSense(band), smrpStableBelow(band))}
          formula={t(`smrp.mix.${key}.formula`)}
          unitText={t("smrp.unitPercent")}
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
    const detail = t("smrp.pm.detail", {
      done: formatNumber(m.current.numerator),
      total: formatNumber(m.current.denominator),
    });
    tiles.push(
      <SmrpTile
        key="pm"
        id="pm"
        title={t("smrp.pm.title")}
        value={pct(m.current.value_pct)}
        available={m.current.value_pct != null}
        unavailableText={t("smrp.pm.noneShort")}
        unavailableHelp={t("smrp.pm.none")}
        hint={detail}
        figures={
          <>
            {detail}
            {smrp.pm_breakdown ? <PmBreakdown breakdown={smrp.pm_breakdown} /> : null}
          </>
        }
        trend={trendOf(m, pmTrendSense, pmStableBelow)}
        formula={t("smrp.pm.formula")}
        unitText={t("smrp.unitPercent")}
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
    // The backlog counts one named "open OT" rule: the help says which and the tile opens the
    // same list.
    const backlogRule = woOpenRuleText(b.open_work_orders_rule);
    tiles.push(
      <SmrpTile
        key="backlog"
        id="backlog"
        title={t("smrp.backlog.title")}
        value={b.weeks == null ? "—" : formatDecimal(b.weeks, 1)}
        unit={t("smrp.backlog.weeksUnit")}
        available={b.weeks != null}
        unavailableText={t("smrp.backlog.noCapacityShort", { hours: hours(b.backlog_hours) })}
        unavailableHelp={t("smrp.backlog.noCapacity", { hours: hours(b.backlog_hours) })}
        hint={t("smrp.backlog.detailShort", { count: b.open_work_orders })}
        figures={
          <span className="grid gap-f3">
            <span>
              {t("smrp.backlog.detail", {
                hours: hours(b.backlog_hours),
                count: b.open_work_orders,
                ready: weeks(b.ready_weeks),
              })}
            </span>
            {backlogRule ? (
              <span>
                {backlogRule.figure} — {backlogRule.hint}
              </span>
            ) : null}
            <span>
              {t("smrp.backlog.capacity", {
                hours: hours(b.weekly_capacity_hours),
                people: b.people_counted,
              })}
            </span>
            {b.people_without_schedule > 0 ? (
              <span>{t("smrp.backlog.withoutSchedule", { count: b.people_without_schedule })}</span>
            ) : null}
            {b.by_team.length > 0 ? (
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
            ) : null}
            {b.work_orders_without_estimate > 0 ? (
              <span>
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
              </span>
            ) : null}
          </span>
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
        unitText={t("smrp.backlog.unit")}
        period={t("smrp.backlog.period")}
        {...(backlogRule && can(P.OT_VIEW)
          ? {
              onOpen: () => navigate(listLinks.workOrders({ scope: backlogRule.scope })),
              openLabel: t("smrp.backlog.openList", { rule: backlogRule.label }),
            }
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
        title={t("smrp.rav.short")}
        fullTitle={t("smrp.rav.title")}
        value={c.value_pct == null ? "—" : formatPercent(c.value_pct)}
        available={c.value_pct != null}
        unavailableText={t("smrp.rav.valuedShort", {
          valued: c.assets_with_value,
          total: c.assets_total,
        })}
        unavailableHelp={t("smrp.rav.needsValue", {
          valued: c.assets_with_value,
          total: c.assets_total,
        })}
        hint={t("smrp.rav.valuedShort", {
          valued: c.assets_with_value,
          total: c.assets_total,
        })}
        figures={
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
        unitText={t("smrp.unitPercentYear")}
        period={period}
        stableText={stableTextOf(smrpStableBelow(SMRP_KPI_KEYS.COST_TO_RAV))}
        {...(can(P.EQ_VIEW)
          ? {
              onOpen: () => navigate("/equipment"),
              openLabel: c.value_pct == null ? t("smrp.rav.openAssets") : t("smrp.open"),
            }
          : {})}
      />,
    );
  }

  if (tiles.length === 0) return null;

  const title = t("smrp.title");
  return (
    <Card>
      <CardHeader className="pb-2">
        {/* Title, its "?" (what SMRP is, what is not measured) and the period on one row. */}
        <div className="flex min-h-f21 items-center gap-f5">
          <CardTitle className="text-base font-medium">{title}</CardTitle>
          <HelpHint label={title}>
            <p>{t("smrp.subtitle", { period })}</p>
            <p>{t("smrp.wrenchTime")}</p>
          </HelpHint>
          <span className="ms-auto text-xs tabular-nums text-text-muted">{period}</span>
        </div>
      </CardHeader>
      <CardContent>
        <div className={mfLayout.tileRow}>{tiles}</div>
      </CardContent>
    </Card>
  );
}
