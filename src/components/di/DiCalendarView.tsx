/**
 * DiCalendarView.tsx
 *
 * Month / week / day calendar view for intervention requests.
 * DIs are indexed by submitted_at and rendered as small chips.
 * Phase 2 – Sub-phase 04 – File 04 – Sprint S4.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { urgencyBorderClass } from "@/components/common/urgency/use-urgency-scale";
import { diStatusToI18nKey } from "@/components/di/status-meta";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DI_STATUS_TONE, toneOf } from "@/design-system/tone";
import { intlLocaleForLanguage } from "@/utils/format-date";
import type { InterventionRequest } from "@shared/ipc-types";

// ── Types ─────────────────────────────────────────────────────────────────────

type CalendarMode = "month" | "week" | "day";

interface DiCalendarViewProps {
  items: InterventionRequest[];
  onChipClick: (di: InterventionRequest) => void;
  onChipContextMenu?: (e: React.MouseEvent, di: InterventionRequest) => void;
}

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

const MAX_CHIPS = 3;
const DAY_NAMES_FR = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const DAY_NAMES_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// ── Component ─────────────────────────────────────────────────────────────────

export function DiCalendarView({ items, onChipClick, onChipContextMenu }: DiCalendarViewProps) {
  const { t, i18n } = useTranslation("di");
  const dateLocale = intlLocaleForLanguage(i18n.language);
  const [mode, setMode] = useState<CalendarMode>("month");
  const [cursor, setCursor] = useState(() => new Date());

  const dayNames = i18n.language.startsWith("fr") ? DAY_NAMES_FR : DAY_NAMES_EN;

  // Index DIs by date
  const disByDate = useMemo(() => {
    const map = new Map<string, InterventionRequest[]>();
    for (const di of items) {
      const key = di.submitted_at.slice(0, 10);
      const arr = map.get(key);
      if (arr) arr.push(di);
      else map.set(key, [di]);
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

  // Build month grid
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
              ? cursor.toLocaleDateString(dateLocale, {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })
              : formatMonthYear(cursor, dateLocale)}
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
              const dis = disByDate.get(key) ?? [];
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
                    {dis.slice(0, MAX_CHIPS).map((di) => (
                      <button
                        key={di.id}
                        type="button"
                        title={`${di.code} – ${di.title}`}
                        className={`flex h-f21 w-full cursor-pointer items-center rounded-chip border-l-2 bg-surface-1 px-f8 text-start text-xs hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${urgencyBorderClass(di.validated_urgency ?? di.reported_urgency)}`}
                        onClick={() => onChipClick(di)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          onChipContextMenu?.(e, di);
                        }}
                      >
                        <span className="min-w-0 truncate">{di.code}</span>
                      </button>
                    ))}
                    {dis.length > MAX_CHIPS && (
                      <span className="text-xs text-text-muted">+{dis.length - MAX_CHIPS}</span>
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
              const dis = disByDate.get(key) ?? [];
              const isToday = isSameDay(day, today);
              return (
                <div
                  key={key}
                  className="rounded-tile border border-surface-border min-h-[200px] p-2"
                >
                  <div
                    className={`text-xs font-medium mb-2 ${isToday ? "text-brand-primary" : "text-text-muted"}`}
                  >
                    {day.toLocaleDateString(dateLocale, { weekday: "short", day: "numeric" })}
                  </div>
                  <div className="space-y-1">
                    {dis.map((di) => (
                      <button
                        key={di.id}
                        type="button"
                        title={`${di.code} – ${di.title}`}
                        className={`flex min-h-f21 w-full cursor-pointer items-center gap-f5 rounded-chip border-l-2 bg-surface-1 px-f8 py-f3 text-start text-xs hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${urgencyBorderClass(di.validated_urgency ?? di.reported_urgency)}`}
                        onClick={() => onChipClick(di)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          onChipContextMenu?.(e, di);
                        }}
                      >
                        <span className="shrink-0 font-mono">{di.code}</span>
                        <span className="min-w-0 truncate">{di.title}</span>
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
            const dis = disByDate.get(key) ?? [];
            return dis.length === 0 ? (
              <p className="text-sm text-text-muted text-center py-8">{t("empty.list")}</p>
            ) : (
              <div className="space-y-2">
                {dis.map((di) => (
                  <button
                    key={di.id}
                    type="button"
                    className={`w-full text-left rounded-tile border border-surface-border p-3 border-l-4 hover:bg-surface-1 transition-colors cursor-pointer ${urgencyBorderClass(di.validated_urgency ?? di.reported_urgency)}`}
                    onClick={() => onChipClick(di)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onChipContextMenu?.(e, di);
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-text-muted">{di.code}</span>
                      <Badge tone={toneOf(DI_STATUS_TONE, di.status)} flow="di" code={di.status}>
                        {t(`status.${diStatusToI18nKey(di.status)}`)}
                      </Badge>
                    </div>
                    <p className="text-sm mt-1">{di.title}</p>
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

// ── Helpers ───────────────────────────────────────────────────────────────────
