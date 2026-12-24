// A notification of the phone itself, raised by the app while Android keeps it running. Nothing
// arrives when the app is closed: there is no background service and no outside push service.
// These are the commands of `tauri-plugin-notification` (allowed in `capabilities/mobile.json`).

import { invoke } from "@tauri-apps/api/core";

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
 * Announces something that arrived while the app is not on screen; on screen the person sees the
 * list. A phone that refuses keeps the marks in the app, so a failure is only logged.
 */
export async function notifyIfHidden(title: string, body: string): Promise<void> {
  if (document.visibilityState !== "hidden") return;
  try {
    if ((await notificationPermission()) !== "granted") return;
    // `largeBody` keeps the text when the person expands the notification: without it the plugin
    // shows an empty list there, with the title alone.
    await invoke("plugin:notification|notify", { options: { title, body, largeBody: body } });
  } catch (err) {
    console.warn("phone notification failed", err);
  }
}
