/**
 * What is left before a plan works by itself (0.9.5, B5), read from its state and its versions:
 * approved, then with a published version. Publishing a version of an approved plan activates it,
 * so "activate" is told only when a version is already published.
 */
export type PmRemainingStep = "propose" | "approve" | "publish" | "activate";

export function pmRemainingSteps(
  lifecycleStatus: string,
  versions: readonly { status: string }[],
): PmRemainingStep[] {
  if (!["draft", "proposed", "approved"].includes(lifecycleStatus)) return [];
  const steps: PmRemainingStep[] = [];
  if (lifecycleStatus === "draft") steps.push("propose");
  if (lifecycleStatus !== "approved") steps.push("approve");
  steps.push(versions.some((v) => v.status === "published") ? "activate" : "publish");
  return steps;
}
