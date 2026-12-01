// DESIGN PREVIEW ONLY (rams-preview.html): stand-in answers of the reliability commands, so the
// real RAMS screens can be looked at in a browser. Never built into the app.

const NOW = new Date();
const iso = (d: Date) => d.toISOString();
const monthsAgo = (m: number) => {
  const d = new Date(NOW);
  d.setMonth(d.getMonth() - m);
  return d;
};
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

const CLASSES = [
  { id: 1, label: "Pompes centrifuges", depth: 0 },
  { id: 2, label: "Compresseurs d'air", depth: 0 },
  { id: 3, label: "Convoyeurs à bande", depth: 0 },
  { id: 4, label: "Moteurs électriques", depth: 0 },
];
const SITES = [
  { id: 10, label: "Usine de Rouiba", depth: 0 },
  { id: 11, label: "Ligne embouteillage", depth: 1 },
  { id: 12, label: "Utilités", depth: 1 },
];

interface Asset {
  id: number;
  code: string;
  name: string;
  classId: number;
  failures: number;
  downtime: number;
  cost: number | null;
  quality: string;
}

const ASSETS: Asset[] = [
  {
    id: 1,
    code: "P-101",
    name: "Pompe alimentation chaudière",
    classId: 1,
    failures: 9,
    downtime: 142,
    cost: 1_240_000,
    quality: "complete",
  },
  {
    id: 2,
    code: "C-201",
    name: "Compresseur vis n°1",
    classId: 2,
    failures: 7,
    downtime: 118,
    cost: 2_310_000,
    quality: "to_check",
  },
  {
    id: 3,
    code: "CV-301",
    name: "Convoyeur sortie four",
    classId: 3,
    failures: 12,
    downtime: 96,
    cost: 640_000,
    quality: "complete",
  },
  {
    id: 4,
    code: "P-102",
    name: "Pompe eau de refroidissement",
    classId: 1,
    failures: 6,
    downtime: 71,
    cost: 520_000,
    quality: "complete",
  },
  {
    id: 5,
    code: "M-401",
    name: "Moteur broyeur",
    classId: 4,
    failures: 3,
    downtime: 64,
    cost: 980_000,
    quality: "no_operating_hours",
  },
  {
    id: 6,
    code: "C-202",
    name: "Compresseur vis n°2",
    classId: 2,
    failures: 4,
    downtime: 52,
    cost: 760_000,
    quality: "complete",
  },
  {
    id: 7,
    code: "P-103",
    name: "Pompe de relevage",
    classId: 1,
    failures: 5,
    downtime: 38,
    cost: 210_000,
    quality: "to_check",
  },
  {
    id: 8,
    code: "CV-302",
    name: "Convoyeur palettiseur",
    classId: 3,
    failures: 6,
    downtime: 31,
    cost: 180_000,
    quality: "complete",
  },
  {
    id: 9,
    code: "P-104",
    name: "Pompe doseuse chlore",
    classId: 1,
    failures: 4,
    downtime: 22,
    cost: 95_000,
    quality: "complete",
  },
  {
    id: 10,
    code: "M-402",
    name: "Moteur ventilateur",
    classId: 4,
    failures: 2,
    downtime: 18,
    cost: 140_000,
    quality: "complete",
  },
  {
    id: 11,
    code: "CV-303",
    name: "Convoyeur à rouleaux",
    classId: 3,
    failures: 3,
    downtime: 14,
    cost: 60_000,
    quality: "to_check",
  },
  {
    id: 12,
    code: "P-105",
    name: "Pompe de transfert",
    classId: 1,
    failures: 2,
    downtime: 11,
    cost: null,
    quality: "no_operating_hours",
  },
  {
    id: 13,
    code: "C-203",
    name: "Compresseur secours",
    classId: 2,
    failures: 1,
    downtime: 6,
    cost: 40_000,
    quality: "complete",
  },
  {
    id: 14,
    code: "M-403",
    name: "Moteur pompe incendie",
    classId: 4,
    failures: 1,
    downtime: 3,
    cost: null,
    quality: "complete",
  },
];
const TOTAL_DOWNTIME = ASSETS.reduce((s, a) => s + a.downtime, 0);
const HOURS_PER_ASSET = 8760;

const className = (id: number) => CLASSES.find((c) => c.id === id)?.label ?? null;

function row(a: Asset) {
  const mtbf = a.failures > 0 ? HOURS_PER_ASSET / a.failures : null;
  return {
    equipment_id: a.id,
    asset_code: a.code,
    asset_name: a.name,
    class_id: a.classId,
    class_name: className(a.classId),
    failures: a.failures,
    downtime_hours: a.downtime,
    downtime_share: a.downtime / TOTAL_DOWNTIME,
    mtbf_hours: mtbf,
    mttr_hours: a.failures > 0 ? a.downtime / a.failures : null,
    failure_cost: a.cost,
    time_basis: "calendar",
    data_quality: a.quality,
    records_to_check: a.quality === "complete" ? 0 : 2,
    last_study_id: a.id === 1 ? 1 : a.id === 2 ? 2 : null,
    last_study_title: a.id === 1 ? "Pompes chaudière — usure garnitures" : null,
    last_study_updated_at: a.id <= 2 ? iso(daysAgo(6)) : null,
  };
}

type Args = Record<string, unknown> | undefined;

function fleetView(args: Args) {
  const f = (args?.["filter"] ?? {}) as {
    equipment_class_id?: number | null;
    limit?: number | null;
    offset?: number | null;
    sort_by?: string | null;
    sort_desc?: boolean | null;
    period_start?: string;
    period_end?: string;
  };
  let rows = ASSETS.filter(
    (a) => f.equipment_class_id == null || a.classId === f.equipment_class_id,
  ).map(row);
  const key = f.sort_by ?? "downtime";
  const pick = (r: ReturnType<typeof row>) =>
    key === "failures"
      ? r.failures
      : key === "cost"
        ? (r.failure_cost ?? -1)
        : key === "mtbf"
          ? (r.mtbf_hours ?? 1e12)
          : r.downtime_hours;
  const desc = f.sort_desc ?? key !== "mtbf";
  rows = rows.sort((a, b) => (desc ? pick(b) - pick(a) : pick(a) - pick(b)));
  const offset = f.offset ?? 0;
  const limit = f.limit ?? 50;
  const failures = rows.reduce((s, r) => s + r.failures, 0);
  const downtime = rows.reduce((s, r) => s + r.downtime_hours, 0);
  const exposure = rows.length * HOURS_PER_ASSET;
  return {
    period_start: f.period_start ?? iso(monthsAgo(12)),
    period_end: f.period_end ?? iso(NOW),
    kpis: {
      period_start: f.period_start ?? iso(monthsAgo(12)),
      period_end: f.period_end ?? iso(NOW),
      window_too_short: false,
      equipment_count: rows.length,
      failure_count: failures,
      downtime_hours: downtime,
      exposure_hours: exposure,
      availability_operational: 1 - downtime / exposure,
      mtbf_hours: exposure / Math.max(1, failures),
      eligible_failure_count: failures,
      mtbf_excluded_missing_date: 0,
      mtbf_excluded_outside_service: 0,
      mttr_hours: downtime / Math.max(1, failures),
      restore_count: failures,
      restore_excluded_missing_failed_at: 0,
      restore_excluded_missing_restored_at: 1,
      restore_excluded_inconsistent: 0,
      mean_active_repair_hours: 5.4,
      active_repair_count: failures - 3,
      repair_excluded_missing_hours: 3,
      data_quality: 0.82,
      records_complete: Math.round(failures * 0.82),
      records_missing_mode: 4,
      records_missing_cause: 7,
      records_missing_mechanism: 9,
      operating_basis_count: 0,
      calendar_basis_count: rows.length,
    },
    rows: rows.slice(offset, offset + limit),
    total_rows: rows.length,
    org_nodes: SITES,
    equipment_classes: CLASSES,
  };
}

function study(id: number) {
  const base = {
    failure_mode_id: null,
    failure_mode_code: null,
    failure_mode_label: null,
    time_basis: "auto",
    competing_modes: "ignore",
    mission_hours: null,
    planned_cost: null,
    failure_cost: null,
    cost_currency_code: "DZD",
    pm_plan_id: null,
    status: "active",
    created_by_name: "Brahimi O.",
    row_version: 1,
    created_at: iso(daysAgo(20)),
    period_start: iso(monthsAgo(24)),
    period_end: iso(NOW),
  };
  const asset = (a: Asset) => ({
    equipment_id: a.id,
    asset_code: a.code,
    asset_name: a.name,
    class_id: a.classId,
    class_name: className(a.classId),
  });
  if (id === 2)
    return {
      ...base,
      id: 2,
      title: "Compresseurs — AMDEC",
      method: "fmeca",
      assets: [asset(ASSETS[1]!), asset(ASSETS[5]!)],
      decision_count: 2,
      updated_at: iso(daysAgo(6)),
    };
  if (id === 3)
    return {
      ...base,
      id: 3,
      title: "Convoyeurs ligne embouteillage",
      method: null,
      assets: [asset(ASSETS[2]!), asset(ASSETS[7]!)],
      decision_count: 0,
      updated_at: iso(daysAgo(30)),
    };
  return {
    ...base,
    id,
    title: "Pompes chaudière — usure garnitures",
    method: "weibull",
    failure_mode_id: 5,
    failure_mode_code: "ELP",
    failure_mode_label: "Fuite externe",
    assets: [asset(ASSETS[0]!), asset(ASSETS[3]!)],
    decision_count: 1,
    updated_at: iso(daysAgo(6)),
  };
}

const FAILURE_AGES = [420, 760, 980, 1150, 1310, 1490, 1680, 1820, 2050, 2330, 2610, 3020];

function dataset(args: Args) {
  const id = Number(args?.["studyId"] ?? 1);
  const s = study(id);
  const records: Record<string, unknown>[] = FAILURE_AGES.map((age, i) => ({
    key: `wo-${100 + i}`,
    kind: "failure",
    equipment_id: i % 2 === 0 ? 1 : 4,
    asset_code: i % 2 === 0 ? "P-101" : "P-102",
    failure_event_id: null,
    work_order_id: 100 + i,
    work_order_code: `OT-2026-${String(140 + i * 7).padStart(4, "0")}`,
    di_id: null,
    di_code: null,
    event_at: iso(daysAgo(700 - i * 55)),
    event_time_source: "repair_start",
    restored_at: iso(daysAgo(700 - i * 55 - 1)),
    age_hours: age,
    included: true,
    state_reason: null,
    analyst_note: null,
    failure_mode_code: "ELP",
    failure_mode_label: "Fuite externe",
    failure_cause_label: i % 3 === 0 ? "Usure" : "Défaut de montage",
    failure_mechanism_label: "Usure garniture mécanique",
    cause_not_determined: false,
    downtime_hours: 6 + (i % 4) * 3,
    flags: [],
    di_at: null,
    di_lead_hours: null,
  }));
  records.push(
    ...[1, 4].map((eq) => ({
      ...records[0]!,
      key: `susp-${eq}`,
      kind: "end_of_period",
      equipment_id: eq,
      asset_code: eq === 1 ? "P-101" : "P-102",
      work_order_id: null,
      work_order_code: null,
      event_at: iso(NOW),
      age_hours: 900 + eq * 100,
      failure_mode_code: null,
      failure_mode_label: null,
      failure_cause_label: null,
      failure_mechanism_label: null,
      downtime_hours: null,
    })),
  );
  return {
    study: s,
    effective_time_basis: "calendar",
    clocks: s.assets.map((a) => ({
      equipment_id: a.equipment_id,
      asset_code: a.asset_code,
      source: "calendar",
      coverage: 0,
      period_hours: 17_520,
      calendar_hours: 17_520,
    })),
    records,
    checks: [
      {
        kind: "cause_missing",
        severity: "warning",
        record_key: "wo-103",
        equipment_id: 4,
        asset_code: "P-102",
        work_order_id: 103,
        work_order_code: "OT-2026-0161",
        di_code: null,
        hours: null,
        count: null,
        coverage: null,
      },
    ],
    failures_used: FAILURE_AGES.length,
    suspensions_used: 2,
    excluded: 0,
    history: [],
  };
}

function lifeAnalysis() {
  const beta = 2.3;
  const eta = 1800;
  const F = (t: number) => 1 - Math.exp(-((t / eta) ** beta));
  const n = FAILURE_AGES.length;
  const times = Array.from({ length: 40 }, (_, i) => 50 + i * 100);
  return {
    effective_time_basis: "calendar",
    n_failures: n,
    n_suspensions: 2,
    min_failures: 3,
    fit: {
      beta,
      eta,
      confidence: 0.9,
      beta_lower: 1.6,
      beta_upper: 3.2,
      eta_lower: 1480,
      eta_upper: 2190,
      b10: eta * (-Math.log(0.9)) ** (1 / beta),
      b10_lower: 520,
      b10_upper: 1010,
      mean_life: 1595,
      median_life: 1535,
      rho: 0.982,
      pattern: "wear_out",
    },
    fit_issue: null,
    plot_points: FAILURE_AGES.map((t, i) => ({
      time: t,
      median_rank: (i + 1 - 0.3) / (n + 2 + 0.4),
    })),
    band: times.map((t) => ({
      time: t,
      unreliability: F(t),
      lower: Math.max(0.0005, F(t) * 0.7),
      upper: Math.min(0.9995, F(t) * 1.25),
    })),
    curve: times.map((t) => ({
      time: t,
      reliability: 1 - F(t),
      hazard: (beta / eta) * (t / eta) ** (beta - 1),
    })),
    cost: {
      planned_cost: 45_000,
      failure_cost: 240_000,
      run_to_failure: { interval: null, cost_rate: 150, annual_cost: 1_314_000 },
      current: { interval: 2000, cost_rate: 118, annual_cost: 1_033_680 },
      proposed: { interval: 1100, cost_rate: 96, annual_cost: 840_960 },
      rejection: null,
      saving_vs_run_to_failure: 0.36,
      annual_saving_vs_current: 192_720,
      curve: Array.from({ length: 30 }, (_, i) => {
        const T = 200 + i * 100;
        return { interval: T, cost_rate: 96 + ((T - 1100) / 400) ** 2 * 8 };
      }),
    },
    cost_source: "study",
    cost_currency_code: "DZD",
    cost_class_id: 1,
    cost_class_name: "Pompes centrifuges",
    pm_plans: [],
    selected_pm_plan_id: null,
    operating_hours_per_year: 8760,
    asset_count: 2,
    operating_ratio: 1,
  };
}

function decisions(studyId: number) {
  const evidence = {
    time_basis: "calendar",
    n_failures: 12,
    n_suspensions: 2,
    beta: 2.3,
    eta: 1800,
    beta_lower: 1.6,
    beta_upper: 3.2,
    b10: 677,
    mean_life: 1595,
    rho: 0.98,
    pattern: "wear_out",
    optimal_interval: 1100,
    current_interval: 2000,
    proposed_cost_rate: 96,
    current_cost_rate: 118,
    run_to_failure_cost_rate: 150,
    annual_saving_vs_current: 192_720,
    planned_cost: 45_000,
    failure_cost: 240_000,
    currency_code: "DZD",
    operating_ratio: 1,
    study_period_start: iso(monthsAgo(24)),
    study_period_end: iso(NOW),
    fmeca_mode_label: null,
    rpn: null,
    rcm_tactic: null,
  };
  const base = {
    study_id: studyId,
    equipment_id: 1,
    asset_code: "P-101",
    pm_plan_id: 3,
    pm_plan_code: "MP-0042",
    proposed_interval_hours: 1100,
    proposed_trigger_interval_value: null,
    proposed_trigger_interval_unit: null,
    wo_type_code: null,
    justification: "Usure des garnitures (β = 2,3)",
    fmeca_item_id: null,
    rcm_decision_id: null,
    evidence,
    approver_id: 2,
    approver_name: "Kaci M.",
    proposed_by_id: 1,
    proposed_by_name: "Brahimi O.",
    decided_by_id: null,
    self_approved: false,
    site_allows_self_approval: false,
    decided_by_name: null,
    decided_at: null,
    decision_note: null,
    applied_at: null,
    linked_pm_plan_id: null,
    linked_pm_plan_version_id: null,
    linked_pm_version_no: null,
    linked_work_order_id: null,
    linked_work_order_code: null,
    effect: {
      state: "not_applied",
      mtbf_before: null,
      mtbf_after: null,
      after_is_lower_bound: false,
      change: null,
      failures_after: 0,
      hours_after: 0,
    },
    row_version: 1,
  };
  if (studyId === 1)
    return [
      {
        ...base,
        id: 11,
        title: "Remplacer les garnitures P-101 toutes les 1 100 h",
        action_kind: "pm_interval",
        status: "proposed",
        proposed_at: iso(daysAgo(3)),
      },
    ];
  if (studyId === 2)
    return [
      {
        ...base,
        id: 21,
        title: "Contrôle vibratoire mensuel C-201",
        action_kind: "one_off_wo",
        pm_plan_id: null,
        pm_plan_code: null,
        proposed_interval_hours: null,
        asset_code: "C-201",
        wo_type_code: "INSP",
        status: "applied",
        decided_by_name: "Kaci M.",
        proposed_at: iso(daysAgo(20)),
      },
      {
        ...base,
        id: 22,
        title: "Plan MP compresseur : 2 000 h → 1 500 h",
        action_kind: "pm_interval",
        pm_plan_code: "MP-0051",
        proposed_interval_hours: 1500,
        asset_code: "C-202",
        status: "approved",
        decided_by_name: "Kaci M.",
        proposed_at: iso(daysAgo(12)),
      },
    ];
  return [];
}

const MODES = [
  {
    id: 5,
    hierarchy_id: 1,
    parent_id: null,
    code: "ELP",
    label: "Fuite externe",
    code_type: "mode",
    is_active: true,
  },
  {
    id: 6,
    hierarchy_id: 1,
    parent_id: null,
    code: "VIB",
    label: "Vibration",
    code_type: "mode",
    is_active: true,
  },
  {
    id: 7,
    hierarchy_id: 1,
    parent_id: null,
    code: "FTS",
    label: "Refus de démarrer",
    code_type: "mode",
    is_active: true,
  },
];

export const RAMS_ANSWERS: Record<string, (args: Args) => unknown> = {
  get_reliability_fleet_view: fleetView,
  list_reliability_studies: () => [study(1), study(2), study(3)],
  get_reliability_study_dataset: dataset,
  get_reliability_study_life_analysis: lifeAnalysis,
  list_reliability_study_decisions: (args) => decisions(Number(args?.["studyId"] ?? 0)),
  list_reliability_decision_approvers: () => [],
  list_failure_hierarchies: () => [{ id: 1, code: "ISO14224", name: "ISO 14224", is_active: true }],
  list_failure_codes: () => MODES,
  create_reliability_study: (args) => ({
    ...study(4),
    title: String((args?.["input"] as { title?: string })?.title ?? "Nouvelle étude"),
  }),
  get_asset_by_id: (args) => {
    const a = ASSETS.find((x) => x.id === Number(args?.["assetId"])) ?? ASSETS[0]!;
    return {
      id: a.id,
      asset_code: a.code,
      asset_name: a.name,
      class_id: a.classId,
      class_name: className(a.classId),
    };
  },
  "plugin:event|listen": () => 0,
  "plugin:event|unlisten": () => null,
};
