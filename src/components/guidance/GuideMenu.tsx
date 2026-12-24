/**
 * The "?" of the top bar: the one place that starts any guidance again, on every screen.
 * Presentation only.
 */
import { ChevronRight, CircleHelp, type LucideIcon } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export interface GuideMenuItem {
  id: string;
  icon: LucideIcon;
  title: string;
  detail: string;
  /** Cannot be opened now; `detail` says why. */
  disabled?: boolean;
  onSelect: () => void;
}

export function GuideMenu(props: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: GuideMenuItem[];
}) {
  return (
    <Popover open={props.open} onOpenChange={props.onOpenChange}>
      <PopoverTrigger
        id="mf-guide-button"
        data-guide="home-guide"
        aria-label={props.label}
        title={props.label}
        className="relative flex h-f34 w-f34 items-center justify-center rounded-control bg-surface-1 text-text-secondary shadow-soft transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CircleHelp className="size-f21" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(21rem,calc(100vw-26px))] p-f8">
        <ul className="grid gap-f3">
          {props.items.map(({ id, icon: Icon, title, detail, disabled, onSelect }) => (
            <li key={id}>
              <button
                type="button"
                disabled={disabled}
                onClick={onSelect}
                className="flex w-full items-center gap-f13 rounded-tile px-f13 py-f8 text-start transition-colors enabled:hover:bg-surface-2 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  aria-hidden
                  className="flex size-f34 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary dark:bg-primary/40 dark:text-white"
                >
                  <Icon className="size-f21" strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-text-primary">{title}</span>
                  <span className="block text-sm text-text-muted">{detail}</span>
                </span>
                <ChevronRight className="size-f13 shrink-0 text-text-muted" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
