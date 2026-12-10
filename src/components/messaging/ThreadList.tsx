import { Link2, Paperclip, Star, TriangleAlert, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { EmptyState } from "@/components/ui/empty-state";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { cn } from "@/lib/utils";
import { type MessageFolder, type ThreadSummary, listThreads } from "@/services/messaging-service";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";

import { categoryText, formatMessageTime, initials, messagingErrorText } from "./messaging-format";

const FOLDER_ORDER: MessageFolder[] = ["inbox", "starred", "sent", "archived"];

export function ThreadList({
  selectedId,
  onOpen,
}: {
  selectedId: number | null;
  onOpen: (threadId: number) => void;
}) {
  const { t } = useTranslation("messaging");
  const folder = useMessagingUiStore((s) => s.folder);
  const setFolder = useMessagingUiStore((s) => s.setFolder);
  const listVersion = useMessagingUiStore((s) => s.listVersion);
  const unread = useMessagingUiStore((s) => s.unreadCount);
  const [search, setSearch] = useState("");
  // One request per pause in typing, not per keystroke.
  const debouncedSearch = useDebouncedValue(search, 250);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Only the latest request may answer (folder or search changed meanwhile).
  const requestToken = useRef(0);
  const load = useCallback(async () => {
    const token = ++requestToken.current;
    setLoading(true);
    setError(null);
    try {
      const rows = await listThreads(folder, debouncedSearch.trim() || undefined);
      if (token === requestToken.current) setThreads(rows);
    } catch (e) {
      if (token !== requestToken.current) return;
      setThreads([]);
      setError(messagingErrorText(e));
    } finally {
      if (token === requestToken.current) setLoading(false);
    }
  }, [folder, debouncedSearch]);

  // `listVersion` is bumped when a conversation changed (marked, sent).
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on version bump
  useEffect(() => {
    void load();
  }, [load, listVersion]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-f21 pb-f8">
        <div
          role="tablist"
          aria-label={t("title")}
          className="inline-flex gap-f3 rounded-control border border-surface-border bg-surface-1/80 p-f3"
        >
          {FOLDER_ORDER.map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={folder === f}
              onClick={() => setFolder(f)}
              className={cn(
                "inline-flex items-center py-f5 gap-f5 whitespace-nowrap rounded-control px-f13 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                folder === f
                  ? "bg-primary text-white"
                  : "text-text-secondary hover:text-text-primary",
              )}
            >
              {t(`folders.${f}`)}
              {f === "inbox" && unread > 0 ? <span className="font-mono">{unread}</span> : null}
            </button>
          ))}
        </div>
      </div>
      <SmartFilterBar
        className="border-b-0 px-f21"
        searchPlaceholder={t("search.placeholder")}
        searchValue={search}
        onSearchChange={setSearch}
        filters={[]}
        onReset={() => setSearch("")}
      />
      <div className="min-h-0 flex-1 overflow-auto" aria-busy={loading}>
        {error ? (
          <div className="px-f21 py-f13 text-sm text-status-danger" role="alert">
            {t("list.loadFailed")} {error}{" "}
            <button type="button" className="underline" onClick={() => void load()}>
              {t("list.retry")}
            </button>
          </div>
        ) : loading && threads.length === 0 ? (
          <p className="px-f21 py-f13 text-sm text-text-muted">{t("list.loading")}</p>
        ) : threads.length === 0 ? (
          <EmptyState
            title={t("list.emptyTitle")}
            description={search.trim() ? t("list.emptySearch") : t("list.emptyBody")}
          />
        ) : (
          <ul>
            {threads.map((th) => (
              <ThreadRow
                key={th.thread_id}
                thread={th}
                selected={th.thread_id === selectedId}
                onOpen={onOpen}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ThreadRow({
  thread: th,
  selected,
  onOpen,
}: {
  thread: ThreadSummary;
  selected: boolean;
  onOpen: (id: number) => void;
}) {
  const { t } = useTranslation("messaging");
  const unread = th.unread_count > 0;
  const who = th.last_author_is_me ? t("list.you") : (th.last_author_name ?? th.created_by_name);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(th.thread_id)}
        data-testid="thread-row"
        className={cn(
          "flex w-full items-start gap-f13 border-b border-surface-border px-f21 py-f13 text-left transition-colors hover:bg-surface-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selected && "bg-surface-1",
        )}
      >
        <span className="mt-f5 flex size-f34 shrink-0 items-center justify-center rounded-full bg-primary-bg text-xs font-semibold text-text-primary">
          {initials(who)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-f8">
            <span
              className={cn("truncate text-sm", unread ? "font-semibold" : "text-text-secondary")}
            >
              {who}
            </span>
            <span
              className={cn(
                "shrink-0 font-mono text-xs",
                unread ? "font-semibold text-primary dark:text-primary-light" : "text-text-muted",
              )}
            >
              {formatMessageTime(th.last_message_at)}
            </span>
          </span>
          <span className="flex items-center gap-f5">
            {th.is_important ? (
              <span className="inline-flex shrink-0 items-center gap-f3 text-xs font-medium text-text-warning">
                <TriangleAlert className="size-f13" aria-hidden />
                {t("list.important")}
              </span>
            ) : null}
            <span className={cn("truncate text-sm", unread && "font-semibold")}>
              {th.subject || t("list.noSubject")}
            </span>
          </span>
          <span className="flex items-center justify-between gap-f8">
            <span className="truncate text-sm text-text-muted">{th.snippet}</span>
            <span className="flex shrink-0 items-center gap-f5 text-text-muted">
              {th.category_label ? (
                <span className="text-xs">
                  {categoryText({ label: th.category_label, label_en: th.category_label_en })}
                </span>
              ) : null}
              {th.is_starred ? <Star className="size-f13" aria-label={t("list.starred")} /> : null}
              {th.is_muted ? <VolumeX className="size-f13" aria-label={t("list.muted")} /> : null}
              {th.has_links ? <Link2 className="size-f13" aria-label={t("list.hasLinks")} /> : null}
              {th.has_attachments ? (
                <Paperclip className="size-f13" aria-label={t("list.hasAttachments")} />
              ) : null}
              {unread ? (
                <span
                  className="rounded-chip bg-primary px-f5 font-mono text-2xs font-semibold leading-4 text-white"
                  aria-label={t("list.unread", { count: th.unread_count })}
                >
                  {th.unread_count}
                </span>
              ) : null}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}
