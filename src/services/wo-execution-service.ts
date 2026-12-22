import { appErrorLines } from "@/lib/app-error";
import { invoke } from "@/lib/ipc-invoke";
import { announceStockChange } from "@/lib/stock-events";
import { notifyWoCostChanged } from "@/lib/wo-cost-events";
import type {
  AddWoToolInput,
  CancelWoPartToIssueInput,
  CreateWoNonStockPurchaseInput,
  DowntimeType,
  IssueWoPartToIssueInput,
  NonStockArticle,
  TaskResultCode,
  WoDelaySegment,
  WoDowntimeSegment,
  WoExecPart,
  WoExecTask,
  WoExecutionEvent,
  WoIntervener,
  WoJoinInput,
  WoMechCompleteInput,
  WoNonStockPurchase,
  WoPartToIssue,
  WoPlanAdherence,
  WoTool,
  WorkOrder,
} from "@shared/ipc-types";

// Re-export canonical types for backward compatibility
export type {
  TaskResultCode,
  DowntimeType,
  WoIntervener,
  WoDelaySegment,
  WoDowntimeSegment,
  WoPlanAdherence,
  WoExecutionEvent,
  WoTool,
};

export interface AddLaborInput {
  wo_id: number;
  intervener_id: number;
  skill_id?: number | null;
  started_at?: string | null;
  ended_at?: string | null;
  hours_worked?: number | null;
  hourly_rate?: number | null;
  notes?: string | null;
}

export interface AddPartInput {
  wo_id: number;
  article_id?: number | null;
  article_ref?: string | null;
  quantity_planned: number;
  unit_cost?: number | null;
  stock_location_id?: number | null;
  auto_reserve?: boolean | null;
  notes?: string | null;
  /** Required for the job or optional: always stated, the backend has no default. */
  is_required: boolean;
}

export interface AddTaskInput {
  wo_id: number;
  task_description: string;
  sequence_order: number;
  is_mandatory: boolean;
  estimated_minutes?: number | null;
}

interface IpcErrorLike {
  code?: string;
  message?: string;
}

export class WoBlockingError extends Error {
  blockingErrors: string[];

  constructor(message: string, blockingErrors: string[]) {
    super(message);
    this.name = "WoBlockingError";
    this.blockingErrors = blockingErrors;
  }
}

/** The reasons of a refused completion, one translated line each (read from the error's `details`). */
function toBlockingErrors(error: unknown): string[] {
  return appErrorLines(error);
}

function maybeWrapBlockingError(error: unknown): never {
  const ipc = error as IpcErrorLike;
  if (ipc?.code === "VALIDATION_FAILED") {
    const blockingErrors = toBlockingErrors(error);
    throw new WoBlockingError("Mechanical completion blocked.", blockingErrors);
  }
  throw error;
}

export async function completeMechanically(input: WoMechCompleteInput): Promise<WorkOrder> {
  try {
    const wo = await invoke<WorkOrder>("complete_wo_mechanically", { input });
    notifyWoCostChanged(input.wo_id);
    return wo;
  } catch (error) {
    maybeWrapBlockingError(error);
  }
}

export async function addLabor(input: AddLaborInput): Promise<WoIntervener> {
  return announceCost(await invoke<WoIntervener>("add_labor", { input }));
}

/**
 * "Rejoindre": starts one's own labour now on a work order in progress or on hold (ot.edit at its
 * site); the assignee is told. The joiner does not become an execution actor.
 */
export async function joinWo(input: WoJoinInput): Promise<WoIntervener> {
  return announceCost(await invoke<WoIntervener>("join_wo", { input }));
}

/** Labour for a person of the register, login or not (contractor technicians included). */
export interface AddPersonnelLaborInput {
  wo_id: number;
  personnel_id: number;
  is_overtime?: boolean;
  skill_id?: number | null;
  started_at?: string | null;
  ended_at?: string | null;
  hours_worked?: number | null;
  hourly_rate?: number | null;
  notes?: string | null;
}

/** Refused with the qualification reason when the person lacks what the OT requires. */
export async function addPersonnelLabor(input: AddPersonnelLaborInput): Promise<WoIntervener> {
  return announceCost(await invoke<WoIntervener>("add_personnel_labor", { input }));
}

/** Everyone who can be booked for labour: active personnel, with or without a login. */
export interface WoLaborPerson {
  personnel_id: number;
  user_id: number | null;
  employee_code: string;
  full_name: string;
  position_name: string | null;
  employment_type: string;
  company_name: string | null;
  availability_status: string;
  /** The signed-in user's own personnel card. */
  is_self: boolean;
  team_id: number | null;
  team_name: string | null;
}

export async function listWoLaborPeople(): Promise<WoLaborPerson[]> {
  return invoke<WoLaborPerson[]>("list_wo_labor_people");
}

/** Hourly rates a labour entry for this person and day will be priced at. */
export interface WoLaborRatePreview {
  normal_rate: number | null;
  overtime_rate: number | null;
}

export async function previewWoLaborRate(
  personnelId: number,
  day: string,
): Promise<WoLaborRatePreview> {
  return invoke<WoLaborRatePreview>("preview_wo_labor_rate", { personnelId, day });
}

export async function closeLabor(
  intervenerId: number,
  endedAt: string,
  actorId: number,
): Promise<WoIntervener> {
  return announceCost(
    await invoke<WoIntervener>("close_labor", { intervenerId, endedAt, actorId }),
  );
}

export async function listLabor(woId: number): Promise<WoIntervener[]> {
  return invoke<WoIntervener[]>("list_labor", { woId });
}

/** Active personnel with a login — the people a labour entry can be booked to. */
export interface WoLaborCandidate {
  user_id: number;
  personnel_id: number;
  employee_code: string;
  full_name: string;
  position_name: string | null;
  availability_status: string;
}

export async function listWoLaborCandidates(): Promise<WoLaborCandidate[]> {
  return invoke<WoLaborCandidate[]>("list_wo_labor_candidates");
}

export async function addPart(input: AddPartInput): Promise<WoExecPart> {
  return announceCost(await invoke<WoExecPart>("add_part", { input }));
}

/** Hors-stock articles to reuse before creating one (L3-04). */
export async function searchNonStockArticles(query: string | null): Promise<NonStockArticle[]> {
  return invoke<NonStockArticle[]>("search_non_stock_articles", { query });
}

/**
 * Ask for a hors-stock part on the work order: the article (reused or created "à revoir"), the
 * work-order line and the purchase request, in one step (L3-04).
 */
export async function createWoNonStockPurchase(
  input: CreateWoNonStockPurchaseInput,
): Promise<WoNonStockPurchase> {
  const created = await invoke<WoNonStockPurchase>("create_wo_non_stock_purchase", { input });
  announceCost(created.part);
  return created;
}

/** "Remis à <personne>" on a received hors-stock line (L3-04); `null` clears it. */
export async function setWoPartHandedTo(
  woPartId: number,
  personnelId: number | null,
): Promise<WoExecPart> {
  return invoke<WoExecPart>("set_wo_part_handed_to", { woPartId, personnelId });
}

export async function recordPartUsage(
  woPartId: number,
  quantityUsed: number,
  unitCost?: number | null,
): Promise<WoExecPart> {
  return announceCost(
    await invoke<WoExecPart>("record_part_usage", {
      woPartId,
      quantityUsed,
      unitCost: unitCost ?? null,
    }),
  );
}

/** Parts "à sortir": used by someone without the stock right, waiting for the storekeeper. */
export async function listWoPartsToIssue(): Promise<WoPartToIssue[]> {
  return invoke<WoPartToIssue[]>("list_wo_parts_to_issue");
}

/** The storekeeper issues a part "à sortir" (stock leaves the store, audited). */
export async function issueWoPartToIssue(input: IssueWoPartToIssueInput): Promise<WoExecPart> {
  return announceCost(
    await announceStockChange(invoke<WoExecPart>("issue_wo_part_to_issue", { input })),
  );
}

/** A quantity "à sortir" withdrawn with a reason (no stock moves, audited). */
export async function cancelWoPartToIssue(input: CancelWoPartToIssueInput): Promise<WoExecPart> {
  return announceCost(await invoke<WoExecPart>("cancel_wo_part_to_issue", { input }));
}

export async function confirmNoParts(woId: number): Promise<void> {
  return invoke<void>("confirm_no_parts", { woId });
}

export async function unconfirmNoParts(woId: number): Promise<void> {
  return invoke<void>("unconfirm_no_parts", { woId });
}

export async function listParts(woId: number): Promise<WoExecPart[]> {
  return invoke<WoExecPart[]>("list_wo_parts", { woId });
}

export async function addTask(input: AddTaskInput): Promise<WoExecTask> {
  return invoke<WoExecTask>("add_task", { input });
}

/** What a NOK result found: a finding note and/or the follow-up work order (D3). */
export interface TaskEvidence {
  findingNote?: string | null;
  followUpWorkOrderId?: number | null;
}

export async function completeTask(
  taskId: number,
  actorId: number,
  resultCode: TaskResultCode,
  notes?: string | null,
  evidence?: TaskEvidence,
): Promise<WoExecTask> {
  return invoke<WoExecTask>("complete_task", {
    taskId,
    actorId,
    resultCode,
    notes: notes ?? null,
    findingNote: evidence?.findingNote ?? null,
    followUpWorkOrderId: evidence?.followUpWorkOrderId ?? null,
  });
}

/** "Rouvrir la tâche": only while the WO is executed; the comment is kept with the previous result. */
export async function reopenTask(taskId: number, comment: string): Promise<WoExecTask> {
  return invoke<WoExecTask>("reopen_task", { taskId, comment });
}

export async function listTasks(woId: number): Promise<WoExecTask[]> {
  return invoke<WoExecTask[]>("list_tasks", { woId });
}

export async function openDowntime(
  woId: number,
  downtimeType: DowntimeType,
  actorId: number,
  comment?: string | null,
  classificationCode?: string | null,
): Promise<WoDowntimeSegment> {
  return invoke<WoDowntimeSegment>("open_downtime", {
    woId,
    downtimeType,
    actorId,
    comment: comment ?? null,
    classificationCode: classificationCode ?? null,
  });
}

export async function closeDowntime(
  segmentId: number,
  endedAt?: string | null,
): Promise<WoDowntimeSegment> {
  return invoke<WoDowntimeSegment>("close_downtime", { segmentId, endedAt: endedAt ?? null });
}

export async function listDelaySegments(woId: number): Promise<WoDelaySegment[]> {
  return invoke<WoDelaySegment[]>("list_delay_segments", { woId });
}

export async function listDowntimeSegments(woId: number): Promise<WoDowntimeSegment[]> {
  return invoke<WoDowntimeSegment[]>("list_downtime_segments", { woId });
}

// ── Plan vs Actual ───────────────────────────────────────────────────────────

export interface MarkPartNotUsedInput {
  wo_part_id: number;
  not_used_reason_id: number;
  not_used_comment?: string | null;
  actor_id?: number | null;
}

export async function markPartNotUsed(input: MarkPartNotUsedInput): Promise<WoExecPart> {
  return announceCost(await invoke<WoExecPart>("mark_part_not_used", { input }));
}

/**
 * Cancel a saved planned part line while the work order is prepared: the line is kept with the
 * status "cancelled" (never deleted), its reservation is released and the change is audited.
 */
export async function cancelPlannedPart(woPartId: number): Promise<WoExecPart> {
  return announceCost(
    await invoke<WoExecPart>("cancel_planned_part", { input: { wo_part_id: woPartId } }),
  );
}

/** Switch a saved planned part line between required and optional (audited). */
export async function setPlannedPartRequired(
  woPartId: number,
  isRequired: boolean,
): Promise<WoExecPart> {
  return invoke<WoExecPart>("set_planned_part_required", {
    input: { wo_part_id: woPartId, is_required: isRequired },
  });
}

export async function getPlanAdherence(woId: number): Promise<WoPlanAdherence> {
  return invoke<WoPlanAdherence>("get_wo_plan_adherence", { woId });
}

export async function listExecutionEvents(woId: number): Promise<WoExecutionEvent[]> {
  return invoke<WoExecutionEvent[]>("list_wo_execution_events", { woId });
}

// ── Tools ────────────────────────────────────────────────────────────────────

export async function listWoTools(woId: number): Promise<WoTool[]> {
  return invoke<WoTool[]>("list_wo_tools", { woId });
}

export async function addWoTool(input: AddWoToolInput): Promise<WoTool> {
  return invoke<WoTool>("add_wo_tool", { input });
}

export async function markWoToolUsed(toolId: number): Promise<WoTool> {
  return invoke<WoTool>("mark_wo_tool_used", { toolId });
}

export async function markWoToolNotUsed(toolId: number): Promise<WoTool> {
  return invoke<WoTool>("mark_wo_tool_not_used", { toolId });
}

/** Tells the cost panel that the work order's labour or parts changed (see `wo-cost-events`). */
function announceCost<T extends { work_order_id: number }>(row: T): T {
  notifyWoCostChanged(row.work_order_id);
  return row;
}
