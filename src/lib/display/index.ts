/**
 * Presentation-only display formatters.
 * Never accept or render raw database IDs — callers pass enriched DTO fields.
 */

import i18n from "i18next";

const DASH = "—";

function trimOrEmpty(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/** Empty / whitespace → em dash. */
export function formatOrDash(value: string | null | undefined): string {
  const v = trimOrEmpty(value);
  return v.length > 0 ? v : DASH;
}

/** Asset business label: `CODE — Name`. */
export function formatAssetLabel(
  code: string | null | undefined,
  name: string | null | undefined,
): string {
  const c = trimOrEmpty(code);
  const n = trimOrEmpty(name);
  if (c && n) return `${c} — ${n}`;
  if (c) return c;
  if (n) return n;
  return DASH;
}

/** Person label: display name, else username; optional role suffix. */
export function formatPersonLabel(
  displayName: string | null | undefined,
  username?: string | null,
  role?: string | null,
): string {
  const primary = trimOrEmpty(displayName) || trimOrEmpty(username);
  if (!primary) return DASH;
  const r = trimOrEmpty(role);
  return r ? `${primary} (${r})` : primary;
}

/**
 * Prefix of the code given to the company's top unit at activation (see `tenant_bootstrap.rs`):
 * an internal identifier the user never chose.
 */
export const GENERATED_ROOT_CODE_PREFIX = "TENANT-ROOT-";

/** An org unit's code as people may see it: empty for the generated one. */
export function visibleOrgCode(code: string | null | undefined): string {
  const c = trimOrEmpty(code);
  return c.startsWith(GENERATED_ROOT_CODE_PREFIX) ? "" : c;
}

/** Org node label: `CODE — Name`, the name alone for the generated code (Phase 1; full path later). */
export function formatOrgNodeLabel(
  code: string | null | undefined,
  name: string | null | undefined,
): string {
  return formatAssetLabel(visibleOrgCode(code), name);
}

/**
 * A warehouse's name for the reader. The warehouse delivered with the program is stored in
 * English: it is shown translated, and never rewritten; a name the plant typed stays as typed.
 */
export function warehouseName(
  code: string | null | undefined,
  name: string | null | undefined,
): string {
  if (code === "MAIN" && name === "Main warehouse") {
    // Where the program's translations are not loaded (the phone app), the stored name stays.
    return i18n.t("common:warehouse.delivered", { defaultValue: name }) || name;
  }
  return name ?? "";
}

/**
 * Site / warehouse / location label: `CODE — Name` when name exists, else code only.
 * Prefer this over rendering bare codes when enrichment is available.
 */
export function formatSiteLabel(
  code: string | null | undefined,
  name: string | null | undefined,
): string {
  return formatAssetLabel(code, name === "Main warehouse" ? warehouseName(code, name) : name);
}

/** DI / WO business code. */
export function formatEntityCode(code: string | null | undefined): string {
  return formatOrDash(code);
}

export { DASH as DISPLAY_DASH };
export {
  elapsedMinutesBetween,
  formatDurationMinutes,
  formatHoursWorked,
  hoursToMinutes,
  type DurationFormatStyle,
} from "./format-duration";
