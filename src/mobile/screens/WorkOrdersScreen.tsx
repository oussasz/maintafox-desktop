import {
  BellRing,
  CalendarClock,
  Camera,
  ChevronRight,
  ClipboardCheck,
  Clock,
  HardHat,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { listWos } from "@/services/wo-service";
import type { WorkOrder } from "@shared/ipc-types";

import { NotificationQuestion } from "../components/NotificationQuestion";
import { PasswordConfirmationBanner } from "../components/PasswordConfirmation";
import { KeptEntriesSection, RefusedChangeBanner } from "../components/RefusedChanges";
import { SyncFreshness } from "../components/SyncFreshness";
import { SyncProblemBanner } from "../components/SyncStatus";
import { useRefusedChanges } from "../hooks/use-refused-changes";
import { useAfterBackgroundSync, useNow, useSyncStatus } from "../hooks/use-sync-status";
import { useMobileT } from "../i18n";
import { useBackStep } from "../lib/back-steps";
import { isolate } from "../lib/bidi";
import { formatList } from "../lib/format";
import { woUrgencyText } from "../lib/list-labels";
import { recordList, useNewOrders } from "../lib/new-orders";
import { notifyIfHidden } from "../lib/phone-notify";
import { groupWorkOrders, plannedSlot, shiftText } from "../lib/schedule";
import { useWoPhotos } from "../lib/unsent-photos";
import { type UserError, toUserError } from "../lib/user-error";
import { woStatusText } from "../lib/wo-status";
import { ErrorBanner } from "../ui/feedback";
import { Banner, EmptyState, NavButton, Pill, Progress, Row, Screen, Section } from "../ui/kit";

import { WorkOrderDetail } from "./wo/WorkOrderDetail";

/** How many work orders the list asks for in one page. */
const PAGE_SIZE = 50;

type Load =
  | { kind: "loading" }
  | { kind: "error"; error: UserError }
  | { kind: "ok"; items: WorkOrder[]; total: number; late: ReadonlySet<number> };

function WorkOrderRow({
  wo,
  isNew,
  now,
  onOpen,
}: {
  wo: WorkOrder;
  isNew: boolean;
  now: number;
  onOpen: () => void;
}) {
  const { t, language } = useMobileT();
  const equipment = wo.asset_label ?? wo.asset_code ?? null;
  const planned = plannedSlot(wo, language, t, now);
  const shift = shiftText(wo, t);
  const status = woStatusText(wo, t);
  const urgency = woUrgencyText(wo, language);
  return (
    <button type="button" className="mf-wo" onClick={onOpen}>
      <span className="mf-wo__main">
        <span className="mf-wo__top">
          <span className="mf-wo__code mf-ltr">{wo.code}</span>
          {isNew ? <Pill tone="tint">{t("wo.new.mark")}</Pill> : null}
          {status ? <Pill dotColor={wo.status_color}>{status}</Pill> : null}
        </span>
        <span className="mf-wo__title">{wo.title}</span>
        <span className="mf-wo__meta">
          <span>
            <Wrench size={15} aria-hidden />
            {equipment ?? t("wo.noEquipment")}
          </span>
          {planned ? (
            <span className="mf-wo__when">
              <CalendarClock size={15} aria-hidden />
              {planned}
            </span>
          ) : null}
          {shift ? (
            <span>
              <Clock size={15} aria-hidden />
              {shift}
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
 * "My work orders": the work orders where the signed-in user is the primary responsible and that
 * are not closed yet. The engine filters (`list_wo`, `primary_responsible_id`, `not_closed_only`)
 * and applies the user's site scope; nothing is filtered here.
 */
export function WorkOrdersScreen({
  userId,
  name,
  active = true,
}: {
  userId: number;
  name: string | null;
  /** The tab is on screen: the list is read again when it comes back. */
  active?: boolean;
}) {
  const { t, language } = useMobileT();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [opened, setOpened] = useState<WorkOrder | null>(null);

  const { status } = useSyncStatus();
  const refused = useRefusedChanges(status, active && opened === null);

  // `background`: a sync just finished, so the list is replaced in place without the spinner.
  // Only the latest read may update the screen (an older or unmounted one is ignored).
  const latest = useRef(0);
  const run = useCallback(
    async (background = false) => {
      const request = ++latest.current;
      if (!background) setLoad({ kind: "loading" });
      try {
        const mine = {
          primary_responsible_id: userId,
          not_closed_only: true,
          limit: PAGE_SIZE,
          offset: 0,
        };
        // Which of them are late is the engine's rule (`overdue_only`).
        const [page, overdue] = await Promise.all([
          listWos(mine),
          listWos({ ...mine, overdue_only: true }),
        ]);
        if (request === latest.current) {
          // Late work orders beyond the first page are added to it: none is left out.
          const shown = new Set(page.items.map((wo) => wo.id));
          const items = [...page.items, ...overdue.items.filter((wo) => !shown.has(wo.id))];
          const late = new Set(overdue.items.map((wo) => wo.id));
          setLoad({ kind: "ok", items, total: page.total, late });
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
  // Back on the tab: work started from an equipment card shows at once.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) void run(true);
    wasActive.current = active;
  }, [active, run]);
  const now = useNow();
  const waitingPhotos = useWoPhotos();

  // What arrived since the person last looked: marked in the list, announced once by the phone when
  // the app is not on screen.
  const newCodes = useNewOrders(userId);
  useEffect(() => {
    if (load.kind !== "ok") return;
    const arrived = recordList(
      userId,
      load.items.map((wo) => wo.code),
    );
    if (arrived.length === 0) return;
    void notifyIfHidden(
      arrived.length === 1 ? t("wo.new.notifyOne") : t("wo.new.notifyMany"),
      formatList(arrived.map(isolate), language),
    );
  }, [load, userId, t, language]);

  // Android Back on an opened work order returns to the list (it used to close the app).
  useBackStep(opened !== null, () => {
    setOpened(null);
    void run(true);
  });

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [opened]);

  if (opened) {
    return (
      <WorkOrderDetail
        active={active}
        wo={opened}
        userId={userId}
        onBack={() => {
          setOpened(null);
          void run(true);
        }}
      />
    );
  }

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
      <PasswordConfirmationBanner />
      <SyncProblemBanner />
      <NotificationQuestion />
      {newCodes.size > 0 ? (
        <Banner
          tone="info"
          icon={<BellRing size={20} aria-hidden />}
          title={t("wo.new.banner", { count: newCodes.size })}
        />
      ) : null}
      {refused.changes
        .filter((change) => change.current && !change.read)
        .map((change) => (
          <RefusedChangeBanner key={change.id} change={change} onRead={refused.markRead} />
        ))}
      {refused.error ? <ErrorBanner error={refused.error} /> : null}
      <KeptEntriesSection changes={refused.changes} />
      {/* Opened from what was kept: a work order closed meanwhile is no longer in the list. */}
      {waitingPhotos.length > 0 ? (
        <Section list>
          {waitingPhotos.map(({ wo }) => (
            <li key={wo.id}>
              <Row
                icon={<Camera aria-hidden />}
                title={t("photo.pending")}
                subtitle={<span className="mf-ltr">{wo.code}</span>}
                tone="tint"
                chevron
                onClick={() => setOpened(wo)}
              />
            </li>
          ))}
        </Section>
      ) : null}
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
      {load.kind === "ok"
        ? groupWorkOrders(load.items, load.late, now).map(({ group, items }) => (
            <Section key={group} list header={t(`wo.groups.${group}`)}>
              {items.map((wo) => (
                <li key={wo.id}>
                  <WorkOrderRow
                    wo={wo}
                    isNew={newCodes.has(wo.code)}
                    now={now}
                    onOpen={() => setOpened(wo)}
                  />
                </li>
              ))}
            </Section>
          ))
        : null}
    </Screen>
  );
}
