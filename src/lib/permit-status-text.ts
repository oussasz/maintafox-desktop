import { i18n } from "@/i18n/config";

/**
 * A work permit's status in the user's language, with the labels of the permit screens
 * (`permits:status.*`, loaded at start-up). For the sentences that carry a permit's status as the
 * engine stores it ("draft").
 */
export function permitStatusText(status: string): string {
  const key = `permits:status.${status}`;
  if (i18n.exists(key)) return String(i18n.t(key));
  return i18n.exists("permits:status.unknown") ? String(i18n.t("permits:status.unknown")) : status;
}
