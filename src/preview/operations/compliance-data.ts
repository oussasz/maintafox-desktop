// DESIGN PREVIEW ONLY: stand-in answers for the Conformité screens (see main.tsx):
// Permis de travail, Mes cadenas, Inspections and Habilitations & formation.
// Shapes follow the services (permit-*, inspection-service, qualification-*, personnel-service).
type Args = Record<string, unknown> | undefined;
type Answer = (args: Args) => unknown;

const NOW = new Date();
function atH(hours: number): string {
  return new Date(NOW.getTime() + hours * 3_600_000).toISOString();
}
function at(days: number, hour = 8): string {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}
function day(days: number): string {
  return at(days).slice(0, 10);
}
const num = (v: unknown, fallback = 0): number => (typeof v === "number" ? v : fallback);

// ── People, teams, companies ────────────────────────────────────────────────────────────────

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

const COMPANY = {
  id: 1,
  name: "SOMEMI Maintenance",
  service_domain: "Maintenance industrielle",
  contract_start: day(-200),
  contract_end: day(165),
  contract_number: "CT-2026-014",
  contract_amount: 4_800_000,
  contract_alert_days: 30,
  consumed_amount: 1_950_000,
  contract_state: "active",
  contract_days_left: 165,
  wo_count: 14,
  wo_closed_with_deadline: 12,
  wo_on_time: 11,
  onboarding_status: "complete",
  insurance_status: "valid",
  notes: null,
  is_active: 1,
  created_at: at(-200),
  updated_at: at(-2),
};

// [id, code, name, type, teamId, position, category, companyId]
type PersonRow = [number, string, string, string, number | null, string, string, number | null];
const PEOPLE_ROWS: PersonRow[] = [
  [1, "EMP-0101", "Karim Haddad", "employee", 1, "Chef d'équipe mécanique", "supervisor", null],
  [2, "EMP-0102", "Nadia Benali", "employee", 2, "Chef d'équipe électricité", "supervisor", null],
  [3, "EMP-0103", "Samir Ouali", "employee", 1, "Technicien mécanicien", "technician", null],
  [4, "EMP-0104", "Yacine Belkacem", "employee", 1, "Mécanicien", "technician", null],
  [5, "EMP-0105", "Amine Ferhat", "employee", 2, "Électricien", "technician", null],
  [
    6,
    "EMP-0106",
    "Lilia Mansouri",
    "employee",
    3,
    "Technicienne instrumentation",
    "technician",
    null,
  ],
  [7, "EMP-0107", "Brahimi O.", "employee", 1, "Responsable maintenance", "engineer", null],
  [8, "EMP-0108", "Rachid Meziane", "employee", 3, "Automaticien", "technician", null],
  [9, "EXT-0021", "Hamid Rezig", "contractor", null, "Échafaudeur", "contractor", 1],
  [10, "EXT-0022", "Farid Tounsi", "contractor", null, "Soudeur", "contractor", 1],
];
function person(r: PersonRow) {
  const t = TEAMS.find((x) => x.id === r[4]);
  return {
    id: r[0],
    employee_code: r[1],
    full_name: r[2],
    employment_type: r[3],
    employment_origin: "internal",
    employment_status: "active",
    blocked_override: false,
    position_id: r[0],
    primary_entity_id: 3,
    primary_team_id: r[4],
    supervisor_id: null,
    home_schedule_reference_value_id: null,
    availability_status: "available",
    hire_date: day(-900),
    termination_date: null,
    email: null,
    phone: null,
    photo_path: null,
    hr_external_id: null,
    external_company_id: r[7],
    contract_number: null,
    contract_start_date: null,
    contract_end_date: null,
    notes: null,
    row_version: 1,
    created_at: at(-900),
    updated_at: at(-30),
    position_name: r[5],
    position_code: null,
    position_category: r[6],
    entity_name: "Station de pompage",
    team_name: t?.name ?? null,
    supervisor_name: null,
    schedule_name: null,
    company_name: r[7] ? COMPANY.name : null,
    sensitive_masked: false,
  };
}
const PEOPLE = PEOPLE_ROWS.map(person);
const personName = (id: number): string => PEOPLE_ROWS.find((p) => p[0] === id)?.[2] ?? "—";

// ── Permits ──────────────────────────────────────────────────────────────────────────────────

const PERMIT_TYPES_ROWS: [
  number,
  string,
  string,
  boolean,
  boolean,
  boolean,
  number | null,
  boolean,
][] = [
  // id, code, name (seeded English text), hse, gas, isolation, max hours, three-person
  [1, "loto", "LOTO", false, false, true, 24, true],
  [2, "hot_work", "Hot work", true, true, false, 8, false],
  [3, "confined_space", "Confined space", true, true, true, 8, true],
  [4, "cold_work", "Cold work", false, false, false, 72, false],
  [5, "electrical_lv", "Electrical LV", false, false, true, 12, false],
  [6, "work_at_height", "Work at height", true, false, false, 12, false],
];
const PERMIT_TYPES = PERMIT_TYPES_ROWS.map(([id, code, name, hse, gas, iso, max, three]) => ({
  id,
  entity_sync_id: `ptype-${id}`,
  code,
  name,
  name_ar: null,
  description: name,
  requires_hse_approval: hse,
  requires_operations_approval: false,
  requires_atmospheric_test: gas,
  max_duration_hours: max,
  mandatory_ppe_ids_json: "[]",
  mandatory_control_rules_json: "[]",
  requires_energy_isolation: iso,
  requires_three_person_removal: three,
  row_version: 1,
}));

const ASSETS: Record<string, { id: number; label: string }> = {
  "PMP-101": { id: 101, label: "Pompe de reprise eau brute" },
  "PMP-102": { id: 102, label: "Pompe de reprise eau brute (secours)" },
  "MOT-210": { id: 210, label: "Moteur électrique 160 kW" },
  "CVY-304": { id: 304, label: "Convoyeur à bande principal" },
  "FAN-410": { id: 410, label: "Ventilateur industriel" },
  "TNK-012": { id: 12, label: "Cuve tampon 250 m³" },
  "CMP-501": { id: 501, label: "Compresseur d'air" },
};

function permit(id: number, f: Record<string, unknown>) {
  const typeId = Number(f["type"] ?? 1);
  const ty = PERMIT_TYPES.find((x) => x.id === typeId) ?? PERMIT_TYPES[0];
  const assetCode = String(f["asset"] ?? "PMP-101");
  const a = ASSETS[assetCode] ?? { id: 101, label: "" };
  const wo = (f["wo"] as string | undefined) ?? null;
  const rest: Record<string, unknown> = { ...f };
  delete rest["type"];
  delete rest["asset"];
  delete rest["wo"];
  delete rest["woId"];
  return {
    id,
    entity_sync_id: `permit-${id}`,
    code: `PTW-2026-${String(40 + id).padStart(4, "0")}`,
    linked_work_order_id: typeof f["woId"] === "number" ? f["woId"] : wo ? 1000 + id : null,
    permit_type_id: ty?.id ?? 1,
    asset_id: a.id,
    entity_id: 3,
    status: "draft",
    requested_at: at(-2),
    issued_at: null,
    activated_at: null,
    expires_at: atH(24),
    closed_at: null,
    handed_back_at: null,
    row_version: 3,
    permit_type_code: ty?.code ?? null,
    permit_type_name: ty?.name ?? null,
    asset_code: assetCode,
    asset_label: a.label,
    linked_work_order_code: wo,
    permit_type_requires_energy_isolation: ty?.requires_energy_isolation ?? false,
    permit_type_requires_three_person_removal: ty?.requires_three_person_removal ?? false,
    created_by_id: 1,
    created_by_name: "Karim Haddad",
    submitted_by_id: null,
    submitted_by_name: null,
    submitted_at: null,
    approved_by_id: null,
    approved_by_name: null,
    approved_at: null,
    self_approved: false,
    cancel_reason: null,
    cancelled_by_id: null,
    cancelled_by_name: null,
    cancelled_at: null,
    ...rest,
  };
}

const SUBMITTED = {
  submitted_by_id: 1,
  submitted_by_name: "Karim Haddad",
  submitted_at: at(-2, 10),
};
const APPROVED = {
  ...SUBMITTED,
  approved_by_id: 2,
  approved_by_name: "Nadia Benali",
  approved_at: at(-1, 8),
};

const PERMITS = [
  permit(1, {
    status: "active",
    type: 1,
    asset: "PMP-101",
    wo: "OT-2026-0118",
    ...APPROVED,
    issued_at: at(0, 7),
    activated_at: at(0, 8),
    expires_at: atH(5),
  }),
  permit(2, {
    status: "active",
    type: 5,
    asset: "MOT-210",
    wo: "OT-2026-0121",
    ...APPROVED,
    issued_at: at(-1, 14),
    activated_at: at(-1, 15),
    expires_at: atH(-3),
  }),
  permit(3, {
    status: "issued",
    type: 3,
    asset: "TNK-012",
    wo: "OT-2026-0125",
    ...APPROVED,
    issued_at: at(0, 9),
    expires_at: atH(20),
  }),
  permit(4, { status: "approved", type: 2, asset: "CVY-304", wo: "OT-2026-0127", ...APPROVED }),
  permit(5, {
    status: "pending_review",
    type: 6,
    asset: "FAN-410",
    wo: "OT-2026-0130",
    ...SUBMITTED,
  }),
  permit(6, { status: "draft", type: 4, asset: "CMP-501", requested_at: at(0, 6) }),
  permit(7, {
    status: "suspended",
    type: 1,
    asset: "PMP-102",
    wo: "OT-2026-0401",
    // Work order 5 of the sample list (OT-2026-0401, in progress), so its permit gate shows the suspension.
    woId: 5,
    ...APPROVED,
    issued_at: at(-2, 7),
    activated_at: at(-2, 8),
    expires_at: atH(14),
  }),
  permit(8, {
    status: "revalidation_required",
    type: 3,
    asset: "TNK-012",
    wo: "OT-2026-0109",
    ...APPROVED,
    issued_at: at(-3, 7),
    activated_at: at(-3, 8),
    expires_at: atH(9),
  }),
  permit(9, {
    status: "handed_back",
    type: 1,
    asset: "PMP-101",
    wo: "OT-2026-0098",
    ...APPROVED,
    issued_at: at(-6, 7),
    activated_at: at(-6, 8),
    handed_back_at: at(-5, 16),
    expires_at: at(-5, 17),
  }),
  permit(10, {
    status: "closed",
    type: 2,
    asset: "CVY-304",
    wo: "OT-2026-0091",
    ...APPROVED,
    issued_at: at(-9, 7),
    activated_at: at(-9, 8),
    closed_at: at(-8, 12),
    expires_at: at(-8, 17),
  }),
  permit(11, {
    status: "cancelled",
    type: 5,
    asset: "MOT-210",
    ...SUBMITTED,
    cancel_reason: "Intervention reportée : pièce de rechange non livrée",
    cancelled_by_id: 2,
    cancelled_by_name: "Nadia Benali",
    cancelled_at: at(-4, 11),
  }),
  permit(12, {
    status: "expired",
    type: 4,
    asset: "CMP-501",
    wo: "OT-2026-0087",
    ...APPROVED,
    issued_at: at(-12, 7),
    expires_at: at(-11, 17),
  }),
];
const permitById = (id: number) => {
  const found = PERMITS.find((p) => p.id === id) ?? PERMITS[0];
  if (!found) throw new Error("preview: no permit sample");
  return found;
};

const ENERGY = [
  {
    id: 1,
    code: "electrical",
    label: "Électrique",
    label_en: "Electrical",
    review_required: false,
  },
  { id: 2, code: "hydraulic", label: "Hydraulique", label_en: "Hydraulic", review_required: false },
  { id: 3, code: "mechanical", label: "Mécanique", label_en: "Mechanical", review_required: false },
  { id: 4, code: "pneumatic", label: "Pneumatique", label_en: "Pneumatic", review_required: false },
];
const METHODS = [
  {
    id: 11,
    code: "lock_breaker",
    label: "Cadenassage disjoncteur",
    label_en: "Breaker lockout",
    review_required: false,
  },
  {
    id: 12,
    code: "lock_valve",
    label: "Cadenassage vanne",
    label_en: "Valve lockout",
    review_required: false,
  },
  { id: 13, code: "blind", label: "Joint plein", label_en: "Blind flange", review_required: false },
];

function iso(id: number, permitId: number, f: Record<string, unknown>) {
  return {
    id,
    entity_sync_id: `iso-${id}`,
    permit_id: permitId,
    isolation_point: "",
    energy_type: "",
    isolation_method: "",
    energy_type_id: 1,
    energy_type_code: "electrical",
    energy_type_label: "Électrique",
    isolation_method_id: 11,
    isolation_method_label: "Cadenassage disjoncteur",
    mapping_review_required: false,
    lock_number: null,
    applied_by_id: null,
    verified_by_id: null,
    applied_at: null,
    verified_at: null,
    zero_energy_note: null,
    removal_verified_at: null,
    removal_verified_by_id: null,
    row_version: 2,
    applied_by_name: null,
    verified_by_name: null,
    removal_verified_by_name: null,
    cancelled_at: null,
    cancelled_by_id: null,
    cancelled_by_name: null,
    removed_by_id: null,
    removed_by_name: null,
    removed_at: null,
    forced_removal: false,
    forced_authorized_by_id: null,
    forced_authorized_by_name: null,
    forced_reason: null,
    forced_worker_absent: false,
    forced_contact_attempts: [] as unknown[],
    informed_by_id: null,
    informed_by_name: null,
    informed_at: null,
    informed_method: null,
    informed_in_app: false,
    removal_unsettled: false,
    ...f,
  };
}
const APPLIED = (h: number) => ({
  applied_by_id: 4,
  applied_by_name: "Yacine Belkacem",
  applied_at: atH(h),
});
const VERIFIED = (h: number) => ({
  verified_by_id: 5,
  verified_by_name: "Amine Ferhat",
  verified_at: atH(h),
  zero_energy_note: "Absence de tension contrôlée au VAT, pression résiduelle nulle.",
});

const ISOLATIONS = [
  iso(1, 1, {
    isolation_point: "Vanne de refoulement DN200 (V-101)",
    energy_type_id: 2,
    energy_type_code: "hydraulic",
    energy_type_label: "Hydraulique",
    isolation_method_id: 12,
    isolation_method_label: "Cadenassage vanne",
    lock_number: "CAD-0417",
    ...APPLIED(-6),
    ...VERIFIED(-5),
  }),
  iso(2, 1, {
    isolation_point: "Disjoncteur Q12 — armoire MCC-3",
    lock_number: "CAD-0418",
    ...APPLIED(-6),
    ...VERIFIED(-5),
  }),
  iso(3, 1, {
    isolation_point: "Vanne d'aspiration DN250 (V-100)",
    energy_type_id: 2,
    energy_type_code: "hydraulic",
    energy_type_label: "Hydraulique",
    isolation_method_id: 12,
    isolation_method_label: "Cadenassage vanne",
    lock_number: "CAD-0419",
  }),
  iso(4, 2, {
    isolation_point: "Sectionneur moteur — cellule 6B",
    lock_number: "CAD-0302",
    ...APPLIED(-20),
    ...VERIFIED(-19),
  }),
  iso(5, 3, {
    isolation_point: "Joint plein sur piquage d'entrée DN150",
    energy_type_id: 2,
    energy_type_code: "hydraulic",
    energy_type_label: "Hydraulique",
    isolation_method_id: 13,
    isolation_method_label: "Joint plein",
    lock_number: "CAD-0509",
    ...APPLIED(-1),
  }),
  iso(6, 4, { isolation_point: "Sectionneur convoyeur CVY-304" }),
  iso(7, 7, {
    isolation_point: "Vanne de refoulement DN200 (V-102)",
    energy_type_id: 2,
    energy_type_code: "hydraulic",
    energy_type_label: "Hydraulique",
    isolation_method_id: 12,
    isolation_method_label: "Cadenassage vanne",
    lock_number: "CAD-0377",
    ...APPLIED(-40),
    ...VERIFIED(-39),
  }),
  iso(8, 9, {
    isolation_point: "Vanne de refoulement DN200 (V-101)",
    energy_type_id: 2,
    energy_type_code: "hydraulic",
    energy_type_label: "Hydraulique",
    isolation_method_id: 12,
    isolation_method_label: "Cadenassage vanne",
    lock_number: "CAD-0301",
    ...APPLIED(-140),
    ...VERIFIED(-139),
    removed_by_id: 4,
    removed_by_name: "Yacine Belkacem",
    removed_at: atH(-121),
    removal_verified_at: atH(-120),
    removal_verified_by_id: 5,
    removal_verified_by_name: "Amine Ferhat",
  }),
  iso(9, 9, {
    isolation_point: "Disjoncteur Q07 — armoire MCC-3",
    lock_number: "CAD-0302",
    ...APPLIED(-140),
    ...VERIFIED(-139),
    removed_by_id: 5,
    removed_by_name: "Amine Ferhat",
    removed_at: atH(-121),
    forced_removal: true,
    forced_authorized_by_id: 2,
    forced_authorized_by_name: "Nadia Benali",
    forced_reason:
      "Le titulaire du cadenas a quitté le site (fin de poste) ; remise en service urgente.",
    forced_worker_absent: true,
    forced_contact_attempts: [
      { at: atH(-124), method: "phone", result: "Pas de réponse" },
      { at: atH(-123), method: "sms", result: "Message envoyé, sans réponse" },
    ],
  }),
  iso(10, 10, {
    isolation_point: "Sectionneur convoyeur CVY-304",
    ...APPLIED(-210),
    ...VERIFIED(-209),
    removed_by_id: 4,
    removed_by_name: "Yacine Belkacem",
    removed_at: atH(-196),
    removal_verified_at: atH(-195),
    removal_verified_by_id: 5,
    removal_verified_by_name: "Amine Ferhat",
    lock_number: "CAD-0288",
  }),
  iso(11, 5, { isolation_point: "Disjoncteur Q03 — ventilateur FAN-410" }),
];
const FORCED_UNTOLD = ISOLATIONS.filter((i) => i.forced_removal && i.informed_at == null);

const HANDOVERS = [
  {
    id: 1,
    entity_sync_id: "ho-1",
    permit_id: 1,
    handed_from_role: "shift_supervisor_day",
    handed_to_role: "shift_supervisor_night",
    handed_from_label: "Chef de poste (jour)",
    handed_to_label: "Chef de poste (nuit)",
    confirmation_note: "Travaux en cours sur la garniture ; cadenas CAD-0417 et CAD-0418 en place.",
    signed_at: atH(-1),
    signed_by_id: 1,
    signed_by_name: "Karim Haddad",
    received_by_id: 2,
    received_by_name: "Nadia Benali",
    row_version: 1,
  },
  {
    id: 2,
    entity_sync_id: "ho-2",
    permit_id: 9,
    handed_from_role: "shift_supervisor_day",
    handed_to_role: "operations",
    handed_from_label: "Chef de poste (jour)",
    handed_to_label: "Exploitation",
    confirmation_note: "Pompe remise à l'exploitation, essais de débit concluants.",
    signed_at: at(-5, 16),
    signed_by_id: 1,
    signed_by_name: "Karim Haddad",
    received_by_id: 2,
    received_by_name: "Nadia Benali",
    row_version: 1,
  },
];
const SUSPENSIONS = [
  {
    id: 1,
    entity_sync_id: "susp-1",
    permit_id: 7,
    reason: "Alarme gaz détecteur zone B : arrêt des travaux le temps de la levée de doute.",
    suspended_by_id: 2,
    suspended_at: atH(-4),
    reinstated_by_id: null,
    reinstated_at: null,
    reactivation_conditions: "Nouveau test atmosphérique conforme et accord de l'HSE.",
    row_version: 1,
    suspended_by_name: "Nadia Benali",
    reinstated_by_name: null,
  },
  {
    id: 2,
    entity_sync_id: "susp-2",
    permit_id: 1,
    reason: "Pause de sécurité suite à une coactivité.",
    suspended_by_id: 1,
    suspended_at: atH(-3),
    reinstated_by_id: 2,
    reinstated_at: atH(-2),
    reactivation_conditions: "Coactivité levée.",
    row_version: 2,
    suspended_by_name: "Karim Haddad",
    reinstated_by_name: "Nadia Benali",
  },
];

const GAS_LIMITS = {
  o2_min_percent: 19.5,
  o2_max_percent: 23.5,
  lel_max_percent: 10,
  h2s_max_ppm: 10,
  co_max_ppm: 35,
};
function gasTest(id: number, permitId: number, f: Record<string, unknown>) {
  return {
    id,
    entity_sync_id: `gas-${id}`,
    permit_id: permitId,
    o2_percent: 20.9,
    lel_percent: 0,
    h2s_ppm: 0,
    co_ppm: 2,
    measured_at: atH(-2),
    measured_by_id: 5,
    measured_by_name: "Amine Ferhat",
    instrument: "MSA Altair 4XR n° 2231",
    row_version: 1,
    within_limits: true,
    counts: true,
    ...f,
  };
}
const GAS_TESTS: Record<number, unknown[]> = {
  3: [
    gasTest(1, 3, {}),
    gasTest(2, 3, { measured_at: atH(-6), counts: false, lel_percent: 12, within_limits: false }),
  ],
  4: [gasTest(3, 4, { lel_percent: 1 })],
  8: [gasTest(4, 8, { measured_at: atH(-30), counts: false })],
};

function safety(id: number) {
  const p = permitById(id);
  const ty = PERMIT_TYPES.find((x) => x.id === p.permit_type_id) ?? PERMIT_TYPES[0];
  const blockers: { code: string; params: Record<string, string> }[] = [];
  if (id === 3) {
    blockers.push({
      code: "GATE_PERMIT_WORKER_INDUCTION_MISSING",
      params: { worker: "Farid Tounsi", permit: p.code },
    });
  }
  if (id === 4) {
    blockers.push({ code: "GATE_PERMIT_GAS_TEST_MISSING", params: { permit: p.code } });
  }
  return {
    permit_id: id,
    permit_status: p.status,
    permit_row_version: p.row_version,
    work_description: `Intervention sur ${p.asset_label ?? "l'équipement"} : ${
      id === 1 ? "remplacement de la garniture mécanique" : "travaux programmés selon l'OT lié"
    }.`,
    risk_assessment:
      "Énergie hydraulique résiduelle, chute d'objets, coactivité avec l'exploitation.",
    preventive_measures:
      "Consignation complète, balisage de la zone, présence d'un surveillant, extincteur à proximité.",
    ppe_required: "Casque, gants anti-coupure, lunettes, chaussures de sécurité.",
    requires_hse_approval: ty?.requires_hse_approval ?? false,
    requires_gas_test: ty?.requires_atmospheric_test ?? false,
    hse_approved_by_id: id === 3 ? 6 : null,
    hse_approved_by_name: id === 3 ? "Lilia Mansouri" : null,
    hse_approved_at: id === 3 ? at(-1, 9) : null,
    hse_approval_note: id === 3 ? "Plan de sauvetage vérifié, ventilation forcée en place." : null,
    hse_self_approved: id === 3 ? false : null,
    gas_limits: GAS_LIMITS,
    gas_validity_hours: 4,
    gas_tests: GAS_TESTS[id] ?? [],
    issue_blockers: blockers,
  };
}

function lock(id: number, permitId: number, workerId: number, f: Record<string, unknown>) {
  return {
    id,
    entity_sync_id: `lock-${id}`,
    permit_id: permitId,
    worker_id: workerId,
    lock_number: "",
    placed_by_id: 0,
    placed_by_name: null,
    placed_at: atH(-5),
    removed_by_id: null,
    removed_by_name: null,
    removed_at: null,
    forced_removal: false,
    forced_reason: null,
    forced_authorized_by_id: null,
    forced_authorized_by_name: null,
    forced_worker_absent: false,
    forced_contact_attempts: [] as unknown[],
    informed_by_id: null,
    informed_by_name: null,
    informed_at: null,
    informed_method: null,
    informed_in_app: false,
    removal_unsettled: false,
    row_version: 1,
    ...f,
  };
}
const LOCKS = [
  lock(1, 1, 1, { lock_number: "CAD-0417-P", placed_by_id: 4, placed_by_name: "Yacine Belkacem" }),
  lock(2, 1, 3, { lock_number: "CAD-0455", placed_by_id: 9, placed_by_name: "Hamid Rezig" }),
  lock(3, 2, 6, { lock_number: "CAD-0302-P", placed_by_id: 7, placed_by_name: "Brahimi O." }),
  lock(4, 9, 8, {
    lock_number: "CAD-0302-S",
    placed_by_id: 3,
    placed_by_name: "Samir Ouali",
    placed_at: atH(-139),
    removed_by_id: 5,
    removed_by_name: "Amine Ferhat",
    removed_at: atH(-121),
    forced_removal: true,
    forced_reason: "Titulaire absent, remise en service urgente.",
    forced_authorized_by_id: 2,
    forced_authorized_by_name: "Nadia Benali",
    forced_worker_absent: true,
    forced_contact_attempts: [{ at: atH(-124), method: "phone", result: "Pas de réponse" }],
  }),
];

function worker(id: number, permitId: number, f: Record<string, unknown>) {
  const pid = f["personnel_id"] as number | null | undefined;
  return {
    id,
    entity_sync_id: `worker-${id}`,
    permit_id: permitId,
    personnel_id: pid ?? null,
    personnel_name: pid ? personName(pid) : null,
    employee_code: pid ? (PEOPLE_ROWS.find((p) => p[0] === pid)?.[1] ?? null) : null,
    external_name: null,
    external_company_id: null,
    company_name: null,
    is_external: false,
    role_on_permit: "Intervenant",
    induction_at: null,
    induction_by_id: null,
    induction_by_name: null,
    added_by_id: 1,
    added_by_name: "Karim Haddad",
    added_at: atH(-30),
    withdrawn_at: null,
    row_version: 1,
    is_me: false,
    open_lock: null,
    blockers: [] as unknown[],
    ...f,
  };
}
const lockOf = (id: number) => LOCKS.find((l) => l.id === id) ?? null;
const WORKERS = [
  worker(1, 1, { personnel_id: 4, role_on_permit: "Mécanicien", open_lock: lockOf(1) }),
  worker(2, 1, {
    personnel_id: 5,
    role_on_permit: "Électricien",
    blockers: [
      {
        code: "GATE_PERMIT_WORKER_QUALIFICATION_EXPIRED",
        params: {
          worker: "Amine Ferhat",
          qualification: "Habilitation électrique B1V",
          permit: "PTW-2026-0041",
          expires_at: day(-12),
        },
      },
    ],
  }),
  worker(3, 1, {
    personnel_id: null,
    external_name: "Hamid Rezig",
    external_company_id: 1,
    company_name: COMPANY.name,
    is_external: true,
    role_on_permit: "Échafaudeur",
    induction_at: atH(-8),
    induction_by_id: 1,
    induction_by_name: "Karim Haddad",
    open_lock: lockOf(2),
  }),
  worker(4, 1, { personnel_id: 7, role_on_permit: "Chef d'équipe", is_me: true }),
  worker(5, 2, { personnel_id: 5, role_on_permit: "Électricien" }),
  worker(6, 2, {
    personnel_id: 7,
    role_on_permit: "Chef d'équipe",
    is_me: true,
    open_lock: lockOf(3),
  }),
  worker(7, 3, {
    personnel_id: null,
    external_name: "Farid Tounsi",
    external_company_id: 1,
    company_name: COMPANY.name,
    is_external: true,
    role_on_permit: "Soudeur",
    blockers: [
      {
        code: "GATE_PERMIT_WORKER_INDUCTION_MISSING",
        params: { worker: "Farid Tounsi", permit: "PTW-2026-0043" },
      },
    ],
  }),
  worker(8, 9, { personnel_id: 3, role_on_permit: "Mécanicien" }),
];

function workersView(permitId: number) {
  const p = permitById(permitId);
  const locks = LOCKS.filter((l) => l.permit_id === permitId);
  return {
    permit_id: permitId,
    permit_status: p.status,
    workers: WORKERS.filter((w) => w.permit_id === permitId),
    locks,
    open_lock_count: locks.filter((l) => l.removed_at == null).length,
  };
}

const KPI_30D = { activated_count: 38, handed_back_on_time_count: 34, rate: 0.895 };

// ── Inspections ──────────────────────────────────────────────────────────────────────────────

const TEMPLATES = [
  [1, "RND-POMPES", "Ronde pompes et groupes de reprise", "Station de pompage", 45],
  [2, "RND-ELEC", "Ronde postes électriques MCC", "Salle électrique", 30],
  [3, "RND-CONV", "Ronde convoyeurs et tapis", "Atelier de broyage", 60],
  [4, "RND-HSE", "Contrôle extincteurs et douches de sécurité", "Site", 40],
  [5, "RND-AIR", "Ronde compresseurs et air comprimé", "Salle des machines", 25],
].map(([id, code, name, route, mins], i) => ({
  id: id as number,
  entity_sync_id: `tpl-${id}`,
  code: code as string,
  name: name as string,
  org_scope_id: 3,
  route_scope: route as string,
  estimated_duration_minutes: mins as number,
  is_active: i !== 4,
  current_version_id: 100 + (id as number),
  row_version: 2,
}));

function round(id: number, f: Record<string, unknown>) {
  return {
    id,
    entity_sync_id: `round-${id}`,
    template_id: 1,
    template_version_id: 101,
    scheduled_at: at(0, 8),
    assigned_to_id: 4,
    status: "scheduled",
    started_at: null,
    completed_at: null,
    reviewed_at: null,
    reviewed_by_id: null,
    review_note: null,
    completion_percentage: null,
    row_version: 1,
    schedule_id: 1,
    due_basis: "calendar",
    window_end_at: at(0, 18),
    assigned_team_id: null,
    due_meter_value: null,
    missed_at: null,
    ...f,
  };
}
function summary(r: ReturnType<typeof round>, f: Record<string, unknown>): Record<string, unknown> {
  const tpl = TEMPLATES.find((t) => t.id === r.template_id) ?? TEMPLATES[0];
  return {
    round: r,
    template_code: tpl?.code,
    template_name: tpl?.name,
    version_no: 2,
    requires_review: true,
    assigned_to_name: r.assigned_to_id ? personName(r.assigned_to_id) : null,
    assigned_team_name: null,
    schedule_code: "PLN-POMPES-J",
    schedule_name: "Ronde pompes quotidienne",
    is_overdue: false,
    reviewed_by_name: null,
    checkpoint_count: 12,
    recorded_count: 0,
    exception_count: 0,
    open_anomaly_count: 0,
    pending_sync_count: 0,
    ...f,
  };
}
const ROUNDS = [
  summary(
    round(1, {
      template_id: 1,
      status: "in_progress",
      started_at: atH(-1),
      completion_percentage: 58,
      scheduled_at: at(0, 7),
    }),
    {
      recorded_count: 7,
      exception_count: 1,
      open_anomaly_count: 1,
    },
  ),
  summary(
    round(2, {
      template_id: 2,
      status: "scheduled",
      assigned_to_id: 5,
      scheduled_at: at(0, 10),
      schedule_id: 2,
    }),
    {
      checkpoint_count: 9,
      schedule_code: "PLN-ELEC-J",
      schedule_name: "Ronde électrique quotidienne",
    },
  ),
  summary(
    round(3, {
      template_id: 3,
      status: "released",
      assigned_to_id: 3,
      scheduled_at: at(0, 13),
      schedule_id: 3,
    }),
    {
      checkpoint_count: 14,
      schedule_code: "PLN-CONV-J",
      schedule_name: "Ronde convoyeurs",
    },
  ),
  summary(
    round(4, {
      template_id: 1,
      status: "scheduled",
      assigned_to_id: 4,
      scheduled_at: at(-1, 7),
      window_end_at: at(-1, 18),
    }),
    {
      is_overdue: true,
    },
  ),
  summary(
    round(5, {
      template_id: 4,
      status: "scheduled",
      assigned_to_id: null,
      assigned_team_id: 1,
      scheduled_at: at(-3, 9),
      schedule_id: 4,
      window_end_at: at(-3, 17),
    }),
    {
      is_overdue: true,
      assigned_to_name: null,
      assigned_team_name: "Équipe mécanique A",
      checkpoint_count: 20,
      schedule_code: "PLN-HSE-M",
      schedule_name: "Contrôle HSE mensuel",
    },
  ),
  summary(
    round(6, {
      template_id: 1,
      status: "completed_with_findings",
      completed_at: at(-1, 9),
      started_at: at(-1, 8),
      completion_percentage: 100,
      scheduled_at: at(-1, 7),
    }),
    {
      recorded_count: 12,
      exception_count: 3,
      open_anomaly_count: 2,
    },
  ),
  summary(
    round(7, {
      template_id: 2,
      status: "completed",
      assigned_to_id: 5,
      completed_at: at(-2, 11),
      started_at: at(-2, 10),
      completion_percentage: 100,
      scheduled_at: at(-2, 10),
      schedule_id: 2,
    }),
    {
      checkpoint_count: 9,
      recorded_count: 9,
    },
  ),
  summary(
    round(8, {
      template_id: 3,
      status: "reviewed",
      assigned_to_id: 3,
      completed_at: at(-4, 15),
      started_at: at(-4, 13),
      reviewed_at: at(-3, 8),
      reviewed_by_id: 1,
      completion_percentage: 100,
      scheduled_at: at(-4, 13),
      schedule_id: 3,
    }),
    {
      checkpoint_count: 14,
      recorded_count: 14,
      reviewed_by_name: "Karim Haddad",
    },
  ),
  summary(
    round(9, {
      template_id: 5,
      status: "missed",
      assigned_to_id: 8,
      scheduled_at: at(-6, 9),
      missed_at: at(-5, 9),
      schedule_id: 5,
    }),
    {
      checkpoint_count: 8,
      schedule_code: "PLN-AIR-H",
      schedule_name: "Ronde air comprimé hebdomadaire",
    },
  ),
  summary(
    round(10, {
      template_id: 1,
      status: "reviewed",
      completed_at: at(-8, 9),
      started_at: at(-8, 8),
      reviewed_at: at(-7, 8),
      reviewed_by_id: 1,
      completion_percentage: 100,
      scheduled_at: at(-8, 7),
    }),
    {
      recorded_count: 12,
      reviewed_by_name: "Karim Haddad",
    },
  ),
];

const CHECKS: [
  string,
  string,
  string,
  number | null,
  number | null,
  number | null,
  number | null,
  string | null,
][] = [
  // code, description, type, normal min, normal max, warning min, warning max, unit
  ["P1", "Pression de refoulement", "numeric", 3.5, 5.5, 3, 6, "bar"],
  ["P2", "Température palier côté accouplement", "numeric", 20, 70, 10, 85, "°C"],
  ["P3", "Vibrations globales", "numeric", 0, 4.5, 0, 7.1, "mm/s"],
  ["P4", "Absence de fuite à la garniture", "pass_fail", null, null, null, null, null],
  ["P5", "Niveau d'huile palier", "pass_fail", null, null, null, null, null],
  ["P6", "Bruit anormal", "observation", null, null, null, null, null],
];
const CHECKPOINTS = CHECKS.map((c, i) => ({
  id: 500 + i,
  entity_sync_id: `cp-${i}`,
  template_version_id: 101,
  sequence_order: i + 1,
  asset_id: 101,
  component_id: null,
  checkpoint_code: c[0],
  description: c[1],
  check_type: c[2],
  measurement_unit_id: null,
  measurement_unit: c[7],
  normal_min: c[3],
  normal_max: c[4],
  warning_min: c[5],
  warning_max: c[6],
  requires_photo: i === 3,
  requires_comment_on_exception: true,
  row_version: 1,
}));

function result(i: number, status: string, value: number | null) {
  return {
    id: 900 + i,
    entity_sync_id: `res-${i}`,
    round_id: 1,
    checkpoint_id: 500 + i,
    result_status: status,
    numeric_value: value,
    text_value: null,
    boolean_value: null,
    comment: status === "warning" ? "Légère montée en température, à surveiller." : null,
    recorded_at: atH(-1),
    recorded_by_id: 4,
    row_version: 1,
  };
}

function anomaly(id: number, f: Record<string, unknown>) {
  return {
    id,
    round_id: 6,
    result_id: 910,
    anomaly_type: "threshold_exceeded",
    severity: 2,
    description: "",
    linked_di_id: null,
    linked_work_order_id: null,
    requires_permit_review: false,
    resolution_status: "open",
    routing_decision: null,
    entity_sync_id: `ano-${id}`,
    row_version: 1,
    ...f,
  };
}
function anomalyRow(id: number, a: Record<string, unknown>, f: Record<string, unknown>) {
  return {
    anomaly: anomaly(id, a),
    round_status: "completed_with_findings",
    round_scheduled_at: at(-1, 7),
    round_completed_at: at(-1, 9),
    template_code: "RND-POMPES",
    template_name: "Ronde pompes et groupes de reprise",
    checkpoint_id: 502,
    checkpoint_code: "P3",
    checkpoint_description: "Vibrations globales",
    check_type: "numeric",
    measurement_unit: "mm/s",
    normal_min: 0,
    normal_max: 4.5,
    warning_min: 0,
    warning_max: 7.1,
    asset_id: 101,
    asset_code: "PMP-101",
    asset_name: "Pompe de reprise eau brute",
    asset_has_location: true,
    result_status: "fail",
    numeric_value: 8.2,
    text_value: null,
    result_comment: "Vibrations élevées côté accouplement.",
    recorded_at: at(-1, 8),
    violation_direction: "above",
    violation_limit: 7.1,
    linked_di_code: null,
    linked_di_title: null,
    linked_di_status: null,
    linked_wo_code: null,
    linked_wo_title: null,
    ...f,
  };
}
const ANOMALY_ROWS = [
  anomalyRow(
    1,
    { description: "Vibrations au-dessus du seuil d'alerte (8,2 mm/s)", severity: 3 },
    {},
  ),
  anomalyRow(
    2,
    { description: "Température palier élevée (82 °C)", severity: 2, round_id: 6 },
    {
      checkpoint_code: "P2",
      checkpoint_description: "Température palier côté accouplement",
      measurement_unit: "°C",
      normal_min: 20,
      normal_max: 70,
      warning_min: 10,
      warning_max: 85,
      result_status: "warning",
      numeric_value: 82,
      violation_limit: 70,
    },
  ),
  anomalyRow(
    3,
    {
      description: "Fuite visible à la garniture",
      severity: 2,
      round_id: 1,
      resolution_status: "triaged",
      routing_decision: "di",
      linked_di_id: 3,
    },
    {
      round_status: "in_progress",
      checkpoint_code: "P4",
      checkpoint_description: "Absence de fuite à la garniture",
      check_type: "pass_fail",
      measurement_unit: null,
      normal_min: null,
      normal_max: null,
      warning_min: null,
      warning_max: null,
      numeric_value: null,
      violation_direction: null,
      violation_limit: null,
      linked_di_code: "DI-2026-0044",
      linked_di_title: "Fuite garniture pompe de reprise PMP-101",
      linked_di_status: "submitted",
    },
  ),
  anomalyRow(
    4,
    {
      description: "Éclairage de secours HS dans la salle MCC",
      severity: 1,
      round_id: 7,
      resolution_status: "deferred",
    },
    {
      template_code: "RND-ELEC",
      template_name: "Ronde postes électriques MCC",
      asset_code: "MCC-03",
      asset_name: "Armoire MCC-3",
      checkpoint_code: "E4",
      checkpoint_description: "Éclairage de secours",
      check_type: "pass_fail",
      measurement_unit: null,
      numeric_value: null,
      normal_min: null,
      normal_max: null,
      warning_min: null,
      warning_max: null,
      violation_direction: null,
      violation_limit: null,
    },
  ),
  anomalyRow(
    5,
    {
      description: "Courroie convoyeur effilochée",
      severity: 2,
      round_id: 8,
      resolution_status: "resolved",
      routing_decision: "wo",
      linked_work_order_id: 1090,
    },
    {
      template_code: "RND-CONV",
      template_name: "Ronde convoyeurs et tapis",
      asset_code: "CVY-304",
      asset_name: "Convoyeur à bande principal",
      checkpoint_code: "C7",
      checkpoint_description: "État de la bande",
      check_type: "observation",
      measurement_unit: null,
      numeric_value: null,
      normal_min: null,
      normal_max: null,
      warning_min: null,
      warning_max: null,
      violation_direction: null,
      violation_limit: null,
      linked_wo_code: "OT-2026-0090",
      linked_wo_title: "Remplacement bande convoyeur CVY-304",
    },
  ),
];

function schedule(id: number, f: Record<string, unknown>, s: Record<string, unknown>) {
  const tpl = TEMPLATES.find((t) => t.id === (s["template_id"] ?? id)) ?? TEMPLATES[0];
  return {
    schedule: {
      id,
      entity_sync_id: `sch-${id}`,
      code: `PLN-${id}`,
      name: "",
      template_id: tpl?.id ?? 1,
      trigger_kind: "calendar",
      interval_unit: "day",
      interval_value: 1,
      anchor_at: at(-30, 7),
      meter_id: null,
      meter_interval: null,
      meter_start_reading: null,
      assigned_to_id: 4,
      assigned_team_id: null,
      grace_hours: 4,
      horizon_days: 14,
      is_active: true,
      last_generated_at: at(-1, 6),
      row_version: 1,
      created_at: at(-30),
      updated_at: at(-1),
      ...s,
    },
    template_code: tpl?.code,
    template_name: tpl?.name,
    assigned_to_name: null,
    assigned_team_name: null,
    meter_name: null,
    meter_unit: null,
    meter_asset_id: null,
    meter_asset_code: null,
    meter_lifetime_reading: null,
    next_due_at: at(1, 7),
    open_round_count: 2,
    overdue_round_count: 0,
    missed_round_count: 0,
    ...f,
  };
}
const SCHEDULES = [
  schedule(
    1,
    { assigned_to_name: "Yacine Belkacem", overdue_round_count: 1, open_round_count: 3 },
    { code: "PLN-POMPES-J", name: "Ronde pompes quotidienne", template_id: 1 },
  ),
  schedule(
    2,
    { assigned_to_name: "Amine Ferhat" },
    { code: "PLN-ELEC-J", name: "Ronde électrique quotidienne", template_id: 2, assigned_to_id: 5 },
  ),
  schedule(
    3,
    { assigned_to_name: "Samir Ouali", next_due_at: at(2, 13) },
    {
      code: "PLN-CONV-J",
      name: "Ronde convoyeurs",
      template_id: 3,
      interval_unit: "day",
      interval_value: 2,
      assigned_to_id: 3,
    },
  ),
  schedule(
    4,
    { assigned_team_name: "Équipe mécanique A", overdue_round_count: 1, next_due_at: at(18, 9) },
    {
      code: "PLN-HSE-M",
      name: "Contrôle HSE mensuel",
      template_id: 4,
      interval_unit: "month",
      interval_value: 1,
      assigned_to_id: null,
      assigned_team_id: 1,
    },
  ),
  schedule(
    5,
    {
      assigned_to_name: "Rachid Meziane",
      meter_name: "Compteur d'heures",
      meter_unit: "h",
      meter_asset_id: 501,
      meter_asset_code: "CMP-501",
      meter_lifetime_reading: 7420,
      missed_round_count: 1,
      next_due_at: null,
    },
    {
      code: "PLN-AIR-H",
      name: "Ronde air comprimé (toutes les 500 h)",
      template_id: 5,
      trigger_kind: "meter",
      interval_unit: null,
      interval_value: null,
      meter_id: 1,
      meter_interval: 500,
      meter_start_reading: 7000,
      assigned_to_id: 8,
    },
  ),
];

const SIGNALS = [
  [101, "PMP-101", "Pompe de reprise eau brute", 3, 2, 2, 0.92],
  [304, "CVY-304", "Convoyeur à bande principal", 4, 1, 1, 0.85],
  [210, "MOT-210", "Moteur électrique 160 kW", 1, 0, 0, 1],
  [501, "CMP-501", "Compresseur d'air", 2, 1, 0, 0.6],
  [410, "FAN-410", "Ventilateur industriel", 0, 0, 0, 0.78],
].map(([eq, code, name, w, f, a, cov], i) => ({
  id: i + 1,
  entity_sync_id: `sig-${i}`,
  equipment_id: eq as number,
  period_start: at(-30),
  period_end: at(0),
  warning_count: w as number,
  fail_count: f as number,
  anomaly_open_count: a as number,
  checkpoint_coverage_ratio: cov as number,
  row_version: 1,
  asset_code: code as string,
  asset_name: name as string,
}));

function runner(roundId: number) {
  const s = (ROUNDS.find((r) => (r["round"] as { id: number }).id === roundId) ??
    ROUNDS[0]) as Record<string, unknown>;
  const results = [
    result(0, "pass", 4.2),
    result(1, "warning", 78),
    result(2, "pass", 3.1),
    result(3, "pass", null),
  ];
  return {
    summary: s,
    checkpoints: CHECKPOINTS.map((cp, i) => ({
      checkpoint: cp,
      asset_code: "PMP-101",
      asset_name: "Pompe de reprise eau brute",
      result: results[i] ?? null,
      evidence: [] as unknown[],
      open_anomalies: [] as unknown[],
      sync_state: results[i] ? "synced" : "not_recorded",
      missing: [] as string[],
      history:
        cp.check_type === "numeric"
          ? [3, 2, 1].map((d) => ({
              round_id: 100 + d,
              round_scheduled_at: at(-d, 7),
              recorded_at: at(-d, 8),
              result_status: "pass",
              numeric_value:
                (cp.normal_min ?? 0) +
                ((cp.normal_max ?? 5) - (cp.normal_min ?? 0)) * (0.4 + d / 20),
              text_value: null,
              boolean_value: null,
              comment: null,
            }))
          : [],
    })),
  };
}

// ── Training / qualifications ────────────────────────────────────────────────────────────────

const CERT_TYPES = [
  [1, "HAB-ELEC", "Habilitation électrique B1V / BR", "electrical", 36, 90],
  [2, "CONSIGN", "Consignation / déconsignation (LOTO)", "loto", 24, 60],
  [3, "CATEC", "Travail en espace confiné (CATEC)", "confined_space", 36, 90],
  [4, "TRAV-HAUT", "Travail en hauteur et port du harnais", "work_at_height", 36, 60],
  [5, "SOUD-135", "Soudage MAG 135", "welding", 60, 120],
  [6, "CACES-R489", "CACES chariots élévateurs R489", "lifting", 60, 120],
  [7, "SST", "Sauveteur secouriste du travail", "first_aid", 24, 60],
  [8, "PERMIS-FEU", "Permis de feu — opérateur", "hot_work", 36, 60],
].map(([id, code, name, category, months, lead]) => ({
  id: id as number,
  entity_sync_id: `cert-${id}`,
  code: code as string,
  name: name as string,
  default_validity_months: months as number,
  renewal_lead_days: lead as number,
  row_version: 1,
  category: category as string,
  description: null,
  is_active: true,
}));
const SKILLS = [
  { id: 1, code: "SK-ALIGN", label: "Alignement et roulements" },
  { id: 2, code: "SK-HYDRAU", label: "Hydraulique industrielle" },
  { id: 3, code: "SK-AUTOM", label: "Automatisme / API" },
];

const MATRIX_COLUMNS = [
  ...CERT_TYPES.map((c) => ({
    key: `cert:${c.id}`,
    kind: "certification" as const,
    id: c.id,
    code: c.code,
    label: c.name,
    category: c.category,
  })),
  ...SKILLS.map((s) => ({
    key: `skill:${s.id}`,
    kind: "skill" as const,
    id: s.id,
    code: s.code,
    label: s.label,
    category: "skill",
  })),
];
// One string per column (8 certifications, 3 skills):
// v valid, e expiring soon, x expired, p pending, r rejected, u unvalidated, - none.
const MATRIX_STATUS: Record<number, string> = {
  1: "vexv-v-vv-v-",
  2: "evvv-vv-vv-",
  3: "vvx--vev-v-",
  4: "vvvpv-vv-vv",
  5: "xvev--vvv--",
  6: "v-vvvu-vuvv",
  7: "vvvvvvv-vv-",
  8: "-v-v-x-v-vu",
  9: "-vv-v-vx-u-",
  10: "v--v-vpv---",
};
function matrixRow(p: ReturnType<typeof person>) {
  const codes = MATRIX_STATUS[p.id] ?? "-----------";
  const cells = MATRIX_COLUMNS.flatMap((col, i) => {
    const c = codes[i];
    if (!c || c === "-") return [];
    const status =
      c === "v"
        ? "valid"
        : c === "e"
          ? "expiring_soon"
          : c === "x"
            ? "expired"
            : c === "p"
              ? "pending"
              : c === "r"
                ? "rejected"
                : "unvalidated";
    const expires =
      col.kind === "skill"
        ? null
        : status === "valid"
          ? day(120 + i * 40 + p.id * 9)
          : status === "expiring_soon"
            ? day(7 + ((i + p.id) % 5) * 5)
            : status === "expired"
              ? day(-(10 + ((i + p.id) % 4) * 12))
              : status === "pending"
                ? day(300)
                : null;
    return [
      {
        key: col.key,
        status,
        level: col.kind === "skill" ? 2 + ((i + p.id) % 3) : null,
        expires_at: expires,
      },
    ];
  });
  return {
    personnel_id: p.id,
    full_name: p.full_name,
    employee_code: p.employee_code,
    employment_type: p.employment_type,
    team_id: p.primary_team_id,
    team_name: p.team_name,
    position_name: p.position_name,
    company_name: p.company_name,
    cells,
  };
}
function matrix(args: Args) {
  const f = (args?.["filter"] ?? {}) as { team_id?: number | null; company_id?: number | null };
  const rows = PEOPLE.filter(
    (p) =>
      (f.team_id == null || p.primary_team_id === f.team_id) &&
      (f.company_id == null || p.external_company_id === f.company_id),
  ).map(matrixRow);
  return { columns: MATRIX_COLUMNS, rows, generated_on: day(0) };
}

function session(
  id: number,
  course: string,
  certId: number | null,
  startDays: number,
  f: Record<string, unknown>,
) {
  return {
    id,
    entity_sync_id: `sess-${id}`,
    course_code: course,
    scheduled_start: at(startDays, 8),
    scheduled_end: at(startDays, 17),
    location: "Salle de formation — bâtiment administratif",
    instructor_id: 1,
    certification_type_id: certId,
    min_pass_score: 70,
    row_version: 1,
    ...f,
  };
}
const SESSIONS = [
  session(1, "Recyclage habilitation électrique B1V", 1, 12, {}),
  session(2, "Consignation LOTO — initiale", 2, 26, {
    location: "Atelier mécanique",
    instructor_id: 2,
  }),
  session(3, "Espace confiné CATEC", 3, -20, {
    instructor_id: 7,
    location: "Centre agréé Safetech (Alger)",
  }),
  session(4, "Travail en hauteur", 4, -75, { location: "Plateau pédagogique", min_pass_score: 80 }),
  session(5, "Sauveteur secouriste du travail", 7, 40, { instructor_id: null }),
];
function attendance(
  id: number,
  sessionId: number,
  personnelId: number,
  status: string,
  score: number | null,
) {
  return {
    id,
    entity_sync_id: `att-${id}`,
    session_id: sessionId,
    personnel_id: personnelId,
    attendance_status: status,
    completed_at:
      status === "passed" || status === "failed" ? at(sessionId === 3 ? -20 : -75, 17) : null,
    score,
    row_version: 1,
  };
}
const ATTENDANCE = [
  attendance(1, 1, 5, "registered", null),
  attendance(2, 1, 2, "registered", null),
  attendance(3, 1, 8, "registered", null),
  attendance(4, 2, 4, "registered", null),
  attendance(5, 2, 3, "registered", null),
  attendance(6, 3, 3, "passed", 88),
  attendance(7, 3, 4, "passed", 76),
  attendance(8, 3, 9, "failed", 52),
  attendance(9, 3, 10, "no_show", null),
  attendance(10, 4, 6, "passed", 91),
  attendance(11, 4, 7, "passed", 84),
  attendance(12, 5, 7, "registered", null),
];

function requirement(id: number, f: Record<string, unknown>) {
  return {
    id,
    entity_sync_id: `req-${id}`,
    target_kind: "permit_type",
    work_order_id: null,
    work_order_code: null,
    target_code: null,
    target_label: null,
    certification_type_id: null,
    certification_code: null,
    certification_name: null,
    skill_reference_value_id: null,
    skill_code: null,
    skill_label: null,
    min_proficiency_level: null,
    coverage: "each",
    notes: null,
    is_active: true,
    row_version: 1,
    created_at: at(-120),
    updated_at: at(-10),
    ...f,
  };
}
function certReq(id: number, certId: number, f: Record<string, unknown>) {
  const c = CERT_TYPES.find((x) => x.id === certId);
  return requirement(id, {
    certification_type_id: certId,
    certification_code: c?.code ?? null,
    certification_name: c?.name ?? null,
    ...f,
  });
}
const REQUIREMENTS = [
  certReq(1, 3, {
    target_kind: "permit_type",
    target_code: "confined_space",
    target_label: "Espace confiné",
  }),
  certReq(2, 8, {
    target_kind: "permit_type",
    target_code: "hot_work",
    target_label: "Travaux par point chaud",
  }),
  certReq(3, 4, {
    target_kind: "permit_type",
    target_code: "work_at_height",
    target_label: "Travail en hauteur",
    coverage: "any",
  }),
  certReq(4, 1, {
    target_kind: "permit_type",
    target_code: "electrical_lv",
    target_label: "Électricité BT",
  }),
  certReq(5, 2, { target_kind: "loto_role", target_code: "isolation_apply" }),
  certReq(6, 2, { target_kind: "loto_role", target_code: "isolation_verify" }),
  certReq(7, 1, {
    target_kind: "work_order_type",
    target_code: "corrective",
    target_label: "Correctif",
    coverage: "any",
  }),
  requirement(8, {
    target_kind: "work_order_type",
    target_code: "preventive",
    target_label: "Préventif",
    skill_reference_value_id: 1,
    skill_code: "SK-ALIGN",
    skill_label: "Alignement et roulements",
    min_proficiency_level: 3,
  }),
  certReq(9, 6, {
    target_kind: "work_order",
    work_order_id: 1118,
    work_order_code: "OT-2026-0118",
    target_label: "Remplacement garniture pompe",
    notes: "Levage du groupe moteur-pompe",
  }),
];

function pending(
  id: number,
  kind: "skill" | "certification",
  personnelId: number,
  code: string,
  label: string,
  f: Record<string, unknown>,
) {
  const p = PEOPLE_ROWS.find((x) => x[0] === personnelId);
  return {
    kind,
    id,
    personnel_id: personnelId,
    employee_code: p?.[1] ?? "",
    full_name: p?.[2] ?? "",
    team_name: TEAMS.find((t) => t.id === p?.[4])?.name ?? null,
    item_code: code,
    item_label: label,
    proficiency_level: null,
    issued_at: null,
    valid_to: null,
    issuing_body: null,
    certificate_ref: null,
    source_type: "declared",
    row_version: 1,
    ...f,
  };
}
const PENDING = [
  pending(11, "certification", 4, "CATEC", "Travail en espace confiné (CATEC)", {
    issued_at: day(-30),
    valid_to: day(1065),
    issuing_body: "Safetech Alger",
    certificate_ref: "SAF-2026-0187",
  }),
  pending(12, "certification", 9, "TRAV-HAUT", "Travail en hauteur et port du harnais", {
    issued_at: day(-12),
    valid_to: day(1083),
    issuing_body: "AlgérieForm",
    certificate_ref: "AF-4471",
    source_type: "upload",
  }),
  pending(21, "skill", 6, "SK-AUTOM", "Automatisme / API", {
    proficiency_level: 3,
    source_type: "declared",
  }),
  pending(22, "skill", 3, "SK-ALIGN", "Alignement et roulements", {
    proficiency_level: 4,
    source_type: "import",
  }),
  pending(23, "skill", 8, "SK-HYDRAU", "Hydraulique industrielle", {
    proficiency_level: 2,
    valid_to: day(365),
  }),
];

const OVERRIDES = [
  {
    id: 1,
    personnel_id: 8,
    user_id: null,
    person_name: "Rachid Meziane",
    context_kind: "work_order",
    work_order_id: 1121,
    work_order_code: "OT-2026-0121",
    permit_id: null,
    permit_code: null,
    role_code: null,
    gaps: [
      {
        requirement_key: "cert:1",
        kind: "certification",
        code: "HAB-ELEC",
        label: "Habilitation électrique B1V / BR",
        status: "expired",
        expires_at: day(-14),
        held_level: null,
        required_level: null,
        source_kind: "work_order_type",
        source_code: "corrective",
      },
    ],
    reason:
      "Recyclage planifié la semaine prochaine ; travail encadré par le chef d'équipe électricité.",
    approved_by_id: 2,
    approved_by_name: "Nadia Benali",
    approved_at: at(-3, 9),
  },
  {
    id: 2,
    personnel_id: 4,
    user_id: null,
    person_name: "Yacine Belkacem",
    context_kind: "permit_role",
    work_order_id: null,
    work_order_code: null,
    permit_id: 1,
    permit_code: "PTW-2026-0041",
    role_code: "isolation_verify",
    gaps: [
      {
        requirement_key: "cert:2",
        kind: "certification",
        code: "CONSIGN",
        label: "Consignation / déconsignation (LOTO)",
        status: "expires_before_work",
        expires_at: day(4),
        held_level: null,
        required_level: null,
        source_kind: "loto_role",
        source_code: "isolation_verify",
      },
      {
        requirement_key: "skill:1",
        kind: "skill",
        code: "SK-ALIGN",
        label: "Alignement et roulements",
        status: "level_too_low",
        expires_at: null,
        held_level: 2,
        required_level: 3,
        source_kind: "loto_role",
        source_code: "isolation_verify",
      },
    ],
    reason: "Seul vérificateur disponible sur le poste de nuit.",
    approved_by_id: 1,
    approved_by_name: "Karim Haddad",
    approved_at: at(-6, 21),
  },
];

function cert(
  id: number,
  personnelId: number,
  typeId: number,
  status: string,
  expiresInDays: number | null,
) {
  const t = CERT_TYPES.find((x) => x.id === typeId);
  return {
    id,
    entity_sync_id: `pcert-${id}`,
    personnel_id: personnelId,
    certification_type_id: typeId,
    issued_at: day(-400),
    expires_at: expiresInDays == null ? null : day(expiresInDays),
    issuing_body: "Organisme agréé",
    certificate_ref: `REF-${id}`,
    verification_status: status === "pending" ? "pending" : "verified",
    row_version: 1,
    readiness_status: status,
    certification_type_code: t?.code ?? null,
    certification_type_name: t?.name ?? null,
  };
}
const MY_CERTS = [
  cert(1, 7, 1, "valid", 380),
  cert(2, 7, 2, "expiring_soon", 21),
  cert(3, 7, 4, "valid", 610),
  cert(4, 7, 7, "expired", -35),
  cert(5, 7, 3, "pending", 700),
];
const MY_SESSIONS = [
  attendance(11, 4, 7, "passed", 84),
  attendance(12, 5, 7, "registered", null),
  { ...attendance(13, 3, 7, "failed", 61), id: 13 },
];

// ── The answers ──────────────────────────────────────────────────────────────────────────────

const CAPABILITIES = Object.fromEntries(
  [
    "equipment",
    "requests",
    "work_orders",
    "inventory",
    "personnel",
    "training",
    "organization",
    "reference",
    "planning",
    "pm",
    "permits",
    "inspections",
    "reports",
    "rams",
    "finance",
    "sync",
    "erp",
  ].map((k) => [k, true]),
);

export const COMPLIANCE_ANSWERS: Record<string, Answer> = {
  // Licence: every module on, so the training screen opens.
  get_entitlement_summary: () => ({
    envelope_id: "preview",
    state: "active",
    effective_state: "active",
    tier: "professional",
    channel: "stable",
    lineage_version: 1,
    valid_until: at(365),
    offline_grace_until: at(400),
    last_verified_at: at(-1),
    capability_map_json: JSON.stringify(CAPABILITIES),
    feature_flag_map_json: "{}",
  }),
  get_product_license_onboarding_state: () => null,

  // Shared lookups
  list_active_teams: () => TEAMS.map(team),

  // Team record (Personnel > Teams): members and their skill coverage.
  get_team: (args) => TEAMS.map(team).find((t) => t.id === Number(args?.["teamId"])),
  list_team_members: (args) =>
    PEOPLE.filter((p) => p.primary_team_id === Number(args?.["teamId"])).map((p, i) => ({
      assignment_id: i + 1,
      personnel_id: p.id,
      employee_code: p.employee_code,
      full_name: p.full_name,
      position_name: p.position_name,
      role_code: "technician",
      allocation_percent: 100,
      valid_from: null,
      valid_to: null,
      is_lead: i === 0 ? 1 : 0,
      availability_status: "available",
      user_account_id: null,
    })),
  list_skills_matrix: (args) => {
    const teamId = (args?.["filter"] as { team_id?: number | null } | undefined)?.team_id;
    return PEOPLE.filter((p) => teamId == null || p.primary_team_id === teamId).flatMap((p) =>
      SKILLS.map((skill) => ({
        personnel_id: p.id,
        employee_code: p.employee_code,
        full_name: p.full_name,
        employment_type: p.employment_type,
        availability_status: "available",
        entity_id: null,
        entity_name: null,
        team_id: p.primary_team_id,
        team_name: p.team_name,
        skill_code: skill.code,
        skill_label: skill.label,
        proficiency_level: 3,
        coverage_status: ["active", "active", "expired", "missing"][(p.id + skill.id) % 4],
      })),
    );
  },
  scan_succession_risk: () => [],
  list_external_companies: () => [COMPANY],
  list_personnel: (args) => {
    const f = (args?.["filter"] ?? {}) as { search?: string | null };
    const q = (f.search ?? "").trim().toLowerCase();
    const items = PEOPLE.filter(
      (p) => !q || `${p.full_name} ${p.employee_code}`.toLowerCase().includes(q),
    );
    return { items, total: items.length };
  },
  get_personnel: (args) => {
    const id = Number(args?.["id"]);
    const personnel = PEOPLE.find((p) => p.id === id) ?? PEOPLE[0];
    return { personnel, rate_cards: [], authorizations: [] };
  },
  list_personnel_skill_reference_values: () => SKILLS,
  list_asset_meters: () => [],

  // Permits
  list_permit_types: () => PERMIT_TYPES,
  list_work_permits: (args) => {
    const f = (args?.["filter"] ?? {}) as {
      status?: string;
      permit_type_id?: number;
      search?: string;
      linked_work_order_id?: number;
      limit?: number;
    };
    const q = (f.search ?? "").trim().toLowerCase();
    const items = PERMITS.filter(
      (p) =>
        (!f.status || p.status === f.status) &&
        (!f.permit_type_id || p.permit_type_id === f.permit_type_id) &&
        (f.linked_work_order_id == null || p.linked_work_order_id === f.linked_work_order_id) &&
        (!q ||
          `${p.code} ${p.asset_code} ${p.asset_label} ${p.linked_work_order_code ?? ""}`
            .toLowerCase()
            .includes(q)),
    );
    return { items, hidden_outside_scope: 0, hidden_without_site: 0 };
  },
  list_open_permits_report: () => ({
    items: PERMITS.filter((p) =>
      ["issued", "active", "suspended", "revalidation_required"].includes(p.status),
    ),
    hidden_outside_scope: 0,
    hidden_without_site: 0,
  }),
  list_overdue_permits_report: () => ({
    items: PERMITS.filter((p) => p.id === 2),
    hidden_outside_scope: 0,
    hidden_without_site: 0,
  }),
  permit_compliance_kpi_30d: () => KPI_30D,
  get_work_permit: (args) => permitById(num(args?.["id"], 1)),
  list_permit_isolations: (args) =>
    ISOLATIONS.filter((i) => i.permit_id === num(args?.["permitId"])),
  list_permit_suspensions: (args) =>
    SUSPENSIONS.filter((s) => s.permit_id === num(args?.["permitId"])),
  list_permit_handover_logs: (args) =>
    HANDOVERS.filter((h) => h.permit_id === num(args?.["permitId"])),
  list_permit_isolation_options: () => ({ energy_types: ENERGY, isolation_methods: METHODS }),
  get_permit_safety_content: (args) => safety(num(args?.["permitId"], 1)),
  list_permit_proposed_isolation_points: (args) =>
    [4, 5].includes(num(args?.["permitId"]))
      ? [
          {
            point: {
              id: 31,
              entity_sync_id: "eip-31",
              equipment_id: 304,
              point_code: "CVY-304-Q1",
              label: "Sectionneur convoyeur CVY-304",
              energy_type_id: 1,
              energy_type_code: "electrical",
              energy_type_label: "Électrique",
              isolation_method_id: 11,
              isolation_method_label: "Cadenassage disjoncteur",
              normal_state: "Fermé",
              is_active: true,
              row_version: 1,
            },
            isolation_point_text: "Sectionneur convoyeur CVY-304",
            already_on_permit: num(args?.["permitId"]) === 4,
          },
        ]
      : [],
  check_work_permit_approval: () => null,
  get_loto_card_view: (args) => {
    const i = ISOLATIONS.find((x) => x.id === num(args?.["isolationId"])) ?? ISOLATIONS[0];
    const p = permitById(num(args?.["permitId"], 1));
    return {
      permit_code: p.code,
      equipment_label: `${p.asset_code} — ${p.asset_label}`,
      energy_type: i?.energy_type_label ?? "",
      isolation_id: i?.id ?? 1,
      isolation_point: i?.isolation_point ?? "",
      lock_number: i?.lock_number ?? null,
      verifier_signature: i?.verified_by_name ?? null,
      zero_energy_note: i?.zero_energy_note ?? null,
      expires_at: p.expires_at,
      forced_removal: i?.forced_removal ?? false,
      forced_authorized_by: i?.forced_authorized_by_name ?? null,
      forced_removed_at: i?.removed_at ?? null,
      removal_unsettled: i?.removal_unsettled ?? false,
      forced_reason: i?.forced_reason ?? null,
    };
  },
  record_loto_card_print: () => ({
    id: 1,
    permit_id: 1,
    isolation_id: 1,
    printed_at: at(0),
    printed_by_id: 7,
    entity_sync_id: "print-1",
    row_version: 1,
  }),
  list_permit_workers: (args) => workersView(num(args?.["permitId"], 1)),
  list_my_padlock_permits: () =>
    [1, 2].map((id) => ({ permit: permitById(id), workers: workersView(id) })),
  list_open_forced_lock_removals: () =>
    FORCED_UNTOLD.map((i) => {
      const p = permitById(i.permit_id);
      return {
        isolation: i,
        permit_id: p.id,
        permit_code: p.code,
        permit_status: p.status,
        equipment_label: `${p.asset_code} — ${p.asset_label}`,
      };
    }),
  list_my_forced_lock_removals: () => [],
  list_permit_handover_receivers: () => ({
    items: [
      { id: 2, display_name: "Nadia Benali" },
      { id: 6, display_name: "Lilia Mansouri" },
    ],
    total: 2,
    empty_reason: null,
  }),
  list_permit_lock_removers: () => ({
    items: [{ id: 5, display_name: "Amine Ferhat" }],
    total: 1,
    empty_reason: null,
  }),
  list_permit_padlock_removers: () => ({
    items: [{ id: 5, display_name: "Amine Ferhat" }],
    total: 1,
    empty_reason: null,
  }),
  list_permit_handover_roles: () => [
    { code: "shift_supervisor_day", label: "Chef de poste (jour)", review_required: false },
    { code: "shift_supervisor_night", label: "Chef de poste (nuit)", review_required: false },
    { code: "operations", label: "Exploitation", review_required: false },
  ],
  list_permit_contact_methods: () => [
    { code: "phone", label: "Téléphone", review_required: false },
    { code: "sms", label: "SMS", review_required: false },
    { code: "in_person", label: "En personne", review_required: false },
  ],

  // Inspections
  get_inspection_kpis: (args) => {
    const days = num((args?.["input"] as { period_days?: number } | undefined)?.period_days, 30);
    return {
      period_start: at(-days),
      period_end: at(0),
      due_count: 44,
      done_count: 37,
      done_on_time_count: 33,
      missed_count: 2,
      overdue_count: 3,
      compliance_pct: 75,
      open_anomaly_count: 3,
    };
  },
  list_inspection_round_page: (args) => {
    const f = (args?.["filter"] ?? {}) as {
      statuses?: string[] | null;
      overdue_only?: boolean | null;
      search?: string | null;
    };
    const q = (f.search ?? "").trim().toLowerCase();
    const items = ROUNDS.filter((s) => {
      const r = s["round"] as { status: string };
      return (
        (!f.statuses || f.statuses.length === 0 || f.statuses.includes(r.status)) &&
        (!f.overdue_only || s["is_overdue"] === true) &&
        (!q || `${s["template_name"]} ${s["template_code"]}`.toLowerCase().includes(q))
      );
    });
    return { items, total: items.length };
  },
  list_inspection_round_summaries: () => ROUNDS,
  list_inspection_rounds: () => ROUNDS.map((s) => s["round"]),
  get_inspection_round_runner: (args) => runner(num(args?.["roundId"], 1)),
  list_inspection_anomaly_rows: (args) => {
    const f = (args?.["filter"] ?? {}) as { statuses?: string[] | null; round_id?: number | null };
    const items = ANOMALY_ROWS.filter(
      (r) =>
        (!f.statuses ||
          f.statuses.length === 0 ||
          f.statuses.includes(r.anomaly.resolution_status)) &&
        (f.round_id == null || r.anomaly.round_id === f.round_id),
    );
    return { items, total: items.length };
  },
  get_inspection_anomaly_row: (args) =>
    ANOMALY_ROWS.find((r) => r.anomaly.id === num(args?.["anomalyId"])) ?? ANOMALY_ROWS[0],
  list_inspection_anomalies: () => ANOMALY_ROWS.map((r) => r.anomaly),
  list_inspection_schedules: () => SCHEDULES,
  list_inspection_templates: () => TEMPLATES,
  list_inspection_template_versions: (args) => {
    const id = num((args?.["filter"] as { template_id?: number } | undefined)?.template_id, 1);
    return [
      {
        id: 100 + id,
        entity_sync_id: `tplv-${id}`,
        template_id: id,
        version_no: 2,
        effective_from: at(-60),
        checkpoint_package_json: "[]",
        tolerance_rules_json: null,
        escalation_rules_json: null,
        requires_review: true,
        row_version: 1,
      },
    ];
  },
  list_inspection_checkpoints: () => CHECKPOINTS,
  list_inspection_reliability_signals: () => SIGNALS,
  list_inspection_point_trend: () =>
    [28, 24, 20, 16, 12, 8, 4, 1].map((d, i) => ({
      round_id: 200 + i,
      recorded_at: at(-d, 8),
      numeric_value: 3.6 + ((i * 7) % 5) * 0.35 + (i > 5 ? 1.4 : 0) + (i === 7 ? 1.2 : 0),
      result_status: i === 7 ? "fail" : i === 6 ? "warning" : "pass",
      normal_min: 0,
      normal_max: 4.5,
      warning_min: 0,
      warning_max: 7.1,
      measurement_unit: "mm/s",
    })),
  get_asset_by_id: () => {
    throw { code: "NOT_FOUND", message: "preview: no asset record" };
  },

  // Training
  list_certification_types: () => CERT_TYPES,
  get_qualification_matrix: matrix,
  list_pending_qualifications: () => ({ lines: PENDING, validator_linked: true }),
  list_training_sessions: () => SESSIONS,
  list_training_attendance: () => ATTENDANCE,
  list_qualification_requirements: () => REQUIREMENTS,
  list_qualification_overrides: () => OVERRIDES,
  list_my_personnel_certifications: () => MY_CERTS,
  list_my_training_sessions: () => MY_SESSIONS,
  list_personnel_certifications: (args) => {
    const pid = (args?.["filter"] as { personnel_id?: number } | undefined)?.personnel_id;
    return MY_CERTS.filter((c) => pid == null || c.personnel_id === pid);
  },
  list_personnel_skills: () => [],
  list_certification_expiry_drilldown: () => [],
  list_document_acknowledgements: () => [],
};
