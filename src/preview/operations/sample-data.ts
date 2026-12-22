// DESIGN PREVIEW ONLY: stand-in answers for the Operations screens (see main.tsx).
import { signedInAnswers } from "@/mobile/preview/fake-engine";
import { SAMPLE_URGENCY, SAMPLE_WORK_ORDERS } from "@/mobile/preview/sample-data";

type Args = Record<string, unknown> | undefined;

const NOW = new Date();
/** `days` from today at `hour`:00 local, as the backend's ISO text. */
/** A recent instant, for what the home shows "since yesterday". */
function hoursAgo(h: number): string {
  return new Date(Date.now() - h * 3600 * 1000).toISOString();
}

function at(days: number, hour = 8): string {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

/** One intervention request with every field the backend sends. */
function di(id: number, fields: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    code: `DI-2026-${String(300 + id).padStart(4, "0")}`,
    equipment_id: id,
    sub_asset_ref: null,
    org_node_id: 3,
    status: "submitted",
    title: "",
    description: "",
    origin_type: "operator",
    request_type: "corrective",
    symptom_code_id: null,
    impact_level: "minor",
    production_impact: false,
    safety_flag: false,
    environmental_flag: false,
    quality_flag: false,
    reported_urgency: "normal",
    validated_urgency: null,
    observed_at: at(-1, 7),
    submitted_at: at(-1, 8),
    reviewer_id: null,
    screened_at: null,
    approved_at: null,
    deferred_until: null,
    declined_at: null,
    closed_at: null,
    archived_at: null,
    converted_to_wo_id: null,
    converted_at: null,
    sla_rule_id: 1,
    sla_target_response_hours: 24,
    sla_target_resolution_hours: 72,
    sla_escalation_threshold_hours: 48,
    sla_response_deadline: at(0, 8),
    sla_resolution_deadline: at(2, 8),
    sla_response_breach_notified_at: null,
    sla_resolution_breach_notified_at: null,
    reviewer_note: null,
    classification_code_id: null,
    is_recurrence_flag: false,
    recurrence_di_id: null,
    row_version: 1,
    submitter_id: 21,
    created_at: at(-1, 8),
    updated_at: at(-1, 8),
    asset_code: null,
    asset_label: null,
    asset_criticality_code: null,
    org_node_code: "ATL-B",
    org_node_label: "Atelier B — Utilités",
    submitter_display_name: "Samir Haddad",
    reviewer_display_name: null,
    converted_to_wo_code: null,
    converted_to_wo_title: null,
    disposition_code: null,
    disposition_notes: null,
    related_di_id: null,
    closed_by_id: null,
    deferred_from_status: null,
    related_di_code: null,
    source_inspection_anomaly_id: null,
    source_inspection_round_id: null,
    source_inspection_round_code: null,
    source_inspection_round_title: null,
    source_inspection_round_scheduled_at: null,
    sla_state: "on_track",
    sla_paused_hours: 0,
    sla_paused_response_hours: 0,
    ...fields,
  };
}

export const SAMPLE_DIS = [
  di(1, {
    title: "Fuite d'huile sous le réducteur du convoyeur 3",
    description: "Flaque d'huile sous le réducteur, niveau en baisse depuis hier.",
    reported_urgency: "urgent",
    asset_code: "CNV-07",
    asset_label: "Convoyeur ligne 3",
    asset_criticality_code: "A",
    environmental_flag: true,
    sla_state: "at_risk",
  }),
  di(2, {
    title: "Bruit anormal au démarrage du compresseur d'air n° 2",
    description: "Claquement métallique les 10 premières secondes.",
    status: "pending_review",
    reported_urgency: "high",
    asset_code: "CMP-02",
    asset_label: "Compresseur d'air n° 2",
    asset_criticality_code: "B",
    submitted_at: at(-2, 10),
    reviewer_display_name: "Nadia Ferhat",
  }),
  di(3, {
    title: "Capteur de niveau de la cuve T-4 bloqué à 100 %",
    description: "L'afficheur indique 100 % depuis la nuit alors que la cuve a été soutirée.",
    status: "returned_for_clarification",
    asset_code: "TNK-04",
    asset_label: "Cuve de stockage T-4",
    reviewer_note: "Préciser depuis quand et si l'alarme haute s'est déclenchée.",
    submitted_at: at(-3, 9),
  }),
  di(4, {
    title: "Arrêt intempestif de la pompe de reprise eau brute",
    description:
      "La pompe s'est arrêtée seule à 5 h 40, disjoncteur déclenché, pas de redémarrage possible.",
    status: "awaiting_approval",
    reported_urgency: "emergency",
    validated_urgency: "emergency",
    asset_code: "PMP-101",
    asset_label: "Pompe de reprise eau brute",
    asset_criticality_code: "A",
    production_impact: true,
    safety_flag: true,
    impact_level: "major",
    sla_state: "breached",
    submitted_at: at(-1, 6),
  }),
  di(5, {
    title: "Remplacer le néon de l'atelier de soudure",
    description: "Néon fixe grillé au-dessus du poste 2, éclairage insuffisant.",
    status: "approved",
    reported_urgency: "low",
    request_type: "improvement",
    asset_code: "BAT-ATL",
    asset_label: "Bâtiment atelier",
    approved_at: at(-1, 14),
    submitted_at: at(-5, 11),
  }),
  di(6, {
    title: "Vibrations sur le ventilateur d'extraction du four",
    description: "Vibrations fortes au palier côté moteur depuis deux postes.",
    status: "converted_to_work_order",
    reported_urgency: "high",
    asset_code: "VEN-12",
    asset_label: "Ventilateur d'extraction four 1",
    converted_to_wo_id: 1,
    converted_to_wo_code: "OT-2026-0412",
    converted_at: at(-2, 15),
    sla_state: "completed",
    submitted_at: at(-4, 8),
  }),
  di(7, {
    title: "Graisser les paliers du broyeur avant la campagne",
    status: "deferred",
    asset_code: "BRY-01",
    asset_label: "Broyeur primaire",
    deferred_until: at(6, 8),
    deferred_from_status: "approved",
    sla_state: "paused",
    submitted_at: at(-8, 9),
  }),
  di(8, {
    title: "Porte coupe-feu du local électrique ne se ferme plus",
    status: "closed",
    reported_urgency: "urgent",
    safety_flag: true,
    asset_code: "BAT-ELEC",
    asset_label: "Local électrique TGBT",
    closed_at: at(-1, 16),
    sla_state: "completed",
    submitted_at: at(-6, 7),
  }),
];

type Row = Record<string, unknown>;

/** A work order from the phone preview, re-dressed with another status and its joined names. */
function wo(base: Row | undefined, fields: Row): Row {
  return {
    ...base,
    responsible_display_name: "Karim Benali",
    planner_display_name: "Nadia Ferhat",
    type_code: "corrective",
    ...fields,
  };
}

const [W1, W2, W3] = SAMPLE_WORK_ORDERS as Row[];

export const SAMPLE_WOS: Row[] = [
  wo(W1, {
    status_code: "planned",
    status_label: "Planifié",
    planned_end: at(0, 12),
    source_di_id: 6,
    source_di_code: "DI-2026-0306",
    source_di_title: "Vibrations sur le ventilateur d'extraction du four",
  }),
  wo(W2, {
    status_code: "assigned",
    status_label: "Affecté",
    type_code: "preventive",
    planned_end: at(0, 15),
  }),
  wo(W3, {
    status_code: "waiting_for_prerequisite",
    status_label: "En attente pièces",
    type_code: "preventive",
    planned_end: at(1, 9),
  }),
  wo(W1, {
    id: 4,
    code: "OT-2026-0415",
    title: "Remplacer le joint de la vanne de purge chaudière",
    status_code: "draft",
    status_label: "Brouillon",
    requires_shutdown: false,
    requires_permit: false,
    responsible_display_name: null,
    asset_code: "CHD-01",
    asset_label: "Chaudière vapeur 1",
    planned_start: null,
  }),
  wo(W2, {
    id: 5,
    code: "OT-2026-0401",
    title: "Analyse vibratoire trimestrielle des moteurs de ventilation",
    status_code: "in_progress",
    status_label: "En cours",
    type_code: "preventive",
    requires_permit: true,
    actual_start: at(0, 8),
    asset_code: "VEN-12",
    asset_label: "Ventilateur d'extraction four 1",
  }),
  wo(W1, {
    id: 6,
    code: "OT-2026-0389",
    title: "Réparer la fuite du circuit hydraulique de la presse",
    status_code: "completed",
    status_label: "Terminé",
    type_code: "corrective",
    nature_code: "corrective_immediate",
    created_at: hoursAgo(5),
    actual_start: at(-1, 8),
    actual_end: at(-1, 11),
    requires_permit: false,
    asset_code: "PRS-03",
    asset_label: "Presse hydraulique 250 t",
    permit_rule_permit_type: null,
  }),
  wo(W1, {
    id: 30,
    code: "OT-2026-0418",
    title: "Dépannage : arrêt de la pompe de reprise eau brute",
    status_code: "in_progress",
    status_label: "En cours",
    type_code: "corrective",
    nature_code: "corrective_immediate",
    created_at: hoursAgo(2),
    actual_start: hoursAgo(2),
    requires_permit: false,
    asset_code: "PMP-101",
    asset_label: "Pompe de reprise eau brute",
  }),
  wo(W2, {
    id: 7,
    code: "OT-2026-0410",
    title: "Étalonner le débitmètre de la ligne d'eau traitée",
    status_code: "ready_to_schedule",
    status_label: "Prêt à planifier",
    type_code: "preventive",
    asset_code: "FLT-02",
    asset_label: "Débitmètre eau traitée",
  }),
];

/** The page of work orders whose status the filter asks for (the kanban asks lane by lane). */
function listWo(args: Args): Row {
  const filter = (args?.["filter"] ?? {}) as { status_codes?: string[] };
  const codes = filter.status_codes;
  const items = codes?.length
    ? SAMPLE_WOS.filter((w) => codes.includes(String(w["status_code"])))
    : SAMPLE_WOS;
  return { items, total: items.length, hidden_outside_scope: 0, hidden_without_site: 0 };
}

export const OPERATIONS_ANSWERS: Record<string, (args: Args) => unknown> = {
  ...signedInAnswers(),
  "plugin:event|listen": () => 1,
  "plugin:event|unlisten": () => null,
  get_my_access: () => ({ all: true, everywhere: [], by_node: {} }),
  get_my_access_at: () => null,
  list_availability_calendar: () =>
    [
      ["Karim Benali", "Mécanique A", 480, 300, false],
      ["Nadia Ferhat", "Électricité B", 480, 480, false],
      ["Samir Haddad", "Instrumentation C", 480, 240, false],
      ["Lila Meziane", "Mécanique A", 480, 0, true],
    ].map(([full_name, team_name, scheduled, available, critical], i) => ({
      personnel_id: i + 1,
      employee_code: `E-${100 + i}`,
      full_name,
      entity_id: 3,
      entity_name: "Station de pompage",
      team_id: i + 1,
      team_name,
      work_date: at(0).slice(0, 10),
      shift_start: "06:00",
      shift_end: "14:00",
      scheduled_minutes: scheduled,
      blocked_minutes: Number(scheduled) - Number(available),
      available_minutes: available,
      has_critical_block: critical,
      block_types: critical ? ["sick_leave"] : [],
      is_site_rest_day: false,
    })),
  list_retired_equipment_reviews: () => ({ items: [], closed_count: 0 }),
  list_urgency_levels: () => SAMPLE_URGENCY,
  list_di: () => ({
    items: SAMPLE_DIS,
    total: SAMPLE_DIS.length,
    hidden_outside_scope: 0,
    hidden_without_site: 0,
  }),
  get_di_queue_counts: () => ({
    to_screen: 1,
    to_review: 1,
    awaiting_info: 1,
    to_approve: 1,
    approved_not_converted: 1,
    deferred_due: 0,
    sla_at_risk: 2,
    mine: 3,
    mine_awaiting_info: 1,
  }),
  list_di_attachments: () => [],
  get_sla_status: () => ({
    rule_id: 1,
    target_response_hours: 24,
    target_resolution_hours: 72,
    sla_deadline: at(0, 8),
    resolution_deadline: at(2, 8),
    response_elapsed_hours: 26,
    resolution_elapsed_hours: 26,
    response_remaining_hours: -2,
    resolution_remaining_hours: 46,
    is_response_breached: true,
    is_resolution_breached: false,
    paused_hours: 0,
    status: "breached",
  }),
  get_equipment_taxonomy_catalog: () => ({
    statuses: [],
    criticalities: ["A", "B", "C"].map((code, i) => ({
      id: i + 1,
      code,
      label: `Criticité ${code}`,
      parent_id: null,
      color_hex: null,
      semantic_tag: null,
      is_system: true,
    })),
    classes: [],
    families: [],
    subfamilies: [],
  }),
  list_wo: listWo,
  get_entitlement_summary: () => ({
    envelope_id: "preview",
    state: "active",
    effective_state: "active",
    tier: "standard",
    channel: "stable",
    lineage_version: 1,
    valid_until: at(365),
    offline_grace_until: at(400),
    last_verified_at: at(-1),
    capability_map_json: "{}",
    feature_flag_map_json: "{}",
  }),
  list_work_order_types: () =>
    [
      ["corrective", "Correctif", "Corrective", "corrective_immediate"],
      ["preventive", "Préventif", "Preventive", "preventive_predetermined"],
      ["improvement", "Amélioration", "Improvement", "improvement"],
    ].map(([code, label, label_en, nature], i) => ({
      id: i + 1,
      code,
      label,
      label_en,
      nature,
      nature_label: null,
      nature_label_en: null,
      is_system: true,
      is_active: true,
    })),
  list_finance_catalogs: () => ({
    cost_categories: [
      ["labor", "Main-d'œuvre"],
      ["parts", "Pièces"],
      ["services", "Prestations"],
      ["other", "Autres"],
    ].map(([code, label], i) => ({
      code,
      label,
      description: null,
      is_active: true,
      is_system: true,
      sort_order: i,
    })),
    variance_reasons: [],
    fiscal_year_start_month: 1,
  }),
  get_wo_cost_view: (args) => {
    const fig = (planned: number, actual: number) => ({
      estimated: planned,
      planned,
      committed: 0,
      actual,
    });
    return {
      breakdown: {
        work_order_id: Number(args?.["workOrderId"] ?? 1),
        work_order_code: "OT",
        status_code: "planned",
        equipment_id: null,
        currency_code: "DZD",
        labor: fig(12000, 0),
        parts: fig(8500, 0),
        services: fig(0, 0),
        other: fig(0, 0),
        total: fig(20500, 0),
        labor_overtime_amount: 0,
        overtime_captured: false,
        labor_hours: 0,
        unpriced_labor_hours: 0,
        unvalued_parts_qty: 0,
        planned_labor_gap: null,
        labor_lines: [],
        parts_lines: [],
        purchase_lines: [],
        estimate: null,
        cost_center: null,
      },
      settlements: [],
      late_cost_total: 0,
      labor_lines_hidden: false,
      labor_line_count: 0,
    };
  },
  list_wo_shift_options: () => ({ team_id: null, day: null, options: [], reason: "no_team" }),
  list_wo_labor_candidates: () => [],
  list_active_teams: () => [],
  list_inventory_articles: () => [],
  list_inventory_locations: () => [],
  list_tasks: () => [],
  list_wo_parts: () => [],
  list_wo_tools: () => [],
  get_wo_subcontracting: (args) => ({
    wo_id: Number(args?.["woId"] ?? 1),
    row_version: 1,
    external_company_id: null,
    company_name: null,
    service_order_ref: null,
    subcontractor_hours: null,
    service_cost: 0,
    contract_end: null,
    contract_state: "none",
    contract_days_left: null,
  }),
  list_wo_contractor_options: () => [],
  get_wo_execution_standing: () => ({ actor: "planner", refusal: null, own_draft: false }),
  get_wo: (args) => {
    const item = SAMPLE_WOS.find((x) => x["id"] === Number(args?.["id"])) ?? SAMPLE_WOS[0];
    return { wo: item, transitions: [] };
  },
  get_di: (args) => {
    const item = SAMPLE_DIS.find((x) => x["id"] === Number(args?.["id"])) ?? SAMPLE_DIS[0];
    return { di: item, transitions: [], similar: [] };
  },
};
