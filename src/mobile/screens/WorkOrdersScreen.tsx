import {
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  HardHat,
  Info,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { getWo, listWos } from "@/services/wo-service";
import type { WorkOrder } from "@shared/ipc-types";

import { SyncFreshness } from "../components/SyncFreshness";
import { SyncProblemBanner } from "../components/SyncStatus";
import { useAfterBackgroundSync, useSyncStatus } from "../hooks/use-sync-status";
import { useMobileT } from "../i18n";
import { useBackStep } from "../lib/back-steps";
import { formatDateTime, formatHours, formatList } from "../lib/format";
import { permitTypeText, woTypeText, woUrgencyText } from "../lib/list-labels";
import { type UserError, toUserError } from "../lib/user-error";
import { woStatusText } from "../lib/wo-status";
import { ErrorBanner } from "../ui/feedback";
import {
  BackButton,
  Banner,
  EmptyState,
  NavButton,
  Pill,
  Progress,
  Row,
  Screen,
  Section,
} from "../ui/kit";

/** How many work orders the list asks for in one page. */
const PAGE_SIZE = 50;

type Load =
  | { kind: "loading" }
  | { kind: "error"; error: UserError }
  | { kind: "ok"; items: WorkOrder[]; total: number };

function WorkOrderRow({ wo, onOpen }: { wo: WorkOrder; onOpen: () => void }) {
  const { t, language } = useMobileT();
  const equipment = wo.asset_label ?? wo.asset_code ?? null;
  const planned = formatDateTime(wo.planned_start, language);
  const status = woStatusText(wo, t);
  const urgency = woUrgencyText(wo, language);
  return (
    <button type="button" className="mf-wo" onClick={onOpen}>
      <span className="mf-wo__main">
        <span className="mf-wo__top">
          <span className="mf-wo__code mf-ltr">{wo.code}</span>
          {status ? <Pill dotColor={wo.status_color}>{status}</Pill> : null}
        </span>
        <span className="mf-wo__title">{wo.title}</span>
        <span className="mf-wo__meta">
          <span>
            <Wrench size={15} aria-hidden />
            {equipment ?? t("wo.noEquipment")}
          </span>
          {planned ? (
            <span>
              <CalendarClock size={15} aria-hidden />
              {planned}
            </span>
          ) : null}
          {urgency ? (
            <span>
              <span
                className="mf-pill__dot"
                style={wo.urgency_color ? { background: wo.urgency_color } : undefined}
                aria-hidden
              />
              {urgency}
            </span>
          ) : null}
          {wo.requires_permit || wo.requires_shutdown ? (
            <span style={{ color: "var(--mf-orange)" }}>
              <HardHat size={15} aria-hidden />
              {t("wo.safetyShort")}
            </span>
          ) : null}
        </span>
      </span>
      <ChevronRight className="mf-row__chevron mf-mirror" size={20} aria-hidden />
    </button>
  );
}

/**
 * The permit types the plant's rules still require of a work order, by their reference-data name
 * (Données de référence › Types de permis; `lib/list-labels`, Arabic on an Arabic screen). The list
 * read does not carry them: they come from the work order's own read (`get_wo`,
 * `required_permits`), as on the desktop. Empty until read, and when the read fails (the banner
 * then says a permit is required, without naming a code).
 */
function useRequiredPermitNames(wo: WorkOrder): string[] {
  const { t, language } = useMobileT();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!wo.requires_permit) return undefined;
    let cancelled = false;
    getWo(wo.id)
      .then(({ wo: full }) => {
        if (cancelled) return;
        const required = (full.required_permits ?? []).filter((p) => p.state !== "cleared");
        setNames([...new Set(required.map((p) => permitTypeText(p, language, t)))]);
      })
      .catch((err: unknown) => {
        // Only a label: the banner still says a permit is required.
        toUserError(err, "wo.permits");
      });
    return () => {
      cancelled = true;
    };
  }, [wo.id, wo.requires_permit, language, t]);
  return names;
}

/** Read-only detail of one work order, with the safety requirements first. */
function WorkOrderDetail({ wo, onBack }: { wo: WorkOrder; onBack: () => void }) {
  const { t, language } = useMobileT();
  const equipment = [wo.asset_code, wo.asset_label].filter(Boolean).join(" — ");
  const planned = formatDateTime(wo.planned_start, language);
  const status = woStatusText(wo, t);
  const permitNames = useRequiredPermitNames(wo);
  const urgency = woUrgencyText(wo, language);
  const type = woTypeText(wo, language);
  return (
    <Screen
      title={wo.code}
      inlineTitle
      pushed
      withTabs
      leading={<BackButton label={t("wo.back")} onClick={onBack} />}
    >
      <div className="mf-detail-head">
        <h2 className="mf-detail-head__title">{wo.title}</h2>
        <div className="mf-detail-head__pills">
          {status ? <Pill dotColor={wo.status_color}>{status}</Pill> : null}
          {urgency ? <Pill dotColor={wo.urgency_color}>{urgency}</Pill> : null}
          {type ? <Pill>{type}</Pill> : null}
        </div>
      </div>

      {wo.requires_permit || wo.requires_shutdown ? (
        <Banner tone="safety" icon={<HardHat size={24} aria-hidden />} title={t("wo.safetyTitle")}>
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {wo.requires_permit ? (
              <li>
                {permitNames.length > 0
                  ? t("wo.permitRequiredType", { type: formatList(permitNames, language) })
                  : t("wo.permitRequired")}
              </li>
            ) : null}
            {wo.requires_shutdown ? <li>{t("wo.shutdownRequired")}</li> : null}
          </ul>
        </Banner>
      ) : null}

      <Section header={t("wo.details")}>
        <Row title={t("wo.equipment")} detail={equipment || t("wo.noEquipment")} />
        {planned ? <Row title={t("wo.plannedStart")} detail={planned} /> : null}
        {wo.expected_duration_hours != null ? (
          <Row
            title={t("wo.expectedDuration")}
            detail={t("wo.hours", { hours: formatHours(wo.expected_duration_hours, language) })}
          />
        ) : null}
        {wo.shift_class_label ? <Row title={t("wo.shift")} detail={wo.shift_class_label} /> : null}
      </Section>

      {wo.description ? (
        <Section header={t("wo.description")}>
          <div className="mf-row mf-data" style={{ whiteSpace: "pre-wrap" }}>
            {wo.description}
          </div>
        </Section>
      ) : null}

      <Banner tone="info" icon={<Info size={22} aria-hidden />} title={t("wo.executionSoonTitle")}>
        {t("wo.executionSoon")}
      </Banner>
    </Screen>
  );
}

/**
 * "My work orders": the work orders where the signed-in user is the primary responsible and that
 * are not closed yet. The engine filters (`list_wo`, `primary_responsible_id`, `not_closed_only`)
 * and applies the user's site scope; nothing is filtered here.
 */
export function WorkOrdersScreen({ userId, name }: { userId: number; name: string | null }) {
  const { t } = useMobileT();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [opened, setOpened] = useState<WorkOrder | null>(null);

  const { status } = useSyncStatus();

  // `background`: a sync just finished, so the list is replaced in place without the spinner.
  // Only the latest read may update the screen (an older or unmounted one is ignored).
  const latest = useRef(0);
  const run = useCallback(
    async (background = false) => {
      const request = ++latest.current;
      if (!background) setLoad({ kind: "loading" });
      try {
        const page = await listWos({
          primary_responsible_id: userId,
          not_closed_only: true,
          limit: PAGE_SIZE,
          offset: 0,
        });
        if (request === latest.current) {
          setLoad({ kind: "ok", items: page.items, total: page.total });
        }
      } catch (err) {
        if (request !== latest.current) return;
        const error = toUserError(err, "wo.list");
        // A failed background re-read keeps the list already on screen.
        setLoad((prev) => (background && prev.kind === "ok" ? prev : { kind: "error", error }));
      }
    },
    [userId],
  );

  useEffect(() => {
    void run();
    return () => {
      latest.current += 1;
    };
  }, [run]);

  useAfterBackgroundSync(status, () => void run(true));

  // Android Back on an opened work order returns to the list (it used to close the app).
  useBackStep(opened !== null, () => setOpened(null));

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [opened]);

  if (opened) return <WorkOrderDetail wo={opened} onBack={() => setOpened(null)} />;

  const heading =
    load.kind === "ok" && load.total > 0
      ? t("wo.total", { count: load.total })
      : name
        ? t("wo.hello", { name })
        : undefined;
  const subtitle = (
    <>
      {heading}
      <SyncFreshness status={status} />
    </>
  );

  return (
    <Screen
      title={t("wo.title")}
      subtitle={subtitle}
      withTabs
      trailing={
        <NavButton
          label={t("common.refresh")}
          icon={<RefreshCw size={22} aria-hidden />}
          onClick={() => void run()}
          disabled={load.kind === "loading"}
        />
      }
    >
      <SyncProblemBanner />
      {load.kind === "loading" ? <Progress text={t("common.loading")} /> : null}
      {load.kind === "error" ? <ErrorBanner error={load.error} onRetry={() => void run()} /> : null}
      {load.kind === "ok" && load.items.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck size={36} aria-hidden />}
          tone="green"
          title={t("wo.emptyTitle")}
          text={t("wo.empty")}
        />
      ) : null}
      {load.kind === "ok" && load.items.length > 0 ? (
        <Section list label={t("wo.title")}>
          {load.items.map((wo) => (
            <li key={wo.id}>
              <WorkOrderRow wo={wo} onOpen={() => setOpened(wo)} />
            </li>
          ))}
        </Section>
      ) : null}
    </Screen>
  );
}
