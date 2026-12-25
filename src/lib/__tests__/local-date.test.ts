// The day a form proposes or shows is this PC's day, not the day in UTC.

import { describe, expect, it } from "vitest";

import { isoDay } from "@/components/reliability/study/rams-ui";
import { localDateIso } from "@/lib/date-input";

describe("this PC's day", () => {
  it("is kept just after midnight and just before it", () => {
    expect(localDateIso(new Date(2026, 11, 25, 0, 30))).toBe("2026-12-25");
    expect(localDateIso(new Date(2026, 11, 25, 23, 30))).toBe("2026-12-25");
    expect(localDateIso(new Date(2027, 0, 1, 0, 1))).toBe("2027-01-01");
  });

  it("is what a study date field shows for a moment, while a typed day reads as written", () => {
    expect(isoDay(new Date(2026, 11, 25, 0, 30).toISOString())).toBe("2026-12-25");
    expect(isoDay("2026-12-25T23:59:59Z")).toBe("2026-12-25");
    expect(isoDay("2026-12-25T00:00:00Z")).toBe("2026-12-25");
  });
});
