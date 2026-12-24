import { useCallback, useEffect } from "react";

import { licenceIncludes, useLicenceModulesStore } from "@/stores/licence-modules-store";

export interface LicenceModules {
  /** The licence is not read yet. */
  loading: boolean;
  /** Whether the licence includes the module behind `permission` (true for a right of no module). */
  includes: (permission: string) => boolean;
}

/** The modules of the licence in force (`licence-modules-store`), read on first use. */
export function useLicenceModules(): LicenceModules {
  const map = useLicenceModulesStore((s) => s.map);
  const loaded = useLicenceModulesStore((s) => s.loaded);
  useEffect(() => {
    if (!useLicenceModulesStore.getState().loaded) void useLicenceModulesStore.getState().load();
  }, []);
  const includes = useCallback((permission: string) => licenceIncludes(map, permission), [map]);
  return { loading: !loaded, includes };
}
