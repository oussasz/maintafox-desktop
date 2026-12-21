/**
 * The equipment whose root-cause diagram is open in the Ishikawa document, and the guard on leaving
 * it: picking another equipment while the open diagram holds moves, links or deletions that
 * "Save diagram" has not stored asks before they are dropped (same rule as the screen this
 * replaced).
 */
import { useCallback, useState } from "react";

import type { ReliabilityStudy } from "@/services/reliability-study-service";

type StudyAsset = ReliabilityStudy["assets"][number];

export interface IshikawaEquipmentState {
  /** The equipment of the open diagram (the study's first one until another is picked). */
  asset: StudyAsset | null;
  /** The open diagram holds changes not saved yet. */
  dirty: boolean;
  setDirty: (dirty: boolean) => void;
  /** Picks an equipment; with unsaved changes it waits for `confirmSwitch` instead. */
  pick: (equipmentId: number) => void;
  /** The equipment waiting for the answer to the "discard changes?" question. */
  pending: StudyAsset | null;
  confirmSwitch: () => void;
  cancelSwitch: () => void;
}

export function useIshikawaEquipment(study: ReliabilityStudy): IshikawaEquipmentState {
  const [equipmentId, setEquipmentId] = useState<number | null>(
    study.assets[0]?.equipment_id ?? null,
  );
  const [dirty, setDirty] = useState(false);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const find = (id: number | null) => study.assets.find((a) => a.equipment_id === id) ?? null;
  // An equipment that left the study falls back to its first one.
  const asset = find(equipmentId) ?? study.assets[0] ?? null;
  const currentId = asset?.equipment_id ?? null;

  const pick = useCallback(
    (id: number) => {
      if (id === currentId) return;
      if (dirty) setPendingId(id);
      else setEquipmentId(id);
    },
    [currentId, dirty],
  );

  return {
    asset,
    dirty,
    setDirty,
    pick,
    pending: find(pendingId),
    confirmSwitch: () => {
      if (pendingId != null) {
        setEquipmentId(pendingId);
        // The diagram that held the changes is dropped; the one that opens starts clean.
        setDirty(false);
      }
      setPendingId(null);
    },
    cancelSwitch: () => setPendingId(null),
  };
}
