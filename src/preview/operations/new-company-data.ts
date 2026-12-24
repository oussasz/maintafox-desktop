/**
 * The organisation of a company just activated (`?plant=new`), as `tenant_bootstrap.rs` leaves it:
 * one unit, the company, on the level "Entreprise", in service, and nothing under it. It answers
 * the commands of the Organisation screen, publication and its password included, so that the way
 * to the first site can be followed click by click.
 */
import type {
  CreateOrgNodePayload,
  CreateOrgNodeTypePayload,
  CreateRelationshipRulePayload,
  OrgDesignerNodeRow,
  OrgNodeType,
  OrgRelationshipRule,
} from "@shared/ipc-types";

interface Model {
  id: number;
  types: OrgNodeType[];
  rules: OrgRelationshipRule[];
  nodes: OrgDesignerNodeRow[];
}
type Args = Record<string, unknown> | undefined;

const NOW = "2026-12-24T08:00:00Z";
let nextId = 100;
let verified = false;

function level(model: number, p: Omit<CreateOrgNodeTypePayload, "structure_model_id">) {
  const id = nextId++;
  return {
    icon_key: null,
    color: null,
    depth_hint: null,
    ...p,
    id,
    entity_sync_id: `level-${id}`,
    structure_model_id: model,
    is_active: true,
    created_at: NOW,
    updated_at: NOW,
  } as OrgNodeType;
}

function unit(
  model: Model,
  p: { code: string; name: string; type: number; parent: number | null },
) {
  const type = model.types.find((x) => x.id === p.type) as OrgNodeType;
  const above = model.nodes.find((n) => n.node_id === p.parent);
  const id = nextId++;
  if (above) above.child_count += 1;
  return {
    node_id: id,
    parent_id: p.parent,
    ancestor_path: `${above?.ancestor_path ?? "/"}${id}/`,
    depth: above ? above.depth + 1 : 0,
    code: p.code,
    name: p.name,
    status: "active",
    row_version: 1,
    node_type_id: type.id,
    node_type_code: type.code,
    node_type_label: type.label,
    can_host_assets: type.can_host_assets,
    can_own_work: type.can_own_work,
    can_carry_cost_center: type.can_carry_cost_center,
    can_aggregate_kpis: type.can_aggregate_kpis,
    can_receive_permits: type.can_receive_permits,
    child_count: 0,
    active_responsibility_count: 0,
    active_binding_count: 0,
    origin_node_id: null,
    structure_model_id: model.id,
  } as OrgDesignerNodeRow;
}

let active: Model = { id: 1, types: [], rules: [], nodes: [] };
active.types.push(
  level(1, {
    code: "ROOT",
    label: "Entreprise",
    can_host_assets: true,
    can_own_work: true,
    can_carry_cost_center: true,
    can_aggregate_kpis: true,
    can_receive_permits: true,
    is_root_type: true,
  }),
);
active.nodes.push(
  unit(active, {
    code: "TENANT-ROOT-DEMO",
    name: "Briqueterie du Centre",
    type: active.types[0]?.id ?? 0,
    parent: null,
  }),
);
let draft: Model | null = null;

const modelOf = (args: Args): Model => {
  const id = args?.["modelId"] ?? args?.["structureModelId"] ?? args?.["structure_model_id"];
  return draft && id === draft.id ? draft : active;
};
const payload = <T>(args: Args) => args?.["payload"] as T;

function checks(model: Model) {
  const issues = model.types
    .filter((x) => !x.is_root_type && !model.rules.some((r) => r.child_type_id === x.id))
    .map((x) => ({
      code: "UNREACHABLE_TYPE",
      severity: "error",
      message: x.code,
      related_id: x.id,
      params: { typeCode: x.code },
    }));
  return {
    model_id: model.id,
    can_publish: issues.length === 0,
    issue_count: issues.length,
    blocking_count: issues.length,
    issues,
    remap_count: 1,
  };
}

/** One unit as the engine gives it to the details panel. */
function record(row: OrgDesignerNodeRow) {
  return {
    id: row.node_id,
    entity_sync_id: `unit-${row.node_id}`,
    code: row.code,
    name: row.name,
    node_type_id: row.node_type_id,
    parent_id: row.parent_id,
    ancestor_path: row.ancestor_path,
    depth: row.depth,
    description: null,
    cost_center_code: null,
    external_reference: null,
    status: row.status,
    effective_from: null,
    effective_to: null,
    erp_reference: null,
    notes: null,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
    row_version: 1,
    origin_machine_id: null,
    last_synced_checkpoint: null,
    structure_model_id: row.structure_model_id,
    origin_node_id: null,
  };
}

/** The first site, once in service: ticks the first step. */
export function siteInService(): string | null {
  return active.nodes.find((n) => n.parent_id !== null)?.name ?? null;
}

export const NEW_COMPANY_ANSWERS = {
  get_org_designer_snapshot: (args: Args) => {
    const shown = (args?.["preferDraft"] === true ? draft : null) ?? active;
    return {
      active_model_id: active.id,
      active_model_version: active.id,
      draft_model_id: draft?.id ?? null,
      draft_model_version: draft?.id ?? null,
      display_model_id: shown.id,
      nodes: shown.nodes.map((n) => ({ ...n })),
    };
  },
  list_org_node_types: (args: Args) => [...modelOf(args).types],
  list_org_relationship_rules: (args: Args) => [...modelOf(args).rules],
  get_org_node_type_usage_count: () => 0,
  fork_org_draft_from_published: () => {
    const id = active.id + 1;
    const next: Model = { id, types: [], rules: [], nodes: [] };
    next.types = active.types.map((x) => ({ ...x, id: nextId++, structure_model_id: id }));
    for (const n of active.nodes) {
      const type = next.types.find((x) => x.code === n.node_type_code) as OrgNodeType;
      next.nodes.push({
        ...unit(next, { code: n.code, name: n.name, type: type.id, parent: null }),
        origin_node_id: n.node_id,
      });
    }
    draft = next;
    return { id, version_number: id, status: "draft" };
  },
  archive_org_structure_model: () => {
    draft = null;
    return null;
  },
  create_org_node_type: (args: Args) => {
    const p = payload<CreateOrgNodeTypePayload>(args);
    const made = level(p.structure_model_id, p);
    draft?.types.push(made);
    return made;
  },
  create_org_relationship_rule: (args: Args) => {
    const p = payload<CreateRelationshipRulePayload>(args);
    const label = (id: number) => draft?.types.find((x) => x.id === id)?.label ?? null;
    const made = {
      min_children: null,
      max_children: null,
      ...p,
      id: nextId++,
      created_at: NOW,
      parent_type_label: label(p.parent_type_id),
      child_type_label: label(p.child_type_id),
    } as OrgRelationshipRule;
    draft?.rules.push(made);
    return made;
  },
  get_org_node: (args: Args) => {
    const all = [...(draft?.nodes ?? []), ...active.nodes];
    const row = all.find((n) => n.node_id === args?.["nodeId"]) ?? all[0];
    return row ? record(row) : null;
  },
  create_org_node: (args: Args) => {
    const p = payload<CreateOrgNodePayload>(args);
    const model = draft ?? active;
    const row = unit(model, {
      code: p.code,
      name: p.name,
      type: p.node_type_id,
      parent: p.parent_id ?? null,
    });
    model.nodes.push(row);
    return record(row);
  },
  validate_org_model_for_publish: (args: Args) => checks(modelOf(args)),
  verify_step_up: () => {
    verified = true;
    return { success: true, expires_at: "2026-12-24T09:00:00Z" };
  },
  publish_org_model: (args: Args) => {
    if (!verified) throw { code: "STEP_UP_REQUIRED", message: "STEP_UP_REQUIRED" };
    const model = modelOf(args);
    active = model;
    draft = null;
    return checks(model);
  },
  list_org_change_events: () => [],
};
