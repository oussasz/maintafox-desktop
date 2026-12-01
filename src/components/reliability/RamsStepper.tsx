/**
 * Numbered steps of a guided RAMS flow (new study, study workspace): where you are, what is done,
 * what comes next. As tabs when every step can be opened directly (the study); as a plain
 * progress line otherwise (the new-study flow, opened in order).
 */
import { Check } from "lucide-react";
import { Fragment } from "react";

import { cn } from "@/lib/utils";

export interface RamsStep {
  key: string;
  label: string;
}

export function RamsStepper({
  steps,
  current,
  done = [],
  onSelect,
  label,
  idPrefix,
}: {
  steps: readonly RamsStep[];
  current: string;
  /** Steps shown as finished (a tick instead of the number). */
  done?: readonly string[];
  /** When given, every step is a tab that opens it. */
  onSelect?: (key: string) => void;
  /** Accessible name of the steps. */
  label: string;
  /** Ids of the tabs (`<prefix>-tab-<key>`) and their panels (`<prefix>-panel-<key>`). */
  idPrefix?: string;
}) {
  const index = steps.findIndex((s) => s.key === current);
  return (
    <div
      role={onSelect ? "tablist" : "list"}
      aria-label={label}
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-surface-border bg-surface-1 px-6 py-1"
    >
      {steps.map((s, i) => {
        const active = s.key === current;
        const finished = done.includes(s.key) || (!onSelect && i < index);
        const badge = (
          <span
            aria-hidden
            className={cn(
              "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
              active
                ? "bg-primary text-white"
                : finished
                  ? "bg-tone-success-bg text-tone-success-fg"
                  : "bg-surface-2 text-text-secondary",
            )}
          >
            {finished && !active ? <Check className="h-3.5 w-3.5" /> : i + 1}
          </span>
        );
        const body = (
          <>
            {badge}
            <span className={cn("whitespace-nowrap", active ? "font-semibold" : null)}>
              {s.label}
            </span>
          </>
        );
        return (
          <Fragment key={s.key}>
            {i > 0 ? (
              <span
                aria-hidden
                className={cn(
                  "h-px min-w-4 flex-1 max-w-12",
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
                  "inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-md px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
                  "inline-flex min-h-[44px] shrink-0 items-center gap-2 px-2 text-sm",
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
