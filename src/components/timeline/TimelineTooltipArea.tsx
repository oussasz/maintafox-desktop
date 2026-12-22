/**
 * Hover card of the timeline bars, in the chart system's look, and the words that describe a bar.
 * The area holds the card's state itself: moving the pointer redraws the card only, never the
 * timeline under it.
 */
import { type MouseEvent, type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Tip, type TipState } from "@/components/dataviz/primitives";
import type { ResourceTimelineItem } from "@/components/timeline/ResourceTimeline";

/** Name, start, end and the other lines of one bar, for the hover card and screen readers. */
export function useBarDetails() {
  const { t, i18n } = useTranslation("common");
  const when = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language || "fr", { dateStyle: "medium", timeStyle: "short" }),
    [i18n.language],
  );
  return useCallback(
    (item: ResourceTimelineItem) => {
      const lines = [...new Set((item.tooltip ?? "").split("\n").filter(Boolean))];
      const name = typeof item.title === "string" ? item.title : lines[0];
      // Formatting an invalid time throws, and this runs while the bars are drawn: leave it out.
      const times = [
        { label: t("resourceTimeline.start"), time: item.start_time },
        { label: t("resourceTimeline.end"), time: item.end_time },
      ].flatMap(({ label, time }) =>
        Number.isFinite(time) ? [{ label, value: when.format(time) }] : [],
      );
      return {
        name,
        rows: [
          ...times,
          ...lines.filter((line) => line !== name).map((line) => ({ label: line, value: "" })),
        ],
      };
    },
    [t, when],
  );
}

export function TimelineTooltipArea({
  items,
  width,
  children,
}: {
  /** In the order the bars were keyed: `mf-rt-key-<index>`. */
  items: ResourceTimelineItem[];
  width: number;
  children: ReactNode;
}) {
  const details = useBarDetails();
  const [tip, setTip] = useState<TipState | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const hide = () => setTip(null);

  const show = (event: MouseEvent<HTMLDivElement>) => {
    const box = boxRef.current;
    const bar = (event.target as Element).closest(".rct-item");
    const index = bar ? /mf-rt-key-(\d+)/.exec(bar.getAttribute("class") ?? "")?.[1] : undefined;
    const item = index === undefined ? undefined : items[Number(index)];
    // Nothing while a button is held: a bar is being dragged.
    if (!box || !item || event.buttons !== 0) {
      hide();
      return;
    }
    const { name, rows } = details(item);
    const rect = box.getBoundingClientRect();
    // Keep the card inside the component: title + one line per row.
    const estimated = 34 + rows.length * 19;
    const y = event.clientY - rect.top;
    setTip({
      x: event.clientX - rect.left,
      y: Math.max(13, Math.min(y, rect.height - estimated + 13)),
      title: name,
      rows,
    });
  };

  return (
    <div
      ref={boxRef}
      className="relative flex min-h-0 flex-1 flex-col"
      onMouseMove={show}
      onMouseLeave={hide}
      onMouseDown={hide}
      onWheel={hide}
    >
      {children}
      <Tip tip={tip} width={width} />
    </div>
  );
}
