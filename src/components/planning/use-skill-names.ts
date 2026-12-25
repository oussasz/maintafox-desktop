/**
 * Skill codes said by their names (the reference list) in planning reasons; the code itself until
 * the list is read, or when it cannot be.
 */

import { useCallback, useEffect, useState } from "react";

import { listPersonnelSkillReferenceValues } from "@/services/personnel-service";

// Cards mounting together share one read; nothing is kept, so a renamed skill shows next time.
let reading: Promise<ReadonlyMap<string, string>> | null = null;

function readSkillNames(): Promise<ReadonlyMap<string, string>> {
  reading ??= listPersonnelSkillReferenceValues()
    .then((rows) => new Map(rows.map((row) => [row.code, row.label])))
    .finally(() => {
      reading = null;
    });
  return reading;
}

export function useSkillNames(needed: boolean): (code: string) => string {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    readSkillNames()
      .then((read) => {
        if (!cancelled) setNames(read);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [needed]);
  return useCallback((code: string) => names.get(code) ?? code, [names]);
}
