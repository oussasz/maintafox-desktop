import { afterEach, describe, expect, it, vi } from "vitest";

import enPlanning from "@/i18n/locale-data/en/planning.json";
import frPlanning from "@/i18n/locale-data/fr/planning.json";
import { localizeDateTimeParams } from "@/utils/date-params";

describe("planning refusals in the reader's words", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("writes a day and a stored time as dates, and leaves a weekday number alone", () => {
    vi.stubEnv("TZ", "Africa/Algiers");
    expect(localizeDateTimeParams({ week_start: "2027-01-03" }, "fr")).toEqual({
      week_start: "03/01/2027",
    });
    expect(localizeDateTimeParams({ day: "2027-01-05" }, "fr")).toEqual({ day: "05/01/2027" });
    expect(localizeDateTimeParams({ day: "3" }, "fr")).toEqual({ day: "3" });
    const window = localizeDateTimeParams({ start: "2027-01-04T23:30:00Z" }, "fr");
    expect(window["start"]).toContain("05/01/2027");
    expect(window["start"]).toContain("00:30");
    expect(localizeDateTimeParams({ start: "08:00" }, "fr")).toEqual({ start: "08:00" });
  });

  it("names the planning right, never its code", () => {
    for (const locale of [frPlanning, enPlanning]) {
      expect(locale.breakIns.noApprovers).not.toContain("plan.confirm");
      expect(locale.breakIns.urgentHint).not.toContain("plan.confirm");
    }
  });
});
