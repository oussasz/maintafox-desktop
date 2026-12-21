/**
 * The SIL tab of the study workspace: palette on the left, the safety function drawn as a chain
 * (start, one box per subsystem, end) with its result cards under it, and the tabs and the
 * selection's form on the right.
 */
import { type ReactNode, useMemo, useState } from "react";

import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { newSubsystem, subsystemProblems } from "@/components/reliability/study/sil-defaults";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusChip } from "@/components/ui/status-chip";
import { describeAppError } from "@/lib/app-error";
import { P } from "@shared/rbac/permissions.generated";

import { GraphCanvas, type GraphEdgeView, type GraphNodeView } from "./GraphCanvas";
import { SilPalette, type SilTool } from "./SilPalette";
import { SilPanel } from "./SilPanel";
import { type GPoint, itemIds } from "./graph-layout";
import { newId } from "./rbd-doc";
import {
  SIL_END,
  SIL_NODE_H,
  SIL_NODE_W,
  SIL_START,
  SIL_TERMINAL_H,
  SIL_TERMINAL_W,
  SIL_WIDGETS,
  type SilWidgetKind,
  addLayoutText,
  addLayoutWidget,
  addSubsystem,
  chainEdges,
  moveLayoutItems,
  removeItems,
  resizeLayoutWidget,
} from "./sil-doc";
import {
  SilCurve,
  SilNotes,
  SilSubsystemsTable,
  SilSummary,
  hasSilCurve,
  useSilText,
} from "./sil-parts";
import type { SilWorkspace } from "./useSilWorkspace";

export function SilPane({
  sil,
  editable,
  fitSignal,
  zoomSignal,
  hint,
  onHint,
}: {
  sil: SilWorkspace;
  editable: boolean;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  hint: string | null;
  onHint: (text: string) => void;
}) {
  const { t, sci } = useSilText();
  const { can } = useRamsRight();
  const [tool, setTool] = useState<SilTool>("select");
  const { draft, layout, selection, result, edit, select } = sil;
  const subs = draft.form.subsystems;

  const nodes: GraphNodeView[] = useMemo(() => {
    // The result describes these subsystems only while their number is the same.
    const rows = result && result.subsystems.length === subs.length ? result : null;
    const low = result?.demand_mode === "low";
    const mid = subs.map((s, i): GraphNodeView => {
      const name = s.name.trim() || t("rams.sil.unnamed");
      const voting = t("rams.sil.voting", { m: s.m, n: s.n });
      const r = rows?.subsystems[i];
      const share = r ? sci(low ? r.pfd_avg : r.pfh) : null;
      return {
        id: s.key,
        w: SIL_NODE_W,
        h: SIL_NODE_H,
        shape: "rect",
        // A box whose data is incomplete or out of range is marked on the canvas.
        tone: subsystemProblems(s, draft.form.missionHours).length > 0 ? "down" : "neutral",
        title: name,
        subtitle: share ? `${voting} · ${share}` : voting,
        aria: `${name} — ${voting}`,
      };
    });
    const terminal = (id: string, label: string): GraphNodeView => ({
      id,
      w: SIL_TERMINAL_W,
      h: SIL_TERMINAL_H,
      shape: "bar",
      tone: "neutral",
      title: label,
      aria: label,
    });
    return [
      terminal(SIL_START, t("rams.workspace.kind.input")),
      ...mid,
      terminal(SIL_END, t("rams.workspace.kind.output")),
    ];
    // sci changes with the language; t is stable per language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subs, result, t, draft.form.missionHours]);

  const edges: GraphEdgeView[] = useMemo(
    () => chainEdges(subs.map((s) => s.key)).map((e) => ({ ...e, tone: "neutral" as const })),
    [subs],
  );

  const onPlace = (k: string, at: GPoint) => {
    if (k === "subsystem") {
      const sub = newSubsystem(t("rams.sil.defaults.subsystem", { n: subs.length + 1 }));
      if (!addSubsystem(draft, sub, at)) return onHint(t("rams.workspace.sil.maxSubsystems"));
      edit((d) => addSubsystem(d, sub, at)?.draft ?? d);
      select([sub.key]);
    } else if (k === "text" || k === "result" || k === "curve" || k === "details") {
      const id = newId("w", itemIds(draft.layout));
      edit((d) =>
        k === "text"
          ? addLayoutText(d, at, t("rams.workspace.ft.defaults.text"), id).draft
          : addLayoutWidget(d, k, at, id).draft,
      );
      select([id]);
    }
  };

  // ── Status ────────────────────────────────────────────────────────────────────────────────
  const status = (() => {
    const chips: ReactNode[] = [];
    if (editable && !sil.input) {
      chips.push(
        <StatusChip key="i" tone="warning" label={t("rams.workspace.sil.status.needFunction")} />,
      );
    } else if (sil.calcStatus === "running") {
      chips.push(<StatusChip key="c" tone="info" label={t("rams.workspace.status.calculating")} />);
    } else if (sil.evalError != null) {
      chips.push(
        <StatusChip key="c" tone="danger" label={describeAppError(sil.evalError).title} />,
      );
    } else if (result && sil.stale) {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.stale")} />);
    } else if (result) {
      chips.push(<StatusChip key="c" tone="success" label={t("rams.workspace.status.done")} />);
    }
    if (sil.saveState === "saving") {
      chips.push(<StatusChip key="s" tone="neutral" label={t("rams.workspace.status.saving")} />);
    } else if (sil.saveState === "error") {
      chips.push(<StatusChip key="s" tone="danger" label={t("rams.workspace.status.saveError")} />);
    } else if (editable && sil.saveState === "dirty" && sil.input && !sil.savable) {
      chips.push(
        <StatusChip
          key="s"
          tone="neutral"
          label={t(
            can(P.RAM_ANALYZE)
              ? "rams.workspace.sil.status.notSaved"
              : "rams.workspace.sil.status.notAllowed",
          )}
        />,
      );
    }
    return <>{chips}</>;
  })();

  if (sil.loading || (sil.model == null && sil.error == null)) return <LoadingState />;
  if (sil.error != null && sil.model == null) return <ErrorState error={sil.error} />;
  if (!editable && !sil.saved && sil.model != null) {
    return (
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <EmptyState title={t("rams.sil.noneTitle")} description={t("rams.sil.noneBody")} />
      </div>
    );
  }

  const noResult = (
    <p className="m-0 text-sm text-text-muted">{t("rams.workspace.sil.noResult")}</p>
  );
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
      <SilPalette tool={tool} onTool={setTool} editable={editable} />
      <GraphCanvas<SilWidgetKind>
        layout={layout}
        specs={SIL_WIDGETS}
        nodes={nodes}
        edges={edges}
        selection={selection}
        tool={tool}
        editable={editable}
        stale={sil.stale}
        onSelect={select}
        onMove={(ids, dx, dy) => edit((d) => moveLayoutItems(d, ids, dx, dy))}
        onResize={(id, w, h) => edit((d) => resizeLayoutWidget(d, id, w, h))}
        onRemove={(ids) => {
          edit((d) => removeItems(d, ids));
          select([]);
        }}
        onLink={() => undefined}
        onPlace={onPlace}
        onTool={(k) => setTool(k as SilTool)}
        onUndo={sil.undo}
        onRedo={sil.redo}
        status={status}
        empty={null}
        hint={hint}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        renderWidget={(w) => ({
          title: t(`rams.workspace.sil.widget.${w.kind}`),
          body: !result ? (
            noResult
          ) : w.kind === "result" ? (
            <SilSummary result={result} />
          ) : w.kind === "curve" ? (
            hasSilCurve(result) ? (
              <SilCurve result={result} />
            ) : (
              <p className="m-0 text-sm text-text-muted">{t("rams.workspace.sil.noCurve")}</p>
            )
          ) : (
            <div className="grid gap-f13">
              <SilSubsystemsTable result={result} />
              <SilNotes result={result} />
            </div>
          ),
        })}
        closeLabel={t("rams.workspace.ft.close")}
        canvasLabel={t("rams.workspace.sil.canvas")}
        canvasHelp={t("rams.workspace.sil.canvasHelp")}
        resetKey="sil"
      />
      <SilPanel sil={sil} editable={editable} />
    </div>
  );
}
