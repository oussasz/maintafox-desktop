/**
 * WoCompletionDialog.tsx
 *
 * Two-step completion confirmation:
 *   Step 1 — Completion Summary (plan vs actual adherence snapshot)
 *   Step 2 — Completion form + readiness checklist
 */

import { CheckCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/data-state";
import { DateTimeField } from "@/components/ui/date-time-field";
import { DecimalField } from "@/components/ui/decimal-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { holdForBadTime } from "@/components/ui/time-input";
import { WoCompletionGatesChecklist } from "@/components/wo/WoCompletionGatesChecklist";
import { useFormatters } from "@/hooks/use-formatters";
import { useSession } from "@/hooks/use-session";
import { formatDurationMinutes, hoursToMinutes } from "@/lib/display";
import { getPlanAdherence, listLabor, type WoPlanAdherence } from "@/services/wo-execution-service";
import { evaluateWoCompletionGates } from "@/services/wo-service";
import { useWoStore } from "@/stores/wo-store";
import type { WoCompletionGate, WorkOrder } from "@shared/ipc-types";

function toDatetimeLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A typed end further ahead than this is refused (the PC command applies the same margin). */
const END_FUTURE_TOLERANCE_MS = 5 * 60_000;

function CompletionSummary({ adherence }: { adherence: WoPlanAdherence | null }) {
  const { t } = useTranslation("ot");
  const durationLabels = {
    hours: t("execution.durationHours"),
    minutes: t("execution.durationMinutes"),
  };

  if (!adherence) {
    return <p className="text-sm text-muted-foreground">{t("completion.summary.loading")}</p>;
  }

  const efficiency = adherence.efficiency_pct;
  const costVar = adherence.cost_variance_pct;
  const dtVar = adherence.downtime_variance_hours;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("completion.summary.partsTitle")}
        </p>
        <p className="text-sm tabular-nums">
          {t("completion.summary.partsLine", {
            planned: adherence.parts_planned,
            used: adherence.parts_used,
            unused: adherence.parts_unused,
            extra: adherence.parts_extra,
          })}
        </p>
      </div>

      <Separator />

      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("completion.summary.tasksTitle")}
        </p>
        <p className="text-sm tabular-nums">
          {t("completion.summary.tasksLine", {
            planned: adherence.tasks_planned,
            done: adherence.tasks_done,
            added: adherence.tasks_added,
            cancelled: adherence.tasks_cancelled,
          })}
        </p>
      </div>

      <Separator />

      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("completion.summary.laborTitle")}
        </p>
        <div className="grid grid-cols-3 gap-2 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">{t("completion.summary.planned")}</p>
            <p className="font-medium tabular-nums">
              {adherence.planned_hours != null
                ? formatDurationMinutes(
                    hoursToMinutes(adherence.planned_hours),
                    "auto",
                    durationLabels,
                  )
                : t("completion.summary.notEstimated")}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t("completion.summary.actual")}</p>
            <p className="font-medium tabular-nums">
              {adherence.actual_hours != null
                ? formatDurationMinutes(
                    hoursToMinutes(adherence.actual_hours),
                    "auto",
                    durationLabels,
                  )
                : t("completion.summary.noHours")}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t("completion.summary.efficiency")}</p>
            <p className="font-medium tabular-nums">
              {efficiency != null
                ? `${Math.round(efficiency)} %`
                : adherence.planned_hours == null
                  ? t("completion.summary.efficiencyNeedsEstimate")
                  : "—"}
            </p>
          </div>
        </div>
      </div>

      <Separator />

      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("completion.summary.costTitle")}
        </p>
        <p className="text-sm font-medium tabular-nums">
          {costVar != null ? `${costVar > 0 ? "+" : ""}${Math.round(costVar)} %` : "—"}
        </p>
      </div>

      {(adherence.planned_downtime_hours != null || adherence.actual_downtime_hours > 0) && (
        <>
          <Separator />
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t("completion.summary.downtimeTitle")}
            </p>
            <p className="text-sm tabular-nums">
              {dtVar != null
                ? `${dtVar > 0 ? "+" : ""}${formatDurationMinutes(
                    hoursToMinutes(Math.abs(dtVar)),
                    "auto",
                    durationLabels,
                  )}`
                : formatDurationMinutes(
                    hoursToMinutes(adherence.actual_downtime_hours),
                    "auto",
                    durationLabels,
                  )}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

/** Gates filled in on the Closeout tab, behind this window. */
const CLOSEOUT_TAB_GATES: ReadonlySet<string> = new Set(["FAILURE_MODE", "SYMPTOM", "ROOT_CAUSE"]);

interface WoCompletionDialogProps {
  wo: WorkOrder;
  /** Shows the Closeout tab of the order behind this window. */
  onCompleteInCloseout: () => void;
  /** Shows the Execution tab of the order behind this window, where labour is booked. */
  onBookLabor: () => void;
}

type DialogStep = "summary" | "form";

export function WoCompletionDialog({
  wo,
  onCompleteInCloseout,
  onBookLabor,
}: WoCompletionDialogProps) {
  const { t } = useTranslation("ot");
  const { info } = useSession();
  const showCompletionDialog = useWoStore((s) => s.showCompletionDialog);
  const closeCompletionDialog = useWoStore((s) => s.closeCompletionDialog);
  const completeWorkOrder = useWoStore((s) => s.completeWorkOrder);
  const completionErrors = useWoStore((s) => s.completionErrors);
  const { formatDateTime } = useFormatters();

  const [step, setStep] = useState<DialogStep>("summary");
  const [adherence, setAdherence] = useState<WoPlanAdherence | null>(null);
  const [adherenceLoading, setAdherenceLoading] = useState(false);
  const [adherenceError, setAdherenceError] = useState<unknown>(null);
  const [gates, setGates] = useState<WoCompletionGate[]>([]);
  const [gatesLoading, setGatesLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** Hours are booked under labour (what the close asks for); null while unknown. */
  const [hoursBooked, setHoursBooked] = useState<boolean | null>(null);
  const [actualEnd, setActualEnd] = useState(() => toDatetimeLocal(new Date()));
  const [hoursWorked, setHoursWorked] = useState("");
  const [conclusion, setConclusion] = useState("");
  // The order whose entries are kept: set only when leaving to fill in the Closeout tab.
  const keepEntriesFor = useRef<number | null>(null);
  // An end date nobody typed is only the "now" of an earlier opening: it is never kept.
  const endEdited = useRef(false);

  const loadGates = useCallback(async () => {
    setGatesLoading(true);
    try {
      setGates(await evaluateWoCompletionGates(wo.id));
    } catch {
      setGates([]);
    } finally {
      setGatesLoading(false);
    }
  }, [wo.id]);

  const loadAdherence = useCallback(async () => {
    setAdherenceLoading(true);
    setAdherenceError(null);
    try {
      setAdherence(await getPlanAdherence(wo.id));
    } catch (err) {
      setAdherence(null);
      setAdherenceError(err);
    } finally {
      setAdherenceLoading(false);
    }
  }, [wo.id]);

  const loadHoursBooked = useCallback(async () => {
    setHoursBooked(null);
    try {
      const entries = await listLabor(wo.id);
      setHoursBooked(entries.some((entry) => (entry.hours_worked ?? 0) > 0));
    } catch {
      setHoursBooked(null);
    }
  }, [wo.id]);

  useEffect(() => {
    if (showCompletionDialog) void loadHoursBooked();
  }, [showCompletionDialog, loadHoursBooked]);

  useEffect(() => {
    if (!showCompletionDialog) return;
    setStep("summary");
    const keepEntries = keepEntriesFor.current === wo.id;
    keepEntriesFor.current = null;
    if (!keepEntries) endEdited.current = false;
    if (!endEdited.current) setActualEnd(toDatetimeLocal(new Date()));
    if (!keepEntries) {
      setHoursWorked("");
      setConclusion("");
    }
    void loadAdherence();
    void loadGates();
  }, [showCompletionDialog, wo.id, loadAdherence, loadGates]);

  useEffect(() => {
    if (completionErrors.length > 0) {
      setStep("form");
      void loadGates();
    }
  }, [completionErrors, loadGates]);

  const handleSubmit = useCallback(async () => {
    if (holdForBadTime()) return;
    const actorId = info?.user_id;
    if (actorId == null) return;
    const hours = hoursWorked.trim() ? Number(hoursWorked) : null;
    setSubmitting(true);
    try {
      await completeWorkOrder({
        wo_id: wo.id,
        actor_id: actorId,
        expected_row_version: wo.row_version,
        actual_end: new Date(actualEnd).toISOString(),
        actual_duration_hours: hours != null && Number.isFinite(hours) ? hours : null,
        conclusion: conclusion.trim() || null,
      });
      await loadGates();
    } finally {
      setSubmitting(false);
    }
  }, [
    actualEnd,
    completeWorkOrder,
    conclusion,
    hoursWorked,
    info?.user_id,
    loadGates,
    wo.id,
    wo.row_version,
  ]);

  const endTime = actualEnd ? new Date(actualEnd).getTime() : Number.NaN;
  const endInFuture = endTime > Date.now() + END_FUTURE_TOLERANCE_MS;
  // Only said, never refused: the recorded start cannot be corrected here, so someone typing
  // yesterday's job today could not write the truth.
  const endBeforeStart =
    wo.actual_start != null && endTime < new Date(wo.actual_start).getTime() - 60_000;

  const blockingCount = gates.filter((g) => g.required && !g.passed).length;
  const missingInCloseout = gates.some(
    (g) => g.required && !g.passed && CLOSEOUT_TAB_GATES.has(g.code),
  );

  return (
    <Dialog
      open={showCompletionDialog}
      onOpenChange={(open) => {
        if (!open) closeCompletionDialog();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle className="h-5 w-5 text-primary" />
            {step === "summary" ? t("completion.summary.title") : t("completion.title")}
          </DialogTitle>
          <DialogDescription>
            {step === "summary" ? t("completion.summary.description") : t("completion.description")}
          </DialogDescription>
        </DialogHeader>

        {step === "summary" && (
          <div className="space-y-3 py-2">
            {adherenceLoading ? (
              <p className="text-sm text-muted-foreground">{t("completion.summary.loading")}</p>
            ) : adherenceError != null ? (
              <ErrorState error={adherenceError} onRetry={() => void loadAdherence()} />
            ) : (
              <CompletionSummary adherence={adherence} />
            )}
            {!gatesLoading && gates.length > 0 && (
              <WoCompletionGatesChecklist gates={gates} title={t("completion.gates.title")} />
            )}
          </div>
        )}

        {step === "form" && (
          <div className="space-y-4 py-2">
            {!gatesLoading && (
              <WoCompletionGatesChecklist gates={gates} title={t("completion.gates.title")} />
            )}

            <div className="space-y-1">
              <Label htmlFor="wo-complete-end">{t("completion.endDate")}</Label>
              <DateTimeField
                id="wo-complete-end"
                value={actualEnd}
                onChange={(v) => {
                  endEdited.current = true;
                  setActualEnd(v);
                }}
              />
              {endInFuture ? (
                <p role="alert" className="text-xs text-tone-danger-fg">
                  {t("completion.endInFuture")}
                </p>
              ) : endBeforeStart ? (
                <p className="text-xs text-tone-warning-fg">
                  {t("completion.endBeforeStart", { start: formatDateTime(wo.actual_start) })}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <Label htmlFor="wo-complete-hours">{t("completion.hoursWorked")}</Label>
              <DecimalField
                id="wo-complete-hours"
                decimals={2}
                min={0}
                value={hoursWorked.trim() === "" ? null : Number(hoursWorked)}
                onValueChange={(v) => setHoursWorked(v == null ? "" : String(v))}
                placeholder={t("completion.hoursPlaceholder")}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="wo-complete-report">{t("completion.report")}</Label>
              <Textarea
                aiAssist
                id="wo-complete-report"
                rows={3}
                value={conclusion}
                onChange={(e) => setConclusion(e.target.value)}
                placeholder={t("completion.reportPlaceholder")}
              />
            </div>
          </div>
        )}

        {missingInCloseout && !gatesLoading ? (
          <Button
            variant="outline"
            className="w-full"
            onClick={() => {
              keepEntriesFor.current = wo.id;
              closeCompletionDialog();
              onCompleteInCloseout();
            }}
          >
            {t("completion.completeInCloseout")}
          </Button>
        ) : null}

        {step === "form" && hoursBooked === false ? (
          <div className="space-y-2 rounded-tile border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg">
            <p>{t("completion.noBookedHours")}</p>
            <Button
              variant="link"
              className="h-auto p-0"
              onClick={() => {
                keepEntriesFor.current = wo.id;
                closeCompletionDialog();
                onBookLabor();
              }}
            >
              {t("completion.bookHours")}
            </Button>
          </div>
        ) : null}

        <div className="flex justify-end gap-2 pt-2">
          {step === "summary" ? (
            <>
              <Button variant="outline" onClick={closeCompletionDialog}>
                {t("execution.cancel")}
              </Button>
              <Button
                onClick={() => {
                  setStep("form");
                  void loadGates();
                }}
                disabled={adherenceLoading}
              >
                {t("completion.summary.confirm")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="sm" onClick={() => setStep("summary")}>
                {t("completion.summary.back")}
              </Button>
              <Button variant="outline" onClick={closeCompletionDialog}>
                {t("execution.cancel")}
              </Button>
              <Button
                onClick={() => void handleSubmit()}
                disabled={
                  submitting ||
                  !actualEnd ||
                  endInFuture ||
                  blockingCount > 0 ||
                  hoursBooked === false
                }
              >
                {t("completion.submit")}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
