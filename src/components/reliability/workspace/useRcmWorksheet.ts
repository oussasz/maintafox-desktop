/**
 * State of the RCM worksheet of one study: the worksheet the engine returns and the mode selected
 * on the canvas or in the panel. Same command and rules as the step this replaced: the worksheet is
 * asked for when the study changes, the first mode is selected once it arrives, a saved decision
 * brings the new worksheet back, and modes can be changed only on an open study and an unfrozen
 * worksheet (the right to analyse is checked apart).
 */
import { useCallback, useEffect, useState } from "react";

import {
  type RcmRow,
  type RcmWorksheet,
  getReliabilityStudyRcm,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

export interface RcmState {
  ws: RcmWorksheet | null;
  /** The last request failed (the worksheet on screen, if any, is the last one). */
  error: unknown;
  loading: boolean;
  retry: () => void;
  /** The study accepts changes (the caller's `editable`) and the worksheet is not frozen. */
  canEdit: boolean;
  selectedId: number | null;
  /** The selected mode, or the first one when the selection left the worksheet. */
  row: RcmRow | null;
  select: (itemId: number) => void;
  /** A decision saved: the worksheet it returns replaces the current one. */
  saved: (next: RcmWorksheet) => void;
}

export function useRcmWorksheet(study: ReliabilityStudy, editable: boolean): RcmState {
  const [ws, setWs] = useState<RcmWorksheet | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const w = await getReliabilityStudyRcm(study.id);
      setWs(w);
      setSelectedId((cur) => cur ?? w.rows[0]?.item_id ?? null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [study.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const row = ws ? (ws.rows.find((r) => r.item_id === selectedId) ?? ws.rows[0] ?? null) : null;

  return {
    ws,
    error,
    loading,
    retry: () => void load(),
    canEdit: editable && (ws?.editable ?? false),
    selectedId: row?.item_id ?? null,
    row,
    select: setSelectedId,
    saved: setWs,
  };
}
