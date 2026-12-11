// DESIGN PREVIEW ONLY (operations-preview.html, `vite --config vite.mobile-preview.config.ts`;
// never built into the app): the real Operations screens (intervention requests, work orders) on
// stand-in answers, to look at them in a browser. Pick a screen with the hash:
// /operations-preview.html#/requests or #/work-orders. The top bar and the messaging drawer are
// mounted (button Messages); #/lookups has Messagerie > Groupes, #/settings?tab=messaging the retention.
import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { ReferenceImportWizard } from "@/components/lookups/ReferenceImportWizard";
import { MessagingDrawer } from "@/components/messaging/MessagingDrawer";
import { PersonnelImportWizard } from "@/components/personnel/PersonnelImportWizard";
import { ThemeProvider } from "@/components/ui/ThemeProvider";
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
import { OrgPage } from "@/pages/OrgPage";
import { PermitsPage } from "@/pages/PermitsPage";
import { PersonnelPage } from "@/pages/PersonnelPage";
import { PlanningPage } from "@/pages/PlanningPage";
import { PmPage } from "@/pages/PmPage";
import { RequestsPage } from "@/pages/RequestsPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { TrainingPage } from "@/pages/TrainingPage";
import { WorkOrdersPage } from "@/pages/WorkOrdersPage";
import { AssetImportPage } from "@/pages/assets/AssetImportPage";
import { AssetRecordPage } from "@/pages/assets/AssetRecordPage";
import { DataImportPage } from "@/pages/import/DataImportPage";
import { useSessionStore } from "@/store/session-store";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";
import "@/styles/globals.css";

import { ADMIN_ANSWERS, withListFallback } from "./admin-data";
import { AI_ANSWERS } from "./ai-data";
import { AI_HISTORY_ANSWERS } from "./ai-history-data";
import { COMPLIANCE_ANSWERS } from "./compliance-data";
import { EQUIPMENT_ANSWERS } from "./equipment-data";
import { IMPORTS_ANSWERS } from "./imports-data";
import { MESSAGING_ANSWERS } from "./messaging-data";
import { OVERVIEW_ANSWERS } from "./overview-data";
import { PLANNING_ANSWERS } from "./planning-data";
import { OPERATIONS_ANSWERS } from "./sample-data";
import { SETTINGS_TAB_ANSWERS } from "./settings-data";
import { STOCK_ANSWERS } from "./stock-data";

installFakeEngine(
  withListFallback({
    ...OPERATIONS_ANSWERS,
    ...EQUIPMENT_ANSWERS,
    ...PLANNING_ANSWERS,
    ...STOCK_ANSWERS,
    ...COMPLIANCE_ANSWERS,
    ...ADMIN_ANSWERS,
    ...MESSAGING_ANSWERS,
    ...AI_ANSWERS,
    ...AI_HISTORY_ANSWERS,
    ...OVERVIEW_ANSWERS,
    ...IMPORTS_ANSWERS,
    ...SETTINGS_TAB_ANSWERS,
  }),
);
initI18n();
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
          <Route path="/" element={<Navigate to="/requests" replace />} />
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
          <Route path="/documentation" element={<DocumentationModuleLayout />}>
            <Route index element={<DocumentationIndexRedirect />} />
            <Route path=":categorySlug" element={<DocumentationCategoryPage />} />
          </Route>
        </Routes>
      </Suspense>
    </main>
  );
}

function Preview() {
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
