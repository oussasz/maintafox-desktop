import { AlertTriangle, ClipboardList, KeyRound, ScanLine, Settings } from "lucide-react";
import { useState } from "react";

import { logout } from "@/services/auth-service";
import type { SessionInfo } from "@shared/ipc-types";

import { SyncStatusProvider } from "../components/SyncStatus";
import { useMobileT } from "../i18n";
import { useBackStep } from "../lib/back-steps";
import { claimUnsentPhotos, clearUnsentPhotos } from "../lib/unsent-photos";
import { type UserError, toUserError } from "../lib/user-error";
import { OnboardingScreen } from "../ui/OnboardingScreen";
import { ErrorBanner } from "../ui/feedback";
import { Actions, Button, Hero, TabBar, type TabItem } from "../ui/kit";

import { ReportFaultScreen } from "./ReportFaultScreen";
import { SettingsScreen } from "./SettingsScreen";
import { WorkOrdersScreen } from "./WorkOrdersScreen";
import { ScanScreen } from "./scan/ScanScreen";

export type FieldTab = "work" | "report" | "scan" | "settings";

/**
 * The signed-in app: a tab bar (my work orders, report a fault, scan,
 * settings). Every tab stays mounted
 * so a half-filled request or an opened work order survives a tab switch. Sync is automatic: its
 * status is an icon in each screen's header (`SyncStatusProvider`), its details are in Settings ›
 * Diagnostic, for IT support (owner decision 2026-12-04).
 */
export function FieldApp({
  session,
  onSignedOut,
  initialTab = "work",
}: {
  session: SessionInfo;
  onSignedOut: () => void;
  initialTab?: FieldTab;
}) {
  const { t } = useMobileT();
  // Before any screen reads them: photos someone else left in memory are forgotten.
  useState(() => claimUnsentPhotos(session.user_id ?? null));
  const [tab, setTab] = useState<FieldTab>(initialTab);
  const [signOutError, setSignOutError] = useState<UserError | null>(null);
  // Android Back on another tab returns to "my work orders"; only from there does it leave the app.
  useBackStep(tab !== "work", () => setTab("work"));

  async function signOut() {
    setSignOutError(null);
    try {
      await logout();
      clearUnsentPhotos();
      onSignedOut();
    } catch (err) {
      setSignOutError(toUserError(err, "sign_out"));
    }
  }

  if (session.force_password_change === true) {
    return (
      <OnboardingScreen title={t("signin.passwordChangeTitle")}>
        <div role="alert">
          <Hero
            icon={<KeyRound size={40} strokeWidth={2.2} aria-hidden />}
            title={t("signin.passwordChangeTitle")}
            text={t("signin.passwordChangeBody")}
          />
        </div>
        {signOutError ? <ErrorBanner error={signOutError} /> : null}
        <Actions>
          <Button variant="tinted" onClick={() => void signOut()}>
            {t("settings.signOut")}
          </Button>
        </Actions>
      </OnboardingScreen>
    );
  }

  const tabs: Array<TabItem<FieldTab>> = [
    { key: "work", label: t("tabs.work"), icon: <ClipboardList aria-hidden /> },
    { key: "report", label: t("tabs.report"), icon: <AlertTriangle aria-hidden /> },
    { key: "scan", label: t("tabs.scan"), icon: <ScanLine aria-hidden /> },
    { key: "settings", label: t("tabs.settings"), icon: <Settings aria-hidden /> },
  ];

  return (
    <SyncStatusProvider>
      <div hidden={tab !== "work"}>
        {session.user_id == null ? null : (
          <WorkOrdersScreen
            userId={session.user_id}
            name={session.display_name ?? null}
            active={tab === "work"}
          />
        )}
      </div>
      <div hidden={tab !== "report"}>
        <ReportFaultScreen userId={session.user_id} />
      </div>
      <div hidden={tab !== "scan"}>
        {session.user_id == null ? null : (
          <ScanScreen userId={session.user_id} active={tab === "scan"} />
        )}
      </div>
      <div hidden={tab !== "settings"}>
        <SettingsScreen
          session={session}
          onSignOut={signOut}
          signOutError={signOutError}
          active={tab === "settings"}
        />
      </div>
      <TabBar label={t("tabs.label")} items={tabs} active={tab} onSelect={setTab} />
    </SyncStatusProvider>
  );
}
