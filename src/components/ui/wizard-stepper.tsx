/**
 * Numbered steps of a guided flow (imports, new study): where you are, what is done, what comes
 * next. As tabs when every step can be opened directly; as a plain progress line otherwise (a flow
 * opened in order). `WizardPanel` is the one card that holds the steps, the title and body of the
 * current step, and its actions.
 */
import { Check } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { mfWizard } from "@/design-system/tokens";
import { type Tone, mfTone } from "@/design-system/tone";
import { cn } from "@/lib/utils";

export interface WizardStep {
  key: string;
  label: string;
}

export interface WizardStepperProps {
  steps: readonly WizardStep[];
  current: string;
  /** Steps shown as finished (a tick instead of the number). */
  done?: readonly string[];
  /** When given, every step is a tab that opens it. */
  onSelect?: (key: string) => void;
  /** Accessible name of the steps. */
  label: string;
  /** Ids of the tabs (`<prefix>-tab-<key>`) and their panels (`<prefix>-panel-<key>`). */
  idPrefix?: string;
  /** Replaces the default strip classes (the strip under a page header, or inside a panel). */
  className?: string;
}

export function WizardStepper({
  steps,
  current,
  done = [],
  onSelect,
  label,
  idPrefix,
  className,
}: WizardStepperProps) {
  const { t } = useTranslation("common");
  const index = steps.findIndex((s) => s.key === current);
  return (
    <div
      role={onSelect ? "tablist" : "list"}
      aria-label={label}
      className={cn(mfWizard.steps, className)}
    >
      {steps.map((s, i) => {
        const active = s.key === current;
        const finished = done.includes(s.key) || (!onSelect && i < index);
        const body = (
          <>
            <span
              aria-hidden
              className={cn(
                "inline-flex size-f21 shrink-0 items-center justify-center rounded-chip text-xs font-semibold",
                active
                  ? "bg-primary text-primary-foreground"
                  : finished
                    ? "bg-tone-success-bg text-tone-success-fg"
                    : "bg-surface-2 text-text-secondary",
              )}
            >
              {finished && !active ? <Check className="size-f13" /> : i + 1}
            </span>
            <span className={cn("whitespace-nowrap", active ? "font-semibold" : null)}>
              {s.label}
            </span>
            {finished && !active ? (
              <span className="sr-only">({t("ds.wizard.stepDone")})</span>
            ) : null}
          </>
        );
        return (
          <Fragment key={s.key}>
            {i > 0 ? (
              <span
                aria-hidden
                className={cn(
                  "h-px min-w-f13 max-w-f55 flex-1",
                  i <= index ? "bg-primary" : "bg-surface-border",
                )}
              />
            ) : null}
            {onSelect ? (
              <button
                type="button"
                role="tab"
                id={idPrefix ? `${idPrefix}-tab-${s.key}` : undefined}
                aria-selected={active}
                aria-controls={idPrefix ? `${idPrefix}-panel-${s.key}` : undefined}
                tabIndex={active ? 0 : -1}
                onClick={() => onSelect(s.key)}
                onKeyDown={(e) => {
                  // Tabs pattern: arrows move between steps, Home / End to the first / last.
                  const last = steps.length - 1;
                  const to =
                    e.key === "ArrowRight"
                      ? Math.min(i + 1, last)
                      : e.key === "ArrowLeft"
                        ? Math.max(i - 1, 0)
                        : e.key === "Home"
                          ? 0
                          : e.key === "End"
                            ? last
                            : null;
                  if (to == null) return;
                  e.preventDefault();
                  const next = steps[to];
                  if (next) {
                    onSelect(next.key);
                    if (idPrefix) document.getElementById(`${idPrefix}-tab-${next.key}`)?.focus();
                  }
                }}
                className={cn(
                  "inline-flex min-h-f34 shrink-0 items-center gap-f8 rounded-control px-f8 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active ? "text-primary" : "text-text-secondary hover:text-text-primary",
                )}
              >
                {body}
              </button>
            ) : (
              <span
                role="listitem"
                aria-current={active ? "step" : undefined}
                className={cn(
                  "inline-flex min-h-f34 shrink-0 items-center gap-f8 px-f8 text-sm",
                  active ? "text-primary" : "text-text-secondary",
                )}
              >
                {body}
              </span>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

export interface WizardPanelProps {
  /** The `WizardStepper` shown on top of the panel. */
  stepper?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  /** Actions of the step (buttons, a reason why one is off). */
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function WizardPanel({
  stepper,
  title,
  description,
  footer,
  children,
  className,
}: WizardPanelProps) {
  return (
    <section className={cn(mfWizard.panel, className)}>
      {stepper}
      {title != null || description != null ? (
        <header className={mfWizard.header}>
          {title != null ? <h2 className={mfWizard.title}>{title}</h2> : null}
          {description != null ? <p className={mfWizard.description}>{description}</p> : null}
        </header>
      ) : null}
      {children != null ? <div className={mfWizard.body}>{children}</div> : null}
      {footer != null ? <footer className={mfWizard.footer}>{footer}</footer> : null}
    </section>
  );
}

/** A failed step, in words, in the panel (a failed *load* is an `ErrorState`, see data-state.tsx). */
export function WizardAlert({
  children,
  tone = "danger",
  role = "alert",
  className,
  ...rest
}: {
  children: ReactNode;
  tone?: Tone;
  role?: "alert" | "status";
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <p
      role={role}
      className={cn(
        "rounded-tile border px-f13 py-f8 text-sm",
        mfTone[tone].panel,
        mfTone[tone].text,
        className,
      )}
      {...rest}
    >
      {children}
    </p>
  );
}

export interface WizardFigure {
  label: string;
  value: number | string;
  tone?: Tone;
}

/** The counts of a step (rows read, created, refused …): one tile each, the figure first. */
export function WizardFigures({
  items,
  className,
  ...rest
}: {
  items: readonly WizardFigure[];
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <div className={cn("grid grid-cols-2 gap-f13 sm:grid-cols-4", className)} {...rest}>
      {items.map((it) => (
        <div
          key={it.label}
          className="rounded-tile border border-surface-border bg-surface-2/40 px-f13 py-f8"
        >
          <p
            className={cn(
              "text-figure font-semibold tabular-nums leading-none",
              it.tone && it.tone !== "neutral" ? mfTone[it.tone].text : "text-text-primary",
            )}
          >
            {it.value}
          </p>
          <p className="mt-f5 text-xs text-text-secondary">{it.label}</p>
        </div>
      ))}
    </div>
  );
}
