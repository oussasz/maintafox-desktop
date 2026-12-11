/**
 * Markov availability model of a study (IEC 61165): the analyst picks an architecture (one
 * repairable unit, 1-out-of-2 active, cold standby, 2-out-of-3, or a typed chain), its unit times
 * come from a study equipment (editable), and the steady state is computed as the inputs change.
 * "Enregistrer avec l'étude" stores the model, its result and the figures it came from; a
 * validated study shows the stored result, never a new calculation.
 */
import { Plus, Save, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { useSuccessFlash } from "@/hooks/use-success-flash";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  type EquipmentLife,
  MARKOV_TEMPLATES,
  type MarkovChain,
  type MarkovModelResult,
  type MarkovModelSpec,
  type MarkovTemplate,
  type SystemModel,
  evaluateAvailabilityMarkov,
  saveStudyAvailabilityModels,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { MarkovStateDiagram, useStateLabel } from "./AvailabilityDiagrams";
import { SavedSourceLine } from "./AvailabilitySaved";
import { newNodeId } from "./SystemRbdEditor";
import {
  MAX_STATE_LABEL_CHARS,
  MAX_TIME_HOURS,
  MIN_TIME_HOURS,
  constantRateWarning,
  inputsKey,
  templateArchitecture,
  timeOk,
  unitTimesFrom,
} from "./availability-defaults";
import {
  RAMS_SELECT_CLASS,
  RAMS_TABLE_FRAME,
  RamsCallout,
  RamsCard,
  RamsReadOnlyNote,
  useRamsRight,
} from "./rams-ui";

interface StateRow {
  id: string;
  label: string;
  up: boolean;
}
interface TransitionRow {
  key: string;
  from: string;
  to: string;
  /** Mean time before the transition, hours (the rate is 1 / hours). */
  hours: number | null;
}

/** The first study equipment with recorded figures. */
function firstWithFigures(equipment: EquipmentLife[]): EquipmentLife | null {
  return equipment.find((e) => e.mtbf_hours != null) ?? null;
}

function chainRows(chain: MarkovChain | null | undefined): {
  states: StateRow[];
  transitions: TransitionRow[];
} {
  if (!chain) return { states: [], transitions: [] };
  return {
    states: chain.states.map((s) => ({ ...s })),
    transitions: chain.transitions.map((x) => ({
      key: newNodeId("t"),
      from: x.from,
      to: x.to,
      hours: x.rate_per_hour > 0 ? 1 / x.rate_per_hour : null,
    })),
  };
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="grid content-start gap-1 text-xs font-medium text-text-secondary">
      {label}
      {children}
      {hint ? <span className="text-[11px] font-normal text-text-muted">{hint}</span> : null}
    </label>
  );
}

/** Choice buttons (one pressed), the RAMS segmented control. */
export function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className="inline-flex h-f34 w-fit flex-wrap items-center rounded-control border border-surface-border bg-surface-1 p-f3"
      role="group"
      aria-label={label}
    >
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            "h-full rounded-control px-3 text-sm disabled:opacity-60",
            value === o.value ? "bg-primary text-white" : "text-text-secondary hover:bg-surface-2",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function AvailabilityMarkovTool({
  study,
  model,
  editable,
  onSaved,
}: {
  study: ReliabilityStudy;
  model: SystemModel;
  editable: boolean;
  onSaved: (m: SystemModel) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const { can, reasonFor } = useRamsRight();
  const saved = model.markov ?? null;
  const savedSpec = saved?.spec ?? null;
  const canSave = editable && can(P.RAM_ANALYZE);

  const initialEq =
    model.equipment.find((e) => e.equipment_id === savedSpec?.source_equipment_id) ??
    firstWithFigures(model.equipment);
  const initialTimes = initialEq ? unitTimesFrom(initialEq) : { up: null, down: null };
  const [template, setTemplate] = useState<MarkovTemplate>(savedSpec?.template ?? "single");
  const [equipmentId, setEquipmentId] = useState<number | null>(
    savedSpec ? (savedSpec.source_equipment_id ?? null) : (initialEq?.equipment_id ?? null),
  );
  const [mut, setMut] = useState<number | null>(
    savedSpec?.times?.mean_up_hours ?? (savedSpec ? null : initialTimes.up),
  );
  const [mdt, setMdt] = useState<number | null>(
    savedSpec?.times?.mean_down_hours ?? (savedSpec ? null : initialTimes.down),
  );
  const [crews, setCrews] = useState<number>(Math.min(savedSpec?.architecture?.crews ?? 1, 2));
  const [startPct, setStartPct] = useState<number | null>(
    (savedSpec?.architecture?.start_failure ?? 0) * 100,
  );
  const [ccfPct, setCcfPct] = useState<number | null>(
    (savedSpec?.architecture?.common_cause_beta ?? 0) * 100,
  );
  const initialRows = chainRows(savedSpec?.custom);
  const [states, setStates] = useState<StateRow[]>(initialRows.states);
  const [transitions, setTransitions] = useState<TransitionRow[]>(initialRows.transitions);
  const [result, setResult] = useState<MarkovModelResult | null>(saved?.result ?? null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [ok, flash] = useSuccessFlash();

  const custom = template === "custom";
  const arch = templateArchitecture(template, crews, (startPct ?? 0) / 100, (ccfPct ?? 0) / 100);

  const spec: MarkovModelSpec | null = useMemo(() => {
    if (custom) {
      const chain: MarkovChain = {
        states: states.map((s) => ({ id: s.id, label: s.label, up: s.up })),
        transitions: transitions.map((x) => ({
          from: x.from,
          to: x.to,
          rate_per_hour: timeOk(x.hours) ? 1 / x.hours : Number.NaN,
        })),
      };
      const valid =
        chain.states.length >= 2 &&
        chain.transitions.length > 0 &&
        chain.transitions.every((x) => Number.isFinite(x.rate_per_hour) && x.from !== x.to);
      return valid ? { template, custom: chain, source_equipment_id: null } : null;
    }
    if (!arch || !timeOk(mut) || !timeOk(mdt)) return null;
    return {
      template,
      architecture: arch,
      times: { mean_up_hours: mut, mean_down_hours: mdt },
      source_equipment_id: equipmentId,
    };
  }, [custom, template, states, transitions, arch, mut, mdt, equipmentId]);
  const specKey = inputsKey(spec);
  const savedKey = inputsKey(
    savedSpec
      ? {
          template: savedSpec.template,
          ...(savedSpec.template === "custom"
            ? { custom: savedSpec.custom, source_equipment_id: null }
            : {
                architecture: savedSpec.architecture,
                times: savedSpec.times,
                source_equipment_id: savedSpec.source_equipment_id ?? null,
              }),
        }
      : null,
  );
  const changed = specKey !== savedKey;

  // Live result while the study can be edited; a validated study keeps its stored result.
  useEffect(() => {
    if (!editable) return;
    if (!spec) {
      setResult(null);
      setError(null);
      return;
    }
    // A slower earlier answer must not overwrite the answer for newer inputs.
    let live = true;
    const h = setTimeout(() => {
      evaluateAvailabilityMarkov(spec)
        .then((r) => {
          if (!live) return;
          setResult(r);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!live) return;
          setResult(null);
          setError(e);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(h);
    };
    // specKey carries the spec's content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey, editable]);

  const pickEquipment = (id: number | null) => {
    setEquipmentId(id);
    const eq = model.equipment.find((e) => e.equipment_id === id);
    if (!eq) return;
    const times = unitTimesFrom(eq);
    setMut(times.up);
    setMdt(times.down);
  };

  const save = async (clear: boolean) => {
    if (!clear && !spec) return;
    setSaving(true);
    setSaveError(null);
    try {
      const m = await saveStudyAvailabilityModels(
        clear ? { study_id: study.id, clear_markov: true } : { study_id: study.id, markov: spec },
      );
      onSaved(m);
      flash();
    } catch (e) {
      setSaveError(e);
    } finally {
      setSaving(false);
    }
  };

  const templateLabel = (k: MarkovTemplate) => t(`rams.availability.markov.templates.${k}`);
  const warn = constantRateWarning(template, model.fit_beta_ci);
  const units = custom ? null : (arch?.units ?? null);
  const stateLabel = useStateLabel(units);
  const sol = result?.solution ?? null;

  if (!editable && !saved) {
    return (
      <EmptyState
        title={t("rams.availability.markov.noneTitle")}
        description={t("rams.availability.markov.noneBody")}
      />
    );
  }

  return (
    <div className="grid gap-4">
      <RamsCard
        title={t("rams.availability.markov.title")}
        help={t("rams.availability.markov.help")}
        actions={
          editable ? (
            <>
              {saved ? (
                <Button
                  variant="ghost"
                  disabled={!canSave || saving}
                  title={reasonFor(P.RAM_ANALYZE)}
                  onClick={() => void save(true)}
                >
                  {t("rams.availability.remove")}
                </Button>
              ) : null}
              <Button
                loading={saving}
                success={ok}
                disabled={!canSave || !spec || error != null || (!changed && saved != null)}
                title={reasonFor(P.RAM_ANALYZE)}
                onClick={() => void save(false)}
              >
                <Save aria-hidden />
                {t("rams.availability.save")}
              </Button>
            </>
          ) : null
        }
      >
        <div className="grid gap-3">
          <Choice
            label={t("rams.availability.markov.architecture")}
            value={template}
            disabled={!editable}
            options={MARKOV_TEMPLATES.map((k) => ({ value: k, label: templateLabel(k) }))}
            onChange={(v) => {
              setTemplate(v);
              if (v === "custom" && states.length === 0 && result) {
                // Start the typed chain from the architecture shown.
                const rows = chainRows(result.chain);
                setStates(rows.states.map((s) => ({ ...s, label: stateLabel(s.id, s.label) })));
                setTransitions(rows.transitions);
              }
            }}
          />
          {custom ? (
            <ChainEditor
              states={states}
              transitions={transitions}
              setStates={setStates}
              setTransitions={setTransitions}
              editable={editable}
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Field label={t("rams.availability.source")}>
                <select
                  className={RAMS_SELECT_CLASS}
                  disabled={!editable}
                  value={equipmentId ?? ""}
                  onChange={(e) => pickEquipment(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">{t("rams.availability.typed")}</option>
                  {model.equipment.map((eq) => (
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
              </Field>
              <Field
                label={t("rams.availability.mut")}
                hint={
                  mut != null && mut > 0
                    ? t("rams.availability.lambda", { value: formatDecimal(1 / mut, 6) })
                    : t("rams.availability.mutHint")
                }
              >
                <DecimalField
                  min={MIN_TIME_HOURS}
                  max={MAX_TIME_HOURS}
                  value={mut}
                  disabled={!editable}
                  onValueChange={(v) => {
                    setMut(v);
                    setEquipmentId(null);
                  }}
                />
              </Field>
              <Field
                label={t("rams.availability.mdt")}
                hint={
                  mdt != null && mdt > 0
                    ? t("rams.availability.mu", { value: formatDecimal(1 / mdt, 4) })
                    : t("rams.availability.mdtHint")
                }
              >
                <DecimalField
                  min={MIN_TIME_HOURS}
                  max={MAX_TIME_HOURS}
                  value={mdt}
                  disabled={!editable}
                  onValueChange={(v) => {
                    setMdt(v);
                    setEquipmentId(null);
                  }}
                />
              </Field>
              {template !== "single" ? (
                <Field label={t("rams.availability.crews")}>
                  <Choice
                    label={t("rams.availability.crews")}
                    value={crews}
                    disabled={!editable}
                    options={[1, 2].map((n) => ({ value: n, label: formatNumber(n) }))}
                    onChange={setCrews}
                  />
                </Field>
              ) : null}
              {template === "standby" ? (
                <Field
                  label={t("rams.availability.startFailure")}
                  hint={t("rams.availability.startFailureHint")}
                >
                  <DecimalField
                    min={0}
                    max={99}
                    decimals={1}
                    value={startPct}
                    disabled={!editable}
                    onValueChange={setStartPct}
                  />
                </Field>
              ) : null}
              {template === "active_1oo2" || template === "two_of_three" ? (
                <Field
                  label={t("rams.availability.commonCause")}
                  hint={t("rams.availability.commonCauseHint")}
                >
                  <DecimalField
                    min={0}
                    max={99}
                    decimals={1}
                    value={ccfPct}
                    disabled={!editable}
                    onValueChange={setCcfPct}
                  />
                </Field>
              ) : null}
            </div>
          )}
          {saved ? <SavedSourceLine saved={saved} changed={editable && changed} /> : null}
          {editable && !can(P.RAM_ANALYZE) ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
          {saveError != null ? (
            <RamsCallout tone="danger" title={t("rams.availability.saveError")}>
              {describeAppError(saveError).title}
            </RamsCallout>
          ) : null}
        </div>
      </RamsCard>

      {warn && model.fit ? (
        <RamsCallout
          tone="warning"
          title={t("rams.availability.markov.constantRateTitle", {
            beta: formatDecimal(model.fit[0], 2),
          })}
        >
          {t("rams.availability.markov.constantRateBody")}
        </RamsCallout>
      ) : null}

      {error != null ? (
        <RamsCallout tone="danger" title={t("rams.system.evalError")}>
          {describeAppError(error).title}
        </RamsCallout>
      ) : null}

      {result && sol ? (
        <RamsCard title={t("rams.availability.results")} help={t("rams.availability.inherentHelp")}>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3">
            <KpiTile
              label={t("rams.availability.inherent")}
              value={formatDecimal(sol.availability * 100, 3)}
              unit="%"
            />
            <KpiTile
              label={t("rams.availability.unavailability")}
              value={formatDecimal(result.unavailability_hours_per_year, 1)}
              unit={t("rams.availability.hoursPerYear")}
            />
            <KpiTile
              label={t("rams.availability.systemFailures")}
              value={formatDecimal(sol.failures_per_year, 2)}
              unit={t("rams.advanced.perYear")}
            />
            <KpiTile
              label={t("rams.availability.systemMdt")}
              value={
                sol.mean_down_time_hours == null ? "—" : formatDecimal(sol.mean_down_time_hours, 1)
              }
              unit="h"
            />
          </div>
          <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <MarkovStateDiagram chain={result.chain} units={units} />
            <div className={RAMS_TABLE_FRAME}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-2 text-[11px] uppercase text-text-secondary">
                    <th className="px-3 py-2 text-start">{t("rams.advanced.markov.state")}</th>
                    <th className="px-3 py-2 text-end">{t("rams.advanced.markov.probability")}</th>
                  </tr>
                </thead>
                <tbody>
                  {sol.states.map((s) => (
                    <tr key={s.id} className="h-9 border-t border-surface-border">
                      <td className="px-3">
                        <span
                          aria-hidden
                          className={cn(
                            "me-2 inline-block h-2 w-2 rounded-full",
                            s.up ? "bg-tone-success-fg" : "bg-tone-danger-fg",
                          )}
                        />
                        {stateLabel(s.id, s.label)}
                      </td>
                      <td className="px-3 text-end tabular-nums">
                        {formatDecimal(s.probability * 100, 4)} %
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </RamsCard>
      ) : null}
    </div>
  );
}

/** The typed chain: states (in service or not) and transitions as mean times in hours. */
function ChainEditor({
  states,
  transitions,
  setStates,
  setTransitions,
  editable,
}: {
  states: StateRow[];
  transitions: TransitionRow[];
  setStates: (f: (xs: StateRow[]) => StateRow[]) => void;
  setTransitions: (f: (xs: TransitionRow[]) => TransitionRow[]) => void;
  editable: boolean;
}) {
  const { t } = useTranslation("reliability");
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
          {t("rams.advanced.markov.states")}
        </h4>
        <div className={`${RAMS_TABLE_FRAME} mt-1`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-[11px] uppercase text-text-secondary">
                <th className="px-2 py-2 text-start">{t("rams.advanced.markov.state")}</th>
                <th className="px-2 py-2 text-start">{t("rams.advanced.markov.up")}</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {states.map((s) => (
                <tr key={s.id} className="border-t border-surface-border">
                  <td className="px-2 py-1">
                    <Input
                      aria-label={t("rams.advanced.markov.state")}
                      maxLength={MAX_STATE_LABEL_CHARS}
                      value={s.label}
                      disabled={!editable}
                      onChange={(e) =>
                        setStates((xs) =>
                          xs.map((x) => (x.id === s.id ? { ...x, label: e.target.value } : x)),
                        )
                      }
                    />
                  </td>
                  <td className="px-2 py-1">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-primary"
                      aria-label={t("rams.advanced.markov.upOf", { state: s.label })}
                      checked={s.up}
                      disabled={!editable}
                      onChange={(e) =>
                        setStates((xs) =>
                          xs.map((x) => (x.id === s.id ? { ...x, up: e.target.checked } : x)),
                        )
                      }
                    />
                  </td>
                  <td className="px-2 py-1 text-end">
                    {editable ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t("rams.advanced.remove")}
                        onClick={() => {
                          setStates((xs) => xs.filter((x) => x.id !== s.id));
                          setTransitions((xs) =>
                            xs.filter((x) => x.from !== s.id && x.to !== s.id),
                          );
                        }}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {editable ? (
          <Button
            variant="outline"
            className="mt-2"
            onClick={() =>
              setStates((xs) => [
                ...xs,
                {
                  id: newNodeId("m"),
                  label: t("rams.advanced.markov.newState", { n: xs.length + 1 }),
                  up: xs.length === 0,
                },
              ])
            }
          >
            <Plus aria-hidden />
            {t("rams.advanced.markov.addState")}
          </Button>
        ) : null}
      </div>
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
          {t("rams.advanced.markov.transitions")}
        </h4>
        <div className={`${RAMS_TABLE_FRAME} mt-1`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-[11px] uppercase text-text-secondary">
                <th className="px-2 py-2 text-start">{t("rams.advanced.markov.from")}</th>
                <th className="px-2 py-2 text-start">{t("rams.advanced.markov.to")}</th>
                <th className="px-2 py-2 text-start">{t("rams.availability.meanTime")}</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {transitions.map((x) => (
                <tr key={x.key} className="border-t border-surface-border">
                  {(["from", "to"] as const).map((k) => (
                    <td key={k} className="px-2 py-1">
                      <select
                        className={cn(RAMS_SELECT_CLASS, "min-w-0")}
                        aria-label={t(`rams.advanced.markov.${k}`)}
                        value={x[k]}
                        disabled={!editable}
                        onChange={(e) =>
                          setTransitions((xs) =>
                            xs.map((y) => (y.key === x.key ? { ...y, [k]: e.target.value } : y)),
                          )
                        }
                      >
                        {states.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </td>
                  ))}
                  <td className="px-2 py-1">
                    <DecimalField
                      className="w-28"
                      min={MIN_TIME_HOURS}
                      max={MAX_TIME_HOURS}
                      aria-label={t("rams.availability.meanTime")}
                      value={x.hours}
                      disabled={!editable}
                      onValueChange={(v) =>
                        setTransitions((xs) =>
                          xs.map((y) => (y.key === x.key ? { ...y, hours: v } : y)),
                        )
                      }
                    />
                  </td>
                  <td className="px-2 py-1 text-end">
                    {editable ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t("rams.advanced.remove")}
                        onClick={() => setTransitions((xs) => xs.filter((y) => y.key !== x.key))}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {editable ? (
          <Button
            variant="outline"
            className="mt-2"
            disabled={states.length < 2}
            onClick={() =>
              setTransitions((xs) => [
                ...xs,
                {
                  key: newNodeId("t"),
                  from: states[0]?.id ?? "",
                  to: states[1]?.id ?? "",
                  hours: null,
                },
              ])
            }
          >
            <Plus aria-hidden />
            {t("rams.advanced.markov.addTransition")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
