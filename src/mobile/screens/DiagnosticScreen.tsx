import {
  Activity,
  AlertTriangle,
  CalendarClock,
  CloudUpload,
  GitMerge,
  ImageOff,
  ImageUp,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { runSyncNow } from "@/services/sync-service";

import { KNOWN_BLOCKERS } from "../components/SyncStatus";
import { useNow, useSyncStatus } from "../hooks/use-sync-status";
import { useMobileT } from "../i18n";
import { formatRelativeTime } from "../lib/format";
import { type UserError, toUserError } from "../lib/user-error";
import { getPhoneRemovalStatus } from "../services/enrolment";
import { ErrorBanner } from "../ui/feedback";
import { Actions, BackButton, Banner, Button, Progress, Row, Screen, Section } from "../ui/kit";

/**
 * Settings › Diagnostic, for IT support: the sync worker's state and counters, the last exchange,
 * the last error and where the phone's removal check stands. The technician sees only the header
 * icon and its plain-words sheet (`components/SyncStatus`); sync itself stays automatic.
 */
export function DiagnosticScreen({ onBack }: { onBack: () => void }) {
  const { t, language } = useMobileT();
  const now = useNow();
  const { status, error: statusError, refresh } = useSyncStatus();
  const [runError, setRunError] = useState<UserError | null>(null);
  const [starting, setStarting] = useState(false);
  const [removal, setRemoval] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPhoneRemovalStatus()
      .then((r) => {
        if (cancelled) return;
        setRemoval(
          r.phase === "none" || r.kind === null
            ? t("diagnostic.removalNone")
            : t(`removal.title.${r.kind}`),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) setRemoval(null);
        toUserError(err, "diagnostic.removal");
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  async function onSyncNow() {
    setStarting(true);
    setRunError(null);
    try {
      await runSyncNow();
    } catch (err) {
      setRunError(toUserError(err, "sync.run"));
    } finally {
      setStarting(false);
    }
  }

  const running = starting || status?.state === "running";
  const lastRaw = status?.last_error ?? null;
  const lastError = useMemo(
    () => (lastRaw ? toUserError(lastRaw, "sync.last_error") : null),
    [lastRaw],
  );
  const never = t("sync.never");
  const lastSuccess = status
    ? (formatRelativeTime(status.last_success_at, now, language, t) ?? never)
    : never;
  const lastAttempt = status
    ? (formatRelativeTime(status.last_attempt_at, now, language, t) ?? never)
    : never;

  return (
    <Screen
      title={t("diagnostic.title")}
      inlineTitle
      pushed
      withTabs
      leading={<BackButton label={t("settings.title")} onClick={onBack} />}
    >
      {statusError ? <ErrorBanner error={statusError} onRetry={() => void refresh()} /> : null}
      {status === null && !statusError ? <Progress text={t("common.loading")} /> : null}
      {status?.blocker ? (
        <Banner
          tone="warning"
          icon={<AlertTriangle size={22} aria-hidden />}
          title={t("sync.blockedTitle")}
        >
          {KNOWN_BLOCKERS.includes(status.blocker)
            ? t(`sync.blockers.${status.blocker}`)
            : t("sync.blockers.other")}
        </Banner>
      ) : null}
      {status ? (
        <Section header={t("sync.title")} footer={t("diagnostic.forSupport")}>
          <Row
            icon={<Activity aria-hidden />}
            title={t("diagnostic.state")}
            detail={t(`sync.state.${status.state}`)}
          />
          <Row
            icon={<CalendarClock aria-hidden />}
            iconColor="var(--mf-green)"
            title={t("diagnostic.lastSuccess")}
            detail={lastSuccess}
          />
          <Row
            icon={<RefreshCw aria-hidden />}
            iconColor="var(--mf-label-3)"
            title={t("diagnostic.lastExchange")}
            detail={lastAttempt}
          />
          <Row
            icon={<CloudUpload aria-hidden />}
            title={t("sync.pending")}
            detail={status.pending_outbox_count}
          />
          <Row
            icon={<GitMerge aria-hidden />}
            iconColor="var(--mf-orange)"
            title={t("sync.conflicts")}
            detail={status.unresolved_conflict_count}
          />
          <Row
            icon={<XCircle aria-hidden />}
            iconColor="var(--mf-red)"
            title={t("sync.deadLetter")}
            detail={status.dead_letter_outbox_count}
          />
          <Row
            icon={<ImageUp aria-hidden />}
            title={t("diagnostic.photosPending")}
            detail={status.media_pending_count}
          />
          <Row
            icon={<ImageOff aria-hidden />}
            iconColor="var(--mf-red)"
            title={t("diagnostic.photosFailed")}
            detail={status.media_failed_count}
          />
          <Row
            icon={<ShieldCheck aria-hidden />}
            iconColor="var(--mf-tile-navy)"
            title={t("diagnostic.removal")}
            detail={removal ?? "—"}
          />
        </Section>
      ) : null}
      {lastError && status?.state !== "idle" ? <ErrorBanner error={lastError} /> : null}
      {runError ? <ErrorBanner error={runError} /> : null}
      <Actions>
        <Button disabled={running} onClick={() => void onSyncNow()}>
          <RefreshCw size={20} aria-hidden />
          {running ? t("sync.syncing") : t("sync.now")}
        </Button>
      </Actions>
    </Screen>
  );
}
