import { AlertTriangle, XCircle } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A licence message floating over the open application: a solid card drawn with the app's own
 * colours. The sign-in alerts cannot be used here, their colours exist only on the sign-in screens.
 */
export function LicenceNotice({
  tone,
  title,
  action,
  children,
}: {
  tone: "warning" | "danger";
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const Icon = tone === "danger" ? XCircle : AlertTriangle;
  return (
    <div
      role="alert"
      className="flex w-fit max-w-full flex-wrap items-center gap-f13 rounded-tile border border-surface-border bg-surface-1 px-f13 py-f8 text-sm text-text-primary shadow-panel"
    >
      <Icon
        className={cn(
          "h-f21 w-f21 shrink-0",
          tone === "danger" ? "text-status-danger" : "text-status-warning",
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1 basis-[16rem]">
        {title ? <p className="font-semibold leading-snug">{title}</p> : null}
        <p>{children}</p>
      </div>
      {action}
    </div>
  );
}
