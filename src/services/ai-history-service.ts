// OT structurer, part 2: the "À structurer" queue of the equipment's Historique tab (ADR-006).
//
// - `listHistoryToStructure`: the failure lines of one piece of equipment that have no failure
//   coding (`ia.use` and the equipment right at its site).
// - `proposeHistoryCoding`: an AI proposal for one imported record (same rights), stopped with
//   `cancelAnswer` from ai-service. Nothing is saved: the person saves each line through
//   `saveWoHistoryCoding` (`ot.edit` at the record's site).

import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";
import { type AiStructureOutcome, AiStructureOutcomeSchema } from "@/services/ai-service";

export const HistoryLineSchema = z.object({
  kind: z.literal("historyRecord"),
  /** For the save and the proposal only; never shown. */
  recordId: z.number(),
  /** The work order number of the former system. */
  reference: z.string(),
  rowVersion: z.number(),
  startedAt: z.string(),
  endedAt: z.string(),
  natureLabel: z.string().nullable(),
  description: z.string().nullable(),
  workDone: z.string().nullable(),
  downtimeHours: z.number().nullable(),
  /** The coding the record already has (the mode is empty): sent back unless changed. */
  failureCauseId: z.number().nullable(),
  failureMechanismId: z.number().nullable(),
  detectionMethodId: z.number().nullable(),
  failureEffectId: z.number().nullable(),
});
export type HistoryLine = z.infer<typeof HistoryLineSchema>;

export const HistoryQueueSchema = z.object({
  total: z.number(),
  lines: z.array(HistoryLineSchema),
});
export type HistoryQueue = z.infer<typeof HistoryQueueSchema>;

export async function listHistoryToStructure(equipmentId: number): Promise<HistoryQueue> {
  const raw = await invoke<unknown>(
    "ai_list_history_to_structure",
    { equipmentId },
    { notifyOnError: false },
  );
  return HistoryQueueSchema.parse(raw);
}

/** Asks for the failure coding of one imported record, from its own words. */
export async function proposeHistoryCoding(request: {
  requestId: string;
  recordId: number;
}): Promise<AiStructureOutcome> {
  const raw = await invoke<unknown>(
    "ai_propose_history_coding",
    { request },
    { notifyOnError: false },
  );
  return AiStructureOutcomeSchema.parse(raw);
}
