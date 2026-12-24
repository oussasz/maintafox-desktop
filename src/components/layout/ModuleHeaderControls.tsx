/**
 * Module header controls — the right-hand toolbar of every module page (OT/DI pattern):
 *   [primary create action] [view switcher] [filter toggle] [refresh]
 *
 * Icon-only controls always carry an accessible name (aria-label + tooltip) and are 34 × 34.
 */
import type { LucideIcon } from "lucide-react";
import { Filter, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { mfLayout } from "@/design-system/tokens";
import { cn } from "@/lib/utils";

export interface ViewOption<V extends string> {
  value: V;
  label: string;
  icon: LucideIcon;
  /** Hide the option (e.g. permission-gated views). */
  hidden?: boolean;
}

export interface ViewToggleProps<V extends string> {
  value: V;
  options: ViewOption<V>[];
  onChange: (value: V) => void;
  /** Mark for a guided tour (`tour-list`). */
  guide?: string;
}

/** Segmented view switcher (list / board / calendar / dashboard …). */
export function ViewToggle<V extends string>({
  value,
  options,
  onChange,
  guide,
}: ViewToggleProps<V>) {
  const { t } = useTranslation("common");
  const visible = options.filter((o) => !o.hidden);
  if (visible.length < 2) return null;
  return (
    <div
      role="radiogroup"
      aria-label={t("ds.view.label")}
      className={mfLayout.viewToggleGroup}
      data-guide={guide}
    >
      {visible.map(({ value: v, label, icon: Icon }) => {
        const active = v === value;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={label}
            title={label}
            onClick={() => onChange(v)}
            className={cn(
              mfLayout.viewToggleButton,
              active
                ? "bg-primary text-primary-foreground shadow-soft"
                : "text-text-secondary hover:bg-surface-3 hover:text-text-primary",
            )}
          >
            <Icon className="size-f13" aria-hidden />
            {/* The current view always says its name; the others from a wide window on. */}
            <span aria-hidden className={active ? "inline" : "hidden xl:inline"}>
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export interface FilterToggleButtonProps {
  open: boolean;
  onToggle: () => void;
  /** Number of active filters, shown as a counter when the bar is hidden. */
  activeCount?: number;
}

export function FilterToggleButton({ open, onToggle, activeCount = 0 }: FilterToggleButtonProps) {
  const { t } = useTranslation("common");
  const label = open ? t("ds.toolbar.hideFilters") : t("ds.toolbar.showFilters");
  return (
    <Button
      type="button"
      variant={open ? "secondary" : "outline"}
      className={cn(mfLayout.toolbarIconButton, "relative")}
      onClick={onToggle}
      aria-pressed={open}
      aria-label={label}
      title={label}
    >
      <Filter aria-hidden />
      {!open && activeCount > 0 ? (
        <span className="absolute -right-f3 -top-f3 flex h-f13 min-w-f13 items-center justify-center rounded-chip bg-accent px-f3 text-2xs font-semibold leading-none text-accent-foreground">
          {activeCount}
        </span>
      ) : null}
    </Button>
  );
}

export interface RefreshButtonProps {
  onRefresh: () => void;
  loading?: boolean;
}

export function RefreshButton({ onRefresh, loading = false }: RefreshButtonProps) {
  const { t } = useTranslation("common");
  const label = loading ? t("ds.toolbar.refreshing") : t("ds.toolbar.refresh");
  return (
    <Button
      type="button"
      variant="outline"
      className={mfLayout.toolbarIconButton}
      onClick={onRefresh}
      disabled={loading}
      aria-label={label}
      title={label}
    >
      <RefreshCw className={cn(loading && "animate-spin")} aria-hidden />
    </Button>
  );
}
