/** Reliability forms: Weibull probability plot, bathtub (hazard) curve, survival curve. */
import * as d3 from "d3";
import { useState } from "react";

import { ChartBox, DV, T_LABEL, T_TICK, type TipState, fmt } from "./primitives";
import { useDvT } from "./use-dv-t";

const PROBS = [0.01, 0.05, 0.1, 0.2, 0.3, 0.5, 0.632, 0.8, 0.9, 0.99];
const wy = (F: number) => Math.log(-Math.log(1 - F));
const wTicks = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

export interface WeibullProps {
  beta: number;
  eta: number;
  /** 90 % bounds of the two parameters; the envelope of their four lines is drawn as the band. */
  betaCi: [number, number];
  etaCi: [number, number];
  failures: number[];
  b10: number;
  height: number;
}
/** Weibull probability plot: straight line on log–log axes, confidence fan, B10 and η marked. */
export function WeibullPlot(p: WeibullProps) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const m = { l: 54, r: 18, t: 14, b: 40 };
  const sorted = [...p.failures].sort((a, b) => a - b);
  const n = sorted.length;
  const pts = sorted.map((t, i) => ({ t, F: (i + 1 - 0.3) / (n + 0.4) }));
  return (
    <ChartBox height={p.height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const ih = p.height - m.t - m.b;
        const x = d3.scaleLog().domain([100, 5000]).range([0, iw]);
        const y = d3
          .scaleLinear()
          .domain([wy(0.01), wy(0.99)])
          .range([ih, 0]);
        const lineAt = (b: number, e: number, t: number) => b * (Math.log(t) - Math.log(e));
        const xs = d3.range(0, 41).map((i) => 100 * Math.pow(50, i / 40));
        const corners = [
          [p.betaCi[0], p.etaCi[0]],
          [p.betaCi[0], p.etaCi[1]],
          [p.betaCi[1], p.etaCi[0]],
          [p.betaCi[1], p.etaCi[1]],
        ] as const;
        const band = xs.map((t) => {
          const vs = corners.map(([b, e]) => lineAt(b, e, t));
          return { t, lo: Math.min(...vs), hi: Math.max(...vs) };
        });
        const clampY = (v: number) =>
          Math.max(y.domain()[0] ?? -5, Math.min(y.domain()[1] ?? 2, v));
        const bandPath =
          d3
            .area<(typeof band)[number]>()
            .x((d) => x(d.t))
            .y0((d) => y(clampY(d.lo)))
            .y1((d) => y(clampY(d.hi)))(band) ?? "";
        const fit = xs
          .map((t) => ({ t, v: lineAt(p.beta, p.eta, t) }))
          .filter((d) => d.v >= (y.domain()[0] ?? -5) && d.v <= (y.domain()[1] ?? 2));
        return (
          <svg width={w} height={p.height} role="img" aria-label={t("dataviz.weibull.aria")}>
            <g transform={`translate(${m.l},${m.t})`}>
              {PROBS.map((F) => (
                <g key={F} transform={`translate(0,${y(wy(F))})`}>
                  <line x2={iw} stroke={DV.grid} strokeDasharray="2 4" />
                  <text x={-8} dy="0.32em" textAnchor="end" className={T_TICK}>
                    {F === 0.632 ? "63,2" : fmt(F * 100)} %
                  </text>
                </g>
              ))}
              {wTicks
                .filter((t) => t >= 100 && t <= 5000)
                .map((t) => (
                  <g key={t} transform={`translate(${x(t)},0)`}>
                    <line y2={ih} stroke={DV.grid} strokeDasharray="2 4" />
                    <text y={ih + 16} textAnchor="middle" className={T_TICK}>
                      {fmt(t)}
                    </text>
                  </g>
                ))}
              <text x={iw} y={ih + 34} textAnchor="end" className={T_TICK}>
                {t("dataviz.weibull.xTitle")}
              </text>
              <path d={bandPath} fill="var(--dv-1)" opacity={0.12} />
              <path
                d={
                  d3
                    .line<(typeof fit)[number]>()
                    .x((d) => x(d.t))
                    .y((d) => y(d.v))(fit) ?? ""
                }
                fill="none"
                stroke="var(--dv-1)"
                strokeWidth={2}
                strokeLinecap="round"
              />
              {/* η: where 63,2 % have failed */}
              <line
                x1={x(p.eta)}
                x2={x(p.eta)}
                y1={y(0)}
                y2={ih}
                stroke={DV.ink}
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
              <text x={x(p.eta) + 6} y={ih - 8} className={T_LABEL}>
                η = {fmt(p.eta)} h
              </text>
              {/* B10: age by which 10 % have failed */}
              <line
                x1={0}
                x2={x(p.b10)}
                y1={y(wy(0.1))}
                y2={y(wy(0.1))}
                stroke={DV.hi}
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
              <line
                x1={x(p.b10)}
                x2={x(p.b10)}
                y1={y(wy(0.1))}
                y2={ih}
                stroke={DV.hi}
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
              <circle
                cx={x(p.b10)}
                cy={y(wy(0.1))}
                r={5}
                fill={DV.hi}
                stroke={DV.surface}
                strokeWidth={2}
              />
              <text
                x={x(p.b10) - 8}
                y={y(wy(0.1)) - 8}
                textAnchor="end"
                className="fill-current text-[11px] font-semibold"
                style={{ color: DV.hi }}
              >
                B10 = {fmt(p.b10)} h
              </text>
              {pts.map((q) => (
                <circle
                  key={q.t}
                  cx={x(q.t)}
                  cy={y(wy(q.F))}
                  r={4.5}
                  fill={DV.surface}
                  stroke="var(--dv-1)"
                  strokeWidth={2}
                  onMouseMove={(e) => {
                    const r = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                    if (r)
                      setTip({
                        x: e.clientX - r.left,
                        y: e.clientY - r.top,
                        title: t("dataviz.weibull.failure"),
                        rows: [
                          { label: t("dataviz.age"), value: `${fmt(q.t)} h` },
                          { label: t("dataviz.weibull.cdf"), value: `${fmt(q.F * 100, 1)} %` },
                        ],
                      });
                  }}
                  onMouseLeave={() => setTip(null)}
                />
              ))}
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}

/** Bathtub curve: the three life phases of a failure rate, with where this equipment stands now. */
export function Bathtub({
  height,
  nowAt,
  nowLabel,
}: {
  height: number;
  nowAt: number;
  nowLabel: string;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const m = { l: 14, r: 14, t: 34, b: 40 };
  const h = (t: number) =>
    0.55 + 4.2 * Math.exp(-t / 160) + 0.0000011 * Math.max(0, t - 900) ** 2 * (t > 900 ? 1 : 0);
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const ih = height - m.t - m.b;
        const x = d3.scaleLinear().domain([0, 3500]).range([0, iw]);
        const y = d3
          .scaleLinear()
          .domain([0, h(3500) * 1.04])
          .range([ih, 0]);
        const pts = d3.range(0, 3501, 25).map((t) => ({ t, v: h(t) }));
        const zones = [
          {
            a: 0,
            b: 450,
            label: t("dataviz.bathtub.early"),
            sub: "β < 1",
            tone: "var(--tone-info-bg)",
          },
          {
            a: 450,
            b: 1500,
            label: t("dataviz.bathtub.useful"),
            sub: "β ≈ 1",
            tone: "var(--tone-success-bg)",
          },
          {
            a: 1500,
            b: 3500,
            label: t("dataviz.bathtub.wearout"),
            sub: "β > 1",
            tone: "var(--tone-attention-bg)",
          },
        ];
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.bathtub.aria")}>
            <g transform={`translate(${m.l},${m.t})`}>
              {zones.map((z) => (
                <g key={z.label}>
                  <rect
                    x={x(z.a)}
                    width={x(z.b) - x(z.a)}
                    height={ih}
                    rx={13}
                    fill={z.tone}
                    opacity={0.9}
                  />
                  <text x={(x(z.a) + x(z.b)) / 2} y={-14} textAnchor="middle" className={T_LABEL}>
                    {z.label} <tspan className={T_TICK}>{z.sub}</tspan>
                  </text>
                </g>
              ))}
              <path
                d={
                  d3
                    .line<{ t: number; v: number }>()
                    .x((d) => x(d.t))
                    .y((d) => y(d.v))
                    .curve(d3.curveBasis)(pts) ?? ""
                }
                fill="none"
                stroke="var(--dv-1)"
                strokeWidth={2.5}
                strokeLinecap="round"
              />
              <line
                x1={x(nowAt)}
                x2={x(nowAt)}
                y1={y(h(nowAt))}
                y2={ih}
                stroke={DV.hi}
                strokeWidth={1.5}
                strokeDasharray="4 4"
              />
              <circle
                cx={x(nowAt)}
                cy={y(h(nowAt))}
                r={6}
                fill={DV.hi}
                stroke={DV.surface}
                strokeWidth={2.5}
              />
              <text
                x={x(nowAt) - 12}
                y={y(h(nowAt)) - 4}
                textAnchor="end"
                className="fill-current text-[11px] font-semibold"
                style={{ color: DV.hi }}
              >
                {nowLabel}
              </text>
              {x.ticks(7).map((t) => (
                <text key={t} x={x(t)} y={ih + 18} textAnchor="middle" className={T_TICK}>
                  {fmt(t)}
                </text>
              ))}
              <text x={iw / 2} y={ih + 36} textAnchor="middle" className={T_TICK}>
                {t("dataviz.ageHours")}
              </text>
              <rect
                width={iw}
                height={ih}
                fill="transparent"
                onMouseMove={(e) => {
                  const r = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                  if (!r) return;
                  const age = Math.max(0, Math.min(3500, x.invert(e.clientX - r.left - m.l)));
                  setTip({
                    x: e.clientX - r.left,
                    y: e.clientY - r.top,
                    title: `${fmt(age)} h`,
                    rows: [{ label: t("dataviz.hazardRate"), value: `${fmt(h(age), 2)} /1000 h` }],
                  });
                }}
                onMouseLeave={() => setTip(null)}
              />
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}
