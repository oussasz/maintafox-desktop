import type { CodingField, CodingProposal } from "@/services/ai-service";

/** The coding values of a close-out form (reference value ids). */
export type CodingValues = Record<Exclude<CodingField, "isFailure">, number | null>;

const PROPOSAL_KEY: Record<keyof CodingValues, keyof CodingProposal> = {
  symptom: "symptomId",
  mode: "failureModeId",
  cause: "failureCauseId",
  mechanism: "failureMechanismId",
  detection: "detectionMethodId",
  effect: "failureEffectId",
};

/**
 * What a proposal fills: only the fields still empty, never one the person chose. Returns the
 * values to set and the fields they fill (each shown as "Suggestion IA" until the person changes it).
 */
export function suggestionsFor(
  current: CodingValues,
  proposal: CodingProposal,
): { values: Partial<CodingValues>; filled: CodingField[] } {
  const values: Partial<CodingValues> = {};
  const filled: CodingField[] = [];
  for (const field of Object.keys(PROPOSAL_KEY) as (keyof CodingValues)[]) {
    const proposed = proposal[PROPOSAL_KEY[field]];
    if (current[field] == null && typeof proposed === "number") {
      values[field] = proposed;
      filled.push(field);
    }
  }
  return { values, filled };
}

/** The close-out text the structurer reads: each written part on its own line. */
export function codingText(parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => (p ?? "").trim())
    .filter((p) => p.length > 0)
    .join("\n");
}
