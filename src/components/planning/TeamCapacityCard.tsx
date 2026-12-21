/**
 * Load of each crew day by day over the horizon, in the frame of the chart system: a grid (share of
 * the day's capacity, the attention colour once it is reached) with its table and CSV. Columns
 * are sized from the card's width so that only whole days show: when the horizon does not fit,
 * the grid scrolls day by day and the names stay.
 */
import { Grid3x3 } from "lucide-react";
import { type MouseEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard } from "@/components/dataviz";
import { EmptyChart, Tip, type TipState, useWidth } from "@/components/dataviz/primitives";
import {
  PLANNING_UTILIZATION_CRITICAL,
  PLANNING_UTILIZATION_PARTIAL,
  utilizationState,
} from "@/components/planning/planning-model";
import {
  RESOURCE_TIMELINE_STATE_CLASS,
  RESOURCE_TIMELINE_STATE_SWATCH,
} from "@/design-system/resource-timeline-tokens";
import "@/design-system/resource-timeline.css";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { TeamCapacityLoad } from "@shared/ipc-types";

export type TeamCapacityRow = {
  teamId: number | null;
  name: string;
  byDay: Map<string, TeamCapacityLoad>;
};

const CELL_HEIGHT = 28;
const ROW_GAP = 3;
/** Date header and sideways scrollbar around the rows. */
const GRID_CHROME = 34;
/** Narrowest day column that holds "100%", the date and "no capacity" on two lines. */
const MIN_DAY_WIDTH = 56;
/** The crew names take this share of the card, between these bounds. */
const NAME_SHARE = 0.24;
const NAME_MIN_WIDTH = 96;
const NAME_MAX_WIDTH = 168;
const MIN_BODY = 96;
const MAX_BODY = 256;
/** Height of the empty and loading states. */
const EMPTY_BODY = 120;

/** Blue of a day within capacity: stronger as the day fills, the figure stays readable. */
const loadTint = (ratio: number) =>
  `color-mix(in srgb, var(--dv-1) ${Math.round(10 + Math.min(1, ratio) * 25)}%, var(--surface-1))`;

/** The figures of one crew-day, in words: shared by the grid, its tooltip and the table. */
function useCapacityText() {
  const { t } = useTranslation("planning");
  return {
    basis: (row: TeamCapacityLoad) =>
      row.basis && row.basis !== "roster"
        ? t(`commitment.capacityBasis.${row.basis}`, { defaultValue: row.basis })
        : "",
    available: (row: TeamCapacityLoad) => row.available_hours + row.overtime_hours,
    load: (row: TeamCapacityLoad) =>
      row.utilization_ratio == null
        ? t("gantt.noCapacity")
        : `${Math.round(row.utilization_ratio * 100)}%`,
  };
}

/** Mounted only when there is data, so its width is measured from the first draw. */
function CapacityGrid({
  title,
  days,
  rows,
  showNames,
  tall,
}: {
  title: string;
  days: string[];
  rows: TeamCapacityRow[];
  showNames: boolean;
  /** More crews than the card's height holds: the grid also scrolls down. */
  tall: boolean;
}) {
  const { t } = useTranslation("planning");
  const { t: tc } = useTranslation("common");
  const { formatDayMonth, formatDecimal } = useFormatters();
  const text = useCapacityText();
  const [tip, setTip] = useState<TipState | null>(null);
  const [boxRef, width] = useWidth();
  // The scroller is measured apart: a vertical scrollbar takes room from the day columns.
  const [scrollRef, scrollWidth] = useWidth();

  const showTip = (event: MouseEvent, heading: string, row: TeamCapacityLoad) => {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect) return;
    const basis = text.basis(row);
    setTip({
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      title: heading,
      rows: [
        { label: t("gantt.col.committed"), value: `${formatDecimal(row.committed_hours, 1)} h` },
        { label: t("gantt.col.available"), value: `${formatDecimal(text.available(row), 1)} h` },
        { label: tc("dataviz.load"), value: text.load(row) },
        ...(basis ? [{ label: basis, value: "" }] : []),
      ],
    });
  };

  const cell = (rowName: string, day: string, row: TeamCapacityLoad | undefined) => {
    const base =
      "flex items-center justify-center rounded-chip border px-f3 text-center text-[11px] font-semibold leading-tight tabular-nums";
    if (!row) {
      return (
        <div
          key={day}
          className={cn(base, "border-dashed border-surface-border text-text-muted")}
          style={{ height: CELL_HEIGHT }}
        >
          —
        </div>
      );
    }
    // No hours that day: say why; committed work on such a day is an overload.
    const state =
      row.utilization_ratio == null
        ? row.committed_hours > 0
          ? "critical"
          : "rest"
        : utilizationState(row.utilization_ratio);
    const heading = [rowName, formatDayMonth(day)].filter(Boolean).join(" · ");
    const basis = text.basis(row);
    return (
      <div
        key={day}
        role="img"
        data-state={state}
        aria-label={`${heading} — ${t("gantt.capacityLine", {
          committed: formatDecimal(row.committed_hours, 1),
          available: formatDecimal(text.available(row), 1),
        })} · ${text.load(row)}${basis ? ` · ${basis}` : ""}`}
        className={cn(
          base,
          state === "free"
            ? "border-transparent text-text-primary"
            : RESOURCE_TIMELINE_STATE_CLASS[state],
          row.utilization_ratio == null && "text-[10px] font-medium leading-[12px]",
        )}
        style={{
          height: CELL_HEIGHT,
          ...(state === "free" ? { background: loadTint(row.utilization_ratio ?? 0) } : {}),
        }}
        onMouseMove={(e) => showTip(e, heading, row)}
        onMouseLeave={() => setTip(null)}
      >
        {text.load(row)}
      </div>
    );
  };

  const nameWidth = showNames
    ? Math.min(NAME_MAX_WIDTH, Math.max(NAME_MIN_WIDTH, Math.round(width * NAME_SHARE)))
    : 0;
  // Whole days only: share the room between as many columns as fit, the rest scroll into view.
  const room = scrollWidth - (showNames ? nameWidth + ROW_GAP : 0);
  const shown = Math.min(
    days.length,
    Math.max(1, Math.floor((room + ROW_GAP) / (MIN_DAY_WIDTH + ROW_GAP))),
  );
  const dayWidth =
    scrollWidth > 0
      ? `${(room - ROW_GAP * (shown - 1)) / shown}px`
      : `minmax(${MIN_DAY_WIDTH}px, 1fr)`;
  const columns = [showNames ? `${nameWidth}px` : "", `repeat(${days.length}, ${dayWidth})`]
    .join(" ")
    .trim();
  const scrolls = scrollWidth > 0 && (shown < days.length || tall);

  return (
    <div ref={boxRef} className="relative h-full">
      <div
        ref={scrollRef}
        className="max-h-full snap-x snap-mandatory overflow-auto [scrollbar-color:var(--surface-border)_transparent] [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        style={{ scrollPaddingInlineStart: showNames ? nameWidth + ROW_GAP : 0 }}
        role={scrolls ? "region" : undefined}
        aria-label={scrolls ? title : undefined}
        tabIndex={scrolls ? 0 : undefined}
      >
        <div
          className="grid w-max items-center"
          style={{ gridTemplateColumns: columns, gap: ROW_GAP }}
        >
          {showNames ? <span className="sticky start-0 top-0 z-[2] h-full bg-surface-1" /> : null}
          {days.map((day) => (
            <span
              key={day}
              className="sticky top-0 z-[1] snap-start whitespace-nowrap bg-surface-1 text-center text-[11px] text-text-muted"
            >
              {formatDayMonth(day)}
            </span>
          ))}
          {rows.map((row) => (
            <div key={row.teamId ?? "selected"} className="contents">
              {showNames ? (
                <span
                  className="sticky start-0 z-[1] flex h-full min-w-0 items-center bg-surface-1 pe-f8"
                  title={row.name}
                >
                  <span className="line-clamp-2 text-[11px] font-medium leading-tight text-text-secondary">
                    {row.name}
                  </span>
                </span>
              ) : null}
              {days.map((day) => cell(row.name, day, row.byDay.get(day)))}
            </div>
          ))}
        </div>
      </div>
      <Tip tip={tip} width={width} />
    </div>
  );
}

export function TeamCapacityCard({
  title,
  days,
  rows,
  showNames,
  empty,
  loading,
}: {
  title: string;
  days: string[];
  rows: TeamCapacityRow[];
  /** All-crews mode: one named row per crew. */
  showNames: boolean;
  empty: boolean;
  loading: boolean;
}) {
  const { t } = useTranslation("planning");
  const { t: tc } = useTranslation("common");
  const { formatDate, formatDecimal } = useFormatters();
  const text = useCapacityText();

  const percent = (ratio: number) => Math.round(ratio * 100);
  const table = rows.flatMap((row) =>
    days.flatMap((day) => {
      const load = row.byDay.get(day);
      return load
        ? [
            {
              date: formatDate(day),
              crew: row.name,
              committed: formatDecimal(load.committed_hours, 1),
              available: formatDecimal(text.available(load), 1),
              load: text.load(load),
              basis: text.basis(load),
            },
          ]
        : [];
    }),
  );
  // The calculation basis is only said when a figure does not come from the roster.
  const hasBasis = table.some((line) => line.basis !== "");
  const hasData = !empty;
  const rowsHeight = rows.length * (CELL_HEIGHT + ROW_GAP) + GRID_CHROME;

  return (
    <ChartCard
      testId="team-capacity-card"
      className="shrink-0 gap-f5 p-f13 [&_h3]:whitespace-normal"
      title={title}
      state={loading && empty ? "loading" : "ready"}
      height={hasData ? Math.min(MAX_BODY, Math.max(MIN_BODY, rowsHeight)) : EMPTY_BODY}
      exportName="capacite-equipe"
      {...(hasData
        ? {
            legend: [
              { label: t("gantt.legend.within"), color: loadTint(1) },
              {
                label: t("gantt.legend.from", { pct: percent(PLANNING_UTILIZATION_PARTIAL) }),
                color: RESOURCE_TIMELINE_STATE_SWATCH.partial,
              },
              {
                label: t("gantt.legend.from", { pct: percent(PLANNING_UTILIZATION_CRITICAL) }),
                color: RESOURCE_TIMELINE_STATE_SWATCH.critical,
              },
            ],
            table: {
              columns: [
                { key: "date", label: t("gantt.col.date") },
                ...(showNames ? [{ key: "crew", label: t("gantt.col.crew") }] : []),
                {
                  key: "committed",
                  label: `${t("gantt.col.committed")} (h)`,
                  align: "end" as const,
                },
                {
                  key: "available",
                  label: `${t("gantt.col.available")} (h)`,
                  align: "end" as const,
                },
                { key: "load", label: tc("dataviz.load"), align: "end" as const },
                ...(hasBasis ? [{ key: "basis", label: t("gantt.col.basis") }] : []),
              ],
              rows: table,
            },
          }
        : {})}
      views={[
        {
          id: "grid",
          label: tc("dataviz.heatmap"),
          icon: Grid3x3,
          render: hasData
            ? () => (
                <CapacityGrid
                  title={title}
                  days={days}
                  rows={rows}
                  showNames={showNames}
                  tall={rowsHeight > MAX_BODY}
                />
              )
            : () => <EmptyChart text={t("gantt.emptyCapacity")} />,
        },
      ]}
    />
  );
}
