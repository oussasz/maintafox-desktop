import { afterEach, describe, expect, it } from "vitest";

import {
  acquireBlockingGate,
  isBlockingGateActive,
  setBlockingGateActive,
} from "@/lib/blocking-gate";

describe("blocking gate", () => {
  afterEach(() => setBlockingGateActive(false));

  it("stays active until the last screen closes, whatever the order", () => {
    expect(isBlockingGateActive()).toBe(false);
    const forcedRemoval = acquireBlockingGate();
    const updateLock = acquireBlockingGate();
    const sessionLost = acquireBlockingGate();

    forcedRemoval(); // the first opened closes first
    expect(isBlockingGateActive()).toBe(true);
    sessionLost();
    expect(isBlockingGateActive()).toBe(true);
    updateLock();
    expect(isBlockingGateActive()).toBe(false);
  });

  it("releases once even when the release is called twice", () => {
    const one = acquireBlockingGate();
    const two = acquireBlockingGate();
    one();
    one();
    expect(isBlockingGateActive()).toBe(true);
    two();
    expect(isBlockingGateActive()).toBe(false);
  });

  it("keeps the direct switch independent of the holders", () => {
    const release = acquireBlockingGate();
    setBlockingGateActive(false);
    expect(isBlockingGateActive()).toBe(true);
    release();
    setBlockingGateActive(true);
    expect(isBlockingGateActive()).toBe(true);
  });
});
