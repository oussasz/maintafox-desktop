// DESIGN PREVIEW ONLY: stand-in answers for the Planification screen (see main.tsx).
type Args = Record<string, unknown> | undefined;
type Answer = (args: Args) => unknown;

const NOW = new Date();
function at(days: number, hour = 8): string {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

const TEAMS = [
  { id: 1, code: "MEC-A", name: "Équipe mécanique A" },
  { id: 2, code: "ELE-B", name: "Équipe électricité B" },
  { id: 3, code: "INS-C", name: "Équipe instrumentation C" },
];

function team(t: { id: number; code: string; name: string }) {
  return {
    id: t.id,
    entity_sync_id: `team-${t.id}`,
    code: t.code,
    name: t.name,
    team_type: "maintenance",
    status: "active",
    primary_node_id: 3,
    node_name: "Station de pompage",
    node_code: "SP",
    description: null,
    icon_key: null,
    accent_color: null,
  };
}

function candidate(id: number, f: Record<string, unknown>) {
  return {
    id,
    source_type: "work_order",
    source_id: id,
    source_di_id: null,
    readiness_status: "ready",
    readiness_score: 100,
    priority_id: 2,
    required_skill_set_json: null,
    required_parts_ready: 1,
    permit_status: "not_required",
    shutdown_requirement: null,
    prerequisite_status: "ok",
    estimated_duration_hours: 4,
    planned_crew_size: 2,
    assigned_personnel_id: null,
    assigned_team_id: null,
    window_start: null,
    window_end: null,
    suggested_assignees_json: null,
    availability_conflict_count: 0,
    skill_match_score: null,
    estimated_labor_cost_range_json: null,
    blocking_flags_json: null,
    open_work_count: null,
    next_available_window: null,
    estimated_assignment_risk: null,
    risk_reason_codes_json: null,
    row_version: 1,
    created_at: at(-3),
    updated_at: at(-1),
    source_code: `OT-2026-${String(100 + id).padStart(4, "0")}`,
    source_title: "",
    assigned_team_label: null,
    assigned_personnel_name: null,
    priority_label: "Normale",
    ...f,
  };
}

const CANDIDATES = [
  candidate(1, {
    source_title: "Remplacement garniture mécanique pompe de reprise",
    priority_label: "Urgente",
    estimated_duration_hours: 6,
  }),
  candidate(2, {
    source_title: "Graissage roulements moteur concasseur primaire",
    source_type: "pm_occurrence",
    estimated_duration_hours: 2,
    planned_crew_size: 1,
  }),
  candidate(3, {
    source_title: "Contrôle vibratoire ventilateur de tirage",
    priority_label: "Haute",
    estimated_duration_hours: 3,
  }),
  candidate(4, {
    source_title: "Remplacement du variateur de la pompe P-204",
    readiness_status: "blocked",
    readiness_score: 40,
    required_parts_ready: 0,
    permit_status: "pending",
    estimated_duration_hours: 8,
    priority_label: "Haute",
  }),
  candidate(5, {
    source_title: "Révision réducteur convoyeur à bande CV-02",
    readiness_status: "blocked",
    readiness_score: 60,
    prerequisite_status: "missing",
    estimated_duration_hours: 12,
  }),
];

function commitment(
  id: number,
  candId: number,
  teamId: number,
  start: number,
  end: number,
  f = {},
) {
  return {
    id,
    schedule_candidate_id: candId,
    source_type: "work_order",
    source_id: candId,
    schedule_period_start: at(0),
    schedule_period_end: at(14),
    committed_start: at(start, 8),
    committed_end: at(end, 16),
    assigned_team_id: teamId,
    assigned_personnel_id: null,
    committed_by_id: 7,
    frozen_at: null,
    estimated_labor_cost: null,
    budget_threshold: null,
    cost_variance_warning: 0,
    has_blocking_conflict: 0,
    conflict_reasons_json: null,
    status: "committed",
    status_reason: null,
    status_changed_at: null,
    nearest_feasible_window: null,
    planned_labor_hours: 12,
    planned_person_hours: 6,
    row_version: 1,
    created_at: at(-2),
    updated_at: at(-1),
    source_code: `OT-2026-${String(100 + candId).padStart(4, "0")}`,
    source_title: CANDIDATES[candId - 1]?.source_title ?? "",
    assigned_team_label: TEAMS.find((t) => t.id === teamId)?.name ?? null,
    assigned_personnel_name: null,
    ...f,
  };
}

const COMMITMENTS = [
  commitment(1, 1, 1, 1, 2),
  commitment(2, 2, 2, 0, 0),
  commitment(3, 3, 1, 3, 4, { has_blocking_conflict: 1 }),
  commitment(4, 4, 3, 2, 5),
];

function capacityRows() {
  const rows: unknown[] = [];
  for (const t of TEAMS) {
    for (let d = 0; d < 14; d++) {
      const dow = new Date(NOW.getTime() + d * 86_400_000).getDay();
      const off = dow === 5 || dow === 6;
      const available = off ? 0 : 16;
      const committed = off ? 0 : ([6, 14, 9, 18, 4][(d + t.id) % 5] ?? 8);
      rows.push({
        team_id: t.id,
        work_date: at(d).slice(0, 10),
        available_hours: available,
        overtime_hours: 0,
        committed_hours: committed,
        utilization_ratio: available > 0 ? committed / available : null,
        basis: off ? "rest_day" : "roster",
        work_windows: [],
        unwindowed_hours: 0,
      });
    }
  }
  return rows;
}

export const PLANNING_ANSWERS: Record<string, Answer> = {
  list_active_teams: () => TEAMS.map(team),
  list_crews_without_planning_site: () => [],
  list_personnel_reference_options: () => ({
    employment_statuses: [],
    employment_types: [],
    absence_types: [],
    position_categories: [],
  }),
  list_personnel: () => ({ items: [], total: 0 }),
  refresh_schedule_candidates: () => ({
    inserted_count: 0,
    updated_count: 0,
    evaluated_count: CANDIDATES.length,
    ready_count: 3,
    blocked_count: 2,
  }),
  get_schedule_backlog_snapshot: (args?: Record<string, unknown>) => ({
    as_of: at(0),
    candidate_count: CANDIDATES.length,
    ready_count: 3,
    blocked_count: 2,
    candidates:
      (args?.["filter"] as { readiness_status?: string } | undefined)?.readiness_status ===
      "blocked"
        ? CANDIDATES.filter((c) => c.readiness_status === "blocked")
        : CANDIDATES,
    conflict_summary: [
      {
        candidate_id: 4,
        blocker_codes: ["missing_critical_part", "permit_not_ready"],
        blocker_dimensions: ["parts", "permit"],
        readiness_status: "blocked",
        readiness_score: 40,
        reasons: [],
      },
      {
        candidate_id: 5,
        blocker_codes: ["prerequisite_incomplete"],
        blocker_dimensions: ["prerequisites"],
        readiness_status: "blocked",
        readiness_score: 60,
        reasons: [],
      },
    ],
    derivation_rules: [],
  }),
  list_planning_windows: () => [
    {
      id: 1,
      entity_id: 3,
      equipment_id: null,
      window_type: "shutdown",
      start_datetime: at(6, 6),
      end_datetime: at(8, 18),
      is_locked: 1,
      lock_reason: "Arrêt annuel",
      scope_review_required: 0,
      row_version: 1,
      created_at: at(-10),
      updated_at: at(-10),
      entity_name: "Station de pompage",
      equipment_code: null,
      equipment_name: null,
    },
  ],
  list_schedule_break_ins: () => [],
  list_schedule_commitments: () => COMMITMENTS,
  list_capacity_rules: () => [],
  list_team_capacity_load: () => capacityRows(),
  get_planning_kpis: () => ({
    weeks: [
      {
        weekly_schedule_id: 1,
        site_id: 3,
        site_name: "Station de pompage",
        week_start: at(-14).slice(0, 10),
        week_end: at(-8).slice(0, 10),
        status: "frozen",
        awaiting_approval: false,
        reopened: false,
        baseline_no: 1,
        baseline_jobs: 9,
        baseline_hours: 120,
        baseline_released_jobs: 1,
        done_hours: 104,
        compliance_pct: 87,
        break_in_jobs: 1,
        break_in_hours: 6,
        break_in_pct: 5,
        displaced_jobs: 1,
        available_hours: 180,
        overtime_hours: 4,
        loading_pct: 67,
      },
    ],
    totals: {
      weeks: 8,
      weeks_judged: 7,
      weeks_awaiting_approval: 0,
      weeks_reopened: 1,
      weeks_not_frozen: 1,
      baseline_hours: 940,
      baseline_released_jobs: 4,
      judged_baseline_hours: 820,
      done_hours: 702,
      compliance_pct: 86,
      break_in_hours: 38,
      break_in_pct: 4,
      displaced_jobs: 6,
      available_hours: 1320,
      overtime_hours: 20,
      loading_pct: 71,
    },
  }),
  get_planning_gantt_snapshot: () => ({
    period_start: at(0),
    period_end: at(14),
    commitments: COMMITMENTS,
    locked_windows: [],
    capacity: capacityRows(),
    assignee_lanes: [],
    crew_lanes: TEAMS.map((t) => ({
      team_id: t.id,
      team_code: t.code,
      team_name: t.name,
      commitments_json: JSON.stringify(COMMITMENTS.filter((c) => c.assigned_team_id === t.id)),
    })),
    proposed_work_orders: [
      {
        work_order_id: 9,
        code: "OT-2026-0109",
        title: "Nettoyage échangeur thermique",
        planned_start: at(4, 8),
        planned_end: at(4, 16),
        assigned_team_id: 2,
        assigned_team_name: TEAMS[1]?.name ?? null,
        equipment_label: "ECH-12 — Échangeur de refroidissement",
      },
    ],
    rest_days: Array.from({ length: 14 }, (_, d) => new Date(NOW.getTime() + d * 86_400_000))
      .filter((day) => day.getDay() === 5 || day.getDay() === 6)
      .map((day) => day.toISOString().slice(0, 10)),
  }),
  list_org_tree: () => [
    orgRow(1, "USINE", "Usine de Bordj", null, 0, "plant", false, 2),
    orgRow(3, "SP", "Station de pompage", 1, 1, "site", true, 0),
    orgRow(4, "CONC", "Atelier de concassage", 1, 1, "site", true, 0),
  ],
  get_weekly_schedule: (args) => weeklyView(Number(args?.["siteId"] ?? 3)),
};

function orgRow(
  id: number,
  code: string,
  name: string,
  parent: number | null,
  depth: number,
  type: string,
  ownsWork: boolean,
  children: number,
) {
  return {
    node: {
      id,
      entity_sync_id: `org-${id}`,
      code,
      name,
      node_type_id: ownsWork ? 2 : 1,
      parent_id: parent,
      ancestor_path: parent ? `/1/${id}/` : `/${id}/`,
      depth,
      description: null,
      cost_center_code: null,
      external_reference: null,
      status: "active",
      effective_from: null,
      effective_to: null,
      erp_reference: null,
      notes: null,
      created_at: at(-200),
      updated_at: at(-100),
      deleted_at: null,
      row_version: 1,
      origin_machine_id: null,
      last_synced_checkpoint: null,
      structure_model_id: 1,
      origin_node_id: null,
    },
    node_type_code: type,
    node_type_label: ownsWork ? "Site" : "Usine",
    can_host_assets: true,
    can_own_work: ownsWork,
    can_carry_cost_center: false,
    can_aggregate_kpis: true,
    can_receive_permits: true,
    child_count: children,
  };
}

function weeklyView(siteId: number) {
  const monday = new Date(NOW);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const day = (n: number) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  return {
    week: {
      entity_id: siteId,
      week_start: day(0),
      week_end: day(6),
      working_days: [0, 1, 2, 3, 4].map(day),
      last_working_day: day(4),
    },
    site_name: "Station de pompage",
    schedule: null,
    awaiting_approval: false,
    freeze_due_at: at(4, 12),
    crews: TEAMS.map((t) => ({ team_id: t.id, team_code: t.code, team_name: t.name })),
    commitments: COMMITMENTS,
    events: [],
  };
}
