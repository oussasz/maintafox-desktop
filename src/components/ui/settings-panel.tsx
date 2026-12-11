import type { ReactNode } from "react";

import { PanelHeader } from "@/components/ui/panel-header";
import { mfCard } from "@/design-system/tokens";
import { cn } from "@/lib/utils";

export interface SettingsPanelProps {
  title?: ReactNode;
  description?: ReactNode;
  /** Buttons of the panel, at the far end of its header. */
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/**
 * One section of a Settings tab: the shared panel (`mfCard.panel`) under a section header
 * (`PanelHeader level={3}`). Panels of a tab sit one under the other; none draws its own card.
 */
export function SettingsPanel({
  title,
  description,
  actions,
  children,
  className,
  "data-testid": testId,
}: SettingsPanelProps) {
  return (
    <section className={cn(mfCard.panel, "min-w-0 space-y-f13", className)} data-testid={testId}>
      {title ? (
        <PanelHeader level={3} title={title} description={description} actions={actions} />
      ) : null}
      {children}
    </section>
  );
}
