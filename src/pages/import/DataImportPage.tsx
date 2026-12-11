/**
 * DataImportPage.tsx
 *
 * "Imports de données": one wizard (choose the data → template / export → file → preview with the
 * reason for every refused line → apply) for the plant data that has no dedicated importer.
 * Each data type comes from the backend catalogue, so a new type needs no new screen.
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
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { BusyPanel } from "@/components/ui/maintafox-loader";
import { StatusChip } from "@/components/ui/status-chip";
import {
  WizardAlert,
  WizardPanel,
  WizardStepper,
  type WizardStep,
} from "@/components/ui/wizard-stepper";
import { mfEntityForm } from "@/design-system/tokens";
import { saveCsvWithDialog } from "@/export/csv";
import { isExportCancelled } from "@/export/types";
import { isStepUpCancelled, useStepUp } from "@/hooks/use-step-up";
import { appErrorReason } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  applyBulkImportBatch,
  createBulkImportBatch,
  exportBulkImportData,
  getBulkImportPreview,
  getBulkImportTemplate,
  listBulkImportEntities,
  type BulkImportApplyResult,
  type BulkImportColumn,
  type BulkImportEntity,
  type BulkImportPreview,
  type BulkImportPreviewRow,
} from "@/services/bulk-import-service";
import { pushAppToast } from "@/store/app-toast-store";

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sourceKind(name: string): "csv" | "xlsx" | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) return "csv";
  return null;
}

const GUIDE_STEPS = ["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7"] as const;
type WizardKey = "choose" | "preview" | "done";
const WIZARD_KEYS: readonly WizardKey[] = ["choose", "preview", "done"];

const ROW_STATUS_TONE = { ok: "success", warning: "warning", error: "danger" } as const;
const ROW_STATUS_ICON = { ok: CheckCircle2, warning: AlertTriangle, error: XCircle } as const;

export function DataImportPage() {
  const { t } = useTranslation("imports");
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const fileInput = useRef<HTMLInputElement>(null);

  const [entities, setEntities] = useState<BulkImportEntity[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<BulkImportPreview | null>(null);
  const [result, setResult] = useState<BulkImportApplyResult | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);

  useEffect(() => {
    listBulkImportEntities()
      .then((list) => {
        setEntities(list);
        setSelected((cur) => cur ?? list[0]?.code ?? null);
      })
      .catch((err: unknown) => setLoadError(appErrorReason(err)));
  }, []);

  const entity = entities.find((e) => e.code === selected) ?? null;

  const reset = useCallback(() => {
    setPreview(null);
    setResult(null);
    setError(null);
  }, []);

  const saveTable = useCallback(
    async (kind: "template" | "export") => {
      if (!entity) return;
      try {
        const table =
          kind === "template"
            ? await getBulkImportTemplate(entity.code)
            : await exportBulkImportData(entity.code);
        const file = `${kind === "template" ? "modele" : "export"}-import-${entity.code}.csv`;
        const path = await saveCsvWithDialog(file, table.header, table.rows);
        pushAppToast({ title: t("file.saved"), description: path, variant: "success" });
      } catch (err) {
        if (isExportCancelled(err)) return;
        pushAppToast({
          title: t("file.saveFailed"),
          description: appErrorReason(err),
          variant: "destructive",
        });
      }
    },
    [entity, t],
  );

  const onFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || !entity) return;
      const kind = sourceKind(file.name);
      if (!kind) {
        setError(t("file.badType"));
        return;
      }
      setBusy(true);
      reset();
      try {
        const buffer = await file.arrayBuffer();
        const batch = await createBulkImportBatch({
          entity: entity.code,
          filename: file.name,
          source_sha256: await sha256Hex(buffer),
          source_kind: kind,
          file_content: Array.from(new Uint8Array(buffer)),
        });
        setPreview(await getBulkImportPreview(batch.id));
      } catch (err) {
        setError(appErrorReason(err));
      } finally {
        setBusy(false);
      }
    },
    [entity, reset, t],
  );

  const apply = useCallback(async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await withStepUp(() => applyBulkImportBatch(preview.batch.id));
      setResult(res);
      setPreview(await getBulkImportPreview(preview.batch.id));
    } catch (err) {
      if (!isStepUpCancelled(err)) setError(appErrorReason(err));
    } finally {
      setBusy(false);
    }
  }, [preview, withStepUp]);

  const importable = preview
    ? preview.rows.filter((r) => r.status !== "error" && r.action !== "skip").length
    : 0;
  const applied = preview?.batch.status === "applied";
  // Any status other than "validated" (applied, applying, failed) is final: it cannot be applied again.
  const closed = preview ? preview.batch.status !== "validated" : false;

  const current: WizardKey = preview == null ? "choose" : closed ? "done" : "preview";
  const steps = useMemo<WizardStep[]>(
    () => WIZARD_KEYS.map((key) => ({ key, label: t(`steps.${key}`) })),
    [t],
  );
  const stepper = <WizardStepper steps={steps} current={current} label={t("steps.label")} />;

  // What a column of the file holds, to show each row's content in the preview.
  const previewEntity = preview?.batch.entity;
  const previewColumns = useMemo(
    () => entities.find((e) => e.code === previewEntity)?.columns ?? [],
    [entities, previewEntity],
  );

  const guideColumns = useMemo<ColumnDef<BulkImportColumn>[]>(
    () => [
      {
        id: "name",
        header: t("columns.name"),
        cell: ({ row }) => <span className="font-code text-xs">{row.original.header}</span>,
      },
      {
        id: "required",
        header: t("columns.required"),
        cell: ({ row }) => (
          <span className="text-text-muted">
            {row.original.required ? t("columns.yes") : t("columns.no")}
          </span>
        ),
      },
      {
        id: "hint",
        header: t("columns.hint"),
        cell: ({ row }) => <span className="text-text-muted">{row.original.hint}</span>,
      },
    ],
    [t],
  );

  const rowColumns = useMemo<ColumnDef<BulkImportPreviewRow>[]>(
    () => [
      {
        id: "row_no",
        header: "#",
        enableResizing: false,
        cell: ({ row }) => <span className="text-text-muted">{row.original.row_no}</span>,
      },
      {
        id: "data",
        header: t("preview.data"),
        cell: ({ row }) => (
          <span className="font-code text-xs">
            {previewColumns
              .map((c) => row.original.raw[c.key])
              .filter(Boolean)
              .join(" · ")}
          </span>
        ),
      },
      {
        id: "status",
        header: t("preview.status"),
        cell: ({ row }) => (
          <StatusChip
            icon={ROW_STATUS_ICON[row.original.status]}
            tone={ROW_STATUS_TONE[row.original.status]}
            label={t(`preview.s.${row.original.status}`)}
          />
        ),
      },
      {
        id: "action",
        header: t("preview.action"),
        cell: ({ row }) => (
          <span className="text-xs">
            {row.original.apply_status
              ? t(`preview.applied.${row.original.apply_status}`)
              : t(`preview.a.${row.original.action}`)}
          </span>
        ),
      },
      {
        id: "messages",
        header: t("preview.messages"),
        cell: ({ row }) => (
          <ul className="space-y-f3">
            {row.original.messages.map((m, i) => (
              <li
                key={i}
                className={cn(
                  "text-xs",
                  m.severity === "error" ? "text-tone-danger-fg" : "text-tone-warning-fg",
                )}
              >
                {m.message}
              </li>
            ))}
            {row.original.apply_status === "failed" && row.original.apply_message ? (
              <li className="text-xs text-tone-danger-fg">{row.original.apply_message}</li>
            ) : null}
          </ul>
        ),
      },
    ],
    [t, previewColumns],
  );

  return (
    <ModulePageShell icon={FileUp} title={t("title")} description={t("description")}>
      {loadError ? <WizardAlert className="mb-f13">{loadError}</WizardAlert> : null}

      {preview == null ? (
        <WizardPanel stepper={stepper} title={t("choose.title")}>
          <details className={mfEntityForm.hintInfo} data-testid="bulk-import-guide">
            <summary className="cursor-pointer select-none rounded-control font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {t("guide.title")}
            </summary>
            <div className="mt-f8 space-y-f8">
              <p>{t("guide.intro")}</p>
              <ol className="list-none space-y-f3">
                {GUIDE_STEPS.map((s) => (
                  <li key={s}>{t(`guide.${s}`)}</li>
                ))}
              </ol>
              <p className="text-xs text-text-secondary">{t("guide.rules")}</p>
            </div>
          </details>

          <div className="flex flex-wrap gap-f8">
            {entities.map((e) => (
              <Button
                key={e.code}
                variant={e.code === selected ? "default" : "outline"}
                disabled={busy}
                aria-pressed={e.code === selected}
                onClick={() => {
                  setSelected(e.code);
                  reset();
                }}
              >
                {e.label}
              </Button>
            ))}
          </div>

          {entity ? (
            <>
              <p className="text-sm text-text-secondary">
                {t("choose.needs")} {entity.needs}
              </p>
              <div className="flex flex-wrap gap-f8">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void saveTable("template")}
                >
                  <Download />
                  {t("file.template")}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => void saveTable("export")}>
                  <Download />
                  {t("file.export")}
                </Button>
                <input
                  ref={fileInput}
                  type="file"
                  accept=".csv,.txt,.xlsx"
                  className="hidden"
                  onChange={(e) => void onFile(e)}
                  data-testid="bulk-import-file"
                />
                <Button loading={busy} onClick={() => fileInput.current?.click()}>
                  <FileUp />
                  {t("file.choose")}
                </Button>
              </div>
              <DataTable
                columns={guideColumns}
                data={entity.columns}
                pageSize={50}
                storageKey="bulk-import-columns"
              />
            </>
          ) : null}
          {busy ? <BusyPanel /> : null}
          {error ? <WizardAlert>{error}</WizardAlert> : null}
        </WizardPanel>
      ) : (
        <WizardPanel
          stepper={stepper}
          title={t("preview.title", { file: preview.batch.source_filename })}
          description={applied ? t("preview.appliedHint") : t("preview.hint")}
          footer={
            <>
              {!closed ? (
                <Button
                  loading={busy}
                  disabled={importable === 0}
                  onClick={() => setConfirmApply(true)}
                  data-testid="bulk-import-apply"
                >
                  <Play />
                  {t("apply.run", { n: importable })}
                </Button>
              ) : null}
              <Button variant="outline" disabled={busy} onClick={reset}>
                <RotateCcw />
                {closed ? t("apply.another") : t("apply.cancel")}
              </Button>
            </>
          }
        >
          <div className="flex flex-wrap gap-f8">
            <StatusChip
              size="md"
              tone="neutral"
              label={t("preview.total", { n: preview.batch.total_rows })}
            />
            <StatusChip
              size="md"
              tone="success"
              label={t("preview.ok", { n: preview.batch.valid_rows })}
            />
            <StatusChip
              size="md"
              tone="warning"
              label={t("preview.warnings", { n: preview.batch.warning_rows })}
            />
            <StatusChip
              size="md"
              tone="danger"
              label={t("preview.errors", { n: preview.batch.error_rows })}
            />
          </div>
          {preview.batch.ignored_columns.length > 0 ? (
            <p className="text-xs text-text-muted">
              {t("preview.ignored", { columns: preview.batch.ignored_columns.join(", ") })}
            </p>
          ) : null}

          <DataTable
            columns={rowColumns}
            data={preview.rows}
            pageSize={25}
            storageKey="bulk-import-preview"
          />

          {result ? (
            <p className="text-sm font-medium" data-testid="bulk-import-result">
              {t("result.summary", {
                created: result.created,
                updated: result.updated,
                skipped: result.skipped,
                failed: result.failed,
              })}
            </p>
          ) : null}
          {busy ? <BusyPanel /> : null}
          {error ? <WizardAlert>{error}</WizardAlert> : null}
          {!closed && importable === 0 ? (
            <WizardAlert tone="warning" role="status">
              {t("apply.nothing")}
            </WizardAlert>
          ) : null}
        </WizardPanel>
      )}

      <ConfirmDialog
        open={confirmApply}
        onOpenChange={setConfirmApply}
        title={t("apply.confirmTitle")}
        description={t("apply.confirmBody", {
          n: importable,
          errors: preview?.batch.error_rows ?? 0,
        })}
        confirmLabel={t("apply.confirmLabel")}
        onConfirm={() => {
          setConfirmApply(false);
          void apply();
        }}
      />
      {StepUpDialogElement}
    </ModulePageShell>
  );
}
