/**
 * What is left before a plan works by itself (0.9.5, B5), read from its state and its versions:
 * approved, with a published version, then activated.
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
  if (!versions.some((v) => v.status === "published")) steps.push("publish");
  steps.push("activate");
  return steps;
}
