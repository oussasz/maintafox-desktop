/** A plan order with no hour yet in the phone's list of the day. Fixed clock. */
import { describe, expect, it } from "vitest";

import { groupOf, plannedSlot } from "@/mobile/lib/schedule";
import type { WorkOrder } from "@shared/ipc-types";

const now = new Date(2026, 11, 21, 9, 0).getTime();
const order = (pm_due_at: string, planned_start: string | null = null) =>
  ({ id: 1, status_code: "planning", planned_start, planned_end: null, pm_due_at }) as WorkOrder;
const t = ((key: string) => key) as never;

describe("an order waiting for its hour", () => {
  it("is today's from its plan day on, past days included, and upcoming before", () => {
    expect(groupOf(order("2026-12-21T00:00:00Z"), new Set(), now)).toBe("today");
    expect(groupOf(order("2026-12-10T00:00:00Z"), new Set(), now)).toBe("today");
    expect(groupOf(order("2026-12-28T00:00:00Z"), new Set(), now)).toBe("upcoming");
  });

  it("says its day and that the time is to be set", () => {
    expect(plannedSlot(order("2026-12-21T00:00:00Z"), "fr", t, now)).toBe(
      "wo.today · wo.timeToBeSet",
    );
  });

  it("keeps the day and drops the mark once the work has begun", () => {
    const started = { ...order("2026-12-21T00:00:00Z"), status_code: "on_hold" };
    expect(plannedSlot(started, "fr", t, now)).toBe("wo.today");
  });

  it("follows the planned start once there is one", () => {
    const planned = order("2026-12-10T00:00:00Z", new Date(2026, 11, 28, 8, 0).toISOString());
    expect(groupOf(planned, new Set(), now)).toBe("upcoming");
    expect(plannedSlot(planned, "fr", t, now)).not.toContain("wo.timeToBeSet");
  });
});
