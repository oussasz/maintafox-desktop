import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type EmptyStateProps = {
  title: string;
  description?: string;
  icon?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  /** More actions, laid out in a row under the primary one. */
  children?: ReactNode;
  className?: string;
};

/**
 * Shared empty-state for list modules. Optional primary CTA mirrors the page-header create action.
 */
export function EmptyState({
  title,
  description,
  icon,
  actionLabel,
  onAction,
  actionDisabled,
  children,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-f8 rounded-tile border border-dashed border-surface-border px-f21 py-f34 text-center",
        className,
      )}
    >
      {icon ? <div className="text-text-muted">{icon}</div> : null}
      <p className="text-sm font-medium text-text-primary">{title}</p>
      {description ? <p className="max-w-sm text-xs text-text-muted">{description}</p> : null}
      {actionLabel && onAction ? (
        <Button size="sm" className="mt-f8" onClick={onAction} disabled={actionDisabled}>
          {actionLabel}
        </Button>
      ) : null}
      {children}
    </div>
  );
}
