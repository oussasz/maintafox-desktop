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
