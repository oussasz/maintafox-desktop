import { FileText } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { MediaFileStateBadge, useMediaFileStates } from "@/components/sync/MediaFileStatus";
import { saveBlobWithDialog } from "@/export/download";
import { isExportCancelled } from "@/export/types";
import { type AttachmentView, readMessageAttachment } from "@/services/messaging-service";
import { pushAppToast } from "@/store/app-toast-store";

import { formatFileSize, messagingErrorText } from "./messaging-format";

export function AttachmentList({ attachments }: { attachments: AttachmentView[] }) {
  const { t } = useTranslation("messaging");
  const [busyId, setBusyId] = useState<number | null>(null);
  const paths = useMemo(
    () => attachments.map((a) => a.relative_path).filter((p): p is string => !!p),
    [attachments],
  );
  const { states, refresh } = useMediaFileStates(paths);

  const open = useCallback(
    async (a: AttachmentView) => {
      setBusyId(a.attachment_id);
      try {
        const file = await readMessageAttachment(a.attachment_id);
        const blob = new Blob([new Uint8Array(file.bytes)], {
          type: file.mime_type || "application/octet-stream",
        });
        const path = await saveBlobWithDialog(blob, file.file_name, { filters: [] });
        pushAppToast({ title: t("attachment.downloaded"), description: path, variant: "success" });
      } catch (e) {
        if (isExportCancelled(e)) return;
        pushAppToast({
          title: t("attachment.downloadFailed"),
          description: messagingErrorText(e),
          variant: "destructive",
        });
      } finally {
        setBusyId(null);
      }
    },
    [t],
  );

  if (attachments.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-f8">
      {attachments.map((a) => {
        const state = a.relative_path ? states.get(a.relative_path) : undefined;
        return (
          <li key={a.attachment_id} className="flex min-w-0 max-w-full items-center gap-f8">
            <button
              type="button"
              onClick={() => void open(a)}
              disabled={busyId === a.attachment_id}
              aria-label={t("attachment.open", { name: a.file_name })}
              className="flex min-w-0 max-w-full items-center gap-f8 rounded-chip border border-surface-border bg-surface-1 px-f13 py-f5 text-sm hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <FileText className="size-f13 shrink-0 text-text-muted" aria-hidden />
              <span className="truncate">{a.file_name}</span>
              <span className="shrink-0 font-mono text-xs text-text-muted">
                {formatFileSize(a.byte_size)}
              </span>
            </button>
            <MediaFileStateBadge state={state} onRetried={() => void refresh()} />
          </li>
        );
      })}
    </ul>
  );
}
