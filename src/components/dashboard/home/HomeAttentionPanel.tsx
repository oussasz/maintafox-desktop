/**
 * "À traiter maintenant" (home redesign, 2026-12): the few things that need action today, first
 * on the page and in large type — critical equipment down, overdue work orders, requests waiting
 * for approval — then the stopped equipment as tiles with their actions.
 *
 * No figure of its own: each number is the one the role panels already show, read with the same
 * calls (`get_home_supervision`, `get_home_my_work`) and only the calls this user may make. A
 * section the server withholds is absent, never a zero.
 */
import { CheckCircle2, ChevronRight, CircleAlert } from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { useVisibleDiQueues } from "@/components/di/DiQueueBar";
import { mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { listLinks } from "@/lib/list-links";
import { cn } from "@/lib/utils";
import { getHomeMyWork, getHomeSupervision } from "@/services/home-service";
import { DASHBOARD_WIDGET_IDS, DASHBOARD_WIDGET_PERMISSIONS } from "@shared/dashboard-layout";
import type { HomeMyWork, HomeSupervision } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { HomeEquipmentTiles } from "./HomeEquipmentTiles";
import { HomeNote, HomePanel, usePanelLoad } from "./HomeParts";
import { homeLinks } from "./home-links";

interface AttentionData {
  supervision: HomeSupervision | null;
  myWork: HomeMyWork | null;
}

export function HomeAttentionPanel({ refreshSignal = 0 }: { refreshSignal?: number }) {
  const { t } = useTranslation("dashboard");
  const { can, canAny } = usePermissions();
  const canSupervise = canAny(...DASHBOARD_WIDGET_PERMISSIONS[DASHBOARD_WIDGET_IDS.SUPERVISION]);
  // Only the work-order section of My work is read here.
  const canMyWork = can(P.OT_VIEW);
  const load = useCallback(async (): Promise<AttentionData> => {
    const [supervision, myWork] = await Promise.all([
      canSupervise ? getHomeSupervision(30) : Promise.resolve(null),
      canMyWork ? getHomeMyWork() : Promise.resolve(null),
    ]);
    return { supervision, myWork };
  }, [canSupervise, canMyWork]);
  const state = usePanelLoad<AttentionData>(load, refreshSignal);
  return (
    <HomePanel
      icon={CircleAlert}
      title={t("home.attention.title")}
      subtitle={t("home.attention.subtitle")}
      state={state}
      testId="home-attention"
    >
      {state.data ? <AttentionBody data={state.data} /> : null}
    </HomePanel>
  );
}

function AttentionBody({ data }: { data: AttentionData }) {
  const { t } = useTranslation("dashboard");
  const { formatNumber } = useFormatters();
  const queues = useVisibleDiQueues();
  const sup = data.supervision;
  const assets = sup?.assets ?? null;
  // Overdue work: the whole backlog for a supervisor, otherwise the user's own.
  const overdue = sup?.work_orders
    ? {
        label: t("home.attention.overdueAll"),
        value: sup.work_orders.overdue,
        to: listLinks.workOrders({ scope: "overdue" }),
      }
    : data.myWork?.work_orders
      ? { label: t("home.attention.overdueMine"), value: data.myWork.work_orders.overdue }
      : null;
  const toApprove = sup?.requests
    ? {
        value: sup.requests.queues.to_approve,
        ...(queues.includes("to_approve") ? { to: homeLinks.requestQueue("to_approve") } : {}),
      }
    : null;

  if (!assets && !overdue && !toApprove) {
    return <HomeNote>{t("home.attention.noModule")}</HomeNote>;
  }

  return (
    <div className="space-y-f21">
      <div className="grid grid-cols-1 gap-f13 sm:grid-cols-3">
        {assets ? (
          <AttentionFigure
            label={t("home.attention.criticalDown")}
            value={assets.critical_down}
            display={formatNumber(assets.critical_down)}
            tone="danger"
            to={homeLinks.equipment}
            hint={
              assets.down_status_labels.length > 0
                ? assets.down_status_labels.join(" · ")
                : undefined
            }
          />
        ) : null}
        {overdue ? (
          <AttentionFigure
            label={overdue.label}
            value={overdue.value}
            display={formatNumber(overdue.value)}
            tone="danger"
            to={overdue.to}
          />
        ) : null}
        {toApprove ? (
          <AttentionFigure
            label={t("home.attention.toApprove")}
            value={toApprove.value}
            display={formatNumber(toApprove.value)}
            tone="attention"
            to={toApprove.to}
          />
        ) : null}
      </div>
      {assets && assets.items.length > 0 ? (
        <div className="space-y-f8">
          <h3 className="text-sm font-semibold text-text-primary">
            {t("home.supervision.assets.title")}
          </h3>
          <HomeEquipmentTiles assets={assets} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * One large figure. Colour only when there is something to do (value > 0); a zero reads as
 * "nothing waiting", in grey with a check.
 */
function AttentionFigure(props: {
  label: string;
  value: number;
  display: string;
  tone: "danger" | "attention";
  to?: string | undefined;
  /** What the figure counts, in the words of the reference list (e.g. the statuses). */
  hint?: string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  const active = props.value > 0;
  const body = (
    <>
      <span className="text-sm font-medium text-text-secondary">{props.label}</span>
      {props.hint ? (
        <span className="mt-f3 block min-w-0 break-words text-xs text-text-muted">
          {props.hint}
        </span>
      ) : null}
      <span className="mt-f8 flex items-end justify-between gap-f8">
        <span
          className={cn(
            "font-mono text-figure font-semibold tabular-nums leading-none",
            !active
              ? "text-text-primary"
              : props.tone === "danger"
                ? "text-status-danger"
                : mfTone.attention.text,
          )}
        >
          {props.display}
        </span>
        {active ? (
          props.to ? (
            <ChevronRight className="size-f13 text-text-muted" aria-hidden />
          ) : null
        ) : (
          <span className="flex items-center gap-f5 text-xs text-text-muted">
            <CheckCircle2 className="h-f13 w-f13 text-status-success" aria-hidden />
            {t("home.attention.nothingWaiting")}
          </span>
        )}
      </span>
    </>
  );
  const frame = cn(
    "flex flex-col justify-between rounded-tile p-f13 text-start",
    active && props.tone === "danger" && "bg-status-danger/[0.07]",
    active && props.tone === "attention" && "bg-accent/10",
    !active && "bg-surface-2/70",
  );
  if (props.to) {
    const to = props.to;
    return (
      <button
        type="button"
        onClick={() => void navigate(to)}
        aria-label={t("home.attention.figureAria", {
          label: props.label,
          value: props.display,
          state: active ? "" : t("home.attention.nothingWaiting"),
        }).trim()}
        className={cn(
          frame,
          "transition-shadow hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        {body}
      </button>
    );
  }
  return <div className={frame}>{body}</div>;
}
