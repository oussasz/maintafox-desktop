/**
 * State of the fault-tree workspace of one study: the tree and its layout with undo and redo, the
 * selection, the evaluation by the engine (kept up to date as the tree is edited) and the save.
 * The mission belongs to the study and is held by the RBD workspace, which this one reads. A tree
 * the engine finds incomplete is not saved (it is refused), so the state says so.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { serializeSource } from "@/components/reliability/study/SourceFields";
import {
  type FtResult,
  type FtSpec,
  type SystemModel,
  evaluateReliabilityStudyFaultTree,
  getReliabilityStudySystemModel,
  saveReliabilityStudySystemModel,
} from "@/services/reliability-model-service";

import {
  type FtDoc,
  emptyLayout,
  ftBounds,
  newFtId,
  normalize,
  parseFtLayout,
  relayout,
} from "./ft-doc";
import { enqueueSave } from "./save-queue";
import type { CalcStatus, SaveState } from "./useRbdWorkspace";

const HISTORY = 100;
const SAVE_DELAY_MS = 1500;
const EVAL_DELAY_MS = 300;

const NO_TREE: FtSpec = { top_id: "", nodes: [] };

export function cleanFt(spec: FtSpec): FtSpec {
  return { ...spec, nodes: spec.nodes.map((n) => ({ ...n, source: serializeSource(n.source) })) };
}

export interface FtWorkspace {
  loading: boolean;
  error: unknown;
  model: SystemModel | null;
  doc: FtDoc;
  /** The study has a tree (else the canvas offers to create one). */
  hasTree: boolean;
  createTree: (topLabel: string) => void;
  selection: string[];
  select: (ids: string[]) => void;
  edit: (change: (d: FtDoc) => FtDoc) => void;
  /** Lays the whole tree out again. */
  relayout: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  saveState: SaveState;
  saveError: unknown;
  save: () => Promise<void>;
  calcStatus: CalcStatus;
  /** Last result of the engine; `stale` when the tree changed since. */
  result: FtResult | null;
  evalError: unknown;
  stale: boolean;
  /** The result belongs to the tree on screen and the engine finds it complete. */
  complete: boolean;
  calculate: () => Promise<void>;
  bounds: ReturnType<typeof ftBounds>;
}

export function useFtWorkspace(
  studyId: number,
  editable: boolean,
  mission: number | null,
  enabled: boolean,
): FtWorkspace {
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [model, setModel] = useState<SystemModel | null>(null);
  const [hist, setHist] = useState<{ doc: FtDoc; past: FtDoc[]; future: FtDoc[] }>(() => ({
    doc: { spec: NO_TREE, layout: emptyLayout() },
    past: [],
    future: [],
  }));
  const { doc, past, future } = hist;
  const [selection, setSelection] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<unknown>(null);
  const [evaluated, setEvaluated] = useState<{ spec: FtSpec; result: FtResult } | null>(null);
  const [evalError, setEvalError] = useState<unknown>(null);
  const [calcStatus, setCalcStatus] = useState<CalcStatus>("idle");
  /** Counts the changes: a save that finished after another change is not the latest. */
  const revRef = useRef(0);
  const missionOk = mission != null && Number.isFinite(mission) && mission > 0;
  const hasTree = doc.spec.nodes.length > 0;

  // Loading, when the tab is first opened: the stored tree and layout, else the tree laid out.
  useEffect(() => {
    if (!enabled || loaded === studyId) return;
    let live = true;
    revRef.current += 1;
    setLoading(true);
    setError(null);
    getReliabilityStudySystemModel(studyId)
      .then((m) => {
        if (!live) return;
        const spec = m.fta?.spec ?? NO_TREE;
        const layout = parseFtLayout(m.fta?.workspace) ?? emptyLayout();
        setModel(m);
        setHist({ doc: normalize({ spec, layout }), past: [], future: [] });
        setSelection([]);
        setEvaluated(null);
        setEvalError(null);
        setSaveState("saved");
        setLoaded(studyId);
      })
      .catch((e: unknown) => {
        if (live) setError(e);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [studyId, enabled, loaded]);

  const touch = useCallback(() => {
    revRef.current += 1;
    setSaveState("dirty");
  }, []);

  // The stored probabilities and result depend on the mission: a new mission saves the tree again.
  const lastMission = useRef<number | null>(null);
  useEffect(() => {
    const was = lastMission.current;
    lastMission.current = mission;
    if (loaded !== studyId || was == null || was === mission || !editable || !hasTree) return;
    touch();
  }, [mission, loaded, studyId, editable, hasTree, touch]);

  const edit = useCallback(
    (change: (d: FtDoc) => FtDoc) => {
      setHist((h) => {
        const next = normalize(change(h.doc));
        if (next === h.doc) return h;
        return { doc: next, past: [...h.past.slice(-(HISTORY - 1)), h.doc], future: [] };
      });
      touch();
    },
    [touch],
  );
  const undo = useCallback(() => {
    setHist((h) => {
      const prev = h.past[h.past.length - 1];
      return prev ? { doc: prev, past: h.past.slice(0, -1), future: [h.doc, ...h.future] } : h;
    });
    touch();
  }, [touch]);
  const redo = useCallback(() => {
    setHist((h) => {
      const next = h.future[0];
      return next ? { doc: next, past: [...h.past, h.doc], future: h.future.slice(1) } : h;
    });
    touch();
  }, [touch]);

  // A selection that no longer exists is dropped.
  useEffect(() => {
    setSelection((s) => {
      const ids = new Set<string>([
        ...doc.spec.nodes.map((n) => n.id),
        ...doc.spec.nodes.flatMap((n) => n.inputs.map((c) => `${n.id}>${c}`)),
        ...doc.layout.widgets.map((w) => w.id),
        ...doc.layout.texts.map((x) => x.id),
      ]);
      const kept = s.filter((id) => ids.has(id));
      return kept.length === s.length ? s : kept;
    });
  }, [doc]);

  const createTree = useCallback(
    (topLabel: string) =>
      edit((d) => {
        if (d.spec.nodes.length > 0) return d;
        const id = newFtId("g", d.spec);
        return {
          ...d,
          spec: {
            top_id: id,
            nodes: [{ id, label: topLabel, node_type: "or", inputs: [], source: null }],
          },
        };
      }),
    [edit],
  );

  // ── Evaluation ────────────────────────────────────────────────────────────────────────────
  const evalToken = useRef(0);
  const runEval = useCallback(
    async (spec: FtSpec) => {
      if (!missionOk || mission == null || spec.nodes.length === 0) return;
      const token = ++evalToken.current;
      setCalcStatus("running");
      try {
        const r = await evaluateReliabilityStudyFaultTree({
          study_id: studyId,
          mission_hours: mission,
          spec: cleanFt(spec),
        });
        if (token !== evalToken.current) return;
        setEvaluated({ spec, result: r });
        setEvalError(null);
        setCalcStatus("done");
      } catch (e) {
        if (token !== evalToken.current) return;
        setEvaluated(null);
        setEvalError(e);
        setCalcStatus("error");
      }
    },
    [missionOk, mission, studyId],
  );

  useEffect(() => {
    if (loaded !== studyId || !hasTree || !missionOk) {
      setEvaluated(null);
      setEvalError(null);
      setCalcStatus("idle");
      return;
    }
    const h = setTimeout(() => void runEval(doc.spec), EVAL_DELAY_MS);
    return () => clearTimeout(h);
  }, [doc.spec, loaded, studyId, hasTree, missionOk, runEval]);

  const calculate = useCallback(() => runEval(doc.spec), [runEval, doc.spec]);

  const current = evaluated?.spec === doc.spec ? evaluated : null;
  const complete = current != null && current.result.issues.length === 0;

  // ── Save ──────────────────────────────────────────────────────────────────────────────────
  const saveNow = useCallback((): Promise<void> => {
    if (!editable || !missionOk || mission == null || !hasTree || !complete)
      return Promise.resolve();
    const rev = revRef.current;
    const run = async () => {
      setSaveState("saving");
      try {
        const saved = await saveReliabilityStudySystemModel({
          study_id: studyId,
          mission_hours: mission,
          fta: cleanFt(doc.spec),
          fta_workspace: doc.layout,
        });
        setModel(saved);
        setSaveError(null);
        setSaveState(revRef.current === rev ? "saved" : "dirty");
      } catch (e) {
        setSaveError(e);
        setSaveState(revRef.current === rev ? "error" : "dirty");
      }
    };
    return enqueueSave(studyId, run);
  }, [editable, missionOk, mission, hasTree, complete, studyId, doc]);

  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;
  const dirtyRef = useRef(false);
  dirtyRef.current = saveState === "dirty";

  useEffect(() => {
    if (saveState !== "dirty" || !editable || !complete) return;
    const h = setTimeout(() => void saveRef.current(), SAVE_DELAY_MS);
    return () => clearTimeout(h);
  }, [saveState, editable, complete, doc]);
  useEffect(
    () => () => {
      if (dirtyRef.current) void saveRef.current();
    },
    [],
  );

  const doRelayout = useCallback(() => edit((d) => relayout(d)), [edit]);
  const bounds = useMemo(() => ftBounds(doc.layout), [doc.layout]);

  return {
    loading,
    error,
    model,
    doc,
    hasTree,
    createTree,
    selection,
    select: setSelection,
    edit,
    relayout: doRelayout,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    saveState,
    saveError,
    save: saveNow,
    calcStatus,
    result: evaluated?.result ?? null,
    evalError,
    stale: evaluated != null && evaluated.spec !== doc.spec,
    complete,
    calculate,
    bounds,
  };
}
