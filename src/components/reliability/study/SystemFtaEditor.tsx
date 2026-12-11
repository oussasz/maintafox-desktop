/**
 * Fault tree editor of a study: OR / AND / k-out-of-n / inhibit gates and named basic events drawn
 * as a tree, and common-cause groups (β-factor or MGL) over identical basic events; the top event
 * is the gate chosen by name. Results (top-event probability, minimal cut sets and importance
 * measures) are computed by the backend on every change, without saving.
 */
import { ArrowLeftRight, CircleDot, GitMerge, Layers, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  FT_CCF_MODELS,
  FT_GATE_TYPES,
  type EquipmentLife,
  type FtCcfGroup,
  type FtNode,
  type FtResult,
  type FtSpec,
} from "@/services/reliability-model-service";

import { Choice, Field } from "./AvailabilityMarkovTool";
import { SourceFields, defaultSource } from "./SourceFields";
import { newNodeId } from "./SystemRbdEditor";
import {
  ChartDataTable,
  RAMS_SELECT_CLASS,
  RAMS_TABLE_FRAME,
  RamsCallout,
  RamsCard,
} from "./rams-ui";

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
  const { formatDecimal } = useFormatters();
  const formatP = (v: number) => (v > 0 && v < 0.001 ? v.toExponential(2) : formatDecimal(v, 4));
  const node = spec.nodes.find((n) => n.id === selected) ?? null;
  const gates = spec.nodes.filter((n) => n.node_type !== "basic");
  const groups = spec.ccf_groups ?? [];
  const labelOf = (id: string | undefined) =>
    (id != null ? spec.nodes.find((n) => n.id === id)?.label : undefined) ?? "—";

  const patch = (id: string, p: Partial<FtNode>) =>
    onChange({ ...spec, nodes: spec.nodes.map((n) => (n.id === id ? { ...n, ...p } : n)) });

  const addInput = (parentId: string, type: FtNode["node_type"]) => {
    const id = newNodeId(type === "basic" ? "e" : "g");
    onChange({
      ...spec,
      nodes: [
        ...spec.nodes.map((n) => (n.id === parentId ? { ...n, inputs: [...n.inputs, id] } : n)),
        {
          id,
          label: type === "basic" ? t("rams.system.newEvent") : t("rams.system.newGate"),
          node_type: type,
          inputs: [],
          source:
            type === "basic" ? defaultSource(fit ? "study_fit" : "probability", equipment) : null,
        },
      ],
    });
    onSelect(id);
  };

  const linkExisting = (parentId: string, childId: string) =>
    onChange({
      ...spec,
      nodes: spec.nodes.map((n) =>
        n.id === parentId && !n.inputs.includes(childId)
          ? { ...n, inputs: [...n.inputs, childId] }
          : n,
      ),
    });

  const remove = (id: string) => {
    const drop = new Set<string>([id]);
    // Inputs used only under the removed node go with it.
    const walk = (x: string) =>
      spec.nodes
        .find((n) => n.id === x)
        ?.inputs.forEach((c) => {
          if (!spec.nodes.some((n) => !drop.has(n.id) && n.inputs.includes(c))) {
            drop.add(c);
            walk(c);
          }
        });
    walk(id);
    onChange({
      ...spec,
      nodes: spec.nodes
        .filter((n) => !drop.has(n.id))
        .map((n) => ({ ...n, inputs: n.inputs.filter((c) => !drop.has(c)) })),
      // A removed event leaves its common-cause group.
      ccf_groups: groups.map((g) => ({ ...g, members: g.members.filter((m) => !drop.has(m)) })),
    });
    onSelect(spec.top_id);
  };

  const issueText = (code: string, nodeId: string) =>
    t(`rams.system.issue.${code}`, {
      node:
        spec.nodes.find((n) => n.id === nodeId)?.label ??
        groups.find((g) => g.id === nodeId)?.label ??
        "",
    });
  const reachable = new Set<string>();
  const mark = (x: string) => {
    if (reachable.has(x)) return;
    reachable.add(x);
    spec.nodes.find((n) => n.id === x)?.inputs.forEach(mark);
  };
  mark(spec.top_id);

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
            // Keyed by node: the number fields keep their own text while typing, so another
            // node must start from its own values (they showed the previous node's).
            <div key={node.id} className="grid gap-3">
              <label className="grid gap-1 text-xs font-medium text-text-secondary">
                {t("rams.system.label")}
                <Input
                  value={node.label}
                  disabled={!editable}
                  onChange={(e) => patch(node.id, { label: e.target.value })}
                />
              </label>
              {node.node_type === "basic" ? (
                <SourceFields
                  source={node.source}
                  kinds={[
                    "study_fit",
                    "equipment_history",
                    "probability",
                    "rate",
                    "weibull",
                    "exponential",
                  ]}
                  equipment={equipment}
                  fit={fit}
                  disabled={!editable}
                  onChange={(source) => patch(node.id, { source })}
                />
              ) : (
                <>
                  <Choice
                    label={t("rams.system.gate")}
                    value={node.node_type as (typeof FT_GATE_TYPES)[number]}
                    options={FT_GATE_TYPES.map((k) => ({
                      value: k,
                      label: t(`rams.system.${k}Long`),
                    }))}
                    disabled={!editable}
                    // k is the vote gate's own: another gate type does not keep it.
                    onChange={(k) =>
                      patch(node.id, { node_type: k, k: k === "vote" ? (node.k ?? null) : null })
                    }
                  />
                  {node.node_type === "vote" ? (
                    <Field label={t("rams.system.voteK")} hint={t("rams.system.voteHint")}>
                      <select
                        className={RAMS_SELECT_CLASS}
                        value={node.k ?? ""}
                        disabled={!editable || node.inputs.length === 0}
                        onChange={(e) =>
                          patch(node.id, { k: e.target.value ? Number(e.target.value) : null })
                        }
                      >
                        <option value="">{t("rams.fmeca.choose")}</option>
                        {node.inputs.map((_, i) => (
                          <option key={i + 1} value={i + 1}>
                            {t("rams.system.kOfN", { k: i + 1, n: node.inputs.length })}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}
                  {node.node_type === "inhibit" ? (
                    <div className="grid gap-2 text-sm">
                      <p className="text-xs text-text-muted">{t("rams.system.inhibitHint")}</p>
                      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                        <dt className="text-text-secondary">{t("rams.system.inhibitInput")}</dt>
                        <dd>{labelOf(node.inputs[0])}</dd>
                        <dt className="text-text-secondary">{t("rams.system.inhibitCondition")}</dt>
                        <dd>{labelOf(node.inputs[1])}</dd>
                      </dl>
                      {editable && node.inputs.length === 2 ? (
                        <Button
                          variant="outline"
                          className="justify-self-start"
                          onClick={() => patch(node.id, { inputs: [...node.inputs].reverse() })}
                        >
                          <ArrowLeftRight aria-hidden />
                          {t("rams.system.inhibitSwap")}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {editable ? (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" onClick={() => addInput(node.id, "basic")}>
                        <CircleDot aria-hidden />
                        {t("rams.system.addEvent")}
                      </Button>
                      <Button variant="outline" onClick={() => addInput(node.id, "or")}>
                        <GitMerge aria-hidden />
                        {t("rams.system.addGate")}
                      </Button>
                      <label className="grid gap-1 text-xs font-medium text-text-secondary">
                        {t("rams.system.linkEvent")}
                        <select
                          className={RAMS_SELECT_CLASS}
                          value=""
                          onChange={(e) => e.target.value && linkExisting(node.id, e.target.value)}
                        >
                          <option value="">{t("rams.fmeca.choose")}</option>
                          {spec.nodes
                            .filter((n) => n.node_type === "basic" && !node.inputs.includes(n.id))
                            .map((n) => (
                              <option key={n.id} value={n.id}>
                                {n.label}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                  ) : null}
                </>
              )}
              {editable && node.id !== spec.top_id ? (
                <Button
                  variant="ghost"
                  className="justify-self-start"
                  onClick={() => remove(node.id)}
                >
                  <Trash2 aria-hidden />
                  {t("rams.system.remove")}
                </Button>
              ) : null}
              {!reachable.has(node.id) ? (
                <p className="text-xs text-text-muted">{t("rams.system.unreachable")}</p>
              ) : null}
            </div>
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
          {evalError != null ? (
            <RamsCallout tone="danger" title={t("rams.system.evalError")}>
              {describeAppError(evalError).title}
            </RamsCallout>
          ) : result == null ? (
            <p className="text-sm text-text-muted">{t("rams.system.computing")}</p>
          ) : result.issues.length > 0 ? (
            <RamsCallout tone="warning" title={t("rams.system.incomplete")}>
              <ul className="list-disc ps-4">
                {result.issues.map((i, k) => (
                  <li key={k}>{issueText(i.code, i.node_id)}</li>
                ))}
              </ul>
            </RamsCallout>
          ) : (
            <>
              <KpiTile
                label={t("rams.system.topProbability")}
                value={formatP(result.top_probability ?? 0)}
                hint={t(
                  `rams.system.method.${result.probability_method ?? "exact_inclusion_exclusion"}`,
                )}
              />
              <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-text-secondary">
                {t("rams.system.cutSets")}
              </h4>
              <div className={`${RAMS_TABLE_FRAME} mt-1`}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                      <th className="px-3 py-2 text-start">{t("rams.system.colCutSet")}</th>
                      <th className="px-3 py-2 text-end">p</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.cut_sets.map((c, i) => (
                      <tr key={i} className="h-9 border-t border-surface-border">
                        <td className="px-3">{c.labels.join(" + ")}</td>
                        <td className="px-3 text-end font-mono">{formatP(c.probability)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-text-secondary">
                {t("rams.system.importance")}
              </h4>
              <div className={`${RAMS_TABLE_FRAME} mt-1`}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                      <th className="px-3 py-2 text-start">{t("rams.system.colEvent")}</th>
                      <th className="px-3 py-2 text-end">p</th>
                      <th className="px-3 py-2 text-end">
                        <span className="inline-flex items-center gap-f3">
                          FV
                          <HelpHint label={"FV"} align="end">
                            {t("rams.system.fvHint")}
                          </HelpHint>
                        </span>
                      </th>
                      <th className="px-3 py-2 text-end">
                        <span className="inline-flex items-center gap-f3">
                          {t("rams.system.colBirnbaum")}
                          <HelpHint label={t("rams.system.colBirnbaum")} align="end">
                            {t("rams.system.birnbaumHint")}
                          </HelpHint>
                        </span>
                      </th>
                      <th className="px-3 py-2 text-end">
                        <span className="inline-flex items-center gap-f3">
                          RAW
                          <HelpHint label={"RAW"} align="end">
                            {t("rams.system.rawHint")}
                          </HelpHint>
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.events.map((e) => (
                      <tr key={e.id} className="h-9 border-t border-surface-border">
                        <td className="px-3">
                          {e.label}
                          {e.common_cause_group ? (
                            <span className="ms-2 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] text-text-secondary">
                              {t("rams.system.ccfEvent")}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 text-end font-mono">
                          {formatP(e.independent_probability ?? e.probability)}
                        </td>
                        <td className="px-3 text-end font-mono">
                          {formatDecimal(e.fussell_vesely * 100, 0)} %
                        </td>
                        <td className="px-3 text-end font-mono">{formatP(e.birnbaum)}</td>
                        <td className="px-3 text-end font-mono">
                          {formatDecimal(e.risk_achievement_worth, 1)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {groups.length > 0 ? (
                <p className="mt-2 text-xs text-text-muted">{t("rams.system.ccfImportanceNote")}</p>
              ) : null}
            </>
          )}
        </RamsCard>
      </div>
    </div>
  );
}

/** Members, model and factors of the common-cause groups (IEC 61508-6 Annex D, NUREG/CR-5485). */
function CcfGroupsCard({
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
