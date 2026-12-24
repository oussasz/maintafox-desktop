/**
 * Shared WO lifecycle IPC actions for the detail dialog footer.
 * Panels keep form-local saves; footer owns status transitions.
 */

import { useCallback, useState } from "react";

import { usePaperPermitQuestion } from "@/components/wo/PaperPermitQuestion";
import { useSession } from "@/hooks/use-session";
import { appErrorReason } from "@/lib/app-error";
import {
  approvePlanning,
  evaluateWoReadiness,
  markWoReady,
  returnToPlanning,
  resumeWo,
  startWo,
  submitWo,
} from "@/services/wo-service";
import { useWoStore } from "@/stores/wo-store";
import type { WorkOrder, WoReadinessCheck, WoReadinessResult } from "@shared/ipc-types";

function blockingMessagesFromReport(result: WoReadinessResult): string[] {
  return result.checks
    .filter((c) => c.blocking && c.outcome === "fail")
    .map((c) => (c.message?.trim() ? c.message : c.code));
}

export function needsPlanningApproval(checks: WoReadinessCheck[]): boolean {
  return checks.some((c) => c.code === "approval_required" && c.blocking && c.outcome === "fail");
}

/** The version of the order as last read for the screen. */
function shownVersion(wo: WorkOrder): number {
  const active = useWoStore.getState().activeWo?.wo;
  return active?.id === wo.id ? active.row_version : wo.row_version;
}

export type MarkReadyResult = { ok: true } | { ok: false; blocking: string[] };

export function useWoLifecycleActions(wo: WorkOrder | null) {
  const { info } = useSession();
  const refreshActiveWo = useWoStore((s) => s.refreshActiveWo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readinessBlocking, setReadinessBlocking] = useState<string[]>([]);
  const [readinessReport, setReadinessReport] = useState<WoReadinessResult | null>(null);

  const actorId = info?.user_id ?? null;
  const { withPaperPermit, dialog: paperPermitDialog } = usePaperPermitQuestion(wo);

  const refreshReadiness = useCallback(async () => {
    if (!wo || (wo.status_code ?? "") !== "planning") {
      setReadinessReport(null);
      setReadinessBlocking([]);
      return null;
    }
    try {
      const result = await evaluateWoReadiness({ wo_id: wo.id });
      setReadinessReport(result);
      setReadinessBlocking(blockingMessagesFromReport(result));
      return result;
    } catch (e) {
      setReadinessReport(null);
      setReadinessBlocking([]);
      setError(appErrorReason(e));
      return null;
    }
  }, [wo]);

  const submit = useCallback(async () => {
    if (!wo || !actorId) return;
    setBusy(true);
    setError(null);
    try {
      await submitWo({
        wo_id: wo.id,
        actor_id: actorId,
        expected_row_version: wo.row_version,
      });
      await refreshActiveWo();
    } catch (e) {
      setError(appErrorReason(e));
    } finally {
      setBusy(false);
    }
  }, [wo, actorId, refreshActiveWo]);

  const markReady = useCallback(async (): Promise<MarkReadyResult> => {
    if (!wo || !actorId) {
      return { ok: false, blocking: [] };
    }
    setBusy(true);
    setError(null);
    try {
      const result = await evaluateWoReadiness({ wo_id: wo.id });
      setReadinessReport(result);
      const blocking = blockingMessagesFromReport(result);
      setReadinessBlocking(blocking);
      if (!result.can_mark_ready) {
        return { ok: false, blocking };
      }
      await markWoReady({
        wo_id: wo.id,
        actor_id: actorId,
        expected_row_version: wo.row_version,
      });
      setReadinessReport(null);
      setReadinessBlocking([]);
      await refreshActiveWo();
      return { ok: true };
    } catch (e) {
      const message = appErrorReason(e);
      setError(message);
      return { ok: false, blocking: [message] };
    } finally {
      setBusy(false);
    }
  }, [wo, actorId, refreshActiveWo]);

  const approve = useCallback(async () => {
    if (!wo || !actorId) return;
    setBusy(true);
    setError(null);
    try {
      await approvePlanning({
        wo_id: wo.id,
        actor_id: actorId,
        expected_row_version: wo.row_version,
      });
      await refreshActiveWo();
      await refreshReadiness();
    } catch (e) {
      setError(appErrorReason(e));
    } finally {
      setBusy(false);
    }
  }, [wo, actorId, refreshActiveWo, refreshReadiness]);

  const returnToPlan = useCallback(
    async (reason?: string | null) => {
      if (!wo || !actorId) return;
      setBusy(true);
      setError(null);
      try {
        await returnToPlanning({
          wo_id: wo.id,
          actor_id: actorId,
          expected_row_version: wo.row_version,
          reason: reason?.trim() || null,
        });
        await refreshActiveWo();
      } catch (e) {
        setError(appErrorReason(e));
      } finally {
        setBusy(false);
      }
    },
    [wo, actorId, refreshActiveWo],
  );

  const start = useCallback(async () => {
    if (!wo || !actorId) return;
    setBusy(true);
    setError(null);
    try {
      await withPaperPermit((confirmed) =>
        startWo({
          wo_id: wo.id,
          actor_id: actorId,
          expected_row_version: wo.row_version,
          paper_permit_confirmed: confirmed,
        }),
      );
      await refreshActiveWo();
    } catch (e) {
      setError(appErrorReason(e));
      // The order may have changed since it was shown: the next try is made on what it is now.
      await refreshActiveWo();
    } finally {
      setBusy(false);
    }
  }, [wo, actorId, refreshActiveWo, withPaperPermit]);

  /** `remainingHours`: the estimated remaining time entered for the permit gate (null: full duration). */
  const resume = useCallback(
    async (remainingHours: number | null = null) => {
      if (!wo || !actorId) return;
      setBusy(true);
      setError(null);
      try {
        // The refused attempt can itself change the order (a permit type the plant's rules add): it
        // is read again before the question, so that the answer goes with the version it is about.
        let version = wo.row_version;
        await withPaperPermit(
          (confirmed) =>
            resumeWo({
              wo_id: wo.id,
              actor_id: actorId,
              expected_row_version: version,
              estimated_remaining_hours: remainingHours,
              paper_permit_confirmed: confirmed,
            }),
          async () => {
            await refreshActiveWo();
            version = shownVersion(wo);
          },
        );
        await refreshActiveWo();
      } catch (e) {
        setError(appErrorReason(e));
        // As for the start: the next try is made on the order as it is now.
        await refreshActiveWo();
      } finally {
        setBusy(false);
      }
    },
    [wo, actorId, refreshActiveWo, withPaperPermit],
  );

  return {
    busy,
    error,
    setError,
    actorId,
    readinessReport,
    readinessBlocking,
    refreshReadiness,
    needsApproval: readinessReport ? needsPlanningApproval(readinessReport.checks) : false,
    submit,
    markReady,
    approve,
    returnToPlan,
    start,
    resume,
    /** The paper-permit question of a start or a resume: to render in the screen. */
    paperPermitDialog,
  };
}
