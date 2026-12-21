import { CheckCircle2, CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import { invoke } from "@/lib/ipc-invoke";
import { closeLabor, confirmNoParts, listParts } from "@/services/wo-execution-service";
import { evaluateWoCompletionGates, getWo } from "@/services/wo-service";
import type { WoCompletionGate, WoIntervener, WorkOrder } from "@shared/ipc-types";

import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { ownEntries, workedMillis } from "../../lib/execution";
import { formatDuration } from "../../lib/format";
import { type UserError, toUserError } from "../../lib/user-error";
import { ErrorBanner } from "../../ui/feedback";
import {
  Actions,
  Banner,
  Button,
  Progress,
  Row,
  Section,
  Sheet,
  TextAreaCell,
  ToggleRow,
} from "../../ui/kit";

import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

interface Checks {
  gates: WoCompletionGate[];
  /** Planned parts not yet declared used or not used (only read when the parts gate fails). */
  partsPending: boolean;
}

/** The sentence of each completion condition the engine checks, when it is not met. */
const GATE_TEXT: Record<string, string> = {
  OPEN_LABOR: "gate.GATE_COMPLETE_OPEN_LABOR",
  TASKS: "gate.GATE_COMPLETE_TASKS_INCOMPLETE",
  PARTS: "gate.GATE_COMPLETE_PARTS_UNDISPOSED",
  OPEN_DOWNTIME: "gate.GATE_COMPLETE_OPEN_DOWNTIME",
  SYMPTOM: "gate.GATE_COMPLETE_SYMPTOM_REQUIRED",
  FAILURE_MODE: "gate.GATE_COMPLETE_FAILURE_MODE_REQUIRED",
  ROOT_CAUSE: "gate.GATE_COMPLETE_ROOT_CAUSE_REQUIRED",
};

/**
 * "Terminé": mechanical completion only (verification and closing stay on the PC). The engine's
 * completion conditions are shown before the button; the person's own running time is stopped with
 * it.
 */
export function FinishSheet({
  open,
  onClose,
  wo,
  userId,
  labor,
  now,
  tasksDone,
  tasksTotal,
  run,
  busy,
  refusal,
  onFinished,
}: {
  open: boolean;
  onClose: () => void;
  wo: WorkOrder;
  userId: number;
  labor: WoIntervener[];
  now: number;
  tasksDone: number;
  tasksTotal: number;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
  onFinished: () => void;
}) {
  const { t, language } = useMobileT();
  const [checks, setChecks] = useState<Checks | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [noParts, setNoParts] = useState(false);
  const [conclusion, setConclusion] = useState("");
  useBackStep(open, onClose);

  const woId = wo.id;
  useEffect(() => {
    if (!open) return;
    setChecks(null);
    setError(null);
    setNoParts(false);
    setConclusion("");
    void (async () => {
      try {
        const gates = await evaluateWoCompletionGates(woId);
        const partsFail = gates.some((g) => g.code === "PARTS" && g.required && !g.passed);
        const partsPending =
          partsFail &&
          (await listParts(woId)).some(
            (p) =>
              (p.origin ?? "planned") === "planned" &&
              (p.consumption_status ?? "pending") === "pending" &&
              (p.quantity_used ?? 0) <= 0,
          );
        setChecks({ gates, partsPending });
      } catch (err) {
        setError(toUserError(err, "exec.checks"));
      }
    })();
  }, [open, woId]);

  const own = ownEntries(labor, userId);
  const myOpen = own.filter((e) => !e.ended_at);
  const othersOpen = labor.some((e) => !e.ended_at && e.intervener_id !== userId);
  const needsNoParts =
    checks !== null &&
    !checks.partsPending &&
    checks.gates.some((g) => g.code === "PARTS" && g.required && !g.passed);

  const blockers =
    checks?.gates.filter(
      (g) =>
        g.required &&
        !g.passed &&
        // The person's own timer is stopped by "Terminé"; colleagues' time is said below.
        g.code !== "OPEN_LABOR" &&
        !(g.code === "PARTS" && needsNoParts),
    ) ?? [];

  const tasksBlocked = blockers.some((g) => g.code === "TASKS");
  const ready =
    checks !== null && blockers.length === 0 && !othersOpen && (!needsNoParts || noParts);

  const finish = async () => {
    const ok = await run("exec.finish", async () => {
      for (const entry of myOpen) {
        await closeLabor(entry.id, new Date().toISOString(), userId);
      }
      if (needsNoParts) await confirmNoParts(wo.id);
      // The record as it is after the writes above.
      const fresh = (await getWo(wo.id)).wo;
      await invoke("complete_wo_mechanically", {
        input: {
          wo_id: wo.id,
          actor_id: userId,
          expected_row_version: fresh.row_version,
          conclusion: conclusion.trim() || null,
        },
      });
    });
    if (ok) {
      onClose();
      onFinished();
    }
  };

  return (
    <Sheet
      open={open}
      title={t("exec.finishTitle")}
      onClose={onClose}
      closeLabel={t("common.close")}
    >
      <RefusalBanner lines={refusal} />
      {error ? <ErrorBanner error={error} /> : null}
      {!error && checks === null ? <Progress text={t("common.loading")} /> : null}
      {checks !== null ? (
        <>
          {blockers.length > 0 || othersOpen ? (
            <Banner
              tone="warning"
              icon={<CircleAlert size={22} aria-hidden />}
              title={t("exec.notYet")}
            >
              <ul className="mf-banner__list">
                {othersOpen ? <li>{t("exec.colleagueRunning")}</li> : null}
                {blockers.map((g) => (
                  <li key={g.code}>{t(GATE_TEXT[g.code] ?? "exec.otherCondition")}</li>
                ))}
              </ul>
            </Banner>
          ) : null}

          <Section header={t("exec.summary")}>
            <Row
              title={t("exec.myTime")}
              detail={formatDuration(workedMillis(own, now), language, t)}
            />
            {tasksTotal > 0 ? (
              <Row
                icon={tasksBlocked ? <CircleAlert aria-hidden /> : <CheckCircle2 aria-hidden />}
                iconColor={tasksBlocked ? "var(--mf-orange)" : "var(--mf-green)"}
                title={t("exec.tasks")}
                detail={t("exec.taskProgress", { done: tasksDone, total: tasksTotal })}
              />
            ) : null}
          </Section>

          {needsNoParts ? (
            <Section>
              <ToggleRow label={t("exec.noParts")} checked={noParts} onChange={setNoParts} />
            </Section>
          ) : null}

          <Section footer={t("exec.finishHint")}>
            <TextAreaCell
              label={t("exec.conclusion")}
              value={conclusion}
              maxLength={1000}
              placeholder={t("exec.conclusionPlaceholder")}
              onChange={(e) => setConclusion(e.target.value)}
            />
          </Section>

          <Actions>
            <Button variant="go" disabled={busy || !ready} onClick={() => void finish()}>
              {t("exec.confirmFinish")}
            </Button>
          </Actions>
        </>
      ) : null}
    </Sheet>
  );
}
