import { AlertTriangle, Check, Download, FolderOpen, Pause, Star, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { useFormatters } from "@/hooks/use-formatters";
import { useStepUp } from "@/hooks/use-step-up";
import { appErrorReason } from "@/lib/app-error";
import {
  type AiModel,
  type AiStatus,
  type TransferEvent,
  cancelTransfer,
  downloadModel,
  importModel,
  removeModel,
  setAiEnabled,
} from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";
import { extractIpcValidationDetails } from "@/utils/errors";

interface Transfer {
  modelId: string;
  received: number;
  total: number;
  verifying: boolean;
}

/** Settings › Assistant IA (`ia.manage`): install the model on this PC, switch the assistants on or off. */
export function AiSettingsPanel() {
  const { t } = useTranslation("assistant");
  const { formatBytes, formatNumber } = useFormatters();
  const gb = (value: number) => formatNumber(value, { maximumFractionDigits: 1 });
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const status = useAiStore((s) => s.status);
  const refresh = useAiStore((s) => s.refresh);
  const setStatus = useAiStore((s) => s.setStatus);
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onProgress = useCallback((modelId: string) => {
    return (event: TransferEvent) => {
      setTransfer((prev) => {
        const base = prev ?? { modelId, received: 0, total: 0, verifying: false };
        if (event.kind === "progress") {
          return { ...base, received: event.received, total: event.total };
        }
        if (event.kind === "verifying") return { ...base, verifying: true };
        return base;
      });
    };
  }, []);

  const run = useCallback(
    async (modelId: string, action: () => Promise<AiStatus>) => {
      setError(null);
      setSuccess(null);
      setTransfer({ modelId, received: 0, total: 0, verifying: false });
      try {
        const next = await withStepUp(action);
        setStatus(next);
        setSuccess(modelId);
      } catch (err) {
        // A pause is the person's own choice: the "partial" chip says where it stands.
        const paused = extractIpcValidationDetails(err).some(
          (issue) => issue.code === "AI_DOWNLOAD_CANCELLED",
        );
        if (!paused) {
          setError(appErrorReason(err));
        }
        await refresh();
      } finally {
        setTransfer(null);
      }
    },
    [withStepUp, setStatus, refresh],
  );

  const download = (model: AiModel) =>
    void run(model.id, () => downloadModel(model.id, onProgress(model.id)));

  const importFile = async (model: AiModel) => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: t("settings.modelFile"), extensions: ["gguf"] }],
    });
    if (typeof selected !== "string") return;
    void run(model.id, () => importModel(model.id, selected, onProgress(model.id)));
  };

  const toggle = async (enabled: boolean) => {
    setSwitching(true);
    setError(null);
    try {
      setStatus(await withStepUp(() => setAiEnabled(enabled)));
    } catch (err) {
      setError(appErrorReason(err));
    } finally {
      setSwitching(false);
    }
  };

  const remove = async () => {
    setError(null);
    try {
      setStatus(await withStepUp(() => removeModel()));
    } catch (err) {
      setError(appErrorReason(err));
    }
  };

  // A download started before the person left this page keeps running in the core: follow it
  // until it ends, and offer Pause for it.
  const runningElsewhere = status?.transferRunning === true && transfer === null;
  useEffect(() => {
    if (!runningElsewhere) return;
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [runningElsewhere, refresh]);

  if (!status) {
    return null;
  }

  const installed = status.models.find((m) => m.installed) ?? null;
  const percent =
    transfer && transfer.total > 0 ? Math.floor((transfer.received / transfer.total) * 100) : 0;

  return (
    <section className="space-y-f13" aria-label={t("settings.title")}>
      <div className="flex flex-wrap items-center gap-x-f21 gap-y-f8 text-sm">
        {/* Markers are an icon in the tone colour plus the label; the voyant is for equipment only. */}
        <StatusChip
          tone={status.supported ? "success" : "warning"}
          icon={status.supported ? Check : AlertTriangle}
          label={
            status.supported
              ? t("settings.pcOk", { ram: gb(status.totalRamGb) })
              : t("settings.pcTooSmall", { ram: gb(status.totalRamGb) })
          }
        />
        {!status.engineBundled ? (
          <StatusChip tone="warning" icon={AlertTriangle} label={t("settings.engineMissing")} />
        ) : null}
        <span className="ml-auto">
          <HelpHint label={t("settings.helpLabel")} align="end">
            {t("settings.help")}
          </HelpHint>
        </span>
      </div>

      {runningElsewhere ? (
        <div className="flex items-center gap-f13 text-sm">
          <StatusChip tone="progress" icon={Download} label={t("settings.progressLabel")} />
          <Button variant="outline" size="sm" onClick={() => void cancelTransfer()}>
            <Pause className="h-f13 w-f13" aria-hidden />
            {t("settings.pause")}
          </Button>
        </div>
      ) : null}

      <ul className="divide-y divide-border rounded-lg border border-border">
        {status.models.map((model) => {
          const recommended = model.id === status.recommendedModelId;
          const busyHere = transfer?.modelId === model.id;
          const otherBusy = transfer !== null && !busyHere;
          const tooBig = status.totalRamGb < model.minTotalRamGb;
          return (
            <li key={model.id} className="flex flex-col gap-f8 px-f13 py-f8">
              <div className="flex items-center gap-f13">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text-primary">
                    {t(`settings.model.${model.id}`, { defaultValue: model.label })}
                  </p>
                  <p className="truncate text-xs text-text-muted">
                    {formatBytes(model.sizeBytes)} ·{" "}
                    {t("settings.needsRam", { ram: gb(model.minTotalRamGb) })}
                  </p>
                </div>
                {recommended ? (
                  <StatusChip tone="info" icon={Star} label={t("settings.recommended")} />
                ) : null}
                {model.installed ? (
                  <StatusChip tone="success" icon={Check} label={t("settings.installed")} />
                ) : model.partialBytes > 0 && !busyHere ? (
                  <StatusChip
                    tone="attention"
                    icon={Pause}
                    label={t("settings.partial", {
                      percent: Math.floor((model.partialBytes / model.sizeBytes) * 100),
                    })}
                  />
                ) : null}
                {model.installed ? null : busyHere ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={transfer?.verifying}
                    onClick={() => void cancelTransfer()}
                  >
                    <Pause className="h-f13 w-f13" aria-hidden />
                    {t("settings.pause")}
                  </Button>
                ) : (
                  <>
                    <Button
                      size="sm"
                      disabled={otherBusy || tooBig || status.transferRunning}
                      success={success === model.id}
                      onClick={() => download(model)}
                    >
                      <Download className="h-f13 w-f13" aria-hidden />
                      {model.partialBytes > 0
                        ? t("settings.resume")
                        : installed
                          ? t("settings.replace")
                          : t("settings.download")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="iconCompact"
                      disabled={otherBusy || tooBig || status.transferRunning}
                      onClick={() => void importFile(model)}
                      aria-label={t("settings.importFile")}
                      title={t("settings.importFile")}
                    >
                      <FolderOpen className="h-f13 w-f13" aria-hidden />
                    </Button>
                  </>
                )}
              </div>
              {busyHere ? (
                <div className="flex items-center gap-f13" aria-live="polite">
                  <div
                    role="progressbar"
                    aria-label={t("settings.progressLabel")}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    className="h-f5 flex-1 overflow-hidden rounded-full bg-surface-3"
                  >
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-normal"
                      style={{ width: `${transfer?.verifying ? 100 : percent}%` }}
                    />
                  </div>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-text-secondary">
                    {transfer?.verifying
                      ? t("settings.verifying")
                      : `${formatBytes(transfer?.received ?? 0)} / ${formatBytes(model.sizeBytes)}`}
                  </span>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {installed ? (
        <div className="flex items-center gap-f13">
          <Switch
            id="ai-enabled"
            checked={status.enabled}
            disabled={switching}
            onCheckedChange={(checked) => void toggle(checked)}
          />
          <label htmlFor="ai-enabled" className="flex-1 text-sm text-text-primary">
            {t("settings.enabled")}
          </label>
          <Button variant="outline" size="sm" onClick={() => setConfirmRemove(true)}>
            <Trash2 className="h-f13 w-f13" aria-hidden />
            {t("settings.remove")}
          </Button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-text-danger">
          {error}
        </p>
      ) : null}

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("settings.removeTitle")}
        description={t("settings.removeConfirm", { size: formatBytes(installed?.sizeBytes ?? 0) })}
        confirmLabel={t("settings.remove")}
        destructive
        onConfirm={remove}
      />
      {StepUpDialogElement}
    </section>
  );
}
