import {
  CalendarClock,
  CheckCircle2,
  CloudUpload,
  HardHat,
  Info,
  MessageSquareText,
  Pause,
  Play,
  CircleStop,
  Timer,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { isCorrectiveWo } from "@/components/wo/closeout-form";
import { paperPermitQuestion, permitOnPaper } from "@/lib/paper-permit";
import { addLabor, closeLabor, joinWo, listLabor } from "@/services/wo-execution-service";
import { resumeWo, startWo } from "@/services/wo-service";
import type { WorkOrder } from "@shared/ipc-types";

import {
  KeptEntriesSection,
  RefusedChangeBanner,
  beganWork,
  leftOpenSince,
  timeOpenKey,
} from "../../components/RefusedChanges";
import { waitingCount } from "../../components/SyncStatus";
import { useRefusedChanges } from "../../hooks/use-refused-changes";
import { useAfterBackgroundSync, useNow, useSyncStatus } from "../../hooks/use-sync-status";
import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { isolate } from "../../lib/bidi";
import {
  type ExecutionData,
  lastHandover,
  ownEntries,
  readExecution,
  runningEntry,
  stopwatch,
  workedMillis,
} from "../../lib/execution";
import { formatDateTime, formatHours, formatList, typedNumber } from "../../lib/format";
import { permitTypeText, woTypeText, woUrgencyText } from "../../lib/list-labels";
import { markSeen } from "../../lib/new-orders";
import { reasonText, refusalLines } from "../../lib/refusal";
import { plannedSlot, shiftText } from "../../lib/schedule";
import { type UserError, toUserError } from "../../lib/user-error";
import { woStatusText } from "../../lib/wo-status";
import { ErrorBanner } from "../../ui/feedback";
import {
  Actions,
  BackButton,
  Banner,
  Button,
  Pill,
  Progress,
  Row,
  Screen,
  Section,
  Sheet,
  TextCell,
  Toast,
} from "../../ui/kit";

import { CodingSection } from "./CodingSection";
import { FinishSheet } from "./FinishSheet";
import { MyTimeSection } from "./MyTimeSection";
import { PartsSection } from "./PartsSection";
import { PauseSheet } from "./PauseSheet";
import { PhotosSection } from "./PhotosSection";
import { RefusalBanner } from "./RefusalBanner";
import { TaskSection } from "./TaskSection";
import type { RunAction } from "./run-action";

/** The states in which time and task results are recorded (engine rule, `wo::tasks`). */
const RECORDING = new Set(["in_progress", "on_hold"]);
/** How often a running timer is redrawn. */
const TIMER_TICK_MS = 1000;

/**
 * One work order for the person doing it: safety first, when and where, then the work (start,
 * pause, resume, tasks, own time, hand-over note, "Terminé"). Every action is the engine command
 * the desktop uses; what it refuses is shown with its reason.
 */
export function WorkOrderDetail({
  wo: listed,
  userId,
  onBack,
  backLabel,
  active = true,
}: {
  wo: WorkOrder;
  userId: number;
  onBack: () => void;
  /** Where "back" goes, when not to the list of my work orders. */
  backLabel?: string;
  /** On screen: the work order is read again each time it comes back (changed from another tab). */
  active?: boolean;
}) {
  const { t, language } = useMobileT();
  const [data, setData] = useState<ExecutionData | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [refusal, setRefusal] = useState<string[] | null>(null);
  /** What did not follow an action that itself went through. */
  const [partly, setPartly] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<"pause" | "resume" | "finish" | "paper" | null>(null);
  /** The start or resume waiting for the answer about the paper permit. */
  const [toConfirm, setToConfirm] = useState<"start" | "resume" | null>(null);
  const [remaining, setRemaining] = useState("");
  const [toast, setToast] = useState(false);
  const { status: sync, refresh: refreshSync } = useSyncStatus();

  const woId = listed.id;
  // Opened, from the list or from an equipment card: no longer new.
  useEffect(() => {
    markSeen(userId, listed.code);
  }, [userId, listed.code]);
  // Only the latest read may update the screen (an older or unmounted one is ignored).
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await readExecution(woId);
      if (request === latest.current) {
        setData(next);
        setError(null);
      }
    } catch (err) {
      if (request === latest.current) setError(toUserError(err, "wo.detail"));
    }
  }, [woId]);

  useEffect(() => {
    if (active) void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload, active]);
  useAfterBackgroundSync(sync, () => void reload());

  // A start or resume of theirs the server did not accept: told, and no timer runs for it. The entry
  // keeps no end until it is recorded (never invented), or the work is started or resumed again. Still
  // theirs and in progress: once read, they go on.
  const refused = useRefusedChanges(sync, active);
  const refusedHere = refused.changes.filter((change) => change.wo_id === woId);
  const refusedStart = refusedHere.find((c) => c.current && beganWork(c)) ?? null;
  const openEntry = data ? runningEntry(data.labor, userId) : null;
  /** The entry left open by the refused start; one started since runs. */
  const leftOpen =
    refusedStart !== null && leftOpenSince(refusedStart) !== null && openEntry !== null;
  const running = leftOpen ? null : openEntry;
  /** Nothing is recorded on the refused start before it is read and its time is ended. */
  const stopped = refusedStart !== null && (!refusedStart.read || leftOpen);
  const mayBeginAgain = !stopped || refusedStart?.situation === "still_yours";
  /** The permit types the work order requires: a refusal names them as this screen does. */
  const required = data?.wo.required_permits ?? [];
  const now = useNow(running ? TIMER_TICK_MS : undefined);

  const run: RunAction = async (where, action) => {
    setBusy(true);
    setRefusal(null);
    setPartly(null);
    try {
      const partial = await action();
      if (partial) setPartly(partial);
      return true;
    } catch (err) {
      setRefusal(refusalLines(err, where, t, language, required));
      return false;
    } finally {
      await Promise.all([reload(), refused.reload()]);
      await refreshSync();
      setBusy(false);
    }
  };

  const openSheet = (next: "pause" | "resume" | "finish") => {
    setRefusal(null);
    setPartly(null);
    setRemaining("");
    setSheet(next);
  };
  const closeSheet = () => setSheet(null);
  useBackStep(sheet === "resume" || sheet === "paper", closeSheet);

  const wo = data?.wo ?? listed;
  const code = wo.status_code ?? "";
  const isActor = data?.standing.actor != null;
  const recording = RECORDING.has(code) && !stopped;
  const whyNot = data?.standing.refusal
    ? reasonText(data.standing.refusal, t, language, required)
    : null;

  /** Time on the work order for the person, started now; said when the engine refuses it. */
  const startMyTime = async () => {
    // Their timer may still run (held elsewhere, permit suspended): never a second one.
    if (runningEntry(await listLabor(woId), userId)) return;
    await addLabor({ wo_id: woId, intervener_id: userId, started_at: new Date().toISOString() });
  };
  const thenMyTime = async (): Promise<string[] | void> => {
    try {
      await startMyTime();
    } catch (err) {
      const why = refusalLines(err, "exec.time", t, language, required);
      return [t("exec.timeNotStarted"), ...why];
    }
  };

  /**
   * Begins the work, or asks first: the engine wants the paper permit confirmed (permits module not
   * in the licence). Nothing was written then; the answer calls again. True: the work began.
   */
  const beginOrAsk = async (what: "start" | "resume", begin: () => Promise<unknown>) => {
    try {
      await begin();
      return true;
    } catch (err) {
      if (!paperPermitQuestion(err)) throw err;
      setToConfirm(what);
      setSheet("paper");
      return false;
    }
  };

  const start = (paperPermitConfirmed = false) =>
    run("exec.start", async () => {
      const began = await beginOrAsk("start", () =>
        startWo({
          wo_id: woId,
          actor_id: userId,
          expected_row_version: wo.row_version,
          paper_permit_confirmed: paperPermitConfirmed,
        }),
      );
      return began ? thenMyTime() : undefined;
    });

  // Empty: not declared. Anything else is the engine's to judge (0 or less is refused there).
  const remainingHours = remaining.trim() ? typedNumber(remaining) : null;
  const remainingUnreadable = remainingHours !== null && !Number.isFinite(remainingHours);
  const resume = (paperPermitConfirmed = false) =>
    run("exec.resume", async () => {
      const began = await beginOrAsk("resume", () =>
        resumeWo({
          wo_id: woId,
          actor_id: userId,
          expected_row_version: wo.row_version,
          estimated_remaining_hours: remainingHours,
          paper_permit_confirmed: paperPermitConfirmed,
        }),
      );
      if (!began) return;
      closeSheet();
      return thenMyTime();
    });
  const onPaper = permitOnPaper(wo);

  const equipment = [wo.asset_code, wo.asset_label].filter(Boolean).join(" — ");
  const slot = plannedSlot(wo, language, t, now);
  const shift = shiftText(wo, t);
  const statusText = woStatusText(wo, t);
  const urgency = woUrgencyText(wo, language);
  const type = woTypeText(wo, language);
  const permitNames = [
    ...new Set(
      required.filter((p) => p.state !== "cleared").map((p) => permitTypeText(p, language, t)),
    ),
  ];
  const paper = wo.paper_permit;
  const paperPermitConfirmed = !paper
    ? null
    : paper.confirmed_at
      ? t("wo.paperPermitConfirmed", {
          name: isolate(paper.confirmed_by_name ?? "—"),
          date: isolate(formatDateTime(paper.confirmed_at, language) ?? paper.confirmed_at),
        })
      : t("wo.paperPermitNotConfirmed");
  const handover = data ? lastHandover(data.delays) : null;
  const mine = data ? ownEntries(data.labor, userId) : [];
  const waiting = sync ? waitingCount(sync) : 0;
  const done = data?.tasks.filter((task) => task.is_completed).length ?? 0;

  return (
    <Screen
      title={wo.code}
      inlineTitle
      pushed
      withTabs
      leading={<BackButton label={backLabel ?? t("wo.back")} onClick={onBack} />}
    >
      <div className="mf-detail-head">
        <h2 className="mf-detail-head__title">{wo.title}</h2>
        <div className="mf-detail-head__pills">
          {statusText ? <Pill dotColor={wo.status_color}>{statusText}</Pill> : null}
          {urgency ? <Pill dotColor={wo.urgency_color}>{urgency}</Pill> : null}
          {type ? <Pill>{type}</Pill> : null}
        </div>
      </div>

      {refusedHere
        .filter(
          (change) =>
            change.current &&
            (!change.read ||
              (beganWork(change) && (stopped || change.situation === "still_yours"))),
        )
        .map((change) => (
          <RefusedChangeBanner key={change.id} change={change} onRead={refused.markRead} />
        ))}
      {refused.error ? <ErrorBanner error={refused.error} /> : null}

      {wo.requires_permit || wo.requires_shutdown ? (
        <Banner tone="safety" icon={<HardHat size={24} aria-hidden />} title={t("wo.safetyTitle")}>
          <ul className="mf-banner__list">
            {wo.requires_permit ? (
              <li>
                {permitNames.length > 0
                  ? t(onPaper ? "wo.paperPermitRequiredType" : "wo.permitRequiredType", {
                      type: formatList(permitNames, language),
                    })
                  : t(onPaper ? "wo.paperPermitRequired" : "wo.permitRequired")}
              </li>
            ) : null}
            {paperPermitConfirmed ? <li>{paperPermitConfirmed}</li> : null}
            {wo.requires_shutdown ? <li>{t("wo.shutdownRequired")}</li> : null}
          </ul>
        </Banner>
      ) : null}

      <Section>
        <Row
          icon={<CalendarClock aria-hidden />}
          title={slot ?? t("wo.notPlanned")}
          {...(shift ? { subtitle: `${t("wo.shift")} : ${shift}` } : {})}
        />
        <Row icon={<Wrench aria-hidden />} title={equipment || t("wo.noEquipment")} />
        {wo.expected_duration_hours != null ? (
          <Row
            icon={<Timer aria-hidden />}
            title={t("wo.expectedDuration")}
            detail={t("wo.hours", { hours: formatHours(wo.expected_duration_hours, language) })}
          />
        ) : null}
      </Section>

      {handover ? (
        <Banner
          tone="warning"
          icon={<MessageSquareText size={22} aria-hidden />}
          title={t("exec.handover")}
        >
          <p className="mf-banner__line mf-data">{handover.comment}</p>
          <p className="mf-banner__line">{formatDateTime(handover.started_at, language)}</p>
        </Banner>
      ) : null}

      {error ? <ErrorBanner error={error} onRetry={() => void reload()} /> : null}
      {!data && !error ? <Progress text={t("common.loading")} /> : null}
      {!data && error ? (
        <PhotosSection
          wo={listed}
          userId={userId}
          revision={null}
          run={run}
          busy={busy}
          clearRefusal={() => setRefusal(null)}
          waitingOnly
        />
      ) : null}

      {data ? (
        <>
          {whyNot ? (
            <Banner tone="info" icon={<Info size={22} aria-hidden />} title={t("exec.readOnly")}>
              {whyNot}
            </Banner>
          ) : null}
          {code === "draft" || code === "planning" ? (
            <Banner tone="info" icon={<Info size={22} aria-hidden />}>
              {t("exec.notReady")}
            </Banner>
          ) : null}
          {code === "completed" ? (
            <Banner
              tone="success"
              icon={<CheckCircle2 size={22} aria-hidden />}
              title={t("exec.completedTitle")}
            >
              {t("exec.completedText")}
            </Banner>
          ) : null}
          {sheet === null ? <RefusalBanner lines={refusal} /> : null}
          <RefusalBanner lines={partly} partial />

          {(recording && (running || mine.length > 0)) || (stopped && running) ? (
            <div className="mf-timer">
              <div>
                <div className="mf-timer__label">
                  {running ? t("exec.elapsed") : t("exec.timeStopped")}
                </div>
                <div className="mf-timer__value mf-ltr">{stopwatch(workedMillis(mine, now))}</div>
              </div>
              <Timer size={28} aria-hidden />
            </div>
          ) : null}

          {code === "ready" && isActor ? (
            <Actions>
              <Button variant="go" disabled={busy} onClick={() => void start()}>
                <Play size={20} aria-hidden />
                {t("exec.start")}
              </Button>
            </Actions>
          ) : null}
          {code === "on_hold" && isActor && mayBeginAgain ? (
            <Actions>
              <Button
                variant="go"
                disabled={busy}
                onClick={() =>
                  wo.requires_permit && !onPaper ? openSheet("resume") : void resume()
                }
              >
                <Play size={20} aria-hidden />
                {t("exec.resume")}
              </Button>
            </Actions>
          ) : null}
          {code === "in_progress" && !stopped ? (
            <Actions>
              {!running ? (
                <Button
                  variant="go"
                  disabled={busy}
                  onClick={() =>
                    void run("exec.time", async () => {
                      if (isActor) await startMyTime();
                      else await joinWo({ wo_id: woId });
                    })
                  }
                >
                  <Play size={20} aria-hidden />
                  {t("exec.startMyTime")}
                </Button>
              ) : null}
              {isActor ? (
                <Button variant="gray" disabled={busy} onClick={() => openSheet("pause")}>
                  <Pause size={20} aria-hidden />
                  {t("exec.pause")}
                </Button>
              ) : null}
            </Actions>
          ) : null}
          {recording && running ? (
            <Actions>
              <Button
                variant="plain"
                disabled={busy}
                onClick={() =>
                  void run("exec.time", async () => {
                    await closeLabor(running.id, new Date().toISOString(), userId);
                  })
                }
              >
                <CircleStop size={18} aria-hidden />
                {t("exec.stopMyTime")}
              </Button>
            </Actions>
          ) : null}

          <TaskSection
            tasks={data.tasks}
            userId={userId}
            canRecord={recording && isActor}
            run={run}
            busy={busy}
            refusal={refusal}
            clearRefusal={() => setRefusal(null)}
          />

          <PartsSection
            woId={woId}
            userId={userId}
            parts={data.parts}
            canRecord={recording && isActor}
            run={run}
            busy={busy}
            refusal={refusal}
            clearRefusal={() => setRefusal(null)}
          />

          {recording && isActor && isCorrectiveWo(wo) ? (
            <CodingSection
              wo={wo}
              run={run}
              busy={busy}
              refusal={refusal}
              clearRefusal={() => setRefusal(null)}
            />
          ) : null}

          <PhotosSection
            wo={wo}
            userId={userId}
            revision={data}
            run={run}
            busy={busy}
            clearRefusal={() => setRefusal(null)}
          />

          <MyTimeSection
            woId={woId}
            userId={userId}
            labor={data.labor}
            now={now}
            canRecord={recording}
            leftOpen={leftOpen && refusedStart ? timeOpenKey(refusedStart) : null}
            run={run}
            busy={busy}
            refusal={refusal}
            clearRefusal={() => setRefusal(null)}
          />

          {waiting > 0 ? (
            <Banner tone="info" icon={<CloudUpload size={22} aria-hidden />}>
              {t("exec.waitingToSend", { count: waiting })}
            </Banner>
          ) : null}

          {code === "in_progress" && isActor && !stopped ? (
            <Actions>
              <Button variant="attention" disabled={busy} onClick={() => openSheet("finish")}>
                <CheckCircle2 size={20} aria-hidden />
                {t("exec.finish")}
              </Button>
            </Actions>
          ) : null}

          <PauseSheet
            open={sheet === "pause"}
            onClose={closeSheet}
            wo={wo}
            userId={userId}
            runningEntryId={running?.id ?? null}
            run={run}
            busy={busy}
            refusal={refusal}
          />
          <FinishSheet
            open={sheet === "finish"}
            onClose={closeSheet}
            wo={wo}
            userId={userId}
            labor={data.labor}
            now={now}
            tasksDone={done}
            tasksTotal={data.tasks.length}
            run={run}
            busy={busy}
            refusal={refusal}
            onFinished={() => setToast(true)}
          />
          <Sheet
            open={sheet === "paper"}
            title={`${t("wo.paperPermitTitle")} · ${wo.code}`}
            onClose={closeSheet}
            closeLabel={t("common.close")}
          >
            <Section>
              <div className="mf-row">
                {permitNames.length > 0
                  ? t("wo.paperPermitQuestionType", { type: formatList(permitNames, language) })
                  : t("wo.paperPermitQuestion")}
              </div>
            </Section>
            <Actions>
              <Button
                variant="go"
                disabled={busy}
                onClick={() => {
                  closeSheet();
                  void (toConfirm === "resume" ? resume(true) : start(true));
                }}
              >
                {t("wo.paperPermitInPlace")}
              </Button>
              <Button variant="gray" disabled={busy} onClick={closeSheet}>
                {t("wo.paperPermitNotYet")}
              </Button>
            </Actions>
          </Sheet>
          <Sheet
            open={sheet === "resume"}
            title={t("exec.resume")}
            onClose={closeSheet}
            closeLabel={t("common.close")}
          >
            <RefusalBanner lines={refusal} />
            <Section
              footer={t(remainingUnreadable ? "exec.remainingInvalid" : "exec.remainingHint")}
            >
              <TextCell
                label={t("exec.remaining")}
                inputMode="decimal"
                value={remaining}
                onChange={(e) => setRemaining(e.target.value)}
              />
            </Section>
            <Actions>
              <Button
                variant="go"
                disabled={busy || remainingUnreadable}
                onClick={() => void resume()}
              >
                {t("exec.resume")}
              </Button>
            </Actions>
          </Sheet>
        </>
      ) : null}

      {wo.description ? (
        <Section header={t("wo.description")}>
          <div className="mf-row mf-data" style={{ whiteSpace: "pre-wrap" }}>
            {wo.description}
          </div>
        </Section>
      ) : null}

      {wo.conclusion?.trim() ? (
        <Section header={t("exec.conclusion")}>
          <div className="mf-row mf-data" style={{ whiteSpace: "pre-wrap" }}>
            {wo.conclusion}
          </div>
        </Section>
      ) : null}

      <KeptEntriesSection changes={refusedHere} />

      {toast ? <Toast onDone={() => setToast(false)}>{t("exec.finished")}</Toast> : null}
    </Screen>
  );
}
