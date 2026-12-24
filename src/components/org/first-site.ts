/**
 * The first site of a new company, click by click: draft, levels, site, publication. The company
 * starts with its own unit only and no level under it (`tenant_bootstrap.rs`). Every step is read
 * from the organisation itself, and uses the commands of the ordinary screen.
 */
import { createOrgNodeType, createOrgRelationshipRule } from "@/services/org-service";
import type { OrgDesignerSnapshot, OrgNodeType, OrgRelationshipRule } from "@shared/ipc-types";

export type FirstSiteStep = "draft" | "openDraft" | "levels" | "site" | "publish" | "done";

/** Place of each step among the four the person counts. */
export const FIRST_SITE_PLACE: Record<Exclude<FirstSiteStep, "done">, number> = {
  draft: 1,
  openDraft: 1,
  levels: 2,
  site: 3,
  publish: 4,
};
export const FIRST_SITE_STEPS = 4;

/** Types and rules of one draft. */
export interface DraftSchema {
  modelId: number;
  types: OrgNodeType[];
  rules: OrgRelationshipRule[];
}

/** The site: the first active unit under the company, in the organisation shown. */
export function firstSiteOf(snapshot: OrgDesignerSnapshot) {
  return snapshot.nodes.find((n) => n.parent_id !== null && n.status === "active") ?? null;
}

const rootTypeOf = (types: OrgNodeType[]) => types.find((x) => x.is_active && x.is_root_type);

/**
 * The next click. Null: not known yet (the draft is still being read), or not a company this path
 * is for (no organisation in service, no top level).
 */
export function nextSiteStep(
  snapshot: OrgDesignerSnapshot,
  designing: boolean,
  schema: DraftSchema | null,
): FirstSiteStep | null {
  if (snapshot.active_model_id === null) return null;
  if (snapshot.draft_model_id === null) return firstSiteOf(snapshot) ? "done" : "draft";
  if (!designing) return "openDraft";
  // The screen changes mode before the tree of the draft is there.
  if (snapshot.display_model_id !== snapshot.draft_model_id) return null;
  if (firstSiteOf(snapshot)) return "publish";
  if (schema === null || schema.modelId !== snapshot.draft_model_id) return null;
  const root = rootTypeOf(schema.types);
  if (!root) return null;
  const ready = schema.rules.some(
    (r) =>
      r.parent_type_id === root.id &&
      schema.types.some((x) => x.id === r.child_type_id && x.is_active && !x.is_root_type),
  );
  return ready ? "site" : "levels";
}

/**
 * The three starting levels (CMMS Advisor 2026-12-24, D1). The site alone owns work: one schedule
 * and one set of working rules per real site.
 */
const LEVELS = [
  { key: "site", code: "SITE", icon: "factory", ownsWork: true },
  { key: "workshop", code: "WORKSHOP", icon: "warehouse", ownsWork: false },
  { key: "line", code: "LINE", icon: "layers", ownsWork: false },
] as const;
export type StartingLevel = (typeof LEVELS)[number]["key"];
/** The company's own rule comes last: it is what ends this step (`nextSiteStep`). */
const UNDER: readonly (readonly [StartingLevel | "company", StartingLevel])[] = [
  ["site", "workshop"],
  ["site", "line"],
  ["workshop", "line"],
  ["company", "site"],
];

/** Adds what is missing only: pressed again after a failure half-way, it goes on. */
export async function prepareLevels(
  schema: DraftSchema,
  labels: Record<StartingLevel, string>,
): Promise<void> {
  const root = rootTypeOf(schema.types);
  if (!root) return;
  const ids: Record<string, number> = { company: root.id };
  for (const level of LEVELS) {
    const known = schema.types.find((x) => x.code === level.code && x.is_active);
    const type =
      known ??
      (await createOrgNodeType({
        structure_model_id: schema.modelId,
        code: level.code,
        label: labels[level.key],
        icon_key: level.icon,
        can_host_assets: true,
        can_own_work: level.ownsWork,
        can_carry_cost_center: true,
        can_aggregate_kpis: true,
        can_receive_permits: true,
        is_root_type: false,
      }));
    ids[level.key] = type.id;
  }
  for (const [parent, child] of UNDER) {
    const parentId = ids[parent] as number;
    const childId = ids[child] as number;
    const known = schema.rules.some(
      (r) => r.parent_type_id === parentId && r.child_type_id === childId,
    );
    if (known) continue;
    await createOrgRelationshipRule({
      structure_model_id: schema.modelId,
      parent_type_id: parentId,
      child_type_id: childId,
    });
  }
}
