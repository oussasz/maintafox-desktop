// DESIGN PREVIEW ONLY (rams-preview.html): stand-in answers of the reliability commands, so the
// real RAMS screens can be looked at in a browser. Never built into the app.

import { AVAILABILITY_ANSWERS, saveAvailability, savedAvailability } from "./availability-sample";
import { SIF_ANSWERS, saveSif, savedSif } from "./sif-sample";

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

/** Days observed of the equipment entered during the period (the others: the whole period). */
const OBSERVED_DAYS: Record<number, number> = { 7: 200, 13: 40 };

/** The observed part of the period (`study::observation`): P-103 opened by a failure, C-203 new. */
function observedOf(a: Asset) {
  const days = OBSERVED_DAYS[a.id];
  const tooShort = days != null && days < 90;
  return {
    since: days == null ? null : iso(daysAgo(days)),
    hours: days == null ? HOURS_PER_ASSET : days * 24,
    mtbf_failures: a.id === 7 ? a.failures - 1 : a.failures,
    too_short: tooShort,
    rates_available_from: tooShort ? iso(daysAgo(days - 90)) : null,
    commissioning_missing: days != null,
  };
}

function row(a: Asset) {
  const observed = observedOf(a);
  const mtbf =
    !observed.too_short && observed.mtbf_failures > 0
      ? observed.hours / observed.mtbf_failures
      : null;
  return {
    equipment_id: a.id,
    asset_code: a.code,
    asset_name: a.name,
    class_id: a.classId,
    class_name: className(a.classId),
    failures: a.failures,
    observed,
    downtime_hours: a.downtime,
    downtime_share: a.downtime / TOTAL_DOWNTIME,
    mtbf_hours: mtbf,
    mttr_hours: !observed.too_short && a.failures > 0 ? a.downtime / a.failures : null,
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
  const exposure = rows.reduce((s, r) => s + r.observed.hours, 0);
  const counted = rows.reduce((s, r) => s + r.observed.mtbf_failures, 0);
  // A record is complete with its mode and its cause: complete + missing mode + missing cause = all.
  const missingMode = Math.round(failures * 0.06);
  const missingCause = Math.round(failures * 0.12);
  const complete = failures - missingMode - missingCause;
  return {
    period_start: f.period_start ?? iso(monthsAgo(12)),
    period_end: f.period_end ?? iso(NOW),
    kpis: {
      period_start: f.period_start ?? iso(monthsAgo(12)),
      period_end: f.period_end ?? iso(NOW),
      window_too_short: false,
      observation_too_short: false,
      rates_available_from: null,
      partly_observed_count: rows.filter((r) => r.observed.since != null).length,
      equipment_count: rows.length,
      failure_count: failures,
      downtime_hours: downtime,
      exposure_hours: exposure,
      availability_operational: 1 - downtime / exposure,
      mtbf_hours: exposure / Math.max(1, counted),
      eligible_failure_count: counted,
      mtbf_excluded_opening: failures - counted,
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
      data_quality: failures > 0 ? complete / failures : null,
      records_complete: complete,
      records_missing_mode: missingMode,
      records_missing_cause: missingCause,
      records_missing_mechanism: Math.round(failures * 0.15),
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
      run_to_failure: { interval: null, cost_rate: 150, annual_cost: 2_628_000 },
      current: { interval: 2000, cost_rate: 118, annual_cost: 2_067_360 },
      proposed: { interval: 1100, cost_rate: 96, annual_cost: 1_681_920 },
      rejection: null,
      saving_vs_run_to_failure: 0.36,
      annual_saving_vs_current: 385_440,
      curve: Array.from({ length: 30 }, (_, i) => {
        const T = 200 + i * 100;
        return { interval: T, cost_rate: 96 + 22 * ((T - 1100) / 900) ** 2 };
      }),
    },
    cost_source: "study",
    cost_currency_code: "DZD",
    cost_class_id: 1,
    cost_class_name: "Pompes centrifuges",
    // The current 2 000 h interval comes from this plan: without it the app shows no "Actuel" row.
    pm_plans: [
      {
        pm_plan_id: 3,
        code: "MP-0042",
        title: "Remplacement des garnitures",
        equipment_id: 1,
        asset_code: "P-101",
        strategy_type: "fixed",
        interval_value: 2000,
        interval_unit: "hour",
        interval_hours: 2000,
        interval_note: null,
      },
    ],
    selected_pm_plan_id: 3,
    operating_hours_per_year: 2 * 8760,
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
    annual_saving_vs_current: 385_440,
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

// ── FMECA / RCM / system model / data quality (steps 3–5 and the quality page) ──────────────

const lvl = (score: number, fr: string, en: string, extra: Record<string, unknown> = {}) => ({
  score,
  label_fr: fr,
  label_en: en,
  ...extra,
});

const SCALES = {
  version: 1,
  review: null,
  severity: [
    lvl(1, "Négligeable", "Negligible", { consequence: "non_operational" }),
    lvl(3, "Mineure", "Minor", { consequence: "non_operational" }),
    lvl(5, "Modérée", "Moderate", { consequence: "operational" }),
    lvl(7, "Majeure", "Major", { consequence: "operational" }),
    lvl(9, "Critique", "Critical", { consequence: "safety" }),
  ],
  occurrence: [
    lvl(1, "Très rare", "Very rare", { min_per_year: 0 }),
    lvl(3, "Rare", "Rare", { min_per_year: 0.2 }),
    lvl(5, "Occasionnelle", "Occasional", { min_per_year: 1 }),
    lvl(7, "Fréquente", "Frequent", { min_per_year: 3 }),
    lvl(9, "Très fréquente", "Very frequent", { min_per_year: 6 }),
  ],
  detection: [
    lvl(1, "Détection quasi certaine", "Almost certain"),
    lvl(3, "Bonne", "Good"),
    lvl(5, "Moyenne", "Moderate"),
    lvl(7, "Faible", "Low"),
    lvl(9, "Indétectable", "Undetectable"),
  ],
  matrix: {
    classes: 5,
    zones: [
      { min_product: 1, zone: "low" },
      { min_product: 9, zone: "medium" },
      { min_product: 25, zone: "high" },
      { min_product: 49, zone: "critical" },
    ],
  },
};

const MECHANISMS = [
  { id: 21, code: "WEA", label: "Usure" },
  { id: 22, code: "COR", label: "Corrosion" },
  { id: 23, code: "FAT", label: "Fatigue" },
  { id: 24, code: "CON", label: "Contamination" },
];
const CAUSES = [
  { id: 31, code: "LUB", label: "Lubrification insuffisante" },
  { id: 32, code: "MIS", label: "Désalignement" },
  { id: 33, code: "AGE", label: "Vieillissement" },
  { id: 34, code: "OPE", label: "Erreur d'exploitation" },
];

const ZONE_OF = (rpn: number) =>
  rpn >= 200 ? "critical" : rpn >= 120 ? "high" : rpn >= 50 ? "medium" : "low";

interface FmecaSeed {
  mode: number;
  component: string;
  func: string;
  effect: string;
  mech: number;
  cause: number;
  s: number;
  o: number;
  d: number;
  control: string;
  action: string;
  perYear: number;
}

const FMECA_SEEDS: Record<number, FmecaSeed[]> = {
  1: [
    {
      mode: 5,
      component: "Garniture mécanique",
      func: "Assurer l'étanchéité de l'arbre",
      effect: "Fuite d'eau chaude, arrêt de la pompe",
      mech: 21,
      cause: 31,
      s: 7,
      o: 9,
      d: 5,
      control: "Ronde visuelle quotidienne",
      action: "Passer à une garniture double avec rinçage",
      perYear: 4.5,
    },
    {
      mode: 6,
      component: "Roulement côté accouplement",
      func: "Guider l'arbre en rotation",
      effect: "Vibrations élevées, risque de grippage",
      mech: 23,
      cause: 32,
      s: 7,
      o: 5,
      d: 5,
      control: "Mesure vibratoire mensuelle",
      action: "Contrôle d'alignement laser à chaque remontage",
      perYear: 1.8,
    },
    {
      mode: 6,
      component: "Roue (impulseur)",
      func: "Transmettre l'énergie au fluide",
      effect: "Perte de débit et vibrations",
      mech: 22,
      cause: 33,
      s: 5,
      o: 3,
      d: 7,
      control: "Contrôle de performance annuel",
      action: "",
      perYear: 0.5,
    },
    {
      mode: 7,
      component: "Moteur d'entraînement",
      func: "Entraîner la pompe",
      effect: "Pompe indisponible, perte de redondance",
      mech: 24,
      cause: 34,
      s: 9,
      o: 3,
      d: 3,
      control: "Essai de démarrage hebdomadaire",
      action: "Ajouter un relais thermique surveillé",
      perYear: 0.6,
    },
    {
      mode: 5,
      component: "Joint de bride d'aspiration",
      func: "Étancher le raccordement",
      effect: "Suintement, entrée d'air",
      mech: 22,
      cause: 33,
      s: 3,
      o: 5,
      d: 3,
      control: "Ronde visuelle quotidienne",
      action: "",
      perYear: 1.2,
    },
  ],
  2: [
    {
      mode: 7,
      component: "Démarreur étoile-triangle",
      func: "Démarrer le compresseur",
      effect: "Compresseur indisponible, chute de pression réseau",
      mech: 23,
      cause: 33,
      s: 7,
      o: 5,
      d: 3,
      control: "Test de démarrage mensuel",
      action: "Remplacer par un démarreur progressif",
      perYear: 1.4,
    },
    {
      mode: 5,
      component: "Séparateur d'huile",
      func: "Séparer l'huile de l'air comprimé",
      effect: "Perte d'huile, air pollué",
      mech: 24,
      cause: 31,
      s: 5,
      o: 7,
      d: 5,
      control: "Contrôle visuel hebdomadaire",
      action: "Fixer l'intervalle de changement du séparateur",
      perYear: 3.2,
    },
    {
      mode: 6,
      component: "Bloc vis",
      func: "Comprimer l'air",
      effect: "Vibrations et échauffement, arrêt de sécurité",
      mech: 21,
      cause: 31,
      s: 9,
      o: 3,
      d: 7,
      control: "Analyse d'huile semestrielle",
      action: "Mettre en place le suivi vibratoire en ligne",
      perYear: 0.4,
    },
    {
      mode: 6,
      component: "Ventilateur de refroidissement",
      func: "Évacuer la chaleur",
      effect: "Surchauffe progressive",
      mech: 23,
      cause: 32,
      s: 5,
      o: 5,
      d: 5,
      control: "Relevé de température par ronde",
      action: "",
      perYear: 1.0,
    },
  ],
  3: [
    {
      mode: 6,
      component: "Tambour de commande",
      func: "Entraîner la bande",
      effect: "Glissement de bande, arrêt de ligne",
      mech: 21,
      cause: 32,
      s: 5,
      o: 7,
      d: 5,
      control: "Ronde visuelle",
      action: "Contrôle de tension et de parallélisme",
      perYear: 3.0,
    },
    {
      mode: 5,
      component: "Réducteur",
      func: "Adapter la vitesse",
      effect: "Fuite d'huile sur le sol",
      mech: 22,
      cause: 33,
      s: 3,
      o: 5,
      d: 3,
      control: "Niveau d'huile hebdomadaire",
      action: "",
      perYear: 1.5,
    },
    {
      mode: 7,
      component: "Moteur convoyeur",
      func: "Entraîner le tambour",
      effect: "Ligne embouteillage à l'arrêt",
      mech: 24,
      cause: 34,
      s: 7,
      o: 3,
      d: 5,
      control: "Thermographie annuelle",
      action: "Protéger le moteur contre la poussière de verre",
      perYear: 0.6,
    },
  ],
};

function fmecaWorksheet(args: Args) {
  const studyId = Number(args?.["studyId"] ?? 1);
  const seeds = FMECA_SEEDS[studyId] ?? FMECA_SEEDS[1]!;
  const years = studyId === 3 ? 4 : 3.7;
  const occ = (s: FmecaSeed) => ({
    source: "history",
    events_per_year: s.perYear,
    score: s.o,
    failures: Math.round(s.perYear * years),
    equipment_years: years,
    mean_life_hours: Math.round(8760 / s.perYear),
    hours_per_equipment_year: 8200,
  });
  const rows = seeds.map((s, i) => {
    const rpn = s.s * s.o * s.d;
    const mode = MODES.find((m) => m.id === s.mode)!;
    return {
      item_id: 100 * studyId + i + 1,
      row_version: 1,
      component_label: s.component,
      failure_mode_id: s.mode,
      mode_code: mode.code,
      mode_label: mode.label,
      functional_failure: s.func,
      failure_effect: s.effect,
      failure_mechanism_id: s.mech,
      mechanism_label: MECHANISMS.find((m) => m.id === s.mech)!.label,
      failure_cause_id: s.cause,
      cause_label: CAUSES.find((c) => c.id === s.cause)!.label,
      severity: s.s,
      occurrence: s.o,
      detectability: s.d,
      rpn,
      current_control: s.control,
      recommended_action: s.action,
      occurrence_source: "history",
      occurrence_events_per_year: s.perYear,
      occurrence_proposal: occ(s),
      severity_class: Math.ceil(s.s / 2),
      occurrence_class: Math.ceil(s.o / 2),
      zone: ZONE_OF(rpn),
      rcm_decision_id: i === 0 ? 900 + studyId : null,
      rcm_tactic: i === 0 ? "condition_based" : null,
      decision_id: null,
      decision_status: null,
      review_required: false,
    };
  });
  const cells = new Map<
    string,
    { severity_class: number; occurrence_class: number; count: number; zone: string }
  >();
  for (const r of rows) {
    const k = `${r.severity_class}-${r.occurrence_class}`;
    const c = cells.get(k);
    if (c) c.count += 1;
    else
      cells.set(k, {
        severity_class: r.severity_class,
        occurrence_class: r.occurrence_class,
        count: 1,
        zone: r.zone,
      });
  }
  return {
    study_id: studyId,
    analysis_id: 40 + studyId,
    rows,
    proposals: [
      {
        failure_mode_id: 5,
        code: "ELP",
        label: "Fuite externe",
        failures_in_period: 12,
        failures_on_class: 17,
        occurrence: {
          source: "history",
          events_per_year: 3.2,
          score: 7,
          failures: 12,
          equipment_years: 3.7,
          mean_life_hours: 2700,
          hours_per_equipment_year: 8200,
        },
        mechanism: MECHANISMS[0]!,
        cause: CAUSES[0]!,
      },
      {
        failure_mode_id: 6,
        code: "VIB",
        label: "Vibration",
        failures_in_period: 6,
        failures_on_class: 9,
        occurrence: {
          source: "history",
          events_per_year: 1.6,
          score: 5,
          failures: 6,
          equipment_years: 3.7,
          mean_life_hours: 5400,
          hours_per_equipment_year: 8200,
        },
        mechanism: MECHANISMS[2]!,
        cause: CAUSES[1]!,
      },
    ],
    scales: SCALES,
    matrix: [...cells.values()],
    rpn_threshold: 120,
    equipment_years: years,
    class_names:
      studyId === 2
        ? ["Compresseurs d'air"]
        : studyId === 3
          ? ["Convoyeurs à bande"]
          : ["Pompes centrifuges"],
    modes: MODES.map((m) => ({ id: m.id, code: m.code, label: m.label })),
    mechanisms: MECHANISMS,
    causes: CAUSES,
    editable: true,
    rows_to_review: 0,
  };
}

const RCM_ANSWERS = (over: Record<string, boolean> = {}) => ({
  failure_evident: true,
  safety_or_environmental: false,
  operational_impact: true,
  multiple_failure_affects_safety: false,
  on_condition_feasible: false,
  scheduled_restoration_feasible: false,
  scheduled_discard_feasible: false,
  failure_finding_feasible: false,
  combination_feasible: false,
  weibull_beta: null,
  ...over,
});

/** Mirrors `rcm_loop::worth_doing_criterion`: a safety consequence is judged on tolerable risk. */
function worthDoingCriterion(a: Record<string, unknown>): "tolerable_risk" | "cost_effective" {
  const safety = a["failure_evident"]
    ? a["safety_or_environmental"]
    : a["multiple_failure_affects_safety"];
  return safety ? "tolerable_risk" : "cost_effective";
}

/** Mirrors `study::rcm` prefill: one basis key per question, as the engine sends it. */
function rcmBases(p: {
  detectability: number;
  severity: number;
  pf: number | null;
  beta: number | null;
  pattern: string;
}) {
  const fit =
    p.beta == null
      ? "no_fit"
      : p.pattern === "wear_out"
        ? "weibull_wear_out"
        : "weibull_no_wear_out";
  const b = (question: string, basis: string, score: number | null, value: number | null) => ({
    question,
    basis,
    score,
    value,
  });
  return [
    b("failure_evident", "detection", p.detectability, null),
    b("safety_or_environmental", "severity", p.severity, null),
    b("operational_impact", "severity", p.severity, null),
    b("multiple_failure_affects_safety", "severity", p.severity, null),
    b("on_condition_feasible", p.pf != null ? "pf_interval" : "pf_unknown", null, p.pf),
    b("scheduled_restoration_feasible", fit, null, p.beta),
    b("scheduled_discard_feasible", fit, null, p.beta),
    b("failure_finding_feasible", "analyst", null, null),
    b("combination_feasible", "analyst", null, null),
  ];
}

function rcmWorksheet(args: Args) {
  const studyId = Number(args?.["studyId"] ?? 1);
  const fm = fmecaWorksheet({ studyId });
  const plans = [
    {
      tactic: "condition_based",
      over: { on_condition_feasible: true },
      beta: 2.1,
      pf: 720,
      insp: 360,
      repl: null,
      pattern: "wear_out",
    },
    {
      tactic: "time_based",
      over: { scheduled_restoration_feasible: true },
      beta: 3.0,
      pf: null,
      insp: null,
      repl: 8760,
      pattern: "wear_out",
    },
    {
      tactic: "time_based",
      over: { scheduled_discard_feasible: true },
      beta: 2.6,
      pf: null,
      insp: null,
      repl: 17520,
      pattern: "wear_out",
    },
    {
      tactic: "failure_finding",
      over: { failure_evident: false, failure_finding_feasible: true },
      beta: null,
      pf: null,
      insp: 4380,
      repl: null,
      pattern: "random",
    },
    {
      tactic: "run_to_failure",
      over: { operational_impact: false },
      beta: 1.0,
      pf: null,
      insp: null,
      repl: null,
      pattern: "random",
    },
  ];
  const rows = fm.rows.map((r, i) => {
    const p = plans[i % plans.length]!;
    const safety = r.severity >= 9;
    const base = RCM_ANSWERS(p.over);
    const answers = {
      ...base,
      safety_or_environmental: base.failure_evident && safety,
      multiple_failure_affects_safety: !base.failure_evident && safety,
      weibull_beta: p.beta,
    };
    const done = i < 4;
    return {
      item_id: r.item_id,
      component_label: r.component_label,
      mode_code: r.mode_code,
      mode_label: r.mode_label,
      functional_failure: r.functional_failure,
      severity: r.severity,
      occurrence: r.occurrence,
      detectability: r.detectability,
      rpn: r.rpn,
      answers,
      prefilled: answers,
      bases: rcmBases({
        detectability: r.detectability,
        severity: r.severity,
        pf: p.pf,
        beta: p.beta,
        pattern: p.pattern,
      }),
      recommendation: {
        consequence_category: safety ? "safety" : "operational",
        recommended_tactic: p.tactic,
        worth_doing_criterion: worthDoingCriterion(answers),
        redesign_compulsory: false,
        path: ["evident_yes", "operational_yes", "on_condition_yes"],
      },
      saved: done
        ? {
            decision_id: 700 + i,
            row_version: 1,
            selected_tactic: p.tactic,
            recommended_tactic: p.tactic,
            justification:
              p.tactic === "run_to_failure"
                ? "Coût de la tâche supérieur au coût de la panne."
                : "Suit la recommandation de la logique RCM.",
            path: ["evident_yes", "operational_yes"],
          }
        : null,
      pf_interval_hours: p.pf,
      inspection_interval_hours: p.insp,
      replacement_interval_hours: p.repl,
      beta: p.beta,
      pattern: p.pattern,
      decision_id: done ? 700 + i : null,
      decision_status: done ? "approved" : null,
    };
  });
  return {
    study_id: studyId,
    rcm_study_id: 60 + studyId,
    rows,
    editable: true,
    time_basis: "calendar",
    rows_to_review: 0,
    rpn_threshold: 120,
    grids_review: null,
  };
}

/** Diagrams saved from the workspace during the preview, by study (kept until the page reloads). */
const savedDiagrams = new Map<number, { spec: RbdSpecLike; workspace: unknown; draft: boolean }>();

// ── Fault tree stand-in (screenshots only: independent events, cut sets by expansion) ──
interface FtNodeLike {
  id: string;
  label: string;
  node_type: string;
  inputs: string[];
  source: { kind: string; value?: number; per_hour?: number } | null;
  k?: number | null;
}
interface FtSpecLike {
  top_id: string;
  nodes: FtNodeLike[];
  ccf_groups?: unknown[];
}
const savedFtas = new Map<number, { spec: FtSpecLike; workspace: unknown }>();

function sampleFt(): FtSpecLike {
  const ev = (id: string, label: string, p: number): FtNodeLike => ({
    id,
    label,
    node_type: "basic",
    inputs: [],
    source: { kind: "probability", value: p },
  });
  const gate = (
    id: string,
    label: string,
    t: string,
    inputs: string[],
    k?: number,
  ): FtNodeLike => ({
    id,
    label,
    node_type: t,
    inputs,
    source: null,
    ...(k != null ? { k } : {}),
  });
  return {
    top_id: "top",
    nodes: [
      gate("top", "Perte du transfert d’eau", "or", ["pumps", "power"]),
      gate("pumps", "Les deux pompes en panne", "and", ["p1", "p2"]),
      gate("power", "Perte d’alimentation", "or", ["grid", "gen"]),
      ev("p1", "Pompe P-101 en panne", 0.12),
      ev("p2", "Pompe P-102 en panne", 0.15),
      ev("grid", "Réseau coupé", 0.03),
      ev("gen", "Groupe électrogène HS", 0.08),
    ],
  };
}

function ftEvaluation(args: Args) {
  const input = (args?.["input"] ?? {}) as { spec: FtSpecLike; mission_hours: number };
  const spec = input.spec;
  const by = new Map(spec.nodes.map((n) => [n.id, n]));
  const pBasic = (n: FtNodeLike) =>
    n.source?.kind === "probability"
      ? (n.source.value ?? 0)
      : 1 - Math.exp(-(n.source?.per_hour ?? 0.0001) * input.mission_hours);
  const issues: { node_id: string; code: string }[] = [];
  for (const n of spec.nodes) {
    if (n.node_type === "basic" && !n.source) issues.push({ node_id: n.id, code: "no_source" });
    if (n.node_type !== "basic" && n.inputs.length === 0)
      issues.push({ node_id: n.id, code: "empty_structure" });
  }
  const prob = (id: string, over: Map<string, number>): number => {
    const n = by.get(id);
    if (!n) return 0;
    if (over.has(id)) return over.get(id) ?? 0;
    if (n.node_type === "basic") return pBasic(n);
    const ps = n.inputs.map((c) => prob(c, over));
    if (n.node_type === "and" || n.node_type === "inhibit") return ps.reduce((a, b) => a * b, 1);
    if (n.node_type === "vote") {
      const k = n.k ?? 1;
      let dp = [1];
      for (const q of ps) {
        const next = new Array(dp.length + 1).fill(0);
        dp.forEach((v, i) => {
          next[i] += v * (1 - q);
          next[i + 1] += v * q;
        });
        dp = next;
      }
      return dp.slice(k).reduce((a, b) => a + b, 0);
    }
    return 1 - ps.reduce((a, b) => a * (1 - b), 1);
  };
  const sets = (id: string, depth = 0): string[][] => {
    const n = by.get(id);
    if (!n || depth > 20) return [];
    if (n.node_type === "basic") return [[id]];
    const kids = n.inputs.map((c) => sets(c, depth + 1));
    const cross = (lists: string[][][]) =>
      lists.reduce<string[][]>(
        (acc, l) => acc.flatMap((a) => l.map((b) => [...new Set([...a, ...b])])),
        [[]],
      );
    if (n.node_type === "and" || n.node_type === "inhibit") return cross(kids);
    if (n.node_type === "vote") {
      const k = n.k ?? 1;
      const out: string[][] = [];
      const pick = (start: number, chosen: string[][][]) => {
        if (chosen.length === k) return void out.push(...cross(chosen));
        for (let i = start; i < kids.length; i++) pick(i + 1, [...chosen, kids[i] ?? []]);
      };
      pick(0, []);
      return out;
    }
    return kids.flat();
  };
  let cuts = sets(spec.top_id).map((c) => [...new Set(c)]);
  cuts = cuts.filter(
    (c, i) => !cuts.some((o, j) => j !== i && o.length < c.length && o.every((e) => c.includes(e))),
  );
  const top = prob(spec.top_id, new Map());
  const basics = spec.nodes.filter((n) => n.node_type === "basic");
  const cutP = (c: string[]) => c.reduce((a, e) => a * pBasic(by.get(e) as FtNodeLike), 1);
  const totalCut = cuts.reduce((a, c) => a + cutP(c), 0) || 1;
  return {
    mission_hours: input.mission_hours,
    top_probability: issues.length > 0 ? null : top,
    probability_method: "exact_inclusion_exclusion",
    cut_sets: cuts
      .map((c) => ({
        event_ids: c,
        labels: c.map((e) => by.get(e)?.label ?? e),
        probability: cutP(c),
      }))
      .sort((a, b) => b.probability - a.probability),
    events: basics.map((n) => {
      const hi = prob(spec.top_id, new Map([[n.id, 1]]));
      const lo = prob(spec.top_id, new Map([[n.id, 0]]));
      return {
        id: n.id,
        label: n.label,
        probability: pBasic(n),
        birnbaum: hi - lo,
        fussell_vesely:
          cuts.filter((c) => c.includes(n.id)).reduce((a, c) => a + cutP(c), 0) / totalCut,
        risk_achievement_worth: top > 0 ? hi / top : 1,
        basis: {
          kind: n.source?.kind ?? "probability",
          beta: null,
          eta: null,
          mtbf_hours: null,
          failures: null,
          hours: null,
          asset_code: null,
        },
      };
    }),
    issues,
    interpretation: null,
  };
}

function saveSystemModel(args: Args) {
  const input = (args?.["input"] ?? {}) as {
    study_id: number;
    rbd?: RbdSpecLike | null;
    fta?: FtSpecLike | null;
    fta_workspace?: unknown;
    workspace?: unknown;
    draft?: boolean;
  };
  if (input.fta) {
    savedFtas.set(input.study_id, {
      spec: input.fta,
      workspace: input.fta_workspace ?? savedFtas.get(input.study_id)?.workspace ?? null,
    });
  }
  if (input.rbd) {
    savedDiagrams.set(input.study_id, {
      spec: input.rbd,
      workspace: input.workspace ?? null,
      draft: Boolean(input.draft),
    });
  }
  return systemModel({ studyId: input.study_id });
}

function systemModel(args: Args) {
  const studyId = Number(args?.["studyId"] ?? 1);
  const eq =
    studyId === 2
      ? [
          {
            equipment_id: 2,
            asset_code: "C-201",
            asset_name: "Compresseur vis n°1",
            failures: 7,
            mtbf_failures: 7,
            hours: 29200,
            mtbf_hours: 4171,
            observed_too_short: false,
            mttr_hours: 14,
            mean_down_time_hours: 22,
            calendar_basis: true,
          },
          {
            equipment_id: 6,
            asset_code: "C-202",
            asset_name: "Compresseur vis n°2",
            failures: 4,
            mtbf_failures: 4,
            hours: 28800,
            mtbf_hours: 7200,
            observed_too_short: false,
            mttr_hours: 11,
            mean_down_time_hours: 18,
            calendar_basis: true,
          },
        ]
      : studyId === 3
        ? [
            {
              equipment_id: 3,
              asset_code: "CV-301",
              asset_name: "Convoyeur d'entrée",
              failures: 6,
              mtbf_failures: 6,
              hours: 30100,
              mtbf_hours: 5017,
              observed_too_short: false,
              mttr_hours: 6,
              mean_down_time_hours: 9,
              calendar_basis: true,
            },
            {
              equipment_id: 8,
              asset_code: "CV-302",
              asset_name: "Convoyeur de sortie",
              failures: 5,
              mtbf_failures: 5,
              hours: 29800,
              mtbf_hours: 5960,
              observed_too_short: false,
              mttr_hours: 5,
              mean_down_time_hours: 8,
              calendar_basis: true,
            },
          ]
        : [
            {
              equipment_id: 1,
              asset_code: "P-101",
              asset_name: "Pompe alimentation chaudière",
              failures: 9,
              mtbf_failures: 9,
              hours: 29600,
              mtbf_hours: 3289,
              observed_too_short: false,
              mttr_hours: 12,
              mean_down_time_hours: 31,
              calendar_basis: true,
            },
            {
              equipment_id: 4,
              asset_code: "P-102",
              asset_name: "Pompe alimentation chaudière (secours)",
              failures: 5,
              mtbf_failures: 5,
              hours: 29000,
              mtbf_hours: 5800,
              observed_too_short: false,
              mttr_hours: 10,
              mean_down_time_hours: 24,
              calendar_basis: true,
            },
          ];
  const [a, b] = eq as [(typeof eq)[number], (typeof eq)[number]];
  const blk = (id: string, label: string, e: (typeof eq)[number]) => ({
    id,
    label,
    node_type: "block" as const,
    children: [] as string[],
    k: null,
    source: { kind: "equipment_history" as const, equipment_id: e.equipment_id },
    group: null,
    mttr_hours: e.mttr_hours,
  });
  const nodes = [
    {
      id: "root",
      label:
        studyId === 3
          ? "Ligne convoyeurs"
          : studyId === 2
            ? "Station d'air comprimé"
            : "Alimentation chaudière",
      node_type: "series" as const,
      children: ["inlet", "duty", "drive"],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
    {
      id: "inlet",
      label: "Collecteur et vannes",
      node_type: "block" as const,
      children: [],
      k: null,
      source: { kind: "exponential" as const, mtbf_hours: 52000 },
      group: null,
      mttr_hours: 8,
    },
    {
      id: "duty",
      label: "Unités en parallèle",
      node_type: "parallel" as const,
      children: ["a", "b"],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
    blk("a", `${a.asset_code} ${a.asset_name}`, a),
    blk("b", `${b.asset_code} ${b.asset_name}`, b),
    {
      id: "drive",
      label: "Alimentation électrique",
      node_type: "block" as const,
      children: [],
      k: null,
      source: { kind: "reliability" as const, value: 0.97 },
      group: null,
      mttr_hours: 4,
    },
  ];
  return {
    study_id: studyId,
    mission_hours: 8760,
    time_basis: "calendar",
    fit: [2.1, 4200] as [number, number],
    fit_beta_ci: [1.4, 3.0] as [number, number],
    study_mttr_hours: 11,
    equipment: eq,
    rbd: {
      model_id: 80 + studyId,
      row_version: 1,
      title: "Diagramme de fiabilité",
      spec: savedDiagrams.get(studyId)?.spec ?? { root_id: "root", nodes },
      workspace: savedDiagrams.get(studyId)?.workspace ?? null,
      draft: savedDiagrams.get(studyId)?.draft ?? false,
    },
    fta: {
      model_id: 90 + studyId,
      row_version: 1,
      title: "Arbre de défaillance",
      spec: savedFtas.get(studyId)?.spec ?? sampleFt(),
      workspace: savedFtas.get(studyId)?.workspace ?? null,
    },
    ...savedAvailability(studyId),
    ...savedSif(studyId),
    editable: true,
  };
}

function dataQuality(args: Args) {
  const f = (args?.["filter"] ?? {}) as { period_start?: string; period_end?: string };
  const gaps = [
    ["OT-2026-0118", 1, "P-101", 41, "cause_missing"],
    ["OT-2026-0127", 4, "P-102", 38, "mode_missing"],
    ["OT-2026-0139", 2, "C-201", 33, "cause_missing"],
    ["OT-2026-0146", 6, "C-202", 29, "mode_missing"],
    ["OT-2026-0152", 3, "CV-301", 24, "cause_missing"],
    ["OT-2026-0161", 8, "CV-302", 17, "cause_missing"],
    ["OT-2026-0170", 1, "P-101", 9, "cause_missing"],
  ] as const;
  return {
    period_start: f.period_start ?? iso(monthsAgo(24)),
    period_end: f.period_end ?? iso(NOW),
    coding_gaps: gaps.map(([code, id, asset, d, gap], i) => ({
      work_order_id: 5000 + i,
      work_order_code: code,
      equipment_id: id,
      asset_code: asset,
      closed_at: iso(daysAgo(d)),
      gap,
    })),
    no_operating_hours: [
      { equipment_id: 5, asset_code: "M-401", asset_name: "Moteur broyeur", failures: 3 },
      { equipment_id: 11, asset_code: "CV-303", asset_name: "Convoyeur palettiseur", failures: 4 },
      { equipment_id: 13, asset_code: "C-203", asset_name: "Compresseur vis n°3", failures: 2 },
    ],
    review_issues: [
      {
        equipment_id: 7,
        asset_code: "P-103",
        asset_name: "Pompe de circulation",
        issue_code: "LOW_SAMPLE",
        severity: "warning",
      },
      {
        equipment_id: 9,
        asset_code: "P-104",
        asset_name: "Pompe de relevage",
        issue_code: "MISSING_INSPECTION_COVERAGE",
        severity: "warning",
      },
      {
        equipment_id: 14,
        asset_code: "M-403",
        asset_name: "Moteur ventilateur",
        issue_code: "LOW_SAMPLE",
        severity: "warning",
      },
    ],
    // The incomplete records are the listed gaps; the mechanism is for information only.
    records: 82,
    records_complete: 82 - gaps.length,
    records_missing_mode: gaps.filter((g) => g[4] === "mode_missing").length,
    records_missing_cause: gaps.filter((g) => g[4] === "cause_missing").length,
    records_missing_mechanism: 6,
    org_nodes: SITES,
    equipment_classes: CLASSES,
    coding_gaps_truncated: false,
    no_operating_hours_truncated: false,
    review_issues_truncated: false,
  };
}

// ── RBD workspace answers: a small evaluator on the spec so Σ Calculer draws real curves ────────
interface NodeLike {
  id: string;
  label: string;
  node_type: string;
  children: string[];
  k: number | null;
  source: { kind: string; [key: string]: unknown } | null;
  mttr_hours: number | null;
}
interface RbdSpecLike {
  root_id: string;
  nodes: NodeLike[];
}

function lifeOf(
  n: NodeLike,
  equipmentId: Map<number, number>,
): { beta: number; eta: number } | null {
  const s = n.source;
  if (!s) return null;
  if (s.kind === "weibull") return { beta: Number(s["beta"]), eta: Number(s["eta"]) };
  if (s.kind === "exponential") return { beta: 1, eta: Number(s["mtbf_hours"]) };
  if (s.kind === "study_fit") return { beta: 2.1, eta: 4200 };
  if (s.kind === "equipment_history") {
    const mtbf = equipmentId.get(Number(s["equipment_id"]));
    return mtbf ? { beta: 1, eta: mtbf } : { beta: 2.1, eta: 4200 };
  }
  return null;
}

function blockR(n: NodeLike, t: number, equipmentId: Map<number, number>): number | null {
  if (n.source?.kind === "reliability") return Number(n.source["value"]);
  const life = lifeOf(n, equipmentId);
  return life ? Math.exp(-((t / life.eta) ** life.beta)) : null;
}

function kOfN(ps: number[], k: number): number {
  // P(at least k of n work), independent branches.
  let dp = [1];
  for (const p of ps) {
    const next = new Array<number>(dp.length + 1).fill(0);
    dp.forEach((v, i) => {
      next[i] = (next[i] ?? 0) + v * (1 - p);
      next[i + 1] = (next[i + 1] ?? 0) + v * p;
    });
    dp = next;
  }
  return dp.slice(k).reduce((a, b) => a + b, 0);
}

function evalSpec(
  spec: RbdSpecLike,
  value: (n: NodeLike) => number | null,
): { r: number | null; byId: Map<string, number | null>; missing: string[] } {
  const by = new Map(spec.nodes.map((n) => [n.id, n]));
  const byId = new Map<string, number | null>();
  const missing: string[] = [];
  const walk = (id: string): number | null => {
    const n = by.get(id);
    if (!n) return null;
    let r: number | null;
    if (n.node_type === "block") {
      r = value(n);
      if (r == null) missing.push(n.id);
    } else {
      const parts = n.children.map(walk);
      if (parts.some((x) => x == null)) r = null;
      else if (n.node_type === "series") r = (parts as number[]).reduce((a, b) => a * b, 1);
      else r = kOfN(parts as number[], n.k ?? 1);
    }
    byId.set(id, r);
    return r;
  };
  return { r: walk(spec.root_id), byId, missing };
}

function equipmentMtbf(studyId: number): Map<number, number> {
  const m = systemModel({ studyId }).equipment;
  return new Map(m.map((e) => [e.equipment_id, e.mtbf_hours]));
}

function rbdEvaluationAt(args: Args) {
  const input = args?.["input"] as { study_id: number; mission_hours: number; spec: RbdSpecLike };
  const eq = equipmentMtbf(input.study_id);
  const { r, byId, missing } = evalSpec(input.spec, (n) => blockR(n, input.mission_hours, eq));
  const blocks = input.spec.nodes.filter((n) => n.node_type === "block");
  const weakest = [...blocks]
    .filter((b) => byId.get(b.id) != null)
    .sort((a, b) => (byId.get(a.id) as number) - (byId.get(b.id) as number))[0];
  const rootNode = input.spec.nodes.find((n) => n.id === input.spec.root_id);
  const single = (rootNode?.node_type === "series" ? rootNode.children : [])
    .map((id) => input.spec.nodes.find((n) => n.id === id))
    .filter((n): n is NodeLike => n?.node_type === "block");
  return {
    mission_hours: input.mission_hours,
    system_reliability: r,
    nodes: input.spec.nodes.map((n) => ({
      id: n.id,
      label: n.label,
      node_type: n.node_type,
      reliability: byId.get(n.id) ?? 0,
      birnbaum: null,
      criticality: null,
      single_point: single.some((x) => x.id === n.id),
      basis: null,
    })),
    groups: [],
    issues: missing.map((id) => ({ node_id: id, code: "no_source" })),
    interpretation:
      r == null || !weakest
        ? null
        : {
            weakest_block_label: weakest.label,
            weakest_block_criticality: 1 - (byId.get(weakest.id) as number),
            single_point_labels: single.map((n) => n.label),
            mission_unreliability: 1 - r,
          },
  };
}

function simulationAt(args: Args) {
  const input = args?.["input"] as {
    study_id: number;
    mission_hours: number;
    trials: number;
    seed: number | null;
    spec: RbdSpecLike;
  };
  const eq = equipmentMtbf(input.study_id);
  // Steady-state availability of each block (MTBF over MTBF + MTTR), then the structure.
  const { r } = evalSpec(input.spec, (n) => {
    const life = lifeOf(n, eq);
    if (!life) return n.source?.kind === "reliability" ? Number(n.source["value"]) : null;
    const mttr = n.mttr_hours ?? 12;
    return life.eta / (life.eta + mttr);
  });
  const a = r ?? 0;
  const spread = (mean: number, sd: number) => ({
    mean,
    p05: mean - 1.645 * sd,
    p50: mean,
    p95: mean + 1.645 * sd,
  });
  const down = (1 - a) * input.mission_hours;
  return {
    trials: input.trials,
    seed: input.seed ?? 1,
    mission_hours: input.mission_hours,
    availability: spread(a, 0.004),
    system_failures: spread(down / 14, 0.9),
    downtime_hours: spread(down, down * 0.2),
    cost: null,
    mission_reliability: 0,
    // What the engine reports: the law and the repair time each block was run with.
    blocks: input.spec.nodes.flatMap((n) => {
      const life = n.node_type === "block" ? lifeOf(n, eq) : null;
      return life
        ? [
            {
              id: n.id,
              label: n.label,
              beta: life.beta,
              eta: life.eta,
              mttr_hours: n.mttr_hours ?? 12,
              mttr_source: n.mttr_hours ? "node" : "equipment",
              mean_failures: input.mission_hours / life.eta,
            },
          ]
        : [];
    }),
    issues: [],
  };
}

/** Event tree: the same sequences as the engine (bit `i` of the index is barrier `i` failing). */
function eventTreeAt(args: Args) {
  const input = args?.["input"] as {
    frequency_per_year: number;
    barriers: { label: string; failure_probability: number }[];
    consequences: (string | null)[];
  };
  const n = input.barriers.length;
  const sequences = Array.from({ length: 2 ** n }, (_, index) => {
    const failed = input.barriers.map((_, i) => (index & (1 << i)) !== 0);
    const probability = input.barriers.reduce(
      (p, b, i) => p * (failed[i] ? b.failure_probability : 1 - b.failure_probability),
      1,
    );
    return {
      index,
      failed,
      consequence: input.consequences[index] ?? null,
      probability,
      frequency_per_year: probability * input.frequency_per_year,
    };
  });
  return {
    sequences,
    total_frequency_per_year: sequences.reduce((s, x) => s + x.frequency_per_year, 0),
  };
}

export const RAMS_ANSWERS: Record<string, (args: Args) => unknown> = {
  get_reliability_fleet_view: fleetView,
  list_reliability_studies: () => [study(1), study(2), study(3)],
  get_reliability_study_dataset: dataset,
  get_reliability_study_life_analysis: lifeAnalysis,
  list_reliability_study_decisions: (args) => decisions(Number(args?.["studyId"] ?? 0)),
  list_reliability_decision_approvers: () => [
    { user_id: 2, display_name: "Kaci M." },
    { user_id: 3, display_name: "Haddad S." },
  ],
  list_work_order_types: () => [
    {
      id: 1,
      code: "corrective_immediate",
      label: "Correctif immédiat",
      label_en: "Immediate corrective",
      nature: "corrective_immediate",
      nature_label: "Correctif immédiat",
      nature_label_en: "Immediate corrective",
      is_system: true,
      is_active: true,
    },
    {
      id: 2,
      code: "corrective_deferred",
      label: "Correctif différé",
      label_en: "Deferred corrective",
      nature: "corrective_deferred",
      nature_label: "Correctif différé",
      nature_label_en: "Deferred corrective",
      is_system: true,
      is_active: true,
    },
    {
      id: 3,
      code: "improvement",
      label: "Amélioration",
      label_en: "Improvement",
      nature: null,
      nature_label: null,
      nature_label_en: null,
      is_system: true,
      is_active: true,
    },
  ],
  list_failure_hierarchies: () => [{ id: 1, code: "ISO14224", name: "ISO 14224", is_active: true }],
  list_failure_codes: () => MODES,
  get_reliability_rating_scales: () => SCALES,
  get_reliability_study_fmeca: fmecaWorksheet,
  get_reliability_study_rcm: rcmWorksheet,
  get_reliability_study_system_model: systemModel,
  evaluate_reliability_study_rbd: rbdEvaluationAt,
  save_reliability_study_system_model: saveSystemModel,
  evaluate_reliability_study_fault_tree: ftEvaluation,
  simulate_reliability_study_system: simulationAt,
  evaluate_reliability_event_tree: eventTreeAt,
  ...AVAILABILITY_ANSWERS,
  ...SIF_ANSWERS,
  save_reliability_study_sif: (args) => saveSif(args, systemModel),
  save_reliability_study_availability_models: (args) => saveAvailability(args, systemModel),
  get_reliability_data_quality: dataQuality,
  list_ram_ishikawa_diagrams: () => [],
  preview_rcm_recommendation: (args) => {
    const a = (args?.["answers"] ?? {}) as Record<string, boolean>;
    const tactic = a["on_condition_feasible"]
      ? "condition_based"
      : a["scheduled_restoration_feasible"]
        ? "time_based"
        : a["scheduled_discard_feasible"]
          ? "time_based"
          : a["failure_finding_feasible"]
            ? "failure_finding"
            : "run_to_failure";
    return {
      consequence_category: a["safety_or_environmental"] ? "safety" : "operational",
      recommended_tactic: tactic,
      worth_doing_criterion: worthDoingCriterion(a),
      redesign_compulsory: false,
      path: [
        "evident_yes",
        "operational_yes",
        a["on_condition_feasible"] ? "on_condition_yes" : "on_condition_no",
      ],
    };
  },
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
