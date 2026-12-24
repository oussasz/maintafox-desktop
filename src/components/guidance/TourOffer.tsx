/**
 * The tour of a screen, offered once under the "?" at the first visit. It takes no focus, and the
 * first click elsewhere or Escape takes it away: ignoring it is an answer too.
 */
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";

export function TourOffer(props: {
  title: string;
  body: string;
  startLabel: string;
  noLabel: string;
  onStart: () => void;
  onNo: () => void;
  onIgnore: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { onIgnore } = props;
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onIgnore();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onIgnore();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [onIgnore]);
  return (
    <div
      ref={ref}
      role="status"
      data-testid="tour-offer"
      className="absolute end-0 top-full z-50 mt-f13 w-[17rem] max-w-[calc(100vw-26px)] rounded-card bg-surface-1 p-f21 text-start shadow-floating"
    >
      <span
        aria-hidden
        className="absolute -top-[6px] end-[10px] size-[14px] rotate-45 rounded-[3px] bg-surface-1"
      />
      <p className="text-sm font-semibold text-text-primary">{props.title}</p>
      <p className="mt-f3 text-sm text-text-secondary">{props.body}</p>
      <div className="mt-f13 flex justify-end gap-f5">
        <Button type="button" variant="ghost" onClick={props.onNo}>
          {props.noLabel}
        </Button>
        <Button type="button" onClick={props.onStart}>
          {props.startLabel}
        </Button>
      </div>
    </div>
  );
}
