import type { AiStatus, EngineState } from "@/services/ai-service";

/** Where a person who may install the AI is sent while it is not installed. */
export const AI_SETTINGS_PATH = "/settings?tab=assistant";

export interface AiRailState {
  visible: boolean;
  /** Shown but not usable yet: leads to Settings › Assistant IA. */
  greyed: boolean;
  /** Starting or answering: a spinning mark in the progress tone (the voyant is for equipment only). */
  working: boolean;
}

/**
 * The rail item of the assistant (owner decision 2026-12-04): hidden until a model is
 * installed and switched on; greyed for a person with `ia.manage` on a PC that can run it.
 */
export function aiRailState(
  status: AiStatus | null,
  engine: EngineState,
  canUse: boolean,
  canManage: boolean,
): AiRailState {
  const hidden: AiRailState = { visible: false, greyed: false, working: false };
  if (!status) return hidden;
  if (status.ready && canUse) {
    return { visible: true, greyed: false, working: engine === "starting" || engine === "busy" };
  }
  if (canManage && status.supported && status.engineBundled) {
    return { visible: true, greyed: true, working: false };
  }
  return hidden;
}
