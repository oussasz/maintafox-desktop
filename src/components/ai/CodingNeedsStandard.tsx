import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

/** Stands where "Proposer" would be on a PC with the Léger model (see `canProposeCoding`). */
export function CodingNeedsStandard({ className }: { className?: string }) {
  const { t } = useTranslation("assistant");
  return (
    <p
      className={cn("min-w-0 text-xs text-muted-foreground", className)}
      data-testid="coding-needs-standard"
    >
      {t("coding.needsStandard")}
    </p>
  );
}
