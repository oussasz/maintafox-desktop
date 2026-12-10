/** The header voyant of a person: known employment statuses get a tone, anything else stays neutral. */
import { describe, expect, it } from "vitest";

import { personnelEmploymentTone } from "@/components/personnel/personnel-status-styles";

describe("personnelEmploymentTone", () => {
  it("maps the reference-list codes", () => {
    expect(personnelEmploymentTone("active")).toBe("success");
    expect(personnelEmploymentTone("suspended")).toBe("warning");
    expect(personnelEmploymentTone("inactive")).toBe("neutral");
    expect(personnelEmploymentTone("terminated")).toBe("neutral");
  });

  it("keeps legacy, free-text and missing values neutral", () => {
    expect(personnelEmploymentTone("Actif")).toBe("neutral");
    expect(personnelEmploymentTone(null)).toBe("neutral");
    expect(personnelEmploymentTone(undefined)).toBe("neutral");
  });
});
