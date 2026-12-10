import { useTranslation } from "react-i18next";

import { AiMark } from "@/components/ai/AiMark";
import { cn } from "@/lib/utils";

/**
 * "Suggestion IA" beside a field the AI filled: shown until the person changes the value. The
 * one renderer for an AI-suggested value (close-out coding, history queue).
 */
export function AiSuggestionChip({ className }: { className?: string }) {
  const { t } = useTranslation("assistant");
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-f2 whitespace-nowrap rounded-sm border border-primary/40 bg-primary/10 px-f3 py-f2 text-[10px] font-medium leading-none text-text-primary",
        className,
      )}
      title={t("coding.suggestionHint")}
      data-testid="ai-suggestion-chip"
    >
      <AiMark className="!h-f8 !w-f8" />
      {t("coding.suggestion")}
    </span>
  );
}
