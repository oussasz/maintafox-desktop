import { describe, expect, it } from "vitest";

import { PM_EXECUTION_RESULTS } from "@/components/pm/pm-labels";
import {
  PM_TRIGGER_FORM_START,
  allowedExecutionResults,
  buildTriggerJson,
  calendarOccurrenceTone,
  filterDueOccurrences,
  filterCalendarOccurrences,
  canCreateWorkOrder,
  canLogExecution,
  matchesDueWindow,
  parseRequiredParts,
  partsWithoutNecessity,
  parseTriggerJson,
  pmLastOnTimeDay,
  requiredPartsJson,
  withIntervalUnit,
  isOccurrenceOverdue,
} from "@/components/pm/pm-model";
import { pmRemainingSteps } from "@/components/pm/pm-remaining-steps";
import type { PmOccurrenceRow } from "@/services/pm-service";

const NOW = new Date("2026-10-14T12:00:00Z");

function due(dueAt: string): PmOccurrenceRow {
  return { due_at: dueAt, status: "scheduled" } as PmOccurrenceRow;
}

describe("pm-model", () => {
  it("starts a unit from its usual number and keeps one the person typed (B1)", () => {
    const start = PM_TRIGGER_FORM_START;
    const week = withIntervalUnit(start, "week", false);
    expect(week).toMatchObject({ intervalUnit: "week", intervalValue: 1 });
    expect(withIntervalUnit(week, "day", false).intervalValue).toBe(start.intervalValue);
    const typed = { ...start, intervalValue: 6 };
    expect(withIntervalUnit(typed, "week", true)).toMatchObject({
      intervalUnit: "week",
      intervalValue: 6,
    });
  });

  it("offers the work order on a due date that has none and can become ready (B5)", () => {
    expect(canCreateWorkOrder({ status: "generated", linked_work_order_id: null })).toBe(true);
    expect(canCreateWorkOrder({ status: "deferred", linked_work_order_id: null })).toBe(false);
    expect(canCreateWorkOrder({ status: "generated", linked_work_order_id: 4 })).toBe(false);
    expect(canCreateWorkOrder({ status: "completed", linked_work_order_id: null })).toBe(false);
  });

  it("lists what is left before a plan works by itself (B5)", () => {
    const draft = [{ status: "draft" }];
    const published = [{ status: "superseded" }, { status: "published" }];
    expect(pmRemainingSteps("draft", [])).toEqual(["propose", "approve", "publish"]);
    expect(pmRemainingSteps("proposed", draft)).toEqual(["approve", "publish"]);
    expect(pmRemainingSteps("approved", published)).toEqual(["activate"]);
    // Publishing a version of an approved plan activates it: one step is left, not two.
    expect(pmRemainingSteps("approved", draft)).toEqual(["publish"]);
    expect(pmRemainingSteps("active", draft)).toEqual([]);
    expect(pmRemainingSteps("suspended", published)).toEqual([]);
  });

  it("offers execution logging only where the backend completes the occurrence", () => {
    expect(canLogExecution({ status: "in_progress" })).toBe(true);
    expect(canLogExecution({ status: "scheduled" })).toBe(false);
    expect(allowedExecutionResults("in_progress", PM_EXECUTION_RESULTS)).toEqual([
      "completed_no_findings",
      "completed_with_findings",
      "deferred",
    ]);
    expect(allowedExecutionResults("completed", PM_EXECUTION_RESULTS)).toEqual([]);
  });

  it("uses the backend due-day rule so a tile and its list agree", () => {
    // 00:30 on 25 December on this PC, whatever its time zone.
    const now = new Date(2026, 11, 25, 0, 30);
    const bucket = (occ: PmOccurrenceRow) =>
      (["overdue", "today", "next7"] as const).filter((w) => matchesDueWindow(occ, w, now));
    const calendar = (day: string) => due(`${day}T00:00:00Z`);
    expect(bucket(calendar("2026-12-24"))).toEqual(["overdue"]);
    expect(bucket(calendar("2026-12-25"))).toEqual(["today"]);
    expect(bucket(calendar("2026-12-31"))).toEqual(["next7"]);
    expect(bucket(calendar("2027-01-01"))).toEqual(["next7"]);
    expect(bucket(calendar("2027-01-02"))).toEqual([]);
    // A floating plan or a meter reading: the day of this PC at that moment.
    const at = (day: number) => due(new Date(2026, 11, day, 0, 10).toISOString());
    expect(bucket(at(25))).toEqual(["today"]);
    expect(bucket(at(32))).toEqual(["next7"]);
    expect(bucket(at(33))).toEqual([]);
  });

  it("moves the window with the due day of a moment", () => {
    // Due at 00:10 on the 23rd here, two days of tolerance: the last day on time is the 25th.
    const dueAt = new Date(2026, 11, 23, 0, 10);
    const end = new Date(dueAt.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
    const occ = { ...due(dueAt.toISOString()), window_end_at: `${end}T23:59:59Z` };
    expect(pmLastOnTimeDay(occ)).toBe("2026-12-25");
  });

  it("builds and reads a recurring trigger on a chosen asset meter", () => {
    const json = buildTriggerJson({
      ...PM_TRIGGER_FORM_START,
      strategy: "meter",
      meter: { assetMeterId: 7, meterType: null, interval: 250, startReading: 1000 },
    });
    expect(JSON.parse(json)).toEqual({
      asset_meter_id: 7,
      interval_value: 250,
      start_reading: 1000,
    });
    const back = parseTriggerJson("meter", json);
    expect(back.meter).toEqual({
      assetMeterId: 7,
      meterType: null,
      interval: 250,
      startReading: 1000,
    });
  });

  it("writes tolerance and the whichever-comes-first meter block of a calendar version", () => {
    const json = buildTriggerJson({
      ...PM_TRIGGER_FORM_START,
      strategy: "floating",
      intervalUnit: "month",
      intervalValue: 1,
      orMeter: { assetMeterId: null, meterType: "HOURS", interval: 500, startReading: null },
      tolerance: { unit: "percent", early: 10, late: 10 },
    });
    expect(JSON.parse(json)).toEqual({
      interval_unit: "month",
      interval_value: 1,
      meter: { meter_type: "HOURS", interval_value: 500 },
      tolerance: { unit: "percent", early: 10, late: 10 },
    });
    const back = parseTriggerJson("floating", json);
    expect(back.orMeter?.meterType).toBe("HOURS");
    expect(back.tolerance).toEqual({ unit: "percent", early: 10, late: 10 });
    // Legacy operating-hours versions read as the HOURS meter type.
    expect(
      parseTriggerJson("meter", '{"meter_source":"operating_hours","interval_value":100}').meter,
    ).toMatchObject({ meterType: "HOURS", interval: 100 });
  });

  it("keeps quantities of structured required parts and plain codes of older versions", () => {
    const parts = parseRequiredParts(
      '[{"article_code":"FLT-10","quantity":2,"required":true},{"code":"JOINT","required":false},"GRAISSE"]',
    );
    expect(parts).toEqual([
      { articleCode: "FLT-10", quantity: 2, required: true },
      { articleCode: "JOINT", quantity: null, required: false },
      // An entry that never said: unanswered, the planner must choose before saving.
      { articleCode: "GRAISSE", quantity: null, required: null },
    ]);
    expect(partsWithoutNecessity(parts)).toEqual(["GRAISSE"]);
    const answered = parts.map((p) => ({ ...p, required: p.required ?? true }));
    expect(partsWithoutNecessity(answered)).toEqual([]);
    expect(requiredPartsJson(answered)).toBe(
      '[{"article_code":"FLT-10","quantity":2,"required":true},{"article_code":"JOINT","required":false},{"article_code":"GRAISSE","required":true}]',
    );
    expect(requiredPartsJson([])).toBeNull();
  });

  it("counts an occurrence as overdue only past its tolerance window", () => {
    const occ = {
      due_at: "2026-10-13T00:00:00Z",
      window_end_at: "2026-10-16T23:59:59Z",
      status: "scheduled",
    } as PmOccurrenceRow;
    expect(matchesDueWindow(occ, "overdue", NOW)).toBe(false);
    expect(matchesDueWindow(occ, "overdue", new Date(2026, 9, 17, 12))).toBe(true);
  });

  it("colours a calendar chip overdue only past the tolerance window, like the KPI", () => {
    const inTolerance = {
      due_at: "2026-10-13T00:00:00Z",
      window_end_at: "2026-10-16T23:59:59Z",
      status: "scheduled",
    } as PmOccurrenceRow;
    // Past its due day but inside its window: due (warning), not overdue.
    expect(calendarOccurrenceTone(inTolerance, NOW)).toBe("today");
    expect(calendarOccurrenceTone(inTolerance, new Date(2026, 9, 17, 12))).toBe("overdue");
    // No window: overdue from the day after the due day (same as the overdue tile). Days of this
    // PC, whatever its time zone.
    const noon = new Date(2026, 9, 14, 12);
    const tone = (day: number) =>
      calendarOccurrenceTone(due(new Date(2026, 9, day, 8).toISOString()), noon);
    expect(tone(13)).toBe("overdue");
    expect(tone(14)).toBe("today");
    expect(tone(20)).toBe("pipeline");
    expect(
      calendarOccurrenceTone({ ...due("2026-10-01T08:00:00Z"), status: "completed" }, NOW),
    ).toBe("completed");
  });
});

describe("work finished, order not yet closed", () => {
  it("is not overdue", () => {
    const late = { status: "in_progress", due_at: "2026-01-05T00:00:00Z" } as Parameters<
      typeof isOccurrenceOverdue
    >[0];
    const now = new Date("2026-02-01T12:00:00Z");
    expect(isOccurrenceOverdue(late, now)).toBe(true);
    expect(isOccurrenceOverdue({ ...late, work_finished: true }, now)).toBe(false);
    // A finished visit is not "upcoming" (walk 6: it kept the blue of the visits to come).
    expect(calendarOccurrenceTone({ ...late, work_finished: true }, now)).toBe("completed");
  });
});

describe("finished work and the status filters", () => {
  it("is not counted as ready to plan (walk 6)", () => {
    const rows = [
      {
        id: 1,
        status: "ready_for_scheduling",
        work_finished: true,
        due_at: "2026-12-29T00:00:00Z",
      },
      { id: 2, status: "ready_for_scheduling", due_at: "2026-12-31T00:00:00Z" },
    ] as Parameters<typeof filterDueOccurrences>[0];
    const filters = { search: "", status: "ready_for_scheduling", strategy: null };
    expect(filterDueOccurrences(rows, { ...filters, dueWindow: "all" }).map((o) => o.id)).toEqual([
      2,
    ]);
    expect(filterCalendarOccurrences(rows, filters).map((o) => o.id)).toEqual([2]);
    expect(filterDueOccurrences(rows, { ...filters, status: null, dueWindow: "all" })).toHaveLength(
      2,
    );
  });
});
