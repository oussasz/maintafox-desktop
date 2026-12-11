/**
 * State of the Markov workspace of one study: the draft the analyst edits (architecture and
 * times, or a typed chain, and the layout) with undo and redo, the selection, the live calculation
 * by the engine and the save of the model with the study. The calculation follows the inputs; the
 * save follows the edits a moment later when the model is valid. A validated study shows the
 * stored result and cannot be edited.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { inputsKey } from "@/components/reliability/study/availability-defaults";
import {
  type MarkovChain,
  type MarkovModelResult,
  type MarkovModelSpec,
  type SystemModel,
  evaluateAvailabilityMarkov,
  getReliabilityStudySystemModel,
  saveStudyAvailabilityModels,
} from "@/services/reliability-model-service";

import {
  type MarkovDraft,
  type MarkovLayout,
  draftFromModel,
  fillPositions,
  relayoutStates,
  specOf,
} from "./markov-doc";
import { enqueueSave } from "./save-queue";
import type { CalcStatus, SaveState } from "./useRbdWorkspace";

const HISTORY = 100;
const SAVE_DELAY_MS = 1500;
const EVAL_DELAY_MS = 250;

export interface MarkovWorkspace {
  loading: boolean;
  error: unknown;
  model: SystemModel | null;
  draft: MarkovDraft;
  /** The chain on screen: typed rows, or the one the engine generated (the last one computed). */
  chain: MarkovChain | null;
  /** The layout with every state of the chain placed. */
  layout: MarkovLayout;
  /** The chain's states are generated from the architecture (not drawn by the analyst). */
  generated: boolean;
  selection: string[];
  select: (ids: string[]) => void;
  edit: (change: (d: MarkovDraft, layout: MarkovLayout) => MarkovDraft) => void;
  relayout: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** The engine's input, `null` while the draft is not valid. */
  spec: MarkovModelSpec | null;
  calcStatus: CalcStatus;
  /** Last result of the engine (the stored one on a validated study). */
  result: MarkovModelResult | null;
  evalError: unknown;
  /** The inputs changed since the result on screen. */
  stale: boolean;
  /** The model is saved with the study. */
  saved: boolean;
  saveState: SaveState;
  saveError: unknown;
  /** Saves now (the model must be valid and calculated). */
  save: () => Promise<void>;
  /** Takes the model off the study; the draft stays on screen. */
  remove: () => Promise<void>;
  /** The draft can be saved: valid, calculated without error. */
  savable: boolean;
  calculate: () => void;
}

export function useMarkovWorkspace(
  studyId: number,
  editable: boolean,
  canSave: boolean,
  enabled: boolean,
): MarkovWorkspace {
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [model, setModel] = useState<SystemModel | null>(null);
  const [hist, setHist] = useState<{
    draft: MarkovDraft;
    past: MarkovDraft[];
    future: MarkovDraft[];
  }>(() => ({ draft: draftFromModel(null, null), past: [], future: [] }));
  const { draft, past, future } = hist;
  const [selection, setSelection] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<unknown>(null);
  const [evaluated, setEvaluated] = useState<{ key: string; result: MarkovModelResult } | null>(
    null,
  );
  const [evalError, setEvalError] = useState<unknown>(null);
  const [calcStatus, setCalcStatus] = useState<CalcStatus>("idle");
  /** Counts the changes: a save that finished after another change is not the latest. */
  const revRef = useRef(0);

  const savedModel = model?.markov ?? null;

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
        const d = draftFromModel(m, m.markov ?? null);
        setModel(m);
        setHist({ draft: d, past: [], future: [] });
        setSelection([]);
        setEvaluated(
          m.markov ? { key: inputsKey(specOf(d, false)), result: m.markov.result } : null,
        );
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

  // ── The chain and its layout ──────────────────────────────────────────────────────────────
  const generated = draft.template !== "custom";
  const spec = useMemo(() => specOf(draft, true), [draft]);
  const evalSpec = useMemo(() => specOf(draft, false), [draft]);
  const specKey = inputsKey(evalSpec);

  // A validated study shows what was stored, whatever the engine would say now.
  const shown = useMemo(
    () => (editable ? evaluated : savedModel ? { key: "", result: savedModel.result } : null),
    [editable, evaluated, savedModel],
  );
  const chain: MarkovChain | null = useMemo(() => {
    if (!generated) {
      return {
        states: draft.states.map((s) => ({ id: s.id, label: s.label, up: s.up })),
        transitions: draft.transitions.flatMap((x) =>
          x.hours != null && x.hours > 0
            ? [{ from: x.from, to: x.to, rate_per_hour: 1 / x.hours }]
            : [],
        ),
      };
    }
    return shown?.result.chain ?? null;
  }, [generated, draft.states, draft.transitions, shown]);
  const ids = useMemo(() => (chain ? chain.states.map((s) => s.id) : []), [chain]);
  const layout = useMemo(
    () => (chain ? fillPositions(draft.layout, ids, generated) : draft.layout),
    [chain, draft.layout, ids, generated],
  );

  // ── Editing ───────────────────────────────────────────────────────────────────────────────
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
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
    (change: (d: MarkovDraft, layout: MarkovLayout) => MarkovDraft) => {
      const h = histRef.current;
      // A change starts from the layout with every state placed, so a move keeps them all.
      const base = { ...h.draft, layout: layoutRef.current };
      const next = change(base, layoutRef.current);
      if (next === base) return;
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
      const known = new Set<string>([
        ...ids,
        ...(generated
          ? (chain?.transitions ?? []).map((x) => `${x.from}>${x.to}`)
          : draft.transitions.map((x) => x.key)),
        ...draft.layout.widgets.map((w) => w.id),
        ...draft.layout.texts.map((x) => x.id),
      ]);
      const kept = s.filter((id) => known.has(id));
      return kept.length === s.length ? s : kept;
    });
  }, [ids, chain, generated, draft]);

  const relayout = useCallback(
    () => edit((d) => relayoutStates(d, ids, generated)),
    [edit, ids, generated],
  );

  // ── Calculation ───────────────────────────────────────────────────────────────────────────
  const evalToken = useRef(0);
  const runEval = useCallback(async (s: MarkovModelSpec, key: string) => {
    const token = ++evalToken.current;
    setCalcStatus("running");
    try {
      const r = await evaluateAvailabilityMarkov(s);
      if (token !== evalToken.current) return;
      setEvaluated({ key, result: r });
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
    if (!evalSpec) {
      // Not valid yet: the last result stays on screen, marked as out of date.
      evalToken.current += 1;
      setEvalError(null);
      setCalcStatus("idle");
      return;
    }
    const h = setTimeout(() => void runEval(evalSpec, specKey), EVAL_DELAY_MS);
    return () => clearTimeout(h);
    // specKey carries the spec's content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey, loaded, studyId, editable, runEval]);

  const calculate = useCallback(() => {
    if (evalSpec) void runEval(evalSpec, specKey);
  }, [evalSpec, specKey, runEval]);

  const current = editable && evaluated?.key === specKey ? evaluated : null;
  const stale = editable && evaluated != null && evaluated.key !== specKey;
  const savable = editable && canSave && spec != null && current != null && evalError == null;

  // ── Save ──────────────────────────────────────────────────────────────────────────────────
  const saveNow = useCallback((): Promise<void> => {
    if (!savable || !spec) return Promise.resolve();
    const rev = revRef.current;
    const run = async () => {
      setSaveState("saving");
      try {
        const m = await saveStudyAvailabilityModels({ study_id: studyId, markov: spec });
        setModel(m);
        setSaveError(null);
        setSaveState(revRef.current === rev ? "saved" : "dirty");
      } catch (e) {
        setSaveError(e);
        setSaveState(revRef.current === rev ? "error" : "dirty");
      }
    };
    return enqueueSave(studyId, run);
  }, [savable, spec, studyId]);

  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;
  const dirtyRef = useRef(false);
  dirtyRef.current = saveState === "dirty";

  useEffect(() => {
    if (saveState !== "dirty" || !savable) return;
    const h = setTimeout(() => void saveRef.current(), SAVE_DELAY_MS);
    return () => clearTimeout(h);
  }, [saveState, savable, spec]);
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
        const m = await saveStudyAvailabilityModels({ study_id: studyId, clear_markov: true });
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
    chain,
    layout,
    generated,
    selection,
    select: setSelection,
    edit,
    relayout,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    spec,
    calcStatus,
    result: shown?.result ?? null,
    evalError,
    stale,
    saved: savedModel != null,
    saveState,
    saveError,
    save: saveNow,
    remove,
    savable,
    calculate,
  };
}
