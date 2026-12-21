// Crew skill coverage on the shared chart system: one cell a person and a skill, expired cells in
// the attention colour, and the same states readable as a table.

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import enPersonnel from "@/i18n/locale-data/en/personnel.json";
import type { SkillMatrixRow } from "@shared/ipc-types";

import { TeamSkillsHeatmap } from "../TeamSkillsHeatmap";
import { heatmapLayout, heatmapNameRoom, heatmapRowLabel, uniqueLabels } from "../heatmap-labels";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const value = key
        .split(".")
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown> | undefined)?.[part],
          enPersonnel,
        );
      return typeof value === "string" ? value : key;
    },
    i18n: { language: "en" },
  }),
}));

const row = (
  id: number,
  name: string,
  skill: string,
  coverage: SkillMatrixRow["coverage_status"],
): SkillMatrixRow => ({
  personnel_id: id,
  employee_code: `EMP-${id}`,
  full_name: name,
  employment_type: "employee",
  availability_status: "available",
  entity_id: null,
  entity_name: null,
  team_id: 1,
  team_name: "Mechanical",
  skill_code: skill,
  skill_label: skill,
  proficiency_level: 2,
  coverage_status: coverage,
});

const rows = [
  row(1, "Ali Amrane", "Alignment", "active"),
  row(1, "Ali Amrane", "Hydraulics", "expired"),
  row(2, "Sara Benali", "Alignment", "missing"),
];

const RealResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  // jsdom has no layout: report a 600 px wide parent so the heatmap draws.
  globalThis.ResizeObserver = class {
    cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      this.cb(
        [{ contentRect: { width: 600 }, target: el } as unknown as ResizeObserverEntry],
        this,
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  globalThis.ResizeObserver = RealResizeObserver;
});

describe("TeamSkillsHeatmap", () => {
  it("draws every person against every skill, expired ones in the attention colour", () => {
    render(<TeamSkillsHeatmap rows={rows} />);
    const svg = screen.getByRole("img", { name: "dataviz.heatmap" });
    expect(svg.querySelectorAll('rect[rx="5"]')).toHaveLength(4);
    expect(svg.querySelectorAll('rect[rx="5"][fill="var(--dv-hi)"]')).toHaveLength(1);
    expect(screen.getByText("Ali Amrane · EMP-1")).toBeInTheDocument();
  });

  it("lists the same states as a table, missing ones included", () => {
    render(<TeamSkillsHeatmap rows={rows} />);
    fireEvent.click(screen.getByRole("tab", { name: "dataviz.table" }));
    expect(screen.getByRole("row", { name: /Sara Benali EMP-2 Hydraulics Missing/ })).toBeVisible();
    expect(screen.getByRole("row", { name: /Ali Amrane EMP-1 Hydraulics Expired/ })).toBeVisible();
  });

  it("keeps the employee code in a long name and tells repeated column names apart", () => {
    expect(heatmapRowLabel("Abderrahmane Benmohamed-Cherif", "EMP-0101")).toBe(
      "Abderrahmane Benmo… · EMP-0101",
    );
    expect(uniqueLabels(["Welding", "Welding"])).toEqual(["Welding", "Welding (2)"]);
  });

  it("shortens names to fit a narrow card instead of scrolling", () => {
    const room = heatmapNameRoom(264, 3);
    const label = heatmapRowLabel("Yacine Belkacem", "EMP-0104", room);
    expect(label).toContain("EMP-0104");
    expect(heatmapLayout([label], 3, 32).minWidth).toBeLessThanOrEqual(264);
    expect(heatmapNameRoom(600, 3)).toBe(30);
  });
});
