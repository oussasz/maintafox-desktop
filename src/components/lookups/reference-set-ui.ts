/**
 * Presentation of reference set versions and of the synthetic (live table) domains.
 * No business rule here: what a user may do comes from the governance capabilities (IPC).
 */

import type { Tone } from "@/design-system/tone";
import type { ReferenceSet } from "@shared/ipc-types";

/** Lifecycle of a versioned set → tone (same vocabulary as every other module). */
export const REFERENCE_SET_STATUS_TONE: Record<string, Tone> = {
  draft: "progress",
  validated: "info",
  published: "success",
  superseded: "neutral",
};

const SET_STATUS_LABEL_KEY: Record<string, string> = {
  draft: "browser.status.draft",
  validated: "browser.status.validated",
  published: "browser.status.published",
  superseded: "browser.status.superseded",
};

/** i18n key (namespace `reference`) of a set status; unknown statuses read as "unknown status". */
export function referenceSetStatusLabelKey(status: string): string {
  return SET_STATUS_LABEL_KEY[status] ?? "browser.status.unknown";
}

/**
 * Synthetic domains are live tables of other modules (work-order types, inventory families, …)
 * shown in the Reference data tree. They have no versions: negative ids mark them.
 */
export function isSyntheticReferenceId(id: number | null | undefined): boolean {
  return id != null && id < 0;
}

/** Category B domains are one working catalogue: versions are not shown to users. */
export function isWorkingCatalogCategory(category: string | null | undefined): boolean {
  return category === "operational_dictionary";
}

/** The draft (or validated candidate) of a domain, if one is in progress. */
export function pendingCandidateSet(sets: readonly ReferenceSet[]): ReferenceSet | null {
  return (
    [...sets]
      .filter((s) => s.status === "draft" || s.status === "validated")
      .sort((a, b) => b.version_no - a.version_no)[0] ?? null
  );
}

const SYNTHETIC_DOMAIN_NAME_KEY: Record<string, string> = {
  "INVENTORY.ARTICLE_FAMILY": "synthetic.domains.articleFamilies",
  "INVENTORY.TAX_CATEGORY": "synthetic.domains.taxCategories",
  "WORK.URGENCY_SCALE": "synthetic.domains.urgencyScale",
  "WO.WORK_ORDER_STATUSES": "synthetic.domains.woStatuses",
  "NOTIFICATION.RULES": "synthetic.domains.notificationRules",
  "NOTIFICATION.CATEGORIES": "synthetic.domains.notificationCategories",
  "PERMIT.TYPES": "synthetic.domains.permitTypes",
  "RELIABILITY.FMECA_SCALES": "synthetic.domains.fmecaScales",
  "MSG.GROUPS": "synthetic.domains.messagingGroups",
};

/**
 * Name shown for a domain: translated for the synthetic live tables and for the lists Maintafox
 * provides (`domainLabels.<CODE with dots as underscores>`); the stored name for a company's own
 * list, or for a provided list with no translation yet.
 */
export function referenceDomainLabel(
  domain: { id: number; code: string; name: string },
  t: (key: string) => string,
): string {
  if (isSyntheticReferenceId(domain.id)) {
    const key = SYNTHETIC_DOMAIN_NAME_KEY[domain.code];
    if (key) return t(key);
  }
  const key = `domainLabels.${domain.code.replace(/\./g, "_")}`;
  const translated = t(key);
  return translated && !translated.includes(key) ? translated : domain.name;
}

/**
 * Domain groups of the Reference data tree (presentation only), in display order. A list belongs
 * to a group by the module prefix of its code (DI, WORK, ...); the label of each group is
 * `groups.<id>` in the reference locale. Lists whose prefix is unknown fall in "other".
 */
export const REFERENCE_DOMAIN_GROUPS = [
  "requests",
  "workOrders",
  "preventive",
  "equipment",
  "stock",
  "permits",
  "personnel",
  "reliability",
  "finance",
  "measures",
  "messaging",
  "other",
] as const;

export type ReferenceDomainGroup = (typeof REFERENCE_DOMAIN_GROUPS)[number];

const DOMAIN_GROUP_BY_PREFIX: Record<string, ReferenceDomainGroup> = {
  DI: "requests",
  WORK: "workOrders",
  WO: "workOrders",
  PM: "preventive",
  PLANNING: "preventive",
  EQUIPMENT: "equipment",
  INVENTORY: "stock",
  PERMIT: "permits",
  PERSONNEL: "personnel",
  ORG: "personnel",
  RELIABILITY: "reliability",
  FINANCE: "finance",
  MEASURE: "measures",
  DOCUMENT: "measures",
  NOTIFICATION: "measures",
  MSG: "messaging",
};

/** The group a list is shown under, from the module prefix of its code. */
export function referenceDomainGroup(code: string): ReferenceDomainGroup {
  const prefix = code.split(/[._]/)[0]?.toUpperCase() ?? "";
  return DOMAIN_GROUP_BY_PREFIX[prefix] ?? "other";
}
