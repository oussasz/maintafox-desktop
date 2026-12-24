/**
 * The paper permit on the work order: what is expected, and who last confirmed it and when. Where
 * the permits module is not in the licence it takes the place of the permit card; a confirmation
 * given before the module was bought stays readable.
 */
import { HardHat } from "lucide-react";
import { useTranslation } from "react-i18next";

import { usePermitTypeName } from "@/components/permits/permit-type-name";
import { mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { permitOnPaper, permitTypesAsked } from "@/lib/paper-permit";
import { cn } from "@/lib/utils";
import type { WorkOrder } from "@shared/ipc-types";

/** The texts of the line: the need (null when the permit is not on paper) and its confirmation. */
export function usePaperPermitText(wo: WorkOrder): { need: string | null; confirmed: string } {
  const { t } = useTranslation("ot");
  const { formatDateTime } = useFormatters();
  const typeName = usePermitTypeName();
  const types = permitTypesAsked(wo)
    .map((p) => typeName(p.permit_type_code, p.permit_type_name))
    .join(", ");
  const at = wo.paper_permit?.confirmed_at;
  const name = wo.paper_permit?.confirmed_by_name;
  return {
    need: !permitOnPaper(wo)
      ? null
      : types
        ? t("paperPermit.requiredTypes", { types })
        : t("paperPermit.required"),
    confirmed: !at
      ? t("paperPermit.notConfirmed")
      : name
        ? t("paperPermit.confirmed", { name, date: formatDateTime(at) })
        : t("paperPermit.confirmedNoName", { date: formatDateTime(at) }),
  };
}

export function PaperPermitLine({ wo, className }: { wo: WorkOrder; className?: string }) {
  const { need, confirmed } = usePaperPermitText(wo);
  if (!wo.paper_permit) return null;
  return (
    <section
      data-testid="wo-paper-permit"
      className={cn(
        "flex items-start gap-3 rounded-tile border px-3 py-2 text-sm",
        need ? mfTone.warning.panel : "border-surface-border",
        className,
      )}
    >
      <HardHat className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        {need ? <p className="font-medium">{need}</p> : null}
        <p className="text-xs text-text-secondary">{confirmed}</p>
      </div>
    </section>
  );
}
