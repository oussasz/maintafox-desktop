/**
 * AssetImportPage.tsx
 *
 * SP02-F04-S3 — Guided import workflow for bulk asset onboarding.
 *
 * Steps: upload → validate → preview/inspect → apply → outcome summary.
 */

import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Shield,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { BusyPanel } from "@/components/ui/maintafox-loader";
import { StatusChip } from "@/components/ui/status-chip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Tone } from "@/design-system/tone";
import { saveCsvWithDialog } from "@/export/csv";
import { isExportCancelled } from "@/export/types";
import { appErrorReason } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import { pushAppToast } from "@/store/app-toast-store";
import { useAssetImportStore, type ImportStep } from "@/stores/asset-import-store";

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

// ── Step indicator ────────────────────────────────────────────────────────────

const STEPS: { key: ImportStep; labelKey: string; icon: typeof FileUp }[] = [
  { key: "upload", labelKey: "import.steps.upload", icon: FileUp },
  { key: "validate", labelKey: "import.steps.validate", icon: Shield },
  { key: "preview", labelKey: "import.steps.preview", icon: Search },
  { key: "apply", labelKey: "import.steps.apply", icon: Play },
  { key: "done", labelKey: "import.steps.done", icon: CheckCircle2 },
];

function StepIndicator({ current }: { current: ImportStep }) {
  const { t } = useTranslation("equipment");
  const currentIdx = STEPS.findIndex((s) => s.key === current);

  return (
    <nav aria-label={t("import.steps.label")} className="flex items-center gap-2">
      {STEPS.map((step, idx) => {
        const Icon = step.icon;
        const isActive = idx === currentIdx;
        const isDone = idx < currentIdx;

        return (
          <div key={step.key} className="flex items-center gap-2">
            {idx > 0 && (
              <div
                className={cn("h-px w-6", isDone ? "bg-tone-success-fg" : "bg-surface-border")}
                aria-hidden
              />
            )}
            <div
              aria-current={isActive ? "step" : undefined}
              className={cn(
                "flex items-center gap-1.5 rounded-tile px-2 py-1 text-xs font-medium",
                isActive && "bg-primary/10 text-primary",
                isDone && "text-tone-success-fg",
                !isActive && !isDone && "text-text-muted",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{t(step.labelKey as never)}</span>
            </div>
          </div>
        );
      })}
    </nav>
  );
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
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileUp className="h-5 w-5" />
          {t("import.upload.title")}
        </CardTitle>
        <CardDescription>{t("import.upload.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col items-center gap-4 rounded-tile border-2 border-dashed border-surface-border p-8">
          <FileUp className="h-10 w-10 text-text-muted" />
          <p className="text-sm text-text-muted">{t("import.upload.hint")}</p>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.txt"
            className="hidden"
            onChange={handleFileChange}
            data-testid="file-input"
          />
          <Button onClick={() => inputRef.current?.click()} disabled={loading}>
            {loading && <Loader2 className="mr-2 animate-spin" />}
            {t("import.upload.selectFile")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void downloadTemplate()}
            data-testid="template-button"
          >
            <Download className="mr-2" />
            {t("import.upload.template")}
          </Button>
          <p className="max-w-xl text-center text-xs text-text-muted">
            {t("import.upload.columnsHelp", { columns: ASSET_TEMPLATE_HEADER.join(" ; ") })}
          </p>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm text-tone-danger-fg">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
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
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Shield className="h-5 w-5" />
          {t("import.validate.title")}
        </CardTitle>
        <CardDescription>
          {t("import.validate.description", {
            filename: batch?.source_filename,
            rows: batch?.total_rows ?? 0,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {batch && (
          <div className="flex gap-4 text-sm text-text-muted">
            <span>
              {t("import.validate.file")}: <strong>{batch.source_filename}</strong>
            </span>
            <span>
              {t("import.validate.rows")}: <strong>{batch.total_rows}</strong>
            </span>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-tone-danger-fg">
            {error}
          </p>
        )}
      </CardContent>
      <CardFooter>
        <Button onClick={() => void validateBatch()} disabled={loading}>
          {loading && <Loader2 className="mr-2 animate-spin" />}
          {t("import.validate.run")}
        </Button>
      </CardFooter>
      {loading ? (
        <CardContent>
          <BusyPanel />
        </CardContent>
      ) : null}
    </Card>
  );
}

// ── Preview step (conflict table) ─────────────────────────────────────────────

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

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Search className="h-5 w-5" />
          {t("import.preview.title")}
        </CardTitle>
        <CardDescription>{t("import.preview.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Summary badges */}
        {batch && (
          <div className="flex flex-wrap gap-3" data-testid="summary-badges">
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
        )}

        {/* Conflict / preview table */}
        <div className="max-h-[400px] overflow-auto rounded-tile border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">#</TableHead>
                <TableHead>{t("import.preview.columns.code")}</TableHead>
                <TableHead>{t("import.preview.columns.externalKey")}</TableHead>
                <TableHead>{t("import.preview.columns.status")}</TableHead>
                <TableHead>{t("import.preview.columns.action")}</TableHead>
                <TableHead>{t("import.preview.columns.messages")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {previewRows.map((row) => (
                <TableRow
                  key={row.id}
                  className={cn(
                    row.validation_status === "error" && "bg-tone-danger-bg/40",
                    row.validation_status === "warning" && "bg-tone-warning-bg/40",
                  )}
                  data-testid={`preview-row-${row.row_no}`}
                >
                  <TableCell className="text-text-muted">{row.row_no}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {row.normalized_asset_code ?? "—"}
                  </TableCell>
                  <TableCell className="font-code text-xs">
                    {row.normalized_external_key ?? "—"}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={row.validation_status} />
                  </TableCell>
                  <TableCell>
                    {row.proposed_action ? (
                      <StatusChip
                        tone={
                          row.proposed_action === "create"
                            ? "info"
                            : row.proposed_action === "update"
                              ? "progress"
                              : "danger"
                        }
                        label={t(`import.action.${row.proposed_action}`, {
                          defaultValue: t("import.action.unknown"),
                        })}
                      />
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    {row.validation_messages.length > 0 ? (
                      <ul className="space-y-0.5">
                        {row.validation_messages.map((msg, idx) => (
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
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        {/* Policy toggles */}
        <div className="flex items-center gap-3">
          <Checkbox
            id="include-warnings"
            checked={includeWarnings}
            onCheckedChange={(v) => setIncludeWarnings(v === true)}
          />
          <Label htmlFor="include-warnings">{t("import.preview.includeWarnings")}</Label>
        </div>

        {error && (
          <p role="alert" className="text-sm text-tone-danger-fg">
            {error}
          </p>
        )}
        {batch?.status === "validated" && importable === 0 && (
          <p className="text-sm text-tone-warning-fg" data-testid="nothing-to-import">
            {(batch.warning_rows ?? 0) > 0 && !includeWarnings
              ? t("import.preview.onlyWarnings")
              : t("import.preview.nothingToImport")}
          </p>
        )}
      </CardContent>
      <CardFooter className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => setConfirmApply(true)}
          disabled={!canApply || saving}
          data-testid="apply-button"
        >
          {saving && <Loader2 className="mr-2 animate-spin" />}
          <Play className="mr-2" />
          {t("import.apply.run")}
        </Button>
        {!canApply && !saving ? (
          <p className="text-sm text-text-muted" data-testid="apply-disabled-reason">
            {t("import.apply.noneImportable")}
          </p>
        ) : null}
      </CardFooter>
      {saving ? (
        <CardContent>
          <BusyPanel />
        </CardContent>
      ) : null}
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
    </Card>
  );
}

// ── Done step (outcome summary) ───────────────────────────────────────────────

function DoneStep() {
  const { t } = useTranslation("equipment");
  const applyResult = useAssetImportStore((s) => s.applyResult);
  const resetFlow = useAssetImportStore((s) => s.resetFlow);

  if (!applyResult) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-status-success">
          <CheckCircle2 className="h-5 w-5" />
          {t("import.done.title")}
        </CardTitle>
        <CardDescription>{t("import.done.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4" data-testid="outcome-summary">
          <SummaryCard
            label={t("import.done.created")}
            value={applyResult.created}
            className="text-status-success"
          />
          <SummaryCard
            label={t("import.done.updated")}
            value={applyResult.updated}
            className="text-primary"
          />
          <SummaryCard
            label={t("import.done.skipped")}
            value={applyResult.skipped}
            className="text-text-muted"
          />
          <SummaryCard
            label={t("import.done.errored")}
            value={applyResult.errored}
            className="text-status-danger"
          />
        </div>
      </CardContent>
      <CardFooter>
        <Button variant="outline" onClick={resetFlow}>
          <RotateCcw className="mr-2" />
          {t("import.done.newImport")}
        </Button>
      </CardFooter>
    </Card>
  );
}

function SummaryCard({
  label,
  value,
  className,
}: {
  label: string;
  value: number;
  className?: string;
}) {
  return (
    <div className="flex flex-col items-center rounded-tile border p-3">
      <span className={cn("text-2xl font-bold", className)}>{value}</span>
      <span className="text-xs text-text-muted">{label}</span>
    </div>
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
    <ModulePageShell
      icon={FileUp}
      title={t("import.page.title")}
      actions={<StepIndicator current={step} />}
    >
      <div className="flex flex-1 flex-col">
        {step === "upload" && <UploadStep />}
        {step === "validate" && <ValidateStep />}
        {(step === "preview" || step === "apply") && <PreviewStep />}
        {step === "done" && <DoneStep />}
      </div>
    </ModulePageShell>
  );
}
