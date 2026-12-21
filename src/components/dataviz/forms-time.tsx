/** Time forms: trend (line / area, bands, thresholds, control limits), 100 % stacked area, timeline. */
import * as d3 from "d3";
import { useState } from "react";

import { ChartBox, DV, EmptyChart, T_LABEL, T_TICK, type TipState, fmt } from "./primitives";
import { useDvT } from "./use-dv-t";

export interface TrendSeries {
  id: string;
  label: string;
  color?: string;
  points: { x: number; y: number }[];
  area?: boolean;
  dash?: boolean;
  step?: boolean;
  /** Uncertainty envelope around this line. */
  band?: { x: number; lo: number; hi: number }[];
}
export interface Threshold {
  y: number;
  label: string;
  tone?: "hi" | "bad" | "muted";
  labelSide?: "start" | "end" | "mid";
}
export interface TrendProps {
  series: TrendSeries[];
  height: number;
  xTicks: { v: number; label: string }[];
  yFormat?: (v: number) => string;
  yDomain?: [number, number];
  thresholds?: Threshold[];
  /** Shaded acceptable zone, e.g. between the control limits. */
  zone?: { y0: number; y1: number };
  /**
   * Mark points failing a rule (outside the limits) in the attention colour, or in the failure
   * colour with "bad". `x` identifies the point when the rule is not only about its value.
   */
  flag?: (y: number, x: number) => boolean | "bad";
  endLabels?: boolean;
  dots?: boolean;
  /** A short label on a data point (the optimum, the worst month). */
  notes?: {
    x: number;
    y: number;
    label: string;
    /** Flag the point itself (a dot with a halo), e.g. the optimum of a curve. */
    dot?: boolean;
    /** Put the label under the point instead of above (two notes close together). */
    below?: boolean;
  }[];
  xTitle?: string;
  unit?: string;
  /** Tooltip heading of a point when the axis only labels some of them (e.g. every other day). */
  xLabel?: (x: number) => string;
}

const toneColor = (t?: string) => (t === "bad" ? DV.bad : t === "muted" ? DV.muted : DV.hi);
const flagColor = (f: boolean | "bad" | undefined) =>
  f === "bad" ? DV.bad : f ? DV.hi : undefined;

export function TrendChart(p: TrendProps) {
  const [tip, setTip] = useState<TipState | null>(null);
  const [hx, setHx] = useState<number | null>(null);
  const fy = p.yFormat ?? ((v: number) => fmt(v));
  return (
    <ChartBox height={p.height} tip={tip}>
      {(w) => {
        const ih = p.height - 36;
        const xs = p.series.flatMap((s) => s.points.map((q) => q.x));
        const ys = p.series.flatMap((s) => [
          ...s.points.map((q) => q.y),
          ...(s.band?.flatMap((b) => [b.lo, b.hi]) ?? []),
        ]);
        const ext = [
          ...ys,
          ...(p.thresholds?.map((t) => t.y) ?? []),
          ...(p.zone ? [p.zone.y0, p.zone.y1] : []),
        ];
        const dom = p.yDomain ?? [Math.min(0, d3.min(ext) ?? 0), d3.max(ext) || 1];
        const y = d3.scaleLinear().domain(dom).nice(4).range([ih, 0]);
        const ticks = y.ticks(4);
        // Long figures (a meter reading) widen the left margin instead of being cut.
        const chars = Math.max(0, ...ticks.map((t) => fy(t).length));
        const m = { l: Math.max(44, Math.ceil(chars * 6.3) + 10), r: p.endLabels ? 96 : 14, t: 10 };
        const iw = w - m.l - m.r;
        const x = d3
          .scaleLinear()
          .domain([d3.min(xs) ?? 0, d3.max(xs) ?? 1])
          .range([0, iw]);
        // End labels sit next to the last point; two lines ending close together push apart (13 px).
        const ends = p.series
          .map((s, k) => ({ k, y: y(s.points[s.points.length - 1]?.y ?? 0) }))
          .sort((a, b) => a.y - b.y);
        const labelY = new Map<number, number>();
        ends.forEach((e, i) => {
          const prev = i > 0 ? labelY.get(ends[i - 1]?.k ?? -1) : undefined;
          labelY.set(e.k, prev === undefined ? e.y : Math.max(e.y, prev + 13));
        });
        const line = (s: TrendSeries) =>
          d3
            .line<{ x: number; y: number }>()
            .x((q) => x(q.x))
            .y((q) => y(q.y))
            .curve(s.step ? d3.curveStepAfter : d3.curveMonotoneX)(s.points) ?? "";
        const area = (s: TrendSeries) =>
          d3
            .area<{ x: number; y: number }>()
            .x((q) => x(q.x))
            .y0(ih)
            .y1((q) => y(q.y))
            .curve(s.step ? d3.curveStepAfter : d3.curveMonotoneX)(s.points) ?? "";
        const move = (e: React.MouseEvent<SVGRectElement>) => {
          const r = e.currentTarget.getBoundingClientRect();
          const mx = e.clientX - r.left;
          const base = p.series[0]?.points ?? [];
          const i = d3.bisector((q: { x: number }) => q.x).center(base, x.invert(mx));
          const px = base[i]?.x;
          if (px === undefined) return;
          setHx(px);
          setTip({
            x: m.l + x(px),
            y: m.t + 8,
            title: p.xLabel?.(px) ?? p.xTicks.find((t) => t.v === px)?.label ?? fmt(px),
            rows: p.series.map((s, k) => ({
              label: s.label,
              color: s.color ?? DV.series[k % DV.series.length],
              value: (() => {
                const v = s.points.find((q) => q.x === px)?.y;
                return v === undefined ? "–" : `${fy(v)}${p.unit ? ` ${p.unit}` : ""}`;
              })(),
            })),
          });
        };
        return (
          <svg
            width={w}
            height={p.height}
            role="img"
            aria-label={p.series.map((s) => s.label).join(", ")}
          >
            <g transform={`translate(${m.l},${m.t})`}>
              {p.zone ? (
                <rect
                  x={0}
                  width={iw}
                  y={y(p.zone.y1)}
                  height={Math.max(0, y(p.zone.y0) - y(p.zone.y1))}
                  rx={5}
                  fill="var(--dv-1)"
                  opacity={0.07}
                />
              ) : null}
              {ticks.map((t) => (
                <g key={t} transform={`translate(0,${y(t)})`}>
                  <line x2={iw} stroke={DV.grid} strokeDasharray="2 4" />
                  <text x={-8} dy="0.32em" textAnchor="end" className={T_TICK}>
                    {fy(t)}
                  </text>
                </g>
              ))}
              {p.xTicks.map((t) => (
                <text
                  key={t.v}
                  x={x(t.v)}
                  y={ih + 18}
                  textAnchor={!p.endLabels && x(t.v) > iw - 24 ? "end" : "middle"}
                  className={T_TICK}
                >
                  {t.label}
                </text>
              ))}
              {p.thresholds?.map((t) => (
                <g key={t.label}>
                  <line
                    x1={0}
                    x2={iw}
                    y1={y(t.y)}
                    y2={y(t.y)}
                    stroke={toneColor(t.tone)}
                    strokeWidth={1.25}
                    strokeDasharray="5 4"
                  />
                  <text
                    x={t.labelSide === "start" ? 6 : t.labelSide === "mid" ? iw * 0.55 : iw - 4}
                    y={y(t.y) - 5}
                    textAnchor={
                      t.labelSide === "start" ? "start" : t.labelSide === "mid" ? "middle" : "end"
                    }
                    className="fill-current text-[11px] font-semibold"
                    style={{ color: toneColor(t.tone) }}
                  >
                    {t.label}
                  </text>
                </g>
              ))}
              {p.series.map((s, k) => {
                const c = s.color ?? DV.series[k % DV.series.length];
                const last = s.points[s.points.length - 1];
                return (
                  <g key={s.id}>
                    {s.band ? (
                      <path
                        d={
                          d3
                            .area<{ x: number; lo: number; hi: number }>()
                            .x((b) => x(b.x))
                            .y0((b) => y(b.lo))
                            .y1((b) => y(b.hi))
                            .curve(d3.curveMonotoneX)(s.band) ?? ""
                        }
                        fill={c}
                        opacity={0.14}
                      />
                    ) : null}
                    {s.area ? <path d={area(s)} fill={c} opacity={0.12} /> : null}
                    <path
                      d={line(s)}
                      fill="none"
                      stroke={c}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={s.dash ? "6 4" : undefined}
                    />
                    {(p.dots || p.flag) &&
                      s.points.map((q) => {
                        const bad = flagColor(p.flag?.(q.y, q.x));
                        return bad ? (
                          <g key={q.x}>
                            <circle cx={x(q.x)} cy={y(q.y)} r={9} fill={bad} opacity={0.18} />
                            <circle
                              cx={x(q.x)}
                              cy={y(q.y)}
                              r={4.5}
                              fill={bad}
                              stroke={DV.surface}
                              strokeWidth={2}
                            />
                          </g>
                        ) : p.dots ? (
                          <circle
                            key={q.x}
                            cx={x(q.x)}
                            cy={y(q.y)}
                            r={3}
                            fill={c}
                            stroke={DV.surface}
                            strokeWidth={1.5}
                          />
                        ) : null;
                      })}
                    {last ? (
                      <circle
                        cx={x(last.x)}
                        cy={y(last.y)}
                        r={4}
                        fill={flagColor(p.flag?.(last.y, last.x)) ?? c}
                        stroke={DV.surface}
                        strokeWidth={2}
                      />
                    ) : null}
                    {p.endLabels && last ? (
                      <text
                        x={x(last.x) + 10}
                        y={labelY.get(k) ?? y(last.y)}
                        dy="0.32em"
                        className={T_LABEL}
                        style={{ color: c }}
                      >
                        {s.label}
                      </text>
                    ) : null}
                  </g>
                );
              })}
              {p.notes?.map((n) => (
                <g key={n.label}>
                  {n.dot ? (
                    <>
                      <circle cx={x(n.x)} cy={y(n.y)} r={9} fill={DV.hi} opacity={0.18} />
                      <circle
                        cx={x(n.x)}
                        cy={y(n.y)}
                        r={4.5}
                        fill={DV.hi}
                        stroke={DV.surface}
                        strokeWidth={2}
                      />
                    </>
                  ) : null}
                  <text
                    x={x(n.x)}
                    y={n.below ? y(n.y) + 24 : y(n.y) - 16}
                    textAnchor="middle"
                    className="fill-current text-[11px] font-semibold"
                    style={{ color: DV.hi }}
                  >
                    {n.label}
                  </text>
                </g>
              ))}
              {hx !== null ? (
                <line
                  x1={x(hx)}
                  x2={x(hx)}
                  y1={0}
                  y2={ih}
                  stroke={DV.muted}
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
              ) : null}
              {hx !== null
                ? p.series.map((s, k) => {
                    const q = s.points.find((z) => z.x === hx);
                    return q ? (
                      <circle
                        key={s.id}
                        cx={x(q.x)}
                        cy={y(q.y)}
                        r={5}
                        fill={s.color ?? DV.series[k % DV.series.length]}
                        stroke={DV.surface}
                        strokeWidth={2}
                      />
                    ) : null;
                  })
                : null}
              <rect
                width={iw}
                height={ih}
                fill="transparent"
                onMouseMove={move}
                onMouseLeave={() => {
                  setTip(null);
                  setHx(null);
                }}
              />
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}

/** 100 % stacked area: how the mix changes over time. Fixed colour per category, 2 px surface gap. */
export function StackedArea({
  months: monthsIn,
  series: seriesIn,
  height,
}: {
  months: string[];
  /** `color` overrides the fixed palette slot (e.g. a neutral grey for "unclassified"). */
  series: { label: string; values: number[]; color?: string }[];
  height: number;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const [hi, setHi] = useState<number | null>(null);
  // One month alone is drawn as a flat band over the whole width (its label once).
  const single = monthsIn.length === 1;
  const months = single ? [monthsIn[0] ?? "", monthsIn[0] ?? ""] : monthsIn;
  const series = single
    ? seriesIn.map((s) => ({ ...s, values: [s.values[0] ?? 0, s.values[0] ?? 0] }))
    : seriesIn;
  const colorOf = (k: number) => series[k]?.color ?? DV.series[k % DV.series.length];
  const m = { l: 40, r: 14, t: 10, b: 26 };
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const ih = height - m.t - m.b;
        const n = months.length;
        if (n < 2 || iw <= 0) return <EmptyChart />;
        const rows = months.map((_, i) => {
          const tot = d3.sum(series, (s) => s.values[i] ?? 0) || 1;
          const o: Record<string, number> = {};
          series.forEach((s) => (o[s.label] = ((s.values[i] ?? 0) / tot) * 100));
          return o;
        });
        const stack = d3.stack<Record<string, number>>().keys(series.map((s) => s.label))(rows);
        const x = d3
          .scaleLinear()
          .domain([0, n - 1])
          .range([0, iw]);
        const y = d3.scaleLinear().domain([0, 100]).range([ih, 0]);
        const ar = d3
          .area<d3.SeriesPoint<Record<string, number>>>()
          .x((_, i) => x(i))
          .y0((d) => y(d[0]))
          .y1((d) => y(d[1]))
          .curve(d3.curveMonotoneX);
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.stacked.aria")}>
            <g transform={`translate(${m.l},${m.t})`}>
              {[0, 25, 50, 75, 100].map((t) => (
                <g key={t} transform={`translate(0,${y(t)})`}>
                  <line x2={iw} stroke={DV.grid} strokeDasharray="2 4" />
                  <text x={-8} dy="0.32em" textAnchor="end" className={T_TICK}>
                    {t} %
                  </text>
                </g>
              ))}
              {stack.map((s, k) => (
                <path
                  key={s.key}
                  d={ar(s) ?? ""}
                  fill={colorOf(k)}
                  opacity={hi === null || hi === k ? 0.92 : 0.35}
                  stroke={DV.surface}
                  strokeWidth={2}
                  onMouseEnter={() => setHi(k)}
                  onMouseLeave={() => {
                    setHi(null);
                    setTip(null);
                  }}
                  onMouseMove={(e) => {
                    const r = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                    if (!r) return;
                    const i = Math.max(
                      0,
                      Math.min(
                        n - 1,
                        Math.round(x(0) + (e.clientX - r.left - m.l) / (iw / (n - 1))),
                      ),
                    );
                    setTip({
                      x: e.clientX - r.left,
                      y: e.clientY - r.top,
                      title: months[i],
                      rows: [
                        {
                          label: s.key,
                          color: colorOf(k),
                          value: `${fmt(rows[i]?.[s.key] ?? 0, 1)} %`,
                        },
                      ],
                    });
                  }}
                />
              ))}
              {months.map((mo, i) =>
                (n - 1 - i) % 2 === 0 && !(single && i === 0) ? (
                  <text
                    key={mo}
                    x={x(i)}
                    y={ih + 18}
                    textAnchor={i === n - 1 ? "end" : "middle"}
                    className={T_TICK}
                  >
                    {mo}
                  </text>
                ) : null,
              )}
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}

export interface GanttRow {
  label: string;
  bars: { from: number; to: number; label: string; tone?: "1" | "2" | "3" | "hi" }[];
}
/** Planning: one row per resource, a bar per job, today line, weekend shading and a load strip. */
export function Gantt({
  rows,
  days,
  today,
  load,
  height,
}: {
  rows: GanttRow[];
  days: { label: string; weekend?: boolean }[];
  today: number;
  load: number[];
  height: number;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const m = { l: 108, r: 14, t: 78, b: 6 };
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const n = days.length;
        if (n === 0 || rows.length === 0 || iw <= 0) return <EmptyChart />;
        const cw = iw / n;
        const rh = (height - m.t - m.b) / rows.length;
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.gantt.aria")}>
            {days.map((d, i) => (
              <g key={i}>
                {d.weekend ? (
                  <rect
                    x={m.l + i * cw}
                    y={0}
                    width={cw}
                    height={height - m.b}
                    fill="var(--surface-2)"
                    opacity={0.8}
                  />
                ) : null}
                <text x={m.l + i * cw + cw / 2} y={14} textAnchor="middle" className={T_TICK}>
                  {d.label}
                </text>
              </g>
            ))}
            {/* load strip: share of capacity, orange above 100 % */}
            {load.map((v, i) => {
              if (v <= 0) return null;
              const hh = Math.max(3, Math.min(26, (v / 130) * 26));
              return (
                <rect
                  key={i}
                  x={m.l + i * cw + 3}
                  y={26 + (26 - hh)}
                  width={cw - 6}
                  height={hh}
                  rx={4}
                  fill={v > 100 ? DV.hi : "var(--dv-1)"}
                  opacity={v > 100 ? 1 : 0.35}
                  onMouseMove={(e) => {
                    const r = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                    if (r)
                      setTip({
                        x: e.clientX - r.left,
                        y: e.clientY - r.top,
                        title: days[i]?.label,
                        rows: [{ label: t("dataviz.load"), value: `${fmt(v, 1)} %` }],
                      });
                  }}
                  onMouseLeave={() => setTip(null)}
                />
              );
            })}
            <line
              x1={m.l + today * cw + cw / 2}
              x2={m.l + today * cw + cw / 2}
              y1={58}
              y2={height - m.b}
              stroke={DV.ink}
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
            <text x={m.l - 12} y={44} textAnchor="end" className={T_TICK}>
              {t("dataviz.load")}
            </text>
            {rows.map((r, ri) => (
              <g key={r.label} transform={`translate(0,${m.t + ri * rh})`}>
                <line x1={0} x2={w - m.r} y1={rh} y2={rh} stroke={DV.grid} strokeDasharray="2 4" />
                <text x={m.l - 12} y={rh / 2} dy="0.32em" textAnchor="end" className={T_LABEL}>
                  {r.label}
                </text>
                {r.bars.map((b) => (
                  <g
                    key={b.label + b.from}
                    onMouseMove={(e) => {
                      const rr = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                      if (rr)
                        setTip({
                          x: e.clientX - rr.left,
                          y: e.clientY - rr.top,
                          title: b.label,
                          rows: [
                            {
                              label: t("dataviz.duration"),
                              value: `${b.to - b.from} ${t("dataviz.dayShort")}`,
                            },
                          ],
                        });
                    }}
                    onMouseLeave={() => setTip(null)}
                  >
                    <rect
                      x={m.l + b.from * cw + 1}
                      y={rh / 2 - 10}
                      width={Math.max(0, (b.to - b.from) * cw - 2)}
                      height={20}
                      rx={8}
                      fill={b.tone === "hi" ? DV.hi : `var(--dv-${b.tone ?? "1"})`}
                    />
                    {(b.to - b.from) * cw > 70 ? (
                      <text
                        x={m.l + b.from * cw + 11}
                        y={rh / 2}
                        dy="0.32em"
                        className="text-[11px] font-medium"
                        fill={b.tone === "hi" || b.tone === "3" ? "#1a1a1a" : "#fff"}
                      >
                        {b.label}
                      </text>
                    ) : null}
                  </g>
                ))}
              </g>
            ))}
          </svg>
        );
      }}
    </ChartBox>
  );
}
