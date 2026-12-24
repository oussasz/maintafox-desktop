/**
 * What the planning page and the home cards share so that they give the same backlog figures.
 */
import { refreshScheduleCandidates } from "@/services/planning-service";

/** Candidates one read asks for (the server's ceiling): page and cards count the same list. */
export const BACKLOG_READ_LIMIT = 2_000;

/** A recalculation this recent is used again: the home reloads often and two cards ask. */
const REUSE_MS = 60_000;

let run: Promise<void> | null = null;
/** When `run` succeeded; `null` while it is running. */
let endedAt: number | null = null;

/**
 * Recalculates the backlog as the planning page does on opening, so a card never counts what was
 * last worked out long before. For a person who may recalculate (`plan.edit`); everyone else reads
 * what is there, on the page as on the home cards. Nobody asked for this call, so it is silent: a
 * refusal (the right held on some sites only, the licence) leaves the card with what the table
 * holds, and the next load tries again.
 */
export function refreshBacklogBeforeReading(): Promise<void> {
  if (run && (endedAt === null || Date.now() - endedAt < REUSE_MS)) return run;
  endedAt = null;
  const recalculate = async (): Promise<void> => {
    await refreshScheduleCandidates(
      {
        include_work_orders: true,
        include_pm_occurrences: true,
        include_approved_di: true,
        limit_per_source: 300,
      },
      { notifyOnError: false, promptStepUp: false },
    );
  };
  run = recalculate().then(
    () => {
      endedAt = Date.now();
    },
    () => {
      run = null;
    },
  );
  return run;
}

/** The next call recalculates, however recent the last one. */
export function forgetBacklogRefresh(): void {
  run = null;
  endedAt = null;
}
