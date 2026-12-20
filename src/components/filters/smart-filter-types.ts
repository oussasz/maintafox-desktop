import type { ReactNode } from "react";

/**
 * SmartFilterBar filter definition types.
 *
 * Pages own values and side effects (stores / IPC). This component is presentational
 * plus debounce/chip UX. URL sync is intentionally not handled here — adapters can
 * sync later without changing this API.
 */

export type SmartFilterOption = {
  value: string;
  label: string;
};

export type SmartFilterSelectDef = {
  id: string;
  kind: "select";
  label: string;
  options: SmartFilterOption[];
  /** Selected value, or null / allValue for “all”. */
  value: string | null;
  onChange: (value: string | null) => void;
  /** Sentinel for “all” in the Select (default `__all__`). */
  allValue?: string;
  allLabel?: string;
  /**
   * A filter that always has a value (a period): no "all" item, and it never counts as an active
   * filter or shows a chip, whatever its value. It does not enable Reset when it differs from its
   * default; the page's own reset puts it back.
   */
  hideAll?: boolean;
};

export type SmartFilterMultiSelectDef = {
  id: string;
  kind: "multi-select";
  label: string;
  options: SmartFilterOption[];
  value: string[];
  onChange: (value: string[]) => void;
};

export type SmartFilterDef = SmartFilterSelectDef | SmartFilterMultiSelectDef;

export type SmartFilterBarProps = {
  searchPlaceholder: string;
  /** Immediate controlled search text shown in the input. */
  searchValue: string;
  /**
   * Called with the settled search string after debounce (default 300ms).
   * Also called immediately when the search chip is cleared or reset runs via parent.
   */
  onSearchChange: (value: string) => void;
  /**
   * Optional: when provided, parent is notified of every keystroke so the input
   * stays controlled. If omitted, the bar keeps an internal draft synced from searchValue.
   */
  onSearchInputChange?: (value: string) => void;
  /** When false, omit the search input (Availability tab). Default true. */
  showSearch?: boolean;
  filters: SmartFilterDef[];
  resultCount?: number | null;
  /** Pre-translated count label, e.g. "12 results". */
  resultCountLabel?: string;
  onReset: () => void;
  debounceMs?: number;
  /**
   * Page actions (e.g. Personnaliser, Actualiser) placed at the end of the bar, after the reset
   * button, so a screen without a search box keeps one row.
   */
  actions?: ReactNode;
  /**
   * Filters the page keeps outside the bar (a date range, a toggle): counted in the active badge
   * and they keep Reset enabled; the page's own `onReset` clears them.
   */
  extraActiveCount?: number;
  className?: string;
};
