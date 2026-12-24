/** The guided tours of the app; each stop names a `data-guide` mark on its screen. */
import type { GuidedTourDefinition } from "./tours";

export const GUIDED_TOURS: readonly GuidedTourDefinition[] = [
  {
    id: "home",
    navKey: "dashboard",
    stops: ["home-menu", "home-attention", "home-search", "home-account", "home-guide"],
  },
  { id: "org", navKey: "org", stops: ["org-tree", "org-draft", "org-levels", "org-publish"] },
  {
    id: "equipment",
    navKey: "equipment",
    stops: ["equipment-create", "equipment-views", "equipment-list"],
  },
  {
    id: "orders",
    navKey: "work-orders",
    stops: ["orders-breakdown", "orders-create", "orders-list", "orders-views"],
  },
  {
    id: "requests",
    navKey: "requests",
    stops: ["requests-create", "requests-queues", "requests-list"],
  },
  { id: "pm", navKey: "pm", stops: ["pm-create", "pm-forecast", "pm-views"] },
  {
    id: "planning",
    navKey: "planning",
    stops: ["planning-ready", "planning-blocked", "planning-crew", "planning-views"],
  },
  {
    id: "personnel",
    navKey: "personnel",
    stops: ["personnel-teams", "personnel-create", "personnel-availability", "personnel-calendar"],
  },
  {
    id: "stock",
    navKey: "inventory",
    stops: ["stock-master", "stock-issueDesk", "stock-procurement", "stock-controls"],
  },
];
