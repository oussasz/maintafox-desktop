/**
 * State of the FMECA worksheet of one study: the worksheet the engine returns, the row selected on
 * the canvas or in the panel, the open row form, the row waiting for its delete confirmation and
 * the rating-grids dialog. Same commands and rules as the step this replaced: the worksheet is
 * asked for when the study changes, a saved or deleted row brings the new worksheet back, and a
 * row can be changed only on an open study, an unfrozen worksheet and with the right to analyse.
 */
import { useCallback, useEffect, useState } from "react";

import type { FmecaDraft } from "@/components/reliability/study/FmecaItemDialog";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import {
  type FmecaRow,
  type FmecaWorksheet,
  deleteReliabilityStudyFmecaItem,
  getReliabilityStudyFmeca,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

export interface FmecaState {
  ws: FmecaWorksheet | null;
  /** The last request failed (the worksheet on screen, if any, is the last one). */
  error: unknown;
  loading: boolean;
  retry: () => void;
  /** The study is open and the worksheet is not frozen; the user's right is checked apart. */
  canEdit: boolean;
  /** `canEdit` and the right to analyse. */
  canAnalyze: boolean;
  selectedId: number | null;
  /** The selected row (none when it left the worksheet). */
  selected: FmecaRow | null;
  select: (itemId: number | null) => void;
  draft: FmecaDraft | null;
  openDraft: (d: FmecaDraft) => void;
  closeDraft: () => void;
  /** A form saved: the worksheet it returns replaces the current one. */
  saved: (next: FmecaWorksheet) => void;
  deleteTarget: FmecaRow | null;
  askDelete: (r: FmecaRow) => void;
  cancelDelete: () => void;
  confirmDelete: () => Promise<void>;
  scalesOpen: boolean;
  setScalesOpen: (open: boolean) => void;
}

export function useFmecaWorksheet(study: ReliabilityStudy): FmecaState {
  const { can } = useRamsRight();
  const [ws, setWs] = useState<FmecaWorksheet | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<FmecaDraft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FmecaRow | null>(null);
  const [scalesOpen, setScalesOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setWs(await getReliabilityStudyFmeca(study.id));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [study.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const canEdit = study.status !== "archived" && (ws?.editable ?? false);
  const selected = ws?.rows.find((r) => r.item_id === selectedId) ?? null;

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const next = await deleteReliabilityStudyFmecaItem(study.id, deleteTarget.item_id);
    setWs(next);
    if (deleteTarget.item_id === selectedId) setSelectedId(null);
  };

  return {
    ws,
    error,
    loading,
    retry: () => void load(),
    canEdit,
    canAnalyze: canEdit && can(P.RAM_ANALYZE),
    selectedId,
    selected,
    select: setSelectedId,
    draft,
    openDraft: setDraft,
    closeDraft: () => setDraft(null),
    saved: (next) => {
      setWs(next);
      setDraft(null);
    },
    deleteTarget,
    askDelete: setDeleteTarget,
    cancelDelete: () => setDeleteTarget(null),
    confirmDelete,
    scalesOpen,
    setScalesOpen,
  };
}
