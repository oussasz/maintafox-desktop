/**
 * Reliability (RAMS) sub-module of one analysis method (Weibull, AMDEC, RCM, system model,
 * Ishikawa), laid out like a GRIF module: its own entry in the side menu, its studies on the
 * left, the open study on the right with its toolbar, model or chart and results, and its report
 * (Exporter). A study opens in the sub-module of its method; AMDEC hands over to RCM.
 */
import { FilePlus2, FolderOpen, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { RAMS_MODULE_ICON } from "@/components/reliability/RamsModuleIcons";
import {
  RAMS_PATH,
  type RamsMethod,
  RamsPageHeader,
  newStudyHref,
} from "@/components/reliability/rams-nav";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { Input } from "@/components/ui/input";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { idParam } from "@/lib/list-links";
import { cn } from "@/lib/utils";
import { StudyWorkspace } from "@/pages/reliability/RamsStudyPage";
import {
  type ReliabilityStudy,
  listReliabilityStudies,
} from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

/**
 * Studies of a sub-module: those created for its method; a study with no recorded method (made
 * before sub-modules existed) is shown in every sub-module.
 */
export function studiesOfModule(
  studies: readonly ReliabilityStudy[],
  method: RamsMethod,
): ReliabilityStudy[] {
  return studies.filter((s) => s.method == null || s.method === method);
}

export function RamsModulePage({ method }: { method: RamsMethod }) {
  const { t } = useTranslation("reliability");
  const { formatDate } = useFormatters();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const studyId = idParam(params.get("study"));
  const [studies, setStudies] = useState<ReliabilityStudy[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const Icon = RAMS_MODULE_ICON[method];
  const title = t(`rams.methods.${method}.title`);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setStudies(await listReliabilityStudies(false));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return studiesOfModule(studies ?? [], method)
      .filter(
        (s) =>
          needle === "" ||
          [s.title, s.failure_mode_label ?? "", ...s.assets.map((a) => a.asset_code)].some((v) =>
            v.toLocaleLowerCase().includes(needle),
          ),
      )
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [studies, method, query]);

  const open = (id: number) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("study", String(id));
        next.delete("step");
        return next;
      },
      { replace: false },
    );

  const newStudy = () => navigate(newStudyHref({ method }));

  const aside = (
    <aside
      aria-label={t("rams.module.listLabel", { method: title })}
      className="flex w-72 shrink-0 flex-col border-e border-surface-border bg-surface-1"
    >
      <div className="flex items-center justify-between gap-2 border-b border-surface-border px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
          {t("rams.module.studies")}
        </span>
        <span className="text-xs text-text-muted">{shown.length}</span>
      </div>
      <label className="flex items-center gap-2 border-b border-surface-border px-3 py-2">
        <Search className="h-4 w-4 shrink-0 text-text-muted" aria-hidden />
        <Input
          className="h-9"
          type="search"
          value={query}
          placeholder={t("rams.studies.searchPlaceholder")}
          aria-label={t("rams.studies.search")}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="min-h-0 flex-1 overflow-auto">
        {error != null && studies == null ? (
          <div className="p-3">
            <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
          </div>
        ) : studies == null ? (
          <LoadingState />
        ) : shown.length === 0 ? (
          <p className="p-3 text-sm text-text-muted">
            {query.trim() !== ""
              ? t("rams.studies.noMatch", { query: query.trim() })
              : t("rams.module.noStudy")}
          </p>
        ) : (
          <ul>
            {shown.map((s) => {
              const on = s.id === studyId;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-current={on ? "true" : undefined}
                    onClick={() => open(s.id)}
                    className={cn(
                      "w-full border-b border-surface-border px-3 py-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      on ? "bg-primary-bg" : "hover:bg-surface-2",
                    )}
                  >
                    <span
                      className={cn(
                        "block truncate text-sm font-medium",
                        on ? "text-primary" : "text-text-primary",
                      )}
                    >
                      {s.title}
                    </span>
                    <span className="block truncate text-xs text-text-muted">
                      {s.assets.map((a) => a.asset_code).join(", ")}
                    </span>
                    <span className="block text-[11px] text-text-muted">
                      {formatDate(s.updated_at)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="border-t border-surface-border p-2">
        <Button
          variant="ghost"
          className="h-10 w-full justify-start"
          onClick={() => navigate(RAMS_PATH.studies)}
        >
          <FolderOpen className="h-4 w-4" aria-hidden />
          {t("rams.module.allStudies")}
        </Button>
      </div>
    </aside>
  );

  const emptyBody = (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <span className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-primary-bg text-primary">
        <Icon className="h-8 w-8" aria-hidden />
      </span>
      <h2 className="text-lg font-semibold text-text-primary">{title}</h2>
      <p className="max-w-md text-sm text-text-secondary">{t(`rams.methods.${method}.question`)}</p>
      <p className="max-w-md text-xs text-text-muted">{t(`rams.methods.${method}.needs`)}</p>
      <p className="text-sm text-text-secondary">{t("rams.module.pickOrCreate")}</p>
      <Button
        className={mfLayout.primaryAction}
        disabled={!canAnalyze}
        title={reasonFor(P.RAM_ANALYZE)}
        onClick={newStudy}
      >
        <FilePlus2 className="h-4 w-4" aria-hidden />
        {t("rams.module.newStudy", { method: title })}
      </Button>
    </div>
  );

  return (
    <StudyWorkspace
      key={`${method}-${studyId ?? "none"}`}
      studyId={studyId}
      module={method}
      moduleHeader={
        <RamsPageHeader
          title={
            <span className="inline-flex items-center gap-2">
              <Icon className="h-5 w-5 text-primary" aria-hidden />
              {title}
            </span>
          }
          backTo={RAMS_PATH.home}
          backLabel={t("rams.module.backLabel")}
        />
      }
      moduleActions={
        <Button
          className={mfLayout.primaryAction}
          disabled={!canAnalyze}
          title={reasonFor(P.RAM_ANALYZE)}
          onClick={newStudy}
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t("rams.home.newStudy")}
        </Button>
      }
      aside={aside}
      emptyBody={emptyBody}
      onOpenInModule={(m) => {
        if (studyId != null) navigate(RAMS_PATH.module(m, studyId));
      }}
    />
  );
}
