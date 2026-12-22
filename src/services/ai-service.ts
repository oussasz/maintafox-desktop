// Local AI assistants Dalil and Marko (ADR-006). Every call goes through Rust: the window never
// talks to the local engine directly (it listens on 127.0.0.1 with a key only Rust knows).
//
// - `ia.use`: ask (`askAssistant`, `cancelAnswer`, `warmUpAssistant`), and the "IA" assist in long
//   text fields (`assistText`, stopped with `cancelAnswer`).
// - `ia.manage` + step-up: install, import, remove, switch on or off.
// - `getAiStatus`: any signed-in person (the rail item shows only when the AI is installed).

import { Channel } from "@tauri-apps/api/core";
import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";

export const AI_ENGINE_STATE_EVENT = "ai://engine-state";

export const EngineStateSchema = z.enum(["off", "starting", "ready", "busy"]);
export type EngineState = z.infer<typeof EngineStateSchema>;

/** White label: only our own id ("standard", "light") reaches the window; it names the model. */
export const AiModelSchema = z.object({
  id: z.string(),
  label: z.string(),
  sizeBytes: z.number(),
  minTotalRamGb: z.number(),
  needFreeRamGb: z.number(),
  contextTokens: z.number(),
  installed: z.boolean(),
  partialBytes: z.number(),
});
export type AiModel = z.infer<typeof AiModelSchema>;

export const AiStatusSchema = z.object({
  supported: z.boolean(),
  totalRamGb: z.number(),
  availableRamGb: z.number(),
  engineBundled: z.boolean(),
  recommendedModelId: z.string().nullable(),
  installedModelId: z.string().nullable(),
  enabled: z.boolean(),
  ready: z.boolean(),
  engine: EngineStateSchema,
  transferRunning: z.boolean(),
  models: z.array(AiModelSchema),
});
export type AiStatus = z.infer<typeof AiStatusSchema>;

export const TransferEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("progress"), received: z.number(), total: z.number() }),
  z.object({ kind: z.literal("verifying") }),
  z.object({ kind: z.literal("done") }),
]);
export type TransferEvent = z.infer<typeof TransferEventSchema>;

export const PersonaSchema = z.enum(["dalil", "marko"]);
export type Persona = z.infer<typeof PersonaSchema>;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export type AiContextRef = { kind: "workOrder"; id: number } | { kind: "equipment"; id: number };

/** One field of a plant card: a stable key the window translates, the stored business value. */
export const AiFieldSchema = z.object({
  key: z.string(),
  value: z.string(),
  /** Stored label when `value` is a code (an order's type and status). */
  label: z.string().optional(),
});
export type AiField = z.infer<typeof AiFieldSchema>;

/** A record of the plant read with the person's rights (`S1`…), shown as a card in the answer. */
export const AiSourceSchema = z.object({
  key: z.string(),
  kind: z.enum(["workOrder", "equipment"]),
  /** For the link only; never shown. */
  id: z.number(),
  label: z.string(),
  fields: z.array(AiFieldSchema),
  /** A record the question is about, or one line of the recent history. */
  primary: z.boolean(),
});
export type AiSource = z.infer<typeof AiSourceSchema>;

export const AiItemKindSchema = z.enum(["summary", "finding", "step", "check", "safety"]);
export type AiItemKind = z.infer<typeof AiItemKindSchema>;

/** One typed line of the answer. */
export const AiItemSchema = z.object({
  kind: AiItemKindSchema,
  text: z.string(),
  sources: z.array(z.string()),
});
export type AiItem = z.infer<typeof AiItemSchema>;

export const AiChatEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("starting") }),
  z.object({ kind: z.literal("cards"), cards: z.array(AiSourceSchema) }),
  z.object({ kind: z.literal("item"), item: AiItemSchema }),
  z.object({ kind: z.literal("partial"), text: z.string() }),
]);
export type AiChatEvent = z.infer<typeof AiChatEventSchema>;

export const GateSchema = z.enum(["maintenance", "offTopic", "forbiddenData"]);
export type Gate = z.infer<typeof GateSchema>;

export const AiChatOutcomeSchema = z.object({
  gate: GateSchema,
  answer: z.string(),
  items: z.array(AiItemSchema),
  cards: z.array(AiSourceSchema),
  cancelled: z.boolean(),
});
export type AiChatOutcome = z.infer<typeof AiChatOutcomeSchema>;

function validatedChannel<T>(schema: z.ZodType<T>, onEvent: (event: T) => void): Channel<unknown> {
  return new Channel<unknown>((raw) => {
    const parsed = schema.safeParse(raw);
    if (parsed.success) {
      onEvent(parsed.data);
    } else {
      console.warn("ai-service: ignored malformed event", raw, parsed.error);
    }
  });
}

/** Hardware check, installed model and engine state. Never shows a toast (background poll). */
export async function getAiStatus(): Promise<AiStatus> {
  const raw = await invoke<unknown>("ai_status", undefined, { notifyOnError: false });
  return AiStatusSchema.parse(raw);
}

/** Downloads `modelId` from its pinned source and checks its SHA-256 (resumes a partial file). */
export async function downloadModel(
  modelId: string,
  onProgress: (event: TransferEvent) => void,
): Promise<AiStatus> {
  const raw = await invoke<unknown>(
    "ai_download_model",
    { modelId, onProgress: validatedChannel(TransferEventSchema, onProgress) },
    { notifyOnError: false },
  );
  return AiStatusSchema.parse(raw);
}

/** Installs `modelId` from a file on this PC or a USB key (same size and SHA-256 checks). */
export async function importModel(
  modelId: string,
  filePath: string,
  onProgress: (event: TransferEvent) => void,
): Promise<AiStatus> {
  const raw = await invoke<unknown>(
    "ai_import_model",
    { modelId, filePath, onProgress: validatedChannel(TransferEventSchema, onProgress) },
    { notifyOnError: false },
  );
  return AiStatusSchema.parse(raw);
}

/** Pauses the running download (kept for a resume) or stops an import. */
export async function cancelTransfer(): Promise<void> {
  await invoke<void>("ai_cancel_transfer");
}

export async function removeModel(): Promise<AiStatus> {
  const raw = await invoke<unknown>("ai_remove_model", undefined, { notifyOnError: false });
  return AiStatusSchema.parse(raw);
}

export async function setAiEnabled(enabled: boolean): Promise<AiStatus> {
  const raw = await invoke<unknown>("ai_set_enabled", { enabled }, { notifyOnError: false });
  return AiStatusSchema.parse(raw);
}

/** Starts the engine ahead of the first question (the assistant page opened). */
export async function warmUpAssistant(): Promise<void> {
  await invoke<void>("ai_warm_up", undefined, { notifyOnError: false });
}

/**
 * Asks Dalil or Marko. `messages` is the conversation so far, ending with the new question;
 * `context` attaches a work order or an equipment, read with the person's own rights.
 */
export async function askAssistant(
  request: {
    requestId: string;
    persona: Persona;
    messages: ChatMessage[];
    context: AiContextRef | null;
  },
  onEvent: (event: AiChatEvent) => void,
): Promise<AiChatOutcome> {
  const raw = await invoke<unknown>(
    "ai_chat",
    { request, onEvent: validatedChannel(AiChatEventSchema, onEvent) },
    { notifyOnError: false },
  );
  return AiChatOutcomeSchema.parse(raw);
}

export async function cancelAnswer(requestId: string): Promise<void> {
  await invoke<void>("ai_cancel_chat", { requestId }, { notifyOnError: false });
}

export const AssistModeSchema = z.enum(["correct", "complete"]);
export type AssistMode = z.infer<typeof AssistModeSchema>;

export const AssistStatusSchema = z.enum([
  "proposed",
  "nothingMissing",
  "rejected",
  "offTopic",
  "forbiddenData",
  "cancelled",
]);
export type AssistStatus = z.infer<typeof AssistStatusSchema>;

export const AiAssistOutcomeSchema = z.object({
  status: AssistStatusSchema,
  proposal: z.string().nullable(),
});
export type AiAssistOutcome = z.infer<typeof AiAssistOutcomeSchema>;

/**
 * Corriger or Compléter what the person wrote in a field. Only a proposal comes back
 * (checked in Rust: no new fact; Compléter only adds "[à préciser : …]" markers); nothing is saved.
 */
export async function assistText(request: {
  requestId: string;
  mode: AssistMode;
  text: string;
  language: "fr" | "en";
}): Promise<AiAssistOutcome> {
  const raw = await invoke<unknown>("ai_assist", { request }, { notifyOnError: false });
  return AiAssistOutcomeSchema.parse(raw);
}

/**
 * OT structurer: a failure-coding proposal (reference value ids checked in Rust against the
 * plant's published values). Each value is shown as "Suggestion IA" and saved only by the person,
 * through the existing command.
 */
export const CodingProposalSchema = z.object({
  symptomId: z.number().nullable(),
  failureModeId: z.number().nullable(),
  failureCauseId: z.number().nullable(),
  failureMechanismId: z.number().nullable(),
  detectionMethodId: z.number().nullable(),
  failureEffectId: z.number().nullable(),
  isFailure: z.boolean().nullable(),
});
export type CodingProposal = z.infer<typeof CodingProposalSchema>;

export const StructureStatusSchema = z.enum([
  "proposed",
  "nothingFound",
  "noCatalogue",
  "cancelled",
]);
export const AiStructureOutcomeSchema = z.object({
  status: StructureStatusSchema,
  proposal: CodingProposalSchema.nullable(),
});
export type AiStructureOutcome = z.infer<typeof AiStructureOutcomeSchema>;

/** Asks for the failure coding of a work order from what is written in the close-out window. */
export async function structureWorkOrder(request: {
  requestId: string;
  woId: number;
  text: string;
}): Promise<AiStructureOutcome> {
  const raw = await invoke<unknown>("ai_structure_wo", { request }, { notifyOnError: false });
  return AiStructureOutcomeSchema.parse(raw);
}

/** The coding fields an AI suggestion may fill. */
export type CodingField =
  | "symptom"
  | "mode"
  | "cause"
  | "mechanism"
  | "detection"
  | "effect"
  | "isFailure";

/** After the person saved: which saved values were AI suggestions they kept (audit only). */
export async function noteAcceptedCoding(woId: number, fields: CodingField[]): Promise<void> {
  if (fields.length === 0) return;
  await invoke<null>("ai_note_accepted_coding", { woId, fields }, { notifyOnError: false });
}
