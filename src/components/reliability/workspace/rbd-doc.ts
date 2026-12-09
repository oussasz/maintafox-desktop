/**
 * The diagram of an RBD study as the modelling workspace edits it: pages, blocks, wires, vote
 * nodes, common-cause groups, texts and result charts, with their positions. It is stored with
 * the study (`workspace` of the saved RBD) and turned into the engine's specification (a tree of
 * blocks, series and parallel groups) for every calculation, so the engine stays the one that
 * computes. A diagram the engine cannot read (not series-parallel) is reported, never guessed.
 */
import type { LifeSource, RbdNode, RbdSpec } from "@/services/reliability-model-service";

export const DOC_VERSION = 1;
/** Grid of the canvas (the dots): every element sits on it by its centre. */
export const GRID = 21;
export const BLOCK_W = 147;
export const BLOCK_H = 63;

/**
 * Width of a block: a name that fits on one line (up to 10 grid cells) sets the width; a longer
 * name is written over two lines in a block of up to 11 cells; beyond that it is cut.
 */
export function blockWidth(label: string): number {
  const oneLine = label.length * 7.8 + 24;
  const fit = oneLine <= 10 * GRID ? oneLine : (label.length * 7.8) / 2 + 52;
  return Math.min(11 * GRID, Math.max(BLOCK_W, Math.ceil(fit / GRID) * GRID));
}
export const NODE_R = 13;
export const VOTE_R = 15;
export const CHART_W = 441;
export const CHART_H = 252;

export type WsKind = "input" | "output" | "block" | "vote" | "subsystem";

export interface WsPage {
  id: string;
  name: string;
}

export interface WsNode {
  id: string;
  page: string;
  kind: WsKind;
  /** Centre of the element. */
  x: number;
  y: number;
  label: string;
  /** Block: where its life comes from. */
  source: LifeSource | null;
  mttr_hours: number | null;
  /** Block type used to group the contributions. */
  group: string | null;
  /** Vote: number of incoming branches that must work. */
  k: number | null;
  /** Subsystem: the page it stands for. */
  sub_page: string | null;
}

export interface WsEdge {
  id: string;
  page: string;
  from: string;
  to: string;
}

/** Common-cause group: the blocks it surrounds and the β factor of their shared cause. */
export interface WsCcf {
  id: string;
  page: string;
  name: string;
  members: string[];
  beta: number | null;
}

export interface WsText {
  id: string;
  page: string;
  x: number;
  y: number;
  text: string;
}

export interface WsChart {
  id: string;
  page: string;
  /** Top-left corner. */
  x: number;
  y: number;
  kind: "unavailability";
}

export interface RbdDoc {
  v: typeof DOC_VERSION;
  pages: WsPage[];
  nodes: WsNode[];
  edges: WsEdge[];
  ccf: WsCcf[];
  texts: WsText[];
  charts: WsChart[];
}

export type DocIssueCode =
  | "no_input"
  | "multi_input"
  | "no_output"
  | "multi_output"
  | "dangling"
  | "not_series_parallel"
  | "empty_branch"
  | "empty_diagram"
  | "vote_mismatch"
  | "vote_k"
  | "subsystem_missing"
  | "subsystem_reused"
  | "subsystem_cycle"
  | "cycle";

export interface DocIssue {
  code: DocIssueCode;
  /** Element the problem is on (a node id), when there is one. */
  node_id?: string;
  page?: string;
}

// ── Ids ──────────────────────────────────────────────────────────────────────────────────────

export function newId(prefix: string, taken: readonly string[] = []): string {
  for (;;) {
    const id = `${prefix}${Math.random().toString(36).slice(2, 8)}`;
    if (!taken.includes(id)) return id;
  }
}

export function snap(v: number): number {
  return Math.round(v / GRID) * GRID;
}

export function allIds(doc: RbdDoc): string[] {
  return [
    ...doc.pages.map((p) => p.id),
    ...doc.nodes.map((n) => n.id),
    ...doc.edges.map((e) => e.id),
    ...doc.ccf.map((g) => g.id),
    ...doc.texts.map((t) => t.id),
    ...doc.charts.map((c) => c.id),
  ];
}

// ── Construction ─────────────────────────────────────────────────────────────────────────────

function blankNode(
  id: string,
  page: string,
  kind: WsKind,
  x: number,
  y: number,
  label: string,
): WsNode {
  return {
    id,
    page,
    kind,
    x,
    y,
    label,
    source: null,
    mttr_hours: null,
    group: null,
    k: null,
    sub_page: null,
  };
}

/** A new page holds its entry and exit nodes. */
export function pageNodes(
  page: string,
  ids: readonly string[],
  inLabel: string,
  outLabel: string,
): WsNode[] {
  const a = newId("n", ids);
  const b = newId("n", [...ids, a]);
  return [
    blankNode(a, page, "input", snap(42), snap(105), inLabel),
    blankNode(b, page, "output", snap(525), snap(105), outLabel),
  ];
}

export function emptyDoc(pageName: string, inLabel: string, outLabel: string): RbdDoc {
  const pageId = "p1";
  return {
    v: DOC_VERSION,
    pages: [{ id: pageId, name: pageName }],
    nodes: pageNodes(pageId, [pageId], inLabel, outLabel),
    edges: [],
    ccf: [],
    texts: [],
    charts: [],
  };
}

const KINDS: readonly WsKind[] = ["input", "output", "block", "vote", "subsystem"];

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}
function numOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Any stored object: every field is checked before it is used. */
interface Loose {
  v?: unknown;
  pages?: unknown;
  nodes?: unknown;
  edges?: unknown;
  ccf?: unknown;
  texts?: unknown;
  charts?: unknown;
  id?: unknown;
  name?: unknown;
  kind?: unknown;
  page?: unknown;
  x?: unknown;
  y?: unknown;
  label?: unknown;
  source?: unknown;
  mttr_hours?: unknown;
  group?: unknown;
  k?: unknown;
  sub_page?: unknown;
  from?: unknown;
  to?: unknown;
  members?: unknown;
  beta?: unknown;
  text?: unknown;
}

/** Reads a stored diagram; null when it is not one (the diagram is then rebuilt from the spec). */
export function parseDoc(raw: unknown): RbdDoc | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Loose;
  if (r.v !== DOC_VERSION || !Array.isArray(r.pages) || !Array.isArray(r.nodes)) return null;
  const pages: WsPage[] = [];
  for (const p of r.pages as unknown[]) {
    const o = p as Loose;
    if (o && typeof o.id === "string") pages.push({ id: o.id, name: str(o.name) });
  }
  if (pages.length === 0) return null;
  const pageIds = new Set(pages.map((p) => p.id));
  const nodes: WsNode[] = [];
  for (const n of r.nodes as unknown[]) {
    const o = n as Loose;
    if (!o || typeof o.id !== "string" || !KINDS.includes(o.kind as WsKind)) continue;
    if (typeof o.page !== "string" || !pageIds.has(o.page)) continue;
    nodes.push({
      id: o.id,
      page: o.page,
      kind: o.kind as WsKind,
      x: numOr(o.x, 0),
      y: numOr(o.y, 0),
      label: str(o.label),
      source: (o.source as LifeSource | null | undefined) ?? null,
      mttr_hours: numOrNull(o.mttr_hours),
      group: typeof o.group === "string" ? o.group : null,
      k: numOrNull(o.k),
      sub_page: typeof o.sub_page === "string" ? o.sub_page : null,
    });
  }
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges: WsEdge[] = [];
  for (const e of (Array.isArray(r.edges) ? r.edges : []) as unknown[]) {
    const o = e as Loose;
    if (o && typeof o.id === "string" && nodeIds.has(str(o.from)) && nodeIds.has(str(o.to))) {
      edges.push({ id: o.id, page: str(o.page), from: str(o.from), to: str(o.to) });
    }
  }
  const ccf: WsCcf[] = [];
  for (const g of (Array.isArray(r.ccf) ? r.ccf : []) as unknown[]) {
    const o = g as Loose;
    if (o && typeof o.id === "string" && pageIds.has(str(o.page))) {
      ccf.push({
        id: o.id,
        page: str(o.page),
        name: str(o.name),
        members: (Array.isArray(o.members) ? (o.members as unknown[]) : []).filter(
          (m): m is string => typeof m === "string" && nodeIds.has(m),
        ),
        beta: numOrNull(o.beta),
      });
    }
  }
  const texts: WsText[] = [];
  for (const t of (Array.isArray(r.texts) ? r.texts : []) as unknown[]) {
    const o = t as Loose;
    if (o && typeof o.id === "string" && pageIds.has(str(o.page))) {
      texts.push({
        id: o.id,
        page: str(o.page),
        x: numOr(o.x, 0),
        y: numOr(o.y, 0),
        text: str(o.text),
      });
    }
  }
  const charts: WsChart[] = [];
  for (const c of (Array.isArray(r.charts) ? r.charts : []) as unknown[]) {
    const o = c as Loose;
    if (o && typeof o.id === "string" && pageIds.has(str(o.page))) {
      charts.push({
        id: o.id,
        page: str(o.page),
        x: numOr(o.x, 0),
        y: numOr(o.y, 0),
        kind: "unavailability",
      });
    }
  }
  return { v: DOC_VERSION, pages, nodes, edges, ccf, texts, charts };
}

// ── Geometry ─────────────────────────────────────────────────────────────────────────────────

export function nodeSize(n: Pick<WsNode, "kind" | "label">): { w: number; h: number } {
  switch (n.kind) {
    case "input":
    case "output":
      return { w: NODE_R * 2, h: NODE_R * 2 };
    case "vote":
      return { w: VOTE_R * 2, h: VOTE_R * 2 };
    default:
      return { w: blockWidth(n.label), h: BLOCK_H };
  }
}

export function portLeft(n: WsNode): [number, number] {
  return [n.x - nodeSize(n).w / 2, n.y];
}
export function portRight(n: WsNode): [number, number] {
  return [n.x + nodeSize(n).w / 2, n.y];
}

export interface EdgeShape {
  d: string;
  /** Junction dots: where several wires leave one element / join one element. */
  dots: [number, number][];
}

/** Orthogonal wire from the right port of the source to the left port of the target. */
export function edgeShape(
  doc: RbdDoc,
  e: WsEdge,
  outDeg: Map<string, number>,
  inDeg: Map<string, number>,
): EdgeShape | null {
  const a = doc.nodes.find((n) => n.id === e.from);
  const b = doc.nodes.find((n) => n.id === e.to);
  if (!a || !b) return null;
  const [x1, y1] = portRight(a);
  const [x2, y2] = portLeft(b);
  const dots: [number, number][] = [];
  if (Math.abs(y1 - y2) < 0.5) return { d: `M${x1} ${y1}H${x2}`, dots };
  let xv: number;
  if ((outDeg.get(a.id) ?? 0) > 1) {
    xv = x1 + GRID;
    dots.push([xv, y1]);
  } else if ((inDeg.get(b.id) ?? 0) > 1) {
    xv = x2 - GRID;
    dots.push([xv, y2]);
  } else {
    xv = Math.round((x1 + x2) / 2);
  }
  return { d: `M${x1} ${y1}H${xv}V${y2}H${x2}`, dots };
}

export function degrees(
  doc: RbdDoc,
  page: string,
): { out: Map<string, number>; inn: Map<string, number> } {
  const out = new Map<string, number>();
  const inn = new Map<string, number>();
  for (const e of doc.edges) {
    if (e.page !== page) continue;
    out.set(e.from, (out.get(e.from) ?? 0) + 1);
    inn.set(e.to, (inn.get(e.to) ?? 0) + 1);
  }
  return { out, inn };
}

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function pageBounds(doc: RbdDoc, page: string): Bounds | null {
  let b: Bounds | null = null;
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    b = b
      ? {
          x0: Math.min(b.x0, x0),
          y0: Math.min(b.y0, y0),
          x1: Math.max(b.x1, x1),
          y1: Math.max(b.y1, y1),
        }
      : { x0, y0, x1, y1 };
  };
  for (const n of doc.nodes) {
    if (n.page !== page) continue;
    const s = nodeSize(n);
    add(n.x - s.w / 2, n.y - s.h / 2, n.x + s.w / 2, n.y + s.h / 2);
  }
  for (const t of doc.texts)
    if (t.page === page) add(t.x, t.y - 13, t.x + 8 * Math.max(4, t.text.length), t.y + 8);
  for (const c of doc.charts) if (c.page === page) add(c.x, c.y, c.x + CHART_W, c.y + CHART_H);
  return b;
}

/** Box of a common-cause group: the blocks it surrounds, with room for its label. */
export function ccfBox(doc: RbdDoc, g: WsCcf): Bounds | null {
  const members = doc.nodes.filter((n) => g.members.includes(n.id));
  if (members.length === 0) return null;
  const pad = 13;
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const n of members) {
    const s = nodeSize(n);
    x0 = Math.min(x0, n.x - s.w / 2);
    y0 = Math.min(y0, n.y - s.h / 2);
    x1 = Math.max(x1, n.x + s.w / 2);
    y1 = Math.max(y1, n.y + s.h / 2);
  }
  return { x0: x0 - pad, y0: y0 - pad - 8, x1: x1 + pad, y1: y1 + pad };
}

// ── Diagram → engine specification ───────────────────────────────────────────────────────────

export interface SpecResult {
  spec: RbdSpec;
  issues: DocIssue[];
}

/**
 * The engine's tree for the diagram: every wire fork and its common join become a parallel group
 * (a vote node at the join makes it k out of n), consecutive elements a series, a subsystem the
 * tree of its page. Anything else (a bridge, a wire into the middle of a branch) is an issue.
 */
export function docToSpec(doc: RbdDoc): SpecResult {
  const issues: DocIssue[] = [];
  const nodes: RbdNode[] = [];
  const pagesById = new Map(doc.pages.map((p) => [p.id, p]));
  const usedPages = new Set<string>();
  const stack = new Set<string>();
  let seq = 0;
  const synthetic = (p: string) => `~${p}${++seq}`;

  const series = (ids: string[], label: string, id?: string): string => {
    if (ids.length === 1 && !id) return ids[0] as string;
    const sid = id ?? synthetic("s");
    nodes.push({
      id: sid,
      label,
      node_type: "series",
      children: ids,
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    });
    return sid;
  };

  const buildPage = (pageId: string): string | null => {
    if (stack.has(pageId)) {
      issues.push({ code: "subsystem_cycle", page: pageId });
      return null;
    }
    if (usedPages.has(pageId)) {
      issues.push({ code: "subsystem_reused", page: pageId });
      return null;
    }
    usedPages.add(pageId);
    stack.add(pageId);
    const pn = doc.nodes.filter((n) => n.page === pageId);
    const byId = new Map(pn.map((n) => [n.id, n]));
    const out = new Map<string, string[]>();
    const inDeg = new Map<string, number>();
    for (const n of pn) out.set(n.id, []);
    for (const e of doc.edges) {
      if (e.page !== pageId || !byId.has(e.from) || !byId.has(e.to)) continue;
      out.get(e.from)?.push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    }
    // Branches in a stable order: top to bottom.
    for (const [, list] of out) {
      list.sort(
        (a, b) =>
          (byId.get(a)?.y ?? 0) - (byId.get(b)?.y ?? 0) ||
          (byId.get(a)?.x ?? 0) - (byId.get(b)?.x ?? 0),
      );
    }
    const inputs = pn.filter((n) => n.kind === "input");
    const outputs = pn.filter((n) => n.kind === "output");
    const before = issues.length;
    if (inputs.length === 0) issues.push({ code: "no_input", page: pageId });
    if (inputs.length > 1) issues.push({ code: "multi_input", page: pageId });
    if (outputs.length === 0) issues.push({ code: "no_output", page: pageId });
    if (outputs.length > 1) issues.push({ code: "multi_output", page: pageId });
    const entry = inputs[0];
    if (issues.length > before || !entry) {
      stack.delete(pageId);
      return null;
    }
    // Topological order (and cycle check) from the entry.
    const order = new Map<string, number>();
    const state = new Map<string, 1 | 2>();
    let cyclic = false;
    const post: string[] = [];
    const dfs = (id: string) => {
      state.set(id, 1);
      for (const t of out.get(id) ?? []) {
        const s = state.get(t);
        if (s === 1) {
          cyclic = true;
          issues.push({ code: "cycle", node_id: t, page: pageId });
        } else if (!s) dfs(t);
      }
      state.set(id, 2);
      post.push(id);
    };
    dfs(entry.id);
    if (cyclic) {
      stack.delete(pageId);
      return null;
    }
    // A block or subsystem the input does not lead to would be left out of the result silently.
    for (const n of pn) {
      if ((n.kind === "block" || n.kind === "subsystem") && !state.has(n.id)) {
        issues.push({ code: "dangling", node_id: n.id, page: pageId });
      }
    }
    post.reverse().forEach((id, i) => order.set(id, i));
    const reachMemo = new Map<string, Set<string>>();
    const reach = (id: string): Set<string> => {
      const hit = reachMemo.get(id);
      if (hit) return hit;
      const s = new Set<string>([id]);
      for (const t of out.get(id) ?? []) for (const x of reach(t)) s.add(x);
      reachMemo.set(id, s);
      return s;
    };
    const findJoin = (starts: string[]): string | null => {
      const sets = starts.map(reach);
      let best: string | null = null;
      for (const id of sets[0] ?? []) {
        if (!sets.every((s) => s.has(id))) continue;
        if (best === null || (order.get(id) ?? 0) < (order.get(best) ?? 0)) best = id;
      }
      return best;
    };

    /** Vote nodes already counted as the join of a fork. */
    const joined = new Set<string>();
    const walk = (from: string, stop: string | null): string[] | null => {
      const items: string[] = [];
      let cur: string | null = from;
      let guard = 0;
      while (cur !== null && cur !== stop) {
        if (++guard > 5000) return null;
        const n = byId.get(cur);
        if (!n) return null;
        if (n.kind === "block") {
          nodes.push({
            id: n.id,
            label: n.label,
            node_type: "block",
            children: [],
            k: null,
            source: n.source,
            group: n.group,
            mttr_hours: n.mttr_hours,
          });
          items.push(n.id);
        } else if (n.kind === "subsystem") {
          const target = n.sub_page ? pagesById.get(n.sub_page) : undefined;
          if (!target) {
            issues.push({ code: "subsystem_missing", node_id: n.id, page: pageId });
            return null;
          }
          const root = buildPage(target.id);
          if (!root) return null;
          nodes.push({
            id: n.id,
            label: n.label,
            node_type: "series",
            children: [root],
            k: null,
            source: null,
            group: null,
            mttr_hours: null,
          });
          items.push(n.id);
        } else if (n.kind === "output") {
          break;
        }
        const outs = out.get(cur) ?? [];
        if (outs.length === 0) {
          issues.push({ code: "dangling", node_id: cur, page: pageId });
          return null;
        }
        const only = outs[0] as string;
        if (outs.length === 1) {
          if (only !== stop && (inDeg.get(only) ?? 0) > 1) {
            // Reached by another path as well, without a fork that joins the paths here.
            issues.push({ code: "not_series_parallel", node_id: only, page: pageId });
            return null;
          }
          if (n.kind === "vote" && !joined.has(n.id) && (n.k ?? 1) !== 1) {
            // A vote that joins no fork: nothing to count.
            issues.push({ code: "vote_mismatch", node_id: n.id, page: pageId });
            return null;
          }
          cur = only;
          continue;
        }
        const join = findJoin(outs);
        if (!join) {
          issues.push({ code: "not_series_parallel", node_id: cur, page: pageId });
          return null;
        }
        const branches: string[] = [];
        for (const o of outs) {
          const b = walk(o, join);
          if (!b) return null;
          if (b.length === 0) {
            issues.push({ code: "empty_branch", node_id: cur, page: pageId });
            return null;
          }
          branches.push(series(b, ""));
        }
        const j = byId.get(join);
        let k = 1;
        let label = "";
        if (j?.kind === "vote") {
          if ((inDeg.get(join) ?? 0) !== branches.length) {
            issues.push({ code: "vote_mismatch", node_id: join, page: pageId });
            return null;
          }
          k = j.k ?? 1;
          label = j.label;
          if (k < 1 || k > branches.length) {
            issues.push({ code: "vote_k", node_id: join, page: pageId });
            return null;
          }
        }
        joined.add(join);
        const pid = synthetic("p");
        nodes.push({
          id: pid,
          label,
          node_type: "parallel",
          children: branches,
          k,
          source: null,
          group: null,
          mttr_hours: null,
        });
        items.push(pid);
        cur = join;
      }
      return items;
    };
    const items = walk(entry.id, null);
    stack.delete(pageId);
    if (!items) return null;
    if (items.length === 0) {
      issues.push({ code: "empty_diagram", page: pageId });
      return null;
    }
    const isMain = pageId === doc.pages[0]?.id;
    const pageName = pagesById.get(pageId)?.name ?? "";
    if (items.length === 1) return items[0] as string;
    return series(items, pageName, isMain ? "root" : `root_${pageId}`);
  };

  const first = doc.pages[0];
  const root = first ? buildPage(first.id) : null;
  return { spec: { root_id: root ?? "root", nodes }, issues };
}

// ── Engine specification → diagram (layout of a model made before the workspace) ─────────────

interface Extent {
  w: number;
  up: number;
  down: number;
}

const COL_GAP = 34;
const ROW_GAP = 34;

/** Lays an engine tree out as a diagram: series left to right, parallel groups stacked. */
export function docFromSpec(
  spec: RbdSpec,
  labels: { page: string; input: string; output: string },
): RbdDoc {
  const doc = emptyDoc(labels.page, labels.input, labels.output);
  const pageId = "p1";
  const input = doc.nodes[0] as WsNode;
  const output = doc.nodes[1] as WsNode;
  const by = new Map(spec.nodes.map((n) => [n.id, n]));
  const ids: string[] = allIds(doc);
  const measured = new Map<string, Extent>();

  const measure = (id: string, seen: Set<string>): Extent => {
    const hit = measured.get(id);
    if (hit) return hit;
    const n = by.get(id);
    let e: Extent;
    if (!n || seen.has(id)) {
      e = { w: 0, up: 0, down: 0 };
    } else if (n.node_type === "block") {
      e = { w: blockWidth(n.label), up: BLOCK_H / 2, down: BLOCK_H / 2 };
    } else {
      const next = new Set(seen).add(id);
      const kids = n.children.map((c) => measure(c, next));
      if (n.node_type === "series" || kids.length <= 1) {
        const live = kids.filter((k) => k.w > 0);
        e = {
          w: live.reduce((s, k) => s + k.w, 0) + COL_GAP * Math.max(0, live.length - 1),
          up: Math.max(0, ...live.map((k) => k.up)),
          down: Math.max(0, ...live.map((k) => k.down)),
        };
      } else {
        const total = kids.reduce((s, k) => s + k.up + k.down, 0) + ROW_GAP * (kids.length - 1);
        e = {
          w: Math.max(...kids.map((k) => k.w)) + COL_GAP / 2 + VOTE_R * 2,
          up: total / 2,
          down: total / 2,
        };
      }
    }
    measured.set(id, e);
    return e;
  };

  interface Placed {
    entries: string[];
    exits: string[];
  }

  const connect = (a: string[], b: string[]) => {
    for (const from of a) {
      for (const to of b) {
        const id = newId("e", ids);
        ids.push(id);
        doc.edges.push({ id, page: pageId, from, to });
      }
    }
  };

  const place = (id: string, left: number, cy: number, seen: Set<string>): Placed | null => {
    const n = by.get(id);
    if (!n || seen.has(id)) return null;
    const ext = measure(id, seen);
    if (n.node_type === "block") {
      const node = blankNode(n.id, pageId, "block", left + blockWidth(n.label) / 2, cy, n.label);
      node.source = n.source;
      node.mttr_hours = n.mttr_hours;
      node.group = n.group;
      doc.nodes.push(node);
      ids.push(n.id);
      return { entries: [n.id], exits: [n.id] };
    }
    const next = new Set(seen).add(id);
    const kids = n.children;
    if (n.node_type === "series" || kids.length <= 1) {
      let x = left;
      let prev: Placed | null = null;
      let first: Placed | null = null;
      for (const c of kids) {
        const ce = measure(c, next);
        if (ce.w === 0) continue;
        const p = place(c, x, cy, next);
        if (!p) continue;
        x += ce.w + COL_GAP;
        if (prev) connect(prev.exits, p.entries);
        first = first ?? p;
        prev = p;
      }
      return first && prev ? { entries: first.entries, exits: prev.exits } : null;
    }
    // Parallel: branches stacked, a vote node at the join.
    const exts = kids.map((c) => measure(c, next));
    const wmax = Math.max(...exts.map((e) => e.w));
    let top = cy - ext.up;
    const entries: string[] = [];
    const branchExits: string[] = [];
    kids.forEach((c, i) => {
      const ce = exts[i] as Extent;
      const bcy = top + ce.up;
      const p = place(c, left + (wmax - ce.w) / 2, bcy, next);
      top += ce.up + ce.down + ROW_GAP;
      if (!p) return;
      entries.push(...p.entries);
      branchExits.push(...p.exits);
    });
    const voteId = newId("n", ids);
    ids.push(voteId);
    const vote = blankNode(voteId, pageId, "vote", left + wmax + COL_GAP / 2 + VOTE_R, cy, "");
    vote.k = n.k ?? 1;
    doc.nodes.push(vote);
    connect(branchExits, [voteId]);
    return { entries, exits: [voteId] };
  };

  const rootExt = measure(spec.root_id, new Set());
  const left = input.x + NODE_R + COL_GAP;
  const cy = Math.max(105, rootExt.up + 42);
  const placed = place(spec.root_id, left, cy, new Set());
  input.y = cy;
  output.y = cy;
  output.x = left + rootExt.w + COL_GAP + NODE_R;
  if (placed) {
    connect([input.id], placed.entries);
    connect(placed.exits, [output.id]);
  } else {
    connect([input.id], [output.id]);
  }
  for (const n of doc.nodes) {
    n.x = snap(n.x);
    n.y = snap(n.y);
  }
  return doc;
}

// ── Edits (pure: each returns the next diagram) ──────────────────────────────────────────────

export function nodeById(doc: RbdDoc, id: string): WsNode | undefined {
  return doc.nodes.find((n) => n.id === id);
}

export function addNode(
  doc: RbdDoc,
  page: string,
  kind: WsKind,
  x: number,
  y: number,
  label: string,
): { doc: RbdDoc; id: string } {
  const id = newId("n", allIds(doc));
  const node = blankNode(id, page, kind, snap(x), snap(y), label);
  if (kind === "vote") node.k = 1;
  return { doc: { ...doc, nodes: [...doc.nodes, node] }, id };
}

export function updateNode(doc: RbdDoc, id: string, patch: Partial<WsNode>): RbdDoc {
  return { ...doc, nodes: doc.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) };
}

export function moveItems(doc: RbdDoc, ids: readonly string[], dx: number, dy: number): RbdDoc {
  const set = new Set(ids);
  return {
    ...doc,
    nodes: doc.nodes.map((n) =>
      set.has(n.id) ? { ...n, x: snap(n.x + dx), y: snap(n.y + dy) } : n,
    ),
    texts: doc.texts.map((t) =>
      set.has(t.id) ? { ...t, x: snap(t.x + dx), y: snap(t.y + dy) } : t,
    ),
    charts: doc.charts.map((c) =>
      set.has(c.id) ? { ...c, x: snap(c.x + dx), y: snap(c.y + dy) } : c,
    ),
  };
}

/** A wire between two elements of one page; refused when it makes no sense or already exists. */
export function addEdge(doc: RbdDoc, from: string, to: string): { doc: RbdDoc; id: string } | null {
  const a = nodeById(doc, from);
  const b = nodeById(doc, to);
  if (!a || !b || a.id === b.id || a.page !== b.page) return null;
  if (a.kind === "output" || b.kind === "input") return null;
  if (doc.edges.some((e) => e.from === from && e.to === to)) return null;
  const id = newId("e", allIds(doc));
  return { doc: { ...doc, edges: [...doc.edges, { id, page: a.page, from, to }] }, id };
}

export function addText(
  doc: RbdDoc,
  page: string,
  x: number,
  y: number,
  text: string,
): { doc: RbdDoc; id: string } {
  const id = newId("t", allIds(doc));
  return { doc: { ...doc, texts: [...doc.texts, { id, page, x: snap(x), y: snap(y), text }] }, id };
}

export function addChart(
  doc: RbdDoc,
  page: string,
  x: number,
  y: number,
): { doc: RbdDoc; id: string } {
  const id = newId("c", allIds(doc));
  return {
    doc: {
      ...doc,
      charts: [...doc.charts, { id, page, x: snap(x), y: snap(y), kind: "unavailability" }],
    },
    id,
  };
}

/** Common-cause group around the given blocks (at least two of one page). */
export function addCcf(
  doc: RbdDoc,
  members: readonly string[],
  name: string,
): { doc: RbdDoc; id: string } | null {
  const blocks = doc.nodes.filter((n) => members.includes(n.id) && n.kind === "block");
  if (blocks.length < 2) return null;
  const page = (blocks[0] as WsNode).page;
  if (blocks.some((b) => b.page !== page)) return null;
  const id = newId("g", allIds(doc));
  return {
    doc: {
      ...doc,
      ccf: [...doc.ccf, { id, page, name, members: blocks.map((b) => b.id), beta: null }],
    },
    id,
  };
}

export function updateCcf(doc: RbdDoc, id: string, patch: Partial<WsCcf>): RbdDoc {
  return { ...doc, ccf: doc.ccf.map((g) => (g.id === id ? { ...g, ...patch } : g)) };
}

export function updateText(doc: RbdDoc, id: string, text: string): RbdDoc {
  return { ...doc, texts: doc.texts.map((t) => (t.id === id ? { ...t, text } : t)) };
}

/** Removes elements by id; wires of a removed node go with it, and so do emptied groups. */
export function removeItems(doc: RbdDoc, ids: readonly string[]): RbdDoc {
  const gone = new Set(ids);
  const keepNodes = doc.nodes.filter((n) => !gone.has(n.id));
  const keepIds = new Set(keepNodes.map((n) => n.id));
  const ccf = doc.ccf
    .filter((g) => !gone.has(g.id))
    .map((g) => ({ ...g, members: g.members.filter((m) => keepIds.has(m)) }))
    .filter((g) => g.members.length >= 2);
  return {
    ...doc,
    nodes: keepNodes,
    edges: doc.edges.filter((e) => !gone.has(e.id) && keepIds.has(e.from) && keepIds.has(e.to)),
    ccf,
    texts: doc.texts.filter((t) => !gone.has(t.id)),
    charts: doc.charts.filter((c) => !gone.has(c.id)),
  };
}

export function addPage(
  doc: RbdDoc,
  name: string,
  inLabel: string,
  outLabel: string,
): { doc: RbdDoc; id: string } {
  const ids = allIds(doc);
  const id = newId("p", ids);
  const nodes = pageNodes(id, [...ids, id], inLabel, outLabel);
  return {
    doc: { ...doc, pages: [...doc.pages, { id, name }], nodes: [...doc.nodes, ...nodes] },
    id,
  };
}

export function renamePage(doc: RbdDoc, id: string, name: string): RbdDoc {
  return { ...doc, pages: doc.pages.map((p) => (p.id === id ? { ...p, name } : p)) };
}

/** Removes a page (never the first) with everything on it; subsystems that stood for it go blank. */
export function removePage(doc: RbdDoc, id: string): RbdDoc {
  if (doc.pages[0]?.id === id) return doc;
  const nodes = doc.nodes
    .filter((n) => n.page !== id)
    .map((n) => (n.sub_page === id ? { ...n, sub_page: null } : n));
  const keep = new Set(nodes.map((n) => n.id));
  return {
    ...doc,
    pages: doc.pages.filter((p) => p.id !== id),
    nodes,
    edges: doc.edges.filter((e) => e.page !== id && keep.has(e.from) && keep.has(e.to)),
    ccf: doc.ccf.filter((g) => g.page !== id),
    texts: doc.texts.filter((t) => t.page !== id),
    charts: doc.charts.filter((c) => c.page !== id),
  };
}

/** Free spot for an element added from a list (right of the page's content, on the entry line). */
export function freeSpot(doc: RbdDoc, page: string): { x: number; y: number } {
  const b = pageBounds(doc, page);
  return b
    ? { x: snap(b.x0 + BLOCK_W / 2), y: snap(b.y1 + BLOCK_H) }
    : { x: snap(210), y: snap(105) };
}

/** Number of incoming wires of a vote node: the `n` of its k out of n. */
export function voteSize(doc: RbdDoc, id: string): number {
  return doc.edges.filter((e) => e.to === id).length;
}

/** Blocks of the diagram, every page, in reading order (page, then left to right). */
export function blocksOf(doc: RbdDoc): WsNode[] {
  const order = new Map(doc.pages.map((p, i) => [p.id, i]));
  return doc.nodes
    .filter((n) => n.kind === "block")
    .sort((a, b) => (order.get(a.page) ?? 0) - (order.get(b.page) ?? 0) || a.x - b.x || a.y - b.y);
}
