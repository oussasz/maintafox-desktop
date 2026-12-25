/**
 * Shared completion / closeout readiness checklist.
 */

import { Check, Minus, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { WoCompletionGate } from "@shared/ipc-types";

import { undeterminedCauseRule } from "./closeout-form";

/**
 * Where to fix a gate. "Cause non encore connue" is offered only where the policy accepts it; a
 * non-stock part has no quantity to enter, its receipt gives it.
 */
function fixKeys(gate: WoCompletionGate): string[] {
  const boxRefused = undeterminedCauseRule([gate])?.allowed === false;
  const own = `completion.gates.fix.${boxRefused ? "ROOT_CAUSE_WRITTEN" : gate.code}`;
  if (!gate.awaiting_purchase) return [own];
  const purchase = "completion.gates.fix.PARTS_AWAITING_PURCHASE";
  return gate.awaiting_purchase.other_lines > 0 ? [purchase, own] : [purchase];
}

export function WoCompletionGatesChecklist({
  gates,
  title,
  showBlockingCount = true,
}: {
  gates: WoCompletionGate[];
  title?: string;
  showBlockingCount?: boolean;
}) {
  const { t } = useTranslation("ot");
  const visible = gates.filter((g) => g.required);
  const blocking = visible.filter((g) => !g.passed).length;
  const { done, total } = completionGatesProgress(gates);

  if (visible.length === 0) return null;

  return (
    <div className="space-y-2 rounded-tile border bg-muted/20 p-3">
      {title ? <p className="text-sm font-semibold">{title}</p> : null}
      <ul className="space-y-1.5">
        {visible.map((gate) => (
          <li key={gate.code} className="flex items-start gap-2 text-sm">
            {gate.not_applicable ? (
              <Minus className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            ) : gate.passed ? (
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-tone-success-fg" aria-hidden />
            ) : (
              <X className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
            )}
            <span className="min-w-0">
              <span
                className={
                  gate.not_applicable
                    ? "text-muted-foreground"
                    : gate.passed
                      ? "text-foreground"
                      : "text-destructive"
                }
              >
                {t(`completion.gates.${gate.code}`, { defaultValue: gate.code })}
              </span>
              {gate.passed && !gate.not_applicable ? null : (
                <span className="block text-xs text-muted-foreground">
                  {gate.not_applicable
                    ? t("completion.gates.notApplicable")
                    : fixKeys(gate)
                        .map((key) =>
                          t(key, { count: gate.awaiting_purchase?.lines ?? 0, defaultValue: "" }),
                        )
                        .join(" ")}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {showBlockingCount && blocking > 0 ? (
        <p className="border-t pt-2 text-xs text-muted-foreground">
          {t("completion.gates.blockingCount", { count: blocking, done, total })}
        </p>
      ) : null}
    </div>
  );
}

/** Items done out of those asked: one that is not applicable for now counts in neither. */
export function completionGatesProgress(gates: WoCompletionGate[]): {
  done: number;
  total: number;
} {
  const asked = gates.filter((g) => g.required && !g.not_applicable);
  return {
    done: asked.filter((g) => g.passed).length,
    total: asked.length,
  };
}
