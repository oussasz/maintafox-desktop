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
  // The equipment record: its sections borrow the same panels (OT/DI forms, PM, documents, history).
  AssetRecordPage: ["equipment", "pm", "ot", "di", "documentation", "reference", "reliability"],
  AssetImportPage: ["equipment", "imports"],
  DataImportPage: ["imports", "reference", "org", "inventory"],
  RequestsPage: ["di", "equipment", "reference"],
  WorkOrdersPage: [
    "ot",
    "equipment",
    "permits",
    "activity",
    "personnel",
    "planning",
    "documentation",
    "reference",
  ],
  PlanningPage: ["planning", "ot", "personnel", "equipment"],
  PmPage: ["pm", "equipment", "reference"],
  ComponentShowcase: [],
  PermitsPage: ["permits", "ot", "equipment", "training"],
  InspectionsPage: ["inspections", "equipment", "planning"],
  MyPadlocksPage: ["permits"],
  TrainingPage: ["training", "personnel", "planning"],
  InventoryPage: ["inventory", "equipment", "reference", "admin"],
  AnalyticsModuleLayout: ["reports", "dashboard", "reliability"],
  AnalyticsDashboardsPage: ["reports", "dashboard", "reliability"],
  AnalyticsTemplatesPage: ["reports"],
  AnalyticsSchedulesPage: ["reports"],
  AnalyticsHistoryPage: ["reports"],
  RamsHomePage: ["reliability"],
  AssistantPage: ["assistant", "ot", "equipment"],
  RamsBadActorsPage: ["reliability"],
  RamsDecisionsPage: ["reliability"],
  RamsStudiesPage: ["reliability", "equipment"],
  RamsNewStudyPage: ["reliability"],
  RamsDataQualityPage: ["reliability"],
  RamsStudyPage: ["reliability", "equipment"],
  BudgetPage: ["budget"],
  PersonnelPage: ["personnel", "training", "reference", "org", "equipment"],
  AdminPage: ["admin", "users", "auth", "settings", "personnel"],
  UnauthorizedPage: ["auth"],
  OrgPage: ["org", "equipment"],
  LookupsPage: ["reference", "notifications", "personnel", "reliability", "permits"],
  DocumentationModuleLayout: ["documentation"],
  DocumentationCategoryPage: ["documentation", "equipment"],
  ArchivePage: ["archive"],
  NotificationsPage: ["notifications", "permits"],
  SettingsPage: [
    "settings",
    "admin",
    "activity",
    "ot", // the activity log names the statuses of a work order
    "notifications",
    "diagnostics",
    "reference",
    "assistant",
    "personnel",
  ],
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
