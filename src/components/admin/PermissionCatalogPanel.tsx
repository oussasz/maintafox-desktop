import type { ColumnDef } from "@tanstack/react-table";
import type { TFunction } from "i18next";
import { AlertTriangle, Download, Info, Lock, Plus, Shield, ShieldAlert, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { FormField } from "@/components/ui/FormField";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PanelHeader } from "@/components/ui/panel-header";
import { StatusChip } from "@/components/ui/status-chip";
import { mfCard, mfChip, mfPermissionDomainChip } from "@/design-system/tokens";
import { usePermissions } from "@/hooks/use-permissions";
import { describeAppError } from "@/lib/app-error";
import {
  permissionDescription,
  permissionDomain,
  permissionLabel,
  usePermissionText,
} from "@/lib/permission-labels";
import { cn } from "@/lib/utils";
import {
  createCustomPermission,
  getPermissionDependencies,
  listPermissions,
} from "@/services/rbac-service";
import { pushAppToast } from "@/store/app-toast-store";
import type { PermissionDependencyRow, PermissionWithSystem } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

// ── Constants ───────────────────────────────────────────────────────────────

/** Standard permission domains in display order (a domain with nothing to show is left out). */
const DOMAIN_GROUPS = [
  "eq",
  "di",
  "ot",
  "org",
  "per",
  "ref",
  "inv",
  "pm",
  "ram",
  "rep",
  "arc",
  "doc",
  "plan",
  "log",
  "trn",
  "iot",
  "erp",
  "ptw",
  "fin",
  "ins",
  "cfg",
  "adm",
] as const;

const SYSTEM_PREFIXES = [
  "eq.",
  "di.",
  "ot.",
  "org.",
  "per.",
  "ref.",
  "inv.",
  "pm.",
  "ram.",
  "rep.",
  "arc.",
  "doc.",
  "plan.",
  "log.",
  "trn.",
  "iot.",
  "erp.",
  "ptw.",
  "fin.",
  "ins.",
  "cfg.",
  "adm.",
  "sync.",
  "console.",
  "customer.",
  "entitlement.",
  "rollout.",
  "platform.",
  "audit.",
];

// ── Create Custom Permission Dialog ─────────────────────────────────────────

function CreatePermissionDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation("admin");
  // The global toast host shows them (a local useToast list was never rendered here).
  const toast = pushAppToast;
  const [name, setName] = useState("cst.");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const nameError = useMemo(() => {
    const trimmed = name.trim().toLowerCase();
    if (!trimmed.startsWith("cst.")) {
      return t("permissions.errors.mustStartWithCst");
    }
    if (trimmed.length < 5) {
      return t("permissions.errors.nameTooShort");
    }
    for (const prefix of SYSTEM_PREFIXES) {
      if (trimmed.startsWith(prefix)) {
        return t("permissions.errors.systemPrefix");
      }
    }
    return null;
  }, [name, t]);

  const handleCreate = async () => {
    if (nameError) return;
    setSubmitting(true);
    try {
      await createCustomPermission({
        name: name.trim().toLowerCase(),
        description: description.trim() || null,
        category: "custom",
      });
      toast({
        title: t("permissions.created"),
        variant: "success",
      });
      onCreated();
      onClose();
      setName("cst.");
      setDescription("");
    } catch (err) {
      // The real cause (FR/EN message for the error code), not only "creation failed".
      const described = describeAppError(err);
      toast({
        title: t("permissions.errors.createFailed"),
        description: described.description
          ? `${described.title} — ${described.description}`
          : described.title,
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("permissions.create.title")}</DialogTitle>
          <DialogDescription>{t("permissions.create.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-f13 py-f8">
          <FormField
            name="permission-name"
            label={t("permissions.fields.name")}
            error={nameError ?? undefined}
          >
            <Input
              id="permission-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="cst.my_permission"
            />
          </FormField>
          <FormField name="permission-description" label={t("permissions.fields.description")}>
            <Input
              id="permission-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("permissions.create.descPlaceholder")}
            />
          </FormField>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleCreate} disabled={!!nameError || submitting}>
            {t("permissions.create.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Dependency Viewer Side Panel ────────────────────────────────────────────

function DependencyViewer({
  permissionName,
  onClose,
}: {
  permissionName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("admin");
  const text = usePermissionText();
  const [deps, setDeps] = useState<PermissionDependencyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    getPermissionDependencies(permissionName)
      .then(setDeps)
      .catch((err: unknown) => {
        // Shown with a retry: never "no dependencies" when they could not be read.
        setDeps([]);
        setLoadError(err);
      })
      .finally(() => setLoading(false));
  }, [permissionName]);

  useEffect(() => {
    load();
  }, [load]);

  const hardDeps = deps.filter((d) => d.dependency_type === "hard");
  const warnDeps = deps.filter((d) => d.dependency_type !== "hard");

  return (
    <div className="w-60 shrink-0 rounded-card border border-surface-border bg-surface-1 p-f13">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-semibold text-text-primary">
          {t("permissions.dependencies.title")}
        </h4>
        <Button
          size="icon"
          variant="ghost"
          onClick={onClose}
          aria-label={t("permissions.dependencies.close")}
          title={t("permissions.dependencies.close")}
        >
          <X aria-hidden />
        </Button>
      </div>
      <p className="mt-f5 text-xs text-text-primary">{text.label(permissionName)}</p>
      <p className="font-code text-xs text-text-muted">{permissionName}</p>

      {loading && <LoadingState className="mt-f13 py-f13" />}

      {!loading && loadError != null ? (
        <ErrorState
          error={loadError}
          title={t("permissions.dependencies.loadError")}
          onRetry={load}
          className="mt-f13 px-f13 py-f13"
        />
      ) : null}

      {!loading && loadError == null && deps.length === 0 && (
        <p className="mt-f13 text-xs text-text-secondary">{t("permissions.dependencies.none")}</p>
      )}

      {!loading && hardDeps.length > 0 && (
        <div className="mt-f13 space-y-f5">
          <h5 className="flex items-center gap-f5 text-xs font-medium text-tone-danger-fg">
            <AlertTriangle className="size-f13" aria-hidden />
            {t("permissions.dependencies.hard")}
          </h5>
          {hardDeps.map((d) => (
            <div
              key={d.id}
              className="rounded-tile border border-tone-danger-border bg-tone-danger-bg px-f8 py-f5 text-xs"
            >
              {d.permission_name === permissionName ? (
                <span>
                  {t("permissions.dependencies.requires")}{" "}
                  <strong title={d.required_permission_name}>
                    {text.label(d.required_permission_name)}
                  </strong>
                </span>
              ) : (
                <span>
                  {t("permissions.dependencies.requiredBy")}{" "}
                  <strong title={d.permission_name}>{text.label(d.permission_name)}</strong>
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {!loading && warnDeps.length > 0 && (
        <div className="mt-f13 space-y-f5">
          <h5 className="flex items-center gap-f5 text-xs font-medium text-tone-warning-fg">
            <Info className="size-f13" aria-hidden />
            {t("permissions.dependencies.warn")}
          </h5>
          {warnDeps.map((d) => (
            <div
              key={d.id}
              className="rounded-tile border border-tone-warning-border bg-tone-warning-bg px-f8 py-f5 text-xs"
            >
              {d.permission_name === permissionName ? (
                <span>
                  {t("permissions.dependencies.suggests")}{" "}
                  <strong title={d.required_permission_name}>
                    {text.label(d.required_permission_name)}
                  </strong>
                </span>
              ) : (
                <span>
                  {t("permissions.dependencies.suggestedBy")}{" "}
                  <strong title={d.permission_name}>{text.label(d.permission_name)}</strong>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Export helpers ───────────────────────────────────────────────────────────

/**
 * CSV text cell: quoted, inner quotes doubled, and a leading `=`, `+`, `-` or `@` prefixed
 * with a single quote so a spreadsheet never reads the cell as a formula (a custom permission
 * description is free text).
 */
export function csvCell(value: string): string {
  const safe = /^[=+@\t\r-]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** The catalogue as CSV: code, translated label and description, the domain shown on screen. */
function exportToCSV(permissions: PermissionWithSystem[], t: TFunction<"admin">) {
  const header = "name,label,description,domain,category,is_dangerous,requires_step_up,is_system";
  const rows = permissions.map((p) =>
    [
      csvCell(p.name),
      csvCell(permissionLabel(t, p.name, p.description)),
      csvCell(permissionDescription(t, p.name, p.description)),
      csvCell(permissionDomain(p.name)),
      csvCell(p.category),
      p.is_dangerous ? 1 : 0,
      p.requires_step_up ? 1 : 0,
      p.is_system ? 1 : 0,
    ].join(","),
  );
  const csv = [header, ...rows].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "permission_catalog.csv";
  a.click();
  URL.revokeObjectURL(url);
}

// ── Main Panel ──────────────────────────────────────────────────────────────

export function PermissionCatalogPanel() {
  const { t } = useTranslation("admin");
  const { can } = usePermissions();

  const [allPermissions, setAllPermissions] = useState<PermissionWithSystem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [selectedDomain, setSelectedDomain] = useState<string>("eq");
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [depViewerPerm, setDepViewerPerm] = useState<string | null>(null);

  const text = usePermissionText();
  const domainLabel = text.domainLabel;

  const fetchPermissions = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const perms = await listPermissions({});
      setAllPermissions(perms);
    } catch (err) {
      // Shown in place of the list with a retry (never an empty catalog).
      setAllPermissions([]);
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchPermissions();
  }, [fetchPermissions]);

  // Group permissions by domain
  const permissionsByDomain = useMemo(() => {
    const groups: Record<string, PermissionWithSystem[]> = {};
    for (const p of allPermissions) {
      const domain = permissionDomain(p.name) || "_";
      (groups[domain] ??= []).push(p);
    }
    return groups;
  }, [allPermissions]);

  // Build sidebar domain list including custom domain if custom perms exist
  const domainList = useMemo(() => {
    // Domains with nothing in this version (e.g. IoT) are not listed.
    const list = DOMAIN_GROUPS.filter((d) => (permissionsByDomain[d]?.length ?? 0) > 0) as string[];
    if (permissionsByDomain["cst"] && permissionsByDomain["cst"].length > 0) {
      list.push("cst");
    }
    const extras = Object.keys(permissionsByDomain)
      .filter((d) => d !== "_" && !list.includes(d))
      .sort();
    list.push(...extras);
    return list;
  }, [permissionsByDomain]);

  // Filtered permissions for the selected domain
  const filteredPermissions = useMemo(() => {
    const domainPerms = permissionsByDomain[selectedDomain] ?? [];
    if (!searchQuery.trim()) return domainPerms;
    const q = searchQuery.toLowerCase();
    return domainPerms.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        text.label(p.name, p.description).toLowerCase().includes(q) ||
        text.description(p.name, p.description).toLowerCase().includes(q),
    );
  }, [permissionsByDomain, selectedDomain, searchQuery, text]);

  // With the dependency panel open the table is narrow: the description column steps aside and the
  // cells tighten, so the sensitivity and type flags stay in view without scrolling sideways.
  const depOpen = depViewerPerm != null;
  const columns = useMemo<ColumnDef<PermissionWithSystem>[]>(
    () => [
      {
        id: "name",
        header: t("permissions.table.name"),
        meta: { className: depOpen ? "px-f8" : "" },
        accessorFn: (perm) => text.label(perm.name, perm.description),
        cell: ({ row }) => {
          const perm = row.original;
          const label = text.label(perm.name, perm.description);
          return (
            <div className={depOpen ? "min-w-[7rem]" : "min-w-[9rem]"}>
              {/* The row action is a real button: reachable with Tab, opened with Enter. */}
              <Button
                type="button"
                variant="link"
                className="h-auto min-h-f21 justify-start whitespace-normal p-0 text-start"
                aria-label={t("permissions.dependencies.open", { name: label })}
                onClick={() => setDepViewerPerm(perm.name)}
              >
                {label}
              </Button>
              <span className="block font-code text-xs text-text-muted">{perm.name}</span>
            </div>
          );
        },
      },
      {
        id: "description",
        header: t("permissions.table.description"),
        meta: { className: depOpen ? "hidden" : "" },
        accessorFn: (perm) => text.description(perm.name, perm.description) || "",
        cell: ({ getValue }) => (
          <span className="block min-w-[9rem] text-text-secondary">
            {(getValue() as string) || "—"}
          </span>
        ),
      },
      {
        id: "sensitivity",
        header: t("permissions.table.sensitivity"),
        meta: { className: depOpen ? "px-f8" : "" },
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex flex-col items-start gap-f5">
            {row.original.is_dangerous && (
              <StatusChip
                className="font-normal"
                tone="danger"
                icon={ShieldAlert}
                label={t("permissions.badges.dangerous")}
              />
            )}
            {row.original.requires_step_up && (
              <StatusChip
                className="font-normal"
                tone="attention"
                icon={Lock}
                label={t("permissions.badges.stepUp")}
              />
            )}
          </div>
        ),
      },
      {
        id: "type",
        header: t("permissions.table.type"),
        meta: { className: depOpen ? "px-f8" : "" },
        enableSorting: false,
        cell: ({ row }) => (
          <StatusChip
            className="font-normal"
            tone="neutral"
            label={
              row.original.is_system
                ? t("permissions.badges.system")
                : t("permissions.badges.custom")
            }
          />
        ),
      },
    ],
    [t, text, depOpen],
  );

  return (
    <div className="flex gap-f13">
      {/* Left sidebar: domain groups */}
      <div className="w-60 shrink-0 space-y-f5">
        <div className="mb-f13 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-text-primary">{t("permissions.domains")}</h3>
          {can(P.ADM_PERMISSIONS) && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => exportToCSV(allPermissions, t)}
              disabled={loading || loadError != null}
              title={t("permissions.export")}
              aria-label={t("permissions.export")}
            >
              <Download />
            </Button>
          )}
        </div>

        {domainList.map((domain) => {
          const count = (permissionsByDomain[domain] ?? []).length;
          return (
            <Button
              key={domain}
              type="button"
              variant="ghost"
              aria-current={selectedDomain === domain ? "true" : undefined}
              onClick={() => {
                setSelectedDomain(domain);
                setSearchQuery("");
              }}
              className={cn(
                "h-auto min-h-f34 w-full justify-between gap-f5 whitespace-normal rounded-tile px-f8 py-1 font-normal",
                selectedDomain === domain
                  ? "bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary"
                  : "text-text-primary hover:bg-surface-2 hover:text-text-primary",
              )}
            >
              <span className="flex min-w-0 items-center gap-f8">
                <span
                  className={cn(
                    "inline-flex h-f21 shrink-0 items-center rounded-chip px-f8 text-xs font-medium uppercase",
                    mfPermissionDomainChip[domain] ?? mfChip.neutral,
                  )}
                >
                  {domain}
                </span>
                <span className="line-clamp-2 break-words text-left text-xs">
                  {domainLabel(domain)}
                </span>
              </span>
              <Badge variant="secondary">{count}</Badge>
            </Button>
          );
        })}
      </div>

      {/* Right main area: permission table */}
      <div className={cn(mfCard.panel, "min-w-0 flex-1 space-y-f13")}>
        <PanelHeader
          title={
            <span className="flex items-center gap-f8">
              <Shield className="size-f21" aria-hidden />
              <span
                className={cn(
                  "inline-flex h-f21 items-center rounded-chip px-f8 text-xs font-semibold uppercase",
                  mfPermissionDomainChip[selectedDomain] ?? mfChip.neutral,
                )}
              >
                {selectedDomain}
              </span>
              {domainLabel(selectedDomain)}
            </span>
          }
          actions={
            can(P.ADM_PERMISSIONS) ? (
              <Button onClick={() => setShowCreate(true)}>
                <Plus />
                {t("permissions.addCustom")}
              </Button>
            ) : null
          }
        />

        <SmartFilterBar
          searchPlaceholder={t("permissions.search")}
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          filters={[]}
          resultCount={loadError == null && !loading ? filteredPermissions.length : null}
          onReset={() => setSearchQuery("")}
        />

        {/* Load failure: shown in place of the list with a retry (never an empty catalog). */}
        {!loading && loadError != null ? (
          <ErrorState
            error={loadError}
            title={t("permissions.errors.loadFailed")}
            onRetry={() => void fetchPermissions()}
          />
        ) : (
          <DataTable
            columns={columns}
            data={filteredPermissions}
            isLoading={loading}
            paginated={false}
            isRowSelected={(perm) => depViewerPerm === perm.name}
            emptyMessage={t("permissions.empty")}
            storageKey="admin-permission-catalog"
          />
        )}
      </div>

      {/* Dependency viewer side panel */}
      {depViewerPerm && (
        <DependencyViewer permissionName={depViewerPerm} onClose={() => setDepViewerPerm(null)} />
      )}

      {/* Create dialog */}
      <CreatePermissionDialog
        open={showCreate}
        onClose={() => setShowCreate(false)}
        onCreated={() => void fetchPermissions()}
      />
    </div>
  );
}
