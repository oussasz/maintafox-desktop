/**
 * One stop of a guided tour: the thing it explains stays lit, the rest of the window is dimmed,
 * and a small card says what it is for. Presentation only (`GuidedTour` decides what is shown).
 */
import { ArrowLeft } from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { type Box, type TourPlacement, placeTourCard } from "./tour-placement";

/** Room between the lit thing and its frame. */
const FRAME_PAD = 5;

export interface TourStopViewProps {
  target: Box;
  /** Corner radius of the lit thing, so that the frame stays concentric with it. */
  targetRadius: number;
  title: string;
  body: string;
  index: number;
  count: number;
  labels: { skip: string; back: string; next: string; position: string };
  onSkip: () => void;
  onBack: () => void;
  onNext: () => void;
  cardRef: RefObject<HTMLDivElement>;
  titleId: string;
  bodyId: string;
}

export function TourStopView(props: TourStopViewProps) {
  const { target, targetRadius, index, count, labels, cardRef } = props;
  const [place, setPlace] = useState<TourPlacement | null>(null);

  const frame: Box = {
    top: target.top - FRAME_PAD,
    left: target.left - FRAME_PAD,
    width: target.width + FRAME_PAD * 2,
    height: target.height + FRAME_PAD * 2,
  };

  const { top, left, width, height } = frame;
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const put = () => {
      const next = placeTourCard(
        { top, left, width, height },
        { width: card.offsetWidth, height: card.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setPlace((prev) =>
        prev && prev.side === next.side && prev.top === next.top && prev.left === next.left
          ? prev
          : next,
      );
    };
    put();
    // The card changes height with its text, the text size and the window.
    const observer = new ResizeObserver(put);
    observer.observe(card);
    window.addEventListener("resize", put);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", put);
    };
    // `index`: another stop is another card.
  }, [cardRef, top, left, width, height, index]);

  // The new stop is read out: focus moves to its card, once it is visible (a hidden one takes none).
  const placed = place !== null;
  useEffect(() => {
    if (placed) cardRef.current?.focus();
  }, [cardRef, placed, index]);

  return (
    <div className="fixed inset-0 z-[210]" data-testid="tour-layer">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        className="absolute inset-0 cursor-default"
        onClick={props.onSkip}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute ring-2 ring-accent shadow-[0_0_0_200vmax_rgb(6_10_18/0.62)] transition-[top,left,width,height] duration-300 ease-spring motion-reduce:transition-none"
        style={{ ...frame, borderRadius: targetRadius + FRAME_PAD }}
      />
      <div
        // A new element per stop: focus really moves, so a screen reader reads the new text.
        key={index}
        ref={cardRef}
        role="group"
        aria-labelledby={props.titleId}
        aria-describedby={props.bodyId}
        tabIndex={-1}
        className="absolute flex max-h-[calc(100vh-26px)] w-[min(21rem,calc(100vw-26px))] flex-col rounded-card bg-surface-1 shadow-floating outline-none"
        style={{
          top: place?.top ?? 0,
          left: place?.left ?? 0,
          visibility: place ? "visible" : "hidden",
        }}
      >
        {place && place.side !== "over" ? <Pointer place={place} /> : null}
        <div className="min-h-0 overflow-y-auto px-f21 pt-f21">
          <h2 id={props.titleId} className="text-lg font-semibold text-text-primary">
            {props.title}
          </h2>
          <p id={props.bodyId} className="mt-f5 text-sm text-text-secondary">
            {props.body}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-f8 p-f21 pt-f13">
          <span className="flex items-center gap-f3" role="img" aria-label={labels.position}>
            {Array.from({ length: count }, (_, i) => (
              <span
                key={i}
                className={cn(
                  "h-f5 rounded-full transition-[width] motion-reduce:transition-none",
                  i === index ? "w-f21 bg-accent" : "w-f8 bg-surface-3",
                )}
              />
            ))}
          </span>
          <span className="ms-auto flex items-center gap-f5">
            <Button type="button" variant="ghost" onClick={props.onSkip}>
              {labels.skip}
            </Button>
            {index > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={labels.back}
                title={labels.back}
                onClick={props.onBack}
              >
                <ArrowLeft aria-hidden />
              </Button>
            ) : null}
            <Button type="button" onClick={props.onNext}>
              {labels.next}
            </Button>
          </span>
        </div>
      </div>
    </div>
  );
}

/** The small corner of the card that points at the lit thing. */
function Pointer({ place }: { place: TourPlacement }) {
  const along = place.pointer - 7;
  const style =
    place.side === "right"
      ? { top: along, left: -6 }
      : place.side === "left"
        ? { top: along, right: -6 }
        : place.side === "bottom"
          ? { left: along, top: -6 }
          : { left: along, bottom: -6 };
  return (
    <span
      aria-hidden
      className="absolute size-[14px] rotate-45 rounded-[3px] bg-surface-1"
      style={style}
    />
  );
}
