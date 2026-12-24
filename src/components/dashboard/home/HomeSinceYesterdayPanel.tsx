/**
 * "Depuis hier" (morning meeting): what broke or was asked in the last 24 hours, the work orders
 * the planning holds back with the reason, and who is at work today. Four short lists, each row
 * and each heading opening the list behind it.
 *
 * No figure of its own: requests (`list_di`), work orders (`list_wo`), the planning backlog
 * (`get_schedule_backlog_snapshot`, recalculated first as the planning page does) and the availability calendar
 * (`list_availability_calendar`) are read as their own screens read them, and only for a user who
 * holds the matching right (`di.view`, `ot.view`, `plan.view`, `per.view`). A source that fails
 * says so; it is never shown as zero.
 */
import { CalendarClock } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { listDis } from "@/services/di-service";
import { listAvailabilityCalendar } from "@/services/personnel-service";
import { BACKLOG_READ_LIMIT, refreshBacklogBeforeReading } from "@/services/planning-backlog";
import { getScheduleBacklogSnapshot } from "@/services/planning-service";
import { getMyAccess } from "@/services/rbac-service";
import { listWos } from "@/services/wo-service";
import { P } from "@shared/rbac/permissions.generated";

import { HomeNote, HomePanel, HomeRecordList, HomeSection, usePanelLoad } from "./HomeParts";
import { homeLinks } from "./home-links";

/** Longest page asked of a list; a full page that is all recent is said to be "at least". */
const PAGE = 100;
const SHOWN = 5;
const DAY_MS = 24 * 3600 * 1000;

interface Row {
  key: string | number;
  code?: string;
  primary: string;
  secondary?: string;
  /** Blocking reasons (planning codes), translated when drawn so the load never depends on `t`. */
  reasonCodes?: string[];
  to: string;
}

type Source = { rows: Row[]; total: number; atLeast: boolean } | "error" | null;

interface SinceData {
  requests: Source;
  failures: Source;
  blocked: Source;
  people: Source;
}

/** Stored instants are UTC, with or without the `T` / `Z` marks. */
function instantMs(raw: string): number {
  const iso = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  return Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
}

function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function guard(run: () => Promise<Source>): Promise<Source> {
  try {
    return await run();
  } catch {
    return "error";
  }
}

export function HomeSinceYesterdayPanel({ refreshSignal = 0 }: { refreshSignal?: number }) {
  const { t } = useTranslation("dashboard");
  const { can } = usePermissions();
  const canDi = can(P.DI_VIEW);
  const canWo = can(P.OT_VIEW);
  const canPlan = can(P.PLAN_VIEW);
  const canRefreshBacklog = can(P.PLAN_EDIT);
  const canPeople = can(P.PER_VIEW);

  const load = useCallback(async (): Promise<SinceData> => {
    const now = new Date();
    const sinceMs = now.getTime() - DAY_MS;
    // Asked a day wider than needed, then cut on the parsed instant (formats differ in storage).
    const askedFrom = new Date(sinceMs - DAY_MS).toISOString();
    const today = localDay(now);
    // The planning backlog and the availability calendar are plant-wide reads (the server checks
    // the right at plant level and answers every site). A person whose right is held on some
    // sites only is refused there, and must not see them here: ask only when it is plant-wide.
    const access = canPlan || canPeople ? await getMyAccess().catch(() => null) : null;
    const plantWide = (perm: string) =>
      access != null && (access.all || access.everywhere.includes(perm));
    // Right held, but where it applies is unknown (the access read failed): say "unavailable",
    // call nothing. Right held on some sites only: leave the section out.
    const planAsk = canPlan && canWo;
    const planPlantWide = planAsk && plantWide(P.PLAN_VIEW);
    const peoplePlantWide = canPeople && plantWide(P.PER_VIEW);
    const planUnknown = planAsk && access == null;
    const peopleUnknown = canPeople && access == null;
    const [requests, failures, blocked, people] = await Promise.all([
      canDi
        ? guard(async () => {
            const page = await listDis({ limit: PAGE, offset: 0 });
            const recent = page.items.filter((d) => instantMs(d.submitted_at) >= sinceMs);
            return {
              rows: recent.slice(0, SHOWN).map((d) => ({
                key: d.id,
                code: d.code,
                primary: d.title,
                ...(d.asset_label ? { secondary: d.asset_label } : {}),
                to: homeLinks.request(d.id),
              })),
              total: recent.length,
              atLeast: recent.length === PAGE,
            };
          })
        : Promise.resolve(null),
      canWo
        ? guard(async () => {
            const page = await listWos({ date_from: askedFrom, limit: PAGE, offset: 0 });
            // Failures = corrective natures (EN 13306), the rule the OT screens use.
            const recent = page.items.filter(
              (w) => instantMs(w.created_at) >= sinceMs && w.nature_code?.startsWith("corrective_"),
            );
            return {
              rows: recent.slice(0, SHOWN).map((w) => ({
                key: w.id,
                code: w.code,
                primary: w.title,
                ...(w.asset_label ? { secondary: w.asset_label } : {}),
                to: homeLinks.workOrder(w.id),
              })),
              total: recent.length,
              atLeast: page.items.length === PAGE,
            };
          })
        : Promise.resolve(null),
      planUnknown
        ? Promise.resolve<Source>("error")
        : planPlantWide
          ? guard(async () => {
              if (canRefreshBacklog) await refreshBacklogBeforeReading();
              const snap = await getScheduleBacklogSnapshot({
                source_type: "work_order",
                readiness_status: "blocked",
                // Blocked work is left out unless asked for (as the planning page asks).
                include_resolved_conflicts: true,
                limit: BACKLOG_READ_LIMIT,
              });
              const reasonsOf = new Map(
                snap.conflict_summary.map((c) => [c.candidate_id, [...new Set(c.blocker_codes)]]),
              );
              const rows = snap.candidates.map((c) => {
                const number = c.source_code ?? `#${c.source_id}`;
                return {
                  key: c.id,
                  ...(c.source_title
                    ? { code: number, primary: c.source_title }
                    : { primary: number }),
                  reasonCodes: reasonsOf.get(c.id) ?? [],
                  to: homeLinks.workOrder(c.source_id),
                };
              });
              return {
                rows: rows.slice(0, SHOWN),
                total: rows.length,
                atLeast: rows.length >= BACKLOG_READ_LIMIT,
              };
            })
          : Promise.resolve(null),
      peopleUnknown
        ? Promise.resolve<Source>("error")
        : peoplePlantWide
          ? guard(async () => {
              const entries = await listAvailabilityCalendar({ date_from: today, date_to: today });
              const working = entries.filter((e) => e.scheduled_minutes > 0);
              const free = working.filter((e) => e.available_minutes > 0 && !e.has_critical_block);
              return {
                rows: free.slice(0, SHOWN).map((e) => ({
                  key: e.personnel_id,
                  primary: e.full_name,
                  ...(e.team_name ? { secondary: e.team_name } : {}),
                  to: homeLinks.personnel,
                })),
                total: free.length,
                // Here "atLeast" carries nothing; the denominator is the people on shift today.
                atLeast: false,
              };
            })
          : Promise.resolve(null),
    ]);
    return { requests, failures, blocked, people };
  }, [canDi, canWo, canPlan, canPeople, canRefreshBacklog]);

  const state = usePanelLoad<SinceData>(load, refreshSignal);

  if (!canDi && !canWo && !(canPlan && canWo) && !canPeople) return null;

  return (
    <HomePanel
      icon={CalendarClock}
      title={t("home.since.title")}
      subtitle={t("home.since.subtitle")}
      state={state}
      testId="home-since-yesterday"
    >
      {state.data ? <SinceBody data={state.data} /> : null}
    </HomePanel>
  );
}

function SinceBody({ data }: { data: SinceData }) {
  const { t } = useTranslation("dashboard");
  const { t: tPlanning } = useTranslation("planning");
  const { formatNumber } = useFormatters();
  const sections: {
    id: keyof SinceData;
    title: string;
    empty: string;
    def: string;
    to: string;
    open: string;
  }[] = [
    {
      id: "failures",
      title: t("home.since.failures.title"),
      empty: t("home.since.failures.empty"),
      def: t("home.since.failures.def"),
      to: homeLinks.workOrders,
      open: t("home.open.workOrders"),
    },
    {
      id: "requests",
      title: t("home.since.requests.title"),
      empty: t("home.since.requests.empty"),
      def: t("home.since.requests.def"),
      to: homeLinks.requests,
      open: t("home.open.requests"),
    },
    {
      id: "blocked",
      title: t("home.since.blocked.title"),
      empty: t("home.since.blocked.empty"),
      def: t("home.since.blocked.def"),
      to: homeLinks.planning,
      open: t("home.open.planning"),
    },
    {
      id: "people",
      title: t("home.since.people.title"),
      empty: t("home.since.people.empty"),
      def: t("home.since.people.def"),
      to: homeLinks.personnel,
      open: t("home.open.personnel"),
    },
  ];
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w != null) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const shown = sections.filter((s) => data[s.id] !== null);
  if (shown.length === 0) return <HomeNote>{t("home.since.noModule")}</HomeNote>;
  const n = shown.length;
  // 1, 2 or 4 columns by the card's own width, never 3; fewer sections than columns fill the row.
  const base = width >= 1000 ? 4 : width >= 560 ? 2 : 1;
  const cols = Math.min(base, n);
  const gridCols = ["", "grid-cols-1", "grid-cols-2", "grid-cols-3", "grid-cols-4"][cols];
  return (
    <div ref={ref} className={`grid items-start gap-f21 ${gridCols}`}>
      {shown.map((s, i) => {
        const src = data[s.id];
        return (
          <HomeSection
            key={s.id}
            {...(cols === 2 && n % 2 === 1 && i === n - 1 ? { className: "col-span-2" } : {})}
            title={s.title}
            definitions={[{ label: s.title, text: s.def }]}
            openLabel={s.open}
            openTo={s.to}
          >
            {src === "error" || src === null ? (
              <HomeNote>{t("home.since.unavailable")}</HomeNote>
            ) : (
              <>
                <p className="font-mono text-figure font-semibold tabular-nums leading-none text-text-primary">
                  {src.atLeast
                    ? t("home.since.atLeast", { n: formatNumber(src.total) })
                    : formatNumber(src.total)}
                </p>
                <HomeRecordList
                  ariaLabel={s.title}
                  emptyText={s.empty}
                  rows={src.rows.map(({ reasonCodes, ...r }) =>
                    reasonCodes
                      ? {
                          ...r,
                          secondary:
                            reasonCodes
                              .map((c) => tPlanning(`blockers.${c}` as never, { defaultValue: c }))
                              .join(", ") || t("home.since.noReason"),
                        }
                      : r,
                  )}
                  total={src.total}
                  moreTo={s.to}
                />
              </>
            )}
          </HomeSection>
        );
      })}
    </div>
  );
}
