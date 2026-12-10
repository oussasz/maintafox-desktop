import type { ReactNode } from "react";

import { ResizableSplit } from "@/components/layout/ResizableSplit";

/**
 * Full screen: the list and one second pane, in the app's shared split (draggable, width kept on
 * this computer). The second pane is the conversation, or the composer while writing a new
 * message (the conversation comes back on send or cancel), so nothing overflows at 1280 px.
 */
export function MessagingFullScreenLayout({
  list,
  detail,
  side,
}: {
  list: ReactNode;
  detail: ReactNode;
  /** The composer: shown in place of the conversation while composing. */
  side: ReactNode | null;
}) {
  return (
    <div className="flex min-h-0 flex-1" data-testid="messaging-fullscreen">
      <ResizableSplit
        storageKey="messaging.fullscreen"
        defaultShare={0.4}
        minStart={420}
        minEnd={480}
        start={list}
        end={side ?? detail}
        startClassName="flex min-h-0 flex-col"
        endClassName="flex min-h-0 flex-col"
      />
    </div>
  );
}
