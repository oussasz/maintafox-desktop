/**
 * personnel-service.ts
 *
 * IPC wrappers for Personnel (PRD Â§6.6). All invoke names match Rust `#[tauri::command]` ids.
 */

import { z, ZodError } from "zod";

import { invoke, type InvokeOptions } from "@/lib/ipc-invoke";
import { ipcErrorDetails } from "@/utils/errors";
import type {
  DeclareOwnSkillInput,
  AvailabilityBlockCreateInput,
  AvailabilityBlockUpdateInput,
  AvailabilityCalendarEntry,
  AvailabilityCalendarFilter,
  CompanyListFilter,
  ExternalCompany,
  ExternalCompanyContact,
  Personnel,
  PersonnelAssignmentHistoryEntry,
  PersonnelAvailabilityBlock,
  PersonnelAvailabilityState,
  PersonnelAuthorization,
  PersonnelCreateInput,
  PersonnelDetailPayload,
  PersonnelListFilter,
  PersonnelListPage,
  PersonnelRateCard,
  PersonnelSkillReferenceValue,
  PersonnelTeamAssignment,
  PersonnelReferenceOptions,
  PersonnelStatusReview,
  PersonnelUpdateInput,
  PersonnelWorkHistoryEntry,
  PersonnelWorkloadSummary,
  Position,
  PositionDetailPayload,
  PositionListFilter,
  PositionUpsertInput,
  SkillMatrixRow,
  SkillsMatrixFilter,
  TeamCapacityFilter,
  TeamCapacitySummaryRow,
  TeamCreateInput,
  TeamListFilter,
  TeamMemberRow,
  SetTeamLeadInput,
  TeamSummary,
  TeamUpdateInput,
  SuccessionRiskRow,
  PersonnelImportCreateInput,
  PersonnelImportApplyResult,
  PersonnelImportBatchSummary,
  PersonnelImportPreview,
  WorkforceKpiReport,
  WorkforceSkillsGapRow,
  WorkforceSummaryReport,
} from "@shared/ipc-types";

// â”€â”€ Zod enums & shared types â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export const EmploymentTypeSchema = z.enum(["employee", "contractor", "temp", "vendor"]);
export type EmploymentType = z.infer<typeof EmploymentTypeSchema>;

export const AvailabilityStatusSchema = z.enum([
  "available",
  "assigned",
  "in_training",
  "on_leave",
  "blocked",
  "inactive",
]);
export type AvailabilityStatus = z.infer<typeof AvailabilityStatusSchema>;

export const PositionCategorySchema = z.enum([
  "technician",
  "supervisor",
  "engineer",
  "operator",
  "contractor",
  "planner",
  "storekeeper",
  "hse",
]);
export type PositionCategory = z.infer<typeof PositionCategorySchema>;

// â”€â”€ Row schemas â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export const PersonnelSchema = z.object({
  id: z.number(),
  employee_code: z.string(),
  full_name: z.string(),
  employment_type: z.string(),
  employment_origin: z.string(),
  employment_status: z.string(),
  blocked_override: z.boolean(),
  position_id: z.number().nullable(),
  primary_entity_id: z.number().nullable(),
  primary_team_id: z.number().nullable(),
  supervisor_id: z.number().nullable(),
  home_schedule_reference_value_id: z.number().nullable(),
  availability_status: z.string(),
  hire_date: z.string().nullable(),
  termination_date: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  photo_path: z.string().nullable(),
  hr_external_id: z.string().nullable(),
  external_company_id: z.number().nullable(),
  contract_number: z.string().nullable(),
  contract_start_date: z.string().nullable(),
  contract_end_date: z.string().nullable(),
  notes: z.string().nullable(),
  row_version: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
  position_name: z.string().nullable(),
  position_code: z.string().nullable(),
  position_category: z.string().nullable(),
  entity_name: z.string().nullable(),
  team_name: z.string().nullable(),
  supervisor_name: z.string().nullable(),
  schedule_name: z.string().nullable(),
  company_name: z.string().nullable(),
  /** Contact, contract and HR fields withheld (no per.sensitiveview, not own record). */
  sensitive_masked: z.boolean().optional().default(false),
});
export const PersonnelListPageSchema = z.object({
  items: z.array(PersonnelSchema),
  total: z.number(),
});

export const PositionSchema = z.object({
  id: z.number(),
  code: z.string(),
  name: z.string(),
  category: z.string(),
  requirement_profile_id: z.number().nullable(),
  is_active: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const PersonnelRateCardSchema = z.object({
  id: z.number(),
  personnel_id: z.number(),
  effective_from: z.string(),
  labor_rate: z.number(),
  overtime_rate: z.number(),
  cost_center_id: z.number().nullable(),
  source_type: z.string(),
  created_at: z.string(),
});

export const PersonnelAuthorizationSchema = z.object({
  id: z.number(),
  personnel_id: z.number(),
  authorization_type: z.string(),
  valid_from: z.string(),
  valid_to: z.string().nullable(),
  source_certification_type_id: z.number().nullable(),
  is_active: z.number(),
  created_at: z.string(),
});

export const ExternalCompanySchema = z.object({
  id: z.number(),
  name: z.string(),
  service_domain: z.string().nullable(),
  contract_start: z.string().nullable(),
  contract_end: z.string().nullable(),
  contract_number: z.string().nullable().default(null),
  contract_amount: z.number().nullable().default(null),
  contract_alert_days: z.number().default(30),
  consumed_amount: z.number().default(0),
  contract_state: z.enum(["none", "active", "expiring", "expired"]).default("none"),
  contract_days_left: z.number().nullable().default(null),
  wo_count: z.number().default(0),
  wo_closed_with_deadline: z.number().default(0),
  wo_on_time: z.number().default(0),
  onboarding_status: z.string(),
  insurance_status: z.string(),
  notes: z.string().nullable(),
  is_active: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const ExternalCompanyContactSchema = z.object({
  id: z.number(),
  company_id: z.number(),
  contact_name: z.string(),
  contact_role: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  is_primary: z.number(),
  created_at: z.string(),
});

export const PersonnelDetailPayloadSchema = z.object({
  personnel: PersonnelSchema,
  rate_cards: z.array(PersonnelRateCardSchema),
  authorizations: z.array(PersonnelAuthorizationSchema),
});

export const SkillMatrixRowSchema = z.object({
  personnel_id: z.number(),
  employee_code: z.string(),
  full_name: z.string(),
  employment_type: z.string(),
  availability_status: z.string(),
  entity_id: z.number().nullable(),
  entity_name: z.string().nullable(),
  team_id: z.number().nullable(),
  team_name: z.string().nullable(),
  skill_code: z.string().nullable(),
  skill_label: z.string().nullable(),
  proficiency_level: z.number().nullable(),
  coverage_status: z.enum(["active", "expired", "missing"]),
});

export const AvailabilityCalendarEntrySchema = z.object({
  personnel_id: z.number(),
  employee_code: z.string(),
  full_name: z.string(),
  entity_id: z.number().nullable(),
  entity_name: z.string().nullable(),
  team_id: z.number().nullable(),
  team_name: z.string().nullable(),
  work_date: z.string(),
  shift_start: z.string().nullable(),
  shift_end: z.string().nullable(),
  scheduled_minutes: z.number(),
  blocked_minutes: z.number(),
  available_minutes: z.number(),
  has_critical_block: z.boolean(),
  block_types: z.array(z.string()),
  is_site_rest_day: z.boolean(),
});

export const TeamCapacitySummaryRowSchema = z.object({
  team_id: z.number(),
  team_code: z.string(),
  team_name: z.string(),
  member_count: z.number(),
  lead_count: z.number(),
  total_scheduled_minutes: z.number(),
  total_available_minutes: z.number(),
  total_blocked_minutes: z.number(),
  avg_availability_ratio: z.number(),
});

export const PersonnelAvailabilityBlockSchema = z.object({
  id: z.number(),
  personnel_id: z.number(),
  /** Absent when the type is withheld (`type_masked`). */
  block_type: z.string().optional(),
  start_at: z.string(),
  end_at: z.string(),
  reason_note: z.string().nullable(),
  is_critical: z.boolean(),
  created_by_id: z.number().nullable(),
  created_by_label: z.string().nullable(),
  created_at: z.string(),
  row_version: z.number(),
  /** `reason_note` withheld (no per.sensitiveview, not own record). */
  reason_masked: z.boolean().optional().default(false),
  type_masked: z.boolean(),
  critical_for_planning: z.boolean(),
});

/** Backend ValidationFailed payload fragment for soft overlap confirm. */
export const AVAILABILITY_BLOCK_OVERLAP_CONFIRM = "AVAILABILITY_BLOCK_OVERLAP_CONFIRM";

export function isAvailabilityOverlapConfirmError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes(AVAILABILITY_BLOCK_OVERLAP_CONFIRM);
}

export const PersonnelTeamAssignmentSchema = z.object({
  id: z.number(),
  personnel_id: z.number(),
  team_id: z.number(),
  team_code: z.string().nullable(),
  team_name: z.string().nullable(),
  role_code: z.string(),
  allocation_percent: z.number(),
  valid_from: z.string().nullable(),
  valid_to: z.string().nullable(),
  is_lead: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const PersonnelWorkHistoryEntrySchema = z.object({
  source_module: z.string(),
  record_id: z.number(),
  record_code: z.string().nullable(),
  role_code: z.string(),
  status_code: z.string().nullable(),
  title: z.string(),
  happened_at: z.string(),
});

export const PersonnelWorkloadSummarySchema = z.object({
  open_work_orders: z.number(),
  open_work_orders_rule: z.string(),
  in_progress_work_orders: z.number(),
  in_progress_work_orders_rule: z.string(),
  pending_interventions: z.number(),
  interventions_last_30d: z.number(),
});

export const SuccessionRiskRowSchema = z.object({
  personnel_id: z.number(),
  full_name: z.string(),
  employee_code: z.string(),
  position_name: z.string().nullable(),
  team_name: z.string().nullable(),
  coverage_count: z.number(),
  risk_level: z.enum(["high", "medium", "low"]),
  reason: z.string(),
});

export const PersonnelSkillReferenceValueSchema = z.object({
  id: z.number(),
  code: z.string(),
  label: z.string(),
});

export const PersonnelImportMessageSchema = z.object({
  category: z.string(),
  severity: z.string(),
  // Rows checked before the codes existed have none: the server's sentence is shown.
  code: z.string().default(""),
  params: z.record(z.string(), z.string()).default({}),
  message: z.string(),
});

export const PersonnelImportBatchSummarySchema = z.object({
  id: z.number(),
  source_filename: z.string(),
  source_sha256: z.string(),
  source_kind: z.string(),
  mode: z.string(),
  status: z.string(),
  total_rows: z.number(),
  valid_rows: z.number(),
  warning_rows: z.number(),
  error_rows: z.number(),
  initiated_by_id: z.number().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const PersonnelImportPreviewRowSchema = z.object({
  id: z.number(),
  row_no: z.number(),
  employee_code: z.string().nullable(),
  hr_external_id: z.string().nullable(),
  target_personnel_id: z.number().nullable(),
  target_row_version: z.number().nullable(),
  validation_status: z.string(),
  messages: z.array(PersonnelImportMessageSchema),
  proposed_action: z.string().nullable(),
  raw_json: z.string(),
});

export const PersonnelImportPreviewSchema = z.object({
  batch: PersonnelImportBatchSummarySchema,
  rows: z.array(PersonnelImportPreviewRowSchema),
});

export const PersonnelImportApplyResultSchema = z.object({
  batch: PersonnelImportBatchSummarySchema,
  created: z.number(),
  updated: z.number(),
  skipped: z.number(),
  protected_ignored: z.number(),
});

export const WorkforceSummaryRowSchema = z.object({
  bucket: z.string(),
  count: z.number(),
});

export const WorkforceSummaryReportSchema = z.object({
  total_personnel: z.number(),
  active_personnel: z.number(),
  employment_breakdown: z.array(WorkforceSummaryRowSchema),
  availability_breakdown: z.array(WorkforceSummaryRowSchema),
});

export const WorkforceSkillsGapRowSchema = z.object({
  personnel_id: z.number(),
  employee_code: z.string(),
  full_name: z.string(),
  position_name: z.string().nullable(),
  team_name: z.string().nullable(),
  active_skill_count: z.number(),
  gap_score: z.number(),
});

export const WorkforceKpiReportSchema = z.object({
  avg_skills_per_person: z.number(),
  blocked_ratio: z.number(),
  contractor_ratio: z.number(),
  team_coverage_ratio: z.number(),
});

export const PositionChangeEventSchema = z.object({
  id: z.number(),
  position_id: z.number(),
  event_type: z.string(),
  summary: z.string(),
  detail_json: z.string().nullable(),
  changed_by_id: z.number().nullable(),
  created_at: z.string(),
});

export const PositionDetailPayloadSchema = z.object({
  position: PositionSchema,
  skill_reference_value_ids: z.array(z.number()),
  certification_type_ids: z.array(z.number()),
  change_events: z.array(PositionChangeEventSchema),
});

export const PositionRequirementSeedSchema = z.object({
  skill_reference_value_ids: z.array(z.number()),
  certification_type_ids: z.array(z.number()),
});
export type PositionRequirementSeed = z.infer<typeof PositionRequirementSeedSchema>;

export const PersonnelAssignmentHistoryEntrySchema = z.object({
  id: z.number(),
  personnel_id: z.number(),
  entity_id: z.number().nullable(),
  team_id: z.number().nullable(),
  position_id: z.number().nullable(),
  manager_id: z.number().nullable(),
  schedule_reference_value_id: z.number().nullable(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  reason: z.string().nullable(),
  changed_by_id: z.number().nullable(),
  created_at: z.string(),
  entity_name: z.string().nullable(),
  team_name: z.string().nullable(),
  position_code: z.string().nullable(),
  position_name: z.string().nullable(),
  manager_name: z.string().nullable(),
  schedule_name: z.string().nullable(),
});

export const PersonnelAvailabilityStateSchema = z.object({
  personnel_id: z.number(),
  status: z.string(),
  blocked_override: z.boolean(),
  reasons: z.array(z.string()),
  open_work_order_count: z.number().nullable(),
  as_of: z.string(),
});

// â”€â”€ IPC errors â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

interface IpcErrorShape {
  code: string;
  message: string;
}

function isIpcError(err: unknown): err is IpcErrorShape {
  return typeof err === "object" && err !== null && "code" in err && "message" in err;
}

export class PersonnelIpcError extends Error {
  readonly code: string;
  /** The backend refusal `details` (structured issues), `null` when none. */
  readonly details: unknown;
  constructor(code: string, message: string, details: unknown = null) {
    super(message);
    this.name = "PersonnelIpcError";
    this.code = code;
    this.details = details;
  }
}

function mapInvokeError(err: unknown): never {
  if (isIpcError(err)) {
    throw new PersonnelIpcError(err.code, err.message, ipcErrorDetails(err));
  }
  if (err instanceof Error) throw err;
  throw new Error(String(err));
}

async function invokeParsed<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  schema: z.ZodType<T>,
  options?: InvokeOptions,
): Promise<T> {
  try {
    const raw = await (options
      ? invoke<unknown>(command, args, options)
      : invoke<unknown>(command, args));
    return schema.parse(raw);
  } catch (err) {
    if (err instanceof ZodError) {
      throw new PersonnelIpcError("VALIDATION_FAILED", err.message);
    }
    mapInvokeError(err);
  }
}

// â”€â”€ Commands â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function listPersonnel(filter: PersonnelListFilter): Promise<PersonnelListPage> {
  const normalized: PersonnelListFilter = {
    ...filter,
    employment_type:
      filter.employment_type != null && filter.employment_type.length > 0
        ? filter.employment_type
        : null,
    availability_status:
      filter.availability_status != null && filter.availability_status.length > 0
        ? filter.availability_status
        : null,
  };
  const page = await invokeParsed(
    "list_personnel",
    { filter: normalized },
    PersonnelListPageSchema,
  );
  return page as PersonnelListPage;
}

export async function getPersonnel(id: number): Promise<PersonnelDetailPayload> {
  const detail = await invokeParsed("get_personnel", { id }, PersonnelDetailPayloadSchema);
  return detail as PersonnelDetailPayload;
}

export async function createPersonnel(input: PersonnelCreateInput): Promise<Personnel> {
  const p = await invokeParsed("create_personnel", { input }, PersonnelSchema);
  return p as Personnel;
}

export async function updatePersonnel(input: PersonnelUpdateInput): Promise<Personnel> {
  const p = await invokeParsed("update_personnel", { input }, PersonnelSchema);
  return p as Personnel;
}

export async function deactivatePersonnel(
  id: number,
  expectedRowVersion: number,
): Promise<Personnel> {
  const p = await invokeParsed("deactivate_personnel", { id, expectedRowVersion }, PersonnelSchema);
  return p as Personnel;
}

export async function listPositions(): Promise<Position[]> {
  const rows = await invokeParsed("list_positions", undefined, z.array(PositionSchema));
  return rows as Position[];
}

export async function listPositionsFiltered(filter: PositionListFilter): Promise<Position[]> {
  const rows = await invokeParsed("list_positions", { filter }, z.array(PositionSchema));
  return rows as Position[];
}

export async function getPosition(id: number): Promise<PositionDetailPayload> {
  const detail = await invokeParsed("get_position", { id }, PositionDetailPayloadSchema);
  return detail as PositionDetailPayload;
}

export async function upsertPosition(input: PositionUpsertInput): Promise<Position> {
  const p = await invokeParsed("upsert_position", { input }, PositionSchema);
  return p as Position;
}

export async function archivePosition(id: number): Promise<Position> {
  const p = await invokeParsed("archive_position", { id }, PositionSchema);
  return p as Position;
}

export async function getPositionRequirementSeed(
  positionId: number,
): Promise<PositionRequirementSeed> {
  const seed = await invokeParsed(
    "get_position_requirement_seed",
    { positionId },
    PositionRequirementSeedSchema,
  );
  return seed;
}

export async function uploadPersonnelPhoto(
  personnelId: number,
  sourcePath: string,
): Promise<string> {
  // Backend returns the stored photo path.
  const path = await invokeParsed(
    "upload_personnel_photo",
    { personnelId, sourcePath },
    z.string(),
  );
  return path;
}

const PersonnelPhotoPreviewSchema = z.object({
  mime_type: z.string(),
  data_base64: z.string(),
});

/** Load photo bytes via IPC for a `data:` URL (do not use `convertFileSrc`). */
export async function readPersonnelPhotoPreview(
  personnelId: number,
): Promise<{ mime_type: string; data_base64: string }> {
  const raw = await invokeParsed(
    "read_personnel_photo_preview",
    { personnelId },
    PersonnelPhotoPreviewSchema,
  );
  return raw;
}

export async function listPersonnelAssignmentHistory(
  personnelId: number,
  limit = 60,
): Promise<PersonnelAssignmentHistoryEntry[]> {
  const rows = await invokeParsed(
    "list_personnel_assignment_history",
    { personnelId, limit },
    z.array(PersonnelAssignmentHistoryEntrySchema),
  );
  return rows as PersonnelAssignmentHistoryEntry[];
}

export async function getPersonnelAvailabilityState(
  personnelId: number,
): Promise<PersonnelAvailabilityState> {
  const state = await invokeParsed(
    "get_personnel_availability_state",
    { personnelId },
    PersonnelAvailabilityStateSchema,
  );
  return state as PersonnelAvailabilityState;
}

export async function createPosition(
  code: string,
  name: string,
  category: string,
): Promise<Position> {
  const p = await invokeParsed("create_position", { code, name, category }, PositionSchema);
  return p as Position;
}

export async function listRateCards(personnelId: number): Promise<PersonnelRateCard[]> {
  const rows = await invokeParsed(
    "list_rate_cards",
    { personnelId },
    z.array(PersonnelRateCardSchema),
  );
  return rows as PersonnelRateCard[];
}

export async function getActiveRateCard(personnelId: number): Promise<PersonnelRateCard | null> {
  const row = await invokeParsed(
    "get_active_rate_card",
    { personnelId },
    PersonnelRateCardSchema.nullable(),
  );
  return row as PersonnelRateCard | null;
}

export async function createRateCard(
  personnelId: number,
  laborRate: number,
  overtimeRate: number,
  costCenterId: number | null,
  sourceType: string,
): Promise<PersonnelRateCard> {
  const rc = await invokeParsed(
    "create_rate_card",
    {
      personnelId,
      laborRate,
      overtimeRate,
      costCenterId,
      sourceType,
    },
    PersonnelRateCardSchema,
  );
  return rc as PersonnelRateCard;
}

export async function listAuthorizations(personnelId: number): Promise<PersonnelAuthorization[]> {
  const rows = await invokeParsed(
    "list_authorizations",
    { personnelId },
    z.array(PersonnelAuthorizationSchema),
  );
  return rows as PersonnelAuthorization[];
}

export async function createAuthorization(
  personnelId: number,
  authorizationType: string,
  validFrom: string,
  validTo: string | null,
  sourceCertificationTypeId: number | null,
): Promise<PersonnelAuthorization> {
  const row = await invokeParsed(
    "create_authorization",
    {
      personnelId,
      authorizationType,
      validFrom,
      validTo,
      sourceCertificationTypeId,
    },
    PersonnelAuthorizationSchema,
  );
  return row as PersonnelAuthorization;
}

export async function listExternalCompanies(
  filter?: CompanyListFilter,
): Promise<ExternalCompany[]> {
  const rows = await invokeParsed(
    "list_external_companies",
    { filter: filter ?? {} },
    z.array(ExternalCompanySchema),
  );
  return rows as ExternalCompany[];
}

export async function createExternalCompany(
  name: string,
  serviceDomain?: string,
  contractStart?: string,
  contractEnd?: string,
  notes?: string,
): Promise<ExternalCompany> {
  const row = await invokeParsed(
    "create_external_company",
    {
      name,
      serviceDomain: serviceDomain ?? null,
      contractStart: contractStart ?? null,
      contractEnd: contractEnd ?? null,
      notes: notes ?? null,
    },
    ExternalCompanySchema,
  );
  return row as ExternalCompany;
}

export async function listCompanyContacts(companyId: number): Promise<ExternalCompanyContact[]> {
  const rows = await invokeParsed(
    "list_company_contacts",
    { companyId },
    z.array(ExternalCompanyContactSchema),
  );
  return rows as ExternalCompanyContact[];
}

export async function listSkillsMatrix(filter: SkillsMatrixFilter): Promise<SkillMatrixRow[]> {
  const rows = await invokeParsed("list_skills_matrix", { filter }, z.array(SkillMatrixRowSchema));
  return rows as SkillMatrixRow[];
}

export async function listAvailabilityCalendar(
  filter: AvailabilityCalendarFilter,
): Promise<AvailabilityCalendarEntry[]> {
  const rows = await invokeParsed(
    "list_availability_calendar",
    { filter },
    z.array(AvailabilityCalendarEntrySchema),
  );
  return rows as AvailabilityCalendarEntry[];
}

export async function listTeamCapacitySummary(
  filter: TeamCapacityFilter,
): Promise<TeamCapacitySummaryRow[]> {
  const rows = await invokeParsed(
    "list_team_capacity_summary",
    { filter },
    z.array(TeamCapacitySummaryRowSchema),
  );
  return rows as TeamCapacitySummaryRow[];
}

export const TeamSummarySchema = z.object({
  id: z.number(),
  entity_sync_id: z.string(),
  code: z.string(),
  name: z.string(),
  team_type: z.string(),
  status: z.string(),
  primary_node_id: z.number().nullable(),
  node_name: z.string().nullable(),
  node_code: z.string().nullable(),
  description: z.string().nullable(),
  icon_key: z.string().nullable(),
  accent_color: z.string().nullable(),
});

export async function listActiveTeams(filter: TeamListFilter = {}): Promise<TeamSummary[]> {
  const rows = await invokeParsed("list_active_teams", { filter }, z.array(TeamSummarySchema));
  return rows as TeamSummary[];
}

export async function getTeam(teamId: number): Promise<TeamSummary> {
  const row = await invokeParsed("get_team", { teamId }, TeamSummarySchema);
  return row as TeamSummary;
}

const TeamMemberRowSchema = z.object({
  assignment_id: z.number(),
  personnel_id: z.number(),
  employee_code: z.string(),
  full_name: z.string(),
  position_name: z.string().nullable(),
  role_code: z.string(),
  allocation_percent: z.number(),
  valid_from: z.string().nullable(),
  valid_to: z.string().nullable(),
  is_lead: z.number(),
  availability_status: z.string(),
  user_account_id: z.number().nullable(),
});

export async function listTeamMembers(teamId: number): Promise<TeamMemberRow[]> {
  const rows = await invokeParsed("list_team_members", { teamId }, z.array(TeamMemberRowSchema));
  return rows as TeamMemberRow[];
}

export async function createTeam(input: TeamCreateInput): Promise<TeamSummary> {
  const row = await invokeParsed("create_team", { input }, TeamSummarySchema);
  return row as TeamSummary;
}

export async function updateTeam(input: TeamUpdateInput): Promise<TeamSummary> {
  const row = await invokeParsed("update_team", { input }, TeamSummarySchema);
  return row as TeamSummary;
}

export async function setTeamLead(input: SetTeamLeadInput): Promise<TeamMemberRow> {
  const row = await invokeParsed("set_team_lead", { input }, TeamMemberRowSchema);
  return row as TeamMemberRow;
}

export async function createAvailabilityBlock(
  input: AvailabilityBlockCreateInput,
): Promise<PersonnelAvailabilityBlock> {
  const row = await invokeParsed(
    "create_availability_block",
    { input },
    PersonnelAvailabilityBlockSchema,
    // The overlap confirmation is a question the form asks, not a failure: no global toast.
    { notifyOnError: false },
  );
  return row as PersonnelAvailabilityBlock;
}

export async function updateAvailabilityBlock(
  input: AvailabilityBlockUpdateInput,
): Promise<PersonnelAvailabilityBlock> {
  const row = await invokeParsed(
    "update_availability_block",
    { input },
    PersonnelAvailabilityBlockSchema,
    { notifyOnError: false },
  );
  return row as PersonnelAvailabilityBlock;
}

export async function deleteAvailabilityBlock(
  id: number,
  expectedRowVersion: number,
): Promise<void> {
  await invoke("delete_availability_block", { id, expectedRowVersion });
}

export async function endAvailabilityBlock(
  id: number,
  expectedRowVersion: number,
): Promise<PersonnelAvailabilityBlock> {
  const row = await invokeParsed(
    "end_availability_block",
    { id, expectedRowVersion },
    PersonnelAvailabilityBlockSchema,
  );
  return row as PersonnelAvailabilityBlock;
}

export async function listPersonnelTeamAssignments(
  personnelId: number,
): Promise<PersonnelTeamAssignment[]> {
  const rows = await invokeParsed(
    "list_personnel_team_assignments",
    { personnelId },
    z.array(PersonnelTeamAssignmentSchema),
  );
  return rows as PersonnelTeamAssignment[];
}

export async function listPersonnelAvailabilityBlocks(
  personnelId: number,
  limit = 50,
): Promise<PersonnelAvailabilityBlock[]> {
  const rows = await invokeParsed(
    "list_personnel_availability_blocks",
    { personnelId, limit },
    z.array(PersonnelAvailabilityBlockSchema),
  );
  return rows as PersonnelAvailabilityBlock[];
}

export async function listPersonnelWorkHistory(
  personnelId: number,
  limit = 60,
): Promise<PersonnelWorkHistoryEntry[]> {
  const rows = await invokeParsed(
    "list_personnel_work_history",
    { personnelId, limit },
    z.array(PersonnelWorkHistoryEntrySchema),
  );
  return rows as PersonnelWorkHistoryEntry[];
}

export async function getPersonnelWorkloadSummary(
  personnelId: number,
): Promise<PersonnelWorkloadSummary> {
  const row = await invokeParsed(
    "get_personnel_workload_summary",
    { personnelId },
    PersonnelWorkloadSummarySchema,
  );
  return row as PersonnelWorkloadSummary;
}

export async function scanSuccessionRisk(
  entityId?: number | null,
  teamId?: number | null,
): Promise<SuccessionRiskRow[]> {
  const rows = await invokeParsed(
    "scan_succession_risk",
    { entityId: entityId ?? null, teamId: teamId ?? null },
    z.array(SuccessionRiskRowSchema),
  );
  return rows as SuccessionRiskRow[];
}

export async function declareOwnSkill(input: DeclareOwnSkillInput): Promise<void> {
  // The profile screen shows the failure itself: no global toast.
  await invokeParsed("declare_own_skill", { payload: input }, z.void(), { notifyOnError: false });
}

export async function listPersonnelSkillReferenceValues(): Promise<PersonnelSkillReferenceValue[]> {
  const rows = await invokeParsed(
    "list_personnel_skill_reference_values",
    undefined,
    z.array(PersonnelSkillReferenceValueSchema),
  );
  return rows as PersonnelSkillReferenceValue[];
}

export async function createPersonnelImportBatch(
  input: PersonnelImportCreateInput,
): Promise<PersonnelImportBatchSummary> {
  const batch = await invokeParsed(
    "create_personnel_import_batch",
    { input },
    PersonnelImportBatchSummarySchema,
  );
  return batch as PersonnelImportBatchSummary;
}

export async function getPersonnelImportPreview(batchId: number): Promise<PersonnelImportPreview> {
  const preview = await invokeParsed(
    "get_personnel_import_preview",
    { batchId },
    PersonnelImportPreviewSchema,
  );
  return preview as PersonnelImportPreview;
}

export async function applyPersonnelImportBatch(
  batchId: number,
): Promise<PersonnelImportApplyResult> {
  const result = await invokeParsed(
    "apply_personnel_import_batch",
    { batchId },
    PersonnelImportApplyResultSchema,
  );
  return result as PersonnelImportApplyResult;
}

export async function getWorkforceSummaryReport(): Promise<WorkforceSummaryReport> {
  const report = await invokeParsed(
    "get_workforce_summary_report",
    undefined,
    WorkforceSummaryReportSchema,
  );
  return report as WorkforceSummaryReport;
}

export async function getWorkforceSkillsGapReport(limit = 100): Promise<WorkforceSkillsGapRow[]> {
  const rows = await invokeParsed(
    "get_workforce_skills_gap_report",
    { limit },
    z.array(WorkforceSkillsGapRowSchema),
  );
  return rows as WorkforceSkillsGapRow[];
}

export async function getWorkforceKpiReport(): Promise<WorkforceKpiReport> {
  const kpis = await invokeParsed("get_workforce_kpi_report", undefined, WorkforceKpiReportSchema);
  return kpis as WorkforceKpiReport;
}

export async function exportWorkforceReportCsv(
  reportKind: "summary" | "skills_gap" | "kpi",
): Promise<string> {
  const csvPayload = await invokeParsed("export_workforce_report_csv", { reportKind }, z.string());
  return csvPayload;
}

// ── Personnel lists (Données de référence) ──────────────────────────────────

const PersonnelOptionSchema = z.object({
  code: z.string(),
  label: z.string(),
  label_en: z.string().nullable(),
  tag: z.string().nullable(),
  review_required: z.boolean(),
});

const PersonnelReferenceOptionsSchema = z.object({
  employment_statuses: z.array(PersonnelOptionSchema),
  employment_types: z.array(PersonnelOptionSchema),
  absence_types: z.array(PersonnelOptionSchema),
  position_categories: z.array(PersonnelOptionSchema),
});

/** Employment statuses / types, absence types and position categories of the plant. */
export async function listPersonnelReferenceOptions(): Promise<PersonnelReferenceOptions> {
  return invokeParsed(
    "list_personnel_reference_options",
    undefined,
    PersonnelReferenceOptionsSchema,
  ) as Promise<PersonnelReferenceOptions>;
}

const PersonnelStatusReviewSchema = z.object({
  personnel_id: z.number(),
  employee_code: z.string(),
  full_name: z.string(),
  stored_status: z.string(),
});

/** People whose stored employment status is not a value of the plant's list. */
export async function listPersonnelStatusReview(): Promise<PersonnelStatusReview[]> {
  return invokeParsed(
    "list_personnel_status_review",
    undefined,
    z.array(PersonnelStatusReviewSchema),
  ) as Promise<PersonnelStatusReview[]>;
}
