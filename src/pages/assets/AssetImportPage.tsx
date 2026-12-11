/**
 * AssetImportPage.tsx
 *
 * SP02-F04-S3 — Guided import workflow for bulk asset onboarding.
 *
 * Steps: upload → validate → preview/inspect → apply → outcome summary.
 */

import type { ColumnDef } from "@tanstack/react-table";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  Play,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { BusyPanel } from "@/components/ui/maintafox-loader";
import { StatusChip } from "@/components/ui/status-chip";
import {
  WizardAlert,
  WizardFigures,
  WizardPanel,
  WizardStepper,
  type WizardStep,
} from "@/components/ui/wizard-stepper";
import { mfEntityForm } from "@/design-system/tokens";
import type { Tone } from "@/design-system/tone";
import { saveCsvWithDialog } from "@/export/csv";
import { isExportCancelled } from "@/export/types";
import { appErrorReason } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import { pushAppToast } from "@/store/app-toast-store";
import { useAssetImportStore, type ImportStep } from "@/stores/asset-import-store";
import type { ImportPreviewRow } from "@shared/ipc-types";

// ── Template (French column names; the importer also reads the English ones) ──

const ASSET_TEMPLATE_FILE = "modele-import-equipements.csv";
const ASSET_TEMPLATE_HEADER = [
  "code_equipement",
  "nom",
  "classe",
  "famille",
  "criticite",
  "statut",
  "emplacement",
  "parent",
  "fabricant",
  "modele",
  "numero_serie",
  "date_mise_en_service",
];

// ── Steps ─────────────────────────────────────────────────────────────────────

const STEP_KEYS: readonly ImportStep[] = ["upload", "validate", "preview", "apply", "done"];

function ImportStepper({ current }: { current: ImportStep }) {
  const { t } = useTranslation("equipment");
  const steps: WizardStep[] = STEP_KEYS.map((key) => ({
    key,
    label: t(`import.steps.${key}`),
  }));
  return <WizardStepper steps={steps} current={current} label={t("import.steps.label")} />;
}

// ── Validation status badge ───────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation("equipment");
  const tone: Tone = status === "valid" ? "success" : status === "warning" ? "warning" : "danger";
  const Icon = status === "valid" ? CheckCircle2 : status === "warning" ? AlertTriangle : XCircle;
  return (
    <StatusChip
      icon={Icon}
      tone={tone}
      label={t(`import.status.${status}`, { defaultValue: t("import.status.unknown") })}
    />
  );
}

// ── Upload step ───────────────────────────────────────────────────────────────

function UploadStep() {
  const { t } = useTranslation("equipment");
  const loading = useAssetImportStore((s) => s.loading);
  const error = useAssetImportStore((s) => s.error);
  const uploadAndCreateBatch = useAssetImportStore((s) => s.uploadAndCreateBatch);
  const inputRef = useRef<HTMLInputElement>(null);

  const downloadTemplate = useCallback(async () => {
    try {
      const path = await saveCsvWithDialog(ASSET_TEMPLATE_FILE, ASSET_TEMPLATE_HEADER, []);
      pushAppToast({
        title: t("import.upload.templateSaved"),
        description: path,
        variant: "success",
      });
    } catch (err) {
      if (isExportCancelled(err)) return;
      pushAppToast({
        title: t("import.upload.templateFailed"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    }
  }, [t]);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) void uploadAndCreateBatch(file);
    },
    [uploadAndCreateBatch],
  );

  return (
    <WizardPanel
      stepper={<ImportStepper current="upload" />}
      title={t("import.upload.title")}
      description={t("import.upload.description")}
    >
      <div className={cn(mfEntityForm.mediaDropzone, "cursor-default hover:border-surface-border")}>
        <FileUp className="size-f21" aria-hidden />
        <p>{t("import.upload.hint")}</p>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.txt"
          className="hidden"
          onChange={handleFileChange}
          data-testid="file-input"
        />
        <div className="flex flex-wrap items-center justify-center gap-f8">
          <Button onClick={() => inputRef.current?.click()} loading={loading}>
            {t("import.upload.selectFile")}
          </Button>
          <Button
            variant="outline"
            onClick={() => void downloadTemplate()}
            data-testid="template-button"
          >
            <Download className="size-f13" />
            {t("import.upload.template")}
          </Button>
        </div>
      </div>
      <p className={mfEntityForm.hintInfo}>
        {t("import.upload.columnsHelp", { columns: ASSET_TEMPLATE_HEADER.join(" ; ") })}
      </p>
      {error ? <WizardAlert>{error}</WizardAlert> : null}
    </WizardPanel>
  );
}

// ── Validate step ─────────────────────────────────────────────────────────────

function ValidateStep() {
  const { t } = useTranslation("equipment");
  const batch = useAssetImportStore((s) => s.batch);
  const loading = useAssetImportStore((s) => s.loading);
  const error = useAssetImportStore((s) => s.error);
  const validateBatch = useAssetImportStore((s) => s.validateBatch);

  return (
    <WizardPanel
      stepper={<ImportStepper current="validate" />}
      title={t("import.validate.title")}
      description={t("import.validate.description", {
        filename: batch?.source_filename,
        rows: batch?.total_rows ?? 0,
      })}
      footer={
        <Button onClick={() => void validateBatch()} loading={loading}>
          {t("import.validate.run")}
        </Button>
      }
    >
      {batch ? (
        <div className="flex flex-wrap gap-x-f21 gap-y-f5 text-sm text-text-secondary">
          <span>
            {t("import.validate.file")}:{" "}
            <strong className="text-text-primary">{batch.source_filename}</strong>
          </span>
          <span>
            {t("import.validate.rows")}:{" "}
            <strong className="text-text-primary">{batch.total_rows}</strong>
          </span>
        </div>
      ) : null}
      {error ? <WizardAlert>{error}</WizardAlert> : null}
      {loading ? <BusyPanel /> : null}
    </WizardPanel>
  );
}

// ── Preview step (conflict table) ─────────────────────────────────────────────

const ACTION_TONE: Record<string, Tone> = {
  create: "info",
  update: "progress",
};

function PreviewStep() {
  const { t } = useTranslation("equipment");
  const batch = useAssetImportStore((s) => s.batch);
  const previewRows = useAssetImportStore((s) => s.previewRows);
  const includeWarnings = useAssetImportStore((s) => s.includeWarnings);
  const setIncludeWarnings = useAssetImportStore((s) => s.setIncludeWarnings);
  const applyBatch = useAssetImportStore((s) => s.applyBatch);
  const saving = useAssetImportStore((s) => s.saving);
  const error = useAssetImportStore((s) => s.error);

  const importable = (batch?.valid_rows ?? 0) + (includeWarnings ? (batch?.warning_rows ?? 0) : 0);
  const canApply = batch?.status === "validated" && importable > 0;
  const [confirmApply, setConfirmApply] = useState(false);

  const columns = useMemo<ColumnDef<ImportPreviewRow>[]>(
    () => [
      {
        id: "row_no",
        header: "#",
        enableResizing: false,
        cell: ({ row }) => (
          <span className="text-text-muted" data-testid={`preview-row-${row.original.row_no}`}>
            {row.original.row_no}
          </span>
        ),
      },
      {
        id: "code",
        header: t("import.preview.columns.code"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.normalized_asset_code ?? "—"}</span>
        ),
      },
      {
        id: "external_key",
        header: t("import.preview.columns.externalKey"),
        cell: ({ row }) => (
          <span className="font-code text-xs">{row.original.normalized_external_key ?? "—"}</span>
        ),
      },
      {
        id: "status",
        header: t("import.preview.columns.status"),
        cell: ({ row }) => <StatusBadge status={row.original.validation_status} />,
      },
      {
        id: "action",
        header: t("import.preview.columns.action"),
        cell: ({ row }) => {
          const action = row.original.proposed_action;
          return action ? (
            <StatusChip
              tone={ACTION_TONE[action] ?? "danger"}
              label={t(`import.action.${action}`, { defaultValue: t("import.action.unknown") })}
            />
          ) : (
            "—"
          );
        },
      },
      {
        id: "messages",
        header: t("import.preview.columns.messages"),
        cell: ({ row }) =>
          row.original.validation_messages.length > 0 ? (
            <ul className="space-y-f3">
              {row.original.validation_messages.map((msg, idx) => (
                <li
                  key={idx}
                  className={cn(
                    "text-xs",
                    msg.severity === "error" && "text-tone-danger-fg",
                    msg.severity === "warning" && "text-tone-warning-fg",
                  )}
                  data-testid="conflict-message"
                >
                  <span className="font-medium">
                    {t(`import.category.${msg.category}`, {
                      defaultValue: t("import.category.other"),
                    })}
                  </span>
                  <span className="block text-text-muted">{msg.message}</span>
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-xs text-text-muted">—</span>
          ),
      },
    ],
    [t],
  );

  return (
    <WizardPanel
      stepper={<ImportStepper current="preview" />}
      title={t("import.preview.title")}
      description={t("import.preview.description")}
      footer={
        <>
          <Button
            onClick={() => setConfirmApply(true)}
            loading={saving}
            disabled={!canApply}
            data-testid="apply-button"
          >
            <Play className="size-f13" />
            {t("import.apply.run")}
          </Button>
          {!canApply && !saving ? (
            <p className="text-sm text-text-muted" data-testid="apply-disabled-reason">
              {t("import.apply.noneImportable")}
            </p>
          ) : null}
        </>
      }
    >
      {batch ? (
        <div className="flex flex-wrap gap-f8" data-testid="summary-badges">
          <StatusChip
            size="md"
            tone="neutral"
            label={`${t("import.preview.total")}: ${batch.total_rows}`}
          />
          <StatusChip
            size="md"
            tone="success"
            label={`${t("import.status.valid")}: ${batch.valid_rows}`}
          />
          <StatusChip
            size="md"
            tone="warning"
            label={`${t("import.status.warning")}: ${batch.warning_rows}`}
          />
          <StatusChip
            size="md"
            tone="danger"
            label={`${t("import.status.error")}: ${batch.error_rows}`}
          />
        </div>
      ) : null}

      <DataTable
        columns={columns}
        data={previewRows}
        pageSize={25}
        storageKey="asset-import-preview"
      />

      <div className="flex items-center gap-f8">
        <Checkbox
          id="include-warnings"
          checked={includeWarnings}
          onCheckedChange={(v) => setIncludeWarnings(v === true)}
        />
        <Label htmlFor="include-warnings">{t("import.preview.includeWarnings")}</Label>
      </div>

      {error ? <WizardAlert>{error}</WizardAlert> : null}
      {batch?.status === "validated" && importable === 0 ? (
        <WizardAlert tone="warning" role="status" data-testid="nothing-to-import">
          {(batch.warning_rows ?? 0) > 0 && !includeWarnings
            ? t("import.preview.onlyWarnings")
            : t("import.preview.nothingToImport")}
        </WizardAlert>
      ) : null}
      {saving ? <BusyPanel /> : null}
      <ConfirmDialog
        open={confirmApply}
        onOpenChange={setConfirmApply}
        title={t("import.apply.confirmTitle")}
        description={t("import.apply.confirmBody", {
          valid: batch?.valid_rows ?? 0,
          warning: includeWarnings ? (batch?.warning_rows ?? 0) : 0,
          error: batch?.error_rows ?? 0,
        })}
        confirmLabel={t("import.apply.run")}
        onConfirm={() => {
          setConfirmApply(false);
          void applyBatch();
        }}
      />
    </WizardPanel>
  );
}

// ── Done step (outcome summary) ───────────────────────────────────────────────

function DoneStep() {
  const { t } = useTranslation("equipment");
  const applyResult = useAssetImportStore((s) => s.applyResult);
  const resetFlow = useAssetImportStore((s) => s.resetFlow);

  if (!applyResult) return null;

  return (
    <WizardPanel
      stepper={<ImportStepper current="done" />}
      title={t("import.done.title")}
      description={t("import.done.description")}
      footer={
        <Button variant="outline" onClick={resetFlow}>
          <RotateCcw className="size-f13" />
          {t("import.done.newImport")}
        </Button>
      }
    >
      <WizardFigures
        data-testid="outcome-summary"
        items={[
          { label: t("import.done.created"), value: applyResult.created, tone: "success" },
          { label: t("import.done.updated"), value: applyResult.updated, tone: "info" },
          { label: t("import.done.skipped"), value: applyResult.skipped, tone: "neutral" },
          { label: t("import.done.errored"), value: applyResult.errored, tone: "danger" },
        ]}
      />
    </WizardPanel>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function AssetImportPage() {
  const { t } = useTranslation("equipment");
  const step = useAssetImportStore((s) => s.step);
  const resetFlow = useAssetImportStore((s) => s.resetFlow);

  useEffect(() => {
    return () => resetFlow();
  }, [resetFlow]);

  return (
    <ModulePageShell icon={FileUp} title={t("import.page.title")}>
      <div className="flex flex-1 flex-col">
        {step === "upload" && <UploadStep />}
        {step === "validate" && <ValidateStep />}
        {(step === "preview" || step === "apply") && <PreviewStep />}
        {step === "done" && <DoneStep />}
      </div>
    </ModulePageShell>
  );
}
