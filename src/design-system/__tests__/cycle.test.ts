import { describe, expect, it } from "vitest";

import { ROUND_STATUSES } from "@/components/inspections/inspection-rules";
import { CYCLE_FLOWS, CYCLE_SEGMENTS, cyclePosition, segmentsFor } from "@/design-system/cycle";
import { ISOLATION_STATE_TONE, PERMIT_STATUS_TONE } from "@/design-system/tone";
import { DI_OPEN_STATUSES } from "@/services/di-service";
import { TERMINAL_PERMIT_STATUSES } from "@/services/permit-service";
import { WoStatusSchema } from "@/services/wo-service";

/** Every status a flow knows about, wherever it sits. */
function known(flow: keyof typeof CYCLE_FLOWS): string[] {
  const f = CYCLE_FLOWS[flow] as {
    main: readonly string[];
    held?: Record<string, string>;
    blocked?: Record<string, string>;
    ended?: readonly string[];
    retired?: readonly string[];
    alias?: Record<string, string>;
  };
  return [
    ...f.main,
    ...Object.keys(f.held ?? {}),
    ...Object.keys(f.blocked ?? {}),
    ...(f.ended ?? []),
    ...(f.retired ?? []),
    ...Object.keys(f.alias ?? {}),
  ];
}

describe("cycle flows follow the module's own status order", () => {
  it("work order: main path keeps the order of WoStatusSchema", () => {
    const order = WoStatusSchema.options as readonly string[];
    const main = CYCLE_FLOWS.wo.main as readonly string[];
    const idx = main.map((s) => order.indexOf(s));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    // every schema status is placed somewhere in the flow
    for (const s of order) expect(cyclePosition("wo", s), s).not.toBeNull();
  });

  it("request: main path keeps the order of DI_OPEN_STATUSES, closed last", () => {
    const main = CYCLE_FLOWS.di.main as readonly string[];
    const open = main.filter((s) => s !== "closed");
    const idx = open.map((s) => (DI_OPEN_STATUSES as readonly string[]).indexOf(s));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(main[main.length - 1]).toBe("closed");
    for (const s of [...DI_OPEN_STATUSES, "closed"])
      expect(cyclePosition("di", s), s).not.toBeNull();
  });

  it("inspection round: main path keeps the order of ROUND_STATUSES", () => {
    const main = CYCLE_FLOWS.round.main as readonly string[];
    const idx = main.map((s) => (ROUND_STATUSES as readonly string[]).indexOf(s));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    for (const s of ROUND_STATUSES) expect(cyclePosition("round", s), s).not.toBeNull();
  });

  it("permit: every terminal status is placed", () => {
    for (const s of TERMINAL_PERMIT_STATUSES) expect(cyclePosition("permit", s), s).not.toBeNull();
  });

  it("every status of every flow gets a position", () => {
    for (const flow of Object.keys(CYCLE_FLOWS) as (keyof typeof CYCLE_FLOWS)[]) {
      for (const s of known(flow)) expect(cyclePosition(flow, s), `${flow}.${s}`).not.toBeNull();
    }
  });
});

describe("cyclePosition", () => {
  it("fills up to the place in the lifecycle", () => {
    expect(cyclePosition("wo", "draft")).toEqual({ filled: 1, state: "progress" });
    expect(cyclePosition("wo", "ready")).toEqual({ filled: 3, state: "progress" });
    expect(cyclePosition("wo", "in_progress")).toEqual({ filled: 4, state: "progress" });
    expect(cyclePosition("wo", "closed")).toEqual({ filled: 5, state: "done" });
  });

  it("is blue in progress, green done, amber waiting, red only when suspended or stopped", () => {
    expect(cyclePosition("permit", "active")?.state).toBe("progress");
    expect(cyclePosition("permit", "closed")?.state).toBe("done");
    expect(cyclePosition("permit", "suspended")).toEqual({ filled: 4, state: "blocked" });
    expect(cyclePosition("permit", "active")).toEqual({ filled: 4, state: "progress" });
    expect(cyclePosition("di", "deferred")?.state).toBe("held");
    expect(cyclePosition("anomaly", "deferred")?.state).toBe("held");
    expect(cyclePosition("decision", "rejected")?.state).toBe("retired");
    expect(cyclePosition("wo", "on_hold")).toEqual({ filled: 4, state: "held" });
    expect(cyclePosition("wo", "waiting_for_prerequisite")?.state).toBe("held");
    // Every permit state meaning "the work must stop" is red, at the step it stopped.
    expect(cyclePosition("permit", "revalidation_required")).toEqual({
      filled: 4,
      state: "blocked",
    });
    expect(cyclePosition("pmPlan", "suspended")?.state).toBe("held");
    expect(cyclePosition("wo", "cancelled")).toEqual({ filled: CYCLE_SEGMENTS, state: "blocked" });
    expect(cyclePosition("repairable", "SCRAPPED")?.state).toBe("retired");
  });

  it("permit: every state where the work must stop is red and danger, never amber or neutral", () => {
    for (const s of ["suspended", "revalidation_required", "cancelled", "expired"]) {
      expect(cyclePosition("permit", s)?.state, s).toBe("blocked");
      expect(PERMIT_STATUS_TONE[s], s).toBe("danger");
    }
  });

  it("isolation lines: nothing still to be worked looks neutral or positive", () => {
    for (const s of ["pending", "applied", "takenOff"]) {
      expect(["attention", "warning", "danger"], s).toContain(ISOLATION_STATE_TONE[s]);
    }
    expect(ISOLATION_STATE_TONE["verified"]).toBe("success");
    expect(ISOLATION_STATE_TONE["cancelled"]).toBe("neutral");
  });

  it("resolves legacy aliases and returns null for an unknown status", () => {
    expect(cyclePosition("wo", "mechanically_complete")?.state).toBe("done");
    expect(cyclePosition("wo", "not_a_status")).toBeNull();
    expect(cyclePosition("wo", null)).toBeNull();
  });

  it("spreads any number of steps over the 5 segments, first >= 1, last = 5", () => {
    for (const n of [2, 3, 4, 5, 6, 7, 8]) {
      expect(segmentsFor(0, n)).toBeGreaterThanOrEqual(1);
      expect(segmentsFor(n - 1, n)).toBe(CYCLE_SEGMENTS);
    }
  });
});
