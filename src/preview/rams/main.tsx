// DESIGN PREVIEW ONLY (rams-preview.html, `vite --config vite.mobile-preview.config.ts`; never
// built into the app): the real reliability (RAMS) screens on stand-in answers, to look at them in
// a browser. Pick a screen with the hash: /rams-preview.html#/reliability
import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { Sidebar } from "@/components/layout/Sidebar";
import { TopBar } from "@/components/layout/TopBar";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { ALL_NAMESPACES, i18n, initI18n } from "@/i18n";
import { installFakeEngine } from "@/mobile/preview/fake-engine";
import { defaultNavItems } from "@/navigation/nav-registry";
import { RamsBadActorsPage } from "@/pages/reliability/RamsBadActorsPage";
import { RamsDataQualityPage } from "@/pages/reliability/RamsDataQualityPage";
import { RamsDecisionsPage } from "@/pages/reliability/RamsDecisionsPage";
import { RamsHomePage } from "@/pages/reliability/RamsHomePage";
import { RamsNewStudyPage } from "@/pages/reliability/RamsNewStudyPage";
import { RamsStudiesPage } from "@/pages/reliability/RamsStudiesPage";
import { RamsStudyPage } from "@/pages/reliability/RamsStudyPage";
import "@/styles/globals.css";

import { RAMS_ANSWERS } from "./sample-data";

installFakeEngine(RAMS_ANSWERS);
initI18n();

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
                    <Route path="/" element={<Navigate to="/reliability" replace />} />
                    <Route path="/reliability" element={<RamsHomePage />} />
                    <Route path="/reliability/bad-actors" element={<RamsBadActorsPage />} />
                    <Route path="/reliability/decisions" element={<RamsDecisionsPage />} />
                    <Route path="/reliability/data-quality" element={<RamsDataQualityPage />} />
                    <Route path="/reliability/studies" element={<RamsStudiesPage />} />
                    <Route path="/reliability/new" element={<RamsNewStudyPage />} />
                    <Route path="/reliability/studies/:studyId" element={<RamsStudyPage />} />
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
