import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WoBacklogHeatmap as Heatmap, WoBacklogDay } from "@shared/ipc-types";

import { WoBacklogHeatmap, isOverCapacity } from "../WoBacklogHeatmap";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: "en" },
  }),
}));

const RealResizeObserver = globalThis.ResizeObserver;
beforeEach(() => {
  // jsdom has no layout: report a 600 px wide parent so the chart draws.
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

const svc = vi.hoisted(() => ({ getWoBacklogHeatmap: vi.fn() }));
vi.mock("@/services/wo-service", () => svc);

function day(
  date: string,
  hours: number,
  capacity: number | null,
  overloaded = false,
): WoBacklogDay {
  return {
    date,
    planned_hours: hours,
    wo_count: hours > 0 ? 1 : 0,
    unestimated_count: 0,
    capacity_hours: capacity,
    overloaded,
  };
}

describe("isOverCapacity", () => {
  it("flags the backend overload and any day above a known capacity", () => {
    expect(isOverCapacity(day("2026-10-12", 9, 8, true))).toBe(true);
    expect(isOverCapacity(day("2026-10-12", 9, 8))).toBe(true);
    expect(isOverCapacity(day("2026-10-12", 7, 8))).toBe(false);
    expect(isOverCapacity(day("2026-10-12", 30, null))).toBe(false);
  });
});

describe("WoBacklogHeatmap", () => {
  it("renders the grid, the overload ring and the blocked categories", async () => {
    const days = Array.from({ length: 28 }, (_, i) =>
      day(`2026-10-${String(12 + (i % 15)).padStart(2, "0")}`, i === 1 ? 10 : 0, 8, i === 1),
    );
    const data: Heatmap = {
      start_date: "2026-10-12",
      days,
      capacity_configured: true,
      unscheduled: { wo_count: 2, estimated_hours: 3, unestimated_count: 1 },
      overdue: { wo_count: 1, estimated_hours: 1, unestimated_count: 0 },
      blocked: [{ category: "parts", wo_count: 1, waiting_hours: 4 }],
    };
    svc.getWoBacklogHeatmap.mockResolvedValue(data);
    render(<WoBacklogHeatmap />);
    expect(await screen.findByTestId("wo-backlog-card")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "dataviz.table" }));
    expect(screen.getAllByRole("row")).toHaveLength(29);
    expect(screen.getAllByText("●")).toHaveLength(1);
    expect(screen.getByText(/dashboard.backlogHeatmap.category.parts/)).toBeInTheDocument();
    expect(screen.queryByText("dashboard.backlogHeatmap.noCapacity")).not.toBeInTheDocument();
    expect(svc.getWoBacklogHeatmap).toHaveBeenCalledWith({ weeks: 4 });
  });

  it("says when no capacity is configured", async () => {
    svc.getWoBacklogHeatmap.mockResolvedValue({
      start_date: "2026-10-12",
      days: [day("2026-10-12", 3, null)],
      capacity_configured: false,
      unscheduled: { wo_count: 0, estimated_hours: 0, unestimated_count: 0 },
      overdue: { wo_count: 0, estimated_hours: 0, unestimated_count: 0 },
      blocked: [],
    });
    render(<WoBacklogHeatmap />);
    expect(await screen.findByText("dashboard.backlogHeatmap.noCapacity")).toBeInTheDocument();
  });
});
