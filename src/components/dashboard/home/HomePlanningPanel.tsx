/**
 * Planner panel (`get_home_planning`): the schedule backlog by readiness, this week's committed
 * load against the crews' capacity, and SMRP schedule compliance — the planning module's figures.
 */
import { CalendarRange } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { type HomePeriod, getHomePlanning } from "@/services/home-service";
import { refreshBacklogBeforeReading } from "@/services/planning-backlog";
import type { HomePlanning } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import {
  HomeFigure,
  HomeNote,
  HomePanel,
  HomeSection,
  usePanelLoad,
  HOME_FIGURES_GRID,
  HOME_SECTIONS_GRID,
} from "./HomeParts";
import { homeLinks } from "./home-links";

const BLOCKER_DIMENSIONS = ["parts", "skills", "permits", "windows", "prerequisites"] as const;

export function HomePlanningPanel({ refreshSignal = 0 }: { refreshSignal?: number }) {
  const { t } = useTranslation("dashboard");
  const [period, setPeriod] = useState<HomePeriod>(7);
  const { can } = usePermissions();
  const canRefreshBacklog = can(P.PLAN_EDIT);
  // One recalculation per load of the page: a change of period only reads again.
  const recalculation = useRef<{ signal: number; done: Promise<void> } | null>(null);
  const load = useCallback(async () => {
    if (canRefreshBacklog) {
      if (recalculation.current?.signal !== refreshSignal) {
        recalculation.current = { signal: refreshSignal, done: refreshBacklogBeforeReading() };
      }
      await recalculation.current.done;
    }
    return getHomePlanning(period);
  }, [period, canRefreshBacklog, refreshSignal]);
  const state = usePanelLoad<HomePlanning>(load, refreshSignal);
  return (
    <HomePanel
      icon={CalendarRange}
      title={t("home.planning.title")}
      subtitle={t("home.planning.subtitle")}
      period={period}
      onPeriodChange={setPeriod}
      state={state}
      testId="home-planning"
    >
      {state.data ? <PlanningBody data={state.data} /> : null}
    </HomePanel>
  );
}

function PlanningBody({ data }: { data: HomePlanning }) {
  const { t } = useTranslation("dashboard");
  const { formatNumber, formatDecimal, formatPercent, formatDate } = useFormatters();
  const { backlog, week, schedule_compliance: sc } = data;
  const hours = (v: number) => t("home.hours", { value: formatDecimal(v, 1) });

  return (
    <div className={HOME_SECTIONS_GRID}>
      <HomeSection
        title={t("home.planning.backlog.title")}
        definitions={[
          { label: t("home.planning.backlog.ready"), text: t("home.def.backlogReady") },
          { label: t("home.planning.backlog.blocked"), text: t("home.def.backlogBlocked") },
        ]}
        openLabel={t("home.open.planning")}
        openTo={homeLinks.planning}
      >
        <div className={HOME_FIGURES_GRID}>
          <HomeFigure
            label={t("home.planning.backlog.ready")}
            value={formatNumber(backlog.ready)}
            to={homeLinks.planning}
          />
          <HomeFigure
            label={t("home.planning.backlog.blocked")}
            value={formatNumber(backlog.blocked)}
            tone={backlog.blocked > 0 ? "warning" : undefined}
            to={homeLinks.planning}
          />
        </div>
        {backlog.blocked_by.length > 0 ? (
          <ul className="flex flex-wrap gap-f5" aria-label={t("home.planning.backlog.blockedBy")}>
            {BLOCKER_DIMENSIONS.map((dim) => {
              const c = backlog.blocked_by.find((b) => b.dimension === dim);
              if (!c) return null;
              return (
                <li
                  key={dim}
                  className="rounded-control border border-surface-border px-f8 py-f3 text-xs text-text-secondary"
                >
                  {t(`home.planning.blocker.${dim}`)} · {formatNumber(c.count)}
                </li>
              );
            })}
          </ul>
        ) : null}
        {backlog.truncated ? (
          <HomeNote tone="info">
            {t("home.planning.backlog.truncated", { count: backlog.candidates })}
          </HomeNote>
        ) : null}
      </HomeSection>

      <HomeSection
        title={
          week
            ? t("home.planning.week.title", {
                from: formatDate(week.week_start),
                to: formatDate(week.week_end),
              })
            : t("home.planning.week.titleNoWeek")
        }
        definitions={[
          { label: t("home.planning.week.load"), text: t("home.def.weekLoad") },
          { label: t("home.planning.week.overtime"), text: t("home.def.weekOvertime") },
        ]}
        openLabel={t("home.open.planningWeek")}
        openTo={homeLinks.planningWeek}
      >
        {week == null ? (
          <HomeNote tone="warning">
            {t(`home.planning.week.unavailable.${data.week_unavailable ?? "WEEK_NOT_FROZEN"}`)}
          </HomeNote>
        ) : (
          <>
            <div className={HOME_FIGURES_GRID}>
              <HomeFigure
                label={t("home.planning.week.load")}
                value={
                  week.load_pct == null
                    ? t("home.planning.week.noCapacity")
                    : formatPercent(week.load_pct)
                }
                hint={t("home.planning.week.hoursOf", {
                  baseline: hours(week.baseline_hours),
                  available: hours(week.available_hours),
                })}
                tone={week.relies_on_overtime ? "warning" : undefined}
              />
              <HomeFigure
                label={t("home.planning.week.overtime")}
                value={hours(week.overtime_hours)}
              />
            </div>
            {week.relies_on_overtime ? (
              <HomeNote tone="warning">{t("home.planning.week.reliesOnOvertime")}</HomeNote>
            ) : null}
            {week.weeks_awaiting_approval > 0 ? (
              <HomeNote
                tone="warning"
                link={{ to: homeLinks.planningWeek, label: t("home.planning.week.toApprove") }}
              >
                {t("home.planning.week.awaitingApproval", { count: week.weeks_awaiting_approval })}
              </HomeNote>
            ) : null}
            {week.sites_not_frozen > 0 ? (
              <HomeNote tone="info">
                {t("home.planning.week.sitesNotFrozen", { count: week.sites_not_frozen })}
              </HomeNote>
            ) : null}
          </>
        )}
      </HomeSection>

      <HomeSection
        title={t("home.planning.compliance.title")}
        definitions={[
          { label: t("home.planning.compliance.title"), text: t("home.def.scheduleCompliance") },
        ]}
        openLabel={t("home.open.planningWeek")}
        openTo={homeLinks.planningWeek}
      >
        {sc.value_pct == null ? (
          // No frozen week ended yet: a dash and one line, never "0,0 h sur 0,0 h".
          <HomeFigure
            label={t("home.planning.compliance.value")}
            value="—"
            hint={t(
              `home.planning.compliance.unavailable.${sc.unavailable ?? "NO_FROZEN_BASELINE"}`,
              { count: sc.period_days },
            )}
          />
        ) : (
          <>
            <HomeFigure
              label={t("home.planning.compliance.value")}
              value={formatPercent(sc.value_pct)}
              hint={t("home.planning.compliance.hint", {
                done: hours(sc.done_hours),
                scheduled: hours(sc.scheduled_hours),
                count: sc.period_days,
              })}
            />
            {sc.released_jobs > 0 ? (
              <HomeNote tone="info">
                {t("home.planning.compliance.released", { count: sc.released_jobs })}
              </HomeNote>
            ) : null}
          </>
        )}
      </HomeSection>
    </div>
  );
}
