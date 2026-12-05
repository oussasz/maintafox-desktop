/**
 * RCM decision diagram: which yes/no questions apply for the current answers (EN 60300-3-11 /
 * MSG-3 style logic). The study wizard's RCM step asks them in this order.
 */
import type { RcmAnswers } from "@shared/ipc-types";

type BoolKey = Exclude<keyof RcmAnswers, "weibull_beta">;

/** Questions shown for the current answers, in the order of the decision diagram. */
export function visibleQuestions(a: RcmAnswers): BoolKey[] {
  const q: BoolKey[] = ["failure_evident"];
  if (a.failure_evident) {
    q.push("safety_or_environmental");
    if (!a.safety_or_environmental) q.push("operational_impact");
  } else {
    q.push("multiple_failure_affects_safety");
  }
  q.push("on_condition_feasible", "scheduled_restoration_feasible", "scheduled_discard_feasible");
  if (!a.failure_evident) q.push("failure_finding_feasible");
  if (a.failure_evident && a.safety_or_environmental) q.push("combination_feasible");
  return q;
}

/** Questions on a task, whose "worth doing" follows {@link worthDoingCriterion}. */
export const TASK_QUESTIONS: ReadonlySet<BoolKey> = new Set<BoolKey>([
  "on_condition_feasible",
  "scheduled_restoration_feasible",
  "scheduled_discard_feasible",
  "failure_finding_feasible",
]);

/**
 * SAE JA1011 §5.7: a safety or environmental consequence, or a hidden failure whose multiple
 * failure has one, is judged on tolerable risk; every other consequence on cost. Same rule as
 * the backend (`reliability::rcm_loop::worth_doing_criterion`), so the questions are worded by it
 * while they are answered.
 */
export function worthDoingCriterion(a: RcmAnswers): "tolerable_risk" | "cost_effective" {
  const safety = a.failure_evident ? a.safety_or_environmental : a.multiple_failure_affects_safety;
  return safety ? "tolerable_risk" : "cost_effective";
}
