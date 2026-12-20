// DESIGN PREVIEW ONLY (never built into the app): stand-in answers for the activity feed, the audit
// log and the archive screens (Settings > Activity, /archive), so the real panels render in a browser.

import type { Answers } from "@/mobile/preview/fake-engine";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function at(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

// ── Activity feed ────────────────────────────────────────────────────────────

const ACTIVITY_EVENTS = [
  ["wo", "wo.started", "operational", "info", "obrahimi", 12 * MINUTE, { wo_code: "OT-2026-0412" }],
  ["wo", "wo.closed", "operational", "info", "ksaidi", 47 * MINUTE, { wo_code: "OT-2026-0398" }],
  [
    "permit",
    "permit.approved",
    "operational",
    "info",
    "mbenali",
    2 * HOUR,
    { permit_code: "PT-0087" },
  ],
  ["rbac", "permission.denied", "security", "warning", null, 3 * HOUR, { detail: "Accès refusé" }],
  [
    "inventory",
    "inventory.negative_stock.adjusted",
    "operational",
    "warning",
    "ksaidi",
    5 * HOUR,
    {},
  ],
  ["sync", "sync.conflict_resolved", "system", "info", null, 9 * HOUR, {}],
  [
    "pm",
    "pm.occurrence.missed",
    "operational",
    "error",
    null,
    26 * HOUR,
    { plan_code: "PM-PMP-01" },
  ],
  ["wo", "wo.assigned", "operational", "info", "mbenali", 28 * HOUR, { wo_code: "OT-2026-0405" }],
  ["iot", "iot.threshold_exceeded", "system", "critical", null, 30 * HOUR, {}],
  ["archive", "archive.purged", "system", "warning", "obrahimi", 50 * HOUR, {}],
] as const;

function activityEvents() {
  return ACTIVITY_EVENTS.map(
    ([source_module, event_code, event_class, severity, actor, ago, summary], i) => ({
      id: 900 + i,
      event_class,
      event_code,
      source_module,
      source_record_type: null,
      source_record_id: null,
      entity_scope_id: null,
      actor_id: actor ? 7 : null,
      actor_username: actor,
      happened_at: at(-ago),
      severity,
      summary_json: summary,
      correlation_id: null,
      visibility_scope: "all",
      from_other_device: false,
    }),
  );
}

// ── Audit log ────────────────────────────────────────────────────────────────

const AUDIT_EVENTS = [
  ["login.success", "user_account", "obrahimi", "password", "success", 8 * MINUTE, "standard"],
  ["wo.closed", "work_order", "ksaidi", "session", "success", 41 * MINUTE, "operations"],
  ["permission.granted", "user_account", "obrahimi", "step_up", "success", 3 * HOUR, "compliance"],
  ["step_up.failure", "user_account", "mbenali", "password", "blocked", 6 * HOUR, "compliance"],
  ["permit.approved", "work_permit", "mbenali", "session", "success", 27 * HOUR, "operations"],
  ["export.audit_log", "audit_events", "obrahimi", "step_up", "applied", 49 * HOUR, "compliance"],
] as const;

const AUDIT_TARGETS: Record<string, string> = {
  wo: "OT-2026-0398 — Remplacement garniture pompe P-101",
  user: "ksaidi",
  permit: "PT-0087 — Travaux à chaud, atelier B",
};

function auditEvents() {
  return AUDIT_EVENTS.map(
    ([action_code, target_type, actor, auth_context, result, ago, retention_class], i) => ({
      id: 700 + i,
      action_code,
      target_type,
      target_id: String(100 + i),
      actor_id: 7,
      actor_username: actor,
      actor_display_name:
        actor === "obrahimi" ? "Brahimi O." : actor === "ksaidi" ? "Saidi K." : "Benali M.",
      target_label: AUDIT_TARGETS[action_code.split(".")[0] ?? ""] ?? null,
      auth_context,
      result,
      happened_at: at(-ago),
      retention_class,
      from_other_device: false,
    }),
  );
}

// ── Archive ──────────────────────────────────────────────────────────────────

const ARCHIVE_ITEMS = [
  [
    "wo",
    "OT-2026-0188",
    "operational_history",
    "restorable",
    false,
    40 * DAY,
    "OT-2026-0188 — Fuite huile réducteur",
  ],
  [
    "wo",
    "OT-2026-0201",
    "operational_history",
    "restorable",
    true,
    52 * DAY,
    "OT-2026-0201 — Alignement pompe P-204",
  ],
  [
    "di",
    "DI-0042",
    "operational_history",
    "restorable",
    false,
    61 * DAY,
    "DI-0042 — Bruit anormal ventilateur",
  ],
  ["di", "DI-0051", "soft_delete", "restorable", false, 90 * DAY, "DI-0051 — Doublon demande"],
  [
    "rbac",
    "ROLE-TECH-2",
    "audit_retention",
    "not_allowed",
    false,
    120 * DAY,
    "Technicien niveau 2",
  ],
  [
    "wo",
    "OT-2025-0933",
    "operational_history",
    "restorable",
    false,
    380 * DAY,
    "OT-2025-0933 — Inspection annuelle compresseur",
  ],
  ["notifications", "NT-118", "other", "restorable", false, 150 * DAY, "Alerte stock critique"],
] as const;

function archiveItems() {
  return ARCHIVE_ITEMS.map(
    ([source_module, ref, archive_class, restore_policy, legal_hold, ago], i) => ({
      id: 300 + i,
      source_module,
      source_record_id: ref,
      archive_class,
      source_state: null,
      archive_reason_code: "closed",
      archived_at: at(-ago),
      archived_by_id: 7,
      retention_policy_id: 1,
      restore_policy,
      restore_until_at: null,
      legal_hold,
      checksum_sha256: "ab12",
      search_text: ref,
    }),
  );
}

const RETENTION = [
  [1, "wo", "operational_history", 10, "manual_approval", true, false],
  [2, "di", "operational_history", 5, "manual_approval", true, false],
  [3, "di", "soft_delete", 2, "scheduled", true, true],
  [4, "rbac", "audit_retention", 10, "never", false, false],
  [5, "notifications", "other", 1, "scheduled", true, true],
] as const;

export const ACTIVITY_ANSWERS: Answers = {
  list_activity_events: (args) => {
    const filter = (args?.["filter"] ?? {}) as { offset?: number };
    return (filter.offset ?? 0) > 0 ? [] : activityEvents();
  },
  list_saved_activity_filters: () => [
    {
      id: 11,
      user_id: 7,
      view_name: "Critiques par module",
      filter_json: { severity: "critical" },
      is_default: false,
    },
  ],
  get_event_chain: () => ({ events: [] }),
  list_audit_events: (args) => {
    const filter = (args?.["filter"] ?? {}) as { offset?: number };
    return (filter.offset ?? 0) > 0 ? [] : auditEvents();
  },
  list_audit_filter_options: () => ({
    actions: ["login.success", "wo.closed", "permission.granted", "permit.approved"],
    actors: [
      { id: 7, label: "Brahimi O." },
      { id: 8, label: "Saidi K." },
    ],
  }),
  get_audit_event: (args) => {
    const id = typeof args?.["eventId"] === "number" ? args["eventId"] : 700;
    const row =
      auditEvents().find((e) => e.id === id) ??
      (auditEvents()[0] as ReturnType<typeof auditEvents>[number]);
    return {
      id: row.id,
      action_code: row.action_code,
      target_type: row.target_type,
      target_id: row.target_id,
      actor_id: row.actor_id,
      actor_username: row.actor_username,
      auth_context: row.auth_context,
      result: row.result,
      before_hash: "9f2c41ab77d0",
      after_hash: "c03e18d25b9a",
      happened_at: row.happened_at,
      retention_class: row.retention_class,
      details_json: { reason: "Fin des travaux" },
      from_other_device: false,
    };
  },
  list_archive_items: () => archiveItems(),
  get_archive_item: (args) => {
    const id = typeof args?.["archiveItemId"] === "number" ? args["archiveItemId"] : 300;
    const item =
      archiveItems().find((i) => i.id === id) ??
      (archiveItems()[0] as ReturnType<typeof archiveItems>[number]);
    return {
      item,
      payload: {
        id: 1,
        archive_item_id: item.id,
        payload_json: { code: item.source_record_id, title: "Fuite huile réducteur" },
        workflow_history_json: null,
        attachment_manifest_json: null,
        config_version_refs_json: null,
        payload_size_bytes: 2048,
      },
      actions: [
        {
          id: 1,
          archive_item_id: item.id,
          action: "archive",
          action_by_id: 7,
          action_at: item.archived_at,
          reason_note: null,
          result_status: "success",
        },
      ],
      retention_policy: {
        id: 1,
        module_code: item.source_module,
        archive_class: item.archive_class,
        retention_years: 10,
        purge_mode: "manual_approval",
        allow_restore: true,
        allow_purge: true,
        requires_legal_hold_check: true,
      },
      checksum_valid: true,
    };
  },
  list_retention_policies: () =>
    RETENTION.map(
      ([
        id,
        module_code,
        archive_class,
        retention_years,
        purge_mode,
        allow_restore,
        allow_purge,
      ]) => ({
        id,
        module_code,
        archive_class,
        retention_years,
        purge_mode,
        allow_restore,
        allow_purge,
        requires_legal_hold_check: true,
      }),
    ),
};
