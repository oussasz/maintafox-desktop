import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Check, Loader2 } from "lucide-react";
import * as React from "react";

import { mfButton } from "@/design-system/tokens";
import { cn } from "@/lib/utils";

const buttonVariants = cva(mfButton.base, {
  variants: {
    variant: {
      default: mfButton.primary,
      destructive: mfButton.destructive,
      outline: mfButton.outline,
      secondary: mfButton.secondary,
      ghost: mfButton.ghost,
      link: mfButton.link,
    },
    size: {
      default: mfButton.sizeDefault,
      sm: mfButton.sizeSm,
      lg: mfButton.sizeLg,
      icon: mfButton.sizeIcon,
      compact: mfButton.sizeCompact,
      iconCompact: mfButton.sizeIconCompact,
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /**
   * The action is running: the label gives way to a small spinner inside the same box (the button
   * never changes size) and the button is disabled. Pass it, true or false, to opt in to the
   * label ↔ spinner ↔ check swap; leave it out and the button renders exactly as before.
   * Opting in wraps the children in one inline-flex label box: do not combine it with
   * `justify-between`, `truncate` or direct-child (`[&>svg]`) selectors on the same button.
   */
  loading?: boolean;
  /** The action just succeeded: the label gives way to a check mark; the caller resets it. */
  success?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant, size, asChild = false, loading, success, disabled, children, ...props },
    ref,
  ) => {
    if (asChild || (loading === undefined && success === undefined)) {
      const Comp = asChild ? Slot : "button";
      return (
        <Comp
          className={cn(buttonVariants({ variant, size, className }))}
          ref={ref}
          disabled={disabled}
          {...props}
        >
          {children}
        </Comp>
      );
    }
    // Label, spinner and check share one box: the label keeps its width (hidden, not removed) so
    // nothing around the button moves; the status sits on top of it.
    const status = loading ? "loading" : success ? "success" : undefined;
    return (
      <button
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={Boolean(disabled) || Boolean(loading)}
        aria-busy={loading ? true : undefined}
        data-status={status}
        {...props}
      >
        <span className="mf-btn-label">{children}</span>
        {status ? (
          <span key={status} className="mf-btn-status" aria-hidden>
            {status === "loading" ? <Loader2 className="animate-spin" /> : <Check />}
          </span>
        ) : null}
      </button>
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
