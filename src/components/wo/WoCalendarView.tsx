/**
 * WoCalendarView.tsx
 *
 * Month / week / day calendar view for work orders.
 * Same design as DiCalendarView — chips use border-l-2 urgency coloring.
 * WOs indexed by the PC's day of planned_start; an order from a plan date with no start yet sits on its due day,
 * marked "time to be set" until the work begins.
 * Phase 2 – Sub-phase 05.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { urgencyBorderClass } from "@/components/common/urgency/use-urgency-scale";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WO_STATUS_TONE, toneOf } from "@/design-system/tone";
import { isIsoDate, localDateIso } from "@/lib/date-input";
import { woDueDayToSay } from "@/lib/wo-late";
import { woDayToTime, woTimeToBeSet } from "@/lib/wo-plan-day";
import { formatShortDate } from "@/utils/format-date";
import { statusToI18nKey } from "@/utils/wo-status";
import type { WorkOrder } from "@shared/ipc-types";

// ── Types ─────────────────────────────────────────────────────────────────────

type CalendarMode = "month" | "week" | "day";

interface WoCalendarViewProps {
  items: WorkOrder[];
  onSelect: (wo: WorkOrder) => void;
}

// ── Urgency → border-left colour (matches DI pattern) ────────────────────────

// ── Helpers ───────────────────────────────────────────────────────────────────

function startOfWeek(d: Date): Date {
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  return new Date(d.getFullYear(), d.getMonth(), diff);
}

function formatMonthYear(d: Date, locale: string): string {
  return d.toLocaleDateString(locale, { month: "long", year: "numeric" });
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The day an order sits on: its planned start as this PC sees it, else the plan's due day. */
function cellDay(wo: WorkOrder): string | null {
  const start = wo.planned_start;
  if (!start) return woDayToTime(wo);
  // A day written with no time is that day; anything with a time is read on the PC's clock.
  if (isIsoDate(start)) return start;
  const at = new Date(start);
  return Number.isNaN(at.getTime()) ? null : localDateIso(at);
}

const MAX_CHIPS = 3;

function getDayNames(locale: string): string[] {
  const base = new Date(2024, 0, 1); // Monday 2024-01-01
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setDate(d.getDate() + i);
    return d.toLocaleDateString(locale, { weekday: "short" });
  });
}

// ── Component ─────────────────────────────────────────────────────────────────

export function WoCalendarView({ items, onSelect }: WoCalendarViewProps) {
  const { t, i18n } = useTranslation("ot");
  const [mode, setMode] = useState<CalendarMode>("month");
  const [cursor, setCursor] = useState(() => new Date());

  const dayNames = useMemo(() => getDayNames(i18n.language), [i18n.language]);

  // Index WOs by planned_start date, else by the plan's due day
  const wosByDate = useMemo(() => {
    const map = new Map<string, WorkOrder[]>();
    for (const wo of items) {
      const key = cellDay(wo);
      if (!key) continue;
      const arr = map.get(key);
      if (arr) arr.push(wo);
      else map.set(key, [wo]);
    }
    return map;
  }, [items]);

  // Navigation
  const goToday = useCallback(() => setCursor(new Date()), []);

  const goPrev = useCallback(() => {
    setCursor((c) => {
      const d = new Date(c);
      if (mode === "month") d.setMonth(d.getMonth() - 1);
      else if (mode === "week") d.setDate(d.getDate() - 7);
      else d.setDate(d.getDate() - 1);
      return d;
    });
  }, [mode]);

  const goNext = useCallback(() => {
    setCursor((c) => {
      const d = new Date(c);
      if (mode === "month") d.setMonth(d.getMonth() + 1);
      else if (mode === "week") d.setDate(d.getDate() + 7);
      else d.setDate(d.getDate() + 1);
      return d;
    });
  }, [mode]);

  // Build month grid (42 cells)
  const monthDays = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    let dayOfWeek = first.getDay();
    if (dayOfWeek === 0) dayOfWeek = 7;
    const start = new Date(first);
    start.setDate(start.getDate() - (dayOfWeek - 1));

    const days: Date[] = [];
    for (let i = 0; i < 42; i++) {
      days.push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    }
    return days;
  }, [cursor]);

  // Build week days
  const weekDays = useMemo(() => {
    const start = startOfWeek(cursor);
    return Array.from(
      { length: 7 },
      (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i),
    );
  }, [cursor]);

  const today = new Date();
  /** A capsule holds one line; with "time to be set" under the code it takes the tile corners. */
  const chipShape = (wo: WorkOrder) =>
    woTimeToBeSet(wo) || wo.overdue ? "rounded-tile py-f3" : "rounded-chip";
  /** The due day of a late order, when the cell it sits on is another day. */
  const dueOn = (wo: WorkOrder) => {
    const due = woDueDayToSay(wo, cellDay(wo));
    return due
      ? t("dashboard.dueOn", { date: formatShortDate(`${due}T12:00:00`, i18n.language) })
      : null;
  };
  const label = (wo: WorkOrder) =>
    [
      `${wo.code} – ${wo.title}`,
      wo.overdue ? t("dashboard.overdue") : null,
      dueOn(wo),
      woTimeToBeSet(wo) ? t("calendar.timeToBeSet") : null,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div className="flex flex-col h-full">
      {/* ── Header ────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-surface-border">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={goPrev}>
            <ChevronLeft />
          </Button>
          <Button variant="outline" onClick={goToday}>
            {t("calendar.today")}
          </Button>
          <Button variant="outline" size="icon" onClick={goNext}>
            <ChevronRight />
          </Button>
          <span className="text-sm font-semibold text-text-primary capitalize">
            {mode === "day"
              ? cursor.toLocaleDateString(i18n.language, {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })
              : formatMonthYear(cursor, i18n.language)}
          </span>
        </div>

        <div className="flex h-f34 items-center rounded-control border p-f3 gap-f3">
          {(["month", "week", "day"] as CalendarMode[]).map((m) => (
            <Button
              key={m}
              variant={mode === m ? "default" : "ghost"}
              size="sm"
              className="h-full px-2 text-xs"
              onClick={() => setMode(m)}
            >
              {t(`calendar.mode.${m}`)}
            </Button>
          ))}
        </div>
      </div>

      {/* ── Month View ────────────────────────────────────────────── */}
      {mode === "month" && (
        <div className="flex-1 overflow-auto p-2">
          <div className="mb-f5 grid grid-cols-7 text-center text-xs font-medium text-text-muted">
            {dayNames.map((d) => (
              <div key={d} className="py-1">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-px bg-surface-border">
            {monthDays.map((day) => {
              const key = dateKey(day);
              const wos = wosByDate.get(key) ?? [];
              const isCurrentMonth = day.getMonth() === cursor.getMonth();
              const isToday = isSameDay(day, today);
              return (
                <div
                  key={key}
                  className={`bg-surface-0 min-h-[80px] p-1 ${!isCurrentMonth ? "opacity-40" : ""}`}
                >
                  <span
                    className={`text-xs font-medium ${isToday ? "bg-brand-primary text-white rounded-full px-f8 py-f3" : "text-text-muted"}`}
                  >
                    {day.getDate()}
                  </span>
                  <div className="mt-f5 space-y-f3">
                    {wos.slice(0, MAX_CHIPS).map((wo) => (
                      <button
                        key={wo.id}
                        type="button"
                        aria-label={label(wo)}
                        title={label(wo)}
                        className={`flex min-h-f21 w-full cursor-pointer flex-col justify-center border-l-2 bg-surface-1 px-f8 text-start text-xs hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${chipShape(wo)} ${urgencyBorderClass(wo.urgency_code)}`}
                        onClick={() => onSelect(wo)}
                      >
                        <span className="w-full truncate">{wo.code}</span>
                        {wo.overdue ? (
                          <span className="w-full truncate font-medium text-tone-danger-fg">
                            {t("dashboard.overdue")}
                          </span>
                        ) : null}
                        {dueOn(wo) ? (
                          <span className="w-full truncate text-tone-danger-fg">{dueOn(wo)}</span>
                        ) : null}
                        {woTimeToBeSet(wo) ? (
                          <span className="w-full truncate text-text-muted">
                            {t("calendar.timeToBeSet")}
                          </span>
                        ) : null}
                      </button>
                    ))}
                    {wos.length > MAX_CHIPS && (
                      <span className="text-xs text-text-muted">+{wos.length - MAX_CHIPS}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Week View ─────────────────────────────────────────────── */}
      {mode === "week" && (
        <div className="flex-1 overflow-auto p-2">
          <div className="grid grid-cols-7 gap-2">
            {weekDays.map((day) => {
              const key = dateKey(day);
              const wos = wosByDate.get(key) ?? [];
              const isToday = isSameDay(day, today);
              return (
                <div
                  key={key}
                  className="rounded-tile border border-surface-border min-h-[200px] p-2"
                >
                  <div
                    className={`text-xs font-medium mb-2 ${isToday ? "text-brand-primary" : "text-text-muted"}`}
                  >
                    {day.toLocaleDateString(i18n.language, { weekday: "short", day: "numeric" })}
                  </div>
                  <div className="space-y-1">
                    {wos.map((wo) => (
                      <button
                        key={wo.id}
                        type="button"
                        aria-label={label(wo)}
                        title={label(wo)}
                        className={`flex min-h-f21 w-full cursor-pointer flex-wrap items-center gap-x-f5 border-l-2 bg-surface-1 px-f8 py-f3 text-start text-xs hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${urgencyBorderClass(wo.urgency_code)} ${chipShape(wo)}`}
                        onClick={() => onSelect(wo)}
                      >
                        <span className="shrink-0 font-mono">{wo.code}</span>
                        <span className="min-w-0 truncate">{wo.title}</span>
                        {wo.overdue ? (
                          <span className="w-full truncate font-medium text-tone-danger-fg">
                            {t("dashboard.overdue")}
                          </span>
                        ) : null}
                        {dueOn(wo) ? (
                          <span className="w-full truncate text-tone-danger-fg">{dueOn(wo)}</span>
                        ) : null}
                        {woTimeToBeSet(wo) ? (
                          <span className="w-full truncate text-text-muted">
                            {t("calendar.timeToBeSet")}
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Day View ──────────────────────────────────────────────── */}
      {mode === "day" && (
        <div className="flex-1 overflow-auto p-4">
          {(() => {
            const key = dateKey(cursor);
            const wos = wosByDate.get(key) ?? [];
            return wos.length === 0 ? (
              <p className="text-sm text-text-muted text-center py-8">{t("empty.list")}</p>
            ) : (
              <div className="space-y-2">
                {wos.map((wo) => (
                  <button
                    key={wo.id}
                    type="button"
                    className={`w-full text-left rounded-tile border border-surface-border p-3 border-l-4 hover:bg-surface-1 transition-colors cursor-pointer ${urgencyBorderClass(wo.urgency_code)}`}
                    onClick={() => onSelect(wo)}
                    aria-label={label(wo)}
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-text-muted">{wo.code}</span>
                      <Badge
                        tone={toneOf(WO_STATUS_TONE, wo.status_code ?? "draft")}
                        flow="wo"
                        code={wo.status_code ?? "draft"}
                      >
                        {t(`status.${statusToI18nKey(wo.status_code ?? "draft")}`)}
                      </Badge>
                      {wo.overdue ? (
                        <span className="text-xs font-medium text-tone-danger-fg">
                          {[t("dashboard.overdue"), dueOn(wo)].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                      {woTimeToBeSet(wo) ? (
                        <span className="text-xs text-text-muted">{t("calendar.timeToBeSet")}</span>
                      ) : null}
                    </div>
                    <p className="text-sm mt-1">{wo.title}</p>
                  </button>
                ))}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
