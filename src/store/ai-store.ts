import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";

import {
  AI_ENGINE_STATE_EVENT,
  type AiStatus,
  type EngineState,
  EngineStateSchema,
  getAiStatus,
} from "@/services/ai-service";

/**
 * The local AI's status, shared by the rail item, the assistant page and Settings.
 * `status` stays null until the first answer, and also when the command is unavailable: the AI
 * is optional, so a failure here never shows anything to the user.
 */
interface AiState {
  status: AiStatus | null;
  engine: EngineState;
  refresh: () => Promise<void>;
  /** After a command that returns the new status (install, remove, on/off). */
  setStatus: (status: AiStatus) => void;
}

export const useAiStore = create<AiState>((set) => ({
  status: null,
  engine: "off",
  refresh: async (): Promise<void> => {
    try {
      const status = await getAiStatus();
      set({ status, engine: status.engine });
    } catch {
      // Signed out, or a build without the AI: the assistant simply stays hidden.
    }
  },
  setStatus: (status): void => set({ status, engine: status.engine }),
}));

let listening = false;

/** Follows the engine light (off / starting / ready / busy) pushed by Rust. Idempotent. */
export function followAiEngineState(): void {
  if (listening) return;
  listening = true;
  void listen<unknown>(AI_ENGINE_STATE_EVENT, (event) => {
    const parsed = EngineStateSchema.safeParse(event.payload);
    if (parsed.success) useAiStore.setState({ engine: parsed.data });
  }).catch(() => {
    listening = false;
  });
}
