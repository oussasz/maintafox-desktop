/**
 * Shows OS toasts for notifications that arrive while the user is signed in (backend:
 * `notifications::os_toast`). The first call of a session takes a watermark so the inbox that
 * existed at sign-in is not replayed; each later poll toasts what arrived since, once.
 *
 * Nothing is asked for or shown while the session is locked. The watermark outlives the lock (the
 * shell, and this hook with it, is unmounted under the lock screen), so the first poll after the
 * same person unlocks, or signs in again, shows what arrived meanwhile as one toast.
 */

import type { TFunction } from "i18next";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import {
  type OsToastCandidate,
  listPendingOsToasts,
  showOsToast,
} from "@/services/notification-service";

export const OS_TOAST_POLL_MS = 30_000;

/** One toast: the notification itself, or a summary when several arrived together. */
export function composeOsToast(
  items: OsToastCandidate[],
  t: TFunction<"notifications">,
): { title: string; body: string } | null {
  const [first, ...rest] = items;
  if (!first) return null;
  if (rest.length === 0) {
    return { title: first.title, body: first.body ?? "" };
  }
  return {
    title: t("osToast.summaryTitle", { count: items.length }),
    body: t("osToast.summaryBody", { count: items.length, first: first.title, rest: rest.length }),
  };
}

/** One poll; returns the watermark to keep. The backend records each toast's outcome. */
export async function pollOsToasts(
  watermark: number | null,
  t: TFunction<"notifications">,
): Promise<number> {
  const batch = await listPendingOsToasts(watermark);
  const toast = composeOsToast(batch.items, t);
  if (toast) {
    await showOsToast({
      notification_ids: batch.items.map((i) => i.notification_id),
      title: toast.title,
      body: toast.body,
    });
  }
  return batch.watermark;
}

/** Whose toasts this page follows, and from which notification on. Another person restarts the page. */
let followed: { person: number; watermark: number } | null = null;

/** `person`: the signed-in user's id, or null while nobody is signed in or the session is locked. */
export function useOsToasts(person: number | null): void {
  const { t } = useTranslation("notifications");

  useEffect(() => {
    if (person === null) return;
    const tick = async () => {
      try {
        const since = followed?.person === person ? followed.watermark : null;
        followed = { person, watermark: await pollOsToasts(since, t) };
      } catch (err) {
        // The in-app inbox still lists the notification; the toast is tried again next poll.
        console.warn("os toast poll failed", err);
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), OS_TOAST_POLL_MS);
    return () => window.clearInterval(id);
  }, [person, t]);
}
