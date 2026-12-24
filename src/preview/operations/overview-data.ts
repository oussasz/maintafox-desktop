// DESIGN PREVIEW ONLY (never built into the app): stand-in answers for the Overview screen (/home),
// the PM screen (/pm), the Budget screen (/budget) and the equipment picker of the request form.
// The codes and names are the ones of the other preview files (sample-data.ts, equipment-data.ts,
// stock-data.ts), and the figures agree with each other: the 3 late work orders of the supervision
// panel are the 3 of the bell, the PM compliance of the supervision panel is the PM compliance report.
import { ANALYTICS_HUB_KPI_CATALOG_IDS } from "@shared/kpi-definitions";

import { ASSETS } from "./equipment-data";
import { OPERATIONS_ANSWERS } from "./sample-data";

type Args = Record<string, unknown> | undefined;
type Answer = (args: Args) => unknown;

const DAY_MS = 86_400_000;

/** `days` from today at `hour`:`minute` local, as the backend's ISO text. */
function at(days: number, hour = 8, minute = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

/** A calendar day, `days` from today, as `YYYY-MM-DD`. */
function day(days: number): string {
  return at(days, 12).slice(0, 10);
}

function objectArg(args: Args, key: string): Record<string, unknown> {
  const v = args?.[key];
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

// ── Session shell: profile, device trust, notifications, bell ────────────────────────────────────

const PROFILE = {
  id: 7,
  username: "obrahimi",
  personnel_id: 12,
  display_name: "Brahimi O.",
  email: "o.brahimi@usine-bordj.example",
  phone: "+213 555 01 02 03",
  language: "fr",
  identity_mode: "local",
  created_at: at(-420),
  password_changed_at: at(-60),
  pin_configured: true,
  role_name: "Responsable maintenance",
};

const DEVICE_TRUST = {
  device_fingerprint: "dev-7f3a91c2",
  is_trusted: true,
  is_revoked: false,
  trust_state: "trusted",
  offline_allowed: true,
  offline_hours_remaining: 71,
  device_label: "PC bureau des méthodes",
  trusted_at: at(-90),
  offline_denial_code: null,
  offline_denial_message: null,
};

const NOTIFICATION_COUNTS = {
  unread: 5,
  to_acknowledge: 1,
  snoozed: 0,
  by_module: [
    { module_code: "work_orders", unread: 2 },
    { module_code: "requests", unread: 2 },
    { module_code: "inventory", unread: 1 },
  ],
};

/** Backlog load map: `weeks` weeks from the Monday of this week, weekdays loaded, a few days over capacity. */
function woBacklogHeatmap(args: Args) {
  const weeks = Number(objectArg(args, "input")["weeks"] ?? 4);
  const monday = new Date();
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const days = Array.from({ length: weeks * 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const weekend = i % 7 >= 5;
    const planned = weekend ? 0 : ([14, 22, 9, 31, 17, 6, 26, 12, 19][(i * 5 + 3) % 9] ?? 0);
    const capacity = weekend ? 0 : 24;
    return {
      date: d.toISOString().slice(0, 10),
      planned_hours: planned,
      wo_count: planned > 0 ? Math.ceil(planned / 6) : 0,
      unestimated_count: planned > 20 ? 1 : 0,
      capacity_hours: capacity,
      overloaded: planned > capacity,
    };
  });
  return {
    start_date: days[0]?.date ?? "",
    days,
    capacity_configured: true,
    unscheduled: { wo_count: 5, estimated_hours: 38, unestimated_count: 2 },
    overdue: { wo_count: 3, estimated_hours: 21, unestimated_count: 0 },
    blocked: [
      { category: "parts", wo_count: 2, waiting_hours: 52 },
      { category: "permit", wo_count: 1, waiting_hours: 18 },
    ],
  };
}

const WO_STATS = {
  total: 38,
  in_progress: 6,
  completed: 21,
  overdue: 3,
  by_status: [
    { status: "draft", count: 2 },
    { status: "planned", count: 4 },
    { status: "assigned", count: 3 },
    { status: "in_progress", count: 6 },
    { status: "waiting_for_prerequisite", count: 1 },
    { status: "completed", count: 1 },
    { status: "closed", count: 21 },
  ],
  by_lifecycle: [
    { status: "draft", count: 2 },
    { status: "planned", count: 4 },
    { status: "assigned", count: 3 },
    { status: "waiting_for_prerequisite", count: 1 },
    { status: "in_progress", count: 6 },
    { status: "mechanically_complete", count: 1 },
    { status: "closed", count: 21 },
  ],
  by_urgency: [
    { urgency: "emergency", count: 1 },
    { urgency: "urgent", count: 3 },
    { urgency: "high", count: 5 },
    { urgency: "normal", count: 24 },
    { urgency: "low", count: 5 },
  ],
  daily_completed: Array.from({ length: 7 }, (_, i) => ({
    date: day(i - 6),
    count: [2, 1, 3, 0, 2, 1, 2][i] ?? 0,
  })),
  by_entity: [
    { entity: "Station de pompage", count: 19 },
    { entity: "Atelier de concassage", count: 19 },
  ],
};

const DI_STATS = {
  total: 8,
  pending: 4,
  in_progress: 2,
  closed: 2,
  closed_this_month: 2,
  overdue: 2,
  sla_met_count: 24,
  sla_breached_count: 3,
  sla_total: 27,
  safety_issues: 1,
  status_distribution: [
    { status: "submitted", count: 1 },
    { status: "in_review", count: 1 },
    { status: "returned_for_clarification", count: 1 },
    { status: "awaiting_approval", count: 1 },
    { status: "approved", count: 1 },
    { status: "converted_to_work_order", count: 1 },
    { status: "deferred", count: 1 },
    { status: "closed", count: 1 },
  ],
  priority_distribution: [
    { priority: "urgent", count: 2 },
    { priority: "high", count: 2 },
    { priority: "normal", count: 3 },
    { priority: "low", count: 1 },
  ],
  type_distribution: [
    { origin_type: "operator", count: 5 },
    { origin_type: "technician", count: 2 },
    { origin_type: "inspection", count: 1 },
  ],
  disposition_distribution: [{ disposition_code: "convert_to_work_order", count: 1 }],
  monthly_trend: [
    { period: "M-2", created: 9, closed: 8 },
    { period: "M-1", created: 11, closed: 10 },
    { period: "M", created: 8, closed: 6 },
  ],
  available_years: [new Date().getFullYear()],
  avg_age_days: 4.2,
  max_age_days: 11,
  top_equipment: [
    { equipment_id: 7, asset_label: "Convoyeur ligne 3", count: 3, percentage: 37.5 },
    { equipment_id: 4, asset_label: "Pompe de reprise eau brute", count: 2, percentage: 25 },
  ],
  overdue_dis: [
    {
      id: 1,
      code: "DI-2026-0301",
      title: "Fuite d'huile sous le réducteur du convoyeur 3",
      priority: "urgent",
      hours_overdue: 19,
    },
    {
      id: 4,
      code: "DI-2026-0304",
      title: "Arrêt intempestif de la pompe de reprise eau brute",
      priority: "high",
      hours_overdue: 6,
    },
  ],
  backlog_by_status: [
    { status: "submitted", count: 1, avg_age_days: 1, max_age_days: 1 },
    { status: "in_review", count: 1, avg_age_days: 3, max_age_days: 3 },
    { status: "returned_for_clarification", count: 1, avg_age_days: 6, max_age_days: 6 },
    { status: "awaiting_approval", count: 1, avg_age_days: 2, max_age_days: 2 },
    { status: "approved", count: 1, avg_age_days: 4, max_age_days: 4 },
  ],
  sla_open: { on_track: 3, at_risk: 2, breached: 1, paused: 1, no_target: 0 },
  closed_in_period: 6,
  converted_count: 1,
  avg_response_hours: 3.4,
  avg_conversion_hours: 21.5,
};

// ── Home (start centre) ───────────────────────────────────────────────────────────────────────

function myWorkOrder(
  id: number,
  code: string,
  title: string,
  status: string,
  urgency: string | null,
  asset: string | null,
  startDays: number,
  startHour: number,
  endDays: number,
  endHour: number,
  overdue = false,
) {
  return {
    id,
    code,
    title,
    status_code: status,
    urgency_code: urgency,
    planned_start: at(startDays, startHour),
    planned_end: at(endDays, endHour),
    asset_label: asset,
    overdue,
  };
}

function myWork() {
  return {
    as_of: new Date().toISOString(),
    work_orders: {
      open: 5,
      open_rule: "open_work_to_do",
      overdue: 1,
      today: 3,
      by_urgency: [
        { urgency_code: "urgent", count: 1 },
        { urgency_code: "high", count: 1 },
        { urgency_code: "normal", count: 3 },
      ],
      items: [
        myWorkOrder(
          6,
          "OT-2026-0389",
          "Réparer la fuite du circuit hydraulique de la presse",
          "completed",
          "high",
          "Presse hydraulique 250 t",
          -2,
          8,
          -1,
          11,
          true,
        ),
        myWorkOrder(
          1,
          "OT-2026-0412",
          "Fuite au presse-étoupe de la pompe de reprise",
          "planned",
          "urgent",
          "Pompe de reprise eau brute",
          0,
          9,
          0,
          12,
        ),
        myWorkOrder(
          5,
          "OT-2026-0401",
          "Analyse vibratoire trimestrielle des moteurs de ventilation",
          "in_progress",
          "normal",
          "Ventilateur d'extraction four 1",
          0,
          8,
          0,
          16,
        ),
        myWorkOrder(
          2,
          "OT-2026-0407",
          "Contrôle des courroies et graissage des paliers",
          "assigned",
          "normal",
          "Convoyeur ligne 3",
          0,
          14,
          0,
          15,
        ),
        myWorkOrder(
          3,
          "OT-2026-0398",
          "Remplacement du filtre d'aspiration",
          "waiting_for_prerequisite",
          "normal",
          "Compresseur d'air 2",
          1,
          8,
          1,
          9,
        ),
      ],
      deisolation_pending: 1,
      deisolation_items: [
        myWorkOrder(
          1,
          "OT-2026-0412",
          "Fuite au presse-étoupe de la pompe de reprise",
          "planned",
          "urgent",
          "Pompe de reprise eau brute",
          0,
          9,
          0,
          12,
        ),
      ],
    },
    requests: { open: 3, awaiting_my_answer: 1 },
    rounds: {
      personnel_linked: true,
      overdue: 0,
      today: 1,
      next_7_days: 4,
      todo: 5,
      items: [
        {
          id: 1,
          template_code: "RND-CONC-01",
          template_name: "Ronde quotidienne du concassage",
          status: "scheduled",
          scheduled_at: at(0, 14),
          overdue: false,
        },
        {
          id: 2,
          template_code: "RND-PMP-02",
          template_name: "Ronde hebdomadaire de la station de pompage",
          status: "scheduled",
          scheduled_at: at(2, 9),
          overdue: false,
        },
      ],
    },
    pm: {
      overdue: 1,
      due_next_7_days: 4,
      pending: 9,
      items: [
        {
          id: 1,
          plan_code: "PM-PMP-001",
          plan_title: "Graissage et contrôle d'alignement des pompes de reprise",
          due_at: at(-1, 8),
          work_order_code: "OT-2026-0416",
          overdue: true,
        },
        {
          id: 2,
          plan_code: "PM-CNV-003",
          plan_title: "Contrôle des courroies et des paliers du convoyeur",
          due_at: at(0, 14),
          work_order_code: "OT-2026-0407",
          overdue: false,
        },
        {
          id: 3,
          plan_code: "PM-VEN-002",
          plan_title: "Analyse vibratoire des ventilateurs",
          due_at: at(3, 8),
          work_order_code: "OT-2026-0418",
          overdue: false,
        },
      ],
    },
    notifications: { unread: 5, to_acknowledge: 1 },
  };
}

function supervision(args: Args) {
  const periodDays = typeof args?.["periodDays"] === "number" ? args["periodDays"] : 30;
  const queues = (OPERATIONS_ANSWERS["get_di_queue_counts"] as Answer)(undefined);
  return {
    as_of: new Date().toISOString(),
    requests: {
      sla_open: { on_track: 3, at_risk: 2, breached: 1, paused: 1, no_target: 0 },
      period_days: periodDays,
      sla_closing: { met: 24, breached: 3, total: 27 },
      queues,
    },
    work_orders: {
      open: 14,
      open_rule: "open_work_to_do",
      overdue: 3,
      planned: 9,
      reactive: 5,
      emergency: 1,
      without_nature: 0,
      cells: [
        { nature_code: "corrective_immediate", urgency_code: "emergency", count: 1 },
        { nature_code: "corrective_immediate", urgency_code: "urgent", count: 2 },
        { nature_code: "corrective_immediate", urgency_code: "high", count: 2 },
        { nature_code: "preventive_predetermined", urgency_code: "high", count: 1 },
        { nature_code: "preventive_predetermined", urgency_code: "normal", count: 5 },
        { nature_code: "preventive_predetermined", urgency_code: "low", count: 1 },
        { nature_code: "improvement", urgency_code: "normal", count: 1 },
        { nature_code: "improvement", urgency_code: "low", count: 1 },
      ],
    },
    pm: {
      overdue: 2,
      due_today: 1,
      due_next_7_days: 5,
      period_days: periodDays,
      compliance_done_on_time: 17,
      compliance_due: 26,
      compliance_pct: 65.4,
    },
    stock: {
      lines_to_reorder: 4,
      articles_to_reorder: 4,
      lines_out_of_stock: 1,
      items: [
        {
          article_id: 5,
          article_code: "ART-0005",
          article_name: "Filtre à huile hydraulique",
          warehouse_code: "MAG-ATE",
          available_qty: 0,
          reorder_point: 4,
          min_stock: 3,
          trigger_type: "min_stock",
        },
        {
          article_id: 2,
          article_code: "ART-0002",
          article_name: "Roulement à rouleaux 22216 E",
          warehouse_code: "MAG-PRI",
          available_qty: 1,
          reorder_point: 6,
          min_stock: 4,
          trigger_type: "reorder_point",
        },
        {
          article_id: 8,
          article_code: "ART-0008",
          article_name: "Variateur de fréquence 7,5 kW",
          warehouse_code: "MAG-PRI",
          available_qty: 1,
          reorder_point: 1,
          min_stock: 1,
          trigger_type: "reorder_point",
        },
      ],
    },
    safety: {
      open_permits: 3,
      expiring_rule: "active",
      expiring_lead_minutes: 120,
      expiring: {
        total: 1,
        items: [
          {
            permit_id: 3,
            code: "PT-2026-0087",
            permit_type: "Travail à chaud",
            asset_code: "CHD-01",
            expires_at: at(0, new Date().getHours() + 1),
          },
        ],
        without_record: 0,
      },
      expired_open: { total: 0, items: [], without_record: 0 },
      locks_in_place: 4,
      permits_with_locks: 2,
    },
    assets: {
      critical_down: 1,
      criticality_label: "Critique",
      down_status_labels: ["En maintenance", "Hors service"],
      items: [
        {
          id: 4,
          asset_code: "CV-02",
          name: "Convoyeur à bande principal du concassage primaire",
          status_label: "En maintenance",
          stopped_by_breakdown: false,
          breakdown_wo_id: null,
          breakdown_wo_code: null,
        },
      ],
    },
  };
}

function planning() {
  const monday = new Date();
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const sunday = new Date(monday.getTime() + 6 * DAY_MS);
  return {
    as_of: new Date().toISOString(),
    backlog: {
      candidates: 18,
      ready: 11,
      blocked: 7,
      blocked_by: [
        { dimension: "parts", count: 3 },
        { dimension: "skills", count: 1 },
        { dimension: "permits", count: 2 },
        { dimension: "prerequisites", count: 1 },
      ],
      truncated: false,
    },
    week: {
      week_start: iso(monday),
      week_end: iso(sunday),
      sites: 2,
      sites_not_frozen: 0,
      baseline_hours: 168,
      available_hours: 192,
      overtime_hours: 8,
      load_pct: 87.5,
      relies_on_overtime: false,
      weeks_awaiting_approval: 0,
    },
    week_unavailable: null,
    schedule_compliance: {
      period_days: 30,
      scheduled_hours: 412,
      done_hours: 371,
      released_jobs: 46,
      value_pct: 90,
      unavailable: null,
    },
  };
}

function overviewCell(
  key: string,
  catalog: string,
  value: number,
  previous: number,
  kind: "count" | "percent" | "hours",
  trend: "up-good" | "up-bad" | "neutral",
) {
  return {
    semantic_key: key,
    catalog_id: catalog,
    value,
    previous_value: previous,
    available: true,
    baseline_available: true,
    quality_badge: null,
    value_kind: kind,
    trend_sense: trend,
    fleet: null,
  };
}

function overviewKpis() {
  return {
    horizon_days: 30,
    cells: [
      overviewCell("DI_OPEN", "KPI-038", 5, 7, "count", "up-bad"),
      overviewCell("OT_IN_PROGRESS", "KPI-039", 6, 5, "count", "up-bad"),
      overviewCell("OT_OVERDUE", "KPI-040", 3, 2, "count", "up-bad"),
      overviewCell(
        "PM_COMPLIANCE",
        ANALYTICS_HUB_KPI_CATALOG_IDS.PM_ADHERENCE,
        65.4,
        76.5,
        "percent",
        "up-good",
      ),
      overviewCell("PM_DUE_TODAY", "KPI-041", 1, 2, "count", "neutral"),
      overviewCell("MAINT_BACKLOG", "KPI-042", 212, 236, "hours", "up-bad"),
      overviewCell("CRITICAL_DOWN", "KPI-043", 1, 0, "count", "up-bad"),
      overviewCell("STOCK_OUT", "KPI-045", 1, 2, "count", "up-bad"),
      overviewCell("REORDER_ALERT", "KPI-046", 4, 3, "count", "up-bad"),
    ],
  };
}

function workloadChart(args: Args) {
  const periodDays = typeof args?.["periodDays"] === "number" ? args["periodDays"] : 7;
  const diCreated = [1, 2, 0, 1, 3, 0, 1];
  const woDone = [2, 1, 3, 0, 2, 1, 2];
  const pmDue = [1, 0, 2, 1, 0, 1, 1];
  return {
    days: Array.from({ length: periodDays }, (_, i) => ({
      date: day(i - (periodDays - 1)),
      di_created: diCreated[i % 7] ?? 0,
      wo_completed: woDone[(i + 2) % 7] ?? 0,
      pm_due: pmDue[(i + 4) % 7] ?? 0,
    })),
    period_days: periodDays,
    quality_badge: null,
  };
}

function diStatusChart() {
  return {
    segments: [
      { status: "submitted", count: 1, avg_age_days: 1 },
      { status: "in_review", count: 1, avg_age_days: 3 },
      { status: "returned_for_clarification", count: 1, avg_age_days: 6 },
      { status: "awaiting_approval", count: 1, avg_age_days: 2 },
      { status: "approved", count: 1, avg_age_days: 4 },
    ],
    available: true,
  };
}

// ── Equipment picker of the request form ─────────────────────────────────────────────────────────

function suggestPickerAssets(args: Args) {
  const filters = objectArg(args, "filters");
  const query = typeof filters["query"] === "string" ? filters["query"].trim().toLowerCase() : "";
  const limit = typeof filters["limit"] === "number" ? filters["limit"] : 20;
  const fullListMax = typeof filters["full_list_max"] === "number" ? filters["full_list_max"] : 0;
  const withRetired = filters["include_decommissioned"] === true;
  const pickable = ASSETS.filter((a) => withRetired || a.status_code !== "DECOMMISSIONED");

  if (query) {
    const found = pickable.filter((a) =>
      `${a.asset_code} ${a.asset_name} ${a.org_node_name ?? ""}`.toLowerCase().includes(query),
    );
    return {
      mode: "search",
      items: found.slice(0, limit),
      total: pickable.length,
      complete: false,
    };
  }
  if (pickable.length <= fullListMax) {
    return { mode: "register", items: pickable, total: pickable.length, complete: true };
  }
  const recent = pickable.slice(0, Math.min(limit, 6));
  return { mode: "recent", items: recent, total: pickable.length, complete: false };
}

// ── PM screen ────────────────────────────────────────────────────────────────────────────────────

function pmCompliance(args: Args) {
  const input = objectArg(args, "input");
  return {
    from: typeof input["from"] === "string" ? input["from"] : at(-30),
    to: typeof input["to"] === "string" ? input["to"] : at(0),
    pm_plan_id: typeof input["pm_plan_id"] === "number" ? input["pm_plan_id"] : null,
    due_count: 26,
    on_time_count: 17,
    early_count: 4,
    late_count: 3,
    not_done_count: 2,
    pending_count: 4,
    compliance_pct: 65.4,
  };
}

function pmGenerationStatus() {
  return {
    control: {
      id: 1,
      enabled: true,
      cron_expr: "0 5 * * *",
      horizon_days: 30,
      last_run_at: at(0, 5),
      next_run_at: at(1, 5),
      last_status: "succeeded",
      last_generated_count: 6,
      last_skipped_count: 2,
      last_error: null,
      updated_at: at(0, 5),
    },
    latest_run: {
      id: 41,
      started_at: at(0, 5),
      finished_at: at(0, 5, 1),
      trigger_source: "scheduler",
      status: "succeeded",
      generated_count: 6,
      skipped_count: 2,
      trigger_events_recorded: 0,
      error_message: null,
      scope_json: null,
    },
  };
}

function pmDueMetrics() {
  return {
    as_of: new Date().toISOString(),
    overdue_count: 2,
    due_today_count: 1,
    due_next_7d_count: 5,
    ready_for_scheduling_count: 3,
  };
}

// ── PM plans and occurrences (the lists of the PM screen) ──────────────────────────────────────────

interface PmPlanSeed {
  id: number;
  code: string;
  title: string;
  scope: "equipment" | "family";
  equipmentId: number | null;
  assetCode: string | null;
  assetName: string;
  strategy: string;
  crit: [string, string] | null;
  team: string;
  shutdown: boolean;
  permit: boolean;
  lifecycle: string;
}

const PM_PLANS: PmPlanSeed[] = [
  {
    id: 1,
    code: "PM-PMP-001",
    title: "Graissage et contrôle d'alignement des pompes de reprise",
    scope: "equipment",
    equipmentId: 1,
    assetCode: "PMP-101",
    assetName: "Pompe de reprise eau brute",
    strategy: "fixed",
    crit: ["A", "Critique"],
    team: "Équipe mécanique",
    shutdown: true,
    permit: true,
    lifecycle: "active",
  },
  {
    id: 2,
    code: "PM-CNV-003",
    title: "Contrôle des courroies et des paliers du convoyeur",
    scope: "equipment",
    equipmentId: 4,
    assetCode: "CV-02",
    assetName: "Convoyeur à bande principal du concassage primaire",
    strategy: "fixed",
    crit: ["A", "Critique"],
    team: "Équipe mécanique",
    shutdown: false,
    permit: false,
    lifecycle: "active",
  },
  {
    id: 3,
    code: "PM-VEN-002",
    title: "Analyse vibratoire des ventilateurs",
    scope: "equipment",
    equipmentId: 6,
    assetCode: "VEN-07",
    assetName: "Ventilateur de tirage de la chaudière nord",
    strategy: "condition",
    crit: ["B", "Important"],
    team: "Équipe fiabilité",
    shutdown: false,
    permit: false,
    lifecycle: "active",
  },
  {
    id: 4,
    code: "PM-MOT-004",
    title: "Lubrification des roulements des moteurs",
    scope: "equipment",
    equipmentId: 3,
    assetCode: "MOT-201",
    assetName: "Moteur électrique 160 kW de la pompe P-101",
    strategy: "meter",
    crit: ["A", "Critique"],
    team: "Équipe électrique",
    shutdown: false,
    permit: false,
    lifecycle: "active",
  },
  {
    id: 5,
    code: "PM-CMP-005",
    title: "Remplacement des filtres des compresseurs d'air",
    scope: "family",
    equipmentId: null,
    assetCode: null,
    assetName: "Compresseurs d'air",
    strategy: "floating",
    crit: ["C", "Standard"],
    team: "Équipe mécanique",
    shutdown: false,
    permit: false,
    lifecycle: "proposed",
  },
  {
    id: 6,
    code: "PM-VEN-001",
    title: "Contrôle visuel des ventilateurs d'extraction",
    scope: "equipment",
    equipmentId: 9,
    assetCode: "VEN-11",
    assetName: "Ventilateur d'extraction de l'atelier",
    strategy: "fixed",
    crit: null,
    team: "Équipe mécanique",
    shutdown: false,
    permit: false,
    lifecycle: "retired",
  },
];

function pmPlans() {
  return PM_PLANS.map((p) => ({
    id: p.id,
    code: p.code,
    title: p.title,
    description: null,
    asset_scope_type: p.scope,
    asset_scope_id: p.equipmentId,
    strategy_type: p.strategy,
    criticality_value_id: p.crit ? p.id : null,
    criticality_code: p.crit?.[0] ?? null,
    criticality_label: p.crit?.[1] ?? null,
    assigned_team_id: 1,
    assigned_team_code: "TEAM-1",
    assigned_team_name: p.team,
    assigned_team_label: p.team,
    requires_shutdown: p.shutdown ? 1 : 0,
    requires_permit: p.permit ? 1 : 0,
    is_active: p.lifecycle === "retired" ? 0 : 1,
    lifecycle_status: p.lifecycle,
    current_version_id: p.id,
    row_version: 2,
    created_at: at(-200),
    updated_at: at(-(p.id * 9)),
    asset_code: p.assetCode,
    asset_name: p.assetName,
    asset_scope_label: p.scope === "family" ? p.assetName : null,
    source_decision_to_review: false,
    access_node_id: 3,
  }));
}

function pmGovernanceKpis() {
  const none = { numerator: 0, denominator: 0, value_pct: null, derivation: "" };
  return {
    as_of: at(0),
    from: at(-90),
    to: at(0),
    pm_plan_id: null,
    criticality_code: null,
    compliance: none,
    overdue_risk: none,
    first_pass_completion: none,
    follow_up_ratio: none,
    failures_found_by_pm: 0,
    effort_variance: {
      sample_size: 0,
      estimated_hours: 0,
      actual_hours: 0,
      variance_hours: 0,
      variance_pct: null,
      derivation: "",
    },
    derivation_rules: [],
  };
}

/** One version per plan: published, or still a draft on a plan not approved yet. */
function pmPlanVersions(args: Args) {
  const plan = PM_PLANS.find((p) => p.id === Number(args?.["pmPlanId"]));
  if (!plan) return [];
  const draft = ["draft", "proposed"].includes(plan.lifecycle);
  return [
    {
      id: plan.id,
      pm_plan_id: plan.id,
      version_no: 1,
      status: draft ? "draft" : "published",
      effective_from: at(-200),
      effective_to: null,
      trigger_definition_json: '{"type":"calendar","interval_unit":"month","interval_value":3}',
      task_package_json: null,
      required_parts_json: null,
      required_skills_json: null,
      required_tools_json: null,
      estimated_duration_hours: 2,
      planned_crew_size: 1,
      estimated_labor_cost: null,
      estimated_parts_cost: null,
      estimated_service_cost: null,
      change_reason: null,
      row_version: 1,
      created_at: at(-200),
      updated_at: at(-200),
    },
  ];
}

function pmOccurrence(
  id: number,
  planId: number,
  dueDays: number,
  dueHour: number,
  status: string,
  workOrderCode: string | null,
) {
  const plan = PM_PLANS.find((p) => p.id === planId);
  const due = at(dueDays, dueHour);
  return {
    id,
    pm_plan_id: planId,
    plan_version_id: planId,
    due_basis: "calendar",
    due_at: due,
    due_meter_value: null,
    generated_at: at(dueDays - 7, 5),
    status,
    linked_work_order_id: workOrderCode ? 100 + id : null,
    linked_work_order_code: workOrderCode,
    deferral_reason: null,
    missed_reason: null,
    row_version: 1,
    created_at: at(dueDays - 7, 5),
    updated_at: at(Math.min(dueDays, 0), 6),
    plan_code: plan?.code ?? null,
    plan_title: plan?.title ?? null,
    strategy_type: plan?.strategy ?? null,
    asset_code: plan?.assetCode ?? null,
    asset_name: plan?.assetName ?? null,
    equipment_id: plan?.equipmentId ?? null,
    window_start_at: null,
    window_end_at: null,
    window_start_meter: null,
    window_end_meter: null,
    timing_status: null,
  };
}

const PM_OCCURRENCES = [
  pmOccurrence(1, 1, -1, 8, "scheduled", "OT-2026-0416"),
  pmOccurrence(2, 4, -3, 8, "generated", null),
  pmOccurrence(3, 2, 0, 14, "scheduled", "OT-2026-0407"),
  pmOccurrence(4, 3, 3, 8, "ready_for_scheduling", "OT-2026-0412"),
  pmOccurrence(5, 5, 2, 8, "generated", null),
  pmOccurrence(6, 2, 5, 14, "forecasted", null),
  pmOccurrence(7, 4, 6, 8, "forecasted", null),
  pmOccurrence(8, 1, 21, 8, "forecasted", null),
  pmOccurrence(9, 3, -5, 9, "completed", "OT-2026-0391"),
  pmOccurrence(10, 2, -12, 14, "completed", "OT-2026-0377"),
];

function pmOccurrences(args: Args) {
  const filter = objectArg(args, "filter");
  const withDone = filter["include_completed"] === true;
  const from = typeof filter["due_from"] === "string" ? Date.parse(filter["due_from"]) : null;
  const to = typeof filter["due_to"] === "string" ? Date.parse(filter["due_to"]) : null;
  return PM_OCCURRENCES.filter((o) => {
    if (!withDone && o.status === "completed") return false;
    if (typeof filter["pm_plan_id"] === "number" && o.pm_plan_id !== filter["pm_plan_id"]) {
      return false;
    }
    if (typeof filter["status"] === "string" && o.status !== filter["status"]) return false;
    const due = Date.parse(o.due_at);
    if (from != null && due < from) return false;
    if (to != null && due > to) return false;
    return true;
  });
}

// ── Budget screen ────────────────────────────────────────────────────────────────────────────────

interface CockpitSeed {
  ccId: number;
  ccCode: string;
  ccName: string;
  bucket: "labor" | "parts" | "services";
  budget: number;
  committed: number;
  actual: number;
  /** Forecast at completion; defaults to what is booked plus what is left of the budget. */
  forecast?: number;
  reviews?: number;
  driver?: string | null;
}

const COCKPIT_SEEDS: CockpitSeed[] = [
  {
    ccId: 1,
    ccCode: "CC-MEC",
    ccName: "Maintenance mécanique",
    bucket: "labor",
    budget: 9_600_000,
    committed: 0,
    actual: 8_520_000,
  },
  {
    ccId: 1,
    ccCode: "CC-MEC",
    ccName: "Maintenance mécanique",
    bucket: "parts",
    budget: 14_400_000,
    committed: 1_350_000,
    actual: 13_980_000,
    forecast: 16_200_000,
    reviews: 1,
    driver: "PRICE_INCREASE",
  },
  {
    ccId: 1,
    ccCode: "CC-MEC",
    ccName: "Maintenance mécanique",
    bucket: "services",
    budget: 4_800_000,
    committed: 620_000,
    actual: 3_900_000,
  },
  {
    ccId: 2,
    ccCode: "CC-ELE",
    ccName: "Électricité et automatismes",
    bucket: "labor",
    budget: 5_400_000,
    committed: 0,
    actual: 4_810_000,
  },
  {
    ccId: 2,
    ccCode: "CC-ELE",
    ccName: "Électricité et automatismes",
    bucket: "parts",
    budget: 6_600_000,
    committed: 480_000,
    actual: 5_300_000,
  },
  {
    ccId: 2,
    ccCode: "CC-ELE",
    ccName: "Électricité et automatismes",
    bucket: "services",
    budget: 2_400_000,
    committed: 0,
    actual: 1_650_000,
  },
  {
    ccId: 3,
    ccCode: "CC-UTI",
    ccName: "Utilités et station de pompage",
    bucket: "labor",
    budget: 4_200_000,
    committed: 0,
    actual: 3_790_000,
  },
  {
    ccId: 3,
    ccCode: "CC-UTI",
    ccName: "Utilités et station de pompage",
    bucket: "parts",
    budget: 5_100_000,
    committed: 310_000,
    actual: 4_120_000,
  },
  {
    ccId: 3,
    ccCode: "CC-UTI",
    ccName: "Utilités et station de pompage",
    bucket: "services",
    budget: 1_800_000,
    committed: 0,
    actual: 960_000,
  },
];

const round = (v: number) => Math.round(v * 100) / 100;

/** Fiscal year of the preview tenant: the calendar year (the finance catalogue starts in January). */
const FISCAL_YEAR = new Date().getFullYear();
const BUDGET_VERSION = {
  id: 1,
  entity_sync_id: "budget-version-1",
  fiscal_year: FISCAL_YEAR,
  scenario_type: "approved",
  version_no: 1,
  status: "approved",
  currency_code: "DZD",
  title: `Budget maintenance ${FISCAL_YEAR}`,
  planning_basis: "historical_actuals",
  source_basis_mix_json: null,
  labor_assumptions_json: null,
  baseline_reference: null,
  erp_external_ref: null,
  successor_of_version_id: null,
  created_by_id: 7,
  approved_at: at(-300),
  approved_by_id: 7,
  frozen_at: null,
  frozen_by_id: null,
  row_version: 3,
  created_at: at(-340),
  updated_at: at(-300),
};

function budgetCockpit(args: Args) {
  const filter = objectArg(args, "filter");
  const year = typeof filter["fiscal_year"] === "number" ? filter["fiscal_year"] : FISCAL_YEAR;
  const ccFilter = typeof filter["cost_center_id"] === "number" ? filter["cost_center_id"] : null;
  const seeds = COCKPIT_SEEDS.filter((s) => ccFilter == null || s.ccId === ccFilter);
  const thisYear = year === FISCAL_YEAR;
  const asOfMonth = thisYear ? new Date().getMonth() + 1 : null;

  const rows = seeds.map((s) => {
    const forecast = s.forecast ?? round(s.actual + s.committed + Math.max(0, s.budget * 0.04));
    return {
      cost_center_id: s.ccId,
      cost_center_code: s.ccCode,
      cost_center_name: s.ccName,
      bucket: s.bucket,
      budget: s.budget,
      committed: s.committed,
      actual: s.actual,
      forecast,
      variance: round(s.budget - forecast),
      consumed_pct: round((s.actual / s.budget) * 100),
      open_reviews: s.reviews ?? 0,
      latest_driver_code: s.driver ?? null,
    };
  });
  const sum = (pick: (r: (typeof rows)[number]) => number) =>
    round(rows.reduce((a, r) => a + pick(r), 0));
  const totals = {
    budget: sum((r) => r.budget),
    committed: sum((r) => r.committed),
    actual: sum((r) => r.actual),
    forecast: sum((r) => r.forecast),
    variance: sum((r) => r.variance),
  };

  // Monthly burn: the budget is spread evenly, the actuals follow the plant's winter shutdown peak.
  const shape = [0.06, 0.07, 0.08, 0.09, 0.08, 0.08, 0.07, 0.06, 0.09, 0.1, 0.11, 0.11];
  const lastBooked = asOfMonth ?? 12;
  const shapeSum = shape.slice(0, lastBooked).reduce((a, b) => a + b, 0);
  let cumBudget = 0;
  let cumActual = 0;
  const months = shape.map((_, i) => {
    const budget = round(totals.budget / 12);
    const actual = i < lastBooked ? round(totals.actual * ((shape[i] ?? 0) / shapeSum)) : 0;
    cumBudget = round(cumBudget + budget);
    cumActual = round(cumActual + actual);
    return {
      period_month: i + 1,
      calendar_month: i + 1,
      budget,
      actual,
      cumulative_budget: cumBudget,
      cumulative_actual: cumActual,
    };
  });

  return {
    fiscal_year: year,
    version: {
      id: BUDGET_VERSION.id,
      title: BUDGET_VERSION.title,
      status: BUDGET_VERSION.status,
      scenario_type: BUDGET_VERSION.scenario_type,
      version_no: BUDGET_VERSION.version_no,
      currency_code: BUDGET_VERSION.currency_code,
    },
    currency_code: "DZD",
    as_of_month: asOfMonth,
    fiscal_start_month: 1,
    totals,
    rows,
    months,
    pending_settlements: 2,
    pending_settlement_amount: 184_000,
    unassigned_commitments: 0,
    setup: { cost_centers: 3, versions_for_year: 1, budget_lines: 108 },
  };
}

// Finance sub-screens of the Budget page: period close, asset costs, cost centres, lines, drill-down.
const FINANCE_CENTRES = [
  { id: 1, code: "CC-MEC", name: "Maintenance mécanique" },
  { id: 2, code: "CC-ELE", name: "Maintenance électrique" },
  { id: 3, code: "CC-UTI", name: "Utilités et services généraux" },
];

function budgetPeriods(args: Args) {
  const fiscalYear = typeof args?.["fiscalYear"] === "number" ? args["fiscalYear"] : FISCAL_YEAR;
  const thisMonth = new Date().getMonth() + 1;
  return Array.from({ length: 12 }, (_, i) => {
    const month = i + 1;
    const closed = month <= thisMonth - 3;
    return {
      fiscal_year: fiscalYear,
      period_month: month,
      status: closed ? "closed" : "open",
      closed_at: closed ? at(-30 * (thisMonth - month) + 4, 16) : null,
      closed_by_name: closed ? "Nadia B." : null,
      reopened_at: null,
      notes: closed && month === 2 ? "Tous les OT soldés, avoir fournisseur rattaché" : null,
      actual_amount: round(2_400_000 + month * 215_000),
      pending_settlements: !closed && month < thisMonth && month % 2 === 0 ? 2 : 0,
      is_future: month > thisMonth,
      calendar_year: fiscalYear,
      calendar_month: month,
      row_version: closed ? 2 : null,
    };
  });
}

function assetCosts() {
  const row = (
    id: number,
    code: string,
    name: string,
    centre: string,
    rav: number | null,
    lifetime: number,
    cost12m: number,
    corrective: number,
    preventive: number,
  ) => ({
    equipment_id: id,
    equipment_code: code,
    equipment_name: name,
    cost_center_code: centre,
    replacement_value: rav,
    lifetime_cost: lifetime,
    lifetime_labor: round(lifetime * 0.35),
    lifetime_parts: round(lifetime * 0.45),
    lifetime_services: round(lifetime * 0.2),
    cost_12m: cost12m,
    closed_work_orders: 24,
    corrective_work_orders: 9,
    corrective_cost: corrective,
    preventive_cost: preventive,
    avg_corrective_cost: round(corrective / 9),
    avg_preventive_cost: round(preventive / 15),
    cost_12m_to_rav_pct: rav ? round((cost12m / rav) * 100) : null,
    lifetime_to_rav_pct: rav ? round((lifetime / rav) * 100) : null,
    last_closed_at: at(-12, 15),
    by_year: [2022, 2023, 2024, 2025, 2026].map((year, i) => ({
      year,
      amount: round((lifetime / 9) * (0.6 + i * 0.2)),
    })),
  });
  return {
    currency_code: "DZD",
    rows: [
      row(
        1,
        "PMP-001",
        "Pompe de process P-101",
        "CC-MEC",
        4_200_000,
        4_650_000,
        810_000,
        3_100_000,
        1_200_000,
      ),
      row(
        2,
        "CMP-003",
        "Compresseur d'air C-03",
        "CC-UTI",
        9_800_000,
        3_900_000,
        1_240_000,
        2_300_000,
        1_300_000,
      ),
      row(
        3,
        "CVY-012",
        "Convoyeur à bande B-12",
        "CC-MEC",
        2_600_000,
        1_150_000,
        260_000,
        640_000,
        410_000,
      ),
      row(4, "TRF-002", "Transformateur T-02", "CC-ELE", null, 780_000, 95_000, 120_000, 600_000),
    ],
    fleet_replacement_value: 16_600_000,
    fleet_cost_12m: 2_405_000,
    fleet_cost_to_rav_pct: 14.5,
    assets_without_rav: 1,
  };
}

function costCentres() {
  return FINANCE_CENTRES.map((c) => ({
    id: c.id,
    code: c.code,
    name: c.name,
    entity_id: null,
    entity_name: c.id === 3 ? "Utilités" : "Atelier central",
    parent_cost_center_id: null,
    parent_cost_center_code: null,
    budget_owner_id: null,
    erp_external_id: null,
    is_active: 1,
    row_version: 1,
    created_at: at(-340),
    updated_at: at(-340),
  }));
}

function budgetLines() {
  let id = 0;
  return FINANCE_CENTRES.flatMap((c) =>
    (["labor", "parts", "services"] as const).map((bucket) => ({
      id: ++id,
      entity_sync_id: `budget-line-${id}`,
      budget_version_id: BUDGET_VERSION.id,
      cost_center_id: c.id,
      cost_center_code: c.code,
      cost_center_name: c.name,
      period_month: null,
      budget_bucket: bucket,
      planned_amount: 3_600_000 * (bucket === "parts" ? 2 : 1) + c.id * 250_000,
      source_basis: "manual",
      justification_note: bucket === "parts" ? "Arrêt annuel et pièces critiques" : null,
      asset_family: null,
      work_category: null,
      shutdown_package_ref: null,
      team_id: null,
      skill_pool_id: null,
      labor_lane: null,
      row_version: 1,
      created_at: at(-340),
      updated_at: at(-340),
    })),
  );
}

function cockpitDrilldown() {
  const actual = (id: number, amount: number, wo: string | null, equipment: string | null) => ({
    actual_id: id,
    period_month: 10,
    bucket: "parts",
    amount,
    posting_status: "posted",
    source_type: wo ? "wo_settlement" : "manual",
    source_id: `src-${id}`,
    rate_card_lane: null,
    work_order_id: wo ? 100 + id : null,
    work_order_code: wo,
    work_order_title: wo ? "Remplacement garniture" : null,
    equipment_code: equipment,
    event_at: at(-40 + id, 11),
    is_reversal: false,
    row_version: 1,
  });
  return {
    actuals: [
      actual(1, 412_000, "OT-0412", "PMP-001"),
      actual(2, 96_500, null, "CMP-003"),
      actual(3, 238_000, "OT-0388", "CVY-012"),
    ],
    commitments: [
      {
        kind: "purchase_order",
        reference: "BC-2026-0147",
        document_id: 1,
        supplier_name: "Fournisseur Alpha",
        bucket: "parts",
        work_order_id: null,
        work_order_code: null,
        amount: 450_000,
        due_at: at(9, 12),
      },
    ],
    actuals_total: 3,
    actuals_amount: 746_500,
    limit: 200,
    offset: 0,
  };
}

export const OVERVIEW_ANSWERS: Record<string, Answer> = {
  get_my_profile: () => PROFILE,
  get_device_trust_status: () => DEVICE_TRUST,
  get_notification_counts: () => NOTIFICATION_COUNTS,
  get_wo_stats: () => WO_STATS,
  get_wo_backlog_heatmap: woBacklogHeatmap,
  get_di_stats: () => DI_STATS,
  // No saved layout yet: the page parses an empty text as "use the default".
  // Every home block visible, paired in half-width cells (the audit of narrow cards).
  get_dashboard_layout: () => ({
    layout_json: JSON.stringify({
      version: 1,
      widgets: [
        "attention",
        "kpis",
        "supervision",
        "my_work",
        "planning",
        "workload",
        "di_status",
      ].map((id, order) => ({ id, order, visible: true })),
    }),
  }),
  get_overview_kpi_layout: () => ({ layout_json: "" }),
  save_dashboard_layout: (args) => ({
    layout_json: String(objectArg(args, "input")["layout_json"] ?? ""),
  }),
  get_home_my_work: myWork,
  get_home_supervision: supervision,
  get_home_planning: planning,
  get_overview_kpis: overviewKpis,
  get_dashboard_workload_chart: workloadChart,
  get_dashboard_di_status_chart: diStatusChart,
  suggest_picker_assets: suggestPickerAssets,
  get_pm_compliance: pmCompliance,
  list_pm_plans: pmPlans,
  list_pm_occurrences: pmOccurrences,
  list_pm_plan_versions: pmPlanVersions,
  list_pm_planning_readiness: () => ({
    as_of: at(0),
    candidate_count: 0,
    ready_count: 0,
    blocked_count: 0,
    derivation_rules: [],
    candidates: [],
  }),
  get_pm_governance_kpi_report: pmGovernanceKpis,
  get_pm_due_metrics: pmDueMetrics,
  get_pm_generation_status: pmGenerationStatus,
  list_budget_versions: () => [BUDGET_VERSION],
  get_budget_cockpit: budgetCockpit,
  get_budget_cockpit_drilldown: cockpitDrilldown,
  list_budget_periods: budgetPeriods,
  list_asset_cost_history: assetCosts,
  list_cost_centers: costCentres,
  list_budget_lines: budgetLines,
};
