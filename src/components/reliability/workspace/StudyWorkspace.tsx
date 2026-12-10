/**
 * The modelling workspace of a reliability study (replaces the step-by-step tabs): menu bar with
 * Σ Calculate, the model tabs (RBD diagram, fault tree, advanced tools, SIL) and the document
 * tabs (life data, FMECA, RCM, and the study's data, Ishikawa and decisions). The RBD diagram is
 * a canvas with its palette on the left and its grids and element form on the right; the other
 * tabs host the screens that already existed, unchanged.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { RAMS_PATH } from "@/components/reliability/rams-nav";
import { StudySystemStep } from "@/components/reliability/study/StudySystemStep";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import type { RbdNode } from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { RbdCanvas } from "./RbdCanvas";
import { type MenuActions, WorkspaceMenuBar } from "./WorkspaceMenuBar";
import { WorkspacePalette, type Tool } from "./WorkspacePalette";
import { WorkspacePanel } from "./WorkspacePanel";
import {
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
import { useRbdWorkspace } from "./useRbdWorkspace";

export type DocKey = "life" | "fmeca" | "rcm" | "data" | "ishikawa" | "decisions";
export type ModelKey = "rbd" | "fta" | "markov" | "petri" | "advanced" | "sil";
export type WsTab = { kind: "model"; key: ModelKey } | { kind: "doc"; key: DocKey };

/** Documents that have a tab of their own; the others open from the Document menu. */
const MAIN_DOCS: readonly DocKey[] = ["life", "fmeca", "rcm"];
const ALL_DOCS: readonly DocKey[] = ["life", "fmeca", "rcm", "data", "ishikawa", "decisions"];
const MODELS: readonly { key: ModelKey; soon?: boolean }[] = [
  { key: "rbd" },
  { key: "fta" },
  { key: "markov" },
  { key: "petri" },
  { key: "advanced" },
  { key: "sil", soon: true },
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

  const openRename = (id: string) =>
    setRenaming({ id, name: doc.pages.find((p) => p.id === id)?.name ?? "" });

  const equipment = ws.model?.equipment ?? [];
  const missionOk = ws.mission != null && Number.isFinite(ws.mission) && ws.mission > 0;
  const blocks = blocksOf(doc);
  const rbdActive = active.kind === "model" && active.key === "rbd";

  // ── Actions ────────────────────────────────────────────────────────────────────────────────
  /** Leaving the diagram saves what is not yet saved, so the other tabs read the last state. */
  const onActive = (next: WsTab) => {
    if (ws.saveState === "dirty") void ws.save();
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

  const actions: MenuActions = {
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
  if (active.kind === "doc") {
    pane = <div className="min-h-0 flex-1 overflow-auto p-4">{renderDocument(active.key)}</div>;
  } else if (active.key === "rbd") {
    pane = rbdPane;
  } else if (active.key === "sil") {
    pane = (
      <div className="grid flex-1 place-items-center p-4">
        <EmptyState
          title={t("rams.workspace.soon.title")}
          description={t("rams.workspace.soon.body")}
        />
      </div>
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
      <WorkspaceMenuBar a={actions} />
      <div className="flex min-h-f55 shrink-0 items-center gap-f21 overflow-x-auto border-b border-surface-border bg-surface-1 px-f13">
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
