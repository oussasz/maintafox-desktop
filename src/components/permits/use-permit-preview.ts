import { useEffect, useState } from "react";

import {
  type PermitPreviewInput,
  type PermitPreviewItem,
  previewPermitRequirement,
} from "@/services/permit-service";

export interface PermitPreviewState {
  /** The permits the plant's rules would require; empty while asked and when none does. */
  items: PermitPreviewItem[];
  /** The rules could not be read: nobody can say here whether a permit is needed. */
  failed: boolean;
}

const NOTHING: PermitPreviewState = { items: [], failed: false };

/**
 * The permits the plant's own rules would require of what is being filled in (`null`: nothing to
 * ask yet). Read from the rules by the engine; this screen never decides by a criticality letter.
 */
export function usePermitPreview(input: PermitPreviewInput | null): PermitPreviewState {
  const key = input == null ? null : JSON.stringify(input);
  const [state, setState] = useState<PermitPreviewState>(NOTHING);
  useEffect(() => {
    setState(NOTHING);
    if (key == null) return;
    let cancelled = false;
    previewPermitRequirement(JSON.parse(key) as PermitPreviewInput)
      .then((items) => {
        if (!cancelled) setState({ items, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ items: [], failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return state;
}
