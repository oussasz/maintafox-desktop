import { NotebookPen, RotateCcw } from "lucide-react";
import { useState } from "react";

import { completeTask, reopenTask } from "@/services/wo-execution-service";
import type { TaskResultCode, WoExecTask } from "@shared/ipc-types";

import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import { Actions, Button, Section, Segmented, Sheet, TextAreaCell } from "../../ui/kit";

import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

const RESULTS = ["ok", "nok", "na"] as const;
type Result = (typeof RESULTS)[number];

const RESULT_KEY: Record<TaskResultCode, string> = {
  ok: "exec.taskOk",
  nok: "exec.taskNok",
  na: "exec.taskNa",
  deferred: "exec.taskDeferred",
  cancelled: "exec.taskCancelled",
};

type Editing = { task: WoExecTask; result: Result } | { task: WoExecTask; reopen: true };

/**
 * The work order's tasks: one tap for "conforme"; "non conforme" asks what was found (required by
 * the engine on a mandatory task), "N/A" offers a note. A result given is changed by reopening the
 * task with a comment, which the engine keeps with the previous result.
 */
export function TaskSection({
  tasks,
  userId,
  canRecord,
  run,
  busy,
  refusal,
  clearRefusal,
}: {
  tasks: WoExecTask[];
  userId: number;
  canRecord: boolean;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
  clearRefusal: () => void;
}) {
  const { t } = useMobileT();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [note, setNote] = useState("");
  const [finding, setFinding] = useState("");
  const [comment, setComment] = useState("");
  const open = (next: Editing) => {
    setNote("");
    setFinding("");
    setComment("");
    clearRefusal();
    setEditing(next);
  };
  const close = () => setEditing(null);
  useBackStep(editing !== null, close);

  if (tasks.length === 0) return null;
  const done = tasks.filter((task) => task.is_completed).length;

  const record = async (task: WoExecTask, result: Result, notes: string, found: string) => {
    const ok = await run("exec.task", async () => {
      await completeTask(task.id, userId, result, notes.trim() || null, {
        findingNote: found.trim() || null,
      });
    });
    if (ok) setEditing(null);
  };

  const sheetResult = editing && "result" in editing ? editing : null;
  const needsFinding =
    sheetResult?.result === "nok" && sheetResult.task.is_mandatory && !finding.trim();

  return (
    <>
      <Section
        header={`${t("exec.tasks")} · ${t("exec.taskProgress", { done, total: tasks.length })}`}
      >
        {tasks.map((task) => (
          <div className="mf-cell" key={task.id}>
            <span className="mf-row__title mf-data">{task.task_description}</span>
            {task.is_mandatory && !task.is_completed ? (
              <span className="mf-row__subtitle">{t("exec.mandatory")}</span>
            ) : null}
            <div className="mf-result" role="group" aria-label={task.task_description}>
              {RESULTS.map((result) => (
                <button
                  key={result}
                  type="button"
                  className="mf-result__btn"
                  data-tone={result}
                  aria-pressed={task.result_code === result}
                  disabled={!canRecord || busy || task.is_completed}
                  onClick={() =>
                    result === "ok" ? void record(task, "ok", "", "") : open({ task, result })
                  }
                >
                  {t(RESULT_KEY[result])}
                </button>
              ))}
            </div>
            {task.result_code === "deferred" || task.result_code === "cancelled" ? (
              <span className="mf-row__subtitle">{t(RESULT_KEY[task.result_code])}</span>
            ) : null}
            {task.finding_note ? (
              <span className="mf-row__subtitle mf-data">{task.finding_note}</span>
            ) : null}
            {task.notes ? <span className="mf-row__subtitle mf-data">{task.notes}</span> : null}
            {canRecord ? (
              <button
                type="button"
                className="mf-link"
                disabled={busy}
                onClick={() =>
                  open(task.is_completed ? { task, reopen: true } : { task, result: "ok" })
                }
              >
                {task.is_completed ? (
                  <RotateCcw size={18} aria-hidden />
                ) : (
                  <NotebookPen size={18} aria-hidden />
                )}
                {task.is_completed ? t("exec.changeResult") : t("exec.addNote")}
              </button>
            ) : null}
          </div>
        ))}
      </Section>

      <Sheet
        open={editing !== null}
        title={editing && "reopen" in editing ? t("exec.changeResult") : t("exec.taskResult")}
        onClose={close}
        closeLabel={t("common.close")}
      >
        {editing ? (
          <p className="mf-sheet__intro mf-data">{editing.task.task_description}</p>
        ) : null}
        <RefusalBanner lines={refusal} />
        {sheetResult ? (
          <>
            <Segmented
              label={t("exec.taskResult")}
              value={sheetResult.result}
              options={RESULTS.map((r) => ({ value: r, label: t(RESULT_KEY[r]) }))}
              onChange={(result) => setEditing({ task: sheetResult.task, result })}
            />
            <Section>
              {sheetResult.result === "nok" ? (
                <TextAreaCell
                  label={t("exec.finding")}
                  value={finding}
                  maxLength={500}
                  onChange={(e) => setFinding(e.target.value)}
                />
              ) : null}
              <TextAreaCell
                label={t("exec.note")}
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
              />
            </Section>
            <Actions>
              <Button
                variant="go"
                disabled={busy || needsFinding}
                onClick={() => void record(sheetResult.task, sheetResult.result, note, finding)}
              >
                {t("exec.saveResult")}
              </Button>
            </Actions>
          </>
        ) : editing ? (
          <>
            <Section footer={t("exec.reopenHint")}>
              <TextAreaCell
                label={t("exec.reopenComment")}
                value={comment}
                maxLength={500}
                onChange={(e) => setComment(e.target.value)}
              />
            </Section>
            <Actions>
              <Button
                variant="attention"
                disabled={busy || !comment.trim()}
                onClick={async () => {
                  const ok = await run("exec.reopen", async () => {
                    await reopenTask(editing.task.id, comment.trim());
                  });
                  if (ok) setEditing(null);
                }}
              >
                {t("exec.reopen")}
              </Button>
            </Actions>
          </>
        ) : null}
      </Sheet>
    </>
  );
}
