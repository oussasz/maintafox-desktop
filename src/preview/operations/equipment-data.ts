// DESIGN PREVIEW ONLY: stand-in answers for the Équipements screen (see main.tsx).
type Answer = (args: Record<string, unknown> | undefined) => unknown;

const NOW = new Date();
function at(days: number): string {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

function option(
  id: number,
  code: string,
  label: string,
  tag: string | null = null,
  parent: number | null = null,
) {
  return {
    id,
    code,
    label,
    parent_id: parent,
    color_hex: null,
    semantic_tag: tag,
    is_system: true,
  };
}

const STATUSES = [
  option(1, "ACTIVE_IN_SERVICE", "En service", "up"),
  option(2, "IN_STOCK", "En stock", "not_installed"),
  option(3, "UNDER_MAINTENANCE", "En maintenance", "down"),
  option(4, "OUT_OF_SERVICE", "Hors service", "down"),
  option(5, "DECOMMISSIONED", "Déclassé", "retired"),
];
const CLASSES = [
  option(1, "PUMP", "Pompe"),
  option(2, "MOTOR", "Moteur électrique"),
  option(3, "CONVEYOR", "Convoyeur à bande"),
  option(4, "FAN", "Ventilateur industriel"),
];

type Row = [string, string, string, string, string, string, number | null, string | null];
const ROWS: Row[] = [
  [
    "PMP-101",
    "Pompe de reprise eau brute",
    "PUMP",
    "A",
    "ACTIVE_IN_SERVICE",
    "Station de pompage",
    null,
    null,
  ],
  [
    "PMP-102",
    "Pompe de reprise eau brute (secours)",
    "PUMP",
    "B",
    "ACTIVE_IN_SERVICE",
    "Station de pompage",
    null,
    null,
  ],
  [
    "MOT-201",
    "Moteur électrique 160 kW de la pompe P-101",
    "MOTOR",
    "A",
    "ACTIVE_IN_SERVICE",
    "Station de pompage",
    1,
    "PMP-101",
  ],
  [
    "CV-02",
    "Convoyeur à bande principal du concassage primaire",
    "CONVEYOR",
    "A",
    "UNDER_MAINTENANCE",
    "Atelier de concassage",
    null,
    null,
  ],
  [
    "MOT-305",
    "Moteur d'entraînement du convoyeur CV-02",
    "MOTOR",
    "B",
    "UNDER_MAINTENANCE",
    "Atelier de concassage",
    4,
    "CV-02",
  ],
  [
    "VEN-07",
    "Ventilateur de tirage de la chaudière nord",
    "FAN",
    "B",
    "ACTIVE_IN_SERVICE",
    "Station de pompage",
    null,
    null,
  ],
  [
    "PMP-204",
    "Pompe d'alimentation du circuit de refroidissement",
    "PUMP",
    "C",
    "OUT_OF_SERVICE",
    "Station de pompage",
    null,
    null,
  ],
  [
    "CV-09",
    "Convoyeur d'évacuation des fines",
    "CONVEYOR",
    "C",
    "IN_STOCK",
    "Atelier de concassage",
    null,
    null,
  ],
  [
    "VEN-11",
    "Ventilateur d'extraction de l'atelier",
    "FAN",
    "D",
    "DECOMMISSIONED",
    "Atelier de concassage",
    null,
    null,
  ],
];

const ASSETS = ROWS.map(([code, name, cls, crit, status, site, parentId, parentCode], i) => ({
  id: i + 1,
  entity_sync_id: `asset-${i + 1}`,
  asset_code: code,
  asset_name: name,
  class_code: cls,
  class_name: CLASSES.find((c) => c.code === cls)?.label ?? null,
  family_code: null,
  family_name: null,
  subfamily_code: null,
  subfamily_name: null,
  criticality_code: crit,
  criticality_to_review: false,
  status_code: status,
  org_node_id: site === "Station de pompage" ? 3 : 4,
  org_node_name: site,
  org_path: `Usine de Bordj › ${site}`,
  parent_asset_id: parentId,
  parent_asset_code: parentCode,
  parent_asset_name: parentId ? (ROWS[parentId - 1]?.[1] ?? null) : null,
  primary_meter_name: i % 3 === 0 ? "Compteur horaire" : null,
  primary_meter_reading: i % 3 === 0 ? 12840.5 + i * 311 : null,
  primary_meter_unit: i % 3 === 0 ? "h" : null,
  primary_meter_last_read_at: i % 3 === 0 ? at(-2) : null,
  external_id_count: 0,
  row_version: 1,
}));

/** The registry rows, shared with the equipment picker answer (overview-data.ts). */
export { ASSETS };

function orgRow(id: number, code: string, name: string, parent: number | null, owns: boolean) {
  return {
    node: {
      id,
      entity_sync_id: `org-${id}`,
      code,
      name,
      node_type_id: owns ? 2 : 1,
      parent_id: parent,
      ancestor_path: parent ? `/1/${id}/` : `/${id}/`,
      depth: parent ? 1 : 0,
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
    node_type_code: owns ? "site" : "plant",
    node_type_label: owns ? "Site" : "Usine",
    can_host_assets: true,
    can_own_work: owns,
    can_carry_cost_center: false,
    can_aggregate_kpis: true,
    can_receive_permits: true,
    child_count: parent ? 0 : 2,
  };
}

function cell(key: string, value: number, kind: "count" | "percent", extra = {}) {
  return {
    semantic_key: key,
    catalog_id: key.toLowerCase(),
    value,
    available: true,
    value_kind: kind,
    trend_sense: "neutral",
    ...extra,
  };
}

/** The plant rule of these samples: a permit for every order on a criticality A equipment. */
function permitPreview(args: Parameters<Answer>[0]) {
  const input = (args?.["input"] ?? {}) as Record<string, unknown>;
  const asset = ASSETS.find((a) => a.id === Number(input["equipment_id"]));
  const criticality = asset?.criticality_code ?? input["criticality_code"];
  if (criticality !== "A") return [];
  return [
    {
      rule_code: "CRITICALITY_A",
      rule_label: "Équipement critique",
      permit_type_code: "loto",
      permit_type_name: "Consignation (LOTO)",
    },
  ];
}

export const EQUIPMENT_ANSWERS: Record<string, Answer> = {
  list_breakdown_stops: () => [{ asset_id: 2, wo_id: 105, wo_code: "OT-2026-0418" }],
  preview_permit_requirement: permitPreview,
  list_org_tree: () => [
    orgRow(1, "USINE", "Usine de Bordj", null, false),
    orgRow(3, "SP", "Station de pompage", 1, true),
    orgRow(4, "CONC", "Atelier de concassage", 1, true),
  ],
  get_equipment_taxonomy_catalog: () => ({
    statuses: STATUSES,
    criticalities: [
      option(1, "A", "Critique"),
      option(2, "B", "Important"),
      option(3, "C", "Standard"),
      option(4, "D", "Faible"),
    ],
    classes: CLASSES,
    families: [],
    subfamilies: [],
  }),
  search_assets_page: () => ({ items: ASSETS, total: ASSETS.length }),
  get_equipment_registry_metrics: () => ({
    scoped_total: ASSETS.length,
    cells: [
      cell("EQUIP_STATUS_SUMMARY", 3, "count", { active_count: 5, down_count: 3 }),
      cell("EQUIP_CRITICAL_AT_RISK", 2, "count"),
      cell("EQUIP_HEALTH_SCORE", 78, "percent", { series: [60, 70, 82, 75, 78] }),
      cell("EQUIP_OPEN_WORK", 7, "count"),
      cell("EQUIP_STALE_METERS", 3, "count"),
    ],
  }),
  get_asset_health_score: (args) => ({
    asset_id: Number(args?.["assetId"] ?? 1),
    score: 82,
    label: "good",
  }),
  get_asset_characteristics: (args) => ({
    asset_id: Number(args?.["assetId"] ?? 1),
    family_code: null,
    family_label: null,
    items: [
      {
        code: "POWER_KW",
        label: "Puissance nominale",
        data_type: "number",
        unit_code: "kW",
        unit_symbol: "kW",
        required: false,
        definition_problem: null,
        value: "160",
      },
      {
        code: "FLOW",
        label: "Débit nominal",
        data_type: "number",
        unit_code: "m3h",
        unit_symbol: "m³/h",
        required: false,
        definition_problem: null,
        value: "420",
      },
    ],
    unlisted: [],
  }),
  get_asset_binding_summary: (args) => {
    const entry = (count: number) => ({ status: "available", count });
    return {
      asset_id: Number(args?.["assetId"] ?? 1),
      linked_di_count: entry(6),
      linked_wo_count: entry(14),
      linked_pm_plan_count: entry(3),
      linked_failure_event_count: entry(4),
      linked_document_count: entry(9),
      linked_iot_signal_count: entry(0),
      linked_erp_mapping_count: entry(1),
      open_di_count: entry(1),
      open_wo_count: entry(2),
      open_wo_rule: "WO ouverts : statuts non terminaux",
    };
  },
  get_reliability_asset_figures: (args) => ({
    equipment_id: Number(args?.["equipmentId"] ?? 1),
    period_start: String(args?.["periodStart"] ?? at(-365)),
    period_end: String(args?.["periodEnd"] ?? at(0)),
    window_too_short: false,
    failures: 4,
    observed: {
      since: at(-200),
      hours: 4800,
      mtbf_failures: 3,
      too_short: false,
      rates_available_from: null,
      commissioning_missing: false,
    },
    downtime_hours: 36.5,
    mtbf_hours: 1600,
    mttr_hours: 9.1,
    availability_operational: 0.994,
    availability_inherent: 0.996,
  }),
  list_repeat_failure_assets: () => ({
    rule: { min_failures: 3, window_days: 90, since: at(-90) },
    assets: [
      {
        asset_id: 1,
        asset_code: "PMP-101",
        asset_name: "Pompe de reprise eau brute",
        failure_count: 4,
        last_failure_at: at(-6),
      },
    ],
  }),
  list_asset_tree_level: (args) => {
    const parentId = (args?.["parentId"] as number | null | undefined) ?? null;
    const items = ASSETS.filter((a) => (a.parent_asset_id ?? null) === parentId).map((a) => ({
      ...a,
      child_count: ASSETS.filter((c) => c.parent_asset_id === a.id).length,
      is_match: true,
    }));
    return { parent_id: parentId, items, total: items.length };
  },
  get_asset_by_id: (args) => {
    const a = ASSETS.find((x) => x.id === Number(args?.["assetId"])) ?? ASSETS[0] ?? ({} as never);
    return {
      ...a,
      class_id: CLASSES.find((c) => c.code === a.class_code)?.id ?? null,
      criticality_value_id: null,
      manufacturer: "Grundfos",
      model: "NK 125-250",
      serial_number: `SN-${a.asset_code}-0421`,
      maintainable_boundary: true,
      rams_schedule_reference_value_id: null,
      rams_schedule_reference_value_name: null,
      rams_utilization_factor: 1,
      commissioned_at: at(-900),
      decommissioned_at: null,
      purchase_date: at(-950),
      warranty_expiry_date: at(210),
      replacement_value: 48500,
      cost_center_code: "CC-PUMP",
      org_cost_center_code: null,
      notes: null,
      created_at: at(-900),
      updated_at: at(-12),
      deleted_at: null,
      row_version: 3,
    };
  },
};
