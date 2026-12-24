// DESIGN PREVIEW ONLY (never built into the app): stand-in answers for the Administration screens
// (personnel, users and roles, organisation, reference data, imports, archive, settings, help).
// One builder per screen; the people, the roles and the organisation are shared so that no screen
// contradicts another (a user's site is a node of the organisation tree, a role's holders are users).
import type { Answer, Answers } from "@/mobile/preview/fake-engine";
import registry from "@shared/rbac/permission-registry.json";
import { P } from "@shared/rbac/permissions.generated";

/** A command with no sample answer still lists nothing instead of failing, for `list_*`/`search_*`. */
export function withListFallback(answers: Answers): Answers {
  return new Proxy(answers, {
    get(target, key: string) {
      const found = target[key];
      if (found) return found;
      if (typeof key === "string" && /^(list_|search_)/.test(key)) {
        const empty: Answer = () => [];
        return empty;
      }
      return undefined;
    },
  });
}

// ── Shared helpers ───────────────────────────────────────────────────────────

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** An ISO instant, `offsetMs` from now (negative = in the past). */
function at(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function numberArg(args: Record<string, unknown> | undefined, key: string): number | null {
  const v = args?.[key];
  return typeof v === "number" ? v : null;
}

// ── Organisation: plant > area > unit ────────────────────────────────────────

interface NodeType {
  id: number;
  code: string;
  label: string;
  color: string;
  depthHint: number;
  isRoot: boolean;
  hostAssets: boolean;
  ownWork: boolean;
  costCenter: boolean;
  kpis: boolean;
  permits: boolean;
}

const NODE_TYPES: NodeType[] = [
  {
    id: 1,
    code: "plant",
    label: "Usine",
    color: "#1D4ED8",
    depthHint: 0,
    isRoot: true,
    hostAssets: false,
    ownWork: false,
    costCenter: true,
    kpis: true,
    permits: false,
  },
  {
    id: 2,
    code: "area",
    label: "Zone",
    color: "#0F766E",
    depthHint: 1,
    isRoot: false,
    hostAssets: false,
    ownWork: true,
    costCenter: true,
    kpis: true,
    permits: true,
  },
  {
    id: 3,
    code: "unit",
    label: "Unité",
    color: "#B45309",
    depthHint: 2,
    isRoot: false,
    hostAssets: true,
    ownWork: true,
    costCenter: false,
    kpis: true,
    permits: true,
  },
];

interface OrgSeed {
  id: number;
  parent: number | null;
  type: number;
  code: string;
  name: string;
  cost?: string;
}

/** Depth-first order, as the designer lists them. Ids 1, 3 and 4 match the equipment preview. */
const ORG_SEEDS: OrgSeed[] = [
  { id: 1, parent: null, type: 1, code: "USINE", name: "Usine de Bordj", cost: "CC-1000" },
  { id: 3, parent: 1, type: 2, code: "SP", name: "Station de pompage", cost: "CC-1100" },
  { id: 5, parent: 3, type: 3, code: "SP-CAP", name: "Captage et prise d'eau" },
  { id: 6, parent: 3, type: 3, code: "SP-REF", name: "Groupes de refoulement" },
  { id: 7, parent: 3, type: 3, code: "SP-ELE", name: "Poste électrique SP" },
  { id: 4, parent: 1, type: 2, code: "CONC", name: "Atelier de concassage", cost: "CC-1200" },
  { id: 8, parent: 4, type: 3, code: "CONC-PRI", name: "Concassage primaire" },
  { id: 9, parent: 4, type: 3, code: "CONC-SEC", name: "Concassage secondaire" },
  { id: 10, parent: 4, type: 3, code: "CONC-CRI", name: "Criblage et convoyage" },
  { id: 2, parent: 1, type: 2, code: "UTIL", name: "Utilités et énergie", cost: "CC-1300" },
  { id: 11, parent: 2, type: 3, code: "UTIL-AIR", name: "Salle des compresseurs" },
  { id: 12, parent: 2, type: 3, code: "UTIL-POS", name: "Poste de transformation" },
  { id: 13, parent: 2, type: 3, code: "UTIL-GEN", name: "Groupes électrogènes" },
];

function ancestorPath(seed: OrgSeed): string {
  const ids: number[] = [seed.id];
  let parent = seed.parent;
  while (parent !== null) {
    ids.unshift(parent);
    parent = ORG_SEEDS.find((s) => s.id === parent)?.parent ?? null;
  }
  return `/${ids.join("/")}/`;
}

function depthOf(seed: OrgSeed): number {
  return ancestorPath(seed).split("/").filter(Boolean).length - 1;
}

function typeOf(seed: OrgSeed): NodeType {
  return NODE_TYPES.find((t) => t.id === seed.type) ?? (NODE_TYPES[0] as NodeType);
}

function childCount(id: number): number {
  return ORG_SEEDS.filter((s) => s.parent === id).length;
}

/** One node of the designer snapshot. */
function designerRow(seed: OrgSeed) {
  const type = typeOf(seed);
  return {
    node_id: seed.id,
    parent_id: seed.parent,
    ancestor_path: ancestorPath(seed),
    depth: depthOf(seed),
    code: seed.code,
    name: seed.name,
    status: "active",
    row_version: 1,
    node_type_id: type.id,
    node_type_code: type.code,
    node_type_label: type.label,
    can_host_assets: type.hostAssets,
    can_own_work: type.ownWork,
    can_carry_cost_center: type.costCenter,
    can_aggregate_kpis: type.kpis,
    can_receive_permits: type.permits,
    child_count: childCount(seed.id),
    active_responsibility_count: seed.parent === null ? 2 : seed.type === 2 ? 1 : 0,
    active_binding_count: seed.cost ? 1 : 0,
    structure_model_id: 1,
    origin_node_id: null,
  };
}

function orgNodeType(type: NodeType) {
  return {
    id: type.id,
    entity_sync_id: `org-type-${type.id}`,
    structure_model_id: 1,
    code: type.code,
    label: type.label,
    icon_key: null,
    color: type.color,
    depth_hint: type.depthHint,
    can_host_assets: type.hostAssets,
    can_own_work: type.ownWork,
    can_carry_cost_center: type.costCenter,
    can_aggregate_kpis: type.kpis,
    can_receive_permits: type.permits,
    is_root_type: type.isRoot,
    is_active: true,
    created_at: at(-400 * DAY),
    updated_at: at(-120 * DAY),
  };
}

function activeOrgModel() {
  return {
    id: 1,
    entity_sync_id: "org-model-1",
    version_number: 3,
    status: "active",
    description: "Structure de l'usine de Bordj",
    activated_at: at(-120 * DAY),
    activated_by_id: 7,
    superseded_at: null,
    created_at: at(-130 * DAY),
    updated_at: at(-120 * DAY),
  };
}

function buildOrganisationAnswers(): Answers {
  return {
    get_org_designer_snapshot: () => ({
      active_model_id: 1,
      active_model_version: 3,
      draft_model_id: null,
      draft_model_version: null,
      display_model_id: 1,
      nodes: ORG_SEEDS.map(designerRow),
    }),
    search_org_designer_nodes: (args) => {
      const query = String(args?.["query"] ?? "").toLowerCase();
      return ORG_SEEDS.filter(
        (s) =>
          !query || s.name.toLowerCase().includes(query) || s.code.toLowerCase().includes(query),
      ).map(designerRow);
    },
    count_records_without_site: () => ({
      work_orders: 0,
      requests: 0,
      planning_windows_to_review: 0,
      planning_windows_plant_wide: 2,
    }),
    list_org_structure_models: () => [activeOrgModel()],
    get_active_org_structure_model: () => activeOrgModel(),
    list_org_node_types: () => NODE_TYPES.map(orgNodeType),
    list_org_relationship_rules: () =>
      [
        [1, 2],
        [2, 3],
      ].map(([parent, child], i) => ({
        id: i + 1,
        structure_model_id: 1,
        parent_type_id: parent,
        child_type_id: child,
        min_children: null,
        max_children: null,
        created_at: at(-130 * DAY),
        parent_type_label: NODE_TYPES.find((t) => t.id === parent)?.label ?? null,
        child_type_label: NODE_TYPES.find((t) => t.id === child)?.label ?? null,
      })),
    list_assignable_scope_nodes: () =>
      ORG_SEEDS.map((s) => ({
        id: s.id,
        parent_id: s.parent,
        code: s.code,
        name: s.name,
        type_label: typeOf(s).label,
        depth: depthOf(s),
      })),
  };
}

// ── People, roles and rights (Utilisateurs et rôles) ─────────────────────────

const PERMISSIONS = registry.permissions.filter((p) => p.category !== "vendor_console");
const ALL_PERMISSION_NAMES = PERMISSIONS.map((p) => p.name);

interface RoleSeed {
  id: number;
  name: string;
  description: string | null;
  system: boolean;
  permissions: string[];
}

/** Every right of the given categories (`"inv"`) or the exact rights named (constants from `P`). */
function pick(...prefixes: string[]): string[] {
  return ALL_PERMISSION_NAMES.filter((n) => prefixes.some((p) => n === p || n.startsWith(`${p}.`)));
}

const DEFAULTS = registry.role_defaults;
const SUPERVISOR_EXCLUDED = new Set(DEFAULTS.supervisor_exclusions);

const ROLES: RoleSeed[] = [
  {
    id: 1,
    name: "Administrator",
    description: "Administration complète de l'application",
    system: true,
    permissions: ALL_PERMISSION_NAMES,
  },
  {
    id: 2,
    name: "Supervisor",
    description: "Supervise la maintenance : tout, sauf l'administration",
    system: true,
    permissions: ALL_PERMISSION_NAMES.filter((n) => !SUPERVISOR_EXCLUDED.has(n)),
  },
  {
    id: 3,
    name: "Operator",
    description: "Technicien de maintenance : demandes, ordres de travail, stock en lecture",
    system: true,
    permissions: DEFAULTS.operator,
  },
  {
    id: 4,
    name: "Readonly",
    description: "Consultation seule",
    system: true,
    permissions: ALL_PERMISSION_NAMES.filter((n) => n.endsWith(".view") && !n.startsWith("adm.")),
  },
  {
    id: 5,
    name: "Planner/Scheduler",
    description: "Planification, préventif et approvisionnements",
    system: true,
    permissions: DEFAULTS.planner,
  },
  {
    id: 6,
    name: "Magasinier",
    description: "Gestion du stock, réceptions et inventaires",
    system: false,
    permissions: [...pick("inv"), P.EQ_VIEW, P.OT_VIEW, P.ORG_VIEW, P.REF_VIEW, P.DOC_VIEW],
  },
  {
    id: 7,
    name: "Responsable HSE",
    description: "Permis de travail, consignation et inspections",
    system: false,
    permissions: [...pick("ptw", "ins", "trn"), P.OT_VIEW, P.EQ_VIEW, P.ORG_VIEW, P.PER_VIEW],
  },
];

interface Assignment {
  id: number;
  userId: number;
  roleId: number;
  /** Org node id, or null for the whole plant. */
  node: number | null;
  validTo?: string;
  emergency?: { reason: string; expiresAt: string; by: string };
}

interface UserSeed {
  id: number;
  username: string;
  name: string;
  email: string;
  phone: string | null;
  active?: boolean;
  forcePassword?: boolean;
  lastSeenMs: number | null;
  lastLoginMs: number | null;
  lockedUntilMs?: number;
}

const USERS: UserSeed[] = [
  {
    id: 7,
    username: "obrahimi",
    name: "Oussama Brahimi",
    email: "oussama.brahimi@bordj-industrie.dz",
    phone: "+213 550 12 34 56",
    lastSeenMs: -1 * MINUTE,
    lastLoginMs: -2 * HOUR,
  },
  {
    id: 1,
    username: "m.haddad",
    name: "Mourad Haddad",
    email: "mourad.haddad@bordj-industrie.dz",
    phone: "+213 661 22 41 08",
    lastSeenMs: -6 * MINUTE,
    lastLoginMs: -5 * HOUR,
  },
  {
    id: 2,
    username: "s.benali",
    name: "Samira Benali",
    email: "samira.benali@bordj-industrie.dz",
    phone: "+213 770 31 52 19",
    lastSeenMs: -42 * MINUTE,
    lastLoginMs: -1 * DAY,
  },
  {
    id: 3,
    username: "k.meziane",
    name: "Karim Meziane",
    email: "karim.meziane@bordj-industrie.dz",
    phone: "+213 555 78 90 23",
    lastSeenMs: -3 * HOUR,
    lastLoginMs: -3 * HOUR,
  },
  {
    id: 4,
    username: "y.cherif",
    name: "Yacine Chérif",
    email: "yacine.cherif@bordj-industrie.dz",
    phone: "+213 698 45 12 67",
    lastSeenMs: -26 * HOUR,
    lastLoginMs: -26 * HOUR,
  },
  {
    id: 5,
    username: "l.boudiaf",
    name: "Lamia Boudiaf",
    email: "lamia.boudiaf@bordj-industrie.dz",
    phone: null,
    lastSeenMs: -2 * DAY,
    lastLoginMs: -2 * DAY,
  },
  {
    id: 6,
    username: "n.khelifi",
    name: "Nadia Khelifi",
    email: "nadia.khelifi@bordj-industrie.dz",
    phone: "+213 771 09 64 80",
    lastSeenMs: -5 * DAY,
    lastLoginMs: -5 * DAY,
  },
  {
    id: 8,
    username: "r.amrani",
    name: "Rachid Amrani",
    email: "rachid.amrani@bordj-industrie.dz",
    phone: null,
    active: false,
    lastSeenMs: -94 * DAY,
    lastLoginMs: -94 * DAY,
  },
  {
    id: 9,
    username: "f.zerrouki",
    name: "Farid Zerrouki",
    email: "farid.zerrouki@bordj-industrie.dz",
    phone: "+213 556 33 21 74",
    lastSeenMs: -50 * MINUTE,
    lastLoginMs: -50 * MINUTE,
    lockedUntilMs: 11 * MINUTE,
  },
  {
    id: 10,
    username: "a.bouzid",
    name: "Amel Bouzid",
    email: "amel.bouzid@bordj-industrie.dz",
    phone: null,
    forcePassword: true,
    lastSeenMs: null,
    lastLoginMs: null,
  },
  {
    id: 11,
    username: "h.tounsi",
    name: "Hocine Tounsi",
    email: "hocine.tounsi@bordj-industrie.dz",
    phone: "+213 662 57 18 30",
    lastSeenMs: -9 * DAY,
    lastLoginMs: -9 * DAY,
  },
];

const EMERGENCY_EXPIRES_AT = at(2 * DAY);

const ASSIGNMENTS: Assignment[] = [
  { id: 1, userId: 7, roleId: 1, node: null },
  { id: 2, userId: 1, roleId: 2, node: null },
  { id: 3, userId: 2, roleId: 5, node: null },
  { id: 4, userId: 3, roleId: 3, node: 3 },
  { id: 5, userId: 4, roleId: 3, node: 4 },
  { id: 6, userId: 5, roleId: 6, node: null },
  { id: 7, userId: 6, roleId: 7, node: null },
  { id: 8, userId: 8, roleId: 3, node: 4 },
  { id: 9, userId: 9, roleId: 3, node: 3 },
  { id: 10, userId: 11, roleId: 4, node: null },
  {
    id: 11,
    userId: 11,
    roleId: 2,
    node: 4,
    validTo: EMERGENCY_EXPIRES_AT,
    emergency: {
      reason: "Arrêt du concasseur primaire : remplacement du superviseur d'astreinte",
      expiresAt: EMERGENCY_EXPIRES_AT,
      by: "obrahimi",
    },
  },
];

function roleOf(id: number): RoleSeed {
  return ROLES.find((r) => r.id === id) ?? (ROLES[0] as RoleSeed);
}

function nodeName(id: number | null): string | null {
  return id === null ? null : (ORG_SEEDS.find((s) => s.id === id)?.name ?? null);
}

function userLabel(id: number): string {
  return USERS.find((u) => u.id === id)?.name ?? "";
}

function usernameOf(id: number): string {
  return USERS.find((u) => u.id === id)?.username ?? "";
}

function assignmentSummary(a: Assignment) {
  return {
    assignment_id: a.id,
    role_id: a.roleId,
    role_name: roleOf(a.roleId).name,
    scope_type: a.node === null ? "tenant" : "org_node",
    scope_reference: a.node === null ? null : String(a.node),
    valid_from: null,
    valid_to: a.validTo ?? null,
    is_emergency: a.emergency !== undefined,
    emergency_expires_at: a.emergency?.expiresAt ?? null,
    scope_label: nodeName(a.node),
  };
}

function userRow(u: UserSeed) {
  const lockedUntil = u.lockedUntilMs !== undefined ? at(u.lockedUntilMs) : null;
  return {
    id: u.id,
    username: u.username,
    display_name: u.name,
    personnel_id: null,
    email: u.email,
    phone: u.phone,
    identity_mode: "local",
    is_active: u.active ?? true,
    force_password_change: u.forcePassword ?? false,
    last_seen_at: u.lastSeenMs === null ? null : at(u.lastSeenMs),
    last_login_at: u.lastLoginMs === null ? null : at(u.lastLoginMs),
    locked_until: lockedUntil,
    is_locked: lockedUntil !== null,
    roles: ASSIGNMENTS.filter((a) => a.userId === u.id).map(assignmentSummary),
  };
}

/** Whether an assignment is on `nodeId` or below it. */
function inSubtree(nodeId: number, assignment: Assignment): boolean {
  if (assignment.node === null) return false;
  const seed = ORG_SEEDS.find((s) => s.id === assignment.node);
  return seed !== undefined && ancestorPath(seed).includes(`/${nodeId}/`);
}

/** `list_users`: the filters are applied by the engine, so the stand-in applies them too. */
function listUsers(args: Record<string, unknown> | undefined) {
  const f = (args?.["filter"] ?? {}) as Record<string, unknown>;
  const search = typeof f["search"] === "string" ? f["search"].toLowerCase() : "";
  const roleId = typeof f["role_id"] === "number" ? f["role_id"] : null;
  const nodeId = typeof f["org_node_id"] === "number" ? f["org_node_id"] : null;
  return USERS.map(userRow)
    .filter((u) => {
      if (f["status"] === "active" && !u.is_active) return false;
      if (f["status"] === "inactive" && u.is_active) return false;
      if (f["status"] === "locked" && !u.is_locked) return false;
      if (typeof f["is_active"] === "boolean" && u.is_active !== f["is_active"]) return false;
      if (typeof f["identity_mode"] === "string" && u.identity_mode !== f["identity_mode"]) {
        return false;
      }
      if (roleId !== null && !u.roles.some((r) => r.role_id === roleId)) return false;
      if (nodeId !== null) {
        const held = ASSIGNMENTS.filter((a) => a.userId === u.id);
        if (!held.some((a) => inSubtree(nodeId, a))) return false;
      }
      return (
        !search ||
        [u.username, u.display_name, u.email].some((v) => v?.toLowerCase().includes(search))
      );
    })
    .sort((a, b) => (a.display_name ?? "").localeCompare(b.display_name ?? "", "fr"));
}

function permissionsOfUser(userId: number): string[] {
  const names = new Set<string>();
  for (const a of ASSIGNMENTS.filter((x) => x.userId === userId)) {
    for (const p of roleOf(a.roleId).permissions) names.add(p);
  }
  return [...names].sort();
}

function scopeAssignment(a: Assignment) {
  return {
    id: a.id,
    user_id: a.userId,
    role_id: a.roleId,
    scope_type: a.node === null ? "tenant" : "org_node",
    scope_reference: a.node === null ? null : String(a.node),
    valid_from: null,
    valid_to: a.validTo ?? null,
    assigned_by_id: 7,
    notes: null,
    is_emergency: a.emergency !== undefined,
    emergency_reason: a.emergency?.reason ?? null,
    emergency_expires_at: a.emergency?.expiresAt ?? null,
    created_at: at(-30 * DAY),
    deleted_at: null,
  };
}

function permissionRow(p: (typeof PERMISSIONS)[number], index: number) {
  return {
    id: index + 1,
    name: p.name,
    description: p.description,
    category: p.category,
    is_dangerous: p.is_dangerous,
    requires_step_up: p.requires_step_up,
    is_system: true,
  };
}

function dependencyRows() {
  return registry.dependencies.map((d, i) => ({
    id: i + 1,
    permission_name: d.permission,
    required_permission_name: d.requires,
    dependency_type: d.dep_type,
  }));
}

function roleWithPermissions(r: RoleSeed) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    role_type: r.system ? "system" : "custom",
    status: "active",
    is_system: r.system,
    permissions: r.permissions,
  };
}

function activeHolders(roleId: number): number {
  const ids = new Set(ASSIGNMENTS.filter((a) => a.roleId === roleId).map((a) => a.userId));
  return USERS.filter((u) => ids.has(u.id) && (u.active ?? true)).length;
}

function adminStats() {
  const rows = USERS.map(userRow);
  return {
    active_users: rows.filter((u) => u.is_active).length,
    inactive_users: rows.filter((u) => !u.is_active).length,
    total_roles: ROLES.length,
    system_roles: ROLES.filter((r) => r.system).length,
    custom_roles: ROLES.filter((r) => !r.system).length,
    active_sessions: SESSIONS.length,
    unassigned_users: rows.filter((u) => u.is_active && u.roles.length === 0).length,
    emergency_grants_active: ASSIGNMENTS.filter((a) => a.emergency).length,
  };
}

function presenceStatus(lastSeenMs: number | null): "active" | "idle" | "offline" {
  if (lastSeenMs === null) return "offline";
  const ago = -lastSeenMs;
  if (ago < 5 * MINUTE) return "active";
  return ago < 15 * MINUTE ? "idle" : "offline";
}

function buildUserAnswers(): Answers {
  return {
    get_admin_stats: () => adminStats(),
    list_users: (args) => listUsers(args),
    get_user: (args) => {
      const id = numberArg(args, "userId") ?? 7;
      const seed = USERS.find((u) => u.id === id) ?? (USERS[0] as UserSeed);
      return {
        user: userRow(seed),
        scope_assignments: ASSIGNMENTS.filter((a) => a.userId === seed.id).map(scopeAssignment),
        effective_permissions: permissionsOfUser(seed.id),
      };
    },
    get_user_presence: (args) =>
      ((args?.["userIds"] as number[] | undefined) ?? []).map((id) => {
        const seed = USERS.find((u) => u.id === id);
        return {
          user_id: id,
          status: presenceStatus(seed?.lastSeenMs ?? null),
          last_activity_at: seed?.lastSeenMs == null ? null : at(seed.lastSeenMs),
        };
      }),
    list_assignable_roles: () =>
      ROLES.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        role_type: r.system ? "system" : "custom",
        status: "active",
        is_system: r.system,
      })),
    list_users_missing_tenant_scope: () => [],
    list_roles: () => ROLES.map(roleWithPermissions),
    get_role: (args) => ({
      role: roleWithPermissions(roleOf(numberArg(args, "roleId") ?? 1)),
      dependency_warnings: [],
    }),
    list_role_templates: () =>
      Object.entries(registry.role_templates).map(([name, permissions], i) => ({
        id: i + 1,
        name,
        description: null,
        module_set_json: JSON.stringify(permissions),
        is_system: true,
      })),
    get_role_editor_catalog: () => ({
      permissions: PERMISSIONS.map(permissionRow),
      dependencies: dependencyRows(),
      role_holders: ROLES.map((r) => ({ role_id: r.id, active_users: activeHolders(r.id) })),
    }),
    list_permissions: () => PERMISSIONS.map(permissionRow),
    get_permission_dependencies: () => dependencyRows(),
    validate_role_permissions: () => ({
      missing_hard_deps: [],
      warn_deps: [],
      unknown_permissions: [],
      is_valid: true,
    }),
    get_password_policy: () => ({
      max_age_days: 90,
      warn_days_before_expiry: 14,
      min_length: 10,
      require_uppercase: true,
      require_lowercase: true,
      require_digit: true,
      require_special: false,
      unreadable_keys: [],
    }),
    get_lockout_policy: () => ({ max_attempts: 5, lockout_minutes: 15, progressive: true }),
  };
}

// ── Sessions, emergency access, phones, journal ──────────────────────────────

interface SessionSeed {
  id: string;
  userId: number;
  device: string;
  trust: "trusted" | "untrusted";
  startedMs: number;
  seenMs: number;
  current?: boolean;
}

const SESSIONS: SessionSeed[] = [
  {
    id: "s-7a1",
    userId: 7,
    device: "PC-DIRECTION-01",
    trust: "trusted",
    startedMs: -2 * HOUR,
    seenMs: -MINUTE,
    current: true,
  },
  {
    id: "s-7a2",
    userId: 1,
    device: "PC-MAINTENANCE-02",
    trust: "trusted",
    startedMs: -5 * HOUR,
    seenMs: -6 * MINUTE,
  },
  {
    id: "s-7a3",
    userId: 2,
    device: "PC-BUREAU-METHODES",
    trust: "trusted",
    startedMs: -1 * DAY,
    seenMs: -42 * MINUTE,
  },
  {
    id: "s-7a4",
    userId: 9,
    device: "PC-ATELIER-04",
    trust: "trusted",
    startedMs: -50 * MINUTE,
    seenMs: -50 * MINUTE,
  },
  {
    id: "s-7a5",
    userId: 3,
    device: "PC-PORTABLE-TERRAIN",
    trust: "untrusted",
    startedMs: -3 * HOUR,
    seenMs: -3 * HOUR,
  },
];

const PHONES = [
  {
    id: "ph-01",
    userId: 3,
    node: 3,
    app: "1.4.2",
    enrolledMs: -60 * DAY,
    syncMs: -25 * MINUTE,
    status: "active",
  },
  {
    id: "ph-02",
    userId: 4,
    node: 4,
    app: "1.4.2",
    enrolledMs: -41 * DAY,
    syncMs: -3 * HOUR,
    status: "active",
  },
  {
    id: "ph-03",
    userId: 9,
    node: 3,
    app: "1.3.8",
    enrolledMs: -90 * DAY,
    syncMs: -6 * DAY,
    status: "wipe_pending",
  },
];

interface EventSeed {
  id: number;
  action: string;
  actor: number;
  target?: number;
  role?: number;
  agoMs: number;
  summary?: string;
  stepUp?: boolean;
  result?: "applied" | "blocked";
  diff?: Record<string, unknown>;
}

const EVENTS: EventSeed[] = [
  {
    id: 14,
    action: "emergency_grant_created",
    actor: 7,
    target: 11,
    role: 2,
    agoMs: -6 * HOUR,
    stepUp: true,
  },
  {
    id: 13,
    action: "role_updated",
    actor: 7,
    role: 6,
    agoMs: -1 * DAY,
    stepUp: true,
    diff: { permissions_added: [P.INV_COUNT], permissions_removed: [] },
  },
  { id: 12, action: "account_locked", actor: 9, target: 9, agoMs: -55 * MINUTE },
  { id: 11, action: "user_created", actor: 7, target: 10, agoMs: -2 * DAY },
  { id: 10, action: "role_assigned", actor: 7, target: 3, role: 3, agoMs: -3 * DAY },
  { id: 9, action: "password_reset_by_admin", actor: 7, target: 5, agoMs: -4 * DAY, stepUp: true },
  { id: 8, action: "role_created", actor: 7, role: 7, agoMs: -9 * DAY, stepUp: true },
  {
    id: 7,
    action: "user_deactivated",
    actor: 7,
    target: 8,
    agoMs: -12 * DAY,
    stepUp: true,
    summary: "Départ de l'entreprise",
  },
  { id: 6, action: "role_assigned", actor: 7, target: 6, role: 7, agoMs: -9 * DAY },
  {
    id: 5,
    action: "role_revoked",
    actor: 1,
    target: 8,
    role: 3,
    agoMs: -12 * DAY,
    result: "blocked",
    summary: "permission_denied",
  },
  { id: 4, action: "account_unlocked", actor: 7, target: 4, agoMs: -16 * DAY },
  { id: 3, action: "user_updated", actor: 7, target: 2, agoMs: -21 * DAY },
  { id: 2, action: "role_created", actor: 7, role: 6, agoMs: -40 * DAY, stepUp: true },
  { id: 1, action: "user_created", actor: 7, target: 1, agoMs: -120 * DAY },
];

function eventDetail(e: EventSeed) {
  return {
    id: e.id,
    action: e.action,
    actor_id: e.actor,
    actor_username: usernameOf(e.actor),
    target_user_id: e.target ?? null,
    target_username: e.target ? usernameOf(e.target) : null,
    target_role_id: e.role ?? null,
    target_role_name: e.role ? roleOf(e.role).name : null,
    acted_at: at(e.agoMs),
    scope_type: e.target || e.role ? "tenant" : null,
    scope_reference: null,
    summary: e.summary ?? null,
    diff_json: e.diff ? JSON.stringify(e.diff) : null,
    step_up_used: e.stepUp ?? false,
    apply_result: e.result ?? "applied",
    from_other_device: false,
  };
}

function facetOptions(ids: number[], label: (id: number) => string) {
  return [...new Set(ids)].map((id) => ({
    id,
    label: label(id),
    count: ids.filter((x) => x === id).length,
  }));
}

function listEvents(args: Record<string, unknown> | undefined) {
  const f = (args?.["filter"] ?? {}) as Record<string, unknown>;
  return EVENTS.filter(
    (e) =>
      (typeof f["action"] !== "string" || e.action === f["action"]) &&
      (typeof f["actor_id"] !== "number" || e.actor === f["actor_id"]) &&
      (typeof f["target_user_id"] !== "number" || e.target === f["target_user_id"]) &&
      (typeof f["target_role_id"] !== "number" || e.role === f["target_role_id"]) &&
      (typeof f["apply_result"] !== "string" || (e.result ?? "applied") === f["apply_result"]),
  ).map(eventDetail);
}

function buildOperationsAnswers(): Answers {
  return {
    list_active_sessions: () =>
      SESSIONS.map((s) => ({
        session_id: s.id,
        user_id: String(s.userId),
        username: usernameOf(s.userId),
        device_id: `dev-${s.id}`,
        device_name: s.device,
        device_trust_status: s.trust,
        session_started_at: at(s.startedMs),
        last_activity_at: at(s.seenMs),
        is_current_session: s.current ?? false,
        current_role_names: ASSIGNMENTS.filter((a) => a.userId === s.userId).map(
          (a) => roleOf(a.roleId).name,
        ),
      })),
    list_emergency_grants: () =>
      ASSIGNMENTS.filter((a) => a.emergency).map((a) => ({
        assignment_id: a.id,
        user_id: a.userId,
        username: usernameOf(a.userId),
        role_id: a.roleId,
        role_name: roleOf(a.roleId).name,
        scope_type: "org_node",
        scope_reference: a.node === null ? null : String(a.node),
        emergency_reason: a.emergency?.reason ?? null,
        emergency_expires_at: a.emergency?.expiresAt ?? null,
        assigned_by_username: a.emergency?.by ?? null,
        created_at: at(-6 * HOUR),
        is_expired: false,
      })),
    list_mobile_enrolment_candidates: () => ({
      people: USERS.filter((u) => u.active ?? true).map((u) => ({
        user_id: u.id,
        sync_id: `usr-${u.id}`,
        label: u.name,
        username: u.username,
      })),
      sites: ORG_SEEDS.filter((s) => s.type === 2).map((s) => ({
        node_id: s.id,
        sync_id: `org-${s.id}`,
        code: s.code,
        label: s.name,
      })),
    }),
    list_mobile_phones: () => ({
      max_mobile_devices: 10,
      active_mobile_devices: PHONES.filter((p) => p.status === "active").length,
      open_enrolments: 1,
      devices: PHONES.map((p) => ({
        device_id: p.id,
        person_sync_id: `usr-${p.userId}`,
        person_label: userLabel(p.userId),
        site_label: nodeName(p.node),
        enrolled_by_label: userLabel(7),
        enrolled_at: at(p.enrolledMs),
        last_sync_at: at(p.syncMs),
        app_version: p.app,
        status: p.status,
        revoked_at: null,
        revoked_by_label: null,
      })),
      pending_revocations: [],
    }),
    list_admin_events: (args) => listEvents(args),
    get_admin_event: (args) =>
      eventDetail(
        EVENTS.find((e) => e.id === numberArg(args, "eventId")) ?? (EVENTS[0] as EventSeed),
      ),
    list_admin_event_facets: () => ({
      actions: [...new Set(EVENTS.map((e) => e.action))],
      actors: facetOptions(
        EVENTS.map((e) => e.actor),
        userLabel,
      ),
      target_users: facetOptions(
        EVENTS.flatMap((e) => (e.target ? [e.target] : [])),
        userLabel,
      ),
      target_roles: facetOptions(
        EVENTS.flatMap((e) => (e.role ? [e.role] : [])),
        (id) => roleOf(id).name,
      ),
      apply_results: ["applied", "blocked"],
    }),
  };
}

// ── Données de référence ─────────────────────────────────────────────────────

type GovernanceCategory = "system_catalog" | "operational_dictionary" | "controlled_catalog";

interface DomainSeed {
  id: number;
  code: string;
  name: string;
  category: GovernanceCategory;
  /** [code, label, inactive?] */
  values: Array<[string, string, boolean?]>;
  /** A newer version is being prepared (controlled catalogues only). */
  draft?: boolean;
}

const DOMAINS: DomainSeed[] = [
  {
    id: 1,
    code: "DI.ORIGIN",
    name: "Origines des DI",
    category: "operational_dictionary",
    values: [
      ["OPERATOR", "Opérateur de production"],
      ["ROUND", "Ronde d'inspection"],
      ["TECHNICIAN", "Technicien de maintenance"],
      ["HSE", "Contrôle HSE"],
      ["QUALITY", "Service qualité"],
      ["OTHER", "Autre origine", true],
    ],
  },
  {
    id: 2,
    code: "DI.REQUEST_TYPE",
    name: "Types de demande d'intervention",
    category: "operational_dictionary",
    values: [
      ["BREAKDOWN", "Dépannage"],
      ["IMPROVEMENT", "Amélioration"],
      ["SAFETY", "Mise en sécurité"],
      ["INSPECTION", "Contrôle et réglage"],
      ["CLEANING", "Nettoyage technique"],
      ["MOVE", "Déplacement de machine"],
    ],
  },
  {
    id: 3,
    code: "DI.DEFERRAL_REASON",
    name: "Motifs de report des DI",
    category: "operational_dictionary",
    values: [
      ["NO_PART", "Pièce indisponible"],
      ["NO_SHUTDOWN", "Arrêt de production impossible"],
      ["NO_TECH", "Technicien indisponible"],
      ["WEATHER", "Conditions météo"],
      ["BUDGET", "Budget non validé"],
      ["PERMIT", "Permis de travail en attente"],
    ],
  },
  {
    id: 4,
    code: "WORK.SYMPTOMS",
    name: "Symptômes",
    category: "operational_dictionary",
    values: [
      ["LEAK", "Fuite"],
      ["NOISE", "Bruit anormal"],
      ["VIBRATION", "Vibrations"],
      ["OVERHEAT", "Échauffement"],
      ["STOP", "Arrêt intempestif"],
      ["LOW_FLOW", "Débit insuffisant"],
    ],
  },
  {
    id: 5,
    code: "WORK.FAILURE_MODES",
    name: "Modes de défaillance",
    category: "controlled_catalog",
    draft: true,
    values: [
      ["FTS", "Ne démarre pas"],
      ["FTR", "Ne s'arrête pas"],
      ["INT", "Fonctionnement intermittent"],
      ["DOP", "Sortie hors tolérance"],
      ["LOO", "Perte de rendement"],
      ["ELU", "Fuite externe"],
    ],
  },
  {
    id: 6,
    code: "WORK.DELAY_REASONS",
    name: "Motifs de retard des OT",
    category: "operational_dictionary",
    values: [
      ["WAIT_PART", "Attente de pièce"],
      ["WAIT_ACCESS", "Accès à l'équipement impossible"],
      ["WAIT_PERMIT", "Attente du permis"],
      ["WAIT_PROD", "Production non arrêtée"],
      ["REWORK", "Reprise de l'intervention"],
      ["EXTERNAL", "Prestataire externe en retard"],
    ],
  },
  {
    id: 7,
    code: "PM.DEFERRAL_REASONS",
    name: "Motifs de report de maintenance préventive",
    category: "operational_dictionary",
    values: [
      ["PRODUCTION", "Impératif de production"],
      ["PARTS", "Pièces non reçues"],
      ["RESOURCES", "Ressources insuffisantes"],
      ["WEATHER", "Intempéries"],
      ["SHUTDOWN", "Arrêt général reporté"],
      ["OTHER", "Autre motif"],
    ],
  },
  {
    id: 8,
    code: "EQUIPMENT.CRITICALITY",
    name: "Criticité des équipements",
    category: "controlled_catalog",
    values: [
      ["A", "A - Critique"],
      ["B", "B - Important"],
      ["C", "C - Standard"],
      ["D", "D - Faible"],
    ],
  },
  {
    id: 9,
    code: "EQUIPMENT.STATUS",
    name: "États des équipements",
    category: "system_catalog",
    values: [
      ["IN_SERVICE", "En service"],
      ["STANDBY", "En attente"],
      ["MAINTENANCE", "En maintenance"],
      ["BREAKDOWN", "En panne"],
      ["DECOMMISSIONED", "Hors service"],
      ["SCRAPPED", "Mis au rebut"],
    ],
  },
  {
    id: 10,
    code: "PERSONNEL.SKILLS",
    name: "Corps de métier et compétences techniques",
    category: "operational_dictionary",
    values: [
      ["MECH", "Mécanicien"],
      ["ELEC", "Électricien"],
      ["INSTR", "Instrumentiste"],
      ["WELD", "Soudeur"],
      ["HYD", "Hydraulicien"],
      ["MILL", "Tourneur-fraiseur"],
    ],
  },
  {
    id: 11,
    code: "PERSONNEL.EMPLOYMENT_TYPES",
    name: "Types de contrat",
    category: "operational_dictionary",
    values: [
      ["CDI", "Contrat à durée indéterminée"],
      ["CDD", "Contrat à durée déterminée"],
      ["ANEM", "Contrat aidé (DAIP)"],
      ["INTERIM", "Intérimaire"],
      ["CONTRACTOR", "Prestataire externe"],
      ["TRAINEE", "Stagiaire"],
    ],
  },
  {
    id: 12,
    code: "FINANCE.COST_CATEGORIES",
    name: "Catégories de coûts",
    category: "operational_dictionary",
    values: [
      ["LABOUR", "Main-d'œuvre interne"],
      ["PARTS", "Pièces de rechange"],
      ["SERVICES", "Prestations externes"],
      ["CONSUMABLES", "Consommables"],
      ["TOOLING", "Outillage et location"],
      ["TRANSPORT", "Transport et levage"],
    ],
  },
  {
    id: 13,
    code: "DOCUMENT.CATEGORIES",
    name: "Catégories de documents",
    category: "operational_dictionary",
    values: [
      ["MANUAL", "Notice constructeur"],
      ["DRAWING", "Plan et schéma"],
      ["PROCEDURE", "Mode opératoire"],
      ["CERTIFICATE", "Certificat et rapport de contrôle"],
      ["DATASHEET", "Fiche technique"],
      ["PHOTO", "Photographie"],
    ],
  },
  {
    id: 14,
    code: "WORK.FAILURE_CAUSES",
    name: "Causes de défaillance",
    category: "controlled_catalog",
    values: [
      ["WEAR", "Usure normale"],
      ["ASSEMBLY", "Défaut de montage"],
      ["LUBRICATION", "Lubrification insuffisante"],
      ["OPERATION", "Erreur d'exploitation"],
    ],
  },
  {
    id: 15,
    code: "WORK.FAILURE_MECHANISMS",
    name: "Mécanismes de défaillance",
    category: "controlled_catalog",
    values: [
      ["WEAR", "Usure"],
      ["CORROSION", "Corrosion"],
      ["FATIGUE", "Fatigue"],
      ["DEFORMATION", "Déformation"],
    ],
  },
  {
    id: 16,
    code: "WORK.DETECTION_METHODS",
    name: "Méthodes de détection",
    category: "controlled_catalog",
    values: [
      ["OPERATOR", "Constat de l'opérateur"],
      ["ROUND", "Ronde d'inspection"],
      ["VIBRATION", "Analyse vibratoire"],
      ["ALARM", "Alarme du système de conduite"],
    ],
  },
  {
    id: 17,
    code: "WORK.FAILURE_EFFECTS",
    name: "Effets de la défaillance",
    category: "controlled_catalog",
    values: [
      ["STOP", "Arrêt de l'équipement"],
      ["DEGRADED", "Fonctionnement dégradé"],
      ["NONE", "Sans effet sur la fonction"],
    ],
  },
];

/** Versions of a domain: a published set, an older superseded one, a draft when asked. */
function setsOf(domain: DomainSeed) {
  const row = (version: number, status: string, ageDays: number) => ({
    id: domain.id * 10 + version,
    domain_id: domain.id,
    version_no: version,
    status,
    effective_from: status === "draft" ? null : at(-ageDays * DAY),
    created_by_id: 7,
    created_at: at(-(ageDays + 5) * DAY),
    published_at: status === "draft" ? null : at(-ageDays * DAY),
  });
  if (domain.category === "controlled_catalog") {
    return [
      row(1, "superseded", 300),
      row(2, "published", 120),
      ...(domain.draft ? [row(3, "draft", 4)] : []),
    ];
  }
  return [row(1, "published", 200)];
}

function domainOfSet(setId: number): DomainSeed | undefined {
  return DOMAINS.find((d) => d.id === Math.floor(setId / 10));
}

function referenceDomain(d: DomainSeed) {
  return {
    id: d.id,
    code: d.code,
    name: d.name,
    structure_type: "flat",
    governance_level:
      d.category === "operational_dictionary" ? "tenant_managed" : "protected_analytical",
    governance_category: d.category,
    audience: "company",
    is_extendable: d.category === "operational_dictionary",
    validation_rules_json: null,
    created_at: at(-400 * DAY),
    updated_at: at(-30 * DAY),
  };
}

function referenceValues(setId: number) {
  const domain = domainOfSet(setId);
  if (!domain) return [];
  return domain.values.map(([code, label, inactive], i) => ({
    id: setId * 100 + i + 1,
    set_id: setId,
    parent_id: null,
    code,
    label,
    description: null,
    sort_order: i + 1,
    color_hex: null,
    icon_name: null,
    semantic_tag: null,
    external_code: null,
    is_active: !inactive,
    metadata_json: null,
  }));
}

function governanceCapabilities(domain: DomainSeed | undefined, setId: number | null) {
  const category = domain?.category ?? "operational_dictionary";
  const set =
    setId === null ? undefined : (domain ? setsOf(domain) : []).find((s) => s.id === setId);
  const draft = set?.status === "draft";
  const dictionary = category === "operational_dictionary";
  const readOnly = category === "system_catalog";
  return {
    category,
    enforcement_phase: "target",
    can_create_value: dictionary || draft,
    can_update_value: dictionary || draft,
    can_deactivate_value: dictionary || draft,
    can_create_draft_set: category === "controlled_catalog" && !domain?.draft,
    can_discard_draft_set: draft,
    can_publish: draft,
    can_operational_create: dictionary,
    is_read_only: readOnly,
    requires_analytical_protection: !dictionary,
    set_status: set?.status ?? (dictionary ? "published" : null),
    system_values_locked: readOnly,
    audience: "company",
  };
}

/** Module tables shown beside the domains; only the company's own are listed. */
const MODULE_CATALOGS: Array<[string, "system" | "company"]> = [
  ["INVENTORY.ARTICLE_FAMILY", "company"],
  ["INVENTORY.TAX_CATEGORY", "company"],
  ["PERMIT.TYPES", "company"],
  ["MSG.GROUPS", "company"],
  ["NOTIFICATION.RULES", "company"],
  ["NOTIFICATION.CATEGORIES", "system"],
];

function buildReferenceAnswers(): Answers {
  return {
    list_reference_domains: () => DOMAINS.map(referenceDomain),
    list_reference_module_catalogs: () =>
      MODULE_CATALOGS.map(([code, audience]) => ({ code, audience })),
    list_reference_sets: (args) => {
      const domain = DOMAINS.find((d) => d.id === numberArg(args, "domainId"));
      return domain ? setsOf(domain) : [];
    },
    get_reference_set: (args) => {
      const setId = numberArg(args, "setId") ?? 0;
      const domain = domainOfSet(setId);
      return (domain ? setsOf(domain) : []).find((s) => s.id === setId) ?? null;
    },
    get_reference_domain: (args) => {
      const domain = DOMAINS.find((d) => d.id === numberArg(args, "domainId")) ?? DOMAINS[0];
      return referenceDomain(domain as DomainSeed);
    },
    list_reference_values: (args) => referenceValues(numberArg(args, "setId") ?? 0),
    get_reference_governance_capabilities: (args) =>
      governanceCapabilities(
        DOMAINS.find((d) => d.id === numberArg(args, "domainId")),
        numberArg(args, "setId"),
      ),
    get_reference_governance_capabilities_by_code: (args) =>
      governanceCapabilities(
        DOMAINS.find((d) => d.code === String(args?.["domainCode"] ?? "").toUpperCase()),
        numberArg(args, "setId"),
      ),
    list_reference_currencies: () =>
      [
        ["DZD", "Dinar algérien", "DA"],
        ["EUR", "Euro", "€"],
        ["USD", "Dollar américain", "$"],
        ["MAD", "Dirham marocain", "MAD"],
        ["TND", "Dinar tunisien", "DT"],
      ].map(([code, label, symbol]) => ({
        code,
        label,
        label_en: null,
        symbol,
        minor_units: 2,
        is_active: true,
      })),
  };
}

// ── Paramètres ───────────────────────────────────────────────────────────────

type SettingKind =
  | "choice"
  | "integer"
  | "decimal"
  | "optional_decimal"
  | "currency"
  | "month"
  | "document_header"
  | "module";

interface SettingSeed {
  key: string;
  category: string;
  kind: SettingKind;
  shipped: string;
  /** The value in use when it is not the shipped one. */
  current?: string;
  options?: string[];
  min?: number;
  max?: number;
  high?: boolean;
  dedicated?: boolean;
}

const SETTINGS: SettingSeed[] = [
  {
    key: "locale.primary_language",
    category: "localization",
    kind: "choice",
    shipped: '"fr"',
    options: ["fr", "en"],
  },
  {
    key: "locale.fallback_language",
    category: "localization",
    kind: "choice",
    shipped: '"en"',
    options: ["fr", "en"],
  },
  { key: "locale.currency_code", category: "localization", kind: "currency", shipped: '"DZD"' },
  {
    key: "locale.fiscal_year_start_month",
    category: "localization",
    kind: "month",
    shipped: "1",
    min: 1,
    max: 12,
  },
  {
    key: "wo.reopen_window_days",
    category: "work_orders",
    kind: "integer",
    shipped: "30",
    current: "45",
    min: 0,
    max: 3650,
  },
  {
    key: "permit.gas_o2_min_percent",
    category: "permits",
    kind: "decimal",
    shipped: "19.5",
    min: 0,
    max: 100,
    high: true,
  },
  {
    key: "permit.gas_o2_max_percent",
    category: "permits",
    kind: "decimal",
    shipped: "23.5",
    min: 0,
    max: 100,
    high: true,
  },
  {
    key: "permit.gas_lel_max_percent",
    category: "permits",
    kind: "decimal",
    shipped: "10",
    current: "8",
    min: 0,
    max: 100,
    high: true,
  },
  {
    key: "permit.gas_h2s_max_ppm",
    category: "permits",
    kind: "decimal",
    shipped: "10",
    min: 0,
    max: 1000,
    high: true,
  },
  {
    key: "permit.gas_co_max_ppm",
    category: "permits",
    kind: "decimal",
    shipped: "25",
    min: 0,
    max: 10000,
    high: true,
  },
  {
    key: "permit.gas_test_validity_hours",
    category: "permits",
    kind: "decimal",
    shipped: "4",
    min: 0.25,
    max: 24,
    high: true,
  },
  {
    key: "inventory.count_four_eyes_value_threshold",
    category: "inventory",
    kind: "optional_decimal",
    shipped: "null",
    current: "150000",
    min: 0,
    max: 1000000000,
  },
  {
    key: "inventory.count_four_eyes_percent_threshold",
    category: "inventory",
    kind: "optional_decimal",
    shipped: "null",
    min: 0,
    max: 100,
  },
  {
    key: "inventory.reconciliation_drift_break",
    category: "inventory",
    kind: "decimal",
    shipped: "0.01",
    min: 0,
    max: 1000000,
  },
  {
    key: "ram.fmeca_rpn_critical_threshold",
    category: "reliability",
    kind: "integer",
    shipped: "150",
    min: 1,
    max: 1000,
  },
  {
    key: "reliability.repeat_failure_count",
    category: "reliability",
    kind: "integer",
    shipped: "3",
    min: 2,
    max: 100,
  },
  {
    key: "reliability.repeat_failure_window_days",
    category: "reliability",
    kind: "integer",
    shipped: "90",
    current: "120",
    min: 1,
    max: 3650,
  },
  {
    key: "backup.retention_daily",
    category: "backup",
    kind: "integer",
    shipped: "7",
    min: 1,
    max: 366,
  },
  {
    key: "backup.retention_weekly",
    category: "backup",
    kind: "integer",
    shipped: "4",
    min: 0,
    max: 260,
  },
  {
    key: "backup.retention_monthly",
    category: "backup",
    kind: "integer",
    shipped: "12",
    min: 0,
    max: 120,
  },
  {
    key: "backup.external_dir",
    category: "backup",
    kind: "module",
    shipped: "null",
    high: true,
    dedicated: true,
  },
  {
    key: "documents.default_header",
    category: "documents",
    kind: "document_header",
    shipped: "{}",
    dedicated: true,
  },
];

function settingDefinition(s: SettingSeed) {
  const changed = s.current !== undefined;
  return {
    key: s.key,
    category: s.category,
    scope: "tenant",
    kind: s.kind,
    options: s.options ?? [],
    min: s.min ?? null,
    max: s.max ?? null,
    shipped_value_json: s.shipped,
    current_value_json: s.current ?? (s.shipped === "null" ? null : s.shipped),
    differs_from_shipped: changed,
    editor: s.dedicated ? "dedicated" : "section",
    risk: s.high ? "high" : "low",
    required_permission: P.ADM_SETTINGS,
    locked_reason: null,
    last_modified_at: changed ? at(-18 * DAY) : null,
    last_modified_by: changed ? userLabel(7) : null,
  };
}

function appSetting(s: SettingSeed, index: number) {
  return {
    id: index + 1,
    setting_key: s.key,
    setting_scope: "tenant",
    setting_value_json: s.current ?? s.shipped,
    category: s.category,
    setting_risk: s.high ? "high" : "low",
    validation_status: "valid",
    secret_ref_id: null,
    last_modified_by_id: s.current === undefined ? null : 7,
    last_modified_at: at(-(s.current === undefined ? 120 : 18) * DAY),
  };
}

const SETTING_EVENTS = [
  {
    key: "wo.reopen_window_days",
    summary: "Fenêtre de réouverture portée à 45 jours",
    agoMs: -18 * DAY,
    stepUp: false,
  },
  {
    key: "permit.gas_lel_max_percent",
    summary: "Seuil LIE abaissé après audit HSE",
    agoMs: -34 * DAY,
    stepUp: true,
  },
  {
    key: "reliability.repeat_failure_window_days",
    summary: "Fenêtre des pannes répétitives élargie",
    agoMs: -61 * DAY,
    stepUp: false,
  },
];

function buildSettingsAnswers(): Answers {
  return {
    get_settings_overview: () => ({
      definitions: SETTINGS.map(settingDefinition),
      roles_allowed_to_change: ["Administrator"],
    }),
    ensure_settings_defaults: () => null,
    list_all_settings: () => SETTINGS.map(appSetting),
    list_settings_categories: () => [...new Set(SETTINGS.map((s) => s.category))],
    list_settings_by_category: (args) =>
      SETTINGS.map(appSetting).filter((s) => s.category === args?.["category"]),
    get_setting: (args) => {
      const index = SETTINGS.findIndex((s) => s.key === args?.["key"]);
      const seed = SETTINGS[index];
      return seed ? appSetting(seed, index) : null;
    },
    get_session_policy: () => ({
      idle_timeout_minutes: 30,
      absolute_session_minutes: 600,
      offline_grace_hours: 72,
      step_up_window_minutes: 10,
      max_failed_attempts: 5,
      lockout_minutes: 15,
    }),
    list_setting_change_events: () =>
      SETTING_EVENTS.map((e, i) => ({
        id: i + 1,
        setting_key_or_domain: e.key,
        change_summary: e.summary,
        old_value_hash: null,
        new_value_hash: null,
        changed_by_id: 7,
        changed_by_name: userLabel(7),
        changed_at: at(e.agoMs),
        required_step_up: e.stepUp,
        apply_result: "applied",
        old_value_json: null,
        new_value_json: null,
      })),
  };
}

function buildImportAnswers(): Answers {
  const col = (key: string, header: string, required: boolean, hint: string) => ({
    key,
    header,
    required,
    hint,
  });
  return {
    list_bulk_import_entities: () => [
      {
        code: "org_nodes",
        label: "Sites, zones et lignes",
        order: 2,
        needs: "Listes de référence importées.",
        columns: [
          col("code", "code", true, "Code unique de l'unité."),
          col("name", "nom", true, "Nom affiché."),
          col("level", "niveau", true, "Niveau de la hiérarchie (Usine, Zone, Unité)."),
          col("parent", "code_parent", false, "Code de l'unité parente ; vide pour la racine."),
        ],
      },
      {
        code: "cost_centers",
        label: "Centres de coût",
        order: 3,
        needs: "Organisation.",
        columns: [
          col("code", "code", true, "Code unique du centre."),
          col("name", "nom", true, "Nom affiché."),
        ],
      },
      {
        code: "warehouses",
        label: "Magasins",
        order: 6,
        needs: "Organisation.",
        columns: [
          col("code", "code", true, "Code unique du magasin."),
          col("name", "nom", true, "Nom affiché."),
          col("site", "site", false, "Code du site rattaché."),
        ],
      },
    ],
  };
}

function buildDocumentationAnswers(): Answers {
  const cats = [
    ["PROCEDURE", "Procédures", "Procedures"],
    ["PLAN", "Plans et schémas", "Plans and diagrams"],
    ["MANUEL", "Manuels constructeur", "Manufacturer manuals"],
    ["CERTIF", "Certificats", "Certificates"],
  ];
  const docs = [
    ["PROCEDURE", "Consignation d'une pompe", "PR-ELEC-012", "B", "2027-06-30", "Karim Haddad"],
    ["PROCEDURE", "Remplacement d'un roulement", "PR-MEC-004", "A", null, "Nadia Benali"],
    [
      "PROCEDURE",
      "Contrôle mensuel des extincteurs",
      "PR-SEC-021",
      "C",
      "2026-12-20",
      "Amine Ferhat",
    ],
    ["PLAN", "Schéma unifilaire poste 1", "PL-ELEC-001", "D", null, "Samir Ouali"],
    ["MANUEL", "Manuel pompe centrifuge", "MN-POM-017", "A", null, "Yacine Belkacem"],
  ];
  return {
    list_document_categories: () =>
      cats.map(([code, label, label_en]) => ({ code, label, label_en, review_required: false })),
    list_library_documents: (args: unknown) => {
      const cat = (args as { category?: string | null } | undefined)?.category ?? null;
      return docs
        .filter((d) => cat == null || d[0] === cat)
        .map((d, i) => ({
          id: i + 1,
          category: d[0],
          equipmentId: null,
          equipmentCode: null,
          equipmentName: null,
          title: d[1],
          fileName: `${String(d[2]).toLowerCase()}.pdf`,
          relativePath: `docs/${i + 1}.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 240000 + i * 31000,
          uploadedById: 1,
          uploadedAt: "2026-11-1" + (i % 9) + "T09:00:00Z",
          notes: null,
          documentNumber: d[2],
          revision: d[3],
          validUntil: d[4],
          previousVersionId: null,
          supersededAt: null,
          uploadedByName: d[5],
        }));
    },
  };
}

/** The seeded personnel lists (same labels as src-tauri/src/personnel/reference_lists.rs). */
const opt = (code: string, label: string, label_en: string) => ({
  code,
  label,
  label_en,
  tag: null,
  review_required: false,
});

export const ADMIN_ANSWERS: Answers = {
  list_personnel_reference_options: () => ({
    employment_statuses: [
      opt("active", "Actif", "Active"),
      opt("inactive", "Inactif", "Inactive"),
      opt("suspended", "Suspendu", "Suspended"),
      opt("terminated", "Sorti", "Terminated"),
    ],
    employment_types: [
      opt("employee", "Salarié", "Employee"),
      opt("contractor", "Sous-traitant", "Contractor"),
      opt("temp", "Intérimaire", "Temporary"),
      opt("vendor", "Fournisseur", "Vendor"),
    ],
    absence_types: [],
    position_categories: [],
  }),
  ...buildDocumentationAnswers(),
  read_document_branding_logo_preview: () => null,
  get_company_logo: () => null,
  set_company_logo: () => null,
  ...buildImportAnswers(),
  ...buildOrganisationAnswers(),
  ...buildUserAnswers(),
  ...buildOperationsAnswers(),
  ...buildReferenceAnswers(),
  ...buildSettingsAnswers(),
};
