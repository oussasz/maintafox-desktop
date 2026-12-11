import type { ReactNode } from "react";

import { mfEntityForm } from "@/design-system/tokens";
import { cn } from "@/lib/utils";

export interface PanelHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Buttons of the panel, at the far end of the header. */
  actions?: ReactNode;
  /**
   * 2 (default): the title of a whole page or tab (`text-title`).
   * 3: the title of one panel inside it (section title, caption under it).
   */
  level?: 2 | 3;
  className?: string;
}

/**
 * Header of a settings / admin panel: the title, what the panel is for, and its actions. One
 * recipe, so no panel hand-rolls an `h2 text-lg`.
 */
export function PanelHeader({
  title,
  description,
  actions,
  level = 2,
  className,
}: PanelHeaderProps) {
  const section = level === 3;
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-f13", className)}>
      <div className="min-w-0 space-y-f3">
        {section ? (
          <h3 className={mfEntityForm.sectionTitle}>{title}</h3>
        ) : (
          <h2 className={mfEntityForm.title}>{title}</h2>
        )}
        {description ? (
          <p className={section ? mfEntityForm.sectionDescription : "text-sm text-text-secondary"}>
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-f8">{actions}</div> : null}
    </div>
  );
}
