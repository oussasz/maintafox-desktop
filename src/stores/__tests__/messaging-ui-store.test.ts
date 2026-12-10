import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/messaging-service", () => ({ getUnreadMessageCount: vi.fn() }));

import { useMessagingUiStore } from "../messaging-ui-store";

describe("messaging drawer reopening", () => {
  beforeEach(() => {
    useMessagingUiStore.setState({
      open: true,
      fullScreen: false,
      view: "compose",
      selectedThreadId: null,
    });
  });

  it("returns to the list, not to an unsent composer, after close", () => {
    useMessagingUiStore.getState().closeDrawer();
    expect(useMessagingUiStore.getState().view).toBe("list");
  });

  it("returns to the open conversation when there is one", () => {
    useMessagingUiStore.setState({ selectedThreadId: 5 });
    useMessagingUiStore.getState().toggleDrawer();
    expect(useMessagingUiStore.getState().open).toBe(false);
    expect(useMessagingUiStore.getState().view).toBe("thread");
  });
});

describe("messaging store reset and draft", () => {
  it("reset drops the previous user's state", () => {
    useMessagingUiStore.setState({
      open: true,
      fullScreen: true,
      view: "thread",
      selectedThreadId: 9,
      folder: "archived",
      unreadCount: 4,
    });
    useMessagingUiStore.getState().patchDraft({ subject: "Objet" });
    useMessagingUiStore.getState().reset();
    const s = useMessagingUiStore.getState();
    expect([s.open, s.fullScreen, s.view, s.selectedThreadId, s.folder, s.unreadCount]).toEqual([
      false,
      false,
      "list",
      null,
      "inbox",
      0,
    ]);
    expect(s.draft.subject).toBe("");
  });

  it("keeps the draft when the drawer closes and the full-screen is toggled", () => {
    useMessagingUiStore.setState({ open: true, view: "compose" });
    useMessagingUiStore.getState().patchDraft({ subject: "Arrêt four", body: "Bonjour" });
    useMessagingUiStore.getState().setFullScreen(true);
    useMessagingUiStore.getState().closeDrawer();
    expect(useMessagingUiStore.getState().draft.subject).toBe("Arrêt four");
    useMessagingUiStore.getState().clearDraft();
    expect(useMessagingUiStore.getState().draft.body).toBe("");
  });
});
