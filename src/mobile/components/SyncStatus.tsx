// The sync status of the field app, for a technician: one discreet icon in the header of every
// signed-in screen (synced / waiting / offline / problem), a short sheet in plain words with
// "Synchronise now", and a banner on "my work orders" only for what someone must act on. Sync
// itself stays automatic. The counters and the technical state are in Settings › Diagnostic, for
// IT support (owner decision 2026-12-04: no "Synchronisation" tab beside the field work).

import { AlertTriangle, Cloud, CloudAlert, CloudOff, CloudUpload, RefreshCw } from "lucide-react";
import { type ReactNode, createContext, useContext, useMemo, useState } from "react";

import { runSyncNow } from "@/services/sync-service";
import type { SyncWorkerStatus } from "@shared/ipc-types";

import { useNow, useSyncStatus } from "../hooks/use-sync-status";
import { useMobileT } from "../i18n";
import { useBackStep } from "../lib/back-steps";
import { formatRelativeTime } from "../lib/format";
import { type UserError, toUserError } from "../lib/user-error";
import { ErrorBanner } from "../ui/feedback";
import { HeaderStatusContext } from "../ui/header-status";
import { Actions, Banner, Button, NavButton, Section, Sheet } from "../ui/kit";

export type SyncHealth = "synced" | "waiting" | "offline" | "problem";

/** Blockers the engine reports (`SyncWorkerStatus.blocker`); others get the generic sentence. */
export const KNOWN_BLOCKERS = [
  "not_licensed",
  "not_activated",
  "offline_grace_expired",
  "activation_refused",
  "tenant_config_mismatch",
  "not_configured",
  "phone_removed",
  "enrolment_needed",
];

/** Items and photos the phone still has to send. */
export function waitingCount(status: SyncWorkerStatus): number {
  return status.pending_outbox_count + status.media_pending_count;
}

/**
 * The one state the header shows. "Synced" only when nothing waits and nothing went wrong (the
 * walk of 2026-12-04 found "up to date" above "2 waiting to be sent").
 */
export function syncHealth(status: SyncWorkerStatus): SyncHealth {
  if (
    status.blocker !== null ||
    status.state === "blocked" ||
    status.state === "error" ||
    status.dead_letter_outbox_count > 0 ||
    status.unresolved_conflict_count > 0 ||
    status.media_failed_count > 0
  ) {
    return "problem";
  }
  if (status.state === "offline") return "offline";
  if (
    waitingCount(status) > 0 ||
    status.state === "retrying" ||
    status.state === "paused" ||
    status.state === "starting"
  ) {
    return "waiting";
  }
  return "synced";
}

const HEALTH_ICON: Record<SyncHealth, ReactNode> = {
  synced: <Cloud size={22} aria-hidden />,
  waiting: <CloudUpload size={22} aria-hidden />,
  offline: <CloudOff size={22} aria-hidden />,
  problem: <CloudAlert size={22} aria-hidden />,
};

/** Whether this phone holds work the server does not have: waiting, refused or given up. */
function holdsUnsentWork(status: SyncWorkerStatus): boolean {
  return (
    waitingCount(status) + status.dead_letter_outbox_count + status.media_failed_count > 0 ||
    status.unresolved_conflict_count > 0
  );
}

/**
 * The blocker sentence in plain words. A phone to enrol again that holds unsent work is only told to
 * keep it. With nothing counted both cases are told: the count is the last cycle's, and
 * uninstalling cannot be undone.
 */
function blockerText(
  blocker: string,
  status: SyncWorkerStatus,
  t: (key: string) => string,
): string {
  if (blocker === "enrolment_needed" && holdsUnsentWork(status)) {
    return t("sync.blockers.enrolment_needed_unsent");
  }
  return KNOWN_BLOCKERS.includes(blocker)
    ? t(`sync.blockers.${blocker}`)
    : t("sync.blockers.other");
}

/** The sheet's sentences: what the technician needs to know, nothing technical. */
function plainLines(status: SyncWorkerStatus, health: SyncHealth, t: MobileTFn): string[] {
  const waiting = waitingCount(status);
  const lines: string[] = [];
  if (status.blocker) lines.push(blockerText(status.blocker, status, t));
  if (status.dead_letter_outbox_count > 0) {
    lines.push(t("syncStatus.rejected", { count: status.dead_letter_outbox_count }));
  }
  if (status.unresolved_conflict_count > 0) {
    lines.push(t("syncStatus.conflicts", { count: status.unresolved_conflict_count }));
  }
  if (status.media_failed_count > 0) {
    lines.push(t("syncStatus.photosFailed", { count: status.media_failed_count }));
  }
  if (status.state === "error" && !status.blocker) lines.push(t("syncStatus.failed"));
  // What waits first, then what happens to it ("3 en attente d'envoi", "Hors ligne — sera envoyé…").
  if (waiting > 0) lines.push(t("syncStatus.waitingCount", { count: waiting }));
  if (health === "offline") {
    lines.push(waiting > 0 ? t("syncStatus.offline") : t("syncStatus.offlineNothing"));
  }
  if (status.state === "starting" && health === "waiting") lines.push(t("syncStatus.starting"));
  if (health === "waiting" && waiting > 0) lines.push(t("syncStatus.automatic"));
  if (status.state === "retrying" && health === "waiting") lines.push(t("syncStatus.retrying"));
  if (status.state === "paused") lines.push(t("syncStatus.paused"));
  if (health === "synced") lines.push(t("syncStatus.allSent"));
  return lines;
}

type MobileTFn = (key: string, options?: Record<string, unknown>) => string;

type SyncStatusValue = {
  status: SyncWorkerStatus | null;
  health: SyncHealth | null;
  open: () => void;
};

const SyncStatusContext = createContext<SyncStatusValue | null>(null);

/** The sync status of the signed-in app, as the header icon, its sheet and the banner read it. */
export function useFieldSyncStatus(): SyncStatusValue | null {
  return useContext(SyncStatusContext);
}

/** The header icon: tap for the sheet. */
function SyncHeaderIcon() {
  const { t } = useMobileT();
  const value = useFieldSyncStatus();
  if (!value?.health) return null;
  return (
    <span className="mf-sync-icon" data-health={value.health}>
      <NavButton
        label={t("syncStatus.button", { state: t(`syncStatus.state.${value.health}`) })}
        icon={HEALTH_ICON[value.health]}
        onClick={value.open}
      />
    </span>
  );
}

/**
 * Provides the sync status to the signed-in screens: the header icon (through `Screen`), the
 * sheet, and the banner on "my work orders".
 */
export function SyncStatusProvider({ children }: { children: ReactNode }) {
  const { t, language } = useMobileT();
  const now = useNow();
  const { status } = useSyncStatus();
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [runError, setRunError] = useState<UserError | null>(null);
  // Android Back closes the sheet first.
  useBackStep(open, () => setOpen(false));

  const health = status ? syncHealth(status) : null;
  const value = useMemo<SyncStatusValue>(
    () => ({ status, health, open: () => setOpen(true) }),
    [status, health],
  );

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

  const last = status ? formatRelativeTime(status.last_success_at, now, language, t) : null;
  const running = starting || status?.state === "running";

  return (
    <SyncStatusContext.Provider value={value}>
      <HeaderStatusContext.Provider value={<SyncHeaderIcon />}>
        {children}
        <Sheet
          open={open}
          title={t("sync.title")}
          onClose={() => setOpen(false)}
          closeLabel={t("common.close")}
        >
          {status && health ? (
            <Section footer={last ? t("sync.freshness", { when: last }) : t("sync.never")}>
              <div className="mf-row mf-sync-sheet" data-health={health}>
                <span className="mf-sync-sheet__icon" aria-hidden>
                  {HEALTH_ICON[health]}
                </span>
                <span className="mf-row__main">
                  <span className="mf-row__title">{t(`syncStatus.state.${health}`)}</span>
                  {plainLines(status, health, t).map((line) => (
                    <span key={line} className="mf-row__subtitle">
                      {line}
                    </span>
                  ))}
                </span>
              </div>
            </Section>
          ) : null}
          {runError ? <ErrorBanner error={runError} /> : null}
          <Actions>
            <Button disabled={running} onClick={() => void onSyncNow()}>
              <RefreshCw size={20} aria-hidden />
              {running ? t("sync.syncing") : t("sync.now")}
            </Button>
          </Actions>
        </Sheet>
      </HeaderStatusContext.Provider>
    </SyncStatusContext.Provider>
  );
}

/**
 * What the technician must act on, in plain words, at the top of "my work orders": work the
 * server refused, or a sync the plant must unblock. Nothing for what only waits.
 */
export function SyncProblemBanner() {
  const { t } = useMobileT();
  const value = useFieldSyncStatus();
  const status = value?.status;
  if (!status) return null;
  if (status.dead_letter_outbox_count > 0) {
    return (
      <Banner
        tone="danger"
        icon={<AlertTriangle size={22} aria-hidden />}
        title={t("syncStatus.rejectedTitle")}
      >
        {t("syncStatus.rejected", { count: status.dead_letter_outbox_count })}
      </Banner>
    );
  }
  if (status.blocker && status.blocker !== "phone_removed") {
    return (
      <Banner
        tone="warning"
        icon={<AlertTriangle size={22} aria-hidden />}
        title={t("sync.blockedTitle")}
      >
        {blockerText(status.blocker, status, t)}
      </Banner>
    );
  }
  return null;
}
