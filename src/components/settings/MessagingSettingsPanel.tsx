/** Paramètres → Messagerie: how long conversations are kept (needs `msg.manage` and a step-up to save). */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { messagingErrorText } from "@/components/messaging/messaging-format";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { isStepUpCancelled, useStepUp } from "@/hooks/use-step-up";
import { i18n } from "@/i18n/config";
import {
  type RetentionPreview,
  type RetentionSetting,
  getMessageRetention,
  previewMessageRetention,
  setMessageRetention,
} from "@/services/messaging-service";
import { pushAppToast } from "@/store/app-toast-store";

function formatCutoff(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const lang = (i18n.resolvedLanguage || i18n.language || "fr").split("-")[0] ?? "fr";
  return d.toLocaleDateString(lang, { day: "2-digit", month: "long", year: "numeric" });
}

export function MessagingSettingsPanel() {
  const { t } = useTranslation("messaging");
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [setting, setSetting] = useState<RetentionSetting | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [years, setYears] = useState<number | null>(null);
  const [preview, setPreview] = useState<RetentionPreview | null>(null);
  const [previewState, setPreviewState] = useState<"idle" | "loading" | "failed">("idle");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const s = await getMessageRetention();
      setSetting(s);
      setYears(s.retention_years);
    } catch (e) {
      setLoadError(e);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const inRange =
    setting != null &&
    years != null &&
    Number.isInteger(years) &&
    years >= setting.min_years &&
    years <= setting.max_years;

  useEffect(() => {
    if (!inRange || years == null) {
      setPreview(null);
      setPreviewState("idle");
      return;
    }
    let cancelled = false;
    setPreviewState("loading");
    const timer = window.setTimeout(() => {
      previewMessageRetention(years)
        .then((p) => {
          if (cancelled) return;
          setPreview(p);
          setPreviewState("idle");
        })
        .catch(() => {
          if (cancelled) return;
          setPreview(null);
          setPreviewState("failed");
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [years, inRange]);

  async function save() {
    if (years == null) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await withStepUp(() => setMessageRetention(years));
      setSetting(saved);
      setYears(saved.retention_years);
      pushAppToast({ title: t("retention.saved"), variant: "success" });
    } catch (e) {
      if (!isStepUpCancelled(e)) setSaveError(messagingErrorText(e));
    } finally {
      setSaving(false);
    }
  }

  if (loadError != null) {
    return <ErrorState error={loadError} onRetry={() => void load()} />;
  }
  if (!setting || years == null) return <LoadingState />;

  const changed = years !== setting.retention_years;
  return (
    <section className="max-w-2xl space-y-f13" aria-label={t("retention.title")}>
      <div className="flex items-center gap-f8">
        <h3 className="text-sm font-semibold text-text-primary">{t("retention.title")}</h3>
        <HelpHint label={t("retention.title")}>
          <p style={{ textWrap: "pretty" }}>{t("retention.explain")}</p>
        </HelpHint>
      </div>
      <p className="text-sm text-text-secondary">
        {t("retention.current", { years: setting.retention_years })}
      </p>
      <div>
        <label
          htmlFor="msg-retention-years"
          className="mb-f3 block text-xs font-medium text-text-secondary"
        >
          {t("retention.years")}
        </label>
        <div className="flex items-center gap-f8">
          <Input
            id="msg-retention-years"
            type="number"
            inputMode="numeric"
            className="w-24 font-mono"
            min={setting.min_years}
            max={setting.max_years}
            step={1}
            value={Number.isNaN(years) ? "" : years}
            onChange={(e) => setYears(e.target.value === "" ? Number.NaN : Number(e.target.value))}
          />
          <span className="text-sm text-text-muted">{t("retention.yearsUnit")}</span>
        </div>
        <p className="mt-f3 text-xs text-text-muted">
          {t("retention.range", {
            min: setting.min_years,
            max: setting.max_years,
            def: setting.default_years,
          })}
        </p>
      </div>

      <div
        className="rounded-card border border-surface-border bg-surface-1 p-f13 text-sm"
        aria-live="polite"
        data-testid="retention-preview"
      >
        <p className="mb-f3 text-xs font-medium text-text-secondary">
          {t("retention.previewTitle")}
        </p>
        {previewState === "loading" ? (
          <p className="text-text-muted">{t("retention.previewLoading")}</p>
        ) : previewState === "failed" ? (
          <p className="text-status-danger">{t("retention.previewFailed")}</p>
        ) : preview ? (
          preview.conversations_removed === 0 ? (
            <p style={{ textWrap: "pretty" }}>
              {t("retention.previewNone", { cutoff: formatCutoff(preview.cutoff) })}
            </p>
          ) : (
            <p style={{ textWrap: "pretty" }}>
              {t("retention.previewResult", {
                conversations: preview.conversations_removed,
                messages: preview.messages_removed,
                cutoff: formatCutoff(preview.cutoff),
              })}
            </p>
          )
        ) : null}
      </div>

      {saveError ? (
        <p className="text-sm text-status-danger" role="alert">
          {saveError}
        </p>
      ) : null}
      <Button type="button" onClick={() => void save()} disabled={!changed || !inRange || saving}>
        {saving ? t("retention.saving") : t("retention.save")}
      </Button>
      {StepUpDialogElement}
    </section>
  );
}
