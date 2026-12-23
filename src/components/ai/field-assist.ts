import type { AiStatus } from "@/services/ai-service";

/** The shortest text the assist works on (same rule as Rust: an empty field gets no proposal). */
export const MIN_ASSIST_CHARS = 3;

/**
 * The "IA" mark of a long text field:
 * - `ready`: the model is installed and switched on, and the person has `ia.use`;
 * - `install`: greyed, leads a person with `ia.manage` to Settings;
 * - `unavailable`: greyed for the others;
 * - `hidden`: no status yet, a PC that cannot run it, or no right to use it.
 */
export type FieldAssistState = "hidden" | "ready" | "install" | "unavailable";

export function fieldAssistState(
  status: AiStatus | null,
  canUse: boolean,
  canManage: boolean,
): FieldAssistState {
  if (!status) return "hidden";
  if (status.ready && canUse) return "ready";
  if (!status.supported || !status.engineBundled) return "hidden";
  if (canManage) return "install";
  return canUse ? "unavailable" : "hidden";
}

/**
 * The failure-coding proposal is switched off on both models. Tried on eight work order texts,
 * neither reached the bar set for it (Standard: 27 of the 42 values shown were right, 30 needed;
 * 14 wrong or made up, 8 allowed), and a wrong failure code distorts the reliability figures.
 * Switch it on again only after a new measurement.
 */
export function canProposeCoding(): boolean {
  return false;
}

export function hasAssistableText(text: string): boolean {
  return text.trim().length >= MIN_ASSIST_CHARS;
}

/**
 * Puts the accepted proposal in the field the way typing would, so a controlled field and a
 * react-hook-form field both see the change (the person then saves as usual).
 */
export function replaceFieldText(field: HTMLTextAreaElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (setter) setter.call(field, text);
  else field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
