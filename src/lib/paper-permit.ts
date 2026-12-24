/**
 * The paper permit of a work order where the permits module is not in the licence (owner decision
 * 2026-12-24, Rust `permit::paper`): the engine asks for a confirmation before a start, a resume or
 * a dépannage, by refusing with this code until the call says it was confirmed. The screens never
 * decide by themselves that a permit is on paper.
 */
import type { PaperPermitView, RequiredPermitView, WorkOrder } from "@shared/ipc-types";

export const PAPER_PERMIT_TO_CONFIRM = "PAPER_PERMIT_TO_CONFIRM";

export interface PaperPermitQuestion {
  /** The permit types a plant rule names, with the stored name of each; empty when none does. */
  types: { code: string; name: string }[];
}

/** The question of the engine in a refused call; null when it was refused for something else. */
export function paperPermitQuestion(err: unknown): PaperPermitQuestion | null {
  if (typeof err !== "object" || err === null || !("details" in err)) return null;
  const details = (err as { details: unknown }).details;
  if (!Array.isArray(details)) return null;
  for (const detail of details as unknown[]) {
    if (typeof detail !== "object" || detail === null || !("code" in detail)) continue;
    const { code, params } = detail as { code: unknown; params?: Record<string, unknown> | null };
    if (code !== PAPER_PERMIT_TO_CONFIRM) continue;
    const list = (key: string) => {
      const value = params?.[key];
      return typeof value === "string" && value ? value.split(", ") : [];
    };
    const codes = list("permit_types");
    const names = list("permit_type_names");
    // The names pair with the codes unless the plant typed one with a comma in it: the question is
    // then asked without the types, never with their codes.
    if (names.length !== codes.length) return { types: [] };
    return { types: codes.map((c, i) => ({ code: c, name: names[i] ?? "" })) };
  }
  return null;
}

/** The permit types a work order still asks for (a type that was lifted is left out). */
export function permitTypesAsked(wo: Pick<WorkOrder, "required_permits">): RequiredPermitView[] {
  return (wo.required_permits ?? []).filter((p) => p.state !== "cleared");
}

/** The permit of the work order is handled on paper now. */
export function permitOnPaper(wo: { paper_permit?: PaperPermitView | null }): boolean {
  return wo.paper_permit?.on_paper === true;
}
