/**
 * Pieces of the fault-tree screens shared by the classic editor and the canvas workspace: the form
 * of an event or a gate, and the result blocks (top-event probability, cut sets, importance).
 */
import { ArrowLeftRight, CircleDot, GitMerge, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { Button } from "@/components/ui/button";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import {
  FT_GATE_TYPES,
  type EquipmentLife,
  type FtNode,
  type FtResult,
  type FtSpec,
} from "@/services/reliability-model-service";

import { Choice, Field } from "./AvailabilityMarkovTool";
import { SourceFields, defaultSource } from "./SourceFields";
import { newNodeId } from "./SystemRbdEditor";
import { RAMS_SELECT_CLASS, RAMS_TABLE_FRAME, RamsCallout } from "./rams-ui";

/** Probabilities: small ones in scientific notation, the others to four decimals. */
export function useFtFormat() {
  const { formatDecimal } = useFormatters();
  const formatP = (v: number) => (v > 0 && v < 0.001 ? v.toExponential(2) : formatDecimal(v, 4));
  return { formatP, formatDecimal };
}

/** Elements reachable from the top event. */
function reachableFrom(spec: FtSpec): Set<string> {
  const seen = new Set<string>();
  const mark = (x: string) => {
    if (seen.has(x)) return;
    seen.add(x);
    spec.nodes.find((n) => n.id === x)?.inputs.forEach(mark);
  };
  mark(spec.top_id);
  return seen;
}

/** Form of the selected event or gate: name, value source or gate type, inputs, removal. */
export function FtNodeForm({
  spec,
  node,
  onChange,
  onSelect,
  onRemove,
  equipment,
  fit,
  editable,
}: {
  spec: FtSpec;
  node: FtNode;
  onChange: (s: FtSpec) => void;
  onSelect: (id: string | null) => void;
  /** Removes the element; without it the classic editor's rule applies (its own inputs go too). */
  onRemove?: (id: string) => void;
  equipment: EquipmentLife[];
  fit: [number, number] | null;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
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

  const cascadeRemove = (id: string) => {
    const groups = spec.ccf_groups ?? [];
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

  return (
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
          onClick={() => (onRemove ?? cascadeRemove)(node.id)}
        >
          <Trash2 aria-hidden />
          {t("rams.system.remove")}
        </Button>
      ) : null}
      {!reachableFrom(spec).has(node.id) ? (
        <p className="text-xs text-text-muted">{t("rams.system.unreachable")}</p>
      ) : null}
    </div>
  );
}

/**
 * What stands in place of a result: the engine's refusal, "computing…", or the points the tree
 * still lacks; once the tree is complete, `children` receives the result.
 */
export function FtResultState({
  spec,
  result,
  evalError,
  children,
}: {
  spec: FtSpec;
  result: FtResult | null;
  evalError: unknown;
  children: (r: FtResult) => ReactNode;
}) {
  const { t } = useTranslation("reliability");
  const groups = spec.ccf_groups ?? [];
  const issueText = (code: string, nodeId: string) =>
    t(`rams.system.issue.${code}`, {
      node:
        spec.nodes.find((n) => n.id === nodeId)?.label ??
        groups.find((g) => g.id === nodeId)?.label ??
        "",
    });
  if (evalError != null)
    return (
      <RamsCallout tone="danger" title={t("rams.system.evalError")}>
        {describeAppError(evalError).title}
      </RamsCallout>
    );
  if (result == null)
    return <p className="text-sm text-text-muted">{t("rams.system.computing")}</p>;
  if (result.issues.length > 0)
    return (
      <RamsCallout tone="warning" title={t("rams.system.incomplete")}>
        <ul className="list-disc ps-4">
          {result.issues.map((i, k) => (
            <li key={k}>{issueText(i.code, i.node_id)}</li>
          ))}
        </ul>
      </RamsCallout>
    );
  return <>{children(result)}</>;
}

export function FtTopTile({ result }: { result: FtResult }) {
  const { t } = useTranslation("reliability");
  const { formatP } = useFtFormat();
  return (
    <KpiTile
      label={t("rams.system.topProbability")}
      value={formatP(result.top_probability ?? 0)}
      hint={t(`rams.system.method.${result.probability_method ?? "exact_inclusion_exclusion"}`)}
    />
  );
}

export function FtCutSetsTable({ result }: { result: FtResult }) {
  const { t } = useTranslation("reliability");
  const { formatP } = useFtFormat();
  return (
    <div className={RAMS_TABLE_FRAME}>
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
  );
}

export function FtImportanceTable({ result, hasGroups }: { result: FtResult; hasGroups: boolean }) {
  const { t } = useTranslation("reliability");
  const { formatP, formatDecimal } = useFtFormat();
  const head = (label: string, hint: string) => (
    <th className="px-3 py-2 text-end">
      <span className="inline-flex items-center gap-f3">
        {label}
        <HelpHint label={label} align="end">
          {hint}
        </HelpHint>
      </span>
    </th>
  );
  return (
    <>
      <div className={RAMS_TABLE_FRAME}>
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
              <th className="px-3 py-2 text-start">{t("rams.system.colEvent")}</th>
              <th className="px-3 py-2 text-end">p</th>
              {head("FV", t("rams.system.fvHint"))}
              {head(t("rams.system.colBirnbaum"), t("rams.system.birnbaumHint"))}
              {head("RAW", t("rams.system.rawHint"))}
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
      {hasGroups ? (
        <p className="mt-2 text-xs text-text-muted">{t("rams.system.ccfImportanceNote")}</p>
      ) : null}
    </>
  );
}
