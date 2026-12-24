/**
 * "Permis obligatoire (règle : …)", told before the order is created or the machine saved. It only
 * tells: the engine applies the plant's rules itself when the order is written.
 */
import { ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PermitPreviewState } from "@/components/permits/use-permit-preview";
import { mfTone } from "@/design-system/tone";
import { useLicenceModules } from "@/hooks/use-licence-modules";
import { cn } from "@/lib/utils";
import { P } from "@shared/rbac/permissions.generated";

export function PermitPreviewNote({
  preview,
  subject,
  className,
}: {
  preview: PermitPreviewState;
  /** An order being written, or a machine being described (then: each of its orders). */
  subject: "order" | "machine";
  className?: string;
}) {
  const { t } = useTranslation("ot");
  const { loading, includes } = useLicenceModules();
  if (preview.failed) {
    return (
      <p
        role="note"
        className={cn("text-xs text-text-muted", className)}
        data-testid="permit-preview-failed"
      >
        {t("permitPreview.unread")}
      </p>
    );
  }
  if (preview.items.length === 0) return null;
  const onPaper = !loading && !includes(P.PTW_VIEW);
  const rules = [
    ...new Set(preview.items.map((i) => i.rule_label ?? t("permitPreview.safetyRequest"))),
  ].join(" ; ");
  return (
    <p
      role="note"
      className={cn(
        "flex items-start gap-2 rounded-tile border px-3 py-2 text-sm",
        mfTone.warning.panel,
        className,
      )}
      data-testid="permit-preview"
    >
      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>{t(`permitPreview.${subject}${onPaper ? "Paper" : ""}`, { rules })}</span>
    </p>
  );
}
