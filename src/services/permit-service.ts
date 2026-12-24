// ADR-003: all invoke() calls for work permits (PRD §6.23) live here.

import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";
import type {
  PermitForcedRemovalInput,
  PermitHandoverLogInput,
  PermitHandoverReceiverPage,
  PermitHandoverRoleOption,
  PermitIsolationActionInput,
  PermitIsolationCancelInput,
  PermitIsolationUpsertInput,
  PermitSuspendInput,
  PermitTypeUpsertInput,
  PermitWorkerInformedInput,
  WorkPermitCreateInput,
  WorkPermitHiddenCounts,
  WorkPermitListFilter,
  WorkPermitStatusInput,
  WorkPermitUpdateInput,
} from "@shared/ipc-types";

const PermitTypeSchema = z.object({
  id: z.number(),
  entity_sync_id: z.string(),
  code: z.string(),
  name: z.string(),
  /** Arabic name for the phone (`permit_types.name_ar`); null when it has none. */
  name_ar: z.string().nullable().optional(),
  description: z.string(),
  requires_hse_approval: z.boolean(),
  requires_operations_approval: z.boolean(),
  requires_atmospheric_test: z.boolean(),
  max_duration_hours: z.number().nullable(),
  mandatory_ppe_ids_json: z.string(),
  mandatory_control_rules_json: z.string(),
  requires_energy_isolation: z.boolean(),
  /** Three-person lock-removal chain: the isolation's verifier may not confirm the removal. */
  requires_three_person_removal: z.boolean(),
  row_version: z.number(),
});

export const WorkPermitSchema = z.object({
  id: z.number(),
  entity_sync_id: z.string(),
  code: z.string(),
  linked_work_order_id: z.number().nullable(),
  permit_type_id: z.number(),
  asset_id: z.number(),
  entity_id: z.number(),
  status: z.string(),
  requested_at: z.string().nullable(),
  issued_at: z.string().nullable(),
  activated_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  closed_at: z.string().nullable(),
  handed_back_at: z.string().nullable(),
  row_version: z.number(),
  permit_type_code: z.string().nullable(),
  permit_type_name: z.string().nullable(),
  asset_code: z.string().nullable(),
  asset_label: z.string().nullable(),
  linked_work_order_code: z.string().nullable(),
  permit_type_requires_energy_isolation: z.boolean(),
  /** The permit's type asks for a third person to confirm lock removal. */
  permit_type_requires_three_person_removal: z.boolean(),
  /**
   * Four-eyes: who wrote, submitted and approved the permit (null: not recorded, e.g. before the
   * app recorded it — nobody is invented). The submission is cleared when the permit returns to
   * draft.
   */
  created_by_id: z.number().nullable(),
  created_by_name: z.string().nullable(),
  submitted_by_id: z.number().nullable(),
  submitted_by_name: z.string().nullable(),
  submitted_at: z.string().nullable(),
  approved_by_id: z.number().nullable(),
  approved_by_name: z.string().nullable(),
  approved_at: z.string().nullable(),
  /** Approved without a verified second person, on a site that opted out of four-eyes. */
  self_approved: z.boolean(),
  /** Why, by whom and when the permit was cancelled (null: cancelled before it was recorded). */
  cancel_reason: z.string().nullable(),
  cancelled_by_id: z.number().nullable(),
  cancelled_by_name: z.string().nullable(),
  cancelled_at: z.string().nullable(),
});

const PermitSuspensionSchema = z.object({
  id: z.number(),
  entity_sync_id: z.string(),
  permit_id: z.number(),
  reason: z.string(),
  suspended_by_id: z.number(),
  suspended_at: z.string(),
  reinstated_by_id: z.number().nullable(),
  reinstated_at: z.string().nullable(),
  reactivation_conditions: z.string(),
  row_version: z.number(),
  suspended_by_name: z.string().nullable(),
  reinstated_by_name: z.string().nullable(),
});

const PermitHandoverLogSchema = z.object({
  id: z.number(),
  entity_sync_id: z.string(),
  permit_id: z.number(),
  handed_from_role: z.string(),
  handed_to_role: z.string(),
  /** Labels of the roles in the plant's list (any published version, deactivated roles included);
   * null when the stored code is in no version of the list. */
  handed_from_label: z.string().nullable(),
  handed_to_label: z.string().nullable(),
  confirmation_note: z.string(),
  signed_at: z.string(),
  /** Who recorded it (null on hand-overs recorded before the signer was kept). */
  signed_by_id: z.number().nullable(),
  signed_by_name: z.string().nullable(),
  received_by_id: z.number().nullable(),
  received_by_name: z.string().nullable(),
  row_version: z.number(),
});

const PermitHandoverRoleOptionSchema = z.object({
  code: z.string(),
  label: z.string(),
  review_required: z.boolean(),
});

export const PermitHandoverReceiverPageSchema = z.object({
  items: z.array(z.object({ id: z.number(), display_name: z.string() })),
  total: z.number(),
  empty_reason: z.string().nullable(),
});

const PermitIsolationSchema = z.object({
  id: z.number(),
  entity_sync_id: z.string(),
  permit_id: z.number(),
  isolation_point: z.string(),
  /** Text typed before the lists existed (history, "original entry"); empty otherwise. */
  energy_type: z.string(),
  isolation_method: z.string(),
  energy_type_id: z.number().nullable(),
  energy_type_code: z.string().nullable(),
  energy_type_label: z.string().nullable(),
  isolation_method_id: z.number().nullable(),
  isolation_method_label: z.string().nullable(),
  /** A typed text could not be mapped onto the lists: someone must choose. */
  mapping_review_required: z.boolean(),
  lock_number: z.string().nullable(),
  applied_by_id: z.number().nullable(),
  verified_by_id: z.number().nullable(),
  applied_at: z.string().nullable(),
  verified_at: z.string().nullable(),
  /** The zero-energy test recorded by the verifier; null when verified before it was recorded. */
  zero_energy_note: z.string().nullable(),
  removal_verified_at: z.string().nullable(),
  removal_verified_by_id: z.number().nullable(),
  row_version: z.number(),
  applied_by_name: z.string().nullable(),
  verified_by_name: z.string().nullable(),
  removal_verified_by_name: z.string().nullable(),
  /** A planned line cancelled (never applied): kept as history, never a lock to fit. */
  cancelled_at: z.string().nullable(),
  cancelled_by_id: z.number().nullable(),
  cancelled_by_name: z.string().nullable(),
  /**
   * Who took the lock off and when: its applier ("J'ai retiré mon cadenas"), or the person named by
   * a forced removal. Its removal is verified only after, by someone else.
   */
  removed_by_id: z.number().nullable(),
  removed_by_name: z.string().nullable(),
  removed_at: z.string().nullable(),
  /** The applier was absent: taken off on the authority of a ptw.close holder (step-up). */
  forced_removal: z.boolean(),
  forced_authorized_by_id: z.number().nullable(),
  forced_authorized_by_name: z.string().nullable(),
  forced_reason: z.string().nullable(),
  forced_worker_absent: z.boolean(),
  forced_contact_attempts: z.array(
    z.object({ at: z.string(), method: z.string(), result: z.string() }),
  ),
  /** The worker was told: by their own acknowledgement in the app, or by a ptw.close holder. */
  informed_by_id: z.number().nullable(),
  informed_by_name: z.string().nullable(),
  informed_at: z.string().nullable(),
  informed_method: z.string().nullable(),
  informed_in_app: z.boolean(),
  /** Another device recorded this lock as taken off, not settled here: to check on site. */
  removal_unsettled: z.boolean(),
});

/** A forced removal whose worker was not told yet (review list, blocking screen at sign-in). */
const ForcedRemovalItemSchema = z.object({
  isolation: PermitIsolationSchema,
  permit_id: z.number(),
  permit_code: z.string(),
  permit_status: z.string(),
  equipment_label: z.string().nullable(),
});

const LotoCardViewSchema = z.object({
  permit_code: z.string(),
  equipment_label: z.string(),
  energy_type: z.string(),
  isolation_id: z.number(),
  isolation_point: z.string(),
  lock_number: z.string().nullable(),
  verifier_signature: z.string().nullable(),
  /** The zero-energy test recorded at verification (null when not recorded). */
  zero_energy_note: z.string().nullable(),
  expires_at: z.string().nullable(),
  /** Taken off by a forced removal (applier absent): printed "Retrait forcé". */
  forced_removal: z.boolean(),
  forced_authorized_by: z.string().nullable(),
  forced_removed_at: z.string().nullable(),
  forced_reason: z.string().nullable(),
  /** Another device recorded this lock as taken off, not settled here: printed on the card. */
  removal_unsettled: z.boolean(),
});

const LotoCardPrintJobSchema = z.object({
  id: z.number(),
  permit_id: z.number(),
  isolation_id: z.number(),
  printed_at: z.string(),
  printed_by_id: z.number(),
  entity_sync_id: z.string(),
  row_version: z.number(),
});

const PermitComplianceKpi30dSchema = z.object({
  activated_count: z.number(),
  handed_back_on_time_count: z.number(),
  rate: z.number().nullable(),
});

const IsolationOptionSchema = z.object({
  id: z.number(),
  code: z.string(),
  label: z.string(),
  label_en: z.string().nullable(),
  review_required: z.boolean(),
});

export const IsolationOptionsSchema = z.object({
  energy_types: z.array(IsolationOptionSchema),
  isolation_methods: z.array(IsolationOptionSchema),
});

/** A permit list limited to the user's sites, with the counts of what it leaves out. */
const WorkPermitListPageSchema = z.object({
  items: z.array(WorkPermitSchema),
  hidden_outside_scope: z.number(),
  hidden_without_site: z.number(),
});

export type PermitTypeRecord = z.infer<typeof PermitTypeSchema>;
export type WorkPermitListPage = WorkPermitHiddenCounts & { items: WorkPermitRecord[] };
export type IsolationOption = z.infer<typeof IsolationOptionSchema>;
export type IsolationOptions = z.infer<typeof IsolationOptionsSchema>;
export type WorkPermitRecord = z.infer<typeof WorkPermitSchema>;
export type PermitSuspensionRecord = z.infer<typeof PermitSuspensionSchema>;
export type PermitHandoverLogRecord = z.infer<typeof PermitHandoverLogSchema>;
export type PermitIsolationRecord = z.infer<typeof PermitIsolationSchema>;
export type LotoCardViewRecord = z.infer<typeof LotoCardViewSchema>;
export type ForcedRemovalItem = z.infer<typeof ForcedRemovalItemSchema>;
export type LotoCardPrintJobRecord = z.infer<typeof LotoCardPrintJobSchema>;
export type PermitComplianceKpi30dRecord = z.infer<typeof PermitComplianceKpi30dSchema>;

/** What is being prepared, for {@link previewPermitRequirement}. */
export interface PermitPreviewInput {
  /** The draft being edited: its own equipment and type stand for those not given. */
  wo_id?: number | null;
  /** The equipment of the order; its own class and criticality are read. */
  equipment_id?: number | null;
  work_type_code?: string | null;
  /** A dépannage without a chosen type: the plant's type for immediate corrective work. */
  breakdown?: boolean;
  /** Chosen in the equipment form, when there is no `equipment_id`. */
  class_code?: string | null;
  criticality_code?: string | null;
}

/** Without a rule and a type: the requirement of a request flagged "sécurité". */
const PermitPreviewItemSchema = z.object({
  rule_code: z.string().nullable(),
  rule_label: z.string().nullable(),
  permit_type_code: z.string().nullable(),
  permit_type_name: z.string().nullable(),
});
export type PermitPreviewItem = z.infer<typeof PermitPreviewItemSchema>;

/** The permits that would be required once saved, told before anything is saved (read only). */
export async function previewPermitRequirement(
  input: PermitPreviewInput,
): Promise<PermitPreviewItem[]> {
  const raw = await invoke<unknown>(
    "preview_permit_requirement",
    { input },
    { notifyOnError: false },
  );
  return z.array(PermitPreviewItemSchema).parse(raw);
}

export async function listPermitTypes(): Promise<PermitTypeRecord[]> {
  const raw = await invoke<unknown>("list_permit_types");
  return z.array(PermitTypeSchema).parse(raw);
}

/** Permits of the user's sites (ptw.view), with how many are left out and why. */
export async function listWorkPermits(filter: WorkPermitListFilter): Promise<WorkPermitListPage> {
  const raw = await invoke<unknown>("list_work_permits", { filter });
  return WorkPermitListPageSchema.parse(raw);
}

export async function listPermitSuspensions(permitId: number): Promise<PermitSuspensionRecord[]> {
  const raw = await invoke<unknown>("list_permit_suspensions", { permitId });
  return z.array(PermitSuspensionSchema).parse(raw);
}

export async function listPermitHandoverLogs(permitId: number): Promise<PermitHandoverLogRecord[]> {
  const raw = await invoke<unknown>("list_permit_handover_logs", { permitId });
  return z.array(PermitHandoverLogSchema).parse(raw);
}

export async function listPermitIsolations(permitId: number): Promise<PermitIsolationRecord[]> {
  const raw = await invoke<unknown>("list_permit_isolations", { permitId });
  return z.array(PermitIsolationSchema).parse(raw);
}

/** Choices of the isolation form: energy types (SYSTEM list) and the plant's isolation methods. */
export async function listPermitIsolationOptions(): Promise<IsolationOptions> {
  const raw = await invoke<unknown>("list_permit_isolation_options");
  return IsolationOptionsSchema.parse(raw);
}

export async function getLotoCardView(
  permitId: number,
  isolationId: number,
): Promise<LotoCardViewRecord> {
  const raw = await invoke<unknown>("get_loto_card_view", { permitId, isolationId });
  return LotoCardViewSchema.parse(raw);
}

export async function recordLotoCardPrint(input: {
  permit_id: number;
  isolation_id: number;
}): Promise<LotoCardPrintJobRecord> {
  const raw = await invoke<unknown>("record_loto_card_print", { input });
  return LotoCardPrintJobSchema.parse(raw);
}

/** Open, not expired permits of the user's sites, with how many are left out and why. */
export async function listOpenPermitsReport(): Promise<WorkPermitListPage> {
  const raw = await invoke<unknown>("list_open_permits_report");
  return WorkPermitListPageSchema.parse(raw);
}

/** Open permits past their expiry (isolations possibly still in place), the user's sites only. */
export async function listOverduePermitsReport(): Promise<WorkPermitListPage> {
  const raw = await invoke<unknown>("list_overdue_permits_report");
  return WorkPermitListPageSchema.parse(raw);
}

export async function permitComplianceKpi30d(): Promise<PermitComplianceKpi30dRecord> {
  const raw = await invoke<unknown>("permit_compliance_kpi_30d");
  return PermitComplianceKpi30dSchema.parse(raw);
}

// ── Writes ────────────────────────────────────────────────────────────────

export async function getWorkPermit(id: number): Promise<WorkPermitRecord> {
  const raw = await invoke<unknown>("get_work_permit", { id });
  return WorkPermitSchema.parse(raw);
}

export const TERMINAL_PERMIT_STATUSES: ReadonlySet<string> = new Set([
  "closed",
  "handed_back",
  "cancelled",
  "expired",
]);

/**
 * The permits linked to a work order: first the one the WO gate evaluates (active, then one that
 * stops the work, then the newest open), ended ones last. "Newest" is by request time, then id: a
 * permit received from another PC gets its local id on arrival.
 */
export async function listPermitsForWorkOrder(workOrderId: number): Promise<WorkPermitRecord[]> {
  const { items: rows } = await listWorkPermits({ linked_work_order_id: workOrderId, limit: 50 });
  const rank = (p: WorkPermitRecord): number =>
    p.status === "active"
      ? 0
      : p.status === "suspended" || p.status === "revalidation_required"
        ? 1 // a permit that stops the work must not hide behind a newer draft
        : TERMINAL_PERMIT_STATUSES.has(p.status)
          ? 3
          : 2;
  return [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.requested_at ?? "").localeCompare(a.requested_at ?? "") ||
      b.id - a.id,
  );
}

export async function upsertPermitType(input: PermitTypeUpsertInput): Promise<PermitTypeRecord> {
  const raw = await invoke<unknown>("upsert_permit_type", { input });
  return PermitTypeSchema.parse(raw);
}

export async function createWorkPermit(input: WorkPermitCreateInput): Promise<WorkPermitRecord> {
  const raw = await invoke<unknown>("create_work_permit", { input });
  return WorkPermitSchema.parse(raw);
}

/** Edits a permit; refusals of an equipment or work-order change are coded (see `WorkPermitUpdateInput`). */
export async function updateWorkPermit(input: WorkPermitUpdateInput): Promise<WorkPermitRecord> {
  const raw = await invoke<unknown>("update_work_permit", { input });
  return WorkPermitSchema.parse(raw);
}

export async function setWorkPermitStatus(input: WorkPermitStatusInput): Promise<WorkPermitRecord> {
  const raw = await invoke<unknown>("set_work_permit_status", { input });
  return WorkPermitSchema.parse(raw);
}

/**
 * Resolves when the session user may approve the permit now (four-eyes); rejects with the
 * server's refusal otherwise. Nothing is written: the approval is checked again when made.
 */
export async function checkWorkPermitApproval(permitId: number): Promise<void> {
  // The screen shows the refusal next to the step: no toast for a check the user did not ask for.
  await invoke<unknown>("check_work_permit_approval", { permitId }, { notifyOnError: false });
}

export async function suspendWorkPermit(
  input: PermitSuspendInput,
): Promise<{ permit: WorkPermitRecord; suspension: PermitSuspensionRecord }> {
  const raw = await invoke<unknown>("suspend_work_permit", { input });
  const [permit, suspension] = z.tuple([WorkPermitSchema, PermitSuspensionSchema]).parse(raw);
  return { permit, suspension };
}

/**
 * Who may receive the hand-over of a permit: active accounts holding the permit close right at the
 * permit's site, by name, never the signed-in person (ptw.close at that site). One page with the
 * total of matches, so a cut list is never shown as complete.
 */
export async function listPermitHandoverReceivers(
  permitId: number,
  search: string | null,
  limit?: number,
  offset?: number,
): Promise<PermitHandoverReceiverPage> {
  const raw = await invoke<unknown>("list_permit_handover_receivers", {
    permitId,
    search: search && search.trim() ? search.trim() : null,
    limit: limit ?? null,
    offset: offset ?? null,
  });
  return PermitHandoverReceiverPageSchema.parse(raw);
}

/** The plant's hand-over roles (Données de référence › PERMIT.HANDOVER_ROLES). */
export async function listPermitHandoverRoles(): Promise<PermitHandoverRoleOption[]> {
  const raw = await invoke<unknown>("list_permit_handover_roles");
  return z.array(PermitHandoverRoleOptionSchema).parse(raw);
}

export async function appendPermitHandoverLog(
  input: PermitHandoverLogInput,
): Promise<PermitHandoverLogRecord> {
  const raw = await invoke<unknown>("append_permit_handover_log", { input });
  return PermitHandoverLogSchema.parse(raw);
}

export async function upsertPermitIsolation(
  input: PermitIsolationUpsertInput,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("upsert_permit_isolation", { input });
  return PermitIsolationSchema.parse(raw);
}

export async function applyPermitIsolation(
  input: PermitIsolationActionInput,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("apply_permit_isolation", { input });
  return PermitIsolationSchema.parse(raw);
}

export async function verifyPermitIsolation(
  input: PermitIsolationActionInput,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("verify_permit_isolation", { input });
  return PermitIsolationSchema.parse(raw);
}

/**
 * Cancels a planned isolation line never applied (permit draft or waiting for review; ptw.issue at
 * the permit's site). The line is kept as cancelled; a permit waiting for review goes back to
 * draft, so the permit is returned with the line.
 */
export async function cancelPermitIsolation(
  input: PermitIsolationCancelInput,
): Promise<{ permit: WorkPermitRecord; isolation: PermitIsolationRecord }> {
  const raw = await invoke<unknown>("cancel_permit_isolation", { input });
  const [permit, isolation] = z.tuple([WorkPermitSchema, PermitIsolationSchema]).parse(raw);
  return { permit, isolation };
}

/** "J'ai retiré mon cadenas": the lock's applier records that they took it off (ptw.issue). */
export async function recordPermitIsolationRemoved(
  input: PermitIsolationActionInput,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("record_permit_isolation_removed", { input });
  return PermitIsolationSchema.parse(raw);
}

/** Forced removal (applier absent): ptw.close at the permit's site and a step-up. */
export async function forcePermitIsolationRemoval(
  input: PermitForcedRemovalInput,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("force_permit_isolation_removal", { input });
  return PermitIsolationSchema.parse(raw);
}

/** A ptw.close holder records that the worker of a forced removal was told. */
export async function recordPermitWorkerInformed(
  input: PermitWorkerInformedInput,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("record_permit_worker_informed", { input });
  return PermitIsolationSchema.parse(raw);
}

/** The signed-in worker's forced lock removals not acknowledged yet (blocking screen at sign-in). */
export async function listMyForcedLockRemovals(): Promise<ForcedRemovalItem[]> {
  const raw = await invoke<unknown>("list_my_forced_lock_removals");
  return z.array(ForcedRemovalItemSchema).parse(raw);
}

/** The signed-in worker acknowledges the forced removal of their lock (recorded as told, in-app). */
export async function acknowledgeForcedLockRemoval(
  isolationId: number,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("acknowledge_forced_lock_removal", { isolationId });
  return PermitIsolationSchema.parse(raw);
}

/** Review list: forced removals whose worker was not told yet, at the user's ptw.close sites. */
export async function listOpenForcedLockRemovals(): Promise<ForcedRemovalItem[]> {
  const raw = await invoke<unknown>("list_open_forced_lock_removals");
  return z.array(ForcedRemovalItemSchema).parse(raw);
}

/**
 * Who may be named to take off a lock in a forced removal: active accounts other than the
 * signed-in person and the lock's applier, by name, one page with the total (ptw.close at the
 * permit's site).
 */
export async function listPermitLockRemovers(
  isolationId: number,
  search: string | null,
  limit?: number,
  offset?: number,
): Promise<PermitHandoverReceiverPage> {
  const raw = await invoke<unknown>("list_permit_lock_removers", {
    isolationId,
    search: search && search.trim() ? search.trim() : null,
    limit: limit ?? null,
    offset: offset ?? null,
  });
  return PermitHandoverReceiverPageSchema.parse(raw);
}

/** The plant's contact methods (Données de référence › PERMIT.CONTACT_METHODS). */
export async function listPermitContactMethods(): Promise<PermitHandoverRoleOption[]> {
  const raw = await invoke<unknown>("list_permit_contact_methods");
  return z.array(PermitHandoverRoleOptionSchema).parse(raw);
}

export async function verifyPermitIsolationRemoval(
  input: PermitIsolationActionInput,
): Promise<PermitIsolationRecord> {
  const raw = await invoke<unknown>("verify_permit_isolation_removal", { input });
  return PermitIsolationSchema.parse(raw);
}
