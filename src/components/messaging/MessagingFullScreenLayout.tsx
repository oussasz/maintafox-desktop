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
  /** The composer: its column exists only while composing (two panes otherwise). */
  side: ReactNode | null;
}) {
  return (
    <div className="flex min-h-0 flex-1" data-testid="messaging-fullscreen">
      <section className="flex w-[320px] shrink-0 flex-col border-e border-surface-border">
        {list}
      </section>
      <section className="flex min-w-[340px] flex-1 flex-col border-e border-surface-border">
        {detail}
      </section>
      {side ? <section className="flex w-[380px] shrink-0 flex-col">{side}</section> : null}
    </div>
  );
}
