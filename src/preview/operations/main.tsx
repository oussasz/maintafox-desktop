// DESIGN PREVIEW ONLY (operations-preview.html, `vite --config vite.mobile-preview.config.ts`;
// never built into the app): the real Operations screens (intervention requests, work orders) on
// stand-in answers, to look at them in a browser. Pick a screen with the hash:
// /operations-preview.html#/requests or #/work-orders. The top bar and the messaging drawer are
// mounted (button Messages); #/lookups has Messagerie > Groupes, #/settings?tab=messaging the retention.
import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { SupportBundleDialog } from "@/components/SupportBundleDialog";
import { AuthLockLayer } from "@/components/auth/AuthLockLayer";
import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { ReferenceImportWizard } from "@/components/lookups/ReferenceImportWizard";
import { MessagingDrawer } from "@/components/messaging/MessagingDrawer";
import { ForcedRemovalAcknowledgementGate } from "@/components/permits/ForcedRemovalAcknowledgementGate";
import { PersonnelImportWizard } from "@/components/personnel/PersonnelImportWizard";
import { DatabaseRecoveryScreen } from "@/components/startup/DatabaseRecoveryScreen";
import { UpdateRecoveryScreen } from "@/components/startup/UpdateRecoveryScreen";
import { ThemeProvider } from "@/components/ui/ThemeProvider";
import { UpdateInstallLock } from "@/components/updates/UpdateInstallLock";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { ALL_NAMESPACES, i18n, initI18n } from "@/i18n";
import { installFakeEngine } from "@/mobile/preview/fake-engine";
import { defaultNavItems } from "@/navigation/nav-registry";
import { AdminPage } from "@/pages/AdminPage";
import { ArchivePage } from "@/pages/ArchivePage";
import { AssistantPage } from "@/pages/AssistantPage";
import { BudgetPage } from "@/pages/BudgetPage";
import { DashboardPage } from "@/pages/DashboardPage";
import { EquipmentPage } from "@/pages/EquipmentPage";
import { HelpPage } from "@/pages/HelpPage";
import { InspectionsPage } from "@/pages/InspectionsPage";
import { InventoryPage } from "@/pages/InventoryPage";
import { LookupsPage } from "@/pages/LookupsPage";
import { MyPadlocksPage } from "@/pages/MyPadlocksPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { OrgPage } from "@/pages/OrgPage";
import { PermitsPage } from "@/pages/PermitsPage";
import { PersonnelPage } from "@/pages/PersonnelPage";
import { PlanningPage } from "@/pages/PlanningPage";
import { PmPage } from "@/pages/PmPage";
import { RequestsPage } from "@/pages/RequestsPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { TrainingPage } from "@/pages/TrainingPage";
import { UnauthorizedPage } from "@/pages/UnauthorizedPage";
import { WorkOrdersPage } from "@/pages/WorkOrdersPage";
import { AssetImportPage } from "@/pages/assets/AssetImportPage";
import { AssetRecordPage } from "@/pages/assets/AssetRecordPage";
import { LockScreen } from "@/pages/auth/LockScreen";
import { DataImportPage } from "@/pages/import/DataImportPage";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";
import { useUpdaterStore } from "@/stores/updater-store";
import "@/styles/auth.css";
import "@/styles/globals.css";

import { ACTIVITY_ANSWERS } from "./activity-data";
import { ADMIN_ANSWERS, withListFallback } from "./admin-data";
import { AI_ANSWERS } from "./ai-data";
import { AI_HISTORY_ANSWERS } from "./ai-history-data";
import { COMPLIANCE_ANSWERS } from "./compliance-data";
import { EQUIPMENT_ANSWERS } from "./equipment-data";
import { GUIDANCE_ANSWERS, NEW_PLANT } from "./guidance-data";
import { IMPORTS_ANSWERS } from "./imports-data";
import { MESSAGING_ANSWERS } from "./messaging-data";
import { OVERVIEW_ANSWERS } from "./overview-data";
import { PLANNING_ANSWERS } from "./planning-data";
import { OPERATIONS_ANSWERS } from "./sample-data";
import { SETTINGS_TAB_ANSWERS } from "./settings-data";
import { STOCK_ANSWERS } from "./stock-data";
import { SYSTEM_ANSWERS } from "./system-data";

installFakeEngine(
  withListFallback({
    ...OPERATIONS_ANSWERS,
    ...EQUIPMENT_ANSWERS,
    ...PLANNING_ANSWERS,
    ...STOCK_ANSWERS,
    ...COMPLIANCE_ANSWERS,
    ...ADMIN_ANSWERS,
    ...ACTIVITY_ANSWERS,
    ...MESSAGING_ANSWERS,
    ...AI_ANSWERS,
    ...AI_HISTORY_ANSWERS,
    ...OVERVIEW_ANSWERS,
    ...IMPORTS_ANSWERS,
    ...SYSTEM_ANSWERS,
    ...SETTINGS_TAB_ANSWERS,
    ...GUIDANCE_ANSWERS,
  }),
);
initI18n();
// `?lang=en` draws the screens in English.
if (new URLSearchParams(window.location.search).get("lang") === "en") {
  void i18n.changeLanguage("en");
}
// The module texts load on demand in the app; here they are all loaded up front.
void i18n.loadNamespaces([...ALL_NAMESPACES]);

// The screens load for a signed-in, unlocked session.
useSessionStore.setState({
  info: {
    is_authenticated: true,
    is_locked: false,
    user_id: 7,
    username: "obrahimi",
    display_name: "Brahimi O.",
    is_admin: true,
    force_password_change: false,
    expires_at: null,
    last_activity_at: null,
  },
} as Partial<ReturnType<typeof useSessionStore.getState>>);

const allRights: PermissionContextValue = {
  permissions: [],
  isLoading: false,
  can: () => true,
  canAny: () => true,
  canAll: () => true,
  refresh: async () => undefined,
};

// Loaded on demand so the first paint of the other screens does not wait for the library pages.
const DocumentationModuleLayout = lazy(() =>
  import("@/pages/documentation/DocumentationModuleLayout").then((m) => ({
    default: m.DocumentationModuleLayout,
  })),
);
const DocumentationIndexRedirect = lazy(() =>
  import("@/pages/documentation/DocumentationModuleLayout").then((m) => ({
    default: m.DocumentationIndexRedirect,
  })),
);
const DocumentationCategoryPage = lazy(() =>
  import("@/pages/documentation/DocumentationCategoryPage").then((m) => ({
    default: m.DocumentationCategoryPage,
  })),
);

/** The reference-value import dialog, opened straight away (it lives inside /lookups otherwise). */
function ReferenceImportPreview() {
  return (
    <ReferenceImportWizard domainId={1} targetSetId={10} open onOpenChange={() => undefined} />
  );
}

function PreviewMain() {
  const fullScreen = useMessagingUiStore((s) => s.open && s.fullScreen);
  return (
    <main className={fullScreen ? "hidden" : "min-h-0 min-w-0 flex-1 overflow-hidden"}>
      <Suspense fallback={null}>
        <Routes>
          <Route
            path="/"
            element={NEW_PLANT ? <DashboardPage /> : <Navigate to="/requests" replace />}
          />
          <Route path="/home" element={<DashboardPage />} />
          <Route path="/pm" element={<PmPage />} />
          <Route path="/budget" element={<BudgetPage />} />
          <Route path="/requests" element={<RequestsPage />} />
          <Route path="/work-orders" element={<WorkOrdersPage />} />
          <Route path="/personnel" element={<PersonnelPage />} />
          <Route path="/planning" element={<PlanningPage />} />
          <Route path="/equipment" element={<EquipmentPage />} />
          <Route path="/equipment/import" element={<AssetImportPage />} />
          <Route path="/equipment/:assetId" element={<AssetRecordPage />} />
          <Route path="/import-dialogs/reference" element={<ReferenceImportPreview />} />
          <Route path="/import-dialogs/personnel" element={<PersonnelImportWizard />} />
          <Route path="/permits" element={<PermitsPage />} />
          <Route path="/my-padlocks" element={<MyPadlocksPage />} />
          <Route path="/inspections" element={<InspectionsPage />} />
          <Route path="/training" element={<TrainingPage />} />
          <Route path="/inventory" element={<InventoryPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/org" element={<OrgPage />} />
          <Route path="/lookups" element={<LookupsPage />} />
          <Route path="/imports" element={<DataImportPage />} />
          <Route path="/archive" element={<ArchivePage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/assistant" element={<AssistantPage />} />
          <Route path="/help" element={<HelpPage />} />
          <Route path="/unauthorized" element={<UnauthorizedPage />} />
          <Route
            path="/support-bundle"
            element={<SupportBundleDialog open onClose={() => undefined} />}
          />
          <Route path="*" element={<NotFoundPage />} />
          <Route path="/documentation" element={<DocumentationModuleLayout />}>
            <Route index element={<DocumentationIndexRedirect />} />
            <Route path=":categorySlug" element={<DocumentationCategoryPage />} />
          </Route>
        </Routes>
      </Suspense>
    </main>
  );
}

/** Boot, lock and update screens (they replace the whole window): #/system/<screen>. */
function SystemScreen({ name }: { name: string }) {
  React.useEffect(() => {
    if (name === "update-lock") useUpdaterStore.setState({ phase: "backing_up" });
    if (name !== "auth-lock") return;
    // After the session bootstrap (which would close the lock again).
    const id = window.setTimeout(() => {
      const info = useSessionStore.getState().info;
      useSessionStore.setState({ info: { ...info, is_authenticated: false } } as never);
      useAuthInterceptorStore.setState({
        isLockOpen: true,
        mode: "session",
        preInterruptSnapshot: info,
        lastFailure: {
          atMs: 0,
          command: "list_work_orders",
          code: "AUTH_REQUIRED",
          message: "Session expirée",
        },
      });
    }, 2500);
    return () => window.clearTimeout(id);
  }, [name]);
  const noop = async () => undefined;
  switch (name) {
    case "db-recovery":
      return (
        <DatabaseRecoveryScreen reason="Clé de base de données introuvable dans le coffre Windows." />
      );
    case "update-recovery":
      return (
        <UpdateRecoveryScreen
          fromVersion="1.13.0"
          toVersion="1.14.2"
          reason="Migration 142 failed: duplicate column"
        />
      );
    case "update-recovery-unverified":
      return (
        <UpdateRecoveryScreen
          fromVersion="1.13.0"
          toVersion="1.14.2"
          reason="Migration 142 failed"
          backupRefusal="Sauvegarde sans somme de contrôle"
        />
      );
    case "update-lock":
      return <UpdateInstallLock phase="backing_up" />;
    case "forced-removal":
      return <ForcedRemovalAcknowledgementGate sessionUserId={7} />;
    case "lock":
      return <LockScreen displayName="Brahimi O." onUnlock={noop} onLogout={() => undefined} />;
    case "lock-pin":
      return (
        <LockScreen
          displayName="Brahimi O."
          onUnlock={noop}
          onUnlockWithPin={noop}
          onLogout={() => undefined}
          pinConfigured
        />
      );
    case "auth-lock":
      return <AuthLockLayer />;
    default:
      return null;
  }
}

function Preview() {
  const system = /^#\/system\/(.+)$/.exec(window.location.hash);
  if (system?.[1]) {
    return (
      <PermissionContext.Provider value={allRights}>
        <HashRouter>
          <SystemScreen name={system[1]} />
        </HashRouter>
      </PermissionContext.Provider>
    );
  }
  return (
    <PermissionContext.Provider value={allRights}>
      <HashRouter>
        {/* Same frame as the app shell: navy frame, menu rail, rounded page canvas with its top bar. */}
        <div className="flex h-screen overflow-hidden bg-frame">
          <Sidebar items={defaultNavItems} />
          <div className="flex min-w-0 flex-1 flex-col py-f13 pr-f13">
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-frame bg-surface-0">
              <TopBar />
              <div className="relative flex min-h-0 flex-1">
                <PreviewMain />
                <MessagingDrawer />
              </div>
            </div>
          </div>
        </div>
      </HashRouter>
    </PermissionContext.Provider>
  );
}

const root = document.getElementById("root");
if (root) {
  // The app loads a page's namespaces before showing it (`lazyPage`); the preview mounts the page
  // directly, so it loads them all first, or the screen draws raw "[ns.key]" until they arrive.
  await i18n.loadNamespaces([...ALL_NAMESPACES]).catch(() => undefined);
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ThemeProvider>
        <Preview />
      </ThemeProvider>
    </React.StrictMode>,
  );
}
