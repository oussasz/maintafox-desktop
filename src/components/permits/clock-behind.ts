/**
 * This PC's clock behind the PC that recorded the earlier act (`permit::action_time`): the act made
 * here is then dated at that earlier record, not at this PC's time. The person is told so, without
 * being held, when the difference is a minute or more (CMMS Advisor decision of 2026-12-23); below, the
 * audit alone keeps it.
 */
import { i18n } from "@/i18n/config";
import { pushAppToast } from "@/store/app-toast-store";
import { formatDateTime, formatTime } from "@/utils/formatters";

const MINUTE_MS = 60_000;

/**
 * `recorded`: the time the server wrote for the act just made. `earlier`: the record it follows, the
 * lock's removal or the padlock's placement.
 */
export function noticeClockBehind(
  recorded: string | null,
  earlier: string | null,
  kind: "removal" | "placement",
): void {
  if (recorded == null || earlier == null) return;
  const at = Date.parse(recorded);
  // Another time than the record's: this PC's own, or one the person entered.
  if (Number.isNaN(at) || at !== Date.parse(earlier)) return;
  const now = Date.now();
  const minutes = Math.floor((at - now) / MINUTE_MS);
  if (minutes < 1) return;
  const language = i18n.resolvedLanguage || i18n.language;
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  const time = today ? formatTime(recorded, language) : formatDateTime(recorded, language);
  pushAppToast({
    title: String(i18n.t(`permits:clockBehind.${kind}.${today ? "title" : "titleDay"}`, { time })),
    description: String(i18n.t(`permits:clockBehind.${kind}.detail`, { minutes })),
    persistent: true,
  });
}
