/**
 * One feature of the reliability (RAMS) home: what it is, the question it answers, its main
 * figure when it has one, and the button that opens it.
 */
import { ArrowRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { mfCard } from "@/design-system/tokens";
import { type Tone, mfTone } from "@/design-system/tone";
import { cn } from "@/lib/utils";

export function RamsFeatureCard({
  icon: Icon,
  title,
  question,
  figure,
  figureUnit,
  figureLine,
  figureTone,
  actionLabel,
  onAction,
  actionDisabled,
  actionReason,
  primary,
  children,
  testId,
}: {
  icon: LucideIcon;
  title: string;
  /** The question the feature answers, in the words of the maintenance team. */
  question: string;
  /** Main figure, already formatted ("—" when not known). */
  figure?: string;
  figureUnit?: string;
  /** What the figure is, in one line. */
  figureLine?: string;
  figureTone?: Tone;
  actionLabel: string;
  onAction: () => void;
  actionDisabled?: boolean;
  /** Why the action is unavailable (the right it needs). */
  actionReason?: string;
  /** The card's button is the main one of the row. */
  primary?: boolean;
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <section
      className={cn(mfCard.panel, "flex min-w-0 flex-col gap-3")}
      aria-label={title}
      data-testid={testId}
    >
      <div className="flex items-start gap-3">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-bg text-primary">
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-text-primary">{title}</h3>
          <p className="mt-0.5 text-sm text-text-secondary">{question}</p>
        </div>
      </div>
      {figure != null ? (
        <div>
          <p
            className={cn(
              "font-mono text-3xl font-semibold tabular-nums text-text-primary",
              figureTone ? mfTone[figureTone].text : null,
            )}
          >
            {figure}
            {figureUnit ? (
              <span className="ms-1 text-base font-normal text-text-muted">{figureUnit}</span>
            ) : null}
          </p>
          {figureLine ? <p className="text-xs text-text-muted">{figureLine}</p> : null}
        </div>
      ) : null}
      {children}
      <div className="mt-auto pt-1">
        <Button
          variant={primary ? "default" : "outline"}
          className="h-11 w-full justify-between"
          onClick={onAction}
          disabled={actionDisabled}
          title={actionReason}
        >
          {actionLabel}
          <ArrowRight className="h-4 w-4" aria-hidden />
        </Button>
      </div>
    </section>
  );
}
