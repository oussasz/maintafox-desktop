/**
 * The modules the licence in force includes, read once and shared by every rights check of the
 * screens. Same answer as the engine (`entitlements::queries::licence_includes_capability`): what the
 * licence is, not whether it may be used now; a module the licence does not name, or no licence
 * stored, counts as included. The menu's own map (`use-module-capabilities`) also falls back to the
 * edition of the activation: it hides entries, where this one decides what may be done.
 */
import { create } from "zustand";

import { isModuleCapabilityAllowed, parseCapabilityMap } from "@/lib/module-capability";
import { ENTITLEMENTS_UPDATED_EVENT, getEntitlementSummary } from "@/services/entitlement-service";

interface LicenceModulesState {
  map: Record<string, boolean>;
  /** False until the licence was read once: a rights check then answers "not yet". */
  loaded: boolean;
  /** Reads the licence again. A failed read keeps the last answer; the engine stays the authority. */
  load: () => Promise<void>;
}

let latest = 0;

export const useLicenceModulesStore = create<LicenceModulesState>((set) => ({
  map: {},
  loaded: false,
  load: async () => {
    const request = ++latest;
    try {
      const summary = await getEntitlementSummary();
      if (request === latest) {
        set({ map: parseCapabilityMap(summary.capability_map_json), loaded: true });
      }
    } catch {
      if (request === latest) set({ loaded: true });
    }
  },
}));

if (typeof window !== "undefined") {
  window.addEventListener(ENTITLEMENTS_UPDATED_EVENT, () => {
    void useLicenceModulesStore.getState().load();
  });
}

/** Whether the licence `map` includes the module behind `permission`. */
export function licenceIncludes(map: Record<string, boolean>, permission: string): boolean {
  return isModuleCapabilityAllowed(map, permission);
}
