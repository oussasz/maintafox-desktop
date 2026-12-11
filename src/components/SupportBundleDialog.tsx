/**
 * SupportBundleDialog.tsx
 *
 * Shows application info, lets the user copy the sanitized diagnostic bundle, and sends it to
 * Maintafox support (upload_support_bundle; with a note the server opens a support ticket).
 *
 * Used from: Settings → Support & Diagnostics (Phase 2 UI module)
 * For Phase 1 it is accessible from the developer debug menu only.
 */

import { ClipboardCopy, Download, Send } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { EntityFormDialog } from "@/components/entity-form/EntityFormDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { mfAlert, mfEntityForm } from "@/design-system/tokens";
import { appErrorReason, describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  getDiagnosticsInfo,
  generateSupportBundle,
  uploadSupportBundle,
  type SupportBundleUploadResult,
} from "@/services/diagnostics-service";
import type { DiagnosticsAppInfo, SupportBundle } from "@shared/ipc-types";

// Same limits as the backend (diagnostics/upload.rs TICKET_NOTE_MIN_CHARS / TICKET_NOTE_MAX_CHARS).
const NOTE_MIN_CHARS = 3;
const NOTE_MAX_CHARS = 2000;

interface Props {
  open: boolean;
  onClose: () => void;
}

export function SupportBundleDialog({ open, onClose }: Props) {
  const { t } = useTranslation("diagnostics");
  const [appInfo, setAppInfo] = useState<DiagnosticsAppInfo | null>(null);
  const [bundle, setBundle] = useState<SupportBundle | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [copySuccess, setCopySuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [sent, setSent] = useState<SupportBundleUploadResult | null>(null);

  const handleSend = useCallback(async () => {
    setIsSending(true);
    setError(null);
    setSent(null);
    try {
      const trimmed = note.trim();
      const noteChars = [...trimmed].length;
      if (noteChars > 0 && (noteChars < NOTE_MIN_CHARS || noteChars > NOTE_MAX_CHARS)) {
        setError(
          t("errors:gateError.GATE_SUPPORT_NOTE_LENGTH", {
            min: NOTE_MIN_CHARS,
            max: NOTE_MAX_CHARS,
          }),
        );
        return;
      }
      setSent(await uploadSupportBundle(trimmed.length > 0 ? trimmed : null));
      setNote("");
    } catch (err) {
      setError(appErrorReason(err));
    } finally {
      setIsSending(false);
    }
  }, [note, t]);

  const handleGenerate = useCallback(async () => {
    setIsGenerating(true);
    setError(null);
    try {
      const info = await getDiagnosticsInfo();
      const b = await generateSupportBundle();
      setAppInfo(info);
      setBundle(b);
    } catch (err) {
      setError(describeAppError(err).title);
    } finally {
      setIsGenerating(false);
    }
  }, []);

  const handleCopy = useCallback(async () => {
    if (!bundle) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
      setCopySuccess(true);
      setTimeout(() => setCopySuccess(false), 3000);
    } catch {
      setError(t("copyFailed"));
    }
  }, [bundle, t]);

  return (
    <EntityFormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t("dialogTitle")}
      description={t("description")}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t("close")}
          </Button>
          <Button
            variant="outline"
            onClick={() => void handleCopy()}
            disabled={!bundle || isGenerating}
          >
            <ClipboardCopy className="h-4 w-4" />
            {copySuccess ? t("copied") : t("copyToClipboard")}
          </Button>
          <Button onClick={() => void handleGenerate()} loading={isGenerating}>
            <Download className="h-4 w-4" />
            {isGenerating ? t("generating") : t("generateBundle")}
          </Button>
        </>
      }
    >
      {appInfo && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-f13 gap-y-f8 text-sm">
          <dt className="text-text-muted">{t("version")}</dt>
          <dd className="font-mono text-text-primary">{appInfo.app_version}</dd>
          <dt className="text-text-muted">{t("os")}</dt>
          <dd className="text-text-primary">
            {appInfo.os_name} {appInfo.os_version} ({appInfo.arch})
          </dd>
          <dt className="text-text-muted">{t("dbSchema")}</dt>
          <dd className="text-text-primary">
            {t("migrationCount", { count: appInfo.db_schema_version })}
          </dd>
          <dt className="text-text-muted">{t("locale")}</dt>
          <dd className="text-text-primary">{appInfo.active_locale}</dd>
          <dt className="text-text-muted">{t("uptime")}</dt>
          <dd className="text-text-primary">
            {Math.floor(appInfo.uptime_seconds / 60)} {t("minutes")}
          </dd>
        </dl>
      )}

      {bundle && bundle.collection_warnings.length > 0 && (
        <ul role="list" className={cn(mfAlert.warning, "space-y-f5")}>
          {bundle.collection_warnings.map((w, i) => (
            <li key={i} className="text-xs">
              {w}
            </li>
          ))}
        </ul>
      )}

      <section className={mfEntityForm.fieldGroup}>
        <h3 className={mfEntityForm.fieldGroupTitle}>{t("sendTitle")}</h3>
        <p className={mfEntityForm.sectionDescription}>{t("sendHint")}</p>
        <Textarea
          aria-label={t("notePlaceholder")}
          rows={3}
          maxLength={NOTE_MAX_CHARS}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t("notePlaceholder")}
        />
        <Button onClick={() => void handleSend()} loading={isSending}>
          <Send className="h-4 w-4" />
          {isSending ? t("sending") : t("send")}
        </Button>
        {sent && (
          <p role="status" className={mfAlert.success}>
            {sent.ticket_id
              ? t("sentWithTicket", { bundle: sent.bundle_id, ticket: sent.ticket_id })
              : t("sent", { bundle: sent.bundle_id })}
          </p>
        )}
      </section>

      {error && (
        <p role="alert" className={mfAlert.danger}>
          {error}
        </p>
      )}
    </EntityFormDialog>
  );
}
