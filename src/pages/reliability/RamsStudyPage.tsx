/**
 * Reliability study workspace: scope bar (equipment, period, failure mode, time base) and the six
 * steps — data, life (Weibull), FMECA, RCM decision, system model, decisions.
 */
import {
  ArrowLeft,
  ArrowRight,
  ClipboardCheck,
  GitBranch,
  LineChart,
  ListChecks,
  Network,
  Pencil,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router-dom";

import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { RamsStepper } from "@/components/reliability/RamsStepper";
import { RAMS_PATH, RamsPageHeader } from "@/components/reliability/rams-nav";
import {
  DecisionDialog,
  type DecisionPrefill,
} from "@/components/reliability/study/DecisionDialog";
import { StudyDataStep } from "@/components/reliability/study/StudyDataStep";
import { StudyDecisionsStep } from "@/components/reliability/study/StudyDecisionsStep";
import { StudyExportMenu } from "@/components/reliability/study/StudyExportMenu";
import { StudyFmecaStep } from "@/components/reliability/study/StudyFmecaStep";
import { StudyLifeStep } from "@/components/reliability/study/StudyLifeStep";
import { StudyNameDialog } from "@/components/reliability/study/StudyNameDialog";
import { StudyRcmStep } from "@/components/reliability/study/StudyRcmStep";
import { StudySystemStep } from "@/components/reliability/study/StudySystemStep";
import {
  RAMS_FILTER_LABEL,
  RAMS_SELECT_CLASS,
  RamsReadOnlyNote,
  dayToIso,
  isoDay,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { type SummaryRecord, summarizeStudy } from "@/components/reliability/study/study-summary";
import { useFailureModes } from "@/components/reliability/use-failure-modes";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import {
  type StudyDataset,
  type StudyDecision,
  type UpdateStudyInput,
  getReliabilityStudyDataset,
  updateReliabilityStudy,
} from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

export const STUDY_STEPS = ["data", "life", "fmeca", "rcm", "system", "decisions"] as const;
export type StudyStep = (typeof STUDY_STEPS)[number];

/** The analysis modules of a study, each a workspace of its own (toolbar of the "Analyse" stage). */
const ANALYSIS_MODULES = [
  { step: "life", icon: LineChart },
  { step: "fmeca", icon: ListChecks },
  { step: "rcm", icon: GitBranch },
  { step: "system", icon: Network },
] as const;
type AnalysisStep = (typeof ANALYSIS_MODULES)[number]["step"];
function isAnalysis(s: StudyStep): s is AnalysisStep {
  return ANALYSIS_MODULES.some((m) => m.step === s);
}
/** The three stages of a study: the data, one analysis module, the decisions. */
type Stage = "data" | "analysis" | "decisions";
const STAGES: readonly Stage[] = ["data", "analysis", "decisions"];
function stageOf(s: StudyStep): Stage {
  return s === "data" ? "data" : s === "decisions" ? "decisions" : "analysis";
}

/**
 * A period date of the study: typed or picked, then saved when the field is left. `onCommit`
 * returns false to refuse the date; the field then shows the saved one again.
 */
function StudyDateField({
  saved,
  disabled,
  label,
  invalid,
  describedBy,
  onCommit,
}: {
  saved: string;
  disabled: boolean;
  label: string;
  invalid: boolean;
  describedBy: string | undefined;
  onCommit: (value: string) => boolean;
}) {
  const [value, setValue] = useState(saved);
  // Remounting the field is how a refused date goes back to the saved one on screen.
  const [resets, setResets] = useState(0);
  const committed = useRef(saved);
  /** What the field holds right now (the blur handler runs before the next render). */
  const latest = useRef(saved);
  const refused = useRef(false);
  useEffect(() => {
    committed.current = saved;
    latest.current = saved;
    refused.current = false;
    setValue(saved);
  }, [saved]);

  const showSaved = () => {
    refused.current = false;
    latest.current = saved;
    setValue(saved);
    setResets((n) => n + 1);
  };
  /** Saves a finished date once; a date already sent (typed, then field left) is not sent twice. */
  const commit = (v: string) => {
    if (!v || v === committed.current) return;
    if (onCommit(v)) {
      committed.current = v;
      refused.current = false;
    } else {
      // The message is shown now; the field goes back to the saved date when it is left.
      refused.current = true;
    }
  };

  return (
    <DateField
      key={resets}
      className={cn(RAMS_SELECT_CLASS, "min-w-0")}
      value={value}
      onChange={(v) => {
        latest.current = v;
        setValue(v);
        // A finished date (typed in full or picked in the calendar) is saved at once; a short
        // year is read when the field is left.
        commit(v);
      }}
      disabled={disabled}
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onBlur={() => {
        if (!latest.current || refused.current) showSaved();
        else commit(latest.current);
      }}
    />
  );
}

export function RamsStudyPage() {
  const { t } = useTranslation("reliability");
  const { studyId: raw } = useParams();
  const studyId = Number(raw);
  const [params, setParams] = useSearchParams();
  const stepParam = params.get("step");
  const step: StudyStep = (STUDY_STEPS as readonly string[]).includes(stepParam ?? "")
    ? (stepParam as StudyStep)
    : "data";
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const [dataset, setDataset] = useState<StudyDataset | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const modes = useFailureModes();
  /** The analysis module last opened: "Analyse" in the stages comes back to it. */
  const [lastAnalysis, setLastAnalysis] = useState<AnalysisStep>("life");
  const [decisionOpen, setDecisionOpen] = useState(false);
  const [prefill, setPrefill] = useState<DecisionPrefill | null>(null);
  /** A proposed decision its proposer edits in the decision dialog. */
  const [revising, setRevising] = useState<StudyDecision | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [decisionsVersion, setDecisionsVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [dateError, setDateError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!Number.isFinite(studyId) || studyId <= 0) return;
    setLoading(true);
    setError(null);
    try {
      setDataset(await getReliabilityStudyDataset(studyId));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [studyId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (isAnalysis(step)) setLastAnalysis(step);
  }, [step]);

  const goStep = (s: StudyStep) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("step", s);
        return next;
      },
      { replace: true },
    );

  const study = dataset?.study;
  const updateScope = async (patch: Omit<UpdateStudyInput, "id" | "expected_row_version">) => {
    if (!study) return;
    setSaving(true);
    try {
      await updateReliabilityStudy({
        id: study.id,
        expected_row_version: study.row_version,
        ...patch,
      });
      await load();
    } catch {
      // Reported by the global IPC toast.
    } finally {
      setSaving(false);
    }
  };

  const openDecision = (p: DecisionPrefill | null) => {
    setRevising(null);
    setPrefill(p);
    setDecisionOpen(true);
  };
  const reviseDecision = (d: StudyDecision) => {
    setPrefill(null);
    setRevising(d);
    setDecisionOpen(true);
  };

  if (!Number.isFinite(studyId) || studyId <= 0) {
    return (
      <ModulePageShell title={t("rams.title")}>
        <ErrorState error={t("rams.study.notFound")} />
      </ModulePageShell>
    );
  }

  const toCheck = dataset?.checks.filter((c) => c.severity === "warning").length ?? 0;
  const archived = study?.status === "archived";
  const editable = canAnalyze && !archived;

  return (
    <ModulePageShell
      headerLeft={
        <RamsPageHeader
          title={study ? study.title : t("rams.title")}
          crumbs={[{ label: t("rams.home.studies.title"), to: RAMS_PATH.studies }]}
          backTo={RAMS_PATH.studies}
          backLabel={t("rams.home.studies.title")}
          trailing={
            <>
              {archived ? <StatusChip tone="neutral" label={t("rams.study.archived")} /> : null}
              {study && !archived ? (
                <Button
                  variant="ghost"
                  className="h-10"
                  disabled={!canAnalyze}
                  title={reasonFor(P.RAM_ANALYZE)}
                  aria-label={t("rams.studies.renameNamed", { title: study.title })}
                  onClick={() => setRenameOpen(true)}
                >
                  <Pencil className="h-4 w-4" aria-hidden />
                  {t("rams.studies.rename")}
                </Button>
              ) : null}
            </>
          }
        />
      }
      actions={
        study ? (
          <>
            <StudyExportMenu study={study} scope="study" />
            {step === "data" ? (
              // The main action of the first step stays in the header: no scrolling to find it.
              <Button className={mfLayout.primaryAction} onClick={() => goStep("life")}>
                {t("rams.data.next")}
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Button>
            ) : null}
            {!archived ? (
              <Button
                variant={step === "data" ? "outline" : "default"}
                className={step === "data" ? "h-11" : mfLayout.primaryAction}
                disabled={!canAnalyze}
                title={reasonFor(P.RAM_ANALYZE)}
                onClick={() => openDecision(null)}
              >
                <ClipboardCheck className="h-4 w-4" aria-hidden />
                {t("rams.study.recordDecision")}
              </Button>
            ) : null}
          </>
        ) : null
      }
      bodyClassName={null}
      filterBar={
        study ? (
          <div className={cn(mfLayout.moduleFilterBar, "gap-3")}>
            <span className={RAMS_FILTER_LABEL}>{t("rams.study.scope")}</span>
            <span className="text-sm font-medium text-text-primary">
              {study.assets.map((a) => a.asset_code).join(", ")}
            </span>
            <label className="flex items-center gap-1.5">
              <span className="sr-only">{t("rams.study.periodStart")}</span>
              <StudyDateField
                key={`s-${study.row_version}`}
                saved={isoDay(study.period_start)}
                disabled={!editable || saving}
                label={t("rams.study.periodStart")}
                invalid={dateError != null}
                describedBy={dateError ? "rams-period-error" : undefined}
                onCommit={(v) => {
                  // The period must start before it ends: refused here, not saved.
                  if (v > isoDay(study.period_end)) {
                    setDateError(t("rams.study.periodOrder"));
                    return false;
                  }
                  setDateError(null);
                  void updateScope({ period_start: dayToIso(v, false) });
                  return true;
                }}
              />
              <span aria-hidden>–</span>
              <StudyDateField
                key={`e-${study.row_version}`}
                saved={isoDay(study.period_end)}
                disabled={!editable || saving}
                label={t("rams.study.periodEnd")}
                invalid={dateError != null}
                describedBy={dateError ? "rams-period-error" : undefined}
                onCommit={(v) => {
                  if (v < isoDay(study.period_start)) {
                    setDateError(t("rams.study.periodOrder"));
                    return false;
                  }
                  setDateError(null);
                  void updateScope({ period_end: dayToIso(v, true) });
                  return true;
                }}
              />
            </label>
            {dateError ? (
              <p id="rams-period-error" role="alert" className="text-xs text-tone-danger-fg">
                {dateError}
              </p>
            ) : null}
            <label className="flex items-center gap-1.5">
              <span className="sr-only">{t("rams.study.failureMode")}</span>
              <select
                className={RAMS_SELECT_CLASS}
                value={study.failure_mode_id ?? ""}
                disabled={!editable || saving}
                aria-label={t("rams.study.failureMode")}
                onChange={(e) =>
                  void updateScope(
                    e.target.value
                      ? { failure_mode_id: Number(e.target.value) }
                      : { clear_failure_mode: true },
                  )
                }
              >
                <option value="">{t("rams.study.allModes")}</option>
                {modes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {`${m.code} · ${m.label}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="sr-only">{t("rams.study.timeBasis")}</span>
              <select
                className={RAMS_SELECT_CLASS}
                value={study.time_basis}
                disabled={!editable || saving}
                aria-label={t("rams.study.timeBasis")}
                onChange={(e) =>
                  void updateScope({ time_basis: e.target.value as "auto" | "calendar" })
                }
              >
                <option value="auto">{t("rams.study.basisAuto")}</option>
                <option value="calendar">{t("rams.study.basisCalendar")}</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="sr-only">{t("rams.study.competingModes")}</span>
              <select
                className={RAMS_SELECT_CLASS}
                value={study.competing_modes}
                disabled={!editable || saving || study.failure_mode_id == null}
                title={
                  study.failure_mode_id == null ? t("rams.study.competingNeedsMode") : undefined
                }
                aria-label={t("rams.study.competingModes")}
                onChange={(e) =>
                  void updateScope({ competing_modes: e.target.value as "ignore" | "suspend" })
                }
              >
                <option value="ignore">{t("rams.study.competingIgnore")}</option>
                <option value="suspend">{t("rams.study.competingSuspend")}</option>
              </select>
            </label>
            <StatusChip
              tone={dataset?.effective_time_basis === "operating" ? "success" : "warning"}
              label={
                dataset?.effective_time_basis === "operating"
                  ? t("rams.study.basisUsedOperating")
                  : t("rams.study.basisUsedCalendar")
              }
            />
            {toCheck > 0 ? (
              <StatusChip tone="warning" dot label={t("rams.study.toCheck", { count: toCheck })} />
            ) : null}
            {!canAnalyze ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
          </div>
        ) : null
      }
    >
      {error != null && dataset == null ? (
        <div className="p-4">
          <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
        </div>
      ) : dataset == null ? (
        <LoadingState />
      ) : (
        <>
          <RamsStepper
            label={t("rams.study.stepsLabel")}
            idPrefix="rams-stage"
            steps={STAGES.map((st) => ({ key: st, label: t(`rams.study.stage.${st}`) }))}
            current={stageOf(step)}
            onSelect={(st) =>
              goStep(st === "data" ? "data" : st === "decisions" ? "decisions" : lastAnalysis)
            }
          />
          {stageOf(step) === "analysis" ? (
            <div
              role="tablist"
              aria-label={t("rams.study.modulesLabel")}
              className="flex shrink-0 flex-wrap items-center gap-1 border-b border-surface-border bg-surface-0 px-6 py-2"
            >
              <span className="me-2 text-[11px] font-medium uppercase tracking-wide text-text-muted">
                {t("rams.study.modulesLabel")}
              </span>
              {ANALYSIS_MODULES.map((m) => {
                const on = step === m.step;
                const Icon = m.icon;
                return (
                  <button
                    key={m.step}
                    type="button"
                    role="tab"
                    id={`rams-tab-${m.step}`}
                    aria-selected={on}
                    aria-controls={`rams-panel-${m.step}`}
                    onClick={() => goStep(m.step)}
                    className={cn(
                      "inline-flex min-h-[40px] items-center gap-2 rounded-md border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on
                        ? "border-primary bg-primary-bg font-semibold text-primary"
                        : "border-surface-border text-text-secondary hover:text-text-primary",
                    )}
                  >
                    <Icon className="h-4 w-4" aria-hidden />
                    {t(`rams.steps.${m.step}`)}
                  </button>
                );
              })}
            </div>
          ) : null}
          <div
            role="tabpanel"
            id={`rams-panel-${step}`}
            aria-labelledby={
              isAnalysis(step) ? `rams-tab-${step}` : `rams-stage-tab-${stageOf(step)}`
            }
            className="p-4"
          >
            <StudyPlainSummary records={dataset.records} />
            {step === "data" ? (
              <StudyDataStep
                dataset={dataset}
                editable={editable}
                onChanged={setDataset}
                onNext={() => goStep("life")}
              />
            ) : null}
            {step === "life" ? (
              <StudyLifeStep
                study={dataset.study}
                editable={editable}
                datasetVersion={
                  dataset.study.updated_at + dataset.failures_used + dataset.suspensions_used
                }
                onStudyChanged={() => void load()}
                onDecide={(p) => openDecision(p)}
                onGoData={() => goStep("data")}
              />
            ) : null}
            {step === "fmeca" ? (
              <StudyFmecaStep study={dataset.study} onGoRcm={() => goStep("rcm")} />
            ) : null}
            {step === "rcm" ? (
              <StudyRcmStep
                study={dataset.study}
                editable={editable}
                onDecide={(p) => openDecision(p)}
                onGoFmeca={() => goStep("fmeca")}
              />
            ) : null}
            {step === "system" ? (
              <StudySystemStep study={dataset.study} editable={editable} />
            ) : null}
            {step === "decisions" ? (
              <StudyDecisionsStep
                study={dataset.study}
                version={decisionsVersion}
                onRecord={() => openDecision(null)}
                onRevise={reviseDecision}
              />
            ) : null}
            <StageNav step={step} onGo={(s) => goStep(s)} lastAnalysis={lastAnalysis} />
          </div>
        </>
      )}
      {study ? (
        <DecisionDialog
          open={decisionOpen}
          onOpenChange={setDecisionOpen}
          study={study}
          prefill={prefill}
          revising={revising}
          onCreated={() => {
            setDecisionsVersion((v) => v + 1);
            void load();
            goStep("decisions");
          }}
        />
      ) : null}
      {study ? (
        <StudyNameDialog
          open={renameOpen}
          onOpenChange={setRenameOpen}
          mode="rename"
          initialName={study.title}
          onSubmit={async (name) => {
            await updateReliabilityStudy({
              id: study.id,
              expected_row_version: study.row_version,
              title: name,
            });
            await load();
          }}
        />
      ) : null}
    </ModulePageShell>
  );
}

/** "Précédent / Suivant" at the foot of a stage: the guided order data → analysis → decisions. */
function StageNav({
  step,
  onGo,
  lastAnalysis,
}: {
  step: StudyStep;
  onGo: (s: StudyStep) => void;
  lastAnalysis: StudyStep;
}) {
  const { t } = useTranslation("reliability");
  const stage = stageOf(step);
  const prev: StudyStep | null =
    stage === "data" ? null : stage === "analysis" ? "data" : lastAnalysis;
  const next: StudyStep | null =
    stage === "data" ? lastAnalysis : stage === "analysis" ? "decisions" : null;
  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-surface-border pt-4">
      {prev ? (
        <Button variant="outline" className="h-11" onClick={() => onGo(prev)}>
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t(`rams.study.stage.${stageOf(prev)}`)}
        </Button>
      ) : (
        <span />
      )}
      {next ? (
        <Button variant="outline" className="h-11" onClick={() => onGo(next)}>
          {t(`rams.study.stage.${stageOf(next)}`)}
          <ArrowRight className="h-4 w-4" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

/** "En bref" (UX L2-37): the plain reading of the study before the expert steps. */
function StudyPlainSummary({ records }: { records: readonly SummaryRecord[] }) {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const s = summarizeStudy(records);
  if (s.failures === 0) return null;
  return (
    <p className="mb-4 rounded-md border border-surface-border bg-surface-1 px-3 py-2 text-sm">
      <span className="font-semibold">{t("rams.summary.title")} </span>
      {t("rams.summary.failures", {
        count: s.failures,
        hours: formatNumber(Math.round(s.downtimeHours)),
      })}
      {s.topAsset
        ? ` ${t("rams.summary.topAsset", { code: s.topAsset.code, count: s.topAsset.count })}`
        : ""}
      {s.topMode
        ? ` ${t("rams.summary.topMode", { mode: s.topMode.label, count: s.topMode.count })}`
        : ""}
    </p>
  );
}
