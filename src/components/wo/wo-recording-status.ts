/**
 * Work-order statuses in which execution records are entered: task results (and their NOK
 * evidence), task reopening, tool use and labour. Same set as the backend
 * (`wo::tasks::TASK_RECORDING_STATUSES`, CMMS Advisor O3); recording during a hold never resumes
 * the work order. Parts, downtime and status actions keep their own rules.
 */
export const RECORDING_STATUSES: ReadonlySet<string> = new Set(["in_progress", "on_hold"]);

/** Whether execution records can be entered on a work order in `statusCode`. */
export function isRecordingStatus(statusCode: string | null | undefined): boolean {
  return statusCode != null && RECORDING_STATUSES.has(statusCode);
}

/** A labour entry still running, as the completion gate `OPEN_LABOR` reads it: no end, no hours. */
export function isOpenLaborEntry(entry: {
  ended_at: string | null;
  hours_worked: number | null;
}): boolean {
  return !entry.ended_at && !(entry.hours_worked != null && entry.hours_worked > 0);
}

/**
 * A recorded start later than the engine allows (`CLOCK_TOLERANCE_MINUTES` in `wo::labor`): the
 * entry cannot be ended until its author corrects the start.
 */
export function isLaborStartInFuture(startedAt: string | null | undefined): boolean {
  return startedAt != null && Date.parse(startedAt) > Date.now() + 5 * 60_000;
}

/** The analytics snapshot exists only for a closed or technically verified order (server rule). */
export function hasWoAnalytics(wo: {
  status_code?: string | null;
  technically_verified_at?: string | null;
}): boolean {
  return (
    wo.status_code === "closed" ||
    wo.status_code === "technically_verified" ||
    Boolean(wo.technically_verified_at?.trim())
  );
}
