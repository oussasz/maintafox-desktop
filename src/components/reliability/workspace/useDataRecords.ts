/**
 * State of the data tab, shared by its cards and its panel: the record filter, the selected record,
 * and the include / exclude / use-the-request-time actions with the reason asked before a record is
 * left out. The dataset belongs to the page (it passes it with `onChanged`); the same command, the
 * same right and the same busy handling as the step this replaced.
 */
import { useMemo, useState } from "react";

import {
  type StudyDataset,
  type StudyRecord,
  type StudyRecordAction,
  setReliabilityStudyRecord,
} from "@/services/reliability-study-service";

import { type RecordFilter, filterRecords } from "./data-doc";

export function useDataRecords({
  dataset,
  editable,
  onChanged,
}: {
  dataset: StudyDataset;
  editable: boolean;
  onChanged: (d: StudyDataset) => void;
}) {
  const [filter, setFilter] = useState<RecordFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [excludeTarget, setExcludeTarget] = useState<StudyRecord | null>(null);
  const [reason, setReason] = useState("");
  /** Key of the record being changed; any value blocks the other actions. */
  const [busy, setBusy] = useState<string | null>(null);

  const filtered = useMemo(() => filterRecords(dataset.records, filter), [dataset.records, filter]);
  const selected = dataset.records.find((r) => r.key === selectedKey) ?? null;

  const act = async (key: string, action: StudyRecordAction, why?: string): Promise<boolean> => {
    setBusy(key);
    try {
      onChanged(
        await setReliabilityStudyRecord({
          study_id: dataset.study.id,
          record_key: key,
          action,
          reason: why ?? null,
        }),
      );
      return true;
    } catch {
      return false; // global IPC toast
    } finally {
      setBusy(null);
    }
  };

  /** A record can be used or left out when the user may edit, its age is known and nothing runs. */
  const canToggle = (r: StudyRecord) => editable && r.age_hours != null && busy == null;

  return {
    filter,
    setFilter,
    filtered,
    selectedKey,
    selected,
    select: setSelectedKey,
    busy,
    editable,
    canToggle,
    /** Leaving a record out asks for the reason first; putting it back is immediate. */
    toggle: (r: StudyRecord) => {
      if (r.included) {
        setReason("");
        setExcludeTarget(r);
      } else {
        void act(r.key, "include");
      }
    },
    useDiTime: (key: string) => void act(key, "use_di_time"),
    exclusion: {
      target: excludeTarget,
      reason,
      setReason,
      cancel: () => setExcludeTarget(null),
      confirm: () => {
        const target = excludeTarget;
        if (!target) return;
        void act(target.key, "exclude", reason.trim()).then((ok) => {
          if (ok) setExcludeTarget(null);
        });
      },
    },
  };
}

export type DataRecordsState = ReturnType<typeof useDataRecords>;
