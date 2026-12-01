// DESIGN PREVIEW ONLY (rams-preview.html, `vite --config vite.mobile-preview.config.ts`; never
// built into the app): the real reliability (RAMS) screens on stand-in answers, to look at them in
// a browser. Pick a screen with the hash: /rams-preview.html#/reliability
import React, { Suspense } from "react";
import ReactDOM from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { initI18n } from "@/i18n";
import { installFakeEngine } from "@/mobile/preview/fake-engine";
import { RamsBadActorsPage } from "@/pages/reliability/RamsBadActorsPage";
import { RamsDataQualityPage } from "@/pages/reliability/RamsDataQualityPage";
import { RamsHomePage } from "@/pages/reliability/RamsHomePage";
import { RamsIndicatorsPage } from "@/pages/reliability/RamsIndicatorsPage";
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
        <div className="flex h-screen bg-surface-0">
          <main className="min-w-0 flex-1 overflow-hidden">
            <Suspense fallback={null}>
              <Routes>
                <Route path="/" element={<Navigate to="/reliability" replace />} />
                <Route path="/reliability" element={<RamsHomePage />} />
                <Route path="/reliability/bad-actors" element={<RamsBadActorsPage />} />
                <Route path="/reliability/indicators" element={<RamsIndicatorsPage />} />
                <Route path="/reliability/studies" element={<RamsStudiesPage />} />
                <Route path="/reliability/new" element={<RamsNewStudyPage />} />
                <Route path="/reliability/studies/:studyId" element={<RamsStudyPage />} />
                <Route path="/reliability/data-quality" element={<RamsDataQualityPage />} />
              </Routes>
            </Suspense>
          </main>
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
