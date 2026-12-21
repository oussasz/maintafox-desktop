/**
 * Reliability study record: header with "Retour" to the studies, the version and state, the
 * report and the more menu, then the study workspace — the models (RBD diagram, fault tree,
 * advanced tools) and the documents (life data, FMECA, RCM, the study's data, Ishikawa and
 * decisions, each under the study's scope). The address keeps the tab: `?step=` names a document
 * or `system`, and `&model=` the model.
 */
import {
  ArrowLeft,
  BadgeCheck,
  CalendarDays,
  ClipboardCheck,
  Cog,
  Database,
  Ellipsis,
  FilePlus2,
  History,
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
import { StudyDecisionsStep } from "@/components/reliability/study/StudyDecisionsStep";
import { StudyExportMenu } from "@/components/reliability/study/StudyExportMenu";
import { StudyNameDialog } from "@/components/reliability/study/StudyNameDialog";
import {
  StudyRevisionStepDialog,
  StudyRevisionsDialog,
} from "@/components/reliability/study/StudyRevisionDialogs";
import {
  RamsReadOnlyNote,
  dayToIso,
  isoDay,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { type SummaryRecord, summarizeStudy } from "@/components/reliability/study/study-summary";
import { useFailureModes } from "@/components/reliability/use-failure-modes";
import { DataWorkspace } from "@/components/reliability/workspace/DataWorkspace";
import { FmecaWorkspace } from "@/components/reliability/workspace/FmecaWorkspace";
import { IshikawaWorkspace } from "@/components/reliability/workspace/IshikawaWorkspace";
import { LifeWorkspace } from "@/components/reliability/workspace/LifeWorkspace";
import { RcmWorkspace } from "@/components/reliability/workspace/RcmWorkspace";
import {
  type DocKey,
  type ModelKey,
  StudyWorkspace,
  type WsTab,
} from "@/components/reliability/workspace/StudyWorkspace";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { mfInput, mfLayout } from "@/design-system/tokens";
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
      className={cn(mfInput.nativeSelect, "w-full min-w-0")}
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

/** Model tabs of the workspace, by the `model` address parameter. */
const MODEL_KEYS: readonly ModelKey[] = ["rbd", "fta", "markov", "petri", "advanced", "sil"];

export function RamsStudyPage() {
  const { t } = useTranslation("reliability");
  const navigate = useNavigate();
  const { studyId: raw } = useParams();
  const studyId = Number(raw);
  const [params, setParams] = useSearchParams();
  const stepParam = params.get("step");
  const modelParam = params.get("model");
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const canManage = can(P.RAM_MANAGE);
  const [dataset, setDataset] = useState<StudyDataset | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [decisionOpen, setDecisionOpen] = useState(false);
  const [prefill, setPrefill] = useState<DecisionPrefill | null>(null);
  /** A proposed decision its proposer edits in the decision dialog. */
  const [revising, setRevising] = useState<StudyDecision | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  /** Validating the draft revision or opening the next one (RAMS G1). */
  const [revisionStep, setRevisionStep] = useState<"validate" | "open" | null>(null);
  /** Kept while the dialog closes, so its content does not flip during the animation. */
  const [revisionMode, setRevisionMode] = useState<"validate" | "open">("validate");
  const [revisionsOpen, setRevisionsOpen] = useState(false);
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

  const study = dataset?.study;
  // The tab of the address, else the one of the study's method, else the diagram.
  const step: StudyStep = (STUDY_STEPS as readonly string[]).includes(stepParam ?? "")
    ? (stepParam as StudyStep)
    : (methodStep(study?.method) ?? "system");
  const active: WsTab =
    step === "system"
      ? {
          kind: "model",
          key: (MODEL_KEYS as readonly string[]).includes(modelParam ?? "")
            ? (modelParam as ModelKey)
            : "rbd",
        }
      : { kind: "doc", key: step };
  /** The analysis the data tab hands over to: the study's method, else the life analysis. */
  const analysisStep: StudyStep = methodStep(study?.method) ?? "life";

  const setActive = (next: WsTab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next.kind === "doc") {
          out.set("step", next.key);
          out.delete("model");
        } else {
          out.set("step", "system");
          out.set("model", next.key);
        }
        return out;
      },
      { replace: true },
    );
  const goStep = (s: StudyStep) =>
    setActive(s === "system" ? { kind: "model", key: "rbd" } : { kind: "doc", key: s });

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
  const validated = study?.revision_state === "validated";
  // A validated revision is frozen until the next one is opened (the backend refuses changes).
  const editable = canAnalyze && !archived && (study?.editable ?? true);

  /** The study's scope card: above a document, or in the "Étude" tab of a canvas document. */
  const scopeCard = (stacked: boolean) =>
    dataset == null ? null : (
      <StudyScopeCard
        dataset={dataset}
        editable={editable && !saving}
        periodEditable={editable}
        busy={saving}
        dateError={dateError}
        setDateError={setDateError}
        canAnalyze={canAnalyze}
        onScope={(patch) => void updateScope(patch)}
        stacked={stacked}
      />
    );

  /** A document of the study; life data, FMECA, RCM, the data and Ishikawa have their own panel, the others stack. */
  const renderDocument = (doc: DocKey) =>
    dataset == null ? null : doc === "life" ? (
      <LifeWorkspace
        study={dataset.study}
        editable={editable}
        datasetVersion={dataset.study.updated_at + dataset.failures_used + dataset.suspensions_used}
        onStudyChanged={() => void load()}
        onDecide={(p) => openDecision(p)}
        onGoData={() => goStep("data")}
        scope={scopeCard(true)}
      />
    ) : doc === "fmeca" ? (
      <FmecaWorkspace
        study={dataset.study}
        editable={editable}
        onGoRcm={() => goStep("rcm")}
        scope={scopeCard(true)}
      />
    ) : doc === "rcm" ? (
      <RcmWorkspace
        study={dataset.study}
        editable={editable}
        onDecide={(p) => openDecision(p)}
        onGoFmeca={() => goStep("fmeca")}
        scope={scopeCard(true)}
      />
    ) : doc === "data" ? (
      <DataWorkspace
        dataset={dataset}
        editable={editable}
        onChanged={setDataset}
        nextLabel={t("rams.study.goTo", {
          tab:
            analysisStep === "system"
              ? t("rams.workspace.model.rbd")
              : t(`rams.workspace.doc.${analysisStep}`),
        })}
        onNext={() => goStep(analysisStep)}
        scope={scopeCard(true)}
      />
    ) : doc === "ishikawa" ? (
      <IshikawaWorkspace study={dataset.study} scope={scopeCard(true)} />
    ) : (
      <>
        {scopeCard(false)}
        {doc === "decisions" ? (
          <StudyDecisionsStep
            study={dataset.study}
            version={decisionsVersion}
            onRecord={() => openDecision(null)}
            onRevise={reviseDecision}
          />
        ) : null}
      </>
    );

  return (
    <ModulePageShell
      headerLeft={
        // Calm study header: back, title, version and state, then Rapport and the more menu; one
        // quiet line of metadata under it.
        <div className="grid min-w-0 gap-f8">
          <div className="flex min-w-0 items-center gap-f13">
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
            {study?.revision_no != null ? (
              <StatusChip
                tone="neutral"
                label={t("rams.workspace.header.version", { no: study.revision_no })}
              />
            ) : null}
            {study?.revision_state ? (
              <StatusChip
                tone={study.revision_state === "validated" ? "success" : "warning"}
                label={t(
                  study.revision_state === "validated"
                    ? "rams.workspace.header.validated"
                    : "rams.workspace.header.draft",
                )}
              />
            ) : null}
            <span className="flex-1" />
            {study ? (
              <div className={mfLayout.moduleHeaderActions}>
                <StudyExportMenu
                  study={study}
                  scope="study"
                  label={t("rams.workspace.header.report")}
                />
                {!archived ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        className={cn(mfLayout.toolbarIconButton, "rounded-full")}
                        aria-label={t("rams.workspace.header.more")}
                        title={t("rams.workspace.header.more")}
                      >
                        <Ellipsis aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        disabled={!canAnalyze}
                        title={reasonFor(P.RAM_ANALYZE)}
                        onSelect={() => openDecision(null)}
                      >
                        <ClipboardCheck className="mr-2 h-4 w-4" aria-hidden />
                        {t("rams.study.recordDecision")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!canAnalyze}
                        title={reasonFor(P.RAM_ANALYZE)}
                        onSelect={() => setRenameOpen(true)}
                      >
                        <Pencil className="mr-2 h-4 w-4" aria-hidden />
                        {t("rams.studies.rename")}
                      </DropdownMenuItem>
                      {study.revision_state != null ? (
                        <DropdownMenuItem
                          disabled={!canManage}
                          title={reasonFor(P.RAM_MANAGE)}
                          onSelect={() => {
                            const mode = validated ? "open" : "validate";
                            setRevisionMode(mode);
                            setRevisionStep(mode);
                          }}
                        >
                          {validated ? (
                            <FilePlus2 className="mr-2 h-4 w-4" aria-hidden />
                          ) : (
                            <BadgeCheck className="mr-2 h-4 w-4" aria-hidden />
                          )}
                          {validated
                            ? t("rams.revisions.openMenu", { no: (study.revision_no ?? 0) + 1 })
                            : t("rams.revisions.validateMenu", { no: study.revision_no ?? 1 })}
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem onSelect={() => setRevisionsOpen(true)}>
                        <History className="mr-2 h-4 w-4" aria-hidden />
                        {t("rams.revisions.menu")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            ) : null}
          </div>
          {study && dataset ? <StudyMetaLine dataset={dataset} /> : null}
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
        <StudyWorkspace
          study={dataset.study}
          editable={editable}
          active={active}
          onActive={setActive}
          renderDocument={renderDocument}
          badges={{
            ...(toCheck > 0 ? { data: toCheck } : {}),
            ...(dataset.study.decision_count > 0
              ? { decisions: dataset.study.decision_count }
              : {}),
          }}
        />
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
      {study ? (
        <>
          <StudyRevisionStepDialog
            open={revisionStep != null}
            onOpenChange={(o) => !o && setRevisionStep(null)}
            study={study}
            mode={revisionMode}
            onDone={() => void load()}
          />
          <StudyRevisionsDialog
            open={revisionsOpen}
            onOpenChange={setRevisionsOpen}
            study={study}
          />
        </>
      ) : null}
    </ModulePageShell>
  );
}

type ScopePatch = Omit<UpdateStudyInput, "id" | "expected_row_version">;

/**
 * The metadata line of the study header (read only): equipment · period · failures and
 * suspensions used · author · status · "?" (data source, exclusions, created and modified dates).
 * The period is edited in "Périmètre et données".
 */
function StudyMetaLine({ dataset }: { dataset: StudyDataset }) {
  const { t } = useTranslation("reliability");
  const { formatDate, formatDateTime } = useFormatters();
  const study = dataset.study;
  const archived = study.status === "archived";
  const period = `${formatDate(study.period_start)} → ${formatDate(study.period_end)}`;
  const item = "inline-flex min-w-0 items-center gap-f5";
  const icon = "size-f13 shrink-0 text-text-muted";
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-f13 gap-y-f5 text-sm text-text-secondary">
      <span className={item}>
        <Cog className={icon} aria-hidden />
        <span className="sr-only">{t("rams.study.scope")} : </span>
        <span className="truncate">{study.assets.map((a) => a.asset_code).join(", ")}</span>
      </span>
      <span className={item}>
        <CalendarDays className={icon} aria-hidden />
        <span className="sr-only">{t("rams.study.periodLabel")} : </span>
        {period}
      </span>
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
        kind="plain"
        muted={archived}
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
  periodEditable,
  busy,
  dateError,
  setDateError,
  canAnalyze,
  onScope,
  stacked = false,
}: {
  dataset: StudyDataset;
  editable: boolean;
  /** The study can be edited: the period fields are enabled (they wait while a change saves). */
  periodEditable: boolean;
  busy: boolean;
  dateError: string | null;
  setDateError: (e: string | null) => void;
  canAnalyze: boolean;
  onScope: (patch: ScopePatch) => void;
  /** Label above its control (the narrow panel of a canvas document) instead of beside it. */
  stacked?: boolean;
}) {
  const { t } = useTranslation("reliability");
  const modes = useFailureModes();
  const study = dataset.study;
  const row = stacked
    ? "grid gap-f3 py-f3"
    : "grid min-h-f34 grid-cols-[minmax(0,13rem)_minmax(0,1fr)] items-center gap-f13";
  const label = "text-sm text-text-muted";
  /** Every control of the card has the same width (377, Fibonacci scale); chips follow it. */
  const control = cn(mfInput.nativeSelect, stacked ? "w-full" : "w-[377px] max-w-full");
  return (
    <section
      className="mb-f13 grid gap-f3 rounded-card border border-surface-border bg-surface-1 px-f13 py-f8"
      aria-labelledby="rams-scope-title"
    >
      <h2 id="rams-scope-title" className="text-sm font-semibold text-text-primary">
        {t("rams.study.scopeTitle")}
      </h2>
      <div className={row}>
        <span id="rams-period-label" className={label}>
          {t("rams.study.periodLabel")}
        </span>
        <span className="grid gap-f5">
          <span
            role="group"
            aria-labelledby="rams-period-label"
            className="grid w-[377px] max-w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-f8"
          >
            <StudyDateField
              key={`s-${study.row_version}`}
              saved={isoDay(study.period_start)}
              disabled={!periodEditable || busy}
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
                onScope({ period_start: dayToIso(v, false) });
                return true;
              }}
            />
            <span aria-hidden className="text-text-muted">
              →
            </span>
            <StudyDateField
              key={`e-${study.row_version}`}
              saved={isoDay(study.period_end)}
              disabled={!periodEditable || busy}
              label={t("rams.study.periodEnd")}
              invalid={dateError != null}
              describedBy={dateError ? "rams-period-error" : undefined}
              onCommit={(v) => {
                if (v < isoDay(study.period_start)) {
                  setDateError(t("rams.study.periodOrder"));
                  return false;
                }
                setDateError(null);
                onScope({ period_end: dayToIso(v, true) });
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
      </div>
      <label className={row}>
        <span className={label}>{t("rams.study.failureMode")}</span>
        <select
          className={control}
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
            className={control}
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
          className={control}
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
