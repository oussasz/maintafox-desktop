// src/i18n/page-namespaces.ts
// The translation namespaces each routed page needs, so a page waits for them instead of drawing
// raw "[ns.key]" text on the first open (module namespaces are loaded on demand, and
// `react.useSuspense` is off, so a component that mounts before its namespace arrives shows keys).
//
// Key = the page file's name (`src/pages/**/<Key>.tsx`). The first entry is the module's own
// namespace, the rest are the namespaces its panels borrow. `lazyPage` in `router.tsx` loads them
// together with the page code; `page-namespace-gate.test.ts` checks every routed page has an entry,
// that each `useTranslation("…")` in the page file is listed, and that the locale files exist.
import { i18n } from "./config";

export const PAGE_NAMESPACES: Record<string, readonly string[]> = {
  EquipmentPage: ["equipment", "pm", "ot", "di", "documentation", "reference"],
  AssetImportPage: ["equipment", "imports"],
  DataImportPage: ["imports", "reference", "org", "inventory"],
  RequestsPage: ["di", "equipment"],
  WorkOrdersPage: ["ot", "equipment", "permits", "activity", "personnel"],
  PlanningPage: ["planning", "ot", "personnel"],
  PmPage: ["pm", "equipment"],
  ComponentShowcase: [],
  PermitsPage: ["permits", "ot", "equipment", "training"],
  InspectionsPage: ["inspections", "equipment"],
  MyPadlocksPage: ["permits"],
  TrainingPage: ["training", "personnel"],
  InventoryPage: ["inventory"],
  AnalyticsModuleLayout: ["reports", "dashboard", "reliability"],
  AnalyticsDashboardsPage: ["reports", "dashboard", "reliability"],
  AnalyticsTemplatesPage: ["reports"],
  AnalyticsSchedulesPage: ["reports"],
  AnalyticsHistoryPage: ["reports"],
  RamsHomePage: ["reliability"],
  RamsBadActorsPage: ["reliability"],
  RamsDecisionsPage: ["reliability"],
  RamsStudiesPage: ["reliability"],
  RamsNewStudyPage: ["reliability"],
  RamsDataQualityPage: ["reliability"],
  RamsStudyPage: ["reliability"],
  BudgetPage: ["budget"],
  PersonnelPage: ["personnel", "training", "reference", "org"],
  AdminPage: ["admin", "users", "auth", "settings"],
  UnauthorizedPage: ["auth"],
  OrgPage: ["org"],
  LookupsPage: ["reference", "notifications", "personnel", "reliability", "permits"],
  DocumentationModuleLayout: ["documentation"],
  DocumentationCategoryPage: ["documentation"],
  ArchivePage: ["archive"],
  NotificationsPage: ["notifications"],
  SettingsPage: ["settings", "admin", "activity", "notifications"],
  HelpPage: ["help"],
  LoginPage: ["auth"],
  SetupInitialAdminPage: ["auth"],
};

/**
 * Resolves once the page's namespaces are loaded. A missing or failing locale file never blocks
 * the page: it then falls back to the backend text or the key, as before.
 */
export function loadPageNamespaces(page: string): Promise<void> {
  const namespaces = PAGE_NAMESPACES[page];
  if (!namespaces || namespaces.length === 0) return Promise.resolve();
  return i18n
    .loadNamespaces([...namespaces])
    .then(() => undefined)
    .catch(() => undefined);
}
