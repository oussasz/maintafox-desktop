import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { Voyant } from "@/components/ui/status-chip";
import type { Tone } from "@/design-system/tone";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center h-f21 whitespace-nowrap rounded-chip border px-f8 py-0 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground hover:bg-primary/80",
        secondary:
          "border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80",
        destructive:
          "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/80",
        outline: "text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {
  /**
   * Marks the badge as a STATE (expired, to review, active…): it then renders as a voyant (machine
   * light) in this tone followed by the label, exactly like `StatusChip`. Count and tag badges
   * keep the default look and do not pass a tone.
   */
  tone?: Tone | undefined;
}

function Badge({ className, variant, tone, children, ...props }: BadgeProps) {
  if (tone) {
    return (
      <div
        className={cn(
          "inline-flex h-f21 max-w-full items-center gap-f8 whitespace-nowrap text-xs font-normal text-foreground",
          className,
        )}
        {...props}
      >
        <Voyant tone={tone} />
        <span className="min-w-0 truncate">{children}</span>
      </div>
    );
  }
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props}>
      {children}
    </div>
  );
}

export { Badge, badgeVariants };
