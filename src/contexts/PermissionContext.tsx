import { listen } from "@tauri-apps/api/event";
import {
  type ReactNode,
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Outlet } from "react-router-dom";

import { useLicenceModules } from "@/hooks/use-licence-modules";
import { useSession } from "@/hooks/use-session";
import { confirmSessionAfterSilentFailure } from "@/lib/ipc-invoke";
import { readPermissionCache, writePermissionCache } from "@/lib/permission-cache";
import { getMyPermissions } from "@/services/rbac-service";
import { useLicenceModulesStore } from "@/stores/licence-modules-store";
import type { PermissionRecord } from "@shared/ipc-types";
import type { PermissionName } from "@shared/rbac/permissions.generated";

// ── Context value ─────────────────────────────────────────────────────────

export interface PermissionContextValue {
  permissions: PermissionRecord[];
  isLoading: boolean;
  /**
   * The right is held AND the licence includes its module, whatever the licence's state (the engine
   * refuses a right of a module that is not in the licence). False while either is being read.
   */
  can: (permissionName: PermissionName) => boolean;
  canAny: (...permissionNames: PermissionName[]) => boolean;
  canAll: (...permissionNames: PermissionName[]) => boolean;
  refresh: () => Promise<void>;
}

export const PermissionContext = createContext<PermissionContextValue | null>(null);

// ── Provider ──────────────────────────────────────────────────────────────

interface PermissionProviderProps {
  children?: ReactNode;
}

/**
 * Central permission provider. Uses the shared session store (same SSOT as
 * AuthGuard) and a process-lifetime cache so remounts / transient AUTH_ERROR
 * never wipe the Sidebar down to ungated items only.
 *
 * Cache clear is owned by logout paths only (session store / AuthGuard), never
 * by transient unauthenticated flips during AuthLock.
 */
export function PermissionProvider({ children }: PermissionProviderProps) {
  const session = useSession();
  const authenticated = session.info?.is_authenticated === true;
  const userId = session.info?.user_id ?? null;
  // Raised at each sign-in, unlock or re-login, and once after an authentication race: a list
  // that failed while there was no usable session loads again (F1, owner test of 0.9.1).
  const sessionGeneration = session.sessionGeneration;

  const [permissions, setPermissions] = useState<PermissionRecord[]>(() =>
    readPermissionCache(userId),
  );
  const [isLoading, setIsLoading] = useState(true);
  const loadGeneration = useRef(0);
  const { loading: licenceLoading, includes } = useLicenceModules();

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;

    if (!authenticated) {
      // Wait for authentication — seed from cache, never wipe here.
      const cached = readPermissionCache(userId);
      if (generation === loadGeneration.current) {
        if (cached.length > 0) {
          setPermissions(cached);
        }
        setIsLoading(false);
      }
      return;
    }

    setIsLoading(true);
    try {
      const perms = await getMyPermissions();
      if (generation !== loadGeneration.current) {
        return;
      }
      writePermissionCache(userId, perms);
      setPermissions(perms);
    } catch (err) {
      if (generation !== loadGeneration.current) {
        return;
      }
      // Any failure: keep last known / cache. Never collapse nav to ungated-only.
      const cached = readPermissionCache(userId);
      setPermissions((prev) => (prev.length > 0 ? prev : cached));
      // A session error: re-read the session; a valid one (race) raises the generation → reload.
      void confirmSessionAfterSilentFailure(err);
    } finally {
      if (generation === loadGeneration.current) {
        setIsLoading(false);
      }
    }
  }, [authenticated, userId]);

  // Load whenever auth presence / user changes, and at each new session generation.
  useEffect(() => {
    void load();
  }, [load, sessionGeneration]);

  // The licence may have been renewed or changed since: read again with each new session.
  useEffect(() => {
    if (authenticated) void useLicenceModulesStore.getState().load();
  }, [authenticated, sessionGeneration]);

  // Listen for rbac-changed event (emitted on role/assignment mutations)
  useEffect(() => {
    const unlisten = listen("rbac-changed", () => {
      void load();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [load]);

  // Listen for session-unlocked event (permissions may have changed while locked)
  useEffect(() => {
    const unlisten = listen("session-unlocked", () => {
      void load();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [load]);

  // Memoized permission check helpers
  const nameSet = useMemo(
    () => new Set(licenceLoading ? [] : permissions.map((p) => p.name).filter(includes)),
    [permissions, licenceLoading, includes],
  );

  const can = useCallback(
    (permissionName: PermissionName) => nameSet.has(permissionName),
    [nameSet],
  );

  const canAny = useCallback(
    (...permissionNames: PermissionName[]) => permissionNames.some((n) => nameSet.has(n)),
    [nameSet],
  );

  const canAll = useCallback(
    (...permissionNames: PermissionName[]) => permissionNames.every((n) => nameSet.has(n)),
    [nameSet],
  );

  const value = useMemo<PermissionContextValue>(
    () => ({
      permissions,
      isLoading: isLoading || licenceLoading,
      can,
      canAny,
      canAll,
      refresh: load,
    }),
    [permissions, isLoading, licenceLoading, can, canAny, canAll, load],
  );

  return (
    <PermissionContext.Provider value={value}>{children ?? <Outlet />}</PermissionContext.Provider>
  );
}
