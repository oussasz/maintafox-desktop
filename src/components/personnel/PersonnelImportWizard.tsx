import type { ColumnDef } from "@tanstack/react-table";
import { FileUp } from "lucide-react";
import { type ChangeEvent, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { EntityFormDialog } from "@/components/entity-form/EntityFormDialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FileInput } from "@/components/ui/file-input";
import { Label } from "@/components/ui/label";
import { BusyPanel } from "@/components/ui/maintafox-loader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import {
  WizardAlert,
  WizardFigures,
  WizardStepper,
  type WizardStep,
} from "@/components/ui/wizard-stepper";
import { type Tone, toneOf } from "@/design-system/tone";
import { isStepUpCancelled, useStepUp } from "@/hooks/use-step-up";
import { appErrorReason } from "@/lib/app-error";
import { importProblemText } from "@/lib/import-problem-text";
import {
  applyPersonnelImportBatch,
  createPersonnelImportBatch,
  getPersonnelImportPreview,
} from "@/services/personnel-service";
import type {
  PersonnelImportApplyResult,
  PersonnelImportBatchSummary,
  PersonnelImportPreview,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

type ImportMode = "create_and_update" | "create_only";

async function sha256(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sourceKindFromName(fileName: string): "csv" | "xlsx" {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xlsx")) return "xlsx";
  return "csv";
}

const ROW_STATUS_TONE: Record<string, Tone> = {
  valid: "success",
  warning: "warning",
  error: "danger",
};

export function PersonnelImportWizard() {
  const { t } = useTranslation("personnel");
  const tText = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ImportMode>("create_and_update");
  const [batch, setBatch] = useState<PersonnelImportBatchSummary | null>(null);
  const [preview, setPreview] = useState<PersonnelImportPreview | null>(null);
  const [applyResult, setApplyResult] = useState<PersonnelImportApplyResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = useCallback(() => {
    setBatch(null);
    setPreview(null);
    setApplyResult(null);
    setError(null);
    setLoading(false);
    setApplying(false);
  }, []);

  const onOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (!next) reset();
    },
    [reset],
  );

  const handleSelectFile = useCallback(
    async (file: File) => {
      setLoading(true);
      setError(null);
      try {
        const source_kind = sourceKindFromName(file.name);
        const file_content = Array.from(new Uint8Array(await file.arrayBuffer()));
        const source_sha256 = await sha256(file);
        const created = await createPersonnelImportBatch({
          filename: file.name,
          source_kind,
          source_sha256,
          mode,
          file_content,
        });
        setBatch(created);
        const loadedPreview = await getPersonnelImportPreview(created.id);
        setPreview(loadedPreview);
      } catch (err) {
        setError(appErrorReason(err));
      } finally {
        setLoading(false);
      }
    },
    [mode],
  );

  const onFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      await handleSelectFile(file);
    },
    [handleSelectFile],
  );

  const applyImport = useCallback(async () => {
    if (!batch) return;
    setApplying(true);
    setError(null);
    try {
      const result = await withStepUp(() => applyPersonnelImportBatch(batch.id));
      setApplyResult(result);
      const refreshed = await getPersonnelImportPreview(batch.id);
      setPreview(refreshed);
      setBatch(result.batch);
    } catch (err) {
      if (!isStepUpCancelled(err)) setError(appErrorReason(err));
    } finally {
      setApplying(false);
    }
  }, [batch, withStepUp]);

  const canApply = useMemo(() => batch?.status === "validated", [batch?.status]);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);

  const stepKey = applyResult ? "result" : preview ? "check" : "file";
  const steps = useMemo<WizardStep[]>(
    () => [
      { key: "file", label: t("import.steps.file") },
      { key: "check", label: t("import.steps.check") },
      { key: "result", label: t("import.steps.result") },
    ],
    [t],
  );

  const columns = useMemo<ColumnDef<PersonnelImportPreview["rows"][number]>[]>(
    () => [
      {
        id: "row_no",
        header: "#",
        enableResizing: false,
        cell: ({ row }) => <span className="text-text-muted">{row.original.row_no}</span>,
      },
      {
        id: "employee_code",
        header: t("import.table.employeeCode"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.employee_code ?? "—"}</span>
        ),
      },
      {
        id: "external_id",
        header: t("import.table.externalId"),
        cell: ({ row }) => (
          <span className="font-code text-xs">{row.original.hr_external_id ?? "—"}</span>
        ),
      },
      {
        id: "status",
        header: t("import.table.status"),
        cell: ({ row }) => (
          <StatusChip
            tone={toneOf(ROW_STATUS_TONE, row.original.validation_status)}
            label={t(`import.rowStatus.${row.original.validation_status}`, {
              defaultValue: row.original.validation_status,
            })}
          />
        ),
      },
      {
        id: "action",
        header: t("import.table.action"),
        cell: ({ row }) =>
          row.original.proposed_action
            ? t(`import.rowAction.${row.original.proposed_action}`, {
                defaultValue: row.original.proposed_action,
              })
            : "—",
      },
      {
        id: "messages",
        header: t("import.table.messages"),
        cell: ({ row }) => (
          <div className="max-w-[350px] space-y-f3">
            {row.original.messages.map((msg, idx) => (
              <div
                key={`${row.original.id}-${idx}`}
                className="text-xs text-text-secondary"
                data-testid="import-message"
              >
                {/* Translated reason and detail; a problem without a code this
                    version can say keeps the server's sentence under Detail. */}
                <span className="font-medium">
                  {t(`import.category.${msg.category.replace(/\./g, "_")}`, {
                    defaultValue: t("import.category.other"),
                  })}
                </span>
                {importProblemText(msg, tText) ? (
                  <span className="block">{importProblemText(msg, tText)}</span>
                ) : (
                  <details className="text-text-muted">
                    <summary className="cursor-pointer select-none">
                      {t("import.messageDetail")}
                    </summary>
                    {msg.message}
                  </details>
                )}
              </div>
            ))}
          </div>
        ),
      },
    ],
    [t, tText],
  );

  return (
    <PermissionGate permission={P.PER_MANAGE}>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <FileUp />
        {t("import.action.openWizard")}
      </Button>
      <EntityFormDialog
        open={open}
        onOpenChange={onOpenChange}
        size="wide"
        contentClassName="max-w-5xl"
        title={t("import.title")}
        description={t("import.description")}
        footer={
          <>
            {!canApply ? (
              <p className="me-auto text-xs text-text-muted" data-testid="apply-disabled-reason">
                {t("import.action.applyDisabled")}
              </p>
            ) : null}
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t("import.action.close")}
            </Button>
            <Button
              onClick={() => setConfirmApplyOpen(true)}
              disabled={!canApply}
              loading={applying}
            >
              {t("import.action.apply")}
            </Button>
          </>
        }
      >
        <WizardStepper
          steps={steps}
          current={stepKey}
          label={t("import.steps.label")}
          className="border-b-0 bg-transparent px-0 py-0"
        />

        <div className="space-y-f5">
          <Label>{t("import.mode.label")}</Label>
          <Select value={mode} onValueChange={(v) => setMode(v as ImportMode)}>
            <SelectTrigger className="max-w-[280px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="create_and_update">{t("import.mode.createAndUpdate")}</SelectItem>
              <SelectItem value="create_only">{t("import.mode.createOnly")}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <FileInput
          ref={fileRef}
          accept=".csv,.xlsx"
          onChange={(e) => void onFileChange(e)}
          disabled={loading}
        />
        {loading ? <BusyPanel /> : null}

        {batch ? (
          <div className="flex flex-wrap items-center gap-f8">
            <StatusChip
              size="md"
              tone="neutral"
              label={t("import.badges.total", { count: batch.total_rows })}
            />
            <StatusChip
              size="md"
              tone="success"
              label={t("import.badges.valid", { count: batch.valid_rows })}
            />
            <StatusChip
              size="md"
              tone="warning"
              label={t("import.badges.warning", { count: batch.warning_rows })}
            />
            <StatusChip
              size="md"
              tone="danger"
              label={t("import.badges.error", { count: batch.error_rows })}
            />
          </div>
        ) : null}

        {error ? <WizardAlert>{error}</WizardAlert> : null}

        {preview ? (
          <DataTable
            columns={columns}
            data={preview.rows}
            pageSize={25}
            storageKey="personnel-import-preview"
          />
        ) : null}

        {applyResult ? (
          <div className="space-y-f8" data-testid="import-apply-result">
            <p className="text-sm font-medium">{t("import.applyResult.title")}</p>
            <WizardFigures
              items={[
                {
                  label: t("import.applyResult.created"),
                  value: applyResult.created,
                  tone: "success",
                },
                {
                  label: t("import.applyResult.updated"),
                  value: applyResult.updated,
                  tone: "info",
                },
                { label: t("import.applyResult.skipped"), value: applyResult.skipped },
                { label: t("import.applyResult.protected"), value: applyResult.protected_ignored },
              ]}
            />
          </div>
        ) : null}
      </EntityFormDialog>
      <ConfirmDialog
        open={confirmApplyOpen}
        onOpenChange={setConfirmApplyOpen}
        title={t("import.confirmApply.title")}
        description={t("import.confirmApply.body", {
          valid: batch?.valid_rows ?? 0,
          warning: batch?.warning_rows ?? 0,
          error: batch?.error_rows ?? 0,
        })}
        confirmLabel={t("import.action.apply")}
        onConfirm={() => {
          setConfirmApplyOpen(false);
          void applyImport();
        }}
      />
      {StepUpDialogElement}
    </PermissionGate>
  );
}
