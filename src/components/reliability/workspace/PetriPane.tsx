/**
 * The Petri tab of the study workspace: palette on the left, the generated net drawn on the canvas
 * with its result cards, and the tabbed parameters, results and the selection's form on the right.
 */
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { describeAppError } from "@/lib/app-error";
import { P } from "@shared/rbac/permissions.generated";

import { GraphCanvas, type GraphEdgeView, type GraphNodeView } from "./GraphCanvas";
import { PetriPalette, type PetriTool } from "./PetriPalette";
import { PetriPanel } from "./PetriPanel";
import { type GPoint, itemIds, moveItems, resizeWidget } from "./graph-layout";
import {
  PT_BAR_H,
  PT_IMMEDIATE_W,
  PT_PLACE_D,
  PT_TIMED_W,
  PT_WIDGETS,
  type PetriWidgetKind,
  addLayoutText,
  addLayoutWidget,
  removeItems,
} from "./petri-doc";
import { PetriDetails, PetriFigures } from "./petri-parts";
import { newId } from "./rbd-doc";
import type { PetriWorkspace } from "./usePetriWorkspace";

export function PetriPane({
  pt,
  editable,
  fitSignal,
  zoomSignal,
  onCalculate,
  calculateDisabled,
}: {
  pt: PetriWorkspace;
  editable: boolean;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  /** Runs the simulation (and puts the result cards on the canvas the first time). */
  onCalculate: () => void;
  calculateDisabled: boolean;
}) {
  const { t } = useTranslation("reliability");
  const { can } = useRamsRight();
  const [tool, setTool] = useState<PetriTool>("select");
  const { draft, net, layout, selection, result, edit, select } = pt;
  /** A study that is read-only and has no saved simulation has no net to show. */
  const showNet = editable || pt.saved;
  const standby = draft.mode === "standby";

  const nodes: GraphNodeView[] = useMemo(() => {
    if (!showNet) return [];
    const name = (key: string) => t(`rams.availability.petri.net.${key}`);
    return [
      ...net.places.map((p) => {
        const label = name(p.nameKey);
        const tokens = t("rams.workspace.pt.tokens", { count: p.tokens });
        return {
          id: p.id,
          w: PT_PLACE_D,
          h: PT_PLACE_D,
          shape: "circle" as const,
          tone: "neutral" as const,
          title: label,
          subtitle: tokens,
          aria: `${label} — ${tokens}`,
        };
      }),
      ...net.transitions.map((x) => {
        const label = name(x.nameKey);
        return {
          id: x.id,
          w: x.timed ? PT_TIMED_W : PT_IMMEDIATE_W,
          h: PT_BAR_H,
          shape: "bar" as const,
          tone: "neutral" as const,
          title: label,
          aria: label,
          solid: x.timed,
          labelAt: x.labelAt,
        };
      }),
    ];
  }, [net, showNet, t]);

  const edges: GraphEdgeView[] = useMemo(
    () =>
      showNet
        ? net.arcs.map((a) => ({
            id: a.id,
            from: a.from,
            to: a.to,
            tone: "neutral" as const,
            ...(a.bend !== undefined ? { bend: a.bend } : {}),
          }))
        : [],
    [net, showNet],
  );

  const onPlace = (k: string, at: GPoint) => {
    if (k !== "text" && k !== "result" && k !== "details") return;
    const id = newId("w", itemIds(draft.layout));
    edit((d) =>
      k === "text"
        ? addLayoutText(d, at, t("rams.workspace.ft.defaults.text"), id).draft
        : addLayoutWidget(d, k, at, id).draft,
    );
    select([id]);
  };

  // ── Status and overlay ────────────────────────────────────────────────────────────────────
  const status = (() => {
    const chips: ReactNode[] = [];
    if (editable && !pt.spec) {
      chips.push(
        <StatusChip key="i" tone="warning" label={t("rams.workspace.pt.status.needInputs")} />,
      );
    } else if (pt.calcStatus === "running") {
      chips.push(<StatusChip key="c" tone="info" label={t("rams.workspace.status.calculating")} />);
    } else if (pt.evalError != null) {
      chips.push(<StatusChip key="c" tone="danger" label={describeAppError(pt.evalError).title} />);
    } else if (result && pt.stale) {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.stale")} />);
    } else if (result) {
      chips.push(<StatusChip key="c" tone="success" label={t("rams.workspace.status.done")} />);
    } else if (editable) {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.never")} />);
    }
    if (pt.saveState === "saving") {
      chips.push(<StatusChip key="s" tone="neutral" label={t("rams.workspace.status.saving")} />);
    } else if (pt.saveState === "error") {
      chips.push(<StatusChip key="s" tone="danger" label={t("rams.workspace.status.saveError")} />);
    } else if (editable && pt.saveState === "dirty" && pt.spec && !pt.savable) {
      chips.push(
        <StatusChip
          key="s"
          tone="neutral"
          label={t(
            can(P.RAM_ANALYZE)
              ? "rams.workspace.pt.status.needCalculation"
              : "rams.workspace.pt.status.notAllowed",
          )}
        />,
      );
    }
    return <>{chips}</>;
  })();

  const empty = !showNet ? (
    <div className="pointer-events-auto grid max-w-[377px] justify-items-center gap-f13 rounded-card border border-surface-border bg-surface-1 p-f21 text-center shadow-card">
      <p className="m-0 text-sm font-semibold text-text-primary">
        {t("rams.availability.petri.noneTitle")}
      </p>
      <p className="m-0 text-sm text-text-secondary">{t("rams.availability.petri.noneBody")}</p>
    </div>
  ) : null;

  if (pt.loading) return <LoadingState />;
  if (pt.error != null && pt.model == null) return <ErrorState error={pt.error} />;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
      <PetriPalette tool={tool} onTool={setTool} editable={editable} />
      <GraphCanvas<PetriWidgetKind>
        layout={layout}
        specs={PT_WIDGETS}
        nodes={nodes}
        edges={edges}
        selection={selection}
        tool={tool}
        editable={editable}
        stale={pt.stale}
        onSelect={select}
        onMove={(ids, dx, dy) => edit((d, l) => ({ ...d, layout: moveItems(l, ids, dx, dy) }))}
        onResize={(id, w, h) =>
          edit((d, l) => ({ ...d, layout: resizeWidget(l, PT_WIDGETS, id, w, h) }))
        }
        onRemove={(ids) => {
          edit((d) => removeItems(d, ids));
          select([]);
        }}
        onLink={() => undefined}
        onPlace={onPlace}
        onTool={(k) => setTool(k as PetriTool)}
        onUndo={pt.undo}
        onRedo={pt.redo}
        status={status}
        empty={empty}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        renderWidget={(w) => ({
          title: t(`rams.workspace.pt.widget.${w.kind}`),
          body: result ? (
            w.kind === "result" ? (
              <PetriFigures result={result} />
            ) : (
              <PetriDetails result={result} standby={standby} />
            )
          ) : (
            <p className="m-0 text-sm text-text-muted">{t("rams.workspace.pt.noResult")}</p>
          ),
        })}
        closeLabel={t("rams.workspace.ft.close")}
        canvasLabel={t("rams.workspace.pt.canvas")}
        canvasHelp={t("rams.workspace.pt.canvasHelp")}
        resetKey={showNet ? "petri:net" : "petri:empty"}
      />
      <PetriPanel
        pt={pt}
        editable={editable}
        onCalculate={onCalculate}
        calculateDisabled={calculateDisabled}
      />
    </div>
  );
}
