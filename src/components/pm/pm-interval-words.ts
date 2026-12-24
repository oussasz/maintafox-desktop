/**
 * A plan's frequency said in words ("Toutes les semaines", "Tous les 30 jours"), so a wrong one
 * is seen in the versions list and before publishing (0.9.5 walk: "11 semaines" typed for 1).
 */
import type { TFunction } from "i18next";

const UNITS = new Set(["day", "week", "month", "year"]);

/** A calendar period: a whole number, 1 or more. */
export function isPeriod(value: number | null): value is number {
  return value != null && Number.isInteger(value) && value >= 1;
}

export function pmCalendarWords(
  t: TFunction<"pm">,
  unit: string,
  value: number | null,
): string | null {
  return isPeriod(value) && UNITS.has(unit) ? t(`cadence.${unit}`, { count: value }) : null;
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The words of a saved version's trigger, read from what is stored (never from the form's starting
 * numbers: a definition without a period says nothing). Null when it cannot be said.
 */
export function pmTriggerWords(
  t: TFunction<"pm">,
  formatNumber: (value: number) => string,
  strategy: string,
  json: string,
): string | null {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const onMeter = (spec: unknown): number | null => {
    if (!spec || typeof spec !== "object") return null;
    const block = spec as Record<string, unknown>;
    return positive(block["interval_value"]);
  };
  if (strategy === "fixed" || strategy === "floating") {
    const unit = typeof obj["interval_unit"] === "string" ? obj["interval_unit"] : "day";
    const calendar = pmCalendarWords(t, unit, positive(obj["interval_value"]));
    const meter = onMeter(obj["meter"]);
    if (!calendar || meter == null) return calendar;
    return `${calendar} ${t("cadence.orMeter", { value: formatNumber(meter) })}`;
  }
  if (strategy === "meter") {
    // A single reading to reach (older plans): generation takes it over any interval.
    const threshold = positive(obj["threshold_value"]);
    if (threshold != null) return t("cadence.threshold", { value: formatNumber(threshold) });
    const meter = onMeter(obj);
    return meter == null ? null : t("cadence.meter", { value: formatNumber(meter) });
  }
  const code = obj[strategy === "event" ? "event_code" : "condition_code"];
  if ((strategy === "event" || strategy === "condition") && typeof code === "string" && code) {
    return t(`cadence.${strategy}`, { code });
  }
  return null;
}
