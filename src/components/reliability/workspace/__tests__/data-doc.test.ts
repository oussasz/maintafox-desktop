import { describe, expect, it } from "vitest";

import type { DataCheck, StudyRecord } from "@/services/reliability-study-service";

import {
  DATA_WIDGETS,
  checksToCorrect,
  defaultDataLayout,
  filterRecords,
  isToCheck,
  markToneOf,
  timelineLanes,
} from "../data-doc";
import { GRID } from "../rbd-doc";

const rec = (over: Partial<StudyRecord>): StudyRecord => ({
  key: "failure:1",
  kind: "failure",
  equipment_id: 10,
  asset_code: "P-101",
  failure_event_id: 1,
  work_order_id: 41,
  work_order_code: "OT-1",
  di_id: null,
  di_code: null,
  event_at: "2025-01-01T00:00:00Z",
  event_time_source: "repair_start",
  restored_at: null,
  age_hours: 100,
  included: true,
  state_reason: null,
  analyst_note: null,
  failure_mode_code: null,
  failure_mode_label: null,
  failure_cause_label: null,
  failure_mechanism_label: null,
  cause_not_determined: false,
  downtime_hours: null,
  flags: [],
  di_at: null,
  di_lead_hours: null,
  ...over,
});

describe("data canvas layout", () => {
  it("opens with the four cards inside 49 cells and no card overlapping another", () => {
    const layout = defaultDataLayout();
    expect(layout.widgets.map((w) => w.kind).sort()).toEqual(
      ["checks", "records", "retained", "timeline"].sort(),
    );
    for (const w of layout.widgets) expect(w.x + w.w).toBeLessThanOrEqual(49 * GRID);
    for (const a of layout.widgets) {
      for (const b of layout.widgets) {
        if (a === b) continue;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }
    }
    expect(DATA_WIDGETS.records.size.w).toBeGreaterThan(DATA_WIDGETS.retained.size.w);
  });
});

describe("record filters", () => {
  const records = [
    rec({ key: "a" }),
    rec({ key: "b", kind: "pm_suspension", included: false }),
    rec({ key: "c", flags: ["di_earlier"] }),
    rec({ key: "d", flags: ["no_known_start"] }),
  ];
  it("keeps the records of each filter", () => {
    const keys = (f: Parameters<typeof filterRecords>[1]) =>
      filterRecords(records, f).map((r) => r.key);
    expect(keys("all")).toEqual(["a", "b", "c", "d"]);
    expect(keys("failure")).toEqual(["a", "c", "d"]);
    expect(keys("suspension")).toEqual(["b"]);
    expect(keys("excluded")).toEqual(["b"]);
    expect(keys("toCheck")).toEqual(["c"]);
  });
  it("does not count a missing start as a point to check", () => {
    expect(isToCheck(rec({ flags: ["no_known_start"] }))).toBe(false);
    expect(isToCheck(rec({ flags: ["cause_missing"] }))).toBe(true);
  });
});

describe("checks and timeline", () => {
  it("counts the checks that are warnings", () => {
    const c = (severity: string) => ({ kind: "x", severity }) as DataCheck;
    expect(checksToCorrect([c("warning"), c("success"), c("warning"), c("info")])).toBe(2);
  });

  it("tones a record by what it is and whether it is used", () => {
    expect(markToneOf(rec({}))).toBe("failure");
    expect(markToneOf(rec({ kind: "end_of_period" }))).toBe("suspension");
    expect(markToneOf(rec({ included: false }))).toBe("excluded");
  });

  it("places the records of each equipment on the study period", () => {
    const lanes = timelineLanes(
      [
        rec({ key: "late", event_at: "2025-01-03T00:00:00Z" }),
        rec({ key: "mid", event_at: "2025-01-02T00:00:00Z" }),
        rec({ key: "before", asset_code: "A-1", event_at: "2024-12-01T00:00:00Z" }),
        rec({ key: "after", asset_code: "A-1", event_at: "2026-01-01T00:00:00Z" }),
      ],
      "2025-01-01T00:00:00Z",
      "2025-01-05T00:00:00Z",
    );
    expect(lanes.map((l) => l.asset)).toEqual(["A-1", "P-101"]);
    expect(lanes[0]?.marks.map((m) => [m.key, m.x])).toEqual([
      ["before", 0],
      ["after", 1],
    ]);
    expect(lanes[1]?.marks.map((m) => [m.key, m.x])).toEqual([
      ["mid", 0.25],
      ["late", 0.5],
    ]);
  });

  it("puts a mark in the middle when the period has no length", () => {
    const lanes = timelineLanes([rec({})], "2025-01-01T00:00:00Z", "2025-01-01T00:00:00Z");
    expect(lanes[0]?.marks[0]?.x).toBe(0.5);
  });
});
