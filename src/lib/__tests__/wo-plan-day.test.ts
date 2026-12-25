import { describe, expect, it } from "vitest";

import { woDayToTime, woTimeToBeSet } from "@/lib/wo-plan-day";

const due = "2026-12-27T00:00:00Z";

describe("woDayToTime", () => {
  it("gives the plan's day of an open order with no planned start", () => {
    expect(woDayToTime({ pm_due_at: due, status_code: "draft" })).toBe("2026-12-27");
    expect(woDayToTime({ pm_due_at: due, status_code: "planning" })).toBe("2026-12-27");
  });

  it("says the time is to be set only while the work has not begun", () => {
    for (const status_code of ["draft", "planning", "ready"]) {
      expect(woTimeToBeSet({ pm_due_at: due, status_code })).toBe(true);
    }
    for (const status_code of ["in_progress", "on_hold"]) {
      expect(woDayToTime({ pm_due_at: due, status_code })).toBe("2026-12-27");
      expect(woTimeToBeSet({ pm_due_at: due, status_code })).toBe(false);
    }
  });

  it("gives nothing once a start is planned, the order is done, or no plan dates it", () => {
    const planned = { planned_start: "2027-01-05T08:00:00Z", pm_due_at: due };
    expect(woDayToTime({ ...planned, status_code: "ready" })).toBeNull();
    for (const status_code of ["completed", "closed", "cancelled"]) {
      expect(woDayToTime({ pm_due_at: due, status_code })).toBeNull();
    }
    expect(woDayToTime({ pm_due_at: null, status_code: "planning" })).toBeNull();
  });
});
