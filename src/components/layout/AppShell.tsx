import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";

import { AdminRecoveryNotice } from "@/components/auth/AdminRecoveryNotice";
import { BuiltinAdminWarning } from "@/components/auth/BuiltinAdminWarning";
import { SingleAdministratorWarning } from "@/components/auth/SingleAdministratorWarning";
import { MessagingDrawer } from "@/components/messaging/MessagingDrawer";
import { SafetyRuleNotice } from "@/components/notifications/SafetyRuleNotice";
import { ForcedRemovalAcknowledgementGate } from "@/components/permits/ForcedRemovalAcknowledgementGate";
import { AppToastHost } from "@/components/shell/AppToastHost";
import { DatabaseRecoveryScreen } from "@/components/startup/DatabaseRecoveryScreen";
import { Button } from "@/components/ui/button";
import { LoadingScreen } from "@/components/ui/maintafox-loader";
import { UpdateBanner } from "@/components/updates/UpdateBanner";
import { PermissionContext } from "@/contexts/PermissionContext";
import { mfAuth } from "@/design-system/tokens";
import { useMainWindow } from "@/hooks/use-compact-auth-window";
import { useIdleLock } from "@/hooks/use-idle-lock";
import { useUpdateScheduler } from "@/hooks/use-updater";
import { defaultNavItems } from "@/navigation/nav-registry";
import { useAppStore } from "@/store/app-store";
import { useSessionStore } from "@/store/session-store";
import { useLocaleStore } from "@/stores/locale-store";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";
import { useSyncOrchestratorStore } from "@/stores/sync-orchestrator-store";
import { P } from "@shared/rbac/permissions.generated";

import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TopBar } from "./TopBar";

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const { t } = useTranslation("shell");
  const appStatus = useAppStore((s) => s.appStatus);
  const startupMsg = useAppStore((s) => s.startupMessage);
  const startupStalled = useAppStore((s) => s.startupStalled);
  const initializeSync = useSyncOrchestratorStore((s) => s.initialize);
  const shutdownSync = useSyncOrchestratorStore((s) => s.shutdown);
  const refreshCurrency = useLocaleStore((s) => s.refreshCurrency);
  const sessionAuthenticated = useSessionStore((s) => s.info?.is_authenticated === true);
  const sessionLocked = useSessionStore((s) => s.info?.is_locked === true);
  const sessionUserId = useSessionStore((s) => s.info?.user_id ?? null);
  const { pathname } = useLocation();
  // Full-screen messaging takes the whole page area (the page stays mounted, only hidden).
  // Read without throwing (no provider in some tests): without `msg.use` there is no drawer, so
  // the page must never be hidden for it.
  const permissions = useContext(PermissionContext);
  const canUseMessages = permissions?.can(P.MSG_USE) ?? false;
  const permissionsLoading = permissions?.isLoading ?? false;
  const messagingFullScreen = useMessagingUiStore((s) => s.open && s.fullScreen) && canUseMessages;
  const resetMessaging = useMessagingUiStore((s) => s.reset);
  // Another person signs in (or out): nothing of the previous user's drawer carries over.
  const lastUserId = useRef(sessionUserId);
  useEffect(() => {
    if (lastUserId.current !== sessionUserId) {
      lastUserId.current = sessionUserId;
      resetMessaging();
    }
  }, [sessionUserId, resetMessaging]);
  // The right was lost while the drawer was open: it closes and its state is dropped.
  useEffect(() => {
    if (permissions && !permissionsLoading && !canUseMessages) resetMessaging();
  }, [permissions, permissionsLoading, canUseMessages, resetMessaging]);
  // While the forced-removal acknowledgement screen is shown, the rest of the app is inert
  // (unreachable by mouse, keyboard and screen readers).
  const [gateActive, setGateActive] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    if (gateActive) {
      shell.setAttribute("inert", "");
      shell.setAttribute("aria-hidden", "true");
    } else {
      shell.removeAttribute("inert");
      shell.removeAttribute("aria-hidden");
    }
  }, [gateActive]);

  // Startup events are bridged to the app store in App (before sign-in). In-app update
  // checks run here once startup is complete: once now, then periodically.
  useUpdateScheduler(appStatus === "ready");

  useEffect(() => {
    initializeSync();
    return () => shutdownSync();
  }, [initializeSync, shutdownSync]);

  useEffect(() => {
    if (!sessionAuthenticated || sessionLocked) return;
    void refreshCurrency();
  }, [sessionAuthenticated, sessionLocked, refreshCurrency]);

  // Idle lock: real keyboard/mouse input keeps the session open; with none for the idle timeout
  // the lock screen shows, whatever background polls run.
  useIdleLock();
  useMainWindow();

  if (appStatus === "loading" && startupStalled) {
    return (
      <div className={mfAuth.startupShell} role="alert">
        <p className="text-title font-semibold text-text-primary">{t("startup.stalledTitle")}</p>
        <p className="text-sm text-text-secondary max-w-md">{t("startup.stalledBody")}</p>
        <Button className="mt-f8" onClick={() => window.location.reload()}>
          {t("startup.retry")}
        </Button>
      </div>
    );
  }

  if (appStatus === "loading") {
    return <LoadingScreen message={startupMsg || t("startup.loading")} />;
  }

  if (appStatus === "database_key_required") {
    return <DatabaseRecoveryScreen reason={startupMsg ?? ""} />;
  }

  if (appStatus === "error") {
    return (
      <div className={mfAuth.startupShell}>
        <p className="text-title font-semibold text-text-danger">{t("startup.errorTitle")}</p>
        <p className="text-sm text-text-secondary max-w-md">{startupMsg}</p>
        <Button className="mt-f8" onClick={() => window.location.reload()}>
          {t("startup.retry")}
        </Button>
      </div>
    );
  }

  return (
    <>
      {/* The app sits in a navy frame: the menu rail on the left and the page on a rounded canvas. */}
      <div
        ref={shellRef}
        className="flex h-screen overflow-hidden bg-frame"
        data-testid="app-shell"
      >
        <Sidebar items={defaultNavItems} />
        <div className="flex min-w-0 flex-1 flex-col py-f13 pr-f13">
          <div
            className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-frame bg-surface-0"
            data-testid="app-canvas"
          >
            <TopBar />
            {/* The messaging drawer sits beside the page, under the top bar (over it when narrow). */}
            <div className="relative flex min-h-0 flex-1">
              {/* Notices take their height from the page area below them, so only the page
                  scrolls; `main` itself scrolls only when they would leave it too little. */}
              <main
                className={
                  messagingFullScreen
                    ? "hidden"
                    : "flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
                }
              >
                <UpdateBanner />
                <BuiltinAdminWarning sessionUserId={sessionUserId} className="m-f13" />
                {/* Advice, not an alarm: on the home page only. */}
                {pathname === "/" ? (
                  <SingleAdministratorWarning sessionUserId={sessionUserId} className="m-f13" />
                ) : null}
                <AdminRecoveryNotice sessionUserId={sessionUserId} className="m-f13" />
                <SafetyRuleNotice sessionUserId={sessionUserId} className="m-f13" />
                <div className="min-h-[50%] flex-1 overflow-auto" data-testid="app-page">
                  {children}
                </div>
              </main>
              <MessagingDrawer />
            </div>
            <StatusBar />
          </div>
        </div>
        <AppToastHost />
      </div>
      {/* A lock of the signed-in worker taken off by a forced removal: acknowledged before anything else. */}
      {sessionAuthenticated && !sessionLocked ? (
        <ForcedRemovalAcknowledgementGate
          sessionUserId={sessionUserId}
          onActiveChange={setGateActive}
        />
      ) : null}
    </>
  );
}
