/**
 * Redundancy simulation of a study (stochastic Petri net, IEC 62551): n identical units, k needed,
 * active or standby, shared repair crews, start failures and common cause. The net is generated
 * from these choices (no free editor) and simulated with a fixed seed, so the same inputs give the
 * same result. With an exponential life, the Markov chain of the same architecture is shown as
 * the reference. "Enregistrer avec l'étude" stores the inputs, the seed and the result.
 */
import { Play, Save } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { EmptyState } from "@/components/ui/empty-state";
import { useFormatters } from "@/hooks/use-formatters";
import { useSuccessFlash } from "@/hooks/use-success-flash";
import { describeAppError } from "@/lib/app-error";
import {
  type Architecture,
  type EquipmentLife,
  type PetriModelSpec,
  type PetriResult,
  type SystemModel,
  type UnitLife,
  saveStudyAvailabilityModels,
  simulateRedundancy,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { PetriNetDiagram } from "./AvailabilityDiagrams";
import { Choice, Field } from "./AvailabilityMarkovTool";
import { SavedSourceLine } from "./AvailabilitySaved";
import {
  PETRI_DEFAULT_SEED,
  PETRI_DEFAULT_TRIALS,
  PETRI_MAX_MISSION_HOURS,
  PETRI_MAX_TRIALS,
  PETRI_MIN_TRIALS,
  MAX_TIME_HOURS,
  MIN_TIME_HOURS,
  inputsKey,
  studyPeriodHours,
  timeOk,
  unitTimesFrom,
  usableFit,
} from "./availability-defaults";
import {
  RAMS_SELECT_CLASS,
  RamsCallout,
  RamsCard,
  RamsReadOnlyNote,
  useRamsRight,
} from "./rams-ui";

type LifeSource = "fit" | "equipment" | "typed";

function firstWithFigures(equipment: EquipmentLife[]): EquipmentLife | null {
  return equipment.find((e) => e.mtbf_hours != null) ?? null;
}

export function RedundancyPetriTool({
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
  const saved = model.petri ?? null;
  const ss = saved?.spec ?? null;
  const canSave = editable && can(P.RAM_ANALYZE);
  // A fit the engine cannot use as a life (shape outside 0.1–20) is not offered.
  const fit = usableFit(model.fit);
  const fitRefused = model.fit != null && fit == null;

  const firstEq =
    model.equipment.find((e) => e.equipment_id === ss?.source_equipment_id) ??
    firstWithFigures(model.equipment);
  const firstTimes = firstEq ? unitTimesFrom(firstEq) : { up: null, down: null };
  const initialSource: LifeSource = ss
    ? ss.life_from_study_fit
      ? fit
        ? "fit"
        : "typed"
      : ss.source_equipment_id != null
        ? "equipment"
        : "typed"
    : fit
      ? "fit"
      : firstEq
        ? "equipment"
        : "typed";

  const [mode, setMode] = useState<Architecture["mode"]>(ss?.architecture.mode ?? "active");
  const [units, setUnits] = useState<number>(ss?.architecture.units ?? 2);
  const [required, setRequired] = useState<number>(ss?.architecture.required ?? 1);
  const [crews, setCrews] = useState<number>(ss?.architecture.crews ?? 1);
  const [startPct, setStartPct] = useState<number | null>(
    (ss?.architecture.start_failure ?? 0) * 100,
  );
  const [ccfPct, setCcfPct] = useState<number | null>(
    (ss?.architecture.common_cause_beta ?? 0) * 100,
  );
  const [source, setSource] = useState<LifeSource>(initialSource);
  const [equipmentId, setEquipmentId] = useState<number | null>(
    ss ? (ss.source_equipment_id ?? null) : (firstEq?.equipment_id ?? null),
  );
  const [mut, setMut] = useState<number | null>(
    ss?.life.kind === "exponential" ? ss.life.mean_up_hours : firstTimes.up,
  );
  const [mdt, setMdt] = useState<number | null>(ss?.mean_down_hours ?? firstTimes.down);
  const [mission, setMission] = useState<number | null>(
    ss?.mission_hours ?? studyPeriodHours(study.period_start, study.period_end),
  );
  const [trials, setTrials] = useState<number | null>(ss?.trials ?? PETRI_DEFAULT_TRIALS);
  const [seed, setSeed] = useState<number | null>(ss?.seed ?? PETRI_DEFAULT_SEED);
  const [result, setResult] = useState<PetriResult | null>(saved?.result ?? null);
  const [resultKey, setResultKey] = useState<string | null>(
    ss
      ? inputsKey({
          ...ss,
          life_from_study_fit: ss.life_from_study_fit ?? false,
          source_equipment_id: ss.source_equipment_id ?? null,
        })
      : null,
  );
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [ok, flash] = useSuccessFlash();

  const k = Math.min(required, units - 1);
  const arch: Architecture = {
    mode,
    units,
    required: k,
    crews: Math.min(crews, units),
    start_failure: mode === "standby" ? (startPct ?? 0) / 100 : 0,
    common_cause_beta: mode === "active" ? (ccfPct ?? 0) / 100 : 0,
  };
  const life: UnitLife | null =
    source === "fit"
      ? fit
        ? { kind: "weibull", beta: fit[0], eta: fit[1] }
        : null
      : timeOk(mut)
        ? { kind: "exponential", mean_up_hours: mut }
        : null;
  const trialsOk = trials != null && trials >= PETRI_MIN_TRIALS && trials <= PETRI_MAX_TRIALS;
  const spec: PetriModelSpec | null =
    life && timeOk(mdt) && mission != null && mission > 0 && trialsOk && seed != null
      ? {
          architecture: arch,
          life,
          mean_down_hours: mdt,
          mission_hours: mission,
          trials: trials,
          seed: Math.max(0, Math.round(seed)),
          life_from_study_fit: source === "fit",
          source_equipment_id: source === "equipment" ? equipmentId : null,
        }
      : null;
  const specKey = spec ? inputsKey(spec) : null;
  const savedKey = ss
    ? inputsKey({
        ...ss,
        life_from_study_fit: ss.life_from_study_fit ?? false,
        source_equipment_id: ss.source_equipment_id ?? null,
      })
    : null;
  const changed = specKey !== savedKey;
  const current = result != null && resultKey === specKey;

  if (!editable && !saved) {
    return (
      <EmptyState
        title={t("rams.availability.petri.noneTitle")}
        description={t("rams.availability.petri.noneBody")}
      />
    );
  }

  const pickEquipment = (id: number | null) => {
    setEquipmentId(id);
    const eq = model.equipment.find((e) => e.equipment_id === id);
    if (!eq) return;
    const times = unitTimesFrom(eq);
    setMut(times.up);
    setMdt(times.down);
  };

  const run = async () => {
    if (!spec) return;
    setRunning(true);
    setError(null);
    try {
      const r = await simulateRedundancy(spec);
      setResult(r);
      setResultKey(specKey);
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  const save = async (clear: boolean) => {
    if (!clear && !spec) return;
    setSaving(true);
    setSaveError(null);
    try {
      const m = await saveStudyAvailabilityModels(
        clear ? { study_id: study.id, clear_petri: true } : { study_id: study.id, petri: spec },
      );
      onSaved(m);
      if (!clear && m.petri) {
        setResult(m.petri.result);
        setResultKey(specKey);
      }
      flash();
    } catch (e) {
      setSaveError(e);
    } finally {
      setSaving(false);
    }
  };

  const pct = (v: number, d = 3) => `${formatDecimal(v * 100, d)} %`;
  const unitOptions = [2, 3, 4].map((n) => ({ value: n, label: formatNumber(n) }));

  return (
    <div className="grid gap-4">
      <RamsCard
        title={t("rams.availability.petri.title")}
        help={t("rams.availability.petri.help")}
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
                variant="outline"
                loading={running}
                disabled={!spec || running}
                onClick={() => void run()}
              >
                <Play aria-hidden />
                {t("rams.availability.petri.run")}
              </Button>
              <Button
                loading={saving}
                success={ok}
                disabled={!canSave || !spec || (!changed && saved != null)}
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
        <div className="grid gap-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Field label={t("rams.availability.petri.mode")}>
              <Choice
                label={t("rams.availability.petri.mode")}
                value={mode}
                disabled={!editable}
                options={[
                  { value: "active", label: t("rams.availability.petri.active") },
                  { value: "standby", label: t("rams.availability.petri.standby") },
                ]}
                onChange={setMode}
              />
            </Field>
            <Field label={t("rams.availability.petri.units")}>
              <Choice
                label={t("rams.availability.petri.units")}
                value={units}
                disabled={!editable}
                options={unitOptions}
                onChange={(n) => {
                  setUnits(n);
                  setRequired((r) => Math.min(r, n - 1));
                  setCrews((c) => Math.min(c, n));
                }}
              />
            </Field>
            <Field label={t("rams.availability.petri.required")}>
              <Choice
                label={t("rams.availability.petri.required")}
                value={k}
                disabled={!editable}
                options={Array.from({ length: units - 1 }, (_, i) => ({
                  value: i + 1,
                  label: formatNumber(i + 1),
                }))}
                onChange={setRequired}
              />
            </Field>
            <Field label={t("rams.availability.crews")}>
              <Choice
                label={t("rams.availability.crews")}
                value={Math.min(crews, units)}
                disabled={!editable}
                options={Array.from({ length: units }, (_, i) => ({
                  value: i + 1,
                  label: formatNumber(i + 1),
                }))}
                onChange={setCrews}
              />
            </Field>
            {mode === "standby" ? (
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
            ) : (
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
            )}
            <Field
              label={t("rams.availability.petri.life")}
              hint={fitRefused ? t("rams.availability.petri.fitRefused") : undefined}
            >
              <select
                className={RAMS_SELECT_CLASS}
                disabled={!editable}
                value={source === "equipment" ? `eq:${equipmentId ?? ""}` : source}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith("eq:")) {
                    setSource("equipment");
                    pickEquipment(Number(v.slice(3)));
                  } else {
                    setSource(v as LifeSource);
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
                {model.equipment.map((eq) => (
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
            </Field>
            {source !== "fit" ? (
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
                    setSource("typed");
                  }}
                />
              </Field>
            ) : null}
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
                  if (source === "equipment") setSource("typed");
                }}
              />
            </Field>
            <Field label={t("rams.availability.petri.mission")}>
              <DecimalField
                min={0}
                max={PETRI_MAX_MISSION_HOURS}
                value={mission}
                disabled={!editable}
                onValueChange={setMission}
              />
            </Field>
            <Field
              label={t("rams.availability.petri.trials")}
              hint={t("rams.availability.petri.trialsHint", {
                min: formatNumber(PETRI_MIN_TRIALS),
                max: formatNumber(PETRI_MAX_TRIALS),
              })}
            >
              <DecimalField
                min={PETRI_MIN_TRIALS}
                max={PETRI_MAX_TRIALS}
                decimals={0}
                value={trials}
                disabled={!editable}
                aria-invalid={trialsOk ? undefined : true}
                onValueChange={setTrials}
              />
            </Field>
            <Field
              label={t("rams.availability.petri.seed")}
              hint={t("rams.availability.petri.seedHint")}
            >
              <DecimalField
                min={0}
                max={Number.MAX_SAFE_INTEGER}
                decimals={0}
                value={seed}
                disabled={!editable}
                onValueChange={setSeed}
              />
            </Field>
          </div>
          <div className="flex justify-center rounded-tile border border-surface-border bg-surface-1 p-3">
            <PetriNetDiagram arch={arch} />
          </div>
        </div>
        <div className="mt-3 grid gap-2">
          {saved ? <SavedSourceLine saved={saved} changed={editable && changed} /> : null}
          {editable && !can(P.RAM_ANALYZE) ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
          {saveError != null ? (
            <RamsCallout tone="danger" title={t("rams.availability.saveError")}>
              {describeAppError(saveError).title}
            </RamsCallout>
          ) : null}
        </div>
      </RamsCard>

      {error != null ? (
        <RamsCallout tone="danger" title={t("rams.system.evalError")}>
          {describeAppError(error).title}
        </RamsCallout>
      ) : null}

      {result ? (
        <RamsCard
          title={t("rams.availability.results")}
          help={t("rams.availability.petri.resultsHelp", {
            trials: formatNumber(result.trials),
            hours: formatNumber(Math.round(result.mission_hours)),
          })}
        >
          {!current && editable ? (
            <p className="mb-3 text-xs font-medium text-tone-warning-fg">
              {t("rams.availability.petri.stale")}
            </p>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3">
            <KpiTile
              label={t("rams.availability.inherent")}
              value={formatDecimal(result.availability.mean * 100, 3)}
              unit="%"
            />
            <KpiTile
              label={t("rams.availability.petri.range")}
              value={`${formatDecimal(result.availability.p05 * 100, 2)} – ${formatDecimal(
                result.availability.p95 * 100,
                2,
              )}`}
              unit="%"
            />
            <KpiTile
              label={t("rams.availability.systemFailures")}
              value={formatDecimal(result.failures_per_year, 2)}
              unit={t("rams.advanced.perYear")}
            />
            <KpiTile
              label={t("rams.availability.systemMdt")}
              value={
                result.mean_down_time_hours == null
                  ? "—"
                  : formatDecimal(result.mean_down_time_hours, 1)
              }
              unit="h"
            />
            <KpiTile
              label={t("rams.availability.petri.missionReliability")}
              value={formatDecimal(result.mission_reliability * 100, 1)}
              unit="%"
            />
            <KpiTile
              label={t("rams.availability.petri.crewOccupancy")}
              value={formatDecimal(result.crew_occupancy * 100, 1)}
              unit="%"
            />
          </div>
          <dl className="mt-4 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <Row
              label={t("rams.availability.petri.downtime")}
              value={`${formatDecimal(result.downtime_hours.mean, 1)} h (${formatDecimal(
                result.downtime_hours.p05,
                1,
              )} – ${formatDecimal(result.downtime_hours.p95, 1)})`}
            />
            <Row
              label={t("rams.availability.petri.waitingShare")}
              value={pct(result.waiting_share, 1)}
            />
            <Row
              label={t("rams.availability.petri.unitFailures")}
              value={formatDecimal(result.unit_failures, 1)}
            />
            {mode === "standby" ? (
              <Row
                label={t("rams.availability.petri.failedStarts")}
                value={formatDecimal(result.failed_starts, 2)}
              />
            ) : null}
          </dl>
          {result.markov_reference ? (
            <p className="mt-3 text-xs text-text-muted">
              {t("rams.availability.petri.markovReference", {
                availability: pct(result.markov_reference.availability),
                failures: formatDecimal(result.markov_reference.failures_per_year, 2),
              })}
            </p>
          ) : null}
        </RamsCard>
      ) : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 border-b border-surface-border py-1">
      <dt className="text-text-secondary">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
