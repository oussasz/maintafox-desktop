/**
 * HelpHint — the one "?" that holds an explanation off the screen.
 *
 * Screens show what the user acts on (figures with units, one-line verdicts); the text that
 * explains them sits behind this mark, placed the same way after a section title, a card label
 * or a value. It opens the shared `Popover` on hover, on keyboard focus or on click (a click pins
 * it open), and Escape or a click elsewhere closes it. While open, the button is described by the
 * text, so a screen reader reads it on focus. Nothing is removed: the full text stays here and in
 * the printed report.
 */
import { CircleHelp } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface HelpHintProps {
  /** What the help is about, e.g. the section title: heads the popover and names the button. */
  label: string;
  /** The explanation (existing translated text). */
  children: ReactNode;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  className?: string;
}

/** Delay before a hover opens or closes the help, so moving the pointer across does not flash it. */
const HOVER_DELAY_MS = 150;

export function HelpHint({
  label,
  children,
  side = "bottom",
  align = "start",
  className,
}: HelpHintProps) {
  const { t } = useTranslation("common");
  const contentId = useId();
  const [open, setOpen] = useState(false);
  /** Opened by a click: stays open when the pointer leaves or focus moves on. */
  const [pinned, setPinned] = useState(false);
  const timer = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current != null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  useEffect(() => clearTimer, [clearTimer]);

  const show = useCallback(
    (delay: number) => {
      clearTimer();
      if (delay === 0) setOpen(true);
      else timer.current = window.setTimeout(() => setOpen(true), delay);
    },
    [clearTimer],
  );
  const hide = useCallback(() => {
    clearTimer();
    if (pinned) return;
    timer.current = window.setTimeout(() => setOpen(false), HOVER_DELAY_MS);
  }, [clearTimer, pinned]);

  const onOpenChange = (next: boolean) => {
    clearTimer();
    setOpen(next);
    if (!next) setPinned(false);
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        aria-label={t("ds.help.open", { label })}
        aria-describedby={open ? contentId : undefined}
        className={cn(
          "inline-flex size-f21 shrink-0 items-center justify-center rounded-full align-middle text-text-muted normal-case transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          open && "text-primary",
          className,
        )}
        onMouseEnter={() => show(HOVER_DELAY_MS)}
        onMouseLeave={hide}
        onFocus={() => show(0)}
        onBlur={(e) => {
          // Focus moving into the help itself keeps it open.
          const to = e.relatedTarget as Node | null;
          if (to && document.getElementById(contentId)?.parentElement?.contains(to)) return;
          if (!pinned) onOpenChange(false);
        }}
        onClick={(e) => {
          // The first click on a help already shown by hover or focus pins it instead of closing.
          e.preventDefault();
          clearTimer();
          if (open && !pinned) {
            setPinned(true);
            return;
          }
          const next = !open;
          setOpen(next);
          setPinned(next);
        }}
        onKeyDown={(e) => {
          // A help opened by focus closes on Escape without leaving the field.
          if (e.key === "Escape" && open) {
            e.stopPropagation();
            onOpenChange(false);
          }
        }}
      >
        <CircleHelp className="size-[17px]" strokeWidth={1.75} aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        className="max-w-[21rem] text-sm"
        onMouseEnter={clearTimer}
        onMouseLeave={hide}
      >
        <div id={contentId}>
          <p className="font-semibold text-text-primary">{label}</p>
          <div className="mt-f5 grid gap-f5 text-text-secondary">{children}</div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
