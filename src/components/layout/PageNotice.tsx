import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

interface PageNoticeProps {
  icon: LucideIcon;
  /** `danger` for a refusal or an error; `neutral` for a plain "nothing here". */
  tone?: "neutral" | "danger";
  title: string;
  body: string;
  /** Technical text kept under a "details" fold (an error message). */
  details?: ReactNode;
  detailsLabel?: string;
  /** The way back: one button. */
  action: ReactNode;
}

/**
 * A whole content area with one message and one way back (address with no screen, screen that
 * failed to render, route the user may not open): icon tile, title, one line, one button.
 */
export function PageNotice({
  icon: Icon,
  tone = "neutral",
  title,
  body,
  details,
  detailsLabel,
  action,
}: PageNoticeProps) {
  return (
    <div className="flex h-full min-h-[60vh] items-center justify-center p-f21">
      <div className="flex max-w-lg flex-col items-center gap-f13 text-center" role="alert">
        <div
          className={cn(
            "flex size-f55 items-center justify-center rounded-full",
            tone === "danger"
              ? "bg-tone-danger-bg text-tone-danger-fg"
              : "bg-surface-2 text-text-muted",
          )}
        >
          <Icon className="size-f21" aria-hidden />
        </div>
        <h1 className="text-title font-semibold text-text-primary">{title}</h1>
        <p className="text-sm text-text-secondary">{body}</p>
        {details ? (
          <details className="w-full text-xs text-text-muted">
            <summary className="cursor-pointer select-none">{detailsLabel}</summary>
            <p className="mt-f5 whitespace-pre-wrap break-words text-start">{details}</p>
          </details>
        ) : null}
        <div className="mt-f5">{action}</div>
      </div>
    </div>
  );
}
