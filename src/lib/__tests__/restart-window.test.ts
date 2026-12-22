import { afterEach, describe, expect, it, vi } from "vitest";

import { restartWindow, setHomeAddress } from "@/lib/restart-window";

/** jsdom cannot reload: records the address the page would load again. */
function recordReloads(): string[] {
  const at: string[] = [];
  vi.stubGlobal("location", {
    reload: () => at.push(document.location.pathname + document.location.search),
  });
  return at;
}

describe("restartWindow", () => {
  afterEach(() => vi.unstubAllGlobals());

  // The order matters: the home address is set once for the whole page.
  it("loads the same page again in an app without routes (the phone)", () => {
    window.history.replaceState(null, "", "/mobile.html");
    const reloads = recordReloads();
    restartWindow();
    expect(reloads).toEqual(["/mobile.html"]);
  });

  it("lands on the home page, not on the record that was open", () => {
    window.history.replaceState({ usr: { fromList: true } }, "", "/work-orders?openWo=44");
    const reloads = recordReloads();
    setHomeAddress("/");
    restartWindow();
    expect(reloads).toEqual(["/"]);
    expect(window.history.state).toBeNull();
  });
});
