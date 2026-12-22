import { useEffect, useState } from "react";

import { closeLabor } from "@/services/wo-execution-service";
import { pauseWo } from "@/services/wo-service";
import type { ReferenceValue, WorkOrder } from "@shared/ipc-types";

import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { readReference } from "../../lib/execution";
import { delayReasonText } from "../../lib/list-labels";
import { refusalLines } from "../../lib/refusal";
import { type UserError, toUserError } from "../../lib/user-error";
import { ErrorBanner } from "../../ui/feedback";
import { Actions, Button, PickerRow, Progress, Section, Sheet, TextAreaCell } from "../../ui/kit";

import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

/**
 * Put the work on hold: why (the plant's waiting reasons, Données de référence) and a hand-over note
 * for whoever takes it up. The person's running time stops with it.
 */
export function PauseSheet({
  open,
  onClose,
  wo,
  userId,
  runningEntryId,
  run,
  busy,
  refusal,
}: {
  open: boolean;
  onClose: () => void;
  wo: WorkOrder;
  userId: number;
  runningEntryId: number | null;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
}) {
  const { t, language } = useMobileT();
  const [reasons, setReasons] = useState<ReferenceValue[] | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  useBackStep(open, onClose);

  useEffect(() => {
    if (!open) return;
    setReason("");
    setNote("");
    setError(null);
    readReference("work.delay_reason")
      .then(setReasons)
      .catch((err: unknown) => setError(toUserError(err, "exec.delayReasons")));
  }, [open]);

  const pause = () =>
    run("exec.pause", async (): Promise<string[] | void> => {
      // Hold first: refused, the timer keeps running. Time may still be closed on a work order on
      // hold.
      await pauseWo({
        wo_id: wo.id,
        actor_id: userId,
        expected_row_version: wo.row_version,
        delay_reason_id: Number(reason),
        comment: note.trim() || null,
      });
      onClose();
      if (runningEntryId === null) return;
      try {
        await closeLabor(runningEntryId, new Date().toISOString(), userId);
      } catch (err) {
        return [t("exec.timeStillRunning"), ...refusalLines(err, "exec.time", t, language)];
      }
    });

  return (
    <Sheet
      open={open}
      title={t("exec.pauseTitle")}
      onClose={onClose}
      closeLabel={t("common.close")}
    >
      <RefusalBanner lines={refusal} />
      {error ? <ErrorBanner error={error} /> : null}
      {!error && reasons === null ? <Progress text={t("common.loading")} /> : null}
      {reasons !== null ? (
        <>
          <Section footer={reasons.length === 0 ? t("exec.noDelayReason") : t("exec.pauseHint")}>
            <PickerRow
              label={t("exec.pauseReason")}
              options={reasons.map((r) => ({ value: String(r.id), label: delayReasonText(r, t) }))}
              value={reason}
              onChange={setReason}
              placeholder={t("common.choose")}
            />
            <TextAreaCell
              label={t("exec.handover")}
              value={note}
              maxLength={500}
              placeholder={t("exec.handoverPlaceholder")}
              onChange={(e) => setNote(e.target.value)}
            />
          </Section>
          <Actions>
            <Button variant="attention" disabled={busy || !reason} onClick={() => void pause()}>
              {t("exec.confirmPause")}
            </Button>
          </Actions>
        </>
      ) : null}
    </Sheet>
  );
}
