import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  type LinkKind,
  type RecipientOption,
  type RecordCard as RecordCardData,
  createThread,
} from "@/services/messaging-service";
import { pushAppToast } from "@/store/app-toast-store";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";

import { AttachmentPicker } from "./AttachmentPicker";
import { CategorySelect } from "./CategorySelect";
import { LinkPicker } from "./LinkPicker";
import { RecipientPicker } from "./RecipientPicker";
import { fileProblem, uploadMessageFiles } from "./attachments-upload";
import { BODY_MAX, SUBJECT_MAX, messagingErrorText } from "./messaging-format";

export interface ComposerValidation {
  recipients?: string;
  subject?: string;
  body?: string;
}

export function validateComposer(
  t: (k: string, o?: Record<string, unknown>) => string,
  v: { recipients: unknown[]; subject: string; body: string },
): ComposerValidation {
  const out: ComposerValidation = {};
  if (v.recipients.length === 0) out.recipients = t("compose.validation.recipients");
  if (v.subject.trim() === "") out.subject = t("compose.validation.subject");
  else if (v.subject.length > SUBJECT_MAX)
    out.subject = t("compose.validation.subjectTooLong", { max: SUBJECT_MAX });
  if (v.body.trim() === "") out.body = t("compose.validation.body");
  else if (v.body.length > BODY_MAX)
    out.body = t("compose.validation.bodyTooLong", { max: BODY_MAX });
  return out;
}

export function Composer({
  onSent,
  onCancel,
}: {
  onSent: (threadId: number) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("messaging");
  const draft = useMessagingUiStore((st) => st.draft);
  const patchDraft = useMessagingUiStore((st) => st.patchDraft);
  const clearDraft = useMessagingUiStore((st) => st.clearDraft);
  const { recipients, subject, category, important, body, links, files, sent: alreadySent } = draft;
  const setRecipients = (v: RecipientOption[]) => patchDraft({ recipients: v });
  const setSubject = (v: string) => patchDraft({ subject: v });
  const setCategory = (v: string | null) => patchDraft({ category: v });
  const setImportant = (v: boolean) => patchDraft({ important: v });
  const setBody = (v: string) => patchDraft({ body: v });
  const setLinks = (v: RecordCardData[]) => patchDraft({ links: v });
  const setFiles = (v: File[]) => patchDraft({ files: v });
  const [errors, setErrors] = useState<ComposerValidation>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit() {
    setServerError(null);
    if (!alreadySent) {
      const problems = validateComposer(t as never, { recipients, subject, body });
      setErrors(problems);
      if (Object.keys(problems).length > 0) return;
    }
    if (files.some((f) => fileProblem(f))) return;
    setSending(true);
    try {
      let sent = alreadySent;
      if (!sent) {
        const created = await createThread({
          subject: subject.trim(),
          category_code: category,
          is_important: important,
          recipients: recipients.map((r) => ({
            kind: r.kind as "user" | "team" | "msg_group",
            id: r.id,
          })),
          body,
          links: links.flatMap((l) =>
            l.record_id == null
              ? []
              : [{ record_kind: l.record_kind as LinkKind, record_id: l.record_id }],
          ),
        });
        sent = { threadId: created.thread_id, messageId: created.message_id };
        patchDraft({ sent });
      }
      const failed = await uploadMessageFiles(sent.messageId, files);
      if (failed.length > 0) {
        // The message is sent: the form stays, with the files that failed, until they all go.
        patchDraft({ files: failed });
        return;
      }
      clearDraft();
      pushAppToast({ title: t("compose.sent"), variant: "success" });
      onSent(sent.threadId);
    } catch (e) {
      setServerError(messagingErrorText(e));
    } finally {
      setSending(false);
    }
  }

  function cancel() {
    const sent = alreadySent;
    clearDraft();
    if (sent) onSent(sent.threadId);
    else onCancel();
  }

  const fieldLabel = "mb-f3 block text-xs font-medium text-text-secondary";
  const err = "mt-f3 text-xs text-status-danger";
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      noValidate
    >
      <div className="min-h-0 flex-1 space-y-f13 overflow-auto px-f21 py-f13">
        <div>
          <span className={fieldLabel}>{t("compose.recipients")}</span>
          <RecipientPicker selected={recipients} onChange={setRecipients} />
          {errors.recipients ? (
            <p className={err} role="alert">
              {errors.recipients}
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor="msg-subject" className={fieldLabel}>
            {t("compose.subject")}
          </label>
          <Input
            id="msg-subject"
            value={subject}
            maxLength={SUBJECT_MAX + 50}
            onChange={(e) => setSubject(e.target.value)}
            aria-invalid={!!errors.subject}
          />
          {errors.subject ? (
            <p className={err} role="alert">
              {errors.subject}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-end gap-f13">
          <div className="min-w-[12rem] flex-1">
            <label htmlFor="msg-category" className={fieldLabel}>
              {t("compose.category")}
            </label>
            <CategorySelect id="msg-category" value={category} onChange={setCategory} />
          </div>
          <div className="flex h-f34 items-center gap-f8 whitespace-nowrap text-sm">
            <Switch id="msg-important" checked={important} onCheckedChange={setImportant} />
            <label htmlFor="msg-important">{t("compose.important")}</label>
          </div>
        </div>
        <div>
          <label htmlFor="msg-body" className={fieldLabel}>
            {t("compose.body")}
          </label>
          <Textarea
            id="msg-body"
            rows={8}
            value={body}
            placeholder={t("compose.bodyPlaceholder")}
            onChange={(e) => setBody(e.target.value)}
            aria-invalid={!!errors.body}
          />
          <div className="flex justify-between">
            {errors.body ? (
              <p className={err} role="alert">
                {errors.body}
              </p>
            ) : (
              <span />
            )}
            <span className="mt-f3 font-mono text-xs text-text-muted">
              {t("compose.charCount", { count: body.length, max: BODY_MAX })}
            </span>
          </div>
        </div>
        <div>
          <span className={fieldLabel}>{t("compose.links")}</span>
          <LinkPicker selected={links} onChange={setLinks} />
        </div>
        <AttachmentPicker files={files} onChange={setFiles} />
        {alreadySent && files.length > 0 ? (
          <p className="text-sm text-status-danger" role="alert">
            {t("compose.attachmentsFailed", { names: files.map((f) => f.name).join(", ") })}
          </p>
        ) : null}
        {serverError ? (
          <p className="text-sm text-status-danger" role="alert">
            {serverError}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 justify-end gap-f8 border-t border-surface-border px-f21 py-f13">
        <Button type="button" variant="outline" onClick={cancel} disabled={sending}>
          {t("compose.cancel")}
        </Button>
        <Button type="submit" disabled={sending}>
          {sending
            ? t("compose.sending")
            : alreadySent
              ? t("compose.retryAttachments")
              : t("compose.send")}
        </Button>
      </div>
    </form>
  );
}
