/**
 * What the planning page and the home cards share so that they give the same backlog figures.
 */
import { refreshScheduleCandidates } from "@/services/planning-service";

/** Candidates one read asks for (the server's ceiling): page and cards count the same list. */
export const BACKLOG_READ_LIMIT = 2_000;

let inFlight: Promise<void> | null = null;

/**
 * Recalculates the backlog as the planning page does on opening, so a card never counts what was
 * last worked out before a change. For a person who may recalculate (`plan.edit`); everyone else
 * reads what is there, on the page as on the home cards. Cards asking together share one run. A
 * failure is left to the IPC layer's message: the card then shows what the table holds.
 */
export function refreshBacklogBeforeReading(): Promise<void> {
  inFlight ??= (async (): Promise<void> => {
    try {
      await refreshScheduleCandidates({
        include_work_orders: true,
        include_pm_occurrences: true,
        include_approved_di: true,
        limit_per_source: 300,
      });
    } catch {
      // Already reported.
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
