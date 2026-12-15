/**
 * Fault tree editor of a study: OR / AND / k-out-of-n / inhibit gates and named basic events drawn
 * as a tree, and common-cause groups (β-factor or MGL) over identical basic events; the top event
 * is the gate chosen by name. Results (top-event probability, minimal cut sets and importance
 * measures) are computed by the backend on every change, without saving.
 */
import { Layers, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  FT_CCF_MODELS,
  type EquipmentLife,
  type FtCcfGroup,
  type FtNode,
  type FtResult,
  type FtSpec,
} from "@/services/reliability-model-service";

import { Choice, Field } from "./AvailabilityMarkovTool";
import { newNodeId } from "./SystemRbdEditor";
import {
  FtCutSetsTable,
  FtImportanceTable,
  FtNodeForm,
  FtResultState,
  FtTopTile,
  useFtFormat,
} from "./ft-parts";
import { ChartDataTable, RAMS_SELECT_CLASS, RamsCard } from "./rams-ui";

const NW = 132;
const NH = 46;
const HGAP = 16;
const VGAP = 46;

function width(id: string, by: Map<string, FtNode>, depth: number): number {
  const n = by.get(id);
  if (!n || n.node_type === "basic" || n.inputs.length === 0 || depth > 20) return NW;
  return Math.max(
    NW,
    n.inputs.reduce((s, c) => s + width(c, by, depth + 1), 0) + HGAP * (n.inputs.length - 1),
  );
}

function depthOf(id: string, by: Map<string, FtNode>, d: number): number {
  const n = by.get(id);
  if (!n || n.node_type === "basic" || d > 20) return d;
  return Math.max(d, ...n.inputs.map((c) => depthOf(c, by, d + 1)));
}

export function FtDiagram({
  spec,
  selected,
  onSelect,
  result,
  formatP,
  labels,
}: {
  spec: FtSpec;
  selected: string | null;
  onSelect: (id: string) => void;
  result: FtResult | null;
  formatP: (v: number) => string;
  labels: {
    title: string;
    and: string;
    or: string;
    /** Vote gate: "k out of n". */
    vote: (k: string, n: number) => string;
    inhibit: string;
    select: (label: string, p: string) => string;
    top: string;
  };
}) {
  const gateText = (n: FtNode) =>
    n.node_type === "and"
      ? labels.and
      : n.node_type === "vote"
        ? labels.vote(n.k != null ? String(n.k) : "?", n.inputs.length)
        : n.node_type === "inhibit"
          ? labels.inhibit
          : labels.or;
  const by = new Map(spec.nodes.map((n) => [n.id, n]));
  const W = width(spec.top_id, by, 0) + 40;
  const H = (depthOf(spec.top_id, by, 0) + 1) * (NH + VGAP) + 20;
  const pOf = (id: string) =>
    id === spec.top_id
      ? (result?.top_probability ?? undefined)
      : result?.events.find((e) => e.id === id)?.probability;
  const parts: ReactNode[] = [];
  const draw = (id: string, x: number, y: number, depth: number, key: string) => {
    const n = by.get(id);
    if (!n || depth > 20) return;
    const w = width(id, by, depth);
    const cx = x + w / 2;
    const on = selected === id;
    const p = pOf(id);
    const gate = n.node_type !== "basic";
    parts.push(
      <g
        key={`${key}-n`}
        role="button"
        tabIndex={0}
        aria-pressed={on}
        aria-label={labels.select(n.label, p != null ? formatP(p) : "—")}
        onClick={() => onSelect(id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(id);
          }
        }}
        className="cursor-pointer"
      >
        <rect
          x={cx - NW / 2}
          y={y}
          width={NW}
          height={NH}
          rx={gate ? 4 : NH / 2}
          className={cn(
            on ? "fill-primary-bg stroke-primary" : "fill-surface-1 stroke-surface-border",
          )}
          strokeWidth={on || id === spec.top_id ? 2 : 1}
        />
        <text
          x={cx}
          y={y + 18}
          textAnchor="middle"
          className="fill-text-primary text-[12px] font-semibold"
        >
          {n.label.length > 18 ? `${n.label.slice(0, 17)}…` : n.label}
        </text>
        <text x={cx} y={y + 34} textAnchor="middle" className="fill-text-secondary text-[11px]">
          {gate
            ? `${gateText(n)}${p != null ? ` · ${formatP(p)}` : ""}`
            : p != null
              ? `p = ${formatP(p)}`
              : "—"}
        </text>
        {id === spec.top_id ? (
          <text
            x={cx}
            y={y - 6}
            textAnchor="middle"
            className="fill-primary text-[10px] font-semibold uppercase"
          >
            {labels.top}
          </text>
        ) : null}
      </g>,
    );
    if (!gate) return;
    let cxk = x;
    n.inputs.forEach((c, i) => {
      const cw = width(c, by, depth + 1);
      const childCx = cxk + cw / 2;
      parts.push(
        <path
          key={`${key}-e${i}`}
          d={`M${cx} ${y + NH} V${y + NH + VGAP / 2} H${childCx} V${y + NH + VGAP}`}
          fill="none"
          className="stroke-text-muted"
          // The condition of an inhibit gate (its second input) is drawn dashed.
          strokeDasharray={n.node_type === "inhibit" && i === 1 ? "4 3" : undefined}
        />,
      );
      draw(c, cxk, y + NH + VGAP, depth + 1, `${key}.${i}`);
      cxk += cw + HGAP;
    });
  };
  draw(spec.top_id, 20, 18, 0, "t");
  return (
    <figure className="m-0 overflow-x-auto">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label={labels.title}
        style={{ minWidth: Math.min(W, 900) }}
        className="block h-auto w-full"
      >
        {parts}
      </svg>
      <ChartDataTable
        caption={labels.title}
        headers={["", "p"]}
        rows={spec.nodes.map((n) => {
          const p = pOf(n.id);
          return [n.label, p != null ? formatP(p) : "—"];
        })}
      />
    </figure>
  );
}

export function SystemFtaEditor({
  spec,
  onChange,
  selected,
  onSelect,
  result,
  evalError,
  equipment,
  fit,
  editable,
}: {
  spec: FtSpec;
  onChange: (s: FtSpec) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  result: FtResult | null;
  /** Why the model could not be evaluated (shown instead of "computing…"). */
  evalError: unknown;
  equipment: EquipmentLife[];
  fit: [number, number] | null;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  const { formatP, formatDecimal } = useFtFormat();
  const node = spec.nodes.find((n) => n.id === selected) ?? null;
  const gates = spec.nodes.filter((n) => n.node_type !== "basic");
  const groups = spec.ccf_groups ?? [];

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <RamsCard
        title={t("rams.system.ftaTitle", {
          top: spec.nodes.find((n) => n.id === spec.top_id)?.label ?? "",
        })}
        help={t("rams.system.ftaHint")}
        actions={
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            {t("rams.system.topEvent")}
            <select
              className={RAMS_SELECT_CLASS}
              value={spec.top_id}
              disabled={!editable}
              onChange={(e) => onChange({ ...spec, top_id: e.target.value })}
            >
              {gates.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
        }
      >
        <FtDiagram
          spec={spec}
          selected={selected}
          onSelect={onSelect}
          result={result}
          formatP={formatP}
          labels={{
            title: t("rams.system.ftaTitle", { top: "" }),
            and: t("rams.system.and"),
            or: t("rams.system.or"),
            vote: (k, n) => t("rams.system.kOfN", { k, n }),
            inhibit: t("rams.system.inhibit"),
            top: t("rams.system.topEvent"),
            select: (label, p) => t("rams.system.selectEvent", { label, p }),
          }}
        />
      </RamsCard>
      <div className="grid content-start gap-4">
        <RamsCard
          title={
            node ? t("rams.system.nodeTitle", { label: node.label }) : t("rams.system.pickNode")
          }
        >
          {node ? (
            <FtNodeForm
              spec={spec}
              node={node}
              onChange={onChange}
              onSelect={onSelect}
              equipment={equipment}
              fit={fit}
              editable={editable}
            />
          ) : (
            <p className="text-sm text-text-muted">{t("rams.system.pickNodeHint")}</p>
          )}
        </RamsCard>
        <CcfGroupsCard spec={spec} onChange={onChange} editable={editable} />
        <RamsCard
          title={t("rams.system.resultsTitle", {
            hours: formatDecimal(result?.mission_hours ?? 0, 0),
          })}
        >
          <FtResultState spec={spec} result={result} evalError={evalError}>
            {(r) => (
              <>
                <FtTopTile result={r} />
                <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-text-secondary">
                  {t("rams.system.cutSets")}
                </h4>
                <div className="mt-1">
                  <FtCutSetsTable result={r} />
                </div>
                <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-text-secondary">
                  {t("rams.system.importance")}
                </h4>
                <div className="mt-1">
                  <FtImportanceTable result={r} hasGroups={groups.length > 0} />
                </div>
              </>
            )}
          </FtResultState>
        </RamsCard>
      </div>
    </div>
  );
}

/** Members, model and factors of the common-cause groups (IEC 61508-6 Annex D, NUREG/CR-5485). */
export function CcfGroupsCard({
  spec,
  onChange,
  editable,
}: {
  spec: FtSpec;
  onChange: (s: FtSpec) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  const groups = spec.ccf_groups ?? [];
  const basics = spec.nodes.filter((n) => n.node_type === "basic");
  const setGroups = (next: FtCcfGroup[]) => onChange({ ...spec, ccf_groups: next });
  const patch = (id: string, p: Partial<FtCcfGroup>) =>
    setGroups(groups.map((g) => (g.id === id ? { ...g, ...p } : g)));
  // A basic event belongs to one group at most.
  const takenElsewhere = (groupId: string, eventId: string) =>
    groups.some((g) => g.id !== groupId && g.members.includes(eventId));
  // Identical components: every member takes the value source of the first one.
  const alignSources = (g: FtCcfGroup) => {
    const first = spec.nodes.find((n) => n.id === g.members[0]);
    if (!first) return;
    onChange({
      ...spec,
      nodes: spec.nodes.map((n) =>
        g.members.includes(n.id) && n.id !== first.id ? { ...n, source: first.source } : n,
      ),
    });
  };
  // Factors are entered as percentages and stored as fractions.
  const pct = (v: number | null) => (v == null ? null : v * 100);
  const frac = (v: number | null) => (v == null ? null : v / 100);
  if (basics.length < 2 && groups.length === 0) return null;
  return (
    <RamsCard
      title={t("rams.system.ccfTitle")}
      help={t("rams.system.ccfHint")}
      actions={
        editable ? (
          <Button
            variant="outline"
            onClick={() =>
              setGroups([
                ...groups,
                {
                  id: newNodeId("ccf"),
                  label: t("rams.system.ccfNewGroup", { n: groups.length + 1 }),
                  model: "beta_factor",
                  members: [],
                  beta: null,
                  gamma: null,
                  delta: null,
                },
              ])
            }
          >
            <Layers aria-hidden />
            {t("rams.system.ccfAdd")}
          </Button>
        ) : null
      }
    >
      {groups.length === 0 ? (
        <p className="text-sm text-text-muted">{t("rams.system.ccfEmpty")}</p>
      ) : (
        <div className="grid gap-4">
          {groups.map((g) => {
            const m = g.members.length;
            const mgl = g.model === "mgl";
            return (
              <fieldset
                key={g.id}
                className="grid gap-3 rounded-control border border-surface-border p-3"
              >
                <legend className="px-1 text-xs font-semibold text-text-secondary">
                  {g.label}
                </legend>
                <Field label={t("rams.system.label")}>
                  <Input
                    value={g.label}
                    disabled={!editable}
                    onChange={(e) => patch(g.id, { label: e.target.value })}
                  />
                </Field>
                <Choice
                  label={t("rams.system.ccfModel")}
                  value={g.model}
                  options={FT_CCF_MODELS.map((k) => ({
                    value: k,
                    label: t(`rams.system.ccfModels.${k}`),
                  }))}
                  disabled={!editable}
                  onChange={(model) => patch(g.id, { model })}
                />
                <div className="grid gap-1 text-xs font-medium text-text-secondary">
                  {t("rams.system.ccfMembers")}
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {basics.map((n) => (
                      <label
                        key={n.id}
                        className="inline-flex items-center gap-2 text-sm font-normal text-text-primary"
                      >
                        <input
                          type="checkbox"
                          checked={g.members.includes(n.id)}
                          disabled={!editable || takenElsewhere(g.id, n.id)}
                          onChange={(e) =>
                            patch(g.id, {
                              members: e.target.checked
                                ? [...g.members, n.id]
                                : g.members.filter((x) => x !== n.id),
                            })
                          }
                        />
                        {n.label}
                      </label>
                    ))}
                  </div>
                  {mgl && m > 4 ? (
                    <span className="text-[11px] font-normal text-text-muted">
                      {t("rams.system.ccfMglMax")}
                    </span>
                  ) : null}
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label={t("rams.system.ccfBeta")} hint={t("rams.system.ccfBetaHint")}>
                    <DecimalField
                      decimals={2}
                      min={0}
                      max={100}
                      value={pct(g.beta)}
                      disabled={!editable}
                      onValueChange={(v) => patch(g.id, { beta: frac(v) })}
                    />
                  </Field>
                  {mgl && m >= 3 ? (
                    <Field label={t("rams.system.ccfGamma")} hint={t("rams.system.ccfGammaHint")}>
                      <DecimalField
                        decimals={2}
                        min={0}
                        max={100}
                        value={pct(g.gamma)}
                        disabled={!editable}
                        onValueChange={(v) => patch(g.id, { gamma: frac(v) })}
                      />
                    </Field>
                  ) : null}
                  {mgl && m >= 4 ? (
                    <Field label={t("rams.system.ccfDelta")} hint={t("rams.system.ccfDeltaHint")}>
                      <DecimalField
                        decimals={2}
                        min={0}
                        max={100}
                        value={pct(g.delta)}
                        disabled={!editable}
                        onValueChange={(v) => patch(g.id, { delta: frac(v) })}
                      />
                    </Field>
                  ) : null}
                </div>
                {editable ? (
                  <div className="flex flex-wrap gap-2">
                    {m >= 2 ? (
                      <Button variant="outline" onClick={() => alignSources(g)}>
                        {t("rams.system.ccfAlign", {
                          label: spec.nodes.find((n) => n.id === g.members[0])?.label ?? "",
                        })}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      onClick={() => setGroups(groups.filter((x) => x.id !== g.id))}
                    >
                      <Trash2 aria-hidden />
                      {t("rams.system.ccfRemove")}
                    </Button>
                  </div>
                ) : null}
              </fieldset>
            );
          })}
        </div>
      )}
    </RamsCard>
  );
}
