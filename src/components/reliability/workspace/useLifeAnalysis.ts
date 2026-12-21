/**
 * State of the life-data analysis of one study: the analysis the engine returns (Weibull fit,
 * cost-based replacement interval), the costs and PM plan the analyst types, and the save of the
 * costs. Same commands as the step this replaced: the analysis is asked for when the study or its
 * records change, again (without writing anything) a moment after costs are typed or a plan is
 * picked, and the costs are saved only when the analyst asks.
 */
import { useCallback, useEffect, useState } from "react";

import { useFormatters } from "@/hooks/use-formatters";
import {
  type LifeAnalysis,
  type ReliabilityStudy,
  getReliabilityStudyLifeAnalysis,
  saveReliabilityStudyCosts,
} from "@/services/reliability-study-service";

/** A cost counts only when it is a positive amount. */
export function positiveAmount(v: number | null): number | null {
  return v != null && Number.isFinite(v) && v > 0 ? v : null;
}

interface Costs {
  planned: number | null;
  failure: number | null;
}

export interface LifeState {
  analysis: LifeAnalysis | null;
  /** The last request failed (the figures on screen, if any, are the last ones). */
  error: unknown;
  loading: boolean;
  planned: number | null;
  setPlanned: (v: number | null) => void;
  failure: number | null;
  setFailure: (v: number | null) => void;
  plannedN: number | null;
  failureN: number | null;
  planId: number | null;
  /** Picks a PM plan (or none) and recomputes with the typed costs. */
  changePlan: (id: number | null) => void;
  asDefault: boolean;
  setAsDefault: (v: boolean) => void;
  saving: boolean;
  /** Both costs are typed, valid and differ from the saved ones. */
  costsUnsaved: boolean;
  saveCosts: () => Promise<void>;
  /** Asks again, with the saved costs. */
  retry: () => void;
}

export function useLifeAnalysis(
  study: ReliabilityStudy,
  editable: boolean,
  datasetVersion: string,
  onStudyChanged: () => void,
): LifeState {
  const { currencyCode } = useFormatters();
  const [analysis, setAnalysis] = useState<LifeAnalysis | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [planned, setPlanned] = useState<number | null>(null);
  /** Costs as last loaded or saved: typed costs that differ are not kept when leaving (UX L2-35). */
  const [savedCosts, setSavedCosts] = useState<Costs>({ planned: null, failure: null });
  const [failure, setFailure] = useState<number | null>(null);
  const [planId, setPlanId] = useState<number | null>(null);
  const [asDefault, setAsDefault] = useState(false);
  const [saving, setSaving] = useState(false);

  const plannedN = positiveAmount(planned);
  const failureN = positiveAmount(failure);

  const load = useCallback(
    async (costs: Costs | null, plan: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const a = await getReliabilityStudyLifeAnalysis({
          study_id: study.id,
          planned_cost: costs?.planned ?? null,
          failure_cost: costs?.failure ?? null,
          pm_plan_id: plan,
        });
        setAnalysis(a);
        if (costs == null && a.cost) {
          setPlanned(a.cost.planned_cost);
          setFailure(a.cost.failure_cost);
          setSavedCosts({ planned: a.cost.planned_cost, failure: a.cost.failure_cost });
        }
        setPlanId(a.selected_pm_plan_id);
      } catch (e) {
        setError(e);
      } finally {
        setLoading(false);
      }
    },
    [study.id],
  );

  useEffect(() => {
    void load(null, null);
    // Reload when the records change (step 1) or the scope changes.
  }, [load, datasetVersion]);

  // Recompute while costs are typed (no write).
  useEffect(() => {
    if (plannedN == null || failureN == null) return;
    if (
      analysis?.cost &&
      analysis.cost.planned_cost === plannedN &&
      analysis.cost.failure_cost === failureN
    )
      return;
    const h = setTimeout(() => void load({ planned: plannedN, failure: failureN }, planId), 350);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plannedN, failureN]);

  const costsUnsaved =
    editable &&
    plannedN != null &&
    failureN != null &&
    (plannedN !== savedCosts.planned || failureN !== savedCosts.failure);

  const changePlan = (id: number | null) => {
    setPlanId(id);
    void load(
      plannedN != null && failureN != null ? { planned: plannedN, failure: failureN } : null,
      id,
    );
  };

  const saveCosts = async () => {
    if (plannedN == null || failureN == null) return;
    setSaving(true);
    try {
      await saveReliabilityStudyCosts({
        study_id: study.id,
        expected_row_version: study.row_version,
        planned_cost: plannedN,
        failure_cost: failureN,
        currency_code: currencyCode,
        save_as_class_default_for: asDefault ? (analysis?.cost_class_id ?? null) : null,
      });
      setSavedCosts({ planned: plannedN, failure: failureN });
      onStudyChanged();
    } catch {
      // global IPC toast
    } finally {
      setSaving(false);
    }
  };

  return {
    analysis,
    error,
    loading,
    planned,
    setPlanned,
    failure,
    setFailure,
    plannedN,
    failureN,
    planId,
    changePlan,
    asDefault,
    setAsDefault,
    saving,
    costsUnsaved,
    saveCosts,
    retry: () => void load(null, planId),
  };
}
