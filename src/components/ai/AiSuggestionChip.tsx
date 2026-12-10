import { useTranslation } from "react-i18next";

import { AiMark } from "@/components/ai/AiMark";
import { cn } from "@/lib/utils";

const CHIP =
  "inline-flex shrink-0 items-center gap-f2 whitespace-nowrap rounded-sm border border-primary/40 bg-primary/10 px-f3 py-f2 text-[10px] font-medium leading-none text-text-primary";

/**
 * "Suggestion IA" beside a field the AI filled: shown until the person changes the value. The
 * one renderer for an AI-suggested value (close-out coding, history queue). With `onConfirm`, the
 * value waits for the person's click ("IA · à confirmer") before it can be saved.
 */
export function AiSuggestionChip({
  className,
  onConfirm,
  field,
}: {
  className?: string;
  onConfirm?: (() => void) | undefined;
  /** The field's label, so each confirm button says which value it confirms. */
  field?: string | undefined;
}) {
  const { t } = useTranslation("assistant");
  if (onConfirm) {
    return (
      <button
        type="button"
        className={cn(
          CHIP,
          "cursor-pointer border-dashed hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
        title={t("coding.confirmHint")}
        aria-label={field ? t("coding.confirmField", { field }) : t("coding.confirm")}
        onClick={onConfirm}
        data-testid="ai-suggestion-confirm"
      >
        <AiMark className="!h-f8 !w-f8" />
        {t("coding.confirm")}
      </button>
    );
  }
  return (
    <span
      className={cn(CHIP, className)}
      title={t("coding.suggestionHint")}
      data-testid="ai-suggestion-chip"
    >
      <AiMark className="!h-f8 !w-f8" />
      {t("coding.suggestion")}
    </span>
  );
}
