/**
 * State of the Petri workspace of one study: the draft the analyst edits (the redundancy
 * parameters and the layout of the net) with undo and redo, the selection, the simulation the
 * analyst starts (Monte Carlo, so never on every keystroke) and the save of the model with the
 * study. A result is current while the inputs are those it was computed for; the model is saved a
 * moment after an edit when it is valid and its result is current. A validated study shows the
 * stored result and cannot be edited.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  HOURS_PER_YEAR,
  inputsKey,
  usableFit,
} from "@/components/reliability/study/availability-defaults";
import {
  type PetriModelSpec,
  type PetriResult,
  type SystemModel,
  getReliabilityStudySystemModel,
  saveStudyAvailabilityModels,
  simulateRedundancy,
} from "@/services/reliability-model-service";

import {
  type PetriDraft,
  type PetriLayout,
  type PetriNet,
  arcId,
  draftFromModel,
  fillPositions,
  netNodeIds,
  petriNet,
  relayoutNet,
  archOf,
  specOf,
  stripLayout,
} from "./petri-doc";
import { enqueueSave } from "./save-queue";
import type { CalcStatus, SaveState } from "./useRbdWorkspace";

const HISTORY = 100;
const SAVE_DELAY_MS = 1500;

export interface PetriWorkspace {
  loading: boolean;
  error: unknown;
  model: SystemModel | null;
  draft: PetriDraft;
  /** The net of the architecture on screen (it exists whatever the times). */
  net: PetriNet;
  /** The layout with every place and transition placed. */
  layout: PetriLayout;
  /** The study's Weibull fit when the simulation can use it as a unit life. */
  fit: [number, number] | null;
  /** The study has a fit the simulation cannot use (shape outside its range). */
  fitRefused: boolean;
  selection: string[];
  select: (ids: string[]) => void;
  edit: (change: (d: PetriDraft, layout: PetriLayout) => PetriDraft) => void;
  relayout: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** The simulation's input (without the layout), `null` while the draft is not valid. */
  spec: PetriModelSpec | null;
  calcStatus: CalcStatus;
  /** Last result (the stored one on a validated study). */
  result: PetriResult | null;
  evalError: unknown;
  /** The inputs changed since the result on screen was computed. */
  stale: boolean;
  /** The model is saved with the study. */
  saved: boolean;
  saveState: SaveState;
  saveError: unknown;
  /** Saves now (the model must be valid and its result current). */
  save: () => Promise<void>;
  /** Takes the model off the study; the draft stays on screen. */
  remove: () => Promise<void>;
  /** The draft can be saved: valid, simulated for its current inputs, without error. */
  savable: boolean;
  /** Runs the simulation for the current inputs. */
  calculate: () => Promise<void>;
}

export function usePetriWorkspace(
  studyId: number,
  editable: boolean,
  canSave: boolean,
  enabled: boolean,
  /** Simulated time of a study that has none saved: its period, hours. */
  defaultMission: number = HOURS_PER_YEAR,
): PetriWorkspace {
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [model, setModel] = useState<SystemModel | null>(null);
  const [hist, setHist] = useState<{
    draft: PetriDraft;
    past: PetriDraft[];
    future: PetriDraft[];
  }>(() => ({ draft: draftFromModel(null, null, defaultMission), past: [], future: [] }));
  const { draft, past, future } = hist;
  const [selection, setSelection] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<unknown>(null);
  const [evaluated, setEvaluated] = useState<{ key: string; result: PetriResult } | null>(null);
  const [evalError, setEvalError] = useState<unknown>(null);
  const [calcStatus, setCalcStatus] = useState<CalcStatus>("idle");
  /** Counts the changes: a save that finished after another change is not the latest. */
  const revRef = useRef(0);
  /** Inputs of the model stored with the study (a calculation of other inputs is to be saved). */
  const savedKeyRef = useRef<string | null>(null);
  const missionRef = useRef(defaultMission);
  missionRef.current = defaultMission;

  const savedModel = model?.petri ?? null;
  const fit = useMemo(() => usableFit(model?.fit), [model]);
  const fitRefused = model?.fit != null && fit == null;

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
        const d = draftFromModel(m, m.petri ?? null, missionRef.current);
        // The key of what was stored, not of what the draft would now compute: a study fit that
        // changed since the save leaves the stored result stale.
        const stored = m.petri?.spec;
        const key = inputsKey(
          stored
            ? stripLayout({
                ...stored,
                life_from_study_fit: stored.life_from_study_fit ?? false,
                source_equipment_id: stored.source_equipment_id ?? null,
              })
            : specOf(d, usableFit(m.fit), false),
        );
        setModel(m);
        setHist({ draft: d, past: [], future: [] });
        setSelection([]);
        setEvaluated(m.petri ? { key, result: m.petri.result } : null);
        savedKeyRef.current = m.petri ? key : null;
        setEvalError(null);
        setCalcStatus("idle");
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

  // ── The net and its layout ────────────────────────────────────────────────────────────────
  const net = useMemo(() => petriNet(archOf(draft)), [draft]);
  const ids = useMemo(() => netNodeIds(net), [net]);
  const layout = useMemo(() => fillPositions(draft.layout, ids), [draft.layout, ids]);

  const spec = useMemo(() => specOf(draft, fit, false), [draft, fit]);
  const saveSpec = useMemo(() => specOf(draft, fit, true), [draft, fit]);
  const specKey = inputsKey(spec);

  // A validated study shows what was stored, whatever the simulation would say now.
  const shown = useMemo(
    () => (editable ? evaluated : savedModel ? { key: "", result: savedModel.result } : null),
    [editable, evaluated, savedModel],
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
    (change: (d: PetriDraft, layout: PetriLayout) => PetriDraft) => {
      const h = histRef.current;
      // A change starts from the layout with every node placed, so a move keeps them all.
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
        ...net.arcs.map((a) => arcId(a.from, a.to)),
        ...draft.layout.widgets.map((w) => w.id),
        ...draft.layout.texts.map((x) => x.id),
      ]);
      const kept = s.filter((id) => known.has(id));
      return kept.length === s.length ? s : kept;
    });
  }, [ids, net, draft.layout]);

  const relayout = useCallback(() => edit((d) => relayoutNet(d, ids)), [edit, ids]);

  // ── Calculation (on request) ──────────────────────────────────────────────────────────────
  const evalToken = useRef(0);
  const runEval = useCallback(
    async (s: PetriModelSpec, key: string) => {
      const token = ++evalToken.current;
      setCalcStatus("running");
      setEvalError(null);
      try {
        const r = await simulateRedundancy(s);
        if (token !== evalToken.current) return;
        setEvaluated({ key, result: r });
        setCalcStatus("done");
        // A result that is not the stored one is to be saved with the study.
        if (key !== savedKeyRef.current) touch();
      } catch (e) {
        if (token !== evalToken.current) return;
        setEvalError(e);
        setCalcStatus("error");
      }
    },
    [touch],
  );

  // New inputs: the error of the last run is no longer about them.
  useEffect(() => {
    setEvalError(null);
  }, [specKey]);

  const calculate = useCallback(async () => {
    if (editable && spec) await runEval(spec, specKey);
  }, [editable, spec, specKey, runEval]);

  const matches = spec != null && evaluated?.key === specKey;
  const current = editable && matches ? evaluated : null;
  const stale = editable && evaluated != null && !matches;
  const savable = editable && canSave && saveSpec != null && current != null && evalError == null;

  // ── Save ──────────────────────────────────────────────────────────────────────────────────
  const saveNow = useCallback((): Promise<void> => {
    if (!savable || !saveSpec) return Promise.resolve();
    const rev = revRef.current;
    const key = specKey;
    const run = async () => {
      setSaveState("saving");
      try {
        const m = await saveStudyAvailabilityModels({ study_id: studyId, petri: saveSpec });
        setModel(m);
        savedKeyRef.current = key;
        const stored = m.petri;
        if (stored) {
          // The server simulated again: its result is the stored one for these inputs.
          setEvaluated((prev) =>
            prev == null || prev.key === key ? { key, result: stored.result } : prev,
          );
        }
        setSaveError(null);
        setSaveState(revRef.current === rev ? "saved" : "dirty");
      } catch (e) {
        setSaveError(e);
        setSaveState(revRef.current === rev ? "error" : "dirty");
      }
    };
    return enqueueSave(studyId, run);
  }, [savable, saveSpec, specKey, studyId]);

  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;
  const dirtyRef = useRef(false);
  dirtyRef.current = saveState === "dirty";

  useEffect(() => {
    if (saveState !== "dirty" || !savable) return;
    const h = setTimeout(() => void saveRef.current(), SAVE_DELAY_MS);
    return () => clearTimeout(h);
  }, [saveState, savable, saveSpec]);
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
        const m = await saveStudyAvailabilityModels({ study_id: studyId, clear_petri: true });
        setModel(m);
        savedKeyRef.current = null;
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
    net,
    layout,
    fit,
    fitRefused,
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
