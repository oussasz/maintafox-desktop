import { render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompactAuthWindow, useMainWindow } from "@/hooks/use-compact-auth-window";
import { mockInvoke } from "@/test/mocks/tauri";

function Screen() {
  useCompactAuthWindow();
  return null;
}

function Shell() {
  useMainWindow();
  return null;
}

const modes = () =>
  mockInvoke.mock.calls.filter(([cmd]) => cmd === "set_window_mode").map(([, args]) => args);

beforeEach(() => {
  vi.useFakeTimers();
  mockInvoke.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useCompactAuthWindow", () => {
  it("asks for the compact window while a pre-login screen is shown, then the main window", async () => {
    const first = render(<Screen />);
    await vi.advanceTimersByTimeAsync(0);
    expect(modes()).toEqual([{ mode: "compact" }]);
    first.unmount();
    await vi.advanceTimersByTimeAsync(400);
    expect(modes()).toEqual([{ mode: "compact" }, { mode: "main" }]);
  });

  it("does not resize back and forth when one pre-login screen replaces another", async () => {
    const a = render(<Screen />);
    await vi.advanceTimersByTimeAsync(0);
    mockInvoke.mockClear();
    a.unmount();
    const b = render(<Screen />);
    await vi.advanceTimersByTimeAsync(400);
    expect(modes()).toEqual([]);
    b.unmount();
    await vi.advanceTimersByTimeAsync(400);
    expect(modes()).toEqual([{ mode: "main" }]);
  });

  it("leaves the compact window once when the signed-in app follows the sign-in screen", async () => {
    const { rerender } = render(<Screen />);
    await vi.advanceTimersByTimeAsync(0);
    mockInvoke.mockClear();
    rerender(<Shell />);
    expect(modes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(modes()).toEqual([{ mode: "main" }]);
  });

  it("asks for the main window when the page restarted into an open session", async () => {
    // Someone else signs in: the page goes while the sign-in screen is still shown, so its
    // clean-up never runs, and the new page starts with the signed-in app.
    render(<Screen />);
    await vi.advanceTimersByTimeAsync(0);
    mockInvoke.mockClear();
    vi.resetModules();
    const { useMainWindow: useMainWindowAfterRestart } =
      await import("@/hooks/use-compact-auth-window");
    renderHook(() => useMainWindowAfterRestart());
    await vi.advanceTimersByTimeAsync(0);
    expect(modes()).toEqual([{ mode: "main" }]);
  });
});
