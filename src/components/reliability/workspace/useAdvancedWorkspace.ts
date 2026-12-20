/**
 * State of the Advanced tools workspace of one study: the Monte Carlo parameters, the event tree
 * the analyst is typing (with undo and redo), where the nodes, result blocks and notes sit on the
 * canvas, the selection and the calculation by the engine. Nothing is saved: it lives in memory
 * while the study screen is open, so a switch of tab keeps it. A result is computed on request
 * and marked as out of date when the inputs change after it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { inputsKey } from "@/components/reliability/study/availability-defaults";
import { listAssetCostHistory } from "@/services/finance-cost-service";
import {
  type EquipmentLife,
  type EventTreeResult,
  type RbdSpec,
  type SimulationResult,
  evaluateReliabilityEventTree,
  simulateReliabilityStudySystem,
} from "@/services/reliability-model-service";

import {
  type AdvancedLayout,
  type AdvancedTool,
  type EventTreeDraft,
  type SimParams,
  defaultSimParams,
  emptyAdvancedLayout,
  emptyEventTree,
  eventTreeInput,
  eventTreeIssue,
  eventTreeNodeIds,
  eventTreePositions,
  addBarrier,
  expandSelection,
  fillPositions,
  IE_ID,
  leafMask,
  rbdNodeIds,
  rbdPositions,
  removeLayoutWidgets,
  removeTreeItems,
  selectionKey,
  simulationInput,
  withResultBlocks,
} from "./advanced-doc";
import type { CalcStatus } from "./useRbdWorkspace";

const HISTORY = 100;

/** Where a repair cost taken from Finance came from (shown next to the field, never hidden). */
export interface RepairCostSource {
  code: string;
  count: number;
  currency: string | null;
  lastClosedAt: string | null;
}

export type CostNote = { kind: "none"; code: string } | { kind: "error" } | null;

interface Run<R> {
  key: string;
  result: R;
}

interface TreeHist {
  draft: EventTreeDraft;
  past: EventTreeDraft[];
  future: EventTreeDraft[];
}

export interface AdvancedWorkspace {
  tool: AdvancedTool;
  setTool: (t: AdvancedTool) => void;
  /** Selected elements: a barrier, a sequence, the initiating event, a block of the diagram, a result block or a note. */
  selection: string[];
  select: (keys: string[]) => void;
  /** The same selection as the canvas draws it (a barrier lights all its branches). */
  canvasSelection: string[];
  /** A pick on the canvas, in the canvas's own ids. */
  selectCanvas: (ids: string[]) => void;
  selectAll: () => void;
  /** The element a node of the canvas stands for (a barrier is one in all its branches). */
  keyOf: (canvasId: string) => string;
  /** Deletes elements (default: the selection) that can be deleted: barriers, result blocks, notes. */
  removeItems: (keys?: string[]) => void;
  /** Appends a barrier to the tree and selects it; false when the tree is full. */
  addBarrierItem: (label: string) => boolean;

  // The study diagram the simulation runs on (read-only here).
  rbd: RbdSpec | null;
  mission: number | null;
  equipment: EquipmentLife[];

  // Simulation parameters.
  params: SimParams;
  setParams: (patch: Partial<SimParams>) => void;
  costSource: RepairCostSource | null;
  costNote: CostNote;
  costBusy: boolean;
  fillMeanCorrectiveCost: (eq: EquipmentLife) => Promise<void>;

  // Event tree.
  tree: EventTreeDraft;
  /** Changes the tree (one undo step); the change starts from the tree with its nodes placed. */
  editTree: (change: (d: EventTreeDraft, layout: AdvancedLayout) => EventTreeDraft) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;

  /** Layout of the tool on screen, every node placed. */
  layout: AdvancedLayout;
  /** Changes the layout of the tool on screen (moves, result blocks, notes). */
  editLayout: (change: (l: AdvancedLayout) => AdvancedLayout) => void;
  relayout: () => void;

  simResult: SimulationResult | null;
  treeResult: EventTreeResult | null;
  /** Calculation of the tool on screen. */
  calcStatus: CalcStatus;
  evalError: unknown;
  /** The inputs changed since the result on screen. */
  stale: boolean;
  /** The tool on screen has what it needs to calculate. */
  canCalculate: boolean;
  /** Missing input of the tree, when it is the tool on screen. */
  treeIssue: ReturnType<typeof eventTreeIssue>;
  /** Calculates the tool on screen; true when it went well. */
  calculate: () => Promise<boolean>;
}

export function useAdvancedWorkspace(input: {
  studyId: number;
  editable: boolean;
  /** The live diagram of the study as the engine reads it, `null` while it has issues or no block. */
  rbd: RbdSpec | null;
  mission: number | null;
  equipment: EquipmentLife[];
}): AdvancedWorkspace {
  const { studyId, editable, rbd, mission, equipment } = input;
  const [tool, setToolState] = useState<AdvancedTool>("simulation");
  const [selection, setSelection] = useState<string[]>([]);
  const [params, setParamsState] = useState<SimParams>(defaultSimParams);
  const [simLayout, setSimLayout] = useState<AdvancedLayout>(emptyAdvancedLayout);
  const [costSource, setCostSource] = useState<RepairCostSource | null>(null);
  const [costNote, setCostNote] = useState<CostNote>(null);
  const [costBusy, setCostBusy] = useState(false);
  const [hist, setHist] = useState<TreeHist>(() => ({
    draft: emptyEventTree(),
    past: [],
    future: [],
  }));
  const { draft: tree, past, future } = hist;
  const [simRun, setSimRun] = useState<Run<SimulationResult> | null>(null);
  const [treeRun, setTreeRun] = useState<Run<EventTreeResult> | null>(null);
  const [status, setStatus] = useState<Record<AdvancedTool, CalcStatus>>({
    simulation: "idle",
    event_tree: "idle",
  });
  const [errors, setErrors] = useState<Record<AdvancedTool, unknown>>({
    simulation: null,
    event_tree: null,
  });
  const running = useRef<Record<AdvancedTool, boolean>>({ simulation: false, event_tree: false });

  // A study of its own: nothing of the previous one stays.
  const studyRef = useRef(studyId);
  useEffect(() => {
    if (studyRef.current === studyId) return;
    studyRef.current = studyId;
    setToolState("simulation");
    setSelection([]);
    setParamsState(defaultSimParams());
    setSimLayout(emptyAdvancedLayout());
    setCostSource(null);
    setCostNote(null);
    setHist({ draft: emptyEventTree(), past: [], future: [] });
    setSimRun(null);
    setTreeRun(null);
    setStatus({ simulation: "idle", event_tree: "idle" });
    setErrors({ simulation: null, event_tree: null });
  }, [studyId]);

  // ── Inputs of the engine ──────────────────────────────────────────────────────────────────
  const simIn = useMemo(
    () => simulationInput(studyId, rbd, mission, params),
    [studyId, rbd, mission, params],
  );
  const simKey = inputsKey(simIn);
  const treeIn = useMemo(() => eventTreeInput(tree), [tree]);
  const treeKey = inputsKey(treeIn);
  const treeIssue = useMemo(() => eventTreeIssue(tree), [tree]);

  // ── Layouts, every node placed ────────────────────────────────────────────────────────────
  const simIds = useMemo(() => rbdNodeIds(rbd), [rbd]);
  const simAuto = useMemo(() => rbdPositions(rbd), [rbd]);
  const filledSim = useMemo(
    () => fillPositions(simLayout, simIds, simAuto),
    [simLayout, simIds, simAuto],
  );
  const n = tree.barriers.length;
  const treeIds = useMemo(() => eventTreeNodeIds(n), [n]);
  const treeAuto = useMemo(() => eventTreePositions(n), [n]);
  const filledTree = useMemo(
    () => fillPositions(tree.layout, treeIds, treeAuto),
    [tree.layout, treeIds, treeAuto],
  );
  const layout = tool === "simulation" ? filledSim : filledTree;

  // ── Editing ───────────────────────────────────────────────────────────────────────────────
  const histRef = useRef(hist);
  histRef.current = hist;
  const filledTreeRef = useRef(filledTree);
  filledTreeRef.current = filledTree;
  const filledSimRef = useRef(filledSim);
  filledSimRef.current = filledSim;
  const commit = useCallback((next: TreeHist) => {
    if (next === histRef.current) return;
    histRef.current = next;
    setHist(next);
  }, []);
  const editTree = useCallback(
    (change: (d: EventTreeDraft, layout: AdvancedLayout) => EventTreeDraft) => {
      const h = histRef.current;
      // A change starts from the tree with every node placed, so a move keeps them all.
      const base = { ...h.draft, layout: filledTreeRef.current };
      const next = change(base, filledTreeRef.current);
      if (next === base) return;
      commit({ draft: next, past: [...h.past.slice(-(HISTORY - 1)), h.draft], future: [] });
    },
    [commit],
  );
  const toolRef = useRef(tool);
  toolRef.current = tool;
  // The history is the event tree's: the simulation has nothing to undo.
  const undo = useCallback(() => {
    if (toolRef.current !== "event_tree") return;
    const h = histRef.current;
    const prev = h.past[h.past.length - 1];
    if (prev) commit({ draft: prev, past: h.past.slice(0, -1), future: [h.draft, ...h.future] });
  }, [commit]);
  const redo = useCallback(() => {
    if (toolRef.current !== "event_tree") return;
    const h = histRef.current;
    const next = h.future[0];
    if (next) commit({ draft: next, past: [...h.past, h.draft], future: h.future.slice(1) });
  }, [commit]);

  const editLayout = useCallback(
    (change: (l: AdvancedLayout) => AdvancedLayout) => {
      if (tool === "simulation") {
        const base = filledSimRef.current;
        const next = change(base);
        if (next !== base) setSimLayout(next);
      } else {
        editTree((d, l) => {
          const next = change(l);
          return next === l ? d : { ...d, layout: next };
        });
      }
    },
    [tool, editTree],
  );

  const relayout = useCallback(() => {
    if (tool === "simulation") setSimLayout((l) => ({ ...l, positions: simAuto }));
    else editTree((d) => ({ ...d, layout: { ...d.layout, positions: treeAuto } }));
  }, [tool, simAuto, treeAuto, editTree]);

  const setParams = useCallback((patch: Partial<SimParams>) => {
    setParamsState((p) => ({ ...p, ...patch }));
    // A typed repair cost no longer comes from Finance.
    if ("repairCost" in patch) {
      setCostSource(null);
      setCostNote(null);
    }
  }, []);

  /**
   * Fills the (editable) repair cost with the mean cost of the equipment's closed corrective work
   * orders, from the Finance asset-cost history. Only on click: the field is never filled
   * silently, and nothing is filled when the equipment has no such work order.
   */
  const fillMeanCorrectiveCost = useCallback(async (eq: EquipmentLife) => {
    setCostBusy(true);
    setCostNote(null);
    try {
      const history = await listAssetCostHistory({
        search: eq.asset_code,
        only_with_cost: false,
        limit: 50,
      });
      const row = history.rows.find((r) => r.equipment_id === eq.equipment_id);
      if (!row || row.avg_corrective_cost == null) {
        setCostNote({ kind: "none", code: eq.asset_code });
        return;
      }
      setParamsState((p) => ({ ...p, repairCost: row.avg_corrective_cost }));
      setCostSource({
        code: eq.asset_code,
        count: row.corrective_work_orders,
        currency: history.currency_code,
        lastClosedAt: row.last_closed_at,
      });
    } catch {
      setCostNote({ kind: "error" });
    } finally {
      setCostBusy(false);
    }
  }, []);

  // ── Selection ─────────────────────────────────────────────────────────────────────────────
  const setTool = useCallback((t: AdvancedTool) => {
    setToolState(t);
    setSelection([]);
  }, []);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const selectCanvas = useCallback(
    (ids: string[]) => {
      if (tool === "simulation") {
        setSelection(ids);
        return;
      }
      const keys = ids.map((id) => selectionKey(treeRef.current, id));
      setSelection(Array.from(new Set(keys)));
    },
    [tool],
  );
  const keyOf = useCallback(
    (id: string) => (tool === "simulation" ? id : selectionKey(treeRef.current, id)),
    [tool],
  );
  const canvasSelection = useMemo(
    () => (tool === "simulation" ? selection : expandSelection(tree, selection)),
    [tool, selection, tree],
  );

  /** Every element that can be selected on the tool on screen. */
  const known = useMemo(() => {
    const lay = tool === "simulation" ? simLayout : tree.layout;
    return [
      ...(tool === "simulation"
        ? simIds
        : [
            ...tree.barriers.map((b) => b.key),
            ...treeIds.filter((id) => id === IE_ID || leafMask(id, n) != null),
          ]),
      ...lay.widgets.map((w) => w.id),
      ...lay.texts.map((x) => x.id),
    ];
  }, [tool, simIds, simLayout, tree.layout, tree.barriers, treeIds, n]);

  // A selection that no longer exists is dropped.
  useEffect(() => {
    setSelection((s) => {
      const ids = new Set(known);
      const kept = s.filter((id) => ids.has(id));
      return kept.length === s.length ? s : kept;
    });
  }, [known]);

  const selectAll = useCallback(() => setSelection(known), [known]);

  const removeItems = useCallback(
    (keys?: string[]) => {
      const ids = keys ?? selection;
      if (tool === "simulation") editLayout((l) => removeLayoutWidgets(l, ids));
      else editTree((d) => removeTreeItems(d, ids));
      setSelection([]);
    },
    [tool, selection, editLayout, editTree],
  );

  const addBarrierItem = useCallback(
    (label: string): boolean => {
      let key = null as string | null;
      editTree((d) => {
        const r = addBarrier(d, label);
        if (!r) return d;
        key = r.key;
        return r.draft;
      });
      if (key) setSelection([key]);
      return key !== null;
    },
    [editTree],
  );

  // ── Calculation ───────────────────────────────────────────────────────────────────────────
  const setStatusOf = (t: AdvancedTool, s: CalcStatus) => setStatus((x) => ({ ...x, [t]: s }));
  const setErrorOf = (t: AdvancedTool, e: unknown) => setErrors((x) => ({ ...x, [t]: e }));

  const calculate = useCallback(async (): Promise<boolean> => {
    // The result blocks go on the canvas the first time, as the result view. This is not an edit
    // of the model: it takes no undo step and leaves the redo steps alone.
    if (editable && (tool === "simulation" ? simIn : treeIn)) {
      if (tool === "simulation") {
        const base = filledSimRef.current;
        const next = withResultBlocks(base);
        if (next !== base) setSimLayout(next);
      } else {
        const h = histRef.current;
        const next = withResultBlocks(filledTreeRef.current);
        if (next !== filledTreeRef.current) commit({ ...h, draft: { ...h.draft, layout: next } });
      }
    }
    if (tool === "simulation") {
      if (!simIn || running.current.simulation) return false;
      running.current.simulation = true;
      setStatusOf("simulation", "running");
      setErrorOf("simulation", null);
      try {
        const result = await simulateReliabilityStudySystem(simIn);
        setSimRun({ key: simKey, result });
        setStatusOf("simulation", "done");
        return true;
      } catch (e) {
        setSimRun(null);
        setErrorOf("simulation", e);
        setStatusOf("simulation", "error");
        return false;
      } finally {
        running.current.simulation = false;
      }
    }
    if (!treeIn || running.current.event_tree) return false;
    running.current.event_tree = true;
    setStatusOf("event_tree", "running");
    setErrorOf("event_tree", null);
    try {
      const result = await evaluateReliabilityEventTree(treeIn);
      setTreeRun({ key: treeKey, result });
      setStatusOf("event_tree", "done");
      return true;
    } catch (e) {
      setTreeRun(null);
      setErrorOf("event_tree", e);
      setStatusOf("event_tree", "error");
      return false;
    } finally {
      running.current.event_tree = false;
    }
  }, [editable, commit, tool, simIn, simKey, treeIn, treeKey]);

  const stale =
    // A tree result is read against the barriers as they are (sequence = position of the failed
    // barriers), so one that no longer fits the tree is not shown at all; the simulation's blocks
    // keep their own ids and stay on screen, marked out of date.
    tool === "simulation" && simRun != null && simRun.key !== simKey;

  return {
    tool,
    setTool,
    selection,
    select: setSelection,
    canvasSelection,
    selectCanvas,
    selectAll,
    keyOf,
    removeItems,
    addBarrierItem,
    rbd,
    mission,
    equipment,
    params,
    setParams,
    costSource,
    costNote,
    costBusy,
    fillMeanCorrectiveCost,
    tree,
    editTree,
    undo,
    redo,
    canUndo: tool === "event_tree" && past.length > 0,
    canRedo: tool === "event_tree" && future.length > 0,
    layout,
    editLayout,
    relayout,
    simResult: simRun?.result ?? null,
    treeResult: treeRun && treeRun.key === treeKey ? treeRun.result : null,
    calcStatus: status[tool],
    evalError: errors[tool],
    stale,
    canCalculate: tool === "simulation" ? simIn != null : treeIn != null,
    treeIssue,
    calculate,
  };
}
