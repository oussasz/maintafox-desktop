import type { Tone } from "@/design-system/tone";
import type { AiStatus, EngineState } from "@/services/ai-service";

/** Where a person who may install the AI is sent while it is not installed. */
export const AI_SETTINGS_PATH = "/settings?tab=assistant";

export interface AiRailState {
  visible: boolean;
  /** Shown but not usable yet: leads to Settings › Assistant IA. */
  greyed: boolean;
  /** The voyant: ready (success), starting or answering (progress); none when off. */
  tone: Tone | null;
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
  const hidden: AiRailState = { visible: false, greyed: false, tone: null, working: false };
  if (!status) return hidden;
  if (status.ready && canUse) {
    const working = engine === "starting" || engine === "busy";
    return {
      visible: true,
      greyed: false,
      tone: working ? "progress" : engine === "ready" ? "success" : null,
      working,
    };
  }
  if (canManage && status.supported && status.engineBundled) {
    return { visible: true, greyed: true, tone: null, working: false };
  }
  return hidden;
}
