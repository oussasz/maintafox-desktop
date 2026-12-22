import { AlertTriangle, ClipboardList, History, MapPin, MessageSquareWarning } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { isRetiredStatus, statusTone } from "@/components/assets/asset-tones";
import { knownDiStatusKey } from "@/components/di/status-meta";
import type { Tone as StatusTone } from "@/design-system/tone";
import type { AssetSearchResult, WorkOrder } from "@shared/ipc-types";

import { useAfterBackgroundSync, useSyncStatus } from "../../hooks/use-sync-status";
import { useMobileT } from "../../i18n";
import {
  criticalityText,
  historyTitle,
  readAsset,
  readCatalog,
  readHistory,
  readOpenRequests,
  readOpenWorkOrders,
  statusText,
} from "../../lib/equipment";
import { formatDateTime } from "../../lib/format";
import { type UserError, toUserError } from "../../lib/user-error";
import { woStatusText } from "../../lib/wo-status";
import { ErrorBanner } from "../../ui/feedback";
import {
  Actions,
  BackButton,
  Banner,
  Button,
  Pill,
  Progress,
  Row,
  Screen,
  Section,
  type Tone,
} from "../../ui/kit";

const PILL_TONE: Partial<Record<StatusTone, Tone>> = {
  success: "green",
  warning: "orange",
  danger: "red",
  info: "tint",
};

interface Part<T> {
  data: T | null;
  error: UserError | null;
  retry: () => void;
}

/**
 * One part of the card, read again when `version` changes. A re-read that fails keeps what is on
 * screen. `read` must be stable (one per equipment).
 */
function usePart<T>(read: () => Promise<T>, version: number): Part<T> {
  const [state, setState] = useState<{ data: T | null; error: UserError | null }>({
    data: null,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    read()
      .then((data) => {
        if (!cancelled) setState({ data, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const error = toUserError(err, "scan.card");
        setState((prev) => (prev.data === null ? { data: null, error } : prev));
      });
    return () => {
      cancelled = true;
    };
  }, [read, version, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

/** A list of the card: its own loading, refusal and empty sentence. */
function CardList<T>({
  header,
  part,
  empty,
  footer,
  rows,
}: {
  header: string;
  part: Part<T>;
  empty: (data: T) => boolean;
  footer?: (data: T) => string | null;
  rows: (data: T) => React.ReactNode;
}) {
  const { t } = useMobileT();
  if (part.error) return <ErrorBanner error={part.error} onRetry={part.retry} />;
  if (part.data === null) return <Progress text={t("common.loading")} />;
  const note = footer?.(part.data);
  return (
    <Section header={header} {...(note ? { footer: note } : {})}>
      {empty(part.data) ? <Row title={t("asset.none")} /> : rows(part.data)}
    </Section>
  );
}

/**
 * The card of a scanned (or searched) machine: what it is, where, its state, what is already open
 * on it and what was last done, so nothing is reported twice. Read only; the actions are "open a
 * work order" and "report a fault".
 */
export function EquipmentCard({
  equipment,
  active,
  onBack,
  onOpenWorkOrder,
  onReportFault,
}: {
  equipment: AssetSearchResult;
  /** On screen: the card is read again each time it comes back. */
  active: boolean;
  onBack: () => void;
  onOpenWorkOrder: (wo: WorkOrder) => void;
  onReportFault: () => void;
}) {
  const { t, language } = useMobileT();
  const { status: sync } = useSyncStatus();
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((n) => n + 1), []);
  useAfterBackgroundSync(sync, refresh);
  useEffect(() => {
    if (active) refresh();
  }, [active, refresh]);

  const id = equipment.id;
  const asset = usePart(
    useCallback(() => readAsset(id), [id]),
    version,
  );
  const catalog = usePart(useCallback(readCatalog, []), version);
  const workOrders = usePart(
    useCallback(() => readOpenWorkOrders(id), [id]),
    version,
  );
  const requests = usePart(
    useCallback(() => readOpenRequests(id), [id]),
    version,
  );
  const history = usePart(
    useCallback(() => readHistory(id), [id]),
    version,
  );

  const location = equipment.org_path ?? equipment.org_node_name;
  const statusCode = asset.data?.status_code ?? equipment.status_code;
  const state = statusText(statusCode, catalog.data, t);
  const criticality = criticalityText(
    asset.data?.criticality_code ?? equipment.criticality_code,
    catalog.data,
    t,
  );
  const tone = PILL_TONE[statusTone(catalog.data, statusCode)] ?? "neutral";
  const identity = [
    ["asset.class", asset.data?.class_name ?? equipment.class_name],
    ["asset.family", asset.data?.family_name ?? equipment.family_name],
    ["asset.manufacturer", asset.data?.manufacturer],
    ["asset.model", asset.data?.model],
    ["asset.serial", asset.data?.serial_number],
  ].filter((row): row is [string, string] => Boolean(row[1]));
  const alreadyOpen = (workOrders.data?.total ?? 0) > 0 || (requests.data?.total ?? 0) > 0;
  // Under a list: what it does not show, so "none" is never read as more than it is.
  const notShown = (page: { items: unknown[]; total: number; someHidden: boolean }) =>
    [
      page.total > page.items.length
        ? t("asset.more", { count: page.total - page.items.length })
        : null,
      page.someHidden ? t("asset.someHidden") : null,
    ]
      .filter(Boolean)
      .join(" ") || null;

  return (
    <Screen
      title={t("asset.title")}
      inlineTitle
      pushed
      withTabs
      leading={<BackButton label={t("scan.title")} onClick={onBack} />}
    >
      <div className="mf-asset-card">
        <span className="mf-asset-card__code mf-ltr">{equipment.asset_code}</span>
        <h2 className="mf-asset-card__name">{asset.data?.asset_name ?? equipment.asset_name}</h2>
        <span className="mf-wo__meta">
          <span>
            <MapPin size={15} aria-hidden />
            {location ?? t("asset.noLocation")}
          </span>
        </span>
        <div className="mf-detail-head__pills">
          {state ? (
            <Pill tone={tone} dot>
              {state}
            </Pill>
          ) : null}
          {criticality ? <Pill>{t("asset.criticalityOf", { level: criticality })}</Pill> : null}
        </div>
      </div>

      {isRetiredStatus(catalog.data, statusCode) ? (
        <Banner tone="danger" icon={<AlertTriangle size={22} aria-hidden />}>
          {t("asset.retired")}
        </Banner>
      ) : null}
      {alreadyOpen ? (
        <Banner tone="warning" icon={<AlertTriangle size={22} aria-hidden />}>
          {t("asset.alreadyOpen")}
        </Banner>
      ) : null}
      <Actions>
        <Button variant="attention" onClick={onReportFault}>
          <AlertTriangle size={20} aria-hidden />
          {t("asset.reportFault")}
        </Button>
      </Actions>

      <CardList
        header={t("asset.openWos")}
        part={workOrders}
        empty={(page) => page.items.length === 0}
        footer={notShown}
        rows={(page) =>
          page.items.map((wo) => {
            const woState = woStatusText(wo, t);
            return (
              <Row
                key={wo.id}
                icon={<ClipboardList aria-hidden />}
                title={wo.title}
                subtitle={
                  <>
                    <span className="mf-ltr">{wo.code}</span>
                    {woState ? ` · ${woState}` : null}
                  </>
                }
                chevron
                onClick={() => onOpenWorkOrder(wo)}
              />
            );
          })
        }
      />

      <CardList
        header={t("asset.openRequests")}
        part={requests}
        empty={(page) => page.items.length === 0}
        footer={notShown}
        rows={(page) =>
          page.items.map((di) => {
            const key = knownDiStatusKey(di.status);
            return (
              <Row
                key={di.id}
                icon={<MessageSquareWarning aria-hidden />}
                iconColor="var(--mf-orange)"
                title={di.title}
                subtitle={
                  <>
                    <span className="mf-ltr">{di.code}</span>
                    {key ? ` · ${t(`asset.diStatus.${key}`)}` : null}
                  </>
                }
              />
            );
          })
        }
      />

      <CardList
        header={t("asset.history")}
        part={history}
        empty={(events) => events.length === 0}
        rows={(events) =>
          events.map((event) => (
            <Row
              key={event.id}
              icon={<History aria-hidden />}
              iconColor="var(--mf-label-3)"
              title={historyTitle(event, t)}
              subtitle={formatDateTime(event.occurred_at, language)}
            />
          ))
        }
      />

      {identity.length > 0 ? (
        <Section header={t("asset.identity")}>
          {identity.map(([key, value]) => (
            <Row key={key} title={t(key)} subtitle={<span className="mf-data">{value}</span>} />
          ))}
        </Section>
      ) : null}
      {asset.error ? <ErrorBanner error={asset.error} onRetry={asset.retry} /> : null}
    </Screen>
  );
}
