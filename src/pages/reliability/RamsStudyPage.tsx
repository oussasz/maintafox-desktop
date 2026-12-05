/**
 * Reliability study record: header with "Retour" to the studies, a toolbar (report, rename,
 * record a decision), the scope (equipment, period, failure mode, time base) and one tab per part
 * of the study — failure data, Weibull, FMECA, RCM, Ishikawa, system model, decisions. Each method
 * tab is its own workspace: its model or chart and its results.
 */
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  ChevronRight,
  ClipboardCheck,
  Cog,
  Database,
  Pencil,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { RAMS_METHODS, RAMS_PATH, isRamsMethod } from "@/components/reliability/rams-nav";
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
import { HelpHint } from "@/components/ui/help-hint";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { mfTone } from "@/design-system/tone";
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

export const STUDY_STEPS = [
  "data",
  "life",
  "fmeca",
  "rcm",
  "ishikawa",
  "system",
  "decisions",
] as const;
export type StudyStep = (typeof STUDY_STEPS)[number];

/**
 * The tabs in three steps: ① the data, ② the analysis (Weibull, then FMECA and the RCM that
 * starts from it, then Ishikawa and the system model), ③ the decisions. Same tabs, same order.
 */
const STEP_GROUPS: readonly { n: 1 | 2 | 3; steps: readonly StudyStep[] }[] = [
  { n: 1, steps: ["data"] },
  { n: 2, steps: ["life", "fmeca", "rcm", "ishikawa", "system"] },
  { n: 3, steps: ["decisions"] },
];

function StepNumber({ n, on }: { n: number; on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-f21 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
        on ? "bg-primary text-white" : "bg-surface-3 text-text-secondary",
      )}
    >
      {n}
    </span>
  );
}

/** Tab of the method a study was created for (null: no method recorded). */
export function methodStep(method: string | null | undefined): StudyStep | null {
  return isRamsMethod(method) ? (RAMS_METHODS.find((m) => m.key === method)?.step ?? null) : null;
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
  const navigate = useNavigate();
  const { studyId: raw } = useParams();
  const studyId = Number(raw);
  const [params, setParams] = useSearchParams();
  const stepParam = params.get("step");
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const [dataset, setDataset] = useState<StudyDataset | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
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
  // The tab of the address, else the one of the study's method, else its data.
  const step: StudyStep = (STUDY_STEPS as readonly string[]).includes(stepParam ?? "")
    ? (stepParam as StudyStep)
    : (methodStep(study?.method) ?? "data");
  /** The analysis the data tab hands over to: the study's method, else the life analysis. */
  const analysisStep: StudyStep = methodStep(study?.method) ?? "life";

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
        // Calm study header (owner-approved v3): back, title, rename on hover or focus, then
        // exactly two capsules (Exporter, record a decision); one quiet line of metadata.
        <div className="grid min-w-0 gap-f8">
          <div className="group flex min-w-0 items-center gap-f13">
            <Button
              variant="outline"
              className={cn(mfLayout.toolbarIconButton, "shrink-0 rounded-full")}
              onClick={() => navigate(RAMS_PATH.studies)}
              aria-label={t("rams.nav.backTo", { screen: t("rams.nav.studies") })}
              title={t("rams.nav.backTo", { screen: t("rams.nav.studies") })}
            >
              <ArrowLeft aria-hidden />
            </Button>
            <h1 className={cn(mfLayout.moduleTitle, "min-w-0 truncate")}>
              {study ? study.title : t("rams.title")}
            </h1>
            {study && !archived ? (
              <Button
                variant="ghost"
                className={cn(
                  mfLayout.toolbarIconButton,
                  "shrink-0 rounded-full opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100",
                )}
                disabled={!canAnalyze}
                title={reasonFor(P.RAM_ANALYZE) ?? t("rams.studies.rename")}
                aria-label={t("rams.studies.renameNamed", { title: study.title })}
                onClick={() => setRenameOpen(true)}
              >
                <Pencil aria-hidden />
              </Button>
            ) : null}
            <span className="flex-1" />
            {study ? (
              <div className={mfLayout.moduleHeaderActions}>
                <StudyExportMenu study={study} scope="study" />
                {!archived ? (
                  <Button
                    className={mfLayout.primaryAction}
                    disabled={!canAnalyze}
                    title={reasonFor(P.RAM_ANALYZE)}
                    onClick={() => openDecision(null)}
                  >
                    <ClipboardCheck aria-hidden />
                    {t("rams.study.recordDecision")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          {study && dataset ? (
            <StudyMetaLine
              dataset={dataset}
              editable={editable}
              busy={saving}
              dateError={dateError}
              onPeriod={(patch) => {
                if (patch == null) return;
                void updateScope(patch);
              }}
              setDateError={setDateError}
            />
          ) : null}
        </div>
      }
      bodyClassName={null}
    >
      {error != null && dataset == null ? (
        <div className="p-4">
          <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
        </div>
      ) : dataset == null ? (
        <LoadingState />
      ) : (
        <>
          <div
            role="tablist"
            aria-label={t("rams.study.stepsLabel")}
            className="flex shrink-0 items-center gap-f3 overflow-x-auto whitespace-nowrap border-b border-surface-border bg-surface-1 px-4 py-f8 min-[1400px]:gap-f8"
          >
            {STEP_GROUPS.map((g, gi) => {
              const groupOn = g.steps.includes(step);
              const tabs = g.steps.map((s) => {
                const i = STUDY_STEPS.indexOf(s);
                const on = step === s;
                const isMethod = methodStep(study?.method) === s;
                return (
                  <button
                    key={s}
                    type="button"
                    role="tab"
                    id={`rams-tab-${s}`}
                    aria-selected={on}
                    aria-controls={`rams-panel-${s}`}
                    tabIndex={on ? 0 : -1}
                    onClick={() => goStep(s)}
                    onKeyDown={(e) => {
                      // Tabs pattern: arrows move between tabs, Home / End to the first / last.
                      const last = STUDY_STEPS.length - 1;
                      const to =
                        e.key === "ArrowRight"
                          ? Math.min(i + 1, last)
                          : e.key === "ArrowLeft"
                            ? Math.max(i - 1, 0)
                            : e.key === "Home"
                              ? 0
                              : e.key === "End"
                                ? last
                                : null;
                      if (to == null) return;
                      e.preventDefault();
                      const next = STUDY_STEPS[to];
                      if (next) {
                        goStep(next);
                        document.getElementById(`rams-tab-${next}`)?.focus();
                      }
                    }}
                    className={cn(
                      "inline-flex h-f34 items-center gap-f3 rounded-control px-f5 text-sm min-[1400px]:gap-f8 min-[1400px]:px-f8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on
                        ? "bg-primary-bg font-semibold text-primary"
                        : "text-text-secondary hover:bg-surface-2 hover:text-text-primary",
                    )}
                  >
                    {g.steps.length === 1 ? <StepNumber n={g.n} on={on} /> : null}
                    {t(`rams.steps.${s}`)}
                    {isMethod ? (
                      <span
                        className="size-f5 shrink-0 rounded-full bg-accent"
                        title={t("rams.study.methodMarker")}
                      >
                        <span className="sr-only">{t("rams.study.methodMarker")}</span>
                      </span>
                    ) : null}
                    {s === "data" && toCheck > 0 ? (
                      // The one place the points to check are counted; the data tab lists them.
                      <span
                        className={cn(
                          "inline-flex h-f21 min-w-f21 items-center justify-center rounded-chip border px-f5 text-xs font-medium tabular-nums",
                          mfTone.warning.chip,
                        )}
                        title={t("rams.study.toCheck", { count: toCheck })}
                      >
                        <span aria-hidden>{toCheck}</span>
                        <span className="sr-only">
                          {t("rams.study.toCheck", { count: toCheck })}
                        </span>
                      </span>
                    ) : null}
                    {s === "decisions" && dataset.study.decision_count > 0 ? (
                      <span className="inline-flex h-f21 min-w-f21 items-center justify-center rounded-chip bg-surface-3 px-f5 text-xs font-medium tabular-nums text-text-secondary">
                        {dataset.study.decision_count}
                      </span>
                    ) : null}
                  </button>
                );
              });
              return (
                <span key={g.n} className="contents">
                  {gi > 0 ? (
                    <ChevronRight className="size-f13 shrink-0 text-text-muted" aria-hidden />
                  ) : null}
                  {g.steps.length === 1 ? (
                    tabs
                  ) : (
                    // The analysis step: its number, then one tab per method.
                    <span
                      className={cn(
                        "inline-flex items-center gap-f3 rounded-control py-f3 pe-f3 ps-f3 min-[1400px]:ps-f8",
                        groupOn ? "bg-surface-2" : "border border-surface-border",
                      )}
                    >
                      <StepNumber n={g.n} on={groupOn} />
                      {tabs}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
          <div
            role="tabpanel"
            id={`rams-panel-${step}`}
            aria-labelledby={`rams-tab-${step}`}
            className="p-4"
          >
            <StudyScopeCard
              dataset={dataset}
              editable={editable && !saving}
              canAnalyze={canAnalyze}
              onScope={(patch) => void updateScope(patch)}
            />
            {step === "data" ? (
              <StudyDataStep
                dataset={dataset}
                editable={editable}
                onChanged={setDataset}
                nextLabel={t("rams.study.goTo", { tab: t(`rams.steps.${analysisStep}`) })}
                onNext={() => goStep(analysisStep)}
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
              <StudyFmecaStep
                study={dataset.study}
                part="worksheet"
                onGoRcm={() => goStep("rcm")}
              />
            ) : null}
            {step === "ishikawa" ? (
              <StudyFmecaStep
                study={dataset.study}
                part="rootCause"
                onGoRcm={() => goStep("rcm")}
              />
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
            <TabNav step={step} onGo={goStep} />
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

/** "Précédent / Suivant" at the foot of a tab, in the order of the tabs. */
function TabNav({ step, onGo }: { step: StudyStep; onGo: (s: StudyStep) => void }) {
  const { t } = useTranslation("reliability");
  const i = STUDY_STEPS.indexOf(step);
  const prev = i > 0 ? STUDY_STEPS[i - 1] : undefined;
  const next = i < STUDY_STEPS.length - 1 ? STUDY_STEPS[i + 1] : undefined;
  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-surface-border pt-4">
      {prev ? (
        <Button variant="outline" onClick={() => onGo(prev)}>
          <ArrowLeft aria-hidden />
          {t(`rams.steps.${prev}`)}
        </Button>
      ) : (
        <span />
      )}
      {next ? (
        <Button variant="outline" onClick={() => onGo(next)}>
          {t(`rams.steps.${next}`)}
          <ArrowRight aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

type ScopePatch = Omit<UpdateStudyInput, "id" | "expected_row_version">;

/**
 * The metadata line of the study header: equipment · period (opens the dates when the study
 * can be edited) · failures and suspensions used · author · status · "?" (data source,
 * exclusions, created and modified dates).
 */
function StudyMetaLine({
  dataset,
  editable,
  busy,
  dateError,
  setDateError,
  onPeriod,
}: {
  dataset: StudyDataset;
  editable: boolean;
  /** A change is being saved: the date fields wait, the popover stays open. */
  busy: boolean;
  dateError: string | null;
  setDateError: (e: string | null) => void;
  onPeriod: (patch: ScopePatch | null) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDate, formatDateTime } = useFormatters();
  const study = dataset.study;
  const archived = study.status === "archived";
  const period = `${formatDate(study.period_start)} → ${formatDate(study.period_end)}`;
  const item = "inline-flex min-w-0 items-center gap-f5";
  const icon = "size-f13 shrink-0 text-text-muted";
  const dates = (
    <span className="grid gap-f8">
      <span className="flex flex-wrap items-center gap-f8">
        <StudyDateField
          key={`s-${study.row_version}`}
          saved={isoDay(study.period_start)}
          disabled={!editable || busy}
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
            onPeriod({ period_start: dayToIso(v, false) });
            return true;
          }}
        />
        <span aria-hidden>→</span>
        <StudyDateField
          key={`e-${study.row_version}`}
          saved={isoDay(study.period_end)}
          disabled={!editable || busy}
          label={t("rams.study.periodEnd")}
          invalid={dateError != null}
          describedBy={dateError ? "rams-period-error" : undefined}
          onCommit={(v) => {
            if (v < isoDay(study.period_start)) {
              setDateError(t("rams.study.periodOrder"));
              return false;
            }
            setDateError(null);
            onPeriod({ period_end: dayToIso(v, true) });
            return true;
          }}
        />
      </span>
      {dateError ? (
        <span id="rams-period-error" role="alert" className="text-xs text-tone-danger-fg">
          {dateError}
        </span>
      ) : null}
    </span>
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-f13 gap-y-f5 text-sm text-text-secondary">
      <span className={item}>
        <Cog className={icon} aria-hidden />
        <span className="sr-only">{t("rams.study.scope")} : </span>
        <span className="truncate">{study.assets.map((a) => a.asset_code).join(", ")}</span>
      </span>
      {editable ? (
        <Popover>
          <PopoverTrigger
            className={cn(
              item,
              "-mx-f5 h-f21 rounded-chip px-f5 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            )}
            aria-label={t("rams.study.periodEdit", { period })}
          >
            <CalendarDays className={icon} aria-hidden />
            {period}
          </PopoverTrigger>
          <PopoverContent align="start">{dates}</PopoverContent>
        </Popover>
      ) : (
        <span className={item}>
          <CalendarDays className={icon} aria-hidden />
          {period}
        </span>
      )}
      <span className={cn(item, "tabular-nums")}>
        <Database className={icon} aria-hidden />
        {t("rams.study.sampleShort", {
          failures: dataset.failures_used,
          suspensions: dataset.suspensions_used,
        })}
      </span>
      {study.created_by_name ? (
        <span className={item}>
          <UserRound className={icon} aria-hidden />
          {study.created_by_name}
        </span>
      ) : null}
      <StatusChip
        tone={archived ? "neutral" : "success"}
        label={archived ? t("rams.study.archived") : t("rams.studiesPage.statusActive")}
      />
      <HelpHint label={t("rams.study.aboutLabel")}>
        <p>{t("rams.data.hint")}</p>
        {dataset.excluded > 0 ? (
          <p>{t("rams.study.excluded", { count: dataset.excluded })}</p>
        ) : null}
        <p>
          {study.created_by_name
            ? t("rams.study.createdBy", {
                date: formatDateTime(study.created_at),
                name: study.created_by_name,
              })
            : t("rams.study.created", { date: formatDateTime(study.created_at) })}
        </p>
        <p>{t("rams.study.updated", { date: formatDateTime(study.updated_at) })}</p>
      </HelpHint>
    </div>
  );
}

/**
 * "Périmètre et données" (owner-approved v3): the study settings that used to sit in the
 * header bar — failure mode, age basis (with the basis actually used), other modes — and the
 * sample in figures. Same values, same controls, where a study describes them.
 */
function StudyScopeCard({
  dataset,
  editable,
  canAnalyze,
  onScope,
}: {
  dataset: StudyDataset;
  editable: boolean;
  canAnalyze: boolean;
  onScope: (patch: ScopePatch) => void;
}) {
  const { t } = useTranslation("reliability");
  const modes = useFailureModes();
  const study = dataset.study;
  const row = "grid min-h-f34 grid-cols-[minmax(0,13rem)_minmax(0,1fr)] items-center gap-f13";
  const label = "text-sm text-text-muted";
  return (
    <section
      className="mb-f13 grid gap-f3 rounded-card border border-surface-border bg-surface-1 px-f13 py-f8"
      aria-labelledby="rams-scope-title"
    >
      <h2 id="rams-scope-title" className="text-sm font-semibold text-text-primary">
        {t("rams.study.scopeTitle")}
      </h2>
      <label className={row}>
        <span className={label}>{t("rams.study.failureMode")}</span>
        <select
          className={RAMS_SELECT_CLASS}
          value={study.failure_mode_id ?? ""}
          disabled={!editable}
          onChange={(e) =>
            onScope(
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
      <div className={row}>
        <label htmlFor="rams-time-basis" className={label}>
          {t("rams.study.timeBasis")}
        </label>
        <span className="flex flex-wrap items-center gap-f8">
          <select
            id="rams-time-basis"
            className={RAMS_SELECT_CLASS}
            value={study.time_basis}
            disabled={!editable}
            onChange={(e) => onScope({ time_basis: e.target.value as "auto" | "calendar" })}
          >
            <option value="auto">{t("rams.study.basisAuto")}</option>
            <option value="calendar">{t("rams.study.basisCalendar")}</option>
          </select>
          <StatusChip
            tone={dataset.effective_time_basis === "operating" ? "success" : "warning"}
            label={
              dataset.effective_time_basis === "operating"
                ? t("rams.study.basisUsedOperating")
                : t("rams.study.basisUsedCalendar")
            }
          />
        </span>
      </div>
      <label className={row}>
        <span className={label}>{t("rams.study.competingModes")}</span>
        <select
          className={RAMS_SELECT_CLASS}
          value={study.competing_modes}
          disabled={!editable || study.failure_mode_id == null}
          title={study.failure_mode_id == null ? t("rams.study.competingNeedsMode") : undefined}
          onChange={(e) => onScope({ competing_modes: e.target.value as "ignore" | "suspend" })}
        >
          <option value="ignore">{t("rams.study.competingIgnore")}</option>
          <option value="suspend">{t("rams.study.competingSuspend")}</option>
        </select>
      </label>
      <StudyPlainSummary records={dataset.records} rowClass={row} labelClass={label} />
      {!canAnalyze ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
    </section>
  );
}

/**
 * "En bref" (UX L2-37): the plain reading of the study before the expert steps, as one row of
 * figures in "Périmètre et données"; what each figure counts is behind its "?".
 */
function StudyPlainSummary({
  records,
  rowClass,
  labelClass,
}: {
  records: readonly SummaryRecord[];
  rowClass: string;
  labelClass: string;
}) {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const s = summarizeStudy(records);
  if (s.failures === 0) return null;
  const parts: string[] = [
    String(t("rams.summary.failuresShort", { count: s.failures })),
    String(t("rams.summary.downtimeShort", { hours: formatNumber(Math.round(s.downtimeHours)) })),
  ];
  if (s.topAsset) {
    parts.push(
      String(t("rams.summary.topAssetShort", { code: s.topAsset.code, count: s.topAsset.count })),
    );
  }
  if (s.topMode) {
    parts.push(
      String(t("rams.summary.topModeShort", { mode: s.topMode.label, count: s.topMode.count })),
    );
  }
  const title = String(t("rams.summary.title")).replace(/\s*:\s*$/, "");
  return (
    <div className={rowClass}>
      <span className={labelClass}>{title}</span>
      <span className="flex flex-wrap items-center gap-x-f8 gap-y-f3 text-sm tabular-nums">
        {parts.map((p, i) => (
          <span key={p} className="inline-flex items-center gap-f8">
            {i > 0 ? (
              <span aria-hidden className="text-text-muted">
                ·
              </span>
            ) : null}
            {p}
          </span>
        ))}
        <HelpHint label={title}>{t("rams.summary.help")}</HelpHint>
      </span>
    </div>
  );
}
