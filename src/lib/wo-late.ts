/**
 * A late order is judged on its due day (`due_day`: the last day on time of the plan date it was
 * made from, else its planned end, else its planned start). Where the screen shows another day
 * beside "late", the due day is said too, so the two are not read as a mistake.
 */
import { storedInstant } from "@/utils/date-params";

/** The PC's day (`YYYY-MM-DD`) of a stored time; null without one. */
export function woLocalDay(value: string | null | undefined): string | null {
  const at = value ? storedInstant(value) : null;
  if (!at) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** The due day to write beside "late", when the day shown is not that one. */
export function woDueDayToSay(
  wo: { overdue?: boolean | undefined; due_day?: string | null | undefined },
  shownDay: string | null,
): string | null {
  return wo.overdue && wo.due_day && wo.due_day !== shownDay ? wo.due_day : null;
}
