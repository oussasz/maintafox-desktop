import { toLocalIsoDate } from "@/components/personnel/availability-model";
import type { PersonnelRateCard } from "@shared/ipc-types";

/**
 * The rate card in force today, on this PC's calendar: the latest one effective on or before it (the
 * last added when two start the same day), as the engine prices labour. In UTC, a card added between midnight and 01:00 would not show yet.
 */
export function pickActiveRateCard(
  cards: PersonnelRateCard[],
  now: Date = new Date(),
): PersonnelRateCard | null {
  const today = toLocalIsoDate(now);
  const eligible = cards
    .filter((c) => String(c.effective_from).slice(0, 10) <= today)
    .sort(
      (a, b) => String(b.effective_from).localeCompare(String(a.effective_from)) || b.id - a.id,
    );
  return eligible[0] ?? null;
}
