import type { ReactNode } from "react";

/**
 * Three panes side by side: list | conversation | composer-or-empty. Plain columns for now; the
 * shared `ResizableSplit` (PR #396) replaces this body once it is merged. Kept in one component
 * so that swap touches nothing else.
 */
export function MessagingFullScreenLayout({
  list,
  detail,
  side,
}: {
  list: ReactNode;
  detail: ReactNode;
  side: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1" data-testid="messaging-fullscreen">
      <section className="flex w-[360px] shrink-0 flex-col border-e border-surface-border">
        {list}
      </section>
      <section className="flex min-w-0 flex-1 flex-col border-e border-surface-border">
        {detail}
      </section>
      <section className="flex w-[420px] shrink-0 flex-col">{side}</section>
    </div>
  );
}
