// The notification of a new work order. The engine raises it after a synchronisation (Rust
// `notifications::phone_orders`), since the page's timers stop in the background. The page only asks
// the permission and hands over the words. Nothing arrives when the app is closed: there is no
// background service and no outside push service.

import { invoke } from "@tauri-apps/api/core";

import type { MobileLanguage } from "../i18n";

import { formatList } from "./format";

export type NotificationPermission = "granted" | "denied" | "ask";

export async function notificationPermission(): Promise<NotificationPermission> {
  const granted = await invoke<boolean | null>("plugin:notification|is_permission_granted");
  if (granted === null) return "ask";
  return granted ? "granted" : "denied";
}

/** Shows Android's own question. */
export async function askNotificationPermission(): Promise<void> {
  await invoke("plugin:notification|request_permission");
}

/**
 * The words of the notification in the phone's language, for the engine: the two titles, and what
 * stands between order codes (`pair` for two, else `middle` … `end`).
 */
export async function sendOrderNoticeTexts(
  titleOne: string,
  titleMany: string,
  language: MobileLanguage,
): Promise<void> {
  const between = (count: number) =>
    formatList(Array<string>(count).fill("\u{0}"), language).split("\u{0}");
  const [, pair = ", "] = between(2);
  const [, middle = ", ", end = ", "] = between(3);
  try {
    await invoke("set_phone_order_notice_texts", {
      texts: { titleOne, titleMany, pair, middle, end },
    });
  } catch (err) {
    console.warn("phone notification words not handed over", err);
  }
}
