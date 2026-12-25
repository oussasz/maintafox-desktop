import { describe, expect, it } from "vitest";

import { failureModeFitsClass } from "./failure-families";

describe("failureModeFitsClass", () => {
  it("offers a conveyor its own and the general modes, not a pump's", () => {
    expect(failureModeFitsClass("CONVOYEUR_BANDE_DERIVE", "CONVEYOR")).toBe(true);
    expect(failureModeFitsClass("FUITE", "CONVEYOR")).toBe(true);
    expect(failureModeFitsClass("POMPE_CAVITATION", "CONVEYOR")).toBe(false);
    expect(failureModeFitsClass("MOTEUR_ROULEMENT", "CONVEYOR")).toBe(false);
  });

  it("keeps the whole list for a class with no family of its own", () => {
    for (const classCode of ["VESSEL", "PRESS", null, undefined]) {
      expect(failureModeFitsClass("POMPE_CAVITATION", classCode)).toBe(true);
    }
  });
});
