/**
 * Right panel of the life-data canvas: the costs and PM plan the analysis uses (Paramètres), the
 * fit table (Résultats), the checks on the data (Contrôles), the spare parts (Pièces) and the
 * study's scope (Étude); the selected card's inspector sits under them.
 */
import { Save } from "lucide-react";
import { type ReactNode } from "react";

import { LifeChecksCard } from "@/components/reliability/study/LifeChecksCard";
import { SparesCard } from "@/components/reliability/study/SparesCard";
import {
  RAMS_SELECT_CLASS,
  RamsReadOnlyNote,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import type { LifeAnalysis, ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { DocPanel } from "./DocPanel";
import type { LifeWidgetKind } from "./life-doc";
import { LifeNoData, LifeResultsGrid, type LifeFacts, type LifeFormat } from "./life-parts";
import type { DocLayoutState } from "./useDocLayout";
import type { LifeState } from "./useLifeAnalysis";

function Costs({
  life,
  a,
  f,
  k,
  study,
  editable,
}: {
  life: LifeState;
  a: LifeAnalysis;
  f: LifeFormat;
  k: LifeFacts;
  study: ReliabilityStudy;
  editable: boolean;
}) {
  const { t, formatCurrency, hours } = f;
  const { can, reasonFor } = useRamsRight();
  /** An archived study is a record (no reason to show actions); a missing right disables them. */
  const stateOpen = study.status !== "archived";
  const { currency } = k;
  const { plannedN, failureN } = life;
  const shareClass = a.cost_class_id;
  if (!k.fit) return <LifeNoData text={t("rams.workspace.life.paramsNeedFit")} />;
  return (
    <div className="grid gap-f13 p-f13">
      <label className="grid gap-1 text-xs font-medium text-text-secondary">
        {t("rams.cost.planned", { currency })}
        <DecimalField
          min={0}
          value={life.planned}
          disabled={!editable}
          onValueChange={life.setPlanned}
        />
        {plannedN != null ? (
          <span className="font-normal tabular-nums text-text-muted">
            {formatCurrency(plannedN)}
          </span>
        ) : null}
      </label>
      <label className="grid gap-1 text-xs font-medium text-text-secondary">
        {t("rams.cost.failure", { currency })}
        <DecimalField
          min={0}
          value={life.failure}
          disabled={!editable}
          onValueChange={life.setFailure}
        />
        {failureN != null ? (
          <span className="font-normal tabular-nums text-text-muted">
            {formatCurrency(failureN)}
          </span>
        ) : null}
      </label>
      <label className="grid gap-1 text-xs font-medium text-text-secondary">
        {t("rams.cost.pmPlan")}
        <select
          className={RAMS_SELECT_CLASS}
          value={life.planId ?? ""}
          onChange={(e) => life.changePlan(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">{t("rams.cost.noPlan")}</option>
          {a.pm_plans.map((p) => (
            <option key={p.pm_plan_id} value={p.pm_plan_id} disabled={p.interval_hours == null}>
              {p.interval_hours != null
                ? t("rams.cost.planOption", {
                    code: p.code,
                    title: p.title,
                    asset: p.asset_code,
                    hours: hours(p.interval_hours),
                  })
                : t("rams.cost.planOptionNoInterval", {
                    code: p.code,
                    title: p.title,
                    reason: t(`rams.cost.intervalNote.${p.interval_note ?? "invalid_trigger"}`),
                  })}
            </option>
          ))}
        </select>
      </label>
      <p className="m-0 text-xs text-text-muted">
        {t(`rams.cost.source.${a.cost_source}`, { className: a.cost_class_name ?? "" })}
      </p>
      {stateOpen && !can(P.RAM_ANALYZE) ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
      {stateOpen ? (
        <div className="flex flex-wrap items-center gap-f13">
          {shareClass != null && can(P.RAM_MANAGE) ? (
            <label className="inline-flex min-h-f34 items-center gap-2 text-sm text-text-secondary">
              <input
                type="checkbox"
                className="h-4 w-4 accent-primary"
                checked={life.asDefault}
                onChange={(e) => life.setAsDefault(e.target.checked)}
              />
              {t("rams.cost.asDefault", { className: a.cost_class_name ?? "" })}
            </label>
          ) : null}
          {life.costsUnsaved ? (
            <p role="status" className="m-0 text-xs font-medium text-tone-attention-fg">
              {t("rams.cost.unsaved")}
            </p>
          ) : null}
          <Button
            variant="outline"
            disabled={!editable || plannedN == null || failureN == null || life.saving}
            title={reasonFor(P.RAM_ANALYZE)}
            onClick={() => void life.saveCosts()}
          >
            <Save aria-hidden />
            {t("rams.cost.save")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function LifePanel({
  life,
  a,
  f,
  k,
  study,
  editable,
  datasetVersion,
  scope,
  doc,
  cardTitle,
}: {
  life: LifeState;
  a: LifeAnalysis;
  f: LifeFormat;
  k: LifeFacts;
  study: ReliabilityStudy;
  editable: boolean;
  datasetVersion: string;
  /** The study's scope card (period, failure mode, age basis), built by the page. */
  scope: ReactNode;
  doc: DocLayoutState<LifeWidgetKind>;
  cardTitle: (kind: LifeWidgetKind) => string;
}) {
  const { t } = f;
  return (
    <DocPanel
      doc={doc}
      editable={editable}
      cardTitle={cardTitle}
      tabs={[
        {
          key: "params",
          label: t("rams.workspace.life.panel.params"),
          body: <Costs life={life} a={a} f={f} k={k} study={study} editable={editable} />,
        },
        {
          key: "results",
          label: t("rams.workspace.life.panel.results"),
          body: <LifeResultsGrid a={a} f={f} k={k} />,
        },
        {
          key: "checks",
          label: t("rams.workspace.life.panel.checks"),
          body: (
            <div className="p-f13">
              {a.n_failures > 0 ? (
                <LifeChecksCard studyId={study.id} datasetVersion={datasetVersion} />
              ) : (
                <LifeNoData text={t("rams.workspace.life.noChecks")} />
              )}
            </div>
          ),
        },
        {
          key: "spares",
          label: t("rams.workspace.life.panel.spares"),
          body: (
            <div className="p-f13">
              <SparesCard assetCount={a.asset_count} studyMeanLife={k.fit?.mean_life ?? null} />
            </div>
          ),
        },
        {
          key: "study",
          label: t("rams.workspace.life.panel.study"),
          body: <div className="p-f13">{scope}</div>,
        },
      ]}
    />
  );
}
