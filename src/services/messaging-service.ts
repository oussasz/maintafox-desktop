import { z } from "zod";

import { invoke, invokeSilent } from "@/lib/ipc-invoke";

// Internal messaging (`src-tauri/src/commands/messaging.rs`). Tauri passes command arguments by
// their camelCase name (`thread_id` → `threadId`); the input objects keep their snake_case fields.

export const MESSAGE_FOLDERS = ["inbox", "starred", "archived", "sent"] as const;
export type MessageFolder = (typeof MESSAGE_FOLDERS)[number];

/** Marks a person sets on a conversation (`messaging::MARK_KINDS`). */
export const MESSAGE_MARKS = [
  "read",
  "archive",
  "unarchive",
  "star",
  "unstar",
  "mute",
  "unmute",
] as const;
export type MessageMark = (typeof MESSAGE_MARKS)[number];

/** Who a conversation is sent to (`messaging::PARTICIPANT_*`). */
export const RECIPIENT_KINDS = ["user", "team", "msg_group"] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];

/** Who belongs to a group (`messaging::MEMBER_*`). */
export const GROUP_MEMBER_KINDS = ["user", "team", "org_node"] as const;
export type GroupMemberKind = (typeof GROUP_MEMBER_KINDS)[number];

/** Records a message may point to (`messaging::links::LINK_KINDS`). */
export const LINK_KINDS = [
  "work_orders",
  "intervention_requests",
  "equipment",
  "work_permits",
  "pm_plans",
  "library_documents",
] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

const ParticipantSchema = z.object({
  kind: z.string(),
  ref_id: z.number(),
  label: z.string(),
  code: z.string().nullable(),
});

const RecordCardSchema = z.object({
  record_kind: z.string(),
  record_id: z.number().nullable(),
  /** False when the record is gone or the reader may not see it: shown as unavailable. */
  available: z.boolean(),
  code: z.string().nullable(),
  title: z.string().nullable(),
  status_code: z.string().nullable(),
  status_label: z.string().nullable(),
  /** Library category of a library document (opens it in the library); null for other kinds. */
  category_code: z.string().nullish(),
});

const ThreadSummarySchema = z.object({
  thread_id: z.number(),
  subject: z.string(),
  category_code: z.string().nullable(),
  category_label: z.string().nullable(),
  category_label_en: z.string().nullable(),
  is_important: z.boolean(),
  created_by_name: z.string(),
  last_message_at: z.string().nullable(),
  last_author_name: z.string().nullable(),
  last_author_is_me: z.boolean(),
  snippet: z.string().nullable(),
  unread_count: z.number(),
  is_starred: z.boolean(),
  is_archived: z.boolean(),
  is_muted: z.boolean(),
  has_links: z.boolean(),
  has_attachments: z.boolean(),
  participants: z.array(ParticipantSchema),
});

const AttachmentViewSchema = z.object({
  attachment_id: z.number(),
  file_name: z.string(),
  mime_type: z.string(),
  byte_size: z.number(),
  /** Where the file sits under the app data directory (download state); null when not stored. */
  relative_path: z.string().nullable(),
});

const MessageViewSchema = z.object({
  message_id: z.number(),
  author_name: z.string(),
  is_mine: z.boolean(),
  body: z.string(),
  sent_at: z.string(),
  reply_to: z
    .object({ message_id: z.number(), author_name: z.string(), excerpt: z.string() })
    .nullable(),
  links: z.array(RecordCardSchema),
  attachments: z.array(AttachmentViewSchema),
});

const ThreadDetailSchema = z.object({
  thread_id: z.number(),
  subject: z.string(),
  category_code: z.string().nullable(),
  category_label: z.string().nullable(),
  category_label_en: z.string().nullable(),
  is_important: z.boolean(),
  created_by_name: z.string(),
  created_at: z.string(),
  participants: z.array(ParticipantSchema),
  messages: z.array(MessageViewSchema),
  first_unread_message_id: z.number().nullable(),
  is_starred: z.boolean(),
  is_archived: z.boolean(),
  is_muted: z.boolean(),
});

const RecipientOptionSchema = z.object({
  kind: z.string(),
  id: z.number(),
  label: z.string(),
  detail: z.string().nullable(),
  member_count: z.number().nullable(),
});

const SentSchema = z.object({ thread_id: z.number(), message_id: z.number() });

const CategoryOptionSchema = z.object({
  code: z.string(),
  label: z.string(),
  label_en: z.string().nullable(),
});

const GroupMemberSchema = z.object({
  kind: z.string(),
  ref_id: z.number(),
  label: z.string(),
  code: z.string().nullable(),
});

const MessagingGroupSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string(),
  is_active: z.boolean(),
  people_count: z.number(),
  members: z.array(GroupMemberSchema),
  row_version: z.number(),
});

const RetentionSettingSchema = z.object({
  retention_years: z.number(),
  min_years: z.number(),
  max_years: z.number(),
  default_years: z.number(),
});

const RetentionPreviewSchema = z.object({
  retention_years: z.number(),
  conversations_removed: z.number(),
  messages_removed: z.number(),
  cutoff: z.string(),
});

const AttachmentFileSchema = z.object({
  file_name: z.string(),
  mime_type: z.string(),
  bytes: z.array(z.number()),
});

export type Participant = z.infer<typeof ParticipantSchema>;
export type RecordCard = z.infer<typeof RecordCardSchema>;
export type ThreadSummary = z.infer<typeof ThreadSummarySchema>;
export type AttachmentView = z.infer<typeof AttachmentViewSchema>;
export type MessageView = z.infer<typeof MessageViewSchema>;
export type ThreadDetail = z.infer<typeof ThreadDetailSchema>;
export type RecipientOption = z.infer<typeof RecipientOptionSchema>;
export type Sent = z.infer<typeof SentSchema>;
export type MessageCategoryOption = z.infer<typeof CategoryOptionSchema>;
export type MessagingGroup = z.infer<typeof MessagingGroupSchema>;
export type MessagingGroupMember = z.infer<typeof GroupMemberSchema>;
export type RetentionSetting = z.infer<typeof RetentionSettingSchema>;
export type RetentionPreview = z.infer<typeof RetentionPreviewSchema>;
export type AttachmentFile = z.infer<typeof AttachmentFileSchema>;

export interface RecipientInput {
  kind: RecipientKind;
  id: number;
}

export interface LinkInput {
  record_kind: LinkKind;
  record_id: number;
}

export interface NewThreadInput {
  subject: string;
  category_code: string | null;
  is_important: boolean;
  recipients: RecipientInput[];
  body: string;
  links: LinkInput[];
}

export interface NewMessageInput {
  thread_id: number;
  body: string;
  reply_to_message_id: number | null;
  links: LinkInput[];
}

export interface SaveGroupInput {
  id: number | null;
  expected_row_version: number | null;
  name: string;
  description: string;
  members: { kind: GroupMemberKind; id: number }[];
}

export async function listThreads(
  folder: MessageFolder,
  search?: string,
  limit?: number,
): Promise<ThreadSummary[]> {
  const raw = await invoke<unknown>("msg_list_threads", {
    folder,
    search: search ?? null,
    limit: limit ?? null,
  });
  return z.array(ThreadSummarySchema).parse(raw);
}

export async function getThread(threadId: number): Promise<ThreadDetail> {
  return ThreadDetailSchema.parse(await invoke<unknown>("msg_get_thread", { threadId }));
}

export async function createThread(input: NewThreadInput): Promise<Sent> {
  return SentSchema.parse(await invoke<unknown>("msg_create_thread", { input }));
}

export async function sendMessage(input: NewMessageInput): Promise<Sent> {
  return SentSchema.parse(await invoke<unknown>("msg_send_message", { input }));
}

export async function addParticipants(
  threadId: number,
  recipients: RecipientInput[],
): Promise<number> {
  return invoke<number>("msg_add_participants", { threadId, recipients });
}

export async function markThread(threadId: number, mark: MessageMark): Promise<void> {
  await invoke<void>("msg_mark_thread", { threadId, mark });
}

/** Unread messages in conversations not muted (the top-bar badge); silent on failure. */
export async function getUnreadMessageCount(): Promise<number> {
  return invokeSilent<number>("msg_unread_count");
}

const MessageToastBatchSchema = z.object({
  watermark: z.number(),
  items: z.array(
    z.object({
      thread_id: z.number(),
      subject: z.string(),
      author_name: z.string(),
      is_important: z.boolean(),
    }),
  ),
});
export type MessageToastBatch = z.infer<typeof MessageToastBatchSchema>;

/** Messages that reached this PC since `sinceId` (none: the watermark of the session start). */
export async function getPendingMessageToasts(sinceId: number | null): Promise<MessageToastBatch> {
  return MessageToastBatchSchema.parse(
    await invokeSilent<unknown>("msg_pending_toasts", { sinceId }),
  );
}

/** One OS toast (author and subject worded by the window); false when the device cannot show it. */
export async function showMessageToast(title: string, body: string): Promise<boolean> {
  return invokeSilent<boolean>("msg_show_toast", { title, body });
}

export async function searchRecipients(query: string): Promise<RecipientOption[]> {
  return z
    .array(RecipientOptionSchema)
    .parse(await invoke<unknown>("msg_search_recipients", { query }));
}

export async function searchLinkTargets(query: string, kinds?: LinkKind[]): Promise<RecordCard[]> {
  const raw = await invoke<unknown>("msg_search_link_targets", { query, kinds: kinds ?? null });
  return z.array(RecordCardSchema).parse(raw);
}

export async function listMessageCategories(): Promise<MessageCategoryOption[]> {
  return z.array(CategoryOptionSchema).parse(await invoke<unknown>("msg_list_categories"));
}

export async function addMessageAttachment(input: {
  messageId: number;
  fileName: string;
  mimeType: string;
  fileBytes: number[];
}): Promise<AttachmentView> {
  return AttachmentViewSchema.parse(
    await invoke<unknown>("msg_add_attachment", {
      messageId: input.messageId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      fileBytes: input.fileBytes,
    }),
  );
}

export async function readMessageAttachment(attachmentId: number): Promise<AttachmentFile> {
  return AttachmentFileSchema.parse(await invoke<unknown>("msg_read_attachment", { attachmentId }));
}

export async function listMessagingGroups(): Promise<MessagingGroup[]> {
  return z.array(MessagingGroupSchema).parse(await invoke<unknown>("msg_list_groups"));
}

export async function saveMessagingGroup(input: SaveGroupInput): Promise<number> {
  return invoke<number>("msg_save_group", { input });
}

export async function setMessagingGroupActive(
  groupId: number,
  expectedRowVersion: number,
  active: boolean,
): Promise<void> {
  await invoke<void>("msg_set_group_active", { groupId, expectedRowVersion, active });
}

export async function getMessageRetention(): Promise<RetentionSetting> {
  return RetentionSettingSchema.parse(await invoke<unknown>("msg_get_retention"));
}

export async function previewMessageRetention(years: number): Promise<RetentionPreview> {
  return RetentionPreviewSchema.parse(await invoke<unknown>("msg_preview_retention", { years }));
}

/** Needs a recent step-up (the caller asks for it on `StepUpRequired`). */
export async function setMessageRetention(years: number): Promise<RetentionSetting> {
  return RetentionSettingSchema.parse(await invoke<unknown>("msg_set_retention", { years }));
}
