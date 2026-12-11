/**
 * Right panel of the fault-tree workspace: the tabbed grids (parameters, results, events, gates,
 * common-cause groups) and, under them, the form of the selected event or gate. A row picks its
 * element on the canvas and an element picked on the canvas lights its row.
 */
import { LayoutGrid } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { CcfGroupsCard } from "@/components/reliability/study/SystemFtaEditor";
import {
  FtCutSetsTable,
  FtImportanceTable,
  FtNodeForm,
  FtResultState,
  FtTopTile,
  useFtFormat,
} from "@/components/reliability/study/ft-parts";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { EquipmentLife, FtNode } from "@/services/reliability-model-service";

import { removeSelection, setText } from "./ft-doc";
import type { FtWorkspace } from "./useFtWorkspace";
import { Grid, Kv } from "./workspace-grid";

export type FtPanelTab = "params" | "results" | "events" | "gates" | "ccf";

const ROW1: readonly FtPanelTab[] = ["params", "results"];
const ROW2: readonly FtPanelTab[] = ["events", "gates", "ccf"];
const HOURS_PER_YEAR = 8760;

export function FtPanel({
  ft,
  mission,
  onMission,
  editable,
  equipment,
  fit,
  gateText,
}: {
  ft: FtWorkspace;
  mission: number | null;
  onMission: (v: number | null) => void;
  editable: boolean;
  equipment: EquipmentLife[];
  fit: [number, number] | null;
  gateText: (n: FtNode) => string;
}) {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const { formatP, formatDecimal } = useFtFormat();
  const { doc, selection, select, edit, result, evalError } = ft;
  const [tab, setTab] = useState<FtPanelTab>("events");
  const selected = useMemo(() => new Set(selection), [selection]);

  const basics = doc.spec.nodes.filter((n) => n.node_type === "basic");
  const gates = doc.spec.nodes.filter((n) => n.node_type !== "basic");
  const groups = doc.spec.ccf_groups ?? [];
  const counts: Record<FtPanelTab, number | null> = {
    params: null,
    results: null,
    events: basics.length,
    gates: gates.length,
    ccf: groups.length,
  };

  // An element picked on the canvas shows its grid, when a grid is showing.
  const first = selection.length === 1 ? selection[0] : undefined;
  useEffect(() => {
    if (!first || tab === "params" || tab === "results") return;
    const n = doc.spec.nodes.find((x) => x.id === first);
    if (n) setTab(n.node_type === "basic" ? "events" : "gates");
    // Only a new pick moves the grid: choosing another grid tab by hand stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  const node = first ? (doc.spec.nodes.find((n) => n.id === first) ?? null) : null;
  const note = first ? (doc.layout.texts.find((x) => x.id === first) ?? null) : null;
  const pick = (id: string) => select([id]);
  const eventOf = (id: string) => result?.events.find((e) => e.id === id);
  const missionOk = mission != null && Number.isFinite(mission) && mission > 0;

  let body: ReactNode;
  if (tab === "events") {
    body = (
      <Grid
        selected={selected}
        onPick={pick}
        empty={t("rams.workspace.grid.empty.events")}
        rows={basics}
        cols={[
          { key: "name", header: t("rams.system.colEvent"), cell: (n) => n.label },
          {
            key: "p",
            header: "p",
            width: 84,
            numeric: true,
            cell: (n) => {
              const e = eventOf(n.id);
              return e ? formatP(e.independent_probability ?? e.probability) : "—";
            },
          },
          {
            key: "fv",
            header: "FV",
            width: 64,
            numeric: true,
            cell: (n) => {
              const e = eventOf(n.id);
              return e ? `${formatDecimal(e.fussell_vesely * 100, 0)} %` : "—";
            },
          },
        ]}
      />
    );
  } else if (tab === "gates") {
    body = (
      <Grid
        selected={selected}
        onPick={pick}
        empty={t("rams.workspace.grid.empty.gates")}
        rows={gates}
        cols={[
          { key: "name", header: t("rams.workspace.ft.gate"), cell: (n) => n.label },
          {
            key: "type",
            header: t("rams.workspace.ft.type"),
            width: 110,
            cell: (n) => gateText(n),
          },
          {
            key: "inputs",
            header: t("rams.workspace.ft.inputs"),
            width: 64,
            numeric: true,
            cell: (n) => n.inputs.length,
          },
        ]}
      />
    );
  } else if (tab === "ccf") {
    body = (
      <div className="p-f13">
        <CcfGroupsCard
          spec={doc.spec}
          onChange={(spec) => edit((d) => ({ ...d, spec }))}
          editable={editable}
        />
        {basics.length < 2 && groups.length === 0 ? (
          <p className="text-sm text-text-muted">{t("rams.workspace.grid.empty.ccf")}</p>
        ) : null}
      </div>
    );
  } else if (tab === "results") {
    body = (
      <div className="grid gap-f13 p-f13">
        <FtResultState spec={doc.spec} result={result} evalError={evalError}>
          {(r) => (
            <>
              <FtTopTile result={r} />
              <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
                {t("rams.system.cutSets")}
              </h4>
              <FtCutSetsTable result={r} />
              <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
                {t("rams.system.importance")}
              </h4>
              <FtImportanceTable result={r} hasGroups={groups.length > 0} />
            </>
          )}
        </FtResultState>
      </div>
    );
  } else {
    body = (
      <dl className="m-0 grid py-f8 text-sm">
        <Kv label={t("rams.workspace.params.mission")}>
          <DecimalField
            className="w-36"
            min={0}
            value={mission}
            disabled={!editable}
            aria-invalid={mission != null && !missionOk ? true : undefined}
            onValueChange={onMission}
          />
          <Button
            variant="outline"
            className="h-f34 rounded-full"
            disabled={!editable}
            onClick={() => onMission(HOURS_PER_YEAR)}
          >
            {t("rams.system.oneYear", { hours: formatNumber(HOURS_PER_YEAR) })}
          </Button>
        </Kv>
        <Kv label={t("rams.system.topEvent")}>
          <select
            className="h-f34 w-full min-w-0 rounded-control border border-surface-border bg-surface-1 px-f8 text-sm"
            value={doc.spec.top_id}
            disabled={!editable || gates.length === 0}
            aria-label={t("rams.system.topEvent")}
            onChange={(e) => edit((d) => ({ ...d, spec: { ...d.spec, top_id: e.target.value } }))}
          >
            {gates.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
        </Kv>
        <Kv label={t("rams.workspace.ft.layout")}>
          <Button
            variant="outline"
            className="h-f34 gap-f8 rounded-full"
            disabled={!editable || !ft.hasTree}
            onClick={ft.relayout}
          >
            <LayoutGrid className="size-f13" aria-hidden />
            {t("rams.workspace.ft.relayout")}
          </Button>
        </Kv>
      </dl>
    );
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
                  {t(`rams.workspace.ft.panel.${k}`)}
                  {n != null ? <em className="text-xs not-italic text-text-muted">{n}</em> : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      {node ? (
        <section
          aria-label={t("rams.system.nodeTitle", { label: node.label })}
          className="max-h-[50%] shrink-0 overflow-auto border-t border-surface-border p-f13"
        >
          <h3 className="mb-f8 truncate text-sm font-semibold">
            {t("rams.system.nodeTitle", { label: node.label })}
          </h3>
          <FtNodeForm
            spec={doc.spec}
            node={node}
            onChange={(spec) => edit((d) => ({ ...d, spec }))}
            onSelect={(id) => select(id ? [id] : [])}
            onRemove={(id) => {
              edit((d) => removeSelection(d, [id]));
              select([]);
            }}
            equipment={equipment}
            fit={fit}
            editable={editable}
          />
        </section>
      ) : null}
      {note ? (
        <section
          aria-label={t("rams.workspace.ft.noteTitle")}
          className="shrink-0 border-t border-surface-border p-f13"
        >
          <label className="grid gap-f5 text-xs font-medium text-text-muted">
            {t("rams.workspace.ft.noteTitle")}
            <Input
              value={note.text}
              disabled={!editable}
              onChange={(e) =>
                edit((d) => ({ ...d, layout: setText(d.layout, note.id, e.target.value) }))
              }
            />
          </label>
        </section>
      ) : null}
    </aside>
  );
}
