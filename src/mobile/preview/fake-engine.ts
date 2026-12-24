// DESIGN PREVIEW ONLY: a stand-in for the Tauri IPC bridge answering the field app's engine
// commands with sample data, so the REAL screens (not copies) render in a plain browser. Each
// scenario changes a few answers. Never imported by the field app.

import {
  SAMPLE_ARTICLES,
  SAMPLE_ASSETS,
  SAMPLE_CATALOG,
  SAMPLE_HISTORY,
  sampleAsset,
  SAMPLE_DELAYS,
  SAMPLE_LABOR,
  SAMPLE_LATE_IDS,
  SAMPLE_PARTS,
  SAMPLE_REFERENCE,
  SAMPLE_SYNC,
  SAMPLE_TASKS,
  SAMPLE_TECHNICIAN,
  SAMPLE_URGENCY,
  SAMPLE_WORK_ORDERS,
  sampleBalances,
} from "./sample-data";

export type Answer = (args: Record<string, unknown> | undefined) => unknown;
export type Answers = Record<string, Answer>;

/** A promise that never settles: the screen stays on its "in progress" state. */
const pending: Answer = () => new Promise(() => undefined);

const TENANT = "tnt-demo";
const DOMAIN_IDS = Object.keys(SAMPLE_REFERENCE);

function session(authenticated: boolean) {
  return {
    is_authenticated: authenticated,
    is_locked: false,
    user_id: authenticated ? SAMPLE_TECHNICIAN.id : null,
    username: authenticated ? SAMPLE_TECHNICIAN.username : null,
    display_name: authenticated ? SAMPLE_TECHNICIAN.display_name : null,
    is_admin: false,
    force_password_change: false,
    expires_at: null,
    last_activity_at: null,
  };
}

/** Someone signed in with a temporary password; `reach` is what the connection check answers. */
function mustSetPassword(reach: Answer): Answers {
  let changed = false;
  const info = () => ({ ...session(true), force_password_change: !changed });
  return {
    get_session_info: info,
    get_password_requirements: () => ({
      min_length: 10,
      require_uppercase: true,
      require_lowercase: true,
      require_digit: true,
      require_special: false,
    }),
    check_password_change_connection: reach,
    force_change_password: () => {
      changed = true;
      return { session_info: info() };
    },
    get_own_key_state: () => "waiting",
  };
}

function onboarding(complete: boolean) {
  return {
    complete,
    status: complete ? "active" : "uninitialized",
    pending_online_validation: false,
    tenant_id: complete ? TENANT : null,
  };
}

/** The engine's removal status (`get_phone_removal_status`). */
function removal(
  phase: "none" | "uploading" | "waiting_to_upload" | "blocked" | "erasing" | "done",
  kind: "removed" | "unbound" | "revoked_unconfirmed" | "revoked" | null = null,
  extra: Record<string, unknown> = {},
) {
  return {
    phase,
    kind,
    uploaded_count: 0,
    uploaded_by_kind: {},
    dropped_count: 0,
    dropped_by_kind: {},
    last_error: null,
    wipe_confirmed: null,
    ...extra,
  };
}

type SampleWorkOrder = (typeof SAMPLE_WORK_ORDERS)[number];

/** `list_wo` (with the engine's late filter) and `get_wo` over these work orders. */
function workOrderAnswers(items: SampleWorkOrder[], lateIds: number[]): Answers {
  return {
    list_wo: (args) => {
      const filter = args?.["filter"] as
        | { overdue_only?: boolean; equipment_id?: number }
        | undefined;
      const asset = SAMPLE_ASSETS.find((a) => a.id === filter?.equipment_id);
      const onAsset = asset ? items.filter((w) => w.asset_code === asset.asset_code) : items;
      const shown = filter?.overdue_only ? onAsset.filter((w) => lateIds.includes(w.id)) : onAsset;
      return {
        items: shown,
        total: shown.length,
        hidden_outside_scope: 0,
        hidden_without_site: 0,
      };
    },
    get_wo: (args) => ({
      wo: items.find((w) => w.id === args?.["id"]),
      transitions: [],
      failure_detail: null,
    }),
  };
}

/** The first work order under way, with the technician's timer running. */
const RUNNING: Answers = {
  ...workOrderAnswers(
    SAMPLE_WORK_ORDERS.map((w) =>
      w.id === 1
        ? { ...w, status_code: "in_progress", status_label: "En cours", status_color: "#12b76a" }
        : w,
    ),
    SAMPLE_LATE_IDS,
  ),
  list_labor: () => SAMPLE_LABOR,
  // A corrective work order: the failure coding is asked too.
  evaluate_wo_completion_gates: () =>
    ["OPEN_LABOR", "TASKS", "PARTS", "SYMPTOM", "FAILURE_MODE", "ROOT_CAUSE"].map((code) => ({
      code,
      passed: false,
      required: true,
      detail: null,
      undetermined_cause: code === "ROOT_CAUSE" ? { allowed: true, notes_min: 10 } : null,
    })),
};

/** The answers of a phone already activated, joined and signed in. */
export function signedInAnswers(): Answers {
  return {
    list_wo_attachments: () => [],
    upload_wo_attachment: () => null,
    upload_di_attachment: () => null,
    get_mobile_device_security: () => ({
      platform: "android",
      screen_lock_required: true,
      screen_lock_present: true,
    }),
    get_last_startup_event: () => ({ stage: "ready" }),
    get_own_key_state: () => "accepted",
    health_check: () => ({ status: "ok", version: "0.9.2", db_connected: true, locale: "fr" }),
    get_app_info: () => ({
      version: "0.9.2",
      build_mode: "release",
      os: "android",
      arch: "aarch64",
      app_name: "Maintafox",
      default_locale: "fr",
    }),
    get_product_license_onboarding_state: () => onboarding(true),
    get_activation_bootstrap_state: () => ({
      tenant_id: TENANT,
      company_display_name: "Usine de démonstration — Blida",
      has_tenant_admin: true,
      plant_join: "sign_in",
    }),
    get_phone_removal_status: () => removal("none"),
    get_session_info: () => session(true),
    login: () => ({ session_info: session(true) }),
    unlock_session: () => session(true),
    logout: () => null,
    ...workOrderAnswers(SAMPLE_WORK_ORDERS, SAMPLE_LATE_IDS),
    list_refused_wo_changes: () => [],
    get_wo_execution_standing: () => ({ actor: "assignee", refusal: null, own_draft: false }),
    list_tasks: (args) => (args?.["woId"] === 1 ? SAMPLE_TASKS : []),
    list_labor: () => [],
    list_delay_segments: (args) => SAMPLE_DELAYS.filter((d) => d.work_order_id === args?.["woId"]),
    list_wo_parts: (args) => (args?.["woId"] === 1 ? SAMPLE_PARTS : []),
    list_inventory_articles: () => SAMPLE_ARTICLES,
    list_inventory_stock_balances: (args) =>
      sampleBalances((args?.["filter"] as { article_id: number }).article_id),
    evaluate_wo_completion_gates: () =>
      ["OPEN_LABOR", "TASKS", "PARTS"].map((code) => ({
        code,
        passed: false,
        required: true,
        detail: null,
      })),
    list_reference_domains: () =>
      DOMAIN_IDS.map((code, i) => ({
        id: i + 1,
        code,
        name: code,
        structure_type: "flat",
        governance_level: "plant",
        governance_category: "B",
        audience: "company",
        is_extendable: true,
        validation_rules_json: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      })),
    list_reference_sets: (args) => [
      {
        id: Number(args?.["domainId"]) * 10,
        domain_id: args?.["domainId"],
        version_no: 1,
        status: "published",
        effective_from: null,
        created_by_id: null,
        created_at: "2026-01-01T00:00:00Z",
        published_at: "2026-01-01T00:00:00Z",
      },
    ],
    list_reference_values: (args) => {
      const setId = Number(args?.["setId"]);
      const code = DOMAIN_IDS[setId / 10 - 1] ?? "";
      return (SAMPLE_REFERENCE[code] ?? []).map(([value, label], i) => ({
        id: setId * 10 + i,
        set_id: setId,
        parent_id: null,
        code: value,
        label,
        description: null,
        sort_order: i,
        color_hex: null,
        icon_name: null,
        semantic_tag: null,
        external_code: null,
        is_active: true,
        metadata_json: null,
      }));
    },
    list_urgency_levels: () => SAMPLE_URGENCY,
    search_assets: () => SAMPLE_ASSETS,
    get_asset_by_id: (args) => sampleAsset(Number(args?.["assetId"])),
    get_equipment_taxonomy_catalog: () => SAMPLE_CATALOG,
    list_di: () => ({ items: [], total: 0, hidden_outside_scope: 0, hidden_without_site: 0 }),
    list_asset_history_events: () => SAMPLE_HISTORY,
    "plugin:barcode-scanner|check_permissions": () => ({ camera: "granted" }),
    // Not asked yet: the preview shows the question about new work orders.
    "plugin:notification|is_permission_granted": () => null,
    "plugin:notification|request_permission": () => "granted",
    "plugin:notification|notify": () => null,
    get_sync_worker_status: () => SAMPLE_SYNC,
    run_sync_now: () => null,
    "plugin:event|listen": () => 1,
    "plugin:event|unlisten": () => null,
  };
}

/** Every scenario of the preview: which engine answers differ from a signed-in phone. */
export const SCENARIO_ANSWERS: Record<string, Answers> = {
  "exec-running": RUNNING,
  "exec-pause": RUNNING,
  "exec-add-part": RUNNING,
  "exec-coding": RUNNING,
  "exec-finish": RUNNING,
  "exec-refused": {
    start_wo: () => {
      throw {
        code: "VALIDATION_FAILED",
        message: "PERMIT_REQUIRED_TO_START",
        details: [{ code: "PERMIT_REQUIRED_TO_START", params: {}, message: "Permit required" }],
      };
    },
  },
  "security-refused": {
    get_mobile_device_security: () => ({
      platform: "android",
      screen_lock_required: true,
      screen_lock_present: false,
    }),
  },
  startup: {
    get_last_startup_event: () => ({ stage: "migrations_complete", applied: 0 }),
    health_check: pending,
  },
  "activation-key": {
    get_product_license_onboarding_state: () => onboarding(false),
  },
  "activation-unreachable": {
    get_product_license_onboarding_state: () => onboarding(false),
    // The very failure the owner saw on the phone, now shown in plain words.
    redeem_mobile_enrolment: () => {
      throw {
        code: "VALIDATION_FAILED",
        message: "ENROLMENT_OFFLINE: Cannot reach the control API",
        details: [{ code: "ENROLMENT_OFFLINE", message: "Cannot reach the control API" }],
      };
    },
  },
  "activation-invalid-code": {
    get_product_license_onboarding_state: () => onboarding(false),
    redeem_mobile_enrolment: () => {
      throw {
        code: "VALIDATION_FAILED",
        message: "ENROLMENT_CODE_INVALID",
        details: [{ code: "ENROLMENT_CODE_INVALID", message: "Invalid code" }],
      };
    },
  },
  "activation-confirm": {
    get_product_license_onboarding_state: () => onboarding(false),
    redeem_mobile_enrolment: () => ({
      tenant_id: TENANT,
      company_display_name: "Usine de démonstration — Blida",
      person_sync_id: "person-1",
      person_label: "Karim Benali",
      site_sync_id: "site-1",
      site_label: "Atelier Nord",
      enrolled_at: "2026-10-29T10:00:00Z",
    }),
  },
  "removal-uploading": {
    get_phone_removal_status: () =>
      removal("uploading", "removed", {
        uploaded_count: 12,
        uploaded_by_kind: { work_orders: 9, media_files: 3 },
      }),
  },
  "removal-blocked": {
    get_phone_removal_status: () => removal("blocked", "revoked_unconfirmed"),
  },
  "removal-waiting": {
    get_phone_removal_status: () =>
      removal("waiting_to_upload", "removed", {
        uploaded_count: 5,
        last_error: {
          code: "offline",
          kind: "retryable",
          message: "Cannot reach the control API",
          http_status: null,
          at: "2026-10-29T10:00:00Z",
        },
      }),
  },
  "removal-revoked": {
    get_phone_removal_status: () =>
      removal("erasing", "revoked", {
        dropped_count: 4,
        dropped_by_kind: { work_orders: 3, media_files: 1 },
      }),
  },
  "plant-joining": {
    get_activation_bootstrap_state: () => ({
      tenant_id: TENANT,
      has_tenant_admin: true,
      plant_join: "joining",
    }),
    request_plant_join: pending,
  },
  signin: {
    get_session_info: () => session(false),
  },
  "signin-other-person": {
    get_session_info: () => session(false),
    login: () => {
      throw {
        code: "VALIDATION_FAILED",
        message: "Ce téléphone est attribué à Karim Benali.",
        details: [
          {
            code: "PHONE_ASSIGNED_TO_OTHER_PERSON",
            message: "Ce téléphone est attribué à Karim Benali.",
            params: { person_label: "Karim Benali" },
          },
        ],
      };
    },
  },
  "signin-refused": {
    get_session_info: () => session(false),
    login: () => {
      throw { code: "AUTH_ERROR", message: "Invalid credentials" };
    },
  },
  "set-password": mustSetPassword(() => ({ state: "reachable" })),
  "set-password-offline": mustSetPassword(() => ({ state: "offline" })),
  "password-finishing": {
    get_own_key_state: () => "waiting",
  },
  "password-signout": {
    get_own_key_state: () => "waiting",
  },
  "session-locked": {
    get_session_info: () => ({ ...session(true), is_authenticated: false, is_locked: true }),
  },
  "wo-empty": {
    ...workOrderAnswers([], []),
  },
  "sync-offline": {
    get_sync_worker_status: () => ({
      ...SAMPLE_SYNC,
      state: "offline",
      pending_outbox_count: 3,
      last_error: {
        code: "offline",
        kind: "retryable",
        message: "Cannot reach the control API: dns error",
        http_status: null,
        at: new Date().toISOString(),
      },
    }),
  },
};

/** Installs the stand-in bridge on `window` (what `@tauri-apps/api` calls). */
export function installFakeEngine(answers: Answers): void {
  let nextCallback = 1;
  const callbacks = new Map<number, unknown>();
  const internals = {
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      const answer = answers[cmd];
      if (!answer) {
        console.warn(`[preview] no sample answer for ${cmd}`);
        throw { code: "INTERNAL_ERROR", message: `preview has no answer for ${cmd}` };
      }
      return answer(args);
    },
    transformCallback: (callback: unknown) => {
      const id = nextCallback++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    convertFileSrc: (path: string) => path,
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
  };
  // Read by the Tauri library first (vite.mobile-preview.config.ts), so this works in a plain
  // browser and inside the app WebView, where Tauri's own bridge is read-only.
  Object.assign(window, {
    __MFX_PREVIEW_INTERNALS__: internals,
    __MFX_PREVIEW_EVENT_INTERNALS__: { unregisterListener: () => undefined },
  });
}
