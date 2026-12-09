// DESIGN PREVIEW ONLY (operations-preview.html, `vite --config vite.mobile-preview.config.ts`;
// never built into the app): the real Operations screens (intervention requests, work orders) on
// stand-in answers, to look at them in a browser. Pick a screen with the hash:
// /operations-preview.html#/requests or #/work-orders
import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { Sidebar } from "@/components/layout/Sidebar";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { ALL_NAMESPACES, i18n, initI18n } from "@/i18n";
import { installFakeEngine } from "@/mobile/preview/fake-engine";
import { defaultNavItems } from "@/navigation/nav-registry";
import { EquipmentPage } from "@/pages/EquipmentPage";
import { InspectionsPage } from "@/pages/InspectionsPage";
import { InventoryPage } from "@/pages/InventoryPage";
import { MyPadlocksPage } from "@/pages/MyPadlocksPage";
import { PermitsPage } from "@/pages/PermitsPage";
import { PersonnelPage } from "@/pages/PersonnelPage";
import { PlanningPage } from "@/pages/PlanningPage";
import { RequestsPage } from "@/pages/RequestsPage";
import { TrainingPage } from "@/pages/TrainingPage";
import { WorkOrdersPage } from "@/pages/WorkOrdersPage";
import { useSessionStore } from "@/store/session-store";
import "@/styles/globals.css";

import { COMPLIANCE_ANSWERS } from "./compliance-data";
import { EQUIPMENT_ANSWERS } from "./equipment-data";
import { PLANNING_ANSWERS } from "./planning-data";
import { OPERATIONS_ANSWERS } from "./sample-data";
import { STOCK_ANSWERS } from "./stock-data";

installFakeEngine({
  ...OPERATIONS_ANSWERS,
  ...EQUIPMENT_ANSWERS,
  ...PLANNING_ANSWERS,
  ...STOCK_ANSWERS,
  ...COMPLIANCE_ANSWERS,
});
initI18n();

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

function Preview() {
  return (
    <PermissionContext.Provider value={allRights}>
      <HashRouter>
        {/* Same frame as the app shell: navy frame, menu rail, rounded page canvas. */}
        <div className="flex h-screen overflow-hidden bg-frame">
          <Sidebar items={defaultNavItems} />
          <div className="flex min-w-0 flex-1 flex-col py-3 pr-3">
            <main className="min-h-0 flex-1 overflow-hidden rounded-frame bg-surface-0">
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/" element={<Navigate to="/requests" replace />} />
                  <Route path="/requests" element={<RequestsPage />} />
                  <Route path="/work-orders" element={<WorkOrdersPage />} />
                  <Route path="/personnel" element={<PersonnelPage />} />
                  <Route path="/planning" element={<PlanningPage />} />
                  <Route path="/equipment" element={<EquipmentPage />} />
                  <Route path="/permits" element={<PermitsPage />} />
                  <Route path="/my-padlocks" element={<MyPadlocksPage />} />
                  <Route path="/inspections" element={<InspectionsPage />} />
                  <Route path="/training" element={<TrainingPage />} />
                  <Route path="/inventory" element={<InventoryPage />} />
                </Routes>
              </Suspense>
            </main>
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
      <Preview />
    </React.StrictMode>,
  );
}
