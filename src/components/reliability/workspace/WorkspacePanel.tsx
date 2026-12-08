/**
 * Right panel of the RBD workspace: the tabbed grids (parameters, assumptions, results, blocks,
 * wires, common-cause groups, degraded modes) and, under them, the form of the selected element.
 * A row picks its element on the canvas and an element picked on the canvas lights its row.
 */
import { Plus, Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { ElementDetail } from "./ElementDetail";
import type { DocKey } from "./StudyWorkspace";
import { type RbdDoc, addNode, blocksOf, freeSpot } from "./rbd-doc";
import { formatSci } from "./rbd-format";
import { lawLabel, nodeName } from "./rbd-labels";
import { SIMULATION_TRIALS } from "./rbd-results";
import type { RbdWorkspace } from "./useRbdWorkspace";

export type PanelTab =
  | "params"
  | "assumptions"
  | "results"
  | "blocks"
  | "wires"
  | "ccf"
  | "degraded";

const ROW1: readonly PanelTab[] = ["params", "assumptions", "results"];
const ROW2: readonly PanelTab[] = ["blocks", "wires", "ccf", "degraded"];

interface Col<T> {
  key: string;
  header: string;
  numeric?: boolean;
  /** Width of the column (px); the first column takes the rest. */
  width?: number;
  cell: (row: T) => ReactNode;
}

interface GridRow {
  id: string;
}

function Grid<T extends GridRow>({
  cols,
  rows,
  selected,
  onPick,
  total,
  empty,
}: {
  cols: Col<T>[];
  rows: T[];
  selected: ReadonlySet<string>;
  onPick: (id: string) => void;
  total?: ReactNode;
  empty: string;
}) {
  return rows.length === 0 && !total ? (
    <p className="px-f13 py-f8 text-sm text-text-muted">{empty}</p>
  ) : (
    <table className="w-full table-fixed border-collapse text-sm">
      <colgroup>
        {cols.map((c) => (
          <col key={c.key} style={c.width ? { width: c.width } : undefined} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {cols.map((c) => (
            <th
              key={c.key}
              scope="col"
              className={cn(
                "whitespace-nowrap border-b border-surface-3 bg-surface-2 px-f8 py-f5 text-start font-normal text-text-muted first:ps-f13 last:pe-f13",
                c.numeric && "text-end",
              )}
            >
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const on = selected.has(r.id);
          return (
            <tr
              key={r.id}
              onClick={() => onPick(r.id)}
              aria-selected={on}
              className={cn(
                "cursor-pointer hover:bg-surface-2",
                on && "bg-primary-bg hover:bg-primary-bg",
              )}
            >
              {cols.map((c, i) => (
                <td
                  key={c.key}
                  className={cn(
                    "overflow-hidden text-ellipsis whitespace-nowrap border-b border-surface-3 px-f8 py-f5 first:ps-f13 last:pe-f13",
                    c.numeric && "text-end tabular-nums",
                    i === 0 && on && "shadow-[inset_3px_0_0_var(--primary)]",
                  )}
                >
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          );
        })}
        {total}
      </tbody>
    </table>
  );
}

function Kv({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-f34 grid-cols-[110px_minmax(0,1fr)] items-center gap-x-f13 px-f13">
      <dt className="whitespace-nowrap text-text-muted">{label}</dt>
      <dd className="m-0 flex min-w-0 items-center gap-f8">{children}</dd>
    </div>
  );
}

export function WorkspacePanel({
  ws,
  study,
  editable,
  onOpenDocument,
}: {
  ws: RbdWorkspace;
  study: ReliabilityStudy;
  editable: boolean;
  onOpenDocument: (d: DocKey) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const { doc, calc, selection, select, mission } = ws;
  const equipment = ws.model?.equipment ?? [];
  const [tab, setTab] = useState<PanelTab>("blocks");
  const [query, setQuery] = useState("");

  const sci = (v: number) => formatSci(v, (m) => formatDecimal(m, 2));
  const selected = useMemo(() => new Set(selection), [selection]);

  // An element picked on the canvas shows its grid, when a grid is showing.
  const first = selection.length === 1 ? selection[0] : undefined;
  useEffect(() => {
    if (!first || !ROW2.includes(tab)) return;
    const node = doc.nodes.find((n) => n.id === first);
    if (node) setTab(node.kind === "vote" ? "degraded" : node.kind === "block" ? "blocks" : tab);
    else if (doc.edges.some((e) => e.id === first)) setTab("wires");
    else if (doc.ccf.some((g) => g.id === first)) setTab("ccf");
    // Only a new pick moves the grid: choosing another grid tab by hand stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  const blocks = blocksOf(doc);
  const votes = doc.nodes.filter((n) => n.kind === "vote");
  const counts: Record<PanelTab, number | null> = {
    params: null,
    assumptions: null,
    results: null,
    blocks: blocks.length,
    wires: doc.edges.length,
    ccf: doc.ccf.length,
    degraded: votes.length,
  };

  const q = query.trim().toLowerCase();
  const blockRows = blocks.filter((b) => !q || b.label.toLowerCase().includes(q));

  const pick = (id: string) => select([id]);
  const emptyFor = (k: string) => t(`rams.workspace.grid.empty.${k}`);

  let body: ReactNode = null;
  if (tab === "blocks") {
    body = (
      <>
        <div className="flex items-center gap-f8 px-f13 pb-f8">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-f13 top-1/2 size-f13 -translate-y-1/2 text-text-muted"
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("rams.workspace.grid.searchBlock")}
              aria-label={t("rams.workspace.grid.searchBlock")}
              className="h-f34 rounded-full pl-f34 text-sm"
            />
          </div>
          <Button
            variant="outline"
            className="size-f34 shrink-0 rounded-full p-0"
            disabled={!editable}
            title={t("rams.workspace.grid.addBlock")}
            aria-label={t("rams.workspace.grid.addBlock")}
            onClick={() => {
              const at = freeSpot(doc, ws.page);
              let id = "";
              ws.edit((d) => {
                const r = addNode(
                  d,
                  ws.page,
                  "block",
                  at.x,
                  at.y,
                  t("rams.workspace.defaults.block"),
                );
                id = r.id;
                return r.doc;
              });
              queueMicrotask(() => id && select([id]));
            }}
          >
            <Plus aria-hidden />
          </Button>
        </div>
        <Grid
          selected={selected}
          onPick={pick}
          empty={emptyFor("blocks")}
          rows={blockRows}
          cols={[
            {
              key: "name",
              header: t("rams.workspace.grid.block"),
              cell: (r) => <span title={r.label}>{r.label}</span>,
            },
            {
              key: "law",
              header: t("rams.workspace.grid.law"),
              width: 89,
              cell: (r) => lawLabel(r, doc, equipment, t, true),
            },
            {
              key: "mttr",
              header: t("rams.workspace.grid.mttr"),
              width: 55,
              numeric: true,
              cell: (r) => (r.mttr_hours == null ? "—" : formatNumber(r.mttr_hours)),
            },
            {
              key: "u",
              header: t("rams.workspace.grid.uMean"),
              width: 76,
              numeric: true,
              cell: (r) =>
                calc?.blockMean[r.id] == null ? "—" : sci(calc.blockMean[r.id] as number),
            },
          ]}
          total={
            calc?.stats ? (
              <tr className="font-semibold">
                <td className="border-t border-surface-border px-f8 py-f5 ps-f13">
                  {t("rams.workspace.grid.system")}
                </td>
                <td className="border-t border-surface-border" />
                <td className="border-t border-surface-border" />
                <td className="border-t border-surface-border px-f8 py-f5 pe-f13 text-end tabular-nums">
                  {sci(calc.stats.mean)}
                </td>
              </tr>
            ) : null
          }
        />
      </>
    );
  } else if (tab === "wires") {
    body = (
      <Grid
        selected={selected}
        onPick={pick}
        empty={emptyFor("wires")}
        rows={doc.edges.map((e) => ({
          id: e.id,
          from: doc.nodes.find((n) => n.id === e.from),
          to: doc.nodes.find((n) => n.id === e.to),
        }))}
        cols={[
          {
            key: "from",
            header: t("rams.workspace.grid.from"),
            cell: (r) => (r.from ? nodeName(r.from, doc, t) : ""),
          },
          {
            key: "to",
            header: t("rams.workspace.grid.to"),
            cell: (r) => (r.to ? nodeName(r.to, doc, t) : ""),
          },
        ]}
      />
    );
  } else if (tab === "ccf") {
    body = (
      <Grid
        selected={selected}
        onPick={pick}
        empty={emptyFor("ccf")}
        rows={doc.ccf}
        cols={[
          { key: "name", header: t("rams.workspace.grid.group"), cell: (g) => g.name },
          {
            key: "n",
            header: t("rams.workspace.grid.blocks"),
            width: 55,
            numeric: true,
            cell: (g) => g.members.length,
          },
          {
            key: "beta",
            header: t("rams.workspace.grid.beta"),
            width: 55,
            numeric: true,
            cell: (g) => (g.beta == null ? "—" : `${formatDecimal(g.beta * 100, 0)} %`),
          },
          {
            key: "state",
            header: t("rams.workspace.grid.state"),
            width: 110,
            cell: () => <StatusChip tone="warning" label={t("rams.workspace.ccf.notApplied")} />,
          },
        ]}
      />
    );
  } else if (tab === "degraded") {
    body = (
      <Grid
        selected={selected}
        onPick={pick}
        empty={emptyFor("degraded")}
        rows={votes}
        cols={[
          { key: "name", header: t("rams.workspace.grid.vote"), cell: (n) => nodeName(n, doc, t) },
          {
            key: "branches",
            header: t("rams.workspace.grid.branches"),
            width: 84,
            numeric: true,
            cell: (n) => doc.edges.filter((e) => e.to === n.id).length,
          },
        ]}
      />
    );
  } else if (tab === "params") {
    body = (
      <ParamsTab
        ws={ws}
        study={study}
        editable={editable}
        mission={mission}
        onMission={ws.setMission}
        onOpenDocument={onOpenDocument}
      />
    );
  } else if (tab === "assumptions") {
    body = <AssumptionsTab ws={ws} />;
  } else {
    body = <ResultsTab ws={ws} sci={sci} />;
  }

  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-l border-surface-border bg-surface-1">
      <div
        role="tablist"
        aria-label={t("rams.workspace.panel.label")}
        className="mx-f13 mb-f8 mt-f13 flex flex-col gap-f3 rounded-card bg-surface-2 p-f3"
      >
        {[ROW1, ROW2].map((row) => (
          <div key={row[0]} className="flex gap-f3">
            {row.map((k) => {
              const on = tab === k;
              const n = counts[k];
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
                  {t(`rams.workspace.panel.${k}`)}
                  {n != null ? <em className="text-xs not-italic text-text-muted">{n}</em> : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      <ElementDetail ws={ws} editable={editable} onOpenDocument={onOpenDocument} />
    </aside>
  );
}

// ── Parameters ───────────────────────────────────────────────────────────────────────────────

function ParamsTab({
  ws,
  study,
  editable,
  mission,
  onMission,
  onOpenDocument,
}: {
  ws: RbdWorkspace;
  study: ReliabilityStudy;
  editable: boolean;
  mission: number | null;
  onMission: (v: number | null) => void;
  onOpenDocument: (d: DocKey) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDate, formatDecimal, formatNumber } = useFormatters();
  const m = ws.model;
  return (
    <dl className="m-0 grid gap-f3 py-f3">
      <Kv label={t("rams.workspace.params.mission")}>
        <DecimalField
          className="w-[8rem]"
          decimals={0}
          min={1}
          value={mission}
          disabled={!editable}
          aria-label={t("rams.workspace.params.mission")}
          onValueChange={onMission}
        />
        <span className="text-text-muted">{t("rams.workspace.params.hours")}</span>
        <HelpHint label={t("rams.workspace.params.mission")}>
          {t("rams.workspace.params.missionHelp")}
        </HelpHint>
      </Kv>
      <Kv label={t("rams.workspace.params.scope")}>
        <span className="truncate" title={study.assets.map((a) => a.asset_code).join(", ")}>
          {study.assets.map((a) => a.asset_code).join(", ")}
        </span>
      </Kv>
      <Kv label={t("rams.workspace.params.period")}>
        <span className="whitespace-nowrap">
          {formatDate(study.period_start)} → {formatDate(study.period_end)}
        </span>
      </Kv>
      <Kv label={t("rams.workspace.params.life")}>
        {m?.fit ? (
          <button
            type="button"
            className="truncate text-tone-info-fg hover:underline"
            onClick={() => onOpenDocument("life")}
          >
            {t("rams.workspace.params.fit", {
              beta: formatDecimal(m.fit[0], 2),
              eta: formatNumber(Math.round(m.fit[1])),
            })}
          </button>
        ) : (
          <span className="text-text-muted">{t("rams.workspace.params.noFit")}</span>
        )}
      </Kv>
      <Kv label={t("rams.workspace.params.mttr")}>
        {m?.study_mttr_hours == null ? (
          <span className="text-text-muted">—</span>
        ) : (
          <span>{`${formatDecimal(m.study_mttr_hours, 1)} ${t("rams.workspace.params.hours")}`}</span>
        )}
        <HelpHint label={t("rams.workspace.params.mttr")}>
          {t("rams.workspace.params.mttrHelp")}
        </HelpHint>
      </Kv>
    </dl>
  );
}

// ── Assumptions ──────────────────────────────────────────────────────────────────────────────

function AssumptionsTab({ ws }: { ws: RbdWorkspace }) {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const rows: { id: string; what: string; value: string }[] = [
    {
      id: "independent",
      what: t("rams.workspace.assume.independent"),
      value:
        ws.doc.ccf.length > 0
          ? t("rams.workspace.assume.independentCcf")
          : t("rams.workspace.assume.yes"),
    },
    {
      id: "norepair",
      what: t("rams.workspace.assume.noRepair"),
      value: t("rams.workspace.assume.noRepairValue"),
    },
    {
      id: "avail",
      what: t("rams.workspace.assume.availability"),
      value: t("rams.workspace.assume.availabilityValue"),
    },
    {
      id: "trials",
      what: t("rams.workspace.assume.simulation"),
      value: t("rams.workspace.assume.simulationValue", {
        trials: formatNumber(SIMULATION_TRIALS),
      }),
    },
    {
      id: "basis",
      what: t("rams.workspace.assume.basis"),
      value:
        ws.model?.time_basis === "operating"
          ? t("rams.workspace.assume.basisOperating")
          : t("rams.workspace.assume.basisCalendar"),
    },
  ];
  return (
    <Grid
      selected={new Set()}
      onPick={() => undefined}
      empty=""
      rows={rows}
      cols={[
        {
          key: "what",
          header: t("rams.workspace.assume.colWhat"),
          cell: (r) => <span title={r.what}>{r.what}</span>,
        },
        {
          key: "value",
          header: t("rams.workspace.assume.colValue"),
          width: 150,
          cell: (r) => <span title={r.value}>{r.value}</span>,
        },
      ]}
    />
  );
}

// ── Results ──────────────────────────────────────────────────────────────────────────────────

function ResultsTab({ ws, sci }: { ws: RbdWorkspace; sci: (v: number) => string }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const { calc } = ws;
  if (!calc || calc.exact.system_reliability == null) {
    return (
      <p className="px-f13 py-f8 text-sm text-text-muted">{t("rams.workspace.results.none")}</p>
    );
  }
  const sim = calc.simulation;
  const pct = (v: number) => `${formatDecimal(v * 100, 3)} %`;
  const interp = calc.exact.interpretation;
  const rows: { id: string; label: string; value: ReactNode }[] = [
    {
      id: "r",
      label: t("rams.workspace.results.reliability", { hours: formatNumber(calc.mission) }),
      value: pct(calc.exact.system_reliability),
    },
    ...(calc.stats
      ? [
          { id: "umean", label: t("rams.workspace.results.uMean"), value: sci(calc.stats.mean) },
          { id: "umax", label: t("rams.workspace.results.uMax"), value: sci(calc.stats.max) },
          { id: "umin", label: t("rams.workspace.results.uMin"), value: sci(calc.stats.min) },
        ]
      : []),
    ...(calc.availability != null
      ? [
          {
            id: "avail",
            label: t("rams.workspace.results.availability"),
            value: pct(calc.availability),
          },
        ]
      : []),
    ...(calc.unrepaired.length > 0
      ? [
          {
            id: "unrepaired",
            label: t("rams.workspace.results.unrepaired"),
            value: calc.unrepaired
              .map((id) => ws.doc.nodes.find((n) => n.id === id)?.label ?? "")
              .filter(Boolean)
              .join(", "),
          },
        ]
      : []),
    ...(sim
      ? [
          {
            id: "range",
            label: t("rams.workspace.results.availabilityRange"),
            value: `${pct(sim.availability.p05)} – ${pct(sim.availability.p95)}`,
          },
          {
            id: "fails",
            label: t("rams.workspace.results.failures"),
            value: formatDecimal(sim.system_failures.mean, 2),
          },
          {
            id: "down",
            label: t("rams.workspace.results.downtime"),
            value: `${formatDecimal(sim.downtime_hours.mean, 1)} h`,
          },
        ]
      : []),
    ...(interp?.weakest_block_label
      ? [
          {
            id: "weak",
            label: t("rams.workspace.results.weakest"),
            value: interp.weakest_block_label,
          },
        ]
      : []),
    ...(interp && interp.single_point_labels.length > 0
      ? [
          {
            id: "spof",
            label: t("rams.workspace.results.singlePoints"),
            value: interp.single_point_labels.join(", "),
          },
        ]
      : []),
  ];
  return (
    <div className="grid gap-f8 pb-f8">
      <Grid
        selected={new Set()}
        onPick={() => undefined}
        empty=""
        rows={rows}
        cols={[
          {
            key: "label",
            header: t("rams.workspace.results.colFigure"),
            cell: (r) => <span title={r.label}>{r.label}</span>,
          },
          {
            key: "value",
            header: t("rams.workspace.results.colValue"),
            width: 150,
            numeric: true,
            cell: (r) => r.value,
          },
        ]}
      />
      {!sim ? (
        <p className="px-f13 text-xs text-text-muted">{t("rams.workspace.results.noSimulation")}</p>
      ) : null}
    </div>
  );
}

export type { RbdDoc };
