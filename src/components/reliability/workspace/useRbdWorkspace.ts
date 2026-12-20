/**
 * State of the RBD workspace of one study: the diagram with undo and redo, the page and the
 * selection, the mission, the automatic save (the diagram is stored with the study as it is
 * edited, as a draft while it is incomplete) and the last calculation.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { serializeSource } from "@/components/reliability/study/SourceFields";
import {
  type RbdSpec,
  type SystemModel,
  getReliabilityStudySystemModel,
  saveReliabilityStudySystemModel,
} from "@/services/reliability-model-service";

import {
  type DocIssue,
  type RbdDoc,
  type SpecResult,
  docFromSpec,
  docToSpec,
  emptyDoc,
  parseDoc,
} from "./rbd-doc";
import { type CalcResult, calculateRbd } from "./rbd-results";
import { enqueueSave } from "./save-queue";

const HISTORY = 100;
/** The diagram is saved this long after the last change. */
const SAVE_DELAY_MS = 1500;

export type SaveState = "saved" | "dirty" | "saving" | "error";
export type CalcStatus = "idle" | "running" | "done" | "error";

export interface WorkspaceLabels {
  page: string;
  input: string;
  output: string;
}

export interface RbdWorkspace {
  loading: boolean;
  error: unknown;
  model: SystemModel | null;
  doc: RbdDoc;
  /** Current page. */
  page: string;
  setPage: (id: string) => void;
  selection: string[];
  select: (ids: string[]) => void;
  /** Applies a change to the diagram (one undo step). */
  edit: (change: (doc: RbdDoc) => RbdDoc) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  mission: number | null;
  setMission: (v: number | null) => void;
  saveState: SaveState;
  savedAt: number | null;
  saveError: unknown;
  save: () => Promise<void>;
  spec: SpecResult;
  calcStatus: CalcStatus;
  calc: CalcResult | null;
  calcError: unknown;
  /** The diagram or the mission changed since the result on screen. */
  stale: boolean;
  calculate: () => Promise<void>;
  /** Doc issues and engine issues of the last calculation, by element id (empty id: general). */
  issues: DocIssue[];
}

/** The diagram's tree as the engine reads it (the life sources in their stored form). */
export function cleanSpec(spec: RbdSpec): RbdSpec {
  return { ...spec, nodes: spec.nodes.map((n) => ({ ...n, source: serializeSource(n.source) })) };
}

export function useRbdWorkspace(
  studyId: number,
  editable: boolean,
  labels: WorkspaceLabels,
): RbdWorkspace {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [model, setModel] = useState<SystemModel | null>(null);
  const [hist, setHist] = useState<{ doc: RbdDoc; past: RbdDoc[]; future: RbdDoc[] }>(() => ({
    doc: emptyDoc(labels.page, labels.input, labels.output),
    past: [],
    future: [],
  }));
  const { doc, past, future } = hist;
  const [page, setPageState] = useState("p1");
  const [selection, setSelection] = useState<string[]>([]);
  const [mission, setMissionState] = useState<number | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [calcStatus, setCalcStatus] = useState<CalcStatus>("idle");
  const [calc, setCalc] = useState<CalcResult | null>(null);
  const [calcError, setCalcError] = useState<unknown>(null);
  const [stale, setStale] = useState(false);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  /** Counts the changes (diagram, mission): a save or a calculation that finished after another change is not the latest. */
  const revRef = useRef(0);
  /** Saves run one after another, so an older one never overwrites a newer one. */
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const calcRunning = useRef(false);

  const spec = useMemo(() => docToSpec(doc), [doc]);

  // Loading: the stored diagram, else the stored tree laid out, else an empty page.
  useEffect(() => {
    let live = true;
    // Nothing of the previous study stays to be saved into this one.
    revRef.current += 1;
    setMissionState(null);
    setSaveState("saved");
    setLoading(true);
    setError(null);
    getReliabilityStudySystemModel(studyId)
      .then((m) => {
        if (!live) return;
        const l = labelsRef.current;
        const stored = m.rbd ? parseDoc(m.rbd.workspace) : null;
        const next =
          stored ?? (m.rbd ? docFromSpec(m.rbd.spec, l) : emptyDoc(l.page, l.input, l.output));
        setModel(m);
        setHist({ doc: next, past: [], future: [] });
        setPageState(next.pages[0]?.id ?? "p1");
        setSelection([]);
        setMissionState(m.mission_hours ?? null);
        setSaveState("saved");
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
  }, [studyId]);

  const edit = useCallback((change: (d: RbdDoc) => RbdDoc) => {
    setHist((h) => {
      const next = change(h.doc);
      if (next === h.doc) return h;
      return { doc: next, past: [...h.past.slice(-(HISTORY - 1)), h.doc], future: [] };
    });
    revRef.current += 1;
    setSaveState("dirty");
    setStale(true);
  }, []);

  const undo = useCallback(() => {
    setHist((h) => {
      const prev = h.past[h.past.length - 1];
      return prev ? { doc: prev, past: h.past.slice(0, -1), future: [h.doc, ...h.future] } : h;
    });
    revRef.current += 1;
    setSaveState("dirty");
    setStale(true);
  }, []);

  const redo = useCallback(() => {
    setHist((h) => {
      const next = h.future[0];
      return next ? { doc: next, past: [...h.past, h.doc], future: h.future.slice(1) } : h;
    });
    revRef.current += 1;
    setSaveState("dirty");
    setStale(true);
  }, []);

  // A page or a selection that no longer exists is dropped.
  useEffect(() => {
    if (!doc.pages.some((p) => p.id === page)) setPageState(doc.pages[0]?.id ?? "p1");
  }, [doc.pages, page]);
  useEffect(() => {
    setSelection((s) => {
      const ids = new Set<string>([
        ...doc.nodes.map((n) => n.id),
        ...doc.edges.map((e) => e.id),
        ...doc.ccf.map((g) => g.id),
        ...doc.texts.map((t) => t.id),
        ...doc.charts.map((c) => c.id),
      ]);
      const kept = s.filter((id) => ids.has(id));
      return kept.length === s.length ? s : kept;
    });
  }, [doc]);

  const setMission = useCallback((v: number | null) => {
    setMissionState(v);
    revRef.current += 1;
    setSaveState("dirty");
    setStale(true);
  }, []);

  const docRef = useRef(doc);
  docRef.current = doc;
  /** Another page shows other elements: the selection does not follow. */
  const setPage = useCallback((p: string) => {
    setPageState(p);
    setSelection([]);
  }, []);
  /** An element picked from a grid on another page opens that page. */
  const select = useCallback((ids: string[]) => {
    setSelection(ids);
    const id = ids.length === 1 ? ids[0] : undefined;
    if (!id) return;
    const d = docRef.current;
    const on =
      d.nodes.find((n) => n.id === id)?.page ??
      d.edges.find((e) => e.id === id)?.page ??
      d.ccf.find((g) => g.id === id)?.page;
    if (on) setPageState(on);
  }, []);

  const missionOk = mission != null && Number.isFinite(mission) && mission > 0;

  const saveNow = useCallback((): Promise<void> => {
    if (!editable || !missionOk || mission == null) return Promise.resolve();
    const rev = revRef.current;
    const run = async () => {
      setSaveState("saving");
      try {
        const saved = await saveReliabilityStudySystemModel({
          study_id: studyId,
          mission_hours: mission,
          rbd: cleanSpec(spec.spec),
          workspace: doc,
          draft: true,
        });
        setModel(saved);
        setSavedAt(Date.now());
        setSaveError(null);
        // A change made while saving stays to be saved: it keeps the "dirty" state.
        setSaveState(revRef.current === rev ? "saved" : "dirty");
      } catch (e) {
        setSaveError(e);
        setSaveState(revRef.current === rev ? "error" : "dirty");
      }
    };
    saveChain.current = enqueueSave(studyId, run);
    return saveChain.current;
  }, [editable, missionOk, mission, studyId, spec.spec, doc]);

  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;
  const dirtyRef = useRef(false);
  dirtyRef.current = saveState === "dirty";

  // Automatic save, a moment after the last change; the last change is saved when leaving.
  useEffect(() => {
    if (saveState !== "dirty" || !editable || !missionOk) return;
    const h = setTimeout(() => void saveRef.current(), SAVE_DELAY_MS);
    return () => clearTimeout(h);
  }, [saveState, editable, missionOk, doc, mission]);
  useEffect(
    () => () => {
      if (dirtyRef.current) void saveRef.current();
    },
    [],
  );

  const calculate = useCallback(async () => {
    if (!missionOk || mission == null || spec.issues.length > 0 || calcRunning.current) return;
    calcRunning.current = true;
    const rev = revRef.current;
    setCalcStatus("running");
    setCalcError(null);
    try {
      const result = await calculateRbd(studyId, mission, cleanSpec(spec.spec));
      setCalc(result);
      setCalcStatus("done");
      // Changed while calculating: the result is of the previous diagram.
      setStale(revRef.current !== rev);
    } catch (e) {
      setCalcError(e);
      setCalcStatus("error");
    } finally {
      calcRunning.current = false;
    }
  }, [missionOk, mission, spec, studyId]);

  const issues = useMemo<DocIssue[]>(() => spec.issues, [spec.issues]);

  return {
    loading,
    error,
    model,
    doc,
    page,
    setPage,
    selection,
    select,
    edit,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    mission,
    setMission,
    saveState,
    savedAt,
    saveError,
    save: saveNow,
    spec,
    calcStatus,
    calc,
    calcError,
    stale,
    calculate,
    issues,
  };
}
