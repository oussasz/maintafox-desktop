/**
 * Who approves a submitted requisition or purchase order, and why the signed-in user cannot.
 *
 * The backend decides (`inv.approve`, separation of duties, approval limits that fail closed);
 * these helpers only make the rule visible: the roles named are those holding the approval right
 * with a limit covering the document amount (`list_inventory_procurement_approver_roles`).
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { WorkingRulesLink } from "@/components/settings/WorkingRulesLink";
import { usePermissions } from "@/hooks/use-permissions";
import { formerRoleOf, useRoleText } from "@/lib/role-labels";
import {
  type ApprovalDocumentType,
  type ProcurementApproverRoles,
  listProcurementApproverRoles,
} from "@/services/inventory-service";
import { useSessionStore } from "@/store/session-store";
import { P } from "@shared/rbac/permissions.generated";

/** Why "Approuver" is greyed on a document (translated; null: nothing in the interface stops it). */
interface ApprovalBlocker {
  reason: string | null;
  /** The only obstacle is that the signed-in user wrote it, which a working rule lifts. */
  ownDocument: boolean;
}

/**
 * Whether the signed-in user can approve a document written by `authorId`; `authorMayApprove`: the
 * sites let its author approve it (`author_may_approve`). The backend still checks the approval limit.
 */
export function useApprovalBlocker(
  authorId: number | null,
  authorMayApprove: boolean,
): ApprovalBlocker {
  const blockerFor = useApprovalBlockerFor();
  const reason = blockerFor(authorId, !authorMayApprove);
  return { reason, ownDocument: reason !== null && blockerFor(authorId, false) === null };
}

/** The reason under the open document, with the way out when a rule lifts it. */
export function ApprovalBlockerNote({ id, blocker }: { id: string; blocker: ApprovalBlocker }) {
  if (blocker.reason === null) return null;
  return (
    <div className="space-y-1">
      <p id={id} className="text-xs text-text-muted">
        {blocker.reason}
      </p>
      {blocker.ownDocument ? <WorkingRulesLink /> : null}
    </div>
  );
}

/**
 * The same rule for many documents at once (list row menus): returns a function from a document's
 * author to the reason the signed-in user cannot approve / reject it, or null.
 * - `requireAuthorDiffers`: false for rejecting, which only needs the rights, and where the sites let
 *   the author approve (`author_may_approve`).
 */
export function useApprovalBlockerFor(): (
  authorId: number | null,
  requireAuthorDiffers?: boolean,
) => string | null {
  const { t } = useTranslation("inventory");
  const { can } = usePermissions();
  const userId = useSessionStore((s) => s.info?.user_id ?? null);
  const canProcure = can(P.INV_PROCURE);
  const canApprove = can(P.INV_APPROVE);
  return useCallback(
    (authorId: number | null, requireAuthorDiffers = true) => {
      // The procurement commands need inv.procure before inv.approve.
      if (!canProcure) return t("procurement.approval.noProcure");
      if (!canApprove) return t("procurement.approval.noRight");
      if (requireAuthorDiffers && authorId != null && userId != null && authorId === userId) {
        return t("procurement.approval.ownDocument");
      }
      return null;
    },
    [canApprove, canProcure, t, userId],
  );
}

/** "À approuver par : …" for a submitted document; reloads when `reloadKey` changes. */
export function ApproverRolesLine({
  documentType,
  documentId,
  reloadKey,
}: {
  documentType: ApprovalDocumentType;
  documentId: number;
  reloadKey?: unknown;
}) {
  const { t } = useTranslation("inventory");
  const roleText = useRoleText();
  const [result, setResult] = useState<ProcurementApproverRoles | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setResult(null);
    setFailed(false);
    listProcurementApproverRoles(documentType, documentId)
      .then((value) => {
        if (!cancelled) setResult(value);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [documentType, documentId, reloadKey]);

  let text: string;
  if (failed) text = t("procurement.approval.approversUnavailable");
  else if (!result) text = t("procurement.approval.approversLoading");
  else if (result.role_names.length === 0) text = t("procurement.approval.approversNone");
  else {
    // A role of an earlier version takes the current role's name only when that role approves too:
    // alone, it is not the current role, whose holders may have no limit.
    const held = result.role_names;
    const names = held.map((name) => {
      const current = formerRoleOf(name);
      return roleText.label(current != null && held.includes(current) ? current : name);
    });
    text = t("procurement.approval.approvers", { roles: [...new Set(names)].join(", ") });
  }

  return (
    <div className="space-y-0.5 text-sm" role="status" data-testid="approver-roles">
      <p className="font-medium">{text}</p>
      {result && result.amount == null ? (
        <p className="text-xs text-text-muted">{t("procurement.approval.amountUnknown")}</p>
      ) : null}
    </div>
  );
}
