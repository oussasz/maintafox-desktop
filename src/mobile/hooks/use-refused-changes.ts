import { useCallback, useEffect, useRef, useState } from "react";

import { listRefusedWoChanges, markRefusedWoChangeRead } from "@/services/wo-service";
import type { RefusedWoChange, SyncWorkerStatus } from "@shared/ipc-types";

import { type UserError, toUserError } from "../lib/user-error";

import { useAfterBackgroundSync } from "./use-sync-status";

export interface RefusedChanges {
  changes: RefusedWoChange[];
  /** "Understood" was not saved. */
  error: UserError | null;
  reload: () => Promise<void>;
  markRead: (id: number) => Promise<void>;
}

/**
 * What the server refused of the signed-in person's work, read again after each sync and each time
 * the screen comes back. Reading it never stops the screen around it: what was read before stays,
 * and the next sync reads it again.
 */
export function useRefusedChanges(sync: SyncWorkerStatus | null, active = true): RefusedChanges {
  const [changes, setChanges] = useState<RefusedWoChange[]>([]);
  const [error, setError] = useState<UserError | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await listRefusedWoChanges();
      if (request === latest.current) setChanges(next);
    } catch (err) {
      console.error("[maintafox-mobile] refused changes not read", err);
    }
  }, []);

  useEffect(() => {
    if (active) void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload, active]);
  useAfterBackgroundSync(sync, () => void reload());

  const markRead = useCallback(
    async (id: number) => {
      setError(null);
      try {
        await markRefusedWoChangeRead(id);
      } catch (err) {
        setError(toUserError(err, "wo.refusedChange"));
        return;
      }
      await reload();
    },
    [reload],
  );

  return { changes, error, reload, markRead };
}
