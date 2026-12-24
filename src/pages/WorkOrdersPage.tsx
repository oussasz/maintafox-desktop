/**
 * WorkOrdersPage.tsx
 *
 * Multi-view work order (OT) workspace.
 * Views: List, Kanban (placeholder), Calendar (placeholder), Dashboard (placeholder).
 * Phase 2 – Sub-phase 05 – File 01 – Sprint S4.
 */

import type { ColumnDef } from "@tanstack/react-table";
import {
  BarChart3,
  CalendarDays,
  Columns3,
  List,
  MoreHorizontal,
  Plus,
  Shield,
  Siren,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { PermissionGate } from "@/components/PermissionGate";
import { useUrgencyScale } from "@/components/common/urgency/use-urgency-scale";
import { DataTable } from "@/components/data/DataTable";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import type { SmartFilterDef } from "@/components/filters/smart-filter-types";
import {
  FilterToggleButton,
  RefreshButton,
  type ViewOption,
  ViewToggle,
} from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { ExportCsvButton } from "@/components/ui/ExportCsvButton";
import { Button } from "@/components/ui/button";
import { ErrorState, TruncationNotice } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { WoArchivePanel } from "@/components/wo/WoArchivePanel";
import { WoCalendarView } from "@/components/wo/WoCalendarView";
import { WoCancelDialog } from "@/components/wo/WoCancelDialog";
import { WoContextMenu } from "@/components/wo/WoContextMenu";
import { WoDashboardView } from "@/components/wo/WoDashboardView";
import { WoDeisolationBadge } from "@/components/wo/WoDeisolationBadge";
import { WoDepannageDialog } from "@/components/wo/WoDepannageDialog";
import { WoDetailDialog } from "@/components/wo/WoDetailDialog";
import { WoDiManagementPanel } from "@/components/wo/WoDiManagementPanel";
import { WoFormDialog } from "@/components/wo/WoFormDialog";
import { WoIntegrityWorkbench } from "@/components/wo/WoIntegrityWorkbench";
import { WoKanbanView } from "@/components/wo/WoKanbanView";
import { printWoFiche } from "@/components/wo/WoPrintFiche";
import { WoRetiredEquipmentReviewPanel } from "@/components/wo/WoRetiredEquipmentReviewPanel";
import { WoShutdownBadge } from "@/components/wo/WoShutdownRequirementField";
import { WoHiddenNotice, WoNoSiteBadge } from "@/components/wo/WoSiteScope";
import { useWoTypeLabels } from "@/components/wo/use-wo-type-labels";
import { mfLayout } from "@/design-system/tokens";
import { WO_STATUS_TONE, toneOf } from "@/design-system/tone";
import { workOrderExportRows } from "@/export/list-exports";
import { usePermissions } from "@/hooks/use-permissions";
import { describeAppError } from "@/lib/app-error";
import {
  LIST_PARAM,
  type ListScope,
  type RamsFailureLink,
  type WorkMix,
  idParam,
  instantParam,
  mixParam,
  natureInMix,
  scopeParam,
  textParam,
  withoutParams,
} from "@/lib/list-links";
import { getAssetByIdSilent } from "@/services/asset-service";
import { useWoStore } from "@/stores/wo-store";
import { useWorkOrderTypesCatalog } from "@/stores/work-order-types-catalog-store";
import { formatDate } from "@/utils/format-date";
import { WO_LIFECYCLE_STATES, isWoLifecycleState } from "@/utils/wo-lifecycle";
import { statusToI18nKey } from "@/utils/wo-status";
import type { UrgencyCode, WorkOrder } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

type WoViewMode = "list" | "kanban" | "calendar" | "dashboard" | "integrity";

/** Current lifecycle status codes offered as filters (legacy aliases are display-only). */
const WO_FILTER_STATUSES = [
  "draft",
  "planning",
  "ready",
  "in_progress",
  "on_hold",
  "completed",
  "closed",
  "cancelled",
] as const;

/** "Open" work orders of the dashboards: every lifecycle state except closed and cancelled. */

// ── Component ───────────────────────────────────────────────────────────────

/** The planner filter's one value: the work orders without a planner. */
const PLANNER_TO_NAME = "to_name";

export function WorkOrdersPage() {
  const { t, i18n } = useTranslation("ot");
  const items = useWoStore((s) => s.items);
  const listFilter = useWoStore((s) => s.filter);
  const total = useWoStore((s) => s.total);
  const hiddenOutsideScope = useWoStore((s) => s.hiddenOutsideScope);
  const hiddenWithoutSite = useWoStore((s) => s.hiddenWithoutSite);
  const loading = useWoStore((s) => s.loading);
  const loadingMore = useWoStore((s) => s.loadingMore);
  const listError = useWoStore((s) => s.listError);
  const loadWos = useWoStore((s) => s.loadWos);
  const loadMoreWos = useWoStore((s) => s.loadMoreWos);
  const { can } = usePermissions();
  const openWo = useWoStore((s) => s.openWo);
  const activeWo = useWoStore((s) => s.activeWo);
  const detailLoading = useWoStore((s) => s.detailLoading);
  const closeWo = useWoStore((s) => s.closeActiveWo);
  const openCreateForm = useWoStore((s) => s.openCreateForm);
  const setFilter = useWoStore((s) => s.setFilter);

  const [view, setView] = useState<WoViewMode>(
    () => (localStorage.getItem("wo-view-mode") as WoViewMode) || "kanban",
  );
  const [showFilters, setShowFilters] = useState(
    () => localStorage.getItem("wo-show-filters") !== "0",
  );
  const [cancelTarget, setCancelTarget] = useState<WorkOrder | null>(null);
  // Dépannage: create + start a corrective OT in one step (ot.create + ot.edit, like the backend).
  const [depannageOpen, setDepannageOpen] = useState(false);
  const mayDepannage = can(P.OT_CREATE) && can(P.OT_EDIT);
  const woTypes = useWorkOrderTypesCatalog((s) => s.types);
  const loadWoTypes = useWorkOrderTypesCatalog((s) => s.load);
  const { levels: urgencyLevels, labelOf: urgencyLabelOf } = useUrgencyScale();
  const { typeLabel } = useWoTypeLabels();

  // ── Search / filters (SmartFilterBar) ─────────────────────────────────

  // The store keeps the list's filters while the page is closed: every control starts from them,
  // so a list that is still narrowed says so and can be reset.
  const [kept] = useState(() => useWoStore.getState().filter);
  const [searchInput, setSearchInput] = useState(kept.search ?? "");
  const [dashboardTick, setDashboardTick] = useState(0);
  const [integrityTick, setIntegrityTick] = useState(0);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  // True when the open work order came from a link on another screen (a study, a request, the
  // home page): the detail then offers "Retour" to that screen, with its filters and scroll.
  const [openedFromLink, setOpenedFromLink] = useState(false);

  useEffect(() => {
    const raw = searchParams.get(LIST_PARAM.openWo);
    if (!raw) return;
    const id = Number(raw);
    if (!Number.isFinite(id) || id <= 0) return;
    // react-router numbers its history entries; above 0 the user has a screen to return to.
    const historyIndex = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    setOpenedFromLink(historyIndex > 0);
    void openWo(id);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(LIST_PARAM.openWo);
        return next;
      },
      { replace: true },
    );
  }, [searchParams, openWo, setSearchParams]);

  const STATUS_OPTIONS = useMemo(
    () =>
      WO_FILTER_STATUSES.map((code) => ({
        value: code,
        label: t(`status.${statusToI18nKey(code)}`),
      })),
    [t],
  );

  const TYPE_OPTIONS = useMemo(
    () =>
      woTypes
        .filter((type) => type.is_active)
        .map((type) => ({
          value: type.code,
          label: typeLabel(type.code, type.label),
        })),
    [woTypes, typeLabel],
  );

  const PRIORITY_OPTIONS = useMemo(
    () =>
      urgencyLevels.map((level) => ({
        value: level.code,
        label: urgencyLabelOf(level.code),
      })),
    [urgencyLevels, urgencyLabelOf],
  );

  const [statusFilter, setStatusFilter] = useState<string | null>(kept.status_codes?.[0] ?? null);
  const [lifecycleFilter, setLifecycleFilter] = useState<string | null>(
    kept.lifecycle_states?.[0] ?? null,
  );
  const [printError, setPrintError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<string | null>(() =>
    useWoStore.getState().filterMix ? null : (kept.type_codes?.[0] ?? null),
  );
  const [priorityFilter, setPriorityFilter] = useState<string | null>(kept.urgency_code ?? null);
  /** From a dashboard link: open work orders only (shown as a chip, clearable). */
  const [scopeFilter, setScopeFilter] = useState<ListScope | null>(
    kept.overdue_only
      ? "overdue"
      : kept.not_closed_only
        ? "not_closed"
        : kept.open_only
          ? "open"
          : null,
  );
  // "Planificateur à désigner": the OTs without a planner, for those who may name one (CMMS
  // Advisor 2026-11-06, option b). The backend still limits the list to the user's sites.
  const [plannerFilter, setPlannerFilter] = useState<string | null>(
    kept.planner_unassigned ? PLANNER_TO_NAME : null,
  );
  const mayNamePlanners = can(P.OT_APPROVE) || can(P.PLAN_CONFIRM);
  /** From a work-mix link (SMRP / home): every type of that nature group (chip, clearable). */
  const mixFilter = useWoStore((s) => s.filterMix);
  const setMixFilter = useWoStore((s) => s.setFilterMix);
  /** With a work-mix link: the period the indicator counted (completed in it); chip, clearable. */
  const [completedWindow, setCompletedWindow] = useState<{ from: string; to: string } | null>(
    kept.completed_from && kept.completed_to
      ? { from: kept.completed_from, to: kept.completed_to }
      : null,
  );
  /** From a RAMS failure figure: the OTs behind the failures it counts (chip, clearable). */
  const [ramsFailures, setRamsFailures] = useState<RamsFailureLink | null>(
    kept.rams_failures
      ? {
          from: kept.rams_failures.period_start,
          to: kept.rams_failures.period_end,
          classId: kept.rams_failures.equipment_class_id ?? null,
          orgNodeId: kept.rams_failures.org_node_id ?? null,
        }
      : null,
  );
  /** From an equipment link: one asset (chip shows its code). */
  const [equipmentFilter, setEquipmentFilter] = useState<{ id: number; label: string } | null>(
    kept.equipment_id != null ? { id: kept.equipment_id, label: `#${kept.equipment_id}` } : null,
  );

  // Name the asset of a filter kept from an earlier visit (the chip holds only its number).
  useEffect(() => {
    const id = kept.equipment_id;
    if (id == null) return;
    void getAssetByIdSilent(id).then((asset) => {
      if (!asset) return;
      setEquipmentFilter((current) =>
        current?.id === id ? { id, label: `${asset.asset_code} — ${asset.asset_name}` } : current,
      );
    });
  }, [kept]);

  const onSearchChange = useCallback(
    (val: string) => {
      setFilter({ search: val.trim() || null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handleStatusFilter = useCallback(
    (val: string | null) => {
      setStatusFilter(val);
      setFilter({ status_codes: val ? [val] : null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handleLifecycleFilter = useCallback(
    (val: string | null) => {
      setLifecycleFilter(val);
      setFilter({ lifecycle_states: val ? [val] : null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const LIFECYCLE_OPTIONS = useMemo(
    () => WO_LIFECYCLE_STATES.map((code) => ({ value: code, label: t(`lifecycle.${code}`) })),
    [t],
  );

  const handleTypeFilter = useCallback(
    (val: string | null) => {
      setTypeFilter(val);
      setMixFilter(null);
      setFilter({ type_codes: val ? [val] : null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handlePriorityFilter = useCallback(
    (val: string | null) => {
      setPriorityFilter(val);
      setFilter({ urgency_code: val ? (val as UrgencyCode) : null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const resetFilters = useCallback(() => {
    setSearchInput("");
    setStatusFilter(null);
    setLifecycleFilter(null);
    setTypeFilter(null);
    setPriorityFilter(null);
    setScopeFilter(null);
    setPlannerFilter(null);
    setEquipmentFilter(null);
    setMixFilter(null);
    setCompletedWindow(null);
    setRamsFailures(null);
    setFilter({
      search: null,
      status_codes: null,
      lifecycle_states: null,
      type_codes: null,
      urgency_code: null,
      equipment_id: null,
      open_only: null,
      not_closed_only: null,
      overdue_only: null,
      planner_unassigned: null,
      completed_from: null,
      completed_to: null,
      rams_failures: null,
    });
    void loadWos();
  }, [setFilter, loadWos]);

  const handlePlannerFilter = useCallback(
    (val: string | null) => {
      setPlannerFilter(val);
      setFilter({ planner_unassigned: val === PLANNER_TO_NAME || null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handleScopeFilter = useCallback(
    (val: string | null) => {
      const scope = scopeParam(val);
      setScopeFilter(scope);
      setFilter({
        open_only: scope === "open" || null,
        not_closed_only: scope === "not_closed" || null,
        overdue_only: scope === "overdue" || null,
      });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handleMixFilter = useCallback(
    (val: string | null) => {
      if (val) return; // only clearing is offered: the mix comes from the link
      setMixFilter(null);
      setCompletedWindow(null);
      setFilter({ type_codes: null, completed_from: null, completed_to: null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handleCompletedFilter = useCallback(
    (val: string | null) => {
      if (val) return; // only clearing is offered: the period comes from the link
      setCompletedWindow(null);
      setFilter({ completed_from: null, completed_to: null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handleRamsFilter = useCallback(
    (val: string | null) => {
      if (val) return; // only clearing is offered: the scope comes from the RAMS figure
      setRamsFailures(null);
      setFilter({ rams_failures: null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  const handleEquipmentFilter = useCallback(
    (val: string | null) => {
      if (val) return; // only clearing is offered: the asset comes from the link
      setEquipmentFilter(null);
      setFilter({ equipment_id: null });
      void loadWos();
    },
    [setFilter, loadWos],
  );

  // A link may carry list filters (?scope=open, ?status=, ?urgency=, ?equipment=): they become the
  // page's filters — visible as chips the user can clear — then leave the address, so the chips
  // are the only source of truth. Without such a link the page keeps its filters as before.
  useEffect(() => {
    const scope = scopeParam(searchParams.get(LIST_PARAM.scope));
    const status = textParam(searchParams.get(LIST_PARAM.status));
    const urgency = textParam(searchParams.get(LIST_PARAM.urgency));
    const equipmentId = idParam(searchParams.get(LIST_PARAM.equipment));
    const type = textParam(searchParams.get(LIST_PARAM.type));
    const mix = mixParam(searchParams.get(LIST_PARAM.mix));
    const completedFrom = instantParam(searchParams.get(LIST_PARAM.completedFrom));
    const completedTo = instantParam(searchParams.get(LIST_PARAM.completedTo));
    const completed =
      mix && completedFrom && completedTo ? { from: completedFrom, to: completedTo } : null;
    const ramsFrom = instantParam(searchParams.get(LIST_PARAM.ramsFrom));
    const ramsTo = instantParam(searchParams.get(LIST_PARAM.ramsTo));
    const rams: RamsFailureLink | null =
      ramsFrom && ramsTo
        ? {
            from: ramsFrom,
            to: ramsTo,
            classId: idParam(searchParams.get(LIST_PARAM.ramsClass)),
            orgNodeId: idParam(searchParams.get(LIST_PARAM.ramsSite)),
          }
        : null;
    if (!scope && !status && !urgency && equipmentId == null && !type && !mix && !rams) return;
    // The mix is resolved through the type catalogue: wait for it before applying the link.
    if (mix && woTypes.length === 0) return;
    const mixCodes = mix
      ? woTypes.filter((wt) => natureInMix(wt.nature, mix)).map((wt) => wt.code)
      : null;
    setSearchInput("");
    setStatusFilter(status);
    setLifecycleFilter(null);
    setTypeFilter(mix ? null : type);
    setMixFilter(mix);
    setCompletedWindow(completed);
    setRamsFailures(rams);
    setPriorityFilter(urgency);
    setScopeFilter(scope);
    setEquipmentFilter(equipmentId != null ? { id: equipmentId, label: `#${equipmentId}` } : null);
    setFilter({
      search: null,
      status_codes: status ? [status] : null,
      lifecycle_states: null,
      // The list applies the same rule as the count the link came from.
      open_only: scope === "open" || null,
      not_closed_only: scope === "not_closed" || null,
      overdue_only: scope === "overdue" || null,
      // A mix with no matching type matches no work order (never "all types").
      type_codes: mixCodes ? (mixCodes.length > 0 ? mixCodes : ["__none__"]) : type ? [type] : null,
      urgency_code: urgency ? (urgency as UrgencyCode) : null,
      equipment_id: equipmentId,
      completed_from: completed?.from ?? null,
      completed_to: completed?.to ?? null,
      rams_failures: rams
        ? {
            period_start: rams.from,
            period_end: rams.to,
            equipment_class_id: rams.classId ?? null,
            org_node_id: rams.orgNodeId ?? null,
          }
        : null,
    });
    void loadWos();
    if (equipmentId != null) {
      void getAssetByIdSilent(equipmentId).then((asset) => {
        if (asset) {
          setEquipmentFilter({
            id: equipmentId,
            label: `${asset.asset_code} — ${asset.asset_name}`,
          });
        }
      });
    }
    setSearchParams(
      withoutParams(
        searchParams,
        LIST_PARAM.scope,
        LIST_PARAM.status,
        LIST_PARAM.urgency,
        LIST_PARAM.equipment,
        LIST_PARAM.type,
        LIST_PARAM.mix,
        LIST_PARAM.completedFrom,
        LIST_PARAM.completedTo,
        LIST_PARAM.ramsFrom,
        LIST_PARAM.ramsTo,
        LIST_PARAM.ramsClass,
        LIST_PARAM.ramsSite,
      ),
      { replace: true },
    );
  }, [searchParams, setSearchParams, setFilter, loadWos, woTypes]);

  const filterDefs = useMemo<SmartFilterDef[]>(
    () => [
      {
        id: "status",
        kind: "select",
        label: t("list.filters.status"),
        options: STATUS_OPTIONS,
        value: statusFilter,
        onChange: handleStatusFilter,
      },
      {
        id: "lifecycle",
        kind: "select",
        label: t("list.filters.lifecycle"),
        options: LIFECYCLE_OPTIONS,
        value: lifecycleFilter,
        onChange: handleLifecycleFilter,
      },
      {
        id: "type",
        kind: "select",
        label: t("list.filters.type"),
        options: TYPE_OPTIONS,
        value: typeFilter,
        onChange: handleTypeFilter,
      },
      {
        id: "priority",
        kind: "select",
        label: t("list.filters.priority"),
        options: PRIORITY_OPTIONS,
        value: priorityFilter,
        onChange: handlePriorityFilter,
      },
      ...(mayNamePlanners || plannerFilter
        ? [
            {
              id: "planner",
              kind: "select" as const,
              label: t("list.filters.planner"),
              options: [{ value: PLANNER_TO_NAME, label: t("list.filters.plannerToName") }],
              value: plannerFilter,
              onChange: handlePlannerFilter,
            },
          ]
        : []),
      ...(scopeFilter
        ? [
            {
              id: "scope",
              kind: "select" as const,
              label: t("list.filters.scope"),
              options: [
                {
                  value: scopeFilter,
                  label:
                    scopeFilter === "overdue"
                      ? t("list.filters.scopeOverdue")
                      : scopeFilter === "not_closed"
                        ? t("list.filters.scopeNotClosed")
                        : t("list.filters.scopeOpen"),
                },
              ],
              value: scopeFilter,
              onChange: handleScopeFilter,
            },
          ]
        : []),
      ...(mixFilter
        ? [
            {
              id: "mix",
              kind: "select" as const,
              label: t("list.filters.mix"),
              options: [{ value: mixFilter, label: t(`list.filters.mixValue.${mixFilter}`) }],
              value: mixFilter,
              onChange: handleMixFilter,
            },
          ]
        : []),
      ...(completedWindow
        ? [
            {
              id: "completed",
              kind: "select" as const,
              label: t("list.filters.completed"),
              options: [
                {
                  value: "window",
                  label: t("list.filters.completedValue", {
                    from: formatDate(completedWindow.from, i18n.language),
                    to: formatDate(completedWindow.to, i18n.language),
                  }),
                },
              ],
              value: "window",
              onChange: handleCompletedFilter,
            },
          ]
        : []),
      ...(ramsFailures
        ? [
            {
              id: "ramsFailures",
              kind: "select" as const,
              label: t("list.filters.ramsFailures"),
              options: [
                {
                  value: "rams",
                  label: t("list.filters.completedValue", {
                    from: formatDate(ramsFailures.from, i18n.language),
                    to: formatDate(ramsFailures.to, i18n.language),
                  }),
                },
              ],
              value: "rams",
              onChange: handleRamsFilter,
            },
          ]
        : []),
      ...(equipmentFilter
        ? [
            {
              id: "equipment",
              kind: "select" as const,
              label: t("list.filters.equipment"),
              options: [{ value: String(equipmentFilter.id), label: equipmentFilter.label }],
              value: String(equipmentFilter.id),
              onChange: handleEquipmentFilter,
            },
          ]
        : []),
    ],
    [
      t,
      STATUS_OPTIONS,
      LIFECYCLE_OPTIONS,
      TYPE_OPTIONS,
      PRIORITY_OPTIONS,
      statusFilter,
      lifecycleFilter,
      typeFilter,
      priorityFilter,
      handleStatusFilter,
      handleLifecycleFilter,
      handleTypeFilter,
      handlePriorityFilter,
      scopeFilter,
      equipmentFilter,
      mixFilter,
      completedWindow,
      ramsFailures,
      handleRamsFilter,
      i18n.language,
      handleCompletedFilter,
      handleScopeFilter,
      handleEquipmentFilter,
      handleMixFilter,
      mayNamePlanners,
      plannerFilter,
      handlePlannerFilter,
    ],
  );

  // ── Load on mount ─────────────────────────────────────────────────────

  useEffect(() => {
    // A link carrying list filters loads the list itself (with those filters), once.
    const p = new URLSearchParams(window.location.search);
    const linked = [
      LIST_PARAM.scope,
      LIST_PARAM.status,
      LIST_PARAM.urgency,
      LIST_PARAM.equipment,
      LIST_PARAM.type,
      LIST_PARAM.mix,
      LIST_PARAM.ramsFrom,
    ];
    if (linked.some((k) => p.has(k))) return;
    // Link-only filters (chips that exist only while their link is followed) do not outlive the
    // visit: without a link, a later visit never lists through a filter it shows no chip for.
    setFilter({
      equipment_id: null,
      completed_from: null,
      completed_to: null,
      rams_failures: null,
    });
    void loadWos();
  }, [loadWos, setFilter]);

  useEffect(() => {
    void loadWoTypes();
  }, [loadWoTypes]);

  const switchView = useCallback((v: WoViewMode) => {
    setView(v);
    localStorage.setItem("wo-view-mode", v);
  }, []);

  const toggleFilters = useCallback(() => {
    setShowFilters((prev) => {
      const next = !prev;
      localStorage.setItem("wo-show-filters", next ? "1" : "0");
      return next;
    });
  }, []);

  // ── Columns ───────────────────────────────────────────────────────────

  const columns: ColumnDef<WorkOrder>[] = useMemo(
    () => [
      {
        accessorKey: "code",
        meta: { frozen: true },
        header: t("list.columns.number"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.code}</span>,
      },
      {
        accessorKey: "title",
        header: t("list.columns.title"),
        meta: { grow: true, frozen: true },
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-f8">
            <span className="truncate" title={row.original.title}>
              {row.original.title}
            </span>
            {row.original.requires_shutdown ? <WoShutdownBadge compact /> : null}
            <WoNoSiteBadge wo={row.original} />
          </div>
        ),
      },
      {
        id: "equipment",
        accessorFn: (wo) => wo.asset_label ?? "",
        header: t("list.columns.equipment"),
        cell: ({ row }) => (
          <span
            className="block max-w-[8rem] truncate text-xs text-text-muted"
            title={row.original.asset_label ?? undefined}
          >
            {row.original.asset_label ?? "—"}
          </span>
        ),
      },
      {
        accessorKey: "type_label",
        header: t("list.columns.type"),
        cell: ({ row }) => (
          <span className="text-xs">
            {typeLabel(row.original.type_code, row.original.type_label) || "—"}
          </span>
        ),
      },
      {
        id: "status",
        accessorFn: (wo) => wo.status_code ?? "draft",
        header: t("list.columns.status"),
        cell: ({ row }) => {
          const s = row.original.status_code ?? "draft";
          const lc = row.original.lifecycle_state;
          return (
            <div className="flex items-center gap-f8">
              <StatusChip
                label={t(`status.${statusToI18nKey(s)}`)}
                tone={toneOf(WO_STATUS_TONE, s)}
                flow="wo"
                code={s}
              />
              {isWoLifecycleState(lc) ? (
                <span className="text-xs text-text-muted">{t(`lifecycle.${lc}`)}</span>
              ) : null}
              <WoDeisolationBadge wo={row.original} />
            </div>
          );
        },
      },
      {
        id: "responsible",
        accessorFn: (wo) => wo.responsible_display_name ?? wo.responsible_username ?? "",
        header: t("list.columns.assignedTo"),
        cell: ({ row }) => (
          <span className="text-xs text-text-muted">
            {row.original.responsible_display_name ?? row.original.responsible_username ?? "—"}
          </span>
        ),
      },
      {
        accessorKey: "planned_end",
        header: t("list.columns.plannedEnd"),
        cell: ({ row }) => (
          <span className="text-xs text-text-muted">
            {row.original.planned_end ? formatDate(row.original.planned_end, i18n.language) : "—"}
          </span>
        ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => {
          const wo = row.original;
          return (
            <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <WoContextMenu
                wo={wo}
                onViewDetail={(item) => void openWo(item.id)}
                onEdit={(item) => openCreateForm(item)}
                onPrint={(item) => {
                  setPrintError(null);
                  printWoFiche(item, t, i18n.resolvedLanguage || i18n.language || "fr").catch(
                    (err: unknown) => setPrintError(describeAppError(err).title),
                  );
                }}
                onCancel={(item) => setCancelTarget(item)}
              >
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("contextMenu.actionsFor", { code: wo.code })}
                >
                  <MoreHorizontal aria-hidden />
                </Button>
              </WoContextMenu>
            </div>
          );
        },
      },
    ],
    [t, i18n.language, i18n.resolvedLanguage, openWo, openCreateForm, typeLabel],
  );

  // ── Export (the rows the list holds now, with the labels the screen shows) ──

  const exportHeader = useMemo(
    () => [
      t("list.columns.number"),
      t("list.columns.title"),
      t("list.columns.equipment"),
      t("list.columns.type"),
      t("list.columns.status"),
      t("list.filters.lifecycle"),
      t("list.columns.assignedTo"),
      t("list.columns.plannedEnd"),
    ],
    [t],
  );
  const getExportRows = useCallback(
    () =>
      workOrderExportRows(items, {
        statusLabel: (code) => t(`status.${statusToI18nKey(code)}`),
        lifecycleLabel: (code) => (isWoLifecycleState(code) ? t(`lifecycle.${code}`) : null),
        typeLabel: (code, fallback) => typeLabel(code, fallback) || "",
        formatDate: (iso) => formatDate(iso, i18n.language),
      }),
    [items, t, typeLabel, i18n.language],
  );

  const viewOptions = useMemo<ViewOption<WoViewMode>[]>(
    () => [
      { value: "list", label: t("page.viewList"), icon: List },
      { value: "kanban", label: t("page.viewKanban"), icon: Columns3 },
      { value: "calendar", label: t("page.viewCalendar"), icon: CalendarDays },
      { value: "dashboard", label: t("page.viewDashboard"), icon: BarChart3 },
      {
        value: "integrity",
        label: t("page.viewIntegrity"),
        icon: Shield,
        hidden: !can(P.INTEGRITY_REPAIR),
      },
    ],
    [t, can],
  );

  // A view hidden by permissions (e.g. remembered from another account) falls back to the list.
  const activeView: WoViewMode =
    viewOptions.find((o) => o.value === view && !o.hidden)?.value ?? "list";

  const activeFilterCount = [statusFilter, lifecycleFilter, typeFilter, priorityFilter].filter(
    Boolean,
  ).length;

  const showListError = listError != null && items.length === 0;
  const recordView = activeView === "list" || activeView === "kanban" || activeView === "calendar";

  return (
    <ModulePageShell
      icon={Wrench}
      title={t("page.title")}
      count={total}
      bodyClassName={null}
      actions={
        <>
          {mayDepannage ? (
            <Button
              variant="destructive"
              onClick={() => setDepannageOpen(true)}
              data-testid="wo-depannage-open"
            >
              <Siren aria-hidden />
              {t("depannage.action")}
            </Button>
          ) : null}
          <PermissionGate permission={P.OT_CREATE}>
            <Button onClick={() => openCreateForm()} className={mfLayout.primaryAction}>
              <Plus aria-hidden />
              {t("action.create")}
            </Button>
          </PermissionGate>
          {recordView ? (
            <ExportCsvButton
              permission={P.OT_VIEW}
              fileName="ordres-de-travail.csv"
              header={exportHeader}
              getRows={getExportRows}
              total={total}
            />
          ) : null}
        </>
      }
      toolbar={
        <>
          <ViewToggle value={activeView} options={viewOptions} onChange={switchView} />
          {recordView ? (
            <FilterToggleButton
              open={showFilters}
              onToggle={toggleFilters}
              activeCount={activeFilterCount}
            />
          ) : null}
          <RefreshButton
            onRefresh={() => {
              // The dashboard and the integrity view read their own data: reload that, not the
              // hidden list.
              if (activeView === "dashboard") setDashboardTick((n) => n + 1);
              else if (activeView === "integrity") setIntegrityTick((n) => n + 1);
              else void loadWos();
            }}
            loading={loading}
          />
        </>
      }
      filterBar={
        <>
          {printError ? (
            <p
              role="alert"
              className="mx-6 mt-2 rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg"
            >
              {t("print.failed", { message: printError })}
            </p>
          ) : null}
          {showFilters && recordView && (
            <SmartFilterBar
              searchPlaceholder={t("search.placeholder")}
              searchValue={searchInput}
              onSearchInputChange={setSearchInput}
              onSearchChange={onSearchChange}
              filters={filterDefs}
              resultCount={total}
              onReset={resetFilters}
            />
          )}
          {/* Requests awaiting conversion (ot.edit permission) */}
          <PermissionGate permission={P.OT_EDIT}>
            <WoDiManagementPanel />
          </PermissionGate>
          {/* Work orders and requests open on retired equipment, crossed in sync (AU-73b) */}
          <PermissionGate permission={P.OT_VIEW}>
            <WoRetiredEquipmentReviewPanel />
          </PermissionGate>
        </>
      }
    >
      {recordView && showListError ? (
        <div className="p-4">
          <ErrorState error={listError} onRetry={() => void loadWos()} retrying={loading} />
        </div>
      ) : null}
      {recordView && !showListError ? (
        <WoHiddenNotice
          outsideScope={hiddenOutsideScope}
          withoutSite={hiddenWithoutSite}
          className="mx-4 mt-3"
        />
      ) : null}
      {recordView && !showListError && items.length < total ? (
        <div className="px-4 pt-3">
          <TruncationNotice
            shown={items.length}
            total={total}
            onLoadMore={() => void loadMoreWos()}
            loadingMore={loadingMore}
          />
        </div>
      ) : null}
      {activeView === "integrity" && <WoIntegrityWorkbench reloadSignal={integrityTick} />}
      {activeView === "list" && !showListError && (
        <div className="px-f21 py-f13">
          <DataTable
            columns={columns}
            data={items}
            pageSize={20}
            keepPage
            isLoading={loading}
            skeletonRows={8}
            onRowClick={(row) => void openWo(row.id)}
            density="compact"
            fillHeight
            scrollLabel={t("page.title")}
          />
        </div>
      )}
      {activeView === "kanban" && !showListError && (
        <WoKanbanView
          filter={listFilter}
          reloadSignal={items}
          onCardClick={(wo) => void openWo(wo.id)}
        />
      )}
      {activeView === "calendar" && !showListError && (
        <WoCalendarView items={items} onSelect={(wo) => void openWo(wo.id)} />
      )}
      {activeView === "dashboard" && <WoDashboardView reloadSignal={dashboardTick} />}

      {/* ── Archive panel ────────────────────────────────────────── */}
      <WoArchivePanel onRowClick={(wo) => void openWo(wo.id)} />

      {/* ── Form dialog ──────────────────────────────────────────────── */}
      <WoFormDialog />

      {/* ── Dépannage dialog ─────────────────────────────────────────── */}
      <WoDepannageDialog
        open={depannageOpen}
        onClose={() => setDepannageOpen(false)}
        onOpenWo={(id) => {
          setDepannageOpen(false);
          void openWo(id);
        }}
        onCreated={() => void loadWos()}
      />

      {/* ── Detail dialog ────────────────────────────────────────────── */}
      <WoDetailDialog
        wo={activeWo?.wo ?? null}
        open={activeWo !== null || detailLoading}
        loading={detailLoading && !activeWo}
        onClose={() => {
          setOpenedFromLink(false);
          closeWo();
        }}
        {...(openedFromLink
          ? {
              onBackToOrigin: () => {
                setOpenedFromLink(false);
                closeWo();
                void navigate(-1);
              },
            }
          : {})}
      />

      <WoCancelDialog
        wo={cancelTarget}
        open={cancelTarget !== null}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
      />
    </ModulePageShell>
  );
}
