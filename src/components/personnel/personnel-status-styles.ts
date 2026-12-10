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

/** `personnel.employment_status` (reference list) → tone for the header voyant. Unknown or legacy codes stay neutral. */
const EMPLOYMENT_TONE: Record<string, Tone> = {
  active: "success",
  suspended: "warning",
  inactive: "neutral",
  terminated: "neutral",
};

export function personnelEmploymentTone(status: string | null | undefined): Tone {
  return (status ? EMPLOYMENT_TONE[status] : undefined) ?? "neutral";
}
