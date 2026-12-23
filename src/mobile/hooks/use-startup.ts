import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";

import { toErrorMessage } from "@/utils/errors";
import type { StartupEvent } from "@shared/ipc-types";

export type MobileStartupState =
  | {
      status: "loading";
      stage: "waiting" | "db_ready" | "migrations_complete" | "entitlement_cache_loaded";
      applied: number | null;
    }
  | { status: "ready" }
  | { status: "failed"; reason: string }
  | { status: "database_key_required"; reason: string }
  | { status: "update_rollback_required"; from: string; to: string; reason: string };

/** How often the phone asks the engine again while it is still preparing. */
export const STARTUP_POLL_MS = 1000;

const INITIAL: MobileStartupState = { status: "loading", stage: "waiting", applied: null };

/** The next state after a `startup_event`; terminal states are never left by a later progress event. */
export function reduceStartup(state: MobileStartupState, event: StartupEvent): MobileStartupState {
  switch (event.stage) {
    case "db_ready":
    case "entitlement_cache_loaded":
      return state.status === "loading"
        ? { status: "loading", stage: event.stage, applied: state.applied }
        : state;
    case "migrations_complete":
      return state.status === "loading"
        ? { status: "loading", stage: "migrations_complete", applied: event.applied }
        : state;
    case "ready":
      return { status: "ready" };
    case "failed":
      return { status: "failed", reason: event.reason };
    case "database_key_required":
      return { status: "database_key_required", reason: event.reason };
    case "update_rollback_required":
      return {
        status: "update_rollback_required",
        from: event.from_version,
        to: event.to_version,
        reason: event.backup_refusal ?? event.reason,
      };
    default:
      return state;
  }
}

/**
 * Follows the Tauri `startup_event`. The phone's page loads after the engine started, so it also
 * asks for the last startup event (`get_last_startup_event`) once the listener is attached, then
 * every `STARTUP_POLL_MS` until startup is settled. Only the engine's `ready` opens the app: a
 * database that answers (`health_check`) may still be migrating, and a write made then fails.
 * Outside the engine (no Tauri) the failure is shown, never hidden behind a fake ready.
 */
export function useMobileStartup(): { state: MobileStartupState; retryProbe: () => void } {
  const [state, setState] = useState<MobileStartupState>(INITIAL);
  const [probe, setProbe] = useState(0);
  const loading = state.status === "loading";

  const retryProbe = useCallback(() => {
    setState(INITIAL);
    setProbe((n) => n + 1);
  }, []);

  const askLastEvent = useCallback(async () => {
    try {
      const last = await invoke<StartupEvent | null>("get_last_startup_event");
      if (last) setState((current) => reduceStartup(current, last));
    } catch {
      // No answer: the listener, or the next ask, reports where the engine is.
    }
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    async function attach() {
      try {
        const unlistenFn = await listen<StartupEvent>("startup_event", (event) => {
          setState((current) => reduceStartup(current, event.payload));
        });
        if (cancelled) {
          unlistenFn();
          return;
        }
        unlisten = unlistenFn;
        await askLastEvent();
      } catch (err) {
        if (!cancelled) setState({ status: "failed", reason: toErrorMessage(err) });
      }
    }

    void attach();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [probe, askLastEvent]);

  useEffect(() => {
    if (!loading) return;
    const timer = setInterval(() => void askLastEvent(), STARTUP_POLL_MS);
    return () => clearInterval(timer);
  }, [loading, askLastEvent]);

  return { state, retryProbe };
}
