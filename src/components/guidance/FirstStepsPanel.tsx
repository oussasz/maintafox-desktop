/**
 * "First steps" of a new plant, on the home page: the real order of things, each step ticked from
 * the plant's own data. Presentation only (`useFirstSteps` reads the data).
 */
import { ArrowRight, Check, Lock, type LucideIcon, X } from "lucide-react";
import { useId } from "react";

import { PHOTO_AREA, PhotoBackground } from "@/components/decor/PhotoArea";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type FirstStepState = "done" | "current" | "open" | "locked";

export interface FirstStepRow {
  id: string;
  icon: LucideIcon;
  title: string;
  /** Why it is needed, in one line. */
  reason: string;
  state: FirstStepState;
  /** The real record that ticked it, e.g. the name of the site. */
  doneWith?: string | undefined;
  /** What must exist first, e.g. "Après l'équipement". */
  lockedBy?: string | undefined;
  action: string;
  /** A second way for this step, e.g. "Je travaille seul". */
  aside?: { label: string; onSelect: () => void };
}

export interface FirstStepsPanelProps {
  title: string;
  progress: string;
  doneCount: number;
  steps: FirstStepRow[];
  onOpen: (id: string) => void;
  hideLabel: string;
  onHide: () => void;
  doneLabel: string;
  /** All done: one sentence, and the list can go. */
  complete?: { text: string; close: string };
  /** Useful next, never counted (phone access, a copy outside the PC). */
  next?: { label: string; items: { id: string; icon: LucideIcon; title: string }[] };
}

export function FirstStepsPanel(props: FirstStepsPanelProps) {
  const titleId = useId();
  const total = props.steps.length;
  return (
    <section
      aria-labelledby={titleId}
      data-testid="first-steps"
      className="overflow-hidden rounded-card bg-surface-1 shadow-soft"
    >
      <header
        className={cn(
          PHOTO_AREA,
          "flex min-h-f55 flex-wrap items-center gap-x-f21 py-f5 pe-f13 ps-f21",
        )}
      >
        <PhotoBackground photo="hall" className="object-[50%_62%]" />
        <h2 id={titleId} className="text-title font-semibold tracking-tight">
          {props.title}
        </h2>
        <div className="ms-auto flex items-center gap-f13">
          <p className="whitespace-nowrap text-title tabular-nums" aria-label={props.progress}>
            <span className="font-semibold">{props.doneCount}</span>
            <span className="text-white/70"> / {total}</span>
          </p>
          <div aria-hidden className="flex w-[8rem] gap-f3">
            {props.steps.map((s) => (
              <span
                key={s.id}
                className={cn(
                  "h-f5 flex-1 rounded-full",
                  // One solid colour: a see-through one lets the photo's bright spots show.
                  s.state === "done"
                    ? "bg-accent"
                    : "bg-[color-mix(in_srgb,white_20%,var(--color-navy))]",
                )}
              />
            ))}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-white hover:bg-white/10 hover:text-white"
            aria-label={props.hideLabel}
            title={props.hideLabel}
            onClick={props.onHide}
          >
            <X aria-hidden />
          </Button>
        </div>
      </header>
      <div className="p-f8">
        <ol>
          {props.steps.map((step, i) => (
            <Row
              key={step.id}
              step={step}
              number={i + 1}
              last={i === total - 1}
              onOpen={props.onOpen}
              doneLabel={props.doneLabel}
            />
          ))}
        </ol>
        {props.complete ? (
          <div
            role="status"
            className="mx-f13 mt-f8 flex flex-wrap items-center gap-f13 border-t border-surface-border pt-f8"
          >
            <p className="min-w-0 flex-1 text-sm font-semibold text-text-primary">
              {props.complete.text}
            </p>
            <Button type="button" onClick={props.onHide}>
              {props.complete.close}
            </Button>
          </div>
        ) : null}
        {props.next && props.next.items.length > 0 ? (
          <div className="mx-f13 mt-f8 flex flex-wrap items-center gap-f8 border-t border-surface-border pt-f8">
            <p className="text-sm font-semibold text-text-secondary">{props.next.label}</p>
            {props.next.items.map(({ id, icon: Icon, title }) => (
              <Button key={id} type="button" variant="ghost" onClick={() => props.onOpen(id)}>
                <Icon aria-hidden />
                {title}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function Row({
  step,
  number,
  last,
  onOpen,
  doneLabel,
}: {
  step: FirstStepRow;
  number: number;
  last: boolean;
  onOpen: (id: string) => void;
  doneLabel: string;
}) {
  const { state, icon: Icon } = step;
  const done = state === "done";
  return (
    <li
      className={cn(
        "relative flex items-center gap-f13 rounded-tile px-f13 py-f3 lg:py-f5",
        state === "current" && "bg-primary/[0.06] dark:bg-primary/20",
      )}
      aria-current={state === "current" ? "step" : undefined}
    >
      {last ? null : (
        <span
          aria-hidden
          className={cn(
            "absolute start-[29px] top-1/2 z-0 h-full w-[2px]",
            done ? "bg-primary" : "bg-surface-3",
          )}
        />
      )}
      <span
        aria-hidden
        className={cn(
          "relative z-[1] flex size-f34 shrink-0 items-center justify-center rounded-full",
          done
            ? "bg-primary text-white"
            : state === "current"
              ? "bg-accent text-brand-navy"
              : "border-2 border-surface-3 bg-surface-1 text-text-muted",
        )}
      >
        {done ? <Check className="size-f21" /> : <Icon className="size-f21" strokeWidth={1.75} />}
      </span>
      <div className="min-w-0 flex-1 lg:flex lg:items-center lg:gap-f21">
        <p
          className={cn(
            "text-sm font-semibold lg:w-[13rem] lg:shrink-0",
            done || state === "locked" ? "text-text-secondary" : "text-text-primary",
          )}
        >
          <span className="sr-only">{number}. </span>
          {step.title}
          {done ? <span className="sr-only"> ({doneLabel})</span> : null}
        </p>
        <p className="text-sm text-text-muted">{done ? (step.doneWith ?? "") : step.reason}</p>
      </div>
      {step.aside ? (
        <Button type="button" variant="ghost" className="shrink-0" onClick={step.aside.onSelect}>
          {step.aside.label}
        </Button>
      ) : null}
      {state === "current" || state === "open" ? (
        <Button
          type="button"
          variant={state === "current" ? "default" : "outline"}
          className="shrink-0"
          data-step-action=""
          onClick={() => onOpen(step.id)}
        >
          {step.action}
          <ArrowRight aria-hidden />
        </Button>
      ) : state === "locked" ? (
        <Button
          type="button"
          variant="ghost"
          className="shrink-0 pe-0 text-text-muted hover:bg-transparent"
          onClick={() => onOpen(step.id)}
        >
          <Lock aria-hidden />
          {step.lockedBy}
        </Button>
      ) : null}
    </li>
  );
}
