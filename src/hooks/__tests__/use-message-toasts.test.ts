import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getPending = vi.fn();
const showToast = vi.fn();
vi.mock("@/services/messaging-service", () => ({
  getPendingMessageToasts: (...args: unknown[]) => getPending(...args),
  showMessageToast: (...args: unknown[]) => showToast(...args),
}));

import { useMessagingUiStore } from "@/stores/messaging-ui-store";

import { composeMessageToast, pollMessageToasts } from "../use-message-toasts";

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}:${JSON.stringify(opts)}` : key) as unknown as TFunction<"messaging">;

const item = (author: string, subject: string, important = false) => ({
  thread_id: 1,
  author_name: author,
  subject,
  is_important: important,
});

describe("composeMessageToast", () => {
  it("is empty without a message", () => {
    expect(composeMessageToast([], t)).toBeNull();
  });

  it("names the author and the subject for one message", () => {
    expect(composeMessageToast([item("Amina", "Relève")], t)).toEqual({
      title: "Amina",
      body: "Relève",
    });
    expect(composeMessageToast([item("Amina", "Relève", true)], t)?.title).toBe(
      "toast.important · Amina",
    );
  });

  it("summarises several messages in one toast", () => {
    const toast = composeMessageToast([item("Amina", "Relève"), item("Karim", "Pompe")], t);
    expect(toast?.title).toBe('toast.summaryTitle:{"count":2}');
    expect(toast?.body).toBe('toast.summaryBody:{"count":1,"first":"Amina — Relève"}');
  });
});

describe("pollMessageToasts", () => {
  beforeEach(() => {
    getPending.mockReset();
    showToast.mockReset();
    useMessagingUiStore.setState({ open: false });
  });

  it("shows one toast and returns the new watermark", async () => {
    getPending.mockResolvedValue({ watermark: 9, items: [item("Amina", "Relève")] });
    await expect(pollMessageToasts(4, t)).resolves.toBe(9);
    expect(getPending).toHaveBeenCalledWith(4);
    expect(showToast).toHaveBeenCalledWith("Amina", "Relève");
  });

  it("shows nothing when there is no new message", async () => {
    getPending.mockResolvedValue({ watermark: 9, items: [] });
    await pollMessageToasts(9, t);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("shows nothing while the drawer is open in the focused window, but moves the watermark on", async () => {
    useMessagingUiStore.setState({ open: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    getPending.mockResolvedValue({ watermark: 12, items: [item("Amina", "Relève")] });
    await expect(pollMessageToasts(9, t)).resolves.toBe(12);
    expect(showToast).not.toHaveBeenCalled();
  });
});
