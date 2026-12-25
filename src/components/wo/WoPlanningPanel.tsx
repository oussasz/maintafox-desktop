import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { PartNecessityChoice, PartOptionalChip } from "@/components/common/PartNecessityChoice";
import { UrgencySelect } from "@/components/common/urgency/UrgencySelect";
import { OverrideReasonDialog } from "@/components/planning/OverrideReasonDialog";
import { pmDueDay } from "@/components/pm/pm-model";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { DecimalField } from "@/components/ui/decimal-field";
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
import { holdForBadTime } from "@/components/ui/time-input";
import { useFormatters } from "@/hooks/use-formatters";
import { useLicenceModules } from "@/hooks/use-licence-modules";
import { useSession } from "@/hooks/use-session";
import { appErrorReason, appErrorReasons, appErrorText, describeAppError } from "@/lib/app-error";
import { localDateIso } from "@/lib/date-input";
import { formatOrDash, formatPersonLabel } from "@/lib/display";
import { useReadableLists } from "@/lib/list-access";
import { notifyWoCostChanged } from "@/lib/wo-cost-events";
import {
  checkWoPartStockAvailability,
  evaluateInventoryUnitCost,
  listInventoryArticles,
  type InventoryArticleRow,
  listInventoryLocations,
} from "@/services/inventory-service";
import { listActiveTeams, listTeamMembers } from "@/services/personnel-service";
import {
  addPart,
  addTask,
  addWoTool,
  cancelPlannedPart,
  listParts,
  listTasks,
  listWoTools,
  setPlannedPartRequired,
} from "@/services/wo-execution-service";
import {
  PERMIT_REQUIREMENT_EDITABLE_STATUSES,
  SHUTDOWN_FLAG_EDITABLE_STATUSES,
  assignWo,
  emergencyReassignWo,
  evaluateWoReadiness,
  planWo,
  setWoPermitRequirement,
  setWoRequiresShutdown,
} from "@/services/wo-service";
import { useWoStore } from "@/stores/wo-store";
import type {
  StockLocation,
  TeamMemberRow,
  UrgencyCode,
  WoExecPart,
  WoExecTask,
  WoMaterialReadiness,
  WoReadinessResult,
  WoTool,
  WorkOrder,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { NonStockPartStatus, NON_STOCK_TYPE_CODE } from "./NonStockPartStatus";
import { WoNonStockPurchaseDialog } from "./WoNonStockPurchaseDialog";
import { WoPermitRequirementField } from "./WoPermitRequirementField";
import {
  WoPermitRuleNote,
  permitLockedReasonKey,
  permitRuleName,
  permitRuleFlagActive,
  showSafetyOriginHint,
} from "./WoPermitRuleNote";
import { WoShiftSelect } from "./WoShiftSelect";
import { WoShortageSection } from "./WoShortageSection";
import { WoShutdownRequirementField } from "./WoShutdownRequirementField";
import { useWoAccess } from "./WoSiteScope";
import { useWoPeopleOptions } from "./use-wo-people";
import { useWoTypeLabels } from "./use-wo-type-labels";
import { shiftSaveFields } from "./wo-shift-plan";

export interface WoPlanningPanelHandle {
  refreshReadiness: () => Promise<WoReadinessResult | null>;
}

interface WoPlanningPanelProps {
  wo: WorkOrder;
  canEdit: boolean;
  onReadinessChange?: (report: WoReadinessResult | null) => void;
}

interface TaskDraft {
  localId: string;
  id?: number;
  task_description: string;
  /** Null while the field is empty; the task is not added like that. */
  sequence_order: number | null;
  estimated_minutes: string;
  is_mandatory: boolean;
  persisted: boolean;
}

interface PartDraft {
  localId: string;
  id?: number;
  article_id: number | null;
  article_ref: string;
  stock_location_id: number | null;
  article_query: string;
  quantity_planned: string;
  unit_cost: string;
  reservation_id: number | null;
  /** Required or optional; null until the planner answers (no preselected answer). */
  is_required: boolean | null;
  /** `pending` until the line is settled; `cancelled` keeps it for the history only. */
  consumption_status: string;
  /** Stock unit symbol of the article (null for a free-text line or no article chosen yet). */
  unit_symbol: string | null;
  /** `planned` or `execution_added`. */
  origin: string;
  /** A used or issued quantity is recorded on the line. */
  has_use: boolean;
  /** Hors-stock part bought for this work order (L3-04): received, never reserved from stock. */
  is_non_stock: boolean;
  non_stock_received_qty: number;
  persisted: boolean;
  /** Just saved here without a reservation: its location does not hold the whole quantity. */
  savedUnreserved?: boolean;
}

/** A saved planned line withdrawn before execution: shown muted, out of every total. */
const PART_STATUS_CANCELLED = "cancelled";

function isCancelledPart(part: PartDraft): boolean {
  return part.consumption_status === PART_STATUS_CANCELLED;
}

/**
 * A saved line the planner may still cancel or switch required / optional: a planned line, still
 * pending, with no used or issued quantity (the backend checks the same, and store issues too).
 */
function isEditableSavedPart(part: PartDraft): boolean {
  return (
    part.persisted &&
    part.consumption_status === "pending" &&
    part.origin === "planned" &&
    !part.has_use
  );
}

interface SelectOption {
  value: string;
  label: string;
}

/** Full plan/tasks/parts editable only in planning */
const PLANNING_EDITABLE = new Set(["planning"]);
/** Ready allows reschedule / reassign only */
const READY_SCHEDULE_EDITABLE = new Set(["ready"]);

function toDatetimeLocal(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const tzOffset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tzOffset).toISOString().slice(0, 16);
}

function fromDatetimeLocal(value: string): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toISOString();
}

/** Start + expected duration, as the end field holds it; "" when either is missing. */
function plannedEndFrom(start: string, hours: string): string {
  const startMs = new Date(start).getTime();
  const duration = Number(hours);
  if (Number.isNaN(startMs) || !hours.trim() || !(duration > 0)) return "";
  return toDatetimeLocal(new Date(startMs + duration * 3_600_000).toISOString());
}

/** Only someone who can save the plan is offered an end: in its statuses, with the edit right. */
function filledEnd(wo: WorkOrder, canEdit: boolean): string {
  const status = wo.status_code ?? "draft";
  const editable = PLANNING_EDITABLE.has(status) || READY_SCHEDULE_EDITABLE.has(status);
  if (!canEdit || !editable || wo.planned_end || wo.schedule_commitment_id != null) {
    return "";
  }
  return plannedEndFrom(
    toDatetimeLocal(wo.planned_start),
    wo.expected_duration_hours != null ? String(wo.expected_duration_hours) : "",
  );
}

function parseNumber(value: string): number | null {
  if (!value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Largest crew on one job (`planning::load::MAX_CREW_SIZE`; also enforced by the database). */
const MAX_CREW_SIZE = 50;

/** The crew size typed: empty (none), a whole number of people from 1 to 50, or refused. */
function readCrewSize(value: string): { ok: true; value: number | null } | { ok: false } {
  if (!value.trim()) return { ok: true, value: null };
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_CREW_SIZE
    ? { ok: true, value: n }
    : { ok: false };
}

function toTaskDraft(task: WoExecTask): TaskDraft {
  return {
    localId: `task-${task.id}`,
    id: task.id,
    task_description: task.task_description,
    sequence_order: task.sequence_order,
    estimated_minutes: task.estimated_minutes != null ? String(task.estimated_minutes) : "",
    is_mandatory: task.is_mandatory,
    persisted: true,
  };
}

function toPartDraft(part: WoExecPart): PartDraft {
  return {
    localId: `part-${part.id}`,
    id: part.id,
    article_id: part.article_id ?? null,
    article_ref: part.article_ref ?? "",
    stock_location_id: part.stock_location_id ?? null,
    article_query: part.article_ref ?? part.article_label ?? "",
    quantity_planned: String(part.quantity_planned),
    unit_cost: part.unit_cost != null ? String(part.unit_cost) : "",
    reservation_id: part.reservation_id ?? null,
    is_required: part.is_required,
    consumption_status: part.consumption_status ?? "pending",
    unit_symbol: part.unit_symbol ?? null,
    origin: part.origin ?? "planned",
    has_use: (part.quantity_used ?? 0) > 0 || part.quantity_issued > 0,
    is_non_stock: part.is_non_stock,
    non_stock_received_qty: part.non_stock_received_qty,
    persisted: true,
  };
}

function blockingMessagesFromReport(result: WoReadinessResult): string[] {
  return result.checks
    .filter((c) => c.blocking && c.outcome === "fail")
    .map((c) => (c.message?.trim() ? c.message : c.code));
}

export const WoPlanningPanel = forwardRef<WoPlanningPanelHandle, WoPlanningPanelProps>(
  function WoPlanningPanel({ wo, canEdit, onReadinessChange }, ref) {
    const { t } = useTranslation("ot");
    const modules = useLicenceModules();
    // Without training the card that grants the exemption is not shown.
    const exemptionPossible = modules.includes(P.TRN_CERTIFY);
    const { formatCurrency, formatDate, formatDateTime } = useFormatters();
    // Teams come from the personnel module and parts from the inventory: lists the user may not
    // read are not requested, and the planning form says which right is missing.
    const lists = useReadableLists(["teams", "articles"] as const);
    const canReadTeams = lists.teams;
    const canReadArticles = lists.articles;
    const { typeLabel } = useWoTypeLabels();
    const navigate = useNavigate();
    const { info } = useSession();
    const refreshActiveWo = useWoStore((s) => s.refreshActiveWo);
    const people = useWoPeopleOptions();
    // Emergency reassignment is offered from the user's rights at this work order's site.
    const siteAccess = useWoAccess(wo);
    const canAtSite = siteAccess.can;
    const canEmergencyAssign = canAtSite(P.OT_EMERGENCY_ASSIGN);
    // Routine assignment ("Affecter") needs only the right to edit the work order at its site.
    const canAssign = canAtSite(P.OT_EDIT);
    // Naming the planner needs ot.approve or plan.confirm at the site (CMMS Advisor 2026-11-06,
    // `plan_wo`): greyed with the reason once the rights are read; the recorded planner is kept.
    const mayChoosePlanner = canAtSite(P.OT_APPROVE) || canAtSite(P.PLAN_CONFIRM);
    const plannerBlocker =
      !siteAccess.loading && !siteAccess.failed && !mayChoosePlanner
        ? t("planning.plannerRightRequired")
        : null;

    const [statusCode, setStatusCode] = useState(wo.status_code ?? "draft");
    const [rowVersion, setRowVersion] = useState(wo.row_version);

    const [plannerId, setPlannerId] = useState(wo.planner_id != null ? String(wo.planner_id) : "");
    const [plannedStart, setPlannedStart] = useState(toDatetimeLocal(wo.planned_start));
    const [plannedEnd, setPlannedEnd] = useState(
      () => toDatetimeLocal(wo.planned_end) || filledEnd(wo, canEdit),
    );
    /** The end this form filled in itself: it follows start and duration until someone edits it. */
    const autoEnd = useRef(filledEnd(wo, canEdit));
    /** Chosen Classe horaire window (`class_version_id`; "" = no shift). */
    const [shiftVersionId, setShiftVersionId] = useState(
      wo.shift_class_version_id != null ? String(wo.shift_class_version_id) : "",
    );
    /** The planner changed the shift: only then is it sent (the stored one is kept otherwise). */
    const [shiftTouched, setShiftTouched] = useState(false);
    const chooseShift = useCallback((value: string) => {
      setShiftVersionId(value);
      setShiftTouched(true);
    }, []);
    const [expectedHours, setExpectedHours] = useState(
      wo.expected_duration_hours != null ? String(wo.expected_duration_hours) : "",
    );
    /** Fills the end after a change of start or duration, never over an end someone typed. */
    const refillEnd = (start: string, hours: string) => {
      if (plannedEnd && plannedEnd !== autoEnd.current) return;
      autoEnd.current = plannedEndFrom(start, hours);
      setPlannedEnd(autoEnd.current);
    };
    const [crewSize, setCrewSize] = useState(
      wo.planned_crew_size != null ? String(wo.planned_crew_size) : "",
    );
    const [plannedDowntimeHours, setPlannedDowntimeHours] = useState(
      wo.planned_downtime_hours != null ? String(wo.planned_downtime_hours) : "",
    );
    const [urgencyId, setUrgencyId] = useState<string>(wo.urgency_code ?? "");
    const [requiresPermit, setRequiresPermit] = useState<boolean>(Boolean(wo.requires_permit));
    const [permitBusy, setPermitBusy] = useState(false);
    const [requiresShutdown, setRequiresShutdown] = useState<boolean>(
      Boolean(wo.requires_shutdown),
    );

    const [assignedTeamId, setAssignedTeamId] = useState(
      wo.assigned_team_id != null ? String(wo.assigned_team_id) : "",
    );
    const [primaryResponsibleId, setPrimaryResponsibleId] = useState(
      wo.primary_responsible_id != null ? String(wo.primary_responsible_id) : "",
    );
    const [emergencyOpen, setEmergencyOpen] = useState(false);
    const [emergencyBusy, setEmergencyBusy] = useState(false);

    const [tasks, setTasks] = useState<TaskDraft[]>([]);
    const [parts, setParts] = useState<PartDraft[]>([]);
    const [tools, setTools] = useState<WoTool[]>([]);
    const [newToolLabel, setNewToolLabel] = useState("");
    const [newToolCode, setNewToolCode] = useState("");
    const [articleOptions, setArticleOptions] = useState<InventoryArticleRow[]>([]);
    const [locationOptions, setLocationOptions] = useState<StockLocation[]>([]);
    const [activeArticleField, setActiveArticleField] = useState<string | null>(null);
    const [nonStockOpen, setNonStockOpen] = useState(false);

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [groupOptions, setGroupOptions] = useState<SelectOption[]>([]);
    const [responsibleOptions, setResponsibleOptions] = useState<SelectOption[]>([]);
    const [teamRosterOptions, setTeamRosterOptions] = useState<SelectOption[]>([]);
    const [noTeamLeadUser, setNoTeamLeadUser] = useState(false);
    const lastValuationKeyByPart = useRef<Record<string, string>>({});
    /** Saved planned line waiting for the cancel confirmation. */
    const [partToCancel, setPartToCancel] = useState<PartDraft | null>(null);
    /** Why the backend refused the cancel: shown inside the confirmation, which stays open. */
    const [cancelError, setCancelError] = useState<string | null>(null);
    /** Why the backend refused a required / optional switch, shown on that line. */
    const [necessityError, setNecessityError] = useState<{ localId: string; text: string } | null>(
      null,
    );

    // Readiness evaluation state (planning → ready)
    const [readinessReport, setReadinessReport] = useState<WoReadinessResult | null>(null);
    const [readinessBlocking, setReadinessBlocking] = useState<string[]>([]);
    const [plannerOptions, setPlannerOptions] = useState<SelectOption[]>([]);

    // Material readiness (shortage detection)
    const [materialReadiness, setMaterialReadiness] = useState<WoMaterialReadiness | null>(null);

    useEffect(() => {
      setStatusCode(wo.status_code ?? "draft");
      setRowVersion(wo.row_version);
      setPlannerId(wo.planner_id != null ? String(wo.planner_id) : "");
      setPlannedStart(toDatetimeLocal(wo.planned_start));
      autoEnd.current = filledEnd(wo, canEdit);
      setPlannedEnd(toDatetimeLocal(wo.planned_end) || autoEnd.current);
      setShiftVersionId(wo.shift_class_version_id != null ? String(wo.shift_class_version_id) : "");
      setShiftTouched(false);
      setExpectedHours(
        wo.expected_duration_hours != null ? String(wo.expected_duration_hours) : "",
      );
      setCrewSize(wo.planned_crew_size != null ? String(wo.planned_crew_size) : "");
      setPlannedDowntimeHours(
        wo.planned_downtime_hours != null ? String(wo.planned_downtime_hours) : "",
      );
      setUrgencyId(wo.urgency_code ?? "");
      setRequiresPermit(Boolean(wo.requires_permit));
      setRequiresShutdown(Boolean(wo.requires_shutdown));
      setAssignedTeamId(wo.assigned_team_id != null ? String(wo.assigned_team_id) : "");
      setPrimaryResponsibleId(
        wo.primary_responsible_id != null ? String(wo.primary_responsible_id) : "",
      );
    }, [wo, canEdit]);

    useEffect(() => {
      // Proposed as planner only to someone who may name one (never a self-promotion).
      if (!plannerId && info?.user_id && mayChoosePlanner) {
        setPlannerId(String(info.user_id));
      }
    }, [plannerId, info?.user_id, mayChoosePlanner]);

    useEffect(() => {
      let cancelled = false;

      async function loadGroupOptions() {
        try {
          const rows = await listActiveTeams({ include_inactive: false });
          if (cancelled) return;

          const opts = rows
            .map((team) => ({
              value: String(team.id),
              label: `${team.code} — ${team.name}`,
            }))
            .sort((a, b) => a.label.localeCompare(b.label));

          setGroupOptions(opts);
        } catch {
          if (!cancelled) setGroupOptions([]);
        }
      }

      if (canReadTeams) void loadGroupOptions();

      return () => {
        cancelled = true;
      };
    }, [canReadTeams]);

    const applyTeamRoster = useCallback(async (teamId: string, autofillLead: boolean) => {
      if (!teamId) {
        setTeamRosterOptions([]);
        setNoTeamLeadUser(false);
        if (autofillLead) setPrimaryResponsibleId("");
        return;
      }

      try {
        const members = await listTeamMembers(Number(teamId));
        const linked = members.filter(
          (m): m is TeamMemberRow & { user_account_id: number } => m.user_account_id != null,
        );
        setTeamRosterOptions(
          linked
            .map((m) => ({
              value: String(m.user_account_id),
              label: m.full_name.trim() || m.employee_code,
            }))
            .sort((a, b) => a.label.localeCompare(b.label)),
        );

        if (!autofillLead) {
          setNoTeamLeadUser(false);
          return;
        }

        const lead = members.find((m) => m.is_lead === 1);
        if (lead?.user_account_id != null) {
          setPrimaryResponsibleId(String(lead.user_account_id));
          setNoTeamLeadUser(false);
        } else {
          setPrimaryResponsibleId("");
          setNoTeamLeadUser(Boolean(teamId));
        }
      } catch {
        setTeamRosterOptions([]);
        if (autofillLead) {
          setPrimaryResponsibleId("");
          setNoTeamLeadUser(Boolean(teamId));
        }
      }
    }, []);

    useEffect(() => {
      // Load roster for the WO's current team without overwriting saved responsible.
      void applyTeamRoster(wo.assigned_team_id != null ? String(wo.assigned_team_id) : "", false);
    }, [wo.id, wo.assigned_team_id, applyTeamRoster]);

    useEffect(() => {
      const responsibleDedup = new Map<string, string>();
      const plannerDedup = new Map<string, string>();

      // Personnel register (active staff with a login), not people seen on loaded OTs.
      for (const person of people.options) {
        responsibleDedup.set(person.value, person.label);
        plannerDedup.set(person.value, person.label);
      }

      if (info?.user_id != null) {
        const id = String(info.user_id);
        const selfLabel = formatPersonLabel(info.display_name, info.username);
        if (!responsibleDedup.has(id)) responsibleDedup.set(id, selfLabel);
        if (!plannerDedup.has(id)) plannerDedup.set(id, selfLabel);
      }

      if (wo.primary_responsible_id != null) {
        const id = String(wo.primary_responsible_id);
        if (!responsibleDedup.has(id)) {
          responsibleDedup.set(
            id,
            formatPersonLabel(wo.responsible_display_name, wo.responsible_username),
          );
        }
      }

      if (wo.planner_id != null) {
        const id = String(wo.planner_id);
        if (!plannerDedup.has(id)) {
          plannerDedup.set(id, formatPersonLabel(wo.planner_display_name, wo.planner_username));
        }
      }

      for (const opt of teamRosterOptions) {
        if (!responsibleDedup.has(opt.value)) {
          responsibleDedup.set(opt.value, opt.label);
        }
      }

      setResponsibleOptions(
        Array.from(responsibleDedup.entries())
          .map(([value, label]) => ({ value, label }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      );
      setPlannerOptions(
        Array.from(plannerDedup.entries())
          .map(([value, label]) => ({ value, label }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      );
    }, [
      people.options,
      wo.primary_responsible_id,
      wo.responsible_username,
      wo.responsible_display_name,
      wo.planner_id,
      wo.planner_username,
      wo.planner_display_name,
      info?.user_id,
      info?.display_name,
      info?.username,
      teamRosterOptions,
    ]);

    useEffect(() => {
      let cancelled = false;
      async function loadInventoryData() {
        try {
          const [articlesRows, locationRows] = await Promise.all([
            listInventoryArticles({ search: null }),
            listInventoryLocations(null),
          ]);
          if (cancelled) return;
          // A hors-stock article is bought for one work order ("Acheter une pièce hors stock"),
          // never planned from the store.
          setArticleOptions(
            articlesRows.filter(
              (row) => row.is_active === 1 && row.stocking_type_code !== NON_STOCK_TYPE_CODE,
            ),
          );
          setLocationOptions(locationRows.filter((row) => row.is_active === 1));
        } catch {
          if (cancelled) return;
          setArticleOptions([]);
          setLocationOptions([]);
        }
      }
      if (canReadArticles) void loadInventoryData();
      return () => {
        cancelled = true;
      };
    }, [canReadArticles]);

    useEffect(() => {
      let cancelled = false;

      async function loadPlanningData() {
        try {
          const [taskRows, partRows, toolRows] = await Promise.all([
            listTasks(wo.id).catch(() => []),
            listParts(wo.id).catch(() => []),
            listWoTools(wo.id).catch(() => [] as WoTool[]),
          ]);
          if (cancelled) return;
          setTasks(taskRows.map(toTaskDraft));
          setParts(partRows.map(toPartDraft));
          setTools(toolRows);
        } catch {
          if (!cancelled) {
            setTasks([]);
            setParts([]);
            setTools([]);
          }
        }
      }

      void loadPlanningData();

      return () => {
        cancelled = true;
      };
    }, [wo.id]);

    // Check material availability whenever parts change (planning status only)
    // The sheet's cost line reads the planned cost and the shortage again when a saved part changes.
    const savedParts = parts
      .filter((p) => p.persisted && !isCancelledPart(p))
      .map((p) => `${p.id}:${p.quantity_planned}:${p.is_required}`)
      .join();
    useEffect(() => {
      notifyWoCostChanged(wo.id);
    }, [wo.id, savedParts]);

    useEffect(() => {
      const hasPersisted = parts.some((p) => p.persisted && !isCancelledPart(p));
      if (!hasPersisted || statusCode !== "planning") {
        setMaterialReadiness(null);
        return;
      }
      let cancelled = false;
      void checkWoPartStockAvailability(wo.id)
        .then((result) => {
          if (!cancelled) setMaterialReadiness(result);
        })
        .catch(() => {
          if (!cancelled) setMaterialReadiness(null);
        });
      return () => {
        cancelled = true;
      };
    }, [wo.id, parts, statusCode]);

    useEffect(() => {
      let cancelled = false;
      void (async () => {
        for (const part of parts) {
          if (part.persisted || part.article_id == null || part.stock_location_id == null) continue;
          const loc = locationOptions.find((l) => l.id === part.stock_location_id);
          if (!loc) continue;
          const key = `${part.article_id}:${part.stock_location_id}`;
          if (lastValuationKeyByPart.current[part.localId] === key) continue;
          try {
            const r = await evaluateInventoryUnitCost(
              part.article_id,
              loc.warehouse_id,
              part.stock_location_id,
            );
            if (cancelled) return;
            lastValuationKeyByPart.current[part.localId] = key;
            setParts((prev) =>
              prev.map((p) =>
                p.localId === part.localId && !p.persisted
                  ? { ...p, unit_cost: String(r.unit_cost) }
                  : p,
              ),
            );
          } catch {
            lastValuationKeyByPart.current[part.localId] = key;
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [parts, locationOptions]);

    const isPlanningEditable = PLANNING_EDITABLE.has(statusCode);
    const isReadyScheduleEditable = READY_SCHEDULE_EDITABLE.has(statusCode);
    const scheduleFieldsDisabled =
      !canEdit || (!isPlanningEditable && !isReadyScheduleEditable) || busy;
    const tasksPartsDisabled = !canEdit || !isPlanningEditable || busy;
    const allFieldsDisabled = scheduleFieldsDisabled;

    // Naming a planner is optional (CMMS Advisor 2026-11-06, option b): without the right to name
    // one, the dates, duration and priority are saved with the planner left to be named. Someone
    // who may name one still chooses it before saving, as before.
    const planReady = !mayChoosePlanner || plannerId.trim().length > 0;

    const assignReady = assignedTeamId.trim().length > 0 || primaryResponsibleId.trim().length > 0;
    const hasCommitment = wo.schedule_commitment_id != null;
    /** The plan's due day, offered as the start's date while none is planned; never a past day. */
    const planDay = wo.planned_start ? null : pmDueDay(wo.pm_due_at);
    const startDayToOffer = planDay && planDay >= localDateIso() ? planDay : undefined;
    /** Planned start / end that pick the team's shifts: as typed (local), or as stored. */
    const shiftPlannedStart = hasCommitment ? wo.planned_start : plannedStart.trim() || null;
    const shiftPlannedEnd = hasCommitment ? wo.planned_end : plannedEnd.trim() || null;
    const scheduleFrozen = Boolean(wo.schedule_frozen);

    const plannedCost = useMemo(() => {
      return parts.reduce((sum, part) => {
        if (isCancelledPart(part)) return sum;
        const qty = parseNumber(part.quantity_planned) ?? 0;
        const unit = parseNumber(part.unit_cost) ?? 0;
        return sum + qty * unit;
      }, 0);
    }, [parts]);

    const requireActor = info?.user_id ?? null;

    const loadReadiness = useCallback(async () => {
      if (statusCode !== "planning") {
        setReadinessReport(null);
        setReadinessBlocking([]);
        onReadinessChange?.(null);
        return null;
      }
      try {
        const result = await evaluateWoReadiness({ wo_id: wo.id });
        setReadinessReport(result);
        setReadinessBlocking(blockingMessagesFromReport(result));
        onReadinessChange?.(result);
        return result;
      } catch (e) {
        setReadinessReport(null);
        setReadinessBlocking([]);
        onReadinessChange?.(null);
        setError(describeAppError(e).title);
        return null;
      }
    }, [statusCode, wo.id, onReadinessChange]);

    useEffect(() => {
      void loadReadiness();
    }, [loadReadiness]);

    useImperativeHandle(ref, () => ({ refreshReadiness: loadReadiness }), [loadReadiness]);

    /** Save job-prep without status change. Dates owned by Planning when committed. */
    const handleSavePlan = useCallback(async () => {
      if (holdForBadTime()) return;
      if (!planReady || !requireActor) return;
      const crew = readCrewSize(crewSize);
      if (!crew.ok) {
        setError(t("planning.plannedCrewSizeInvalid", { max: MAX_CREW_SIZE }));
        return;
      }

      setBusy(true);
      setError(null);
      try {
        const next = await planWo({
          wo_id: wo.id,
          actor_id: requireActor,
          expected_row_version: rowVersion,
          planner_id: plannerId.trim() ? Number(plannerId) : null,
          planned_start: hasCommitment
            ? null
            : plannedStart.trim()
              ? fromDatetimeLocal(plannedStart)
              : null,
          planned_end: hasCommitment
            ? null
            : plannedEnd.trim()
              ? fromDatetimeLocal(plannedEnd)
              : null,
          // The shift only when the planner changed it; the stored one is kept otherwise.
          ...shiftSaveFields(shiftTouched, shiftVersionId, wo),
          expected_duration_hours: parseNumber(expectedHours),
          planned_crew_size: crew.value,
          // An emptied field removes the crew size (the job is then not estimated for planning).
          clear_crew_size: crew.value == null && wo.planned_crew_size != null,
          planned_downtime_hours: parseNumber(plannedDowntimeHours),
          urgency_code: urgencyId ? (urgencyId as UrgencyCode) : null,
        });

        setRowVersion(next.row_version);
        setStatusCode(next.status_code ?? statusCode);
        setShiftTouched(false);
        await refreshActiveWo();
        if ((next.status_code ?? statusCode) === "planning") {
          await loadReadiness();
        }
      } catch (e) {
        setError(describeAppError(e).title);
      } finally {
        setBusy(false);
      }
    }, [
      planReady,
      requireActor,
      t,
      wo,
      rowVersion,
      plannerId,
      plannedStart,
      plannedEnd,
      hasCommitment,
      shiftVersionId,
      shiftTouched,
      expectedHours,
      crewSize,
      plannedDowntimeHours,
      urgencyId,
      refreshActiveWo,
      statusCode,
      loadReadiness,
    ]);

    const handleMoveToReady = handleSavePlan;

    // A flag set by a plant rule, or a requirement carried from a request flagged "sécurité", is not
    // an edit of the work order: it is cleared with the permit-issue right and a reason
    // (WoPermitRuleNote), so the box stays locked meanwhile.
    const ruleFlagActive = permitRuleFlagActive(wo);
    const permitRequirementEditable =
      canEdit &&
      PERMIT_REQUIREMENT_EDITABLE_STATUSES.has(statusCode) &&
      !ruleFlagActive &&
      !busy &&
      !permitBusy;
    const permitLock = permitLockedReasonKey(wo);
    const permitRequirementReason = !canEdit
      ? t("permitRequirement.noPermission")
      : !PERMIT_REQUIREMENT_EDITABLE_STATUSES.has(statusCode)
        ? t("permitRequirement.frozen")
        : permitLock
          ? t(permitLock.key, { rule: permitRuleName(permitLock.values.rule, t) })
          : null;
    // The safety request's note (WoPermitRuleNote) already names that origin.
    const permitOriginHint = showSafetyOriginHint(wo) ? t("permitRequirement.fromSafetyDi") : null;

    /** Saved immediately: the start gate reads it, so it must not wait for "Save plan". */
    const handlePermitRequirementChange = useCallback(
      async (next: boolean) => {
        if (!permitRequirementEditable) return;
        setPermitBusy(true);
        try {
          const saved = await setWoPermitRequirement({
            wo_id: wo.id,
            expected_row_version: rowVersion,
            requires_permit: next,
          });
          setRequiresPermit(Boolean(saved.requires_permit));
          setRowVersion(saved.row_version);
          await refreshActiveWo();
          if ((saved.status_code ?? statusCode) === "planning") {
            await loadReadiness();
          }
        } catch {
          // The global IPC toast reports the reason; the checkbox keeps the stored value.
          setRequiresPermit(Boolean(wo.requires_permit));
        } finally {
          setPermitBusy(false);
        }
      },
      [
        permitRequirementEditable,
        wo.id,
        wo.requires_permit,
        rowVersion,
        refreshActiveWo,
        statusCode,
        loadReadiness,
      ],
    );

    const permitRequirementControl = (
      <>
        <WoPermitRequirementField
          checked={requiresPermit}
          onCheckedChange={(next) => void handlePermitRequirementChange(next)}
          disabled={!permitRequirementEditable}
          disabledReason={permitBusy || busy ? null : permitRequirementReason}
          originHint={permitOriginHint}
        />
        <WoPermitRuleNote
          wo={wo}
          onCleared={async (saved) => {
            setRequiresPermit(Boolean(saved.requires_permit));
            setRowVersion(saved.row_version);
            await refreshActiveWo();
          }}
        />
      </>
    );

    const shutdownFlagEditable =
      canEdit && SHUTDOWN_FLAG_EDITABLE_STATUSES.has(statusCode) && !busy && !permitBusy;
    const shutdownFlagReason = !canEdit
      ? t("shutdownRequirement.noPermission")
      : SHUTDOWN_FLAG_EDITABLE_STATUSES.has(statusCode)
        ? null
        : t("shutdownRequirement.frozen");

    /** Saved at once after confirmation: planning reads it for its shutdown-window checks. */
    const handleShutdownFlagChange = useCallback(
      async (next: boolean) => {
        if (!shutdownFlagEditable) return;
        const saved = await setWoRequiresShutdown({
          woId: wo.id,
          requiresShutdown: next,
          expectedRowVersion: rowVersion,
        });
        setRequiresShutdown(Boolean(saved.requires_shutdown));
        setRowVersion(saved.row_version);
        await refreshActiveWo();
        if ((saved.status_code ?? statusCode) === "planning") {
          await loadReadiness();
        }
      },
      [shutdownFlagEditable, wo.id, rowVersion, refreshActiveWo, statusCode, loadReadiness],
    );

    const shutdownRequirementControl = (
      <WoShutdownRequirementField
        woCode={wo.code}
        checked={requiresShutdown}
        onConfirmChange={handleShutdownFlagChange}
        disabled={!shutdownFlagEditable}
        disabledReason={busy || permitBusy ? null : shutdownFlagReason}
      />
    );

    // `reason` null = routine assignment; a reason = the emergency override (waives the gates).
    const submitAssignment = useCallback(
      async (reason: string | null) => {
        if (!assignReady || !requireActor) return;
        setEmergencyBusy(true);
        setError(null);
        try {
          const newTeam = parseNumber(assignedTeamId);
          // A shift chosen among the new team's (or "none") goes with the assignment. Untouched,
          // the backend keeps it when the new team works it; otherwise this emergency
          // reassignment clears it and the work order records that it must be chosen again.
          const shiftForNewTeam =
            newTeam != null && newTeam !== wo.assigned_team_id
              ? shiftSaveFields(shiftTouched, shiftVersionId, wo)
              : {};
          const next =
            reason === null
              ? await assignWo({
                  wo_id: wo.id,
                  actor_id: requireActor,
                  expected_row_version: rowVersion,
                  assigned_team_id: newTeam,
                  primary_responsible_id: parseNumber(primaryResponsibleId),
                })
              : await emergencyReassignWo({
                  wo_id: wo.id,
                  actor_id: requireActor,
                  expected_row_version: rowVersion,
                  assigned_team_id: newTeam,
                  primary_responsible_id: parseNumber(primaryResponsibleId),
                  override_reason: reason,
                  ...shiftForNewTeam,
                });
          setRowVersion(next.row_version);
          setStatusCode(next.status_code ?? statusCode);
          setShiftTouched(false);
          await refreshActiveWo();
          if ((next.status_code ?? statusCode) === "planning") {
            await loadReadiness();
          }
        } catch (e) {
          const exemptionRoute =
            exemptionPossible &&
            appErrorReasons(e).some((r) => r.code === "QUALIFICATION_GATE_BLOCKED");
          setError(
            exemptionRoute
              ? `${appErrorReason(e)} ${t("planning.qualificationOverrideRoute")}`
              : appErrorReason(e),
          );
        } finally {
          setEmergencyBusy(false);
        }
      },
      [
        t,
        assignReady,
        requireActor,
        wo,
        rowVersion,
        assignedTeamId,
        shiftVersionId,
        shiftTouched,
        primaryResponsibleId,
        refreshActiveWo,
        statusCode,
        loadReadiness,
        exemptionPossible,
      ],
    );

    const addTaskRow = useCallback(() => {
      setTasks((prev) => [
        ...prev,
        {
          localId: `new-task-${Date.now()}-${prev.length}`,
          task_description: "",
          sequence_order: prev.length + 1,
          estimated_minutes: "",
          is_mandatory: false,
          persisted: false,
        },
      ]);
    }, []);

    const removeTaskRow = useCallback((localId: string) => {
      setTasks((prev) => prev.filter((row) => row.localId !== localId));
    }, []);

    const updateTaskRow = useCallback((localId: string, patch: Partial<TaskDraft>) => {
      setTasks((prev) => prev.map((row) => (row.localId === localId ? { ...row, ...patch } : row)));
    }, []);

    const saveTaskRow = useCallback(
      async (row: TaskDraft) => {
        if (row.persisted || tasksPartsDisabled || !row.task_description.trim()) {
          return;
        }

        if (row.sequence_order == null || row.sequence_order < 1) {
          setError(t("planning.taskOrderRequired"));
          return;
        }

        setBusy(true);
        setError(null);
        try {
          const created = await addTask({
            wo_id: wo.id,
            task_description: row.task_description.trim(),
            sequence_order: row.sequence_order,
            is_mandatory: row.is_mandatory,
            estimated_minutes: parseNumber(row.estimated_minutes),
          });

          setTasks((prev) =>
            prev.map((task) => (task.localId === row.localId ? toTaskDraft(created) : task)),
          );
        } catch (e) {
          setError(describeAppError(e).title);
        } finally {
          setBusy(false);
        }
      },
      [t, tasksPartsDisabled, wo.id],
    );

    const addPartRow = useCallback(() => {
      setParts((prev) => [
        ...prev,
        {
          localId: `new-part-${Date.now()}-${prev.length}`,
          article_id: null,
          article_ref: "",
          stock_location_id: null,
          article_query: "",
          quantity_planned: "",
          unit_cost: "",
          reservation_id: null,
          is_required: null,
          consumption_status: "pending",
          unit_symbol: null,
          origin: "planned",
          has_use: false,
          is_non_stock: false,
          non_stock_received_qty: 0,
          persisted: false,
        },
      ]);
    }, []);

    const removePartRow = useCallback((localId: string) => {
      setParts((prev) => prev.filter((row) => row.localId !== localId));
    }, []);

    const updatePartRow = useCallback((localId: string, patch: Partial<PartDraft>) => {
      setParts((prev) => prev.map((row) => (row.localId === localId ? { ...row, ...patch } : row)));
    }, []);

    /** Runs inside ConfirmDialog: a refusal keeps it open and is shown above the parts. */
    const confirmCancelPart = useCallback(async () => {
      if (partToCancel?.id == null) return;
      setCancelError(null);
      try {
        const cancelled = await cancelPlannedPart(partToCancel.id);
        setParts((prev) =>
          prev.map((p) => (p.localId === partToCancel.localId ? toPartDraft(cancelled) : p)),
        );
        setPartToCancel(null);
      } catch (e) {
        setCancelError(appErrorText(e));
        throw e;
      }
    }, [partToCancel]);

    const changeSavedPartNecessity = useCallback(
      async (row: PartDraft, required: boolean) => {
        if (row.id == null || tasksPartsDisabled || row.is_required === required) return;
        setBusy(true);
        setNecessityError(null);
        try {
          const saved = await setPlannedPartRequired(row.id, required);
          setParts((prev) => prev.map((p) => (p.localId === row.localId ? toPartDraft(saved) : p)));
        } catch (e) {
          setNecessityError({ localId: row.localId, text: appErrorText(e) });
        } finally {
          setBusy(false);
        }
      },
      [tasksPartsDisabled],
    );

    const savePartRow = useCallback(
      async (row: PartDraft) => {
        if (row.persisted || tasksPartsDisabled) {
          return;
        }

        const quantityPlanned = parseNumber(row.quantity_planned);
        if (quantityPlanned == null || quantityPlanned <= 0) {
          setError(t("planning.error.addPart"));
          return;
        }
        if (row.article_id == null) {
          setError(t("planning.error.addPart"));
          return;
        }
        if (row.stock_location_id == null) {
          setError(t("planning.error.addPart"));
          return;
        }
        if (row.is_required === null) {
          setError(t("common:partNecessity.choose"));
          return;
        }

        setBusy(true);
        setError(null);
        try {
          const created = await addPart({
            wo_id: wo.id,
            article_id: row.article_id,
            article_ref: row.article_ref.trim() || null,
            quantity_planned: quantityPlanned,
            unit_cost: parseNumber(row.unit_cost),
            stock_location_id: row.stock_location_id,
            auto_reserve: true,
            notes: null,
            is_required: row.is_required,
          });

          setParts((prev) =>
            prev.map((part) =>
              part.localId === row.localId
                ? { ...toPartDraft(created), savedUnreserved: created.reservation_id == null }
                : part,
            ),
          );
        } catch (e) {
          setError(describeAppError(e).title);
        } finally {
          setBusy(false);
        }
      },
      [tasksPartsDisabled, wo.id, t],
    );

    const savePlannedTool = useCallback(async () => {
      if (tasksPartsDisabled) return;
      const label = newToolLabel.trim();
      if (!label) {
        setError(t("execution.tools.labelRequired"));
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const created = await addWoTool({
          wo_id: wo.id,
          tool_label: label,
          tool_code: newToolCode.trim() || null,
          origin: "planned",
        });
        setTools((prev) => [...prev, created]);
        setNewToolLabel("");
        setNewToolCode("");
      } catch (e) {
        setError(describeAppError(e).title);
      } finally {
        setBusy(false);
      }
    }, [tasksPartsDisabled, newToolLabel, newToolCode, wo.id, t]);

    // ── Draft: submit-only identification summary (footer owns Submit) ─────
    if (statusCode === "draft") {
      return (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("planning.draftSubmitHint")}</p>
          {permitRequirementControl}
          {shutdownRequirementControl}
          <div className="rounded-tile border p-3 grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <span className="text-muted-foreground">{t("planning.draftIdentification")}: </span>
              <span className="font-medium">{wo.title || "—"}</span>
            </div>
            <div>
              <span className="text-muted-foreground">{t("detail.fields.type")}: </span>
              <span className="font-medium">{typeLabel(wo.type_code, wo.type_label) || "—"}</span>
            </div>
            <div>
              <span className="text-muted-foreground">{t("detail.fields.equipment")}: </span>
              <span className="font-medium">{wo.asset_label ?? "—"}</span>
            </div>
          </div>
        </div>
      );
    }

    if (statusCode === "cancelled") {
      return (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("planning.cancelledStubHint")}</p>
          <div className="rounded-tile border p-3 grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <span className="text-muted-foreground">{t("planning.draftIdentification")}: </span>
              <span className="font-medium">{wo.title || "—"}</span>
            </div>
            <div>
              <span className="text-muted-foreground">{t("detail.fields.type")}: </span>
              <span className="font-medium">{typeLabel(wo.type_code, wo.type_label) || "—"}</span>
            </div>
            <div>
              <span className="text-muted-foreground">{t("detail.fields.equipment")}: </span>
              <span className="font-medium">{wo.asset_label ?? "—"}</span>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-6">
        {error && (
          <div className="rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
            {error}
          </div>
        )}

        <section className="space-y-2" aria-label={t("permitRequirement.sectionTitle")}>
          <h3 className="text-sm font-semibold">{t("permitRequirement.sectionTitle")}</h3>
          {permitRequirementControl}
        </section>

        <section className="space-y-2" aria-label={t("shutdownRequirement.sectionTitle")}>
          <h3 className="text-sm font-semibold">{t("shutdownRequirement.sectionTitle")}</h3>
          {shutdownRequirementControl}
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">1. {t("planning.timing")}</h3>
          <div className="field-row grid gap-3 md:grid-cols-3">
            <div className="space-y-1">
              <Label>{t("planning.plannerId")}</Label>
              <Select
                value={plannerId || "__none"}
                onValueChange={(value) => setPlannerId(value === "__none" ? "" : value)}
                disabled={allFieldsDisabled || !mayChoosePlanner}
              >
                <SelectTrigger
                  title={plannerBlocker ?? undefined}
                  aria-describedby={plannerBlocker ? "wo-planner-blocker" : undefined}
                >
                  <SelectValue placeholder={t("planning.plannerId")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">{t("planning.plannerToName")}</SelectItem>
                  {plannerOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {plannerBlocker ? (
                <p id="wo-planner-blocker" className="text-xs text-text-muted">
                  {plannerBlocker}
                </p>
              ) : null}
            </div>
            {!hasCommitment ? (
              <>
                <div className="space-y-1">
                  <Label>{t("planning.plannedStart")}</Label>
                  <DateTimeField
                    key={wo.id}
                    value={plannedStart}
                    initialDate={allFieldsDisabled ? undefined : startDayToOffer}
                    onChange={(v) => {
                      setPlannedStart(v);
                      refillEnd(v, expectedHours);
                    }}
                    disabled={allFieldsDisabled}
                  />
                  {wo.pm_due_at ? (
                    <p className="text-xs text-text-muted">
                      {t(
                        !plannedStart && startDayToOffer && !allFieldsDisabled
                          ? "planning.pmDueAddTime"
                          : "planning.pmDueHint",
                        { date: formatDate(pmDueDay(wo.pm_due_at)) },
                      )}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1">
                  <Label>{t("planning.plannedEnd")}</Label>
                  <DateTimeField
                    value={plannedEnd}
                    onChange={(v) => setPlannedEnd(v)}
                    disabled={allFieldsDisabled}
                  />
                  {plannedEnd &&
                  plannedEnd === autoEnd.current &&
                  plannedEnd !== toDatetimeLocal(wo.planned_end) ? (
                    <p className="text-xs text-text-muted">{t("planning.endProposedHint")}</p>
                  ) : null}
                  {!allFieldsDisabled && !plannedEnd && !(Number(expectedHours) > 0) ? (
                    <p className="text-xs text-text-muted">{t("planning.endRequiredHint")}</p>
                  ) : null}
                </div>
              </>
            ) : null}
            <WoShiftSelect
              wo={wo}
              plannedStart={shiftPlannedStart}
              plannedEnd={shiftPlannedEnd}
              teamId={parseNumber(assignedTeamId)}
              value={shiftVersionId}
              onChange={chooseShift}
              disabled={allFieldsDisabled}
            />
            <div className="space-y-1">
              <Label>{t("planning.expectedDuration")}</Label>
              <DecimalField
                min={0}
                value={parseNumber(expectedHours)}
                onValueChange={(v) => {
                  const hours = v == null ? "" : String(v);
                  setExpectedHours(hours);
                  refillEnd(plannedStart, hours);
                }}
                disabled={allFieldsDisabled}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("planning.plannedCrewSize")}</Label>
              <Input
                type="number"
                step="1"
                min="1"
                value={crewSize}
                onChange={(e) => setCrewSize(e.target.value)}
                disabled={allFieldsDisabled}
              />
              <p className="text-[11px] text-text-muted">{t("planning.plannedCrewSizeHint")}</p>
            </div>
            <div className="space-y-1">
              <Label>{t("planning.plannedDowntimeHours")}</Label>
              <DecimalField
                min={0}
                value={parseNumber(plannedDowntimeHours)}
                onValueChange={(v) => setPlannedDowntimeHours(v == null ? "" : String(v))}
                disabled={allFieldsDisabled}
                placeholder={t("planning.plannedDowntimeHoursPlaceholder")}
              />
            </div>
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">2. {t("planning.urgency")}</h3>
          <UrgencySelect
            id="wo-planning-urgency"
            value={urgencyId || null}
            onChange={setUrgencyId}
            disabled={allFieldsDisabled}
            placeholder={t("planning.selectUrgency")}
            className="max-w-sm"
          />
        </section>

        {(isPlanningEditable || isReadyScheduleEditable) && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Button
              variant="outline"
              onClick={() => void handleMoveToReady()}
              disabled={allFieldsDisabled || !planReady || !requireActor}
            >
              {t("planning.planWo")}
            </Button>
            {!requireActor && (
              <span className="text-sm text-muted-foreground">{t("planning.sessionRequired")}</span>
            )}
          </div>
        )}

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">3. {t("planning.assignment")}</h3>
          <p className="text-xs text-muted-foreground">{t("planning.scheduleLockedHint")}</p>
          {scheduleFrozen ? (
            <p className="text-xs text-tone-warning-fg">{t("planning.scheduleFrozenHint")}</p>
          ) : null}

          <div className="rounded-tile border bg-muted/30 p-3 space-y-2">
            <p className="text-xs font-medium text-muted-foreground">
              {t(
                hasCommitment
                  ? "planning.scheduleStripTitle"
                  : "planning.scheduleStripTitleUncommitted",
              )}
            </p>
            {hasCommitment ||
            wo.planned_start ||
            wo.assigned_team_id ||
            wo.primary_responsible_id ? (
              <dl className="grid gap-2 text-sm md:grid-cols-3">
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t(hasCommitment ? "planning.slotLabel" : "planning.slotLabelUncommitted")}
                  </dt>
                  <dd>
                    {wo.planned_start || wo.planned_end
                      ? `${formatDateTime(wo.planned_start)} → ${formatDateTime(wo.planned_end)}`
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("planning.crewLabel")}</dt>
                  <dd>
                    {formatOrDash(
                      wo.assigned_team_label ??
                        (wo.assigned_team_code || wo.assigned_team_name
                          ? [wo.assigned_team_code, wo.assigned_team_name]
                              .filter(Boolean)
                              .join(" — ")
                          : null),
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("planning.technicianLabel")}</dt>
                  <dd>{formatPersonLabel(wo.responsible_display_name, wo.responsible_username)}</dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">{t("planning.scheduleEmpty")}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => navigate(`/planning?woId=${wo.id}`)}
            >
              {t("planning.openInPlanning")}
            </Button>
          </div>

          {(isPlanningEditable || isReadyScheduleEditable) && (canAssign || canEmergencyAssign) && (
            <div className="space-y-3 border-t pt-3">
              <p className="text-xs text-muted-foreground">{t("planning.assignHint")}</p>
              <div className="field-row grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label>{t("planning.assignedTeamId")}</Label>
                  <Select
                    value={assignedTeamId || "__none"}
                    onValueChange={(value) => {
                      const next = value === "__none" ? "" : value;
                      setAssignedTeamId(next);
                      void applyTeamRoster(next, true);
                    }}
                    disabled={allFieldsDisabled || scheduleFrozen || emergencyBusy}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={t("planning.assignedTeamId")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">—</SelectItem>
                      {groupOptions.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>{t("planning.primaryResponsibleId")}</Label>
                  <Select
                    value={primaryResponsibleId || "__none"}
                    onValueChange={(value) => {
                      setPrimaryResponsibleId(value === "__none" ? "" : value);
                      setNoTeamLeadUser(false);
                    }}
                    disabled={allFieldsDisabled || scheduleFrozen || emergencyBusy}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={t("planning.primaryResponsibleId")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">—</SelectItem>
                      {responsibleOptions.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {!canReadTeams ? (
                <ListAccessNote list="teams" />
              ) : groupOptions.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("planning.noTeams")}</p>
              ) : null}
              {noTeamLeadUser ? (
                <p className="text-xs text-muted-foreground">{t("planning.noTeamLeadUser")}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {canAssign ? (
                  <Button
                    type="button"
                    onClick={() => void submitAssignment(null)}
                    disabled={
                      allFieldsDisabled ||
                      scheduleFrozen ||
                      !assignReady ||
                      !requireActor ||
                      emergencyBusy
                    }
                  >
                    {t("planning.assignAction")}
                  </Button>
                ) : null}
                {canEmergencyAssign ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setEmergencyOpen(true)}
                    disabled={
                      allFieldsDisabled ||
                      scheduleFrozen ||
                      !assignReady ||
                      !requireActor ||
                      emergencyBusy
                    }
                  >
                    {t("planning.emergencyReassign")}
                  </Button>
                ) : null}
              </div>
              {canEmergencyAssign ? (
                <p className="text-xs text-muted-foreground">
                  {t("planning.emergencyReassignHint")}
                </p>
              ) : null}
              {!requireActor && (
                <span className="text-sm text-muted-foreground">
                  {t("planning.sessionRequired")}
                </span>
              )}
            </div>
          )}

          <OverrideReasonDialog
            open={emergencyOpen}
            onOpenChange={setEmergencyOpen}
            title={t("planning.emergencyOverrideTitle")}
            description={t("planning.emergencyOverrideDescription")}
            onConfirm={(reason) => void submitAssignment(reason)}
          />
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">4. {t("planning.prerequisites")}</h3>
            {isPlanningEditable && (
              <Button
                size="sm"
                variant="outline"
                onClick={addTaskRow}
                disabled={tasksPartsDisabled}
              >
                {t("planning.addTask")}
              </Button>
            )}
          </div>

          <div className="space-y-2">
            {tasks.length === 0 && (
              <div className="text-sm text-muted-foreground">{t("planning.noTasks")}</div>
            )}
            {tasks.map((task) => (
              <div
                key={task.localId}
                className="grid gap-2 rounded-tile border p-3 md:grid-cols-[2fr_100px_120px_auto_auto]"
              >
                <Input
                  placeholder={t("planning.taskDescription")}
                  value={task.task_description}
                  onChange={(e) =>
                    updateTaskRow(task.localId, { task_description: e.target.value })
                  }
                  disabled={tasksPartsDisabled || task.persisted}
                />
                <DecimalField
                  decimals={0}
                  min={1}
                  value={task.sequence_order}
                  onValueChange={(sequence_order) =>
                    updateTaskRow(task.localId, { sequence_order })
                  }
                  disabled={tasksPartsDisabled || task.persisted}
                />
                <Input
                  type="number"
                  min="0"
                  value={task.estimated_minutes}
                  onChange={(e) =>
                    updateTaskRow(task.localId, { estimated_minutes: e.target.value })
                  }
                  disabled={tasksPartsDisabled || task.persisted}
                  placeholder={t("planning.minutes")}
                />
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={task.is_mandatory}
                    onChange={(e) =>
                      updateTaskRow(task.localId, { is_mandatory: e.target.checked })
                    }
                    disabled={tasksPartsDisabled || task.persisted}
                  />
                  {t("planning.mandatory")}
                </label>
                <div className="flex items-center gap-2">
                  {!task.persisted && isPlanningEditable && (
                    <Button
                      size="sm"
                      onClick={() => void saveTaskRow(task)}
                      disabled={tasksPartsDisabled}
                    >
                      {t("planning.saveTask")}
                    </Button>
                  )}
                  {isPlanningEditable && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => removeTaskRow(task.localId)}
                      disabled={tasksPartsDisabled}
                    >
                      {t("planning.removeTask")}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">5. {t("planning.partsPlan")}</h3>
            {isPlanningEditable && (
              <div className="flex gap-2">
                {/* The purchase is received or cancelled in the inventory module. */}
                {modules.includes(P.INV_VIEW) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setNonStockOpen(true)}
                    disabled={tasksPartsDisabled}
                  >
                    {t("nonStockPurchase.open")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={addPartRow}
                  disabled={tasksPartsDisabled}
                >
                  {t("planning.addRow")}
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-2">
            {!canReadArticles ? <ListAccessNote list="articles" /> : null}
            {parts.length === 0 && (
              <div className="text-sm text-muted-foreground">{t("planning.noPlannedParts")}</div>
            )}
            {parts.map((part) => {
              const cancelled = isCancelledPart(part);
              const savedPending = part.persisted && !cancelled;
              const shortage = materialReadiness?.shortages.find(
                (s) =>
                  s.article_id === part.article_id &&
                  s.preferred_location_id === part.stock_location_id &&
                  s.requested_qty === parseNumber(part.quantity_planned),
              );
              const editableSaved = isEditableSavedPart(part);
              const filteredArticles = articleOptions
                .filter((article) => {
                  const term = part.article_query.trim().toLowerCase();
                  if (!term) return true;
                  return `${article.article_code} ${article.article_name}`
                    .toLowerCase()
                    .includes(term);
                })
                .slice(0, 60);

              return (
                <div
                  key={part.localId}
                  data-testid={`wo-part-line-${part.localId}`}
                  data-status={part.consumption_status}
                  className={
                    cancelled
                      ? "field-row grid gap-2 rounded-tile border border-dashed bg-muted/40 p-3 text-muted-foreground md:grid-cols-[2fr_2fr_120px_140px_auto_auto]"
                      : "field-row grid gap-2 rounded-tile border p-3 md:grid-cols-[2fr_2fr_120px_140px_auto_auto]"
                  }
                >
                  <div className="space-y-1">
                    <Label>{t("planning.partReference")}</Label>
                    <div className="relative">
                      <Input
                        placeholder={t("planning.partReference")}
                        value={part.article_query}
                        onFocus={() => setActiveArticleField(part.localId)}
                        onBlur={() => {
                          setTimeout(() => {
                            setActiveArticleField((current) =>
                              current === part.localId ? null : current,
                            );
                          }, 100);
                        }}
                        onChange={(e) =>
                          updatePartRow(part.localId, {
                            article_query: e.target.value,
                            article_id: null,
                            article_ref: "",
                          })
                        }
                        disabled={tasksPartsDisabled || part.persisted}
                      />
                      {activeArticleField === part.localId &&
                        !tasksPartsDisabled &&
                        !part.persisted && (
                          <div className="absolute left-0 z-20 mt-1 max-h-56 w-max min-w-[max(100%,20rem)] max-w-[min(30rem,calc(100vw-6rem))] overflow-auto rounded-card border bg-popover p-1 shadow-md">
                            {filteredArticles.length === 0 ? (
                              <div className="px-2 py-1.5 text-sm text-muted-foreground">
                                {t("planning.parts.noMatch")}
                              </div>
                            ) : (
                              filteredArticles.map((article) => (
                                <button
                                  key={article.id}
                                  type="button"
                                  className="w-full rounded-control px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => {
                                    const articleLabel = `${article.article_code} - ${article.article_name}`;
                                    updatePartRow(part.localId, {
                                      article_id: article.id,
                                      article_ref: articleLabel,
                                      article_query: articleLabel,
                                      unit_symbol: article.unit_symbol || null,
                                    });
                                    setActiveArticleField(null);
                                  }}
                                >
                                  <span className="flex items-baseline justify-between gap-3">
                                    <span className="min-w-0 break-words">
                                      {article.article_code} - {article.article_name}
                                    </span>
                                    <span
                                      className={
                                        article.available_qty > 0
                                          ? "shrink-0 whitespace-nowrap text-xs text-muted-foreground"
                                          : "shrink-0 whitespace-nowrap text-xs text-tone-warning-fg"
                                      }
                                    >
                                      {t("planning.parts.available", {
                                        qty: article.available_qty,
                                        unit: article.unit_symbol ?? "",
                                      })}
                                    </span>
                                  </span>
                                </button>
                              ))
                            )}
                          </div>
                        )}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label>{t("planning.parts.stockLocation")}</Label>
                    <Select
                      value={
                        part.stock_location_id != null ? String(part.stock_location_id) : "__none"
                      }
                      onValueChange={(value) =>
                        updatePartRow(part.localId, {
                          stock_location_id: value === "__none" ? null : Number(value),
                        })
                      }
                      disabled={tasksPartsDisabled || part.persisted}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={t("planning.parts.locationPlaceholder")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none">--</SelectItem>
                        {locationOptions.map((location) => (
                          <SelectItem key={location.id} value={String(location.id)}>
                            {location.warehouse_code}/{location.code} - {location.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label>
                      {t("planning.parts.plannedQty")}
                      {part.unit_symbol ? ` (${part.unit_symbol})` : ""}
                    </Label>
                    <DecimalField
                      decimals={3}
                      min={0}
                      value={parseNumber(part.quantity_planned)}
                      onValueChange={(v) =>
                        updatePartRow(part.localId, {
                          quantity_planned: v == null ? "" : String(v),
                        })
                      }
                      disabled={tasksPartsDisabled || part.persisted}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>{t("planning.parts.unitCost")}</Label>
                    <DecimalField
                      fixed
                      min={0}
                      value={parseNumber(part.unit_cost)}
                      onValueChange={(v) =>
                        updatePartRow(part.localId, { unit_cost: v == null ? "" : String(v) })
                      }
                      disabled={tasksPartsDisabled || part.persisted}
                    />
                  </div>
                  <div className="field-action">
                    <span
                      className={
                        cancelled ? "text-sm font-medium line-through" : "text-sm font-medium"
                      }
                    >
                      {formatCurrency(
                        (parseNumber(part.quantity_planned) ?? 0) *
                          (parseNumber(part.unit_cost) ?? 0),
                      )}
                    </span>
                  </div>
                  <div className="field-action">
                    <div className="flex items-center gap-2">
                      {!part.persisted && isPlanningEditable && (
                        <Button
                          size="sm"
                          onClick={() => void savePartRow(part)}
                          disabled={tasksPartsDisabled}
                        >
                          {t("planning.savePart")}
                        </Button>
                      )}
                      {!part.persisted && isPlanningEditable && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => removePartRow(part.localId)}
                          disabled={tasksPartsDisabled}
                        >
                          {t("planning.removePart")}
                        </Button>
                      )}
                      {editableSaved && isPlanningEditable && canEdit && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setCancelError(null);
                            setPartToCancel(part);
                          }}
                          disabled={tasksPartsDisabled}
                        >
                          {t("planning.parts.cancelLine")}
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1 md:col-span-6">
                    {!part.persisted && part.article_id != null
                      ? (() => {
                          const chosen = articleOptions.find((a) => a.id === part.article_id);
                          if (!chosen) return null;
                          const asked = parseNumber(part.quantity_planned) ?? 0;
                          return asked > chosen.available_qty ? (
                            <p className="text-xs text-tone-warning-fg">
                              {t("planning.parts.shortage", {
                                available: chosen.available_qty,
                                unit: chosen.unit_symbol ?? "",
                              })}
                            </p>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              {t("planning.parts.willReserve")}
                            </p>
                          );
                        })()
                      : null}
                    {savedPending && part.reservation_id != null ? (
                      <p className="text-xs text-muted-foreground">{t("planning.stockReserved")}</p>
                    ) : null}
                    {savedPending && part.is_non_stock ? (
                      <NonStockPartStatus
                        received={part.non_stock_received_qty}
                        planned={parseNumber(part.quantity_planned) ?? 0}
                      />
                    ) : savedPending && part.reservation_id == null ? (
                      <p role="status" className="text-xs text-tone-warning-fg">
                        {shortage
                          ? t("planning.parts.savedShort", {
                              available: shortage.available_qty,
                              requested: shortage.requested_qty,
                              missing: shortage.shortage_qty,
                              unit: part.unit_symbol ?? "",
                            })
                          : part.savedUnreserved
                            ? t("planning.parts.savedLocationShort")
                            : t("planning.noStockReservation")}
                      </p>
                    ) : null}
                  </div>
                  <div className="space-y-1 md:col-span-6">
                    {cancelled ? (
                      <StatusChip
                        tone="neutral"
                        label={t("planning.parts.cancelledStatus")}
                        title={t("planning.parts.cancelledHint")}
                      />
                    ) : editableSaved && isPlanningEditable && canEdit ? (
                      <>
                        <PartNecessityChoice
                          value={part.is_required}
                          onChange={(required) => void changeSavedPartNecessity(part, required)}
                          disabled={tasksPartsDisabled}
                          partLabel={part.article_query || t("planning.partReference")}
                        />
                        {necessityError?.localId === part.localId ? (
                          <p role="alert" className="text-xs text-tone-danger-fg">
                            {necessityError.text}
                          </p>
                        ) : null}
                      </>
                    ) : part.persisted ? (
                      part.is_required === false ? (
                        <PartOptionalChip />
                      ) : null
                    ) : (
                      <PartNecessityChoice
                        value={part.is_required}
                        onChange={(required) =>
                          updatePartRow(part.localId, { is_required: required })
                        }
                        disabled={tasksPartsDisabled}
                        partLabel={part.article_query || t("planning.partReference")}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="text-right text-sm font-semibold">
            {t("planning.plannedTotalCost")}: {formatCurrency(plannedCost)}
          </div>
          <WoNonStockPurchaseDialog
            woId={wo.id}
            open={nonStockOpen}
            onOpenChange={setNonStockOpen}
            onCreated={(created) => {
              setParts((current) => [...current, toPartDraft(created.part)]);
            }}
          />
          <ConfirmDialog
            open={partToCancel !== null}
            onOpenChange={(open) => {
              if (!open) {
                setPartToCancel(null);
                setCancelError(null);
              }
            }}
            title={t("planning.parts.cancelTitle")}
            description={t("planning.parts.cancelDescription", {
              part: partToCancel?.article_query || t("planning.partReference"),
              qty: partToCancel?.quantity_planned ?? "",
              unit: partToCancel?.unit_symbol ?? "",
            })}
            confirmLabel={t("planning.parts.cancelConfirm")}
            destructive
            onConfirm={confirmCancelPart}
          >
            {cancelError ? (
              <p
                role="alert"
                className="rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg"
              >
                {cancelError}
              </p>
            ) : null}
          </ConfirmDialog>
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">6. {t("planning.toolsPlan")}</h3>
          {tools.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("planning.noPlannedTools")}</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {tools.map((tool) => (
                <li
                  key={tool.id}
                  className="flex items-center gap-2 border-b border-border/50 py-1.5"
                >
                  <span className="font-medium">{tool.tool_label}</span>
                  {tool.tool_code ? (
                    <span className="text-muted-foreground">({tool.tool_code})</span>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    {t("execution.badge.planned")}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {isPlanningEditable && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[160px] flex-1 space-y-1">
                <Label>{t("execution.tools.label")}</Label>
                <Input
                  value={newToolLabel}
                  onChange={(e) => setNewToolLabel(e.target.value)}
                  disabled={tasksPartsDisabled}
                  placeholder={t("execution.tools.labelPlaceholder")}
                />
              </div>
              <div className="w-[140px] space-y-1">
                <Label>{t("execution.tools.code")}</Label>
                <Input
                  value={newToolCode}
                  onChange={(e) => setNewToolCode(e.target.value)}
                  disabled={tasksPartsDisabled}
                  placeholder={t("execution.tools.codePlaceholder")}
                />
              </div>
              <Button
                size="sm"
                onClick={() => void savePlannedTool()}
                disabled={tasksPartsDisabled || busy}
              >
                {t("planning.addTool")}
              </Button>
            </div>
          )}
        </section>

        {materialReadiness ? (
          <section className="space-y-2 rounded-tile border p-3">
            <h3 className="text-sm font-semibold">{t("planning.materialReadiness.title")}</h3>
            <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
              <span>
                {t("planning.materialReadiness.ready")}:{" "}
                <span className="font-medium text-foreground">
                  {materialReadiness.is_fully_available
                    ? t("planning.materialReadiness.yes")
                    : t("planning.materialReadiness.no")}
                </span>
              </span>
              {materialReadiness.ready_pct != null ? (
                <span>
                  {t("planning.materialReadiness.readyPct")}:{" "}
                  <span className="font-medium tabular-nums text-foreground">
                    {Math.round(materialReadiness.ready_pct)}%
                  </span>
                </span>
              ) : null}
              {materialReadiness.reserved_pct != null ? (
                <span>
                  {t("planning.materialReadiness.reservedPct")}:{" "}
                  <span className="font-medium tabular-nums text-foreground">
                    {Math.round(materialReadiness.reserved_pct)}%
                  </span>
                </span>
              ) : null}
              {materialReadiness.expected_arrival ? (
                <span>
                  {t("planning.materialReadiness.expectedArrival")}:{" "}
                  <span className="font-medium text-foreground">
                    {materialReadiness.expected_arrival}
                  </span>
                </span>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* Parts shortage -> purchase requisition (shared with the work order sheet) */}
        <WoShortageSection woId={wo.id} readiness={materialReadiness} />

        {statusCode === "planning" && readinessReport && (
          <section className="space-y-2 rounded-tile border p-3">
            <h3 className="text-sm font-semibold">{t("planning.readinessChecklist")}</h3>
            <ul className="space-y-1 text-sm">
              {readinessReport.checks.map((check) => (
                <li key={check.code} className="flex items-start gap-2">
                  <span
                    className={
                      check.outcome === "pass"
                        ? "text-tone-success-fg"
                        : check.outcome === "na"
                          ? "text-muted-foreground"
                          : check.blocking
                            ? "text-tone-warning-fg"
                            : "text-muted-foreground"
                    }
                  >
                    {check.outcome === "pass" ? "✓" : check.outcome === "na" ? "—" : "✗"}
                  </span>
                  <span>
                    {check.message?.trim() ||
                      t(`planning.readinessRule.${check.code}`, { defaultValue: check.code })}
                    {!check.blocking && check.outcome === "fail" ? (
                      <span className="text-muted-foreground">
                        {" "}
                        ({t("planning.readinessRecommended")})
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {readinessBlocking.length > 0 && statusCode === "planning" && (
          <div className="w-full rounded-tile border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg">
            <p className="mb-1 font-medium">{t("planning.readinessBlocking")}</p>
            <ul className="list-disc list-inside space-y-0.5">
              {readinessBlocking.map((msg, i) => (
                <li key={i}>{msg}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  },
);
