import { FileText, Paperclip, X } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";

import { fileProblem } from "./attachments-upload";
import { formatFileSize } from "./messaging-format";

/** Chosen files (not yet uploaded): a problem file stays listed with its reason until removed. */
export function AttachmentPicker({
  files,
  onChange,
  compact,
}: {
  files: File[];
  onChange: (next: File[]) => void;
  compact?: boolean;
}) {
  const { t } = useTranslation("messaging");
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={compact ? "flex min-w-0 flex-1 flex-wrap items-center gap-f5" : "space-y-f5"}>
      <input
        ref={input}
        type="file"
        multiple
        className="sr-only"
        data-testid="attachment-input"
        onChange={(e) => {
          onChange([...files, ...Array.from(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <Button
        type="button"
        variant="outline"
        size={compact ? "iconCompact" : "default"}
        onClick={() => input.current?.click()}
        aria-label={t("compose.attach")}
        title={t("compose.attach")}
      >
        <Paperclip aria-hidden />
        {compact ? null : t("compose.attach")}
      </Button>
      {files.length > 0 ? (
        <ul className="flex flex-wrap gap-f5">
          {files.map((f, i) => {
            const problem = fileProblem(f);
            return (
              <li
                key={`${f.name}-${i}`}
                className="inline-flex max-w-full items-center gap-f5 rounded-chip border border-surface-border bg-surface-1 px-f8 py-f3 text-sm"
              >
                <FileText className="size-f13 shrink-0 text-text-muted" aria-hidden />
                <span className="truncate">{f.name}</span>
                <span className="shrink-0 font-mono text-xs text-text-muted">
                  {formatFileSize(f.size)}
                </span>
                {problem ? (
                  <span className="text-xs text-status-danger" role="alert">
                    {problem === "tooLarge"
                      ? t("compose.validation.attachmentTooLarge", { name: f.name })
                      : t("compose.validation.attachmentEmpty", { name: f.name })}
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label={t("compose.removeAttachment", { name: f.name })}
                  onClick={() => onChange(files.filter((_, j) => j !== i))}
                  className="text-text-muted hover:text-text-primary"
                >
                  <X className="size-f13" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
