import { AlertTriangle, ClipboardList, ScanLine, Settings } from "lucide-react";
import { useEffect, useState } from "react";

import type { SessionInfo } from "@shared/ipc-types";

import { SyncStatusProvider } from "../components/SyncStatus";
import { signOut } from "../hooks/use-session-phase";
import { useMobileT } from "../i18n";
import { useBackStep } from "../lib/back-steps";
import { useNewOrders } from "../lib/new-orders";
import { sendOrderNoticeTexts } from "../lib/phone-notify";
import { claimUnsentPhotos } from "../lib/unsent-photos";
import { type UserError, toUserError } from "../lib/user-error";
import { TabBar, type TabItem } from "../ui/kit";

import { ReportFaultScreen } from "./ReportFaultScreen";
import { ChangeNotRequired, SetPasswordScreen } from "./SetPasswordScreen";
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
  initialTab = "work",
}: {
  session: SessionInfo;
  initialTab?: FieldTab;
}) {
  const { t, language } = useMobileT();
  // Before any screen reads them: photos someone else left in memory are forgotten.
  useState(() => claimUnsentPhotos(session.user_id ?? null));
  const [tab, setTab] = useState<FieldTab>(initialTab);
  const [signOutError, setSignOutError] = useState<UserError | null>(null);
  const mustChange = session.force_password_change === true;
  // Held here: the session may say "no change required" while the person still reads that nothing
  // was changed.
  const [notChanged, setNotChanged] = useState(false);
  // Android Back on another tab returns to "my work orders"; only from there does it leave the app.
  useBackStep(tab !== "work", () => setTab("work"));
  const newOrders = useNewOrders(session.user_id);
  // The engine raises the new-order notification: it is given the words of the chosen language.
  useEffect(() => {
    if (mustChange) return;
    void sendOrderNoticeTexts(t("wo.new.notifyOne"), t("wo.new.notifyMany"), language);
  }, [t, language, mustChange, session.user_id]);

  async function onSignOut() {
    setSignOutError(null);
    try {
      await signOut();
    } catch (err) {
      setSignOutError(toUserError(err, "sign_out"));
    }
  }

  if (notChanged) return <ChangeNotRequired onDone={() => setNotChanged(false)} />;
  if (mustChange) {
    return (
      <SetPasswordScreen
        onSignOut={onSignOut}
        signOutError={signOutError}
        onNotRequired={() => setNotChanged(true)}
      />
    );
  }

  const tabs: Array<TabItem<FieldTab>> = [
    {
      key: "work",
      label: t("tabs.work"),
      icon: <ClipboardList aria-hidden />,
      badge: newOrders.size,
    },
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
          onSignOut={onSignOut}
          signOutError={signOutError}
          active={tab === "settings"}
        />
      </div>
      <TabBar label={t("tabs.label")} items={tabs} active={tab} onSelect={setTab} />
    </SyncStatusProvider>
  );
}
