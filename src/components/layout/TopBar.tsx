import {
  AlertCircle,
  Clock,
  Cloud,
  LogOut,
  Mail,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  User,
  UserCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { Guidance } from "@/components/guidance/Guidance";
import { UserQuickSettings } from "@/components/layout/UserQuickSettings";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { OPEN_SYNC_CENTER_EVENT } from "@/components/notifications/notification-links";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { SyncCenterModal } from "@/components/sync/SyncCenterModal";
import { useDeviceTrustStatus } from "@/hooks/use-device-trust-status";
import { useMessageToasts } from "@/hooks/use-message-toasts";
import { usePermissions } from "@/hooks/use-permissions";
import { useSession } from "@/hooks/use-session";
import { isBlockingGateActive } from "@/lib/blocking-gate";
import { useAppStore } from "@/store/app-store";
import { MESSAGES_BUTTON_ID, useMessagingUiStore } from "@/stores/messaging-ui-store";
import { useSyncOrchestratorStore } from "@/stores/sync-orchestrator-store";
import type { DeviceTrustStatus } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

/** How often the Messages button asks for the unread count. */
const MESSAGE_POLL_MS = 30_000;

export function TopBar() {
  const { t } = useTranslation("shell");
  const syncStatus = useAppStore((s) => s.syncStatus);
  const syncErrorMessage = syncStatus.errorMessage;
  const isOnline = useAppStore((s) => s.isOnline);
  const displayName = useAppStore((s) => s.currentUserDisplayName);
  const { info: sessionInfo, logout: sessionLogout } = useSession();
  const deviceTrust = useDeviceTrustStatus();

  const navigate = useNavigate();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [syncCenterOpen, setSyncCenterOpen] = useState(false);
  // The sync centre lists conflicts and history (`sync.view`): without it there is no button, and
  // the store does not refresh that list in the background either.
  const { can, isLoading: permissionsLoading } = usePermissions();
  // During a reload the last known rights stay in the context: the store keeps its answer meanwhile.
  const canViewSync = can(P.SYNC_VIEW);
  const setCanViewSync = useSyncOrchestratorStore((s) => s.setCanViewSync);
  useEffect(() => {
    if (!permissionsLoading) setCanViewSync(canViewSync);
  }, [canViewSync, permissionsLoading, setCanViewSync]);
  const syncConflicts = useSyncOrchestratorStore((s) => s.conflictInbox.length);
  const rejectedOutbox = useSyncOrchestratorStore((s) => s.rejectedOutboxCount);
  const syncNeedsAttention = syncConflicts > 0 || rejectedOutbox > 0;
  const userMenuRef = useRef<HTMLDivElement>(null);

  // Messages button: shown with `msg.use`; the unread count is asked every 30 s and again after
  // the drawer marks something read.
  const canUseMessages = can(P.MSG_USE);
  const unreadMessages = useMessagingUiStore((s) => s.unreadCount);
  const refreshUnread = useMessagingUiStore((s) => s.refreshUnread);
  const resetUnread = useMessagingUiStore((s) => s.resetUnread);
  const toggleMessages = useMessagingUiStore((s) => s.toggleDrawer);
  const messagesOpen = useMessagingUiStore((s) => s.open);
  useEffect(() => {
    if (!canUseMessages) {
      resetUnread();
      return;
    }
    void refreshUnread();
    const id = window.setInterval(() => void refreshUnread(), MESSAGE_POLL_MS);
    return () => window.clearInterval(id);
  }, [canUseMessages, refreshUnread, resetUnread]);
  // A desktop toast for each new message of a conversation not muted (author and subject only).
  useMessageToasts(canUseMessages);

  // A synchronisation-conflict notification opens the sync center (`notification-links`).
  useEffect(() => {
    if (!canViewSync) return;
    const open = () => setSyncCenterOpen(true);
    window.addEventListener(OPEN_SYNC_CENTER_EVENT, open);
    return () => window.removeEventListener(OPEN_SYNC_CENTER_EVENT, open);
  }, [canViewSync]);

  // Ctrl+K / ⌘K global shortcut for command palette
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Nothing opens under a blocking screen (forced lock removal acknowledgement).
      if (isBlockingGateActive()) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    }
    if (userMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [userMenuOpen]);

  const handleLogout = useCallback(async () => {
    setUserMenuOpen(false);
    try {
      // The session store also clears the permission cache and the session state.
      await sessionLogout();
    } finally {
      navigate("/login", { replace: true });
    }
  }, [navigate, sessionLogout]);

  return (
    // Top of the page canvas (the menu toggle and the logo live in the menu rail).
    <header
      className="relative z-30 flex h-f55 shrink-0 items-end gap-f8 px-f21"
      data-tauri-drag-region
    >
      {/* Search — opens command palette */}
      <div className="flex-1 hidden md:flex items-center">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          aria-keyshortcuts="Control+K"
          data-guide="home-search"
          className="flex h-f34 w-[330px] max-w-full items-center gap-f8 rounded-control bg-surface-1
                     pl-f13 pr-f8 text-sm text-text-muted shadow-soft transition-shadow duration-fast
                     hover:shadow-card focus-visible:outline-none focus-visible:ring-2
                     focus-visible:ring-ring"
        >
          <Search className="size-f13 shrink-0" aria-hidden />
          <span className="truncate">{t("commandPalette.open")}</span>
          <kbd className="ms-auto inline-flex h-f21 items-center rounded-chip border border-surface-border bg-surface-2 px-f5 font-mono text-xs">
            Ctrl K
          </kbd>
        </button>
      </div>
      <CommandPalette open={commandPaletteOpen} onOpenChange={setCommandPaletteOpen} />

      {/* Right controls */}
      <div className="ml-auto flex items-center gap-f8">
        {/* Sync status indicator */}
        <SyncIndicator
          state={syncStatus.state}
          isOnline={isOnline}
          errorMessage={syncErrorMessage}
        />

        {canViewSync ? (
          <>
            <button
              type="button"
              onClick={() => setSyncCenterOpen(true)}
              title={t("sync.syncCenter")}
              className={`relative flex h-f34 w-f34 items-center justify-center rounded-control bg-surface-1 text-text-secondary shadow-soft transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${syncNeedsAttention ? "text-status-danger" : ""}`}
              aria-label={t("sync.syncCenter")}
            >
              <Cloud
                className={`size-f21 ${syncNeedsAttention ? "animate-pulse drop-shadow-[0_0_6px_rgba(239,68,68,0.85)]" : ""}`}
              />
              {syncNeedsAttention ? (
                <span className="absolute right-f5 top-f5 h-f8 w-f8 rounded-full bg-status-danger ring-2 ring-surface-1" />
              ) : null}
            </button>
            <SyncCenterModal open={syncCenterOpen} onOpenChange={setSyncCenterOpen} />
          </>
        ) : null}

        {canUseMessages ? (
          <button
            type="button"
            id={MESSAGES_BUTTON_ID}
            onClick={toggleMessages}
            title={t("messages.open")}
            aria-label={t("messages.aria", { count: unreadMessages })}
            aria-expanded={messagesOpen}
            className="relative flex h-f34 w-f34 items-center justify-center rounded-control bg-surface-1 text-text-secondary shadow-soft transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Mail className="size-f21" aria-hidden />
            {unreadMessages > 0 ? (
              <span className="absolute -right-f3 -top-f3 flex h-f13 min-w-f13 items-center justify-center rounded-chip bg-accent px-f3 font-mono text-2xs font-semibold leading-none text-brand-navy">
                {unreadMessages > 99 ? "99+" : unreadMessages}
              </span>
            ) : null}
          </button>
        ) : null}

        {/* Notification bell */}
        <NotificationBell />

        {/* "?": help, first steps, tour of the open screen */}
        <Guidance />

        {/* User menu */}
        <div ref={userMenuRef} className="relative">
          <button
            onClick={() => setUserMenuOpen((v) => !v)}
            data-guide="home-account"
            aria-label={displayName ?? t("user.menu")}
            aria-expanded={userMenuOpen}
            aria-haspopup="true"
            className="flex h-f34 items-center gap-f8 rounded-control pr-f8 transition-colors
                       hover:bg-surface-1 focus-visible:outline-none focus-visible:ring-2
                       focus-visible:ring-ring"
          >
            <div
              className="flex size-f34 shrink-0 items-center justify-center rounded-control
                         bg-gradient-to-br from-primary to-brand-navy text-sm font-bold text-white"
            >
              {displayName ? displayName.charAt(0).toUpperCase() : <User className="size-f21" />}
            </div>
            {displayName && (
              <span className="hidden lg:inline text-sm font-semibold text-text-primary max-w-40 truncate">
                {displayName}
              </span>
            )}
          </button>

          {/* Dropdown */}
          {userMenuOpen && (
            <div
              className="absolute right-0 top-full mt-f8 w-60 overflow-hidden rounded-card border
                         border-surface-border bg-surface-1 py-f5 shadow-panel z-50"
              role="menu"
            >
              {displayName && (
                <div
                  className="px-f13 py-f8 text-sm font-medium text-text-primary
                                border-b border-surface-border truncate"
                >
                  {displayName}
                </div>
              )}
              {/* Session & device trust info */}
              <div className="px-f13 py-f8 space-y-f5 border-b border-surface-border">
                <SessionTimeIndicator expiresAt={sessionInfo?.expires_at ?? null} />
                <DeviceTrustBadge status={deviceTrust} />
              </div>
              <UserQuickSettings />
              <Link
                to="/settings?tab=profile"
                onClick={() => setUserMenuOpen(false)}
                className="flex items-center gap-f8 px-f13 py-f8 text-sm text-text-secondary
                           hover:bg-surface-2 transition-colors"
                role="menuitem"
              >
                <UserCircle className="h-f13 w-f13" />
                {t("user.profile")}
              </Link>
              <Link
                to="/settings"
                onClick={() => setUserMenuOpen(false)}
                className="flex items-center gap-f8 px-f13 py-f8 text-sm text-text-secondary
                           hover:bg-surface-2 transition-colors"
                role="menuitem"
              >
                <Settings className="h-f13 w-f13" />
                {t("user.settings")}
              </Link>
              <div className="border-t border-surface-border my-f5" />
              <button
                onClick={handleLogout}
                className="flex w-full items-center gap-f8 px-f13 py-f8 text-sm
                           text-status-danger hover:bg-surface-2 transition-colors"
                role="menuitem"
              >
                <LogOut className="h-f13 w-f13" />
                {t("user.logout")}
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function SyncIndicator({
  state,
  isOnline,
  errorMessage,
}: {
  state: string;
  isOnline: boolean;
  errorMessage: string | null;
}) {
  const { t } = useTranslation("shell");

  const errorDetailTitle =
    state === "error" && errorMessage?.trim()
      ? `${t("sync.error")}: ${errorMessage}`
      : t("sync.error");

  if (!isOnline) {
    return (
      <span
        className="flex items-center gap-f5 rounded-control px-f8 py-f5 text-xs
                   bg-status-warning/10 text-status-warning"
        title={t("sync.offlineChangesSaved")}
      >
        <AlertCircle className="h-f13 w-f13" />
        <span className="hidden sm:inline">{t("sync.offline")}</span>
      </span>
    );
  }

  if (state === "running") {
    return (
      <span
        className="flex items-center gap-f5 rounded-control px-f8 py-f5 text-xs
                   text-text-secondary"
        title={t("sync.syncing")}
      >
        <RefreshCw className="h-f13 w-f13 animate-spin-slow" />
        <span className="hidden sm:inline">{t("sync.syncing")}</span>
      </span>
    );
  }

  if (state === "degraded") {
    return (
      <span
        className="flex items-center gap-f5 rounded-control px-f8 py-f5 text-xs
                   bg-status-warning/10 text-status-warning"
        title={t("sync.indicator.degradedTitle")}
      >
        <AlertCircle className="h-f13 w-f13" />
        <span className="hidden sm:inline">{t("sync.indicator.degraded")}</span>
      </span>
    );
  }

  if (state === "blocked" || state === "paused") {
    return (
      <span
        className="flex items-center gap-f5 rounded-control px-f8 py-f5 text-xs
                   bg-status-warning/10 text-status-warning"
        title={
          state === "paused" ? t("sync.indicator.pausedTitle") : t("sync.indicator.blockedTitle")
        }
      >
        <AlertCircle className="h-f13 w-f13" />
        <span className="hidden sm:inline">
          {state === "paused" ? t("sync.indicator.paused") : t("sync.indicator.blocked")}
        </span>
      </span>
    );
  }

  if (state === "error") {
    return (
      <span
        className="flex items-center gap-f5 rounded-control px-f8 py-f5 text-xs
                   bg-status-danger/10 text-status-danger max-w-[min(28rem,55vw)]"
        title={errorDetailTitle}
      >
        <AlertCircle className="h-f13 w-f13 shrink-0" />
        <span className="hidden sm:inline truncate">{t("sync.error")}</span>
      </span>
    );
  }

  if (state === "scheduled") {
    return (
      <span
        className="flex items-center gap-f5 rounded-control px-f8 py-f5 text-xs text-text-muted"
        title={t("sync.indicator.scheduled")}
      >
        <Clock className="h-f13 w-f13" />
        <span className="hidden sm:inline">{t("sync.indicator.scheduled")}</span>
      </span>
    );
  }

  return null;
}

/* ── Session time remaining ───────────────────────────────────────────── */

function SessionTimeIndicator({ expiresAt }: { expiresAt: string | null }) {
  const { t } = useTranslation("shell");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!expiresAt) return;
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [expiresAt]);

  const label = useMemo(() => {
    if (!expiresAt) return null;
    const diff = new Date(expiresAt).getTime() - now;
    if (diff <= 0) return t("session.expired");
    const mins = Math.ceil(diff / 60_000);
    return t("session.timeRemaining", { minutes: mins });
  }, [expiresAt, now, t]);

  if (!label) return null;

  return (
    <span className="flex items-center gap-f5 text-xs text-text-muted">
      <Clock className="h-f13 w-f13" />
      {label}
    </span>
  );
}

/* ── Device trust badge ───────────────────────────────────────────────── */

function DeviceTrustBadge({ status }: { status: DeviceTrustStatus }) {
  const { t } = useTranslation("shell");

  // Same canonical label as License Enforcement (`trust_state` from trusted_devices).
  if (status.trust_state === "trusted") {
    return (
      <span className="flex items-center gap-f5 text-xs text-status-success">
        <Shield className="h-f13 w-f13" />
        {t("device.trusted")}
      </span>
    );
  }

  if (status.trust_state === "revoked") {
    return (
      <span className="flex items-center gap-f5 text-xs text-status-danger">
        <ShieldAlert className="h-f13 w-f13" />
        {t("device.untrusted")}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-f5 text-xs text-status-warning">
      <ShieldAlert className="h-f13 w-f13" />
      {t("device.untrusted")}
    </span>
  );
}
