/**
 * SIL tab of the study workspace: a safety instrumented function (sensors, logic solver, final
 * elements in series, each MooN), its PFDavg or PFH by the exact calculation of
 * `src-tauri/src/reliability/sil.rs` (IEC 61508-6, cross-checked by the Annex B simplified
 * formulas), and the SIL it reaches once the architecture (Route 1H or 2H) and the systematic
 * capability are known. The result is computed as the inputs change; "Enregistrer avec l'étude"
 * stores the inputs and the result with the study, and a validated study shows the stored result,
 * never a new calculation.
 */
import { LineChart, Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, DV, PfdCurve } from "@/components/dataviz";
import { KpiTile } from "@/components/metrics/KpiTile";
import { formatSci } from "@/components/reliability/workspace/rbd-format";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { useSuccessFlash } from "@/hooks/use-success-flash";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  SIF_DEMAND_MODES,
  SIF_ROUTES,
  type SifResult,
  type SystemModel,
  computeSif,
  saveStudySif,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { inputsKey } from "./availability-defaults";
import {
  Choice,
  Field,
  RAMS_SELECT_CLASS,
  RAMS_TABLE_FRAME,
  RamsCallout,
  RamsCard,
  RamsReadOnlyNote,
  useRamsRight,
} from "./rams-ui";
import {
  FIT,
  HOURS_PER_YEAR,
  SIL_MAX_CHANNELS,
  SIL_MAX_MISSION_HOURS,
  SIL_MAX_NAME_CHARS,
  SIL_MAX_SUBSYSTEMS,
  SIL_MIN_TEST_INTERVAL_HOURS,
  SIL_TYPICAL_MISSION_HOURS,
  type SifForm,
  type SubsystemForm,
  buildSifInput,
  formFromInput,
  isRedundant,
  missionOk,
  newSifForm,
  newSubsystem,
  resizeFirstTests,
  silBands,
  subsystemProblems,
} from "./sil-defaults";

const SILS = [1, 2, 3, 4] as const;

export function SilTool({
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
  const { formatDecimal, formatDateTime } = useFormatters();
  const { can, reasonFor } = useRamsRight();
  const saved = model.sif ?? null;
  const canSave = editable && can(P.RAM_ANALYZE);

  const [form, setForm] = useState<SifForm>(() =>
    saved
      ? formFromInput(saved.input)
      : newSifForm({
          sensors: t("rams.sil.defaults.sensors"),
          logic: t("rams.sil.defaults.logic"),
          finals: t("rams.sil.defaults.finals"),
        }),
  );
  const [result, setResult] = useState<SifResult | null>(saved?.result ?? null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [ok, flash] = useSuccessFlash();

  const input = useMemo(() => buildSifInput(form), [form]);
  const inputKey = inputsKey(input);
  const changed = inputKey !== inputsKey(saved?.input ?? null);

  // Live result while the study can be edited; a validated study keeps its stored result.
  useEffect(() => {
    if (!editable) return;
    if (!input) {
      setResult(null);
      setError(null);
      return;
    }
    // A slower earlier answer must not overwrite the answer for newer inputs.
    let live = true;
    const h = setTimeout(() => {
      computeSif(input)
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
    }, 300);
    return () => {
      live = false;
      clearTimeout(h);
    };
    // inputKey carries the input's content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputKey, editable]);

  const shown = editable ? result : (saved?.result ?? null);

  const save = async (clear: boolean) => {
    if (!clear && !input) return;
    setSaving(true);
    setSaveError(null);
    try {
      const m = await saveStudySif({ study_id: study.id, sif: clear ? null : input });
      onSaved(m);
      if (clear) {
        setForm(
          newSifForm({
            sensors: t("rams.sil.defaults.sensors"),
            logic: t("rams.sil.defaults.logic"),
            finals: t("rams.sil.defaults.finals"),
          }),
        );
      }
      flash();
    } catch (e) {
      setSaveError(e);
    } finally {
      setSaving(false);
    }
  };

  const setSub = (key: string, patch: Partial<SubsystemForm>) =>
    setForm((f) => ({
      ...f,
      subsystems: f.subsystems.map((s) => (s.key === key ? { ...s, ...patch } : s)),
    }));

  if (!editable && !saved) {
    return <EmptyState title={t("rams.sil.noneTitle")} description={t("rams.sil.noneBody")} />;
  }

  const missionInvalid = form.missionHours != null && !missionOk(form.missionHours);

  return (
    <div className="grid gap-4">
      <RamsCard
        title={t("rams.sil.title")}
        help={t("rams.sil.help")}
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
                disabled={!canSave || !input || error != null || (!changed && saved != null)}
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
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field
            label={t("rams.sil.demandMode")}
            hint={t(`rams.sil.demandHint.${form.demandMode}`)}
          >
            <Choice
              label={t("rams.sil.demandMode")}
              value={form.demandMode}
              disabled={!editable}
              options={SIF_DEMAND_MODES.map((m) => ({
                value: m,
                label: t(`rams.sil.demand.${m}`),
              }))}
              onChange={(v) => setForm((f) => ({ ...f, demandMode: v }))}
            />
          </Field>
          <Field
            label={t("rams.sil.mission")}
            hint={
              form.missionHours != null && form.missionHours > 0
                ? t("rams.sil.years", {
                    value: formatDecimal(form.missionHours / HOURS_PER_YEAR, 1),
                  })
                : t("rams.sil.missionHint")
            }
          >
            <div className="flex gap-2">
              <DecimalField
                className="w-32"
                min={0}
                max={SIL_MAX_MISSION_HOURS}
                value={form.missionHours}
                disabled={!editable}
                aria-invalid={missionInvalid ? true : undefined}
                onValueChange={(v) => setForm((f) => ({ ...f, missionHours: v }))}
              />
              {editable ? (
                <Button
                  variant="outline"
                  onClick={() =>
                    setForm((f) => ({ ...f, missionHours: SIL_TYPICAL_MISSION_HOURS }))
                  }
                >
                  {t("rams.sil.tenYears")}
                </Button>
              ) : null}
            </div>
          </Field>
          <Field label={t("rams.sil.route")} hint={t(`rams.sil.routeHint.${form.route}`)}>
            <Choice
              label={t("rams.sil.route")}
              value={form.route}
              disabled={!editable}
              options={SIF_ROUTES.map((r) => ({ value: r, label: t(`rams.sil.routes.${r}`) }))}
              onChange={(v) => setForm((f) => ({ ...f, route: v }))}
            />
          </Field>
          <Field label={t("rams.sil.target")}>
            <select
              className={RAMS_SELECT_CLASS}
              disabled={!editable}
              value={form.targetSil ?? ""}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  targetSil: e.target.value ? Number(e.target.value) : null,
                }))
              }
            >
              <option value="">{t("rams.sil.noTarget")}</option>
              {SILS.map((s) => (
                <option key={s} value={s}>
                  {t("rams.sil.silN", { n: s })}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {form.route === "route2h" ? (
          <label className="mt-3 flex items-start gap-2 text-sm text-text-primary">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-primary"
              checked={form.route2hConfirmed}
              disabled={!editable}
              onChange={(e) => setForm((f) => ({ ...f, route2hConfirmed: e.target.checked }))}
            />
            {t("rams.sil.route2hConfirm")}
          </label>
        ) : null}
        {saved ? (
          <p className="mt-3 text-xs text-text-muted">
            {t("rams.sil.savedAt", { date: formatDateTime(saved.saved_at) })}
            {editable && changed ? ` · ${t("rams.sil.changedSinceSave")}` : ""}
          </p>
        ) : null}
        {editable && !can(P.RAM_ANALYZE) ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
        {saveError != null ? (
          <div className="mt-3">
            <RamsCallout tone="danger" title={t("rams.availability.saveError")}>
              {describeAppError(saveError).title}
            </RamsCallout>
          </div>
        ) : null}
      </RamsCard>

      {form.subsystems.map((s, i) => (
        <SubsystemCard
          key={s.key}
          index={i}
          sub={s}
          form={form}
          editable={editable}
          canRemove={form.subsystems.length > 1}
          onChange={(patch) => setSub(s.key, patch)}
          onRemove={() =>
            setForm((f) => ({ ...f, subsystems: f.subsystems.filter((x) => x.key !== s.key) }))
          }
        />
      ))}
      {editable ? (
        <div>
          <Button
            variant="outline"
            disabled={form.subsystems.length >= SIL_MAX_SUBSYSTEMS}
            onClick={() =>
              setForm((f) => ({
                ...f,
                subsystems: [
                  ...f.subsystems,
                  newSubsystem(t("rams.sil.defaults.subsystem", { n: f.subsystems.length + 1 })),
                ],
              }))
            }
          >
            <Plus aria-hidden />
            {t("rams.sil.addSubsystem")}
          </Button>
        </div>
      ) : null}

      {editable && !input ? (
        <p className="text-sm text-text-muted">{t("rams.sil.incomplete")}</p>
      ) : null}
      {error != null ? (
        <RamsCallout tone="danger" title={t("rams.system.evalError")}>
          {describeAppError(error).title}
        </RamsCallout>
      ) : null}
      {shown ? <SilResults result={shown} /> : null}
    </div>
  );
}

/** One subsystem of the function: voting, failure data, proof test and repair. */
function SubsystemCard({
  index,
  sub,
  form: f,
  editable: canEdit,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  sub: SubsystemForm;
  form: SifForm;
  editable: boolean;
  canRemove: boolean;
  onChange: (patch: Partial<SubsystemForm>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const problems = new Set(subsystemProblems(sub, f.missionHours));
  const bad = (k: string) => (problems.has(k) ? true : undefined);
  const redundant = isRedundant(sub);
  const route1h = f.route === "route1h";
  const perHour = (fit: number | null) =>
    fit != null && fit > 0
      ? t("rams.sil.fitHint", {
          perHour: formatSci(fit * FIT, (m) => formatDecimal(m, 2)),
          years: formatDecimal(1 / (fit * FIT) / HOURS_PER_YEAR, 0),
        })
      : t("rams.sil.fitUnit");
  return (
    <RamsCard
      title={t("rams.sil.subsystemTitle", {
        n: index + 1,
        name: sub.name.trim() || t("rams.sil.unnamed"),
        voting: t("rams.sil.voting", { m: sub.m, n: sub.n }),
      })}
      actions={
        canEdit && canRemove ? (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("rams.sil.removeSubsystem", { name: sub.name })}
            onClick={onRemove}
          >
            <Trash2 aria-hidden />
          </Button>
        ) : null
      }
    >
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label={t("rams.sil.name")}>
          <Input
            maxLength={SIL_MAX_NAME_CHARS}
            value={sub.name}
            disabled={!canEdit}
            aria-invalid={bad("name")}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </Field>
        <Field label={t("rams.sil.channels")} hint={t("rams.sil.hft", { n: sub.n - sub.m })}>
          <div className="flex items-center gap-2">
            <select
              className={cn(RAMS_SELECT_CLASS, "min-w-0")}
              aria-label={t("rams.sil.needed")}
              disabled={!canEdit}
              value={sub.m}
              onChange={(e) => onChange({ m: Number(e.target.value) })}
            >
              {Array.from({ length: sub.n }, (_, k) => k + 1).map((m) => (
                <option key={m} value={m}>
                  {formatNumber(m)}
                </option>
              ))}
            </select>
            <span className="text-sm text-text-secondary">{t("rams.sil.outOf")}</span>
            <select
              className={cn(RAMS_SELECT_CLASS, "min-w-0")}
              aria-label={t("rams.sil.installed")}
              disabled={!canEdit}
              value={sub.n}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange({
                  n,
                  m: Math.min(sub.m, n),
                  firstTests: resizeFirstTests(sub.firstTests, n),
                });
              }}
            >
              {Array.from({ length: SIL_MAX_CHANNELS }, (_, k) => k + 1).map((n) => (
                <option key={n} value={n}>
                  {formatNumber(n)}
                </option>
              ))}
            </select>
          </div>
        </Field>
        <Field label={t("rams.sil.lambdaD")} hint={perHour(sub.lambdaDFit)}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.lambdaDFit}
            disabled={!canEdit}
            aria-invalid={bad("lambdaD")}
            onValueChange={(v) => onChange({ lambdaDFit: v })}
          />
        </Field>
        <Field label={t("rams.sil.dc")} hint={t("rams.sil.dcHint")}>
          <DecimalField
            min={0}
            max={100}
            decimals={1}
            value={sub.dcPct}
            disabled={!canEdit}
            aria-invalid={bad("dc")}
            onValueChange={(v) => onChange({ dcPct: v })}
          />
        </Field>
        {route1h ? (
          <Field label={t("rams.sil.lambdaS")} hint={t("rams.sil.lambdaSHint")}>
            <DecimalField
              min={0}
              decimals={3}
              value={sub.lambdaSFit}
              disabled={!canEdit}
              aria-invalid={bad("lambdaS")}
              onValueChange={(v) => onChange({ lambdaSFit: v })}
            />
          </Field>
        ) : null}
        {redundant ? (
          <>
            <Field label={t("rams.sil.beta")} hint={t("rams.sil.betaHint")}>
              <DecimalField
                min={0}
                max={100}
                decimals={1}
                value={sub.betaPct}
                disabled={!canEdit}
                aria-invalid={bad("beta")}
                onValueChange={(v) => onChange({ betaPct: v })}
              />
            </Field>
            <Field label={t("rams.sil.betaD")} hint={t("rams.sil.betaDHint")}>
              <DecimalField
                min={0}
                max={100}
                decimals={1}
                value={sub.betaDPct}
                disabled={!canEdit}
                aria-invalid={bad("beta")}
                onValueChange={(v) => onChange({ betaDPct: v })}
              />
            </Field>
          </>
        ) : null}
        <Field
          label={t("rams.sil.testInterval")}
          hint={
            sub.testIntervalHours != null && sub.testIntervalHours >= SIL_MIN_TEST_INTERVAL_HOURS
              ? t("rams.sil.months", {
                  value: formatDecimal((sub.testIntervalHours / HOURS_PER_YEAR) * 12, 1),
                })
              : t("rams.sil.testIntervalHint")
          }
        >
          <DecimalField
            min={0}
            value={sub.testIntervalHours}
            disabled={!canEdit}
            aria-invalid={bad("testInterval") ?? bad("missionShorter")}
            onValueChange={(v) => onChange({ testIntervalHours: v })}
          />
        </Field>
        <Field label={t("rams.sil.ptc")} hint={t("rams.sil.ptcHint")}>
          <DecimalField
            min={0}
            max={100}
            decimals={1}
            value={sub.ptcPct}
            disabled={!canEdit}
            aria-invalid={bad("ptc")}
            onValueChange={(v) => onChange({ ptcPct: v })}
          />
        </Field>
        <Field label={t("rams.sil.testDuration")}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.testDurationHours}
            disabled={!canEdit}
            aria-invalid={bad("times")}
            onValueChange={(v) => onChange({ testDurationHours: v })}
          />
        </Field>
        <Field label={t("rams.sil.mrt")} hint={t("rams.sil.mrtHint")}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.mrtHours}
            disabled={!canEdit}
            aria-invalid={bad("times")}
            onValueChange={(v) => onChange({ mrtHours: v })}
          />
        </Field>
        <Field label={t("rams.sil.mttr")} hint={t("rams.sil.mttrHint")}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.mttrHours}
            disabled={!canEdit}
            aria-invalid={bad("times")}
            onValueChange={(v) => onChange({ mttrHours: v })}
          />
        </Field>
        {route1h ? (
          <Field label={t("rams.sil.elementType")} hint={t("rams.sil.elementTypeHint")}>
            <select
              className={RAMS_SELECT_CLASS}
              disabled={!canEdit}
              value={sub.elementType ?? ""}
              onChange={(e) =>
                onChange({
                  elementType:
                    e.target.value === "type_a" || e.target.value === "type_b"
                      ? e.target.value
                      : null,
                })
              }
            >
              <option value="">{t("rams.sil.notGiven")}</option>
              <option value="type_a">{t("rams.sil.typeA")}</option>
              <option value="type_b">{t("rams.sil.typeB")}</option>
            </select>
          </Field>
        ) : null}
        <Field label={t("rams.sil.sc")} hint={t("rams.sil.scHint")}>
          <select
            className={RAMS_SELECT_CLASS}
            disabled={!canEdit}
            value={sub.systematicCapability ?? ""}
            onChange={(e) =>
              onChange({ systematicCapability: e.target.value ? Number(e.target.value) : null })
            }
          >
            <option value="">{t("rams.sil.notGiven")}</option>
            {SILS.map((c) => (
              <option key={c} value={c}>
                {t("rams.sil.scN", { n: c })}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-text-primary">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={sub.availableDuringTest}
            disabled={!canEdit}
            onChange={(e) => onChange({ availableDuringTest: e.target.checked })}
          />
          {t("rams.sil.availableDuringTest")}
        </label>
        {sub.n > 1 ? (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={sub.staggered}
              disabled={!canEdit}
              onChange={(e) =>
                onChange({
                  staggered: e.target.checked,
                  firstTests: resizeFirstTests(sub.firstTests, sub.n),
                })
              }
            />
            {t("rams.sil.staggered")}
          </label>
        ) : null}
      </div>
      {sub.staggered && sub.n > 1 ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-4 xl:grid-cols-8">
          {sub.firstTests.map((ft, k) => (
            <Field key={k} label={t("rams.sil.firstTest", { n: k + 1 })}>
              <DecimalField
                min={0}
                value={ft}
                disabled={!canEdit}
                aria-invalid={bad("firstTests")}
                onValueChange={(v) =>
                  onChange({ firstTests: sub.firstTests.map((x, j) => (j === k ? v : x)) })
                }
              />
            </Field>
          ))}
        </div>
      ) : null}
      {problems.has("times") ? (
        <p className="mt-2 text-xs text-tone-danger-fg">{t("rams.sil.problems.times")}</p>
      ) : null}
      {problems.has("missionShorter") ? (
        <p className="mt-2 text-xs text-tone-danger-fg">{t("rams.sil.problems.missionShorter")}</p>
      ) : null}
      {problems.has("testInterval") && sub.testIntervalHours != null ? (
        <p className="mt-2 text-xs text-tone-danger-fg">{t("rams.sil.problems.testInterval")}</p>
      ) : null}
    </RamsCard>
  );
}

/** The result: verdict, figures, subsystems, PFD(t) curve and the calculation notes. */
export function SilResults({ result }: { result: SifResult }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const sci = (v: number) => formatSci(v, (m) => formatDecimal(m, 2));
  const low = result.demand_mode === "low";
  const silText = (s: number | null | undefined) =>
    s == null ? "—" : s === 0 ? t("rams.sil.noSil") : t("rams.sil.silN", { n: s });
  const note = (code: string) =>
    t(`rams.sil.notes.${code}`, { defaultValue: t("rams.sil.notes.other") });

  const verdict =
    result.achieved_sil == null
      ? { tone: "warning" as const, title: t("rams.sil.verdict.none") }
      : result.meets_target === false
        ? {
            tone: "danger" as const,
            title: t("rams.sil.verdict.belowTarget", {
              sil: silText(result.achieved_sil),
              target: silText(result.target_sil),
            }),
          }
        : {
            tone: "success" as const,
            title: t("rams.sil.verdict.achieved", { sil: silText(result.achieved_sil) }),
          };

  // Keyed by position: two subsystems may carry the same name.
  const subNotes = result.subsystems.flatMap((s, i) =>
    s.notes.map((n) => ({ key: `${i}-${n}`, text: `${s.name} — ${note(n)}` })),
  );

  return (
    <RamsCard title={t("rams.sil.results")} help={t("rams.sil.resultsHelp")}>
      <div className="grid gap-4">
        <RamsCallout tone={verdict.tone} title={verdict.title}>
          {t("rams.sil.breakdown", {
            probability: silText(result.probability_sil),
            architecture: silText(result.architecture_sil),
            sc:
              result.systematic_capability == null
                ? "—"
                : t("rams.sil.scN", { n: result.systematic_capability }),
          })}
        </RamsCallout>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3">
          {low ? (
            <>
              <KpiTile label={t("rams.sil.pfdAvg")} value={sci(result.pfd_avg)} />
              <KpiTile
                label={t("rams.sil.rrf")}
                value={
                  result.risk_reduction_factor == null
                    ? "—"
                    : formatNumber(Math.round(result.risk_reduction_factor))
                }
              />
              <KpiTile label={t("rams.sil.pfdMax")} value={sci(result.pfd_max)} />
            </>
          ) : (
            <KpiTile
              label={t("rams.sil.pfh")}
              value={sci(result.pfh)}
              unit={t("rams.sil.perHour")}
            />
          )}
          <KpiTile label={t("rams.sil.achieved")} value={silText(result.achieved_sil)} />
        </div>
        {result.iec_simplified ? (
          <p className="text-xs text-text-secondary">
            {t("rams.sil.iecCheck", {
              value: sci(low ? result.iec_simplified.pfd_avg : result.iec_simplified.pfh),
            })}
          </p>
        ) : null}
        <div className={RAMS_TABLE_FRAME}>
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-[11px] uppercase text-text-secondary">
                <th className="px-3 py-2 text-start">{t("rams.sil.name")}</th>
                <th className="px-3 py-2 text-start">{t("rams.sil.architecture")}</th>
                <th className="px-3 py-2 text-end">
                  {low ? t("rams.sil.pfdAvg") : t("rams.sil.pfh")}
                </th>
                <th className="px-3 py-2 text-end">{t("rams.sil.share")}</th>
                <th className="px-3 py-2 text-end">{t("rams.sil.sff")}</th>
                <th className="px-3 py-2 text-end">{t("rams.sil.archSil")}</th>
                <th className="px-3 py-2 text-end">{t("rams.sil.iec")}</th>
              </tr>
            </thead>
            <tbody>
              {result.subsystems.map((s, i) => (
                <tr key={`${i}-${s.name}`} className="h-9 border-t border-surface-border">
                  <td className="px-3">{s.name}</td>
                  <td className="px-3">
                    {t("rams.sil.voting", { m: s.voting_m, n: s.channels_n })} ·{" "}
                    {t("rams.sil.hft", { n: s.hardware_fault_tolerance })}
                  </td>
                  <td className="px-3 text-end tabular-nums">{sci(low ? s.pfd_avg : s.pfh)}</td>
                  <td className="px-3 text-end tabular-nums">
                    {formatDecimal(s.contribution * 100, 1)} %
                  </td>
                  <td className="px-3 text-end tabular-nums">
                    {s.safe_failure_fraction == null
                      ? "—"
                      : `${formatDecimal(s.safe_failure_fraction * 100, 1)} %`}
                  </td>
                  <td className="px-3 text-end">{silText(s.architecture_sil)}</td>
                  <td
                    className="px-3 text-end tabular-nums"
                    title={s.iec_not_applicable ? note(s.iec_not_applicable) : undefined}
                  >
                    {s.iec_simplified
                      ? sci(low ? s.iec_simplified.pfd_avg : s.iec_simplified.pfh)
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {low && result.curve.length > 1 ? (
          <ChartCard
            testId="rams-pfd-card"
            title={t("rams.sil.chart.title")}
            unit={t("rams.sil.chart.yAxis")}
            state="ready"
            height={300}
            exportName="pfd"
            legend={[
              { label: t("rams.sil.chart.pfd"), color: "var(--dv-1)", kind: "line" },
              { label: t("rams.sil.chart.average"), color: DV.hi, kind: "line" },
            ]}
            views={[
              {
                id: "pfd",
                label: t("rams.sil.chart.title"),
                icon: LineChart,
                render: () => (
                  <PfdCurve
                    curve={result.curve}
                    average={result.pfd_avg}
                    bands={silBands("low")}
                    formatTime={(h) => formatDecimal(h / HOURS_PER_YEAR, 1)}
                    formatSci={sci}
                    bandLabel={(n) => t("rams.sil.silN", { n })}
                    xTitle={t("rams.sil.chart.xAxis")}
                    pfdLabel={t("rams.sil.chart.pfd")}
                    averageLabel={t("rams.sil.chart.average")}
                    height={300}
                  />
                ),
              },
            ]}
            table={{
              columns: [
                { key: "t", label: t("rams.sil.chart.xAxis"), align: "end" },
                { key: "pfd", label: t("rams.sil.chart.yAxis"), align: "end" },
              ],
              rows: result.curve
                .filter((_, i) => i % Math.max(1, Math.floor(result.curve.length / 40)) === 0)
                .map((c) => ({ t: formatDecimal(c.t_hours / HOURS_PER_YEAR, 1), pfd: sci(c.pfd) })),
            }}
          />
        ) : null}
        {result.notes.length > 0 || subNotes.length > 0 ? (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
              {t("rams.sil.notesTitle")}
            </h4>
            <ul className="mt-1 list-disc ps-5 text-sm text-text-secondary">
              {result.notes.map((n) => (
                <li key={n}>{note(n)}</li>
              ))}
              {subNotes.map((n) => (
                <li key={n.key}>{n.text}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </RamsCard>
  );
}
