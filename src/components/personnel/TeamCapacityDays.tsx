/**
 * Real capacity day by day — from the Classes horaires on the site's working days, minus
 * absences, × utilisation (`personnel::capacity`). Team view: hours available for work orders,
 * hours at work, people on shift / absent, the Classe horaire of the day and the planner's
 * overtime ceiling. Person view: Classe horaire, shift, hours and why.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { usePersonnelLists } from "@/components/personnel/use-personnel-lists";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { mfEntityForm } from "@/design-system/tokens";
import { mfTone, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import {
  CAPACITY_MAX_RANGE_DAYS,
  type PersonDayCapacity,
  type TeamDayCapacity,
  getPersonCapacity,
  getTeamCapacity,
} from "@/services/workforce-service";

import {
  CAPACITY_BASIS_TONE,
  DAY_REASON_TONE,
  todayIso,
} from "./qualification/qualification-tones";

/** Days shown by default (two working weeks). */
export const DEFAULT_CAPACITY_DAYS = 14;

function plusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function useDayFormatter() {
  const { i18n } = useTranslation();
  return useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        weekday: "short",
        day: "2-digit",
        month: "2-digit",
        timeZone: "UTC",
      }),
    [i18n.language],
  );
}

/** Hours with at most one decimal, in the app language. */
function useHours() {
  const { formatNumber } = useFormatters();
  return useCallback((n: number) => formatNumber(n, { maximumFractionDigits: 1 }), [formatNumber]);
}

function RangePicker({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  const { t } = useTranslation("personnel");
  const tooLong =
    (new Date(to).getTime() - new Date(from).getTime()) / 86_400_000 >= CAPACITY_MAX_RANGE_DAYS;
  return (
    <div className="flex flex-wrap items-end gap-f8 text-sm">
      <label className="space-y-f3">
        <span className="block text-text-muted">{t("capacityDays.from")}</span>
        <DateField className="w-40" value={from} onChange={(v) => onChange(v, to)} />
      </label>
      <label className="space-y-f3">
        <span className="block text-text-muted">{t("capacityDays.to")}</span>
        <DateField className="w-40" value={to} min={from} onChange={(v) => onChange(from, v)} />
      </label>
      {tooLong || to < from ? (
        <p className={cn("pb-2", mfTone.danger.text)} role="alert">
          {t("capacityDays.rangeInvalid", { max: CAPACITY_MAX_RANGE_DAYS })}
        </p>
      ) : null}
    </div>
  );
}

/** One day of the team's capacity, with whether its members are shown below the table. */
interface DayLine {
  day: TeamDayCapacity;
  label: string;
  expanded: boolean;
}

const END = { className: "text-end" } as const;

export function TeamCapacityDays({ teamId }: { teamId: number }) {
  const { t } = useTranslation("personnel");
  const hours = useHours();
  const dayFmt = useDayFormatter();
  const [from, setFrom] = useState(todayIso());
  const [to, setTo] = useState(plusDays(todayIso(), DEFAULT_CAPACITY_DAYS - 1));
  const [days, setDays] = useState<TeamDayCapacity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (to < from) return;
    setLoading(true);
    setError(null);
    try {
      setDays(await getTeamCapacity(teamId, from, to));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [teamId, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const lines = useMemo<DayLine[]>(
    () =>
      days.map((d) => ({
        day: d,
        label: dayFmt.format(new Date(`${d.day}T00:00:00Z`)),
        expanded: expanded === d.day,
      })),
    [days, dayFmt, expanded],
  );
  const open = lines.find((l) => l.expanded);

  const columns = useMemo<ColumnDef<DayLine>[]>(
    () => [
      {
        id: "day",
        header: t("capacityDays.day"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: l } }) => (
          <Button
            type="button"
            variant="link"
            size="compact"
            className="px-0 font-medium"
            aria-expanded={l.expanded}
            onClick={() => setExpanded((cur) => (cur === l.day.day ? null : l.day.day))}
          >
            {l.label}
          </Button>
        ),
      },
      {
        id: "classe",
        header: t("capacityDays.classe"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => (
          <span className="text-text-secondary">{l.day.schedule_class_label ?? "—"}</span>
        ),
      },
      {
        id: "available",
        header: t("capacityDays.available"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: l } }) => (
          <span className="font-medium tabular-nums">{hours(l.day.available_hours)} h</span>
        ),
      },
      {
        id: "attendance",
        header: t("capacityDays.attendance"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: l } }) => (
          <span className="tabular-nums text-text-muted">{hours(l.day.attendance_hours)} h</span>
        ),
      },
      {
        id: "absent",
        header: t("capacityDays.absentHours"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: l } }) => (
          <span className="tabular-nums text-text-muted">{hours(l.day.absent_hours)} h</span>
        ),
      },
      {
        id: "onShift",
        header: t("capacityDays.onShift"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: l } }) => (
          <span className="tabular-nums">
            {l.day.people_scheduled - l.day.people_absent}/{l.day.people}
          </span>
        ),
      },
      {
        id: "basis",
        header: t("capacityDays.basis"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => (
          <StatusChip
            label={t(`capacityDays.bases.${l.day.basis}`)}
            tone={toneOf(CAPACITY_BASIS_TONE, l.day.basis)}
          />
        ),
      },
      {
        id: "overtime",
        header: t("capacityDays.overtime"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: l } }) => (
          <span className="tabular-nums text-text-muted">
            {l.day.rule_overtime_hours != null ? `${hours(l.day.rule_overtime_hours)} h` : "—"}
          </span>
        ),
      },
    ],
    [t, hours],
  );

  const total = days.reduce((s, d) => s + d.available_hours, 0);

  return (
    <div className="space-y-f13">
      <div className="flex flex-wrap items-end justify-between gap-f8">
        <RangePicker
          from={from}
          to={to}
          onChange={(f, tt) => {
            setFrom(f);
            setTo(tt);
          }}
        />
        <HelpHint label={t("capacityDays.title")} align="end">
          <p>{t("capacityDays.teamIntro")}</p>
        </HelpHint>
      </div>
      {error && days.length === 0 ? (
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      ) : loading && days.length === 0 ? (
        <LoadingState />
      ) : (
        <>
          <p className="text-sm font-medium text-text-primary">
            {t("capacityDays.totalHours", { hours: hours(total) })}
          </p>
          <DataTable
            columns={columns}
            data={lines}
            density="compact"
            paginated={false}
            scrollLabel={t("capacityDays.title")}
            storageKey="team-capacity-days"
          />
          {open ? <DayMembers day={open.day} label={open.label} /> : null}
        </>
      )}
    </div>
  );
}

/** Who works the opened day and for how long, under the table of days. */
function DayMembers({ day, label }: { day: TeamDayCapacity; label: string }) {
  const { t } = useTranslation("personnel");
  const hours = useHours();
  return (
    <section className="space-y-f8 rounded-tile border border-surface-border bg-surface-1 p-f13">
      <h4 className={mfEntityForm.sectionTitle}>{label}</h4>
      {day.members.length === 0 ? (
        <p className="text-sm text-text-muted">{t("capacityDays.noMembers")}</p>
      ) : (
        <ul className="grid gap-f5 sm:grid-cols-2">
          {day.members.map((m) => (
            <li key={m.personnel_id} className="flex items-center justify-between gap-f8 text-sm">
              <span>
                {m.full_name}
                {m.allocation_percent < 100 ? (
                  <span className="ml-f5 text-xs text-text-muted">({m.allocation_percent} %)</span>
                ) : null}
                {m.schedule_class_label ? (
                  <span className="ml-f5 text-xs text-text-muted">
                    ·{" "}
                    {t(`capacityDays.sources.${m.schedule_source ?? "team"}`, {
                      name: m.schedule_class_label,
                    })}
                  </span>
                ) : null}
              </span>
              <span className="flex items-center gap-f8">
                <span className="tabular-nums">{hours(m.available_hours)} h</span>
                <StatusChip
                  label={t(`capacityDays.reasons.${m.reason}`)}
                  tone={toneOf(DAY_REASON_TONE, m.reason)}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function PersonCapacityDays({ personnelId }: { personnelId: number }) {
  const { t } = useTranslation("personnel");
  const hours = useHours();
  // Absence types are named from the plant's list (Données de référence), by exact code.
  const lists = usePersonnelLists();
  const dayFmt = useDayFormatter();
  const from = todayIso();
  const to = plusDays(from, DEFAULT_CAPACITY_DAYS - 1);
  const [days, setDays] = useState<PersonDayCapacity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDays(await getPersonCapacity(personnelId, from, to));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [personnelId, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error && days.length === 0) return <ErrorState error={error} onRetry={() => void load()} />;
  if (loading && days.length === 0) return <LoadingState />;

  return (
    <div className="grid gap-f8 sm:grid-cols-2">
      {days.map((d) => (
        <div
          key={d.day}
          className="flex items-center justify-between gap-2 rounded-tile border border-surface-border px-f8 py-f5 text-sm"
        >
          <span>
            <span className="font-medium">{dayFmt.format(new Date(`${d.day}T00:00:00Z`))}</span>
            {d.schedule_class_label ? (
              <span className="ml-2 text-xs text-text-muted">
                {t(`capacityDays.sources.${d.schedule_source ?? "personal"}`, {
                  name: d.schedule_class_label,
                })}
              </span>
            ) : null}
            {d.shift_start && d.shift_end ? (
              <span className="ml-2 text-xs text-text-muted">
                {d.shift_start}–{d.shift_end}
                {d.break_minutes > 0
                  ? ` ${t("capacityDays.breakShort", { minutes: d.break_minutes })}`
                  : ""}
              </span>
            ) : null}
            {d.work_percent < 100 ? (
              <span className="ml-2 text-xs text-text-muted">
                {t("timetable.exceptions.partTime", { percent: d.work_percent })}
              </span>
            ) : null}
            {d.holiday_label ? (
              <span className="ml-2 text-xs text-text-muted">{d.holiday_label}</span>
            ) : null}
            {d.absence_types.length > 0 ? (
              <span className="ml-2 text-xs text-text-muted">
                {d.absence_types.map((a) => lists.text("absence_types", a)).join(", ")}
              </span>
            ) : null}
          </span>
          <span className="flex items-center gap-2">
            <span
              className="tabular-nums"
              title={t("capacityDays.personHoursTitle", {
                attendance: hours(d.available_minutes / 60),
                utilisation: d.utilisation_percent ?? "—",
              })}
            >
              {hours(d.plannable_minutes / 60)} h
            </span>
            <StatusChip
              label={t(`capacityDays.reasons.${d.reason}`)}
              tone={toneOf(DAY_REASON_TONE, d.reason)}
            />
          </span>
        </div>
      ))}
    </div>
  );
}
