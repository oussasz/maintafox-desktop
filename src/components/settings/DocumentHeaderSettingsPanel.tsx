import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DocumentFrameEditor, type FramePart } from "@/components/editor/DocumentFrameEditor";
import { DocumentPreviewDialog } from "@/components/settings/DocumentPreviewDialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { LoadingState } from "@/components/ui/data-state";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { mfAlert } from "@/design-system/tokens";
import {
  defaultDocumentFooterHtml,
  headerToPrint,
  loadCompanyLogo,
  loadCompanyName,
} from "@/export/templates/document-header";
import type { DocumentField, DocumentFrame } from "@/export/templates/document-page";
import { useFormatters } from "@/hooks/use-formatters";
import { i18n } from "@/i18n/config";
import { appErrorReason } from "@/lib/app-error";
import { HEADER_IMAGE_MAX_BYTES } from "@/lib/document-header-image";
import {
  documentHeaderIssue,
  isDocumentHeaderHtmlEmpty,
  sanitizeDocumentHeaderHtml,
} from "@/lib/document-header-sanitize";
import {
  DOCUMENT_HEADER_SETTING_KEY,
  type DocumentHeaderSettingValue,
  EMPTY_DOCUMENT_HEADER,
  clearDocumentBrandingLogo,
  getSetting,
  parseDocumentHeaderValue,
  setSetting,
  uploadDocumentBrandingLogo,
} from "@/services/settings-service";

type FrameDraft = Record<FramePart, string>;

interface DocumentHeaderSettingsPanelProps {
  onToast: (msg: {
    title: string;
    description?: string;
    variant?: "default" | "destructive" | "success";
  }) => void;
  onSaved?: () => void;
}

export function DocumentHeaderSettingsPanel({
  onToast,
  onSaved,
}: DocumentHeaderSettingsPanelProps) {
  const { t } = useTranslation(["settings", "inventory"]);
  const { formatDate } = useFormatters();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [confirmClearLogo, setConfirmClearLogo] = useState(false);
  const [value, setValue] = useState<DocumentHeaderSettingValue>({ ...EMPTY_DOCUMENT_HEADER });
  const [draft, setDraft] = useState<FrameDraft>({ header: "", footer: "" });
  /** The draft as loaded or last saved. */
  const [saved, setSaved] = useState<FrameDraft>({ header: "", footer: "" });
  /** Changes when the editor must start again from the draft (loaded, changes discarded). */
  const [editorRound, setEditorRound] = useState(0);
  const [company, setCompany] = useState("");
  const [preview, setPreview] = useState<DocumentFrame | null>(null);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const [row, companyName, logo] = await Promise.all([
        getSetting(DOCUMENT_HEADER_SETTING_KEY, "tenant", { notifyOnError: false }),
        loadCompanyName(),
        loadCompanyLogo(),
      ]);
      const rawJson = row?.setting_value_json ?? null;
      if (rawJson) {
        try {
          JSON.parse(rawJson);
        } catch {
          onToast({ title: t("documentHeader.invalidShape"), variant: "destructive" });
        }
      }
      const parsed = parseDocumentHeaderValue(rawJson);
      setValue(parsed);
      // What prints today, written or not: the user starts from it.
      const current: FrameDraft = {
        header: await headerToPrint(parsed, companyName, async () => logo),
        footer:
          parsed.footer_html === undefined
            ? defaultDocumentFooterHtml()
            : sanitizeDocumentHeaderHtml(parsed.footer_html),
      };
      setCompany(companyName);
      setLogoPreviewUrl(logo);
      setDraft(current);
      setSaved(current);
      setEditorRound((n) => n + 1);
    } catch (err) {
      console.error("[DocumentHeaderSettingsPanel] load failed:", err);
      setLoadError(true);
      onToast({ title: t("documentHeader.loadError"), variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [onToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** A header nobody wrote carries the logo by itself: the page shows the new one at once. */
  const showNewLogo = useCallback(
    async (logo: string | null) => {
      setLogoPreviewUrl(logo);
      if (value.html !== "" || draft.header !== saved.header) return;
      const header = await headerToPrint(value, company, async () => logo);
      setDraft((prev) => ({ ...prev, header }));
      setSaved((prev) => ({ ...prev, header }));
      setEditorRound((n) => n + 1);
    },
    [company, draft.header, saved.header, value],
  );

  const handleUploadLogo = useCallback(async () => {
    setLogoBusy(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: false,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
      });
      if (!selected) return;
      const sourcePath =
        typeof selected === "string" ? selected : (selected as { path?: string }).path;
      if (!sourcePath) return;

      const result = await uploadDocumentBrandingLogo(sourcePath);
      const dataUrl = `data:${result.mime_type};base64,${result.data_base64}`;
      await showNewLogo(dataUrl);
      setValue((prev) => ({ ...prev, logo_relative_path: result.relative_path }));
    } catch (err) {
      console.error("[DocumentHeaderSettingsPanel] logo upload failed:", err);
      onToast({
        title: t("documentHeader.logoUploadError"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setLogoBusy(false);
    }
  }, [onToast, showNewLogo, t]);

  const handleClearLogo = useCallback(async () => {
    setLogoBusy(true);
    try {
      await clearDocumentBrandingLogo();
      await showNewLogo(null);
      setValue((prev) => ({ ...prev, logo_relative_path: null }));
    } catch (err) {
      console.error("[DocumentHeaderSettingsPanel] logo clear failed:", err);
      onToast({
        title: t("documentHeader.logoClearError"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setLogoBusy(false);
    }
  }, [onToast, showNewLogo, t]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const header = sanitizeDocumentHeaderHtml(draft.header);
      const footer = sanitizeDocumentHeaderHtml(draft.footer);
      // Refused here with its reason when the engine would refuse it (too large).
      const issue = documentHeaderIssue(header) ?? documentHeaderIssue(footer);
      if (issue) {
        onToast({
          title: t("documentHeader.saveError"),
          description: String(i18n.t(`errors:gateError.${issue.code}`, issue.params)),
          variant: "destructive",
        });
        return;
      }
      const payload: DocumentHeaderSettingValue = {
        ...EMPTY_DOCUMENT_HEADER,
        // Still the default one: it keeps following the company's name and logo.
        html:
          value.html === "" && draft.header === saved.header
            ? ""
            : isDocumentHeaderHtmlEmpty(header)
              ? "<p></p>"
              : header,
        footer_html: isDocumentHeaderHtmlEmpty(footer) ? "" : footer,
        logo_relative_path: value.logo_relative_path,
      };
      // The failure is shown once, here (title: what failed, text: why): no global toast.
      await setSetting(
        {
          key: DOCUMENT_HEADER_SETTING_KEY,
          scope: "tenant",
          value_json: JSON.stringify(payload),
          change_summary: t("documentHeader.save"),
        },
        { notifyOnError: false },
      );
      setValue(payload);
      setSaved(draft);
      onToast({ title: t("documentHeader.saveSuccess"), variant: "success" });
      onSaved?.();
    } catch (err) {
      console.error("[DocumentHeaderSettingsPanel] save failed:", err);
      onToast({
        title: t("documentHeader.saveError"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }, [draft, onSaved, onToast, saved.header, t, value]);

  const samples = useMemo<Record<DocumentField, string>>(
    () => ({
      company,
      title: t("inventory:procurement.poWorkspace.print.heading"),
      number: "BC-2026-0001",
      date: formatDate(new Date()),
      page: "1",
      pages: "2",
    }),
    [company, formatDate, t],
  );
  const changed = draft.header !== saved.header || draft.footer !== saved.footer;
  const printsWithoutHeader =
    !company &&
    !logoPreviewUrl &&
    isDocumentHeaderHtmlEmpty(sanitizeDocumentHeaderHtml(value.html));

  return (
    <SettingsPanel
      title={t("documentHeader.title")}
      description={t("documentHeader.description")}
      className="space-y-f21"
    >
      {loading ? (
        <LoadingState label={t("page.loading")} className="py-f21" />
      ) : loadError ? (
        <div className="flex flex-wrap items-center gap-f8">
          <p className="text-sm text-text-danger">{t("documentHeader.loadError")}</p>
          <Button type="button" variant="outline" onClick={() => void load()}>
            {t("page.retry")}
          </Button>
        </div>
      ) : (
        <>
          {printsWithoutHeader ? (
            // Printed documents leave without logo or company name until this is set (L5-29).
            <p role="status" className={mfAlert.warning}>
              {t("documentHeader.emptySetupPrompt")}
            </p>
          ) : null}
          <div className="space-y-f8">
            <p className="text-sm font-medium text-text-primary">{t("documentHeader.logoLabel")}</p>
            <p className="text-xs text-text-muted">{t("documentHeader.logoHint")}</p>
            <div className="flex flex-wrap items-center gap-f13">
              {logoPreviewUrl ? (
                <img
                  src={logoPreviewUrl}
                  alt={t("documentHeader.logoLabel")}
                  className="h-14 max-w-[10rem] rounded-tile border border-surface-border bg-white object-contain p-f5"
                />
              ) : null}
              <Button
                type="button"
                variant="outline"
                loading={logoBusy}
                disabled={saving}
                onClick={() => void handleUploadLogo()}
              >
                {logoPreviewUrl ? t("documentHeader.replaceLogo") : t("documentHeader.uploadLogo")}
              </Button>
              {logoPreviewUrl ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={logoBusy || saving}
                  onClick={() => setConfirmClearLogo(true)}
                >
                  {t("documentHeader.removeLogo")}
                </Button>
              ) : null}
            </div>
          </div>

          <DocumentFrameEditor
            key={editorRound}
            headerHtml={draft.header}
            footerHtml={draft.footer}
            samples={samples}
            logo={logoPreviewUrl}
            disabled={saving}
            onImageRejected={() =>
              onToast({
                title: t("documentHeader.imageRejectedTitle"),
                description: t("documentHeader.imageRejectedBody", {
                  max_kb: String(Math.floor(HEADER_IMAGE_MAX_BYTES / 1000)),
                }),
                variant: "destructive",
              })
            }
            onChange={(part, html) => setDraft((prev) => ({ ...prev, [part]: html }))}
          />

          <div className="flex flex-wrap justify-end gap-f8">
            {changed ? (
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  setDraft(saved);
                  setEditorRound((n) => n + 1);
                }}
              >
                {t("documentHeader.discard")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setPreview({
                  headerHtml: sanitizeDocumentHeaderHtml(draft.header),
                  footerHtml: sanitizeDocumentHeaderHtml(draft.footer),
                  company,
                })
              }
            >
              {t("documentHeader.preview")}
            </Button>
            <Button
              type="button"
              loading={saving}
              disabled={logoBusy || !changed}
              onClick={() => void handleSave()}
            >
              {t("documentHeader.save")}
            </Button>
          </div>
        </>
      )}
      {preview ? (
        <DocumentPreviewDialog open onOpenChange={() => setPreview(null)} frame={preview} />
      ) : null}
      <ConfirmDialog
        open={confirmClearLogo}
        onOpenChange={setConfirmClearLogo}
        title={t("documentHeader.removeLogoConfirmTitle")}
        description={t("documentHeader.removeLogoConfirmBody")}
        confirmLabel={t("documentHeader.removeLogo")}
        destructive
        onConfirm={async () => {
          await handleClearLogo();
        }}
      />
    </SettingsPanel>
  );
}
