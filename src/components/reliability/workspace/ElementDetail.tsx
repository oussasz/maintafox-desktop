/**
 * Form of the element picked on the canvas or in a grid, shown under the right panel's grids:
 * a block's name, life law and repair time, a vote's threshold, a common-cause group, a wire,
 * a text. With several elements picked it offers the group actions; with none, a one-line hint.
 * Every field is one row: its label on the left, its control on the right.
 */
import { ExternalLink, GitMerge, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { SourceFields } from "@/components/reliability/study/SourceFields";
import { RAMS_SELECT_CLASS } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import { assetRecordPath } from "@/lib/asset-record-path";
import { cn } from "@/lib/utils";

import type { DocKey } from "./StudyWorkspace";
import { addCcf, removeItems, updateCcf, updateNode, updateText, voteSize } from "./rbd-doc";
import { nodeName } from "./rbd-labels";
import type { RbdWorkspace } from "./useRbdWorkspace";

const SELECT = cn(RAMS_SELECT_CLASS, "w-full");

function Row({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-f34 grid-cols-[89px_minmax(0,1fr)] items-center gap-x-f13">
      <span className="whitespace-nowrap text-sm text-text-muted">{label}</span>
      <span className="flex min-w-0 items-center gap-f8">
        <span className="min-w-0 flex-1">{children}</span>
        {help ? <HelpHint label={label}>{help}</HelpHint> : null}
      </span>
    </div>
  );
}

export function ElementDetail({
  ws,
  editable,
  onOpenDocument,
}: {
  ws: RbdWorkspace;
  editable: boolean;
  onOpenDocument: (d: DocKey) => void;
}) {
  const { t } = useTranslation("reliability");
  const navigate = useNavigate();
  const { doc, selection } = ws;
  // The vote whose number is erased: the field stays empty and the diagram keeps its number
  // until a new one is typed (it saves itself, so nothing is written meanwhile).
  const [emptiedVote, setEmptiedVote] = useState<string | null>(null);
  const equipment = ws.model?.equipment ?? [];
  const fit = ws.model?.fit ?? null;

  const remove = (ids: readonly string[]) => {
    ws.edit((d) => removeItems(d, ids));
    ws.select([]);
  };

  /** Title (a name typed in place when `onRename` is given), actions on the right, then the rows. */
  const shell = (
    title: string,
    body: ReactNode,
    actions?: ReactNode,
    onRename?: (name: string) => void,
  ) => (
    <section
      aria-label={title}
      className="grid max-h-[55%] shrink-0 content-start gap-f3 overflow-auto border-t border-surface-border px-f13 py-f8"
    >
      <header className="flex min-h-f34 items-center justify-between gap-f8">
        {onRename ? (
          <Input
            value={title}
            disabled={!editable}
            aria-label={t("rams.workspace.detail.name")}
            className="h-f34 min-w-0 flex-1 border-transparent bg-transparent px-0 text-sm font-semibold shadow-none hover:border-surface-border focus-visible:px-f8"
            onChange={(e) => onRename(e.target.value)}
          />
        ) : (
          <h3 className="m-0 min-w-0 truncate text-sm font-semibold" title={title}>
            {title}
          </h3>
        )}
        <div className="flex shrink-0 items-center gap-f8">{actions}</div>
      </header>
      {body}
    </section>
  );

  const deleteButton = (ids: readonly string[]) => (
    <Button
      variant="outline"
      className="size-f34 shrink-0 rounded-full p-0"
      disabled={!editable}
      title={t("rams.workspace.detail.delete")}
      aria-label={t("rams.workspace.detail.delete")}
      onClick={() => remove(ids)}
    >
      <Trash2 aria-hidden />
    </Button>
  );

  if (selection.length === 0) {
    return (
      <p className="m-0 shrink-0 border-t border-surface-border px-f13 py-f13 text-sm text-text-muted">
        {t("rams.workspace.detail.none")}
      </p>
    );
  }

  if (selection.length > 1) {
    const blocks = selection.filter((id) =>
      doc.nodes.some((n) => n.id === id && n.kind === "block"),
    );
    return shell(
      t("rams.workspace.detail.many", { count: selection.length }),
      blocks.length >= 2 ? (
        <Button
          variant="outline"
          className="h-f34 justify-start gap-f8 rounded-full"
          disabled={!editable}
          onClick={() => {
            let id = "";
            ws.edit((d) => {
              const r = addCcf(d, blocks, t("rams.workspace.ccf.defaultName"));
              if (!r) return d;
              id = r.id;
              return r.doc;
            });
            queueMicrotask(() => id && ws.select([id]));
          }}
        >
          <GitMerge aria-hidden />
          {t("rams.workspace.detail.groupCcf")}
        </Button>
      ) : null,
      deleteButton(selection),
    );
  }

  const id = selection[0] as string;
  const node = doc.nodes.find((n) => n.id === id);

  if (node?.kind === "block") {
    const eq =
      node.source?.kind === "equipment_history"
        ? equipment.find(
            (e) => e.equipment_id === (node.source as { equipment_id: number }).equipment_id,
          )
        : undefined;
    const groups = doc.ccf.filter((g) => g.page === node.page);
    const member = doc.ccf.find((g) => g.members.includes(node.id));
    return shell(
      node.label,
      <>
        <SourceFields
          inline
          sourceLabel={t("rams.workspace.detail.law")}
          source={node.source}
          kinds={["study_fit", "equipment_history", "weibull", "exponential", "reliability"]}
          equipment={equipment}
          fit={fit}
          disabled={!editable}
          onChange={(source) => ws.edit((d) => updateNode(d, node.id, { source }))}
        />
        <Row label={t("rams.workspace.detail.mttr")} help={t("rams.workspace.detail.mttrHelp")}>
          <DecimalField
            decimals={3}
            min={0}
            value={node.mttr_hours ?? null}
            disabled={!editable}
            onValueChange={(v) =>
              ws.edit((d) => updateNode(d, node.id, { mttr_hours: v != null && v > 0 ? v : null }))
            }
          />
        </Row>
        <Row label={t("rams.workspace.detail.group")} help={t("rams.workspace.detail.groupHelp")}>
          <Input
            value={node.group ?? ""}
            disabled={!editable}
            onChange={(e) =>
              ws.edit((d) => updateNode(d, node.id, { group: e.target.value || null }))
            }
          />
        </Row>
        <Row label={t("rams.workspace.detail.ccf")}>
          <select
            className={SELECT}
            value={member?.id ?? ""}
            disabled={!editable}
            onChange={(e) =>
              ws.edit((d) => {
                let next = d;
                for (const g of d.ccf) {
                  if (g.members.includes(node.id) && g.id !== e.target.value) {
                    next = updateCcf(next, g.id, {
                      members: g.members.filter((m) => m !== node.id),
                    });
                  }
                }
                const target = next.ccf.find((g) => g.id === e.target.value);
                if (target && !target.members.includes(node.id)) {
                  next = updateCcf(next, target.id, { members: [...target.members, node.id] });
                }
                return next;
              })
            }
          >
            <option value="">{t("rams.workspace.detail.noCcf")}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Row>
        <div className="flex flex-wrap items-center gap-f8 pt-f3">
          {eq ? (
            <Button
              variant="outline"
              className="h-f34 gap-f8 rounded-full"
              onClick={() => navigate(assetRecordPath(eq.equipment_id))}
            >
              <ExternalLink aria-hidden />
              {t("rams.workspace.detail.openEquipment")}
            </Button>
          ) : null}
          <Button
            variant="outline"
            className="h-f34 rounded-full"
            onClick={() => onOpenDocument("life")}
          >
            {t("rams.workspace.detail.openLife")}
          </Button>
        </div>
      </>,
      deleteButton([node.id]),
      (label) => ws.edit((d) => updateNode(d, node.id, { label })),
    );
  }

  if (node?.kind === "vote") {
    const n = voteSize(doc, node.id);
    return shell(
      nodeName(node, doc, t),
      <Row label={t("rams.workspace.detail.voteK")} help={t("rams.workspace.detail.voteHelp")}>
        <DecimalField
          key={node.id}
          decimals={0}
          min={1}
          max={Math.max(1, n)}
          value={emptiedVote === node.id ? null : (node.k ?? 1)}
          disabled={!editable}
          onValueChange={(v) => {
            if (v == null) {
              setEmptiedVote(node.id);
              return;
            }
            setEmptiedVote(null);
            ws.edit((d) =>
              updateNode(d, node.id, {
                k: Math.max(1, Math.min(Math.max(1, n), Math.round(v))),
              }),
            );
          }}
        />
        {emptiedVote === node.id ? (
          <p role="alert" className="text-xs text-tone-danger-fg">
            {t("rams.workspace.detail.voteKEmpty", { k: node.k ?? 1 })}
          </p>
        ) : null}
      </Row>,
      deleteButton([node.id]),
    );
  }

  if (node?.kind === "subsystem") {
    return shell(
      node.label,
      <Row label={t("rams.workspace.detail.subPage")}>
        <select
          className={SELECT}
          value={node.sub_page ?? ""}
          disabled={!editable}
          onChange={(e) =>
            ws.edit((d) => updateNode(d, node.id, { sub_page: e.target.value || null }))
          }
        >
          <option value="">{t("rams.workspace.detail.choose")}</option>
          {doc.pages
            .filter((p) => p.id !== node.page)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </Row>,
      deleteButton([node.id]),
      (label) => ws.edit((d) => updateNode(d, node.id, { label })),
    );
  }

  if (node) {
    // Entry or exit.
    return shell(nodeName(node, doc, t), null, deleteButton([node.id]));
  }

  const edge = doc.edges.find((e) => e.id === id);
  if (edge) {
    const from = doc.nodes.find((n) => n.id === edge.from);
    const to = doc.nodes.find((n) => n.id === edge.to);
    return shell(
      `${from ? nodeName(from, doc, t) : ""} → ${to ? nodeName(to, doc, t) : ""}`,
      null,
      deleteButton([edge.id]),
    );
  }

  const group = doc.ccf.find((g) => g.id === id);
  if (group) {
    return shell(
      group.name,
      <>
        <Row label={t("rams.workspace.detail.beta")} help={t("rams.workspace.detail.betaHelp")}>
          <DecimalField
            decimals={1}
            min={0}
            max={100}
            value={group.beta == null ? null : group.beta * 100}
            disabled={!editable}
            onValueChange={(v) =>
              ws.edit((d) =>
                updateCcf(d, group.id, {
                  beta: v == null ? null : Math.max(0, Math.min(100, v)) / 100,
                }),
              )
            }
          />
        </Row>
        <Row label={t("rams.workspace.grid.state")} help={t("rams.workspace.ccf.notAppliedHelp")}>
          <StatusChip tone="warning" label={t("rams.workspace.ccf.notApplied")} />
        </Row>
      </>,
      deleteButton([group.id]),
      (name) => ws.edit((d) => updateCcf(d, group.id, { name })),
    );
  }

  const text = doc.texts.find((x) => x.id === id);
  if (text) {
    return shell(
      t("rams.workspace.detail.text"),
      <Row label={t("rams.workspace.detail.text")}>
        <Input
          value={text.text}
          disabled={!editable}
          onChange={(e) => ws.edit((d) => updateText(d, text.id, e.target.value))}
        />
      </Row>,
      deleteButton([text.id]),
    );
  }

  const chart = doc.charts.find((c) => c.id === id);
  if (chart) {
    return shell(t("rams.workspace.chart.title"), null, deleteButton([chart.id]));
  }
  return null;
}
