import type { ColumnDef } from "@tanstack/react-table";
import { AlertTriangle, CheckCircle, Download, Upload, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { EntityFormDialog } from "@/components/entity-form/EntityFormDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PanelHeader } from "@/components/ui/panel-header";
import { StatusChip } from "@/components/ui/status-chip";
import { WizardAlert, WizardStepper, type WizardStep } from "@/components/ui/wizard-stepper";
import { mfCard, mfEntityForm } from "@/design-system/tokens";
import { usePermissions } from "@/hooks/use-permissions";
import { isStepUpCancelled, useStepUp } from "@/hooks/use-step-up";
import { appErrorReason, gateSentenceText } from "@/lib/app-error";
import { usePermissionText } from "@/lib/permission-labels";
import { formerRoleMatches, roleDescription, roleLabel } from "@/lib/role-labels";
import { cn } from "@/lib/utils";
import {
  exportRoleModel,
  importRoleModel,
  listRoles,
  validateRolePermissions,
} from "@/services/rbac-service";
import { pushAppToast } from "@/store/app-toast-store";
import type {
  ImportResult,
  RoleImportEntry,
  RoleValidationResult,
  RoleWithPermissions,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

// ── Preview row for import ───────────────────────────────────────────────

interface ImportPreviewRow {
  entry: RoleImportEntry;
  validation: RoleValidationResult | null;
  validating: boolean;
}

// ── Preview status helper ───────────────────────────────────────────────

function getPreviewStatus(row: ImportPreviewRow) {
  if (row.validating) return "validating";
  if (!row.validation) return "unknown";
  if (row.validation.missing_hard_deps.length > 0 || row.validation.unknown_permissions.length > 0)
    return "blocked";
  if (row.validation.warn_deps.length > 0) return "warnings";
  return "valid";
}

export function RoleImportExportPanel() {
  const { t } = useTranslation("admin");
  const permissionText = usePermissionText();
  const { can } = usePermissions();
  // The global toast host shows them (a local useToast list was never rendered here).
  const toast = pushAppToast;
  const { withStepUp, StepUpDialogElement } = useStepUp();

  const [roles, setRoles] = useState<RoleWithPermissions[]>([]);
  const matches = useMemo(() => formerRoleMatches(roles), [roles]);
  const [loading, setLoading] = useState(true);

  // Export state
  const [selectedExport, setSelectedExport] = useState<Set<number>>(new Set());

  // Import state
  const [importPreview, setImportPreview] = useState<ImportPreviewRow[] | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchRoles = useCallback(async () => {
    try {
      const data = await listRoles();
      setRoles(data);
    } catch {
      toast({
        title: t("importExport.errors.loadFailed", "Failed to load roles"),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    void fetchRoles();
  }, [fetchRoles]);

  // ── Export ──────────────────────────────────────────────────────────────

  const toggleExportRole = useCallback((roleId: number) => {
    setSelectedExport((prev) => {
      const next = new Set(prev);
      if (next.has(roleId)) {
        next.delete(roleId);
      } else {
        next.add(roleId);
      }
      return next;
    });
  }, []);

  const handleExport = useCallback(async () => {
    if (selectedExport.size === 0) return;
    try {
      const payload = await exportRoleModel([...selectedExport]);
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `role-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast({ title: t("importExport.export.success", "Export completed"), variant: "success" });
    } catch (err) {
      toast({
        title: t("importExport.errors.exportFailed", "Failed to export"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    }
  }, [selectedExport, t, toast]);

  // ── Import ─────────────────────────────────────────────────────────────

  const handleFileSelect = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as { roles?: RoleImportEntry[] };
        const entries = Array.isArray(parsed.roles) ? parsed.roles : [];

        if (entries.length === 0) {
          toast({
            title: t("importExport.import.parseError", "Failed to parse JSON file"),
            variant: "destructive",
          });
          return;
        }

        // Build preview rows with validation
        const preview: ImportPreviewRow[] = entries.map((entry) => ({
          entry,
          validation: null,
          validating: true,
        }));
        setImportPreview(preview);
        setImportResult(null);

        // Validate each role's permissions
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (!entry) continue;
          try {
            const result = await validateRolePermissions(entry.permissions);
            setImportPreview(
              (prev) =>
                prev?.map((row, idx) =>
                  idx === i ? { ...row, validation: result, validating: false } : row,
                ) ?? null,
            );
          } catch {
            setImportPreview(
              (prev) =>
                prev?.map((row, idx) => (idx === i ? { ...row, validating: false } : row)) ?? null,
            );
          }
        }
      } catch {
        toast({
          title: t("importExport.import.parseError", "Failed to parse JSON file"),
          variant: "destructive",
        });
      }
      // Reset file input to allow re-selecting the same file
      if (fileInputRef.current) fileInputRef.current.value = "";
    },
    [t, toast],
  );

  const handleImport = useCallback(async () => {
    if (!importPreview) return;
    setImporting(true);
    try {
      const payload = {
        roles: importPreview.map((r) => r.entry),
      };
      const result = await withStepUp(() => importRoleModel(payload));
      setImportResult(result);
      toast({
        title: t("importExport.import.success", "Import complete: {{count}} role(s) imported", {
          count: result.imported_count,
        }),
        variant: "success",
      });
      void fetchRoles();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      toast({
        title: t("importExport.errors.importFailed", "Failed to import"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setImporting(false);
    }
  }, [importPreview, fetchRoles, t, toast, withStepUp]);

  const hasBlockedRoles = useMemo(
    () => importPreview?.some((r) => getPreviewStatus(r) === "blocked") ?? false,
    [importPreview],
  );

  const stepKey = importResult ? "result" : importPreview ? "check" : "file";
  const steps = useMemo<WizardStep[]>(
    () => [
      { key: "file", label: t("importExport.import.steps.file", "File") },
      { key: "check", label: t("importExport.import.steps.check", "Check") },
      { key: "result", label: t("importExport.import.steps.result", "Result") },
    ],
    [t],
  );

  const exportColumns = useMemo<ColumnDef<RoleWithPermissions>[]>(
    () => [
      {
        id: "select",
        header: () => <span className="sr-only">{t("common:action.select")}</span>,
        enableResizing: false,
        cell: ({ row }) => (
          <Checkbox
            checked={selectedExport.has(row.original.id)}
            onCheckedChange={() => toggleExportRole(row.original.id)}
            aria-label={roleLabel(t, row.original.name, matches.get(row.original.name))}
          />
        ),
      },
      {
        id: "name",
        header: t("roles.fields.name", "Name"),
        cell: ({ row }) => {
          const label = roleLabel(t, row.original.name, matches.get(row.original.name));
          return (
            <span className="whitespace-nowrap font-medium" title={label}>
              {label}
            </span>
          );
        },
      },
      {
        id: "description",
        header: t("roles.fields.description", "Description"),
        cell: ({ row }) => (
          <span className="text-xs text-text-muted">
            {roleDescription(
              t,
              row.original.name,
              row.original.description,
              matches.get(row.original.name),
            ) ?? "—"}
          </span>
        ),
      },
      {
        id: "permissions",
        header: t("importExport.import.columns.permissions", "Permissions"),
        cell: ({ row }) => <span className="tabular-nums">{row.original.permissions.length}</span>,
      },
    ],
    [matches, selectedExport, t, toggleExportRole],
  );

  const previewColumns = useMemo<ColumnDef<ImportPreviewRow>[]>(
    () => [
      {
        id: "name",
        header: t("importExport.import.columns.name", "Role Name"),
        cell: ({ row }) => <span className="font-medium">{row.original.entry.name}</span>,
      },
      {
        id: "permissions",
        header: t("importExport.import.columns.permissions", "Permissions"),
        cell: ({ row }) => (
          <span className="tabular-nums">{row.original.entry.permissions.length}</span>
        ),
      },
      {
        id: "warnings",
        header: t("importExport.import.columns.warnings", "Warnings"),
        cell: ({ row }) => {
          const r = row.original;
          const status = getPreviewStatus(r);
          if (r.validating) return <span className="text-xs text-text-muted">…</span>;
          if (status === "blocked") {
            return (
              <div className="space-y-f3">
                {r.validation?.missing_hard_deps.map((d) => (
                  <div
                    key={`${d.permission_name}-${d.required_permission_name}`}
                    className="flex items-center gap-f5 text-xs text-tone-danger-fg"
                  >
                    <AlertTriangle className="size-f13 shrink-0" />
                    <span>
                      <strong title={d.permission_name}>
                        {permissionText.label(d.permission_name)}
                      </strong>{" "}
                      →{" "}
                      <span title={d.required_permission_name}>
                        {permissionText.label(d.required_permission_name)}
                      </span>
                    </span>
                  </div>
                ))}
                {r.validation?.unknown_permissions.map((p) => (
                  <div key={p} className="flex items-center gap-f5 text-xs text-tone-danger-fg">
                    <XCircle className="size-f13 shrink-0" />
                    {p}
                  </div>
                ))}
              </div>
            );
          }
          if (status === "warnings") {
            return (
              <div className="space-y-f3">
                {r.validation?.warn_deps.map((d) => (
                  <div
                    key={`${d.permission_name}-${d.required_permission_name}`}
                    className="flex items-center gap-f5 text-xs text-tone-attention-fg"
                  >
                    <AlertTriangle className="size-f13 shrink-0" />
                    <span>
                      <strong title={d.permission_name}>
                        {permissionText.label(d.permission_name)}
                      </strong>{" "}
                      →{" "}
                      <span title={d.required_permission_name}>
                        {permissionText.label(d.required_permission_name)}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            );
          }
          return <span className="text-xs text-text-muted">—</span>;
        },
      },
      {
        id: "status",
        header: t("importExport.import.columns.status", "Status"),
        cell: ({ row }) => {
          const r = row.original;
          const status = getPreviewStatus(r);
          if (r.validating) {
            return <div className="h-f13 w-f55 animate-pulse rounded-chip bg-muted" />;
          }
          if (status === "valid") {
            return (
              <StatusChip
                tone="success"
                icon={CheckCircle}
                label={t("importExport.import.badges.valid", "Valid")}
              />
            );
          }
          if (status === "warnings") {
            return (
              <StatusChip
                tone="attention"
                icon={AlertTriangle}
                label={t("importExport.import.badges.hasWarnings", "Warnings")}
              />
            );
          }
          if (status === "blocked") {
            return (
              <StatusChip
                tone="danger"
                icon={XCircle}
                label={t("importExport.import.badges.blocked", "Blocked")}
              />
            );
          }
          return null;
        },
      },
    ],
    [permissionText, t],
  );

  return (
    <div className="space-y-f21">
      <PanelHeader
        title={t("importExport.title", "Role import / export")}
        description={t("importExport.description")}
      />

      {/* ═══════════ Export Section ═══════════ */}
      <section className={cn(mfCard.panel, "space-y-f13")}>
        <div className="space-y-f3">
          <h3 className={mfEntityForm.sectionTitle}>
            {t("importExport.export.title", "Export Roles")}
          </h3>
          <p className={mfEntityForm.sectionDescription}>
            {t("importExport.export.selectRoles", "Select roles to export")}
          </p>
        </div>
        <DataTable
          columns={exportColumns}
          data={roles}
          isLoading={loading}
          pageSize={25}
          storageKey="role-export-roles"
        />
        <div>
          <Button disabled={selectedExport.size === 0} onClick={() => void handleExport()}>
            <Download />
            {t("importExport.export.button", "Export JSON")}
          </Button>
        </div>
      </section>

      {/* ═══════════ Import Section ═══════════ */}
      <section className={cn(mfCard.panel, "space-y-f13")}>
        <h3 className={mfEntityForm.sectionTitle}>
          {t("importExport.import.title", "Import Roles")}
        </h3>

        <WizardStepper
          steps={steps}
          current={stepKey}
          label={t("importExport.import.steps.label", "Import steps")}
          className="border-b-0 bg-transparent px-0 py-0"
        />

        <div className="flex items-center gap-f13">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => void handleFileSelect(e)}
          />
          <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
            <Upload />
            {t("importExport.import.selectFile", "Choose a JSON file")}
          </Button>
        </div>

        {/* Preview table */}
        {importPreview && importPreview.length > 0 && !importResult && (
          <div className="space-y-f13">
            <h4 className={mfEntityForm.sectionTitle}>
              {t("importExport.import.preview", "Import Preview")}
            </h4>
            <DataTable
              columns={previewColumns}
              data={importPreview}
              pageSize={25}
              storageKey="role-import-preview"
            />

            {hasBlockedRoles && (
              <WizardAlert tone="attention" role="status">
                <AlertTriangle className="me-f5 inline size-f13" />
                {t("importExport.import.skipped", "{{count}} role(s) skipped", {
                  count: importPreview.filter((r) => getPreviewStatus(r) === "blocked").length,
                })}
              </WizardAlert>
            )}

            {can(P.ADM_ROLES) && (
              <Button
                disabled={importPreview.some((r) => r.validating)}
                loading={importing}
                onClick={() => void handleImport()}
              >
                {t("importExport.import.button", "Confirm Import")}
              </Button>
            )}
          </div>
        )}

        {/* Import result */}
        {importResult && (
          <EntityFormDialog
            open={!!importResult}
            onOpenChange={(v) => !v && setImportResult(null)}
            title={t("importExport.import.result", "Import Result")}
            description={t(
              "importExport.import.success",
              "Import complete: {{count}} role(s) imported",
              { count: importResult.imported_count },
            )}
            footer={
              <Button
                onClick={() => {
                  setImportResult(null);
                  setImportPreview(null);
                }}
              >
                {t("common.close", "Close")}
              </Button>
            }
          >
            {importResult.skipped.length > 0 && (
              <div className="space-y-f8">
                <p className="text-sm font-medium text-tone-danger-fg">
                  {t("importExport.import.skipped", "{{count}} role(s) skipped", {
                    count: importResult.skipped.length,
                  })}
                </p>
                <div className="max-h-48 space-y-f5 overflow-y-auto">
                  {importResult.skipped.map((s) => (
                    <div
                      key={s.name}
                      className="rounded-tile border border-surface-border p-f8 text-xs"
                    >
                      <strong>{s.name}</strong>
                      <ul className="mt-f3 list-inside list-disc text-tone-danger-fg">
                        {s.errors.map((e, i) => (
                          <li key={i}>{gateSentenceText(e)}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </EntityFormDialog>
        )}
      </section>

      {StepUpDialogElement}
    </div>
  );
}
