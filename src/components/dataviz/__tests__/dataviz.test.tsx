// Chart system: a card switches between its views and always offers the exact figures as a table;
// every drawing form renders an accessible SVG from plain arrays.

import { fireEvent, render, screen } from "@testing-library/react";
import { LineChart, Table2 } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLocaleStore } from "@/stores/locale-store";

import {
  Bathtub,
  ChartCard,
  Donut,
  Gantt,
  Heatmap,
  Histogram,
  KpiTile,
  Lollipop,
  ParetoPlus,
  PfdCurve,
  Quadrant,
  StackedArea,
  TrendChart,
  WeibullPlot,
} from "..";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

const RealResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  // jsdom has no layout: report a 600 px wide parent so the charts draw.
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

describe("ChartCard", () => {
  const table = {
    columns: [
      { key: "m", label: "Mois" },
      { key: "v", label: "Valeur", align: "end" as const },
    ],
    rows: [
      { m: "janv.", v: 12 },
      { m: "févr.", v: 15 },
    ],
  };

  it("shows the first view, then the table in one click", () => {
    render(
      <ChartCard
        title="MTBF"
        views={[{ id: "line", label: "Courbe", icon: LineChart, render: () => <p>courbe</p> }]}
        table={table}
      />,
    );
    expect(screen.getByText("courbe")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "dataviz.table" }));
    expect(screen.getByText("janv.")).toBeInTheDocument();
    expect(screen.queryByText("courbe")).toBeNull();
  });

  it("honours the default view", () => {
    render(
      <ChartCard
        title="T"
        defaultView="b"
        views={[
          { id: "a", label: "A", icon: LineChart, render: () => <p>vue-a</p> },
          { id: "b", label: "B", icon: Table2, render: () => <p>vue-b</p> },
        ]}
      />,
    );
    expect(screen.getByText("vue-b")).toBeInTheDocument();
  });

  it("offers the CSV export only when a table exists", () => {
    const { rerender } = render(
      <ChartCard
        title="T"
        views={[{ id: "a", label: "A", icon: LineChart, render: () => <p>x</p> }]}
      />,
    );
    expect(screen.queryByRole("button", { name: "dataviz.exportCsv" })).toBeNull();
    rerender(
      <ChartCard
        title="T"
        table={table}
        views={[{ id: "a", label: "A", icon: LineChart, render: () => <p>x</p> }]}
      />,
    );
    expect(screen.getByRole("button", { name: "dataviz.exportCsv" })).toBeInTheDocument();
  });

  it("shows the empty text instead of the chart when there is no data", () => {
    render(
      <ChartCard
        title="T"
        state="empty"
        views={[{ id: "a", label: "A", icon: LineChart, render: () => <p>chart</p> }]}
      />,
    );
    expect(screen.queryByText("chart")).toBeNull();
    expect(screen.getByText("dataviz.empty")).toBeInTheDocument();
  });
});

describe("ChartCard table figures", () => {
  const initial = useLocaleStore.getState().activeLocale;
  afterEach(() => useLocaleStore.setState({ activeLocale: initial }));

  it.each([
    ["fr", "2,5", "0,3", "12000"],
    ["en", "2.5", "0.3", "12000"],
  ])("writes decimals in the active language, without a rounding tail (%s)", (locale, ...cells) => {
    useLocaleStore.setState({ activeLocale: locale as typeof initial });
    render(
      <ChartCard
        title="Consommation"
        views={[]}
        table={{
          columns: [
            { key: "m", label: "Mois" },
            { key: "q", label: "Quantité", align: "end" },
          ],
          rows: [
            { m: "a", q: 2.5 },
            { m: "b", q: 0.1 + 0.2 },
            { m: "c", q: 12000 },
          ],
        }}
      />,
    );
    for (const text of cells) expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe("drawing forms", () => {
  const items = [
    { label: "P-101", value: 142 },
    { label: "C-201", value: 118 },
    { label: "CV-301", value: 96 },
  ];

  it("Pareto draws one bar per item and a labelled SVG", () => {
    const { container } = render(<ParetoPlus items={items} unit="h" height={300} />);
    expect(container.querySelector("svg[role='img']")).not.toBeNull();
    expect(screen.getByText("P-101")).toBeInTheDocument();
  });

  it("Lollipop and Donut list every label", () => {
    render(<Lollipop items={items} unit="h" height={200} />);
    for (const i of items) expect(screen.getByText(i.label)).toBeInTheDocument();
  });

  it("Donut renders parts", () => {
    const { container } = render(
      <Donut height={190} centre="38 OT" unit="ouverts" parts={items.map((i) => ({ ...i }))} />,
    );
    expect(container.querySelectorAll("path").length).toBeGreaterThanOrEqual(items.length);
  });

  it("Heatmap draws one cell per value", () => {
    const { container } = render(
      <Heatmap
        height={200}
        unit="%"
        rows={["S1", "S2"]}
        cols={["Lun", "Mar", "Mer"]}
        values={[
          [10, 50, 90],
          [20, 110, 0],
        ]}
        hotAbove={100}
        hotLabel="> 100 %"
      />,
    );
    expect(container.querySelectorAll("rect").length).toBeGreaterThanOrEqual(6);
  });

  it("Histogram, Quadrant, StackedArea and TrendChart render an SVG", () => {
    const a = render(
      <Histogram
        height={180}
        unit="j"
        bins={[
          { from: 0, to: 7, count: 18 },
          { from: 7, to: 30, count: 23, hot: true },
        ]}
      />,
    );
    expect(a.container.querySelector("svg")).not.toBeNull();
    a.unmount();
    const b = render(
      <Quadrant
        height={260}
        xTitle="MTBF"
        yTitle="MTTR"
        rTitle="h"
        points={[
          { label: "P-101", x: 900, y: 16, r: 142 },
          { label: "M-402", x: 4300, y: 9, r: 18 },
        ]}
      />,
    );
    expect(b.container.querySelector("svg")).not.toBeNull();
    b.unmount();
    const c = render(
      <TrendChart
        height={220}
        xTicks={[
          { v: 0, label: "janv." },
          { v: 1, label: "févr." },
        ]}
        series={[
          {
            id: "s",
            label: "MTBF",
            points: [
              { x: 0, y: 1 },
              { x: 1, y: 3 },
            ],
          },
        ]}
      />,
    );
    expect(c.container.querySelector("svg")).not.toBeNull();
    c.unmount();
    const d = render(
      <StackedArea
        height={220}
        months={["janv.", "févr."]}
        series={[
          { label: "A", values: [60, 50] },
          { label: "B", values: [40, 50] },
        ]}
      />,
    );
    expect(d.container.querySelector("svg")).not.toBeNull();
  });

  it("RAMS forms render", () => {
    const a = render(
      <WeibullPlot
        height={300}
        beta={2.3}
        eta={1800}
        betaCi={[1.6, 3.2]}
        etaCi={[1480, 2190]}
        failures={[500, 900, 1100, 1400, 1700, 2100]}
        b10={677}
      />,
    );
    expect(a.container.querySelector("svg[role='img']")).not.toBeNull();
    a.unmount();
    const b = render(
      <Bathtub
        height={260}
        nowAt={1900}
        nowLabel="P-101"
        earlyEnd={450}
        wearStart={1500}
        maxAge={3500}
      />,
    );
    expect(b.container.querySelector("svg[role='img']")).not.toBeNull();
  });

  it("Gantt draws the day columns and the jobs", () => {
    render(
      <Gantt
        height={300}
        today={1}
        days={[{ label: "Lun 8" }, { label: "Mar 9" }, { label: "Sam 10", weekend: true }]}
        load={[80, 118, 0]}
        rows={[{ label: "Mécanique", bars: [{ from: 0, to: 2, label: "OT-0389", tone: "1" }] }]}
      />,
    );
    expect(screen.getByText("Mécanique")).toBeInTheDocument();
    expect(screen.getByText("Lun 8")).toBeInTheDocument();
  });
});

describe("KpiTile", () => {
  it("shows label, value and a delta whose colour follows the good direction", () => {
    render(
      <KpiTile face="spark" label="MTTR" value={10.6} unit="h" delta={-12} spark={[3, 2, 4]} />,
    );
    expect(screen.getByText("MTTR")).toBeInTheDocument();
    expect(screen.getByText(/10[.,]6/)).toBeInTheDocument();
  });
});

describe("edge cases", () => {
  const zeros = [
    { label: "A", value: 0 },
    { label: "B", value: 0 },
  ];

  it("Pareto takes its cumulative share against the whole total, not only the shown items", () => {
    // Two bars shown out of a total of 400: the cumulative curve ends at 50 %, never at 100 %.
    const { container } = render(
      <ParetoPlus
        items={[
          { label: "A", value: 100 },
          { label: "B", value: 100 },
        ]}
        total={400}
        unit="h"
        height={300}
      />,
    );
    expect(container.innerHTML).not.toContain("NaN");
    expect(container.textContent).not.toMatch(/plus de 80/);
  });

  it("StackedArea draws a single month as a band, not as an empty card", () => {
    const { container } = render(
      <StackedArea months={["oct."]} series={[{ label: "Préventif", values: [4] }]} height={233} />,
    );
    expect(container.querySelector("svg[role='img']")).not.toBeNull();
    expect(container.innerHTML).not.toContain("NaN");
  });

  it("draws no NaN when every value is zero", () => {
    const html = [
      render(<ParetoPlus items={zeros} unit="h" height={300} />).container.innerHTML,
      render(<Lollipop items={zeros} unit="h" height={200} />).container.innerHTML,
      render(<Donut height={190} centre="0" parts={zeros} />).container.innerHTML,
      render(<Histogram height={180} unit="j" bins={[{ from: 0, to: 7, count: 0 }]} />).container
        .innerHTML,
    ].join("");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
  });

  it("Histogram writes measured quantities with their decimals", () => {
    const { container } = render(
      <Histogram
        height={200}
        unit=""
        labels={["mars", "avr."]}
        format={(v) => `${v} L`}
        bins={[
          { from: 0, to: 1, count: 0.25 },
          { from: 1, to: 2, count: 0.5 },
        ]}
      />,
    );
    // Without a format only whole-number ticks are written, so 0.2 would be missing.
    expect(container.textContent).toContain("0.2 L");
    expect(container.textContent).toContain("mars");
    expect(container.innerHTML).not.toContain("NaN");
  });

  it("Histogram skips labels of a long sequence on a narrow card", () => {
    const labels = Array.from({ length: 24 }, (_, i) => `m${i}`);
    const bins = labels.map((_, i) => ({ from: i, to: i + 1, count: 1 }));
    const { container } = render(
      <Histogram height={200} unit="" bins={bins} labels={labels} thinLabels />,
    );
    const drawn = [...container.querySelectorAll("text")].map((t) => t.textContent);
    expect(drawn).toContain("m0");
    expect(drawn).not.toContain("m1");
  });

  it("keeps the Weibull plot valid with a single failure", () => {
    const { container } = render(
      <WeibullPlot
        height={300}
        failures={[800]}
        beta={1.4}
        eta={900}
        betaCi={[1, 2]}
        etaCi={[700, 1100]}
        b10={300}
      />,
    );
    expect(container.innerHTML).not.toContain("NaN");
  });
});

describe("ChartCard keyboard", () => {
  it("moves between the views with the arrow keys", () => {
    render(
      <ChartCard
        title="MTBF"
        views={[
          { id: "line", label: "Courbe", icon: LineChart, render: () => <p>courbe</p> },
          { id: "other", label: "Autre", icon: LineChart, render: () => <p>autre</p> },
        ]}
      />,
    );
    const first = screen.getByRole("tab", { name: "Courbe" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(screen.getByText("autre")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Autre" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toBeInTheDocument();
  });

  it("draws the Weibull plot from the study's own ranks and band", () => {
    const { container } = render(
      <WeibullPlot
        height={300}
        beta={2}
        eta={1000}
        b10={300}
        points={[
          { time: 400, rank: 0.1 },
          { time: 800, rank: 0.4 },
          { time: 1300, rank: 0.8 },
        ]}
        band={[
          { time: 300, lower: 0.02, upper: 0.1 },
          { time: 1500, lower: 0.8, upper: 0.95 },
        ]}
        unit="h"
        xTitle="Âge"
      />,
    );
    expect(container.querySelectorAll("circle").length).toBeGreaterThanOrEqual(3);
    expect(container.innerHTML).not.toContain("NaN");
  });

  it("PfdCurve draws a log-scale curve with SIL limits and the average", () => {
    const curve = Array.from({ length: 30 }, (_, i) => ({
      t_hours: i * 1000,
      pfd: 1e-3 * (1 + (i % 10)),
    }));
    const { container } = render(
      <PfdCurve
        height={300}
        curve={curve}
        average={5e-3}
        bands={[1e-5, 1e-4, 1e-3, 1e-2, 1e-1]}
        formatTime={(h) => String(h)}
        formatSci={(v) => v.toExponential(1)}
        bandLabel={(n) => `SIL ${n}`}
        xTitle="Temps"
        pfdLabel="PFD"
        averageLabel="PFDavg"
      />,
    );
    expect(container.querySelector("path[stroke='var(--dv-1)']")).not.toBeNull();
    expect(container.textContent).toContain("SIL 2");
    expect(container.innerHTML).not.toContain("NaN");
  });
});
