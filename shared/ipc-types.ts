import type { P } from "@shared/rbac/permissions.generated";
// IPC contract types shared between src/ (frontend) and the Tauri command layer.
// Types defined here must be kept in sync with Rust structs in src-tauri/src/.

export interface HealthCheckResponse {
  /** `ok` when the database answered the health probe, `degraded` otherwise. */
  status: "ok" | "degraded";
  version: string;
  /** The database answered a `SELECT 1` within 2 s. */
  db_connected: boolean;
  /** Round trip of that probe (ms), when it answered. */
  db_latency_ms?: number | null;
  /** Why it did not answer: `DB_TIMEOUT` or `DB_ERROR`. */
  db_error_code?: "DB_TIMEOUT" | "DB_ERROR" | null;
  locale: string;
}

// â”€â”€â”€ Startup Events â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type StartupStage =
  | "db_ready"
  | "migrations_complete"
  | "entitlement_cache_loaded"
  | "ready"
  | "failed"
  /** Encrypted database key missing/wrong: UI asks for the recovery key. */
  | "database_key_required"
  /**
   * The installed update could not update the database: the pre-update backup is staged and
   * the UI offers to reinstall `from_version` (master plan Phase 5.5).
   */
  | "update_rollback_required";

/** Payload of the `startup_event` Tauri event (`StartupEvent` in src-tauri/src/startup.rs). */
export type StartupEvent =
  | { stage: "db_ready" | "entitlement_cache_loaded" | "ready" }
  | { stage: "migrations_complete"; applied: number }
  | { stage: "failed" | "database_key_required"; reason: string }
  | {
      stage: "update_rollback_required";
      from_version: string;
      to_version: string;
      reason: string;
      /** The pre-update backup could not be verified: nothing was restored, no reinstall offered. */
      backup_refusal: string | null;
    };

// â”€â”€â”€ App Info â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AppInfoResponse {
  version: string;
  build_mode: "debug" | "release";
  os: string;
  arch: string;
  app_name: string;
  default_locale: string;
}

// â”€â”€â”€ Task Status â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type TaskStatusKind = "running" | "cancelled" | "finished";

export interface TaskStatusEntry {
  id: string;
  status: TaskStatusKind;
}

// â”€â”€â”€ Shutdown â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// shutdown_app â€” no response type; the Rust command calls app.exit(0).

// â”€â”€â”€ Auth & Session â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface SessionInfo {
  is_authenticated: boolean;
  is_locked: boolean;
  user_id: number | null;
  username: string | null;
  display_name: string | null;
  is_admin: boolean | null;
  force_password_change: boolean | null;
  expires_at: string | null;
  last_activity_at: string | null;
  /** Minutes without user input before the session locks (session policy at sign-in). */
  idle_timeout_minutes?: number | null;
  password_expires_in_days: number | null;
  pin_configured: boolean | null;
  tenant_id?: string | null;
  token_tenant_id?: string | null;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  session_info: SessionInfo;
}

/** Pre-login helpdesk contact for admin-assisted password recovery (no user ids). */
export interface PasswordRecoveryContact {
  display_name: string;
  email: string | null;
  phone: string | null;
}

export interface AdminSetUserPasswordInput {
  user_id: number;
  /** When omitted, the backend generates a policy-compliant temporary password. */
  temporary_password?: string | null;
}

export interface AdminSetUserPasswordResult {
  temporary_password: string;
}

// â”€â”€â”€ RBAC â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface PermissionRecord {
  name: string;
  description: string;
  category: string;
  is_dangerous: boolean;
  requires_step_up: boolean;
}

export interface StepUpRequest {
  password: string;
}

export interface StepUpResponse {
  success: boolean;
  expires_at: string;
}

// â”€â”€â”€ Device Trust â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface DeviceTrustStatus {
  device_fingerprint: string;
  is_trusted: boolean;
  is_revoked: boolean;
  /** Canonical label aligned with License Enforcement (`trusted`/`untrusted`/`revoked`). */
  trust_state: string;
  offline_allowed: boolean;
  offline_hours_remaining: number | null;
  device_label: string | null;
  trusted_at: string | null;
  offline_denial_code?: string | null;
  offline_denial_message?: string | null;
}

export interface ActivationPolicySnapshot {
  fingerprint_max_drift: number;
  grace_hours: number;
  offline_allowed_states: string[];
  reconnect_revocation_blocking: boolean;
}

export interface ApplyMachineActivationInput {
  contract_id: string;
  machine_id: string;
  slot_assignment_id: string;
  slot_number: number;
  slot_limit: number;
  trust_score: number;
  vps_version: number;
  response_nonce: string;
  issued_at: string;
  expires_at: string;
  offline_grace_until: string;
  revocation_state: "active" | "pending_revocation" | "revoked" | string;
  revocation_reason?: string | null;
  anchor_hashes_json: string;
  policy_snapshot_json: string;
}

export interface MachineActivationStatus {
  contract_id: string | null;
  machine_id: string | null;
  slot_assignment_id: string | null;
  slot_number: number | null;
  slot_limit: number | null;
  trust_score: number | null;
  revocation_state: string;
  issued_at: string | null;
  expires_at: string | null;
  offline_grace_until: string | null;
  drift_score: number;
  drift_within_tolerance: boolean;
  denial_code: string | null;
  denial_message: string | null;
}

export interface MachineActivationApplyResult {
  contract_id: string;
  trusted_binding: boolean;
  drift_score: number;
  slot_assignment_consistent: boolean;
  replay_rejected: boolean;
}

export interface OfflineActivationDecision {
  allowed: boolean;
  denial_code: string | null;
  denial_message: string | null;
  requires_online_reconnect: boolean;
  grace_hours_remaining: number | null;
}

export interface ActivationLineageRecord {
  id: string;
  event_code: string;
  contract_id: string | null;
  slot_assignment_id: string | null;
  detail_json: string;
  occurred_at: string;
  actor_user_id: number | null;
}

export interface MachineActivationDiagnostics {
  status: MachineActivationStatus;
  last_reconnect_at: string | null;
  last_revocation_applied_at: string | null;
  lineage: ActivationLineageRecord[];
  runbook_links: string[];
}

export interface RotateActivationSecretInput {
  reason: string;
}

export interface RotateActivationSecretResult {
  rotated: boolean;
  rotated_at: string;
  reason: string;
}

export interface RebindMachineActivationInput {
  reason: string;
}

export interface RebindMachineActivationResult {
  previous_contract_id: string | null;
  rebind_required: boolean;
  rebind_requested_at: string;
  reason: string;
}

export interface LicenseRejectionReason {
  code: string;
  message: string;
  source: string;
}

export interface LicenseEnforcementDecision {
  permission: string;
  capability_class: string;
  allowed: boolean;
  degraded_to_read_only: boolean;
  reason: LicenseRejectionReason | null;
  entitlement_state: string;
  activation_state: string;
  trust_state: string;
}

export interface LicenseStatusView {
  entitlement_state: string;
  /** Product activation status (onboarding claim). */
  activation_state: string;
  /** Machine-activation contract revocation state. */
  machine_activation_state: string;
  trust_state: string;
  license_edition: string | null;
  entitlement_tier: string | null;
  envelope_id: string | null;
  /** Issuer of the active envelope's signing key (target of compromise responses). */
  envelope_issuer: string | null;
  /** Signing key of the active envelope (target of compromise responses). */
  envelope_key_id: string | null;
  verification_result: string | null;
  policy_sync_pending: boolean;
  pending_local_writes: number;
  last_admin_action: string | null;
  last_admin_action_at: string | null;
  actionable_message: string;
  recovery_paths: string[];
  recent_traces: LicenseTraceEvent[];
}

export interface ApplyAdminLicenseActionInput {
  action: "suspend" | "revoke" | "reactivate" | string;
  reason: string;
  expected_entitlement_state?: string | null;
  expected_activation_state?: string | null;
}

export interface ApplyAdminLicenseActionResult {
  action_id: string;
  action: string;
  applied_at: string;
  entitlement_state_after: string;
  activation_state_after: string;
  pending_local_writes: number;
  queued_local_writes: boolean;
}

export interface LicenseTraceEvent {
  id: string;
  correlation_id: string;
  event_type: string;
  source: string;
  subject_type: string;
  subject_id: string | null;
  reason_code: string | null;
  outcome: string;
  occurred_at: string;
  payload_hash: string;
  previous_hash: string | null;
  event_hash: string;
}

export interface ApplyLicensingCompromiseResponseInput {
  issuer: string;
  key_id: string;
  reason: string;
  force_revocation: boolean;
}

export interface ApplyLicensingCompromiseResponseResult {
  issuer: string;
  key_id: string;
  policy_sync_pending: boolean;
  forced_revocation: boolean;
  applied_at: string;
}

export type VpsApiFamily = "license" | "sync" | "updates" | "admin" | "relay";

export type VpsAuthBoundary = "tenant_runtime" | "vendor_admin";

export interface VpsContractError {
  family: VpsApiFamily;
  code: string;
  message: string;
  http_status: number;
  retryable: boolean;
}

export interface VpsRouteContract {
  family: VpsApiFamily;
  owner: string;
  route_prefix: string;
  version: "v1" | string;
  required_boundary: VpsAuthBoundary;
  tenant_scope: "required" | "not_allowed";
  required_permissions: string[];
  idempotency_required: boolean;
  replay_guard_required: boolean;
}

export interface VpsRequestContext {
  correlation_id: string;
  api_version: "v1" | string;
  auth_boundary: VpsAuthBoundary;
  actor_id: string;
  tenant_id: string | null;
  token_tenant_id: string | null;
  permissions: string[];
  idempotency_key: string | null;
  request_nonce: string | null;
  checkpoint_token: string | null;
}

export interface VpsPolicyDeliveryPayload {
  entitlement_state: string;
  offline_grace_until: string | null;
  trusted_device_policy: string;
  rollout_channel: string;
  urgent_notice: string | null;
}

export interface VpsLicenseHeartbeatRequest {
  contract_family: "license";
  api_version: "v1" | string;
  machine_id: string;
  idempotency_key: string;
  request_nonce: string;
  checkpoint_token: string | null;
}

export interface VpsLicenseHeartbeatResponse {
  correlation_id: string;
  policy: VpsPolicyDeliveryPayload;
  server_time: string;
}

export interface VpsSyncPushRequest {
  contract_family: "sync";
  api_version: "v1" | string;
  checkpoint_token: string | null;
  idempotency_key: string;
}

export interface VpsSyncPushResponse {
  correlation_id: string;
  checkpoint_token: string | null;
  acknowledged_idempotency_keys: string[];
}

export interface VpsAdminMutationRequest {
  contract_family: "admin";
  api_version: "v1" | string;
  action: string;
  idempotency_key: string;
}

export type VendorConsolePermission =
  | typeof P.CONSOLE_VIEW
  | typeof P.CUSTOMER_MANAGE
  | typeof P.ENTITLEMENT_MANAGE
  | typeof P.SYNC_OPERATE
  | typeof P.ROLLOUT_MANAGE
  | typeof P.PLATFORM_OBSERVE
  | typeof P.AUDIT_VIEW;

/** Typed admin mutation envelope; server ignores client permission claims. */
export interface VendorAdminMutationEnvelope {
  contract_family: "admin";
  api_version: "v1" | string;
  action: string;
  idempotency_key: string;
  correlation_id?: string;
  _client_claimed_permissions?: VendorConsolePermission[];
}

export type VendorAdminMfaAuditKind =
  | "login_success"
  | "login_failure"
  | "mfa_challenge_shown"
  | "mfa_success"
  | "mfa_failure"
  | "step_up_prompted"
  | "step_up_satisfied"
  | "privileged_action_denied"
  | "privileged_action_committed"
  | "refresh_rotated"
  | "logout";

export interface VendorAdminMfaAuditEvent {
  kind: VendorAdminMfaAuditKind;
  correlation_id: string;
  actor_id: string;
  route: string;
  detail_code: string;
}

export type EntitlementLifecycleState = "active" | "grace" | "expired" | "suspended" | "revoked";

export type EntitlementLifecycleAction =
  | "issue"
  | "renew"
  | "suspend"
  | "revoke"
  | "emergency_lock"
  | "resume_from_suspension";

export type VendorUpdateChannel = "stable" | "pilot" | "internal";

export interface SignedClaimPreviewV1 {
  schema_version: number;
  tenant_id: string;
  tier: string;
  machine_slots: number;
  offline_grace_hours: number;
  update_channel: VendorUpdateChannel;
  valid_from_rfc3339: string;
  valid_until_rfc3339: string;
  feature_flags_digest: string;
  capabilities_digest: string;
  issuer: string;
  key_id: string;
  payload_sha256: string;
  signature_alg: string;
}

export type DestructiveEntitlementAction =
  | "revocation"
  | "immediate_expiry"
  | "machine_slot_reduction";

export interface AuditableApprovalContextV1 {
  actor_id: string;
  second_actor_id?: string;
  reason_code: string;
  free_text_rationale: string;
  previous_claim_snapshot_sha256: string;
  correlation_id: string;
}

export type HeartbeatFreshness = "live" | "stale" | "unknown";

export interface MachineActivationRowV1 {
  machine_id: string;
  tenant_id: string;
  last_heartbeat_rfc3339: string | null;
  app_version: string | null;
  trusted_device: boolean;
  activation_source: string;
  anomaly_flags: string[];
  heartbeat_freshness: HeartbeatFreshness;
}

export interface OfflinePolicyControlsV1 {
  grace_hours: number;
  trust_revocation_disconnects_immediately: boolean;
  reconnect_requires_fresh_heartbeat: boolean;
}

export interface BulkEntitlementOperationRequestV1 {
  dry_run: boolean;
  tenant_ids: string[];
  target_channel?: VendorUpdateChannel;
  expected_lineage_version_by_tenant: [string, number][];
}

export interface BulkFailureRow {
  tenant_id: string;
  code: string;
  message: string;
}

export interface BulkEntitlementOperationResultV1 {
  dry_run: boolean;
  would_affect_count: number;
  failures: BulkFailureRow[];
}

export interface OptimisticConcurrencyV1 {
  resource_id: string;
  expected_version: number;
}

// ─── Vendor ops console: sync / rollout / platform health (aligns with vps::sync_rollout_platform_ops) ───

export type SyncHealthSeverityV1 = "info" | "warn" | "critical";

export interface TenantSyncHealthRowV1 {
  tenant_id: string;
  lag_seconds: number;
  checkpoint_age_seconds: number;
  rejection_rate_bps: number;
  retry_pressure: number;
  dead_letter_count: number;
  severity: SyncHealthSeverityV1;
}

export interface SyncFailureDrillDownRowV1 {
  batch_id: string;
  entity_type: string;
  failure_reason_code: string;
  idempotency_key: string;
  last_attempt_rfc3339: string;
  attempt_count: number;
}

export type RepairQueueActionV1 = "replay" | "requeue" | "acknowledge" | "escalate";

export interface RepairQueueItemV1 {
  item_id: string;
  tenant_id: string;
  queue_kind: string;
  severity: SyncHealthSeverityV1;
  summary: string;
  recommended_action: RepairQueueActionV1;
}

export interface HeartbeatPolicyAnomalyV1 {
  tenant_id: string;
  machine_id: string;
  anomaly_code: string;
  detected_at_rfc3339: string;
}

export type RolloutGovernanceStateV1 = "active" | "paused" | "recalled";

export interface CohortRolloutStageV1 {
  channel: string;
  cohort_label: string;
  tenant_count: number;
  machine_count: number;
  governance: RolloutGovernanceStateV1;
  paused_at_rfc3339: string | null;
}

export interface RolloutImpactPreviewV1 {
  release_id: string;
  affected_tenants: number;
  affected_machines: number;
  entitlement_channel_ok: boolean;
  known_blockers: string[];
}

export type RolloutFailureCategoryV1 =
  | "download"
  | "signature_verification"
  | "migration"
  | "post_deploy_heartbeat";

export interface RolloutDiagnosticsBucketV1 {
  category: RolloutFailureCategoryV1;
  count_24h: number;
  last_event_rfc3339: string | null;
  sample_correlation_ids: string[];
}

export type PlatformServiceKindV1 =
  | "api"
  | "workers"
  | "postgresql"
  | "redis"
  | "object_storage"
  | "admin_ui";

export interface PlatformServiceStatusV1 {
  service: PlatformServiceKindV1;
  severity: SyncHealthSeverityV1;
  detail: string;
}

export interface InfrastructurePressureV1 {
  metric_code: string;
  value: number;
  unit: string;
  threshold_hint: string;
  trend: string;
}

export type OpsAlertStateV1 = "open" | "acknowledged" | "resolved";

export interface IncidentDrillThroughRefsV1 {
  tenant_id_hint?: string;
  sync_batch_id?: string;
  rollout_release_id?: string;
  correlation_id?: string;
}

export interface OpsAlertV1 {
  alert_id: string;
  title: string;
  severity: SyncHealthSeverityV1;
  state: OpsAlertStateV1;
  owner_actor_id: string | null;
  acknowledged_at_rfc3339: string | null;
  notes: string[];
  drill_refs: IncidentDrillThroughRefsV1;
}

// ─── Vendor audit, support, hardening (aligns with vps::audit_support_hardening) ───

export type VendorAdminAuditActionCategoryV1 =
  | "auth_session"
  | "entitlement"
  | "machine"
  | "sync_repair"
  | "rollout_intervention"
  | "platform_override"
  | "support_intervention";

export interface AuditEntityRefsV1 {
  tenant_id?: string;
  entitlement_id?: string;
  machine_id?: string;
  sync_batch_id?: string;
  release_id?: string;
  incident_id?: string;
  support_ticket_id?: string;
}

export interface VendorAdminAuditRecordV1 {
  record_id: string;
  sequence: number;
  occurred_at_rfc3339: string;
  actor_id: string;
  action_code: string;
  action_category: VendorAdminAuditActionCategoryV1;
  correlation_id: string;
  scope_tenant_id: string | null;
  before_snapshot_sha256: string | null;
  after_snapshot_sha256: string | null;
  payload_canonical_sha256: string;
  chain_prev_hash: string | null;
  record_integrity_sha256: string;
  reason_code: string | null;
  approval_correlation_id: string | null;
  entity_refs: AuditEntityRefsV1;
}

export type SupportTicketStateV1 =
  | "new"
  | "triaged"
  | "waiting_for_vendor"
  | "waiting_for_customer"
  | "resolved"
  | "closed";

export interface SupportTicketV1 {
  ticket_id: string;
  tenant_id: string;
  state: SupportTicketStateV1;
  severity: SyncHealthSeverityV1;
  affected_module: string;
  sync_status_hint: string;
  app_version_reported: string;
  linked_incident_ids: string[];
  linked_audit_record_ids: string[];
  sla_due_rfc3339: string | null;
  created_at_rfc3339: string;
}

export interface DiagnosticArtifactRefV1 {
  logical_path: string;
  sha256: string;
  kind: string;
}

export interface DiagnosticBundleManifestV1 {
  bundle_id: string;
  created_at_rfc3339: string;
  redaction_profile: string;
  artifacts: DiagnosticArtifactRefV1[];
}

export interface OfflineTicketReconciliationRowV1 {
  desktop_queue_id: string;
  vendor_ticket_id: string | null;
  sync_state: string;
  duplicate_of: string | null;
}

export type IncidentRunbookIdV1 =
  | "heartbeat_outage"
  | "sync_backlog_surge"
  | "failed_rollout"
  | "storage_pressure"
  | "key_rotation";

export interface IncidentRunbookEntryV1 {
  runbook_id: IncidentRunbookIdV1;
  title: string;
  summary: string;
  first_steps: string[];
}

export type ComplianceExportKindV1 =
  | "entitlement_history"
  | "machine_state_timeline"
  | "rollout_actions"
  | "support_resolution_chronology";

export interface AuditReadinessCheckItemV1 {
  code: string;
  description: string;
  passed: boolean;
}

export type VpsMirrorQueueKind =
  | "push_ingestion"
  | "pull_materialization"
  | "restore_preparation"
  | "replay_repair"
  | "conflict_review"
  | "dead_letter";

export type VpsMirrorRecordClass =
  | "append_only_event"
  | "governed_snapshot"
  | "mutable_operational";

export interface VpsTenantProvisioningPlan {
  tenant_id: string;
  schema_name: string;
  baseline_migrations: string[];
  required_invariants: string[];
}

export interface VpsMirrorQueueJob {
  job_id: string;
  tenant_id: string;
  target_schema: string;
  queue_kind: VpsMirrorQueueKind;
  idempotency_key: string;
  checkpoint_token: string | null;
  record_class: VpsMirrorRecordClass;
  merge_key: string;
  local_row_version: number;
  incoming_row_version: number;
  attempt: number;
  injected_failure_code: string | null;
}

export interface VpsMirrorWorkerConfig {
  max_batch_size: number;
  max_retry_attempts: number;
  tenant_fairness_quantum: number;
  tenant_lag_alert_threshold: number;
}

export interface VpsMirrorWorkerMetrics {
  queue_depth_by_kind: Record<string, number>;
  retry_count: number;
  dead_letter_count: number;
  conflict_queue_count: number;
  per_tenant_processed: Record<string, number>;
  per_tenant_lag: Record<string, number>;
}

// VPS object storage / backups (control plane + tenant mirror)

export type VpsDeploymentEnvironment = "dev" | "staging" | "pilot" | "prod";

export type VpsObjectCategory = "updates" | "backups" | "restore-bundles" | "support";

export type VpsStorageDataClass =
  | "rollout_ephemeral"
  | "backup_operational"
  | "compliance_archive"
  | "support_export";

export interface VpsObjectStorageObjectKey {
  full_key: string;
  environment: VpsDeploymentEnvironment;
  category: VpsObjectCategory;
  data_class: VpsStorageDataClass;
}

export interface VpsObjectStorageSecretRef {
  ref_kind: string;
  ref_name: string;
}

export interface VpsBackupManifestPart {
  object_key: string;
  sha256: string;
  byte_length: number;
}

export interface VpsBackupManifestV1 {
  manifest_version: number;
  snapshot_id: string;
  created_at_rfc3339: string;
  environment: string;
  payload_sha256: string;
  parts: VpsBackupManifestPart[];
}

export type VpsBackupScope =
  | { kind: "control_plane" }
  | { kind: "tenant_mirror"; tenant_id: string };

export type VpsBackupVerifyStatus = "pending" | "verified" | "failed";

export interface VpsBackupCatalogRecord {
  snapshot_id: string;
  scope: VpsBackupScope;
  started_at_rfc3339: string;
  completed_at_rfc3339: string | null;
  sha256_manifest: string;
  encryption_context: string;
  retention_class: VpsStorageDataClass;
  verify_status: VpsBackupVerifyStatus;
  pitr_wal_archive_ok: boolean | null;
}

export interface VpsQueueHealthSnapshot {
  max_sync_queue_depth_threshold: number;
  current_max_depth: number;
}

export interface VpsRestoreRunbook {
  title: string;
  scope: string;
  prerequisites: string[];
  rpo_hours: number;
  rto_hours: number;
  steps: string[];
}

export interface VpsPostRestoreValidationChecklist {
  entitlement_heartbeat_ok: boolean;
  sync_checkpoint_continuous: boolean;
  admin_audit_read_ok: boolean;
  update_manifest_integrity_ok: boolean;
}

export interface VpsRestoreDrillEvidence {
  drill_id: string;
  drill_type: string;
  started_at_rfc3339: string;
  completed_at_rfc3339: string;
  seconds_to_restore: number;
  checklist: VpsPostRestoreValidationChecklist;
  residual_issues: string[];
}

// VPS deployment observability and recovery (PRD section 16)

export type VpsComposeServiceRole =
  | "nginx_edge"
  | "api"
  | "worker"
  | "postgres"
  | "redis"
  | "admin_ui"
  | "object_storage_sidecar"
  | "observability_agent";

export interface VpsProductionDnsBoundaries {
  tenant_runtime_api_hostname_example: string;
  vendor_admin_console_hostname_example: string;
}

export type VpsNetworkExposureTier =
  | "public_https_edge"
  | "internal_services"
  | "ops_restricted_ssh";

export interface VpsNetworkSegmentRule {
  from_tier: VpsNetworkExposureTier;
  to_tier: VpsNetworkExposureTier;
  allowed: boolean;
  note: string;
}

export type VpsSecretInjectionStrategy =
  | "environment_reference"
  | "runtime_secret_store"
  | "kms_envelope";

export interface VpsSecretHandlingContract {
  strategy: VpsSecretInjectionStrategy;
  reference_var_names: string[];
  forbid_plaintext_in_compose: boolean;
  rotate_after_exposure: boolean;
}

export type VpsDeploymentSizingProfile = "pilot" | "shared_production" | "growth";

export interface VpsResourceSizingHints {
  api_replicas: number;
  worker_replicas: number;
  postgres_cpu_units: number;
  postgres_memory_gb: number;
  redis_memory_gb: number;
  recommended_connection_pool_api: number;
}

export type VpsDeployPreflightKind =
  | "db_migration_readiness"
  | "queue_drain_policy"
  | "artifact_integrity_verified"
  | "secret_refs_resolvable"
  | "slo_baseline_healthy";

export interface VpsDeployPreflightItem {
  kind: VpsDeployPreflightKind;
  description: string;
  blocking: boolean;
}

export interface VpsStructuredLogContractV1 {
  schema_version: number;
  required_fields: string[];
}

export interface VpsControlPlaneSlo {
  slo_id: string;
  description: string;
  target_ratio: number;
  window_days: number;
  metric_keys: string[];
}

export interface VpsSloAlertThreshold {
  slo_id: string;
  alert_window_minutes: number;
  threshold_description: string;
}

export interface VpsTenantHealthIndicators {
  tenant_id: string;
  heartbeat_success_ratio_24h: number;
  sync_queue_lag_ms_p95: number;
  rollout_download_failure_count_24h: number;
  worker_retry_count_24h: number;
  worker_dead_letter_count_24h: number;
  degraded: boolean;
}

export type VpsIncidentSeverity = "sev1" | "sev2" | "sev3" | "sev4";

export interface VpsOnCallRoutingContract {
  severity_map: [VpsIncidentSeverity, string][];
  ack_required_within_minutes: number;
  escalation_note: string;
}

export type VpsRecoveryDrillCategory =
  | "control_plane_metadata_restore"
  | "tenant_mirror_restore"
  | "update_artifact_recovery";

export interface VpsRecoveryValidationEvidence {
  drill_id: string;
  category: VpsRecoveryDrillCategory;
  completed_at_rfc3339: string;
  post_restore: VpsPostRestoreValidationChecklist;
  notes: string;
}

export interface VpsFailureInjectionScenario {
  scenario_id: string;
  title: string;
  operator_response_steps: string[];
}

export interface VpsDeploymentReadinessChecklist {
  dr_drills_evidence_present: boolean;
  failure_scenarios_documented: boolean;
  post_restore_entitlement_sync_validated: boolean;
  cert_and_key_runbooks_acknowledged: boolean;
  all_items_ok: boolean;
}

// â”€â”€â”€ Locale â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface LocalePreference {
  active_locale: string;
  user_locale: string | null;
  tenant_locale: string | null;
  os_locale: string | null;
  supported_locales: string[];
}

// â”€â”€â”€ Settings â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AppSetting {
  id: number;
  setting_key: string;
  setting_scope: string;
  setting_value_json: string;
  category: string;
  setting_risk: "low" | "high";
  validation_status: "valid" | "draft" | "error" | "untested";
  secret_ref_id: number | null;
  last_modified_by_id: number | null;
  last_modified_at: string;
}

export interface PolicySnapshot {
  id: number;
  policy_domain: string;
  version_no: number;
  snapshot_json: string;
  is_active: boolean;
  activated_at: string | null;
  activated_by_id: number | null;
}

export interface PolicyTestResult {
  rule_name: string;
  severity: "pass" | "warn" | "fail";
  /** Stable code (`POLICY_TEST_*`) the screen translates with `params`. */
  code: string;
  params: Record<string, string>;
  /** The server's English text: shown only for a code this version does not know. */
  message: string;
}

export interface SavePolicyDraftPayload {
  domain: string;
  snapshot_json: string;
}

export interface ActivatePolicyPayload {
  domain: string;
  snapshot_id: number;
}

export interface SessionPolicy {
  idle_timeout_minutes: number;
  absolute_session_minutes: number;
  offline_grace_hours: number;
  step_up_window_minutes: number;
  max_failed_attempts: number;
  lockout_minutes: number;
}

export interface SettingsChangeEvent {
  id: number;
  setting_key_or_domain: string;
  change_summary: string;
  old_value_hash: string | null;
  new_value_hash: string | null;
  changed_by_id: number | null;
  /** Display name (or username) of the author. */
  changed_by_name: string | null;
  changed_at: string;
  required_step_up: boolean;
  apply_result: string;
  /** Values before / after (null on events recorded before values were kept). */
  old_value_json: string | null;
  new_value_json: string | null;
}

/** A setting in use, as listed by `get_settings_overview`. */
export interface SettingDefinitionView {
  key: string;
  category: string;
  scope: string;
  kind:
    | "choice"
    | "integer"
    | "decimal"
    | "optional_decimal"
    | "currency"
    | "month"
    | "document_header"
    | "module";
  options: string[];
  /** Bounds of an `integer`, `decimal` or `month` value (a decimal's bounds may be fractional). */
  min: number | null;
  max: number | null;
  /** Value shipped with the application ("Valeur livrée"). */
  shipped_value_json: string;
  current_value_json: string | null;
  differs_from_shipped: boolean;
  /** `section` = edited in its Settings section; `dedicated` = own panel or module screen. */
  editor: "section" | "dedicated";
  risk: "low" | "high";
  required_permission: string;
  /** Stored data depends on the current value: the setting cannot change. */
  locked_reason: string | null;
  last_modified_at: string | null;
  last_modified_by: string | null;
}

/** A currency of Données de référence › Devises (`list_reference_currencies`). */
export interface CurrencyOption {
  code: string;
  /** French name (primary label of the list). */
  label: string;
  label_en: string | null;
  symbol: string | null;
  minor_units: number | null;
  is_active: boolean;
}

export interface SettingsOverview {
  definitions: SettingDefinitionView[];
  /** Roles whose holders may change settings (`adm.settings`). */
  roles_allowed_to_change: string[];
}

// â”€â”€â”€ Notifications â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface NotificationSummary {
  id: number;
  title: string;
  body: string | null;
  category_code: string;
  severity: string;
  delivery_state: string;
  created_at: string;
  read_at: string | null;
  acknowledged_at: string | null;
  action_url: string | null;
  escalation_level: number;
  requires_ack: boolean;
}

export interface NotificationFilterInput {
  delivery_state?: string;
  category_code?: string;
  limit?: number;
  offset?: number;
}

export interface UserPreferenceRow {
  category_code: string;
  label: string;
  is_user_configurable: boolean;
  in_app_enabled: boolean;
  os_enabled: boolean;
  email_enabled: boolean;
  sms_enabled: boolean;
  digest_mode: string;
  muted_until: string | null;
}

export interface NotificationRuleDetail {
  id: number;
  category_code: string;
  category_label: string;
  routing_mode: string;
  requires_ack: boolean;
  dedupe_window_minutes: number;
  quiet_hours_policy_json: string | null;
  escalation_policy_id: number | null;
  escalation_policy_name: string | null;
  is_active: boolean;
}

export interface NotificationCategory {
  id: number;
  code: string;
  label: string;
  default_severity: string;
  default_requires_ack: boolean;
  is_user_configurable: boolean;
}

// â”€â”€â”€ Archive â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ArchiveFilterInput {
  source_module?: string;
  archive_class?: string;
  legal_hold?: boolean;
  search_text?: string;
  date_from?: string;
  date_to?: string;
  limit?: number;
  offset?: number;
}

export interface ArchiveItemSummary {
  id: number;
  source_module: string;
  source_record_id: string;
  archive_class: string;
  source_state: string | null;
  archive_reason_code: string;
  archived_at: string;
  archived_by_id: number | null;
  retention_policy_id: number | null;
  restore_policy: string;
  restore_until_at: string | null;
  legal_hold: boolean;
  checksum_sha256: string | null;
  search_text: string | null;
}

export interface ArchivePayloadRow {
  id: number;
  archive_item_id: number;
  payload_json: unknown;
  workflow_history_json: string | null;
  attachment_manifest_json: string | null;
  config_version_refs_json: string | null;
  payload_size_bytes: number;
}

export interface ArchiveActionRow {
  id: number;
  archive_item_id: number;
  action: string;
  action_by_id: number | null;
  action_at: string;
  reason_note: string | null;
  result_status: string;
}

export interface RetentionPolicy {
  id: number;
  module_code: string;
  archive_class: string;
  retention_years: number;
  purge_mode: string;
  allow_restore: boolean;
  allow_purge: boolean;
  requires_legal_hold_check: boolean;
}

export interface ArchiveItemDetail {
  item: ArchiveItemSummary;
  payload: ArchivePayloadRow | null;
  actions: ArchiveActionRow[];
  retention_policy: RetentionPolicy | null;
  checksum_valid: boolean;
}

export interface RestoreInput {
  archive_item_id: number;
  reason_note: string;
}

export interface ArchiveRestoreResult {
  archive_item_id: number;
  restore_action_id: number;
  message: string;
}

export interface ExportInput {
  archive_item_ids: number[];
  export_reason?: string;
}

export interface ExportedArchivePayload {
  archive_item_id: number;
  source_module: string;
  source_record_id: string;
  archive_class: string;
  payload_json: unknown;
}

export interface ExportPayload {
  items: ExportedArchivePayload[];
}

export interface PurgeInput {
  archive_item_ids: number[];
  purge_reason: string;
}

export interface PurgeBlockedItem {
  archive_item_id: number;
  reason: string;
}

export interface PurgeResult {
  strict_mode: boolean;
  purged_item_ids: number[];
  blocked_items: PurgeBlockedItem[];
}

export interface LegalHoldInput {
  archive_item_id: number;
  enable: boolean;
  reason_note: string;
}

export interface UpdateRetentionInput {
  policy_id: number;
  retention_years?: number;
  purge_mode?: string;
  allow_restore?: boolean;
  allow_purge?: boolean;
  requires_legal_hold_check?: boolean;
}

// ─── Updater ───────────────────────────────────────────────────────────────────

/** Why a check has (or has not) an update (`CheckStatus` in src-tauri/src/updater/mod.rs). */
export type UpdateCheckStatus =
  | "available"
  | "up_to_date"
  /** This build has no updater public key: in-app updates are not set up yet. */
  | "not_configured"
  /** Microsoft Store build: the Store installs updates; the app never downloads one. */
  | "store_managed"
  /** The device is not activated yet: the server cannot tell which releases it may have. */
  | "not_activated"
  /** The update server could not be reached or answered wrongly (details in `message`). */
  | "unreachable";

/** A newer release, or an older signed release after a recall / failed database update. */
export type UpdateKind = "upgrade" | "rollback";

/** Result of `check_for_update` (`UpdateCheckResult` in src-tauri/src/updater/mod.rs). */
export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  available: boolean;
  current_version: string;
  version: string | null;
  /** The catalog release offered; the install names it back with `version` and `kind`. */
  release_id: string | null;
  notes: string | null;
  pub_date: string | null;
  kind: UpdateKind | null;
  mandatory: boolean;
  /** Code: forced_update_floor | emergency | rollback_requested | recalled_version (or unknown). */
  mandatory_reason: string | null;
  /** Optional operator text, shown as plain text. */
  mandatory_message: string | null;
  notes_en: string | null;
  notes_fr: string | null;
  message: string | null;
}

/** Progress sent on the `onProgress` channel while installing. */
export type UpdateProgressEvent =
  | { event: "backing_up" }
  | { event: "restoring_backup" }
  | { event: "downloading"; downloaded_bytes: number; total_bytes: number | null }
  | { event: "installing" };

/** Why an install was not started (`InstallRefusal` in src-tauri/src/updater/mod.rs). */
export type InstallRefusal =
  | { code: "rollback_backup_missing" }
  /** The pre-update backup is there but changed since it was taken (checksum mismatch). */
  | { code: "rollback_backup_changed" }
  /** A database restore is staged for the next start: restart Maintafox before updating. */
  | { code: "restore_pending" }
  | { code: "rollback_refused" }
  | { code: "rollback_unsynced_changes"; count: number }
  | { code: "update_withdrawn" };

/** Result of `install_pending_update` / `reinstall_previous_version`. */
export type InstallOutcome =
  /** The installer runs; the application process exits and restarts. */
  { outcome: "restarting" } | { outcome: "refused"; refusal: InstallRefusal };

export type UpdateJournalState =
  | "installing"
  | "completed"
  | "rollback_required"
  | "rolled_back"
  | "install_not_completed";

/** The last in-app update's journal (`UpdateJournalView` in src-tauri/src/updater/mod.rs). */
export interface UpdateJournalView {
  state: UpdateJournalState;
  kind: UpdateKind;
  from_version: string;
  to_version: string;
  failure: string | null;
  /** Why the rollback after a failed database update was refused (kept for support). */
  rollback_refusal: string | null;
  /** The version the server's refusal named as allowed instead (information only, never installed). */
  rollback_allowed_version: string | null;
  /** Why the pre-update backup was not restored (missing, no checksum, changed): no reinstall. */
  backup_refusal: string | null;
  notice_acknowledged: boolean;
}

/** The offer the administrator confirmed (`ConfirmedOffer` in src-tauri/src/updater/mod.rs). */
export interface ConfirmedUpdateOffer {
  version: string;
  kind: UpdateKind;
  release_id: string;
}

// â”€â”€â”€ Diagnostics â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface IntegrityIssue {
  code: string;
  description: string;
  is_auto_repairable: boolean;
  subject: string;
}

export interface IntegrityReport {
  is_healthy: boolean;
  is_recoverable: boolean;
  issues: IntegrityIssue[];
  seed_schema_version: number | null;
  domain_count: number;
  value_count: number;
}

export interface RamsPresentationSeedInput {
  equipment_id?: number | null;
  months_back?: number | null;
  failure_count?: number | null;
  actor_id?: number | null;
  force?: boolean | null;
}

export interface RamsPresentationSeedReport {
  equipment_id: number;
  skipped: boolean;
  work_orders_created: number;
  failure_events_count: number;
  exposure_hours: number | null;
  weibull_beta: number | null;
  weibull_eta: number | null;
  weibull_adequate: boolean;
  markov_model_id: number | null;
  warnings: string[];
  errors: string[];
}

export interface DiagnosticsAppInfo {
  app_version: string;
  os_name: string;
  os_version: string;
  arch: string;
  db_schema_version: number;
  active_locale: string;
  sync_status: string;
  uptime_seconds: number;
}

export interface SupportBundle {
  generated_at: string;
  app_info: DiagnosticsAppInfo;
  log_lines: string[];
  collection_warnings: string[];
  runbook_links?: string[];
}

// â”€â”€â”€ Backup & Restore â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** Where scheduled backups go and the last copy outside this PC (L7-03). */
export interface BackupOverview {
  external_dir: string | null;
  external_reachable: boolean;
  app_backup_dir: string;
  last_success_at: string | null;
  last_outside_at: string | null;
  last_outside_path: string | null;
  outside_copy_missing_or_old: boolean;
  outside_copy_max_age_days: number;
}

export interface BackupRunRecord {
  id: number;
  trigger: string;
  status: string;
  output_path: string;
  file_size_bytes: number | null;
  sha256_checksum: string | null;
  encryption_mode: string;
  db_schema_version: number | null;
  started_at: string;
  completed_at: string | null;
  error_message: string | null;
  initiated_by_id: number | null;
}

/** A file of a covered folder that a backup could not include, and why (backend English text). */
export interface BackupSkippedFile {
  path: string;
  reason: string;
}

export interface BackupRunResult {
  run_id: number;
  output_path: string;
  file_size_bytes: number;
  sha256_checksum: string;
  status: string;
  /** Attachments, photos and documents in the backup, and their total size. */
  file_count: number;
  files_bytes: number;
  skipped_files: BackupSkippedFile[];
}

/** `archive`: database and files (`.mfxbackup`); `database_only`: a backup made before archives. */
export type BackupFormat = "archive" | "database_only";

export interface RestoreTestResult {
  backup_path: string;
  format: BackupFormat;
  integrity_ok: boolean;
  stored_checksum: string | null;
  computed_checksum: string;
  checksum_match: boolean;
  integrity_check_output: string;
  created_at: string | null;
  app_version: string | null;
  database_bytes: number;
  file_count: number;
  files_bytes: number;
  skipped_files: BackupSkippedFile[];
  warnings: string[];
}

/** `backup://progress`: progress of a backup, a check or a restore. */
export interface BackupProgress {
  operation: "backup" | "check" | "restore";
  phase: "database" | "files" | "reading";
  done_bytes: number;
  total_bytes: number;
}

// â”€â”€â”€ Organization â€” Structure Model & Config â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface OrgStructureModel {
  id: number;
  entity_sync_id: string;
  version_number: number;
  status: string;
  description: string | null;
  activated_at: string | null;
  activated_by_id: number | null;
  superseded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrgNodeType {
  id: number;
  entity_sync_id: string;
  structure_model_id: number;
  code: string;
  label: string;
  icon_key: string | null;
  color: string | null;
  depth_hint: number | null;
  can_host_assets: boolean;
  can_own_work: boolean;
  can_carry_cost_center: boolean;
  can_aggregate_kpis: boolean;
  can_receive_permits: boolean;
  is_root_type: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrgRelationshipRule {
  id: number;
  structure_model_id: number;
  parent_type_id: number;
  child_type_id: number;
  min_children: number | null;
  max_children: number | null;
  created_at: string;
  parent_type_label?: string | null;
  child_type_label?: string | null;
}

export interface CreateStructureModelPayload {
  description?: string | null;
}

export interface CreateOrgNodeTypePayload {
  structure_model_id: number;
  code: string;
  label: string;
  icon_key?: string;
  color?: string;
  depth_hint?: number;
  can_host_assets: boolean;
  can_own_work: boolean;
  can_carry_cost_center: boolean;
  can_aggregate_kpis: boolean;
  can_receive_permits: boolean;
  is_root_type: boolean;
}

export interface UpdateOrgNodeTypePayload {
  id: number;
  label?: string;
  icon_key?: string | null;
  color?: string | null;
  depth_hint?: number | null;
  can_host_assets?: boolean;
  can_own_work?: boolean;
  can_carry_cost_center?: boolean;
  can_aggregate_kpis?: boolean;
  can_receive_permits?: boolean;
}

export interface CreateRelationshipRulePayload {
  structure_model_id: number;
  parent_type_id: number;
  child_type_id: number;
  min_children?: number | null;
  max_children?: number | null;
}

// â”€â”€â”€ Organization â€” Equipment Assignment â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface OrgNodeEquipmentRow {
  id: number;
  asset_id_code: string;
  name: string;
  lifecycle_status: string;
  installed_at_node_id: number | null;
  current_node_name: string | null;
}

export interface AssignEquipmentPayload {
  equipment_id: number;
  node_id: number;
}

// â”€â”€â”€ Organization â€” Nodes â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface OrgNode {
  id: number;
  entity_sync_id: string;
  code: string;
  name: string;
  node_type_id: number;
  parent_id: number | null;
  ancestor_path: string;
  depth: number;
  description: string | null;
  cost_center_code: string | null;
  external_reference: string | null;
  status: string;
  effective_from: string | null;
  effective_to: string | null;
  erp_reference: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  row_version: number;
  origin_machine_id: string | null;
  last_synced_checkpoint: string | null;
  structure_model_id: number;
  origin_node_id: number | null;
}

export interface OrgTreeRow {
  node: OrgNode;
  node_type_code: string;
  node_type_label: string;
  can_host_assets: boolean;
  can_own_work: boolean;
  can_carry_cost_center: boolean;
  can_aggregate_kpis: boolean;
  can_receive_permits: boolean;
  child_count: number;
}

export interface OrgNodeResponsibility {
  id: number;
  node_id: number;
  responsibility_type: string;
  person_id: number | null;
  team_id: number | null;
  person_display_name?: string | null;
  team_label?: string | null;
  valid_from: string | null;
  valid_to: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrgEntityBinding {
  id: number;
  node_id: number;
  binding_type: string;
  external_system: string;
  external_id: string;
  is_primary: boolean;
  valid_from: string | null;
  valid_to: string | null;
  created_at: string;
}

export interface CreateOrgNodePayload {
  code: string;
  name: string;
  node_type_id: number;
  /** The structure model this node belongs to. Must match the parent (if provided). */
  structure_model_id: number;
  parent_id?: number | null;
  description?: string | null;
  cost_center_code?: string | null;
  external_reference?: string | null;
  effective_from?: string | null;
  erp_reference?: string | null;
  notes?: string | null;
}

export interface UpdateOrgNodeMetadataPayload {
  node_id: number;
  name?: string;
  description?: string | null;
  cost_center_code?: string | null;
  external_reference?: string | null;
  erp_reference?: string | null;
  notes?: string | null;
  status?: string;
  expected_row_version: number;
}

export interface MoveOrgNodePayload {
  node_id: number;
  new_parent_id?: number | null;
  expected_row_version: number;
  effective_from?: string | null;
}

export interface AssignResponsibilityPayload {
  node_id: number;
  responsibility_type: string;
  person_id?: number | null;
  team_id?: number | null;
  valid_from?: string | null;
  valid_to?: string | null;
}

export interface UpsertOrgEntityBindingPayload {
  node_id: number;
  binding_type: string;
  external_system: string;
  external_id: string;
  is_primary: boolean;
  valid_from?: string | null;
  valid_to?: string | null;
}

// â”€â”€â”€ Organization â€” Designer â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface OrgDesignerNodeRow {
  node_id: number;
  parent_id: number | null;
  ancestor_path: string;
  depth: number;
  code: string;
  name: string;
  status: string;
  row_version: number;
  node_type_id: number;
  node_type_code: string;
  node_type_label: string;
  can_host_assets: boolean;
  can_own_work: boolean;
  can_carry_cost_center: boolean;
  can_aggregate_kpis: boolean;
  can_receive_permits: boolean;
  child_count: number;
  active_responsibility_count: number;
  active_binding_count: number;
  origin_node_id?: number | null;
  structure_model_id?: number;
}

export interface OrgDesignerSnapshot {
  active_model_id: number | null;
  active_model_version: number | null;
  draft_model_id: number | null;
  /** Present when a draft model exists. */
  draft_model_version: number | null;
  /** Which model's nodes are in `nodes` (draft or active). */
  display_model_id: number | null;
  nodes: OrgDesignerNodeRow[];
}

export interface OrgImpactDependencySummary {
  domain: string;
  status: string;
  count: number | null;
  note: string | null;
}

export interface OrgImpactPreview {
  action: "MoveNode" | "DeactivateNode" | "ReassignResponsibility";
  subject_node_id: number;
  affected_node_count: number;
  descendant_count: number;
  active_responsibility_count: number;
  active_binding_count: number;
  blockers: OrgValidationIssue[];
  warnings: OrgValidationIssue[];
  dependencies: OrgImpactDependencySummary[];
}

export interface PreviewOrgChangePayload {
  action: string;
  node_id: number;
  new_parent_id?: number | null;
  responsibility_type?: string | null;
  replacement_person_id?: number | null;
  replacement_team_id?: number | null;
}

// â”€â”€â”€ Organization â€” Governance â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface OrgValidationIssue {
  code: string;
  severity: string;
  message: string;
  related_id: number | null;
  /** Interpolation values for localized UI copy. */
  params?: Record<string, string>;
}

export interface OrgPublishValidationResult {
  model_id: number;
  can_publish: boolean;
  issue_count: number;
  blocking_count: number;
  issues: OrgValidationIssue[];
  remap_count: number;
}

export interface OrgDraftLineageReconcileResult {
  draft_model_id: number;
  cloned_count: number;
}

export interface OrgChangeEvent {
  id: number;
  entity_kind: string;
  entity_id: number | null;
  change_type: string;
  before_json: string | null;
  after_json: string | null;
  preview_summary_json: string | null;
  changed_by_id: number | null;
  changed_at: string;
  requires_step_up: boolean;
  apply_result: string;
}

// â”€â”€â”€ Reference Data â€” Core â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ReferenceDomain {
  id: number;
  code: string;
  name: string;
  structure_type: string;
  /** @deprecated Prefer governance_category for permission decisions. */
  governance_level: string;
  /** A/B/C: system_catalog | operational_dictionary | controlled_catalog */
  governance_category: string;
  /**
   * Who maintains the list. `system`: shipped by Maintafox, hidden from Données de référence and
   * read-only (pickers still list its values). `company`: configured by the plant.
   */
  audience: ReferenceDomainAudience;
  is_extendable: boolean;
  validation_rules_json: string | null;
  created_at: string;
  updated_at: string;
}

export type ReferenceDomainAudience = "system" | "company";

/** A module table (OT types, article families…) listed in the Données de référence tree. */
export interface ReferenceModuleCatalog {
  code: string;
  audience: ReferenceDomainAudience;
}

/** Capability snapshot from governance engine (Manager / Combobox SSOT). */
export interface ReferenceGovernanceCapabilities {
  category: string;
  enforcement_phase: string;
  can_create_value: boolean;
  can_update_value: boolean;
  can_deactivate_value: boolean;
  can_create_draft_set: boolean;
  can_discard_draft_set: boolean;
  can_publish: boolean;
  can_operational_create: boolean;
  is_read_only: boolean;
  requires_analytical_protection: boolean;
  set_status: string | null;
  /** Product-seeded values (`origin: system`) of this domain cannot be edited or deactivated. */
  system_values_locked: boolean;
  /** `system` domains are read-only whatever their category. */
  audience: ReferenceDomainAudience;
}

export interface CreateReferenceDomainPayload {
  code: string;
  name: string;
  structure_type: string;
  governance_level: string;
  governance_category?: string;
  is_extendable?: boolean;
  validation_rules_json?: string | null;
}

export interface UpdateReferenceDomainPayload {
  name?: string;
  structure_type?: string;
  governance_level?: string;
  governance_category?: string;
  is_extendable?: boolean;
  validation_rules_json?: string | null;
}

export interface ReferenceSet {
  id: number;
  domain_id: number;
  version_no: number;
  status: string;
  effective_from: string | null;
  created_by_id: number | null;
  created_at: string;
  published_at: string | null;
}

export interface ReferenceValue {
  id: number;
  set_id: number;
  parent_id: number | null;
  code: string;
  label: string;
  description: string | null;
  sort_order: number | null;
  color_hex: string | null;
  icon_name: string | null;
  semantic_tag: string | null;
  external_code: string | null;
  is_active: boolean;
  metadata_json: string | null;
}

export interface CreateReferenceValuePayload {
  set_id: number;
  parent_id?: number | null;
  code: string;
  label: string;
  description?: string | null;
  sort_order?: number | null;
  color_hex?: string | null;
  icon_name?: string | null;
  semantic_tag?: string | null;
  external_code?: string | null;
  metadata_json?: string | null;
}

/** Operational create into the latest published set (tenant_managed domains only). */
export interface CreateOperationalReferenceValuePayload {
  domain_code: string;
  label: string;
  description?: string | null;
  parent_id?: number | null;
  code?: string | null;
}

export interface UpdateReferenceValuePayload {
  label?: string;
  description?: string | null;
  sort_order?: number | null;
  color_hex?: string | null;
  icon_name?: string | null;
  semantic_tag?: string | null;
  external_code?: string | null;
  metadata_json?: string | null;
}

export interface ReferenceValueMigration {
  id: number;
  domain_id: number;
  from_value_id: number;
  to_value_id: number;
  reason_code: string | null;
  migrated_by_id: number | null;
  migrated_at: string;
}

export interface ReferenceUsageMigrationResult {
  migration: ReferenceValueMigration;
  source_value: ReferenceValue;
  target_value: ReferenceValue;
  remapped_references: number;
  source_deactivated: boolean;
}

// â”€â”€â”€ Reference Data â€” Aliases â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ReferenceAlias {
  id: number;
  reference_value_id: number;
  alias_label: string;
  locale: string;
  alias_type: string;
  is_preferred: boolean;
  created_at: string;
}

export interface CreateReferenceAliasPayload {
  reference_value_id: number;
  alias_label: string;
  locale: string;
  alias_type: string;
  is_preferred?: boolean;
}

export interface UpdateReferenceAliasPayload {
  alias_label?: string;
  locale?: string;
  alias_type?: string;
  is_preferred?: boolean;
}

// â”€â”€â”€ Reference Data â€” Import / Export â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ImportRowMessage {
  category: string;
  severity: string;
  /** Stable code (`REF_IMPORT_*`) and its details; empty on rows checked before the codes. */
  code: string;
  params: Record<string, string>;
  /** The server's sentence: shown when the code cannot be said. */
  message: string;
}

export interface RefImportBatchSummary {
  id: number;
  domain_id: number;
  source_filename: string;
  source_sha256: string;
  status: string;
  total_rows: number;
  valid_rows: number;
  warning_rows: number;
  error_rows: number;
  initiated_by_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface RefImportRow {
  id: number;
  batch_id: number;
  row_no: number;
  raw_json: string;
  normalized_code: string | null;
  validation_status: string;
  messages: ImportRowMessage[];
  proposed_action: string | null;
}

export interface RefImportPreview {
  batch: RefImportBatchSummary;
  rows: RefImportRow[];
}

export interface ImportRowInput {
  code?: string | null;
  label?: string | null;
  description?: string | null;
  parent_code?: string | null;
  sort_order?: number | null;
  color_hex?: string | null;
  icon_name?: string | null;
  semantic_tag?: string | null;
  external_code?: string | null;
  metadata_json?: string | null;
}

export interface RefImportApplyPolicy {
  include_warnings: boolean;
  target_set_id: number;
}

export interface RefImportApplyResult {
  batch: RefImportBatchSummary;
  created: number;
  updated: number;
  skipped: number;
  errored: number;
}

export interface RefExportRow {
  value: ReferenceValue;
  aliases: ReferenceAlias[];
}

export interface RefExportResult {
  domain: ReferenceDomain;
  set: ReferenceSet;
  rows: RefExportRow[];
}

// â”€â”€â”€ Reference Data â€” Search â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ReferenceSearchHit {
  value_id: number;
  code: string;
  label: string;
  matched_text: string;
  match_source: string;
  alias_type: string | null;
  rank: number;
}

// â”€â”€â”€ Reference Data â€” Publish Governance â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ReferencePublishIssue {
  check: string;
  message: string;
  severity: string;
}

export interface ReferencePublishReadiness {
  set_id: number;
  domain_id: number;
  is_ready: boolean;
  is_protected: boolean;
  issues: ReferencePublishIssue[];
  impact_preview_required: boolean;
  impact_preview_available: boolean;
}

export interface ImpactTable {
  table: string;
  column: string;
  count: number;
}

export interface ModuleImpact {
  module: string;
  status: string;
  affected_count: number;
  details: string | null;
  /** Where the affected records are (table and column that use a changed value). */
  tables: ImpactTable[];
}

export interface ReferenceImpactSummary {
  set_id: number;
  domain_id: number;
  domain_code: string;
  /** Codes of the published set that the candidate removes. */
  removed_codes: string[];
  /** Codes that the candidate deactivates. */
  deactivated_codes: string[];
  total_affected: number;
  dimensions: ModuleImpact[];
  computed_at: string;
}

export interface ReferencePublishResult {
  set: ReferenceSet;
  superseded_set_id: number | null;
  readiness: ReferencePublishReadiness;
}

// â”€â”€â”€ Asset â€” Identity & Hierarchy â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface Asset {
  id: number;
  entity_sync_id: string;
  asset_code: string;
  asset_name: string;
  class_id: number | null;
  class_code: string | null;
  class_name: string | null;
  family_code: string | null;
  family_name: string | null;
  subfamily_code: string | null;
  subfamily_name: string | null;
  criticality_value_id: number | null;
  criticality_code: string | null;
  /**
   * The criticality is only read from the old criticality list (no value of the published list
   * yet): shown "à revoir" until a planner sets it.
   */
  criticality_to_review: boolean;
  status_code: string;
  manufacturer: string | null;
  model: string | null;
  serial_number: string | null;
  maintainable_boundary: boolean;
  rams_schedule_reference_value_id: number | null;
  rams_schedule_reference_value_name: string | null;
  rams_utilization_factor: number;
  org_node_id: number | null;
  org_node_name: string | null;
  commissioned_at: string | null;
  decommissioned_at: string | null;
  /** Commercial / warranty data (`YYYY-MM-DD`, tenant currency). */
  purchase_date?: string | null;
  warranty_expiry_date?: string | null;
  replacement_value?: number | null;
  /** Cost centre set on the asset (overrides the location's). */
  cost_center_code?: string | null;
  /** Cost centre of the installation location (nearest org node carrying one). */
  org_cost_center_code?: string | null;
  notes?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  row_version: number;
}

/** Published reference rows for equipment forms (EQUIPMENT.* domains). */
export interface EquipmentTaxonomyOption {
  id: number;
  code: string;
  label: string;
  parent_id: number | null;
  color_hex: string | null;
  /** Product meaning (EQUIPMENT.STATUS: availability tag up / down / not_installed / retired). */
  semantic_tag: string | null;
  is_system: boolean;
}

export interface EquipmentTaxonomyCatalog {
  statuses: EquipmentTaxonomyOption[];
  criticalities: EquipmentTaxonomyOption[];
  classes: EquipmentTaxonomyOption[];
  families: EquipmentTaxonomyOption[];
  subfamilies: EquipmentTaxonomyOption[];
}

export interface AssetHierarchyRow {
  relation_id: number;
  parent_asset_id: number;
  child_asset_id: number;
  relation_type: string;
  effective_from: string | null;
  effective_to: string | null;
}

export interface CreateAssetPayload {
  asset_code: string;
  asset_name: string;
  class_code: string;
  family_code?: string | null;
  subfamily_code?: string | null;
  criticality_code: string;
  status_code: string;
  manufacturer?: string | null;
  model?: string | null;
  serial_number?: string | null;
  maintainable_boundary: boolean;
  rams_schedule_reference_value_id?: number | null;
  rams_utilization_factor?: number | null;
  org_node_id: number;
  commissioned_at?: string | null;
  /** Commercial / warranty data saved with the asset. */
  commercial?: AssetCommercialInput | null;
}

export interface UpdateAssetIdentityPayload {
  asset_name?: string;
  class_code?: string;
  family_code?: string | null;
  subfamily_code?: string | null;
  criticality_code?: string;
  status_code?: string;
  manufacturer?: string | null;
  model?: string | null;
  serial_number?: string | null;
  maintainable_boundary?: boolean;
  rams_schedule_reference_value_id?: number | null;
  rams_utilization_factor?: number;
  commissioned_at?: string | null;
  decommissioned_at?: string | null;
  /** New location, moved in the same save and recorded as a "Déplacé" event. */
  org_node_id?: number;
}

export interface LinkAssetPayload {
  parent_asset_id: number;
  child_asset_id: number;
  relation_type: string;
  effective_from?: string | null;
}

/** "Déplacer le composant" (L2-03): the same asset record goes under another parent. */
export interface MoveAssetComponentPayload {
  asset_id: number;
  /** The new parent; null removes the component to stock. */
  new_parent_asset_id: number | null;
  /** Effective date YYYY-MM-DD; null is today. */
  effective_date: string | null;
  notes: string | null;
  expected_row_version: number;
}

export interface MoveAssetComponentResult {
  ended_relation: AssetHierarchyRow | null;
  new_relation: AssetHierarchyRow | null;
  event: AssetLifecycleEvent;
}

// â”€â”€â”€ Asset â€” Lifecycle â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AssetLifecycleEvent {
  id: number;
  entity_sync_id: string;
  asset_id: number;
  event_type: string;
  event_at: string;
  from_org_node_id: number | null;
  to_org_node_id: number | null;
  from_status_code: string | null;
  to_status_code: string | null;
  from_class_code: string | null;
  to_class_code: string | null;
  related_asset_id: number | null;
  reason_code: string | null;
  notes: string | null;
  approved_by_id: number | null;
  created_by_id: number | null;
  created_at: string;
}

export interface RecordLifecycleEventPayload {
  asset_id: number;
  event_type: string;
  event_at?: string | null;
  from_org_node_id?: number | null;
  to_org_node_id?: number | null;
  from_status_code?: string | null;
  to_status_code?: string | null;
  from_class_code?: string | null;
  to_class_code?: string | null;
  related_asset_id?: number | null;
  reason_code?: string | null;
  notes?: string | null;
  approved_by_id?: number | null;
  /** Row version the person saw (required by a recommission; refused when the asset changed). */
  expected_row_version?: number | null;
}

export interface AssetMeter {
  id: number;
  entity_sync_id: string;
  asset_id: number;
  name: string;
  meter_code: string | null;
  meter_type: string;
  /** Unit of the meter: `reference_values.id` of the governed list MEASURE.UNITS. */
  unit_value_id: number | null;
  /** Symbol of that unit, read from the reference data. */
  unit: string | null;
  current_reading: number;
  last_read_at: string | null;
  expected_rate_per_day: number | null;
  rollover_value: number | null;
  is_primary: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  /** Alarm thresholds: a reading that crosses one raises an intervention request. */
  alert_threshold: number | null;
  critical_threshold: number | null;
  /** "above" (too high crosses) or "below" (too low crosses); null without threshold. */
  threshold_direction: MeterThresholdDirection | null;
}

export type MeterThresholdDirection = "above" | "below";
export type MeterThresholdLevel = "alert" | "critical";

export interface SetMeterThresholdsPayload {
  meter_id: number;
  alert_threshold: number | null;
  critical_threshold: number | null;
  threshold_direction: MeterThresholdDirection | null;
}

export interface CreateAssetMeterPayload {
  asset_id: number;
  name: string;
  meter_code?: string | null;
  meter_type: string;
  /** Unit of the meter: an active unit of MEASURE.UNITS. */
  unit_value_id?: number | null;
  initial_reading?: number | null;
  expected_rate_per_day?: number | null;
  rollover_value?: number | null;
  is_primary?: boolean;
}

export interface MeterReading {
  id: number;
  meter_id: number;
  reading_value: number;
  reading_at: string;
  source_type: string;
  source_reference: string | null;
  quality_flag: string;
  created_by_id: number | null;
  created_by_name: string | null;
  created_at: string;
  entity_sync_id: string;
  is_cancelled: boolean;
  cancel_reason: string | null;
  cancelled_by_name: string | null;
  cancelled_at: string | null;
  /** Intervention request this reading raised by crossing a threshold. */
  raised_request_id: number | null;
  raised_request_code: string | null;
  /** Threshold level the reading crossed. */
  threshold_level: MeterThresholdLevel | null;
  /** On recording: crossed, but a request for this meter and level is still open (its code). */
  open_request_code: string | null;
  /** On recording: crossed, but the request could not be raised (why). */
  threshold_problem: string | null;
}

// ── Technical characteristics per family (L2-07) ──────────────────────────

export type CharacteristicDataType = "number" | "text" | "boolean";

export interface AssetCharacteristic {
  code: string;
  label: string;
  /** Null when the definition in Données de référence does not say. */
  data_type: CharacteristicDataType | null;
  unit_code: string | null;
  unit_symbol: string | null;
  required: boolean;
  definition_problem: string | null;
  value: string | null;
}

export interface AssetCharacteristicSheet {
  asset_id: number;
  family_code: string | null;
  family_label: string | null;
  items: AssetCharacteristic[];
  /** Stored values whose characteristic is no longer in the family's list. */
  unlisted: { code: string; value: string }[];
}

export interface SaveAssetCharacteristicsPayload {
  asset_id: number;
  values: Record<string, string | null>;
}

// ── Repeat failures (L2-09) ───────────────────────────────────────────────

export interface RepeatFailureRule {
  min_failures: number;
  window_days: number;
  since: string;
}

export interface RepeatFailureAsset {
  asset_id: number;
  asset_code: string;
  asset_name: string;
  failure_count: number;
  last_failure_at: string | null;
}

export interface RepeatFailureOverview {
  rule: RepeatFailureRule;
  assets: RepeatFailureAsset[];
}

export interface AssetRepeatFailureStatus {
  asset_id: number;
  rule: RepeatFailureRule;
  failure_count: number;
  last_failure_at: string | null;
  is_repeat_failure: boolean;
  open_action_count: number;
  overdue_action_count: number;
}

export interface FiveWhyAnalysis {
  id: number;
  asset_id: number;
  problem_statement: string;
  why_1: string | null;
  why_2: string | null;
  why_3: string | null;
  why_4: string | null;
  why_5: string | null;
  root_cause: string | null;
  created_by_name: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface SaveFiveWhyPayload {
  id: number | null;
  asset_id: number;
  expected_row_version: number | null;
  problem_statement: string;
  why_1: string | null;
  why_2: string | null;
  why_3: string | null;
  why_4: string | null;
  why_5: string | null;
  root_cause: string | null;
}

export type CorrectiveActionStatus = "open" | "done" | "cancelled";

export interface CorrectiveAction {
  id: number;
  asset_id: number;
  action_text: string;
  owner_personnel_id: number | null;
  owner_name: string | null;
  owner_employee_code: string | null;
  due_date: string | null;
  status: CorrectiveActionStatus;
  completed_at: string | null;
  is_overdue: boolean;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface SaveCorrectiveActionPayload {
  id: number | null;
  asset_id: number;
  expected_row_version: number | null;
  action_text: string;
  owner_personnel_id: number | null;
  due_date: string | null;
  status: CorrectiveActionStatus;
}

export interface MeterReadingWarning {
  delta: number;
  expected_delta: number;
  rate_per_day: number;
  days: number;
  previous_value: number;
  previous_at: string;
}

export interface RecordMeterReadingPayload {
  meter_id: number;
  reading_value: number;
  reading_at?: string | null;
  source_type: string;
  source_reference?: string | null;
  quality_flag?: string;
}

export interface AssetDocumentLink {
  id: number;
  asset_id: number;
  document_ref: string;
  link_purpose: string;
  is_primary: boolean;
  valid_from: string | null;
  valid_to: string | null;
  created_by_id: number | null;
  created_at: string;
}

export interface UpsertDocumentLinkPayload {
  asset_id: number;
  document_ref: string;
  link_purpose: string;
  is_primary?: boolean;
  valid_from?: string | null;
}

/**
 * Tenant document library category code (`library_documents.category`). The categories are the
 * plant's list `DOCUMENT.CATEGORIES` in Données de référence (`list_document_categories`).
 */
export type LibraryDocumentCategory = string;

/** One document category (`list_document_categories`). */
export interface DocumentCategoryOption {
  code: string;
  label: string;
  label_en: string | null;
  /** A category found on stored documents that is not in the list: kept, flagged "à revoir". */
  review_required: boolean;
}

/** Row from `library_documents` (+ equipment join). */
export interface LibraryDocument {
  id: number;
  category: string;
  equipmentId: number | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  title: string;
  fileName: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  uploadedById: number | null;
  uploadedAt: string;
  notes: string | null;
  /** The plant's reference of the document (e.g. "PR-ELEC-012"). */
  documentNumber: string | null;
  /** Revision label as printed on the document. */
  revision: string | null;
  /** Last valid day `YYYY-MM-DD`; null when it never expires. */
  validUntil: string | null;
  /** The version this one replaces; null for a first version. */
  previousVersionId: number | null;
  /** When a newer version replaced this one; null for the current version. */
  supersededAt: string | null;
  /** Who uploaded this version. */
  uploadedByName: string | null;
}

export interface UpdateLibraryDocumentPayload {
  id: number;
  title?: string | null;
  equipmentId?: number | null;
  clearEquipmentLink: boolean;
  /** New category code; omitted keeps it. */
  category?: string | null;
  /** Control fields: omitted keeps the stored value, an empty text clears it. */
  documentNumber?: string | null;
  revision?: string | null;
  validUntil?: string | null;
}

export interface DomainBindingEntry {
  status: "available" | "not_implemented";
  count: number | null;
}

export interface AssetBindingSummary {
  asset_id: number;
  linked_di_count: DomainBindingEntry;
  linked_wo_count: DomainBindingEntry;
  linked_pm_plan_count: DomainBindingEntry;
  linked_failure_event_count: DomainBindingEntry;
  linked_document_count: DomainBindingEntry;
  linked_iot_signal_count: DomainBindingEntry;
  linked_erp_mapping_count: DomainBindingEntry;
  /** Open (non-closed / non-archived) intervention requests — used for decommission blockers. */
  open_di_count: DomainBindingEntry;
  /** Open (non-closed / non-cancelled) work orders — used for decommission blockers. */
  open_wo_count: DomainBindingEntry;
  /** Which "open OT" rule `open_wo_count` counts (`WoOpenRule`). */
  open_wo_rule: string;
}

// â”€â”€â”€ Asset â€” Search â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AssetSearchFilters {
  query?: string | null;
  class_codes?: string[] | null;
  family_codes?: string[] | null;
  status_codes?: string[] | null;
  org_node_ids?: number[] | null;
  include_decommissioned?: boolean;
  limit?: number | null;
  /** KPI strip click-to-filter focus. */
  registry_focus?: "status_down" | "critical_at_risk" | "open_work" | "stale_meters" | null;
  /** Rows to skip (paged registry list). */
  offset?: number | null;
  /** Canonical criticality classes A–D. */
  criticality_codes?: string[] | null;
  /** When true, `org_node_ids` also matches assets installed below those nodes. */
  org_subtree?: boolean | null;
}

export type EquipmentRegistryMetricValueKind = "count" | "percent";
export type EquipmentRegistryMetricTrendSense = "up-good" | "up-bad" | "neutral";

export interface EquipmentRegistryMetricCell {
  semantic_key: string;
  catalog_id: string;
  value: number;
  available: boolean;
  value_kind: EquipmentRegistryMetricValueKind;
  trend_sense: EquipmentRegistryMetricTrendSense;
  active_count?: number | null;
  down_count?: number | null;
  series?: number[] | null;
}

export interface EquipmentRegistryMetricsPayload {
  scoped_total: number;
  cells: EquipmentRegistryMetricCell[];
}

export interface AssetSearchResult {
  id: number;
  entity_sync_id: string;
  asset_code: string;
  asset_name: string;
  class_code: string | null;
  class_name: string | null;
  family_code: string | null;
  family_name: string | null;
  subfamily_code: string | null;
  subfamily_name: string | null;
  criticality_code: string | null;
  /** The criticality only comes from the old criticality list: shown "à revoir". */
  criticality_to_review: boolean;
  status_code: string;
  org_node_id: number | null;
  org_node_name: string | null;
  /** Root → … → node path for picker rows. */
  org_path?: string | null;
  parent_asset_id: number | null;
  parent_asset_code: string | null;
  parent_asset_name: string | null;
  primary_meter_name: string | null;
  primary_meter_reading: number | null;
  primary_meter_unit: string | null;
  primary_meter_last_read_at: string | null;
  external_id_count: number;
  row_version: number;
}

export interface AssetPickerSuggestFilters {
  query?: string | null;
  include_decommissioned?: boolean;
  limit?: number | null;
  /** Empty query: list the whole register when it has at most this many assets (server cap 200). */
  full_list_max?: number | null;
}

export interface AssetPickerSuggestions {
  /** `"recent"` | `"frequent"` | `"register"` | `"search"` */
  mode: string;
  items: AssetSearchResult[];
  /** Pickable assets in the register (empty query only). */
  total: number;
  /** True when `items` is the whole register. */
  complete: boolean;
}

export interface AssetSuggestion {
  id: number;
  asset_code: string;
  asset_name: string;
  status_code: string;
}

export type AssetHistoryEventType =
  | "asset_created"
  | "asset_updated"
  | "decommissioned"
  | "assignment_changed"
  | "location_changed"
  | "org_changed"
  | "parent_changed"
  | "child_changed"
  | "wo_created"
  | "wo_started"
  | "wo_closed"
  | "di_created"
  | "di_closed"
  | "pm_scheduled"
  | "pm_executed"
  | "inspection_recorded"
  | "failure_recorded"
  | "meter_reading"
  | "document_linked"
  | "photo_added"
  | "history_imported";

export interface AssetHistoryEventRef {
  entity_type:
    | "asset"
    | "wo"
    | "di"
    | "pm"
    | "inspection"
    | "document"
    | "photo"
    | "history_record";
  entity_id: number | null;
  entity_code: string | null;
  route_hint: string | null;
}

export interface AssetHistoryEvent {
  id: string;
  asset_id: number;
  event_type: AssetHistoryEventType;
  occurred_at: string;
  title: string;
  description: string | null;
  actor_label: string | null;
  duration_minutes: number | null;
  status_label: string | null;
  metadata: Record<string, string | number | boolean | null>;
  ref: AssetHistoryEventRef | null;
}

/** Failure coding of an imported maintenance history record (L7-30). */
export interface WoHistoryCodingInput {
  record_id: number;
  expected_row_version: number;
  failure_mode_id: number | null;
  failure_cause_id: number | null;
  failure_mechanism_id: number | null;
  detection_method_id: number | null;
  failure_effect_id: number | null;
}

export interface WoHistoryCodingSaved {
  record_id: number;
  row_version: number;
}

export interface AssetHistorySummary {
  asset_id: number;
  created_at: string | null;
  /** Commissioning date: the start of the asset's service life. */
  commissioned_at: string | null;
  /** Days in service since `commissioned_at`; null while it is not filled in. */
  age_days: number | null;
  wo_count: number;
  pm_count: number;
  failure_count: number;
  /** Operational availability (%) of the last 12 months, as on the RAMS screens; null when not given. */
  availability_percent: number | null;
  /** End of the period that availability covers. */
  availability_period_end: string | null;
  /** When an asset followed for less than 90 days gets its availability. */
  availability_available_from: string | null;
}

export type AssetHistoryPeriod = "today" | "last_7_days" | "last_30_days" | "this_year" | "all";

export interface AssetHistoryQuery {
  asset_id: number;
  event_types?: AssetHistoryEventType[] | null;
  period?: AssetHistoryPeriod | null;
  search?: string | null;
  limit?: number | null;
  offset?: number | null;
}

// â”€â”€â”€ Asset â€” Import â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ValidationMessage {
  category: string;
  severity: string;
  message: string;
}

export interface ImportBatchSummary {
  id: number;
  source_filename: string;
  source_sha256: string;
  initiated_by_id: number | null;
  status: string;
  total_rows: number;
  valid_rows: number;
  warning_rows: number;
  error_rows: number;
  created_at: string;
  updated_at: string;
}

export interface ImportPreviewRow {
  id: number;
  row_no: number;
  normalized_asset_code: string | null;
  normalized_external_key: string | null;
  validation_status: string;
  validation_messages: ValidationMessage[];
  proposed_action: string | null;
  raw_json: string;
}

export interface ImportPreview {
  batch: ImportBatchSummary;
  rows: ImportPreviewRow[];
}

export interface ApplyPolicy {
  include_warnings: boolean;
  external_system_code?: string | null;
}

export interface ApplyResult {
  batch: ImportBatchSummary;
  created: number;
  updated: number;
  skipped: number;
  errored: number;
}

// â”€â”€â”€ Inventory (PRD Â§6.8) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ArticleFamily {
  id: number;
  code: string;
  name: string;
  description: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface Warehouse {
  id: number;
  code: string;
  name: string;
  is_active: number;
  created_at: string;
}

export interface StockLocation {
  id: number;
  warehouse_id: number;
  warehouse_code: string;
  code: string;
  name: string;
  is_default: number;
  is_active: number;
  created_at: string;
  updated_at: string;
  row_version: number;
}

export interface CreateWarehouseInput {
  code: string;
  name: string;
}

export interface UpdateWarehouseInput {
  name?: string | null;
  is_active?: boolean | null;
}

export interface CreateStockLocationInput {
  warehouse_id: number;
  code: string;
  name: string;
  is_default?: boolean | null;
}

export interface UpdateStockLocationInput {
  code?: string | null;
  name?: string | null;
  is_default?: boolean | null;
  is_active?: boolean | null;
}

/** Result of inventory valuation policy evaluation (WO part costing, procurement projections). */
export interface ValuationCostResult {
  unit_cost: number;
  currency_value_id: number;
  source_type: string;
  source_ref: string | null;
  effective_at: string;
  is_provisional: boolean;
  confidence: string;
}

export interface InventoryArticle {
  id: number;
  article_code: string;
  article_name: string;
  family_id: number | null;
  family_code: string | null;
  family_name: string | null;
  unit_value_id: number;
  unit_code: string;
  unit_label: string;
  /** Symbol of the stock unit (MEASURE.UNITS). */
  unit_symbol: string;
  criticality_value_id: number | null;
  criticality_code: string | null;
  criticality_label: string | null;
  stocking_type_value_id: number;
  stocking_type_code: string;
  stocking_type_label: string;
  tax_category_value_id: number;
  tax_category_code: string;
  tax_category_label: string;
  procurement_category_value_id: number | null;
  procurement_category_code: string | null;
  procurement_category_label: string | null;
  preferred_warehouse_id: number | null;
  preferred_warehouse_code: string | null;
  preferred_warehouse_name: string | null;
  preferred_location_id: number | null;
  preferred_location_code: string | null;
  preferred_location_name: string | null;
  min_stock: number;
  max_stock: number | null;
  reorder_point: number;
  safety_stock: number;
  manufacturer_name: string | null;
  manufacturer_part_number: string | null;
  oem_part_number: string | null;
  replenishment_policy_code: string | null;
  economic_order_qty: number | null;
  minimum_order_qty: number | null;
  maximum_order_qty: number | null;
  order_multiple_qty: number | null;
  lead_time_days: number | null;
  review_period_days: number | null;
  abc_class_code: string | null;
  xyz_class_code: string | null;
  is_critical_spare: number;
  requires_expiration: number;
  shelf_life_days: number | null;
  requires_batch_tracking: number;
  is_active: number;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface InventoryStockBalance {
  id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string | null;
  location_id: number;
  location_code: string;
  location_name: string | null;
  on_hand_qty: number;
  reserved_qty: number;
  available_qty: number;
  updated_at: string;
}

export interface CreateArticleFamilyInput {
  code: string;
  name: string;
  description?: string | null;
}

export interface UpdateArticleFamilyInput {
  code: string;
  name: string;
  description?: string | null;
  is_active?: boolean;
}

export interface InventoryTaxCategory {
  id: number;
  code: string;
  label: string;
  fr_label: string | null;
  en_label: string | null;
  description: string | null;
  sort_order: number;
  is_active: number;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface InventoryTaxCategoryInput {
  code: string;
  label: string;
  fr_label?: string | null;
  en_label?: string | null;
  description?: string | null;
}

export interface InventoryArticleInput {
  article_code: string;
  article_name: string;
  family_id?: number | null;
  unit_value_id: number;
  criticality_value_id?: number | null;
  stocking_type_value_id: number;
  tax_category_value_id: number;
  procurement_category_value_id?: number | null;
  preferred_warehouse_id?: number | null;
  preferred_location_id?: number | null;
  min_stock: number;
  max_stock?: number | null;
  reorder_point: number;
  safety_stock: number;
  /**
   * Extended item-master fields. The backend update replaces every column, so callers must
   * send the current values (see `articleToInput`) or the stored data is cleared.
   */
  manufacturer_name?: string | null;
  manufacturer_part_number?: string | null;
  oem_part_number?: string | null;
  replenishment_policy_code?: string | null;
  economic_order_qty?: number | null;
  minimum_order_qty?: number | null;
  maximum_order_qty?: number | null;
  order_multiple_qty?: number | null;
  lead_time_days?: number | null;
  review_period_days?: number | null;
  abc_class_code?: string | null;
  xyz_class_code?: string | null;
  is_critical_spare?: boolean | null;
  requires_expiration?: boolean | null;
  shelf_life_days?: number | null;
  requires_batch_tracking?: boolean | null;
  is_active?: boolean;
}

export interface InventoryArticleFilter {
  search?: string | null;
}

export interface InventoryStockFilter {
  article_id?: number | null;
  warehouse_id?: number | null;
  low_stock_only?: boolean;
}

export interface InventoryStockAdjustInput {
  article_id: number;
  location_id: number;
  delta_qty: number;
  /** Movement reason lookup code (e.g. ENTREE_ACHAT). */
  reason_code?: string | null;
  /** Free-text comment. */
  notes?: string | null;
  /** Business document reference (PO, WO, count batch, …). */
  source_ref?: string | null;
}

export interface InventoryTransaction {
  id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string | null;
  location_id: number;
  location_code: string;
  location_name: string | null;
  reservation_id: number | null;
  movement_type: string;
  quantity: number;
  source_type: string;
  source_id: number | null;
  source_ref: string | null;
  reason_code: string | null;
  notes: string | null;
  performed_by_id: number | null;
  performed_at: string;
}

export interface StockReservation {
  id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string | null;
  location_id: number;
  location_code: string;
  location_name: string | null;
  source_type: string;
  source_id: number | null;
  source_ref: string | null;
  work_order_code: string | null;
  quantity_reserved: number;
  quantity_issued: number;
  status: string;
  notes: string | null;
  created_by_id: number | null;
  created_at: string;
  updated_at: string;
  released_at: string | null;
}

export interface InventoryTransactionFilter {
  article_id?: number | null;
  warehouse_id?: number | null;
  source_type?: string | null;
  source_id?: number | null;
  limit?: number | null;
}

export interface StockReservationFilter {
  article_id?: number | null;
  warehouse_id?: number | null;
  source_type?: string | null;
  source_id?: number | null;
  include_inactive?: boolean;
}

export interface InventoryReserveInput {
  article_id: number;
  location_id: number;
  quantity: number;
  source_type: string;
  source_id?: number | null;
  source_ref?: string | null;
  notes?: string | null;
}

export interface InventoryIssueInput {
  reservation_id: number;
  quantity: number;
  source_type?: string | null;
  source_id?: number | null;
  source_ref?: string | null;
  notes?: string | null;
}

export interface InventoryReturnInput {
  reservation_id: number;
  quantity: number;
  notes?: string | null;
}

export interface InventoryTransferInput {
  article_id: number;
  from_location_id: number;
  to_location_id: number;
  quantity: number;
  source_type?: string | null;
  source_id?: number | null;
  source_ref?: string | null;
  /** Required: why the stock moves (at least 5 characters). */
  notes?: string | null;
  /** Lot to move (tracked articles); first-expired-first-out when absent. */
  lot_id?: number | null;
}

export interface InventoryReleaseReservationInput {
  reservation_id: number;
  notes?: string | null;
}

export interface InventoryReorderRecommendation {
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string;
  min_stock: number;
  reorder_point: number;
  max_stock: number | null;
  on_hand_qty: number;
  reserved_qty: number;
  available_qty: number;
  suggested_reorder_qty: number;
  trigger_type: string;
}

export interface ProcurementSupplier {
  id: number;
  company_code: string;
  company_name: string;
  is_active: number;
}

export interface ProcurementRequisition {
  id: number;
  req_number: string;
  demand_source_type: string;
  demand_source_id: number | null;
  demand_source_ref: string | null;
  purchase_priority: string | null;
  status: string;
  posting_state: string;
  posting_error: string | null;
  requested_by_id: number | null;
  /** Approved by its author, as the sites allowed (Settings › Working rules). */
  self_approved?: boolean | undefined;
  /** The sites let the author approve it now. */
  author_may_approve?: boolean | undefined;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface ProcurementRequisitionLine {
  id: number;
  requisition_id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  preferred_location_id: number | null;
  preferred_location_code: string | null;
  requested_qty: number;
  source_reservation_id: number | null;
  source_reorder_trigger: string | null;
  status: string;
  created_at: string;
}

export interface CreateProcurementRequisitionInput {
  article_id: number;
  preferred_location_id?: number | null;
  requested_qty: number;
  demand_source_type: string;
  demand_source_id?: number | null;
  demand_source_ref?: string | null;
  demand_source_line_id?: number | null;
  source_reservation_id?: number | null;
  source_reorder_trigger?: string | null;
  purchase_priority?: string | null;
  reason?: string | null;
  actor_id?: number | null;
}

export interface TransitionProcurementRequisitionInput {
  requisition_id: number;
  expected_row_version: number;
  next_status: string;
  reason?: string | null;
  note?: string | null;
  actor_id?: number | null;
}

export interface PurchaseOrder {
  id: number;
  po_number: string;
  requisition_id: number | null;
  supplier_company_id: number | null;
  supplier_company_name: string | null;
  supplier_id: number | null;
  supplier_name: string | null;
  status: string;
  posting_state: string;
  posting_error: string | null;
  ordered_by_id: number | null;
  ordered_at: string | null;
  approved_by_id: number | null;
  approved_at: string | null;
  /** Approved by its author, as the sites allowed (Settings › Working rules). */
  self_approved?: boolean | undefined;
  /** The sites let the author approve it now. */
  author_may_approve?: boolean | undefined;
  expected_delivery_date: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderLine {
  id: number;
  purchase_order_id: number;
  requisition_line_id: number | null;
  article_id: number;
  article_code: string;
  article_name: string;
  ordered_qty: number;
  received_qty: number;
  unit_price: number | null;
  demand_source_type: string;
  demand_source_id: number | null;
  demand_source_ref: string | null;
  source_reservation_id: number | null;
  status: string;
  /** ordered_qty − received_qty, floored at zero. */
  remaining_qty: number;
  /** ordered_qty × unit_price; null when the line has no unit price yet. */
  line_total: number | null;
  work_order_id: number | null;
  work_order_code: string | null;
  /** Non-stock article: received on its work order, never in the store. */
  article_is_non_stock: boolean;
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderDetail {
  order: PurchaseOrder;
  lines: PurchaseOrderLine[];
  goods_receipts: GoodsReceipt[];
  state_events: InventoryStateEvent[];
  document_links: InventoryDocumentLink[];
  /** Sum of priced line totals; null when no line carries a unit price. */
  grand_total: number | null;
  /** True when at least one line lacks a unit price, so the total understates the PO. */
  grand_total_partial: boolean;
}

export interface StockImpactProjection {
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number | null;
  warehouse_code: string | null;
  current_on_hand: number;
  reserved_qty: number;
  available_qty: number;
  incoming_open_po_qty: number;
  delta_qty: number;
  projected_on_hand: number;
}

export interface CreatePurchaseOrderFromRequisitionInput {
  requisition_id: number;
  supplier_id?: number | null;
  supplier_company_id?: number | null;
  actor_id?: number | null;
}

export interface TransitionPurchaseOrderInput {
  purchase_order_id: number;
  expected_row_version: number;
  next_status: string;
  reason?: string | null;
  note?: string | null;
  actor_id?: number | null;
}

export interface GoodsReceipt {
  id: number;
  gr_number: string;
  purchase_order_id: number;
  status: string;
  posting_state: string;
  posting_error: string | null;
  received_by_id: number | null;
  received_at: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface GoodsReceiptLine {
  id: number;
  goods_receipt_id: number;
  po_line_id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  location_id: number;
  location_code: string;
  received_qty: number;
  accepted_qty: number;
  rejected_qty: number;
  rejection_reason: string | null;
  status: string;
  created_at: string;
  returned_qty: number;
  return_reason: string | null;
  returned_at: string | null;
  /** Non-stock article: received on its work order, never in the store. */
  article_is_non_stock: boolean;
}

export interface ReceivePurchaseOrderLineInput {
  po_line_id: number;
  article_id: number;
  /** Null only for a non-stock article, which never enters the store. */
  location_id: number | null;
  received_qty: number;
  accepted_qty: number;
  rejected_qty: number;
  rejection_reason?: string | null;
}

export interface ReceiveGoodsInput {
  purchase_order_id: number;
  lines: ReceivePurchaseOrderLineInput[];
  fulfillment_action?: string | null;
  actor_id?: number | null;
}

export interface UpdatePostingStateInput {
  entity_type: string;
  entity_id: number;
  posting_state: string;
  posting_error?: string | null;
}

export interface RepairableOrder {
  id: number;
  order_code: string;
  article_id: number;
  article_code: string;
  article_name: string;
  quantity: number;
  source_location_id: number;
  source_location_code: string;
  return_location_id: number | null;
  return_location_code: string | null;
  linked_po_line_id: number | null;
  linked_reservation_id: number | null;
  status: string;
  reason: string | null;
  serial_number: string | null;
  vendor_supplier_id: number | null;
  vendor_supplier_code: string | null;
  vendor_supplier_name: string | null;
  sent_at: string | null;
  returned_at: string | null;
  warranty_active: number;
  warranty_until: string | null;
  repair_cost: number | null;
  work_order_id: number | null;
  work_order_code: string | null;
  created_by_id: number | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface RepairableHistoryStats {
  repair_count: number;
  avg_cost: number | null;
  avg_turnaround_days: number | null;
}

export type RepairVsReplaceRecommendation = "REPAIR" | "REPLACE" | "REVIEW" | "INSUFFICIENT_DATA";

export interface RepairVsReplaceResult {
  repair_cost: number | null;
  replacement_cost: number | null;
  /** Repair/replacement cost ratio above which replacement is recommended. */
  threshold_ratio: number;
  recommendation: RepairVsReplaceRecommendation;
  /** Stable machine code explaining a REVIEW / INSUFFICIENT_DATA outcome. */
  reason: string | null;
}

export interface RepairableOrderDetail {
  order: RepairableOrder;
  state_events: InventoryStateEvent[];
  document_links: InventoryDocumentLink[];
  history_stats: RepairableHistoryStats;
  repair_vs_replace: RepairVsReplaceResult;
}

export interface CreateRepairableOrderInput {
  article_id: number;
  quantity: number;
  source_location_id: number;
  return_location_id?: number | null;
  linked_po_line_id?: number | null;
  linked_reservation_id?: number | null;
  reason?: string | null;
  serial_number?: string | null;
  vendor_supplier_id?: number | null;
  actor_id?: number | null;
}

export interface TransitionRepairableOrderInput {
  order_id: number;
  expected_row_version: number;
  next_status: string;
  reason?: string | null;
  note?: string | null;
  actor_id?: number | null;
  return_location_id?: number | null;
  serial_number?: string | null;
  vendor_supplier_id?: number | null;
  repair_cost?: number | null;
  warranty_active?: boolean | null;
  warranty_until?: string | null;
}

export interface InventoryStateEvent {
  id: number;
  entity_type: string;
  entity_id: number;
  from_status: string | null;
  to_status: string;
  actor_id: number | null;
  reason: string | null;
  note: string | null;
  changed_at: string;
}

export interface InventoryCountSession {
  id: number;
  session_code: string;
  warehouse_id: number;
  location_id: number | null;
  status: string;
  /**
   * Critical variance (a quantity) the session was opened with before the four-eyes tolerance
   * (migration 259): history only; null for sessions opened since.
   */
  critical_abs_threshold: number | null;
  submitted_by_id: number | null;
  submitted_at: string | null;
  posted_by_id: number | null;
  posted_at: string | null;
  reversed_by_id: number | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface InventoryCountLine {
  id: number;
  session_id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number;
  location_id: number;
  location_code: string;
  system_qty: number;
  counted_qty: number;
  variance_qty: number;
  variance_reason_code: string | null;
  /** 1: the variance is above the plant's four-eyes tolerance (judged when it was entered). */
  is_critical: number;
  approval_required: number;
  approved_by_id: number | null;
  approved_at: string | null;
  approval_note: string | null;
  /** Who entered the counted quantity (null for lines entered before the four-eyes update). */
  counted_by_id: number | null;
  counted_by_name: string | null;
  /**
   * 1: an "auto-approbation", derived on read on every PC (CMMS Advisor Q13): flagged where it was
   * approved (above the tolerance under the site's opt-out), or its variance approved by its own
   * counter. Nothing stored is rewritten.
   */
  self_approved: number;
  /**
   * Second approval of a self-approved line by another person, so that a PC where four-eyes
   * applies accepts the count it holds back (CMMS Advisor Q8).
   */
  second_approved_by_id: number | null;
  second_approved_by_name: string | null;
  second_approved_at: string | null;
  second_approval_note: string | null;
  posted_transaction_id: number | null;
  reversed_transaction_id: number | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

/** The plant's four-eyes tolerance of a count variance (Settings › Inventory); null = blank. */
export interface InventoryCountTolerance {
  value_threshold: number | null;
  percent_threshold: number | null;
  /** The stores' site opted out of four-eyes: the counter may approve ("auto-approbation"). */
  self_approval_allowed: boolean;
}

export interface CreateInventoryCountSessionInput {
  warehouse_id: number;
  location_id?: number | null;
  actor_id?: number | null;
}

export interface UpsertInventoryCountLineInput {
  session_id: number;
  article_id: number;
  location_id: number;
  counted_qty: number;
  variance_reason_code?: string | null;
  /** Version of the line entered again (its `row_version`); null for a first entry (AU-68). */
  expected_row_version: number | null;
}

export interface TransitionInventoryCountSessionInput {
  session_id: number;
  expected_row_version: number;
  next_status: string;
  reason?: string | null;
  actor_id?: number | null;
}

export interface ApproveInventoryCountLineInput {
  line_id: number;
  expected_row_version: number;
  reviewer_id: number;
  reviewer_evidence: string;
}

/** The second approval of a self-approved count line (the approver is the signed-in user). */
export interface SecondApproveInventoryCountLineInput {
  line_id: number;
  expected_row_version: number;
  reviewer_evidence: string;
}

export interface PostInventoryCountSessionInput {
  session_id: number;
  expected_row_version: number;
  actor_id?: number | null;
}

export interface ReverseInventoryCountSessionInput {
  session_id: number;
  expected_row_version: number;
  reason: string;
  actor_id?: number | null;
}

export interface InventoryReconciliationRun {
  id: number;
  run_code: string;
  run_date: string;
  status: string;
  checked_rows: number;
  drift_rows: number;
  checked_by_id: number | null;
  started_at: string;
  finished_at: string | null;
}

export interface InventoryReconciliationFinding {
  id: number;
  run_id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number;
  warehouse_code: string;
  location_id: number;
  location_code: string;
  balance_on_hand: number;
  ledger_expected_on_hand: number;
  drift_qty: number;
  is_break: number;
  created_at: string;
}

export interface RunInventoryReconciliationInput {
  actor_id?: number | null;
}

// ── Supplier management ──────────────────────────────────────────────────────

export interface InventorySupplier {
  id: number;
  code: string;
  name: string;
  external_company_id: number | null;
  status_code: string;
  payment_terms_code: string | null;
  currency_value_id: number | null;
  incoterms_code: string | null;
  default_lead_time_days: number | null;
  default_buyer_person_id: number | null;
  is_active: number;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface InventorySupplierInput {
  code: string;
  name: string;
  external_company_id?: number | null;
  status_code: string;
  payment_terms_code?: string | null;
  currency_value_id?: number | null;
  incoterms_code?: string | null;
  default_lead_time_days?: number | null;
  default_buyer_person_id?: number | null;
  is_active?: boolean | null;
}

export interface SupplierArticleSource {
  id: number;
  supplier_id: number;
  supplier_code: string;
  supplier_name: string;
  article_id: number;
  article_code: string;
  article_name: string;
  is_preferred: number;
  priority: number;
  lead_time_days: number | null;
  unit_price_hint: number | null;
  min_order_qty: number | null;
  supplier_article_code: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
  /** Most recent purchased unit price for this supplier/article pair. */
  last_price: number | null;
  /** Average purchased unit price for this supplier/article pair. */
  avg_price: number | null;
  last_purchase_at: string | null;
  currency_value_id: number | null;
  currency_label: string | null;
  /** LOW | MEDIUM | HIGH — supplier risk classification. */
  risk_level: string | null;
}

export interface SupplierArticleSourceInput {
  supplier_id: number;
  article_id: number;
  is_preferred?: boolean | null;
  priority?: number | null;
  lead_time_days?: number | null;
  unit_price_hint?: number | null;
  min_order_qty?: number | null;
  supplier_article_code?: string | null;
  is_active?: boolean | null;
}

export interface SupplierPrice {
  id: number;
  supplier_id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  unit_price: number;
  currency_value_id: number | null;
  price_unit_value_id: number | null;
  min_order_qty: number | null;
  valid_from: string;
  valid_to: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface SupplierPriceInput {
  supplier_id: number;
  article_id: number;
  unit_price: number;
  currency_value_id?: number | null;
  price_unit_value_id?: number | null;
  min_order_qty?: number | null;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean | null;
}

export interface SupplierScorecard {
  supplier_id: number;
  supplier_code: string;
  supplier_name: string;
  on_time_delivery_pct: number | null;
  avg_lead_time_days: number | null;
  delivery_accuracy_pct: number | null;
  avg_price: number | null;
  open_po_count: number;
  completed_po_count: number;
  last_purchase_at: string | null;
  /** % of received quantity rejected across goods-receipt lines. */
  rejected_pct: number | null;
  /** LOW | MEDIUM | HIGH risk classification derived from delivery metrics. */
  risk_level: string;
  last_deliveries: SupplierRecentDelivery[];
}

export interface SupplierRecentDelivery {
  received_at: string | null;
  po_number: string;
  article_code: string;
  article_name: string;
  ordered_qty: number | null;
  accepted_qty: number;
  rejected_qty: number;
  actual_lead_time_days: number | null;
}

export interface SupplierContact {
  id: number;
  supplier_id: number;
  contact_name: string;
  contact_role: string | null;
  phone: string | null;
  email: string | null;
  is_primary: number;
  created_at: string;
}

export interface SupplierContactInput {
  supplier_id: number;
  contact_name: string;
  contact_role?: string | null;
  phone?: string | null;
  email?: string | null;
  is_primary?: boolean | null;
}

export interface SupplierPurchaseHistoryRow {
  purchase_order_id: number;
  po_number: string;
  ordered_at: string | null;
  article_id: number;
  article_code: string;
  article_name: string;
  ordered_qty: number;
  unit_price: number | null;
  status: string;
}

// ── Article equivalents ──────────────────────────────────────────────────────

export interface ArticleEquivalent {
  id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  equivalent_article_id: number;
  equivalent_code: string;
  equivalent_name: string;
  equivalence_type: string;
  notes: string | null;
  is_bidirectional: number;
  created_at: string;
}

export interface ArticleEquivalentInput {
  article_id: number;
  equivalent_article_id: number;
  equivalence_type: string;
  notes?: string | null;
  is_bidirectional?: boolean | null;
}

// ── Replenishment ─────────────────────────────────────────────────────────────

export interface ReplenishmentTransferOption {
  warehouse_id: number;
  warehouse_code: string;
  available_qty: number;
}

export interface InventoryReplenishmentRecommendation {
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string;
  min_stock: number;
  reorder_point: number;
  max_stock: number | null;
  on_hand_qty: number;
  reserved_qty: number;
  available_qty: number;
  suggested_reorder_qty: number;
  trigger_type: string;
  suggestion_type: string;
  suggested_supplier_id: number | null;
  suggested_supplier_name: string | null;
  estimated_cost: number | null;
  expected_arrival: string | null;
  transfer_options: ReplenishmentTransferOption[];
}

/** Coded alert: the screen words it from `kind` and `params` in the UI language. */
export interface ProcurementAlert {
  kind: string;
  severity: string;
  entity_type: string | null;
  entity_id: number | null;
  entity_code: string | null;
  params: Record<string, string>;
}

export interface ArticleConsumptionMonth {
  year_month: string;
  issued_qty: number;
}

// ── Procurement analytics ─────────────────────────────────────────────────────

export interface ArticlePurchaseHistoryRow {
  purchase_order_id: number;
  po_number: string;
  ordered_at: string | null;
  supplier_id: number | null;
  supplier_name: string | null;
  unit_price: number | null;
  ordered_qty: number;
  received_qty: number;
  status: string;
}

export interface ProcurementDashboardSummary {
  open_requisitions: number;
  pending_approval_pos: number;
  open_pos: number;
  overdue_pos: number;
  pending_receipts: number;
  low_stock_articles: number;
  critical_low_stock_articles: number;
  repairables_in_repair: number;
  active_suppliers_count: number;
  receiving_today_count: number;
  /** Statuses each count covers, so a tile opens exactly the list it counts. */
  open_requisition_statuses: string[];
  open_po_statuses: string[];
  /** Late = one of these statuses and an expected delivery before now. */
  late_po_statuses: string[];
}

export interface ArticleRepairableHistory {
  order_id: number;
  order_code: string;
  quantity: number;
  status: string;
  reason: string | null;
  repair_cost: number | null;
  created_at: string;
  updated_at: string;
}

// ── Document links ────────────────────────────────────────────────────────────

export interface InventoryDocumentLink {
  id: number;
  entity_type: string;
  entity_id: number;
  document_ref: string;
  link_purpose: string;
  is_primary: number;
  valid_from: string;
  valid_to: string | null;
  created_by_id: number | null;
  created_at: string;
}

export interface InventoryDocumentLinkInput {
  entity_type: string;
  entity_id: number;
  document_ref: string;
  link_purpose: string;
  is_primary?: boolean | null;
  valid_from?: string | null;
  valid_to?: string | null;
  created_by_id?: number | null;
}

// ── WO material readiness ─────────────────────────────────────────────────────

export interface WoPartShortage {
  /** The work-order line that is short. */
  work_order_part_id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  requested_qty: number;
  available_qty: number;
  shortage_qty: number;
  preferred_location_id: number | null;
}

export interface WoMaterialReadiness {
  work_order_id: number;
  work_order_code: string;
  total_parts?: number;
  available_parts?: number;
  reserved_parts?: number;
  missing_parts?: number;
  ready_pct?: number;
  reserved_pct?: number;
  expected_arrival?: string | null;
  is_fully_available: boolean;
  shortages: WoPartShortage[];
}

// â”€â”€â”€ Preventive Maintenance (PRD Â§6.9) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface PmPlan {
  id: number;
  code: string;
  title: string;
  description: string | null;
  asset_scope_type: string;
  asset_scope_id: number | null;
  strategy_type: string;
  criticality_value_id: number | null;
  criticality_code: string | null;
  criticality_label: string | null;
  assigned_team_id: number | null;
  assigned_team_code: string | null;
  assigned_team_name: string | null;
  assigned_team_label: string | null;
  requires_shutdown: number;
  requires_permit: number;
  is_active: number;
  lifecycle_status: string;
  current_version_id: number | null;
  row_version: number;
  created_at: string;
  updated_at: string;
  /**
   * Who created, proposed and approved the plan, by name (null: not recorded, a plan written
   * before migration 308). `self_approved` = 1: approved without a second person, on a site that
   * opted out of four-eyes.
   */
  created_by_name?: string | null | undefined;
  proposed_by_name?: string | null | undefined;
  proposed_at?: string | null | undefined;
  approved_by_name?: string | null | undefined;
  approved_at?: string | null | undefined;
  self_approved?: number | null | undefined;
}

export interface PmPlanVersion {
  id: number;
  pm_plan_id: number;
  version_no: number;
  status: string;
  effective_from: string;
  effective_to: string | null;
  trigger_definition_json: string;
  task_package_json: string | null;
  required_parts_json: string | null;
  required_skills_json: string | null;
  required_tools_json: string | null;
  estimated_duration_hours: number | null;
  /** People the job takes; copied onto the OT the PM generates. */
  planned_crew_size: number | null;
  estimated_labor_cost: number | null;
  estimated_parts_cost: number | null;
  estimated_service_cost: number | null;
  change_reason: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
  /** Who created and who published the version, by name (null: not recorded). */
  created_by_name?: string | null | undefined;
  published_by_name?: string | null | undefined;
  published_at?: string | null | undefined;
  /** 1: published by its author, on a site that opted out of four-eyes. */
  self_published?: number | null | undefined;
}

export interface PmPlanFilter {
  search?: string | null;
  strategy_type?: string | null;
  lifecycle_status?: string | null;
  is_active?: boolean | null;
}

export interface CreatePmPlanInput {
  code: string;
  title: string;
  description?: string | null;
  asset_scope_type: string;
  asset_scope_id?: number | null;
  strategy_type: string;
  criticality_value_id?: number | null;
  assigned_team_id?: number | null;
  requires_shutdown: boolean;
  requires_permit: boolean;
  is_active?: boolean;
}

/** "Dupliquer ce plan" (L6-11): a draft v1 copy of a plan onto a target asset or scope. */
export interface DuplicatePmPlanInput {
  source_plan_id: number;
  code: string;
  title: string;
  /** Target scope; the source plan's scope when omitted. */
  target_scope_type?: string | null;
  target_scope_id?: number | null;
  /** Meter of the target asset with the source meter's unit; omitted: to choose before publishing. */
  target_meter_id?: number | null;
}

export interface DuplicatePmPlanResult {
  plan: PmPlan;
  version: PmPlanVersion;
  /** The trigger counts on a meter still to choose before publishing. */
  meter_to_choose: boolean;
}

export interface UpdatePmPlanInput {
  title?: string | null;
  description?: string | null;
  asset_scope_type?: string | null;
  asset_scope_id?: number | null;
  strategy_type?: string | null;
  criticality_value_id?: number | null;
  assigned_team_id?: number | null;
  requires_shutdown?: boolean | null;
  requires_permit?: boolean | null;
  is_active?: boolean | null;
}

export interface TransitionPmPlanLifecycleInput {
  plan_id: number;
  expected_row_version: number;
  next_status: string;
}

export interface CreatePmPlanVersionInput {
  effective_from: string;
  effective_to?: string | null;
  trigger_definition_json: string;
  task_package_json?: string | null;
  required_parts_json?: string | null;
  required_skills_json?: string | null;
  required_tools_json?: string | null;
  estimated_duration_hours?: number | null;
  planned_crew_size?: number | null;
  estimated_labor_cost?: number | null;
  estimated_parts_cost?: number | null;
  estimated_service_cost?: number | null;
  change_reason?: string | null;
}

export interface UpdatePmPlanVersionInput {
  effective_from?: string | null;
  effective_to?: string | null;
  trigger_definition_json?: string | null;
  task_package_json?: string | null;
  required_parts_json?: string | null;
  required_skills_json?: string | null;
  required_tools_json?: string | null;
  estimated_duration_hours?: number | null;
  planned_crew_size?: number | null;
  /** Removes the crew size (an omitted `planned_crew_size` keeps it). */
  clear_planned_crew_size?: boolean;
  estimated_labor_cost?: number | null;
  estimated_parts_cost?: number | null;
  estimated_service_cost?: number | null;
  change_reason?: string | null;
}

export interface PublishPmPlanVersionInput {
  version_id: number;
  expected_row_version: number;
}
export interface PmOccurrence {
  id: number;
  pm_plan_id: number;
  plan_version_id: number;
  due_basis: string;
  due_at: string | null;
  due_meter_value: number | null;
  generated_at: string;
  status: string;
  linked_work_order_id: number | null;
  linked_work_order_code: string | null;
  deferral_reason: string | null;
  missed_reason: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
  plan_code: string | null;
  plan_title: string | null;
  strategy_type: string | null;
}

export interface PmOccurrenceFilter {
  pm_plan_id?: number | null;
  status?: string | null;
  due_from?: string | null;
  due_to?: string | null;
  include_completed?: boolean;
}

export interface GeneratePmOccurrencesInput {
  as_of?: string | null;
  horizon_days?: number | null;
  pm_plan_id?: number | null;
  equipment_id?: number | null;
  event_codes?: string[] | null;
  condition_codes?: string[] | null;
}

export interface GeneratePmOccurrencesResult {
  generated_count: number;
  skipped_count: number;
  trigger_events_recorded: number;
  occurrence_ids: number[];
}

export interface PmGenerationControl {
  id: number;
  enabled: boolean;
  cron_expr: string;
  horizon_days: number;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: string | null;
  last_generated_count: number | null;
  last_skipped_count: number | null;
  last_error: string | null;
  updated_at: string;
}

export interface PmGenerationRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  trigger_source: string;
  status: string;
  generated_count: number;
  skipped_count: number;
  trigger_events_recorded: number;
  error_message: string | null;
  scope_json: string | null;
}

export interface PmGenerationStatus {
  control: PmGenerationControl;
  latest_run: PmGenerationRun | null;
}

export interface UpdatePmGenerationSettingsInput {
  enabled?: boolean | null;
  cron_expr?: string | null;
  horizon_days?: number | null;
}

export interface TransitionPmOccurrenceInput {
  occurrence_id: number;
  expected_row_version: number;
  next_status: string;
  reason_code?: string | null;
  note?: string | null;
  generate_work_order?: boolean | null;
  work_order_type_id?: number | null;
  actor_id?: number | null;
}

export interface PmDueMetrics {
  as_of: string;
  overdue_count: number;
  due_today_count: number;
  due_next_7d_count: number;
  ready_for_scheduling_count: number;
}

export interface PmPlanningReadinessInput {
  pm_plan_id?: number | null;
  due_from?: string | null;
  due_to?: string | null;
  include_linked_work_orders?: boolean | null;
  limit?: number | null;
}

export interface PmPlanningReadinessBlocker {
  code: string;
  message: string;
  source: string;
}

export interface PmPlanningCandidate {
  occurrence: PmOccurrence;
  ready_for_scheduling: boolean;
  blockers: PmPlanningReadinessBlocker[];
}

export interface PmPlanningReadinessProjection {
  as_of: string;
  candidate_count: number;
  ready_count: number;
  blocked_count: number;
  derivation_rules: string[];
  candidates: PmPlanningCandidate[];
}

export interface PmExecution {
  id: number;
  pm_occurrence_id: number;
  work_order_id: number | null;
  work_order_code: string | null;
  execution_result: string;
  executed_at: string;
  notes: string | null;
  actor_id: number | null;
  actual_duration_hours: number | null;
  actual_labor_hours: number | null;
  created_at: string | null;
}

export interface PmFinding {
  id: number;
  pm_execution_id: number;
  finding_type: string;
  severity: string | null;
  description: string;
  follow_up_di_id: number | null;
  follow_up_work_order_id: number | null;
  follow_up_di_code: string | null;
  follow_up_work_order_code: string | null;
  created_at: string;
}

export interface PmExecutionFindingInput {
  finding_type: string;
  severity?: string | null;
  description: string;
  create_follow_up_di?: boolean | null;
  create_follow_up_work_order?: boolean | null;
  follow_up_work_order_type_id?: number | null;
}

export interface ExecutePmOccurrenceInput {
  occurrence_id: number;
  expected_occurrence_row_version: number;
  execution_result: string;
  note?: string | null;
  actor_id?: number | null;
  work_order_id?: number | null;
  defer_reason_code?: string | null;
  miss_reason_code?: string | null;
  findings?: PmExecutionFindingInput[] | null;
}

export interface ExecutePmOccurrenceResult {
  occurrence: PmOccurrence;
  execution: PmExecution;
  findings: PmFinding[];
}

export interface PmExecutionFilter {
  occurrence_id?: number | null;
  pm_plan_id?: number | null;
}

export interface PmRecurringFindingsInput {
  days_window?: number | null;
  min_occurrences?: number | null;
  pm_plan_id?: number | null;
}

export interface PmRecurringFinding {
  pm_plan_id: number;
  plan_code: string | null;
  finding_type: string;
  occurrence_count: number;
  first_seen_at: string;
  last_seen_at: string;
  latest_severity: string | null;
}

export interface PmGovernanceKpiInput {
  from?: string | null;
  to?: string | null;
  pm_plan_id?: number | null;
  criticality_code?: string | null;
}

export interface PmRateKpi {
  numerator: number;
  denominator: number;
  value_pct: number | null;
  derivation: string;
}

export interface PmEffortVarianceKpi {
  sample_size: number;
  estimated_hours: number;
  actual_hours: number;
  variance_hours: number;
  variance_pct: number | null;
  derivation: string;
}

export interface PmGovernanceKpiReport {
  as_of: string;
  from: string;
  to: string;
  pm_plan_id: number | null;
  criticality_code: string | null;
  compliance: PmRateKpi;
  overdue_risk: PmRateKpi;
  first_pass_completion: PmRateKpi;
  follow_up_ratio: PmRateKpi;
  /** Failures found by PM: corrective follow-up OTs raised from the findings of the period. */
  failures_found_by_pm: number;
  effort_variance: PmEffortVarianceKpi;
  derivation_rules: string[];
}

// â”€â”€â”€ Intervention Requests (DI) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type DiStatus =
  | "submitted"
  | "in_review"
  | "returned_for_clarification"
  | "awaiting_approval"
  | "approved"
  | "deferred"
  | "closed";

export type DiOriginType =
  | "operator"
  | "technician"
  | "inspection"
  | "pm"
  | "iot"
  | "quality"
  | "hse"
  | "production"
  | "external";

/**
 * Level of the urgency scale shared by requests (DI) and work orders (OT) — reference list
 * `WORK.URGENCY`, rank 1 (emergency) to 5 (low). Labels and target times come from
 * `list_urgency_levels`, never from the frontend.
 */
export type UrgencyCode = "emergency" | "urgent" | "high" | "normal" | "low";

/** One level of the shared DI / OT urgency scale with the plant's labels and target times. */
export interface UrgencyLevel {
  /** `reference_values.id` (what work orders store as `urgency_id`). */
  id: number;
  code: UrgencyCode;
  /** 1 = most urgent … 5 = least urgent. */
  rank: number;
  label_fr: string;
  label_en: string;
  /** Arabic label shown by the phone; null when the level has none (the phone shows French). */
  label_ar?: string | null;
  description: string | null;
  color_hex: string | null;
  response_target_hours: number | null;
  completion_target_hours: number | null;
  escalation_threshold_hours: number | null;
  /** `starter` (product values to review), `company` (saved by the plant) or `di_sla_rule`. */
  targets_source: "starter" | "company" | "di_sla_rule" | string;
}

/** Company attributes of a level (the levels themselves are fixed by Maintafox). */
export interface UpdateUrgencyLevelInput {
  label_fr: string;
  label_en: string;
  /** Arabic label for the phone (optional; "" clears it). Omitted: kept as stored. */
  label_ar?: string | null;
  response_target_hours: number;
  completion_target_hours: number;
  escalation_threshold_hours: number;
}

export type DiImpactLevel = "unknown" | "none" | "minor" | "major" | "critical";

export interface InterventionRequest {
  id: number;
  code: string;
  equipment_id: number;
  sub_asset_ref: string | null;
  org_node_id: number;
  status: DiStatus;
  title: string;
  description: string;
  origin_type: DiOriginType;
  /** Category A DI.REQUEST_TYPE code (default repair). */
  request_type: string;
  symptom_code_id: number | null;
  impact_level: DiImpactLevel;
  production_impact: boolean;
  safety_flag: boolean;
  environmental_flag: boolean;
  quality_flag: boolean;
  /** Level of the shared DI / OT urgency scale. */
  reported_urgency: UrgencyCode;
  validated_urgency: UrgencyCode | null;
  observed_at: string | null;
  submitted_at: string;
  reviewer_id: number | null;
  screened_at: string | null;
  approved_at: string | null;
  deferred_until: string | null;
  declined_at: string | null;
  closed_at: string | null;
  archived_at: string | null;
  converted_to_wo_id: number | null;
  converted_at: string | null;
  /** Governed close disposition (required when status = closed). */
  disposition_code?: string | null;
  disposition_notes?: string | null;
  related_di_id?: number | null;
  closed_by_id?: number | null;
  deferred_from_status?: string | null;
  /** Immutable SLA snapshot (frozen at create). */
  sla_rule_id?: number | null;
  sla_target_response_hours?: number | null;
  sla_target_resolution_hours?: number | null;
  sla_escalation_threshold_hours?: number | null;
  sla_response_deadline?: string | null;
  sla_resolution_deadline?: string | null;
  sla_response_breach_notified_at?: string | null;
  sla_resolution_breach_notified_at?: string | null;
  reviewer_note: string | null;
  classification_code_id: number | null;
  is_recurrence_flag: boolean;
  recurrence_di_id: number | null;
  row_version: number;
  submitter_id: number;
  created_at: string;
  updated_at: string;
  /** Display enrichment from JOINs — prefer these over FKs in UI. */
  asset_code?: string | null;
  asset_label?: string | null;
  /** Criticality code of the equipment (A–D), for the list column and the queue order. */
  asset_criticality_code?: string | null;
  org_node_code?: string | null;
  org_node_label?: string | null;
  submitter_display_name?: string | null;
  reviewer_display_name?: string | null;
  converted_to_wo_code?: string | null;
  converted_to_wo_title?: string | null;
  related_di_code?: string | null;
  /** Inspection round of the finding the request was raised from. */
  source_inspection_anomaly_id?: number | null;
  source_inspection_round_id?: number | null;
  /** Code / name of the round's inspection template (a round has no code of its own). */
  source_inspection_round_code?: string | null;
  source_inspection_round_title?: string | null;
  source_inspection_round_scheduled_at?: string | null;
  /** Where the request stands against its frozen SLA, computed on read; null without a target. */
  sla_state?: DiSlaState | null;
  /** Hours the SLA clock was paused (waiting on the requester, deferred). */
  sla_paused_hours?: number;
  /** Paused hours before screening. */
  sla_paused_response_hours?: number;
  /** The site lets the declarer approve and convert this request (Settings › Working rules). */
  declarer_may_decide?: boolean;
  /** Approved by the person who declared it, as the site allowed. */
  approved_by_declarer?: boolean;
}

/** SLA state of a request (`di::sla::DiSlaLifecycleStatus`). */
/** `paused`: waiting on the requester or deferred — the clock is stopped. */
export type DiSlaState = "on_track" | "at_risk" | "breached" | "completed" | "paused";

/** Work queues of the requests screen (`di::queries::DI_QUEUES`). */
export type DiQueue =
  | "to_screen"
  | "to_review"
  | "awaiting_info"
  | "to_approve"
  | "approved_not_converted"
  | "deferred_due"
  | "sla_at_risk"
  | "mine";

/** Size of every work queue (`get_di_queue_counts`). */
export interface DiQueueCounts {
  to_screen: number;
  to_review: number;
  awaiting_info: number;
  to_approve: number;
  approved_not_converted: number;
  deferred_due: number;
  sla_at_risk: number;
  /** Open requests of the signed-in user. */
  mine: number;
  /** Requests of the signed-in user waiting for their answer. */
  mine_awaiting_info: number;
}

/** The requester answers the reviewer's question and resubmits (`resubmit_di`). */
export interface DiResubmitInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  response_note: string;
}

export interface DiListFilter {
  status?: string[] | null;
  equipment_id?: number | null;
  org_node_id?: number | null;
  submitter_id?: number | null;
  reviewer_id?: number | null;
  origin_type?: string | null;
  urgency?: string | null;
  search?: string | null;
  disposition_code?: string | null;
  /** Work queue; `mine` is always the signed-in user's requests. */
  queue?: DiQueue | null;
  /** Only open requests: the "open DI" count's rule (`di::stats::OPEN_SQL`). */
  open_only?: boolean | null;
  /** Only open requests submitted at least this many days ago (the overdue figure uses 7). */
  waiting_days?: number | null;
  limit: number;
  offset: number;
}

export interface DiListPage {
  items: InterventionRequest[];
  total: number;
  /** Requests with a site outside the user's sites (site-scoped roles), whatever the filters or search; 0 plant-wide. */
  hidden_outside_scope: number;
  /** Requests without an org node (only plant-wide users see them), whatever the filters or search; 0 plant-wide. */
  hidden_without_site: number;
}

export interface DiTransitionRow {
  id: number;
  from_status: string;
  to_status: string;
  action: string;
  actor_id: number | null;
  actor_display_name?: string | null;
  reason_code: string | null;
  notes: string | null;
  acted_at: string;
}

export interface DiSummaryRow {
  id: number;
  code: string;
  title: string;
  status: string;
  submitted_at: string;
}

export interface DiCreateInput {
  equipment_id: number;
  org_node_id: number;
  title: string;
  description: string;
  origin_type: string;
  /** Code of the plant's request type list (`DI.REQUEST_TYPE`). */
  request_type: string;
  symptom_code_id?: number | null;
  impact_level: string;
  production_impact: boolean;
  safety_flag: boolean;
  environmental_flag: boolean;
  quality_flag: boolean;
  reported_urgency: string;
  observed_at?: string | null;
  source_inspection_anomaly_id?: number | null;
  submitter_id: number;
}

/** Supervisor triage: move a `submitted` DI to the review queue (`pending_review`). */
export interface DiTriageSubmittedInput {
  di_id: number;
  expected_row_version: number;
}

export interface DiDraftUpdateInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  description?: string | null;
  request_type?: string | null;
  symptom_code_id?: number | null;
  impact_level?: string | null;
  production_impact?: boolean | null;
  safety_flag?: boolean | null;
  environmental_flag?: boolean | null;
  quality_flag?: boolean | null;
  reported_urgency?: string | null;
  observed_at?: string | null;
}

export interface DiGetResponse {
  di: InterventionRequest;
  transitions: DiTransitionRow[];
  similar: DiSummaryRow[];
}

// â”€â”€ DI Review / Triage (File 02) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface DiScreenInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  validated_urgency: string;
  classification_code_id?: number | null;
  reviewer_note?: string | null;
}

export interface DiReturnInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  reviewer_note: string;
  /** Code of the plant's `DI.RETURN_REASON` list. */
  reason_code: string;
}

export interface DiRejectInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  reason_code: string;
  notes?: string | null;
}

export interface DiApproveInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  notes?: string | null;
}

export interface DiDeferInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  deferred_until: string;
  reason_code: string;
  notes?: string | null;
}

export interface DiReactivateInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  notes?: string | null;
}

export interface DiCloseInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  disposition_code: string;
  notes?: string | null;
  related_di_id?: number | null;
}

export interface DiCancelOwnInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  notes?: string | null;
}

export interface DiCloseNonExecutableInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  notes?: string | null;
}

export interface DiArchiveInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  notes?: string | null;
}

export interface DiReviewEvent {
  id: number;
  di_id: number;
  event_type: string;
  actor_id: number | null;
  actor_display_name: string | null;
  acted_at: string;
  from_status: string;
  to_status: string;
  reason_code: string | null;
  notes: string | null;
  sla_target_hours: number | null;
  sla_deadline: string | null;
  sla_resolution_target_hours?: number | null;
  sla_resolution_deadline?: string | null;
  step_up_used: boolean;
}

// â”€â”€â”€ Lookup Service â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface LookupValueOption {
  id: number;
  code: string;
  label: string;
  fr_label: string | null;
  en_label: string | null;
  color: string | null;
  is_active: number;
}

export interface LookupValueRecord extends LookupValueOption {
  entity_sync_id: string;
  domain_id: number;
  description: string | null;
  sort_order: number;
  is_system: number;
  parent_value_id: number | null;
}

export interface LookupDomainSummary {
  id: number;
  code: string;
  name: string;
  value_count: number;
}

export interface LookupDomainFilter {
  search?: string | null;
}

export interface PageRequest {
  page: number;
  per_page: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  per_page: number;
}

// â”€â”€â”€ DI Attachments (File 03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type DiAttachmentType = "photo" | "sensor_snapshot" | "pdf" | "other";

export interface DiAttachment {
  id: number;
  di_id: number;
  file_name: string;
  relative_path: string;
  mime_type: string;
  size_bytes: number;
  attachment_type: string;
  uploaded_by_id: number | null;
  uploaded_at: string;
  notes: string | null;
}

export interface DiAttachmentUploadInput {
  diId: number;
  fileName: string;
  fileBytes: number[];
  mimeType: string;
  attachmentType: DiAttachmentType;
  notes?: string;
}

// â”€â”€â”€ DI SLA (File 03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface DiSlaRule {
  id: number;
  name: string;
  urgency_level: string;
  origin_type: string | null;
  asset_criticality_class: string | null;
  target_response_hours: number;
  target_resolution_hours: number;
  escalation_threshold_hours: number;
  is_active: boolean;
}

export interface DiSlaStatus {
  rule_id: number | null;
  target_response_hours: number | null;
  target_resolution_hours: number | null;
  sla_deadline: string | null;
  resolution_deadline: string | null;
  response_elapsed_hours: number | null;
  resolution_elapsed_hours: number | null;
  response_remaining_hours: number | null;
  resolution_remaining_hours: number | null;
  is_response_breached: boolean;
  is_resolution_breached: boolean;
  /** Hours the clock was paused; the deadlines above include them. */
  paused_hours: number;
  status: DiSlaState | null;
}

export interface SlaRuleUpdateInput {
  id: number;
  name: string;
  urgency_level: string;
  origin_type?: string | null;
  asset_criticality_class?: string | null;
  target_response_hours: number;
  target_resolution_hours: number;
  escalation_threshold_hours: number;
  is_active: boolean;
}

// â”€â”€â”€ DI WO Conversion (File 03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface WoConversionInput {
  di_id: number;
  actor_id: number;
  expected_row_version: number;
  conversion_notes?: string | null;
}

/** Why the new work order needs a permit, or not (the plant's permit rules and the safety flag). */
export interface PermitFlagOutcome {
  requires_permit: boolean;
  /** `PERMIT_RULE_MATCHED` | `PERMIT_RULES_NO_MATCH` | `PERMIT_RULES_NONE_CONFIGURED` */
  reason_code: string;
  /** The rule that matched, and the permit type it calls for. */
  rule_code: string | null;
  permit_type_code: string | null;
  /** The request was flagged as a safety risk (flags the work order on its own). */
  safety_flag: boolean;
  /** Published rules that do not read (ignored, to fix in Données de référence). */
  unreadable_rule_codes: string[];
  /**
   * Published rules that read but name a code not held here: applied as written (a match flags
   * the work order), to fix in Données de référence.
   */
  unresolved_rule_codes?: string[];
}

export interface WoConversionResult {
  di: InterventionRequest;
  wo_id: number;
  wo_code: string;
  permit_flag: PermitFlagOutcome;
}

// Frontend invokes via: invoke("shutdown_app")

// â”€â”€â”€ Asset â€” Health Score â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AssetHealthScore {
  asset_id: number;
  score: number | null;
  label: "good" | "fair" | "poor" | "no_data";
}

// â”€â”€â”€ Asset â€” Photos â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AssetPhoto {
  id: number;
  asset_id: number;
  file_name: string;
  file_path: string;
  /** Storage location under the app data directory (key of the file's sync state). */
  relative_path: string;
  mime_type: string;
  file_size_bytes: number;
  caption: string | null;
  created_by_id: number | null;
  created_at: string;
}

/** Inline image payload for the gallery (avoids `convertFileSrc` / asset-protocol in the webview). */
export interface AssetPhotoPreview {
  mime_type: string;
  data_base64: string;
}

/** Inline personnel photo preview (same IPC/`data:` URL pattern as asset photos). */
export interface PersonnelPhotoPreview {
  mime_type: string;
  data_base64: string;
}

/** Tenant document branding logo preview for Settings / print letterhead. */
export interface DocumentBrandingLogoPreview {
  mime_type: string;
  data_base64: string;
  relative_path: string;
}

export interface DocumentBrandingLogoUploadResult {
  relative_path: string;
  mime_type: string;
  data_base64: string;
}

export interface UploadAssetPhotoPayload {
  asset_id: number;
  source_path: string;
  caption: string | null;
}

// â”€â”€â”€ Asset â€” Decommission â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface DecommissionAssetPayload {
  asset_id: number;
  /** A status tagged `retired` in EQUIPMENT.STATUS (checked by the backend). */
  target_status: string;
  reason: string;
  notes: string | null;
}

// â”€â”€â”€ Dashboard â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type OverviewKpiValueKind = "count" | "percent" | "hours" | "currency";
export type OverviewKpiTrendSense = "up-good" | "up-bad" | "neutral";

export interface OverviewKpiCell {
  semantic_key: string;
  catalog_id: string;
  value: number;
  previous_value: number;
  available: boolean;
  /** False when the value at the start of the window cannot be rebuilt (no history): no trend shown. */
  baseline_available?: boolean | undefined;
  quality_badge?: string | null | undefined;
  value_kind: OverviewKpiValueKind;
  trend_sense: OverviewKpiTrendSense;
  /** Fleet reliability cells only: their window and hours basis (live `study::fleet_kpis`). */
  fleet?: OverviewFleetBasis | null | undefined;
}

/**
 * Window and live figures of a fleet reliability cell of the Vue d'ensemble (`study::fleet_kpis`;
 * the full shape is `FleetKpis` in `src/services/reliability-study-service.ts`).
 */
export interface OverviewFleetBasis {
  /** The last `window_months` calendar months. */
  window_months: number;
  /** The fields the card wording reads (window, observed time, hours basis, exclusions). */
  kpis: {
    window_too_short: boolean;
    /** No equipment observed for 90 days yet; `rates_available_from` says when. */
    observation_too_short: boolean;
    rates_available_from: string | null;
    partly_observed_count: number;
    exposure_hours: number;
    eligible_failure_count: number;
    mtbf_excluded_opening: number;
    operating_basis_count: number;
    calendar_basis_count: number;
    mtbf_excluded_missing_date: number;
    mtbf_excluded_outside_service: number;
    restore_excluded_missing_failed_at: number;
    restore_excluded_missing_restored_at: number;
    restore_excluded_inconsistent: number;
  };
}

export interface OverviewKpisPayload {
  horizon_days: number;
  cells: OverviewKpiCell[];
}

export interface OverviewKpiLayoutPayload {
  layout_json: string;
}

export interface SaveOverviewKpiLayoutInput {
  overview_kpis_json: string;
}

/** One day of the home activity chart; a series the user may not see is `null` (never 0). */
export interface WorkloadDay {
  date: string;
  /** Requests submitted that day. */
  di_created: number | null;
  /** Work orders closed that day. */
  wo_completed: number | null;
  /** PM occurrences due that day (cancelled excluded). */
  pm_due: number | null;
}

export interface DashboardWorkloadChart {
  days: WorkloadDay[];
  period_days: number;
  quality_badge?: string | null | undefined;
}

// ─── Home page (start centre, `commands::home`) ───────────────────────────────

export interface HomeUrgencyCount {
  urgency_code: string | null;
  count: number;
}

export interface HomeMyWorkOrderItem {
  id: number;
  code: string;
  title: string;
  status_code: string;
  urgency_code: string | null;
  planned_start: string | null;
  planned_end: string | null;
  asset_label: string | null;
  overdue: boolean;
  /** The day the order is due, `YYYY-MM-DD`. */
  due_day?: string | null | undefined;
  /** The plan's due date of an order with no planned start yet (its hour is to be chosen). */
  pm_due_at?: string | null | undefined;
}

export interface HomeMyWorkOrders {
  open: number;
  /** Which "open OT" rule `open` counts (`WoOpenRule`). */
  open_rule: string;
  overdue: number;
  today: number;
  by_urgency: HomeUrgencyCount[];
  items: HomeMyWorkOrderItem[];
  /**
   * "Déconsignation à faire": completed work orders with a lock still fitted, for their permit
   * holders (responsible, or who fitted one of the locks); not counted in `open`.
   */
  deisolation_pending: number;
  deisolation_items: HomeMyWorkOrderItem[];
}

export interface HomeMyRequests {
  open: number;
  awaiting_my_answer: number;
}

export interface HomeMyRoundItem {
  id: number;
  template_code: string;
  template_name: string;
  status: string;
  scheduled_at: string | null;
  overdue: boolean;
}

export interface HomeMyRounds {
  personnel_linked: boolean;
  overdue: number;
  today: number;
  next_7_days: number;
  /** Every round still to do (the list shows the first ones). */
  todo: number;
  items: HomeMyRoundItem[];
}

export interface HomeMyPmItem {
  id: number;
  plan_code: string;
  plan_title: string;
  due_at: string | null;
  work_order_code: string;
  overdue: boolean;
  /** The work of the order is done and the order not yet closed. */
  work_finished?: boolean | undefined;
  /** Finished after its window. */
  finished_late?: boolean | undefined;
}

export interface HomeMyPm {
  overdue: number;
  due_next_7_days: number;
  /** Every pending occurrence (the list shows the first ones). */
  pending: number;
  items: HomeMyPmItem[];
}

export interface HomeMyNotifications {
  unread: number;
  to_acknowledge: number;
}

export interface FirstStepState {
  done: boolean;
  /** The record that makes the step done, as people call it. */
  done_with: string | null;
}

/** First steps of a new plant (`get_first_steps`). A `null` step: the user cannot do it. */
export interface FirstStepsList {
  site: FirstStepState | null;
  machine: FirstStepState | null;
  team: FirstStepState | null;
  technician: FirstStepState | null;
  /** The only person on record is an administrator's own file. */
  only_administrator_person: string | null;
  order: FirstStepState | null;
  close_order: FirstStepState | null;
  /** To open the record of the order to close; never displayed. */
  order_to_close_id: number | null;
}

export interface FirstSteps {
  /** Every account is newer than the guidance on this PC; false when unsure. */
  new_plant: boolean;
  /** No request and no work order yet. */
  not_started: boolean;
  machine_exists: boolean;
  /** `null`: the user does not set up the plant, or it started with sample data. */
  list: FirstStepsList | null;
}

/** A `null` section: the user may not open that module (no panel, no count). */
export interface HomeMyWork {
  as_of: string;
  work_orders: HomeMyWorkOrders | null;
  requests: HomeMyRequests | null;
  rounds: HomeMyRounds | null;
  pm: HomeMyPm | null;
  notifications: HomeMyNotifications;
}

export interface HomeBlockerCount {
  dimension: string;
  count: number;
}

export interface HomePlanningBacklog {
  candidates: number;
  ready: number;
  blocked: number;
  blocked_by: HomeBlockerCount[];
  truncated: boolean;
}

/** Why the week figure cannot be given. */
export type HomeWeekUnavailable = "WEEK_NO_PLANNING_SITE" | "WEEK_NOT_FROZEN";

/** This week's load on the planning KPIs' definition (frozen weekly baseline). */
export interface HomeWeekLoad {
  week_start: string;
  week_end: string;
  /** Planning sites whose current week is frozen (measured) / not frozen (not measured). */
  sites: number;
  sites_not_frozen: number;
  baseline_hours: number;
  available_hours: number;
  overtime_hours: number;
  /** baseline ÷ available × 100, without the overtime ceiling. */
  load_pct: number | null;
  relies_on_overtime: boolean;
  weeks_awaiting_approval: number;
}

export interface HomeScheduleCompliance {
  period_days: number;
  scheduled_hours: number;
  done_hours: number;
  /** Baseline jobs later released or cancelled (counted as not done). */
  released_jobs: number;
  value_pct: number | null;
  /** Why there is no value. */
  unavailable: "NO_FROZEN_BASELINE" | null;
}

export interface HomePlanning {
  as_of: string;
  backlog: HomePlanningBacklog;
  week: HomeWeekLoad | null;
  week_unavailable: HomeWeekUnavailable | null;
  schedule_compliance: HomeScheduleCompliance;
}

export interface HomeSlaOpenSplit {
  on_track: number;
  at_risk: number;
  breached: number;
  paused: number;
  no_target: number;
}

export interface HomeSlaClosingOutcome {
  met: number;
  breached: number;
  total: number;
}

export interface HomeSupervisionRequests {
  sla_open: HomeSlaOpenSplit;
  period_days: number;
  sla_closing: HomeSlaClosingOutcome;
  queues: DiQueueCounts;
}

export interface HomeWoBacklogCell {
  nature_code: string | null;
  urgency_code: string | null;
  count: number;
}

export interface HomeSupervisionWorkOrders {
  open: number;
  /** Which "open OT" rule `open` counts (`WoOpenRule`). */
  open_rule: string;
  overdue: number;
  planned: number;
  reactive: number;
  emergency: number;
  without_nature: number;
  cells: HomeWoBacklogCell[];
}

export interface HomeSupervisionPm {
  overdue: number;
  due_today: number;
  due_next_7_days: number;
  period_days: number;
  compliance_done_on_time: number;
  compliance_due: number;
  compliance_pct: number | null;
}

export interface HomeStockItem {
  article_id: number;
  article_code: string;
  article_name: string;
  warehouse_code: string;
  available_qty: number;
  reorder_point: number;
  min_stock: number;
  trigger_type: string;
}

export interface HomeSupervisionStock {
  lines_to_reorder: number;
  articles_to_reorder: number;
  lines_out_of_stock: number;
  items: HomeStockItem[];
}

export interface HomePermitItem {
  permit_id: number;
  code: string;
  permit_type: string;
  asset_code: string;
  expires_at: string;
}

/** Permits found by a check: all counted, the first ones listed. */
export interface HomePermitList {
  total: number;
  items: HomePermitItem[];
  /** Found without a record to open (counted, never dropped). */
  without_record: number;
}

export interface HomeSupervisionSafety {
  open_permits: number;
  /** State of the "permit expiring" notification rule. */
  expiring_rule: "active" | "disabled" | "no_lead" | "missing";
  expiring_lead_minutes: number | null;
  expiring: HomePermitList;
  expired_open: HomePermitList;
  locks_in_place: number;
  permits_with_locks: number;
}

export interface HomeAssetItem {
  id: number;
  asset_code: string;
  name: string;
  status_label: string | null;
  /** A breakdown order keeps the machine stopped, whatever the equipment status says. */
  stopped_by_breakdown: boolean;
  /** That order; null when there is none or without the right to view work orders. */
  breakdown_wo_id: number | null;
  breakdown_wo_code: string | null;
}

export interface HomeSupervisionAssets {
  critical_down: number;
  criticality_label: string | null;
  down_status_labels: string[];
  items: HomeAssetItem[];
}

export interface HomeSupervision {
  as_of: string;
  requests: HomeSupervisionRequests | null;
  work_orders: HomeSupervisionWorkOrders | null;
  pm: HomeSupervisionPm | null;
  stock: HomeSupervisionStock | null;
  safety: HomeSupervisionSafety | null;
  assets: HomeSupervisionAssets | null;
}

// â”€â”€â”€ DI Statistics (File 04) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface DiStatsFilter {
  date_from?: string | null;
  date_to?: string | null;
  entity_id?: number | null;
}

export interface DiStatusCount {
  status: string;
  count: number;
}

export interface DashboardLayoutPayload {
  layout_json: string;
}

export interface SaveDashboardLayoutInput {
  layout_json: string;
}

/** Open requests of one status (the DI module's open backlog). */
export interface DashboardDiStatusSegment {
  status: string;
  count: number;
  avg_age_days: number;
}

export interface DashboardDiStatusChart {
  segments: DashboardDiStatusSegment[];
  available: boolean;
}

export interface DiPriorityCount {
  priority: string;
  count: number;
}

export interface DiTypeCount {
  origin_type: string;
  count: number;
}

export interface DiTrendPoint {
  period: string;
  created: number;
  closed: number;
}

export interface DiEquipmentCount {
  equipment_id: number;
  asset_label: string;
  count: number;
  percentage: number;
}

export interface DiOverdueDi {
  id: number;
  code: string;
  title: string;
  priority: string;
  /** Hours since the first missed SLA target. */
  hours_overdue: number;
}

/** Open requests of one status: how many and how old (days since submission). */
export interface DiBacklogStatus {
  status: string;
  count: number;
  avg_age_days: number;
  max_age_days: number;
}

/** Open requests split by where they stand against their SLA. */
export interface DiSlaOpenSplit {
  on_track: number;
  at_risk: number;
  breached: number;
  /** Waiting on the requester or deferred: clock paused. */
  paused: number;
  no_target: number;
}

export interface DiDispositionCount {
  disposition_code: string;
  count: number;
}

export interface DiStatsPayload {
  total: number;
  pending: number;
  in_progress: number;
  closed: number;
  closed_this_month: number;
  overdue: number;
  sla_met_count: number;
  sla_breached_count: number;
  sla_total: number;
  safety_issues: number;
  status_distribution: DiStatusCount[];
  priority_distribution: DiPriorityCount[];
  type_distribution: DiTypeCount[];
  disposition_distribution: DiDispositionCount[];
  monthly_trend: DiTrendPoint[];
  available_years: number[];
  avg_age_days: number;
  max_age_days: number;
  top_equipment: DiEquipmentCount[];
  overdue_dis: DiOverdueDi[];
  backlog_by_status: DiBacklogStatus[];
  sla_open: DiSlaOpenSplit;
  /** Requests closed in the period (with or without a work order). */
  closed_in_period: number;
  converted_count: number;
  avg_response_hours: number | null;
  avg_conversion_hours: number | null;
}

// â”€â”€â”€ Work Orders (OT) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** Option B lifecycle statuses */
export type WoStatus =
  | "draft"
  | "planning"
  | "ready"
  | "in_progress"
  | "on_hold"
  | "completed"
  | "closed"
  | "cancelled";

export type WoMacroState = "open" | "executing" | "completed" | "closed" | "cancelled";

/**
 * One permit type the plant's rules require of a work order (Rust `wo::domain::RequiredPermitView`):
 * `live` (a permit of that type is linked and not ended), `missing` (none: the start and the
 * resume are refused) or `cleared` (lifted with the permit-issue right at the site and a reason).
 */
export interface RequiredPermitView {
  permit_type_code: string;
  permit_type_name: string;
  /** Arabic name of the type, for the phone (`permit_types.name_ar`); absent when it has none. */
  permit_type_name_ar?: string | null;
  rule_code: string;
  /** The primary rule (`permit_rule_code`): shown first. */
  primary: boolean;
  cleared_at: string | null;
  cleared_by_name: string | null;
  clear_reason: string | null;
  live_permit_code: string | null;
  live_permit_status: string | null;
  state: "live" | "missing" | "cleared";
}

export interface WorkOrder {
  id: number;
  code: string;
  // Classification
  type_id: number;
  status_id: number;
  // Asset context
  equipment_id: number | null;
  component_id: number | null;
  location_id: number | null;
  // People
  requester_id: number | null;
  source_di_id: number | null;
  source_inspection_anomaly_id?: number | null;
  source_ram_ishikawa_diagram_id?: number | null;
  source_ishikawa_flow_node_id?: string | null;
  source_rca_cause_text?: string | null;
  entity_id: number | null;
  planner_id: number | null;
  approver_id: number | null;
  assigned_team_id: number | null;
  primary_responsible_id: number | null;
  // Urgency
  urgency_id: number | null;
  // Core description
  title: string;
  description: string | null;
  // Timing
  planned_start: string | null;
  planned_end: string | null;
  /** Old fixed shift code, readable on work orders planned before the Classe horaire shifts. */
  shift: WoShift | null;
  /** Classe horaire version the work order is planned on, and the window it was planned with. */
  shift_class_version_id: number | null;
  shift_class_label: string | null;
  shift_start: string | null;
  shift_end: string | null;
  scheduled_at: string | null;
  actual_start: string | null;
  actual_end: string | null;
  mechanically_completed_at: string | null;
  technically_verified_at: string | null;
  closed_at: string | null;
  cancelled_at: string | null;
  /** The report written at mechanical completion. */
  conclusion?: string | null;
  // Duration accumulators
  expected_duration_hours: number | null;
  /** People the job takes; planning books duration × crew size. */
  planned_crew_size: number | null;
  actual_duration_hours: number | null;
  active_labor_hours: number | null;
  total_waiting_hours: number | null;
  downtime_hours: number | null;
  planned_downtime_hours: number | null;
  /** The job needs the equipment stopped: planning checks it against shutdown windows. */
  requires_shutdown: boolean;
  // Cost accumulators
  labor_cost: number | null;
  parts_cost: number | null;
  service_cost: number | null;
  total_cost: number | null;
  // Close-out evidence
  recurrence_risk_level: string | null;
  production_impact_id: number | null;
  root_cause_summary: string | null;
  corrective_action_summary: string | null;
  verification_method: string | null;
  // Metadata
  notes: string | null;
  cancel_reason: string | null;
  parts_actuals_confirmed: boolean;
  service_cost_input: number | null;
  reopen_count: number;
  last_closed_at: string | null;
  requires_permit: boolean;
  /**
   * The plant rule (Règles d'exigence de permis) that flagged this work order "permit required"
   * when it was converted from a request, and the permit type it calls for.
   */
  permit_rule_code: string | null;
  permit_rule_permit_type: string | null;
  /** Who cleared that flag (permit-issue right), when and why. */
  permit_rule_cleared_by_id: number | null;
  permit_rule_cleared_at: string | null;
  permit_rule_clear_reason: string | null;
  /** The requirement came from the request it was converted from, flagged "sécurité" (cleared like a rule flag). */
  permit_from_safety_di?: boolean;
  /** Created and started by the dépannage path: unscheduled, planning validated after the fact. */
  is_depannage?: boolean;
  /** "Panne constatée à" (UTC) of a dépannage. */
  breakdown_at?: string | null;
  /** "Machine arrêtée" of a dépannage. */
  machine_stopped?: boolean | null;
  /** After-the-fact validation of a dépannage (empty until validated). */
  validated_by_id?: number | null;
  validated_at?: string | null;
  validation_auto_approved?: boolean | null;
  entity_sync_id?: string | null;
  closeout_validation_profile_id?: number | null;
  closeout_validation_passed?: boolean;
  no_downtime_attestation?: boolean;
  no_downtime_attestation_reason?: string | null;
  /** "Vraie panne" (migration 304): true the equipment failed (always once its failure record exists), false it did not, null not decided yet or not corrective work. */
  is_failure?: boolean | null;
  row_version: number;
  created_at: string;
  updated_at: string;
  // Join fields (populated by queries)
  status_code?: string | null;
  status_label?: string | null;
  status_color?: string | null;
  type_code?: string | null;
  type_label?: string | null;
  /** Arabic label of the OT type, for the phone; absent when it has none. */
  type_label_ar?: string | null;
  /** The plant's sub-type (`WORK.ORDER_SUBTYPES`), under the nature of the OT type. */
  subtype_id?: number | null;
  subtype_code?: string | null;
  subtype_label?: string | null;
  /** EN 13306 maintenance nature of the OT type (`MaintenanceNatureCode`). */
  nature_code?: MaintenanceNatureCode | null;
  nature_label?: string | null;
  /** Level of the shared DI / OT urgency scale. */
  urgency_code?: UrgencyCode | null;
  /** 1 = most urgent … 5 = least urgent. */
  urgency_rank?: number | null;
  urgency_label?: string | null;
  /** Arabic label of the urgency level, for the phone; absent when it has none. */
  urgency_label_ar?: string | null;
  urgency_color?: string | null;
  asset_code?: string | null;
  asset_label?: string | null;
  planner_username?: string | null;
  responsible_username?: string | null;
  planner_display_name?: string | null;
  responsible_display_name?: string | null;
  /** Display enrichment — source DI (JOIN). Prefer over source_di_id in UI. */
  source_di_code?: string | null;
  source_di_title?: string | null;
  source_di_status?: string | null;
  /** Crew label (teams.code + name). Prefer over assigned_team_id in UI. */
  assigned_team_code?: string | null;
  assigned_team_name?: string | null;
  assigned_team_label?: string | null;
  /** Latest Planning commitment for this WO (source_type=work_order). */
  schedule_commitment_id?: number | null;
  schedule_frozen?: boolean | null;
  /** PRD §6.5 lifecycle state derived from the WO's facts (Rust `wo::lifecycle`). */
  lifecycle_state?: string | null;
  /**
   * "Déconsignation à faire": mechanically complete with a lock still fitted under one of its
   * permits (Rust `permit::wo_gate::deisolation_pending_sql`); derived on read.
   */
  deisolation_pending?: boolean;
  /**
   * Every permit type the plant's rules require of this work order (Rust `permit::required_set`,
   * CMMS Advisor 2026-11-04), each live, missing or cleared: filled by `get_wo` and by the clearing
   * of a type (Rust `permit::wo_gate::required_permit_views`).
   */
  required_permits?: RequiredPermitView[];
  /** The permit handled on paper: filled as `required_permits` is; null when it does not apply. */
  paper_permit?: PaperPermitView | null;
  /** Inspection round of the finding the OT comes from (directly or through its request). */
  source_inspection_round_id?: number | null;
  source_inspection_round_code?: string | null;
  source_inspection_round_title?: string | null;
  source_inspection_round_scheduled_at?: string | null;
  /** PM plan / occurrence whose finding raised this OT: a failure found by preventive maintenance. */
  source_pm_plan_id?: number | null;
  source_pm_plan_code?: string | null;
  source_pm_plan_title?: string | null;
  source_pm_occurrence_id?: number | null;
  /** Due date of the plan date this OT was made from. */
  pm_due_at?: string | null;
  /** Work still ahead and due day past: the engine's one rule (`wo_late_sql`). */
  overdue?: boolean | undefined;
  /** The day the order is due, `YYYY-MM-DD`: late from the day after it. */
  due_day?: string | null | undefined;
  /** Equipment class of the machine (`EQUIPMENT.CLASS`). */
  asset_class_code?: string | null;
}

export interface WoTransitionRow {
  id: number;
  wo_id: number;
  from_status: string;
  to_status: string;
  action: string;
  actor_id: number | null;
  reason_code: string | null;
  notes: string | null;
  acted_at: string;
  /** Lifecycle state right after the transition (null before Phase 6.4). */
  lifecycle_state?: string | null;
}

/** An OT type without a maintenance nature (`list_work_order_types_to_review`). */
export interface WorkOrderTypeToReview {
  id: number;
  code: string;
  label: string;
  is_active: boolean;
  /** Work orders of this type (any status). */
  work_order_count: number;
}

/** Give a plant's own OT type its nature (`set_work_order_type_nature`, ref.manage). */
export interface SetWorkOrderTypeNatureInput {
  type_id: number;
  nature: MaintenanceNatureCode;
  /** At least 10 characters. */
  reason: string;
}

/** EN 13306 maintenance nature (reference list `WORK.MAINTENANCE_NATURES`, fixed by Maintafox). */
export type MaintenanceNatureCode =
  | "corrective_immediate"
  | "corrective_deferred"
  | "preventive_predetermined"
  | "preventive_condition_based"
  | "preventive_predictive"
  | "improvement";

/** A plant's OT sub-type (COMPANY list `WORK.ORDER_SUBTYPES`) under one protected nature. */
export interface WorkOrderSubtypeOption {
  id: number;
  code: string;
  label: string;
  nature: MaintenanceNatureCode | null;
  is_active: boolean;
}

/** OT type (reference list `WORK.ORDER_TYPES`, fixed by Maintafox) with its protected nature. */
export interface WorkOrderTypeOption {
  /** `reference_values.id` (what work orders store as `type_id`). */
  id: number;
  code: string;
  /** French label. */
  label: string;
  label_en: string;
  /** Null only for a type carried over from a plant's own list without a nature. */
  nature: MaintenanceNatureCode | null;
  nature_label: string | null;
  nature_label_en: string | null;
  is_system: boolean;
  is_active: boolean;
}

/** Lifecycle status row (`work_order_statuses`) — codes & sequence are engine-managed. */
export interface WorkOrderStatusOption {
  id: number;
  code: string;
  label: string;
  color: string;
  macro_state: string;
  is_terminal: boolean;
  is_system: boolean;
  sequence: number;
}

export interface UpdateWorkOrderStatusInput {
  label?: string | null;
  color?: string | null;
}

export interface WoCreateInput {
  type_code: string;
  equipment_id?: number | null;
  location_id?: number | null;
  source_di_id?: number | null;
  source_inspection_anomaly_id?: number | null;
  source_ram_ishikawa_diagram_id?: number | null;
  source_ishikawa_flow_node_id?: string | null;
  source_rca_cause_text?: string | null;
  entity_id?: number | null;
  planner_id?: number | null;
  /** Level of the shared DI / OT urgency scale. */
  urgency_code?: UrgencyCode | null;
  /** The plant's sub-type code; must belong to the nature of the OT type. */
  subtype_code?: string | null;
  title: string;
  description?: string | null;
  notes?: string | null;
  planned_start?: string | null;
  planned_end?: string | null;
  shift?: WoShift | null;
  expected_duration_hours?: number | null;
  creator_id: number;
  requires_permit?: boolean;
}

export interface WoDraftUpdateInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  type_code?: string | null;
  equipment_id?: number | null;
  location_id?: number | null;
  description?: string | null;
  planned_start?: string | null;
  planned_end?: string | null;
  shift?: WoShift | null;
  expected_duration_hours?: number | null;
  notes?: string | null;
  urgency_code?: UrgencyCode | null;
  /** Sub-type code; "" removes it. Changing the type without a sub-type removes it. */
  subtype_code?: string | null;
  requires_permit?: boolean;
}

export interface WoListFilter {
  status_codes?: string[] | null;
  /** Derived PRD lifecycle states (see `src/utils/wo-lifecycle.ts`). */
  lifecycle_states?: string[] | null;
  type_codes?: string[] | null;
  equipment_id?: number | null;
  entity_id?: number | null;
  planner_id?: number | null;
  /** Only the work orders without a planner ("planificateur à désigner"). */
  planner_unassigned?: boolean | null;
  primary_responsible_id?: number | null;
  urgency_code?: UrgencyCode | null;
  source_di_id?: number | null;
  search?: string | null;
  date_from?: string | null;
  date_to?: string | null;
  /** Only work still ahead: the "open OT" count's rule (`wo::backlog::OPEN_STATUS_SQL`). */
  open_only?: boolean | null;
  /** Only overdue work: the "overdue OT" count's rule (`wo::backlog::wo_late_sql`). */
  overdue_only?: boolean | null;
  /** Only OTs not yet closed: the reports' / analytics "open OT" rule (`wo::backlog::NOT_CLOSED_SQL`). */
  not_closed_only?: boolean | null;
  /** Only work completed in `[completed_from, completed_to)` (ISO instants): the SMRP work-mix population. */
  completed_from?: string | null;
  completed_to?: string | null;
  /** Only the work orders behind the failures a RAMS figure counts (same period, class, site). */
  rams_failures?: WoRamsFailureScope | null;
  limit: number;
  offset: number;
}

/** Scope of a RAMS failure figure (`wo::queries::WoRamsFailureScope`). */
export interface WoRamsFailureScope {
  period_start: string;
  period_end: string;
  equipment_class_id?: number | null;
  org_node_id?: number | null;
}

export interface WoListPage {
  items: WorkOrder[];
  total: number;
  /** Work orders outside the user’s sites (site-scoped roles), whatever the filters; 0 plant-wide. */
  hidden_outside_scope: number;
  /** Work orders without an org node (plant-wide users only), whatever the filters; 0 plant-wide. */
  hidden_without_site: number;
}

export interface WoGetResponse {
  wo: WorkOrder;
  transitions: WoTransitionRow[];
}

/** Why the signed-in user carries out a work order (`get_wo_execution_standing`, L5-08). */
export type WoExecutionActorRole = "assignee" | "team_member" | "planner" | "approver";

/**
 * Whether the signed-in user carries out the work order (its assignee, a member of its team, its
 * planner, or an `ot.approve` holder at its site), and else why not: a `GATE_WO_EXECUTION_*` code
 * with the names it shows (`assignee`, `team`).
 */
export interface WoExecutionStanding {
  actor: WoExecutionActorRole | null;
  refusal: { code: string; params: Record<string, string> } | null;
  /** The user created this work order and it is not released yet (a draft): they may cancel it. */
  own_draft: boolean;
}

export interface WoCancelInput {
  id: number;
  expected_row_version: number;
  actor_id: number;
  cancel_reason: string;
}

// â”€â”€ WO File 02 â€” Planning, Labor, Completion types â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** Old fixed shift codes: still shown on work orders planned with them, refused on new plans. */
export type WoShift = "morning" | "afternoon" | "night" | "full_day";

/** One shift window the assigned team works on the planned day (`list_wo_shift_options`). */
export interface WoShiftOption {
  class_version_id: number;
  schedule_class_id: number;
  class_label: string;
  shift_start: string;
  shift_end: string;
  break_minutes: number;
  net_hours: number;
  /** Members on this window that day, and those not fully absent. */
  members: number;
  members_available: number;
}

export interface WoShiftOptions {
  team_id: number | null;
  day: string | null;
  options: WoShiftOption[];
  /** Why nothing is offered: `no_team` | `no_day` | `no_shift`. */
  reason: string | null;
}

export interface WoPlanInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  /** null: the recorded planner is kept (empty stays empty: "planificateur à désigner"). */
  planner_id: number | null;
  /** Optional; ignored when a schedule commitment exists (Planning SSOT). */
  planned_start?: string | null;
  planned_end?: string | null;
  /** Old fixed codes are refused; choose `shift_class_version_id`. */
  shift?: WoShift | null;
  /** A window of the team's Classe horaire on the planned day; omitted keeps the current one. */
  shift_class_version_id?: number | null;
  /** Removes the shift. */
  clear_shift?: boolean;
  expected_duration_hours?: number | null;
  /** People the job takes; omitted keeps the current one. */
  planned_crew_size?: number | null;
  /** Removes the crew size. */
  clear_crew_size?: boolean;
  planned_downtime_hours?: number | null;
  urgency_code?: UrgencyCode | null;
}

export interface WoAssignInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  assigned_team_id?: number | null;
  primary_responsible_id?: number | null;
  scheduled_at?: string | null;
  /** Only the emergency override (`emergency_reassign_wo`) needs a reason. */
  override_reason?: string;
}

export interface WoEmergencyReassignInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  assigned_team_id?: number | null;
  primary_responsible_id?: number | null;
  override_reason: string;
  /** The new team's shift window; omitted keeps the current one, which the new team must work. */
  shift_class_version_id?: number | null;
  /** Removes the shift. */
  clear_shift?: boolean;
}

/**
 * The permit of a work order handled on paper, because the permits module is not in the licence
 * (Rust `permit::paper`), and who last confirmed it.
 */
export interface PaperPermitView {
  /** The permit is handled on paper now; false when only an earlier confirmation is kept. */
  on_paper: boolean;
  confirmed_at: string | null;
  confirmed_by_name: string | null;
}

export interface WoStartInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  /** "Le permis papier est en place": asked by the engine (`PAPER_PERMIT_TO_CONFIRM`), recorded. */
  paper_permit_confirmed?: boolean;
}

/**
 * Dépannage: creates a corrective work order and starts it at once (one transaction). The actor is
 * the signed-in user (set by the backend).
 */
export interface WoDepannageInput {
  equipment_id: number;
  /** An OT type of a corrective nature; omitted: the plant's type for immediate corrective work. */
  type_code?: string | null;
  urgency_code?: string | null;
  subtype_code?: string | null;
  title: string;
  description?: string | null;
  /** "Panne constatée à": required, not in the future (the screen defaults it to now). */
  breakdown_at: string;
  /** "Machine arrêtée": required, no default. */
  machine_stopped: boolean;
  /** Who carries the work out; omitted: the user (another person needs ot.emergency_assign). */
  assignee_id?: number | null;
  requires_permit?: boolean | null;
  /** Answer about the paper permit, once asked: true starts, false leaves the order ready. */
  paper_permit_confirmed?: boolean | null;
}

/** Where a dépannage stopped: started, or ready ("prête") and waiting for its permit. */
export type DepannageOutcome = "started" | "waiting_for_permit";

/**
 * The dépannage just created. A dépannage is never refused because a permit is needed: it then
 * stays ready, assigned, not started, until every required permit is live (the normal start).
 */
export interface WoDepannageStartResult {
  wo: WorkOrder;
  /** The breakdown was found more than 7 days ago (a warning). */
  breakdown_old_warning: boolean;
  outcome: DepannageOutcome;
  /** Every permit type code it waits for, sorted ("En attente de permis : …"); empty when started, or when a permit of no particular type is required. */
  required_permit_types: string[];
  /** The permit drafts written for it, at most one per required type (only when the user may issue permits at its site). */
  permit_draft_ids: number[];
}

/** A dépannage after its breakdown time changed, and whether that breakdown is more than 7 days old. */
export interface WoDepannageResult {
  wo: WorkOrder;
  breakdown_old_warning: boolean;
}

/** "Rejoindre" a work order in progress or on hold (`join_wo`): one's own labour starts now. */
export interface WoJoinInput {
  wo_id: number;
}

/** Changes the "Panne constatée à" of a dépannage until it is closed (audited). */
export interface WoBreakdownAtInput {
  wo_id: number;
  expected_row_version: number;
  breakdown_at: string;
}

/** "Vraie panne" of an open corrective work order (`set_work_order_failure_flag`, ot.edit; audited). */
export interface WoFailureFlagInput {
  wo_id: number;
  is_failure: boolean;
  expected_row_version: number;
}

/** After-the-fact validation of a dépannage (`validate_depannage_wo`, ot.approve, never its starter). */
export interface WoDepannageValidateInput {
  wo_id: number;
  expected_row_version: number;
}

/** Times of a dépannage in hours (EN 13306, `get_depannage_times`); null while an end is unknown. */
export interface DepannageTimes {
  breakdown_at: string | null;
  downtime_start: string | null;
  restored_at: string | null;
  response_hours: number | null;
  active_repair_hours: number | null;
  restore_hours: number | null;
  stopped_hours: number | null;
  /** Nobody validated it and the rule of its site approves it automatically at the close. */
  approved_at_close: boolean;
}

export interface WoPauseInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  delay_reason_id: number;
  comment?: string | null;
}

export interface WoResumeInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  /** Estimated remaining time (hours, > 0) for the permit gate instead of the full expected duration. */
  estimated_remaining_hours?: number | null;
  /** The paper permit is in place, asked again at each resume (see `WoStartInput`). */
  paper_permit_confirmed?: boolean;
}

export interface WoHoldInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  delay_reason_id: number;
  comment?: string | null;
}

export interface WoMechCompleteInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  actual_end?: string | null;
  actual_duration_hours?: number | null;
  conclusion?: string | null;
}

// ── Option B lifecycle inputs ───────────────────────────────────────────────

export interface WoSubmitInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
}

export interface WoMarkReadyInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
}

export interface WoEvaluateReadinessInput {
  wo_id: number;
}

export interface WoReadinessCheck {
  code: string;
  category: string;
  severity: string;
  blocking: boolean;
  phase: string;
  outcome: string;
  message?: string | null;
}

/** Matches backend `ReadinessReport` from evaluate_wo_readiness. */
export interface WoReadinessResult {
  wo_id: number;
  can_mark_ready: boolean;
  blocking_failed: number;
  recommended_failed: number;
  checks: WoReadinessCheck[];
}

export interface WoReturnToPlanningInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  reason?: string | null;
}

export interface WoApprovePlanningInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
}

export interface WoMechCompleteResponse {
  wo: WorkOrder;
  errors: WoPreflightError[];
}

export interface WoPreflightError {
  code: string;
  message: string;
}

/** Structured mech-complete readiness item (evaluate_wo_completion_gates). */
export interface WoCompletionGate {
  code: string;
  passed: boolean;
  required: boolean;
  /** Passed only because the cause is declared not yet known: empty, and not asked for now. */
  not_applicable?: boolean | undefined;
  detail?: string | null;
  /** On the `ROOT_CAUSE` gate only: the close-out policy on "Cause non encore connue". */
  undetermined_cause?: UndeterminedCauseRule | null;
  /** On the `PARTS` gate only: the non-stock purchases it waits for. */
  awaiting_purchase?: AwaitingPurchase | null;
}

/** Non-stock lines still being bought, and the other planned lines still to be marked. */
export interface AwaitingPurchase {
  lines: number;
  other_lines: number;
}

/** Whether a cause not yet known is accepted, and the description the close then asks for. */
export interface UndeterminedCauseRule {
  allowed: boolean;
  /** Characters the failure description must hold for the close. */
  notes_min: number;
}

export interface WoCloseInput {
  wo_id: number;
  actor_id: number;
  expected_row_version: number;
  no_downtime_attestation?: boolean | null;
  no_downtime_attestation_reason?: string | null;
  fmeca_parts_override_reason?: string | null;
  fmeca_parts_override_signed_by_id?: number | null;
  fmeca_parts_override_signer_password?: string | null;
  /** "Vraie panne": null/absent keeps the stored decision, else a corrective work order is a failure. */
  is_failure?: boolean | null;
}

export interface WoLaborEntry {
  id: number;
  work_order_id: number;
  intervener_id: number;
  intervener_name: string | null;
  skill: string | null;
  started_at: string | null;
  ended_at: string | null;
  hours_worked: number | null;
  hourly_rate: number | null;
  notes: string | null;
  created_at: string;
}

export interface WoAddLaborInput {
  work_order_id: number;
  intervener_id: number;
  started_at?: string | null;
  skill?: string | null;
  hourly_rate?: number | null;
  notes?: string | null;
}

export interface WoCloseLaborInput {
  id: number;
  ended_at: string;
  hours_worked?: number | null;
}

export interface WoTask {
  id: number;
  work_order_id: number;
  sequence: number;
  description: string;
  is_mandatory: boolean;
  is_completed: boolean;
  completed_at: string | null;
  completed_by_id: number | null;
}

export interface WoPartUsage {
  id: number;
  work_order_id: number;
  part_id: number | null;
  part_label: string | null;
  quantity_planned: number | null;
  quantity_actual: number | null;
  unit_cost: number | null;
  notes: string | null;
}

export interface WoCostSummary {
  labor_cost: number;
  parts_cost: number;
  service_cost: number;
  total_cost: number;
  expected_duration_hours: number | null;
  actual_duration_hours: number | null;
}

// â”€â”€ WO Execution sub-entity types (from wo-execution-service) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type TaskResultCode = "ok" | "nok" | "na" | "deferred" | "cancelled";

export type DowntimeType = "full" | "partial" | "standby" | "quality_loss";

/** Task row as returned by execution commands (raw FK columns). */
export interface WoExecTask {
  id: number;
  work_order_id: number;
  task_description: string;
  sequence_order: number;
  estimated_minutes: number | null;
  is_mandatory: boolean;
  is_completed: boolean;
  completed_by_id: number | null;
  completed_at: string | null;
  result_code: TaskResultCode | null;
  notes: string | null;
  /** "planned" | "execution_added" | "generated" — enriched by backend JOIN */
  origin?: string | null | undefined;
  /** What a NOK result found (migration 256). */
  finding_note?: string | null | undefined;
  /** The work order opened to deal with a NOK result (migration 256). */
  follow_up_work_order_id?: number | null | undefined;
}

/** Labor/intervener row as returned by execution commands (raw FK columns). */
export interface WoIntervener {
  id: number;
  work_order_id: number;
  /** Login of the person, when they have one. */
  intervener_id: number | null;
  /** The person (personnel register); people without a login are booked by this. */
  personnel_id?: number | null;
  /** Paid at the overtime rate. */
  is_overtime?: boolean;
  skill_id: number | null;
  started_at: string | null;
  ended_at: string | null;
  hours_worked: number | null;
  hourly_rate: number | null;
  notes: string | null;
  intervener_display_name?: string | null;
  skill_label?: string | null;
  /** `provided` | `rate_card` | `missing` — how hourly_rate was obtained. */
  rate_source?: string;
}

/** Part row as returned by execution commands (raw FK columns). */
export interface WoExecPart {
  id: number;
  work_order_id: number;
  article_id: number | null;
  article_ref: string | null;
  quantity_planned: number;
  quantity_used: number | null;
  unit_cost: number | null;
  stock_location_id: number | null;
  reservation_id: number | null;
  quantity_reserved: number;
  quantity_issued: number;
  notes: string | null;
  article_label?: string | null;
  /** Catalogue name of the article; null for a free-text line. */
  article_name?: string | null;
  /** "planned" | "execution_added" — origin of this part line */
  origin?: string | null | undefined;
  /**
   * "pending" | "used" | "not_used" | "cancelled" (a planned line withdrawn while the work order
   * was prepared: kept for the history, out of every count, cost and reservation).
   */
  consumption_status?: string | null;
  not_used_reason_id?: number | null;
  not_used_comment?: string | null;
  /** Enriched label for the not-used reason (JOIN from reference_values) */
  not_used_reason_label?: string | null;
  /** Required for the job (short: blocks the plan) or optional (short: only warns). */
  is_required: boolean;
  /** Stock unit symbol of the article; null for a free-text line. */
  unit_symbol?: string | null;
  /**
   * Used quantity of a stock article not yet issued from the store ("à sortir"): recorded by
   * someone without the stock right (inv.manage); the storekeeper issues it or cancels it.
   */
  pending_issue_qty: number;
  /**
   * Hors-stock article (stocking type NON_STOCK, L3-04): bought for this work order, received
   * without any stock movement; its use is the receipt.
   */
  is_non_stock: boolean;
  /** Hors-stock quantity received from the supplier ("reçu"). */
  non_stock_received_qty: number;
  /** Optional "remis à <personne>" of a received hors-stock part. */
  handed_to_personnel_id: number | null;
}

/** A hors-stock article (L3-04): bought for one work order, never in the store. */
export interface NonStockArticle {
  id: number;
  article_code: string;
  article_name: string;
  unit_value_id: number | null;
  unit_symbol: string | null;
  origin_work_order_id: number | null;
  origin_work_order_code: string | null;
  /** null | "TO_REVIEW" | "REVIEWED" | "DUPLICATE" */
  catalogue_review_state: string | null;
  duplicate_of_article_id: number | null;
  is_active: boolean;
}

/** Ask for a hors-stock part on a work order: reuse `article_id`, or describe a new one. */
export interface CreateWoNonStockPurchaseInput {
  work_order_id: number;
  article_id: number | null;
  article_name: string | null;
  unit_value_id: number | null;
  quantity: number;
  /** Estimated unit price (tenant currency): approval amount and starting order price. */
  estimated_unit_cost: number | null;
  notes: string | null;
  reason: string | null;
}

export interface WoNonStockPurchase {
  part: WoExecPart;
  article: NonStockArticle;
  requisition: { id: number; req_number: string; status: string };
}

/** Catalogue review of a hors-stock article. */
export interface ReviewNonStockArticleInput {
  article_id: number;
  action: "KEEP" | "PROMOTE" | "DUPLICATE";
  duplicate_of_article_id: number | null;
}

/** A work-order part line "à sortir", with its work order, for the storekeeper's issue desk. */
export interface WoPartToIssue extends WoExecPart {
  wo_code: string;
  wo_title: string | null;
  wo_status_code: string;
  /** `warehouse/location` codes of the line's stock location, when it has one. */
  location_label: string | null;
}

export interface IssueWoPartToIssueInput {
  wo_part_id: number;
  /** The quantity issued: the quantity "à sortir", or a correction of it (reason required). */
  quantity: number;
  /** The location the part leaves from (a line without a reservation). */
  stock_location_id: number | null;
  correction_reason: string | null;
}

export interface CancelWoPartToIssueInput {
  wo_part_id: number;
  reason: string;
}

// ── Plan vs Actual adherence ──────────────────────────────────────────────────

/** Matches backend `wo::plan_adherence::WoPlanAdherence`. */
export interface WoPlanAdherence {
  wo_id: number;
  parts_planned: number;
  parts_used: number;
  parts_unused: number;
  parts_extra: number;
  tasks_planned: number;
  tasks_done: number;
  tasks_added: number;
  tasks_cancelled: number;
  planned_hours: number | null;
  actual_hours: number | null;
  time_variance_hours: number | null;
  /** planned / actual × 100 when actual > 0 */
  efficiency_pct: number | null;
  /** Planned and actual costs of the order's cost table; null when it has no figure. */
  planned_parts_cost: number | null;
  actual_parts_cost: number | null;
  planned_labor_cost: number | null;
  actual_labor_cost: number | null;
  /**
   * Actual against planned total cost; null when no cost was planned, nothing is booked yet, or
   * labour is booked without a planned labour cost.
   */
  cost_variance_pct: number | null;
  planned_downtime_hours: number | null;
  actual_downtime_hours: number;
  downtime_variance_hours: number | null;
  primary_downtime_cause: string | null;
}

// ── Execution events timeline ────────────────────────────────────────────────

export interface WoExecutionEvent {
  id: number;
  work_order_id: number;
  occurred_at: string;
  event_type: string;
  summary_key: string;
  summary_params_json: string | null;
  entity_kind: string | null;
  entity_id: number | null;
  actor_id: number | null;
  actor_display_name?: string | null;
}

// ── Work order tools ─────────────────────────────────────────────────────────

export interface WoTool {
  id: number;
  work_order_id: number;
  origin: string;
  tool_code: string | null;
  tool_label: string;
  usage_status: string;
  notes: string | null;
  created_at: string;
}

export interface AddWoToolInput {
  wo_id: number;
  tool_label: string;
  tool_code?: string | null;
  origin?: string;
  notes?: string | null;
}

// ── Attachment phase ─────────────────────────────────────────────────────────

export type WoAttachmentPhase = "before" | "during" | "after" | "evidence";

export interface WoDelaySegment {
  id: number;
  work_order_id: number;
  started_at: string;
  ended_at: string | null;
  delay_reason_id: number | null;
  comment: string | null;
  entered_by_id: number | null;
  /** Read with the segment by `list_delay_segments`. */
  delay_reason_code?: string | null;
  delay_reason_label?: string | null;
  entered_by_name?: string | null;
}

export interface WoDowntimeSegment {
  id: number;
  work_order_id: number;
  started_at: string;
  ended_at: string | null;
  downtime_type: DowntimeType;
  comment: string | null;
  /** Phase 2: mechanical | electrical | waiting_spare | waiting_approval | operator_unavailable */
  classification_code?: string | null;
}

/** Backlog heatmap (PRD §6.5): planned load per day vs crew capacity. */
export interface WoBacklogHeatmapInput {
  start_date?: string | null;
  weeks: number;
}

export interface WoBacklogDay {
  date: string;
  planned_hours: number;
  wo_count: number;
  unestimated_count: number;
  /** null when no capacity rule is configured. */
  capacity_hours: number | null;
  overloaded: boolean;
}

export interface WoBacklogBucket {
  wo_count: number;
  estimated_hours: number;
  unestimated_count: number;
}

export interface WoBlockedCategory {
  category: string;
  wo_count: number;
  waiting_hours: number;
}

export interface WoBacklogHeatmap {
  start_date: string;
  days: WoBacklogDay[];
  capacity_configured: boolean;
  unscheduled: WoBacklogBucket;
  overdue: WoBacklogBucket;
  blocked: WoBlockedCategory[];
}

export interface WoStatsPayload {
  total: number;
  in_progress: number;
  completed: number;
  overdue: number;
  by_status: { status: string; count: number }[];
  /** Counts per derived PRD lifecycle state, in PRD order. */
  by_lifecycle: { status: string; count: number }[];
  by_urgency: { urgency: string; count: number }[];
  daily_completed: { date: string; count: number }[];
  by_entity: { entity: string; count: number }[];
}

// â”€â”€â”€ Admin & Governance â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AdminStatsPayload {
  active_users: number;
  inactive_users: number;
  total_roles: number;
  system_roles: number;
  custom_roles: number;
  active_sessions: number;
  unassigned_users: number;
  emergency_grants_active: number;
}

export interface UserProfile {
  id: number;
  username: string;
  personnel_id: number | null;
  display_name: string | null;
  email: string | null;
  phone: string | null;
  language: string | null;
  identity_mode: string;
  created_at: string;
  password_changed_at: string | null;
  pin_configured: boolean;
  role_name: string | null;
}

export interface UpdateProfileInput {
  display_name?: string | null;
  email?: string | null;
  phone?: string | null;
  language?: string | null;
}

export interface ChangePasswordInput {
  current_password: string;
  new_password: string;
}

export interface SessionHistoryEntry {
  id: number | string;
  device_label: string | null;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  status: string;
}

export interface TrustedDeviceEntry {
  id: string;
  device_label: string | null;
  trusted_at: string;
  last_seen_at: string | null;
  is_revoked: boolean;
}

export interface UserPresence {
  user_id: number;
  status: "active" | "idle" | "offline";
  last_activity_at: string | null;
}

/** Where the current user holds each permission (step 6, `get_my_access`). */
export interface MyAccess {
  /** Every permission (administrator). */
  all: boolean;
  /** Permissions held plant-wide. */
  everywhere: string[];
  /** Org node id → permissions held on that node and below only. */
  by_node: Record<string, string[]>;
}

export interface CreateUserInput {
  username: string;
  identity_mode: string;
  /** Role assigned at creation (required). */
  role_id: number;
  /** Where the role applies: absent / null plant-wide, else that org node and below (site-only
   * user, step 6). Administrator roles are plant-wide only. */
  scope_node_id?: number | null;
  personnel_id?: number | null;
  initial_password?: string | null;
  force_password_change?: boolean;
  /** Name shown as author and approver; blank: the linked personnel record's name. */
  display_name?: string | null;
}

/** Role row for create-user dropdown (adm.users; no permission matrix). */
export interface AssignableRoleSummary {
  id: number;
  name: string;
  description: string | null;
  role_type: string;
  status: string;
  is_system: boolean;
}

export interface SetPinInput {
  current_password: string;
  new_pin: string;
}

export interface ClearPinInput {
  current_password: string;
}

export interface PinUnlockInput {
  pin: string;
}

export interface PasswordPolicySettings {
  max_age_days: number;
  warn_days_before_expiry: number;
  min_length: number;
  require_uppercase: boolean;
  require_lowercase: boolean;
  require_digit: boolean;
  require_special: boolean;
  /**
   * Stored keys that could not be read: the values above are then the stricter of the stored
   * and shipped ones until the policy is saved again. Ignored by `set_password_policy`.
   */
  unreadable_keys: string[];
}

/** Sign-in lockout thresholds (`get_lockout_policy` / `set_lockout_policy`). */
export interface LockoutPolicySettings {
  max_attempts: number;
  lockout_minutes: number;
  progressive: boolean;
}

export interface RbacSettingEntry {
  key: string;
  value: string;
  description: string | null;
}

// â”€â”€â”€ Admin Users & Roles (SP06-F01) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface RoleAssignmentSummary {
  assignment_id: number;
  role_id: number;
  role_name: string;
  scope_type: string;
  scope_reference: string | null;
  valid_from: string | null;
  valid_to: string | null;
  is_emergency: boolean;
  emergency_expires_at: string | null;
  /** Name of the org node / team the assignment is limited to (null = whole plant). */
  scope_label: string | null;
}

export interface UserWithRoles {
  id: number;
  username: string;
  display_name: string | null;
  personnel_id: number | null;
  email: string | null;
  phone: string | null;
  identity_mode: string;
  is_active: boolean;
  force_password_change: boolean;
  last_seen_at: string | null;
  last_login_at: string | null;
  locked_until: string | null;
  /** A sign-in lockout is still running. */
  is_locked: boolean;
  roles: RoleAssignmentSummary[];
}

export interface UserScopeAssignment {
  id: number;
  user_id: number;
  role_id: number;
  scope_type: string;
  scope_reference: string | null;
  valid_from: string | null;
  valid_to: string | null;
  assigned_by_id: number | null;
  notes: string | null;
  is_emergency: boolean;
  emergency_reason: string | null;
  emergency_expires_at: string | null;
  created_at: string;
  deleted_at: string | null;
}

export interface UserDetail {
  user: UserWithRoles;
  scope_assignments: UserScopeAssignment[];
  effective_permissions: string[];
}

export interface UserListFilter {
  is_active?: boolean;
  status?: "active" | "inactive" | "locked";
  identity_mode?: string;
  search?: string;
  role_id?: number;
  /** Users with an assignment on this org node or below it. */
  org_node_id?: number;
}

/** Disable / enable an account; the reason goes to the admin change ledger. */
export interface SetUserActiveInput {
  user_id: number;
  reason: string;
}

/** Org node a role assignment can be limited to (covers the node and below). */
export interface AssignableScopeNode {
  id: number;
  parent_id: number | null;
  code: string;
  name: string;
  type_label: string | null;
  depth: number;
}

export interface CloneRoleInput {
  source_role_id: number;
  name: string;
  description?: string | null;
}

export interface RoleHolderCount {
  role_id: number;
  active_users: number;
}

export interface RoleEditorCatalog {
  permissions: PermissionWithSystem[];
  dependencies: PermissionDependencyRow[];
  role_holders: RoleHolderCount[];
}

export interface UpdateUserInput {
  user_id: number;
  username?: string;
  display_name?: string | null;
  email?: string | null;
  phone?: string | null;
  personnel_id?: number | null;
  force_password_change?: boolean;
  is_active?: boolean;
}

export interface AssignRoleScopeInput {
  user_id: number;
  role_id: number;
  scope_type: string;
  scope_reference?: string | null;
  valid_from?: string | null;
  valid_to?: string | null;
  /** Plant-wide assignments of the user to end with this narrower grant (same transaction). */
  end_plant_wide_assignment_ids?: number[];
}

export interface RoleWithPermissions {
  id: number;
  name: string;
  description: string | null;
  role_type: string;
  status: string;
  is_system: boolean;
  permissions: string[];
}

export interface RoleDetail {
  role: RoleWithPermissions;
  dependency_warnings: string[];
}

export interface CreateRoleInput {
  name: string;
  description?: string | null;
  permission_names: string[];
}

export interface UpdateRoleInput {
  role_id: number;
  description?: string | null;
  add_permissions?: string[];
  remove_permissions?: string[];
}

export interface RoleTemplate {
  id: number;
  name: string;
  description: string | null;
  module_set_json: string;
  is_system: boolean;
}

export interface SimulateAccessInput {
  user_id: number;
  scope_type: string;
  scope_reference?: string | null;
}

export interface SimulateAccessResult {
  permissions: Record<string, boolean>;
  assignments: UserScopeAssignment[];
  dependency_warnings: string[];
  blocked_by: string[];
}

export interface IdPayload {
  id: number;
}

export interface MissingTenantScopeUser {
  user_id: number;
  username: string;
  identity_mode: string;
  has_any_role_assignment: boolean;
}

export interface TenantScopeBackfillResult {
  tenant_id: string | null;
  updated_count: number;
  updated_user_ids: number[];
}

// â”€â”€â”€ Permission Catalog (SP06-F02) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface PermissionWithSystem {
  id: number;
  name: string;
  description: string | null;
  category: string;
  is_dangerous: boolean;
  requires_step_up: boolean;
  is_system: boolean;
}

export interface PermissionListFilter {
  category?: string;
  is_dangerous?: boolean;
  search?: string;
}

export interface PermissionDependencyRow {
  id: number;
  permission_name: string;
  required_permission_name: string;
  dependency_type: string;
}

export interface CreateCustomPermissionInput {
  name: string;
  description?: string | null;
  category?: string | null;
}

export interface MissingDependency {
  permission_name: string;
  required_permission_name: string;
  dependency_type: string;
}

export interface RoleValidationResult {
  missing_hard_deps: MissingDependency[];
  warn_deps: MissingDependency[];
  unknown_permissions: string[];
  is_valid: boolean;
}

// â”€â”€â”€ Emergency Elevation (SP06-F02) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface GrantEmergencyElevationInput {
  user_id: number;
  role_id: number;
  scope_type: string;
  scope_reference?: string | null;
  reason: string;
  expires_at: string;
}

export interface RevokeEmergencyElevationInput {
  assignment_id: number;
  reason?: string | null;
}

// â”€â”€â”€ Admin Governance â€” Session Visibility (SP06-F03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface SessionSummary {
  session_id: string;
  user_id: string;
  username: string;
  device_id: string | null;
  device_name: string | null;
  device_trust_status: string;
  session_started_at: string;
  last_activity_at: string | null;
  is_current_session: boolean;
  current_role_names: string[];
}

// â”€â”€â”€ Admin Governance â€” Delegation (SP06-F03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface DelegationPolicyView {
  id: number;
  admin_role_id: number;
  admin_role_name: string;
  managed_scope_type: string;
  managed_scope_reference: string | null;
  allowed_domains: string[];
  requires_step_up_for_publish: boolean;
}

export interface CreateDelegationInput {
  admin_role_id: number;
  managed_scope_type: string;
  managed_scope_reference?: string | null;
  allowed_domains: string[];
  requires_step_up_for_publish: boolean;
}

export interface UpdateDelegationInput {
  policy_id: number;
  allowed_domains?: string[];
  requires_step_up_for_publish?: boolean;
}

// â”€â”€â”€ Admin Governance â€” Emergency Grants (SP06-F03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface EmergencyGrantView {
  assignment_id: number;
  user_id: number;
  username: string;
  role_id: number;
  role_name: string;
  scope_type: string;
  scope_reference: string | null;
  emergency_reason: string | null;
  emergency_expires_at: string | null;
  assigned_by_username: string | null;
  created_at: string;
  is_expired: boolean;
}

// â”€â”€â”€ Admin Governance â€” Role Import/Export (SP06-F03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface RoleExportEntry {
  id: number;
  name: string;
  description: string | null;
  permissions: string[];
  is_system: boolean;
}

export interface RoleExportPayload {
  roles: RoleExportEntry[];
  exported_at: string;
  exported_by: string;
}

export interface RoleImportEntry {
  name: string;
  description?: string | null;
  permissions: string[];
}

export interface RoleImportPayload {
  roles: RoleImportEntry[];
}

export interface SkippedRole {
  name: string;
  errors: string[];
}

export interface ImportResult {
  imported_count: number;
  skipped: SkippedRole[];
}

// â”€â”€â”€ Admin Audit Events (SP06-F04) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AdminEventFilter {
  action?: string;
  actor_id?: number;
  target_user_id?: number;
  target_role_id?: number;
  date_from?: string;
  date_to?: string;
  apply_result?: string;
  limit?: number;
  offset?: number;
}

export interface AdminEventFacetOption {
  id: number;
  label: string;
  count: number;
}

/** Filter choices taken from the ledger events the caller may see. */
export interface AdminEventFacets {
  actions: string[];
  actors: AdminEventFacetOption[];
  target_users: AdminEventFacetOption[];
  target_roles: AdminEventFacetOption[];
  apply_results: string[];
}

export interface AdminChangeEventDetail {
  id: number;
  action: string;
  actor_id: number | null;
  actor_username: string | null;
  target_user_id: number | null;
  target_username: string | null;
  target_role_id: number | null;
  target_role_name: string | null;
  acted_at: string;
  scope_type: string | null;
  scope_reference: string | null;
  summary: string | null;
  diff_json: string | null;
  step_up_used: boolean;
  apply_result: string;
  /** Received from another device before history ids travelled as sync ids. */
  from_other_device: boolean;
}

// â”€â”€â”€ Activity Feed & Audit Log (SP07-F03) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ActivityFilter {
  event_class?: string;
  event_code?: string;
  source_module?: string;
  source_record_type?: string;
  source_record_id?: string;
  entity_scope_id?: number;
  actor_id?: number;
  severity?: string;
  date_from?: string;
  date_to?: string;
  correlation_id?: string;
  limit?: number;
  offset?: number;
}

export interface ActivityEventSummary {
  id: number;
  event_class: string;
  event_code: string;
  source_module: string;
  source_record_type: string | null;
  source_record_id: string | null;
  entity_scope_id: number | null;
  actor_id: number | null;
  actor_username: string | null;
  happened_at: string;
  severity: string;
  summary_json: unknown | null;
  correlation_id: string | null;
  visibility_scope: string;
}

export interface ActivityEventDetail {
  event: ActivityEventSummary;
  correlated_events: ActivityEventSummary[];
  source_record_link: string | null;
}

export interface SaveFilterInput {
  view_name: string;
  filter_json: unknown;
  is_default: boolean;
}

export interface SavedActivityFilter {
  id: number;
  user_id: number;
  view_name: string;
  filter_json: unknown;
  is_default: boolean;
}

export interface EventChainNode {
  table: string;
  event_id: number;
  happened_at: string;
  event_code: string | null;
  action_code: string | null;
  source_module: string | null;
  link_type: string | null;
}

export interface EventChain {
  events: EventChainNode[];
}

export interface AuditFilter {
  action_code?: string;
  actor_id?: number;
  target_type?: string;
  result?: string;
  date_from?: string;
  date_to?: string;
  retention_class?: string;
  limit?: number;
  offset?: number;
}

export interface AuditEventSummary {
  id: number;
  action_code: string;
  target_type: string | null;
  target_id: string | null;
  actor_id: number | null;
  actor_username: string | null;
  auth_context: string;
  result: string;
  happened_at: string;
  retention_class: string;
}

export interface AuditEventDetail {
  id: number;
  action_code: string;
  target_type: string | null;
  target_id: string | null;
  actor_id: number | null;
  actor_username: string | null;
  auth_context: string;
  result: string;
  before_hash: string | null;
  after_hash: string | null;
  happened_at: string;
  retention_class: string;
  details_json: unknown | null;
}

export interface ExportAuditInput {
  filter: AuditFilter;
  export_reason: string;
}

export interface ExportResult {
  event_export_run_id: number;
  row_count: number;
  rows_json: unknown;
}

// â”€â”€ Personnel (PRD Â§6.6) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface Personnel {
  id: number;
  employee_code: string;
  full_name: string;
  employment_type: string;
  employment_origin: string;
  employment_status: string;
  blocked_override: boolean;
  position_id: number | null;
  primary_entity_id: number | null;
  primary_team_id: number | null;
  supervisor_id: number | null;
  home_schedule_reference_value_id: number | null;
  availability_status: string;
  hire_date: string | null;
  termination_date: string | null;
  email: string | null;
  phone: string | null;
  photo_path: string | null;
  hr_external_id: string | null;
  external_company_id: number | null;
  contract_number: string | null;
  contract_start_date: string | null;
  contract_end_date: string | null;
  notes: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
  position_name: string | null;
  position_code: string | null;
  position_category: string | null;
  entity_name: string | null;
  team_name: string | null;
  supervisor_name: string | null;
  schedule_name: string | null;
  company_name: string | null;
  /** Contact, contract and HR fields withheld (no per.sensitiveview, not own record). */
  sensitive_masked?: boolean;
}

export interface PersonnelListFilter {
  employment_type?: string[] | null;
  employment_origin?: string[] | null;
  employment_status?: string[] | null;
  availability_status?: string[] | null;
  position_id?: number | null;
  entity_id?: number | null;
  team_id?: number | null;
  company_id?: number | null;
  search?: string | null;
  limit?: number;
  offset?: number;
}

export interface PersonnelListPage {
  items: Personnel[];
  total: number;
}

export interface PersonnelSkillDraft {
  reference_value_id: number;
  proficiency_level: number;
  source_type: string;
  valid_to?: string | null;
  is_primary?: boolean | null;
}

export interface PersonnelCertDraft {
  certification_type_id: number;
  issued_at?: string | null;
  expires_at?: string | null;
  issuing_body?: string | null;
  certificate_ref?: string | null;
}

export interface PersonnelCreateInput {
  full_name: string;
  employee_code: string;
  employment_type: string;
  employment_origin: string;
  employment_status?: string | null;
  position_id: number;
  primary_entity_id: number;
  primary_team_id: number;
  supervisor_id?: number | null;
  home_schedule_reference_value_id: number;
  hire_date?: string | null;
  email?: string | null;
  phone?: string | null;
  external_company_id?: number | null;
  contract_number?: string | null;
  contract_start_date?: string | null;
  contract_end_date?: string | null;
  notes?: string | null;
  blocked_override?: boolean | null;
  assignment_reason?: string | null;
  skills?: PersonnelSkillDraft[];
  certifications?: PersonnelCertDraft[];
}

/** One value of a personnel list (Données de référence; `list_personnel_reference_options`). */
export interface PersonnelOption {
  code: string;
  label: string;
  label_en: string | null;
  /** Absence types only: `leave` / `critical` / `training` — drives the display and blocking. */
  tag: string | null;
  /** A value found in stored data that is not in the list: kept, flagged "à revoir". */
  review_required: boolean;
}

export interface PersonnelReferenceOptions {
  employment_statuses: PersonnelOption[];
  employment_types: PersonnelOption[];
  absence_types: PersonnelOption[];
  position_categories: PersonnelOption[];
}

/** A person whose stored employment status is not in the plant's list (`list_personnel_status_review`). */
export interface PersonnelStatusReview {
  personnel_id: number;
  employee_code: string;
  full_name: string;
  stored_status: string;
}

export interface PersonnelUpdateInput {
  id: number;
  expected_row_version: number;
  full_name?: string | null;
  employment_type?: string | null;
  employment_origin?: string | null;
  employment_status?: string | null;
  blocked_override?: boolean | null;
  position_id?: number | null;
  primary_entity_id?: number | null;
  primary_team_id?: number | null;
  supervisor_id?: number | null;
  home_schedule_reference_value_id?: number | null;
  availability_status?: string | null;
  hire_date?: string | null;
  termination_date?: string | null;
  email?: string | null;
  phone?: string | null;
  external_company_id?: number | null;
  contract_number?: string | null;
  contract_start_date?: string | null;
  contract_end_date?: string | null;
  notes?: string | null;
  assignment_reason?: string | null;
  /** Privileged path only — requires step-up verification */
  employee_code?: string | null;
}

export interface Position {
  id: number;
  code: string;
  name: string;
  category: string;
  requirement_profile_id: number | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface PositionRequirementProfileInput {
  profile_name: string;
  skill_reference_value_ids: number[];
  certification_type_ids: number[];
}

export interface PositionUpsertInput {
  id?: number | null;
  code: string;
  name: string;
  category: string;
  is_active?: boolean | null;
  requirement_profile?: PositionRequirementProfileInput | null;
}

export interface PositionListFilter {
  search?: string | null;
  include_inactive?: boolean | null;
  limit?: number;
  offset?: number;
}

export interface PositionChangeEvent {
  id: number;
  position_id: number;
  event_type: string;
  summary: string;
  detail_json: string | null;
  changed_by_id: number | null;
  created_at: string;
}

export interface PositionDetailPayload {
  position: Position;
  skill_reference_value_ids: number[];
  certification_type_ids: number[];
  change_events: PositionChangeEvent[];
}

export interface PersonnelAssignmentHistoryEntry {
  id: number;
  personnel_id: number;
  entity_id: number | null;
  team_id: number | null;
  position_id: number | null;
  manager_id: number | null;
  schedule_reference_value_id: number | null;
  started_at: string;
  ended_at: string | null;
  reason: string | null;
  changed_by_id: number | null;
  created_at: string;
  entity_name: string | null;
  team_name: string | null;
  position_code: string | null;
  position_name: string | null;
  manager_name: string | null;
  schedule_name: string | null;
}

export interface PersonnelAvailabilityState {
  personnel_id: number;
  status: string;
  blocked_override: boolean;
  /** Reason codes (shown through `availability.inspector.reason.<code>`) or absence type codes. */
  reasons: string[];
  /** Open work orders the person is on; null when an earlier rule decided the state. */
  open_work_order_count: number | null;
  as_of: string;
}

export interface ScheduleClass {
  id: number;
  name: string;
  shift_pattern_code: string;
  is_continuous: number;
  /** As typed on the class; null when not set (never assumed). */
  nominal_hours_per_day: number | null;
  is_active: number;
  created_at: string;
}

export interface ScheduleDetail {
  id: number;
  reference_value_id: number;
  day_of_week: number;
  shift_start: string;
  shift_end: string;
  is_rest_day: number;
}

export interface ScheduleClassWithDetails {
  class: ScheduleClass;
  details: ScheduleDetail[];
}

/** ORG.SCHEDULE_CLASS weekday pattern extension. */
export interface ScheduleDayPattern {
  day_of_week: number;
  shift_start: string;
  shift_end: string;
  is_rest_day: boolean;
}

export interface SchedulePattern {
  reference_value_id: number;
  code: string;
  label: string;
  is_active: boolean;
  shift_pattern_code: string;
  is_continuous: boolean;
  /** As typed on the class; null when not set (never assumed). */
  nominal_hours_per_day: number | null;
  details: ScheduleDayPattern[];
}

export interface UpsertSchedulePatternPayload {
  reference_value_id: number;
  shift_pattern_code?: string | null;
  is_continuous?: boolean | null;
  nominal_hours_per_day?: number | null;
  details?: ScheduleDayPattern[] | null;
}

export interface PersonnelRateCard {
  id: number;
  personnel_id: number;
  effective_from: string;
  labor_rate: number;
  overtime_rate: number;
  cost_center_id: number | null;
  source_type: string;
  created_at: string;
}

export interface PersonnelAuthorization {
  id: number;
  personnel_id: number;
  authorization_type: string;
  valid_from: string;
  valid_to: string | null;
  source_certification_type_id: number | null;
  is_active: number;
  created_at: string;
}

export interface ExternalCompany {
  id: number;
  name: string;
  service_domain: string | null;
  contract_start: string | null;
  contract_end: string | null;
  contract_number: string | null;
  contract_amount: number | null;
  contract_alert_days: number;
  consumed_amount: number;
  contract_state: "none" | "active" | "expiring" | "expired";
  contract_days_left: number | null;
  /** Work orders given to the company (cancelled excluded). */
  wo_count: number;
  /** Closed work orders that had a planned end, and those closed by it (UX L3-19). */
  wo_closed_with_deadline: number;
  wo_on_time: number;
  onboarding_status: string;
  insurance_status: string;
  notes: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface ExternalCompanyContact {
  id: number;
  company_id: number;
  contact_name: string;
  contact_role: string | null;
  phone: string | null;
  email: string | null;
  is_primary: number;
  created_at: string;
}

export interface CompanyListFilter {
  onboarding_status?: string | null;
  search?: string | null;
}

export interface PersonnelDetailPayload {
  personnel: Personnel;
  rate_cards: PersonnelRateCard[];
  authorizations: PersonnelAuthorization[];
}

export interface SkillsMatrixFilter {
  personnel_id?: number | null;
  entity_id?: number | null;
  team_id?: number | null;
  skill_code?: string | null;
  include_inactive?: boolean;
}

export interface SkillMatrixRow {
  personnel_id: number;
  employee_code: string;
  full_name: string;
  employment_type: string;
  availability_status: string;
  entity_id: number | null;
  entity_name: string | null;
  team_id: number | null;
  team_name: string | null;
  skill_code: string | null;
  skill_label: string | null;
  proficiency_level: number | null;
  coverage_status: "active" | "expired" | "missing";
}

export interface AvailabilityCalendarFilter {
  date_from: string;
  date_to: string;
  personnel_id?: number | null;
  entity_id?: number | null;
  team_id?: number | null;
  include_inactive?: boolean;
}

export interface AvailabilityCalendarEntry {
  personnel_id: number;
  employee_code: string;
  full_name: string;
  entity_id: number | null;
  entity_name: string | null;
  team_id: number | null;
  team_name: string | null;
  work_date: string;
  shift_start: string | null;
  shift_end: string | null;
  scheduled_minutes: number;
  blocked_minutes: number;
  available_minutes: number;
  has_critical_block: boolean;
  block_types: string[];
  /** The person's site has this day off: weekly rest day in force, or holiday. */
  is_site_rest_day: boolean;
}

export interface TeamCapacityFilter {
  date_from: string;
  date_to: string;
  entity_id?: number | null;
  include_inactive?: boolean;
}

export interface TeamCapacitySummaryRow {
  team_id: number;
  team_code: string;
  team_name: string;
  member_count: number;
  lead_count: number;
  total_scheduled_minutes: number;
  total_available_minutes: number;
  total_blocked_minutes: number;
  avg_availability_ratio: number;
}

export interface TeamListFilter {
  entity_id?: number | null;
  include_inactive?: boolean | null;
}

export interface TeamSummary {
  id: number;
  entity_sync_id: string;
  code: string;
  name: string;
  team_type: string;
  status: string;
  primary_node_id: number | null;
  node_name: string | null;
  node_code: string | null;
  description: string | null;
  icon_key: string | null;
  accent_color: string | null;
}

export interface TeamCreateInput {
  code: string;
  name: string;
  team_type: string;
  primary_node_id: number;
  description?: string | null;
  status?: string | null;
  icon_key?: string | null;
  accent_color?: string | null;
}

export interface TeamUpdateInput {
  id: number;
  code?: string | null;
  name?: string | null;
  team_type?: string | null;
  primary_node_id?: number | null;
  description?: string | null;
  status?: string | null;
  icon_key?: string | null;
  accent_color?: string | null;
}

/** Open crew roster membership (team-scoped). */
export interface TeamMemberRow {
  assignment_id: number;
  personnel_id: number;
  employee_code: string;
  full_name: string;
  position_name: string | null;
  role_code: string;
  allocation_percent: number;
  valid_from: string | null;
  valid_to: string | null;
  is_lead: number;
  availability_status: string;
  /** Linked login when user_accounts.personnel_id matches (WO assignment bridge). */
  user_account_id: number | null;
}

/** Promote or clear crew lead on an existing open assignment. */
export interface SetTeamLeadInput {
  team_id: number;
  personnel_id: number;
  is_lead: boolean;
}

export interface AvailabilityBlockCreateInput {
  personnel_id: number;
  block_type: string;
  start_at: string;
  end_at: string;
  reason_note?: string | null;
  is_critical?: boolean;
  /** Soft-confirm when backend reports AVAILABILITY_BLOCK_OVERLAP_CONFIRM. */
  confirm_overlap?: boolean;
}

export interface AvailabilityBlockUpdateInput {
  id: number;
  /** New absence type; omitted keeps the stored one (a caller the type is withheld from). */
  block_type?: string;
  start_at: string;
  end_at: string;
  reason_note?: string | null;
  /** Keeps the stored reason instead of `reason_note` (a caller the reason is withheld from). */
  keep_reason_note?: boolean;
  is_critical?: boolean;
  confirm_overlap?: boolean;
  /** The block's `row_version` as read; a block changed since is refused (GATE_RECORD_CHANGED_ELSEWHERE). */
  expected_row_version: number;
}

export interface PersonnelAvailabilityBlock {
  id: number;
  personnel_id: number;
  /**
   * Absence type code — sent only with the sensitive-data right (per.sensitiveview) or on the
   * person's own record; otherwise absent and `type_masked` (decision register 2026-10-19).
   */
  block_type?: string;
  start_at: string;
  end_at: string;
  reason_note: string | null;
  is_critical: boolean;
  created_by_id: number | null;
  created_by_label: string | null;
  created_at: string;
  /** Sent back on update, end and delete, which refuse a block changed since. */
  row_version: number;
  /** `reason_note` withheld (no per.sensitiveview, not the person's own record). */
  reason_masked: boolean;
  /** The absence type withheld: show the neutral tag only. */
  type_masked: boolean;
  /** Critical for planning: the type's `critical` tag in Données de référence, or marked critical. */
  critical_for_planning: boolean;
}

export interface PersonnelTeamAssignment {
  id: number;
  personnel_id: number;
  team_id: number;
  team_code: string | null;
  team_name: string | null;
  role_code: string;
  allocation_percent: number;
  valid_from: string | null;
  valid_to: string | null;
  is_lead: number;
  created_at: string;
  updated_at: string;
}

export interface PersonnelWorkHistoryEntry {
  source_module: string;
  record_id: number;
  record_code: string | null;
  role_code: string;
  status_code: string | null;
  title: string;
  happened_at: string;
}

export interface PersonnelWorkloadSummary {
  open_work_orders: number;
  /** Which "open OT" rule `open_work_orders` counts (`WoOpenRule`). */
  open_work_orders_rule: string;
  in_progress_work_orders: number;
  /** Which "open OT" rule `in_progress_work_orders` counts (`WoOpenRule`). */
  in_progress_work_orders_rule: string;
  pending_interventions: number;
  interventions_last_30d: number;
}

export interface SuccessionRiskRow {
  personnel_id: number;
  full_name: string;
  employee_code: string;
  position_name: string | null;
  team_name: string | null;
  coverage_count: number;
  risk_level: "high" | "medium" | "low";
  reason: string;
}

export interface DeclareOwnSkillInput {
  reference_value_id: number;
  proficiency_level: number;
  valid_to?: string | null;
  note?: string | null;
  is_primary?: boolean;
}

export interface PersonnelSkillReferenceValue {
  id: number;
  code: string;
  label: string;
}

export interface PersonnelImportCreateInput {
  filename: string;
  source_sha256: string;
  source_kind: "csv" | "xlsx";
  mode: "create_and_update" | "create_only";
  file_content: number[];
}

export interface PersonnelImportMessage {
  category: string;
  severity: "warning" | "error" | "info";
  /** Stable code (`PERSONNEL_IMPORT_*`) and its details; empty on rows checked before the codes. */
  code: string;
  params: Record<string, string>;
  /** The server's sentence: shown when the code cannot be said. */
  message: string;
}

export interface PersonnelImportBatchSummary {
  id: number;
  source_filename: string;
  source_sha256: string;
  source_kind: string;
  mode: string;
  status: string;
  total_rows: number;
  valid_rows: number;
  warning_rows: number;
  error_rows: number;
  initiated_by_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface PersonnelImportPreviewRow {
  id: number;
  row_no: number;
  employee_code: string | null;
  hr_external_id: string | null;
  target_personnel_id: number | null;
  target_row_version: number | null;
  validation_status: string;
  messages: PersonnelImportMessage[];
  proposed_action: string | null;
  raw_json: string;
}

export interface PersonnelImportPreview {
  batch: PersonnelImportBatchSummary;
  rows: PersonnelImportPreviewRow[];
}

export interface PersonnelImportApplyResult {
  batch: PersonnelImportBatchSummary;
  created: number;
  updated: number;
  skipped: number;
  protected_ignored: number;
}

export interface WorkforceSummaryRow {
  bucket: string;
  count: number;
}

export interface WorkforceSummaryReport {
  total_personnel: number;
  active_personnel: number;
  employment_breakdown: WorkforceSummaryRow[];
  availability_breakdown: WorkforceSummaryRow[];
}

export interface WorkforceSkillsGapRow {
  personnel_id: number;
  employee_code: string;
  full_name: string;
  position_name: string | null;
  team_name: string | null;
  active_skill_count: number;
  gap_score: number;
}

export interface WorkforceKpiReport {
  avg_skills_per_person: number;
  blocked_ratio: number;
  contractor_ratio: number;
  team_coverage_ratio: number;
}

export interface CertificationType {
  id: number;
  entity_sync_id: string;
  code: string;
  name: string;
  default_validity_months: number | null;
  renewal_lead_days: number | null;
  row_version: number;
  /** electrical | loto | confined_space | work_at_height | welding | lifting | first_aid | hot_work | other */
  category: string;
  description: string | null;
  is_active: boolean;
}

export interface QualificationRequirementProfile {
  id: number;
  entity_sync_id: string;
  profile_name: string;
  required_certification_type_ids_json: string;
  applies_to_permit_type_codes_json: string;
  row_version: number;
}

export interface PersonnelCertification {
  id: number;
  entity_sync_id: string;
  personnel_id: number;
  certification_type_id: number;
  issued_at: string | null;
  expires_at: string | null;
  issuing_body: string | null;
  certificate_ref: string | null;
  verification_status: string;
  row_version: number;
  readiness_status: string;
  certification_type_code: string | null;
  certification_type_name: string | null;
}

export interface PersonnelCertificationListFilter {
  personnel_id?: number | null;
  limit?: number | null;
}

export interface CertificationTypeUpsertInput {
  id?: number | null;
  code: string;
  name: string;
  default_validity_months?: number | null;
  renewal_lead_days?: number | null;
  category?: string | null;
  description?: string | null;
  is_active?: boolean | null;
  expected_row_version?: number | null;
}

export interface QualificationRequirementProfileUpsertInput {
  id?: number | null;
  profile_name: string;
  required_certification_type_ids_json: string;
  applies_to_permit_type_codes_json: string;
}

export interface PersonnelCertificationUpsertInput {
  id?: number | null;
  personnel_id: number;
  certification_type_id: number;
  issued_at?: string | null;
  expires_at?: string | null;
  issuing_body?: string | null;
  certificate_ref?: string | null;
  verification_status: string;
  expected_row_version?: number | null;
}

export interface TrainingSession {
  id: number;
  entity_sync_id: string;
  course_code: string;
  scheduled_start: string;
  scheduled_end: string;
  location: string | null;
  instructor_id: number | null;
  certification_type_id: number | null;
  min_pass_score: number;
  row_version: number;
}

export interface TrainingSessionUpsertInput {
  id?: number | null;
  course_code: string;
  scheduled_start: string;
  scheduled_end: string;
  location?: string | null;
  instructor_id?: number | null;
  certification_type_id?: number | null;
  min_pass_score?: number | null;
  expected_row_version?: number | null;
}

export interface TrainingAttendance {
  id: number;
  entity_sync_id: string;
  session_id: number;
  personnel_id: number;
  attendance_status: string;
  completed_at: string | null;
  score: number | null;
  row_version: number;
}

export interface TrainingAttendanceListFilter {
  session_id?: number | null;
  personnel_id?: number | null;
  limit?: number | null;
}

export interface TrainingAttendanceUpsertInput {
  id?: number | null;
  session_id: number;
  personnel_id: number;
  attendance_status: string;
  completed_at?: string | null;
  score?: number | null;
  expected_row_version?: number | null;
}

export interface DocumentAcknowledgement {
  id: number;
  entity_sync_id: string;
  personnel_id: number;
  document_version_id: number;
  acknowledged_at: string;
  row_version: number;
}

export interface DocumentAcknowledgementListFilter {
  personnel_id?: number | null;
  limit?: number | null;
}

export interface DocumentAcknowledgementUpsertInput {
  id?: number | null;
  personnel_id: number;
  document_version_id: number;
  acknowledged_at: string;
  expected_row_version?: number | null;
}

export interface FailureHierarchy {
  id: number;
  entity_sync_id: string;
  name: string;
  asset_scope_json: string;
  version_no: number;
  is_active: boolean;
  row_version: number;
}

export interface FailureCode {
  id: number;
  entity_sync_id: string;
  hierarchy_id: number;
  parent_id: number | null;
  code: string;
  label: string;
  code_type: string;
  iso_14224_annex_ref: string | null;
  is_active: boolean;
  row_version: number;
}

export interface FailureHierarchyUpsertInput {
  id?: number | null;
  expected_row_version?: number | null;
  name: string;
  asset_scope_json: string;
  version_no: number;
  is_active: boolean;
}

export interface FailureCodeUpsertInput {
  id?: number | null;
  expected_row_version?: number | null;
  hierarchy_id: number;
  parent_id?: number | null;
  code: string;
  label: string;
  code_type: string;
  iso_14224_annex_ref?: string | null;
  is_active: boolean;
}

export interface FailureCodesFilter {
  hierarchy_id: number;
  include_inactive?: boolean | null;
}

export interface DeactivateFailureCodeInput {
  id: number;
  expected_row_version: number;
}

export interface FailureEvent {
  id: number;
  entity_sync_id: string;
  source_type: string;
  source_id: number;
  equipment_id: number;
  component_id: number | null;
  detected_at: string | null;
  failed_at: string | null;
  restored_at: string | null;
  downtime_duration_hours: number;
  active_repair_hours: number;
  waiting_hours: number;
  is_planned: boolean;
  failure_class_id: number | null;
  failure_mode_id: number | null;
  failure_cause_id: number | null;
  failure_effect_id: number | null;
  failure_mechanism_id: number | null;
  cause_not_determined: boolean;
  production_impact_level: number | null;
  safety_impact_level: number | null;
  recorded_by_id: number | null;
  verification_status: string;
  eligible_flags_json: string;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface CostOfFailureRow {
  equipment_id: number;
  period: string;
  total_downtime_cost: number;
  total_corrective_cost: number;
  currency_code: string;
}

export interface CostOfFailureFilter {
  equipment_id?: number | null;
  period?: string | null;
  limit?: number | null;
}

export interface FailureEventsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface RuntimeExposureLog {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  exposure_type: string;
  value: number;
  recorded_at: string;
  source_type: string;
  row_version: number;
}

export interface UpsertRuntimeExposureLogInput {
  id?: number | null;
  expected_row_version?: number | null;
  equipment_id: number;
  exposure_type: string;
  value: number;
  recorded_at: string;
  source_type: string;
}

export interface RuntimeExposureLogsFilter {
  equipment_id?: number | null;
  period_start?: string | null;
  period_end?: string | null;
  limit?: number | null;
}

export interface ReliabilityKpiSnapshot {
  id: number;
  entity_sync_id: string;
  equipment_id: number | null;
  asset_group_id: number | null;
  period_start: string;
  period_end: string;
  mtbf: number | null;
  mttr: number | null;
  availability: number | null;
  failure_rate: number | null;
  repeat_failure_rate: number | null;
  event_count: number;
  data_quality_score: number;
  inspection_signal_json: string | null;
  analysis_dataset_hash_sha256: string;
  analysis_input_spec_json: string;
  plot_payload_json: string;
  row_version: number;
  /** `reliability_kpi_v2`+ (v3: every unplanned failure counts); legacy rows `reliability_kpi_v1`. */
  algorithm_version: string | null;
  /** Governed exposure (uptime) hours used as the KPI denominator. */
  exposure_hours: number | null;
  repair_event_count: number | null;
  active_repair_hours_total: number | null;
  downtime_hours_total: number | null;
  /** Inherent availability A_i = T / (T + Σ active repair). */
  availability_inherent: number | null;
  /** Operational availability A_o = T / (T + Σ downtime) — KPI-035. */
  availability_operational: number | null;
  /** Non-repairable equipment only. */
  mttf: number | null;
}

export interface ReliabilityAnalysisInputEvaluation {
  equipment_id: number;
  period_start: string;
  period_end: string;
  exposure_hours: number;
  eligible_event_count: number;
  min_sample_n: number;
  analysis_dataset_hash_sha256: string;
  analysis_input_spec_json: string;
}

export interface ComputationJob {
  id: number;
  entity_sync_id: string;
  job_kind: string;
  status: string;
  progress_pct: number;
  input_json: string;
  result_json: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  row_version: number;
}

export interface ComputationJobProgressEvent {
  job_id: number;
  status: string;
  progress_pct: number;
}

export interface RefreshReliabilityKpiSnapshotInput {
  equipment_id: number;
  period_start: string;
  period_end: string;
  min_sample_n?: number | null;
  repeat_lookback_days?: number | null;
}

export interface ReliabilityKpiSnapshotsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface WeibullFitRunInput {
  equipment_id: number;
  period_start?: string | null;
  period_end?: string | null;
  include_censored?: boolean | null;
  failure_mode_id?: number | null;
}

export interface WeibullFitRecord {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  period_start: string | null;
  period_end: string | null;
  n_points: number;
  inter_arrival_hours_json: string;
  beta: number | null;
  eta: number | null;
  beta_ci_low: number | null;
  beta_ci_high: number | null;
  eta_ci_low: number | null;
  eta_ci_high: number | null;
  adequate_sample: boolean;
  message: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  algorithm_version: string | null;
  dataset_hash_sha256: string | null;
  /** `exposure_hours` (current) or `calendar_hours` (legacy). */
  time_base: string | null;
  failure_mode_id: number | null;
  n_failures: number | null;
  n_censored: number | null;
  /** JSON `[{hours, censored}]` — the exact sample the MLE used. */
  observations_json: string | null;
  exposure_source: string | null;
}

export interface WeibullDashboardInput {
  equipment_id: number;
  include_censored?: boolean | null;
  comparison_equipment_id?: number | null;
  t_offset_hours?: number | null;
}

export interface WeibullCurvePoint {
  t: number;
  r: number;
  r_low: number;
  r_high: number;
}

export interface WeibullPmMarker {
  t: number;
  r: number;
  label: string;
}

export interface WeibullDashboardPayload {
  equipment_id: number;
  include_censored: boolean;
  comparison_equipment_id: number | null;
  t_offset_hours: number;
  t_effective_hours: number;
  beta_actual: number | null;
  beta_industrial_standard: number | null;
  beta_industrial_source: string | null;
  eta_hours: number | null;
  points: WeibullCurvePoint[];
  comparison_points: WeibullCurvePoint[];
  pm_marker: WeibullPmMarker | null;
  r_live: number | null;
  rul_live_hours: number | null;
  danger_threshold_r: number;
  pm_threshold_r: number;
  readiness_decision: ReliabilityReadinessDecision;
  blocking_reasons: string[];
}

export interface FmecaAnalysis {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  boundary_definition: string;
  status: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateFmecaAnalysisInput {
  equipment_id: number;
  title: string;
  boundary_definition?: string | null;
  status?: string | null;
}

export interface UpdateFmecaAnalysisInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  boundary_definition?: string | null;
  status?: string | null;
}

export interface FmecaAnalysesFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface FmecaItem {
  id: number;
  entity_sync_id: string;
  analysis_id: number;
  component_id: number | null;
  functional_failure: string;
  failure_mode_id: number | null;
  failure_effect: string;
  severity: number;
  occurrence: number;
  detectability: number;
  rpn: number;
  recommended_action: string;
  current_control: string;
  linked_pm_plan_id: number | null;
  linked_work_order_id: number | null;
  revised_rpn: number | null;
  source_ram_ishikawa_diagram_id: number | null;
  source_ishikawa_flow_node_id: string | null;
  /** Ratings nobody chose (former root-cause placeholder): shown "to review", never ranked. */
  review_required: boolean;
  row_version: number;
  updated_at: string;
}

export interface UpsertFmecaItemInput {
  id?: number | null;
  analysis_id: number;
  expected_row_version?: number | null;
  component_id?: number | null;
  functional_failure?: string | null;
  failure_mode_id?: number | null;
  failure_effect?: string | null;
  severity: number;
  occurrence: number;
  detectability: number;
  recommended_action?: string | null;
  current_control?: string | null;
  linked_pm_plan_id?: number | null;
  linked_work_order_id?: number | null;
  revised_rpn?: number | null;
  source_ram_ishikawa_diagram_id?: number | null;
  source_ishikawa_flow_node_id?: string | null;
}

/** Live FMECA row with analysis context + optional spare stock (IPC flatten). */
export interface FmecaItemWithContext extends FmecaItem {
  analysis_title: string;
  equipment_id: number;
  spare_stock_total: number | null;
  inventory_status: string;
}

export interface FmecaSoCell {
  severity: number;
  occurrence: number;
  count: number;
}

export interface FmecaSeverityOccurrenceMatrix {
  equipment_id: number;
  cells: FmecaSoCell[];
  reference_domain_ready: boolean;
  reference_modes_published_count: number;
  fmeca_mode_links_count: number;
  fmeca_orphan_mode_links_count: number;
  warning_code: string | null;
  warning_message: string | null;
}

export interface FmecaItemsEquipmentFilter {
  equipment_id: number;
  severity?: number | null;
  occurrence?: number | null;
  limit?: number | null;
}

export interface SuggestedPartsForFailureInput {
  equipment_id: number;
  failure_mode_id: number;
}

export interface SuggestedPartForFailure {
  article_id: number;
  article_code: string;
  article_name: string;
  suggested_quantity: number;
  priority: number;
  notes?: string | null;
  stock_on_hand: number;
  stock_available: number;
}

export interface Iso14224DatasetCompleteness {
  equipment_id: number;
  event_count: number;
  completeness_percent: number;
  dim_equipment_id_pct: number;
  dim_failure_interval_pct: number;
  dim_failure_mode_pct: number;
  dim_corrective_closure_pct: number;
}

export interface ReliabilityRulIndicator {
  equipment_id: number;
  weibull_beta: number | null;
  weibull_eta_hours: number | null;
  reliability_at_t: number | null;
  predicted_rul_hours: number | null;
  t_hours: number | null;
  message: string;
  readiness_decision: ReliabilityReadinessDecision;
  blocking_reasons: string[];
}

export type ReliabilityReadinessDecision = "ALLOW" | "DENY";

export interface ReliabilityReadinessInput {
  equipment_id: number;
  period_start?: string | null;
  period_end?: string | null;
  min_sample_n?: number | null;
  /** Analysis scoped to one failure mode: only that mode's failures are checked and counted. */
  failure_mode_id?: number | null;
}

/** StrictRam readiness gate — guards Weibull fits, R(t) and RUL. */
export interface ReliabilityReadinessGate {
  equipment_id: number;
  period_start: string;
  period_end: string;
  decision: ReliabilityReadinessDecision;
  /** `MISSING_EXPOSURE` | `MISSING_FAILURE_MODE` | `INSUFFICIENT_EVENTS` */
  blocking_reasons: string[];
  warnings: string[];
  eligible_event_count: number;
  min_sample_n: number;
  exposure_hours: number;
  exposure_source: string | null;
  data_quality_score: number;
  completeness_percent: number;
  badge: string;
}

export interface RamIshikawaDiagram {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  flow_json: string;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface UpsertRamIshikawaDiagramInput {
  id?: number | null;
  equipment_id: number;
  expected_row_version?: number | null;
  title?: string | null;
  flow_json: string;
}

export interface RamIshikawaDiagramsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface RcmStudy {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  status: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateRcmStudyInput {
  equipment_id: number;
  title: string;
  status?: string | null;
}

export interface UpdateRcmStudyInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  status?: string | null;
}

export interface RcmStudiesFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

/** Answers to the RCM decision diagram for one failure mode (Phase 6.5). */
export interface RcmAnswers {
  failure_evident: boolean;
  safety_or_environmental: boolean;
  operational_impact: boolean;
  multiple_failure_affects_safety: boolean;
  on_condition_feasible: boolean;
  scheduled_restoration_feasible: boolean;
  scheduled_discard_feasible: boolean;
  failure_finding_feasible: boolean;
  combination_feasible: boolean;
  weibull_beta: number | null;
}

export interface RcmRecommendation {
  consequence_category: string;
  recommended_tactic: string;
  redesign_compulsory: boolean;
  path: string[];
}

export interface ApplyRcmLogicInput {
  decision_id: number;
  expected_row_version: number;
  answers: RcmAnswers;
  selected_tactic?: string | null;
  justification?: string | null;
}

export interface RcmDecisionLogic {
  decision_id: number;
  row_version: number;
  selected_tactic: string;
  consequence_category: string;
  justification: string;
  recommended_tactic: string | null;
  answers: RcmAnswers | null;
  /** Ordered `step:yes|no` codes of the decision path. */
  path: string[];
  linked_pm_plan_id: number | null;
  linked_pm_plan_version_id: number | null;
  pm_plan_code: string | null;
  pm_version_no: number | null;
  linked_work_order_id: number | null;
  work_order_code: string | null;
}

export type RamsActionSourceType = "fmeca_item" | "rcm_decision";

export interface PmRevisionFromSourceInput {
  source_type: RamsActionSourceType;
  source_id: number;
  pm_plan_id: number;
  trigger_definition_json?: string | null;
  change_note: string;
}

export interface WoFromSourceInput {
  source_type: RamsActionSourceType;
  source_id: number;
  type_code: string;
  title?: string | null;
}

export interface RamsSourceAction {
  source_type: RamsActionSourceType;
  source_id: number;
  pm_plan_version_id: number | null;
  pm_version_no: number | null;
  work_order_id: number | null;
  work_order_code: string | null;
}

export interface FmecaCriticalityEvidence {
  mode_failures: number;
  total_failures: number;
  mode_ratio: number | null;
  failure_rate_per_hour: number | null;
  kpi_period_end: string | null;
}

/** Ranking metric of the failure-mode Pareto. */
export type FailureModeParetoMetric = "count" | "cost" | "downtime";

export interface FailureModeParetoInput {
  metric: FailureModeParetoMetric;
  period_start?: string | null;
  period_end?: string | null;
  equipment_id?: number | null;
}

export interface FailureModeParetoRow {
  /** null for failures recorded without a failure mode. */
  failure_mode_id: number | null;
  mode_code: string | null;
  mode_label: string | null;
  failure_count: number;
  total_cost: number;
  downtime_hours: number;
  value: number;
  share: number;
  cumulative_share: number;
}

export interface FailureModePareto {
  metric: FailureModeParetoMetric;
  total: number;
  rows: FailureModeParetoRow[];
}

export interface FmecaCriticalityInput {
  item_id: number;
  expected_row_version: number;
  effect_probability: number;
  mode_ratio?: number | null;
  failure_rate_per_hour?: number | null;
  operating_hours: number;
}

export interface FmecaCriticality {
  item_id: number;
  row_version: number;
  effect_probability: number;
  mode_ratio: number;
  failure_rate_per_hour: number;
  operating_hours: number;
  criticality_number: number;
  analysis_criticality: number;
  /** Rows of the analysis still to review, not counted in Cr. */
  analysis_rows_to_review: number;
}

export interface RcmDecision {
  id: number;
  entity_sync_id: string;
  study_id: number;
  function_description: string;
  functional_failure: string;
  failure_mode_id: number | null;
  consequence_category: string;
  selected_tactic: string;
  justification: string;
  review_due_at: string | null;
  linked_pm_plan_id: number | null;
  row_version: number;
  updated_at: string;
}

export interface UpsertRcmDecisionInput {
  id?: number | null;
  study_id: number;
  expected_row_version?: number | null;
  function_description?: string | null;
  functional_failure?: string | null;
  failure_mode_id?: number | null;
  consequence_category?: string | null;
  selected_tactic: string;
  justification?: string | null;
  review_due_at?: string | null;
  linked_pm_plan_id?: number | null;
}

export interface FtaModel {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  graph_json: string;
  result_json: string;
  status: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateFtaModelInput {
  equipment_id: number;
  title: string;
  graph_json?: string | null;
  status?: string | null;
}

export interface UpdateFtaModelInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  graph_json?: string | null;
  status?: string | null;
}

export interface FtaModelsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface RbdModel {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  graph_json: string;
  result_json: string;
  status: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateRbdModelInput {
  equipment_id: number;
  title: string;
  graph_json?: string | null;
  status?: string | null;
}

export interface UpdateRbdModelInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  graph_json?: string | null;
  status?: string | null;
}

export interface RbdModelsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface EventTreeModel {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  graph_json: string;
  result_json: string;
  status: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateEventTreeModelInput {
  equipment_id: number;
  title: string;
  graph_json?: string | null;
  status?: string | null;
}

export interface UpdateEventTreeModelInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  graph_json?: string | null;
  status?: string | null;
}

export interface EventTreeModelsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface RamAdvancedGuardrailFlags {
  monte_carlo_enabled: boolean;
  markov_enabled: boolean;
  mc_max_trials: number;
  markov_max_states: number;
}

export interface McModel {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  graph_json: string;
  trials: number;
  seed: number | null;
  result_json: string;
  status: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateMcModelInput {
  equipment_id: number;
  title: string;
  graph_json?: string | null;
  trials?: number | null;
  seed?: number | null;
  status?: string | null;
}

export interface UpdateMcModelInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  graph_json?: string | null;
  trials?: number | null;
  seed?: number | null;
  status?: string | null;
}

export interface McModelsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface MarkovModel {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  title: string;
  graph_json: string;
  result_json: string;
  status: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateMarkovModelInput {
  equipment_id: number;
  title: string;
  graph_json?: string | null;
  status?: string | null;
}

export interface UpdateMarkovModelInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  graph_json?: string | null;
  status?: string | null;
}

export interface MarkovModelsFilter {
  equipment_id?: number | null;
  limit?: number | null;
}

export interface RamExpertSignOff {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  method_category: string;
  target_ref: string | null;
  title: string;
  reviewer_name: string;
  reviewer_role: string;
  status: string;
  signed_at: string | null;
  notes: string;
  row_version: number;
  created_at: string;
  created_by_id: number | null;
  updated_at: string;
}

export interface CreateRamExpertSignOffInput {
  equipment_id: number;
  method_category: string;
  target_ref?: string | null;
  title: string;
  reviewer_name?: string | null;
  reviewer_role?: string | null;
  notes?: string | null;
}

export interface UpdateRamExpertSignOffInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  reviewer_name?: string | null;
  reviewer_role?: string | null;
  notes?: string | null;
  target_ref?: string | null;
}

export interface SignRamExpertReviewInput {
  id: number;
  expected_row_version: number;
  reviewer_name: string;
  notes?: string | null;
}

export interface RamExpertSignOffsFilter {
  equipment_id?: number | null;
  method_category?: string | null;
  limit?: number | null;
}

export interface RamDataQualityIssue {
  equipment_id: number;
  issue_code: string;
  severity: string;
  remediation_url: string;
}

export interface RamDataQualityIssuesFilter {
  equipment_id?: number | null;
}

export interface WoMissingFailureModeRow {
  work_order_id: number;
  equipment_id: number;
  closed_at: string | null;
  type_code: string;
}

export interface EquipmentMissingExposureRow {
  equipment_id: number;
  equipment_name: string;
}

export interface RamEquipmentQualityBadge {
  equipment_id: number;
  data_quality_score: number | null;
  badge: string;
  blocking_issue_codes: string[];
}

export interface DismissRamDataQualityIssueInput {
  equipment_id: number;
  issue_code: string;
}

export interface UserDismissal {
  id: number;
  entity_sync_id: string;
  user_id: number;
  equipment_id: number;
  issue_code: string;
  scope_key: string;
  dismissed_at: string;
  row_version: number;
}

export interface UpsertFailureEventInput {
  id?: number | null;
  expected_row_version?: number | null;
  source_type: string;
  source_id: number;
  equipment_id: number;
  component_id?: number | null;
  detected_at?: string | null;
  failed_at?: string | null;
  restored_at?: string | null;
  downtime_duration_hours: number;
  active_repair_hours: number;
  waiting_hours: number;
  is_planned: boolean;
  failure_class_id?: number | null;
  failure_mode_id?: number | null;
  failure_cause_id?: number | null;
  failure_effect_id?: number | null;
  failure_mechanism_id?: number | null;
  cause_not_determined: boolean;
  production_impact_level?: number | null;
  safety_impact_level?: number | null;
  recorded_by_id?: number | null;
  verification_status: string;
  eligible_flags_json: string;
}

export interface InspectionTemplate {
  id: number;
  entity_sync_id: string;
  code: string;
  name: string;
  org_scope_id: number | null;
  route_scope: string | null;
  estimated_duration_minutes: number | null;
  is_active: boolean;
  current_version_id: number | null;
  row_version: number;
}

export interface InspectionTemplateVersion {
  id: number;
  entity_sync_id: string;
  template_id: number;
  version_no: number;
  effective_from: string | null;
  checkpoint_package_json: string;
  tolerance_rules_json: string | null;
  escalation_rules_json: string | null;
  requires_review: boolean;
  row_version: number;
}

export interface InspectionCheckpoint {
  id: number;
  entity_sync_id: string;
  template_version_id: number;
  sequence_order: number;
  asset_id: number | null;
  component_id: number | null;
  checkpoint_code: string;
  /** Instruction shown to the technician in the field. */
  description: string | null;
  check_type: string;
  /** Unit of a measurement: `reference_values.id` of MEASURE.UNITS. */
  measurement_unit_id: number | null;
  /** Symbol of that unit, read from the reference data. */
  measurement_unit: string | null;
  normal_min: number | null;
  normal_max: number | null;
  warning_min: number | null;
  warning_max: number | null;
  requires_photo: boolean;
  requires_comment_on_exception: boolean;
  row_version: number;
}

export interface InspectionRound {
  id: number;
  entity_sync_id: string;
  template_id: number;
  template_version_id: number;
  scheduled_at: string | null;
  assigned_to_id: number | null;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  reviewed_at: string | null;
  reviewed_by_id: number | null;
  review_note: string | null;
  completion_percentage: number | null;
  row_version: number;
  /** Schedule that generated the round (null for a round scheduled by hand). */
  schedule_id: number | null;
  /** Identity of the occurrence in its schedule. */
  due_basis: string | null;
  /** The round may still be done until then; an unstarted round is missed afterwards. */
  window_end_at: string | null;
  assigned_team_id: number | null;
  /** Meter threshold of a meter-triggered round. */
  due_meter_value: number | null;
  missed_at: string | null;
}

export interface InspectionCheckpointDraft {
  sequence_order: number;
  asset_id?: number | null;
  component_id?: number | null;
  checkpoint_code: string;
  description?: string | null;
  check_type: string;
  /** Unit of a measurement: an active unit of MEASURE.UNITS. */
  measurement_unit_id?: number | null;
  normal_min?: number | null;
  normal_max?: number | null;
  warning_min?: number | null;
  warning_max?: number | null;
  requires_photo?: boolean | null;
  requires_comment_on_exception?: boolean | null;
}

export interface CreateInspectionTemplateInput {
  code: string;
  name: string;
  org_scope_id?: number | null;
  route_scope?: string | null;
  estimated_duration_minutes?: number | null;
  is_active?: boolean | null;
  checkpoints: InspectionCheckpointDraft[];
}

export interface PublishInspectionTemplateVersionInput {
  template_id: number;
  expected_row_version: number;
  effective_from?: string | null;
  requires_review?: boolean | null;
  tolerance_rules_json?: string | null;
  escalation_rules_json?: string | null;
  checkpoints: InspectionCheckpointDraft[];
}

export interface ScheduleInspectionRoundInput {
  template_id: number;
  scheduled_at?: string | null;
  assigned_to_id?: number | null;
  explicit_template_version_id?: number | null;
  assigned_team_id?: number | null;
}

export interface InspectionTemplateVersionsFilter {
  template_id?: number | null;
}

export interface InspectionCheckpointsFilter {
  template_version_id?: number | null;
}

export interface InspectionResult {
  id: number;
  entity_sync_id: string;
  round_id: number;
  checkpoint_id: number;
  result_status: string;
  numeric_value: number | null;
  text_value: string | null;
  boolean_value: boolean | null;
  comment: string | null;
  recorded_at: string;
  recorded_by_id: number;
  row_version: number;
}

export interface InspectionEvidence {
  id: number;
  result_id: number;
  evidence_type: string;
  file_path_or_value: string;
  captured_at: string;
  entity_sync_id: string;
  row_version: number;
}

export interface InspectionAnomaly {
  id: number;
  round_id: number;
  result_id: number | null;
  anomaly_type: string;
  severity: number;
  description: string;
  linked_di_id: number | null;
  linked_work_order_id: number | null;
  requires_permit_review: boolean;
  resolution_status: string;
  routing_decision: string | null;
  entity_sync_id: string;
  row_version: number;
}

export interface RouteInspectionAnomalyToDiInput {
  anomaly_id: number;
  expected_row_version: number;
  title?: string | null;
  description?: string | null;
  /** Equipment chosen by the person, only for a checkpoint without one. */
  equipment_id?: number | null;
  /** "Is there a danger to people?", answered by the person: refused when missing. */
  danger_to_people: boolean;
}

export interface RouteInspectionAnomalyToWoInput {
  anomaly_id: number;
  expected_row_version: number;
  type_code: string;
  title?: string | null;
  description?: string | null;
  /** Equipment chosen by the person, only for a checkpoint without one. */
  equipment_id?: number | null;
  /** "Is there a danger to people?", answered by the person: refused when missing. */
  danger_to_people: boolean;
}

export interface DeferInspectionAnomalyInput {
  anomaly_id: number;
  expected_row_version: number;
}

export interface RecordInspectionResultInput {
  round_id: number;
  checkpoint_id: number;
  result_status?: string | null;
  numeric_value?: number | null;
  text_value?: string | null;
  boolean_value?: boolean | null;
  comment?: string | null;
  expected_row_version?: number | null;
}

export interface AddInspectionEvidenceInput {
  result_id: number;
  evidence_type: string;
  file_path_or_value: string;
  captured_at?: string | null;
  expected_row_version?: number | null;
}

export interface InspectionResultsFilter {
  round_id?: number | null;
}

export interface InspectionEvidenceFilter {
  result_id?: number | null;
}

export interface InspectionAnomaliesFilter {
  round_id?: number | null;
}

/** Per-row sync state shown in the field runner (the visible offline queue). */
export type InspectionRowSyncState = "not_recorded" | "waiting" | "synced" | "error" | "conflict";

/** A round as listed for people: labels resolved, never raw ids. */
export interface InspectionRoundSummary {
  round: InspectionRound;
  template_code: string;
  template_name: string;
  version_no: number;
  /** The version asks for a supervisor review even after a clean round. */
  requires_review: boolean;
  assigned_to_name: string | null;
  assigned_team_name: string | null;
  schedule_code: string | null;
  schedule_name: string | null;
  /** Still to do and its planned time has passed. */
  is_overdue: boolean;
  reviewed_by_name: string | null;
  checkpoint_count: number;
  recorded_count: number;
  exception_count: number;
  open_anomaly_count: number;
  /** Rows of this round saved on this device and not yet accepted by the server. */
  pending_sync_count: number;
}

export interface InspectionRoundSummaryFilter {
  statuses?: string[] | null;
  limit?: number | null;
  offset?: number | null;
  /** Only rounds still to do whose planned time has passed. */
  overdue_only?: boolean | null;
  /** Planned between these instants (RFC 3339, inclusive). */
  due_from?: string | null;
  due_to?: string | null;
  schedule_id?: number | null;
  /** Checklist name or code, assignee, team or schedule containing this text. */
  search?: string | null;
}

export interface InspectionRoundPage {
  items: InspectionRoundSummary[];
  total: number;
}

/** A previous result of the same checkpoint (same template, same code) in another round. */
export interface InspectionCheckpointHistoryPoint {
  round_id: number;
  round_scheduled_at: string | null;
  recorded_at: string;
  result_status: string;
  numeric_value: number | null;
  text_value: string | null;
  boolean_value: boolean | null;
  comment: string | null;
}

export interface InspectionRunnerCheckpoint {
  checkpoint: InspectionCheckpoint;
  asset_code: string | null;
  asset_name: string | null;
  result: InspectionResult | null;
  evidence: InspectionEvidence[];
  open_anomalies: InspectionAnomaly[];
  sync_state: InspectionRowSyncState;
  /** What is still required before the round can be completed: result, photo, comment. */
  missing: string[];
  /** Latest results of this checkpoint in earlier rounds, newest first. */
  history: InspectionCheckpointHistoryPoint[];
}

export interface InspectionRoundRunner {
  summary: InspectionRoundSummary;
  checkpoints: InspectionRunnerCheckpoint[];
}

export interface InspectionRoundActionInput {
  round_id: number;
  expected_row_version: number;
  note?: string | null;
}

export interface AddInspectionPhotoInput {
  result_id: number;
  file_name: string;
  mime_type: string;
  file_bytes: number[];
}

export interface InspectionReliabilitySignal {
  id: number;
  entity_sync_id: string;
  equipment_id: number;
  period_start: string;
  period_end: string;
  warning_count: number;
  fail_count: number;
  anomaly_open_count: number;
  checkpoint_coverage_ratio: number;
  row_version: number;
  asset_code: string | null;
  asset_name: string | null;
}

export interface InspectionReliabilitySignalsFilter {
  equipment_id?: number | null;
}

export interface RefreshInspectionReliabilitySignalsInput {
  window_days: number;
}

// ── Recurring inspection rounds, module figures, anomaly follow-up (Phase 6.3) ──

export type InspectionTriggerKind = "calendar" | "meter";

export interface InspectionSchedule {
  id: number;
  entity_sync_id: string;
  code: string;
  name: string;
  template_id: number;
  trigger_kind: string;
  interval_unit: string | null;
  interval_value: number | null;
  anchor_at: string | null;
  meter_id: number | null;
  meter_interval: number | null;
  meter_start_reading: number | null;
  assigned_to_id: number | null;
  assigned_team_id: number | null;
  grace_hours: number;
  horizon_days: number;
  is_active: boolean;
  last_generated_at: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface InspectionScheduleSummary {
  schedule: InspectionSchedule;
  template_code: string;
  template_name: string;
  assigned_to_name: string | null;
  assigned_team_name: string | null;
  meter_name: string | null;
  meter_unit: string | null;
  meter_asset_id: number | null;
  meter_asset_code: string | null;
  meter_lifetime_reading: number | null;
  next_due_at: string | null;
  open_round_count: number;
  overdue_round_count: number;
  missed_round_count: number;
}

export interface SaveInspectionScheduleInput {
  id?: number | null;
  expected_row_version?: number | null;
  code: string;
  name: string;
  template_id: number;
  trigger_kind: InspectionTriggerKind;
  interval_unit?: string | null;
  interval_value?: number | null;
  anchor_at?: string | null;
  meter_id?: number | null;
  meter_interval?: number | null;
  meter_start_reading?: number | null;
  assigned_to_id?: number | null;
  assigned_team_id?: number | null;
  grace_hours: number;
  horizon_days: number;
  is_active: boolean;
}

export interface GenerateInspectionRoundsInput {
  as_of?: string | null;
  schedule_id?: number | null;
}

export interface InspectionScheduleIssue {
  schedule_code: string;
  message: string;
}

export interface GenerateInspectionRoundsResult {
  generated: number;
  skipped: number;
  missed: number;
  round_ids: number[];
  issues: InspectionScheduleIssue[];
}

export interface InspectionKpisInput {
  period_days: number;
}

export interface InspectionKpis {
  period_start: string;
  period_end: string;
  due_count: number;
  done_count: number;
  done_on_time_count: number;
  missed_count: number;
  overdue_count: number;
  compliance_pct: number | null;
  open_anomaly_count: number;
}

export interface InspectionAnomalyRowFilter {
  statuses?: string[] | null;
  round_id?: number | null;
  limit?: number | null;
  offset?: number | null;
}

/** An anomaly with its round, checkpoint, equipment, reading and follow-up record. */
export interface InspectionAnomalyRow {
  anomaly: InspectionAnomaly;
  round_status: string;
  round_scheduled_at: string | null;
  round_completed_at: string | null;
  template_code: string;
  template_name: string;
  checkpoint_id: number | null;
  checkpoint_code: string | null;
  checkpoint_description: string | null;
  check_type: string | null;
  measurement_unit: string | null;
  normal_min: number | null;
  normal_max: number | null;
  warning_min: number | null;
  warning_max: number | null;
  asset_id: number | null;
  asset_code: string | null;
  asset_name: string | null;
  asset_has_location: boolean;
  result_status: string | null;
  numeric_value: number | null;
  text_value: string | null;
  result_comment: string | null;
  recorded_at: string | null;
  violation_direction: "above" | "below" | null;
  violation_limit: number | null;
  linked_di_code: string | null;
  linked_di_title: string | null;
  linked_di_status: string | null;
  linked_wo_code: string | null;
  linked_wo_title: string | null;
}

export interface InspectionAnomalyPage {
  items: InspectionAnomalyRow[];
  total: number;
}

export interface PersonnelReadinessRow {
  personnel_id: number;
  permit_type_code: string;
  is_qualified: boolean;
  blocking_reason: string | null;
  expires_at: string | null;
}

export interface PersonnelReadinessFilter {
  personnel_id?: number | null;
  permit_type_code?: string | null;
}

export interface CrewPermitSkillGapInput {
  work_order_id: number;
  personnel_ids: number[];
  permit_type_code?: string | null;
}

export interface CrewPermitSkillGapRow {
  personnel_id: number;
  is_qualified: boolean;
  blocking_reason: string | null;
  missing_certification_type_ids: number[];
  expires_at: string | null;
}

export interface CrewPermitSkillGapResult {
  permit_type_code: string;
  work_order_id: number;
  rows: CrewPermitSkillGapRow[];
}

export interface PersonnelReadinessSnapshot {
  id: number;
  entity_sync_id: string;
  period: string;
  payload_json: string;
  row_version: number;
  created_at: string;
}

export interface PersonnelReadinessSnapshotUpsertInput {
  id?: number | null;
  period: string;
  payload_json: string;
  expected_row_version?: number | null;
}

export interface TrainingExpiryAlertEvent {
  id: number;
  entity_sync_id: string;
  certification_id: number;
  alert_dedupe_key: string;
  fired_at: string;
  severity: string;
  row_version: number;
}

export interface TrainingExpiryAlertEventListFilter {
  severity?: string | null;
  limit?: number | null;
}

export interface CertificationExpiryDrilldownRow {
  certification_id: number;
  personnel_id: number;
  employee_code: string;
  full_name: string;
  primary_entity_id: number | null;
  certification_type_id: number;
  certification_type_code: string;
  expires_at: string | null;
  verification_status: string;
  readiness_status: string;
}

// -- Planning & Scheduling (PRD §6.16) --
export interface ScheduleCandidate {
  id: number;
  source_type: string;
  source_id: number;
  source_di_id: number | null;
  readiness_status: string;
  readiness_score: number;
  priority_id: number | null;
  required_skill_set_json: string | null;
  required_parts_ready: number;
  permit_status: string;
  shutdown_requirement: string | null;
  prerequisite_status: string;
  estimated_duration_hours: number | null;
  /** People the job takes; labour hours = duration × crew size. */
  planned_crew_size: number | null;
  assigned_personnel_id: number | null;
  assigned_team_id: number | null;
  window_start: string | null;
  window_end: string | null;
  suggested_assignees_json: string | null;
  availability_conflict_count: number;
  skill_match_score: number | null;
  estimated_labor_cost_range_json: string | null;
  blocking_flags_json: string | null;
  open_work_count: number | null;
  next_available_window: string | null;
  estimated_assignment_risk: number | null;
  risk_reason_codes_json: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
  source_code: string | null;
  source_title: string | null;
  assigned_team_label: string | null;
  assigned_personnel_name: string | null;
  priority_label: string | null;
}

export interface SchedulingConflict {
  id: number;
  candidate_id: number;
  conflict_type: string;
  reference_type: string | null;
  reference_id: number | null;
  reason_code: string;
  severity: string;
  details_json: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface ScheduleCandidateFilter {
  source_type?: string | null;
  readiness_status?: string | null;
  assigned_personnel_id?: number | null;
  include_resolved_conflicts?: boolean | null;
  limit?: number | null;
}

export interface CandidateConflictSummary {
  candidate_id: number;
  blocker_codes: string[];
  blocker_dimensions: string[];
  readiness_status: string;
  readiness_score: number;
  /** Each open conflict with its reason and details: what the card explains. */
  reasons: ConflictReason[];
}

/** Why a job cannot be committed (or why its bar is critical). */
export interface ConflictReason {
  conflict_type: string;
  reason_code: string;
  severity: string;
  /** JSON object whose fields depend on the reason. */
  details_json: string | null;
}

export interface ScheduleBacklogSnapshot {
  as_of: string;
  candidate_count: number;
  ready_count: number;
  blocked_count: number;
  candidates: ScheduleCandidate[];
  conflict_summary: CandidateConflictSummary[];
  derivation_rules: string[];
}

export interface RefreshScheduleCandidatesInput {
  include_work_orders?: boolean | null;
  include_pm_occurrences?: boolean | null;
  include_approved_di?: boolean | null;
  limit_per_source?: number | null;
}

export interface RefreshScheduleCandidatesResult {
  inserted_count: number;
  updated_count: number;
  evaluated_count: number;
  ready_count: number;
  blocked_count: number;
}

export interface CapacityRule {
  id: number;
  entity_id: number | null;
  team_id: number;
  effective_start: string;
  effective_end: string | null;
  available_hours_per_day: number;
  max_overtime_hours_per_day: number;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface CapacityRuleFilter {
  entity_id?: number | null;
  team_id?: number | null;
}

export interface CreateCapacityRuleInput {
  entity_id?: number | null;
  team_id: number;
  effective_start: string;
  effective_end?: string | null;
  /** History only: capacity comes from the members' Classes horaires. */
  available_hours_per_day?: number | null;
  /** Overtime ceiling per day. */
  max_overtime_hours_per_day: number;
}

export interface UpdateCapacityRuleInput {
  effective_start?: string | null;
  /** A new end; omit to keep the current one. */
  effective_end?: string | null;
  /** The rule applies with no end again. */
  clear_effective_end?: boolean;
  available_hours_per_day?: number | null;
  max_overtime_hours_per_day?: number | null;
}

export interface PlanningWindow {
  id: number;
  /** Site (org node) the window applies to, with its sub-nodes; null = plant-wide. */
  entity_id: number | null;
  /** The one equipment of the site the window applies to; null = the whole site. */
  equipment_id: number | null;
  /** A code of the SYSTEM list PLANNING.WINDOW_TYPES. */
  window_type: string;
  start_datetime: string;
  end_datetime: string;
  is_locked: number;
  lock_reason: string | null;
  /** 1 = the site must be re-entered (window from before migration 211): plant-wide until then. */
  scope_review_required: number;
  row_version: number;
  created_at: string;
  updated_at: string;
  /** Names for display. */
  entity_name: string | null;
  equipment_code: string | null;
  equipment_name: string | null;
}

export interface PlanningWindowFilter {
  entity_id?: number | null;
  equipment_id?: number | null;
  window_type?: string | null;
  include_locked?: boolean | null;
}

export interface CreatePlanningWindowInput {
  entity_id?: number | null;
  equipment_id?: number | null;
  window_type: string;
  start_datetime: string;
  end_datetime: string;
  is_locked?: boolean | null;
  lock_reason?: string | null;
}

export interface UpdatePlanningWindowInput {
  /** Absent = unchanged; null = plant-wide. */
  entity_id?: number | null;
  /** Absent = unchanged; null = the whole site. */
  equipment_id?: number | null;
  window_type?: string | null;
  start_datetime?: string | null;
  end_datetime?: string | null;
  is_locked?: boolean | null;
  lock_reason?: string | null;
}

export interface ScheduleCommitment {
  id: number;
  schedule_candidate_id: number;
  source_type: string;
  source_id: number;
  schedule_period_start: string;
  schedule_period_end: string;
  committed_start: string;
  committed_end: string;
  assigned_team_id: number;
  assigned_personnel_id: number | null;
  committed_by_id: number | null;
  frozen_at: string | null;
  estimated_labor_cost: number | null;
  budget_threshold: number | null;
  cost_variance_warning: number;
  has_blocking_conflict: number;
  /** The job's open conflicts (JSON array of ConflictReason): why the bar is critical. */
  conflict_reasons_json: string | null;
  /** committed | released | cancelled | closed */
  status: string;
  status_reason: string | null;
  status_changed_at: string | null;
  nearest_feasible_window: string | null;
  /** Labour hours the commitment books; null for one from before they were stored. */
  planned_labor_hours: number | null;
  /** Hours the assigned technician works on it (the job's duration); null for an older one. */
  planned_person_hours: number | null;
  row_version: number;
  created_at: string;
  updated_at: string;
  source_code: string | null;
  source_title: string | null;
  assigned_team_label: string | null;
  assigned_personnel_name: string | null;
}

export interface ScheduleCommitmentFilter {
  period_start?: string | null;
  period_end?: string | null;
  team_id?: number | null;
  personnel_id?: number | null;
}

export interface CreateScheduleCommitmentInput {
  schedule_candidate_id: number;
  expected_candidate_row_version?: number | null;
  committed_start: string;
  committed_end: string;
  assigned_team_id: number;
  assigned_personnel_id?: number | null;
  allow_double_booking_override?: boolean | null;
  override_reason?: string | null;
  budget_threshold?: number | null;
  /** Assignee refusals (`PLANNING_ASSIGNEE_*`) the planner saw and overrides with the reason. */
  acknowledged_assignee_issues?: string[];
  /** Committing into a frozen week: only as a recorded break-in. */
  frozen_week_break_in?: CommitBreakIn | null;
}

export interface RescheduleCommitmentInput {
  commitment_id: number;
  expected_row_version: number;
  committed_start: string;
  committed_end: string;
  assigned_team_id: number;
  assigned_personnel_id?: number | null;
  allow_double_booking_override?: boolean | null;
  override_reason?: string | null;
  budget_threshold?: number | null;
  /** Assignee refusals (`PLANNING_ASSIGNEE_*`) the planner saw and overrides with the reason. */
  acknowledged_assignee_issues?: string[];
}

export interface FreezeSchedulePeriodInput {
  period_start: string;
  period_end: string;
  reason?: string | null;
}

export interface ScheduleChangeLogEntry {
  id: number;
  commitment_id: number | null;
  action_type: string;
  actor_id: number | null;
  field_changed: string | null;
  old_value: string | null;
  new_value: string | null;
  reason_code: string | null;
  reason_note: string | null;
  reason: string | null;
  details_json: string | null;
  created_at: string;
  actor_display_name: string | null;
}

export interface ScheduleBreakIn {
  id: number;
  schedule_commitment_id: number;
  break_in_reason: string;
  approved_by_user_id: number | null;
  approved_by_personnel_id: number | null;
  override_reason: string | null;
  /** `move`: a held slot moved; `insert`: new work entering a frozen week (no old slot). */
  kind: string;
  old_slot_start: string | null;
  old_slot_end: string | null;
  new_slot_start: string;
  new_slot_end: string;
  old_assignee_id: number | null;
  new_assignee_id: number | null;
  cost_impact_delta: number | null;
  notification_dedupe_key: string | null;
  row_version: number;
  created_by_id: number | null;
  created_at: string;
  commitment_source_code: string | null;
  approved_by_display_name: string | null;
  old_assignee_name: string | null;
  new_assignee_name: string | null;
  /** When the approver's password was verified (null: nobody signed, or recorded before 0.9.2). */
  approver_signed_at: string | null;
  /** Blocking checks the break-in forced: crew_capacity, locked_window, readiness, shutdown_window. */
  forced_checks: string[];
  /** The crew the work leaves (null: new work, or before 0.9.2) and the crew it goes to. */
  old_team_id: number | null;
  new_team_id: number | null;
  /** Refused by a planner on a PC that received it ("refusé (sync)"): history, never valid. */
  sync_refused_at: string | null;
  sync_refused_reason: string | null;
}

/** A person who may sign a break-in of a crew (plan.confirm at the crew's site). */
export interface BreakInApproverOption {
  user_id: number;
  display_name: string;
  personnel_id: number;
}

export interface ScheduleBreakInFilter {
  period_start?: string | null;
  period_end?: string | null;
  break_in_reason?: string | null;
  approved_by_user_id?: number | null;
}

export interface CreateScheduleBreakInInput {
  schedule_commitment_id: number;
  expected_commitment_row_version: number;
  break_in_reason: string;
  approved_by_user_id?: number | null;
  new_slot_start: string;
  new_slot_end: string;
  new_assigned_team_id?: number | null;
  new_assigned_personnel_id?: number | null;
  /** "Unassigned" chosen explicitly: removes the technician. */
  clear_assignee?: boolean | null;
  bypass_availability?: boolean | null;
  override_reason?: string | null;
  dangerous_override_reason?: string | null;
  /** The approver's password, typed by them to sign (never stored). */
  approver_password?: string | null;
  /** Assignee refusals (`PLANNING_ASSIGNEE_*`) the planner saw and overrides with the reason. */
  acknowledged_assignee_issues?: string[];
}

export interface TeamCapacityLoad {
  team_id: number;
  work_date: string;
  available_hours: number;
  overtime_hours: number;
  /** Labour hours committed that day (spread over the slots' working days; finished work excluded). */
  committed_hours: number;
  /** committed ÷ (available + overtime); null when the team has no hours that day (see `basis`). */
  utilization_ratio: number | null;
  /** `roster` (the members' Classes horaires) | `rest_day` | `holiday` | `no_schedule` | `no_members`. */
  basis: string;
  /** The members' shift windows that day (local time) and their hours: a slot is spread over them. */
  work_windows: CapacityWindow[];
  /** Hours of members whose shift window is not known (counted in full on the days a slot touches). */
  unwindowed_hours: number;
}

/** The assignee picker's question for a slot (a job to commit or a commitment being moved). */
export interface AssigneeCapacityInput {
  team_id: number;
  start: string;
  end: string;
  candidate_id?: number | null;
  commitment_id?: number | null;
}

/** One day of a crew member over the slot. */
export interface AssigneeDay {
  day: string;
  shift_start: string | null;
  shift_end: string | null;
  available_hours: number;
  committed_hours: number;
  remaining_hours: number;
  /** `working` | `absent` | `rest_day` | `site_rest_day` | `holiday` | `no_schedule` | … */
  reason: string;
}

/** A crew member as the assignee picker shows them: shift and hours left, net of all their work. */
export interface AssigneeCapacity {
  personnel_id: number;
  full_name: string;
  employee_code: string | null;
  days: AssigneeDay[];
  slot_working_hours: number;
  /** What the commit would refuse for this job (`PLANNING_ASSIGNEE_*`), overridable with a reason. */
  issues: string[];
  /** Commitments of the person whose hours are unknown (not counted in the figures). */
  unknown_hours_jobs: number;
  /** OTs of the person whose planned dates cannot be read (skipped). */
  unreadable_work_orders: { work_order_id: number; code: string }[];
}

/** One member's shift window (local `YYYY-MM-DDTHH:MM:SS`; a night shift ends the next day). */
export interface CapacityWindow {
  start: string;
  end: string;
  hours: number;
}

/**
 * One absence of an assignee lane (an element of `PlanningAssigneeLane.blocked_intervals_json`).
 * Decision register 2026-10-19, Q2: a caller without `per.view` receives only when the person is
 * away and `critical` (the absence type's `critical` tag in Données de référence, or the block
 * marked critical) — the server never sends them the type, its label, reason or colour.
 */
export interface PlanningBlockedInterval {
  start_at: string;
  end_at: string;
  /** Absence type code — present only for holders of `per.view`. */
  block_type?: string;
  /**
   * With `block_type`: the block's own critical flag (the screen adds the type's tag). Without
   * it: critical for planning.
   */
  critical: boolean;
}

export interface PlanningAssigneeLane {
  personnel_id: number;
  full_name: string;
  /** JSON array of `PlanningBlockedInterval`. */
  blocked_intervals_json: string;
  commitments_json: string;
}

export interface PlanningCrewLane {
  team_id: number;
  team_code: string;
  team_name: string;
  commitments_json: string;
}

export interface PlanningGanttFilter {
  period_start: string;
  period_end: string;
  team_id?: number | null;
}

/** A planned OT (start and end on its form) with no commitment yet: a read-only "to commit" bar. */
export interface ProposedWorkOrder {
  work_order_id: number;
  code: string;
  title: string;
  planned_start: string;
  planned_end: string;
  assigned_team_id: number | null;
  assigned_team_name: string | null;
  equipment_label: string | null;
}

export interface PlanningGanttSnapshot {
  period_start: string;
  period_end: string;
  commitments: ScheduleCommitment[];
  locked_windows: PlanningWindow[];
  capacity: TeamCapacityLoad[];
  assignee_lanes: PlanningAssigneeLane[];
  /** Plant-wide All Crews overview; empty when filtered to a single crew. */
  crew_lanes: PlanningCrewLane[];
  /** Planned OTs without a commitment in the period; not counted in `capacity`. */
  proposed_work_orders: ProposedWorkOrder[];
  /** Days (`YYYY-MM-DD`) off on the site of every crew shown: weekly rest days and holidays. */
  rest_days: string[];
}

export interface NotifyTeamsInput {
  period_start: string;
  period_end: string;
  team_id?: number | null;
  include_break_ins?: boolean | null;
}

export interface NotifyTeamsResult {
  emitted_count: number;
  skipped_count: number;
}

export interface ReportTemplate {
  id: number;
  code: string;
  title: string;
  description: string;
  default_format: string;
  spec_json: string;
  is_active: boolean;
}

export interface ReportSchedule {
  id: number;
  user_id: number;
  template_id: number;
  cron_expr: string;
  export_format: string;
  enabled: boolean;
  next_run_at: string;
  last_run_at: string | null;
}

export interface ReportRun {
  id: number;
  schedule_id: number | null;
  template_id: number;
  user_id: number;
  status: string;
  export_format: string;
  artifact_path: string | null;
  byte_size: number | null;
  error_message: string | null;
  started_at: string;
  finished_at: string | null;
  has_downloadable_artifact: boolean;
}

/** Executive dashboards (Analytics hub M1). */
export interface AnalyticsExecutiveFilter {
  horizon_days: number;
  org_node_id?: number | null;
}

export interface AnalyticsKpiValue {
  key: string;
  value: number;
  previous_value: number;
  available: boolean;
  quality_badge: string | null;
  catalog_id: string | null;
}

export interface AnalyticsWorkloadDay {
  date: string;
  di_created: number;
  wo_completed: number;
  pm_due: number;
}

export interface AnalyticsDiStatusSegment {
  status: string;
  count: number;
}

export interface AnalyticsBadActorAsset {
  equipment_id: number;
  asset_code: string;
  asset_label: string;
  /** Unplanned failures of the horizon. */
  event_count: number;
  /** Observed under 90 days: no MTBF nor availability of its own before `rates_available_from`. */
  observation_too_short: boolean;
  rates_available_from: string | null;
  mtbf_hours: number | null;
  availability: number | null;
  maintenance_cost: number;
  cost_available: boolean;
}

export interface AnalyticsExecutiveDashboard {
  horizon_days: number;
  org_node_id: number | null;
  open_dis: AnalyticsKpiValue;
  open_wos: AnalyticsKpiValue;
  /** Which "open OT" rule `open_wos` counts (`WoOpenRule`; backend `wo::backlog::RULE_*`). */
  open_wos_rule: string;
  total_assets: AnalyticsKpiValue;
  overdue_items: AnalyticsKpiValue;
  pm_overdue: AnalyticsKpiValue;
  pm_due_today: AnalyticsKpiValue;
  pm_due_next_7d: AnalyticsKpiValue;
  avg_mtbf_hours: AnalyticsKpiValue;
  avg_mttr_hours: AnalyticsKpiValue;
  avg_availability: AnalyticsKpiValue;
  /** Coding completeness (complete records / records) of the live calculation (`study::fleet_kpis`). */
  avg_data_quality: AnalyticsKpiValue;
  /**
   * Days of the window MTBF, MTTR and A_o are computed over: the horizon, or 90 when the horizon is
   * shorter (a rate on fewer days is noise). Every other figure keeps the horizon.
   */
  reliability_window_days: number;
  /**
   * "Taille d'échantillon": mean sample-size score of the latest stored KPI snapshot per equipment
   * refreshed in the horizon. A sample-size measure, never data quality.
   */
  sample_size_score: AnalyticsKpiValue;
  /** OT costs settled into the budget over the horizon (Finance settlement flow; finance view). */
  maintenance_cost: AnalyticsKpiValue;
  /** Work orders closed in the horizon whose settlement is pending; null without finance view. */
  maintenance_cost_pending: number | null;
  /** Equipment with a stored KPI snapshot refreshed in the horizon. */
  reliability_snapshot_count: number;
  /** Unplanned failures of the horizon (live calculation). */
  reliability_total_events: number;
  workload_days: AnalyticsWorkloadDay[];
  workload_quality_badge: string | null;
  di_status_segments: AnalyticsDiStatusSegment[];
  bad_actor_assets: AnalyticsBadActorAsset[];
}

export interface AnalyticsDashboardLayoutPayload {
  layout_json: string;
}

export interface SaveAnalyticsDashboardLayoutInput {
  layout_json: string;
}

/** "Tableaux de bord" role tabs (F4): `get_role_dashboard_kpis` (`analytics::role_dashboard`). */
export interface RoleDashboardFilter {
  /** 30, 90 or 365. */
  period_days: number;
  /** A site inside the reader's scope; null: all the reader's sites. */
  org_node_id: number | null;
}

/** A count over the period and over the period before it (or at now and at the period start). */
export interface RoleDashboardCountPair {
  current: number;
  previous: number;
}

export interface RoleDashboardAmountPair {
  current: number;
  previous: number;
}

/** numerator ÷ denominator × 100 (pooled); `value_pct` null when nothing was measured. */
export interface RoleDashboardRatio {
  numerator: number;
  denominator: number;
  value_pct: number | null;
}

export interface RoleDashboardRatioPair {
  current: RoleDashboardRatio;
  previous: RoleDashboardRatio;
}

/** The five bars of the work-mix chart plus "Non classé" (type without a nature). */
export interface RoleDashboardNatureSplit {
  preventive: number;
  condition_based: number;
  improvement: number;
  corrective: number;
  emergency: number;
  unclassified: number;
}

export interface RoleDashboardWorkMixAmounts {
  hours: RoleDashboardNatureSplit;
  work_orders: RoleDashboardNatureSplit;
}

export interface RoleDashboardWorkMixMonth extends RoleDashboardWorkMixAmounts {
  /** `YYYY-MM` (UTC). */
  month: string;
  /** The part of the month inside the period. */
  from: string;
  to: string;
}

/** KPI-068. */
export interface RoleDashboardWorkMixMonthly {
  basis: "hours" | "count";
  months: RoleDashboardWorkMixMonth[];
  current: RoleDashboardWorkMixAmounts;
  previous: RoleDashboardWorkMixAmounts;
}

/** KPI-069. */
export interface RoleDashboardBadActor {
  equipment_id: number;
  asset_code: string;
  asset_label: string;
  downtime_hours: RoleDashboardAmountPair;
  failure_count: RoleDashboardCountPair;
  /** null without the finance view at the equipment's site. */
  cost: RoleDashboardAmountPair | null;
}

/** Tenant base currency. `services` = sous-traitance. */
export interface RoleDashboardCostSplit {
  labor: number;
  parts: number;
  services: number;
  other: number;
  total: number;
}

export interface RoleDashboardCostMonth {
  month: string;
  from: string;
  to: string;
  cost: RoleDashboardCostSplit;
}

/** KPI-070. */
export interface RoleDashboardCostSplitMonthly {
  months: RoleDashboardCostMonth[];
  current: RoleDashboardCostSplit;
  previous: RoleDashboardCostSplit;
}

export interface RoleDashboardWoAgeBucket {
  min_days: number;
  /** null: the open-ended last bucket. */
  max_days: number | null;
  work_orders: number;
}

/** KPI-071, at `at`. */
export interface RoleDashboardWoAgeing {
  at: string;
  buckets: RoleDashboardWoAgeBucket[];
}

/** KPI-072 to KPI-076. */
export interface RoleDashboardPermitKpis {
  issued: RoleDashboardCountPair;
  suspensions: RoleDashboardCountPair;
  overdue_handback: RoleDashboardCountPair;
  forced_removals: RoleDashboardCountPair;
  self_approvals: RoleDashboardCountPair;
}

/** KPI-077: at now and at the period start. */
export interface RoleDashboardSafetyPmOverdue {
  current: number;
  previous: number;
  safety_critical_min_score: number;
  equipment_without_assessment: number;
}

export interface RoleDashboardHseKpis {
  permits: RoleDashboardPermitKpis | null;
  safety_pm_overdue: RoleDashboardSafetyPmOverdue | null;
}

/** KPI-078. */
export interface RoleDashboardRepeatFailures {
  share: RoleDashboardRatioPair;
  flagged: RoleDashboardCountPair;
  min_failures: number;
  window_days: number;
}

/** KPI-079, KPI-080 (plant-wide). */
export interface RoleDashboardInventoryKpis {
  accuracy: RoleDashboardRatioPair;
  self_approved: RoleDashboardCountPair;
}

/** A figure is null when the reader lacks its permission on the chosen sites. */
export interface RoleDashboardKpis {
  period_days: number;
  org_node_id: number | null;
  period_start: string;
  period_end: string;
  previous_start: string;
  /** Window of MTBF / MTTR / A_o shown with this period (90 when the period is shorter). */
  reliability_window_days: number;
  work_mix_monthly: RoleDashboardWorkMixMonthly | null;
  bad_actors: RoleDashboardBadActor[] | null;
  cost_split_monthly: RoleDashboardCostSplitMonthly | null;
  wo_ageing: RoleDashboardWoAgeing | null;
  hse: RoleDashboardHseKpis;
  repeat_failures: RoleDashboardRepeatFailures | null;
  inventory: RoleDashboardInventoryKpis | null;
}

export interface UpsertReportScheduleInput {
  id?: number | null;
  template_id: number;
  cron_expr: string;
  export_format: string;
  enabled: boolean;
}

export interface ExportReportInput {
  template_code: string;
  export_format: string;
}

export interface ExportPlanningGanttPdfInput {
  period_start: string;
  period_end: string;
  team_id?: number | null;
  paper_size?: string | null;
}

export interface ExportedBinaryDocument {
  file_name: string;
  mime_type: string;
  bytes: number[];
}

// Budget / Finance (PRD §6.24)

export interface CostCenter {
  id: number;
  code: string;
  name: string;
  entity_id: number | null;
  entity_name: string | null;
  parent_cost_center_id: number | null;
  parent_cost_center_code: string | null;
  budget_owner_id: number | null;
  erp_external_id: string | null;
  is_active: number;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface CostCenterFilter {
  entity_id?: number | null;
  include_inactive?: boolean | null;
  search?: string | null;
}

export interface CreateCostCenterInput {
  code: string;
  name: string;
  entity_id?: number | null;
  parent_cost_center_id?: number | null;
  budget_owner_id?: number | null;
  erp_external_id?: string | null;
  is_active?: boolean | null;
}

export interface UpdateCostCenterInput {
  code?: string | null;
  name?: string | null;
  entity_id?: number | null;
  parent_cost_center_id?: number | null;
  budget_owner_id?: number | null;
  erp_external_id?: string | null;
  is_active?: boolean | null;
}

export interface BudgetVersion {
  id: number;
  entity_sync_id: string;
  fiscal_year: number;
  scenario_type: string;
  version_no: number;
  status: string;
  currency_code: string;
  title: string | null;
  planning_basis: string | null;
  source_basis_mix_json: string | null;
  labor_assumptions_json: string | null;
  baseline_reference: string | null;
  erp_external_ref: string | null;
  successor_of_version_id: number | null;
  created_by_id: number | null;
  approved_at: string | null;
  approved_by_id: number | null;
  frozen_at: string | null;
  frozen_by_id: number | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetVersionFilter {
  fiscal_year?: number | null;
  scenario_type?: string | null;
  status?: string | null;
}

export interface CreateBudgetVersionInput {
  fiscal_year: number;
  scenario_type: string;
  currency_code: string;
  title?: string | null;
  planning_basis?: string | null;
  source_basis_mix_json?: string | null;
  labor_assumptions_json?: string | null;
  baseline_reference?: string | null;
  erp_external_ref?: string | null;
}

export interface UpdateBudgetVersionInput {
  currency_code?: string | null;
  title?: string | null;
  planning_basis?: string | null;
  source_basis_mix_json?: string | null;
  labor_assumptions_json?: string | null;
  baseline_reference?: string | null;
  erp_external_ref?: string | null;
}

export interface CreateBudgetSuccessorInput {
  source_version_id: number;
  fiscal_year?: number | null;
  scenario_type?: string | null;
  title?: string | null;
  baseline_reference?: string | null;
}

export interface TransitionBudgetVersionLifecycleInput {
  version_id: number;
  expected_row_version: number;
  next_status: string;
}

export interface BudgetLine {
  id: number;
  entity_sync_id: string;
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  cost_center_name: string;
  period_month: number | null;
  budget_bucket: string;
  planned_amount: number;
  source_basis: string | null;
  justification_note: string | null;
  asset_family: string | null;
  work_category: string | null;
  shutdown_package_ref: string | null;
  team_id: number | null;
  skill_pool_id: number | null;
  labor_lane: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetLineFilter {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
}

export interface CreateBudgetLineInput {
  budget_version_id: number;
  cost_center_id: number;
  period_month?: number | null;
  budget_bucket: string;
  planned_amount: number;
  source_basis?: string | null;
  justification_note?: string | null;
  asset_family?: string | null;
  work_category?: string | null;
  shutdown_package_ref?: string | null;
  team_id?: number | null;
  skill_pool_id?: number | null;
  labor_lane?: string | null;
}

export interface UpdateBudgetLineInput {
  period_month?: number | null;
  budget_bucket?: string | null;
  planned_amount?: number | null;
  source_basis?: string | null;
  justification_note?: string | null;
  asset_family?: string | null;
  work_category?: string | null;
  shutdown_package_ref?: string | null;
  team_id?: number | null;
  skill_pool_id?: number | null;
  labor_lane?: string | null;
}

export interface BudgetActual {
  id: number;
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  cost_center_name: string;
  period_month: number | null;
  budget_bucket: string;
  amount_source: number;
  source_currency: string;
  amount_base: number;
  base_currency: string;
  source_type: string;
  source_id: string;
  work_order_id: number | null;
  equipment_id: number | null;
  posting_status: string;
  provisional_reason: string | null;
  posted_at: string | null;
  posted_by_id: number | null;
  reversal_of_actual_id: number | null;
  reversal_reason: string | null;
  personnel_id: number | null;
  team_id: number | null;
  rate_card_lane: string | null;
  event_at: string;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetActualFilter {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
  period_month?: number | null;
  budget_bucket?: string | null;
  posting_status?: string | null;
  source_type?: string | null;
}

export interface CreateBudgetActualInput {
  budget_version_id: number;
  cost_center_id: number;
  period_month?: number | null;
  budget_bucket: string;
  amount_source: number;
  source_currency: string;
  amount_base: number;
  base_currency: string;
  source_type: string;
  source_id: string;
  work_order_id?: number | null;
  equipment_id?: number | null;
  posting_status?: string | null;
  provisional_reason?: string | null;
  personnel_id?: number | null;
  team_id?: number | null;
  rate_card_lane?: string | null;
  event_at?: string | null;
}

export interface PostBudgetActualInput {
  actual_id: number;
  expected_row_version: number;
}

export interface ReverseBudgetActualInput {
  actual_id: number;
  expected_row_version: number;
  reason: string;
}

export interface BudgetCommitment {
  id: number;
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  cost_center_name: string;
  period_month: number | null;
  budget_bucket: string;
  commitment_type: string;
  source_type: string;
  source_id: string;
  obligation_amount: number;
  source_currency: string;
  base_amount: number;
  base_currency: string;
  commitment_status: string;
  work_order_id: number | null;
  contract_id: number | null;
  purchase_order_id: number | null;
  planning_commitment_ref: string | null;
  due_at: string | null;
  explainability_note: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetCommitmentFilter {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
  period_month?: number | null;
  budget_bucket?: string | null;
  commitment_status?: string | null;
  source_type?: string | null;
}

export interface CreateBudgetCommitmentInput {
  budget_version_id: number;
  cost_center_id: number;
  period_month?: number | null;
  budget_bucket: string;
  commitment_type: string;
  source_type: string;
  source_id: string;
  obligation_amount: number;
  source_currency: string;
  base_amount: number;
  base_currency: string;
  commitment_status?: string | null;
  work_order_id?: number | null;
  contract_id?: number | null;
  purchase_order_id?: number | null;
  planning_commitment_ref?: string | null;
  due_at?: string | null;
  explainability_note?: string | null;
}

export interface ForecastRun {
  id: number;
  budget_version_id: number;
  generated_by_id: number | null;
  idempotency_key: string;
  scope_signature: string;
  method_mix_json: string | null;
  confidence_policy_json: string | null;
  generated_at: string;
}

export interface BudgetForecast {
  id: number;
  forecast_run_id: number;
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  cost_center_name: string;
  period_month: number | null;
  budget_bucket: string;
  forecast_amount: number;
  forecast_method: string;
  confidence_level: string;
  driver_type: string | null;
  driver_reference: string | null;
  explainability_json: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetForecastFilter {
  budget_version_id?: number | null;
  forecast_run_id?: number | null;
  cost_center_id?: number | null;
  period_month?: number | null;
  budget_bucket?: string | null;
  forecast_method?: string | null;
}

export interface GenerateBudgetForecastInput {
  budget_version_id: number;
  idempotency_key: string;
  scope_signature: string;
  period_month_start?: number | null;
  period_month_end?: number | null;
  include_pm_occurrence?: boolean | null;
  include_backlog_demand?: boolean | null;
  include_shutdown_demand?: boolean | null;
  include_planning_demand?: boolean | null;
  include_burn_rate?: boolean | null;
  confidence_policy_json?: string | null;
}

export interface BudgetForecastGenerationResult {
  run: ForecastRun;
  forecasts: BudgetForecast[];
  reused_existing_run: boolean;
}

export interface BudgetVarianceReview {
  id: number;
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  cost_center_name: string;
  period_month: number | null;
  budget_bucket: string;
  variance_amount: number;
  variance_pct: number;
  driver_code: string;
  action_owner_id: number;
  review_status: string;
  review_commentary: string;
  snapshot_context_json: string;
  opened_at: string;
  reviewed_at: string | null;
  closed_at: string | null;
  reopened_from_review_id: number | null;
  reopen_reason: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetVarianceReviewFilter {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
  period_month?: number | null;
  review_status?: string | null;
  driver_code?: string | null;
  action_owner_id?: number | null;
}

export interface CreateBudgetVarianceReviewInput {
  budget_version_id: number;
  cost_center_id: number;
  period_month?: number | null;
  budget_bucket: string;
  variance_amount: number;
  variance_pct: number;
  driver_code: string;
  action_owner_id: number;
  review_commentary: string;
  snapshot_context_json: string;
}

export interface TransitionBudgetVarianceReviewInput {
  review_id: number;
  expected_row_version: number;
  next_status: string;
  review_commentary?: string | null;
  reopen_reason?: string | null;
}

export interface BudgetDashboardFilter {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
  period_month?: number | null;
  budget_bucket?: string | null;
  spend_mix?: string | null;
  team_id?: number | null;
  assignee_id?: number | null;
  labor_lane?: string | null;
}

export interface BudgetDashboardRow {
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  cost_center_name: string;
  period_month: number | null;
  budget_bucket: string;
  spend_mix: string;
  team_id: number | null;
  assignee_id: number | null;
  labor_lane: string | null;
  planned_amount: number;
  committed_amount: number;
  actual_amount: number;
  forecast_amount: number;
  variance_to_plan: number;
  variance_to_forecast: number;
  currency_code: string;
  source_links_json: string;
}

export interface BudgetDrilldownRow {
  layer_type: string;
  record_id: number;
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  period_month: number | null;
  budget_bucket: string;
  amount: number;
  currency_code: string;
  source_type: string | null;
  source_id: string | null;
  work_order_id: number | null;
  pm_occurrence_ref: string | null;
  inspection_ref: string | null;
  shutdown_package_ref: string | null;
  team_id: number | null;
  assignee_id: number | null;
  labor_lane: string | null;
  hours_overrun_rate: number | null;
  first_pass_effect: number | null;
  repeat_work_penalty: number | null;
  schedule_discipline_impact: number | null;
}

export interface ErpCostCenterMasterRecordInput {
  external_code: string;
  external_name: string;
  local_cost_center_code?: string | null;
  is_active?: boolean | null;
}

export interface ImportErpCostCenterMasterInput {
  import_batch_id: string;
  records: ErpCostCenterMasterRecordInput[];
}

export interface ErpMasterImportResult {
  imported_count: number;
  linked_count: number;
  inactive_count: number;
}

export interface ErpPostedActualExportItem {
  actual_id: number;
  budget_version_id: number;
  fiscal_year: number;
  scenario_type: string;
  external_cost_center_code: string | null;
  local_cost_center_code: string;
  budget_bucket: string;
  amount_source: number;
  source_currency: string;
  amount_base: number;
  base_currency: string;
  source_type: string;
  source_id: string;
  posted_at: string | null;
  reconciliation_flags: string[];
}

export interface ErpApprovedReforecastExportItem {
  forecast_id: number;
  forecast_run_id: number;
  budget_version_id: number;
  fiscal_year: number;
  scenario_type: string;
  version_status: string;
  external_cost_center_code: string | null;
  local_cost_center_code: string;
  period_month: number | null;
  budget_bucket: string;
  forecast_amount: number;
  base_currency: string;
  forecast_method: string;
  confidence_level: string;
  reconciliation_flags: string[];
}

export interface PostedExportBatch {
  id: number;
  entity_sync_id: string;
  batch_uuid: string;
  export_kind: string;
  tenant_id: string | null;
  relay_payload_json: string;
  total_posted: number;
  line_count: number;
  status: string;
  erp_ack_at: string | null;
  erp_http_code: number | null;
  rejection_code: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface IntegrationException {
  id: number;
  entity_sync_id: string;
  posted_export_batch_id: number;
  source_record_kind: string;
  source_record_id: number;
  maintafox_value_snapshot: string;
  external_value_snapshot: string | null;
  resolution_status: string;
  rejection_code: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface RecordErpExportBatchInput {
  export_kind: string;
  tenant_id?: string | null;
}

export interface ErpExportBatchResult {
  batch: PostedExportBatch;
  jsonl: string;
  integration_exceptions: IntegrationException[];
}

export interface PostedExportBatchFilter {
  export_kind?: string | null;
  limit?: number | null;
}

export interface IntegrationExceptionFilter {
  posted_export_batch_id?: number | null;
  resolution_status?: string | null;
  limit?: number | null;
}

export interface UpdateIntegrationExceptionInput {
  resolution_status: string;
  external_value_snapshot?: string | null;
  rejection_code?: string | null;
}

export interface BudgetAlertConfig {
  id: number;
  entity_sync_id: string;
  budget_version_id: number | null;
  cost_center_id: number | null;
  budget_bucket: string | null;
  alert_type: string;
  threshold_pct: number | null;
  threshold_amount: number | null;
  recipient_user_id: number | null;
  recipient_role_id: number | null;
  labor_template: string | null;
  dedupe_window_minutes: number;
  requires_ack: boolean;
  is_active: boolean;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetAlertConfigFilter {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
  alert_type?: string | null;
  active_only?: boolean | null;
}

export interface CreateBudgetAlertConfigInput {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
  budget_bucket?: string | null;
  alert_type: string;
  threshold_pct?: number | null;
  threshold_amount?: number | null;
  recipient_user_id?: number | null;
  recipient_role_id?: number | null;
  labor_template?: string | null;
  dedupe_window_minutes?: number | null;
  requires_ack?: boolean | null;
  is_active?: boolean | null;
}

export interface UpdateBudgetAlertConfigInput {
  budget_bucket?: string | null;
  threshold_pct?: number | null;
  threshold_amount?: number | null;
  recipient_user_id?: number | null;
  recipient_role_id?: number | null;
  labor_template?: string | null;
  dedupe_window_minutes?: number | null;
  requires_ack?: boolean | null;
  is_active?: boolean | null;
}

export interface BudgetAlertEvent {
  id: number;
  entity_sync_id: string;
  alert_config_id: number | null;
  budget_version_id: number;
  cost_center_id: number;
  cost_center_code: string;
  cost_center_name: string;
  period_month: number | null;
  budget_bucket: string;
  alert_type: string;
  severity: string;
  title: string;
  message: string;
  dedupe_key: string;
  current_value: number;
  threshold_value: number | null;
  variance_amount: number | null;
  currency_code: string;
  payload_json: string | null;
  notification_event_id: number | null;
  notification_id: number | null;
  acknowledged_at: string | null;
  acknowledged_by_id: number | null;
  acknowledgement_note: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface BudgetAlertEventFilter {
  budget_version_id?: number | null;
  cost_center_id?: number | null;
  alert_type?: string | null;
  acknowledged_only?: boolean | null;
}

export interface EvaluateBudgetAlertsInput {
  budget_version_id: number;
  emit_notifications?: boolean | null;
}

export interface AcknowledgeBudgetAlertInput {
  alert_event_id: number;
  note?: string | null;
}

export interface BudgetAlertEvaluationResult {
  evaluated_at: string;
  emitted_count: number;
  deduped_count: number;
  considered_rows: number;
  events: BudgetAlertEvent[];
}

export interface BudgetReportPackFilter {
  budget_version_id: number;
  cost_center_id?: number | null;
  period_month_start?: number | null;
  period_month_end?: number | null;
  budget_bucket?: string | null;
  spend_mix?: string | null;
  team_id?: number | null;
  assignee_id?: number | null;
  labor_lane?: string | null;
  variance_driver_code?: string | null;
}

export interface BudgetReportPackTotals {
  baseline_amount: number;
  commitment_amount: number;
  posted_actual_amount: number;
  forecast_amount: number;
  variance_amount: number;
  variance_pct: number;
}

export interface BudgetReportPack {
  generated_at: string;
  budget_version_id: number;
  fiscal_year: number;
  scenario_type: string;
  version_status: string;
  currency_code: string;
  posting_status_filter: string;
  forecast_method_mix_json: string;
  totals: BudgetReportPackTotals;
  spend_mix_json: string;
  top_work_orders_json: string;
  top_assets_json: string;
  workforce_efficiency_json: string;
  explainability_json: string;
  multi_currency_flags: string[];
}

export interface ExportBudgetReportPackInput {
  filter: BudgetReportPackFilter;
  format: string;
}

export interface BudgetReportPackExport {
  format: string;
  file_name: string;
  mime_type: string;
  content: string;
  report: BudgetReportPack;
}

export const SYNC_PROTOCOL_VERSION_V1 = "v1";

export interface SyncOutboxItem {
  id: number;
  idempotency_key: string;
  entity_type: string;
  entity_sync_id: string;
  operation: string;
  row_version: number;
  payload_json: string;
  payload_hash: string;
  status: string;
  acknowledged_at: string | null;
  rejection_code: string | null;
  rejection_message: string | null;
  origin_machine_id: string | null;
  /** Server version this change was made on; null when the row was created on this device. */
  base_row_version: number | null;
  /** Owning user for user-scoped entities. */
  owner_user_sync_id: string | null;
  attempt_count: number;
  last_attempt_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncInboxItem {
  id: number;
  server_batch_id: string;
  checkpoint_token: string;
  entity_type: string;
  entity_sync_id: string;
  operation: string;
  row_version: number;
  payload_json: string;
  payload_hash: string;
  /** pending | applied | deferred | conflict | rejected | superseded */
  apply_status: string;
  rejection_code: string | null;
  rejection_message: string | null;
  server_seq: number | null;
  owner_user_sync_id: string | null;
  attempt_count: number;
  last_attempt_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncCheckpoint {
  id: number;
  checkpoint_token: string | null;
  last_idempotency_key: string | null;
  protocol_version: string;
  policy_metadata_json: string | null;
  last_sync_at: string | null;
  updated_at: string;
}

/** The outbox assigns the idempotency key, versions, owner and origin. */
export interface StageOutboxItemInput {
  entity_type: string;
  entity_sync_id: string;
  operation: "create" | "update" | "delete" | "upsert" | "archive";
  payload_json: string;
}

export interface ListOutboxFilter {
  status?: string | null;
  limit?: number | null;
}

export interface SyncStateSummary {
  protocol_version: string;
  checkpoint: SyncCheckpoint | null;
  pending_outbox_count: number;
  rejected_outbox_count: number;
  inbox_error_count: number;
  /** Sent but not acknowledged yet (sent again on the next exchange). */
  in_flight_outbox_count: number;
  /** Gave up after repeated delivery failures; listed as conflicts. */
  dead_letter_outbox_count: number;
  /** Inbound rows waiting for a parent row or a newer app version. */
  deferred_inbox_count: number;
  /** Inbound rows waiting for a person. */
  inbox_conflict_count: number;
  /** Conflicts not resolved yet (all sources). */
  unresolved_conflict_count: number;
}

/** Sync worker state (Rust background task `sync`, protocol v2). */
export type SyncWorkerState =
  | "starting"
  | "idle"
  | "running"
  | "paused"
  | "offline"
  | "retrying"
  | "blocked"
  | "error";

export interface SyncWorkerError {
  /** Server error code (e.g. `rate_limited`), `offline`, `interrupted` or `local_error`. */
  code: string;
  /**
   * Stable reason the screens translate (`shell:sync.worker.errorKind.*`): `network_unreachable`,
   * `connection_interrupted`, `server_unavailable`, `access_refused`, `request_refused`,
   * `invalid_server_response`, `local_error`, `not_configured` or `other`.
   */
  kind: string;
  /** Raw text ("HTTP 503: …"): technical details and support only, never the message shown. */
  message: string;
  http_status: number | null;
  at: string;
}

/** `get_sync_worker_status` and the `sync-worker-status` event. */
export interface SyncWorkerStatus {
  state: SyncWorkerState;
  /** `not_licensed` | `not_activated` | `offline_grace_expired` | `activation_refused` | `tenant_config_mismatch` | `not_configured`. */
  blocker: string | null;
  paused_until: string | null;
  last_success_at: string | null;
  last_attempt_at: string | null;
  next_attempt_at: string | null;
  pending_outbox_count: number;
  dead_letter_outbox_count: number;
  unresolved_conflict_count: number;
  media_pending_count: number;
  media_failed_count: number;
  /** Files received from other devices not stored here yet / given up. */
  media_download_pending_count: number;
  media_download_failed_count: number;
  consecutive_failures: number;
  last_error: SyncWorkerError | null;
}

/** Availability of a synchronised file on this device (`get_media_file_states`). */
export interface MediaFileState {
  relativePath: string;
  state: "available" | "pending" | "failed" | "missing";
  lastError: string | null;
  attemptCount: number;
}

export interface SyncConflictFilter {
  statuses?: string[] | null;
  conflict_type?: string | null;
  requires_operator_review?: boolean | null;
  limit?: number | null;
}

export interface SyncConflictRecord {
  id: number;
  conflict_key: string;
  source_scope: string;
  source_batch_id: string | null;
  linked_outbox_id: number | null;
  linked_inbox_id: number | null;
  entity_type: string;
  entity_sync_id: string;
  operation: string;
  conflict_type: string;
  local_payload_json: string | null;
  inbound_payload_json: string | null;
  authority_side: string;
  checkpoint_token: string | null;
  auto_resolution_policy: string;
  requires_operator_review: boolean;
  recommended_action: string;
  status: string;
  resolution_action: string | null;
  resolution_note: string | null;
  resolved_by_id: number | null;
  resolved_at: string | null;
  row_version: number;
  local_row_version: number | null;
  inbound_row_version: number | null;
  /** The error or rule text recorded when the conflict was found (technical details). */
  detail_message: string | null;
  /** That text as a coded reason, for a row the database refused (`sync::apply_reason`). */
  reason: SyncConflictReason | null;
  /** A stock count held back here for a second approval (`COUNT_SELF_APPROVAL`): what it is. */
  count_hold?: SyncConflictCountHold | null;
  /** Work entering a week frozen here (`PLANNING_WEEK_FROZEN`): the two times the card shows. */
  planning_times?: SyncConflictPlanningTimes | null;
  history_row_held?: boolean | null;
  /** A work-order action whose author lost the right (`WO_EXECUTION_*`): what the card says of it. */
  execution_right?: SyncConflictExecutionRight | null;
  /** The received version records that a lock was taken off: which lock, and what this PC holds of it. */
  lock_removal?: SyncConflictLockRemoval | null;
  created_at: string;
  updated_at: string;
}

/**
 * A conflict whose received version records that a lock was taken off
 * (`permit::unsettled_removal::LockRemovalCard`). "Dismiss" is accepted once the lock is off here or
 * its permit has ended here; "keep mine" needs `lock_checked_on_site` unless the lock is off here, and
 * is refused for a lock unknown here; "take theirs" is refused for an outdated version.
 */
export interface SyncConflictLockRemoval {
  /** The isolation point, with its lock number when it has one. */
  lock: string;
  /** `null`: this PC does not hold the permit. */
  permit: string | null;
  off_here: boolean;
  unknown_here: boolean;
  permit_ended_here: boolean;
  /** A newer version of the lock is already applied here: "keep mine" sends nothing. */
  outdated: boolean;
  /** The other open conflicts reporting this lock taken off: one check on site settles them too. */
  other_reports: number[];
}

/**
 * A start, resume, pause or finish of the signed-in person that the server did not accept
 * (`wo::refused_start::RefusedChange`), with what only this phone holds of it.
 */
export interface RefusedWoChange {
  id: number;
  wo_id: number;
  wo_code: string;
  wo_title: string;
  action: "start" | "resume" | "pause" | "finish";
  acted_at: string;
  /** They said they have read it; nothing else changes with it. */
  read: boolean;
  /** No later notice on this order, and not started or resumed again by them since, not read as `under_way`. */
  current: boolean;
  /** For a start or a resume only: the order as it is now for this person. */
  situation: "reassigned" | "under_way" | "still_yours" | "not_ready" | null;
  /** The order is ready: it is started, also after a refused resume. */
  order_ready: boolean;
  /** For a start or a resume: the version replaced on this phone was finished. */
  finished: boolean;
  /** The person, else the team; null when it is nobody or themselves. */
  assigned_to: string | null;
  /** Start of their time recorded before the refusal was told and still without an end. */
  time_open_since: string | null;
  conclusion: string | null;
  root_cause: string | null;
  corrective_action: string | null;
  no_parts_used: boolean;
}

/**
 * What a `WO_EXECUTION_*` conflict says of its author's right (`wo::execution_actor_sync`), as it
 * was when the action was judged.
 */
export interface SyncConflictExecutionRight {
  author: string;
  acted_at: string;
  /**
   * `role`, `crew`, `account`, or `never` (not held at the time of the action either);
   * `not_accepted` for a start or a resume the server did not accept
   * (`WO_START_NOT_ACCEPTED`, `WO_RESUME_NOT_ACCEPTED`).
   */
  ended: string;
  /** `null`: never held, or not recorded here. */
  ended_at: string | null;
  /** Ended before the action (refused); `false`: after it (applied, to review). */
  before: boolean;
}

/**
 * The two times a `PLANNING_WEEK_FROZEN` conflict card shows (CMMS Advisor decision 4,
 * `planning::sync_check::planning_conflict_times`); neither is used to let the work in.
 */
export interface SyncConflictPlanningTimes {
  /** When the other PC changed the commitment, by that PC's clock (as received). */
  changed_at: string | null;
  /** When the week froze here (or was due to freeze); `null`: not recorded. */
  frozen_at: string | null;
}

/**
 * The count a `COUNT_SELF_APPROVAL` conflict holds back (CMMS Advisor Q12), read from what this PC
 * holds (`inventory::count_four_eyes::count_hold_context`); `null`: not here yet.
 */
export interface SyncConflictCountHold {
  /** The count's reference (`CC-…`). */
  session_code: string | null;
  /** Who counted it (and approved it). */
  counter: string | null;
  /** When it was posted where it is applied. */
  posted_at: string | null;
}

/** `UNIQUE_TAKEN` | `REQUIRED_MISSING` | `LINK_MISSING` | `RULE_REFUSED` | `INVALID_DATA` | `TECHNICAL`. */
export interface SyncConflictReason {
  code: string;
  table: string | null;
  columns: string[];
  rule: string | null;
}

/**
 * What a waiting received row waits for (`sync::waiting`): `conflict` (an open conflict, by id),
 * `refused`, `not_received`, `ready` (applied at the next synchronisation), `chain_unresolved` (a
 * chain of waiting rows that loops or is too long) or `own_reason` (`reason_code`: an app update, a
 * right, a person…).
 */
export interface SyncWaitTarget {
  state: string;
  conflict_id: number | null;
  entity_type: string | null;
  entity_sync_id: string | null;
  reason_code: string | null;
}

export interface SyncWaitingInboxRow {
  inbox_id: number;
  entity_type: string;
  entity_sync_id: string;
  payload_json: string;
  reason_code: string | null;
  detail_message: string | null;
  waits_for_entity_type: string | null;
  waits_for_sync_id: string | null;
  target: SyncWaitTarget;
  attempt_count: number;
  last_attempt_at: string | null;
}

export interface SyncWaitingGroup {
  target: SyncWaitTarget;
  count: number;
}

export interface SyncWaitingInboxReport {
  total: number;
  groups: SyncWaitingGroup[];
  rows: SyncWaitingInboxRow[];
}

export interface ResolveSyncConflictInput {
  conflict_id: number;
  expected_row_version: number;
  /**
   * accept_local = keep this device's version; accept_remote = take the server's version;
   * renumber_local = number clash: give the record on this device a new number, then apply the
   * received one.
   */
  action:
    | "accept_local"
    | "accept_remote"
    | "renumber_local"
    | "retry_later"
    | "escalate"
    | "dismiss";
  /**
   * Why this choice was made: required for every action, at least `MIN_REASON_CHARS`
   * (src-tauri/src/settings/catalog.rs) characters once trimmed. Stored on the conflict and in the
   * audit event `sync.conflict_resolved`.
   */
  resolution_note: string;
  /**
   * The person confirms that they checked the lock on site (fitted, zero energy verified): required to
   * keep this device's version of a lock recorded as taken off elsewhere (`lock_removal`).
   */
  lock_checked_on_site?: boolean;
  /** The `lock_removal.other_reports` the person was shown, settled by the same check on site. */
  other_lock_reports?: number[];
}

export interface ReplaySyncFailuresInput {
  replay_key: string;
  mode: "single_item" | "checkpoint_rollback";
  reason: string;
  conflict_id?: number | null;
  outbox_id?: number | null;
  server_batch_id?: string | null;
  window_start?: string | null;
  window_end?: string | null;
  checkpoint_token?: string | null;
}

export interface SyncReplayRun {
  id: number;
  replay_key: string;
  mode: string;
  status: string;
  reason: string;
  requested_by_id: number;
  scope_json: string | null;
  pre_replay_checkpoint: string | null;
  post_replay_checkpoint: string | null;
  result_json: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface ReplaySyncFailuresResult {
  run: SyncReplayRun;
  requeued_outbox_count: number;
  transitioned_conflict_count: number;
  checkpoint_token_after: string | null;
  guard_applied: boolean;
}

/** Ed25519 over the canonical payload (src-tauri/src/entitlements/trusted_keys.rs). */
export const ENTITLEMENT_SIGNATURE_ALG = "ed25519:v2";

export interface EntitlementEnvelopeInput {
  envelope_id: string;
  previous_envelope_id?: string | null;
  lineage_version: number;
  issuer: string;
  key_id: string;
  signature_alg: string;
  tier: string;
  state: "active" | "grace" | "expired" | "suspended" | "revoked" | string;
  channel: string;
  machine_slots: number;
  feature_flags_json: string;
  capabilities_json: string;
  policy_json: string;
  issued_at: string;
  valid_from: string;
  valid_until: string;
  offline_grace_until: string;
  signature: string;
}

export interface EntitlementEnvelope {
  id: number;
  envelope_id: string;
  previous_envelope_id: string | null;
  lineage_version: number;
  issuer: string;
  key_id: string;
  signature_alg: string;
  tier: string;
  state: string;
  channel: string;
  machine_slots: number;
  feature_flags_json: string;
  capabilities_json: string;
  policy_json: string;
  issued_at: string;
  valid_from: string;
  valid_until: string;
  offline_grace_until: string;
  payload_hash: string;
  signature: string;
  verified_at: string | null;
  verification_result: string;
  created_at: string;
}

export interface EntitlementRefreshResult {
  envelope_id: string;
  verified: boolean;
  verification_result: string;
  effective_state: string;
  active_lineage_version: number;
}

export interface EntitlementSummary {
  envelope_id: string | null;
  state: string;
  effective_state: string;
  tier: string | null;
  channel: string | null;
  lineage_version: number | null;
  valid_until: string | null;
  offline_grace_until: string | null;
  last_verified_at: string | null;
  capability_map_json: string;
  feature_flag_map_json: string;
}

export interface EntitlementCapabilityCheck {
  capability: string;
  allowed: boolean;
  reason: string;
  effective_state: string;
  envelope_id: string | null;
}

export interface EntitlementDiagnostics {
  summary: EntitlementSummary;
  last_refresh_at: string | null;
  last_refresh_error: string | null;
  lineage: EntitlementEnvelope[];
  runbook_links: string[];
}

export interface SyncRepairPreviewInput {
  /** Only the checkpoint is realigned; bulk requeue / conflict retry are refused (AU-44). */
  mode: "checkpoint_realign";
  reason: string;
  outbox_ids?: number[] | null;
  conflict_ids?: number[] | null;
  server_batch_id?: string | null;
  checkpoint_token?: string | null;
}

export interface SyncRepairPreview {
  plan_id: string;
  mode: string;
  reason: string;
  affected_outbox_count: number;
  affected_conflict_count: number;
  projected_checkpoint_token: string | null;
  warnings: string[];
  requires_confirmation: boolean;
  risk_level: "low" | "medium" | "high" | string;
}

export interface ExecuteSyncRepairInput {
  plan_id: string;
  confirm_phrase: string;
}

export interface SyncRepairExecutionResult {
  plan_id: string;
  mode: string;
  status: string;
  requeued_outbox_count: number;
  transitioned_conflict_count: number;
  checkpoint_token_after: string | null;
  executed_at: string;
}

export interface SyncRepairActionRecord {
  id: number;
  plan_id: string;
  mode: string;
  status: string;
  reason: string;
  created_by_id: number;
  executed_by_id: number | null;
  scope_json: string | null;
  preview_json: string | null;
  result_json: string | null;
  created_at: string;
  executed_at: string | null;
}

export interface SyncHealthMetrics {
  generated_at: string;
  pending_outbox_count: number;
  rejected_outbox_count: number;
  unresolved_conflict_count: number;
  replay_runs_last_24h: number;
  repair_runs_last_24h: number;
  checkpoint_token: string | null;
}

export interface SyncHealthAlert {
  code: string;
  severity: string;
  message: string;
  runbook_url: string;
}

export interface SyncRecoveryProof {
  workflow: string;
  reference_id: string;
  failure_at: string;
  recovered_at: string;
  duration_seconds: number;
}

export interface SyncObservabilityReport {
  metrics: SyncHealthMetrics;
  alerts: SyncHealthAlert[];
  recovery_proofs: SyncRecoveryProof[];
  diagnostics_links: string[];
}

/** Gap 06 sprint 02 — data integrity findings (local + sync payload shape). */
export interface DataIntegrityFindingRow {
  id: number;
  entity_sync_id: string;
  row_version: number;
  severity: string;
  domain: string;
  record_class: string;
  record_id: number;
  finding_code: string;
  details_json: string;
  detected_at: string;
  cleared_at: string | null;
  status: string;
  waiver_reason: string | null;
  waiver_approver_id: number | null;
}

/** A person who may approve a waiver: holds `integrity.repair` plant-wide (permanent role) or is an administrator (AU-116). */
export interface IntegrityWaiverApproverOption {
  user_id: number;
  display_name: string;
}

export interface WaiveDataIntegrityFindingInput {
  finding_id: number;
  expected_row_version: number;
  reason: string;
  approver_id?: number | null;
}

export interface ApplyDataIntegrityRepairInput {
  finding_id: number;
  expected_row_version: number;
  repair_kind: string;
}

export interface AnalyticsContractVersionRow {
  id: number;
  entity_sync_id: string;
  row_version: number;
  contract_id: string;
  version_semver: string;
  content_sha256: string;
  activated_at: string;
}

export interface RegisterAnalyticsContractVersionInput {
  contract_id: string;
  version_semver: string;
  content_sha256: string;
}

// ── Work permits / LOTO (PRD §6.23, WP-04) ─────────────────────────────────
// Actors (applier, verifier, suspender, reinstater, printer) are always the
// session user on the backend; they are never sent from the UI.

export interface PermitTypeUpsertInput {
  id: number | null;
  code: string;
  name: string;
  /** Arabic name for the phone (optional; "" clears it). Update: omitted/null = unchanged. */
  name_ar?: string | null;
  description: string | null;
  requires_hse_approval: boolean;
  requires_operations_approval: boolean;
  requires_atmospheric_test: boolean;
  max_duration_hours: number | null;
  mandatory_ppe_ids_json: string | null;
  mandatory_control_rules_json: string | null;
  /** Permits of this type need a verified energy isolation before they start (LOTO). */
  requires_energy_isolation: boolean;
  /** Required when switching the rule off (administrator + step-up, audited). */
  disable_isolation_reason?: string | null;
  /** Three-person lock-removal chain: the isolation's verifier may not confirm the removal.
   * Update: omitted/null = unchanged. Create: omitted/null = off. */
  requires_three_person_removal?: boolean | null;
  /** At least 10 characters (trimmed), required whenever the setting changes (including a new
   * type created with it on); administrator (`adm.settings`) + step-up, audited. */
  three_person_change_reason?: string | null;
}

export interface WorkPermitCreateInput {
  permit_type_id: number;
  /** Omit when `linked_work_order_id` is set: the WO equipment is used. */
  asset_id: number | null;
  /** Omit to derive from the WO entity or the asset installation node. When given, it must be that
   * node or a level above it (`PERMIT_SITE_NOT_EQUIPMENT_SITE` otherwise); a WO or asset without a
   * usable node is refused. */
  entity_id: number | null;
  linked_work_order_id: number | null;
  /** RFC 3339, must be in the future. */
  expires_at: string | null;
}

/** Edit of a permit (`update_work_permit`); `null` keeps the current value. The equipment, the
 * linked work order or the site changes only in `draft` or `pending_review` (any of these changes in
 * `pending_review` sends the permit back to `draft`); the permit then moves to their
 * site, and an `entity_id` given must be that site or a level above it (never a sibling, a level
 * below or another site). Coded refusals (`errors:scope`): `PERMIT_EQUIPMENT_LOCKED` (approved or
 * later), `PERMIT_SITE_LOCKED` (site change, approved or later),
 * `PERMIT_EQUIPMENT_LOCK_FITTED` (a lock fitted, removal not verified),
 * `PERMIT_EQUIPMENT_ISOLATIONS_PLANNED` (isolation points planned), `PERMIT_SITE_NOT_EQUIPMENT_SITE`,
 * `PERMIT_WO_EQUIPMENT_MISMATCH` (the work order is on other equipment). Expiry edits are allowed
 * from `draft` to `issued`. */
export interface WorkPermitUpdateInput {
  id: number;
  linked_work_order_id: number | null;
  asset_id: number | null;
  entity_id: number | null;
  expires_at: string | null;
  expected_row_version: number;
}

export type WorkPermitStatus =
  | "draft"
  | "pending_review"
  | "approved"
  | "issued"
  | "active"
  | "suspended"
  | "revalidation_required"
  | "closed"
  | "handed_back"
  | "cancelled"
  | "expired";

export interface WorkPermitStatusInput {
  id: number;
  status: WorkPermitStatus;
  expected_row_version: number;
  /** Required (not blank) when cancelling the permit; ignored otherwise. */
  reason?: string | null;
}

export interface PermitSuspendInput {
  permit_id: number;
  expected_row_version: number;
  reason: string;
  reactivation_conditions: string | null;
}

export interface PermitHandoverLogInput {
  permit_id: number;
  /** Codes of `PERMIT.HANDOVER_ROLES` (Données de référence). */
  handed_from_role: string;
  handed_to_role: string;
  /** At least 10 characters. */
  confirmation_note: string;
  /** The receiving person (a user account, never the signer), optional. The signer is the session
   * user, set by the server. */
  received_by_id?: number | null;
}

/** Someone who may receive a permit hand-over (`list_permit_handover_receivers`): name only. */
export interface PermitHandoverReceiver {
  id: number;
  display_name: string;
}

/** One page of hand-over receivers with the total that match. Receivers hold the permit close
 * right at the permit's site (plant-wide holders included). */
export interface PermitHandoverReceiverPage {
  items: PermitHandoverReceiver[];
  total: number;
  /** `PERMIT_HANDOVER_NO_RECEIVER_AT_SITE` when nobody but the signer holds the permit close right
   * at the permit's site (whatever the search; `errors:scope`), else null. */
  empty_reason: string | null;
}

/** One permit hand-over role of the plant (`list_permit_handover_roles`). */
export interface PermitHandoverRoleOption {
  code: string;
  label: string;
  /** Adopted from a stored free text: to review in Données de référence. */
  review_required: boolean;
}

export interface PermitIsolationUpsertInput {
  id: number | null;
  permit_id: number;
  isolation_point: string;
  /** Active `PERMIT.ENERGY_TYPES` value. */
  energy_type_id: number;
  /** Active `PERMIT.ISOLATION_METHODS` value (the plant's list). */
  isolation_method_id: number;
  lock_number: string | null;
}

export interface PermitIsolationActionInput {
  isolation_id: number;
  expected_row_version: number;
  /** Only used by apply: lock number fitted at application time. */
  lock_number: string | null;
  /** Only used by verify (required there): the zero-energy test was done (start attempt,
   * absence-of-voltage measurement). */
  zero_energy_confirmed?: boolean | null;
  /** Only used by verify (required there): what was measured or seen, at most 500 characters. */
  zero_energy_note?: string | null;
}

/** One attempt to reach an absent worker before a forced lock removal. */
export interface PermitContactAttempt {
  /** RFC 3339. */
  at: string;
  /** A code of `PERMIT.CONTACT_METHODS` (Données de référence). */
  method: string;
  /** What came of it (no answer, voicemail…). */
  result: string;
}

/** `force_permit_isolation_removal`: the applier is absent; the session user (ptw.close at the
 * permit's site, after a step-up) authorises `removed_by_id` to take the lock off. */
export interface PermitForcedRemovalInput {
  isolation_id: number;
  expected_row_version: number;
  /** The person who physically takes the lock off: not the applier, not the authoriser. */
  removed_by_id: number;
  /** At least 20 characters once trimmed. */
  reason: string;
  /** "Le travailleur n'est pas sur le site": must be true. */
  worker_absent_attested: boolean;
  /** At least one. */
  contact_attempts: PermitContactAttempt[];
}

/** `record_permit_worker_informed`: a ptw.close holder at the site records that the worker of a
 * forced removal was told (worker without an account, or told in person). */
export interface PermitWorkerInformedInput {
  isolation_id: number;
  expected_row_version: number;
  /** A code of `PERMIT.CONTACT_METHODS`. */
  method: string;
  /** RFC 3339; when null, now, never before the removal. Not before the removal, not in the future. */
  informed_at: string | null;
}

/** `cancel_permit_isolation`: cancels a planned line never applied (draft or waiting for review);
 * the session user is recorded, the line is kept as "cancelled". */
export interface PermitIsolationCancelInput {
  isolation_id: number;
  expected_row_version: number;
}

/** Counts of a permit list the user's sites leave out (`list_work_permits`,
 * `list_open_permits_report`), whatever the filters; both 0 plant-wide. */
export interface WorkPermitHiddenCounts {
  /** Permits outside the user's sites (site-scoped roles). */
  hidden_outside_scope: number;
  /** Permits without an org node (plant-wide users only). */
  hidden_without_site: number;
}

export interface WorkPermitListFilter {
  status?: string;
  permit_type_id?: number;
  asset_id?: number;
  linked_work_order_id?: number;
  /** Code, type, equipment or work order text (searched on the server). */
  search?: string;
  limit?: number;
}

// ─── Organization — designer actions (append-only) ────────────────────────────

/** Preview action names: what `preview_org_change` accepts and returns in `OrgImpactPreview.action`. */
export type OrgPreviewActionName = OrgImpactPreview["action"];

/**
 * `assign_org_node_responsibility` payload with handover: when `replace_active` is true the
 * current active assignment of the same type on the node is ended in the same transaction.
 */
export interface AssignOrReplaceResponsibilityPayload extends AssignResponsibilityPayload {
  replace_active: boolean;
}

// ── Asset registry upgrade (paging, commercial data, maintenance profile, spares, criticality) ──

export interface AssetSearchPage {
  items: AssetSearchResult[];
  total: number;
}

/** Commercial and warranty data; every field is replaced as given (null clears it). */
export interface AssetCommercialInput {
  purchase_date: string | null;
  warranty_expiry_date: string | null;
  replacement_value: number | null;
  cost_center_code: string | null;
  notes: string | null;
}

export interface AssetCostBreakdown {
  labor: number;
  parts: number;
  services: number;
  total: number;
}

export interface AssetYearCost {
  year: number;
  total: number;
  work_order_count: number;
}

export interface AssetPmPlanLink {
  id: number;
  code: string;
  title: string;
  lifecycle_status: string;
  next_due_at: string | null;
}

export interface AssetMaintenanceProfile {
  asset_id: number;
  include_descendants: boolean;
  asset_count: number;
  work_order_count: number;
  open_work_order_count: number;
  /** Which "open OT" rule `open_work_order_count` counts (`WoOpenRule`). */
  open_work_order_rule: string;
  failure_work_order_count: number;
  planned_work_order_count: number;
  downtime_hours: number;
  last_failure_at: string | null;
  cost_lifetime: AssetCostBreakdown;
  /** Date of the earliest work counted in `cost_lifetime`; null when there is none. */
  cost_since: string | null;
  cost_recent: AssetCostBreakdown;
  recent_window_months: number;
  cost_by_year: AssetYearCost[];
  replacement_value: number | null;
  cost_to_replacement_ratio: number | null;
  pm_plans: AssetPmPlanLink[];
}

export interface AssetSparePart {
  id: number;
  asset_id: number;
  article_id: number;
  article_code: string;
  article_name: string;
  unit_label: string | null;
  article_is_active: boolean;
  quantity: number;
  position_label: string | null;
  is_critical_spare: boolean;
  notes: string | null;
  on_hand_qty: number;
  available_qty: number;
  min_stock: number;
  row_version: number;
}

export interface SparePartInput {
  quantity: number;
  position_label: string | null;
  is_critical_spare: boolean;
  notes: string | null;
}

export interface ArticleAssetUsage {
  asset_id: number;
  asset_code: string;
  asset_name: string;
  quantity: number;
  is_critical_spare: boolean;
}

export interface CriticalityMethod {
  code: string;
  score_min: number;
  score_max: number;
  class_a_min_risk: number;
  class_b_min_risk: number;
  class_c_min_risk: number;
  hse_override_score: number;
  safety_critical_min_score: number;
}

export interface CriticalityScores {
  safety: number;
  environment: number;
  production: number;
  quality: number;
  cost: number;
  likelihood: number;
}

export interface CriticalityResult {
  method_code: string;
  consequence: number;
  risk_score: number;
  resulting_class: "A" | "B" | "C" | "D";
  hse_override: boolean;
}

export interface CriticalityAssessment {
  id: number;
  asset_id: number;
  method_code: string;
  safety_score: number;
  environment_score: number;
  production_score: number;
  quality_score: number;
  cost_score: number;
  likelihood_score: number;
  risk_score: number;
  resulting_class: string;
  previous_class: string | null;
  rationale: string | null;
  assessed_by_name: string | null;
  assessed_at: string;
}

export interface AssessCriticalityResult {
  assessment: CriticalityAssessment;
  asset: Asset;
}

// ── Planning: weekly schedule (step D) ───────────────────────────────────────────────────

/** Why new work enters a frozen week (a code of PLANNING.BREAK_IN_REASONS) and its evidence. */
export interface CommitBreakIn {
  reason: string;
  approved_by_user_id?: number | null;
  /** The approver's password, typed by them to sign (never stored). */
  approver_password?: string | null;
  dangerous_override_reason?: string | null;
}

/** Releases a slot (back to the backlog) or cancels a job, with its reason. */
export interface EndCommitmentInput {
  commitment_id: number;
  expected_row_version: number;
  reason: string;
}

export interface SiteWeek {
  entity_id: number;
  week_start: string;
  week_end: string;
  working_days: string[];
  last_working_day: string | null;
}

export interface WeeklySchedule {
  id: number;
  entity_id: number;
  week_start: string;
  week_end: string;
  /** draft | approved | frozen | published */
  status: string;
  approved_by_id: number | null;
  approved_at: string | null;
  frozen_at: string | null;
  /** null with frozen_at set: frozen automatically */
  frozen_by_id: number | null;
  frozen_without_approval: number;
  baseline_no: number;
  published_by_id: number | null;
  published_at: string | null;
  unfreeze_requested_by_id: number | null;
  unfreeze_requested_at: string | null;
  unfreeze_reason: string | null;
  row_version: number;
  created_at: string;
  updated_at: string;
}

export interface WeeklyScheduleEvent {
  id: number;
  action: string;
  actor_id: number | null;
  actor_name: string | null;
  approver_id: number | null;
  approver_name: string | null;
  reason: string | null;
  baseline_no: number | null;
  created_at: string;
}

export interface WeeklyCrew {
  team_id: number;
  team_code: string;
  team_name: string;
}

export interface WeeklyScheduleView {
  week: SiteWeek;
  site_name: string;
  schedule: WeeklySchedule | null;
  /** Frozen without approval and not approved after the fact yet. */
  awaiting_approval: boolean;
  freeze_due_at: string;
  crews: WeeklyCrew[];
  commitments: ScheduleCommitment[];
  events: WeeklyScheduleEvent[];
}

export interface WeeklyScheduleRef {
  site_id: number;
  day: string;
  expected_row_version?: number | null;
}

export interface UnfreezeRequestInput extends WeeklyScheduleRef {
  reason: string;
}

/** Planning KPIs against the frozen weekly baseline (planning step E). */
export interface PlanningKpiFilter {
  site_id?: number | null;
  /** Weeks whose first day is in `[from_day, to_day]` (`YYYY-MM-DD`). */
  from_day: string;
  to_day: string;
  /** Leave out the weeks frozen without approval and not approved since. */
  exclude_unapproved?: boolean;
}

export interface WeekKpi {
  weekly_schedule_id: number;
  site_id: number;
  site_name: string;
  week_start: string;
  week_end: string;
  status: string;
  awaiting_approval: boolean;
  /** Unfrozen for editing since its last freeze: measured on that last baseline. */
  reopened: boolean;
  baseline_no: number;
  baseline_jobs: number;
  baseline_hours: number;
  /** Baseline jobs later released or cancelled (counted as not done). */
  baseline_released_jobs: number;
  /** null while the week is not over. */
  done_hours: number | null;
  compliance_pct: number | null;
  break_in_jobs: number;
  break_in_hours: number;
  break_in_pct: number | null;
  displaced_jobs: number;
  available_hours: number;
  overtime_hours: number;
  loading_pct: number | null;
}

export interface PlanningKpiTotals {
  weeks: number;
  weeks_judged: number;
  weeks_awaiting_approval: number;
  weeks_reopened: number;
  weeks_not_frozen: number;
  baseline_hours: number;
  baseline_released_jobs: number;
  judged_baseline_hours: number;
  done_hours: number;
  compliance_pct: number | null;
  break_in_hours: number;
  break_in_pct: number | null;
  displaced_jobs: number;
  available_hours: number;
  overtime_hours: number;
  loading_pct: number | null;
}

export interface PlanningKpis {
  weeks: WeekKpi[];
  totals: PlanningKpiTotals;
}

export interface UnfreezeDecisionInput extends WeeklyScheduleRef {
  approve: boolean;
  comment?: string | null;
}

// ── Records without a site (CMMS Advisor decision Q1, step 6) ─────────────────

/** Kinds of record an organisation administrator can give a site to (`org::site_assignment`). */
export type NoSiteKind = "work_order" | "request" | "planning_window";

/** How many records have no site, per kind (`count_records_without_site`). */
export interface NoSiteCounts {
  work_orders: number;
  requests: number;
  /** Windows without a site flagged "Site to re-enter" (they lost their site). */
  planning_windows_to_review: number;
  /** Windows without a site not flagged: plant-wide windows, valid as they are. */
  planning_windows_plant_wide: number;
}

/** A record without a site, as the "Records without a site" screen lists it. */
export interface NoSiteRecord {
  kind: NoSiteKind;
  id: number;
  code: string | null;
  /** Work-order or request title; the window type for a window. */
  title: string | null;
  status_code: string | null;
  created_at: string | null;
  window_start: string | null;
  window_end: string | null;
  equipment_id: number | null;
  equipment_code: string | null;
  equipment_name: string | null;
  /** The equipment's current location: a suggestion the administrator confirms. */
  suggested_node_id: number | null;
  suggested_node_name: string | null;
  to_review: boolean;
}

export interface RecordsWithoutSite {
  kind: NoSiteKind;
  counts: NoSiteCounts;
  records: NoSiteRecord[];
  /** At most this many records are listed (`counts` gives the full number). */
  listed_limit: number;
  /** At most this many records are given a site in one batch. */
  max_batch: number;
  /** The reason has at least this many characters. */
  reason_min_chars: number;
  /** The reason has at most this many characters. */
  reason_max_chars: number;
  nodes: AssignableScopeNode[];
}

export interface AssignSiteInput {
  kind: NoSiteKind;
  record_ids: number[];
  org_node_id: number;
  reason: string;
}

export interface AssignSiteResult {
  kind: NoSiteKind;
  org_node_id: number;
  assigned: number[];
  counts: NoSiteCounts;
}
