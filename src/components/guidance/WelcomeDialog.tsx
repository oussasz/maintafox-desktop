/** The one short welcome of a new plant: what comes first, what follows, and where to find it again. */
import { CircleHelp, type LucideIcon } from "lucide-react";
import { useRef } from "react";

import { PHOTO_AREA, PhotoBackground } from "@/components/decor/PhotoArea";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { OWN_WINDOW } from "./quiet-moment";

export interface WelcomeDialogProps {
  open: boolean;
  title: string;
  body: string;
  chain: { id: string; icon: LucideIcon; label: string }[];
  /** The chain is an order to follow: a line joins its marks and the first one stands out. */
  linked?: boolean;
  again: string;
  /** Left out when there is nothing to start: one button closes. */
  laterLabel?: string;
  startLabel: string;
  onLater: () => void;
  onStart: () => void;
  /** The window is gone: where the focus goes. Nobody opened it, so there is no place to go back to. */
  onClosed: () => void;
}

export function WelcomeDialog(props: WelcomeDialogProps) {
  const startRef = useRef<HTMLButtonElement>(null);
  const half = 50 / Math.max(1, props.chain.length);
  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onLater())}>
      <DialogContent
        {...{ [OWN_WINDOW]: "" }}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          startRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          props.onClosed();
        }}
        className="flex max-h-[90vh] w-[calc(100vw-26px)] max-w-[38rem] flex-col gap-0 overflow-hidden p-0 sm:rounded-card [&>button]:top-[1.0625rem] [&>button]:text-white [&>button]:opacity-100"
      >
        <div
          className={cn(
            PHOTO_AREA,
            "flex min-h-[5.5625rem] shrink-0 flex-col justify-center px-f34 py-f13",
          )}
        >
          <PhotoBackground photo="hall" className="object-[50%_62%]" />
          <DialogTitle className="pe-f34 text-title font-semibold tracking-tight text-white">
            {props.title}
          </DialogTitle>
          <DialogDescription className="text-sm text-white/80">{props.body}</DialogDescription>
        </div>
        <div className="min-h-0 overflow-y-auto px-f34 pt-f34">
          <ol className="relative flex">
            {/* One line from the first place to the last, behind the marks. */}
            {props.linked ? (
              <li
                aria-hidden
                className="absolute top-[26px] h-[2px] bg-surface-3"
                style={{ left: `${half}%`, right: `${half}%` }}
              />
            ) : null}
            {props.chain.map(({ id, icon: Icon, label }, i) => (
              <li
                key={id}
                className="relative flex min-w-0 flex-1 flex-col items-center gap-f8 text-center"
              >
                <span aria-hidden className="rounded-full bg-surface-1 px-f5">
                  <span
                    className={
                      props.linked && i === 0
                        ? "flex size-f55 items-center justify-center rounded-full bg-accent text-brand-navy"
                        : "flex size-f55 items-center justify-center rounded-full bg-primary/10 text-primary dark:bg-primary/40 dark:text-white"
                    }
                  >
                    <Icon className="size-[26px]" strokeWidth={1.75} />
                  </span>
                </span>
                <span className="max-w-full text-sm font-semibold text-text-primary">{label}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-f13 px-f34 pb-f34 pt-f34">
          <p className="flex items-center gap-f8 text-sm text-text-muted">
            <CircleHelp className="size-f21 shrink-0" strokeWidth={1.75} aria-hidden />
            {props.again}
          </p>
          <span className="ms-auto flex gap-f8">
            {props.laterLabel ? (
              <Button type="button" variant="ghost" onClick={props.onLater}>
                {props.laterLabel}
              </Button>
            ) : null}
            <Button ref={startRef} type="button" onClick={props.onStart}>
              {props.startLabel}
            </Button>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
