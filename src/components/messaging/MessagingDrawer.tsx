import { ArrowLeft, Maximize2, Minimize2, PenSquare, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { mfSideDrawer } from "@/design-system";
import { usePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import { MESSAGES_BUTTON_ID, useMessagingUiStore } from "@/stores/messaging-ui-store";
import { P } from "@shared/rbac/permissions.generated";

import { Composer } from "./Composer";
import { MessagingFullScreenLayout } from "./MessagingFullScreenLayout";
import { ThreadList } from "./ThreadList";
import { ThreadView } from "./ThreadView";

/** Right-side drawer under the top bar; the page stays usable beside it. Nothing while closed. */
export function MessagingDrawer() {
  const open = useMessagingUiStore((s) => s.open);
  if (!open) return null;
  return <MessagingDrawerPanel />;
}

function MessagingDrawerPanel() {
  const { t } = useTranslation("messaging");
  const { can } = usePermissions();
  const fullScreen = useMessagingUiStore((s) => s.fullScreen);
  const view = useMessagingUiStore((s) => s.view);
  const folder = useMessagingUiStore((s) => s.folder);
  const selectedThreadId = useMessagingUiStore((s) => s.selectedThreadId);
  const unread = useMessagingUiStore((s) => s.unreadCount);
  const { closeDrawer, setFullScreen, showList, openThread, openCompose, bumpList } =
    useMessagingUiStore.getState();

  const asideRef = useRef<HTMLElement>(null);

  // Focus goes into the drawer when it opens and back to the Messages button when it closes.
  useEffect(() => {
    asideRef.current?.focus();
    return () => document.getElementById(MESSAGES_BUTTON_ID)?.focus();
  }, []);

  // Beside the page while the page keeps its minimum width; over it otherwise. The same element
  // only changes its classes, so it keeps its width, scroll and focus.
  const [overPage, setOverPage] = useState(false);
  useEffect(() => {
    const room = asideRef.current?.parentElement;
    if (room == null) return;
    const measure = () =>
      setOverPage(room.clientWidth - mfSideDrawer.widthPx < mfSideDrawer.pageMinPx);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(room);
    return () => ro.disconnect();
  }, []);

  if (!can(P.MSG_USE)) return null;

  const onSent = (threadId: number) => {
    bumpList();
    openThread(threadId);
    void useMessagingUiStore.getState().refreshUnread();
  };
  const compose = (
    <Composer
      onSent={onSent}
      onCancel={() => (selectedThreadId ? openThread(selectedThreadId) : showList())}
    />
  );
  const empty = (text: string) => <p className="m-auto px-f21 text-sm text-text-muted">{text}</p>;

  const inSideDetail = !fullScreen && view !== "list";
  const heading = inSideDetail
    ? view === "compose"
      ? t("compose.title")
      : String(t(`folders.${folder}`))
    : t("title");

  return (
    <aside
      ref={asideRef}
      tabIndex={-1}
      onKeyDown={(e) => {
        // An open list inside (category select, menus) handles its own Escape first.
        if (e.key === "Escape" && !e.defaultPrevented) closeDrawer();
      }}
      aria-label={t("title")}
      data-testid="messaging-drawer"
      className={cn(
        "flex min-h-0 flex-col border-s border-surface-border bg-surface-0 focus:outline-none",
        fullScreen ? "min-w-0 flex-1" : "w-[420px] shrink-0",
        !fullScreen && overPage && mfSideDrawer.overlay,
      )}
      data-placement={fullScreen ? "full" : overPage ? "over" : "beside"}
    >
      <header className="flex shrink-0 items-center gap-f8 px-f21 py-f13">
        {inSideDetail ? (
          <Button
            type="button"
            variant="ghost"
            size="iconCompact"
            aria-label={t("back")}
            onClick={showList}
          >
            <ArrowLeft aria-hidden />
          </Button>
        ) : null}
        <h2 className="min-w-0 truncate text-title font-semibold text-text-primary">
          {String(heading)}
        </h2>
        {!inSideDetail && unread > 0 ? (
          <span className="rounded-chip bg-surface-2 px-f8 font-mono text-xs">{unread}</span>
        ) : null}
        <div className="ms-auto flex shrink-0 items-center gap-f3">
          <Button
            type="button"
            variant="ghost"
            size="iconCompact"
            aria-label={t("newMessage")}
            title={t("newMessage")}
            onClick={openCompose}
          >
            <PenSquare aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="iconCompact"
            aria-label={fullScreen ? t("reduce") : t("fullScreen")}
            title={fullScreen ? t("reduce") : t("fullScreen")}
            onClick={() => setFullScreen(!fullScreen)}
          >
            {fullScreen ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="iconCompact"
            aria-label={t("close")}
            title={t("close")}
            onClick={closeDrawer}
          >
            <X aria-hidden />
          </Button>
        </div>
      </header>

      {fullScreen ? (
        <MessagingFullScreenLayout
          list={<ThreadList selectedId={selectedThreadId} onOpen={openThread} />}
          detail={
            selectedThreadId != null ? (
              <ThreadView threadId={selectedThreadId} />
            ) : (
              empty(t("pane.noThread"))
            )
          }
          side={view === "compose" ? compose : null}
        />
      ) : view === "compose" ? (
        compose
      ) : view === "thread" && selectedThreadId != null ? (
        <ThreadView threadId={selectedThreadId} />
      ) : (
        <ThreadList selectedId={selectedThreadId} onOpen={openThread} />
      )}
    </aside>
  );
}
