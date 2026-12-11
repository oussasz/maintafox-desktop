// OT structurer, part 2: the "À structurer" queue of the equipment's Historique tab (ADR-006).
//
// - `listHistoryToStructure`: the failure lines of one piece of equipment that have no failure
//   mode (`ia.use` and the equipment right at its site): imported records, and closed work orders
//   that are a real failure (within the reader's work order sites).
// - `proposeHistoryCoding`: an AI proposal for one line (an imported record: the same rights; a
//   work order: `ot.view` at its site), stopped with `cancelAnswer` from ai-service. Nothing is
//   saved: the person saves each line, an imported record through `saveWoHistoryCoding`, a closed
//   work order through `completeClosedWoCoding` (both `ot.edit` at the site).

import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";
import { type AiStructureOutcome, AiStructureOutcomeSchema } from "@/services/ai-service";

export const HistoryLineKindSchema = z.enum(["historyRecord", "workOrder"]);
export type HistoryLineKind = z.infer<typeof HistoryLineKindSchema>;

export const HistoryLineSchema = z.object({
  kind: HistoryLineKindSchema,
  /** The imported record or work order; for the save and the proposal only, never shown. */
  recordId: z.number(),
  /** The work order number (of the former system for an imported record). */
  reference: z.string(),
  rowVersion: z.number(),
  startedAt: z.string(),
  endedAt: z.string(),
  natureLabel: z.string().nullable(),
  description: z.string().nullable(),
  workDone: z.string().nullable(),
  /** The root cause written on the work order (an imported record has none). */
  writtenCause: z.string().nullable(),
  /** The close recorded "cause non déterminée": cause and mechanism stay empty. */
  causeNotDetermined: z.boolean(),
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

/** Asks for the failure coding of one line, from its own words. */
export async function proposeHistoryCoding(request: {
  requestId: string;
  kind: HistoryLineKind;
  recordId: number;
}): Promise<AiStructureOutcome> {
  const raw = await invoke<unknown>(
    "ai_propose_history_coding",
    { request },
    { notifyOnError: false },
  );
  return AiStructureOutcomeSchema.parse(raw);
}
