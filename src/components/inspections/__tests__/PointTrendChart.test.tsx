// L1-19 control chart of one measurement point: normal zone, warning limits, a reading keeps the
// colour of its recorded result, and the exact figures stay readable as a table.

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import enInspections from "@/i18n/locale-data/en/inspections.json";
import type { InspectionPointReading } from "@/services/inspection-service";
import { useLocaleStore } from "@/stores/locale-store";

import { PointTrendChart } from "../PointTrendChart";

function translate(key: string, opts?: Record<string, unknown>): string {
  const count = typeof opts?.["count"] === "number" ? opts["count"] : undefined;
  const lookup = (k: string) =>
    k
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        enInspections,
      );
  const value =
    lookup(key) ??
    (count === undefined ? undefined : lookup(`${key}_${count === 1 ? "one" : "other"}`));
  if (typeof value !== "string") return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(opts?.[name] ?? ""));
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate, i18n: { language: "en" } }),
}));
const svc = vi.hoisted(() => ({ listInspectionPointTrend: vi.fn() }));
vi.mock("@/services/inspection-service", () => svc);

const reading = (
  round: number,
  value: number,
  status: string,
  over: Partial<InspectionPointReading> = {},
): InspectionPointReading => ({
  round_id: round,
  recorded_at: `2026-10-${String(round).padStart(2, "0")}T08:00:00Z`,
  numeric_value: value,
  result_status: status,
  normal_min: 40,
  normal_max: 70,
  warning_min: 30,
  warning_max: 80,
  measurement_unit: "°C",
  ...over,
});

const RealResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  vi.clearAllMocks();
  useLocaleStore.setState({ activeLocale: "en" });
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

describe("PointTrendChart", () => {
  it("draws the normal zone, the warning limits and flags readings by their result", async () => {
    svc.listInspectionPointTrend.mockResolvedValue([
      reading(1, 55, "pass"),
      reading(2, 74, "warning"),
      reading(3, 86.5, "fail"),
    ]);
    render(<PointTrendChart templateId={1} checkpointCode="TEMP" />);

    expect(await screen.findByText("High warning 80")).toBeInTheDocument();
    expect(screen.getByText("Low warning 30")).toBeInTheDocument();
    expect(screen.getByText("Normal range 40 to 70")).toBeInTheDocument();
    expect(screen.queryByText("Normal max 70")).not.toBeInTheDocument();
    const svg = screen.getByRole("img", { name: "Readings" });
    expect(svg.querySelectorAll('circle[r="4.5"][fill="var(--dv-hi)"]')).toHaveLength(1);
    expect(svg.querySelectorAll('circle[r="4.5"][fill="var(--dv-bad)"]')).toHaveLength(1);
  });

  it("draws a one-sided normal limit as a line and keeps the figures in a table", async () => {
    svc.listInspectionPointTrend.mockResolvedValue([
      reading(1, 1.5, "pass", { normal_min: null, normal_max: 4, warning_min: null }),
      reading(2, 2.25, "pass", { normal_min: null, normal_max: 4, warning_min: null }),
    ]);
    render(<PointTrendChart templateId={1} checkpointCode="VIB" />);

    expect(await screen.findByText("Normal max 4")).toBeInTheDocument();
    expect(screen.queryByText(/Normal range/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "dataviz.table" }));
    expect(screen.getByRole("cell", { name: "2.25" })).toBeInTheDocument();
    expect(screen.getAllByRole("cell", { name: "OK" })).toHaveLength(2);
  });

  it("keeps large readings whole and labels two upper limits at opposite ends", async () => {
    svc.listInspectionPointTrend.mockResolvedValue([
      reading(1, 125_430, "pass", {
        normal_min: null,
        normal_max: 125_500,
        warning_min: null,
        warning_max: 125_505,
        measurement_unit: "h",
      }),
      reading(2, 125_440.125, "pass", {
        normal_min: null,
        normal_max: 125_500,
        warning_min: null,
        warning_max: 125_505,
        measurement_unit: "h",
      }),
    ]);
    render(<PointTrendChart templateId={1} checkpointCode="HOURS" />);

    const normal = await screen.findByText("Normal max 125,500");
    const warning = screen.getByText("High warning 125,505");
    expect(normal.getAttribute("text-anchor")).not.toBe(warning.getAttribute("text-anchor"));
    expect(screen.queryByText(/125\.\d+K/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "dataviz.table" }));
    expect(screen.getByRole("cell", { name: "125440.125" })).toBeInTheDocument();
  });

  it("draws equal normal limits as lines", async () => {
    svc.listInspectionPointTrend.mockResolvedValue([
      reading(1, 5, "pass", { normal_min: 5, normal_max: 5 }),
    ]);
    render(<PointTrendChart templateId={1} checkpointCode="SET" />);

    expect(await screen.findByText("Normal min 5")).toBeInTheDocument();
    expect(screen.getByText("Normal max 5")).toBeInTheDocument();
    expect(screen.queryByText(/Normal range/)).not.toBeInTheDocument();
  });

  it("keeps the arrows of the view switcher away from the screen around it", async () => {
    svc.listInspectionPointTrend.mockResolvedValue([reading(1, 55, "pass")]);
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <PointTrendChart templateId={1} checkpointCode="TEMP" />
      </div>,
    );

    const curve = await screen.findByRole("tab", { name: "Curve" });
    fireEvent.keyDown(curve, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "dataviz.table" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("says when the point has no reading or the curve cannot be loaded", async () => {
    svc.listInspectionPointTrend.mockResolvedValueOnce([]);
    const { unmount } = render(<PointTrendChart templateId={1} checkpointCode="TEMP" />);
    expect(
      await screen.findByText("No reading of this point in the last 12 months."),
    ).toBeInTheDocument();
    unmount();

    svc.listInspectionPointTrend.mockRejectedValueOnce(new Error("db locked"));
    render(<PointTrendChart templateId={1} checkpointCode="TEMP" />);
    expect(await screen.findByText(enInspections.trend.failed)).toBeInTheDocument();
  });
});
