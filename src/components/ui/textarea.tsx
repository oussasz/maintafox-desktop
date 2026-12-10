import * as React from "react";

import { AiFieldAssist } from "@/components/ai/AiFieldAssist";
import { cn } from "@/lib/utils";

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /**
   * The "IA" assist (Corriger / Reformuler / Compléter) at the bottom right: only on maintenance
   * fields where people write a narrative (work order, request, preventive, round notes).
   */
  aiAssist?: boolean;
}

const BASE =
  "flex min-h-[80px] w-full rounded-tile border border-input bg-background px-f13 py-f8 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, aiAssist = false, ...props }, ref) => {
    const field = React.useRef<HTMLTextAreaElement | null>(null);
    const setRefs = React.useCallback(
      (el: HTMLTextAreaElement | null) => {
        field.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      },
      [ref],
    );
    if (!aiAssist) {
      return <textarea className={cn(BASE, className)} ref={ref} {...props} />;
    }
    return (
      <AiFieldAssist fieldRef={field} disabled={props.disabled || props.readOnly}>
        <textarea className={cn(BASE, "pb-f21", className)} ref={setRefs} {...props} />
      </AiFieldAssist>
    );
  },
);
Textarea.displayName = "Textarea";

export { Textarea };
