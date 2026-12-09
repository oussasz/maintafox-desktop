import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";

export interface EntityDetailViewTab {
  id: string;
  label: string;
}

export interface EntityDetailViewSwitcherProps {
  tabs: EntityDetailViewTab[];
  activeId: string;
  onChange: (id: string) => void;
}

/**
 * Compact button switcher for Detail Workspace views. Always one row: when the panel is too narrow
 * for every view the row scrolls sideways (the active view is kept in sight) instead of wrapping
 * onto a second line.
 */
export function EntityDetailViewSwitcher({
  tabs,
  activeId,
  onChange,
}: EntityDetailViewSwitcherProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  return (
    <div className="flex flex-nowrap items-center gap-2 overflow-x-auto">
      {tabs.map((tab) => (
        <Button
          key={tab.id}
          ref={activeId === tab.id ? activeRef : undefined}
          type="button"
          size="compact"
          className="shrink-0 px-3 text-xs focus-visible:ring-inset focus-visible:ring-offset-0"
          variant={activeId === tab.id ? "default" : "outline"}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  );
}
