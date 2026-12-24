/**
 * Runs one tour: finds what each stop points at, follows it while the page moves, and leaves out
 * the stops whose target is not on screen. Nothing is ever dimmed without something lit: when no
 * target is left, the tour closes by itself.
 *
 * Keyboard: Escape leaves, the arrow keys go back and forward, Tab stays in the card. Focus goes
 * back to where it was at the end (`useModalLock`).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { useModalLock } from "@/hooks/use-modal-lock";

import { TourStopView } from "./TourStopView";
import { OWN_WINDOW } from "./quiet-moment";
import type { Box } from "./tour-placement";
import { findStopTarget, type GuidedTourDefinition } from "./tours";

/** A page that loads or folds moves its parts without any event: the target is looked at again. */
const FOLLOW_MS = 200;

export interface GuidedTourProps {
  tour: GuidedTourDefinition;
  /** Id of the stop to start from; the first one on screen when it is gone. */
  from?: string | null;
  /** A stop is on screen (to go on from there another time). */
  onStop: (stop: string) => void;
  /** The person left before the end, or nothing of the tour is on screen any more. */
  onLeave: () => void;
  onDone: () => void;
}

interface Lit {
  box: Box;
  radius: number;
}

function sameBox(a: Box, b: Box): boolean {
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

export function GuidedTour({ tour, from, onStop, onLeave, onDone }: GuidedTourProps) {
  const { t } = useTranslation("guidance");
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  // The stops on screen when the tour starts: their number does not change while one reads.
  const [stops] = useState(() => tour.stops.filter((s) => findStopTarget(s) !== null));
  const [index, setIndex] = useState(() => Math.max(0, from ? stops.indexOf(from) : 0));
  const [lit, setLit] = useState<Lit | null>(null);
  const stop = stops[index] ?? null;

  const direction = useRef<1 | -1>(1);
  const go = useCallback(
    (step: 1 | -1) => {
      direction.current = step;
      if (step === 1 && index >= stops.length - 1) onDone();
      else setIndex((i) => Math.max(0, i + step));
    },
    [index, stops.length, onDone],
  );

  // Nothing of this tour is on screen: it ends without having dimmed anything.
  useEffect(() => {
    if (stops.length === 0) onLeave();
  }, [stops.length, onLeave]);

  useLayoutEffect(() => {
    if (!stop) return;
    findStopTarget(stop)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const follow = () => {
      const el = findStopTarget(stop);
      if (!el) {
        // It left the screen while the person was reading: on to the next one that is there.
        const step = direction.current;
        for (let i = index + step; i >= 0 && i < stops.length; i += step) {
          if (findStopTarget(stops[i] as string)) {
            setIndex(i);
            return;
          }
        }
        onLeave();
        return;
      }
      const r = el.getBoundingClientRect();
      const box: Box = { top: r.top, left: r.left, width: r.width, height: r.height };
      const radius = Math.min(
        Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius) || 8,
        r.height / 2,
      );
      setLit((prev) =>
        prev && sameBox(prev.box, box) && prev.radius === radius ? prev : { box, radius },
      );
    };
    follow();
    const id = window.setInterval(follow, FOLLOW_MS);
    window.addEventListener("resize", follow);
    window.addEventListener("scroll", follow, true);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("resize", follow);
      window.removeEventListener("scroll", follow, true);
    };
  }, [stop, stops, index, onLeave]);

  const active = stop !== null && lit !== null;
  useModalLock(rootRef, active);

  useEffect(() => {
    if (active && stop) onStop(stop);
  }, [active, stop, onStop]);

  // The new stop is read out: focus moves to its card.
  useEffect(() => {
    if (active) cardRef.current?.focus();
  }, [active, index]);

  // On the window, in the capture phase: `useModalLock` keeps the overlay's keys from going further.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") onLeave();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft" && index > 0) go(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, onLeave, go, index]);

  if (!active || !lit) return null;
  const last = index === stops.length - 1;
  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      {...{ [OWN_WINDOW]: "" }}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      tabIndex={-1}
      className="outline-none"
    >
      <TourStopView
        target={lit.box}
        targetRadius={lit.radius}
        title={t(`tours.${tour.id}.${stop}.title` as never)}
        body={t(`tours.${tour.id}.${stop}.body` as never)}
        index={index}
        count={stops.length}
        labels={{
          skip: t("tour.skip"),
          back: t("tour.back"),
          next: last ? t("tour.finish") : t("tour.next"),
          position: t("tour.position", { index: index + 1, count: stops.length }),
        }}
        onSkip={onLeave}
        onBack={() => go(-1)}
        onNext={() => go(1)}
        cardRef={cardRef}
        titleId={titleId}
        bodyId={bodyId}
      />
    </div>,
    document.body,
  );
}
