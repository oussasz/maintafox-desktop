import type { MobileLanguage, MobileT } from "../i18n";

/**
 * The locale used for dates and numbers. Arabic uses the Maghreb variant (Latin digits, as on
 * plant documents and equipment plates).
 */
export function intlLocale(language: MobileLanguage): string {
  return language === "ar" ? "ar-DZ" : language;
}

/** A stored instant (ISO 8601) as a short local date and time, or null when absent or unreadable. */
export function formatDateTime(
  value: string | null | undefined,
  language: MobileLanguage,
): string | null {
  if (!value) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat(intlLocale(language), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(at);
}

/**
 * A stored calendar day (`YYYY-MM-DD`, or a timestamp whose day counts, as the engine reads it) as
 * a date without hour, never moved by the time zone; null when absent or unreadable.
 */
export function formatDay(
  value: string | null | undefined,
  language: MobileLanguage,
): string | null {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(value ?? "")?.[0];
  if (!day) return null;
  const at = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat(intlLocale(language), {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(at);
}

/** Hours as "1,5 h" in the app language. */
export function formatHours(hours: number, language: MobileLanguage): string {
  return new Intl.NumberFormat(intlLocale(language), { maximumFractionDigits: 1 }).format(hours);
}

/** A stock quantity (up to three decimals) in the app language. */
export function formatQuantity(value: number, language: MobileLanguage): string {
  return new Intl.NumberFormat(intlLocale(language), { maximumFractionDigits: 3 }).format(value);
}

/** An Arabic keyboard's digits and decimal mark as the ones numbers are read from. */
export function westernDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf))
    .replace(/\u066b/g, ".");
}

/** A typed number (comma or dot); NaN when it is not one. */
export function typedNumber(text: string): number {
  return Number(westernDigits(text).trim().replace(",", "."));
}

/** A typed quantity above zero, else null. */
export function parseQuantity(text: string): number | null {
  const value = typedNumber(text);
  return Number.isFinite(value) && value > 0 ? value : null;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A worked duration in hours and minutes: "1 h 30 min". */
export function formatDuration(millis: number, language: MobileLanguage, t: MobileT): string {
  const total = Math.max(0, Math.round(millis / 60_000));
  const n = new Intl.NumberFormat(intlLocale(language));
  const hours = Math.floor(total / 60);
  const minutes = n.format(total % 60);
  return hours > 0
    ? t("time.hoursMinutes", { h: n.format(hours), m: minutes })
    : t("time.minutes", { m: minutes });
}

/**
 * How long ago a stored instant (ISO 8601) was, as a phrase: "à l'instant" under a minute,
 * "il y a 5 min" under an hour, "il y a 3 h" under a day, then "le <date and time>". An instant
 * slightly in the future (clock skew) reads as "à l'instant". Null when absent or unreadable.
 */
export function formatRelativeTime(
  value: string | null | undefined,
  now: number,
  language: MobileLanguage,
  t: MobileT,
): string | null {
  if (!value) return null;
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return null;
  const elapsed = now - at;
  if (elapsed < MINUTE_MS) return t("time.justNow");
  if (elapsed < HOUR_MS) return t("time.minutesAgo", { n: Math.floor(elapsed / MINUTE_MS) });
  if (elapsed < DAY_MS) return t("time.hoursAgo", { n: Math.floor(elapsed / HOUR_MS) });
  const date = formatDateTime(value, language);
  return date ? t("time.on", { date }) : null;
}

/** Names as one phrase in the app language ("A, B et C"; Arabic "A وB"). */
export function formatList(items: string[], language: MobileLanguage): string {
  return new Intl.ListFormat(intlLocale(language), { style: "long", type: "conjunction" }).format(
    items,
  );
}
