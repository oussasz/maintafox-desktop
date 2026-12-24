/**
 * The work order of a due date: a link to it, or "Créer l'ordre de travail" where it can be created
 * now (0.9.5, B5), so the empty cell itself offers the next step.
 */
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { Button } from "@/components/ui/button";
import type { PmOccurrenceRow } from "@/services/pm-service";
import { P } from "@shared/rbac/permissions.generated";

import { canCreateWorkOrder } from "./pm-model";

export function PmWorkOrderCell({
  occurrence,
  saving,
  onCreate,
}: {
  occurrence: PmOccurrenceRow;
  saving: boolean | undefined;
  onCreate: (occurrence: PmOccurrenceRow) => void;
}) {
  const { t } = useTranslation("pm");
  if (occurrence.linked_work_order_code) {
    return (
      <LinkedEntityBadge
        entity="work_order"
        code={occurrence.linked_work_order_code}
        entityId={occurrence.linked_work_order_id}
      />
    );
  }
  const none = <span className="text-xs text-text-muted">{t("labels.none")}</span>;
  if (!canCreateWorkOrder(occurrence)) return none;
  return (
    <PermissionGate permission={P.PM_EDIT} fallback={none}>
      {/* The row itself opens the plan. */}
      <span
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        role="presentation"
      >
        <Button size="sm" disabled={saving} onClick={() => onCreate(occurrence)}>
          {t("actions.createWorkOrder")}
        </Button>
      </span>
    </PermissionGate>
  );
}
