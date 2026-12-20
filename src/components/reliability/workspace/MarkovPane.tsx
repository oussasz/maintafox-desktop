/**
 * The Markov tab of the study workspace: palette on the left, the chain drawn on the canvas with
 * its result blocks, tabbed grids and the selection's form on the right.
 */
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { useStateLabel } from "@/components/reliability/study/AvailabilityDiagrams";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { P } from "@shared/rbac/permissions.generated";

import { GraphCanvas, type GraphEdgeView, type GraphNodeView } from "./GraphCanvas";
import { MarkovPalette, type MarkovTool } from "./MarkovPalette";
import { MarkovPanel } from "./MarkovPanel";
import { type GPoint, itemIds, moveItems, resizeWidget } from "./graph-layout";
import {
  MK_NODE_H,
  MK_NODE_W,
  MK_WIDGETS,
  type MarkovWidgetKind,
  addLayoutText,
  addLayoutWidget,
  addState,
  addTransition,
  removeItems,
} from "./markov-doc";
import { MarkovFigures, MarkovProbabilities } from "./markov-parts";
import { newId } from "./rbd-doc";
import type { MarkovWorkspace } from "./useMarkovWorkspace";

export function MarkovPane({
  mk,
  editable,
  fitSignal,
  zoomSignal,
  hint,
  onHint,
}: {
  mk: MarkovWorkspace;
  editable: boolean;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  hint: string | null;
  onHint: (text: string) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const { can } = useRamsRight();
  const [tool, setTool] = useState<MarkovTool>("select");
  const { draft, chain, layout, generated, selection, result, edit, select } = mk;
  const units = generated ? (mk.spec?.architecture?.units ?? null) : null;
  const stateLabel = useStateLabel(units);
  const rateText = useCallback(
    (v: number) => `${formatDecimal(v, v >= 0.01 ? 3 : 5)} /h`,
    [formatDecimal],
  );

  const nodes: GraphNodeView[] = useMemo(
    () =>
      (chain?.states ?? []).map((s) => {
        const p = result?.solution.states.find((x) => x.id === s.id)?.probability;
        const name = stateLabel(s.id, s.label);
        const prob = p == null ? undefined : `${formatDecimal(p * 100, 2)} %`;
        return {
          id: s.id,
          w: MK_NODE_W,
          h: MK_NODE_H,
          shape: "rect" as const,
          tone: s.up ? ("up" as const) : ("down" as const),
          title: name,
          ...(prob ? { subtitle: prob } : {}),
          aria: prob ? `${name} — ${prob}` : name,
        };
      }),
    // stateLabel changes with the language and the number of units.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chain, result, units, formatDecimal, t],
  );

  const edges: GraphEdgeView[] = useMemo(() => {
    const up = new Map((chain?.states ?? []).map((s) => [s.id, s.up]));
    const tone = (from: string, to: string) =>
      up.get(from) && !up.get(to) ? "danger" : !up.get(from) && up.get(to) ? "success" : "neutral";
    if (generated) {
      return (chain?.transitions ?? []).map((x) => ({
        id: `${x.from}>${x.to}`,
        from: x.from,
        to: x.to,
        label: rateText(x.rate_per_hour),
        tone: tone(x.from, x.to),
      }));
    }
    return draft.transitions.map((x) => ({
      id: x.key,
      from: x.from,
      to: x.to,
      label: x.hours != null && x.hours > 0 ? rateText(1 / x.hours) : "?",
      tone: tone(x.from, x.to),
      ...(x.hours == null ? { dashed: true } : {}),
    }));
  }, [chain, generated, draft.transitions, rateText]);

  const needCustom = () => onHint(t("rams.workspace.mk.needCustom"));

  const onPlace = (k: string, at: GPoint) => {
    if (k === "up" || k === "down") {
      if (generated) return needCustom();
      const id = newId(
        "m",
        draft.states.map((s) => s.id),
      );
      edit(
        (d) =>
          addState(
            d,
            at,
            t("rams.advanced.markov.newState", { n: d.states.length + 1 }),
            k === "up",
            id,
          ).draft,
      );
      select([id]);
    } else if (k === "text" || k === "result" || k === "states") {
      const id = newId("w", itemIds(draft.layout));
      edit((d) =>
        k === "text"
          ? addLayoutText(d, at, t("rams.workspace.ft.defaults.text"), id).draft
          : addLayoutWidget(d, k, at, id).draft,
      );
      select([id]);
    }
  };

  const onLink = (from: string, to: string) => {
    if (generated) return needCustom();
    const key = newId(
      "t",
      draft.transitions.map((x) => x.key),
    );
    if (!addTransition(draft, from, to, key)) return;
    edit((d) => addTransition(d, from, to, key)?.draft ?? d);
    select([key]);
  };

  // ── Status and overlay ────────────────────────────────────────────────────────────────────
  const status = (() => {
    const chips: ReactNode[] = [];
    if (editable && !mk.spec) {
      const key = generated
        ? "needTimes"
        : draft.states.length < 2
          ? "needStates"
          : "needTransitions";
      chips.push(
        <StatusChip key="i" tone="warning" label={t(`rams.workspace.mk.status.${key}`)} />,
      );
    } else if (mk.calcStatus === "running") {
      chips.push(<StatusChip key="c" tone="info" label={t("rams.workspace.status.calculating")} />);
    } else if (mk.evalError != null) {
      chips.push(<StatusChip key="c" tone="danger" label={describeAppError(mk.evalError).title} />);
    } else if (result && mk.stale) {
      chips.push(<StatusChip key="c" tone="neutral" label={t("rams.workspace.status.stale")} />);
    } else if (result) {
      chips.push(<StatusChip key="c" tone="success" label={t("rams.workspace.status.done")} />);
    }
    if (mk.saveState === "saving") {
      chips.push(<StatusChip key="s" tone="neutral" label={t("rams.workspace.status.saving")} />);
    } else if (mk.saveState === "error") {
      chips.push(<StatusChip key="s" tone="danger" label={t("rams.workspace.status.saveError")} />);
    } else if (editable && mk.saveState === "dirty" && mk.spec && !mk.savable) {
      chips.push(
        <StatusChip
          key="s"
          tone="neutral"
          label={t(
            can(P.RAM_ANALYZE)
              ? "rams.workspace.mk.status.notSaved"
              : "rams.workspace.mk.status.notAllowed",
          )}
        />,
      );
    }
    return <>{chips}</>;
  })();

  const emptyText = !editable
    ? t("rams.availability.markov.noneBody")
    : generated
      ? t("rams.workspace.mk.empty.times")
      : t("rams.workspace.mk.empty.chain");
  const empty =
    nodes.length === 0 ? (
      <div className="pointer-events-auto grid max-w-[377px] justify-items-center gap-f13 rounded-card border border-surface-border bg-surface-1 p-f21 text-center shadow-card">
        <p className="m-0 text-sm text-text-secondary">{emptyText}</p>
      </div>
    ) : null;

  if (mk.loading) return <LoadingState />;
  if (mk.error != null && mk.model == null) return <ErrorState error={mk.error} />;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
      <MarkovPalette tool={tool} onTool={setTool} editable={editable} />
      <GraphCanvas<MarkovWidgetKind>
        layout={layout}
        specs={MK_WIDGETS}
        nodes={nodes}
        edges={edges}
        selection={selection}
        tool={tool}
        editable={editable}
        stale={mk.stale}
        onSelect={select}
        onMove={(ids, dx, dy) => edit((d, l) => ({ ...d, layout: moveItems(l, ids, dx, dy) }))}
        onResize={(id, w, h) =>
          edit((d, l) => ({ ...d, layout: resizeWidget(l, MK_WIDGETS, id, w, h) }))
        }
        onRemove={(ids) => {
          edit((d) => removeItems(d, ids));
          select([]);
        }}
        onLink={onLink}
        onPlace={onPlace}
        onTool={(k) => setTool(k as MarkovTool)}
        onUndo={mk.undo}
        onRedo={mk.redo}
        status={status}
        empty={empty}
        hint={hint}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        renderWidget={(w) => ({
          title: t(`rams.workspace.mk.widget.${w.kind}`),
          body: result ? (
            w.kind === "result" ? (
              <MarkovFigures result={result} />
            ) : (
              <MarkovProbabilities result={result} stateLabel={stateLabel} />
            )
          ) : (
            <p className="m-0 text-sm text-text-muted">{t("rams.workspace.mk.noResult")}</p>
          ),
        })}
        closeLabel={t("rams.workspace.ft.close")}
        canvasLabel={t("rams.workspace.mk.canvas")}
        canvasHelp={t("rams.workspace.mk.canvasHelp")}
        resetKey={nodes.length > 0 ? "markov:drawn" : "markov:empty"}
      />
      <MarkovPanel mk={mk} editable={editable} stateLabel={stateLabel} rateText={rateText} />
    </div>
  );
}
