import { describe, expect, it } from "vitest";

import type { RcmRow, RcmWorksheet } from "@/services/reliability-model-service";

import { GRID } from "../rbd-doc";
import {
  RCM_WIDGETS,
  RCM_WIDGET_KINDS,
  dataOf,
  defaultRcmLayout,
  isCritical,
  rcmFacts,
  rcmModeName,
  rcmRowLabel,
  tacticCounts,
} from "../rcm-doc";

const answers = {
  failure_evident: true,
  safety_or_environmental: false,
  operational_impact: true,
  multiple_failure_affects_safety: false,
  on_condition_feasible: false,
  scheduled_restoration_feasible: true,
  scheduled_discard_feasible: true,
  failure_finding_feasible: false,
  combination_feasible: false,
  weibull_beta: 2.1,
};

const row = (over: Partial<RcmRow>): RcmRow => ({
  item_id: 1,
  component_label: "Bearing",
  mode_code: "BRD",
  mode_label: "Seizure",
  functional_failure: "",
  severity: 5,
  occurrence: 5,
  detectability: 5,
  rpn: 125,
  answers,
  prefilled: answers,
  bases: [],
  recommendation: {
    consequence_category: "operational",
    recommended_tactic: "time_based",
    redesign_compulsory: false,
    path: [],
    worth_doing_criterion: "cost_effective",
  },
  saved: null,
  pf_interval_hours: null,
  inspection_interval_hours: null,
  replacement_interval_hours: null,
  beta: null,
  pattern: null,
  decision_id: null,
  decision_status: null,
  ...over,
});

const saved = (tactic: string): RcmRow["saved"] => ({
  decision_id: 1,
  row_version: 1,
  selected_tactic: tactic,
  recommended_tactic: tactic,
  justification: "",
  path: [],
});

const sheet = (rows: RcmRow[], over: Partial<RcmWorksheet> = {}): RcmWorksheet => ({
  study_id: 7,
  rcm_study_id: 4,
  rows,
  editable: true,
  time_basis: "operating",
  rows_to_review: 0,
  rpn_threshold: 150,
  ...over,
});

describe("default RCM layout", () => {
  it("has the four cards within 49 cells wide, the questions the largest, none on another", () => {
    const l = defaultRcmLayout();
    expect(l.widgets.map((w) => w.kind).sort()).toEqual([...RCM_WIDGET_KINDS].sort());
    expect(Math.max(...l.widgets.map((w) => w.x + w.w))).toBeLessThanOrEqual(49 * GRID);
    const area = (k: string) => {
      const w = l.widgets.find((x) => x.kind === k);
      return w ? w.w * w.h : 0;
    };
    for (const k of ["recommendation", "summary", "tactics"]) {
      expect(area("questions")).toBeGreaterThan(area(k));
    }
    for (const a of l.widgets) {
      for (const b of l.widgets) {
        if (a === b) continue;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }
    }
    for (const w of l.widgets) {
      expect(w.w).toBeGreaterThanOrEqual(RCM_WIDGETS[w.kind].min.w);
      expect(w.h).toBeGreaterThanOrEqual(RCM_WIDGETS[w.kind].min.h);
    }
  });
});

describe("RCM figures", () => {
  const rows = [
    row({ item_id: 1, rpn: 200, saved: saved("time_based") }),
    row({ item_id: 2, rpn: 100, saved: saved("condition_based") }),
    row({ item_id: 3, rpn: 150 }),
    row({ item_id: 4, rpn: 90, saved: saved("time_based") }),
  ];

  it("counts the modes, the decided ones and the critical ones (at or above the threshold)", () => {
    expect(rcmFacts(sheet(rows, { rows_to_review: 2 }))).toEqual({
      modes: 4,
      decided: 3,
      undecided: 1,
      critical: 2,
      toReview: 2,
      threshold: 150,
    });
    expect(isCritical(row({ rpn: 150 }), 150)).toBe(true);
    expect(isCritical(row({ rpn: 149 }), 150)).toBe(false);
  });

  it("spreads the decided modes over the tactics in their order, with the first mode of each", () => {
    expect(tacticCounts(rows)).toEqual([
      { tactic: "condition_based", count: 1, firstItemId: 2 },
      { tactic: "time_based", count: 2, firstItemId: 1 },
      { tactic: "failure_finding", count: 0, firstItemId: null },
      { tactic: "run_to_failure", count: 0, firstItemId: null },
      { tactic: "redesign", count: 0, firstItemId: null },
    ]);
  });

  it("names a mode by its element and mode, or by what the row has", () => {
    expect(rcmModeName(row({}))).toBe("Bearing · Seizure");
    expect(rcmModeName(row({ component_label: null, mode_label: null }))).toBe("");
    expect(rcmRowLabel(row({ component_label: "" }))).toBe("Seizure");
  });
});

describe("what the data suggest on a question", () => {
  it("reads the P-F interval as typed for the on-condition question", () => {
    const r = row({});
    expect(dataOf(r, "on_condition_feasible", null)).toEqual({
      key: "pf_unknown",
      score: null,
      value: null,
      yes: false,
    });
    expect(dataOf(r, "on_condition_feasible", 720)).toMatchObject({
      key: "pf_interval",
      yes: true,
    });
    expect(dataOf(r, "on_condition_feasible", 0)).toMatchObject({ key: "pf_unknown", yes: false });
  });

  it("keeps the evidence of a row prepared on tolerable risk, and nothing for a question without data", () => {
    const r = row({
      bases: [
        {
          question: "scheduled_restoration_feasible",
          basis: "tolerable_risk_analyst",
          score: null,
          value: 2.1,
          evidence: "weibull_wear_out",
        },
        { question: "failure_evident", basis: "detection", score: 4, value: null },
      ],
      prefilled: { ...answers, failure_evident: true },
    });
    expect(dataOf(r, "scheduled_restoration_feasible", null)).toEqual({
      key: "weibull_wear_out",
      score: null,
      value: 2.1,
      yes: true,
    });
    expect(dataOf(r, "failure_evident", null)).toMatchObject({
      key: "detection",
      score: 4,
      yes: true,
    });
    expect(dataOf(r, "operational_impact", null)).toBeNull();
  });
});
