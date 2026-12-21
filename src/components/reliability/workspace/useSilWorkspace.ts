/**
 * State of the SIL workspace of one study: the draft the analyst edits (the safety function and
 * the layout) with undo and redo, the selection, the live calculation (fast and pure, run as the
 * inputs change) and the save of the function with the study. The save follows the edits a moment
 * later when the function is valid and its result is the one for exactly these inputs; a function
 * nobody has touched is never saved. A validated study shows the stored result and cannot be
 * edited.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { inputsKey } from "@/components/reliability/study/availability-defaults";
import {
  type SavedSif,
  type SifInput,
  type SifResult,
  type SystemModel,
  computeSif,
  getReliabilityStudySystemModel,
  saveStudySif,
} from "@/services/reliability-model-service";

import { enqueueSave } from "./save-queue";
import {
  SIL_END,
  SIL_START,
  type SilDraft,
  type SilLayout,
  chainEdges,
  chainKeys,
  draftFromModel,
  inputOf,
  relayoutChain,
  storedLayout,
} from "./sil-doc";
import type { CalcStatus, SaveState } from "./useRbdWorkspace";

const HISTORY = 100;
const SAVE_DELAY_MS = 1500;
const EVAL_DELAY_MS = 300;

/** Names of the three subsystems a new function starts with. */
export interface SilNames {
  sensors: string;
  logic: string;
  finals: string;
}

export interface SilWorkspace {
  loading: boolean;
  error: unknown;
  model: SystemModel | null;
  draft: SilDraft;
  layout: SilLayout;
  selection: string[];
  select: (ids: string[]) => void;
  edit: (change: (d: SilDraft) => SilDraft) => void;
  relayout: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** The engine's input, `null` while the function is not valid. */
  input: SifInput | null;
  calcStatus: CalcStatus;
  /** Last result of the engine (the stored one on a validated study). */
  result: SifResult | null;
  evalError: unknown;
  /** The inputs changed since the result on screen. */
  stale: boolean;
  /** The function is saved with the study. */
  saved: SavedSif | null;
  /** The inputs differ from the saved ones. */
  changed: boolean;
  saveState: SaveState;
  saveError: unknown;
  /** Saves now (the function must be valid and calculated). */
  save: () => Promise<void>;
  /** Takes the function off the study; the draft stays on screen. */
  remove: () => Promise<void>;
  /** The draft can be saved: valid, calculated without error, and the right is held. */
  savable: boolean;
  calculate: () => void;
}

export function useSilWorkspace(
  studyId: number,
  editable: boolean,
  canSave: boolean,
  enabled: boolean,
  names: SilNames,
): SilWorkspace {
  const namesRef = useRef(names);
  namesRef.current = names;
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [model, setModel] = useState<SystemModel | null>(null);
  const [hist, setHist] = useState<{ draft: SilDraft; past: SilDraft[]; future: SilDraft[] }>(
    () => ({ draft: draftFromModel(null, names), past: [], future: [] }),
  );
  const { draft, past, future } = hist;
  const [selection, setSelection] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<unknown>(null);
  const [evaluated, setEvaluated] = useState<{ key: string; result: SifResult } | null>(null);
  const [evalError, setEvalError] = useState<unknown>(null);
  const [calcStatus, setCalcStatus] = useState<CalcStatus>("idle");
  /** Counts the changes: a save that finished after another change is not the latest. */
  const revRef = useRef(0);

  const savedSif = model?.sif ?? null;

  // Loading, when the tab is first opened.
  useEffect(() => {
    if (!enabled || loaded === studyId) return;
    let live = true;
    revRef.current += 1;
    setLoading(true);
    setError(null);
    getReliabilityStudySystemModel(studyId)
      .then((m) => {
        if (!live) return;
        const d = draftFromModel(m.sif ?? null, namesRef.current);
        setModel(m);
        setHist({ draft: d, past: [], future: [] });
        setSelection([]);
        const input = inputOf(d);
        setEvaluated(m.sif && input ? { key: inputsKey(input), result: m.sif.result } : null);
        setEvalError(null);
        setSaveState("saved");
        setLoading(false);
        setLoaded(studyId);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setError(e);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [studyId, enabled, loaded]);

  const touch = useCallback(() => {
    revRef.current += 1;
    setSaveState("dirty");
  }, []);

  // ── The function ──────────────────────────────────────────────────────────────────────────
  const input = useMemo(() => inputOf(draft), [draft]);
  const key = inputsKey(input);
  const changed = key !== inputsKey(savedSif?.input ?? null);
  const layout = draft.layout;

  // A validated study shows what was stored, whatever the engine would say now.
  const shown = useMemo(
    () => (editable ? (evaluated?.result ?? null) : (savedSif?.result ?? null)),
    [editable, evaluated, savedSif],
  );

  // ── Editing ───────────────────────────────────────────────────────────────────────────────
  // The newest history, kept in step with every change so that a no-op never marks the model dirty.
  const histRef = useRef(hist);
  histRef.current = hist;
  const commit = useCallback(
    (next: typeof hist) => {
      if (next === histRef.current) return;
      histRef.current = next;
      setHist(next);
      touch();
    },
    [touch],
  );
  const edit = useCallback(
    (change: (d: SilDraft) => SilDraft) => {
      const h = histRef.current;
      const next = change(h.draft);
      if (next === h.draft) return;
      commit({ draft: next, past: [...h.past.slice(-(HISTORY - 1)), h.draft], future: [] });
    },
    [commit],
  );
  const undo = useCallback(() => {
    const h = histRef.current;
    const prev = h.past[h.past.length - 1];
    if (prev) commit({ draft: prev, past: h.past.slice(0, -1), future: [h.draft, ...h.future] });
  }, [commit]);
  const redo = useCallback(() => {
    const h = histRef.current;
    const next = h.future[0];
    if (next) commit({ draft: next, past: [...h.past, h.draft], future: h.future.slice(1) });
  }, [commit]);

  // A selection that no longer exists is dropped.
  useEffect(() => {
    setSelection((s) => {
      const keys = chainKeys(draft);
      const known = new Set<string>([
        SIL_START,
        SIL_END,
        ...keys,
        ...chainEdges(keys).map((e) => e.id),
        ...draft.layout.widgets.map((w) => w.id),
        ...draft.layout.texts.map((x) => x.id),
      ]);
      const kept = s.filter((id) => known.has(id));
      return kept.length === s.length ? s : kept;
    });
  }, [draft]);

  const relayout = useCallback(() => edit(relayoutChain), [edit]);

  // ── Calculation ───────────────────────────────────────────────────────────────────────────
  const evalToken = useRef(0);
  const runEval = useCallback(async (i: SifInput, k: string) => {
    // A slower earlier answer must not overwrite the answer for newer inputs.
    const token = ++evalToken.current;
    setCalcStatus("running");
    try {
      const r = await computeSif(i);
      if (token !== evalToken.current) return;
      setEvaluated({ key: k, result: r });
      setEvalError(null);
      setCalcStatus("done");
    } catch (e) {
      if (token !== evalToken.current) return;
      setEvaluated(null);
      setEvalError(e);
      setCalcStatus("error");
    }
  }, []);

  useEffect(() => {
    if (loaded !== studyId || !editable) return;
    if (!input) {
      evalToken.current += 1;
      setEvaluated(null);
      setEvalError(null);
      setCalcStatus("idle");
      return;
    }
    const h = setTimeout(() => void runEval(input, key), EVAL_DELAY_MS);
    return () => clearTimeout(h);
    // key carries the input's content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loaded, studyId, editable, runEval]);

  const calculate = useCallback(() => {
    if (input) void runEval(input, key);
  }, [input, key, runEval]);

  const current = editable && evaluated?.key === key ? evaluated : null;
  const stale = editable && evaluated != null && evaluated.key !== key;
  const savable = editable && canSave && input != null && current != null && evalError == null;

  // ── Save ──────────────────────────────────────────────────────────────────────────────────
  const saveNow = useCallback((): Promise<void> => {
    if (!savable) return Promise.resolve();
    // The function and the layout come from one draft: an edit landing since the render is saved
    // whole (the backend calculates the stored result from what it receives).
    const latest = histRef.current.draft;
    const toSave = inputOf(latest);
    if (!toSave) return Promise.resolve();
    const rev = revRef.current;
    const workspace = storedLayout(latest);
    const run = async () => {
      setSaveState("saving");
      try {
        const m = await saveStudySif({ study_id: studyId, sif: toSave, workspace });
        setModel(m);
        setSaveError(null);
        setSaveState(revRef.current === rev ? "saved" : "dirty");
      } catch (e) {
        setSaveError(e);
        setSaveState(revRef.current === rev ? "error" : "dirty");
      }
    };
    return enqueueSave(studyId, run);
  }, [savable, studyId]);

  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;
  const dirtyRef = useRef(false);
  dirtyRef.current = saveState === "dirty";

  useEffect(() => {
    if (saveState !== "dirty" || !savable) return;
    const h = setTimeout(() => void saveRef.current(), SAVE_DELAY_MS);
    return () => clearTimeout(h);
  }, [saveState, savable, draft]);
  useEffect(
    () => () => {
      if (dirtyRef.current) void saveRef.current();
    },
    [],
  );

  const remove = useCallback((): Promise<void> => {
    if (!editable || !canSave) return Promise.resolve();
    const rev = revRef.current;
    const run = async () => {
      setSaveState("saving");
      try {
        const m = await saveStudySif({ study_id: studyId, sif: null });
        setModel(m);
        setSaveError(null);
        setSaveState(revRef.current === rev ? "saved" : "dirty");
      } catch (e) {
        setSaveError(e);
        setSaveState("error");
      }
    };
    return enqueueSave(studyId, run);
  }, [editable, canSave, studyId]);

  return {
    loading,
    error,
    model,
    draft,
    layout,
    selection,
    select: setSelection,
    edit,
    relayout,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    input,
    calcStatus,
    result: shown,
    evalError,
    stale,
    saved: savedSif,
    changed,
    saveState,
    saveError,
    save: saveNow,
    remove,
    savable,
    calculate,
  };
}
