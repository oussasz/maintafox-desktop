import { HardHat } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui";
import { StatusChip } from "@/components/ui/status-chip";
import { PERMIT_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useAccessAt } from "@/hooks/use-access-at";
import { describeAppError } from "@/lib/app-error";
import {
  TERMINAL_PERMIT_STATUSES,
  type WorkPermitRecord,
  getPermitForWorkOrder,
} from "@/services/permit-service";
import { P } from "@shared/rbac/permissions.generated";

import { PERMIT_QUERY_CREATE_FOR_WO, PERMIT_QUERY_SELECT } from "./permit-rules";

interface WoPermitGateCardProps {
  workOrderId: number;
  /** The work order's site (`entity_id`); rights are read there. None: plant-wide rights only. */
  workOrderSiteId?: number | null | undefined;
  /** Bump to refetch (e.g. after the WO row version changes). */
  refreshKey?: number | string;
}

/**
 * Shown on a WO that `requires_permit`: tells the user whether the PTW gate
 * (`permit/wo_gate.rs`) will let the WO start, and links to create / open the permit.
 */
export function WoPermitGateCard({
  workOrderId,
  workOrderSiteId,
  refreshKey,
}: WoPermitGateCardProps) {
  const { t } = useTranslation("permits");
  // The permit rights count at the work order's site (node 0 = plant-wide rights only).
  const { can, loading: accessLoading } = useAccessAt(
    workOrderSiteId != null && workOrderSiteId > 0 ? workOrderSiteId : 0,
  );
  const navigate = useNavigate();
  const [permit, setPermit] = useState<WorkPermitRecord | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setLoadError(null);
    getPermitForWorkOrder(workOrderId)
      .then((p) => {
        if (!cancelled) setPermit(p);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPermit(null);
          setLoadError(describeAppError(err).title);
        }
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [workOrderId, refreshKey, reload]);

  if (accessLoading || !can(P.PTW_VIEW) || !loaded) return null;

  if (loadError) {
    return (
      <section
        aria-label={t("woGate.title")}
        data-testid="wo-permit-gate"
        role="alert"
        className="flex flex-wrap items-center gap-3 rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm"
      >
        <HardHat className="h-4 w-4 shrink-0 text-tone-danger-fg" aria-hidden />
        <p className="min-w-0 flex-1 text-text-primary">
          {t("woGate.loadError", { message: loadError })}
        </p>
        <Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>
          {t("actions.retry")}
        </Button>
      </section>
    );
  }

  const live = permit != null && !TERMINAL_PERMIT_STATUSES.has(permit.status) ? permit : null;
  const ready = live?.status === "active";
  // A permit that no longer covers the work (suspended, revalidation required, expired, cancelled)
  // means the work must stop: danger tone, and the sentence says so — never the amber "required".
  const stopKey =
    permit?.status === "suspended"
      ? "woGate.stopSuspended"
      : permit?.status === "revalidation_required"
        ? "woGate.stopRevalidation"
        : permit?.status === "expired"
          ? "woGate.stopExpired"
          : permit?.status === "cancelled"
            ? "woGate.stopCancelled"
            : null;
  const stop = stopKey != null && permit != null ? permit : null;
  const shown = stop ?? live;

  return (
    <section
      aria-label={t("woGate.title")}
      data-testid="wo-permit-gate"
      role={stop ? "alert" : undefined}
      className={`flex flex-wrap items-center gap-3 rounded-tile border px-3 py-2 text-sm ${
        stop
          ? "border-tone-danger-border bg-tone-danger-bg"
          : ready
            ? "border-tone-success-border bg-tone-success-bg"
            : "border-tone-warning-border bg-tone-warning-bg"
      }`}
    >
      <HardHat
        className={`h-4 w-4 shrink-0 ${stop ? "text-tone-danger-fg" : "text-text-muted"}`}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-text-primary">
          {stopKey != null ? t(stopKey) : ready ? t("woGate.ready") : t("woGate.required")}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
          {shown ? (
            <>
              <span>{t("woGate.linked", { code: shown.code })}</span>
              <StatusChip
                label={t(`status.${shown.status}`, { defaultValue: t("status.unknown") })}
                tone={toneOf(PERMIT_STATUS_TONE, shown.status)}
                flow="permit"
                code={shown.status}
              />
            </>
          ) : (
            t("woGate.none")
          )}
        </p>
      </div>
      {shown ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => navigate(`/permits?${PERMIT_QUERY_SELECT}=${shown.id}`)}
        >
          {t("woGate.open")}
        </Button>
      ) : null}
      {/* No live permit (none yet, or the last one expired / was cancelled): a new one can be asked. */}
      {!live && can(P.PTW_ISSUE) ? (
        <Button
          size="sm"
          onClick={() => navigate(`/permits?${PERMIT_QUERY_CREATE_FOR_WO}=${workOrderId}`)}
        >
          {t("woGate.create")}
        </Button>
      ) : null}
    </section>
  );
}
