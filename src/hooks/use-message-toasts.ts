/**
 * Desktop toasts for new messages (backend: `messaging::toast`). The first call of a session takes
 * a watermark so the history that existed at sign-in is not replayed; each later poll toasts what
 * reached this PC since, once. Nothing is shown while the window has focus and the Messages drawer
 * is open (the person is looking at it). A toast names the author and the subject, never the text.
 */

import type { TFunction } from "i18next";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  type MessageToastBatch,
  getPendingMessageToasts,
  showMessageToast,
} from "@/services/messaging-service";
import { useMessagingUiStore } from "@/stores/messaging-ui-store";

export const MESSAGE_TOAST_POLL_MS = 30_000;

/** One toast: the message itself, or a summary when several arrived together. */
export function composeMessageToast(
  items: MessageToastBatch["items"],
  t: TFunction<"messaging">,
): { title: string; body: string } | null {
  const [first, ...rest] = items;
  if (!first) return null;
  const important = first.is_important ? `${t("toast.important")} · ` : "";
  if (rest.length === 0) {
    return { title: `${important}${first.author_name}`, body: first.subject };
  }
  return {
    title: t("toast.summaryTitle", { count: items.length }),
    body: t("toast.summaryBody", {
      count: rest.length,
      first: `${first.author_name} — ${first.subject}`,
    }),
  };
}

/** One poll; returns the watermark to keep. */
export async function pollMessageToasts(
  watermark: number | null,
  t: TFunction<"messaging">,
): Promise<number> {
  const batch = await getPendingMessageToasts(watermark);
  const toast = composeMessageToast(batch.items, t);
  const looking = useMessagingUiStore.getState().open && document.hasFocus();
  if (toast && !looking) {
    await showMessageToast(toast.title, toast.body);
  }
  return batch.watermark;
}

export function useMessageToasts(active: boolean): void {
  const { t } = useTranslation("messaging");
  const watermark = useRef<number | null>(null);

  useEffect(() => {
    if (!active) {
      watermark.current = null;
      return;
    }
    const tick = async () => {
      try {
        const next = await pollMessageToasts(watermark.current, t);
        // Always kept: a toast already shown must not be shown again by the next effect run.
        watermark.current = next;
      } catch (err) {
        // The badge still counts the message; the toast is tried again at the next poll.
        console.warn("message toast poll failed", err);
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), MESSAGE_TOAST_POLL_MS);
    return () => window.clearInterval(id);
  }, [active, t]);
}
