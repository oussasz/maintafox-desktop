/**
 * Pre-filtered list links: one place that builds and reads the URL filters the lists accept.
 *
 * A dashboard figure opens the list behind it with explicit query parameters; the list reads
 * them into its own filters, so they appear as active filter chips the user can clear — never
 * a hidden filter. Only filters a list can really apply are offered here.
 */
import { assetRecordPath } from "@/lib/asset-record-path";
import type { DiQueue } from "@shared/ipc-types";

/**
 * `scope=open`: records still being handled (the dashboards' "open" counts; for work orders the
 * "Open (work to do)" rule).
 * `scope=not_closed` (work orders): the "Not yet closed" rule (every status but closed / cancelled).
 * `scope=overdue` (work orders): still open with the planned end passed (the "overdue" count).
 * Each is applied by the list's own backend filter, the same rule as the count.
 */
export type ListScope = "open" | "not_closed" | "overdue";

/** SMRP work mix, from the EN 13306 nature of the work-order type (backend `MaintenanceNature`). */
export type WorkMix = "planned" | "reactive" | "emergency";

export interface WoListLinkFilter {
  scope?: ListScope;
  status?: string;
  urgency?: string;
  equipmentId?: number;
  /** One work-order type code. */
  type?: string;
  /** Every type whose nature belongs to this mix. */
  mix?: WorkMix;
  /** Only work completed in this window (ISO instants), with `mix`: the SMRP indicator's own population. */
  completedFrom?: string;
  completedTo?: string;
  /** The work orders behind the failures a RAMS figure counts (its period, class and site). */
  ramsFailures?: RamsFailureLink;
}

/** Scope of a RAMS failure figure, as the RAMS screen computed it. */
export interface RamsFailureLink {
  /** ISO instants of the RAMS period. */
  from: string;
  to: string;
  classId?: number | null;
  orgNodeId?: number | null;
}

export interface DiListLinkFilter {
  queue?: DiQueue;
  scope?: "open";
  /** Open requests submitted at least this many days ago (the overdue figure uses 7). */
  waitingDays?: number;
  status?: string;
  urgency?: string;
  equipmentId?: number;
}

export type PmDueLinkWindow = "overdue" | "today" | "next7";

export const LIST_PARAM = {
  scope: "scope",
  status: "status",
  urgency: "urgency",
  equipment: "equipment",
  queue: "queue",
  due: "due",
  stock: "stock",
  type: "type",
  mix: "mix",
  completedFrom: "completedFrom",
  completedTo: "completedTo",
  ramsFrom: "ramsFrom",
  ramsTo: "ramsTo",
  ramsClass: "ramsClass",
  ramsSite: "ramsSite",
  waiting: "waiting",
  catalog: "catalog",
  /** Opens one work order's sheet over the list. */
  openWo: "openWo",
} as const;

function query(entries: Array<[string, string | number | undefined]>): string {
  const p = new URLSearchParams();
  for (const [k, v] of entries) {
    if (v !== undefined && v !== "") p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const listLinks = {
  workOrders: (f: WoListLinkFilter = {}) =>
    `/work-orders${query([
      [LIST_PARAM.scope, f.scope],
      [LIST_PARAM.status, f.status],
      [LIST_PARAM.urgency, f.urgency],
      [LIST_PARAM.equipment, f.equipmentId],
      [LIST_PARAM.type, f.type],
      [LIST_PARAM.mix, f.mix],
      [LIST_PARAM.completedFrom, f.completedFrom],
      [LIST_PARAM.completedTo, f.completedTo],
      [LIST_PARAM.ramsFrom, f.ramsFailures?.from],
      [LIST_PARAM.ramsTo, f.ramsFailures?.to],
      [LIST_PARAM.ramsClass, f.ramsFailures?.classId ?? undefined],
      [LIST_PARAM.ramsSite, f.ramsFailures?.orgNodeId ?? undefined],
    ])}`,
  /** One work order's sheet (the work-orders page opens it from the address). */
  workOrder: (id: number) => `/work-orders${query([[LIST_PARAM.openWo, id]])}`,
  /** One equipment's record (the asset record page). */
  asset: (id: number) => assetRecordPath(id),
  /** The guided new reliability (RAMS) study with one equipment handed over (ticked). */
  ramsAsset: (equipmentId: number) =>
    `/reliability/new${query([[LIST_PARAM.equipment, equipmentId]])}`,
  requests: (f: DiListLinkFilter = {}) =>
    `/requests${query([
      [LIST_PARAM.queue, f.queue],
      [LIST_PARAM.scope, f.scope],
      [LIST_PARAM.waiting, f.waitingDays],
      [LIST_PARAM.status, f.status],
      [LIST_PARAM.urgency, f.urgency],
      [LIST_PARAM.equipment, f.equipmentId],
    ])}`,
  pmDue: (window: PmDueLinkWindow) => `/pm${query([[LIST_PARAM.due, window]])}`,
  equipment: (f: { status?: string } = {}) => `/equipment${query([[LIST_PARAM.status, f.status]])}`,
  /** Données de référence, opened on one list (domain or module catalog code). */
  referenceCatalog: (code: string) => `/lookups${query([[LIST_PARAM.catalog, code]])}`,
  /** `belowReorder`: the article list filtered; `toReconcile`: the stock balances to reconcile. */
  inventory: (f: { belowReorder?: boolean; toReconcile?: boolean } = {}) =>
    `/inventory${query([
      [
        LIST_PARAM.stock,
        f.toReconcile ? "to_reconcile" : f.belowReorder ? "below_reorder" : undefined,
      ],
    ])}`,
} as const;

/** Positive integer id from a query value, else null. */
export function idParam(raw: string | null): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Non-empty text value, else null. */
export function textParam(raw: string | null): string | null {
  const v = raw?.trim();
  return v ? v : null;
}

export function scopeParam(raw: string | null): ListScope | null {
  return raw === "open" || raw === "not_closed" || raw === "overdue" ? raw : null;
}

/** Waiting time in whole days (1 to 3650) from a query value, else null. */
export function waitingDaysParam(raw: string | null): number | null {
  const n = idParam(raw);
  return n != null && n <= 3650 ? n : null;
}

export function dueWindowParam(raw: string | null): PmDueLinkWindow | null {
  return raw === "overdue" || raw === "today" || raw === "next7" ? raw : null;
}

/** Copy of `params` without `keys` (clearing a chip removes its parameter from the link). */
export function withoutParams(params: URLSearchParams, ...keys: string[]): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const k of keys) next.delete(k);
  return next;
}

/** An ISO instant from a query value, else null. */
export function instantParam(raw: string | null): string | null {
  const v = raw?.trim();
  return v && !Number.isNaN(Date.parse(v)) ? v : null;
}

export function mixParam(raw: string | null): WorkMix | null {
  return raw === "planned" || raw === "reactive" || raw === "emergency" ? raw : null;
}

/**
 * Whether a maintenance nature belongs to a work mix — the same rule as the backend
 * (`MaintenanceNature::is_planned / is_corrective / is_emergency`): planned = preventive natures
 * and improvement; reactive = corrective natures; emergency = immediate corrective.
 */
export function natureInMix(nature: string | null | undefined, mix: WorkMix): boolean {
  if (!nature) return false;
  if (mix === "emergency") return nature === "corrective_immediate";
  if (mix === "reactive") return nature.startsWith("corrective_");
  return nature.startsWith("preventive_") || nature === "improvement";
}
