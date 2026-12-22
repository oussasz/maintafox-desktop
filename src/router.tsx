import { Suspense } from "react";
import { Navigate, Outlet, type RouteObject, createBrowserRouter } from "react-router-dom";

import { AuthGuard } from "@/components/auth/AuthGuard";
import { PermissionRoute } from "@/components/auth/PermissionRoute";
import { ProductLicenseGate } from "@/components/auth/ProductLicenseGate";
import { AppShell } from "@/components/layout/AppShell";
import { KeepQueryRedirect } from "@/components/reliability/rams-nav";
import { LoadingScreen, PageLoader } from "@/components/ui/maintafox-loader";
import { lazyPage } from "@/i18n/lazy-page";
import { setHomeAddress } from "@/lib/restart-window";
import { DashboardPage } from "@/pages/DashboardPage";
import { NotFoundPage, RouteErrorPage } from "@/pages/NotFoundPage";
import { P } from "@shared/rbac/permissions.generated";

// Lazy-load all module pages
const EquipmentPage = lazyPage("EquipmentPage", () =>
  import("@/pages/EquipmentPage").then((m) => ({ default: m.EquipmentPage })),
);
const AssetRecordPage = lazyPage("AssetRecordPage", () =>
  import("@/pages/assets/AssetRecordPage").then((m) => ({ default: m.AssetRecordPage })),
);
const AssetImportPage = lazyPage("AssetImportPage", () =>
  import("@/pages/assets/AssetImportPage").then((m) => ({
    default: m.AssetImportPage,
  })),
);
const DataImportPage = lazyPage("DataImportPage", () =>
  import("@/pages/import/DataImportPage").then((m) => ({ default: m.DataImportPage })),
);
const RequestsPage = lazyPage("RequestsPage", () =>
  import("@/pages/RequestsPage").then((m) => ({ default: m.RequestsPage })),
);
const WorkOrdersPage = lazyPage("WorkOrdersPage", () =>
  import("@/pages/WorkOrdersPage").then((m) => ({
    default: m.WorkOrdersPage,
  })),
);
const PlanningPage = lazyPage("PlanningPage", () =>
  import("@/pages/PlanningPage").then((m) => ({ default: m.PlanningPage })),
);
const PmPage = lazyPage("PmPage", () =>
  import("@/pages/PmPage").then((m) => ({ default: m.PmPage })),
);
const ComponentShowcase = lazyPage("ComponentShowcase", () =>
  import("@/pages/dev/ComponentShowcase").then((m) => ({ default: m.ComponentShowcase })),
);
const PermitsPage = lazyPage("PermitsPage", () =>
  import("@/pages/PermitsPage").then((m) => ({ default: m.PermitsPage })),
);
const InspectionsPage = lazyPage("InspectionsPage", () =>
  import("@/pages/InspectionsPage").then((m) => ({
    default: m.InspectionsPage,
  })),
);
const MyPadlocksPage = lazyPage("MyPadlocksPage", () =>
  import("@/pages/MyPadlocksPage").then((m) => ({ default: m.MyPadlocksPage })),
);
const TrainingPage = lazyPage("TrainingPage", () =>
  import("@/pages/TrainingPage").then((m) => ({ default: m.TrainingPage })),
);
const InventoryPage = lazyPage("InventoryPage", () =>
  import("@/pages/InventoryPage").then((m) => ({ default: m.InventoryPage })),
);
const AnalyticsModuleLayout = lazyPage("AnalyticsModuleLayout", () =>
  import("@/pages/analytics/AnalyticsModuleLayout").then((m) => ({
    default: m.AnalyticsModuleLayout,
  })),
);
const AnalyticsIndexRedirect = lazyPage("AnalyticsModuleLayout", () =>
  import("@/pages/analytics/AnalyticsModuleLayout").then((m) => ({
    default: m.AnalyticsIndexRedirect,
  })),
);
const AnalyticsDashboardsPage = lazyPage("AnalyticsDashboardsPage", () =>
  import("@/pages/analytics/AnalyticsDashboardsPage").then((m) => ({
    default: m.AnalyticsDashboardsPage,
  })),
);
const AnalyticsTemplatesPage = lazyPage("AnalyticsTemplatesPage", () =>
  import("@/pages/analytics/AnalyticsTemplatesPage").then((m) => ({
    default: m.AnalyticsTemplatesPage,
  })),
);
const AnalyticsSchedulesPage = lazyPage("AnalyticsSchedulesPage", () =>
  import("@/pages/analytics/AnalyticsSchedulesPage").then((m) => ({
    default: m.AnalyticsSchedulesPage,
  })),
);
const AnalyticsHistoryPage = lazyPage("AnalyticsHistoryPage", () =>
  import("@/pages/analytics/AnalyticsHistoryPage").then((m) => ({
    default: m.AnalyticsHistoryPage,
  })),
);
const RamsHomePage = lazyPage("RamsHomePage", () =>
  import("@/pages/reliability/RamsHomePage").then((m) => ({ default: m.RamsHomePage })),
);
const RamsBadActorsPage = lazyPage("RamsBadActorsPage", () =>
  import("@/pages/reliability/RamsBadActorsPage").then((m) => ({
    default: m.RamsBadActorsPage,
  })),
);
const RamsDecisionsPage = lazyPage("RamsDecisionsPage", () =>
  import("@/pages/reliability/RamsDecisionsPage").then((m) => ({
    default: m.RamsDecisionsPage,
  })),
);
const RamsStudiesPage = lazyPage("RamsStudiesPage", () =>
  import("@/pages/reliability/RamsStudiesPage").then((m) => ({ default: m.RamsStudiesPage })),
);
const RamsNewStudyPage = lazyPage("RamsNewStudyPage", () =>
  import("@/pages/reliability/RamsNewStudyPage").then((m) => ({
    default: m.RamsNewStudyPage,
  })),
);
const RamsDataQualityPage = lazyPage("RamsDataQualityPage", () =>
  import("@/pages/reliability/RamsDataQualityPage").then((m) => ({
    default: m.RamsDataQualityPage,
  })),
);
const RamsStudyPage = lazyPage("RamsStudyPage", () =>
  import("@/pages/reliability/RamsStudyPage").then((m) => ({
    default: m.RamsStudyPage,
  })),
);
const BudgetPage = lazyPage("BudgetPage", () =>
  import("@/pages/BudgetPage").then((m) => ({ default: m.BudgetPage })),
);
const PersonnelPage = lazyPage("PersonnelPage", () =>
  import("@/pages/PersonnelPage").then((m) => ({ default: m.PersonnelPage })),
);
const AdminPage = lazyPage("AdminPage", () =>
  import("@/pages/AdminPage").then((m) => ({ default: m.AdminPage })),
);
const UnauthorizedPage = lazyPage("UnauthorizedPage", () =>
  import("@/pages/UnauthorizedPage").then((m) => ({ default: m.UnauthorizedPage })),
);
const OrgPage = lazyPage("OrgPage", () =>
  import("@/pages/OrgPage").then((m) => ({ default: m.OrgPage })),
);
const LookupsPage = lazyPage("LookupsPage", () =>
  import("@/pages/LookupsPage").then((m) => ({ default: m.LookupsPage })),
);
const DocumentationModuleLayout = lazyPage("DocumentationModuleLayout", () =>
  import("@/pages/documentation/DocumentationModuleLayout").then((m) => ({
    default: m.DocumentationModuleLayout,
  })),
);
const DocumentationCategoryPage = lazyPage("DocumentationCategoryPage", () =>
  import("@/pages/documentation/DocumentationCategoryPage").then((m) => ({
    default: m.DocumentationCategoryPage,
  })),
);
const DocumentationIndexRedirect = lazyPage("DocumentationModuleLayout", () =>
  import("@/pages/documentation/DocumentationModuleLayout").then((m) => ({
    default: m.DocumentationIndexRedirect,
  })),
);
const ArchivePage = lazyPage("ArchivePage", () =>
  import("@/pages/ArchivePage").then((m) => ({ default: m.ArchivePage })),
);
const NotificationsPage = lazyPage("NotificationsPage", () =>
  import("@/pages/NotificationsPage").then((m) => ({ default: m.NotificationsPage })),
);
const SettingsPage = lazyPage("SettingsPage", () =>
  import("@/pages/SettingsPage").then((m) => ({ default: m.SettingsPage })),
);
const AssistantPage = lazyPage("AssistantPage", () =>
  import("@/pages/AssistantPage").then((m) => ({ default: m.AssistantPage })),
);
const HelpPage = lazyPage("HelpPage", () =>
  import("@/pages/HelpPage").then((m) => ({ default: m.HelpPage })),
);
const LoginPage = lazyPage("LoginPage", () =>
  import("@/pages/auth/LoginPage").then((m) => ({ default: m.LoginPage })),
);
const SetupInitialAdminPage = lazyPage("SetupInitialAdminPage", () =>
  import("@/pages/auth/SetupInitialAdminPage").then((m) => ({ default: m.SetupInitialAdminPage })),
);

function PageSuspense() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Outlet />
    </Suspense>
  );
}

function ShellLayout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

const routes: RouteObject[] = [
  {
    element: (
      <ProductLicenseGate>
        <Outlet />
      </ProductLicenseGate>
    ),
    errorElement: <RouteErrorPage />,
    children: [
      // ── Public routes (license-gated, no shell, no auth required) ───────
      {
        path: "login",
        element: (
          <Suspense fallback={<LoadingScreen />}>
            <LoginPage />
          </Suspense>
        ),
      },
      {
        path: "admin-setup",
        element: (
          <Suspense fallback={<LoadingScreen />}>
            <SetupInitialAdminPage />
          </Suspense>
        ),
      },
      {
        path: "setup-admin",
        element: <Navigate to="/admin-setup" replace />,
      },
      // ── Protected routes (license + auth required → shell layout) ───────
      {
        element: <AuthGuard />,
        children: [
          {
            element: <ShellLayout />,
            children: [
              { index: true, element: <DashboardPage /> },
              {
                element: <PageSuspense />,
                children: [
                  {
                    element: <PermissionRoute permission={P.EQ_VIEW} />,
                    children: [
                      { path: "equipment", element: <EquipmentPage /> },
                      // One asset's record; the static `equipment/import` segment wins over `:assetId`.
                      { path: "equipment/:assetId", element: <AssetRecordPage /> },
                      // The import screen needs the import right (the backend commands do too).
                      {
                        element: <PermissionRoute permission={P.EQ_IMPORT} />,
                        children: [{ path: "equipment/import", element: <AssetImportPage /> }],
                      },
                    ],
                  },
                  {
                    element: <PermissionRoute permission={P.DI_VIEW} />,
                    children: [{ path: "requests", element: <RequestsPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.OT_VIEW} />,
                    children: [{ path: "work-orders", element: <WorkOrdersPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.PLAN_VIEW} />,
                    children: [{ path: "planning", element: <PlanningPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.PM_VIEW} />,
                    children: [{ path: "pm", element: <PmPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.PTW_VIEW} />,
                    children: [{ path: "permits", element: <PermitsPage /> }],
                  },
                  {
                    // "Mes cadenas" (L4-18): reachable with the narrow padlock right alone.
                    element: <PermissionRoute permission={P.PTW_LOCK_OWN} />,
                    children: [{ path: "my-padlocks", element: <MyPadlocksPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.INS_VIEW} />,
                    children: [{ path: "inspections", element: <InspectionsPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.TRN_VIEW} />,
                    children: [{ path: "training", element: <TrainingPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.INV_VIEW} />,
                    children: [{ path: "inventory", element: <InventoryPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.REP_VIEW} />,
                    children: [
                      {
                        path: "analytics",
                        element: <AnalyticsModuleLayout />,
                        children: [
                          { index: true, element: <AnalyticsIndexRedirect /> },
                          { path: "dashboards", element: <AnalyticsDashboardsPage /> },
                          { path: "templates", element: <AnalyticsTemplatesPage /> },
                          { path: "schedules", element: <AnalyticsSchedulesPage /> },
                          { path: "history", element: <AnalyticsHistoryPage /> },
                        ],
                      },
                    ],
                  },
                  {
                    element: <PermissionRoute permission={P.RAM_VIEW} />,
                    children: [
                      {
                        path: "reliability",
                        children: [
                          // Four lists, like every module (worst equipment, studies, decisions,
                          // data quality), and the study record with one tab per method.
                          { index: true, element: <RamsHomePage /> },
                          { path: "bad-actors", element: <RamsBadActorsPage /> },
                          { path: "studies", element: <RamsStudiesPage /> },
                          { path: "studies/:studyId", element: <RamsStudyPage /> },
                          { path: "decisions", element: <RamsDecisionsPage /> },
                          { path: "data-quality", element: <RamsDataQualityPage /> },
                          { path: "new", element: <RamsNewStudyPage /> },
                          // Earlier addresses, query kept.
                          {
                            path: "indicators",
                            element: (
                              <KeepQueryRedirect to="/reliability/bad-actors?view=classes" />
                            ),
                          },
                          // Former screens, now inside the module (study steps, data quality).
                          { path: "dashboard", element: <Navigate to="/reliability" replace /> },
                          {
                            path: "foundation",
                            element: <Navigate to="/reliability/data-quality" replace />,
                          },
                          { path: "lab", element: <Navigate to="/reliability" replace /> },
                          { path: "advanced", element: <Navigate to="/reliability" replace /> },
                          { path: "governance", element: <Navigate to="/reliability" replace /> },
                        ],
                      },
                      // The module used to live under the analytics hub: old links redirect with
                      // the reliability permission only.
                      {
                        path: "analytics/rams",
                        children: [
                          { index: true, element: <Navigate to="/reliability" replace /> },
                          { path: "dashboard", element: <Navigate to="/reliability" replace /> },
                          {
                            path: "foundation",
                            element: <Navigate to="/reliability/data-quality" replace />,
                          },
                          { path: "lab", element: <Navigate to="/reliability" replace /> },
                          { path: "advanced", element: <Navigate to="/reliability" replace /> },
                          { path: "governance", element: <Navigate to="/reliability" replace /> },
                        ],
                      },
                    ],
                  },
                  {
                    element: <PermissionRoute permission={P.FIN_VIEW} />,
                    children: [{ path: "budget", element: <BudgetPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.PER_VIEW} />,
                    children: [{ path: "personnel", element: <PersonnelPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.ADM_USERS} />,
                    children: [
                      {
                        path: "users",
                        element: <Navigate to="/admin?tab=users" replace />,
                      },
                    ],
                  },
                  {
                    element: (
                      <PermissionRoute anyOf={[P.ADM_USERS, P.ADM_ROLES, P.ADM_PERMISSIONS]} />
                    ),
                    children: [{ path: "admin", element: <AdminPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.ORG_VIEW} />,
                    children: [{ path: "org", element: <OrgPage /> }],
                  },
                  {
                    element: <PermissionRoute permission={P.REF_VIEW} />,
                    children: [{ path: "lookups", element: <LookupsPage /> }],
                  },
                  {
                    element: (
                      <PermissionRoute
                        anyOf={[P.ORG_MANAGE, P.FIN_BUDGET, P.PER_MANAGE, P.TRN_CERTIFY]}
                      />
                    ),
                    children: [{ path: "imports", element: <DataImportPage /> }],
                  },
                  { path: "notifications", element: <NotificationsPage /> },
                  {
                    element: <PermissionRoute permission={P.DOC_VIEW} />,
                    children: [
                      {
                        path: "documentation",
                        element: <DocumentationModuleLayout />,
                        children: [
                          {
                            index: true,
                            element: <DocumentationIndexRedirect />,
                          },
                          {
                            path: ":categorySlug",
                            element: <DocumentationCategoryPage />,
                          },
                        ],
                      },
                    ],
                  },
                  {
                    path: "iot",
                    element: <Navigate to="/" replace />,
                  },
                  {
                    path: "erp",
                    element: <Navigate to="/" replace />,
                  },
                  {
                    element: <PermissionRoute permission={P.ARC_VIEW} />,
                    children: [{ path: "archive", element: <ArchivePage /> }],
                  },
                  {
                    path: "activity",
                    element: <Navigate to="/settings?tab=activity" replace />,
                  },
                  {
                    // Local AI assistants (ADR-006): the page says so when no model is installed.
                    element: <PermissionRoute permission={P.IA_USE} />,
                    children: [{ path: "assistant", element: <AssistantPage /> }],
                  },
                  { path: "settings", element: <SettingsPage /> },
                  { path: "help", element: <HelpPage /> },
                  // Living design-system reference (docs/DESIGN_SYSTEM.md). Development builds only:
                  // the import is tree-shaken from production bundles.
                  ...(import.meta.env.DEV
                    ? [{ path: "__dev/components", element: <ComponentShowcase /> }]
                    : []),
                  {
                    element: <PermissionRoute permission={P.CFG_VIEW} />,
                    children: [
                      {
                        path: "configuration",
                        element: <Navigate to="/settings" replace />,
                      },
                    ],
                  },
                  {
                    path: "diagnostics",
                    element: <Navigate to="/settings?tab=integrations" replace />,
                  },
                  {
                    path: "profile",
                    element: <Navigate to="/settings?tab=profile" replace />,
                  },
                  { path: "unauthorized", element: <UnauthorizedPage /> },
                  // Any address without a screen stays inside the shell with a way back.
                  { path: "*", element: <NotFoundPage /> },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];

/** Route tree, exported for tests (e.g. every dashboard drill link must resolve to a screen). */
export const appRouteTree = routes;

export const router = createBrowserRouter(routes);
setHomeAddress("/");
