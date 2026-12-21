import { describe, expect, it } from "vitest";

import type { FmecaRow, FmecaWorksheet } from "@/services/reliability-model-service";

import {
  FMECA_WIDGETS,
  FMECA_WIDGET_KINDS,
  blankDraft,
  defaultFmecaLayout,
  draftFromProposal,
  draftFromRow,
  fmecaFacts,
  rankByRpn,
  rowIsLinked,
  rowTitle,
} from "../fmeca-doc";
import { GRID } from "../rbd-doc";

const row = (over: Partial<FmecaRow>): FmecaRow => ({
  item_id: 1,
  row_version: 1,
  component_label: "Bearing",
  failure_mode_id: 5,
  mode_code: "BRD",
  mode_label: "Seizure",
  functional_failure: "",
  failure_effect: "",
  failure_mechanism_id: null,
  mechanism_label: null,
  failure_cause_id: null,
  cause_label: null,
  severity: 5,
  occurrence: 5,
  detectability: 5,
  rpn: 125,
  current_control: "",
  recommended_action: "",
  occurrence_source: "analyst",
  occurrence_events_per_year: null,
  occurrence_proposal: null,
  severity_class: 3,
  occurrence_class: 3,
  zone: "reduce",
  rcm_decision_id: null,
  rcm_tactic: null,
  decision_id: null,
  decision_status: null,
  review_required: false,
  ...over,
});

describe("default FMECA layout", () => {
  it("has the four cards within 49 cells wide, the worksheet the largest", () => {
    const l = defaultFmecaLayout();
    expect(l.widgets.map((w) => w.kind).sort()).toEqual([...FMECA_WIDGET_KINDS].sort());
    const right = Math.max(...l.widgets.map((w) => w.x + w.w));
    expect(right).toBeLessThanOrEqual(49 * GRID);
    const area = (k: string) => {
      const w = l.widgets.find((x) => x.kind === k);
      return w ? w.w * w.h : 0;
    };
    for (const k of ["summary", "matrix", "pareto"]) {
      expect(area("worksheet")).toBeGreaterThan(area(k));
    }
    // No card sits on another.
    for (const a of l.widgets) {
      for (const b of l.widgets) {
        if (a === b) continue;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }
    }
    for (const w of l.widgets) {
      const min = FMECA_WIDGETS[w.kind].min;
      expect(w.w).toBeGreaterThanOrEqual(min.w);
      expect(w.h).toBeGreaterThanOrEqual(min.h);
    }
  });
});

describe("FMECA figures", () => {
  it("counts rated rows only and reads the threshold", () => {
    const ws = {
      rows: [
        row({ item_id: 1, rpn: 300, zone: "unacceptable" }),
        row({ item_id: 2, rpn: 130, zone: "reduce" }),
        row({ item_id: 3, rpn: 20, zone: "acceptable" }),
        row({ item_id: 4, rpn: 125, zone: "reduce", review_required: true }),
      ],
      rpn_threshold: 125,
      rows_to_review: 1,
    } as FmecaWorksheet;
    expect(fmecaFacts(ws)).toEqual({
      rows: 4,
      rated: 3,
      critical: 2,
      unacceptable: 1,
      reduce: 1,
      toReview: 1,
      threshold: 125,
    });
  });

  it("ranks by decreasing RPN, keeps the worksheet order on ties and leaves rows to review out", () => {
    const rows = [
      row({ item_id: 1, rpn: 100 }),
      row({ item_id: 2, rpn: 300 }),
      row({ item_id: 3, rpn: 100 }),
      row({ item_id: 4, rpn: 999, review_required: true }),
    ];
    expect(rankByRpn(rows).map((r) => r.item_id)).toEqual([2, 1, 3]);
  });

  it("says a row is linked when an RCM or study decision relies on it", () => {
    expect(rowIsLinked(row({}))).toBe(false);
    expect(rowIsLinked(row({ decision_id: 3 }))).toBe(true);
    expect(rowIsLinked(row({ rcm_decision_id: 4 }))).toBe(true);
  });

  it("names a row by its element and mode", () => {
    expect(rowTitle(row({}))).toBe("Bearing · Seizure");
    expect(rowTitle(row({ component_label: null }))).toBe("Seizure");
    expect(rowTitle(row({ component_label: null, mode_label: null }))).toBe("—");
  });
});

describe("FMECA drafts", () => {
  it("presets nothing on a blank row, and links a diagram cause", () => {
    const d = blankDraft();
    expect(d).toMatchObject({
      itemId: null,
      failureModeId: null,
      severity: null,
      occurrence: null,
      detectability: null,
      occurrenceSource: "analyst",
      rootCause: null,
    });
    const link = { cause: "Loose bolt", diagramId: 9, nodeId: "n1" };
    expect(blankDraft(link).rootCause).toEqual(link);
  });

  it("takes the occurrence and its basis from a proposal, and nothing else rated", () => {
    const occurrence = {
      source: "history",
      events_per_year: 0.5,
      score: 4,
      failures: 2,
      equipment_years: 4,
      mean_life_hours: null,
      hours_per_equipment_year: null,
    };
    const d = draftFromProposal({
      failure_mode_id: 6,
      code: "ELP",
      label: "Leak",
      failures_in_period: 2,
      failures_on_class: 5,
      occurrence,
      mechanism: { id: 71, code: "2.5", label: "Erosion" },
      cause: null,
    });
    expect(d).toMatchObject({
      itemId: null,
      failureModeId: 6,
      mechanismId: 71,
      causeId: null,
      severity: null,
      occurrence: 4,
      detectability: null,
      occurrenceSource: "history",
      occurrenceEventsPerYear: 0.5,
      proposal: occurrence,
    });
  });

  it("carries a row's ratings and version to edit it", () => {
    const d = draftFromRow(row({ item_id: 31, row_version: 3, occurrence_source: null }));
    expect(d).toMatchObject({
      itemId: 31,
      rowVersion: 3,
      severity: 5,
      occurrence: 5,
      detectability: 5,
      occurrenceSource: "analyst",
    });
  });
});
