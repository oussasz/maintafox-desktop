/**
 * ReferenceImportWizard.tsx
 *
 * Three-step CSV import wizard for reference values:
 *   Step 1 – Upload CSV file  →  createRefImportBatch + stageRefImportRows
 *   Step 2 – Map & Validate   →  validateRefImportBatch + getRefImportPreview
 *   Step 3 – Apply & Result   →  applyRefImportBatch
 *
 * Phase 2 – Sub-phase 03 – File 03 – Sprint S4 (GAP REF-05).
 */

import type { ColumnDef } from "@tanstack/react-table";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, XCircle } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { EntityFormDialog } from "@/components/entity-form/EntityFormDialog";
import { parseReferenceCsv } from "@/components/lookups/reference-csv";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FileInput } from "@/components/ui/file-input";
import { Label } from "@/components/ui/label";
import { BusyPanel } from "@/components/ui/maintafox-loader";
import { StatusChip } from "@/components/ui/status-chip";
import {
  WizardAlert,
  WizardFigures,
  WizardStepper,
  type WizardStep,
} from "@/components/ui/wizard-stepper";
import { mfEntityForm } from "@/design-system/tokens";
import { type Tone, toneOf } from "@/design-system/tone";
import { importProblemText } from "@/lib/import-problem-text";
import { cn } from "@/lib/utils";
import {
  applyRefImportBatch,
  createRefImportBatch,
  getRefImportPreview,
  stageRefImportRows,
  validateRefImportBatch,
} from "@/services/reference-service";
import { referenceErrorText } from "@/stores/reference-error-text";
import type {
  ImportRowInput,
  RefImportApplyResult,
  RefImportBatchSummary,
  RefImportPreview,
  RefImportRow,
} from "@shared/ipc-types";

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ── Component ─────────────────────────────────────────────────────────────────

interface ReferenceImportWizardProps {
  domainId: number;
  targetSetId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete?: () => void;
}

type Step = "upload" | "validate" | "result";

export function ReferenceImportWizard({
  domainId,
  targetSetId,
  open,
  onOpenChange,
  onComplete,
}: ReferenceImportWizardProps) {
  const { t } = useTranslation("reference");
  const tText = t as unknown as (key: string, options?: Record<string, unknown>) => string;

  const [step, setStep] = useState<Step>("upload");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: Upload
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedRows, setParsedRows] = useState<ImportRowInput[]>([]);
  const [rawText, setRawText] = useState<string>("");

  // Step 2: Validate
  const [batch, setBatch] = useState<RefImportBatchSummary | null>(null);
  const [preview, setPreview] = useState<RefImportPreview | null>(null);
  const [includeWarnings, setIncludeWarnings] = useState(false);

  // Step 3: Result
  const [result, setResult] = useState<RefImportApplyResult | null>(null);

  // ── Reset ──────────────────────────────────────────────────────────────

  const reset = useCallback(() => {
    setStep("upload");
    setLoading(false);
    setError(null);
    setFileName(null);
    setParsedRows([]);
    setRawText("");
    setBatch(null);
    setPreview(null);
    setIncludeWarnings(false);
    setResult(null);
  }, []);

  const handleClose = useCallback(() => {
    onOpenChange(false);
    // Delay reset so the dialog closing animation completes
    setTimeout(reset, 200);
  }, [onOpenChange, reset]);

  // ── Step 1: File upload ────────────────────────────────────────────────

  const handleFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      setError(null);
      const text = await file.text();
      const rows = parseReferenceCsv(text);

      if (rows.length === 0) {
        setError(t("import.noRows"));
        return;
      }

      setFileName(file.name);
      setParsedRows(rows);
      setRawText(text);
    },
    [t],
  );

  const handleUploadAndStage = useCallback(async () => {
    if (!fileName || parsedRows.length === 0) return;
    setLoading(true);
    setError(null);
    try {
      const hash = await sha256Hex(rawText);
      const batchSummary = await createRefImportBatch(domainId, fileName, hash);
      const stagedBatch = await stageRefImportRows(batchSummary.id, parsedRows);
      setBatch(stagedBatch);
      setStep("validate");
    } catch (err) {
      setError(referenceErrorText(err));
    } finally {
      setLoading(false);
    }
  }, [fileName, parsedRows, rawText, domainId]);

  // ── Step 2: Validate & Preview ─────────────────────────────────────────

  const handleValidate = useCallback(async () => {
    if (!batch) return;
    setLoading(true);
    setError(null);
    try {
      const validated = await validateRefImportBatch(batch.id);
      setBatch(validated);
      const prev = await getRefImportPreview(batch.id);
      setPreview(prev);
    } catch (err) {
      setError(referenceErrorText(err));
    } finally {
      setLoading(false);
    }
  }, [batch]);

  // ── Step 3: Apply ──────────────────────────────────────────────────────

  const handleApply = useCallback(async () => {
    if (!batch) return;
    setLoading(true);
    setError(null);
    try {
      const res = await applyRefImportBatch(batch.id, {
        include_warnings: includeWarnings,
        target_set_id: targetSetId,
      });
      setResult(res);
      setStep("result");
    } catch (err) {
      setError(referenceErrorText(err));
    } finally {
      setLoading(false);
    }
  }, [batch, includeWarnings, targetSetId]);

  // ── Derived preview data ───────────────────────────────────────────────

  const warningRows = useMemo(
    () => preview?.rows.filter((r: RefImportRow) => r.validation_status === "warning") ?? [],
    [preview],
  );

  // Rows in error are never applied; the others are, warnings only when the user includes them.
  const applicableRows = batch ? batch.valid_rows + (includeWarnings ? batch.warning_rows : 0) : 0;
  const canApply = applicableRows > 0;

  const steps = useMemo<WizardStep[]>(
    () => [
      { key: "upload", label: t("import.stepUpload") },
      { key: "validate", label: t("import.stepValidate") },
      { key: "result", label: t("import.stepResult") },
    ],
    [t],
  );

  const columns = useMemo<ColumnDef<RefImportRow>[]>(
    () => [
      {
        id: "row_no",
        header: "#",
        enableResizing: false,
        cell: ({ row }) => <span className="text-text-muted">{row.original.row_no}</span>,
      },
      {
        id: "code",
        header: t("import.colCode"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.normalized_code ?? "—"}</span>
        ),
      },
      {
        id: "status",
        header: t("import.colStatus"),
        cell: ({ row }) => <RowStatusBadge status={row.original.validation_status} />,
      },
      {
        id: "action",
        header: t("import.colAction"),
        cell: ({ row }) =>
          row.original.proposed_action
            ? t(`import.action.${row.original.proposed_action}`, {
                defaultValue: t("import.action.other"),
              })
            : "—",
      },
      {
        id: "messages",
        header: t("import.colMessages"),
        cell: ({ row }) => (
          <div className="space-y-f3 text-xs text-text-muted">
            {row.original.messages.map((m) => (
              <span
                key={`${row.original.id}-${m.category}-${m.severity}`}
                className="block"
                data-testid="import-message"
              >
                {/* Translated reason and detail; a problem without a code this
                    version can say keeps the server's sentence under Detail. */}
                <span className="font-medium text-text-secondary">
                  {t(`import.category.${m.category}`, {
                    defaultValue: t("import.category.other"),
                  })}
                </span>
                {importProblemText(m, tText) ? (
                  <span className="block">{importProblemText(m, tText)}</span>
                ) : (
                  <details>
                    <summary className="cursor-pointer select-none">
                      {t("import.messageDetail")}
                    </summary>
                    {m.message}
                  </details>
                )}
              </span>
            ))}
          </div>
        ),
      },
    ],
    [t, tText],
  );

  return (
    <EntityFormDialog
      open={open}
      onOpenChange={(o) => (o ? undefined : handleClose())}
      size="wide"
      title={t("import.title")}
      description={t("import.description")}
      footer={
        <>
          {step === "upload" && (
            <Button
              onClick={() => void handleUploadAndStage()}
              disabled={!fileName || parsedRows.length === 0}
              loading={loading}
            >
              {t("import.next")}
              <ChevronRight />
            </Button>
          )}

          {step === "validate" && (
            <>
              {!canApply && preview ? (
                <p className="me-auto text-xs text-text-muted" data-testid="apply-disabled-reason">
                  {t("import.noneImportable")}
                </p>
              ) : null}
              <Button variant="outline" onClick={() => setStep("upload")}>
                <ChevronLeft />
                {t("import.back")}
              </Button>
              <Button
                onClick={() => void handleApply()}
                disabled={!canApply || !preview}
                loading={loading}
              >
                {t("import.apply")}
              </Button>
            </>
          )}

          {step === "result" && (
            <Button
              onClick={() => {
                handleClose();
                onComplete?.();
              }}
            >
              {t("import.done")}
            </Button>
          )}
        </>
      }
    >
      <WizardStepper
        steps={steps}
        current={step}
        label={t("import.stepsLabel")}
        className="border-b-0 bg-transparent px-0 py-0"
      />

      {error ? <WizardAlert>{error}</WizardAlert> : null}

      {/* ── Step 1: Upload ──────────────────────────────────────────── */}
      {step === "upload" && (
        <div className="space-y-f13">
          <div
            className={cn(mfEntityForm.mediaDropzone, "cursor-default hover:border-surface-border")}
          >
            <p>{t("import.dropzone")}</p>
            <FileInput accept=".csv" onChange={(e) => void handleFileChange(e)} />
          </div>

          {fileName && (
            <div className="flex items-center justify-between gap-f8">
              <span
                className="min-w-0 truncate text-sm text-text-secondary"
                title={fileName}
                data-testid="import-file-name"
              >
                {fileName}
              </span>
              <StatusChip
                tone="neutral"
                label={t("import.rowCount", { count: parsedRows.length })}
              />
            </div>
          )}
        </div>
      )}

      {/* ── Step 2: Validate ────────────────────────────────────────── */}
      {step === "validate" && (
        <div className="space-y-f13">
          {batch && (
            <WizardFigures
              items={[
                { label: t("import.totalRows"), value: batch.total_rows },
                { label: t("import.validRows"), value: batch.valid_rows, tone: "success" },
                { label: t("import.warningRows"), value: batch.warning_rows, tone: "warning" },
                { label: t("import.errorRows"), value: batch.error_rows, tone: "danger" },
              ]}
            />
          )}

          {/* Validate button */}
          {!preview && (
            <Button onClick={() => void handleValidate()} loading={loading} className="w-full">
              {t("import.runValidation")}
            </Button>
          )}
          {loading && !preview ? <BusyPanel /> : null}

          {/* Row preview table */}
          {preview && (
            <DataTable
              columns={columns}
              data={preview.rows}
              pageSize={25}
              storageKey="reference-import-preview"
            />
          )}

          {/* Include warnings checkbox */}
          {preview && warningRows.length > 0 && (
            <div className="flex items-center gap-f8 text-sm">
              <Checkbox
                id="include-warnings"
                checked={includeWarnings}
                onCheckedChange={(v) => setIncludeWarnings(v === true)}
              />
              <Label htmlFor="include-warnings">
                {t("import.includeWarnings", { count: warningRows.length })}
              </Label>
            </div>
          )}
        </div>
      )}

      {/* ── Step 3: Result ──────────────────────────────────────────── */}
      {step === "result" && result && (
        <div className="space-y-f13">
          <p className="text-sm font-medium">{t("import.applied")}</p>
          <WizardFigures
            items={[
              { label: t("import.created"), value: result.created, tone: "success" },
              { label: t("import.updated"), value: result.updated, tone: "info" },
              { label: t("import.skipped"), value: result.skipped },
              { label: t("import.errored"), value: result.errored, tone: "danger" },
            ]}
          />
        </div>
      )}
    </EntityFormDialog>
  );
}

// ── Small helpers ─────────────────────────────────────────────────────────────

const ROW_STATUS_TONE: Record<string, Tone> = {
  valid: "success",
  warning: "warning",
  error: "danger",
};

function RowStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation("reference");
  const tone = toneOf(ROW_STATUS_TONE, status);
  const icon = status === "valid" ? CheckCircle2 : status === "error" ? XCircle : AlertTriangle;
  return (
    <StatusChip
      label={t(`import.rowStatus.${status}`, { defaultValue: t("import.rowStatus.other") })}
      tone={tone}
      icon={icon}
    />
  );
}
