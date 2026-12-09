import type { Tone } from "@/design-system/tone";

/** `personnel.availability_status` (PRD §6.6) → tone (voyant), on the design-system tones. */
const TONE: Record<string, Tone> = {
  available: "success",
  assigned: "info",
  in_training: "warning",
  on_leave: "neutral",
  blocked: "danger",
  inactive: "neutral",
};

export function personnelAvailabilityTone(status: string): Tone {
  return TONE[status] ?? "neutral";
}
