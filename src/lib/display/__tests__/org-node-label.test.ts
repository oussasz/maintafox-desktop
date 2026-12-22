import { describe, expect, it } from "vitest";

import { formatOrgNodeLabel, visibleOrgCode } from "@/lib/display";

describe("org unit labels", () => {
  it("never shows the top unit's generated code, and keeps the codes people chose", () => {
    expect(visibleOrgCode("TENANT-ROOT-TENANT-FBF2")).toBe("");
    expect(formatOrgNodeLabel("TENANT-ROOT-TENANT-FBF2", "Essai terrain")).toBe("Essai terrain");
    expect(formatOrgNodeLabel("ATL-B", "Atelier B")).toBe("ATL-B — Atelier B");
  });
});
