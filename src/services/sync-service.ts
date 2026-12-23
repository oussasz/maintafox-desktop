import { ZodError, z } from "zod";

import { invoke, invokeSilent } from "@/lib/ipc-invoke";
import type {
  ExecuteSyncRepairInput,
  ListOutboxFilter,
  MediaFileState,
  ReplaySyncFailuresInput,
  ReplaySyncFailuresResult,
  ResolveSyncConflictInput,
  StageOutboxItemInput,
  SyncConflictFilter,
  SyncConflictRecord,
  SyncInboxItem,
  SyncObservabilityReport,
  SyncOutboxItem,
  SyncRepairActionRecord,
  SyncRepairExecutionResult,
  SyncRepairPreview,
  SyncRepairPreviewInput,
  SyncReplayRun,
  SyncStateSummary,
  SyncWaitingInboxReport,
  SyncWorkerStatus,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

const SyncOutboxItemSchema = z.object({
  id: z.number(),
  idempotency_key: z.string(),
  entity_type: z.string(),
  entity_sync_id: z.string(),
  operation: z.string(),
  row_version: z.number(),
  payload_json: z.string(),
  payload_hash: z.string(),
  status: z.string(),
  acknowledged_at: z.string().nullable(),
  rejection_code: z.string().nullable(),
  rejection_message: z.string().nullable(),
  origin_machine_id: z.string().nullable(),
  base_row_version: z.number().nullable(),
  owner_user_sync_id: z.string().nullable(),
  attempt_count: z.number(),
  last_attempt_at: z.string().nullable(),
  last_error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const SyncInboxItemSchema = z.object({
  id: z.number(),
  server_batch_id: z.string(),
  checkpoint_token: z.string(),
  entity_type: z.string(),
  entity_sync_id: z.string(),
  operation: z.string(),
  row_version: z.number(),
  payload_json: z.string(),
  payload_hash: z.string(),
  apply_status: z.string(),
  rejection_code: z.string().nullable(),
  rejection_message: z.string().nullable(),
  server_seq: z.number().nullable(),
  owner_user_sync_id: z.string().nullable(),
  attempt_count: z.number(),
  last_attempt_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const SyncCheckpointSchema = z.object({
  id: z.number(),
  checkpoint_token: z.string().nullable(),
  last_idempotency_key: z.string().nullable(),
  protocol_version: z.string(),
  policy_metadata_json: z.string().nullable(),
  last_sync_at: z.string().nullable(),
  updated_at: z.string(),
});

const SyncStateSummarySchema = z.object({
  protocol_version: z.string(),
  checkpoint: SyncCheckpointSchema.nullable(),
  pending_outbox_count: z.number(),
  rejected_outbox_count: z.number(),
  inbox_error_count: z.number(),
  in_flight_outbox_count: z.number(),
  dead_letter_outbox_count: z.number(),
  deferred_inbox_count: z.number(),
  inbox_conflict_count: z.number(),
  unresolved_conflict_count: z.number(),
});

const SyncConflictRecordSchema = z.object({
  id: z.number(),
  conflict_key: z.string(),
  source_scope: z.string(),
  source_batch_id: z.string().nullable(),
  linked_outbox_id: z.number().nullable(),
  linked_inbox_id: z.number().nullable(),
  entity_type: z.string(),
  entity_sync_id: z.string(),
  operation: z.string(),
  conflict_type: z.string(),
  local_payload_json: z.string().nullable(),
  inbound_payload_json: z.string().nullable(),
  authority_side: z.string(),
  checkpoint_token: z.string().nullable(),
  auto_resolution_policy: z.string(),
  requires_operator_review: z.boolean(),
  recommended_action: z.string(),
  status: z.string(),
  resolution_action: z.string().nullable(),
  resolution_note: z.string().nullable(),
  resolved_by_id: z.number().nullable(),
  resolved_at: z.string().nullable(),
  row_version: z.number(),
  local_row_version: z.number().nullable(),
  inbound_row_version: z.number().nullable(),
  detail_message: z.string().nullable().optional().default(null),
  reason: z
    .object({
      code: z.string(),
      table: z.string().nullable(),
      columns: z.array(z.string()),
      rule: z.string().nullable(),
    })
    .nullable()
    .optional()
    .default(null),
  /** A count held back here for a second approval (CMMS Advisor Q12): its reference, counter and posting time. */
  count_hold: z
    .object({
      session_code: z.string().nullable(),
      counter: z.string().nullable(),
      posted_at: z.string().nullable(),
    })
    .nullable()
    .optional()
    .default(null),
  /** Work entering a week frozen here (CMMS Advisor decision 4): the other PC's change time and the freeze time here. */
  planning_times: z
    .object({
      changed_at: z.string().nullable(),
      frozen_at: z.string().nullable(),
    })
    .nullable()
    .optional()
    .default(null),
  /** A refused count movement or audit link (COUNT_APPROVAL_RECORD_INVALID): whether it is held here. */
  history_row_held: z.boolean().nullable().optional().default(null),
  /** A work-order action whose author lost the right: who, when they acted, what ended and when. */
  execution_right: z
    .object({
      author: z.string(),
      acted_at: z.string(),
      ended: z.string(),
      ended_at: z.string().nullable(),
      before: z.boolean(),
    })
    .nullable()
    .optional()
    .default(null),
  /** The received version records that a lock was taken off: which lock, and what this PC holds of it. */
  lock_removal: z
    .object({
      lock: z.string(),
      permit: z.string().nullable(),
      off_here: z.boolean(),
      unknown_here: z.boolean(),
      permit_ended_here: z.boolean(),
      outdated: z.boolean(),
      other_reports: z.array(z.number()),
    })
    .nullable()
    .optional()
    .default(null),
  created_at: z.string(),
  updated_at: z.string(),
});

const SyncWaitTargetSchema = z.object({
  state: z.string(),
  conflict_id: z.number().nullable(),
  entity_type: z.string().nullable(),
  entity_sync_id: z.string().nullable(),
  reason_code: z.string().nullable(),
});

const SyncWaitingInboxReportSchema = z.object({
  total: z.number(),
  groups: z.array(z.object({ target: SyncWaitTargetSchema, count: z.number() })),
  rows: z.array(
    z.object({
      inbox_id: z.number(),
      entity_type: z.string(),
      entity_sync_id: z.string(),
      payload_json: z.string(),
      reason_code: z.string().nullable(),
      detail_message: z.string().nullable(),
      waits_for_entity_type: z.string().nullable(),
      waits_for_sync_id: z.string().nullable(),
      target: SyncWaitTargetSchema,
      attempt_count: z.number(),
      last_attempt_at: z.string().nullable(),
    }),
  ),
});

const SyncReplayRunSchema = z.object({
  id: z.number(),
  replay_key: z.string(),
  mode: z.string(),
  status: z.string(),
  reason: z.string(),
  requested_by_id: z.number(),
  scope_json: z.string().nullable(),
  pre_replay_checkpoint: z.string().nullable(),
  post_replay_checkpoint: z.string().nullable(),
  result_json: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

const ReplaySyncFailuresResultSchema = z.object({
  run: SyncReplayRunSchema,
  requeued_outbox_count: z.number(),
  transitioned_conflict_count: z.number(),
  checkpoint_token_after: z.string().nullable(),
  guard_applied: z.boolean(),
});

const SyncRepairPreviewSchema = z.object({
  plan_id: z.string(),
  mode: z.string(),
  reason: z.string(),
  affected_outbox_count: z.number(),
  affected_conflict_count: z.number(),
  projected_checkpoint_token: z.string().nullable(),
  warnings: z.array(z.string()),
  requires_confirmation: z.boolean(),
  risk_level: z.string(),
});

const SyncRepairExecutionResultSchema = z.object({
  plan_id: z.string(),
  mode: z.string(),
  status: z.string(),
  requeued_outbox_count: z.number(),
  transitioned_conflict_count: z.number(),
  checkpoint_token_after: z.string().nullable(),
  executed_at: z.string(),
});

const SyncRepairActionRecordSchema = z.object({
  id: z.number(),
  plan_id: z.string(),
  mode: z.string(),
  status: z.string(),
  reason: z.string(),
  created_by_id: z.number(),
  executed_by_id: z.number().nullable(),
  scope_json: z.string().nullable(),
  preview_json: z.string().nullable(),
  result_json: z.string().nullable(),
  created_at: z.string(),
  executed_at: z.string().nullable(),
});

const SyncObservabilityReportSchema = z.object({
  metrics: z.object({
    generated_at: z.string(),
    pending_outbox_count: z.number(),
    rejected_outbox_count: z.number(),
    unresolved_conflict_count: z.number(),
    replay_runs_last_24h: z.number(),
    repair_runs_last_24h: z.number(),
    checkpoint_token: z.string().nullable(),
  }),
  alerts: z.array(
    z.object({
      code: z.string(),
      severity: z.string(),
      message: z.string(),
      runbook_url: z.string(),
    }),
  ),
  recovery_proofs: z.array(
    z.object({
      workflow: z.string(),
      reference_id: z.string(),
      failure_at: z.string(),
      recovered_at: z.string(),
      duration_seconds: z.number(),
    }),
  ),
  diagnostics_links: z.array(z.string()),
});

function formatDecodeError(scope: string, err: unknown): Error {
  if (err instanceof ZodError) {
    return new Error(`${scope} response validation failed: ${err.message}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export async function stageOutboxItem(input: StageOutboxItemInput): Promise<SyncOutboxItem> {
  try {
    const result = await invoke<unknown>("stage_outbox_item", { input });
    return SyncOutboxItemSchema.parse(result) as SyncOutboxItem;
  } catch (err) {
    throw formatDecodeError("stage_outbox_item", err);
  }
}

export async function listOutboxItems(filter: ListOutboxFilter = {}): Promise<SyncOutboxItem[]> {
  try {
    const result = await invoke<unknown>("list_outbox_items", { filter });
    return z.array(SyncOutboxItemSchema).parse(result) as SyncOutboxItem[];
  } catch (err) {
    throw formatDecodeError("list_outbox_items", err);
  }
}

export async function listInboxItems(
  applyStatus?: string,
  limit?: number,
): Promise<SyncInboxItem[]> {
  try {
    const result = await invoke<unknown>("list_inbox_items", {
      applyStatus: applyStatus ?? null,
      limit: limit ?? null,
    });
    return z.array(SyncInboxItemSchema).parse(result) as SyncInboxItem[];
  } catch (err) {
    throw formatDecodeError("list_inbox_items", err);
  }
}

/** The received rows that wait, each with what it waits for, counted by it (`sync::waiting`). */
export async function listWaitingInboxRows(limit?: number): Promise<SyncWaitingInboxReport> {
  try {
    const result = await invoke<unknown>("list_waiting_inbox_rows", { limit: limit ?? null });
    return SyncWaitingInboxReportSchema.parse(result) as SyncWaitingInboxReport;
  } catch (err) {
    throw formatDecodeError("list_waiting_inbox_rows", err);
  }
}

export async function getSyncStateSummary(): Promise<SyncStateSummary> {
  try {
    const result = await invoke<unknown>("get_sync_state_summary");
    return SyncStateSummarySchema.parse(result) as SyncStateSummary;
  } catch (err) {
    const decoded = formatDecodeError("get_sync_state_summary", err);
    const message = decoded.message.toLowerCase();
    // Roles with RAM visibility may not always have sync.view on upgraded tenants yet.
    // Degrade gracefully to an empty summary instead of surfacing noisy permission toasts.
    if (
      message.includes(P.SYNC_VIEW) ||
      message.includes("permission refus") ||
      message.includes("permission denied")
    ) {
      return {
        protocol_version: "1.0.0",
        checkpoint: null,
        pending_outbox_count: 0,
        rejected_outbox_count: 0,
        inbox_error_count: 0,
        in_flight_outbox_count: 0,
        dead_letter_outbox_count: 0,
        deferred_inbox_count: 0,
        inbox_conflict_count: 0,
        unresolved_conflict_count: 0,
      };
    }
    throw decoded;
  }
}

export async function listSyncConflicts(
  filter: SyncConflictFilter = {},
): Promise<SyncConflictRecord[]> {
  try {
    const result = await invoke<unknown>("list_sync_conflicts", { filter });
    return z.array(SyncConflictRecordSchema).parse(result) as SyncConflictRecord[];
  } catch (err) {
    throw formatDecodeError("list_sync_conflicts", err);
  }
}

export async function resolveSyncConflict(
  input: ResolveSyncConflictInput,
): Promise<SyncConflictRecord> {
  try {
    const result = await invoke<unknown>("resolve_sync_conflict", { input });
    return SyncConflictRecordSchema.parse(result) as SyncConflictRecord;
  } catch (err) {
    throw formatDecodeError("resolve_sync_conflict", err);
  }
}

export async function replaySyncFailures(
  input: ReplaySyncFailuresInput,
): Promise<ReplaySyncFailuresResult> {
  try {
    const result = await invoke<unknown>("replay_sync_failures", { input });
    return ReplaySyncFailuresResultSchema.parse(result) as ReplaySyncFailuresResult;
  } catch (err) {
    throw formatDecodeError("replay_sync_failures", err);
  }
}

export async function listSyncReplayRuns(limit?: number): Promise<SyncReplayRun[]> {
  try {
    const result = await invoke<unknown>("list_sync_replay_runs", { limit: limit ?? null });
    return z.array(SyncReplayRunSchema).parse(result) as SyncReplayRun[];
  } catch (err) {
    throw formatDecodeError("list_sync_replay_runs", err);
  }
}

export async function previewSyncRepair(input: SyncRepairPreviewInput): Promise<SyncRepairPreview> {
  try {
    const result = await invoke<unknown>("preview_sync_repair", { input });
    return SyncRepairPreviewSchema.parse(result) as SyncRepairPreview;
  } catch (err) {
    throw formatDecodeError("preview_sync_repair", err);
  }
}

export async function executeSyncRepair(
  input: ExecuteSyncRepairInput,
): Promise<SyncRepairExecutionResult> {
  try {
    const result = await invoke<unknown>("execute_sync_repair", { input });
    return SyncRepairExecutionResultSchema.parse(result) as SyncRepairExecutionResult;
  } catch (err) {
    throw formatDecodeError("execute_sync_repair", err);
  }
}

export async function listSyncRepairActions(limit?: number): Promise<SyncRepairActionRecord[]> {
  try {
    const result = await invoke<unknown>("list_sync_repair_actions", { limit: limit ?? null });
    return z.array(SyncRepairActionRecordSchema).parse(result) as SyncRepairActionRecord[];
  } catch (err) {
    throw formatDecodeError("list_sync_repair_actions", err);
  }
}

export async function getSyncObservabilityReport(): Promise<SyncObservabilityReport> {
  try {
    const result = await invoke<unknown>("get_sync_observability_report");
    return SyncObservabilityReportSchema.parse(result) as SyncObservabilityReport;
  } catch (err) {
    throw formatDecodeError("get_sync_observability_report", err);
  }
}

const SyncWorkerErrorSchema = z.object({
  code: z.string(),
  kind: z.string(),
  message: z.string(),
  http_status: z.number().nullable(),
  at: z.string(),
});

export const SyncWorkerStatusSchema = z.object({
  state: z.enum([
    "starting",
    "idle",
    "running",
    "paused",
    "offline",
    "retrying",
    "blocked",
    "error",
  ]),
  blocker: z.string().nullable(),
  paused_until: z.string().nullable(),
  last_success_at: z.string().nullable(),
  last_attempt_at: z.string().nullable(),
  next_attempt_at: z.string().nullable(),
  pending_outbox_count: z.number(),
  dead_letter_outbox_count: z.number(),
  unresolved_conflict_count: z.number(),
  media_pending_count: z.number(),
  media_failed_count: z.number(),
  media_download_pending_count: z.number(),
  media_download_failed_count: z.number(),
  consecutive_failures: z.number(),
  last_error: SyncWorkerErrorSchema.nullable(),
});

/** Event emitted by the Rust sync worker on every status change. */
export const SYNC_WORKER_STATUS_EVENT = "sync-worker-status";

export async function getSyncWorkerStatus(): Promise<SyncWorkerStatus> {
  try {
    const result = await invokeSilent<unknown>("get_sync_worker_status");
    return SyncWorkerStatusSchema.parse(result) as SyncWorkerStatus;
  } catch (err) {
    throw formatDecodeError("get_sync_worker_status", err);
  }
}

export const MediaFileStateSchema = z.object({
  relativePath: z.string(),
  state: z.enum(["available", "pending", "failed", "missing"]),
  lastError: z.string().nullable(),
  attemptCount: z.number(),
});

/** Whether the files at these paths are on this device or still coming from another device. */
export async function getMediaFileStates(relativePaths: string[]): Promise<MediaFileState[]> {
  if (relativePaths.length === 0) return [];
  try {
    const result = await invokeSilent<unknown>("get_media_file_states", { relativePaths });
    return z.array(MediaFileStateSchema).parse(result) as MediaFileState[];
  } catch (err) {
    throw formatDecodeError("get_media_file_states", err);
  }
}

/** Queue a failed download again; returns how many downloads were queued (0: nothing to do). */
export async function retryMediaDownload(relativePath: string): Promise<number> {
  return z.number().parse(await invoke<unknown>("retry_media_download", { relativePath }));
}

/** Ask the worker to sync now (it resets its retry delay). */
export async function runSyncNow(): Promise<void> {
  await invoke<null>("run_sync_now");
}

/** Pause sync on this device; returns the end of the pause (UTC). */
export async function pauseSync(minutes: number): Promise<string> {
  return z.string().parse(await invoke<unknown>("pause_sync", { minutes }));
}

export async function resumeSync(): Promise<void> {
  await invoke<null>("resume_sync");
}

/** Tell the worker the network is back (browser `online` event). */
export async function reportNetworkOnline(): Promise<void> {
  await invokeSilent<null>("report_network_online");
}
