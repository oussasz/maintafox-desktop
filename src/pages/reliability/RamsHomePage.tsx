/**
 * Reliability (RAMS) home: one card per feature, each with the question it answers, its main
 * figure and the button that opens it. Three groups: where the fleet stands (worst equipment,
 * indicators, data quality), starting a study (one card per method) and following up (studies,
 * inspection signals). Every feature has its own screen with a way back here.
 */
import {
  Activity,
  BarChart3,
  ClipboardCheck,
  FolderOpen,
  Gauge,
  GitBranch,
  LineChart,
  ListChecks,
  Network,
  Plus,
  Search,
  ShieldCheck,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";

import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { RamsFeatureCard } from "@/components/reliability/RamsFeatureCard";
import {
  RAMS_METHODS,
  RAMS_PATH,
  type RamsMethod,
  RamsScopeBar,
  newStudyHref,
  useRamsScope,
} from "@/components/reliability/rams-nav";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { idParam } from "@/lib/list-links";
import {
  type FleetView,
  type ReliabilityStudy,
  getReliabilityFleetView,
  listReliabilityStudies,
} from "@/services/reliability-study-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

/** Equipment counted in the "worst equipment" figure of the home card. */
const TOP_SHARE_N = 5;

const METHOD_ICON: Record<RamsMethod, typeof LineChart> = {
  weibull: LineChart,
  fmeca: ListChecks,
  rcm: GitBranch,
  system: Network,
  ishikawa: Search,
};

export function RamsHomePage() {
  const [params] = useSearchParams();
  // Former address of the asset record ("Analyse de fiabilité"): the equipment now goes to the
  // guided new-study flow.
  const handed = idParam(params.get("equipment"));
  if (handed != null) return <Navigate to={newStudyHref({ equipmentId: handed })} replace />;
  return <RamsHome />;
}

function RamsHome() {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDecimal, formatDate, formatTime } = useFormatters();
  const navigate = useNavigate();
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const scope = useRamsScope();
  const { period, orgNodeId, classId } = scope;
  const [view, setView] = useState<FleetView | null>(null);
  const [studies, setStudies] = useState<ReliabilityStudy[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      const [v, s] = await Promise.all([
        getReliabilityFleetView({
          period_start: period.start,
          period_end: period.end,
          org_node_id: orgNodeId,
          equipment_class_id: classId,
          limit: TOP_SHARE_N,
          offset: 0,
          sort_by: "downtime",
          sort_desc: true,
        }),
        listReliabilityStudies(false),
      ]);
      setView(v);
      setStudies(s);
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setLoading(false);
    }
  }, [period, orgNodeId, classId]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = async () => {
    if (await load()) {
      pushAppToast({
        title: t("rams.fleet.refreshed", { time: formatTime(new Date().toISOString()) }),
        variant: "success",
      });
    }
  };

  const k = view?.kpis;
  const rows = view?.rows ?? [];
  const topShare = rows.reduce((s, r) => s + r.downtime_share, 0);
  const topN = Math.min(TOP_SHARE_N, rows.length);
  const periodLabel = t("rams.fleet.periodMonths", { count: scope.months });
  const analyzeReason = reasonFor(P.RAM_ANALYZE);
  const recent = [...studies].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 3);

  return (
    <ModulePageShell
      icon={Activity}
      title={t("rams.title")}
      description={t("rams.home.subtitle")}
      actions={
        <>
          <Button
            className={mfLayout.primaryAction}
            disabled={!canAnalyze}
            title={analyzeReason}
            onClick={() => navigate(newStudyHref())}
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t("rams.home.newStudy")}
          </Button>
          <RefreshButton onRefresh={() => void refresh()} loading={loading} />
        </>
      }
      filterBar={
        <RamsScopeBar
          scope={scope}
          orgNodes={view?.org_nodes ?? []}
          classes={view?.equipment_classes ?? []}
        />
      }
    >
      {error != null && view == null ? (
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      ) : view == null ? (
        <LoadingState />
      ) : (
        <div className="grid gap-6">
          <HomeSection
            title={t("rams.home.fleetTitle")}
            hint={t("rams.home.fleetHint", { period: periodLabel })}
          >
            <RamsFeatureCard
              testId="rams-card-bad-actors"
              icon={BarChart3}
              title={t("rams.home.badActors.title")}
              question={t("rams.home.badActors.question")}
              figure={rows.length === 0 ? "—" : formatDecimal(topShare * 100, 0)}
              {...(rows.length === 0 ? {} : { figureUnit: "%" })}
              figureLine={
                rows.length === 0
                  ? t("rams.home.badActors.none")
                  : t("rams.home.badActors.line", { count: topN })
              }
              actionLabel={t("rams.home.badActors.open")}
              onAction={() => navigate(scope.href(RAMS_PATH.badActors))}
            />
            <RamsFeatureCard
              testId="rams-card-indicators"
              icon={Gauge}
              title={t("rams.home.indicators.title")}
              question={t("rams.home.indicators.question")}
              figure={
                k?.availability_operational == null
                  ? "—"
                  : formatDecimal(k.availability_operational * 100, 1)
              }
              {...(k?.availability_operational == null ? {} : { figureUnit: "%" })}
              figureLine={
                k?.window_too_short
                  ? t("rams.home.indicators.tooShort")
                  : t("rams.home.indicators.line", {
                      mtbf: k?.mtbf_hours == null ? "—" : formatNumber(Math.round(k.mtbf_hours)),
                      mttr: k?.mttr_hours == null ? "—" : formatDecimal(k.mttr_hours, 1),
                      count: k?.failure_count ?? 0,
                    })
              }
              actionLabel={t("rams.home.indicators.open")}
              onAction={() => navigate(scope.href(RAMS_PATH.indicators))}
            />
            <RamsFeatureCard
              testId="rams-card-quality"
              icon={ShieldCheck}
              title={t("rams.home.quality.title")}
              question={t("rams.home.quality.question")}
              figure={k?.data_quality == null ? "—" : formatDecimal(k.data_quality * 100, 0)}
              {...(k?.data_quality == null ? {} : { figureUnit: "%" })}
              {...(k?.data_quality != null && k.data_quality < 0.8
                ? { figureTone: "warning" as const }
                : {})}
              figureLine={t("rams.home.quality.line", {
                mode: k?.records_missing_mode ?? 0,
                cause: k?.records_missing_cause ?? 0,
                mechanism: k?.records_missing_mechanism ?? 0,
              })}
              actionLabel={t("rams.home.quality.open")}
              onAction={() => navigate(scope.href(RAMS_PATH.dataQuality))}
            />
          </HomeSection>

          <HomeSection title={t("rams.home.studyTitle")} hint={t("rams.home.studyHint")}>
            {RAMS_METHODS.map((m) => (
              <RamsFeatureCard
                key={m.key}
                testId={`rams-method-${m.key}`}
                icon={METHOD_ICON[m.key]}
                title={t(`rams.methods.${m.key}.title`)}
                question={t(`rams.methods.${m.key}.question`)}
                actionLabel={t("rams.home.startMethod")}
                actionDisabled={!canAnalyze}
                {...(analyzeReason ? { actionReason: analyzeReason } : {})}
                onAction={() => navigate(newStudyHref({ method: m.key }))}
              >
                <p className="text-xs text-text-muted">{t(`rams.methods.${m.key}.needs`)}</p>
              </RamsFeatureCard>
            ))}
          </HomeSection>

          <HomeSection title={t("rams.home.followTitle")} hint={t("rams.home.followHint")}>
            <RamsFeatureCard
              testId="rams-card-studies"
              icon={FolderOpen}
              title={t("rams.home.studies.title")}
              question={t("rams.home.studies.question")}
              figure={formatNumber(studies.length)}
              figureLine={t("rams.home.studies.line", { count: studies.length })}
              actionLabel={t("rams.home.studies.open")}
              onAction={() => navigate(RAMS_PATH.studies)}
            >
              {recent.length > 0 ? (
                <ul className="grid gap-1">
                  {recent.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        className="flex w-full items-baseline justify-between gap-2 rounded px-1 py-1 text-start text-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => navigate(RAMS_PATH.study(s.id))}
                      >
                        <span className="min-w-0 truncate">{s.title}</span>
                        <span className="shrink-0 text-xs text-text-muted">
                          {formatDate(s.updated_at)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </RamsFeatureCard>
            <RamsFeatureCard
              testId="rams-card-signals"
              icon={ClipboardCheck}
              title={t("rams.home.signals.title")}
              question={t("rams.home.signals.question")}
              actionLabel={t("rams.home.signals.open")}
              onAction={() => navigate("/inspections?tab=signals")}
            />
          </HomeSection>
        </div>
      )}
    </ModulePageShell>
  );
}

function HomeSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-3">
      <div>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-text-secondary">
          {title}
        </h2>
        <p className="text-xs text-text-muted">{hint}</p>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">{children}</div>
    </section>
  );
}
