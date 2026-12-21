/**
 * Open requests by status (`get_dashboard_di_status_chart` → `di::stats::open_backlog_by_status`,
 * the DI page's open backlog: not closed, not turned into a work order). A status that has a work
 * queue opens it, when the user may see that queue.
 */
import { Inbox, ListOrdered } from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { diStatusLabel } from "@/components/analytics/AnalyticsDiStatusChart";
import { ChartCard, Lollipop } from "@/components/dataviz";
import { useVisibleDiQueues } from "@/components/di/DiQueueBar";
import { useFormatters } from "@/hooks/use-formatters";
import { getDashboardDiStatusChart } from "@/services/dashboard-service";
import type { DiQueue, DashboardDiStatusChart as Model } from "@shared/ipc-types";

import { HomeNote, HomePanel, HomeRecordList, HomeSection, usePanelLoad } from "./home/HomeParts";
import { homeLinks } from "./home/home-links";

/** The work queue that lists exactly the open requests of a status (`di::queries` queues). */
const QUEUE_OF_STATUS: Partial<Record<string, DiQueue>> = {
  submitted: "to_screen",
  in_review: "to_review",
  returned_for_clarification: "awaiting_info",
  awaiting_approval: "to_approve",
  approved: "approved_not_converted",
};

export function DashboardDiStatusChart({ refreshSignal = 0 }: { refreshSignal?: number }) {
  const { t } = useTranslation("dashboard");
  const load = useCallback(() => getDashboardDiStatusChart(), []);
  const state = usePanelLoad<Model>(load, refreshSignal);
  return (
    <HomePanel
      icon={Inbox}
      title={t("widgets.diStatus.title")}
      state={state}
      testId="home-di-status"
    >
      {state.data ? <DiStatusBody model={state.data} /> : null}
    </HomePanel>
  );
}

function DiStatusBody({ model }: { model: Model }) {
  const { t } = useTranslation("dashboard");
  const { t: tr } = useTranslation("reports");
  const { t: td } = useTranslation("common");
  const { formatNumber, formatDecimal } = useFormatters();
  const queues = useVisibleDiQueues();
  if (!model.available) return <HomeNote>{t("home.noPermission")}</HomeNote>;
  const linked = model.segments.filter((s) => {
    const q = QUEUE_OF_STATUS[s.status];
    return q != null && queues.includes(q);
  });
  const rows = model.segments.map((s) => ({
    label: diStatusLabel(tr, s.status),
    value: s.count,
    sub: t("widgets.diStatus.avgAge", { days: formatDecimal(s.avg_age_days, 1) }),
  }));
  const height = rows.length <= 5 ? 144 : rows.length <= 8 ? 233 : 377;

  return (
    <HomeSection
      title={t("widgets.diStatus.section")}
      definitions={[{ label: t("widgets.diStatus.section"), text: t("home.def.diOpenByStatus") }]}
      openLabel={t("home.open.requests")}
      openTo={homeLinks.requests}
    >
      {model.segments.length === 0 ? (
        <HomeNote>{t("widgets.diStatus.empty")}</HomeNote>
      ) : (
        <ChartCard
          testId="home-di-status-card"
          className="border-0 bg-transparent p-0 shadow-none"
          title=""
          height={height}
          exportName="demandes-ouvertes-par-statut"
          views={[
            {
              id: "ranking",
              label: td("dataviz.views.ranking"),
              icon: ListOrdered,
              render: () => (
                <Lollipop items={rows} unit="" height={height} format={(v) => formatNumber(v)} />
              ),
            },
          ]}
          table={{
            columns: [
              { key: "status", label: t("widgets.diStatus.section") },
              { key: "count", label: td("dataviz.count"), align: "end" },
              { key: "age", label: t("widgets.diStatus.ageColumn"), align: "end" },
            ],
            rows: model.segments.map((s) => ({
              status: diStatusLabel(tr, s.status),
              count: s.count,
              age: Math.round(s.avg_age_days * 10) / 10,
            })),
          }}
        />
      )}
      {linked.length > 0 ? (
        <HomeRecordList
          ariaLabel={t("widgets.diStatus.queuesAria")}
          emptyText=""
          rows={linked.map((s) => ({
            key: s.status,
            primary: t("widgets.diStatus.openQueue", { status: diStatusLabel(tr, s.status) }),
            meta: formatNumber(s.count),
            to: homeLinks.requestQueue(QUEUE_OF_STATUS[s.status] as DiQueue),
          }))}
        />
      ) : null}
    </HomeSection>
  );
}
