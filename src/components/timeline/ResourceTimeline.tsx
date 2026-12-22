/**
 * ResourceTimeline — Design System resource × time primitive.
 * Wraps react-calendar-timeline. Feature modules must not import the library directly.
 * Visual language: the chart system (src/components/dataviz) through resource-timeline.css
 * (library CSS is structural only): its tooltip, legend, loading and empty states. The layout
 * follows the width of the component, not of the window.
 */

import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Timeline, {
  DateHeader,
  SidebarHeader,
  TimelineHeaders,
  TimelineMarkers,
  TodayMarker,
  type TimelineGroupBase,
  type TimelineItemBase,
} from "react-calendar-timeline";
import { useTranslation } from "react-i18next";
import "react-calendar-timeline/style.css";

import { ChartLegend } from "@/components/dataviz";
import { EmptyChart, LoadingChart, useWidth } from "@/components/dataviz/primitives";
import { TimelineTooltipArea, useBarDetails } from "@/components/timeline/TimelineTooltipArea";
import { localYmd } from "@/components/timeline/groupByDay";
import { Button } from "@/components/ui/button";
import {
  RESOURCE_TIMELINE_HEADER_HEIGHT,
  RESOURCE_TIMELINE_ITEM_HEIGHT_RATIO,
  RESOURCE_TIMELINE_LINE_HEIGHT,
  RESOURCE_TIMELINE_MIN_HEIGHT,
  RESOURCE_TIMELINE_SIDEBAR_WIDTH,
  resourceTimelineItemStateClass,
  type ResourceTimelineState,
} from "@/design-system/resource-timeline-tokens";
import "@/design-system/resource-timeline.css";
import { cn } from "@/lib/utils";

const MS_HOUR = 60 * 60 * 1000;
const MS_DAY = 24 * MS_HOUR;
/** Narrowest day column that can hold its day number. */
const MIN_DAY_LABEL_WIDTH = 17;
/** Estimate of the month row's text: width of a character, and the space around a name. */
const HEADER_CHAR_WIDTH = 7;
const HEADER_PADDING = 16;
/** Same estimate for the smaller text of the second row. */
const AXIS_CHAR_WIDTH = 6;

/** The resource column takes this share of the component, never less than its zoom buttons need. */
const SIDEBAR_SHARE = 0.3;
const SIDEBAR_MIN_WIDTH = 110;

const DEFAULT_KEYS = {
  groupIdKey: "id",
  groupTitleKey: "title",
  groupLabelKey: "title",
  groupRightTitleKey: "rightTitle",
  itemIdKey: "id",
  itemTitleKey: "title",
  // No native `title` on a bar: the chart tooltip below names it (this key is never set).
  itemDivTitleKey: "nativeTitle",
  itemGroupKey: "group",
  itemTimeStartKey: "start_time",
  itemTimeEndKey: "end_time",
} as const;

const DEFAULT_TIME_STEPS = {
  second: 1,
  minute: 1,
  hour: 1,
  day: 1,
  month: 1,
  year: 1,
};

export type ResourceTimelineGroup = TimelineGroupBase & {
  id: string | number;
  title: ReactNode;
};

export type ResourceTimelineItem = TimelineItemBase<number> & {
  id: string | number;
  group: string | number;
  title?: ReactNode;
  /** Tooltip lines of the bar (e.g. why it is critical), under its title and time span. */
  tooltip?: string;
  start_time: number;
  end_time: number;
  /** Semantic color state — resolved via DS token classes */
  state?: ResourceTimelineState;
  canMove?: boolean;
  canResize?: boolean;
};

export type ResourceTimelineTimeRangeHighlight = {
  start: number;
  end: number;
  state: ResourceTimelineState;
};

export type ResourceTimelineLegendItem = {
  label: string;
  /** CSS `background` of the swatch, e.g. from RESOURCE_TIMELINE_STATE_SWATCH. */
  color: string;
  kind?: "dot" | "bar";
};

export type ResourceTimelineProps = {
  groups: ResourceTimelineGroup[];
  items: ResourceTimelineItem[];
  visibleTimeStart: number;
  visibleTimeEnd: number;
  /**
   * The intended time range for the "fit" button and zoom clamping.
   * Defaults to the initial visibleTimeStart/End if not provided.
   * Pass the locked date-range bounds (not updated on pan) so fit always
   * resets to the full intended horizon.
   */
  horizonStart?: number;
  horizonEnd?: number;
  onVisibleTimeChange?: (start: number, end: number) => void;
  onItemSelect?: (itemId: string | number) => void;
  onGroupClick?: (groupId: string | number) => void;
  /**
   * When provided, items with `canMove: true` become draggable.
   * Availability and other read-only adapters omit this prop.
   */
  onItemMove?: (itemId: string | number, newStartMs: number, newGroupId: string | number) => void;
  /** Shaded vertical ranges (freeze / lock windows) — token state classes only. */
  timeRangeHighlights?: ResourceTimelineTimeRangeHighlight[];
  /**
   * Local days (`YYYY-MM-DD`) to shade as rest days: the site calendar of everything shown. No
   * weekday is a rest day by itself.
   */
  restDays?: readonly string[] | undefined;
  selectedItemIds?: Array<string | number> | undefined;
  loading?: boolean;
  error?: string | null;
  emptyTitle?: string;
  /** What the colours on this screen mean, drawn above the timeline. */
  legend?: ResourceTimelineLegendItem[] | undefined;
  className?: string;
  sidebarWidth?: number;
  lineHeight?: number;
  /** Fixed height in px. Omit to fill parent via ResizeObserver. */
  height?: number;
  showZoomControls?: boolean;
  /**
   * Never shorter than its rows: the timeline fills the room it has and, with more rows than
   * that, grows so the page around it scrolls to them.
   */
  growToRows?: boolean;
  /**
   * Max visible span in milliseconds. Defaults to 90 days (Availability).
   * Planning may pass a wider span so long DU/AU horizons stay in sync.
   */
  maxZoom?: number;
};

function isSelectedId(id: string | number, selected: Array<string | number> | undefined): boolean {
  if (!selected || selected.length === 0) return false;
  return selected.some((s) => String(s) === String(id));
}

export function ResourceTimeline({
  groups,
  items,
  visibleTimeStart,
  visibleTimeEnd,
  horizonStart: horizonStartProp,
  horizonEnd: horizonEndProp,
  onVisibleTimeChange,
  onItemSelect,
  onGroupClick,
  onItemMove,
  timeRangeHighlights,
  restDays,
  selectedItemIds,
  loading = false,
  error = null,
  emptyTitle,
  legend,
  className,
  sidebarWidth = RESOURCE_TIMELINE_SIDEBAR_WIDTH,
  lineHeight = RESOURCE_TIMELINE_LINE_HEIGHT,
  height,
  showZoomControls = true,
  growToRows = false,
  maxZoom = MS_DAY * 90,
}: ResourceTimelineProps) {
  const { t, i18n } = useTranslation("common");
  // The library prints its header dates in English; name them in the app language, in the
  // longest form that fits the column so no date is ever cut.
  const secondaryLabel = useCallback(
    ([from]: [{ valueOf(): number }, unknown], unit: string, width = 0): string => {
      const at = new Date(from.valueOf());
      const lang = i18n.language || "fr";
      const format = (options: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(lang, options).format(at);
      if (unit === "year") return width >= 34 ? String(at.getFullYear()) : "";
      if (unit === "month") {
        if (width >= 80) return format({ month: "long" });
        return width >= 34 ? format({ month: "short" }) : "";
      }
      if (unit === "day" || unit === "week") {
        if (width >= 55) return format({ weekday: "short", day: "numeric" });
        // Columns too narrow for every date keep the Mondays.
        if (width >= MIN_DAY_LABEL_WIDTH || at.getDay() === 1) return String(at.getDate());
        return "";
      }
      const hours = [
        format({ hour: "2-digit", minute: "2-digit" }),
        format({ hour: "numeric" }),
        String(at.getHours()).padStart(2, "0"),
      ];
      return hours.find((hour) => hour.length * AXIS_CHAR_WIDTH + 4 <= width) ?? "";
    },
    [i18n.language],
  );
  const [internalStart, setInternalStart] = useState(visibleTimeStart);
  const [internalEnd, setInternalEnd] = useState(visibleTimeEnd);
  const measureRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState(RESOURCE_TIMELINE_MIN_HEIGHT);
  const moveEnabled = typeof onItemMove === "function";

  const [rootRef, rootWidth] = useWidth();
  const sidebar =
    rootWidth > 0
      ? Math.min(sidebarWidth, Math.max(SIDEBAR_MIN_WIDTH, Math.round(rootWidth * SIDEBAR_SHARE)))
      : sidebarWidth;
  const libraryRef = useRef<{ resize: () => void } | null>(null);
  const resizeDetector = useMemo(
    () => ({
      addListener(timeline: { resize: () => void }) {
        libraryRef.current = timeline;
      },
      removeListener() {
        libraryRef.current = null;
      },
    }),
    [],
  );
  // The library only re-measures on a window resize: tell it when its own box changes width (a side
  // panel opening, the menu folding). Observed from here, because when the library mounts the box
  // around it has no ref yet.
  useEffect(() => {
    const el = measureRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0) libraryRef.current?.resize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    libraryRef.current?.resize();
  }, [sidebar]);

  useEffect(() => {
    if (!onVisibleTimeChange) {
      setInternalStart(visibleTimeStart);
      setInternalEnd(visibleTimeEnd);
    }
  }, [visibleTimeStart, visibleTimeEnd, onVisibleTimeChange]);

  useEffect(() => {
    if (height != null) return;
    const el = measureRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const apply = (next: number) => {
      const clamped = Math.max(RESOURCE_TIMELINE_MIN_HEIGHT, Math.floor(next));
      setMeasuredHeight((prev) => (prev === clamped ? prev : clamped));
    };

    apply(el.clientHeight);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      apply(entry.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  const start = onVisibleTimeChange ? visibleTimeStart : internalStart;
  const end = onVisibleTimeChange ? visibleTimeEnd : internalEnd;

  // horizonStart/End are the *intended* date-range bounds used for fit and
  // zoom clamping. They must not change when the user pans, which is why
  // the caller should pass them separately from visibleTimeStart/End.
  // Fallback: capture the initial values via a ref so an uncontrolled
  // caller still gets a meaningful fit target.
  const initialHorizonRef = useRef({ start: visibleTimeStart, end: visibleTimeEnd });
  const horizonStart = horizonStartProp ?? initialHorizonRef.current.start;
  const horizonEnd = horizonEndProp ?? initialHorizonRef.current.end;

  const canvasHeight = height ?? measuredHeight;
  // In a narrow box the library falls back to month names. Keep the day numbers as long as each
  // day column can hold one.
  const spanDays = (end - start) / MS_DAY;
  const dayColumn = rootWidth > 0 ? (rootWidth - 2 - sidebar) / spanDays : 0;
  const keepDays = spanDays > 7 && dayColumn >= MIN_DAY_LABEL_WIDTH;
  // A month only partly in view takes the longest name that fits in the visible part.
  const primaryLabel = useCallback(
    ([from, to]: [{ valueOf(): number }, { valueOf(): number }], unit: string): string => {
      const at = new Date(from.valueOf());
      const lang = i18n.language || "fr";
      const format = (options: Intl.DateTimeFormatOptions) => {
        const label = new Intl.DateTimeFormat(lang, options).format(at);
        return label.charAt(0).toUpperCase() + label.slice(1);
      };
      const visible = Math.min(to.valueOf(), end) - Math.max(from.valueOf(), start);
      const room = dayColumn > 0 ? (visible / MS_DAY) * dayColumn : Number.POSITIVE_INFINITY;
      const names =
        unit === "year"
          ? [String(at.getFullYear())]
          : unit === "day" || unit === "week"
            ? [
                format({ weekday: "long", day: "numeric", month: "long" }),
                format({ day: "numeric", month: "short" }),
              ]
            : [
                format({ month: "long", year: "numeric" }),
                format({ month: "short", year: "numeric" }),
                format({ month: "short" }),
              ];
      return names.find((name) => name.length * HEADER_CHAR_WIDTH + HEADER_PADDING <= room) ?? "";
    },
    [i18n.language, start, end, dayColumn],
  );

  const coloredItems = useMemo(() => {
    return items.map((item) => {
      const stateClass = item.state
        ? resourceTimelineItemStateClass(item.state)
        : "mf-rt-item mf-rt-item--unset";
      const selected = isSelectedId(item.id, selectedItemIds);
      const itemCanMove = moveEnabled && item.canMove === true;
      return {
        ...item,
        canMove: itemCanMove,
        canResize: false,
        canChangeGroup: itemCanMove,
        className: cn(stateClass, selected && "mf-rt-item--selected", item.className),
      };
    });
  }, [items, selectedItemIds, moveEnabled]);
  // The library passes no data or ARIA attribute to a bar: a class carries its place in the list,
  // and hidden text inside it says to screen readers what the hover card shows.
  const barDetails = useBarDetails();
  const keyedItems = useMemo(
    () =>
      coloredItems.map((item, index) => {
        const { name, rows } = barDetails(item);
        const spoken = rows.map((row) => [row.label, row.value].filter(Boolean).join(" : "));
        return {
          ...item,
          className: cn(item.className, `mf-rt-key-${index}`),
          title: (
            <>
              {item.title}
              <span className="sr-only">
                {["", typeof item.title === "string" ? "" : name, ...spoken]
                  .filter((part, i) => i === 0 || part)
                  .join(", ")}
              </span>
            </>
          ),
        };
      }),
    [coloredItems, barDetails],
  );

  const restDaySet = useMemo(() => new Set(restDays), [restDays]);
  const verticalLineClassNamesForTime = useCallback(
    (timeStart: number, timeEnd: number) => {
      const classes: string[] = [];
      // A column wider than a day (weeks, months) is never a rest day.
      const day = localYmd(new Date(timeStart));
      if (restDaySet.has(day) && localYmd(new Date(timeEnd)) === day) {
        classes.push("mf-rt-col--rest-day");
      }
      for (const highlight of timeRangeHighlights ?? []) {
        if (timeStart < highlight.end && timeEnd > highlight.start) {
          classes.push(`mf-rt-col mf-rt-col--${highlight.state}`);
        }
      }
      return classes;
    },
    [timeRangeHighlights, restDaySet],
  );

  const handleItemMove = useCallback(
    (itemId: string | number, dragTime: number, newGroupOrder: number) => {
      if (!onItemMove) return;
      const group = groups[newGroupOrder];
      if (!group) return;
      onItemMove(itemId, dragTime, group.id);
    },
    [onItemMove, groups],
  );

  const handleTimeChange = useCallback(
    (
      visibleTimeStartNext: number,
      visibleTimeEndNext: number,
      updateScrollCanvas: (s: number, e: number) => void,
    ) => {
      updateScrollCanvas(visibleTimeStartNext, visibleTimeEndNext);
      if (onVisibleTimeChange) {
        onVisibleTimeChange(visibleTimeStartNext, visibleTimeEndNext);
      } else {
        setInternalStart(visibleTimeStartNext);
        setInternalEnd(visibleTimeEndNext);
      }
    },
    [onVisibleTimeChange],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const mid = (start + end) / 2;
      const half = ((end - start) / 2) * factor;
      const nextStart = Math.max(horizonStart - MS_DAY, mid - half);
      const nextEnd = Math.min(horizonEnd + MS_DAY, mid + half);
      if (nextEnd - nextStart < MS_HOUR) return;
      if (onVisibleTimeChange) {
        onVisibleTimeChange(nextStart, nextEnd);
      } else {
        setInternalStart(nextStart);
        setInternalEnd(nextEnd);
      }
    },
    [start, end, horizonStart, horizonEnd, onVisibleTimeChange],
  );

  const fitHorizon = useCallback(() => {
    if (onVisibleTimeChange) {
      onVisibleTimeChange(horizonStart, horizonEnd);
    } else {
      setInternalStart(horizonStart);
      setInternalEnd(horizonEnd);
    }
  }, [horizonStart, horizonEnd, onVisibleTimeChange]);

  const zoomToolbar =
    showZoomControls && !error && !loading && groups.length > 0 ? (
      <div className="flex shrink-0 items-center gap-f5">
        <Button
          type="button"
          size="iconCompact"
          variant="outline"
          onClick={() => zoomBy(0.7)}
          title={t("resourceTimeline.zoomIn")}
          aria-label={t("resourceTimeline.zoomIn")}
        >
          <ZoomIn />
        </Button>
        <Button
          type="button"
          size="iconCompact"
          variant="outline"
          onClick={() => zoomBy(1.4)}
          title={t("resourceTimeline.zoomOut")}
          aria-label={t("resourceTimeline.zoomOut")}
        >
          <ZoomOut />
        </Button>
        <Button
          type="button"
          size="iconCompact"
          variant="outline"
          onClick={fitHorizon}
          title={t("resourceTimeline.fitHorizon")}
          aria-label={t("resourceTimeline.fitHorizon")}
        >
          <Maximize2 />
        </Button>
      </div>
    ) : null;

  let canvasBody: ReactNode;
  if (error) {
    canvasBody = <div className="mf-rt-status mf-rt-status--error">{error}</div>;
  } else if (loading) {
    canvasBody = (
      <div className="mf-rt-status mf-rt-status--loading">
        <span className="sr-only">{t("resourceTimeline.loading")}</span>
        <LoadingChart height={RESOURCE_TIMELINE_MIN_HEIGHT - 34} />
      </div>
    );
  } else if (groups.length === 0) {
    canvasBody = (
      <div className="mf-rt-status">
        <EmptyChart text={emptyTitle ?? t("resourceTimeline.empty")} />
      </div>
    );
  } else {
    canvasBody = (
      <div
        // Out of flow when the rows set the height, so the drawn height never feeds back into it.
        {...(growToRows
          ? { className: "absolute inset-0" }
          : { style: { height: canvasHeight }, className: "h-full min-h-0 w-full" })}
      >
        <Timeline
          groups={groups}
          items={keyedItems}
          resizeDetector={resizeDetector}
          keys={DEFAULT_KEYS}
          defaultTimeStart={start}
          defaultTimeEnd={end}
          visibleTimeStart={start}
          visibleTimeEnd={end}
          sidebarWidth={sidebar}
          rightSidebarWidth={0}
          lineHeight={lineHeight}
          itemHeightRatio={RESOURCE_TIMELINE_ITEM_HEIGHT_RATIO}
          minZoom={MS_HOUR * 6}
          maxZoom={maxZoom}
          canMove={moveEnabled}
          canResize={false}
          canChangeGroup={moveEnabled}
          canSelect
          stackItems={false}
          timeSteps={DEFAULT_TIME_STEPS}
          selected={selectedItemIds}
          onTimeChange={handleTimeChange}
          onItemSelect={(itemId) => onItemSelect?.(itemId)}
          onItemClick={(itemId) => onItemSelect?.(itemId)}
          onItemMove={moveEnabled ? handleItemMove : undefined}
          onCanvasClick={(groupId) => onGroupClick?.(groupId)}
          verticalLineClassNamesForTime={
            restDaySet.size > 0 || (timeRangeHighlights && timeRangeHighlights.length > 0)
              ? verticalLineClassNamesForTime
              : undefined
          }
          buffer={1}
        >
          <TimelineHeaders>
            <SidebarHeader>
              {({ getRootProps }) => {
                // Destructure style so we can override color explicitly.
                // The library injects width/height via style; it also
                // inherits a light/white color from rct-header-root in
                // some themes. Overriding via CSS selector is fragile
                // because specificity and inline-style order vary across
                // library versions. Using an explicit style here is safe.
                const { style: libStyle, ...rootProps } = getRootProps();
                return (
                  <div
                    {...rootProps}
                    className={cn(
                      rootProps.className,
                      "mf-rt-sidebar-header flex h-full items-center justify-between gap-f8 px-2 text-xs font-medium",
                    )}
                    style={{
                      ...libStyle,
                      background: "var(--rt-header-bg)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span className="mf-rt-sidebar-label truncate">
                      {t("resourceTimeline.sidebarLabel")}
                    </span>
                    {zoomToolbar}
                  </div>
                );
              }}
            </SidebarHeader>
            <DateHeader
              unit={keepDays ? "month" : "primaryHeader"}
              className="mf-rt-primary-row"
              labelFormat={primaryLabel}
            />
            <DateHeader {...(keepDays ? { unit: "day" } : {})} labelFormat={secondaryLabel} />
          </TimelineHeaders>
          <TimelineMarkers>
            <TodayMarker>
              {({ styles }) => (
                <div
                  style={{
                    ...styles,
                    width: 0,
                    backgroundColor: "transparent",
                    borderLeft: "1.5px dashed var(--text-primary)",
                  }}
                />
              )}
            </TodayMarker>
          </TimelineMarkers>
        </Timeline>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={cn("mf-resource-timeline flex min-h-0 flex-1 flex-col", className)}
      style={growToRows ? { minHeight: "max-content" } : undefined}
    >
      {legend && legend.length > 0 ? <ChartLegend items={legend} /> : null}
      <TimelineTooltipArea items={items} width={rootWidth}>
        <div className="mf-rt-frame">
          <div
            ref={measureRef}
            className="mf-rt-canvas"
            style={
              growToRows && groups.length > 0 && !loading && !error
                ? {
                    minHeight: Math.max(
                      RESOURCE_TIMELINE_MIN_HEIGHT,
                      RESOURCE_TIMELINE_HEADER_HEIGHT + groups.length * lineHeight,
                    ),
                  }
                : undefined
            }
          >
            {canvasBody}
          </div>
        </div>
      </TimelineTooltipArea>
    </div>
  );
}
