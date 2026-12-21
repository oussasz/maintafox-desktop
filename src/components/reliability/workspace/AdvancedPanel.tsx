/**
 * Right panel of the Advanced tools workspace: the switch between the two tools, the tabbed grids
 * (simulation parameters and results; event, barriers and sequences of the tree) and, under them,
 * the form of the selected element. A row picks its element on the canvas and an element picked
 * on the canvas lights its row.
 */
import { ArrowDown, ArrowUp, LayoutGrid, Play, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { RamsReadOnlyNote, useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { useSuccessFlash } from "@/hooks/use-success-flash";
import { cn } from "@/lib/utils";
import { P } from "@shared/rbac/permissions.generated";

import {
  type AdvancedTool,
  MAX_BARRIERS,
  consequenceOf,
  leafMask,
  leafId,
  moveBarrier,
  removeBarrier,
  sequenceNumber,
  sequenceOrder,
  setConsequence,
  updateBarrier,
} from "./advanced-doc";
import {
  EventTreeFigures,
  EventTreeSequences,
  SimulationBlocks,
  SimulationFigures,
  useAdvancedFormat,
  useSequenceText,
} from "./advanced-parts";
import { setText } from "./graph-layout";
import type { AdvancedWorkspace } from "./useAdvancedWorkspace";
import { Grid, Kv } from "./workspace-grid";

type SimTab = "params" | "results";
type TreeTab = "event" | "barriers" | "sequences";
type Tab = SimTab | TreeTab;

const TABS: Record<AdvancedTool, readonly Tab[]> = {
  simulation: ["params", "results"],
  event_tree: ["event", "barriers", "sequences"],
};

export function AdvancedPanel({ adv, editable }: { adv: AdvancedWorkspace; editable: boolean }) {
  const { t } = useTranslation("reliability");
  const { tool, tree, selection, select } = adv;
  const [tabs, setTabs] = useState<Record<AdvancedTool, Tab>>({
    simulation: "params",
    event_tree: "event",
  });
  const tab = tabs[tool];
  const setTab = (k: Tab) => setTabs((x) => ({ ...x, [tool]: k }));
  const selected = useMemo(() => new Set(selection), [selection]);
  const first = selection.length === 1 ? selection[0] : undefined;
  const n = tree.barriers.length;

  // An element picked on the canvas shows its grid, when a grid is showing.
  useEffect(() => {
    if (!first || tool !== "event_tree" || tab === "event") return;
    if (tree.barriers.some((b) => b.key === first))
      setTabs((x) => ({ ...x, event_tree: "barriers" }));
    else if (leafMask(first, n) != null) setTabs((x) => ({ ...x, event_tree: "sequences" }));
    // Only a new pick moves the grid: choosing another grid tab by hand stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  const counts: Partial<Record<Tab, number>> = tool === "event_tree" ? { barriers: n } : {};
  let body: ReactNode;
  if (tool === "simulation") {
    body =
      tab === "params" ? (
        <SimulationParams adv={adv} editable={editable} />
      ) : (
        <SimulationResults adv={adv} />
      );
  } else if (tab === "event") {
    body = <EventParams adv={adv} editable={editable} />;
  } else if (tab === "barriers") {
    body = <Barriers adv={adv} editable={editable} selected={selected} />;
  } else {
    body = <Sequences adv={adv} selected={selected} />;
  }

  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-l border-surface-border bg-surface-1">
      <div
        role="tablist"
        aria-label={t("rams.workspace.adv.tools")}
        className="mx-f13 mt-f13 flex gap-f3 rounded-card bg-surface-2 p-f3"
      >
        {(["simulation", "event_tree"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tool === k}
            onClick={() => adv.setTool(k)}
            className={cn(
              "inline-flex h-f34 flex-1 items-center justify-center whitespace-nowrap rounded-full px-f8 text-sm",
              tool === k
                ? "bg-surface-1 font-semibold text-tone-info-fg shadow-card"
                : "text-text-secondary hover:text-text-primary",
            )}
          >
            {t(`rams.advanced.${k}.title`)}
          </button>
        ))}
      </div>
      <div
        role="tablist"
        aria-label={t("rams.workspace.panel.label")}
        className="mx-f13 mb-f8 mt-f8 flex gap-f3 rounded-card bg-surface-2 p-f3"
      >
        {TABS[tool].map((k) => {
          const on = tab === k;
          const c = counts[k];
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setTab(k)}
              className={cn(
                "inline-flex h-f34 flex-1 items-center justify-center gap-f5 whitespace-nowrap rounded-full px-f8 text-sm",
                on
                  ? "bg-surface-1 font-semibold text-tone-info-fg shadow-card"
                  : "text-text-secondary hover:text-text-primary",
              )}
            >
              {t(`rams.workspace.adv.panel.${k}`)}
              {c != null ? <em className="text-xs not-italic text-text-muted">{c}</em> : null}
            </button>
          );
        })}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      <Inspector adv={adv} editable={editable} onClear={() => select([])} />
    </aside>
  );
}

// ── Run button ──────────────────────────────────────────────────────────────────────────────

function RunButton({ adv }: { adv: AdvancedWorkspace }) {
  const { t } = useTranslation("reliability");
  const [ok, flash] = useSuccessFlash();
  const running = adv.calcStatus === "running";
  return (
    <Button
      className="h-f34 rounded-full"
      loading={running}
      success={ok}
      disabled={!adv.canCalculate}
      onClick={async () => {
        if (await adv.calculate()) flash();
      }}
    >
      <Play aria-hidden />
      {running
        ? t("rams.advanced.running")
        : adv.tool === "simulation"
          ? t("rams.advanced.simulation.run")
          : t("rams.advanced.compute")}
    </Button>
  );
}

// ── Simulation ──────────────────────────────────────────────────────────────────────────────

function SimulationParams({ adv, editable }: { adv: AdvancedWorkspace; editable: boolean }) {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDate } = useFormatters();
  const { can } = useRamsRight();
  const { params, setParams, costSource, costNote, costBusy, equipment } = adv;
  const canReadCosts = can(P.FIN_VIEW);
  return (
    <dl className="m-0 grid py-f8 text-sm">
      <p className="m-0 px-f13 pb-f8 text-xs text-text-muted">
        {t("rams.advanced.simulation.hint")}
      </p>
      {adv.mission != null && adv.mission > 0 ? (
        <p className="m-0 px-f13 pb-f8 text-xs text-text-muted">
          {t("rams.advanced.simulation.method", { hours: formatNumber(adv.mission) })}
        </p>
      ) : null}
      <Kv wrap label={t("rams.advanced.simulation.trials")}>
        <DecimalField
          className="w-36"
          min={1}
          decimals={0}
          value={params.trials}
          disabled={!editable}
          aria-label={t("rams.advanced.simulation.trials")}
          onValueChange={(v) => setParams({ trials: v })}
        />
      </Kv>
      <Kv wrap label={t("rams.advanced.simulation.seed")}>
        <DecimalField
          className="w-36"
          min={0}
          decimals={0}
          value={params.seed}
          disabled={!editable}
          aria-label={t("rams.advanced.simulation.seed")}
          onValueChange={(v) => setParams({ seed: v })}
        />
      </Kv>
      <Kv wrap label={t("rams.advanced.simulation.downtimeCost")}>
        <DecimalField
          className="w-36"
          min={0}
          value={params.downtimeCost}
          disabled={!editable}
          aria-label={t("rams.advanced.simulation.downtimeCost")}
          onValueChange={(v) => setParams({ downtimeCost: v })}
        />
      </Kv>
      <Kv wrap label={t("rams.advanced.simulation.repairCost")}>
        <DecimalField
          className="w-36"
          min={0}
          value={params.repairCost}
          disabled={!editable}
          aria-label={t("rams.advanced.simulation.repairCost")}
          onValueChange={(v) => setParams({ repairCost: v })}
        />
      </Kv>
      <div className="grid gap-f5 px-f13 py-f8">
        {canReadCosts ? (
          equipment.length > 0 && editable ? (
            <div className="flex flex-wrap items-center gap-f8">
              {equipment.map((eq) => (
                <Button
                  key={eq.equipment_id}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={costBusy}
                  onClick={() => void adv.fillMeanCorrectiveCost(eq)}
                >
                  {t("rams.advanced.simulation.useMeanCost", { code: eq.asset_code })}
                </Button>
              ))}
            </div>
          ) : null
        ) : (
          <p className="m-0 text-xs text-text-muted">
            {t("rams.advanced.simulation.meanCostRestricted")}
          </p>
        )}
        {costSource ? (
          <p className="m-0 text-xs text-text-muted">
            {t("rams.advanced.simulation.meanCostSource", {
              code: costSource.code,
              count: costSource.count,
              currency: costSource.currency ?? "",
              period: costSource.lastClosedAt
                ? t("rams.advanced.simulation.meanCostPeriodTo", {
                    date: formatDate(costSource.lastClosedAt),
                  })
                : t("rams.advanced.simulation.meanCostPeriodAll"),
            })}
          </p>
        ) : null}
        {costNote ? (
          <p className="m-0 text-xs text-tone-warning-fg" role="status">
            {costNote.kind === "none"
              ? t("rams.advanced.simulation.meanCostNone", { code: costNote.code })
              : t("rams.advanced.simulation.meanCostError")}
          </p>
        ) : null}
      </div>
      <Kv wrap label={t("rams.workspace.mk.layout")}>
        <Button
          variant="outline"
          className="h-f34 gap-f8 rounded-full"
          disabled={!editable}
          onClick={adv.relayout}
        >
          <LayoutGrid className="size-f13" aria-hidden />
          {t("rams.workspace.adv.relayout")}
        </Button>
      </Kv>
      {!editable ? (
        <div className="px-f13 py-f8">
          <RamsReadOnlyNote right={P.RAM_ANALYZE} />
        </div>
      ) : null}
      <div className="flex justify-end px-f13 py-f8">
        <RunButton adv={adv} />
      </div>
    </dl>
  );
}

function SimulationResults({ adv }: { adv: AdvancedWorkspace }) {
  const { t } = useTranslation("reliability");
  const r = adv.simResult;
  return (
    <div className="grid gap-f13 p-f13">
      {r ? (
        <>
          <SimulationFigures result={r} rbd={adv.rbd} />
          <SimulationBlocks result={r} />
        </>
      ) : (
        <p className="m-0 text-sm text-text-muted">{t("rams.workspace.adv.noResult")}</p>
      )}
    </div>
  );
}

// ── Event tree ──────────────────────────────────────────────────────────────────────────────

function EventParams({ adv, editable }: { adv: AdvancedWorkspace; editable: boolean }) {
  const { t } = useTranslation("reliability");
  const { tree, editTree } = adv;
  return (
    <dl className="m-0 grid py-f8 text-sm">
      <p className="m-0 px-f13 pb-f8 text-xs text-text-muted">
        {t("rams.advanced.event_tree.hint")}
      </p>
      <Kv wrap label={t("rams.advanced.event_tree.initiator")}>
        <Input
          aria-label={t("rams.advanced.event_tree.initiator")}
          value={tree.initiator}
          disabled={!editable}
          onChange={(e) => editTree((d) => ({ ...d, initiator: e.target.value }))}
        />
      </Kv>
      <Kv wrap label={t("rams.advanced.event_tree.frequency")}>
        <DecimalField
          className="w-36"
          min={0}
          decimals={6}
          value={tree.frequency}
          disabled={!editable}
          aria-label={t("rams.advanced.event_tree.frequency")}
          onValueChange={(v) => editTree((d) => ({ ...d, frequency: v }))}
        />
      </Kv>
      <Kv wrap label={t("rams.workspace.mk.layout")}>
        <Button
          variant="outline"
          className="h-f34 gap-f8 rounded-full"
          disabled={!editable}
          onClick={adv.relayout}
        >
          <LayoutGrid className="size-f13" aria-hidden />
          {t("rams.workspace.adv.relayout")}
        </Button>
      </Kv>
      <div className="flex justify-end px-f13 py-f8">
        <RunButton adv={adv} />
      </div>
      {adv.treeResult ? (
        <div className="grid gap-f13 border-t border-surface-3 p-f13">
          <EventTreeFigures result={adv.treeResult} d={tree} />
        </div>
      ) : null}
    </dl>
  );
}

function Barriers({
  adv,
  editable,
  selected,
}: {
  adv: AdvancedWorkspace;
  editable: boolean;
  selected: ReadonlySet<string>;
}) {
  const { t } = useTranslation("reliability");
  const fmt = useAdvancedFormat();
  const { tree } = adv;
  const full = tree.barriers.length >= MAX_BARRIERS;
  return (
    <div className="grid">
      <Grid
        selected={selected}
        onPick={(key) => adv.select([key])}
        empty={t("rams.workspace.adv.empty.barriers")}
        rows={tree.barriers.map((b) => ({ ...b, id: b.key }))}
        cols={[
          {
            key: "name",
            header: t("rams.advanced.event_tree.barrier"),
            cell: (b) => b.label.trim() || "—",
          },
          {
            key: "p",
            header: t("rams.advanced.event_tree.failureProbability"),
            width: 130,
            numeric: true,
            cell: (b) => (b.p == null ? "—" : fmt(b.p)),
          },
        ]}
      />
      <div className="flex flex-wrap items-center gap-f8 px-f13 py-f8">
        <Button
          variant="outline"
          className="h-f34 gap-f8 rounded-full"
          disabled={!editable || full}
          onClick={() => {
            adv.addBarrierItem(t("rams.workspace.adv.barrierN", { n: tree.barriers.length + 1 }));
          }}
        >
          <Plus className="size-f13" aria-hidden />
          {t("rams.advanced.event_tree.addBarrier")}
        </Button>
        {full ? (
          <span className="text-xs text-text-muted">{t("rams.workspace.adv.maxBarriers")}</span>
        ) : null}
      </div>
    </div>
  );
}

function Sequences({ adv, selected }: { adv: AdvancedWorkspace; selected: ReadonlySet<string> }) {
  const { t } = useTranslation("reliability");
  const fmt = useAdvancedFormat();
  const { tree } = adv;
  const n = tree.barriers.length;
  const bySeq = new Map((adv.treeResult?.sequences ?? []).map((s) => [s.index, s]));
  const rows = n < 1 ? [] : sequenceOrder(n).map((mask) => ({ id: leafId(mask), mask }));
  return (
    <div className="grid">
      <Grid
        selected={selected}
        onPick={(id) => adv.select([id])}
        empty={t("rams.workspace.adv.empty.sequences")}
        rows={rows}
        cols={[
          {
            key: "name",
            header: t("rams.advanced.event_tree.sequence"),
            cell: (r) =>
              consequenceOf(tree, r.mask).trim() ||
              t("rams.workspace.adv.sequenceN", { n: sequenceNumber(n, r.mask) }),
          },
          {
            key: "year",
            header: t("rams.advanced.event_tree.perYear"),
            width: 130,
            numeric: true,
            cell: (r) => {
              const s = bySeq.get(r.mask);
              return s ? fmt(s.frequency_per_year) : "—";
            },
          },
        ]}
      />
      {adv.treeResult ? (
        <div className="p-f13">
          <EventTreeSequences result={adv.treeResult} d={tree} />
        </div>
      ) : (
        <p className="m-0 px-f13 py-f8 text-xs text-text-muted">
          {t("rams.workspace.adv.noResult")}
        </p>
      )}
    </div>
  );
}

// ── Inspector of the selection ───────────────────────────────────────────────────────────────

function Inspector({
  adv,
  editable,
  onClear,
}: {
  adv: AdvancedWorkspace;
  editable: boolean;
  onClear: () => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const fmt = useAdvancedFormat();
  const { tool, tree, selection, editTree, editLayout } = adv;
  const first = selection.length === 1 ? selection[0] : undefined;
  const sequenceText = useSequenceText(tree);
  if (!first) return null;

  const wrap = (title: string, children: ReactNode, remove?: () => void) => (
    <section
      aria-label={title}
      className="max-h-[50%] shrink-0 overflow-auto border-t border-surface-border p-f13"
    >
      <h3 className="mb-f8 truncate text-sm font-semibold">{title}</h3>
      <dl className="m-0 grid text-sm">{children}</dl>
      {remove && editable ? (
        <Button variant="ghost" className="mt-f8 h-f34 gap-f8 rounded-full" onClick={remove}>
          <Trash2 className="size-f13" aria-hidden />
          {t("rams.advanced.remove")}
        </Button>
      ) : null}
    </section>
  );

  const lay = adv.layout;
  const note = lay.texts.find((x) => x.id === first);
  if (note) {
    return (
      <section
        aria-label={t("rams.workspace.ft.noteTitle")}
        className="shrink-0 border-t border-surface-border p-f13"
      >
        <label className="grid gap-f5 text-xs font-medium text-text-muted">
          {t("rams.workspace.ft.noteTitle")}
          <Input
            value={note.text}
            disabled={!editable}
            onChange={(e) => editLayout((l) => setText(l, note.id, e.target.value))}
          />
        </label>
      </section>
    );
  }

  if (tool === "simulation") {
    const b = adv.simResult?.blocks.find((x) => x.id === first);
    const node = adv.rbd?.nodes.find((x) => x.id === first);
    if (!node) return null;
    return wrap(
      node.label,
      b ? (
        <>
          <Kv wrap label="β">
            {formatDecimal(b.beta, 2)}
          </Kv>
          <Kv wrap label="η (h)">
            {formatNumber(Math.round(b.eta))}
          </Kv>
          <Kv wrap label={t("rams.system.mttr")}>
            {formatDecimal(b.mttr_hours, 1)} h
          </Kv>
          <Kv wrap label={t("rams.advanced.simulation.meanFailures")}>
            {formatDecimal(b.mean_failures, 2)}
          </Kv>
        </>
      ) : (
        <p className="m-0 text-xs text-text-muted">{t("rams.workspace.adv.sim.blockHelp")}</p>
      ),
    );
  }

  const barrier = tree.barriers.find((b) => b.key === first);
  if (barrier) {
    const i = tree.barriers.indexOf(barrier);
    return wrap(
      barrier.label.trim() || t("rams.workspace.adv.barrierN", { n: i + 1 }),
      <>
        <Kv wrap label={t("rams.advanced.event_tree.barrier")}>
          <Input
            aria-label={t("rams.advanced.event_tree.barrier")}
            value={barrier.label}
            disabled={!editable}
            onChange={(e) =>
              editTree((d) => updateBarrier(d, barrier.key, { label: e.target.value }))
            }
          />
        </Kv>
        <Kv wrap label={t("rams.advanced.event_tree.failureProbability")}>
          <DecimalField
            className="w-36"
            min={0}
            max={1}
            decimals={6}
            value={barrier.p}
            disabled={!editable}
            aria-label={t("rams.advanced.event_tree.failureProbability")}
            onValueChange={(v) => editTree((d) => updateBarrier(d, barrier.key, { p: v }))}
          />
        </Kv>
        {editable ? (
          <Kv wrap label={t("rams.workspace.adv.order")}>
            <Button
              variant="outline"
              size="icon"
              className="rounded-full"
              aria-label={t("rams.workspace.adv.earlier")}
              title={t("rams.workspace.adv.earlier")}
              disabled={i === 0}
              onClick={() => editTree((d) => moveBarrier(d, barrier.key, -1))}
            >
              <ArrowUp aria-hidden />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="rounded-full"
              aria-label={t("rams.workspace.adv.later")}
              title={t("rams.workspace.adv.later")}
              disabled={i === tree.barriers.length - 1}
              onClick={() => editTree((d) => moveBarrier(d, barrier.key, 1))}
            >
              <ArrowDown aria-hidden />
            </Button>
          </Kv>
        ) : null}
      </>,
      () => {
        editTree((d) => removeBarrier(d, barrier.key));
        onClear();
      },
    );
  }

  const mask = leafMask(first, tree.barriers.length);
  if (mask != null) {
    const n = tree.barriers.length;
    const s = adv.treeResult?.sequences.find((x) => x.index === mask);
    return wrap(
      t("rams.workspace.adv.sequenceTitle", { n: sequenceNumber(n, mask) }),
      <>
        <Kv wrap label={t("rams.advanced.event_tree.consequence")}>
          <Input
            aria-label={t("rams.advanced.event_tree.consequence")}
            value={consequenceOf(tree, mask)}
            disabled={!editable}
            onChange={(e) => editTree((d) => setConsequence(d, mask, e.target.value))}
          />
        </Kv>
        <Kv wrap label={t("rams.advanced.event_tree.sequence")}>
          {sequenceText(tree.barriers.map((_, i) => (mask & (1 << i)) !== 0))}
        </Kv>
        {s ? (
          <>
            <Kv wrap label={t("rams.advanced.event_tree.probability")}>
              {fmt(s.probability)}
            </Kv>
            <Kv wrap label={t("rams.advanced.event_tree.perYear")}>
              {fmt(s.frequency_per_year)}
            </Kv>
          </>
        ) : null}
      </>,
    );
  }

  if (first === "ie") {
    return wrap(
      t("rams.advanced.event_tree.initiator"),
      <>
        <Kv wrap label={t("rams.advanced.event_tree.initiator")}>
          <Input
            aria-label={t("rams.advanced.event_tree.initiator")}
            value={tree.initiator}
            disabled={!editable}
            onChange={(e) => editTree((d) => ({ ...d, initiator: e.target.value }))}
          />
        </Kv>
        <Kv wrap label={t("rams.advanced.event_tree.frequency")}>
          <DecimalField
            className="w-36"
            min={0}
            decimals={6}
            value={tree.frequency}
            disabled={!editable}
            aria-label={t("rams.advanced.event_tree.frequency")}
            onValueChange={(v) => editTree((d) => ({ ...d, frequency: v }))}
          />
        </Kv>
      </>,
    );
  }
  return null;
}
