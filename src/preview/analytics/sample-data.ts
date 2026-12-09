// DESIGN PREVIEW ONLY (analytics-preview.html): stand-in engine answers for the Analytics screens.
// Plausible plant figures, never real data. Shapes follow the zod schemas of
// `analytics-dashboard-service`, `reports-service` and `org-node-service`.
import {
  buildScheduleCron,
  localUtcOffsetMinutes,
} from "@/components/analytics/report-schedule-cron";
import { RAMS_ANSWERS } from "@/preview/rams/sample-data";

type Args = Record<string, unknown> | undefined;

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const at = (d: Date, h: number, m = 0) => {
  const x = new Date(d);
  x.setHours(h, m, 0, 0);
  return x.toISOString();
};

function kpi(key: string, value: number, previous: number, available = true) {
  return {
    key,
    value,
    previous_value: previous,
    available,
    quality_badge: null,
    catalog_id: null,
  };
}

const ratio = (numerator: number, denominator: number) => ({
  numerator,
  denominator,
  value_pct: denominator > 0 ? (numerator / denominator) * 100 : null,
});

function smrp(days: number) {
  const to = new Date();
  return {
    from: iso(daysAgo(days - 1)),
    to: iso(to),
    days,
    schedule_compliance: { current: ratio(41, 52), previous: ratio(36, 50) },
    work_mix: {
      basis: "hours" as const,
      planned: { current: ratio(612, 980), previous: ratio(540, 940) },
      reactive: { current: ratio(281, 980), previous: ratio(300, 940) },
      emergency: { current: ratio(87, 980), previous: ratio(100, 940) },
      work_orders: 214,
    },
    pm_compliance: { current: ratio(118, 131), previous: ratio(104, 127) },
    pm_breakdown: {
      by_site: [
        { id: 1, label: "Usine de Rouiba", due_count: 92, on_time_count: 85, compliance_pct: 92.4 },
        { id: 4, label: "Dépôt d'Oran", due_count: 39, on_time_count: 33, compliance_pct: 84.6 },
      ],
      by_team: [
        { id: 11, label: "Mécanique", due_count: 58, on_time_count: 54, compliance_pct: 93.1 },
        { id: 12, label: "Électricité", due_count: 44, on_time_count: 38, compliance_pct: 86.4 },
        {
          id: 13,
          label: "Instrumentation",
          due_count: 29,
          on_time_count: 26,
          compliance_pct: 89.7,
        },
      ],
    },
    backlog: {
      backlog_hours: 436,
      previous_backlog_hours: 512,
      ready_backlog_hours: 288,
      open_work_orders: 63,
      open_work_orders_rule: "open_work_to_do",
      work_orders_without_estimate: 7,
      without_estimate_list: [
        { id: 412, code: "OT-2026-0412", title: "Fuite vanne V-12" },
        { id: 418, code: "OT-2026-0418", title: "Bruit roulement M-401" },
      ],
      by_team: [
        { team_name: "Mécanique", backlog_hours: 212, work_orders: 29, without_estimate: 3 },
        { team_name: "Électricité", backlog_hours: 151, work_orders: 22, without_estimate: 2 },
        { team_name: null, backlog_hours: 73, work_orders: 12, without_estimate: 2 },
      ],
      weekly_capacity_hours: 168,
      people_counted: 6,
      people_without_schedule: 1,
      weeks: 2.6,
      previous_weeks: 3.1,
      ready_weeks: 1.7,
    },
    cost_to_rav: {
      period_cost: 18_400_000,
      annualized_cost: 18_400_000,
      replacement_value_total: 620_000_000,
      assets_with_value: 112,
      assets_total: 140,
      value_pct: 2.97,
      previous_value_pct: 3.4,
    },
  };
}

function executiveDashboard(args: Args) {
  const filter = (args?.["filter"] ?? {}) as { horizon_days?: number; org_node_id?: number | null };
  const days = filter.horizon_days ?? 365;
  const fleet =
    (RAMS_ANSWERS["get_reliability_fleet_view"]?.({}) as { kpis?: unknown })?.kpis ?? null;
  const workloadSpan = Math.min(days, 30);
  return {
    horizon_days: days,
    org_node_id: filter.org_node_id ?? null,
    open_dis: kpi("open_dis", 18, 23),
    open_wos: kpi("open_wos", 63, 71),
    open_wos_rule: "open_work_to_do",
    total_assets: kpi("total_assets", 140, 136),
    overdue_items: kpi("overdue_items", 9, 14),
    pm_overdue: kpi("pm_overdue", 4, 7),
    pm_due_today: kpi("pm_due_today", 3, 2),
    pm_due_next_7d: kpi("pm_due_next_7d", 17, 15),
    avg_mtbf_hours: kpi("avg_mtbf_hours", 1887, 1710),
    avg_mttr_hours: kpi("avg_mttr_hours", 10.6, 12.1),
    avg_availability: kpi("avg_availability", 0.994, 0.991),
    avg_data_quality: kpi("avg_data_quality", 0.82, 0.76),
    reliability_window_days: Math.max(days, 90),
    sample_size_score: kpi("sample_size_score", 0.71, 0.64),
    reliability: fleet,
    maintenance_cost: kpi("maintenance_cost", 18_400_000, 21_100_000),
    maintenance_cost_pending: 3,
    reliability_snapshot_count: 12,
    reliability_total_events: 65,
    workload_days: Array.from({ length: workloadSpan }, (_, i) => {
      const d = daysAgo(workloadSpan - 1 - i);
      const weekend = d.getDay() === 0 || d.getDay() === 6;
      return {
        date: iso(d),
        di_created: weekend ? 1 : 2 + ((i * 7) % 5),
        wo_completed: weekend ? 0 : 3 + ((i * 5) % 4),
        pm_due: (i * 3) % 4,
      };
    }),
    workload_quality_badge: null,
    di_status_segments: [
      { status: "submitted", count: 6 },
      { status: "pending_review", count: 4 },
      { status: "awaiting_approval", count: 3 },
      { status: "approved_for_planning", count: 3 },
      { status: "deferred", count: 2 },
    ],
    reliability_series: [],
    bad_actor_assets: [],
    smrp: smrp(days),
  };
}

function orgNode(id: number, code: string, name: string, parent: number | null, path: string) {
  return {
    node: {
      id,
      entity_sync_id: `org-${id}`,
      code,
      name,
      node_type_id: parent == null ? 1 : 2,
      parent_id: parent,
      ancestor_path: path,
      depth: path.split("/").filter(Boolean).length - 1,
      description: null,
      cost_center_code: null,
      external_reference: null,
      status: "active",
      effective_from: null,
      effective_to: null,
      erp_reference: null,
      notes: null,
      created_at: "2026-01-05T08:00:00Z",
      updated_at: "2026-01-05T08:00:00Z",
      deleted_at: null,
      row_version: 1,
      origin_machine_id: null,
      last_synced_checkpoint: null,
      structure_model_id: 1,
      origin_node_id: null,
    },
    node_type_code: parent == null ? "site" : "workshop",
    node_type_label: parent == null ? "Site" : "Atelier",
    can_host_assets: true,
    can_own_work: true,
    can_carry_cost_center: true,
    can_aggregate_kpis: true,
    can_receive_permits: true,
    child_count: parent == null ? 2 : 0,
  };
}

const TEMPLATES = [
  {
    id: 1,
    code: "dashboard_summary",
    title: "Dashboard summary",
    description: "Key figures of the executive dashboard.",
    default_format: "pdf",
    spec_json: "{}",
    is_active: true,
  },
  {
    id: 2,
    code: "open_work_orders",
    title: "Open work orders",
    description: "Work orders still open, by status and team.",
    default_format: "xlsx",
    spec_json: "{}",
    is_active: true,
  },
  {
    id: 3,
    code: "monthly_management",
    title: "Monthly management report",
    description: "Monthly management pack.",
    default_format: "pdf",
    spec_json: "{}",
    is_active: true,
  },
];

/** Cron strings as the picker stores them (UTC, seconds first). */
function cron(spec: Parameters<typeof buildScheduleCron>[0]): string {
  const r = buildScheduleCron(spec, localUtcOffsetMinutes());
  return r.ok ? r.cron : "0 0 7 * * *";
}

const SCHEDULES = [
  {
    id: 1,
    user_id: 7,
    template_id: 3,
    cron_expr: cron({ frequency: "monthly", time: "07:00", weekday: 1, monthDay: 1 }),
    export_format: "pdf",
    enabled: true,
    next_run_at: at(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1), 7),
    last_run_at: at(new Date(new Date().getFullYear(), new Date().getMonth(), 1), 7),
  },
  {
    id: 2,
    user_id: 7,
    template_id: 2,
    cron_expr: cron({ frequency: "weekly", time: "06:00", weekday: 1, monthDay: 1 }),
    export_format: "xlsx",
    enabled: false,
    next_run_at: at(daysAgo(-3), 6),
    last_run_at: null,
  },
];

const RUNS = [
  run(31, 1, 3, "success", "pdf", 2, 182_400),
  run(30, null, 1, "success", "pdf", 5, 96_200),
  run(29, 2, 2, "failed", "xlsx", 9, null, "Aucun OT ouvert pour ce périmètre."),
  run(28, null, 2, "success", "xlsx", 12, 44_900),
];

function run(
  id: number,
  schedule: number | null,
  template: number,
  status: string,
  format: string,
  ago: number,
  bytes: number | null,
  error: string | null = null,
) {
  const started = at(daysAgo(ago), 7, 2);
  return {
    id,
    schedule_id: schedule,
    template_id: template,
    user_id: 7,
    status,
    export_format: format,
    artifact_path: bytes ? `/reports/run-${id}.${format}` : null,
    byte_size: bytes,
    error_message: error,
    started_at: started,
    finished_at: at(daysAgo(ago), 7, 3),
    has_downloadable_artifact: bytes != null,
  };
}

export const ANALYTICS_ANSWERS: Record<string, (args: Args) => unknown> = {
  ...RAMS_ANSWERS,
  // Personnel availability (its filter bar has no search box, like the dashboards): empty answers.
  list_availability_calendar: () => [],
  list_team_capacity_summary: () => [],
  list_certification_expiry_drilldown: () => [],
  list_personnel_availability_blocks: () => [],
  get_analytics_executive_dashboard: executiveDashboard,
  // No saved layout: the screen uses the role default.
  get_analytics_dashboard_layout: () => {
    throw { code: "NOT_FOUND", message: "no saved layout" };
  },
  save_analytics_dashboard_layout: () => null,
  list_org_tree: () => [
    orgNode(1, "ROU", "Usine de Rouiba", null, "/1/"),
    orgNode(2, "ROU-MEC", "Atelier mécanique", 1, "/1/2/"),
    orgNode(3, "ROU-UTI", "Utilités", 1, "/1/3/"),
    orgNode(4, "ORN", "Dépôt d'Oran", null, "/4/"),
  ],
  list_report_templates: () => TEMPLATES,
  list_my_report_schedules: () => SCHEDULES,
  list_my_report_runs: () => RUNS,
  upsert_my_report_schedule: () => SCHEDULES[0],
  delete_my_report_schedule: () => null,
};
