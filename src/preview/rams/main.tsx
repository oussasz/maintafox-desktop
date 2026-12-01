// DESIGN PREVIEW ONLY (rams-preview.html, `vite --config vite.mobile-preview.config.ts`; never
// built into the app): the real reliability (RAMS) screens on stand-in answers, to look at them in
// a browser. Pick a screen with the hash: /rams-preview.html#/reliability
import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { Sidebar } from "@/components/layout/Sidebar";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { initI18n } from "@/i18n";
import { installFakeEngine } from "@/mobile/preview/fake-engine";
import { defaultNavItems } from "@/navigation/nav-registry";
import { RamsBadActorsPage } from "@/pages/reliability/RamsBadActorsPage";
import { RamsDataQualityPage } from "@/pages/reliability/RamsDataQualityPage";
import { RamsHomePage } from "@/pages/reliability/RamsHomePage";
import { RamsIndicatorsPage } from "@/pages/reliability/RamsIndicatorsPage";
import { RamsModulePage } from "@/pages/reliability/RamsModulePage";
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
        {/* Same frame as the app shell: top bar and status bar heights, menu on the left. */}
        <div className="flex h-screen flex-col bg-surface-0">
          <div className="flex flex-1 overflow-hidden pt-topbar pb-statusbar">
            <Sidebar items={defaultNavItems} />
            <main className="ml-sidebar min-w-0 flex-1 overflow-hidden">
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/" element={<Navigate to="/reliability" replace />} />
                  <Route path="/reliability" element={<RamsHomePage />} />
                  <Route path="/reliability/data" element={<RamsIndicatorsPage />} />
                  <Route path="/reliability/data/bad-actors" element={<RamsBadActorsPage />} />
                  <Route path="/reliability/data/quality" element={<RamsDataQualityPage />} />
                  {(["weibull", "fmeca", "rcm", "system", "ishikawa"] as const).map((m) => (
                    <Route
                      key={m}
                      path={`/reliability/${m}`}
                      element={<RamsModulePage method={m} />}
                    />
                  ))}
                  <Route path="/reliability/studies" element={<RamsStudiesPage />} />
                  <Route path="/reliability/new" element={<RamsNewStudyPage />} />
                  <Route path="/reliability/studies/:studyId" element={<RamsStudyPage />} />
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
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <Preview />
    </React.StrictMode>,
  );
}
