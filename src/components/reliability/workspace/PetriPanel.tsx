/**
 * Right panel of the Petri workspace: the tabs (parameters of the redundancy and of the
 * simulation, results) and, under them, the form of the selected place, transition, arc or note.
 * A place or transition is explained in plain words (its role, its initial tokens, its timing);
 * the figures themselves are edited in the Parameters tab.
 */
import { LayoutGrid, Play } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { SavedSourceLine } from "@/components/reliability/study/AvailabilitySaved";
import {
  MAX_TIME_HOURS,
  MIN_TIME_HOURS,
  PETRI_MAX_MISSION_HOURS,
  PETRI_MAX_TRIALS,
  PETRI_MIN_TRIALS,
  unitTimesFrom,
} from "@/components/reliability/study/availability-defaults";
import { Choice, RamsReadOnlyNote, useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import { P } from "@shared/rbac/permissions.generated";

import { setText } from "./graph-layout";
import { type LifeSource, type PetriDraft, archOf, trialsOk } from "./petri-doc";
import { PetriDetails, PetriFigures } from "./petri-parts";
import type { PetriWorkspace } from "./usePetriWorkspace";
import { Kv } from "./workspace-grid";

export type PetriPanelTab = "params" | "results";
const TABS: readonly PetriPanelTab[] = ["params", "results"];

const SELECT =
  "h-f34 w-full min-w-0 rounded-control border border-surface-border bg-surface-1 px-f8 text-sm";

export function PetriPanel({
  pt,
  editable,
  onCalculate,
  calculateDisabled,
}: {
  pt: PetriWorkspace;
  editable: boolean;
  onCalculate: () => void;
  calculateDisabled: boolean;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const { can, reasonFor } = useRamsRight();
  const { draft, selection, edit, result, net, model, fit, spec } = pt;
  const [tab, setTab] = useState<PetriPanelTab>("params");
  const canEdit = editable;
  const first = selection.length === 1 ? selection[0] : undefined;
  const arch = archOf(draft);

  const set = (patch: Partial<PetriDraft>) =>
    edit((d) =>
      (Object.keys(patch) as (keyof PetriDraft)[]).every((k) => d[k] === patch[k])
        ? d
        : { ...d, ...patch },
    );
  const setUnits = (n: number) =>
    edit((d) =>
      d.units === n
        ? d
        : { ...d, units: n, required: Math.min(d.required, n - 1), crews: Math.min(d.crews, n) },
    );
  const pickEquipment = (id: number | null) =>
    edit((d) => {
      const eq = model?.equipment.find((e) => e.equipment_id === id);
      if (!eq) return { ...d, equipmentId: id };
      const times = unitTimesFrom(eq);
      return { ...d, equipmentId: id, mut: times.up, mdt: times.down };
    });

  let body: ReactNode;
  if (tab === "params") {
    body = (
      <dl className="m-0 grid py-f8 text-sm">
        <Kv wrap label={t("rams.availability.petri.mode")}>
          <Choice
            label={t("rams.availability.petri.mode")}
            value={draft.mode}
            disabled={!canEdit}
            options={[
              { value: "active", label: t("rams.availability.petri.active") },
              { value: "standby", label: t("rams.availability.petri.standby") },
            ]}
            onChange={(mode) => set({ mode })}
          />
        </Kv>
        <Kv wrap label={t("rams.availability.petri.units")}>
          <Choice
            label={t("rams.availability.petri.units")}
            value={draft.units}
            disabled={!canEdit}
            options={[2, 3, 4].map((n) => ({ value: n, label: formatNumber(n) }))}
            onChange={setUnits}
          />
        </Kv>
        <Kv wrap label={t("rams.availability.petri.required")}>
          <Choice
            label={t("rams.availability.petri.required")}
            value={arch.required}
            disabled={!canEdit}
            options={Array.from({ length: draft.units - 1 }, (_, i) => ({
              value: i + 1,
              label: formatNumber(i + 1),
            }))}
            onChange={(required) => set({ required })}
          />
        </Kv>
        <Kv wrap label={t("rams.availability.crews")}>
          <Choice
            label={t("rams.availability.crews")}
            value={arch.crews}
            disabled={!canEdit}
            options={Array.from({ length: draft.units }, (_, i) => ({
              value: i + 1,
              label: formatNumber(i + 1),
            }))}
            onChange={(crews) => set({ crews })}
          />
        </Kv>
        {draft.mode === "standby" ? (
          <Kv wrap label={t("rams.availability.startFailure")}>
            <DecimalField
              className="w-36"
              min={0}
              max={99}
              decimals={1}
              value={draft.startPct}
              disabled={!canEdit}
              aria-label={t("rams.availability.startFailure")}
              onValueChange={(startPct) => set({ startPct })}
            />
            <span className="text-xs text-text-muted">
              {t("rams.availability.startFailureHint")}
            </span>
          </Kv>
        ) : (
          <Kv wrap label={t("rams.availability.commonCause")}>
            <DecimalField
              className="w-36"
              min={0}
              max={99}
              decimals={1}
              value={draft.ccfPct}
              disabled={!canEdit}
              aria-label={t("rams.availability.commonCause")}
              onValueChange={(ccfPct) => set({ ccfPct })}
            />
            <span className="text-xs text-text-muted">
              {t("rams.availability.commonCauseHint")}
            </span>
          </Kv>
        )}
        <Kv wrap label={t("rams.availability.petri.life")}>
          <select
            className={SELECT}
            disabled={!canEdit}
            aria-label={t("rams.availability.petri.life")}
            value={draft.source === "equipment" ? `eq:${draft.equipmentId ?? ""}` : draft.source}
            onChange={(e) => {
              const v = e.target.value;
              if (v.startsWith("eq:")) {
                set({ source: "equipment" });
                pickEquipment(Number(v.slice(3)));
              } else {
                set({ source: v as LifeSource });
              }
            }}
          >
            {fit ? (
              <option value="fit">
                {t("rams.availability.petri.lifeFit", {
                  beta: formatDecimal(fit[0], 2),
                  eta: formatNumber(Math.round(fit[1])),
                })}
              </option>
            ) : null}
            {(model?.equipment ?? []).map((eq) => (
              <option
                key={eq.equipment_id}
                value={`eq:${eq.equipment_id}`}
                disabled={eq.mtbf_hours == null}
              >
                {eq.mtbf_hours != null
                  ? `${eq.asset_code} — ${eq.asset_name}`
                  : t("rams.system.equipmentNoFailure", { code: eq.asset_code })}
              </option>
            ))}
            <option value="typed">{t("rams.availability.typed")}</option>
          </select>
          {pt.fitRefused ? (
            <span className="text-xs text-text-muted">
              {t("rams.availability.petri.fitRefused")}
            </span>
          ) : null}
        </Kv>
        {draft.source !== "fit" ? (
          <Kv wrap label={t("rams.availability.mut")}>
            <DecimalField
              className="w-36"
              min={MIN_TIME_HOURS}
              max={MAX_TIME_HOURS}
              value={draft.mut}
              disabled={!canEdit}
              aria-label={t("rams.availability.mut")}
              onValueChange={(mut) => set({ mut, source: "typed" })}
            />
            <span className="text-xs text-text-muted">
              {draft.mut != null && draft.mut > 0
                ? t("rams.availability.lambda", { value: formatDecimal(1 / draft.mut, 6) })
                : t("rams.availability.mutHint")}
            </span>
          </Kv>
        ) : null}
        <Kv wrap label={t("rams.availability.mdt")}>
          <DecimalField
            className="w-36"
            min={MIN_TIME_HOURS}
            max={MAX_TIME_HOURS}
            value={draft.mdt}
            disabled={!canEdit}
            aria-label={t("rams.availability.mdt")}
            onValueChange={(mdt) =>
              set(draft.source === "equipment" ? { mdt, source: "typed" } : { mdt })
            }
          />
          <span className="text-xs text-text-muted">
            {draft.mdt != null && draft.mdt > 0
              ? t("rams.availability.mu", { value: formatDecimal(1 / draft.mdt, 4) })
              : t("rams.availability.mdtHint")}
          </span>
        </Kv>
        <Kv wrap label={t("rams.availability.petri.mission")}>
          <DecimalField
            className="w-36"
            min={0}
            max={PETRI_MAX_MISSION_HOURS}
            value={draft.mission}
            disabled={!canEdit}
            aria-label={t("rams.availability.petri.mission")}
            onValueChange={(mission) => set({ mission })}
          />
        </Kv>
        <Kv wrap label={t("rams.availability.petri.trials")}>
          <DecimalField
            className="w-36"
            min={PETRI_MIN_TRIALS}
            max={PETRI_MAX_TRIALS}
            decimals={0}
            value={draft.trials}
            disabled={!canEdit}
            aria-label={t("rams.availability.petri.trials")}
            aria-invalid={trialsOk(draft.trials) ? undefined : true}
            onValueChange={(trials) => set({ trials })}
          />
          <span className="text-xs text-text-muted">
            {t("rams.availability.petri.trialsHint", {
              min: formatNumber(PETRI_MIN_TRIALS),
              max: formatNumber(PETRI_MAX_TRIALS),
            })}
          </span>
        </Kv>
        <Kv wrap label={t("rams.availability.petri.seed")}>
          <DecimalField
            className="w-36"
            min={0}
            max={Number.MAX_SAFE_INTEGER}
            decimals={0}
            value={draft.seed}
            disabled={!canEdit}
            aria-label={t("rams.availability.petri.seed")}
            onValueChange={(seed) => set({ seed })}
          />
          <span className="text-xs text-text-muted">{t("rams.availability.petri.seedHint")}</span>
        </Kv>
        <Kv wrap label={t("rams.workspace.pt.simulation")}>
          <Button
            className="h-f34 gap-f8 rounded-full"
            loading={pt.calcStatus === "running"}
            disabled={calculateDisabled}
            onClick={onCalculate}
          >
            <Play className="size-f13" aria-hidden />
            {t("rams.availability.petri.run")}
          </Button>
        </Kv>
        <Kv wrap label={t("rams.workspace.pt.layout")}>
          <Button
            variant="outline"
            className="h-f34 gap-f8 rounded-full"
            disabled={!canEdit}
            onClick={pt.relayout}
          >
            <LayoutGrid className="size-f13" aria-hidden />
            {t("rams.workspace.pt.relayout")}
          </Button>
        </Kv>
        {pt.saved && model?.petri ? (
          <div className="px-f13 py-f8">
            <SavedSourceLine saved={model.petri} changed={editable && pt.saveState === "dirty"} />
          </div>
        ) : null}
        {editable && !can(P.RAM_ANALYZE) ? (
          <div className="px-f13 py-f8">
            <RamsReadOnlyNote right={P.RAM_ANALYZE} />
          </div>
        ) : null}
        {editable && pt.saved ? (
          <Kv wrap label={t("rams.workspace.pt.model")}>
            <Button
              variant="ghost"
              className="h-f34 rounded-full"
              disabled={!can(P.RAM_ANALYZE)}
              title={reasonFor(P.RAM_ANALYZE)}
              onClick={() => void pt.remove()}
            >
              {t("rams.availability.remove")}
            </Button>
          </Kv>
        ) : null}
      </dl>
    );
  } else {
    body = (
      <div className="grid gap-f13 p-f13">
        {result ? (
          <>
            <p className="m-0 text-xs text-text-muted">
              {t("rams.availability.petri.resultsHelp", {
                trials: formatNumber(result.trials),
                hours: formatNumber(Math.round(result.mission_hours)),
              })}
            </p>
            {pt.stale && editable ? (
              <p className="m-0 text-xs font-medium text-tone-warning-fg">
                {t("rams.availability.petri.stale")}
              </p>
            ) : null}
            <PetriFigures result={result} />
            <PetriDetails result={result} standby={draft.mode === "standby"} />
          </>
        ) : (
          <p className="m-0 text-sm text-text-muted">{t("rams.workspace.pt.noResult")}</p>
        )}
      </div>
    );
  }

  // ── Inspector of the selection ────────────────────────────────────────────────────────────
  const netName = (id: string): string => {
    const n = net.places.find((p) => p.id === id) ?? net.transitions.find((x) => x.id === id);
    return n ? t(`rams.availability.petri.net.${n.nameKey}`) : "—";
  };
  const timingOf = (id: string): string => {
    switch (id) {
      case "failure":
        if (!spec) return "—";
        return spec.life.kind === "weibull"
          ? t("rams.workspace.pt.timing.weibull", {
              beta: formatDecimal(spec.life.beta, 2),
              eta: formatNumber(Math.round(spec.life.eta)),
            })
          : t("rams.workspace.pt.timing.exponential", {
              mean: formatDecimal(spec.life.mean_up_hours, 1),
            });
      case "ccf":
        return t("rams.workspace.pt.timing.ccf", { beta: formatDecimal(draft.ccfPct ?? 0, 1) });
      case "endRepair":
        return spec
          ? t("rams.workspace.pt.timing.repair", { mean: formatDecimal(spec.mean_down_hours, 1) })
          : "—";
      case "failedStart":
        return t("rams.workspace.pt.timing.failedStart", {
          p: formatDecimal(draft.startPct ?? 0, 1),
        });
      default:
        return t("rams.workspace.pt.timing.immediate");
    }
  };
  const place = first ? (net.places.find((p) => p.id === first) ?? null) : null;
  const trans = first ? (net.transitions.find((x) => x.id === first) ?? null) : null;
  const arc = first ? (net.arcs.find((a) => a.id === first) ?? null) : null;
  const note = first ? (draft.layout.texts.find((x) => x.id === first) ?? null) : null;
  const section = "max-h-[50%] shrink-0 overflow-auto border-t border-surface-border p-f13";
  let inspector: ReactNode = null;
  if (place) {
    const title = t("rams.workspace.pt.placeTitle", { label: netName(place.id) });
    inspector = (
      <section aria-label={title} className={section}>
        <h3 className="mb-f8 truncate text-sm font-semibold">{title}</h3>
        <dl className="m-0 grid text-sm">
          <Kv wrap label={t("rams.workspace.pt.role")}>
            {t(`rams.workspace.pt.roles.${place.id}`)}
          </Kv>
          <Kv wrap label={t("rams.workspace.pt.initialTokens")}>
            {formatNumber(place.tokens)}
          </Kv>
        </dl>
        <p className="m-0 mt-f8 text-xs text-text-muted">{t("rams.workspace.pt.tokensHelp")}</p>
      </section>
    );
  } else if (trans) {
    const title = t("rams.workspace.pt.transitionTitle", { label: netName(trans.id) });
    inspector = (
      <section aria-label={title} className={section}>
        <h3 className="mb-f8 truncate text-sm font-semibold">{title}</h3>
        <dl className="m-0 grid text-sm">
          <Kv wrap label={t("rams.workspace.pt.role")}>
            {t(`rams.workspace.pt.roles.${trans.id}`)}
          </Kv>
          <Kv wrap label={t("rams.workspace.pt.timing.label")}>
            {timingOf(trans.id)}
          </Kv>
        </dl>
      </section>
    );
  } else if (arc) {
    const title = t("rams.workspace.pt.arcTitle", {
      label: `${netName(arc.from)} → ${netName(arc.to)}`,
    });
    inspector = (
      <section aria-label={title} className={section}>
        <h3 className="mb-f8 truncate text-sm font-semibold">{title}</h3>
        <dl className="m-0 grid text-sm">
          <Kv label={t("rams.advanced.markov.from")}>{netName(arc.from)}</Kv>
          <Kv label={t("rams.advanced.markov.to")}>{netName(arc.to)}</Kv>
        </dl>
      </section>
    );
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
        className="mx-f13 mb-f8 mt-f13 flex gap-f3 rounded-card bg-surface-2 p-f3"
      >
        {TABS.map((k) => {
          const on = tab === k;
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setTab(k)}
              className={cn(
                "inline-flex h-f34 flex-1 items-center justify-center whitespace-nowrap rounded-full px-f8 text-sm",
                on
                  ? "bg-surface-1 font-semibold text-tone-info-fg shadow-card"
                  : "text-text-secondary hover:text-text-primary",
              )}
            >
              {t(`rams.workspace.panel.${k}`)}
            </button>
          );
        })}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      {inspector}
    </aside>
  );
}
