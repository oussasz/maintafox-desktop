/** Failure modes of the active failure hierarchies (the "mode" codes a study can be limited to). */
import { useEffect, useState } from "react";

import { listFailureCodes, listFailureHierarchies } from "@/services/reliability-service";
import type { FailureCode } from "@shared/ipc-types";

export function useFailureModes(): FailureCode[] {
  const [modes, setModes] = useState<FailureCode[]>([]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const hierarchies = await listFailureHierarchies();
        const all: FailureCode[] = [];
        for (const h of hierarchies.filter((x) => x.is_active)) {
          const codes = await listFailureCodes({ hierarchy_id: h.id, include_inactive: false });
          all.push(...codes.filter((c) => c.code_type === "mode"));
        }
        if (!cancelled) setModes(all);
      } catch {
        if (!cancelled) setModes([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return modes;
}
