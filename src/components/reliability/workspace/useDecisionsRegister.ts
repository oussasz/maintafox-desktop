/**
 * State of the decisions tab, shared by its cards, its panel and its dialogs: the register of the
 * study (reloaded when the page says so), the selected decision, and the approve / apply / reject
 * commands with the targets of their dialogs. The rights and four-eyes rules are in
 * `decisions-doc.ts`; every command carries the `expected_row_version` of the decision it acts on,
 * exactly as in the step this replaced.
 */
import { useCallback, useEffect, useState } from "react";

import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { useSession } from "@/hooks/use-session";
import {
  type ReliabilityStudy,
  type StudyDecision,
  applyReliabilityStudyDecision,
  approveReliabilityStudyDecision,
  listReliabilityStudyDecisions,
  rejectReliabilityStudyDecision,
} from "@/services/reliability-study-service";

import type { DecisionRights } from "./decisions-doc";

export function useDecisionsRegister({
  study,
  version,
}: {
  study: ReliabilityStudy;
  /** Reloads the register when it changes (a decision was recorded or edited by the page). */
  version: number;
}) {
  const { can, reasonFor } = useRamsRight();
  const { info } = useSession();
  const me = info?.user_id ?? null;
  const [rows, setRows] = useState<StudyDecision[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [applyTarget, setApplyTarget] = useState<StudyDecision | null>(null);
  const [rejectTarget, setRejectTarget] = useState<StudyDecision | null>(null);
  const [approveTarget, setApproveTarget] = useState<StudyDecision | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await listReliabilityStudyDecisions(study.id));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [study.id]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const rights: DecisionRights = { can, me, study };
  const selected = rows?.find((d) => d.id === selectedId) ?? null;

  return {
    rows,
    error,
    loading,
    load,
    rights,
    /** Why an action is unavailable ("Droit requis : …"), for the title of a disabled control. */
    reasonFor,
    selectedId,
    selected,
    select: setSelectedId,
    busy,
    approveTarget,
    setApproveTarget,
    applyTarget,
    setApplyTarget,
    rejectTarget,
    setRejectTarget,
    note,
    setNote,
    /** The reason is asked afresh each time the reject / withdraw dialog opens. */
    openReject: (d: StudyDecision) => {
      setNote("");
      setRejectTarget(d);
    },
    /** Runs inside the confirmation: a refusal (not the designated approver…) keeps it open. */
    approve: async (d: StudyDecision) => {
      await approveReliabilityStudyDecision({
        decision_id: d.id,
        expected_row_version: d.row_version,
      });
      await load();
    },
    apply: async (d: StudyDecision) => {
      await applyReliabilityStudyDecision({
        decision_id: d.id,
        expected_row_version: d.row_version,
      });
      await load();
    },
    /** Reject (as the approver) or withdraw (as the proposer), with the required reason. */
    reject: async () => {
      if (!rejectTarget) return;
      setBusy(true);
      try {
        await rejectReliabilityStudyDecision({
          decision_id: rejectTarget.id,
          expected_row_version: rejectTarget.row_version,
          note: note.trim(),
        });
        setRejectTarget(null);
        await load();
      } catch {
        // global IPC toast
      } finally {
        setBusy(false);
      }
    },
  };
}

export type DecisionsRegisterState = ReturnType<typeof useDecisionsRegister>;
