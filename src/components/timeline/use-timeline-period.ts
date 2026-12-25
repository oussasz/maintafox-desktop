import { useCallback, useState } from "react";

import { isIsoDate } from "@/lib/date-input";

/** Why two date fields make no period: one is empty or unfinished, or the end is first. */
export type PeriodFault = "incomplete" | "reversed";

export function periodFault(from: string, to: string): PeriodFault | null {
  if (!isIsoDate(from) || !isIsoDate(to)) return "incomplete";
  return to < from ? "reversed" : null;
}

/**
 * The two date fields above a timeline, and the period the timeline shows. A date being typed is
 * empty until its last digit: the screen keeps the last period the fields made, so a half-typed
 * or reversed range never reaches the board, its queries or the timeline.
 */
export function useTimelinePeriod(initial: () => { from: string; to: string }) {
  const [fields, setFields] = useState(initial);
  const [shown, setShown] = useState(fields);
  const fault = periodFault(fields.from, fields.to);
  if (!fault && (shown.from !== fields.from || shown.to !== fields.to)) setShown(fields);

  const setFrom = useCallback((from: string) => {
    setFields((prev) => (prev.from === from ? prev : { ...prev, from }));
  }, []);
  const setTo = useCallback((to: string) => {
    setFields((prev) => (prev.to === to ? prev : { ...prev, to }));
  }, []);

  return { fields, setFrom, setTo, from: shown.from, to: shown.to, fault };
}
