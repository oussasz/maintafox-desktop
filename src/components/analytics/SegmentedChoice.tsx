/**
 * Segmented choice (role, period, chart metric): one pill group, one value, radio semantics. Uses
 * the same group and button classes as the module view toggle so all segmented controls match.
 */
import { mfLayout } from "@/design-system/tokens";
import { cn } from "@/lib/utils";

export interface SegmentedChoiceProps<V extends string> {
  value: V;
  options: { value: V; label: string }[];
  onChange: (value: V) => void;
  ariaLabel: string;
  className?: string;
}

export function SegmentedChoice<V extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: SegmentedChoiceProps<V>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(mfLayout.viewToggleGroup, className)}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={cn(
              mfLayout.viewToggleButton,
              "whitespace-nowrap",
              active
                ? "bg-primary text-primary-foreground shadow-soft"
                : "text-text-secondary hover:bg-surface-3 hover:text-text-primary",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
