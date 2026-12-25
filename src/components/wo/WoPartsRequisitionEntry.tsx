/**
 * "Créer une demande d'achat" on the work order sheet (L6-11): a button of the cost line, shown
 * when a part is short. It opens the shortage of the work order with the same button per article
 * as the planning panel (`WoShortageSection`), or goes to that block where the planning panel
 * already shows it. Nothing is shown without `inv.procure`, on a closed or cancelled order, or
 * when no part is short.
 */

import { ShoppingCart } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { WO_SHORTAGE_ANCHOR, WoShortageSection } from "@/components/wo/WoShortageSection";
import { usePlantWideAccess } from "@/components/wo/WoSiteScope";
import { onWoCostChanged } from "@/lib/wo-cost-events";
import {
  checkWoPartStockAvailability,
  listWorkOrderRequisitionNumbers,
} from "@/services/inventory-service";
import type { WoMaterialReadiness } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

/** Statuses that still use parts: a request raised from them can still serve the work order. */
export const REQUISITION_ENTRY_STATES: ReadonlySet<string> = new Set([
  "planning",
  "ready",
  "in_progress",
  "on_hold",
]);

interface WoPartsRequisitionEntryProps {
  woId: number;
  statusCode: string;
  /** The planning panel is on screen with its own shortage block: the button goes there. */
  shownInPlan?: boolean;
  /** A change reads the stock again (a saved plan, another tab). */
  refreshKey?: string;
}

export function WoPartsRequisitionEntry({
  woId,
  statusCode,
  shownInPlan = false,
  refreshKey,
}: WoPartsRequisitionEntryProps) {
  const { t } = useTranslation("ot");
  // The stock check needs inv.view and the request inv.procure (both plant-wide, as the backend).
  const access = usePlantWideAccess();
  const canProcure = access.can(P.INV_PROCURE) && access.can(P.INV_VIEW);
  const open = REQUISITION_ENTRY_STATES.has(statusCode);
  const [readiness, setReadiness] = useState<WoMaterialReadiness | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [allRequested, setAllRequested] = useState(false);
  // A part saved or cancelled, or a request raised, while the sheet is open.
  const [changes, setChanges] = useState(0);
  useEffect(() => onWoCostChanged(woId, () => setChanges((n) => n + 1)), [woId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey re-reads the stock
  useEffect(() => {
    if (!canProcure || !open) {
      setReadiness(null);
      return;
    }
    let cancelled = false;
    void checkWoPartStockAvailability(woId)
      .then(async (result) => {
        if (cancelled) return;
        setReadiness(result);
        if (result.shortages.length === 0) return;
        const numbers = await listWorkOrderRequisitionNumbers(woId).catch(
          (): Record<number, string> => ({}),
        );
        if (!cancelled) {
          setAllRequested(result.shortages.every((s) => numbers[s.article_id] !== undefined));
        }
      })
      .catch(() => {
        if (!cancelled) setReadiness(null);
      });
    return () => {
      cancelled = true;
    };
  }, [woId, canProcure, open, refreshKey, changes]);

  const short =
    readiness != null && !readiness.is_fully_available && readiness.shortages.length > 0;
  if (!canProcure || !open || !short) return null;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        {...(shownInPlan ? {} : { "aria-expanded": expanded })}
        onClick={() => {
          if (shownInPlan) {
            document
              .getElementById(WO_SHORTAGE_ANCHOR)
              ?.scrollIntoView?.({ behavior: "smooth", block: "start" });
          } else setExpanded((v) => !v);
        }}
      >
        <ShoppingCart aria-hidden />
        {t(
          allRequested ? "planning.shortage.requestPending" : "planning.shortage.createRequisition",
        )}
      </Button>
      {expanded && !shownInPlan ? (
        <div className="order-last basis-full">
          <WoShortageSection woId={woId} readiness={readiness} />
        </div>
      ) : null}
    </>
  );
}
