import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  Link2,
  Reply,
  Send,
  Star,
  TriangleAlert,
  UserPlus,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  type LinkKind,
  type MessageMark,
  type MessageView,
  type RecipientOption,
  type RecordCard as RecordCardData,
  type ThreadDetail,
  addParticipants,
  getThread,
  markThread,
  sendMessage,
} from "@/services/messaging-service";
import { pushAppToast } from "@/store/app-toast-store";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";

import { AttachmentList } from "./AttachmentList";
import { AttachmentPicker } from "./AttachmentPicker";
import { LinkPicker } from "./LinkPicker";
import { RecipientPicker } from "./RecipientPicker";
import { RecordCard } from "./RecordCard";
import { fileProblem, uploadMessageFiles } from "./attachments-upload";
import {
  BODY_MAX,
  categoryText,
  formatMessageTime,
  initials,
  messagingErrorText,
} from "./messaging-format";

function IconAction({
  label,
  onClick,
  children,
  pressed,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  pressed?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="iconCompact"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export function ThreadView({ threadId }: { threadId: number }) {
  const { t } = useTranslation("messaging");
  const bumpList = useMessagingUiStore((s) => s.bumpList);
  const refreshUnread = useMessagingUiStore((s) => s.refreshUnread);
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<MessageView | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newPeople, setNewPeople] = useState<RecipientOption[]>([]);
  const firstUnreadRef = useRef<HTMLDivElement | null>(null);
  const scrolledFor = useRef<number | null>(null);

  // Each call takes a token: only the latest answer is shown (a quick thread switch must not
  // bring back the previous conversation).
  const loadToken = useRef(0);
  const load = useCallback(async () => {
    const token = ++loadToken.current;
    try {
      const detail = await getThread(threadId);
      if (token !== loadToken.current) return null;
      setThread(detail);
      setError(null);
      return detail;
    } catch (e) {
      if (token !== loadToken.current) return null;
      setError(messagingErrorText(e));
      return null;
    }
  }, [threadId]);

  useEffect(() => {
    let cancelled = false;
    setThread(null);
    setReplyTo(null);
    scrolledFor.current = null;
    void (async () => {
      const detail = await load();
      if (!detail || cancelled) return;
      if (detail.first_unread_message_id != null) {
        try {
          await markThread(threadId, "read");
          bumpList();
          void refreshUnread();
        } catch {
          /* the IPC layer reported it */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [threadId, load, bumpList, refreshUnread]);

  // Scroll to the first unread message once per opened conversation.
  useEffect(() => {
    if (!thread || scrolledFor.current === thread.thread_id) return;
    scrolledFor.current = thread.thread_id;
    firstUnreadRef.current?.scrollIntoView?.({ block: "start" });
  }, [thread]);

  async function mark(mark: MessageMark) {
    setActionError(null);
    try {
      await markThread(threadId, mark);
      await load();
      bumpList();
      void refreshUnread();
    } catch (e) {
      setActionError(messagingErrorText(e));
    }
  }

  async function addPeople() {
    if (newPeople.length === 0) return;
    setActionError(null);
    try {
      await addParticipants(
        threadId,
        newPeople.map((r) => ({ kind: r.kind as "user" | "team" | "msg_group", id: r.id })),
      );
      pushAppToast({ title: t("thread.addParticipantsDone"), variant: "success" });
      setNewPeople([]);
      setAddOpen(false);
      await load();
    } catch (e) {
      setActionError(messagingErrorText(e));
    }
  }

  if (error) {
    return (
      <p className="px-f21 py-f13 text-sm text-status-danger" role="alert">
        {t("thread.loadFailed")} {error}
      </p>
    );
  }
  if (!thread)
    return <p className="px-f21 py-f13 text-sm text-text-muted">{t("thread.loading")}</p>;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="thread-view">
      <div className="shrink-0 space-y-f5 border-b border-surface-border px-f21 pb-f13">
        <div className="flex items-start justify-between gap-f8">
          <h3 className="min-w-0 text-title font-semibold leading-tight text-text-primary">
            {thread.subject}
          </h3>
          <div className="flex shrink-0 items-center">
            <IconAction
              label={thread.is_starred ? t("thread.unstar") : t("thread.star")}
              pressed={thread.is_starred}
              onClick={() => void mark(thread.is_starred ? "unstar" : "star")}
            >
              <Star className={cn(thread.is_starred && "fill-current")} aria-hidden />
            </IconAction>
            <IconAction
              label={thread.is_archived ? t("thread.unarchive") : t("thread.archive")}
              onClick={() => void mark(thread.is_archived ? "unarchive" : "archive")}
            >
              {thread.is_archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
            </IconAction>
            <IconAction
              label={thread.is_muted ? t("thread.unmute") : t("thread.mute")}
              pressed={thread.is_muted}
              onClick={() => void mark(thread.is_muted ? "unmute" : "mute")}
            >
              {thread.is_muted ? <BellOff aria-hidden /> : <Bell aria-hidden />}
            </IconAction>
            <IconAction label={t("thread.addParticipants")} onClick={() => setAddOpen((v) => !v)}>
              <UserPlus aria-hidden />
            </IconAction>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-f13 gap-y-f3 text-sm">
          {thread.is_important ? (
            <span className="inline-flex items-center gap-f3 font-medium text-text-warning">
              <TriangleAlert className="size-f13" aria-hidden />
              {t("thread.important")}
            </span>
          ) : null}
          {thread.category_label ? (
            <span className="text-text-secondary">
              {categoryText({ label: thread.category_label, label_en: thread.category_label_en })}
            </span>
          ) : null}
        </div>
        <p className="text-sm text-text-secondary">
          <span className="sr-only">{t("thread.participants")}: </span>
          {thread.participants.map((p) => p.label).join(" · ")}
        </p>
        {addOpen ? (
          <div className="space-y-f8 rounded-card bg-surface-2 p-f13">
            <RecipientPicker
              selected={newPeople}
              onChange={setNewPeople}
              exclude={thread.participants.map((p) => ({
                kind: p.kind,
                id: p.ref_id,
                label: p.label,
                detail: p.code,
                member_count: null,
              }))}
            />
            <Button
              type="button"
              size="sm"
              disabled={newPeople.length === 0}
              onClick={() => void addPeople()}
            >
              {t("compose.add")}
            </Button>
          </div>
        ) : null}
        {actionError ? (
          <p className="text-sm text-status-danger" role="alert">
            {actionError}
          </p>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 space-y-f13 overflow-auto px-f21 py-f13">
        {thread.messages.map((m) => {
          const isFirstUnread = m.message_id === thread.first_unread_message_id;
          return (
            <div key={m.message_id}>
              {isFirstUnread ? (
                <div
                  ref={firstUnreadRef}
                  className="mb-f13 flex items-center gap-f8 text-sm font-medium text-primary"
                >
                  <span className="h-px flex-1 bg-primary/40" />
                  {t("thread.newMarker")}
                  <span className="h-px flex-1 bg-primary/40" />
                </div>
              ) : null}
              <MessageCard message={m} onReply={() => setReplyTo(m)} />
            </div>
          );
        })}
      </div>

      <ReplyBox
        key={threadId}
        threadId={threadId}
        replyTo={replyTo}
        onCancelReply={() => setReplyTo(null)}
        onSent={async () => {
          setReplyTo(null);
          await load();
          bumpList();
        }}
      />
    </div>
  );
}

function MessageCard({ message: m, onReply }: { message: MessageView; onReply: () => void }) {
  const { t } = useTranslation("messaging");
  return (
    <article
      className="space-y-f8 rounded-card border border-surface-border bg-surface-1 p-f13"
      data-testid="message-card"
    >
      <header className="flex items-start gap-f8">
        <span className="flex size-f34 shrink-0 items-center justify-center rounded-full bg-primary-bg text-xs font-semibold text-text-primary">
          {initials(m.author_name)}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{m.author_name}</span>
        <span className="shrink-0 font-mono text-xs text-text-muted">
          {formatMessageTime(m.sent_at)}
        </span>
        <IconAction label={t("thread.replyTo")} onClick={onReply}>
          <Reply aria-hidden />
        </IconAction>
      </header>
      {m.reply_to ? (
        <blockquote className="border-s-2 border-surface-border ps-f8 text-sm text-text-muted">
          <span className="block text-xs font-medium">
            {t("thread.replyingTo", { name: m.reply_to.author_name })}
          </span>
          <span className="line-clamp-2">{m.reply_to.excerpt}</span>
        </blockquote>
      ) : null}
      <p className="whitespace-pre-wrap break-words text-sm text-text-primary">{m.body}</p>
      {m.links.map((l, i) => (
        <RecordCard key={`${l.record_kind}-${l.record_id ?? l.code ?? i}`} card={l} />
      ))}
      <AttachmentList attachments={m.attachments} />
    </article>
  );
}

function ReplyBox({
  threadId,
  replyTo,
  onCancelReply,
  onSent,
}: {
  threadId: number;
  replyTo: MessageView | null;
  onCancelReply: () => void;
  onSent: () => Promise<void>;
}) {
  const { t } = useTranslation("messaging");
  const [body, setBody] = useState("");
  const [links, setLinks] = useState<RecordCardData[]>([]);
  const [showLinks, setShowLinks] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sentMessageId, setSentMessageId] = useState<number | null>(null);

  async function submit() {
    setError(null);
    if (sentMessageId == null) {
      if (body.trim() === "") return setError(t("compose.validation.body"));
      if (body.length > BODY_MAX)
        return setError(t("compose.validation.bodyTooLong", { max: BODY_MAX }));
    }
    if (files.some((f) => fileProblem(f))) return;
    setSending(true);
    try {
      let messageId = sentMessageId;
      if (messageId == null) {
        const sent = await sendMessage({
          thread_id: threadId,
          body,
          reply_to_message_id: replyTo?.message_id ?? null,
          links: links.flatMap((l) =>
            l.record_id == null
              ? []
              : [{ record_kind: l.record_kind as LinkKind, record_id: l.record_id }],
          ),
        });
        messageId = sent.message_id;
        // The message is sent: its text is not kept, only the files that still have to go.
        setSentMessageId(messageId);
        setBody("");
        setLinks([]);
        setShowLinks(false);
        await onSent();
      }
      const failed = await uploadMessageFiles(messageId, files);
      setFiles(failed);
      if (failed.length === 0) setSentMessageId(null);
    } catch (e) {
      setError(messagingErrorText(e));
    } finally {
      setSending(false);
    }
  }

  function dismissFailedFiles() {
    setFiles([]);
    setSentMessageId(null);
    setError(null);
  }

  return (
    <div className="shrink-0 space-y-f5 border-t border-surface-border px-f21 py-f13">
      {replyTo ? (
        <div className="flex items-center justify-between gap-f8 text-xs text-text-muted">
          <span className="truncate">{t("thread.replyingTo", { name: replyTo.author_name })}</span>
          <button type="button" className="underline" onClick={onCancelReply}>
            {t("thread.cancelReply")}
          </button>
        </div>
      ) : null}
      {showLinks ? <LinkPicker selected={links} onChange={setLinks} /> : null}
      <Textarea
        rows={3}
        value={body}
        placeholder={replyTo ? t("thread.replyPlaceholder") : t("thread.replyAll")}
        aria-label={t("thread.replyPlaceholder")}
        onChange={(e) => setBody(e.target.value)}
      />
      {error ? (
        <p className="text-xs text-status-danger" role="alert">
          {error}
        </p>
      ) : null}
      {sentMessageId != null && files.length > 0 ? (
        <p className="text-xs text-status-danger" role="alert">
          {t("compose.attachmentsFailed", { names: files.map((f) => f.name).join(", ") })}{" "}
          <button type="button" className="underline" onClick={dismissFailedFiles}>
            {t("compose.cancel")}
          </button>
        </p>
      ) : null}
      <div className="flex items-center gap-f5">
        <Button
          type="button"
          variant="outline"
          size="iconCompact"
          aria-label={t("compose.links")}
          title={t("compose.links")}
          onClick={() => setShowLinks((v) => !v)}
        >
          <Link2 aria-hidden />
        </Button>
        <AttachmentPicker files={files} onChange={setFiles} compact />
        <Button
          type="button"
          className="ms-auto shrink-0"
          onClick={() => void submit()}
          disabled={sending}
        >
          <Send aria-hidden />
          {sending
            ? t("compose.sending")
            : sentMessageId != null
              ? t("compose.retryAttachments")
              : t("thread.send")}
        </Button>
      </div>
    </div>
  );
}
