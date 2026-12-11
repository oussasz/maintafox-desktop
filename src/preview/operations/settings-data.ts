// DESIGN PREVIEW ONLY (never built into the app): stand-in answers for the Settings tabs that
// need more than the settings catalogue (session history, policies, backups, sync, licence,
// diagnostics, notification preferences), so each tab renders with data in the browser preview.
import type { Answers } from "@/mobile/preview/fake-engine";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function at(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

const POLICIES: Record<string, Record<string, unknown>> = {
  session: {
    idle_timeout_minutes: 30,
    absolute_session_minutes: 600,
    step_up_window_minutes: 10,
  },
  backup: { schedule_cron: "0 2 * * *" },
};

const CATEGORIES: { code: string; module: string; configurable: boolean }[] = [
  { code: "wo_assigned", module: "ot", configurable: true },
  { code: "wo_overdue", module: "ot", configurable: true },
  { code: "wo_safety_hold", module: "ot", configurable: false },
  { code: "di_submitted", module: "di", configurable: true },
  { code: "di_approved", module: "di", configurable: true },
  { code: "pm_due", module: "pm", configurable: true },
  { code: "stock_critical", module: "inv", configurable: true },
  { code: "sync_conflict", module: "sync", configurable: true },
  { code: "daily_digest", module: "system", configurable: true },
];

const RUNS = [
  { trigger: "scheduled", status: "success", size: 482_000_000, ageMs: -9 * HOUR },
  { trigger: "manual", status: "success", size: 481_200_000, ageMs: -1 * DAY - 3 * HOUR },
  { trigger: "scheduled", status: "success", size: 479_800_000, ageMs: -2 * DAY - 9 * HOUR },
  { trigger: "scheduled", status: "failed", size: null, ageMs: -3 * DAY - 9 * HOUR },
  { trigger: "pre_restore", status: "success", size: 470_100_000, ageMs: -12 * DAY },
];

export const SETTINGS_TAB_ANSWERS: Answers = {
  get_session_history: () => [
    {
      id: 1,
      device_label: "PC atelier - Usine Nord",
      started_at: at(-2 * HOUR),
      ended_at: at(-10 * MINUTE),
      duration_seconds: 6600,
      status: "active",
    },
    {
      id: 2,
      device_label: "PC bureau méthodes",
      started_at: at(-1 * DAY - 4 * HOUR),
      ended_at: at(-1 * DAY - 40 * MINUTE),
      duration_seconds: 11_000,
      status: "expired",
    },
    {
      id: 3,
      device_label: null,
      started_at: at(-3 * DAY),
      ended_at: at(-3 * DAY + 20 * MINUTE),
      duration_seconds: 1200,
      status: "revoked",
    },
  ],
  list_trusted_devices: () => [],
  get_personnel_workload_summary: () => ({
    open_work_orders: 4,
    open_work_orders_rule: "assigned_not_closed",
    in_progress_work_orders: 2,
    in_progress_work_orders_rule: "assigned_not_closed",
    pending_interventions: 1,
    interventions_last_30d: 9,
  }),
  get_notification_channel_status: () => ({
    email: { available: false, reason: "server_endpoint_not_enabled" },
  }),
  get_notification_preferences: () =>
    CATEGORIES.map((c, i) => ({
      category_code: c.code,
      module_code: c.module,
      label: c.code,
      is_user_configurable: c.configurable,
      in_app_enabled: i % 4 !== 3,
      os_enabled: i % 3 === 0,
      email_enabled: false,
      sms_enabled: false,
      digest_mode: c.code === "daily_digest" ? "instant" : i % 2 === 0 ? "instant" : "daily_digest",
      muted_until: null,
    })),
  get_policy_snapshot: (args) => {
    const domain = String(args?.["domain"] ?? "session");
    return {
      id: domain === "backup" ? 12 : 11,
      policy_domain: domain,
      version_no: 3,
      snapshot_json: JSON.stringify(POLICIES[domain] ?? {}),
      is_active: true,
      activated_at: at(-20 * DAY),
      activated_by_id: 7,
    };
  },
  list_policy_snapshots: (args) => {
    const domain = String(args?.["domain"] ?? "session");
    return [
      {
        id: domain === "backup" ? 12 : 11,
        policy_domain: domain,
        version_no: 3,
        snapshot_json: JSON.stringify(POLICIES[domain] ?? {}),
        is_active: true,
        activated_at: at(-20 * DAY),
        activated_by_id: 7,
      },
      {
        id: 1,
        policy_domain: domain,
        version_no: 2,
        snapshot_json: JSON.stringify(POLICIES[domain] ?? {}),
        is_active: false,
        activated_at: at(-90 * DAY),
        activated_by_id: 7,
      },
    ];
  },
  list_backup_runs: () =>
    RUNS.map((r, i) => ({
      id: i + 1,
      trigger: r.trigger,
      status: r.status,
      output_path: `/var/maintafox/backups/maintafox-${i + 1}.mfbak`,
      file_size_bytes: r.size,
      sha256_checksum: null,
      encryption_mode: "sqlcipher",
      db_schema_version: 120,
      started_at: at(r.ageMs),
      completed_at: at(r.ageMs + 4 * MINUTE),
      error_message: r.status === "failed" ? "Disque externe injoignable" : null,
      initiated_by_id: 7,
    })),
  get_backup_overview: () => ({
    external_dir: "/mnt/sauvegardes-usine",
    external_reachable: true,
    app_backup_dir: "/var/maintafox/backups",
    last_success_at: at(-9 * HOUR),
    last_outside_at: at(-9 * HOUR),
    last_outside_path: "/mnt/sauvegardes-usine/maintafox-1.mfbak",
    outside_copy_missing_or_old: false,
    outside_copy_max_age_days: 7,
  }),
  get_sync_state_summary: () => ({
    protocol_version: "1.0.0",
    checkpoint: null,
    pending_outbox_count: 3,
    rejected_outbox_count: 0,
    inbox_error_count: 0,
    in_flight_outbox_count: 0,
    dead_letter_outbox_count: 0,
    deferred_inbox_count: 0,
    inbox_conflict_count: 0,
    unresolved_conflict_count: 0,
  }),
  list_sync_conflicts: () => [],
  list_connection_profiles: () => [
    {
      id: 1,
      integration_type: "erp",
      profile_name: "ERP production",
      status: "active",
      last_tested_at: at(-2 * DAY),
      last_test_result: "ok",
      created_at: at(-90 * DAY),
    },
    {
      id: 2,
      integration_type: "iot",
      profile_name: "Passerelle capteurs atelier",
      status: "inactive",
      last_tested_at: null,
      last_test_result: null,
      created_at: at(-40 * DAY),
    },
  ],
  get_license_enforcement_status: () => ({
    entitlement_state: "active",
    activation_state: "active",
    machine_activation_state: "active",
    trust_state: "trusted",
    license_edition: "professional",
    entitlement_tier: "pro",
    envelope_id: "env-demo",
    envelope_issuer: "maintafox",
    envelope_key_id: "key-2026",
    verification_result: "verified",
    policy_sync_pending: false,
    pending_local_writes: 0,
    last_admin_action: null,
    last_admin_action_at: null,
    actionable_message: "",
    recovery_paths: [],
    recent_traces: [],
  }),
  run_integrity_check: () => ({
    is_healthy: false,
    is_recoverable: true,
    issues: [
      {
        code: "SEED_NOT_APPLIED",
        description: "Seed version 3 not applied",
        is_auto_repairable: true,
        subject: "reference_seed",
      },
    ],
    seed_schema_version: 3,
    domain_count: 42,
    value_count: 618,
  }),
};
