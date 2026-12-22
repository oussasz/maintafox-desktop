/**
 * Reliability (RAMS) — guided new study, three steps:
 *   1. the question (the method: Weibull, FMECA, RCM, system model, Ishikawa, or data first);
 *   2. the equipment and the period (one class, ranked by failures);
 *   3. the check before creating it: failures available, what the method needs (IEC 61649 for
 *      life data: one failure mode, one class, enough failures), name, failure mode.
 * The study then opens on the step of the chosen method.
 */
import { ArrowLeft, ArrowRight, Check, Database, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import type { SmartFilterDef } from "@/components/filters/smart-filter-types";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { RamsStepper } from "@/components/reliability/RamsStepper";
import {
  RAMS_METHODS,
  RAMS_PATH,
  type RamsMethod,
  RamsPageHeader,
  isRamsMethod,
} from "@/components/reliability/rams-nav";
import {
  RAMS_FILTER_LABEL,
  RAMS_PERIOD_MONTHS,
  RAMS_SELECT_CLASS,
  RAMS_TABLE_FRAME,
  RamsCallout,
  RamsCard,
  type RamsPeriodMonths,
  dataQualityHref,
  periodFromMonths,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { useFailureModes } from "@/components/reliability/use-failure-modes";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState, TruncationNotice } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { mfCard, mfLayout } from "@/design-system/tokens";
import type { Tone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { idParam } from "@/lib/list-links";
import { cn } from "@/lib/utils";
import { getAssetById } from "@/services/asset-service";
import {
  type FleetAssetRow,
  type FleetView,
  createReliabilityStudy,
  getReliabilityFleetView,
  updateReliabilityStudy,
} from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

const PAGE = 50;
type Choice = RamsMethod | "data";
type WizardStep = "method" | "equipment" | "check";
const WIZARD_STEPS: readonly WizardStep[] = ["method", "equipment", "check"];

/** Below this many failures no life law can be fitted; below the next, the result is indicative. */
export const WEIBULL_MIN_FAILURES = 3;
export const WEIBULL_INDICATIVE_BELOW = 6;
export const WEIBULL_APPROXIMATE_BELOW = 20;

/** Equipment ticked for the study, with what the ranking said about it. */
interface Picked {
  id: number;
  code: string;
  classId: number | null;
  className: string | null;
  failures: number | null;
  dataQuality: string | null;
}

function stepOf(choice: Choice | null): string {
  if (choice == null || choice === "data") return "data";
  return RAMS_METHODS.find((m) => m.key === choice)?.step ?? "data";
}

export function RamsNewStudyPage() {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const methodParam = params.get("method");
  // Equipment handed over: one (asset record, work order) or several (ticked in "Équipements pénalisants").
  const handedParam = params.get("equipment") ?? "";
  const handedIds = useMemo(
    () =>
      handedParam
        .split(",")
        .map((x) => idParam(x))
        .filter((n): n is number => n != null),
    [handedParam],
  );
  const [choice, setChoice] = useState<Choice | null>(
    isRamsMethod(methodParam) ? methodParam : null,
  );
  const [step, setStep] = useState<WizardStep>(isRamsMethod(methodParam) ? "equipment" : "method");
  // The period handed over (worst-equipment list), else a long one for a life law.
  const monthsParam = Number(params.get("months"));
  const [months, setMonths] = useState<RamsPeriodMonths>(
    (RAMS_PERIOD_MONTHS as readonly number[]).includes(monthsParam)
      ? (monthsParam as RamsPeriodMonths)
      : methodParam === "weibull"
        ? 24
        : 12,
  );
  const [classId, setClassId] = useState<number | null>(null);
  const [orgNodeId, setOrgNodeId] = useState<number | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<FleetView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [handedError, setHandedError] = useState<unknown>(null);
  const [name, setName] = useState("");
  const [modeId, setModeId] = useState<number | null>(null);
  const [mixedAck, setMixedAck] = useState(false);
  const [creating, setCreating] = useState(false);
  const modes = useFailureModes();
  const period = useMemo(() => periodFromMonths(months), [months]);

  // Equipment handed over are ticked, and the list shows the class of the first one.
  useEffect(() => {
    if (handedIds.length === 0) return;
    let cancelled = false;
    Promise.all(handedIds.map((id) => getAssetById(id)))
      .then((assets) => {
        if (cancelled) return;
        const first = assets[0];
        if (first?.class_id != null) setClassId(first.class_id);
        setPicked((prev) => [
          ...prev,
          ...assets
            .filter((a) => !prev.some((p) => p.id === a.id))
            .map((a) => ({
              id: a.id,
              code: a.asset_code,
              classId: a.class_id,
              className: a.class_name,
              failures: null,
              dataQuality: null,
            })),
        ]);
      })
      .catch((e: unknown) => {
        if (!cancelled) setHandedError(e);
      });
    return () => {
      cancelled = true;
    };
  }, [handedIds]);

  const filter = useMemo(
    () => ({
      period_start: period.start,
      period_end: period.end,
      org_node_id: orgNodeId,
      equipment_class_id: classId,
      sort_by: "failures" as const,
      sort_desc: true,
    }),
    [period, orgNodeId, classId],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setView(await getReliabilityFleetView({ ...filter, limit: PAGE, offset: 0 }));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!view) return;
    setLoadingMore(true);
    try {
      const next = await getReliabilityFleetView({
        ...filter,
        limit: PAGE,
        offset: view.rows.length,
      });
      setView((v) =>
        v ? { ...v, rows: [...v.rows, ...next.rows], total_rows: next.total_rows } : next,
      );
    } catch {
      // The global IPC toast reports the failure; the rows already shown stay.
    } finally {
      setLoadingMore(false);
    }
  };

  // The failure counts of the ticked equipment follow the period on screen.
  useEffect(() => {
    if (!view) return;
    setPicked((prev) =>
      prev.map((p) => {
        const r = view.rows.find((x) => x.equipment_id === p.id);
        return r ? { ...p, failures: r.failures, dataQuality: r.data_quality } : p;
      }),
    );
  }, [view]);

  const rows = view?.rows ?? [];
  const needle = query.trim().toLocaleLowerCase();
  const shownRows =
    needle === ""
      ? rows
      : rows.filter((r) =>
          [r.asset_code, r.asset_name].some((v) => v.toLocaleLowerCase().includes(needle)),
        );
  const isPicked = (id: number) => picked.some((p) => p.id === id);
  const toggle = (r: FleetAssetRow) =>
    setPicked((prev) =>
      prev.some((p) => p.id === r.equipment_id)
        ? prev.filter((p) => p.id !== r.equipment_id)
        : [
            ...prev,
            {
              id: r.equipment_id,
              code: r.asset_code,
              classId: r.class_id,
              className: r.class_name,
              failures: r.failures,
              dataQuality: r.data_quality,
            },
          ],
    );

  const classNames = [...new Set(picked.map((p) => p.className ?? t("rams.studyName.noClass")))];
  const mixed = new Set(picked.map((p) => p.classId ?? -1)).size > 1;
  const failures = picked.reduce((s, p) => s + (p.failures ?? 0), 0);
  const unknownCounts = picked.some((p) => p.failures == null);
  const toCheck = picked.filter((p) => p.dataQuality != null && p.dataQuality !== "complete");
  const canCreate = canAnalyze && picked.length > 0 && (!mixed || mixedAck) && !creating;

  const create = async () => {
    if (!canCreate) return;
    setCreating(true);
    try {
      const study = await createReliabilityStudy({
        title: name.trim() || null,
        equipment_ids: picked.map((p) => p.id),
        period_start: period.start,
        period_end: period.end,
        accept_mixed_classes: mixed && mixedAck,
        method: choice != null && choice !== "data" ? choice : null,
      });
      if (modeId != null) {
        try {
          await updateReliabilityStudy({
            id: study.id,
            expected_row_version: study.row_version,
            failure_mode_id: modeId,
          });
        } catch {
          // Reported by the global IPC toast; the study opens without the mode, which can be set
          // in its scope bar.
        }
      }
      // The study opens on the tab of its method ("not sure yet": on its data).
      navigate(RAMS_PATH.study(study.id, stepOf(choice)));
    } catch {
      // The global IPC toast reports the refusal; the flow stays on the check.
    } finally {
      setCreating(false);
    }
  };

  const stepIndex = WIZARD_STEPS.indexOf(step);
  const filters: SmartFilterDef[] = [
    {
      id: "class",
      kind: "select",
      label: t("rams.fleet.class"),
      options: (view?.equipment_classes ?? []).map((c) => ({
        value: String(c.id),
        label: c.label,
      })),
      value: classId == null ? null : String(classId),
      onChange: (v) => setClassId(v ? Number(v) : null),
    },
    {
      id: "site",
      kind: "select",
      label: t("rams.fleet.site"),
      options: (view?.org_nodes ?? []).map((n) => ({
        value: String(n.id),
        label: `${"  ".repeat(Math.max(0, n.depth))}${n.label}`,
      })),
      value: orgNodeId == null ? null : String(orgNodeId),
      onChange: (v) => setOrgNodeId(v ? Number(v) : null),
    },
  ];

  return (
    <ModulePageShell
      headerLeft={
        <RamsPageHeader
          title={t("rams.wizard.title")}
          backTo={RAMS_PATH.studies}
          backLabel={t("rams.nav.studies")}
        />
      }
      bodyClassName={null}
    >
      <RamsStepper
        label={t("rams.wizard.stepsLabel")}
        steps={WIZARD_STEPS.map((s) => ({ key: s, label: t(`rams.wizard.step.${s}`) }))}
        current={step}
      />
      <div className="grid gap-4 p-4">
        {!canAnalyze ? (
          <RamsCallout tone="warning" title={t("rams.wizard.noRightTitle")}>
            {reasonFor(P.RAM_ANALYZE)}
          </RamsCallout>
        ) : null}

        {step === "method" ? (
          <RamsCard title={t("rams.wizard.methodTitle")} help={t("rams.wizard.methodHint")}>
            <div role="radiogroup" aria-label={t("rams.wizard.methodTitle")} className="grid gap-2">
              {[...RAMS_METHODS.map((m) => m.key), "data" as const].map((key) => {
                const on = choice === key;
                const title =
                  key === "data"
                    ? t("rams.wizard.dataChoice.title")
                    : t(`rams.methods.${key}.title`);
                // What the method needs is behind its "?", next to the choice (a help cannot sit
                // inside the choice's button).
                return (
                  <div key={key} className="flex items-center gap-f8">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-testid={`rams-choice-${key}`}
                      onClick={() => setChoice(key)}
                      className={cn(
                        "grid min-h-f55 min-w-0 flex-1 grid-cols-[minmax(0,14rem)_minmax(0,1fr)] items-center gap-3 rounded-tile border px-3 py-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        on
                          ? "border-primary bg-primary-bg"
                          : "border-surface-border bg-surface-1 hover:border-primary/60",
                      )}
                    >
                      <span className="flex items-center justify-between gap-2 text-sm font-semibold text-text-primary">
                        {title}
                        {on ? <Check className="h-4 w-4 text-tone-info-fg" aria-hidden /> : null}
                      </span>
                      <span className="text-sm text-text-secondary">
                        {key === "data"
                          ? t("rams.wizard.dataChoice.question")
                          : t(`rams.methods.${key}.question`)}
                      </span>
                    </button>
                    <HelpHint label={title} align="end">
                      {key === "data"
                        ? t("rams.wizard.dataChoice.needs")
                        : t(`rams.methods.${key}.needs`)}
                    </HelpHint>
                  </div>
                );
              })}
            </div>
          </RamsCard>
        ) : null}

        {step === "equipment" ? (
          <RamsCard
            title={t("rams.wizard.equipmentTitle")}
            help={t("rams.wizard.equipmentHint")}
            headingId="rams-wizard-equipment"
          >
            <div className="mb-3 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2">
                <span className={RAMS_FILTER_LABEL}>{t("rams.fleet.period")}</span>
                <select
                  className={RAMS_SELECT_CLASS}
                  value={months}
                  onChange={(e) => setMonths(Number(e.target.value) as RamsPeriodMonths)}
                >
                  {RAMS_PERIOD_MONTHS.map((m) => (
                    <option key={m} value={m}>
                      {t("rams.fleet.periodMonths", { count: m })}
                    </option>
                  ))}
                </select>
              </label>
              {choice === "weibull" ? (
                <p className="text-xs text-text-muted">{t("rams.wizard.periodWeibull")}</p>
              ) : null}
            </div>
            <SmartFilterBar
              className="mb-3 rounded-tile border border-surface-border"
              searchPlaceholder={t("rams.wizard.searchPlaceholder")}
              searchValue={searchInput}
              onSearchInputChange={setSearchInput}
              onSearchChange={setQuery}
              filters={filters}
              resultCount={view?.total_rows ?? null}
              onReset={() => {
                setSearchInput("");
                setQuery("");
                setClassId(null);
                setOrgNodeId(null);
              }}
            />
            {handedError != null ? (
              <ErrorState
                error={handedError}
                title={t("rams.fleet.handedError")}
                className="mb-3 py-4"
              />
            ) : null}
            <PickedChips
              picked={picked}
              onRemove={(id) => setPicked((p) => p.filter((x) => x.id !== id))}
            />
            {mixed ? (
              <div className="mb-3">
                <RamsCallout tone="warning" title={t("rams.fleet.mixedClassesTitle")}>
                  {t("rams.wizard.mixedBody", { classes: classNames.join(", ") })}
                </RamsCallout>
              </div>
            ) : null}
            {error != null && view == null ? (
              <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
            ) : view == null ? (
              <LoadingState />
            ) : shownRows.length === 0 ? (
              <EmptyState
                title={t("rams.fleet.emptyTitle")}
                description={t("rams.wizard.emptyBody")}
              />
            ) : (
              <div className={RAMS_TABLE_FRAME}>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full text-sm" aria-labelledby="rams-wizard-equipment">
                    <thead className="sticky top-0">
                      <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                        <th className="w-11 px-3 py-2">
                          <span className="sr-only">{t("rams.fleet.colSelect")}</span>
                        </th>
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colAsset")}</th>
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colClass")}</th>
                        <th className="px-3 py-2 text-end">{t("rams.fleet.colFailures")}</th>
                        <th className="px-3 py-2 text-end">{t("rams.fleet.colDowntime")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownRows.map((r) => {
                        const on = isPicked(r.equipment_id);
                        return (
                          <tr
                            key={r.equipment_id}
                            tabIndex={0}
                            aria-selected={on}
                            onClick={() => toggle(r)}
                            onKeyDown={(e) => {
                              if (
                                (e.key === " " || e.key === "Enter") &&
                                e.target === e.currentTarget
                              ) {
                                e.preventDefault();
                                toggle(r);
                              }
                            }}
                            className={cn(
                              "h-11 cursor-pointer border-t border-surface-border hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                              on && "bg-primary-bg/60",
                            )}
                          >
                            <td className="px-3">
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-primary"
                                checked={on}
                                tabIndex={-1}
                                aria-label={t("rams.fleet.selectAsset", { code: r.asset_code })}
                                onChange={() => toggle(r)}
                                onClick={(e) => e.stopPropagation()}
                              />
                            </td>
                            <td className="px-3">
                              <span className="font-mono text-xs font-semibold">
                                {r.asset_code}
                              </span>{" "}
                              <span className="text-text-secondary">{r.asset_name}</span>
                            </td>
                            <td className="px-3 text-text-secondary">{r.class_name ?? "—"}</td>
                            <td className="px-3 text-end font-mono tabular-nums">
                              {formatNumber(r.failures)}
                            </td>
                            <td className="px-3 text-end font-mono tabular-nums">
                              {formatNumber(Math.max(0, Math.round(r.downtime_hours)))}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {view != null && rows.length < view.total_rows ? (
              <TruncationNotice
                className="mt-3"
                shown={rows.length}
                total={view.total_rows}
                onLoadMore={() => void loadMore()}
                loadingMore={loadingMore}
              />
            ) : null}
          </RamsCard>
        ) : null}

        {step === "check" ? (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <RamsCard title={t("rams.wizard.checkTitle")} help={t("rams.wizard.checkHint")}>
              <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
                <Fact
                  label={t("rams.wizard.factMethod")}
                  value={
                    choice === "data" || choice == null
                      ? t("rams.wizard.dataChoice.title")
                      : t(`rams.methods.${choice}.title`)
                  }
                />
                <Fact
                  label={t("rams.wizard.factEquipment")}
                  value={picked.map((p) => p.code).join(", ")}
                />
                <Fact
                  label={t("rams.wizard.factPeriod")}
                  value={t("rams.fleet.periodMonths", { count: months })}
                />
                <Fact
                  label={t("rams.wizard.factFailures")}
                  value={unknownCounts ? `≥ ${formatNumber(failures)}` : formatNumber(failures)}
                />
              </dl>
              <div className="mt-4 grid gap-2">
                {checks({
                  choice,
                  failures,
                  unknownCounts,
                  picked: picked.length,
                  toCheck: toCheck.length,
                }).map((c) => (
                  <RamsCallout
                    key={c.key}
                    tone={c.tone}
                    title={t(`rams.wizard.checks.${c.key}.title`, {
                      count: failures,
                      min: WEIBULL_MIN_FAILURES,
                    })}
                    {...(c.key === "dataToCheck"
                      ? {
                          action: (
                            <Button
                              variant="outline"
                              onClick={() => navigate(dataQualityHref(months, orgNodeId, classId))}
                            >
                              <Database aria-hidden />
                              {t("rams.quality.title")}
                            </Button>
                          ),
                        }
                      : {})}
                  >
                    {t(`rams.wizard.checks.${c.key}.body`, {
                      count: toCheck.length,
                      min: WEIBULL_MIN_FAILURES,
                    })}
                  </RamsCallout>
                ))}
              </div>
            </RamsCard>
            <RamsCard title={t("rams.wizard.finishTitle")}>
              <div className="grid gap-3">
                <label className="grid gap-1 text-xs font-medium text-text-secondary">
                  {t("rams.studyName.name")}
                  <Input
                    value={name}
                    maxLength={200}
                    placeholder={t("rams.wizard.namePlaceholder")}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <span className="font-normal text-text-muted">
                    {t("rams.studyName.autoHint")}
                  </span>
                </label>
                {choice === "weibull" || choice === "fmeca" || choice === "rcm" ? (
                  <label className="grid gap-1 text-xs font-medium text-text-secondary">
                    {t("rams.study.failureMode")}
                    <select
                      className={cn(RAMS_SELECT_CLASS, "w-full")}
                      value={modeId ?? ""}
                      onChange={(e) => setModeId(e.target.value ? Number(e.target.value) : null)}
                    >
                      <option value="">{t("rams.study.allModes")}</option>
                      {modes.map((m) => (
                        <option key={m.id} value={m.id}>
                          {`${m.code} · ${m.label}`}
                        </option>
                      ))}
                    </select>
                    <span className="font-normal text-text-muted">
                      {choice === "weibull"
                        ? t("rams.wizard.modeWeibullHint")
                        : t("rams.wizard.modeHint")}
                    </span>
                  </label>
                ) : null}
                {mixed ? (
                  <RamsCallout tone="warning" title={t("rams.fleet.mixedClassesTitle")}>
                    <p>{t("rams.studyName.mixedBody", { classes: classNames.join(", ") })}</p>
                    <label className="mt-2 flex min-h-f34 items-start gap-2 text-sm text-text-primary">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 accent-primary"
                        checked={mixedAck}
                        onChange={(e) => setMixedAck(e.target.checked)}
                      />
                      {t("rams.studyName.mixedAck")}
                    </label>
                  </RamsCallout>
                ) : null}
              </div>
            </RamsCard>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-border pt-4">
          <Button
            variant="outline"
            onClick={() =>
              stepIndex === 0
                ? navigate(RAMS_PATH.studies)
                : setStep(WIZARD_STEPS[stepIndex - 1] ?? "method")
            }
          >
            <ArrowLeft aria-hidden />
            {stepIndex === 0 ? t("rams.nav.studies") : t("rams.wizard.previous")}
          </Button>
          {step === "check" ? (
            <Button
              className={mfLayout.primaryAction}
              disabled={!canCreate}
              title={!canAnalyze ? reasonFor(P.RAM_ANALYZE) : undefined}
              onClick={() => void create()}
            >
              {t("rams.wizard.create")}
              <ArrowRight aria-hidden />
            </Button>
          ) : (
            <Button
              className={mfLayout.primaryAction}
              disabled={step === "method" ? choice == null : picked.length === 0}
              onClick={() => setStep(WIZARD_STEPS[stepIndex + 1] ?? "check")}
            >
              {t("rams.wizard.next")}
              <ArrowRight aria-hidden />
            </Button>
          )}
        </div>
        {step === "equipment" && picked.length === 0 ? (
          <p className="text-end text-xs text-text-muted" role="note">
            {t("rams.fleet.selectFirst")}
          </p>
        ) : null}
      </div>
    </ModulePageShell>
  );
}

function PickedChips({
  picked,
  onRemove,
}: {
  picked: readonly Picked[];
  onRemove: (id: number) => void;
}) {
  const { t } = useTranslation("reliability");
  if (picked.length === 0) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2" aria-live="polite">
      <span className={RAMS_FILTER_LABEL}>{t("rams.wizard.picked", { count: picked.length })}</span>
      {picked.map((p) => (
        <span
          key={p.id}
          className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary-bg px-2.5 py-1 font-mono text-xs font-semibold text-tone-info-fg"
        >
          {p.code}
          <button
            type="button"
            className="rounded-full p-0.5 hover:bg-primary/20"
            aria-label={t("rams.wizard.unpick", { code: p.code })}
            onClick={() => onRemove(p.id)}
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ))}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className={cn(mfCard.panel, "min-w-0 py-2")}>
      <dt className={RAMS_FILTER_LABEL}>{label}</dt>
      <dd className="truncate text-sm font-semibold text-text-primary" title={value}>
        {value}
      </dd>
    </div>
  );
}

/** What the check step says, from the method and the failures available. */
export function checks({
  choice,
  failures,
  unknownCounts,
  picked,
  toCheck,
}: {
  choice: Choice | null;
  failures: number;
  unknownCounts: boolean;
  picked: number;
  toCheck: number;
}): { key: string; tone: Tone }[] {
  const out: { key: string; tone: Tone }[] = [];
  if (choice === "weibull") {
    if (!unknownCounts && failures < WEIBULL_MIN_FAILURES)
      out.push({ key: "weibullTooFew", tone: "danger" });
    else if (!unknownCounts && failures < WEIBULL_INDICATIVE_BELOW)
      out.push({ key: "weibullIndicative", tone: "warning" });
    else if (!unknownCounts && failures < WEIBULL_APPROXIMATE_BELOW)
      out.push({ key: "weibullApproximate", tone: "info" });
    // An equipment whose count is not known (outside the list loaded): no verdict on the count.
    else if (!unknownCounts) out.push({ key: "weibullEnough", tone: "success" });
    out.push({ key: "weibullOneMode", tone: "info" });
  } else if (choice === "fmeca" || choice === "rcm" || choice === "ishikawa") {
    out.push({ key: "functionsFirst", tone: "info" });
  } else if (choice === "system") {
    if (picked < 2) out.push({ key: "systemTwo", tone: "warning" });
    out.push({ key: "systemBoundary", tone: "info" });
  }
  if (!unknownCounts && failures === 0 && choice !== "weibull")
    out.push({ key: "noFailures", tone: "warning" });
  if (toCheck > 0) out.push({ key: "dataToCheck", tone: "warning" });
  return out;
}
