// DESIGN PREVIEW ONLY: sample plant data shaped like the engine's answers, so the real screens
// can be shown without a phone, a licence or a plant. Never imported by the field app.

export const SAMPLE_TECHNICIAN = { id: 12, username: "k.benali", display_name: "Karim Benali" };

const NOW = new Date();
const at = (days: number, hour: number) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

function workOrder(
  id: number,
  fields: {
    code: string;
    title: string;
    description: string | null;
    asset_code: string;
    asset_label: string;
    status_label: string;
    status_color: string;
    type_label: string;
    /** Arabic labels of the plant's lists (`reference::label_ar`), shown on an Arabic phone. */
    type_label_ar: string;
    urgency_code: "emergency" | "urgent" | "high" | "normal" | "low";
    urgency_rank: number;
    urgency_label: string;
    urgency_label_ar: string;
    urgency_color: string;
    status_code: string;
    planned_start: string;
    planned_end: string | null;
    expected_duration_hours: number;
    requires_permit: boolean;
    requires_shutdown: boolean;
    permit_rule_permit_type: string | null;
    nature_code?: string;
  },
) {
  return {
    id,
    type_id: 1,
    status_id: 2,
    equipment_id: id * 10,
    component_id: null,
    location_id: null,
    requester_id: null,
    source_di_id: null,
    entity_id: 1,
    planner_id: 3,
    approver_id: null,
    assigned_team_id: null,
    primary_responsible_id: SAMPLE_TECHNICIAN.id,
    urgency_id: fields.urgency_rank,
    shift: null,
    shift_class_version_id: 1,
    shift_class_label: "Jour",
    shift_start: "06:00",
    shift_end: "14:00",
    scheduled_at: null,
    actual_start: null,
    actual_end: null,
    mechanically_completed_at: null,
    technically_verified_at: null,
    closed_at: null,
    cancelled_at: null,
    planned_crew_size: 1,
    actual_duration_hours: null,
    active_labor_hours: null,
    total_waiting_hours: null,
    downtime_hours: null,
    labor_cost: null,
    parts_cost: null,
    service_cost: null,
    total_cost: null,
    recurrence_risk_level: null,
    production_impact_id: null,
    nature_code: null as string | null,
    root_cause_summary: null,
    corrective_action_summary: null,
    verification_method: null,
    notes: null,
    cancel_reason: null,
    parts_actuals_confirmed: false,
    service_cost_input: null,
    reopen_count: 0,
    last_closed_at: null,
    permit_rule_code: null,
    permit_rule_cleared_by_id: null,
    permit_rule_cleared_at: null,
    permit_rule_clear_reason: null,
    row_version: 1,
    created_at: at(-2, 8),
    updated_at: at(-1, 8),
    ...fields,
  };
}

export const SAMPLE_WORK_ORDERS = [
  workOrder(1, {
    code: "OT-2026-0412",
    title: "Fuite au presse-étoupe de la pompe de reprise",
    description:
      "Fuite goutte à goutte constatée au presse-étoupe côté accouplement. Resserrer ou remplacer la tresse, contrôler l'alignement.",
    asset_code: "PMP-101",
    asset_label: "Pompe de reprise eau brute",
    status_label: "Prêt",
    status_color: "#1570ef",
    type_label: "Correctif",
    nature_code: "corrective_deferred",
    type_label_ar: "صيانة تصحيحية",
    urgency_code: "urgent",
    urgency_rank: 2,
    urgency_label: "Urgent",
    urgency_label_ar: "عاجل",
    urgency_color: "#d92d20",
    status_code: "ready",
    planned_start: at(0, 9),
    planned_end: at(0, 12),
    expected_duration_hours: 2.5,
    requires_permit: true,
    requires_shutdown: true,
    permit_rule_permit_type: "Travail mécanique",
  }),
  workOrder(2, {
    code: "OT-2026-0407",
    title: "Contrôle des courroies et graissage des paliers",
    description: null,
    asset_code: "CNV-07",
    asset_label: "Convoyeur ligne 3",
    status_label: "Prêt",
    status_color: "#1570ef",
    type_label: "Préventif",
    type_label_ar: "صيانة وقائية",
    urgency_code: "normal",
    urgency_rank: 4,
    urgency_label: "Normal",
    urgency_label_ar: "عادي",
    urgency_color: "#1570ef",
    status_code: "ready",
    planned_start: at(0, 14),
    planned_end: at(0, 15),
    expected_duration_hours: 1,
    requires_permit: false,
    requires_shutdown: false,
    permit_rule_permit_type: null,
  }),
  workOrder(3, {
    code: "OT-2026-0398",
    title: "Remplacement du filtre d'aspiration",
    description: null,
    asset_code: "CMP-02",
    asset_label: "Compresseur d'air 2",
    status_label: "En attente",
    status_color: "#f79009",
    type_label: "Préventif",
    type_label_ar: "صيانة وقائية",
    urgency_code: "high",
    urgency_rank: 3,
    urgency_label: "Élevée",
    urgency_label_ar: "مرتفع",
    urgency_color: "#f79009",
    status_code: "on_hold",
    planned_start: at(1, 8),
    planned_end: at(1, 9),
    expected_duration_hours: 0.5,
    requires_permit: false,
    requires_shutdown: true,
    permit_rule_permit_type: null,
  }),
  workOrder(4, {
    code: "OT-2026-0371",
    title: "Analyse vibratoire trimestrielle du motoventilateur",
    description: null,
    asset_code: "VNT-03",
    asset_label: "Ventilateur de tirage",
    status_label: "Prêt",
    status_color: "#1570ef",
    type_label: "Préventif",
    type_label_ar: "صيانة وقائية",
    urgency_code: "normal",
    urgency_rank: 4,
    urgency_label: "Normal",
    urgency_label_ar: "عادي",
    urgency_color: "#1570ef",
    status_code: "ready",
    planned_start: at(-3, 8),
    planned_end: at(-3, 10),
    expected_duration_hours: 2,
    requires_permit: false,
    requires_shutdown: false,
    permit_rule_permit_type: null,
  }),
];

/** The work orders the engine calls late (`list_wo`, `overdue_only`). */
export const SAMPLE_LATE_IDS = [4];

/** Reference domains and values (the plant's Données de référence). */
export const SAMPLE_REFERENCE: Record<string, Array<[string, string]>> = {
  "DI.ORIGIN": [
    ["operator", "Opérateur de production"],
    ["inspection", "Ronde d'inspection"],
    ["maintenance", "Technicien de maintenance"],
  ],
  "DI.REQUEST_TYPE": [
    ["corrective", "Dépannage"],
    ["improvement", "Amélioration"],
    ["safety", "Mise en sécurité"],
  ],
  "WORK.DELAY_REASONS": [
    ["no_parts", "Attente de pièces"],
    ["no_permit", "Attente du permis"],
    ["production", "Équipement en production"],
    ["end_of_shift", "Fin de poste"],
  ],
  "WORK.SYMPTOMS": [
    ["LEAK", "Fuite"],
    ["NOISE", "Bruit anormal"],
    ["VIB", "Vibrations"],
    ["HEAT", "Échauffement"],
    ["STOP", "Arrêt intempestif"],
  ],
  "WORK.FAILURE_MODES": [
    ["ELP", "Fuite externe"],
    ["VIB", "Vibration anormale"],
    ["STD", "Ne démarre pas"],
  ],
  "WORK.FAILURE_CAUSES": [
    ["WEAR", "Usure normale"],
    ["MOUNT", "Montage incorrect"],
    ["LUB", "Défaut de lubrification"],
  ],
  "WORK.PART_UNUSED_REASON": [
    ["not_needed", "Pas nécessaire"],
    ["wrong_part", "Mauvaise référence"],
    ["other", "Autre"],
  ],
  "DI.IMPACT_LEVEL": [
    ["none", "Aucun"],
    ["minor", "Mineur"],
    ["major", "Majeur"],
    ["critical", "Critique"],
  ],
};

export const SAMPLE_URGENCY = [
  ["emergency", 1, "Immédiate", "Immediate", "طارئ", "#b42318"],
  ["urgent", 2, "Urgent", "Urgent", "عاجل", "#d92d20"],
  ["high", 3, "Élevée", "High", "مرتفع", "#f79009"],
  ["normal", 4, "Normal", "Normal", "عادي", "#1570ef"],
  ["low", 5, "Faible", "Low", "منخفض", "#667085"],
].map(([code, rank, fr, en, ar, color]) => ({
  id: rank as number,
  code,
  rank,
  label_fr: fr,
  label_en: en,
  label_ar: ar,
  description: null,
  color_hex: color,
  response_target_hours: null,
  completion_target_hours: null,
  escalation_threshold_hours: null,
  targets_source: "company",
}));

export const SAMPLE_ASSETS = [
  ["PMP-101", "Pompe de reprise eau brute", "Station de pompage › Bâche 1"],
  ["PMP-102", "Pompe de reprise eau brute (secours)", "Station de pompage › Bâche 1"],
  ["CMP-02", "Compresseur d'air 2", "Utilités › Salle compresseurs"],
  ["CNV-07", "Convoyeur ligne 3", "Atelier conditionnement › Ligne 3"],
].map(([code, name, path], i) => ({
  id: 100 + i,
  entity_sync_id: `ast-${i}`,
  asset_code: code,
  asset_name: name,
  class_code: null,
  class_name: null,
  family_code: null,
  family_name: null,
  subfamily_code: null,
  subfamily_name: null,
  criticality_code: null,
  criticality_to_review: false,
  status_code: "ACTIVE_IN_SERVICE",
  org_node_id: 5,
  org_node_name: path?.split(" › ").pop() ?? null,
  org_path: path,
  parent_asset_id: null,
  parent_asset_code: null,
  parent_asset_name: null,
  primary_meter_name: null,
  primary_meter_reading: null,
  primary_meter_unit: null,
  primary_meter_last_read_at: null,
  external_id_count: 0,
  row_version: 1,
}));

export const SAMPLE_SYNC = {
  state: "idle",
  blocker: null,
  paused_until: null,
  last_success_at: new Date(NOW.getTime() - 4 * 60_000).toISOString(),
  last_attempt_at: new Date(NOW.getTime() - 4 * 60_000).toISOString(),
  next_attempt_at: null,
  pending_outbox_count: 0,
  dead_letter_outbox_count: 0,
  unresolved_conflict_count: 0,
  media_pending_count: 0,
  media_failed_count: 0,
  media_download_pending_count: 0,
  media_download_failed_count: 0,
  consecutive_failures: 0,
  last_error: null,
};

export const SAMPLE_TASKS = [
  ["Vérifier la consignation (essai de démarrage)", "ok"],
  ["Démonter le fouloir et retirer la tresse usée", "ok"],
  ["Poser la tresse neuve et resserrer", null],
  ["Remise en service, contrôle d'absence de fuite", null],
].map(([description, result], i) => ({
  id: 500 + i,
  work_order_id: 1,
  task_description: description as string,
  sequence_order: i + 1,
  estimated_minutes: null,
  is_mandatory: true,
  is_completed: result !== null,
  completed_by_id: result === null ? null : SAMPLE_TECHNICIAN.id,
  completed_at: result === null ? null : NOW.toISOString(),
  result_code: result,
  notes: null,
}));

/** The technician's own time: one entry closed earlier, one running. */
export const SAMPLE_LABOR = [
  [1, 95, 50],
  [2, 42, null],
].map(([id, startedAgo, endedAgo]) => ({
  id: id as number,
  work_order_id: 1,
  intervener_id: SAMPLE_TECHNICIAN.id,
  skill_id: null,
  started_at: new Date(NOW.getTime() - (startedAgo as number) * 60_000).toISOString(),
  ended_at:
    endedAgo === null
      ? null
      : new Date(NOW.getTime() - (endedAgo as number) * 60_000).toISOString(),
  hours_worked: endedAgo === null ? null : ((startedAgo as number) - (endedAgo as number)) / 60,
  hourly_rate: null,
  notes: null,
}));

export const SAMPLE_DELAYS = [
  {
    id: 1,
    work_order_id: 3,
    started_at: at(-1, 15),
    ended_at: null,
    delay_reason_id: 1,
    comment: "Filtre commandé, attendu demain matin. Capot démonté, vis dans le bac rouge.",
    entered_by_id: SAMPLE_TECHNICIAN.id,
  },
];

/** Two planned parts of the first work order: one still to declare, one used. */
export const SAMPLE_PARTS = (
  [
    [1, "Tresse d'étanchéité 10 mm", 2, null, "m"],
    [2, "Joint de chapeau DN80", 1, 1, "pce"],
  ] as const
).map(([id, label, planned, used, unit]) => ({
  id,
  work_order_id: 1,
  article_id: id,
  article_ref: label,
  article_label: null,
  quantity_planned: planned,
  quantity_used: used,
  unit_cost: null,
  stock_location_id: 7,
  reservation_id: null,
  quantity_reserved: 0,
  quantity_issued: used ?? 0,
  notes: null,
  origin: "planned",
  consumption_status: used === null ? "pending" : "used",
  is_required: true,
  unit_symbol: unit,
  pending_issue_qty: 0,
  is_non_stock: false,
  non_stock_received_qty: 0,
  handed_to_personnel_id: null,
}));

/** An article of the site's stock list, in the shape the engine returns it. */
export function sampleArticle(id: number, code: string, name: string, unit: string) {
  const none = null;
  return {
    id,
    article_code: code,
    article_name: name,
    family_id: none,
    family_code: none,
    family_name: none,
    unit_value_id: 1,
    unit_code: unit,
    unit_label: unit,
    unit_symbol: unit,
    criticality_value_id: none,
    criticality_code: none,
    criticality_label: none,
    stocking_type_value_id: 1,
    stocking_type_code: "STOCK",
    stocking_type_label: "Stocké",
    tax_category_value_id: 1,
    tax_category_code: "STD",
    tax_category_label: "Standard",
    procurement_category_value_id: none,
    procurement_category_code: none,
    procurement_category_label: none,
    preferred_warehouse_id: none,
    preferred_warehouse_code: none,
    preferred_warehouse_name: none,
    preferred_location_id: none,
    preferred_location_code: none,
    preferred_location_name: none,
    min_stock: 0,
    max_stock: none,
    reorder_point: 0,
    safety_stock: 0,
    manufacturer_name: none,
    manufacturer_part_number: none,
    oem_part_number: none,
    replenishment_policy_code: none,
    economic_order_qty: none,
    minimum_order_qty: none,
    maximum_order_qty: none,
    order_multiple_qty: none,
    lead_time_days: none,
    review_period_days: none,
    abc_class_code: none,
    xyz_class_code: none,
    is_critical_spare: 0,
    requires_expiration: 0,
    shelf_life_days: none,
    requires_batch_tracking: 0,
    is_active: 1,
    row_version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    on_hand_qty: 8,
    reserved_qty: 0,
    available_qty: 8,
    avg_unit_cost: none,
    stock_value: none,
    unvalued_qty: 0,
    barcode: none,
    requires_serial_tracking: 0,
    reorder_trigger: none,
  };
}

export const SAMPLE_ARTICLES = [
  sampleArticle(11, "ROU-6308-2Z", "Roulement à billes 6308-2Z", "pce"),
  sampleArticle(12, "GRA-EP2", "Graisse EP2, cartouche", "pce"),
  sampleArticle(13, "COU-SPB-2000", "Courroie trapézoïdale SPB 2000", "pce"),
];

export const sampleBalances = (articleId: number) => [
  {
    id: articleId,
    article_id: articleId,
    article_code: "",
    article_name: "",
    warehouse_id: 1,
    warehouse_code: "MAG",
    warehouse_name: "Magasin central",
    location_id: 7,
    location_code: "A-03",
    location_name: "Allée A, casier 3",
    on_hand_qty: 8,
    reserved_qty: 0,
    available_qty: 8,
    moving_avg_unit_cost: null,
    updated_at: "2026-01-01T00:00:00Z",
  },
];

/** The equipment card of the sample machines. */
export function sampleAsset(id: number) {
  const found =
    SAMPLE_ASSETS.find((a) => a.id === id) ?? (SAMPLE_ASSETS[0] as (typeof SAMPLE_ASSETS)[number]);
  return {
    ...found,
    class_id: null,
    class_name: "Pompe centrifuge",
    criticality_value_id: 1,
    criticality_code: "A",
    manufacturer: "KSB",
    model: "Etanorm 080-065",
    serial_number: "9971-0042",
    maintainable_boundary: true,
    rams_schedule_reference_value_id: null,
    rams_schedule_reference_value_name: null,
    rams_utilization_factor: 1,
    commissioned_at: null,
    decommissioned_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    deleted_at: null,
  };
}

const sampleOption = (id: number, code: string, label: string, tag: string | null) => ({
  id,
  code,
  label,
  parent_id: null,
  color_hex: null,
  semantic_tag: tag,
  is_system: true,
});

export const SAMPLE_CATALOG = {
  statuses: [sampleOption(1, "ACTIVE_IN_SERVICE", "En service", "up")],
  criticalities: [sampleOption(1, "A", "Critique", null)],
  classes: [],
  families: [],
  subfamilies: [],
};

export const SAMPLE_HISTORY = [
  ["wo_closed", "OT-2026-0288", "2026-10-12T09:30:00Z"],
  ["wo_started", "OT-2026-0288", "2026-10-12T07:05:00Z"],
  ["failure_recorded", null, "2026-10-11T16:40:00Z"],
  ["meter_reading", null, "2026-09-30T06:00:00Z"],
  ["pm_executed", "PM-012", "2026-09-03T08:15:00Z"],
].map(([type, code, at], i) => ({
  id: `h${i}`,
  asset_id: 100,
  event_type: type as string,
  occurred_at: at as string,
  title: type as string,
  description: null,
  actor_label: null,
  duration_minutes: null,
  status_label: null,
  metadata: {},
  ref: code ? { entity_type: "wo", entity_id: i + 1, entity_code: code, route_hint: null } : null,
}));
