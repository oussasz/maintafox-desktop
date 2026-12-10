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

/** "Cause non déterminée" empties and locks these at save: never proposed, never noted as AI. */
export const LOCKED_BY_CAUSE_ND: readonly CodingField[] = ["mode", "cause", "mechanism", "effect"];

/**
 * The root cause and its mechanism: proposed only from the cause the person wrote, and each one
 * confirmed by a click before the close-out can be saved (a guessed cause would read as an RCA).
 */
export const CONFIRM_FIELDS: readonly CodingField[] = ["cause", "mechanism"];

/** Of the fields a proposal could fill, those it may fill in this form. */
export function proposableFields(
  filled: readonly CodingField[],
  form: { causeNotDetermined: boolean; causeWritten: boolean },
): CodingField[] {
  return filled.filter(
    (f) =>
      !(form.causeNotDetermined && LOCKED_BY_CAUSE_ND.includes(f)) &&
      !(!form.causeWritten && CONFIRM_FIELDS.includes(f)),
  );
}

export type SaveCodingState = {
  /** Fields still showing "Suggestion IA". */
  ai: ReadonlySet<CodingField>;
  /** AI values of CONFIRM_FIELDS not yet confirmed. */
  unconfirmed: ReadonlySet<CodingField>;
  /** The value each field is saved with. */
  saved: Partial<Record<CodingField, unknown>>;
  causeNotDetermined: boolean;
};

function savedAsAi(f: CodingField, s: SaveCodingState): boolean {
  return (
    s.ai.has(f) && s.saved[f] != null && !(s.causeNotDetermined && LOCKED_BY_CAUSE_ND.includes(f))
  );
}

/** AI values the person has to confirm (or change) before saving. */
export function toConfirm(s: SaveCodingState): CodingField[] {
  return [...s.unconfirmed].filter((f) => savedAsAi(f, s));
}

/** The AI values saved as they were proposed: what the audit note lists. */
export function acceptedFields(s: SaveCodingState): CodingField[] {
  return [...s.ai].filter((f) => savedAsAi(f, s) && !s.unconfirmed.has(f));
}

/**
 * The close-out text the structurer reads: each written part on its own labelled line, so the
 * request (written before the diagnosis) is told apart from what was found.
 */
export function codingText(parts: [label: string, value: string | null | undefined][]): string {
  return parts
    .map(([label, value]) => [label, (value ?? "").trim()] as const)
    .filter(([, value]) => value.length > 0)
    .map(([label, value]) => `${label} : ${value}`)
    .join("\n");
}
