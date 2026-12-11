/**
 * Right panel of the Markov workspace: the tabbed grids (parameters, results, states,
 * transitions) and, under them, the form of the selected state, transition or note. A row picks
 * its element on the canvas and an element picked on the canvas lights its row.
 */
import { LayoutGrid, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { SavedSourceLine } from "@/components/reliability/study/AvailabilitySaved";
import {
  MAX_STATE_LABEL_CHARS,
  MAX_TIME_HOURS,
  MIN_TIME_HOURS,
  constantRateWarning,
  unitTimesFrom,
} from "@/components/reliability/study/availability-defaults";
import { Choice, RamsReadOnlyNote, useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import { MARKOV_TEMPLATES, type MarkovTemplate } from "@/services/reliability-model-service";
import { P } from "@shared/rbac/permissions.generated";

import { setText } from "./graph-layout";
import { removeItems, toCustom, updateState, updateTransition } from "./markov-doc";
import { MarkovFigures, MarkovProbabilities } from "./markov-parts";
import type { MarkovWorkspace } from "./useMarkovWorkspace";
import { Grid, Kv } from "./workspace-grid";

export type MarkovPanelTab = "params" | "results" | "states" | "transitions";

const ROW1: readonly MarkovPanelTab[] = ["params", "results"];
const ROW2: readonly MarkovPanelTab[] = ["states", "transitions"];

const SELECT =
  "h-f34 w-full min-w-0 rounded-control border border-surface-border bg-surface-1 px-f8 text-sm";

export function MarkovPanel({
  mk,
  editable,
  stateLabel,
  rateText,
}: {
  mk: MarkovWorkspace;
  editable: boolean;
  /** Name of a state: "2 running, 0 failed" for a generated one, its own label otherwise. */
  stateLabel: (id: string, label: string) => string;
  rateText: (rate: number) => string;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const { can, reasonFor } = useRamsRight();
  const { draft, selection, select, edit, result, chain, generated, model } = mk;
  const [tab, setTab] = useState<MarkovPanelTab>("params");
  const selected = useMemo(() => new Set(selection), [selection]);
  const canEdit = editable;
  const custom = draft.template === "custom";

  // An element picked on the canvas shows its grid, when a grid is showing.
  const first = selection.length === 1 ? selection[0] : undefined;
  useEffect(() => {
    if (!first || tab === "params" || tab === "results") return;
    if (chain?.states.some((s) => s.id === first)) setTab("states");
    else if (first.includes(">") || draft.transitions.some((x) => x.key === first))
      setTab("transitions");
    // Only a new pick moves the grid: choosing another grid tab by hand stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  const stateRows = (chain?.states ?? []).map((s) => ({ ...s, id: s.id }));
  const probOf = (id: string) => result?.solution.states.find((s) => s.id === id)?.probability;
  const transRows = generated
    ? (chain?.transitions ?? []).map((x) => ({
        id: `${x.from}>${x.to}`,
        from: x.from,
        to: x.to,
        hours: x.rate_per_hour > 0 ? 1 / x.rate_per_hour : null,
      }))
    : draft.transitions.map((x) => ({ id: x.key, from: x.from, to: x.to, hours: x.hours }));
  const nameOf = (id: string) => {
    const s = chain?.states.find((x) => x.id === id);
    return s ? stateLabel(s.id, s.label) : id;
  };
  const counts: Record<MarkovPanelTab, number | null> = {
    params: null,
    results: null,
    states: stateRows.length,
    transitions: transRows.length,
  };

  const selectTemplate = (v: MarkovTemplate) =>
    edit((d) => {
      if (d.template === v) return d;
      if (v === "custom" && d.states.length === 0 && chain)
        return toCustom(d, chain, (s) => stateLabel(s.id, s.label));
      return { ...d, template: v };
    });

  const pickEquipment = (id: number | null) =>
    edit((d) => {
      const eq = model?.equipment.find((e) => e.equipment_id === id);
      if (!eq) return { ...d, equipmentId: id };
      const times = unitTimesFrom(eq);
      return { ...d, equipmentId: id, mut: times.up, mdt: times.down };
    });

  const warn = constantRateWarning(draft.template, model?.fit_beta_ci);

  let body: ReactNode;
  if (tab === "params") {
    body = (
      <dl className="m-0 grid py-f8 text-sm">
        <Kv wrap label={t("rams.availability.markov.architecture")}>
          <select
            className={SELECT}
            value={draft.template}
            disabled={!canEdit}
            aria-label={t("rams.availability.markov.architecture")}
            onChange={(e) => selectTemplate(e.target.value as MarkovTemplate)}
          >
            {MARKOV_TEMPLATES.map((k) => (
              <option key={k} value={k}>
                {t(`rams.availability.markov.templates.${k}`)}
              </option>
            ))}
          </select>
        </Kv>
        {custom ? (
          <>
            <Kv wrap label={t("rams.workspace.mk.layout")}>
              <Button
                variant="outline"
                className="h-f34 gap-f8 rounded-full"
                disabled={!canEdit}
                onClick={mk.relayout}
              >
                <LayoutGrid className="size-f13" aria-hidden />
                {t("rams.workspace.mk.relayout")}
              </Button>
            </Kv>
            <p className="m-0 px-f13 py-f8 text-xs text-text-muted">
              {t("rams.workspace.mk.customHelp")}
            </p>
          </>
        ) : (
          <>
            <Kv wrap label={t("rams.availability.source")}>
              <select
                className={SELECT}
                disabled={!canEdit}
                value={draft.equipmentId ?? ""}
                aria-label={t("rams.availability.source")}
                onChange={(e) => pickEquipment(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">{t("rams.availability.typed")}</option>
                {(model?.equipment ?? []).map((eq) => (
                  <option
                    key={eq.equipment_id}
                    value={eq.equipment_id}
                    disabled={eq.mtbf_hours == null}
                  >
                    {eq.mtbf_hours != null
                      ? `${eq.asset_code} — ${eq.asset_name}`
                      : t("rams.system.equipmentNoFailure", { code: eq.asset_code })}
                  </option>
                ))}
              </select>
            </Kv>
            <Kv wrap label={t("rams.availability.mut")}>
              <DecimalField
                className="w-36"
                min={MIN_TIME_HOURS}
                max={MAX_TIME_HOURS}
                value={draft.mut}
                disabled={!canEdit}
                aria-label={t("rams.availability.mut")}
                onValueChange={(v) => edit((d) => ({ ...d, mut: v, equipmentId: null }))}
              />
              <span className="text-xs text-text-muted">
                {draft.mut != null && draft.mut > 0
                  ? t("rams.availability.lambda", { value: formatDecimal(1 / draft.mut, 6) })
                  : t("rams.availability.mutHint")}
              </span>
            </Kv>
            <Kv wrap label={t("rams.availability.mdt")}>
              <DecimalField
                className="w-36"
                min={MIN_TIME_HOURS}
                max={MAX_TIME_HOURS}
                value={draft.mdt}
                disabled={!canEdit}
                aria-label={t("rams.availability.mdt")}
                onValueChange={(v) => edit((d) => ({ ...d, mdt: v, equipmentId: null }))}
              />
              <span className="text-xs text-text-muted">
                {draft.mdt != null && draft.mdt > 0
                  ? t("rams.availability.mu", { value: formatDecimal(1 / draft.mdt, 4) })
                  : t("rams.availability.mdtHint")}
              </span>
            </Kv>
            {draft.template !== "single" ? (
              <Kv wrap label={t("rams.availability.crews")}>
                <Choice
                  label={t("rams.availability.crews")}
                  value={draft.crews}
                  disabled={!canEdit}
                  options={[1, 2].map((n) => ({ value: n, label: formatNumber(n) }))}
                  onChange={(n) => edit((d) => ({ ...d, crews: n }))}
                />
              </Kv>
            ) : null}
            {draft.template === "standby" ? (
              <Kv wrap label={t("rams.availability.startFailure")}>
                <DecimalField
                  className="w-36"
                  min={0}
                  max={99}
                  decimals={1}
                  value={draft.startPct}
                  disabled={!canEdit}
                  aria-label={t("rams.availability.startFailure")}
                  onValueChange={(v) => edit((d) => ({ ...d, startPct: v }))}
                />
                <span className="text-xs text-text-muted">
                  {t("rams.availability.startFailureHint")}
                </span>
              </Kv>
            ) : null}
            {draft.template === "active_1oo2" || draft.template === "two_of_three" ? (
              <Kv wrap label={t("rams.availability.commonCause")}>
                <DecimalField
                  className="w-36"
                  min={0}
                  max={99}
                  decimals={1}
                  value={draft.ccfPct}
                  disabled={!canEdit}
                  aria-label={t("rams.availability.commonCause")}
                  onValueChange={(v) => edit((d) => ({ ...d, ccfPct: v }))}
                />
                <span className="text-xs text-text-muted">
                  {t("rams.availability.commonCauseHint")}
                </span>
              </Kv>
            ) : null}
          </>
        )}
        {warn && model?.fit ? (
          <p className="m-0 px-f13 py-f8 text-xs text-tone-warning-fg">
            {t("rams.availability.markov.constantRateTitle", {
              beta: formatDecimal(model.fit[0], 2),
            })}
            . {t("rams.availability.markov.constantRateBody")}
          </p>
        ) : null}
        {mk.saved && model?.markov ? (
          <div className="px-f13 py-f8">
            <SavedSourceLine saved={model.markov} changed={editable && mk.saveState === "dirty"} />
          </div>
        ) : null}
        {editable && !can(P.RAM_ANALYZE) ? (
          <div className="px-f13 py-f8">
            <RamsReadOnlyNote right={P.RAM_ANALYZE} />
          </div>
        ) : null}
        {editable && mk.saved ? (
          <Kv wrap label={t("rams.workspace.mk.model")}>
            <Button
              variant="ghost"
              className="h-f34 rounded-full"
              disabled={!can(P.RAM_ANALYZE)}
              title={reasonFor(P.RAM_ANALYZE)}
              onClick={() => void mk.remove()}
            >
              {t("rams.availability.remove")}
            </Button>
          </Kv>
        ) : null}
      </dl>
    );
  } else if (tab === "results") {
    body = (
      <div className="grid gap-f13 p-f13">
        {result ? (
          <>
            <MarkovFigures result={result} />
            <MarkovProbabilities result={result} stateLabel={stateLabel} />
          </>
        ) : (
          <p className="m-0 text-sm text-text-muted">{t("rams.workspace.mk.noResult")}</p>
        )}
      </div>
    );
  } else if (tab === "states") {
    body = (
      <Grid
        selected={selected}
        onPick={(id) => select([id])}
        empty={t("rams.workspace.mk.empty.states")}
        rows={stateRows}
        cols={[
          {
            key: "name",
            header: t("rams.advanced.markov.state"),
            cell: (s) => (
              <span>
                <span
                  aria-hidden
                  className={cn(
                    "me-f8 inline-block size-f8 rounded-full",
                    s.up ? "bg-tone-success-fg" : "bg-tone-danger-fg",
                  )}
                />
                {stateLabel(s.id, s.label)}
              </span>
            ),
          },
          {
            key: "p",
            header: t("rams.advanced.markov.probability"),
            width: 110,
            numeric: true,
            cell: (s) => {
              const p = probOf(s.id);
              return p == null ? "—" : `${formatDecimal(p * 100, 3)} %`;
            },
          },
        ]}
      />
    );
  } else {
    body = (
      <Grid
        selected={selected}
        onPick={(id) => select([id])}
        empty={t("rams.workspace.mk.empty.transitions")}
        rows={transRows}
        cols={[
          {
            key: "name",
            header: `${t("rams.advanced.markov.from")} → ${t("rams.advanced.markov.to")}`,
            cell: (x) => `${nameOf(x.from)} → ${nameOf(x.to)}`,
          },
          {
            key: "time",
            header: t("rams.availability.meanTime"),
            width: 110,
            numeric: true,
            cell: (x) => (x.hours == null ? "—" : formatDecimal(x.hours, 1)),
          },
        ]}
      />
    );
  }

  // ── Inspector of the selection ────────────────────────────────────────────────────────────
  const state = first ? (draft.states.find((s) => s.id === first) ?? null) : null;
  const genState = first && generated ? (chain?.states.find((s) => s.id === first) ?? null) : null;
  const trans = first ? (draft.transitions.find((x) => x.key === first) ?? null) : null;
  const genTrans = first && generated ? (transRows.find((x) => x.id === first) ?? null) : null;
  const note = first ? (draft.layout.texts.find((x) => x.id === first) ?? null) : null;
  let inspector: ReactNode = null;
  if (state || genState) {
    const s = state ?? genState;
    if (s) {
      const p = probOf(s.id);
      inspector = (
        <section
          aria-label={t("rams.workspace.mk.stateTitle", { label: stateLabel(s.id, s.label) })}
          className="max-h-[50%] shrink-0 overflow-auto border-t border-surface-border p-f13"
        >
          <h3 className="mb-f8 truncate text-sm font-semibold">
            {t("rams.workspace.mk.stateTitle", { label: stateLabel(s.id, s.label) })}
          </h3>
          <dl className="m-0 grid text-sm">
            {state ? (
              <>
                <Kv wrap label={t("rams.advanced.markov.state")}>
                  <Input
                    aria-label={t("rams.advanced.markov.state")}
                    maxLength={MAX_STATE_LABEL_CHARS}
                    value={state.label}
                    disabled={!canEdit}
                    onChange={(e) =>
                      edit((d) => updateState(d, state.id, { label: e.target.value }))
                    }
                  />
                </Kv>
                <Kv wrap label={t("rams.advanced.markov.up")}>
                  <input
                    type="checkbox"
                    className="size-f13 accent-primary"
                    aria-label={t("rams.advanced.markov.upOf", { state: state.label })}
                    checked={state.up}
                    disabled={!canEdit}
                    onChange={(e) =>
                      edit((d) => updateState(d, state.id, { up: e.target.checked }))
                    }
                  />
                </Kv>
              </>
            ) : (
              <Kv wrap label={t("rams.advanced.markov.up")}>
                {s.up ? t("rams.workspace.mk.inService") : t("rams.workspace.mk.failed")}
              </Kv>
            )}
            <Kv wrap label={t("rams.advanced.markov.probability")}>
              {p == null ? "—" : `${formatDecimal(p * 100, 4)} %`}
            </Kv>
          </dl>
          {state && canEdit ? (
            <Button
              variant="ghost"
              className="mt-f8 h-f34 gap-f8 rounded-full"
              onClick={() => {
                edit((d) => removeItems(d, [state.id]));
                select([]);
              }}
            >
              <Trash2 className="size-f13" aria-hidden />
              {t("rams.advanced.remove")}
            </Button>
          ) : null}
        </section>
      );
    }
  } else if (trans || genTrans) {
    const x = trans ?? genTrans;
    if (x) {
      const title = `${nameOf(x.from)} → ${nameOf(x.to)}`;
      inspector = (
        <section
          aria-label={t("rams.workspace.mk.transitionTitle", { label: title })}
          className="max-h-[50%] shrink-0 overflow-auto border-t border-surface-border p-f13"
        >
          <h3 className="mb-f8 truncate text-sm font-semibold">
            {t("rams.workspace.mk.transitionTitle", { label: title })}
          </h3>
          <dl className="m-0 grid text-sm">
            {trans ? (
              <>
                {(["from", "to"] as const).map((k) => (
                  <Kv key={k} label={t(`rams.advanced.markov.${k}`)}>
                    <select
                      className={SELECT}
                      aria-label={t(`rams.advanced.markov.${k}`)}
                      value={trans[k]}
                      disabled={!canEdit}
                      onChange={(e) =>
                        edit((d) => updateTransition(d, trans.key, { [k]: e.target.value }))
                      }
                    >
                      {draft.states.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </Kv>
                ))}
                <Kv wrap label={t("rams.availability.meanTime")}>
                  <DecimalField
                    className="w-36"
                    min={MIN_TIME_HOURS}
                    max={MAX_TIME_HOURS}
                    aria-label={t("rams.availability.meanTime")}
                    value={trans.hours}
                    disabled={!canEdit}
                    onValueChange={(v) => edit((d) => updateTransition(d, trans.key, { hours: v }))}
                  />
                </Kv>
              </>
            ) : (
              <Kv wrap label={t("rams.availability.meanTime")}>
                {x.hours == null ? "—" : `${formatDecimal(x.hours, 1)} h`}
              </Kv>
            )}
            <Kv wrap label={t("rams.workspace.mk.rate")}>
              {x.hours != null && x.hours > 0 ? rateText(1 / x.hours) : "—"}
            </Kv>
          </dl>
          {trans && canEdit ? (
            <Button
              variant="ghost"
              className="mt-f8 h-f34 gap-f8 rounded-full"
              onClick={() => {
                edit((d) => removeItems(d, [trans.key]));
                select([]);
              }}
            >
              <Trash2 className="size-f13" aria-hidden />
              {t("rams.advanced.remove")}
            </Button>
          ) : null}
        </section>
      );
    }
  } else if (note) {
    inspector = (
      <section
        aria-label={t("rams.workspace.ft.noteTitle")}
        className="shrink-0 border-t border-surface-border p-f13"
      >
        <label className="grid gap-f5 text-xs font-medium text-text-muted">
          {t("rams.workspace.ft.noteTitle")}
          <Input
            value={note.text}
            disabled={!canEdit}
            onChange={(e) =>
              edit((d) => ({ ...d, layout: setText(d.layout, note.id, e.target.value) }))
            }
          />
        </label>
      </section>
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
                  {t(`rams.workspace.mk.panel.${k}`)}
                  {n != null ? <em className="text-xs not-italic text-text-muted">{n}</em> : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      {inspector}
    </aside>
  );
}
