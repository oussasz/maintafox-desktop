/**
 * The modelling workspace of a reliability study (replaces the step-by-step tabs): menu bar with
 * Σ Calculate, the model tabs (RBD diagram, fault tree, advanced tools, SIL) and the document
 * tabs (life data, FMECA, RCM, and the study's data, Ishikawa and decisions). The RBD diagram is
 * a canvas with its palette on the left and its grids and element form on the right; the fault
 * tree, Markov and Petri tabs are canvases too; the other tabs host the screens that already
 * existed, unchanged.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { RAMS_PATH } from "@/components/reliability/rams-nav";
import { defaultSource } from "@/components/reliability/study/SourceFields";
import { StudySystemStep } from "@/components/reliability/study/StudySystemStep";
import { studyPeriodHours } from "@/components/reliability/study/availability-defaults";
import {
  FtCutSetsTable,
  FtImportanceTable,
  FtResultState,
  FtTopTile,
  useFtFormat,
} from "@/components/reliability/study/ft-parts";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import { UnsavedChangesGuard } from "@/components/ui/unsaved-changes-guard";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import type { FtNode, RbdNode } from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { AdvancedPane } from "./AdvancedPane";
import { FtCanvas, type FtTool } from "./FtCanvas";
import { FtPalette } from "./FtPalette";
import { FtPanel } from "./FtPanel";
import { MarkovPane } from "./MarkovPane";
import { PetriPane } from "./PetriPane";
import { RbdCanvas } from "./RbdCanvas";
import { SilPane } from "./SilPane";
import { type MenuActions, WorkspaceMenuBar } from "./WorkspaceMenuBar";
import { WorkspacePalette, type Tool } from "./WorkspacePalette";
import { WorkspacePanel } from "./WorkspacePanel";
import { DocWorkspaceContext } from "./doc-context";
import {
  type FtPoint,
  addNodeAt,
  addText as addFtText,
  addWidget,
  freeSpotRight,
  newFtId,
  removeSelection,
} from "./ft-doc";
import { freeSpotBelow } from "./graph-layout";
import {
  MK_NODE_H,
  MK_WIDGETS,
  MK_NODE_W,
  addLayoutWidget,
  removeItems as removeMarkovItems,
} from "./markov-doc";
import {
  PT_BAR_H,
  PT_PLACE_D,
  PT_TIMED_W,
  PT_WIDGETS,
  addLayoutWidget as addPetriWidget,
  netNodeIds,
  removeItems as removePetriItems,
} from "./petri-doc";
import {
  GRID,
  addCcf,
  addChart,
  addNode,
  addPage,
  blocksOf,
  docFromSpec,
  freeSpot,
  pageBounds,
  removeItems,
  removePage,
  renamePage,
} from "./rbd-doc";
import { lawLabel } from "./rbd-labels";
import {
  SIL_NODE_H,
  SIL_NODE_W,
  SIL_WIDGETS,
  addLayoutWidget as addSilWidget,
  removeItems as removeSilItems,
} from "./sil-doc";
import { useAdvancedWorkspace } from "./useAdvancedWorkspace";
import { docLayoutKey, useDocHistory } from "./useDocLayout";
import { useFtWorkspace } from "./useFtWorkspace";
import { useMarkovWorkspace } from "./useMarkovWorkspace";
import { usePetriWorkspace } from "./usePetriWorkspace";
import { cleanSpec, useRbdWorkspace } from "./useRbdWorkspace";
import { useSilWorkspace } from "./useSilWorkspace";

export type DocKey = "life" | "fmeca" | "rcm" | "data" | "ishikawa" | "decisions";
export type ModelKey = "rbd" | "fta" | "markov" | "petri" | "advanced" | "sil";
export type WsTab = { kind: "model"; key: ModelKey } | { kind: "doc"; key: DocKey };

/** Documents that have a tab of their own; the others open from the Document menu. */
const MAIN_DOCS: readonly DocKey[] = ["life", "fmeca", "rcm"];
const ALL_DOCS: readonly DocKey[] = ["life", "fmeca", "rcm", "data", "ishikawa", "decisions"];
/** Documents drawn on a canvas (cards, palette, panel; Ishikawa: the diagram editor) with their own pane. */
const GRIF_DOCS: ReadonlySet<DocKey> = new Set<DocKey>([
  "life",
  "fmeca",
  "rcm",
  "data",
  "ishikawa",
  "decisions",
]);
const MODELS: readonly { key: ModelKey; soon?: boolean }[] = [
  { key: "rbd" },
  { key: "fta" },
  { key: "markov" },
  { key: "petri" },
  { key: "advanced" },
  { key: "sil" },
];

function TabGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex shrink-0 items-center gap-f3 rounded-full bg-surface-2 p-f3"
    >
      <span className="px-f13 text-sm text-text-muted">{label}</span>
      {children}
    </div>
  );
}

function TabButton({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={onClick}
      className={cn(
        "inline-flex h-f34 shrink-0 items-center gap-f8 whitespace-nowrap rounded-full px-f13 text-sm",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on
          ? "bg-primary-bg font-semibold text-tone-info-fg"
          : "text-text-secondary hover:bg-surface-2 hover:text-text-primary",
      )}
    >
      {children}
    </button>
  );
}

function PageNameDialog({
  name,
  onClose,
  onSubmit,
}: {
  name: string | null;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const { t } = useTranslation("reliability");
  const [value, setValue] = useState("");
  useEffect(() => {
    if (name != null) setValue(name);
  }, [name]);
  const valid = value.trim().length > 0;
  return (
    <Dialog open={name != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("rams.workspace.page.renameTitle")}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-f13"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onSubmit(value.trim());
          }}
        >
          <Input
            autoFocus
            value={value}
            aria-label={t("rams.workspace.page.name")}
            onChange={(e) => setValue(e.target.value)}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="h-f34 rounded-full"
              onClick={onClose}
            >
              {t("rams.workspace.page.cancel")}
            </Button>
            <Button type="submit" className="h-f34 rounded-full" disabled={!valid}>
              {t("rams.workspace.page.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function StudyWorkspace({
  study,
  editable,
  active,
  onActive: setActive,
  renderDocument,
  badges,
}: {
  study: ReliabilityStudy;
  editable: boolean;
  active: WsTab;
  onActive: (t: WsTab) => void;
  renderDocument: (d: DocKey) => ReactNode;
  /** Counts shown next to a document in the Document menu. */
  badges: Partial<Record<DocKey, number>>;
}) {
  const { t } = useTranslation("reliability");
  const navigate = useNavigate();
  const labels = useMemo(
    () => ({
      page: t("rams.workspace.defaults.page", { n: 1 }),
      input: t("rams.workspace.kind.input"),
      output: t("rams.workspace.kind.output"),
    }),
    [t],
  );
  const ws = useRbdWorkspace(study.id, editable, labels);
  const { doc, page, selection, calc } = ws;
  const ftActive = active.kind === "model" && active.key === "fta";
  // The fault tree loads when its tab is first opened and stays loaded after.
  const [ftOpened, setFtOpened] = useState(ftActive);
  useEffect(() => {
    if (ftActive) setFtOpened(true);
  }, [ftActive]);
  const ft = useFtWorkspace(study.id, editable, ws.mission, ftOpened);
  const markovActive = active.kind === "model" && active.key === "markov";
  // The Markov chain loads when its tab is first opened and stays loaded after.
  const [mkOpened, setMkOpened] = useState(markovActive);
  useEffect(() => {
    if (markovActive) setMkOpened(true);
  }, [markovActive]);
  const { can } = useRamsRight();
  const mk = useMarkovWorkspace(study.id, editable, editable && can(P.RAM_ANALYZE), mkOpened);
  const silActive = active.kind === "model" && active.key === "sil";
  // The safety function loads when its tab is first opened and stays loaded after.
  const [silOpened, setSilOpened] = useState(silActive);
  useEffect(() => {
    if (silActive) setSilOpened(true);
  }, [silActive]);
  const silNames = useMemo(
    () => ({
      sensors: t("rams.sil.defaults.sensors"),
      logic: t("rams.sil.defaults.logic"),
      finals: t("rams.sil.defaults.finals"),
    }),
    [t],
  );
  const sil = useSilWorkspace(
    study.id,
    editable,
    editable && can(P.RAM_ANALYZE),
    silOpened,
    silNames,
  );
  /** A function that cannot be saved yet is dropped when leaving the screen. */
  const silAtRisk = editable && sil.saveState === "dirty" && !sil.savable;
  /** A model that cannot be saved yet is dropped when leaving the screen. */
  const mkAtRisk = editable && mk.saveState === "dirty" && !mk.savable;
  const petriActive = active.kind === "model" && active.key === "petri";
  // The redundancy net loads when its tab is first opened and stays loaded after.
  const [ptOpened, setPtOpened] = useState(petriActive);
  useEffect(() => {
    if (petriActive) setPtOpened(true);
  }, [petriActive]);
  const pt = usePetriWorkspace(
    study.id,
    editable,
    editable && can(P.RAM_ANALYZE),
    ptOpened,
    studyPeriodHours(study.period_start, study.period_end),
  );
  /** A simulation that cannot be saved yet (incomplete, or to run again) is dropped when leaving. */
  const ptAtRisk = editable && pt.saveState === "dirty" && !pt.savable;
  /** An incomplete tree is not saved: leaving the screen would drop what was drawn since. */
  const ftAtRisk = editable && ft.saveState === "dirty" && !ft.complete;
  const [ftTool, setFtTool] = useState<FtTool>("select");
  const { formatP } = useFtFormat();
  const [tool, setTool] = useState<Tool>("select");
  const [fitSignal, setFitSignal] = useState(0);
  const [zoomSignal, setZoomSignal] = useState({ step: 1, n: 0 });
  const [hint, setHint] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showHint = useCallback((text: string) => {
    setHint(text);
    if (hintTimer.current) clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setHint(null), 4000);
  }, []);
  useEffect(
    () => () => {
      if (hintTimer.current) clearTimeout(hintTimer.current);
    },
    [],
  );
  const docCanvasKey =
    active.kind === "doc" && GRIF_DOCS.has(active.key) ? docLayoutKey(study.id, active.key) : null;
  const docHistory = useDocHistory(docCanvasKey);
  const docWorkspace = useMemo(
    () => ({ fitSignal, zoomSignal, hint, onHint: showHint }),
    [fitSignal, zoomSignal, hint, showHint],
  );

  const openRename = (id: string) =>
    setRenaming({ id, name: doc.pages.find((p) => p.id === id)?.name ?? "" });

  const equipment = ws.model?.equipment ?? [];
  const missionOk = ws.mission != null && Number.isFinite(ws.mission) && ws.mission > 0;
  const blocks = blocksOf(doc);
  const rbdActive = active.kind === "model" && active.key === "rbd";
  const advancedActive = active.kind === "model" && active.key === "advanced";
  // The Advanced tools run on the diagram as it is on the canvas now, not on the saved one; they
  // live in memory here so that a switch of tab keeps them (nothing of them is saved).
  const advRbd = useMemo(
    () => (ws.spec.issues.length > 0 || blocks.length === 0 ? null : cleanSpec(ws.spec.spec)),
    [ws.spec, blocks.length],
  );
  const adv = useAdvancedWorkspace({
    studyId: study.id,
    editable,
    rbd: advRbd,
    mission: ws.mission,
    equipment,
  });
  // The result blocks join the drawing on the first calculation: fit the view to show them.
  const advWidgets = adv.layout.widgets.length;
  const advHadWidgets = useRef(false);
  useEffect(() => {
    if (advWidgets > 0 && !advHadWidgets.current) setFitSignal((n) => n + 1);
    advHadWidgets.current = advWidgets > 0;
  }, [advWidgets]);

  // ── Actions ────────────────────────────────────────────────────────────────────────────────
  /** Leaving the diagram saves what is not yet saved, so the other tabs read the last state. */
  const onActive = (next: WsTab) => {
    if (ws.saveState === "dirty") void ws.save();
    if (ft.saveState === "dirty") void ft.save();
    if (mk.saveState === "dirty") void mk.save();
    if (sil.saveState === "dirty") void sil.save();
    if (pt.saveState === "dirty") void pt.save();
    setActive(next);
  };
  const goDoc = (d: DocKey) => onActive({ kind: "doc", key: d });
  const goRbd = () => onActive({ kind: "model", key: "rbd" });

  const newPage = useCallback(() => {
    let id = "";
    ws.edit((d) => {
      const r = addPage(
        d,
        t("rams.workspace.defaults.page", { n: d.pages.length + 1 }),
        labels.input,
        labels.output,
      );
      id = r.id;
      return r.doc;
    });
    queueMicrotask(() => id && ws.setPage(id));
  }, [ws, t, labels]);

  const selectAll = () => {
    const ids = [
      ...doc.nodes.filter((n) => n.page === page).map((n) => n.id),
      ...doc.edges.filter((e) => e.page === page).map((e) => e.id),
      ...doc.ccf.filter((g) => g.page === page).map((g) => g.id),
      ...doc.texts.filter((x) => x.page === page).map((x) => x.id),
      ...doc.charts.filter((c) => c.page === page).map((c) => c.id),
    ];
    ws.select(ids);
  };

  const place = (kind: "vote" | "subsystem") => {
    const at = freeSpot(doc, page);
    let id = "";
    ws.edit((d) => {
      const r = addNode(
        d,
        page,
        kind,
        at.x,
        at.y,
        kind === "vote"
          ? t("rams.workspace.defaults.vote")
          : t("rams.workspace.defaults.subsystem"),
      );
      id = r.id;
      return r.doc;
    });
    queueMicrotask(() => id && ws.select([id]));
  };

  const selectedBlocks = selection.filter((id) =>
    doc.nodes.some((n) => n.id === id && n.kind === "block"),
  );
  const ccfOfSelection = doc.ccf.filter(
    (g) => selection.includes(g.id) || g.members.some((m) => selection.includes(m)),
  );

  const fromEquipment = () => {
    const fit = ws.model?.fit ?? null;
    const root = "s1";
    const nodes: RbdNode[] = study.assets.map((a, i) => ({
      id: `b${i + 1}`,
      label: a.asset_code,
      node_type: "block" as const,
      children: [],
      k: null,
      source: fit
        ? ({ kind: "study_fit" } as const)
        : ({ kind: "equipment_history", equipment_id: a.equipment_id } as const),
      group: a.class_name,
      mttr_hours: equipment.find((e) => e.equipment_id === a.equipment_id)?.mttr_hours ?? null,
    }));
    ws.edit(() =>
      docFromSpec(
        {
          root_id: root,
          nodes: [
            {
              id: root,
              label: t("rams.workspace.defaults.system"),
              // Series: the line stops when any of its machines stops; the analyst moves
              // machines that back each other up into a branch.
              node_type: "series",
              children: nodes.map((n) => n.id),
              k: null,
              source: null,
              group: null,
              mttr_hours: null,
            },
            ...nodes,
          ],
        },
        labels,
      ),
    );
    setFitSignal((n) => n + 1);
  };

  /** Calculates, and puts the U(t) chart on the page the first time, as the result view. */
  const runCalculation = async () => {
    // The chart is added before the calculation: an edit marks the result as out of date.
    if (editable && doc.charts.length === 0) {
      ws.edit((d) => {
        const b = pageBounds(d, page);
        return addChart(d, page, b ? b.x0 : 0, b ? b.y1 + 55 : 210).doc;
      });
      setFitSignal((n) => n + 1);
    }
    await ws.calculate();
  };

  const calculateDisabled = ws.calcStatus === "running" || !missionOk || ws.issues.length > 0;

  const rbdActions: MenuActions = {
    editable,
    save: () => void ws.save(),
    saveDisabled: ws.saveState === "saved" || ws.saveState === "saving" || !missionOk,
    back: () => navigate(RAMS_PATH.studies),
    undo: ws.undo,
    redo: ws.redo,
    canUndo: ws.canUndo,
    canRedo: ws.canRedo,
    selectAll,
    deleteSelection: () => {
      ws.edit((d) => removeItems(d, selection));
      ws.select([]);
    },
    hasSelection: selection.length > 0,
    openDocument: goDoc,
    addPage: newPage,
    renamePage: () => openRename(page),
    removePage: () => ws.edit((d) => removePage(d, page)),
    canRemovePage: doc.pages[0]?.id !== page,
    fit: () => setFitSignal((n) => n + 1),
    zoom: (step) => setZoomSignal((z) => ({ step, n: z.n + 1 })),
    addVote: () => place("vote"),
    addSubsystem: () => place("subsystem"),
    groupSelection: () => {
      let id = "";
      ws.edit((d) => {
        const r = addCcf(d, selectedBlocks, t("rams.workspace.ccf.defaultName"));
        if (!r) return d;
        id = r.id;
        return r.doc;
      });
      queueMicrotask(() => id && ws.select([id]));
    },
    canGroup: selectedBlocks.length >= 2,
    ungroup: () => {
      const ids = ccfOfSelection.map((g) => g.id);
      ws.edit((d) => ({ ...d, ccf: d.ccf.filter((g) => !ids.includes(g.id)) }));
    },
    canUngroup: ccfOfSelection.length > 0,
    fromEquipment,
    canFromEquipment: blocks.length === 0 && study.assets.length > 0,
    calculate: () => {
      goRbd();
      void runCalculation();
    },
    calculateDisabled,
    calculating: ws.calcStatus === "running",
    documents: ALL_DOCS,
    badges,
  };

  // ── Fault tree ─────────────────────────────────────────────────────────────────────────────
  const gateText = (n: FtNode) =>
    n.node_type === "and"
      ? t("rams.system.and")
      : n.node_type === "vote"
        ? t("rams.system.kOfN", { k: n.k != null ? String(n.k) : "?", n: n.inputs.length })
        : n.node_type === "inhibit"
          ? t("rams.system.inhibit")
          : t("rams.system.or");

  /** Puts the result blocks on the canvas the first time, as the result view. */
  const runFtCalculation = async () => {
    if (editable && ft.hasTree && ft.doc.layout.widgets.length === 0) {
      ft.edit((d) => {
        const at = freeSpotRight(d.layout);
        const a = addWidget(d.layout, "result", at.x, at.y);
        const b = addWidget(a.layout, "cutsets", at.x, at.y + 6 * 21);
        return { ...d, layout: b.layout };
      });
      setFitSignal((n) => n + 1);
    }
    await ft.calculate();
  };

  const placeFt = (kind: FtTool, at: FtPoint) => {
    // Without a tree the canvas offers to create one first.
    if (!ft.hasTree) return;
    if (kind === "text") {
      let id = "";
      ft.edit((d) => {
        const r = addFtText(d.layout, at.x, at.y, t("rams.workspace.ft.defaults.text"));
        id = r.id;
        return { ...d, layout: r.layout };
      });
      queueMicrotask(() => id && ft.select([id]));
    } else if (kind === "result" || kind === "cutsets" || kind === "importance") {
      let id = "";
      ft.edit((d) => {
        const r = addWidget(d.layout, kind, at.x, at.y);
        id = r.id;
        return { ...d, layout: r.layout };
      });
      queueMicrotask(() => id && ft.select([id]));
    } else if (kind !== "select" && kind !== "link") {
      const id = newFtId(kind === "basic" ? "e" : "g", ft.doc.spec);
      const fit = (ft.model ?? ws.model)?.fit ?? null;
      const node: FtNode =
        kind === "basic"
          ? {
              id,
              label: t("rams.system.newEvent"),
              node_type: "basic",
              inputs: [],
              source: defaultSource(
                fit ? "study_fit" : "probability",
                (ft.model ?? ws.model)?.equipment ?? [],
              ),
            }
          : {
              id,
              label: t("rams.system.newGate"),
              node_type: kind,
              inputs: [],
              source: null,
              ...(kind === "vote" ? { k: null } : {}),
            };
      // A gate that is selected takes the new element as its input.
      const only = ft.selection.length === 1 ? ft.selection[0] : undefined;
      const parent =
        only && ft.doc.spec.nodes.some((n) => n.id === only && n.node_type !== "basic")
          ? only
          : undefined;
      ft.edit((d) => addNodeAt(d, node, at, parent));
      queueMicrotask(() => ft.select([id]));
    }
  };

  const ftActions: MenuActions = {
    ...rbdActions,
    save: () => void ft.save(),
    saveDisabled:
      ft.saveState === "saved" || ft.saveState === "saving" || !missionOk || !ft.complete,
    undo: ft.undo,
    redo: ft.redo,
    canUndo: ft.canUndo,
    canRedo: ft.canRedo,
    selectAll: () =>
      ft.select([
        ...ft.doc.spec.nodes.map((n) => n.id),
        ...ft.doc.layout.widgets.map((w) => w.id),
        ...ft.doc.layout.texts.map((x) => x.id),
      ]),
    deleteSelection: () => {
      ft.edit((d) => removeSelection(d, ft.selection));
      ft.select([]);
    },
    hasSelection: ft.selection.length > 0,
    calculate: () => void runFtCalculation(),
    calculateDisabled: ft.calcStatus === "running" || !missionOk || !ft.hasTree,
    calculating: ft.calcStatus === "running",
    fta: { relayout: ft.relayout },
  };

  // ── Markov chain ───────────────────────────────────────────────────────────────────────────
  /** Puts the result blocks under the chain the first time, as the result view. */
  const runMarkovCalculation = () => {
    if (editable && mk.chain && mk.layout.widgets.length === 0) {
      const size = () => ({ w: MK_NODE_W, h: MK_NODE_H });
      const at = freeSpotBelow(mk.layout, size);
      mk.edit((d) => {
        const a = addLayoutWidget(d, "result", at);
        return addLayoutWidget(a.draft, "states", {
          x: at.x + MK_WIDGETS.result.size.w + GRID,
          y: at.y,
        }).draft;
      });
      setFitSignal((n) => n + 1);
    }
    mk.calculate();
  };

  const markovActions: MenuActions = {
    ...rbdActions,
    save: () => void mk.save(),
    saveDisabled: mk.saveState === "saved" || mk.saveState === "saving" || !mk.savable,
    undo: mk.undo,
    redo: mk.redo,
    canUndo: mk.canUndo,
    canRedo: mk.canRedo,
    selectAll: () =>
      mk.select([
        ...(mk.chain?.states ?? []).map((s) => s.id),
        ...mk.layout.widgets.map((w) => w.id),
        ...mk.layout.texts.map((x) => x.id),
      ]),
    deleteSelection: () => {
      mk.edit((d) => removeMarkovItems(d, mk.selection));
      mk.select([]);
    },
    hasSelection: mk.selection.length > 0,
    calculate: runMarkovCalculation,
    calculateDisabled: !editable || mk.spec == null || mk.calcStatus === "running",
    calculating: mk.calcStatus === "running",
    fta: { relayout: mk.relayout, label: t("rams.workspace.mk.relayout") },
  };

  // ── Safety function (SIL) ──────────────────────────────────────────────────────────────────
  /** Puts the result cards under the chain the first time, as the result view. */
  const runSilCalculation = () => {
    if (editable && sil.layout.widgets.length === 0) {
      const at = freeSpotBelow(sil.layout, () => ({ w: SIL_NODE_W, h: SIL_NODE_H }));
      sil.edit((d) => {
        const a = addSilWidget(d, "result", at);
        return addSilWidget(a.draft, "details", {
          x: at.x + SIL_WIDGETS.result.size.w + GRID,
          y: at.y,
        }).draft;
      });
      setFitSignal((n) => n + 1);
    }
    sil.calculate();
  };

  const silActions: MenuActions = {
    ...rbdActions,
    save: () => void sil.save(),
    saveDisabled: sil.saveState === "saved" || sil.saveState === "saving" || !sil.savable,
    undo: sil.undo,
    redo: sil.redo,
    canUndo: sil.canUndo,
    canRedo: sil.canRedo,
    selectAll: () =>
      sil.select([
        "start",
        ...sil.draft.form.subsystems.map((s) => s.key),
        "end",
        ...sil.layout.widgets.map((w) => w.id),
        ...sil.layout.texts.map((x) => x.id),
      ]),
    deleteSelection: () => {
      sil.edit((d) => removeSilItems(d, sil.selection));
      sil.select([]);
    },
    hasSelection: sil.selection.length > 0,
    calculate: runSilCalculation,
    calculateDisabled: !editable || sil.input == null || sil.calcStatus === "running",
    calculating: sil.calcStatus === "running",
    fta: { relayout: sil.relayout, label: t("rams.workspace.sil.relayout") },
  };

  // ── Redundancy Petri net ───────────────────────────────────────────────────────────────────
  /** Puts the result cards under the net the first time, as the result view, then simulates. */
  const runPetriCalculation = () => {
    if (editable && pt.spec && pt.draft.layout.widgets.length === 0) {
      const places = new Set(pt.net.places.map((p) => p.id as string));
      const size = (id: string) =>
        places.has(id) ? { w: PT_PLACE_D, h: PT_PLACE_D } : { w: PT_TIMED_W, h: PT_BAR_H };
      const at = freeSpotBelow(pt.layout, size);
      pt.edit((d) => {
        const a = addPetriWidget(d, "result", at);
        return addPetriWidget(a.draft, "details", {
          x: at.x + PT_WIDGETS.result.size.w + GRID,
          y: at.y,
        }).draft;
      });
      setFitSignal((n) => n + 1);
    }
    void pt.calculate();
  };
  const petriCalculateDisabled = !editable || pt.spec == null || pt.calcStatus === "running";

  const petriActions: MenuActions = {
    ...rbdActions,
    save: () => void pt.save(),
    saveDisabled: pt.saveState === "saved" || pt.saveState === "saving" || !pt.savable,
    undo: pt.undo,
    redo: pt.redo,
    canUndo: pt.canUndo,
    canRedo: pt.canRedo,
    selectAll: () =>
      pt.select([
        ...netNodeIds(pt.net),
        ...pt.layout.widgets.map((w) => w.id),
        ...pt.layout.texts.map((x) => x.id),
      ]),
    deleteSelection: () => {
      pt.edit((d) => removePetriItems(d, pt.selection));
      pt.select([]);
    },
    hasSelection: pt.selection.length > 0,
    calculate: runPetriCalculation,
    calculateDisabled: petriCalculateDisabled,
    calculating: pt.calcStatus === "running",
    fta: { relayout: pt.relayout, label: t("rams.workspace.pt.relayout") },
  };
  /** A document canvas in front: the menu bar acts on its cards (undo, redo, select, delete). */
  const docActions: MenuActions = {
    ...rbdActions,
    ...docHistory,
    saveDisabled: true,
    docMode: true,
    // The fishbone editor has its own zoom controls; the other documents zoom their cards.
    viewOff: active.kind === "doc" && active.key === "ishikawa",
  };
  // ── Advanced tools ─────────────────────────────────────────────────────────────────────────
  const advancedActions: MenuActions = {
    ...rbdActions,
    save: () => undefined,
    // Nothing is saved: the workspace lives while the screen is open.
    saveDisabled: true,
    undo: adv.undo,
    redo: adv.redo,
    canUndo: adv.canUndo,
    canRedo: adv.canRedo,
    selectAll: adv.selectAll,
    deleteSelection: () => adv.removeItems(),
    hasSelection: adv.selection.length > 0,
    calculate: () => void adv.calculate(),
    calculateDisabled: adv.calcStatus === "running" || !adv.canCalculate,
    calculating: adv.calcStatus === "running",
    fta: { relayout: adv.relayout, label: t("rams.workspace.adv.relayout") },
  };
  const actions = ftActive
    ? ftActions
    : markovActive
      ? markovActions
      : silActive
        ? silActions
        : petriActive
          ? petriActions
          : advancedActive
            ? advancedActions
            : rbdActions;

  const ftProblemIds = useMemo(
    () => new Set((ft.result?.issues ?? []).map((i) => i.node_id)),
    [ft.result],
  );

  const ftStatus = (() => {
    const chips: ReactNode[] = [];
    if (!missionOk) {
      chips.push(
        <StatusChip key="m" tone="warning" label={t("rams.workspace.status.needMission")} />,
      );
    } else if (ft.calcStatus === "running") {
      chips.push(<StatusChip key="c" tone="info" label={t("rams.workspace.status.calculating")} />);
    } else if (ft.evalError != null) {
      chips.push(<StatusChip key="c" tone="danger" label={describeAppError(ft.evalError).title} />);
    } else if (ft.result && ft.result.issues.length > 0) {
      const issue = ft.result.issues[0];
      const node =
        ft.doc.spec.nodes.find((n) => n.id === issue?.node_id) ??
        (ft.doc.spec.ccf_groups ?? []).find((g) => g.id === issue?.node_id);
      chips.push(
        <StatusChip
          key="c"
          tone="warning"
          label={t(`rams.system.issue.${issue?.code ?? "invalid_value"}`, {
            node: node?.label ?? "",
          })}
        />,
      );
    } else if (ft.result && !ft.stale) {
      chips.push(<StatusChip key="c" tone="success" label={t("rams.workspace.status.done")} />);
    }
    if (ft.saveState === "saving") {
      chips.push(<StatusChip key="s" tone="neutral" label={t("rams.workspace.status.saving")} />);
    } else if (ft.saveState === "error") {
      chips.push(<StatusChip key="s" tone="danger" label={t("rams.workspace.status.saveError")} />);
    } else if (ft.hasTree && ft.saveState === "dirty" && !ft.complete && ft.evalError == null) {
      chips.push(
        <StatusChip key="s" tone="neutral" label={t("rams.workspace.ft.status.notSaved")} />,
      );
    }
    return <>{chips}</>;
  })();

  const renderFtWidget = (w: { kind: "result" | "cutsets" | "importance" }) => ({
    title: t(`rams.workspace.ft.widget.${w.kind}`),
    body: (
      <FtResultState spec={ft.doc.spec} result={ft.result} evalError={ft.evalError}>
        {(r) =>
          w.kind === "result" ? (
            <FtTopTile result={r} />
          ) : w.kind === "cutsets" ? (
            <FtCutSetsTable result={r} />
          ) : (
            <FtImportanceTable result={r} hasGroups={(ft.doc.spec.ccf_groups ?? []).length > 0} />
          )
        }
      </FtResultState>
    ),
  });

  const ftEmpty = !ft.hasTree ? (
    <div className="pointer-events-auto grid max-w-[377px] justify-items-center gap-f13 rounded-card border border-surface-border bg-surface-1 p-f21 text-center shadow-card">
      <p className="m-0 text-sm font-semibold text-text-primary">{t("rams.system.noFtaTitle")}</p>
      <p className="m-0 text-sm text-text-secondary">{t("rams.system.noFtaBody")}</p>
      {editable ? (
        <Button
          className="h-f34 rounded-full px-f21"
          onClick={() => ft.createTree(t("rams.system.newTop"))}
        >
          {t("rams.system.startFta")}
        </Button>
      ) : null}
    </div>
  ) : null;

  const ftPane =
    ft.loading || (ftOpened && ft.model == null && ft.error == null) ? (
      <LoadingState />
    ) : ft.error != null && ft.model == null ? (
      <ErrorState error={ft.error} />
    ) : (
      <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
        <FtPalette tool={ftTool} onTool={setFtTool} editable={editable} />
        <FtCanvas
          doc={ft.doc}
          selection={ft.selection}
          tool={ftTool}
          editable={editable}
          result={ft.result}
          stale={ft.stale}
          problemIds={ftProblemIds}
          gateText={gateText}
          topLabel={t("rams.system.topEvent")}
          nodeAria={(label, p) => t("rams.system.selectEvent", { label, p })}
          formatP={formatP}
          onSelect={ft.select}
          onEdit={ft.edit}
          onTool={setFtTool}
          onPlace={placeFt}
          onUndo={ft.undo}
          onRedo={ft.redo}
          status={ftStatus}
          empty={ftEmpty}
          fitSignal={fitSignal}
          zoomSignal={zoomSignal}
          renderWidget={renderFtWidget}
          closeLabel={t("rams.workspace.ft.close")}
          canvasLabel={t("rams.workspace.ft.canvas")}
        />
        <FtPanel
          ft={ft}
          mission={ws.mission}
          onMission={ws.setMission}
          editable={editable}
          equipment={(ft.model ?? ws.model)?.equipment ?? []}
          fit={(ft.model ?? ws.model)?.fit ?? null}
          gateText={gateText}
        />
      </div>
    );

  // ── Canvas overlays ────────────────────────────────────────────────────────────────────────
  const problemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const i of ws.issues) if (i.node_id) ids.add(i.node_id);
    for (const i of calc?.exact.issues ?? []) ids.add(i.node_id);
    return ids;
  }, [ws.issues, calc]);

  const status = (() => {
    const chips: ReactNode[] = [];
    const first = ws.issues[0];
    if (!missionOk) {
      chips.push(
        <StatusChip key="m" tone="warning" label={t("rams.workspace.status.needMission")} />,
      );
    }
    if (first) {
      const node = first.node_id ? doc.nodes.find((n) => n.id === first.node_id) : undefined;
      chips.push(
        <StatusChip
          key="i"
          tone="warning"
          label={t(`rams.workspace.issue.${first.code}`, { node: node?.label ?? "" })}
        />,
      );
    } else if (ws.calcStatus === "running") {
      chips.push(<StatusChip key="c" tone="info" label={t("rams.workspace.status.calculating")} />);
    } else if (ws.calcStatus === "error") {
      chips.push(<StatusChip key="c" tone="danger" label={describeAppError(ws.calcError).title} />);
    } else if (calc && calc.exact.issues.length > 0) {
      const issue = calc.exact.issues[0];
      const node = issue ? doc.nodes.find((n) => n.id === issue.node_id) : undefined;
      chips.push(
        <StatusChip
          key="c"
          tone="warning"
          label={t(`rams.system.issue.${issue?.code ?? "invalid_value"}`, {
            node: node?.label ?? issue?.node_id ?? "",
          })}
        />,
      );
    } else if (calc && !ws.stale) {
      chips.push(<StatusChip key="c" tone="success" label={t("rams.workspace.status.done")} />);
    } else if (calc) {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.stale")} />);
    } else {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.never")} />);
    }
    if (ws.saveState === "saving") {
      chips.push(<StatusChip key="s" tone="neutral" label={t("rams.workspace.status.saving")} />);
    } else if (ws.saveState === "error") {
      chips.push(<StatusChip key="s" tone="danger" label={t("rams.workspace.status.saveError")} />);
    }
    return <>{chips}</>;
  })();

  const emptyOverlay = (
    <div className="pointer-events-auto grid max-w-[377px] justify-items-center gap-f13 rounded-card border border-surface-border bg-surface-1 p-f21 text-center shadow-card">
      <p className="m-0 text-sm text-text-secondary">{t("rams.workspace.empty.body")}</p>
      {editable && study.assets.length > 0 ? (
        <Button className="h-f34 rounded-full px-f21" onClick={fromEquipment}>
          {t("rams.workspace.empty.fromEquipment")}
        </Button>
      ) : null}
    </div>
  );

  // ── Panes ──────────────────────────────────────────────────────────────────────────────────
  const rbdPane = ws.loading ? (
    <LoadingState />
  ) : ws.error != null && ws.model == null ? (
    <ErrorState error={ws.error} />
  ) : (
    <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
      <WorkspacePalette tool={tool} onTool={setTool} editable={editable} />
      <RbdCanvas
        doc={doc}
        page={page}
        selection={selection}
        tool={tool}
        editable={editable}
        calc={calc}
        stale={ws.stale}
        problemIds={problemIds}
        lawLabel={(n) => lawLabel(n, doc, equipment, t)}
        onSelect={ws.select}
        onEdit={ws.edit}
        onTool={setTool}
        onPage={ws.setPage}
        onAddPage={newPage}
        onUndo={ws.undo}
        onRedo={ws.redo}
        status={status}
        empty={blocks.length === 0 ? emptyOverlay : null}
        labels={{
          block: t("rams.workspace.defaults.block"),
          subsystem: t("rams.workspace.defaults.subsystem"),
          text: t("rams.workspace.defaults.text"),
          inLabel: labels.input,
          outLabel: labels.output,
          vote: t("rams.workspace.defaults.vote"),
        }}
        hint={hint}
        onHint={showHint}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        onRenamePage={openRename}
      />
      <WorkspacePanel ws={ws} study={study} editable={editable} onOpenDocument={goDoc} />
    </div>
  );

  let pane: ReactNode;
  if (active.kind === "doc" && GRIF_DOCS.has(active.key)) {
    pane = (
      <DocWorkspaceContext.Provider value={docWorkspace}>
        {renderDocument(active.key)}
      </DocWorkspaceContext.Provider>
    );
  } else if (active.kind === "doc") {
    pane = <div className="min-h-0 flex-1 overflow-auto p-4">{renderDocument(active.key)}</div>;
  } else if (active.key === "rbd") {
    pane = rbdPane;
  } else if (active.key === "fta") {
    pane = ftPane;
  } else if (active.key === "markov") {
    pane = (
      <MarkovPane
        mk={mk}
        editable={editable}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        hint={hint}
        onHint={showHint}
      />
    );
  } else if (active.key === "sil") {
    pane = (
      <SilPane
        sil={sil}
        editable={editable}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        hint={hint}
        onHint={showHint}
      />
    );
  } else if (active.key === "petri") {
    pane = (
      <PetriPane
        pt={pt}
        editable={editable}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        onCalculate={runPetriCalculation}
        calculateDisabled={petriCalculateDisabled}
      />
    );
  } else if (active.key === "advanced") {
    pane = (
      <AdvancedPane
        adv={adv}
        editable={editable}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        hint={hint}
        onHint={showHint}
        onOpenRbd={goRbd}
      />
    );
  } else {
    pane = (
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <StudySystemStep study={study} editable={editable} only={active.key} />
      </div>
    );
  }

  const extraDocs = ALL_DOCS.filter(
    (d) => !MAIN_DOCS.includes(d) && active.kind === "doc" && active.key === d,
  );

  return (
    <div className="flex min-h-[610px] min-w-0 flex-1 flex-col">
      <UnsavedChangesGuard
        when={ftAtRisk}
        title={t("rams.workspace.ft.leave.title")}
        description={t("rams.workspace.ft.leave.body")}
        confirmLabel={t("rams.workspace.ft.leave.confirm")}
      />
      <UnsavedChangesGuard
        when={mkAtRisk}
        title={t("rams.workspace.mk.leave.title")}
        description={t("rams.workspace.mk.leave.body")}
        confirmLabel={t("rams.workspace.mk.leave.confirm")}
      />
      <UnsavedChangesGuard
        when={silAtRisk}
        title={t("rams.workspace.sil.leave.title")}
        description={t("rams.workspace.sil.leave.body")}
        confirmLabel={t("rams.workspace.sil.leave.confirm")}
      />
      <UnsavedChangesGuard
        when={ptAtRisk}
        title={t("rams.workspace.pt.leave.title")}
        description={t("rams.workspace.pt.leave.body")}
        confirmLabel={t("rams.workspace.pt.leave.confirm")}
      />
      <WorkspaceMenuBar a={docCanvasKey ? docActions : actions} />
      <div className="flex min-h-f55 shrink-0 flex-wrap items-center gap-x-f21 gap-y-f5 overflow-x-auto py-f5 border-b border-surface-border bg-surface-1 px-f13">
        <TabGroup label={t("rams.workspace.tabs.models")}>
          {MODELS.map((m) => (
            <TabButton
              key={m.key}
              on={active.kind === "model" && active.key === m.key}
              onClick={() => onActive({ kind: "model", key: m.key })}
            >
              {t(`rams.workspace.model.${m.key}`)}
              {m.soon ? (
                <span className="inline-flex h-f21 items-center rounded-chip bg-surface-3 px-f8 text-xs font-medium text-text-secondary">
                  {t("rams.workspace.soon.chip")}
                </span>
              ) : null}
            </TabButton>
          ))}
        </TabGroup>
        <TabGroup label={t("rams.workspace.tabs.documents")}>
          {[...MAIN_DOCS, ...extraDocs].map((d) => (
            <TabButton
              key={d}
              on={active.kind === "doc" && active.key === d}
              onClick={() => goDoc(d)}
            >
              {t(`rams.workspace.doc.${d}`)}
            </TabButton>
          ))}
        </TabGroup>
      </div>
      {pane}
      <PageNameDialog
        name={rbdActive && renaming ? renaming.name : null}
        onClose={() => setRenaming(null)}
        onSubmit={(name) => {
          if (renaming) ws.edit((d) => renamePage(d, renaming.id, name));
          setRenaming(null);
        }}
      />
    </div>
  );
}
