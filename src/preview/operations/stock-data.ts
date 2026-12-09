// DESIGN PREVIEW ONLY: stand-in answers for the Stocks screen (see main.tsx). The figures follow the
// backend's own rules (available = on hand - reserved), so no card contradicts another.
type Answer = (args: Record<string, unknown> | undefined) => unknown;

const NOW = new Date().toISOString();

const FAMILIES = [
  { id: 1, code: "BEARING", name: "Roulements", description: null },
  { id: 2, code: "SEAL", name: "Joints et garnitures", description: null },
  { id: 3, code: "FILTER", name: "Filtres", description: null },
  { id: 4, code: "ELEC", name: "Électricité", description: null },
  { id: 5, code: "LUBE", name: "Lubrifiants", description: null },
].map((f) => ({ ...f, is_active: 1, created_at: NOW, updated_at: NOW }));

const WAREHOUSES = [
  { id: 1, code: "MAG-PRI", name: "Magasin principal" },
  { id: 2, code: "MAG-ATE", name: "Magasin atelier" },
].map((w) => ({ ...w, is_active: 1, created_at: NOW }));

const LOCATIONS = [
  { id: 1, warehouse_id: 1, warehouse_code: "MAG-PRI", code: "A-01", name: "Rayon A-01" },
  { id: 2, warehouse_id: 1, warehouse_code: "MAG-PRI", code: "B-03", name: "Rayon B-03" },
  { id: 3, warehouse_id: 2, warehouse_code: "MAG-ATE", code: "ATE-01", name: "Armoire atelier" },
].map((l, i) => ({
  ...l,
  is_default: i === 0 ? 1 : 0,
  is_active: 1,
  created_at: NOW,
  updated_at: NOW,
  row_version: 1,
}));

interface Seed {
  code: string;
  name: string;
  family: number;
  unit: string;
  onHand: number;
  reserved: number;
  min: number;
  reorder: number;
  cost: number | null;
  critical?: boolean;
  wh?: number;
}

const SEEDS: Seed[] = [
  {
    code: "ART-0001",
    name: "Roulement à billes 6205-2RS",
    family: 1,
    unit: "pce",
    onHand: 24,
    reserved: 4,
    min: 10,
    reorder: 14,
    cost: 12.5,
    critical: true,
  },
  {
    code: "ART-0002",
    name: "Roulement à rouleaux 22216 E",
    family: 1,
    unit: "pce",
    onHand: 3,
    reserved: 2,
    min: 4,
    reorder: 6,
    cost: 186,
    critical: true,
  },
  {
    code: "ART-0003",
    name: "Garniture mécanique 45 mm",
    family: 2,
    unit: "pce",
    onHand: 6,
    reserved: 1,
    min: 2,
    reorder: 3,
    cost: 342,
  },
  {
    code: "ART-0004",
    name: "Joint torique NBR 80x3",
    family: 2,
    unit: "pce",
    onHand: 120,
    reserved: 0,
    min: 40,
    reorder: 60,
    cost: 0.9,
  },
  {
    code: "ART-0005",
    name: "Filtre à huile hydraulique",
    family: 3,
    unit: "pce",
    onHand: 0,
    reserved: 0,
    min: 3,
    reorder: 4,
    cost: 58,
    wh: 2,
  },
  {
    code: "ART-0006",
    name: "Filtre à air compresseur",
    family: 3,
    unit: "pce",
    onHand: 8,
    reserved: 2,
    min: 4,
    reorder: 6,
    cost: 24.7,
  },
  {
    code: "ART-0007",
    name: "Contacteur 32 A 24 V",
    family: 4,
    unit: "pce",
    onHand: 5,
    reserved: 0,
    min: 2,
    reorder: 3,
    cost: 41,
    wh: 2,
  },
  {
    code: "ART-0008",
    name: "Variateur de fréquence 7,5 kW",
    family: 4,
    unit: "pce",
    onHand: 1,
    reserved: 0,
    min: 1,
    reorder: 1,
    cost: 1480,
    critical: true,
  },
  {
    code: "ART-0009",
    name: "Graisse EP2 cartouche 400 g",
    family: 5,
    unit: "pce",
    onHand: 36,
    reserved: 6,
    min: 20,
    reorder: 30,
    cost: 6.2,
  },
  {
    code: "ART-0010",
    name: "Huile hydraulique HV46",
    family: 5,
    unit: "L",
    onHand: 410,
    reserved: 60,
    min: 200,
    reorder: 300,
    cost: 3.1,
  },
];

const ARTICLES = SEEDS.map((s, i) => {
  const family = FAMILIES.find((f) => f.id === s.family) ?? FAMILIES[0];
  const wh = WAREHOUSES.find((w) => w.id === (s.wh ?? 1)) ?? WAREHOUSES[0];
  const loc = LOCATIONS.find((l) => l.warehouse_id === wh?.id) ?? LOCATIONS[0];
  return {
    id: i + 1,
    article_code: s.code,
    article_name: s.name,
    family_id: family?.id ?? null,
    family_code: family?.code ?? null,
    family_name: family?.name ?? null,
    unit_value_id: 1,
    unit_code: s.unit.toUpperCase(),
    unit_label: s.unit === "L" ? "Litre" : "Pièce",
    unit_symbol: s.unit,
    criticality_value_id: s.critical ? 1 : 3,
    criticality_code: s.critical ? "A" : "C",
    criticality_label: s.critical ? "Critique" : "Standard",
    stocking_type_value_id: 1,
    stocking_type_code: "STOCKED",
    stocking_type_label: "Stocké",
    tax_category_value_id: 1,
    tax_category_code: "STD",
    tax_category_label: "Taux normal",
    procurement_category_value_id: null,
    procurement_category_code: null,
    procurement_category_label: null,
    preferred_warehouse_id: wh?.id ?? null,
    preferred_warehouse_code: wh?.code ?? null,
    preferred_warehouse_name: wh?.name ?? null,
    preferred_location_id: loc?.id ?? null,
    preferred_location_code: loc?.code ?? null,
    preferred_location_name: loc?.name ?? null,
    min_stock: s.min,
    max_stock: s.min * 4,
    reorder_point: s.reorder,
    safety_stock: Math.max(1, Math.round(s.min / 2)),
    manufacturer_name: null,
    manufacturer_part_number: null,
    oem_part_number: null,
    replenishment_policy_code: null,
    economic_order_qty: null,
    minimum_order_qty: null,
    maximum_order_qty: null,
    order_multiple_qty: null,
    lead_time_days: 14,
    review_period_days: null,
    abc_class_code: null,
    xyz_class_code: null,
    is_critical_spare: s.critical ? 1 : 0,
    requires_expiration: 0,
    shelf_life_days: null,
    requires_batch_tracking: 0,
    is_active: 1,
    row_version: 1,
    created_at: NOW,
    updated_at: NOW,
    on_hand_qty: s.onHand,
    reserved_qty: s.reserved,
    available_qty: s.onHand - s.reserved,
    avg_unit_cost: s.cost,
    stock_value: s.cost == null ? null : Math.round(s.cost * s.onHand * 100) / 100,
    unvalued_qty: 0,
    barcode: null,
    requires_serial_tracking: 0,
    reorder_trigger: null,
  };
});

function option(id: number, code: string, label: string) {
  return { id, code, label, fr_label: label, en_label: null, color: null, is_active: 1 };
}

const LOOKUPS: Record<string, ReturnType<typeof option>[]> = {
  "measure.units": [
    option(1, "PCE", "Pièce"),
    option(2, "L", "Litre"),
    option(3, "KG", "Kilogramme"),
  ],
  "equipment.criticality": [
    option(1, "A", "Critique"),
    option(2, "B", "Important"),
    option(3, "C", "Standard"),
  ],
  "inventory.stocking_type": [option(1, "STOCKED", "Stocké"), option(2, "NON_STOCK", "Non stocké")],
  "inventory.tax_category": [option(1, "STD", "Taux normal"), option(2, "RED", "Taux réduit")],
  "inventory.procurement_category": [
    option(1, "SPARES", "Pièces détachées"),
    option(2, "CONSUMABLE", "Consommables"),
  ],
};

const TOTAL_VALUE = ARTICLES.reduce((sum, a) => sum + (a.stock_value ?? 0), 0);

export const STOCK_ANSWERS: Record<string, Answer> = {
  get_lookup_values: (args) => LOOKUPS[String(args?.["domainKey"] ?? "").toLowerCase()] ?? [],
  get_inventory_valuation_report: (args) => ({
    as_at: NOW,
    group_by: String(args?.["groupBy"] ?? "article"),
    currency_code: "DZD",
    frozen_period_code: null,
    total_value: Math.round(TOTAL_VALUE * 100) / 100,
    unvalued_qty: 0,
    rows: FAMILIES.map((f) => {
      const rows = ARTICLES.filter((a) => a.family_id === f.id);
      return {
        group_id: f.id,
        group_code: f.code,
        group_name: f.name,
        quantity: rows.reduce((q, a) => q + a.on_hand_qty, 0),
        value: Math.round(rows.reduce((v, a) => v + (a.stock_value ?? 0), 0) * 100) / 100,
        unvalued_qty: 0,
        article_count: rows.length,
      };
    }),
  }),
  list_inventory_article_families: () => FAMILIES,
  list_inventory_warehouses: () => WAREHOUSES,
  list_inventory_locations: () => LOCATIONS,
  list_inventory_articles: () => ARTICLES,
  // Empty lists: the screens show their empty state rather than invented documents.
  ...Object.fromEntries(
    [
      "list_wo_parts_to_issue",
      "list_inventory_expiring_lots",
      "list_inventory_suppliers",
      "list_inventory_procurement_requisitions",
      "list_inventory_purchase_orders",
      "list_inventory_repairable_orders",
      "list_inventory_goods_receipts",
      "list_inventory_state_events",
      "get_procurement_alerts",
      "list_inventory_count_sessions",
      "list_inventory_reconciliation_runs",
      "list_inventory_transactions",
      "list_inventory_valuation_periods",
      "list_inventory_dormant_stock",
      "list_currency_exchange_rates",
      "list_procurement_approval_limits",
      "list_roles",
      "list_unit_conversions",
      "list_non_stock_articles",
    ].map((command): [string, Answer] => [command, () => []]),
  ),
  list_negative_stock_reviews: () => ({
    items: [],
    double_counts: [],
    closed_double_counts: [],
    double_postings: [],
    closed_double_postings: [],
    over_quantities: [],
    closed_over_quantities: [],
    over_reservations: [],
    pending_counts: [],
    self_approval_allowed: false,
  }),
  get_inventory_count_tolerance: () => ({
    value_threshold: null,
    percent_threshold: null,
    self_approval_allowed: false,
  }),
  get_procurement_dashboard_summary: () => ({
    open_requisitions: 0,
    pending_approval_pos: 0,
    open_pos: 0,
    overdue_pos: 0,
    pending_receipts: 0,
    low_stock_articles: ARTICLES.filter(
      (a) => a.reorder_point > 0 && a.available_qty <= a.reorder_point,
    ).length,
    critical_low_stock_articles: 0,
    repairables_in_repair: 0,
    active_suppliers_count: 0,
    receiving_today_count: 0,
    open_requisition_statuses: [],
    open_po_statuses: [],
    late_po_statuses: [],
  }),
};
