import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MissingKeyOverlay,
  OVERLAY_ATTR,
  scanForMissingKeys,
  mountMissingKeyWatcher,
  reportedMissingKeys,
  resetMissingKeys,
  startMissingKeyWatcher,
} from "../missing-key-watcher";

const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

beforeEach(() => {
  vi.useFakeTimers();
  resetMissingKeys();
  warn.mockClear();
});
const stops: (() => void)[] = [];
const watch = () => {
  const stop = startMissingKeyWatcher();
  stops.push(stop);
  return stop;
};
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  document.body.innerHTML = "";
});

describe("missing translation watcher (dev)", () => {
  it("warns once per rendered [ns.key], including keys that appear later", async () => {
    document.body.innerHTML = "<p>Titre [permits.status.foo]</p>";
    const stop = watch();
    expect(reportedMissingKeys()).toEqual(["[permits.status.foo]"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("[permits.status.foo]");

    const late = document.createElement("span");
    late.textContent = "[wo:detail.title] and again [permits.status.foo]";
    document.body.appendChild(late);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(reportedMissingKeys()).toEqual(["[permits.status.foo]", "[wo:detail.title]"]);
    expect(warn).toHaveBeenCalledTimes(2);
    stop();
  });

  it("ignores ordinary bracketed text", () => {
    document.body.innerHTML = "<p>[1] [note] [a b.c] OT [2026]</p>";
    const stop = watch();
    expect(reportedMissingKeys()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    stop();
  });

  it("shows a counter listing the keys, and does not report its own list", async () => {
    document.body.innerHTML = "<p>[org.title]</p>";
    render(<MissingKeyOverlay />);
    expect(screen.queryByTestId("missing-key-overlay")).toBeNull();
    let stop: () => void = () => undefined;
    act(() => {
      stop = watch();
    });
    expect(screen.getByTestId("missing-key-overlay")).toHaveTextContent("1 missing translation");
    expect(screen.getByText("[org.title]", { selector: "li" })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(reportedMissingKeys()).toEqual(["[org.title]"]);
    stop();
  });

  it("never reads the overlay's own DOM, even when it is the only place a key shows", () => {
    document.body.innerHTML = `<div ${OVERLAY_ATTR}=""><ul><li>[org.title]</li></ul></div>`;
    scanForMissingKeys();
    expect(reportedMissingKeys()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("rescans only edited text, and sees a key typed into an existing node", async () => {
    document.body.innerHTML = "<p id='a'>ok</p>";
    watch();
    const text = document.getElementById("a")?.firstChild;
    if (!text) throw new Error("fixture missing");
    text.nodeValue = "now [wo.detail.title]";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(reportedMissingKeys()).toEqual(["[wo.detail.title]"]);
  });

  it("does nothing outside a dev build", () => {
    vi.stubEnv("DEV", false);
    document.body.innerHTML = "<p>[org.title]</p>";
    expect(mountMissingKeyWatcher()).toBeUndefined();
    expect(document.querySelector("[data-missing-key-overlay]")).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("is mounted only behind import.meta.env.DEV in main.tsx", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/main.tsx", "utf8");
    expect(src).toMatch(/if \(import\.meta\.env\.DEV\) \{[^}]*missing-key-watcher/s);
  });
});
