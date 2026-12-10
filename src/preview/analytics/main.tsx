// DESIGN PREVIEW ONLY (analytics-preview.html, `vite --config vite.mobile-preview.config.ts`;
// never built into the app): the real Analytics screens on stand-in answers, to look at them in a
// browser. Pick a screen with the hash: /analytics-preview.html#/analytics/dashboards
import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { ALL_NAMESPACES, i18n, initI18n } from "@/i18n";
import { installFakeEngine } from "@/mobile/preview/fake-engine";
import { defaultNavItems } from "@/navigation/nav-registry";
import { PersonnelPage } from "@/pages/PersonnelPage";
import { AnalyticsDashboardsPage } from "@/pages/analytics/AnalyticsDashboardsPage";
import { AnalyticsHistoryPage } from "@/pages/analytics/AnalyticsHistoryPage";
import { AnalyticsModuleLayout } from "@/pages/analytics/AnalyticsModuleLayout";
import { AnalyticsSchedulesPage } from "@/pages/analytics/AnalyticsSchedulesPage";
import { AnalyticsTemplatesPage } from "@/pages/analytics/AnalyticsTemplatesPage";
import { useSessionStore } from "@/store/session-store";
import "@/styles/globals.css";

import { ANALYTICS_ANSWERS } from "./sample-data";

installFakeEngine(ANALYTICS_ANSWERS);
initI18n();

// The dashboard only loads for a signed-in, unlocked session.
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
        {/* Same frame as the app shell: navy frame, menu rail, rounded page canvas with its top bar. */}
        <div className="flex h-screen overflow-hidden bg-frame">
          <Sidebar items={defaultNavItems} />
          <div className="flex min-w-0 flex-1 flex-col py-f13 pr-f13">
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-frame bg-surface-0">
              <TopBar />
              <main className="min-h-0 flex-1 overflow-auto">
                <Suspense fallback={null}>
                  <Routes>
                    <Route path="/" element={<Navigate to="/analytics/dashboards" replace />} />
                    <Route path="/analytics" element={<AnalyticsModuleLayout />}>
                      <Route index element={<Navigate to="/analytics/dashboards" replace />} />
                      <Route path="dashboards" element={<AnalyticsDashboardsPage />} />
                      <Route path="templates" element={<AnalyticsTemplatesPage />} />
                      <Route path="schedules" element={<AnalyticsSchedulesPage />} />
                      <Route path="history" element={<AnalyticsHistoryPage />} />
                    </Route>
                    {/* Personnel availability shares the filter bar without a search box. */}
                    <Route path="/personnel" element={<PersonnelPage />} />
                  </Routes>
                </Suspense>
              </main>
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
      <Preview />
    </React.StrictMode>,
  );
}
