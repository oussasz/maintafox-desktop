/**
 * The Advanced tools tab of the study workspace: palette on the left, the study's block diagram
 * (Monte Carlo simulation) or the event tree drawn on the canvas with their result blocks, tabbed
 * grids and the selection's form on the right. Nothing here is saved.
 */
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";

import { AdvancedPalette, type AdvancedPaletteTool } from "./AdvancedPalette";
import { AdvancedPanel } from "./AdvancedPanel";
import { GraphCanvas } from "./GraphCanvas";
import {
  ADV_WIDGETS,
  type AdvancedWidgetKind,
  addLayoutText,
  addLayoutWidget,
  eventTreeGraph,
  rbdGraph,
  trialsOk,
} from "./advanced-doc";
import {
  EventTreeFigures,
  EventTreeSequences,
  SimulationBlocks,
  SimulationFigures,
  useAdvancedFormat,
} from "./advanced-parts";
import { type GPoint, itemIds, moveItems, resizeWidget } from "./graph-layout";
import { newId } from "./rbd-doc";
import type { AdvancedWorkspace } from "./useAdvancedWorkspace";

export function AdvancedPane({
  adv,
  editable,
  fitSignal,
  zoomSignal,
  hint,
  onHint,
  onOpenRbd,
}: {
  adv: AdvancedWorkspace;
  editable: boolean;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  hint: string | null;
  onHint: (text: string) => void;
  /** Opens the block diagram (the simulation has nothing to run without it). */
  onOpenRbd: () => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const fmt = useAdvancedFormat();
  const [palette, setPalette] = useState<AdvancedPaletteTool>("select");
  const { tool, tree, layout, simResult, treeResult } = adv;
  const isSim = tool === "simulation";
  const result = isSim ? simResult : treeResult;

  // A tool in hand that the other workspace does not have goes back to the arrow.
  useEffect(() => {
    if (tool === "simulation" && palette === "barrier") setPalette("select");
  }, [tool, palette]);

  const graph = useMemo(
    () =>
      isSim
        ? rbdGraph(adv.rbd, simResult, {
            series: t("rams.workspace.adv.sim.series"),
            parallel: t("rams.workspace.adv.sim.parallel"),
            kOfN: (k, n) => t("rams.system.kOfN", { k: String(k), n }),
            failures: (v) => t("rams.workspace.adv.sim.failuresOf", { value: formatDecimal(v, 2) }),
          })
        : eventTreeGraph(tree, treeResult, {
            initiator: t("rams.advanced.event_tree.initiator"),
            barrier: (n) => t("rams.workspace.adv.barrierN", { n }),
            sequence: (n) => t("rams.workspace.adv.sequenceN", { n }),
            works: t("rams.workspace.adv.works"),
            fails: t("rams.workspace.adv.fails"),
            p: (v) => fmt(v),
            perYear: (v) => `${fmt(v)} ${t("rams.advanced.perYear")}`,
          }),
    // fmt and formatDecimal change with the language.

    [isSim, adv.rbd, simResult, tree, treeResult, t, fmt, formatDecimal],
  );

  const onPlace = (k: string, at: GPoint) => {
    if (k === "barrier") {
      if (!adv.addBarrierItem(t("rams.workspace.adv.barrierN", { n: tree.barriers.length + 1 })))
        onHint(t("rams.workspace.adv.maxBarriers"));
      return;
    }
    if (k !== "text" && k !== "result" && k !== "table") return;
    const id = newId("w", itemIds(layout));
    adv.editLayout((l) =>
      k === "text"
        ? addLayoutText(l, at, t("rams.workspace.ft.defaults.text"), id).layout
        : addLayoutWidget(l, k, at, id).layout,
    );
    adv.select([id]);
  };

  // ── Status and overlay ────────────────────────────────────────────────────────────────────
  const status = (() => {
    const chips: ReactNode[] = [];
    const missionOk = adv.mission != null && Number.isFinite(adv.mission) && adv.mission > 0;
    const warn = (key: string, label: string) =>
      chips.push(<StatusChip key={key} tone="warning" label={label} />);
    if (isSim && !adv.rbd) warn("i", t("rams.workspace.adv.status.needRbd"));
    else if (isSim && !missionOk) warn("i", t("rams.workspace.status.needMission"));
    else if (isSim && !trialsOk(adv.params.trials))
      warn("i", t("rams.workspace.adv.status.needTrials"));
    else if (!isSim && adv.treeIssue) warn("i", t(`rams.workspace.adv.status.${adv.treeIssue}`));
    else if (adv.calcStatus === "running") {
      chips.push(<StatusChip key="c" tone="info" label={t("rams.workspace.status.calculating")} />);
    } else if (adv.calcStatus === "error" && adv.evalError != null) {
      chips.push(
        <StatusChip key="c" tone="danger" label={describeAppError(adv.evalError).title} />,
      );
    } else if (simResult && isSim && simResult.issues.length > 0) {
      const issue = simResult.issues[0];
      const node = adv.rbd?.nodes.find((n) => n.id === issue?.node_id);
      warn(
        "c",
        t(`rams.system.issue.${issue?.code ?? "invalid_value"}`, { node: node?.label ?? "" }),
      );
    } else if (result && adv.stale) {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.stale")} />);
    } else if (result) {
      chips.push(<StatusChip key="c" tone="success" label={t("rams.workspace.status.done")} />);
    } else {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.never")} />);
    }
    return <>{chips}</>;
  })();

  const empty =
    graph.nodes.length === 0 ? (
      <div className="pointer-events-auto grid max-w-[377px] justify-items-center gap-f13 rounded-card border border-surface-border bg-surface-1 p-f21 text-center shadow-card">
        <p className="m-0 text-sm text-text-secondary">
          {isSim ? t("rams.advanced.simulation.needRbd") : t("rams.workspace.adv.empty.tree")}
        </p>
        {isSim ? (
          <Button className="h-f34 rounded-full px-f21" onClick={onOpenRbd}>
            {t("rams.workspace.adv.empty.openRbd")}
          </Button>
        ) : null}
      </div>
    ) : null;

  const renderWidget = (w: { kind: AdvancedWidgetKind }) => {
    const title = t(`rams.workspace.adv.widget.${tool}.${w.kind}`);
    if (!result) {
      return {
        title,
        body: <p className="m-0 text-sm text-text-muted">{t("rams.workspace.adv.noResult")}</p>,
      };
    }
    if (isSim && simResult) {
      return {
        title,
        body:
          w.kind === "result" ? (
            <SimulationFigures result={simResult} rbd={adv.rbd} />
          ) : (
            <SimulationBlocks result={simResult} />
          ),
      };
    }
    return {
      title,
      body:
        w.kind === "result" && treeResult ? (
          <EventTreeFigures result={treeResult} d={tree} />
        ) : treeResult ? (
          <EventTreeSequences result={treeResult} d={tree} />
        ) : null,
    };
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
      <AdvancedPalette
        workspaceTool={tool}
        tool={palette}
        onTool={setPalette}
        editable={editable}
      />
      <GraphCanvas<AdvancedWidgetKind>
        layout={layout}
        specs={ADV_WIDGETS}
        nodes={graph.nodes}
        edges={graph.edges}
        selection={adv.canvasSelection}
        tool={palette}
        editable={editable}
        stale={adv.stale}
        onSelect={adv.selectCanvas}
        onMove={(ids, dx, dy) => adv.editLayout((l) => moveItems(l, ids, dx, dy))}
        onResize={(id, w, h) => adv.editLayout((l) => resizeWidget(l, ADV_WIDGETS, id, w, h))}
        onRemove={(ids) => adv.removeItems(Array.from(new Set(ids.map((id) => adv.keyOf(id)))))}
        onLink={() => undefined}
        onPlace={onPlace}
        onTool={(k) => setPalette(k as AdvancedPaletteTool)}
        onUndo={adv.undo}
        onRedo={adv.redo}
        status={status}
        empty={empty}
        hint={hint}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        renderWidget={renderWidget}
        closeLabel={t("rams.workspace.ft.close")}
        canvasLabel={t(`rams.workspace.adv.canvas.${tool}`)}
        canvasHelp={t(`rams.workspace.adv.canvasHelp.${tool}`)}
        resetKey={`${tool}:${graph.nodes.length}`}
      />
      <AdvancedPanel adv={adv} editable={editable} />
    </div>
  );
}
