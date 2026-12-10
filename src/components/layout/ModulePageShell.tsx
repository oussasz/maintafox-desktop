import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { mfLayout } from "@/design-system/tokens";
import { cn } from "@/lib/utils";

/** Least room the list area keeps under the header, filters and tiles. */
const MIN_WORKSPACE_HEIGHT = "min-h-[23.5rem]";

export interface ModulePageShellProps {
  /** If set, replaces the default icon + title + description block */
  headerLeft?: ReactNode;
  icon?: LucideIcon;
  title?: ReactNode;
  /** Total number of records behind the page (rendered as a count badge next to the title). */
  count?: number | null;
  /** What the count is, shown after it ("56 équipements") when the number alone is unclear. */
  countLabel?: string;
  description?: ReactNode;
  actions?: ReactNode;
  /**
   * A row of its own under the title and actions, right-aligned: the view switcher, filter toggle
   * and refresh, so the action buttons keep the title row.
   */
  toolbar?: ReactNode;
  /** Second row under header (search/filters) — uses `mfLayout.moduleFilterBar` */
  filterBar?: React.ReactNode;
  children: ReactNode;
  className?: string;
  /**
   * Classes for the padded region inside the workspace scroll area.
   * Defaults to `mfLayout.moduleWorkspaceBody` (`p-4`, same as DI list gutter).
   * Pass `null` for full-bleed content (e.g. kanban).
   */
  bodyClassName?: string | null;
}

/**
 * Standard module layout matching **Demandes d’intervention** and **Ordres de travail**:
 * `moduleRoot` → header row → optional filter row → workspace → scrollable inner.
 */
export function ModulePageShell({
  headerLeft,
  icon: Icon,
  title,
  count,
  countLabel,
  description,
  actions,
  toolbar,
  filterBar,
  children,
  className,
  bodyClassName,
}: ModulePageShellProps) {
  const left =
    headerLeft ??
    (title != null ? (
      <div className={cn(mfLayout.moduleTitleRow, "items-start sm:items-center")}>
        {Icon ? <Icon className={mfLayout.moduleHeaderIcon} /> : null}
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className={mfLayout.moduleTitle}>{title}</h1>
            {count != null ? (
              <Badge variant="secondary" className={mfLayout.moduleCount}>
                {count}
                {countLabel ? ` ${countLabel}` : null}
              </Badge>
            ) : null}
          </div>
          {description ? <p className="mt-0.5 text-sm text-text-muted">{description}</p> : null}
        </div>
      </div>
    ) : null);

  const inner =
    bodyClassName === null ? (
      children
    ) : (
      <div className={bodyClassName ?? mfLayout.moduleWorkspaceBody}>{children}</div>
    );

  return (
    <div className={cn(mfLayout.moduleRoot, "overflow-y-auto", className)}>
      <header className={mfLayout.moduleHeader}>
        {/* flex-1 without min-w-0: never narrower than the one-line title, so the
            actions wrap to a second row first; the description still wraps. */}
        <div className="flex-1">{left}</div>
        {actions ? <div className={mfLayout.moduleHeaderActions}>{actions}</div> : null}
        {toolbar ? (
          <div className="flex basis-full flex-wrap items-center justify-end gap-f8">{toolbar}</div>
        ) : null}
      </header>
      {filterBar}
      {/* The list keeps a floor of room (about six rows and the pager): when tiles and filters leave
          less, the page scrolls instead of squeezing the table to nothing. */}
      <div className={cn(mfLayout.moduleWorkspace, MIN_WORKSPACE_HEIGHT)}>
        <div className={mfLayout.moduleWorkspaceInner}>{inner}</div>
      </div>
    </div>
  );
}
