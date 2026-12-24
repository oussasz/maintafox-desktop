/**
 * Budget planning: cost centres, the budget versions of the year with their approval lifecycle
 * (draft → submitted → approved → frozen → closed; approval needs `fin.approve` + step-up) and the
 * budget lines of a version (cost centre × category × month or whole year). Only a draft version
 * can be edited; a reforecast is created as a successor that copies the lines.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, ChevronRight, Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { BudgetVersionCompare } from "@/components/finance/BudgetVersionCompare";
import { parseAmount } from "@/components/finance/WoCostEstimateDialog";
import { VERSION_STATUS_TONE } from "@/components/finance/finance-tone";
import { useFinanceCatalogs } from "@/components/finance/use-finance-catalogs";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ListAccessNote } from "@/components/ui/list-access-note";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { mfAlert, mfEntityForm, mfTable } from "@/design-system/tokens";
import { mfTone, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { useStepUp } from "@/hooks/use-step-up";
import { formatOrgNodeLabel } from "@/lib/display";
import { useCanReadList } from "@/lib/list-access";
import { cn } from "@/lib/utils";
import {
  createBudgetLine,
  createBudgetSuccessorVersion,
  createBudgetVersion,
  createCostCenter,
  listBudgetLines,
  listBudgetVersions,
  listCostCenters,
  transitionBudgetVersionLifecycle,
  updateBudgetLine,
  updateCostCenter,
} from "@/services/budget-service";
import { listOrgTree } from "@/services/org-node-service";
import { pushAppToast } from "@/store/app-toast-store";
import type { BudgetLine, BudgetVersion, CostCenter } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

const NONE = "__none__";
const ANNUAL = "__annual__";
const SCENARIOS = ["original", "approved", "reforecast", "what_if"] as const;

/** Next lifecycle steps a user may take from a version status (backend `valid_version_transition`). */
export const NEXT_VERSION_STATUS: Record<string, string[]> = {
  draft: ["submitted"],
  submitted: ["approved"],
  approved: ["frozen", "closed"],
  frozen: ["closed"],
};

/** Header cell of the budget-line grid: the shared table header recipe, one 34 px line. */
const GRID_TH = cn(mfTable.header, "h-f34 whitespace-nowrap px-f8 text-start");
const GRID_TD = "whitespace-nowrap px-f8 py-f5";

export interface BudgetPlanningPanelProps {
  fiscalYear: number;
  /** Version opened for editing in this tab (not necessarily the one the cockpit shows). */
  selectedVersionId: number | null;
  /** Version the cockpit and the OT costs use (approved), so a draft can say it does not replace it. */
  referenceVersionId?: number | null;
  onSelectVersion: (id: number | null) => void;
  onChanged: () => void;
  /** Bumped by the page's Refresh button: reloads cost centres and versions. */
  reloadToken?: number;
}

export function BudgetPlanningPanel({
  fiscalYear,
  selectedVersionId,
  referenceVersionId = null,
  onSelectVersion,
  onChanged,
  reloadToken = 0,
}: BudgetPlanningPanelProps) {
  const { t } = useTranslation("budget");
  const { can } = usePermissions();
  const canBudget = can(P.FIN_BUDGET) || can(P.FIN_MANAGE);
  const [centers, setCenters] = useState<CostCenter[]>([]);
  const [versions, setVersions] = useState<BudgetVersion[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cc, vs] = await Promise.all([
        listCostCenters({ include_inactive: true }),
        listBudgetVersions({ fiscal_year: fiscalYear }),
      ]);
      setCenters(cc);
      setVersions(vs);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [fiscalYear]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken = the page's Refresh
  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  const refresh = useCallback(async () => {
    await load();
    onChanged();
  }, [load, onChanged]);

  if (loading && centers.length === 0 && versions.length === 0) return <LoadingState />;
  if (error) {
    return <ErrorState error={error} title={t("planning.loadError")} onRetry={() => void load()} />;
  }

  const version = versions.find((v) => v.id === selectedVersionId) ?? null;

  return (
    <div className="space-y-f21">
      <CostCentersSection centers={centers} canEdit={canBudget} onChanged={refresh} />
      <VersionsSection
        fiscalYear={fiscalYear}
        versions={versions}
        selectedVersionId={selectedVersionId}
        onSelect={onSelectVersion}
        canEdit={canBudget}
        onChanged={refresh}
      />
      {versions.length >= 2 ? (
        <BudgetVersionCompare versions={versions} referenceVersionId={referenceVersionId} />
      ) : null}
      {version && version.id !== referenceVersionId ? (
        <p role="status" className={mfAlert.info}>
          {t("planning.notReference", { title: version.title ?? `v${version.version_no}` })}
        </p>
      ) : null}
      {version ? (
        <LinesSection
          version={version}
          centers={centers.filter((c) => c.is_active === 1)}
          canEdit={canBudget && version.status === "draft"}
          onChanged={refresh}
        />
      ) : null}
    </div>
  );
}

// ── Cost centres ────────────────────────────────────────────────────────────────────────

function CostCentersSection({
  centers,
  canEdit,
  onChanged,
}: {
  centers: CostCenter[];
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation("budget");
  const [editing, setEditing] = useState<CostCenter | "new" | null>(null);
  const columns = useMemo<ColumnDef<CostCenter>[]>(
    () => [
      {
        id: "code",
        header: t("planning.col.code"),
        enableSorting: false,
        cell: ({ row }) => <span className="font-mono">{row.original.code}</span>,
      },
      {
        id: "name",
        header: t("planning.col.name"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[11rem]" },
        cell: ({ row }) => <span title={row.original.name}>{row.original.name}</span>,
      },
      {
        id: "orgNode",
        header: t("planning.col.orgNode"),
        enableSorting: false,
        cell: ({ row }) => (
          <span className="text-text-secondary">{row.original.entity_name ?? "—"}</span>
        ),
      },
      {
        id: "parent",
        header: t("planning.col.parent"),
        enableSorting: false,
        cell: ({ row }) => (
          <span className="text-text-secondary">{row.original.parent_cost_center_code ?? "—"}</span>
        ),
      },
      {
        id: "state",
        header: t("planning.col.state"),
        enableSorting: false,
        cell: ({ row }) => (
          <StatusChip
            kind="plain"
            muted={row.original.is_active !== 1}
            label={row.original.is_active === 1 ? t("planning.active") : t("planning.inactive")}
          />
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("planning.col.actions")}</span>,
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row }) =>
          canEdit ? (
            <Button
              size="iconCompact"
              variant="ghost"
              aria-label={t("planning.editCostCenter", { code: row.original.code })}
              onClick={() => setEditing(row.original)}
            >
              <Pencil aria-hidden />
            </Button>
          ) : null,
      },
    ],
    [t, canEdit],
  );

  return (
    <section aria-labelledby="cc-title" className="space-y-f8">
      <div className="flex items-center justify-between gap-f8">
        <div className="flex items-center gap-f5">
          <h3 id="cc-title" className={mfEntityForm.sectionTitle}>
            {t("planning.costCenters")}
          </h3>
          <HelpHint label={t("planning.costCenters")}>
            <p>{t("planning.costCentersHint")}</p>
          </HelpHint>
        </div>
        {canEdit ? (
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus aria-hidden />
            {t("planning.newCostCenter")}
          </Button>
        ) : null}
      </div>
      {centers.length === 0 ? (
        <EmptyState
          title={t("planning.noCostCenters")}
          description={t("planning.noCostCentersBody")}
        />
      ) : (
        <DataTable
          columns={columns}
          data={centers}
          density="compact"
          paginated={false}
          storageKey="budget-cost-centers"
        />
      )}
      {editing ? (
        <CostCenterDialog
          center={editing === "new" ? null : editing}
          centers={centers}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await onChanged();
          }}
        />
      ) : null}
    </section>
  );
}

export function CostCenterDialog({
  center,
  centers,
  onClose,
  onSaved,
}: {
  center: CostCenter | null;
  centers: CostCenter[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation("budget");
  const [code, setCode] = useState(center?.code ?? "");
  const [name, setName] = useState(center?.name ?? "");
  const [entity, setEntity] = useState(center?.entity_id != null ? String(center.entity_id) : NONE);
  const [parent, setParent] = useState(
    center?.parent_cost_center_id != null ? String(center.parent_cost_center_id) : NONE,
  );
  const [active, setActive] = useState(center ? center.is_active === 1 : true);
  const [nodes, setNodes] = useState<{ id: number; label: string }[]>([]);
  // Organisation nodes: without the organisation view right they are not requested (a refused
  // request used to show as an error in this dialog); the field says which right is missing.
  const canReadOrg = useCanReadList("orgNodes");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!canReadOrg) return;
    listOrgTree()
      .then((rows) =>
        setNodes(
          rows
            .filter((r) => r.can_carry_cost_center)
            .map((r) => ({ id: r.node.id, label: formatOrgNodeLabel(r.node.code, r.node.name) })),
        ),
      )
      .catch((err: unknown) => setError(err));
  }, [canReadOrg]);

  const valid = code.trim().length > 0 && name.trim().length > 0;
  const submit = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    const payload = {
      code: code.trim(),
      name: name.trim(),
      entity_id: entity === NONE ? null : Number(entity),
      parent_cost_center_id: parent === NONE ? null : Number(parent),
      is_active: active,
    };
    try {
      if (center) {
        await updateCostCenter(center.id, center.row_version, payload);
      } else {
        await createCostCenter(payload);
      }
      pushAppToast({
        title: t("planning.costCenterSaved", { code: payload.code }),
        variant: "success",
      });
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {center
              ? t("planning.editCostCenter", { code: center.code })
              : t("planning.newCostCenter")}
          </DialogTitle>
          <DialogDescription>{t("planning.costCenterDialogHint")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-f13"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="field-row grid grid-cols-3 gap-f13">
            <div className="space-y-f5">
              <Label htmlFor="cc-code">{t("planning.col.code")}</Label>
              <Input id="cc-code" value={code} onChange={(e) => setCode(e.target.value)} required />
            </div>
            <div className="col-span-2 space-y-f5">
              <Label htmlFor="cc-name">{t("planning.col.name")}</Label>
              <Input id="cc-name" value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
          </div>
          <div className="space-y-f5">
            <Label htmlFor="cc-node">{t("planning.col.orgNode")}</Label>
            <Select value={entity} onValueChange={setEntity} disabled={!canReadOrg}>
              <SelectTrigger id="cc-node">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t("planning.none")}</SelectItem>
                {nodes.map((n) => (
                  <SelectItem key={n.id} value={String(n.id)}>
                    {n.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {canReadOrg ? (
              <p className="text-xs text-text-muted">{t("planning.orgNodeHint")}</p>
            ) : (
              <ListAccessNote list="orgNodes" />
            )}
          </div>
          <div className="space-y-f5">
            <Label htmlFor="cc-parent">{t("planning.col.parent")}</Label>
            <Select value={parent} onValueChange={setParent}>
              <SelectTrigger id="cc-parent">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t("planning.none")}</SelectItem>
                {centers
                  .filter((c) => c.id !== center?.id)
                  .map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.code} — {c.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-f8">
            <Switch id="cc-active" checked={active} onCheckedChange={setActive} />
            <Label htmlFor="cc-active">{t("planning.active")}</Label>
          </div>
          {error ? <ErrorState error={error} title={t("planning.saveError")} /> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("actions.cancel")}
            </Button>
            <Button type="submit" disabled={!valid || saving}>
              {saving ? t("actions.saving") : t("actions.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Versions ────────────────────────────────────────────────────────────────────────────

function VersionsSection({
  fiscalYear,
  versions,
  selectedVersionId,
  onSelect,
  canEdit,
  onChanged,
}: {
  fiscalYear: number;
  versions: BudgetVersion[];
  selectedVersionId: number | null;
  onSelect: (id: number | null) => void;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation("budget");
  const { currencyCode, currencyLabel } = useFormatters();
  const { can } = usePermissions();
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [creating, setCreating] = useState(false);
  const [scenario, setScenario] = useState<string>("original");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [creatingBusy, setCreatingBusy] = useState(false);
  /** Lifecycle move waiting for confirmation (every step changes who may edit the version). */
  const [pendingMove, setPendingMove] = useState<{ version: BudgetVersion; next: string } | null>(
    null,
  );

  const transition = async (v: BudgetVersion, next: string) => {
    setBusy(v.id);
    setError(null);
    const run = () =>
      transitionBudgetVersionLifecycle({
        version_id: v.id,
        expected_row_version: v.row_version,
        next_status: next,
      });
    try {
      await (next === "approved" ? withStepUp(run) : run());
      pushAppToast({
        title: t("planning.versionMoved", { status: t(`versionStatus.${next}`) }),
        variant: "success",
      });
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };

  const successor = async (v: BudgetVersion) => {
    setBusy(v.id);
    setError(null);
    try {
      const created = await createBudgetSuccessorVersion({
        source_version_id: v.id,
        scenario_type: "reforecast",
        title: t("planning.reforecastTitle", { title: v.title ?? `${fiscalYear}` }),
      });
      onSelect(created.id);
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (creatingBusy) return;
    setCreatingBusy(true);
    setError(null);
    try {
      const created = await createBudgetVersion({
        fiscal_year: fiscalYear,
        scenario_type: scenario,
        currency_code: currencyCode,
        title: title.trim() || null,
      });
      setCreating(false);
      setTitle("");
      onSelect(created.id);
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setCreatingBusy(false);
    }
  };

  /** Versions of the same scenario already open for the year (a second one is usually a mistake). */
  const sameScenarioOpen = versions.filter(
    (v) => v.scenario_type === scenario && v.status !== "closed",
  );

  return (
    <section aria-labelledby="versions-title" className="space-y-f8">
      <div className="flex items-center justify-between gap-f8">
        <div className="flex items-center gap-f5">
          <h3 id="versions-title" className={mfEntityForm.sectionTitle}>
            {t("planning.versions", { year: fiscalYear })}
          </h3>
          <HelpHint label={t("planning.versions", { year: fiscalYear })}>
            <p>{t("planning.versionsHint")}</p>
          </HelpHint>
        </div>
        {canEdit ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            {t("planning.newVersion")}
          </Button>
        ) : null}
      </div>
      {error ? <ErrorState error={error} title={t("planning.saveError")} /> : null}
      {versions.length === 0 ? (
        <EmptyState
          title={t("planning.noVersions", { year: fiscalYear })}
          description={t("planning.noVersionsBody")}
        />
      ) : (
        <ul className="divide-y divide-surface-border rounded-tile border border-surface-border">
          {versions.map((v) => (
            <li
              key={v.id}
              className={cn(
                "flex flex-wrap items-center gap-f13 px-f13 py-f8",
                v.id === selectedVersionId && "bg-surface-2",
              )}
            >
              <Button
                type="button"
                variant="ghost"
                className="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-f3 px-f8 py-f5 text-start"
                aria-pressed={v.id === selectedVersionId}
                onClick={() => onSelect(v.id)}
              >
                <span className="max-w-full truncate font-medium text-text-primary">
                  {v.title ?? t("planning.untitled")} · v{v.version_no}
                </span>
                <span className="max-w-full truncate text-xs font-normal text-text-muted">
                  {t(`scenario.${v.scenario_type}`, { defaultValue: v.scenario_type })} ·{" "}
                  {/* The plant's own symbol ("DA") rather than the ISO code (L6-16). */}
                  {v.currency_code === currencyCode ? currencyLabel : v.currency_code}
                </span>
              </Button>
              <StatusChip
                tone={toneOf(VERSION_STATUS_TONE, v.status)}
                flow="budgetVersion"
                code={v.status}
                label={t(`versionStatus.${v.status}`)}
              />
              <div className="flex flex-wrap gap-f5">
                {(NEXT_VERSION_STATUS[v.status] ?? []).map((next) => {
                  const allowed = next === "approved" ? can(P.FIN_APPROVE) : canEdit;
                  if (!allowed) return null;
                  return (
                    <Button
                      key={next}
                      size="sm"
                      variant="outline"
                      disabled={busy === v.id}
                      onClick={() => setPendingMove({ version: v, next })}
                    >
                      {t(`versionAction.${next}`)}
                    </Button>
                  );
                })}
                {canEdit && (v.status === "approved" || v.status === "frozen") ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === v.id}
                    onClick={() => void successor(v)}
                  >
                    {t("planning.reforecast")}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("planning.newVersion")}</DialogTitle>
            <DialogDescription>
              {t("planning.newVersionHint", { year: fiscalYear, currency: currencyCode })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-f13">
            <div className="space-y-f5">
              <Label htmlFor="v-scenario">{t("planning.scenario")}</Label>
              <Select value={scenario} onValueChange={setScenario}>
                <SelectTrigger id="v-scenario">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCENARIOS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {t(`scenario.${s}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-f5">
              <Label htmlFor="v-title">{t("planning.versionTitle")}</Label>
              <Input id="v-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            {sameScenarioOpen.length > 0 ? (
              <p
                className={cn(
                  "rounded-tile border px-f13 py-f8 text-sm",
                  mfTone.warning.panel,
                  mfTone.warning.text,
                )}
                role="status"
              >
                {t("planning.sameScenarioExists", {
                  count: sameScenarioOpen.length,
                  scenario: t(`scenario.${scenario}`),
                  year: fiscalYear,
                })}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreating(false)}>
              {t("actions.cancel")}
            </Button>
            <Button onClick={() => void create()} disabled={creatingBusy}>
              {t("actions.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={pendingMove != null}
        onOpenChange={(o) => !o && setPendingMove(null)}
        title={t("planning.confirmMoveTitle", {
          action: pendingMove ? t(`versionAction.${pendingMove.next}`) : "",
        })}
        description={
          pendingMove
            ? t(`planning.confirmMove.${pendingMove.next}`, {
                title: pendingMove.version.title ?? `v${pendingMove.version.version_no}`,
              })
            : ""
        }
        confirmLabel={pendingMove ? t(`versionAction.${pendingMove.next}`) : ""}
        destructive={pendingMove?.next === "closed"}
        onConfirm={() => {
          // Close the confirmation before the move runs, so the identity check (approval)
          // opens alone instead of on top of it. The move reports its own failure.
          const move = pendingMove;
          setPendingMove(null);
          if (move) void transition(move.version, move.next);
        }}
      />
      {StepUpDialogElement}
    </section>
  );
}

// ── Lines ───────────────────────────────────────────────────────────────────────────────

export interface BudgetLineGroup {
  id: number;
  name: string;
  code: string;
  lines: BudgetLine[];
  subtotal: number;
}

/**
 * One group per cost centre (by name) with its subtotal; inside, the whole-year lines first and
 * then the periods in order (L7-24): a year of lines for 8 centres is ~96 rows, unreadable flat.
 */
export function groupBudgetLines(lines: BudgetLine[]): BudgetLineGroup[] {
  const byCenter = new Map<number, BudgetLineGroup>();
  for (const l of lines) {
    const g = byCenter.get(l.cost_center_id) ?? {
      id: l.cost_center_id,
      name: l.cost_center_name,
      code: l.cost_center_code,
      lines: [],
      subtotal: 0,
    };
    g.lines.push(l);
    g.subtotal += l.planned_amount;
    byCenter.set(l.cost_center_id, g);
  }
  const groups = [...byCenter.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const g of groups) {
    g.lines.sort(
      (a, b) =>
        (a.period_month ?? 0) - (b.period_month ?? 0) ||
        a.budget_bucket.localeCompare(b.budget_bucket),
    );
  }
  return groups;
}

function LinesSection({
  version,
  centers,
  canEdit,
  onChanged,
}: {
  version: BudgetVersion;
  centers: CostCenter[];
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation("budget");
  const { categoryLabel, periodLabel } = useFinanceCatalogs();
  const { formatCurrency } = useFormatters();
  const [lines, setLines] = useState<BudgetLine[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<BudgetLine | "new" | null>(null);

  const load = useCallback(async () => {
    try {
      setLines(await listBudgetLines({ budget_version_id: version.id }));
    } catch (err) {
      setError(err);
    }
  }, [version.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const total = useMemo(() => lines.reduce((s, l) => s + l.planned_amount, 0), [lines]);

  const groups = useMemo(() => groupBudgetLines(lines), [lines]);
  // Long budgets open folded so the centres and their subtotals fit on one screen.
  const [folded, setFolded] = useState<Set<number> | null>(null);
  const foldedSet =
    folded ??
    (groups.length > 1 && lines.length > 24 ? new Set(groups.map((g) => g.id)) : new Set());
  const toggle = (id: number) => {
    const next = new Set(foldedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
  };

  return (
    <section aria-labelledby="lines-title" className="space-y-f8">
      <div className="flex items-center justify-between gap-f8">
        <div className="min-w-0">
          <div className="flex items-center gap-f5">
            <h3 id="lines-title" className={mfEntityForm.sectionTitle}>
              {t("planning.lines", { title: version.title ?? `v${version.version_no}` })}
            </h3>
            {canEdit ? (
              <HelpHint
                label={t("planning.lines", { title: version.title ?? `v${version.version_no}` })}
              >
                <p>{t("planning.linesHint")}</p>
              </HelpHint>
            ) : null}
          </div>
          {canEdit ? null : (
            <p className="text-xs text-text-muted">
              {t("planning.linesLocked", { status: t(`versionStatus.${version.status}`) })}
            </p>
          )}
        </div>
        {canEdit ? (
          <Button size="sm" onClick={() => setEditing("new")} disabled={centers.length === 0}>
            <Plus aria-hidden />
            {t("planning.newLine")}
          </Button>
        ) : null}
      </div>
      {error ? (
        <ErrorState error={error} title={t("planning.loadError")} onRetry={() => void load()} />
      ) : null}
      {lines.length === 0 ? (
        <EmptyState title={t("planning.noLines")} description={t("planning.noLinesBody")} />
      ) : (
        <div className="overflow-x-auto rounded-tile border border-surface-border">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th scope="col" className={GRID_TH}>
                  {t("planning.col.category")}
                </th>
                <th scope="col" className={GRID_TH}>
                  {t("planning.col.period")}
                </th>
                <th scope="col" className={cn(GRID_TH, "text-end")}>
                  {t("planning.col.amount")}
                </th>
                <th scope="col" className={GRID_TH}>
                  {t("planning.col.justification")}
                </th>
                <th scope="col" className={GRID_TH}>
                  <span className="sr-only">{t("planning.col.actions")}</span>
                </th>
              </tr>
            </thead>
            {groups.map((g) => {
              const open = !foldedSet.has(g.id);
              return (
                <tbody key={g.id} data-testid="budget-line-group">
                  <tr className="border-t border-surface-border bg-surface-1">
                    <th scope="rowgroup" colSpan={5} className="p-f3 text-start">
                      <Button
                        type="button"
                        variant="ghost"
                        className="w-full justify-start px-f8 font-semibold text-text-primary"
                        aria-expanded={open}
                        onClick={() => toggle(g.id)}
                      >
                        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                        <span title={g.code}>{g.name}</span>
                        <span className="ms-auto font-mono text-xs font-normal tabular-nums text-text-secondary">
                          {t("planning.groupTotal", {
                            count: g.lines.length,
                            amount: formatCurrency(g.subtotal, version.currency_code),
                          })}
                        </span>
                      </Button>
                    </th>
                  </tr>
                  {open
                    ? g.lines.map((l) => (
                        <tr
                          key={l.id}
                          className={cn("border-t border-surface-border", mfTable.rowHover)}
                        >
                          <td className={cn(GRID_TD, "ps-f21")}>
                            {categoryLabel(l.budget_bucket)}
                          </td>
                          <td className={GRID_TD}>
                            {l.period_month ? periodLabel(l.period_month) : t("planning.annual")}
                          </td>
                          <td className={cn(GRID_TD, "text-end font-mono tabular-nums")}>
                            {formatCurrency(l.planned_amount, version.currency_code)}
                          </td>
                          <td
                            className={cn(GRID_TD, "max-w-xs truncate text-text-secondary")}
                            title={l.justification_note ?? undefined}
                          >
                            {l.justification_note ?? "—"}
                          </td>
                          <td className={cn(GRID_TD, "text-end")}>
                            {canEdit ? (
                              <Button
                                size="iconCompact"
                                variant="ghost"
                                aria-label={t("planning.editLine")}
                                onClick={() => setEditing(l)}
                              >
                                <Pencil aria-hidden />
                              </Button>
                            ) : null}
                          </td>
                        </tr>
                      ))
                    : null}
                </tbody>
              );
            })}
            <tfoot>
              <tr className="border-t border-surface-border bg-surface-2 font-semibold">
                <td className={GRID_TD} colSpan={2}>
                  {t("planning.total")}
                </td>
                <td className={cn(GRID_TD, "text-end font-mono tabular-nums")}>
                  {formatCurrency(total, version.currency_code)}
                </td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {editing ? (
        <LineDialog
          version={version}
          line={editing === "new" ? null : editing}
          centers={centers}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
            await onChanged();
          }}
        />
      ) : null}
    </section>
  );
}

function LineDialog({
  version,
  line,
  centers,
  onClose,
  onSaved,
}: {
  version: BudgetVersion;
  line: BudgetLine | null;
  centers: CostCenter[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation("budget");
  const { categories, categoryLabel, periodLabel } = useFinanceCatalogs();
  const { currencyCode, currencyLabel } = useFormatters();
  const [cc, setCc] = useState(line ? String(line.cost_center_id) : String(centers[0]?.id ?? ""));
  const [bucket, setBucket] = useState(line?.budget_bucket ?? "");
  // A new line starts on the first category of the reference catalog once it is loaded.
  useEffect(() => {
    if (!bucket && categories[0]) setBucket(categories[0].code);
  }, [bucket, categories]);
  // A line kept on a category since retired in the reference data still shows it.
  const options =
    bucket && !categories.some((c) => c.code === bucket)
      ? [...categories.map((c) => c.code), bucket]
      : categories.map((c) => c.code);
  const [month, setMonth] = useState(line?.period_month ? String(line.period_month) : ANNUAL);
  const [amount, setAmount] = useState(line ? String(line.planned_amount) : "");
  const [note, setNote] = useState(line?.justification_note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const parsed = parseAmount(amount);
  const valid = parsed != null && parsed > 0 && cc !== "" && bucket !== "";

  const submit = async () => {
    if (!valid || saving || parsed == null) return;
    setSaving(true);
    setError(null);
    const period_month = month === ANNUAL ? null : Number(month);
    try {
      if (line) {
        await updateBudgetLine(line.id, line.row_version, {
          period_month,
          budget_bucket: bucket,
          planned_amount: parsed,
          justification_note: note.trim() || null,
        });
      } else {
        await createBudgetLine({
          budget_version_id: version.id,
          cost_center_id: Number(cc),
          period_month,
          budget_bucket: bucket,
          planned_amount: parsed,
          source_basis: "manual",
          justification_note: note.trim() || null,
        });
      }
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{line ? t("planning.editLine") : t("planning.newLine")}</DialogTitle>
          <DialogDescription>
            {t("planning.lineHint", {
              currency:
                version.currency_code === currencyCode ? currencyLabel : version.currency_code,
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-f13"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-f5">
            <Label htmlFor="line-cc">{t("planning.col.costCenter")}</Label>
            <Select value={cc} onValueChange={setCc} disabled={line != null}>
              <SelectTrigger id="line-cc">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {centers.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>
                    {c.code} — {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="field-row grid grid-cols-2 gap-f13">
            <div className="space-y-f5">
              <Label htmlFor="line-bucket">{t("planning.col.category")}</Label>
              <Select value={bucket} onValueChange={setBucket}>
                <SelectTrigger id="line-bucket">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((code) => (
                    <SelectItem key={code} value={code}>
                      {categoryLabel(code)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-f5">
              <Label htmlFor="line-month">{t("planning.col.period")}</Label>
              <Select value={month} onValueChange={setMonth}>
                <SelectTrigger id="line-month">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANNUAL}>{t("planning.annual")}</SelectItem>
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                    <SelectItem key={m} value={String(m)}>
                      {periodLabel(m)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-f5">
            <Label htmlFor="line-amount">{t("planning.col.amount")}</Label>
            <Input
              id="line-amount"
              inputMode="decimal"
              value={amount}
              aria-invalid={!valid && amount !== ""}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className="space-y-f5">
            <Label htmlFor="line-note">{t("planning.col.justification")}</Label>
            <Textarea
              id="line-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {error ? <ErrorState error={error} title={t("planning.saveError")} /> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("actions.cancel")}
            </Button>
            <Button type="submit" disabled={!valid || saving}>
              {saving ? t("actions.saving") : t("actions.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
