/** KPI forms: sparkline with delta, bullet against a target, gauge. One tile, three possible faces. */
import * as d3 from "d3";
import type { ReactNode } from "react";

import { DV, T_TICK, fmt } from "./primitives";
import { useDvT } from "./use-dv-t";

export function Spark({
  values,
  w = 96,
  h = 28,
  color = "var(--dv-1)",
  area = true,
}: {
  values: number[];
  w?: number;
  h?: number;
  color?: string;
  area?: boolean;
}) {
  const x = d3
    .scaleLinear()
    .domain([0, values.length - 1])
    .range([3, w - 5]);
  const y = d3
    .scaleLinear()
    .domain(sparkDomain(values))
    .range([h - 4, 4]);
  const pts = values.map((v, i) => ({ v, i }));
  const line = d3
    .line<{ v: number; i: number }>()
    .x((d) => x(d.i))
    .y((d) => y(d.v))
    .curve(d3.curveMonotoneX);
  const ar = d3
    .area<{ v: number; i: number }>()
    .x((d) => x(d.i))
    .y0(h)
    .y1((d) => y(d.v))
    .curve(d3.curveMonotoneX);
  const last = pts[pts.length - 1];
  return (
    <svg width={w} height={h} aria-hidden>
      {area ? <path d={ar(pts) ?? ""} fill={color} opacity={0.12} /> : null}
      <path d={line(pts) ?? ""} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" />
      {last ? (
        <circle
          cx={x(last.i)}
          cy={y(last.v)}
          r={3.5}
          fill={color}
          stroke={DV.surface}
          strokeWidth={1.5}
        />
      ) : null}
    </svg>
  );
}

function sparkDomain(values: number[]): [number, number] {
  const lo = d3.min(values) ?? 0;
  const hi = d3.max(values) ?? 1;
  return lo === hi ? [lo - 1, hi + 1] : [lo, hi];
}

/** Bullet: value bar over qualitative bands with the target tick. */
export function Bullet({
  value,
  target,
  max,
  bands,
}: {
  value: number;
  target: number;
  max: number;
  bands: number[];
}) {
  const t = useDvT();
  const pct = (v: number) => `${max > 0 ? Math.min(100, Math.max(0, (v / max) * 100)) : 0}%`;
  return (
    <div
      className="relative w-full"
      style={{ height: 13 }}
      role="img"
      aria-label={t("dataviz.valueOfTarget", { value: fmt(value, 1), target: fmt(target, 1) })}
    >
      {bands.map((b, i) => (
        <div
          key={i}
          className="absolute left-0 bg-surface-3"
          style={{
            top: 0,
            bottom: 0,
            width: pct(b),
            opacity: 0.3 + i * 0.22,
            zIndex: 1 + (bands.length - i),
            borderRadius: 13,
          }}
        />
      ))}
      <div
        className="absolute left-0"
        style={{
          top: 3,
          bottom: 3,
          width: pct(value),
          background: "var(--dv-1)",
          zIndex: 10,
          borderRadius: 13,
        }}
      />
      <div
        className="absolute bg-text-primary"
        style={{
          top: -3,
          bottom: -3,
          width: 3,
          left: `calc(${pct(target)} - 1.5px)`,
          zIndex: 11,
          borderRadius: 3,
        }}
      />
    </div>
  );
}

/** Semicircle gauge, 0–100: value arc, target tick, the number in the middle. */
export function Gauge({
  value,
  target,
  unit = "%",
  size = 108,
}: {
  value: number;
  target?: number | undefined;
  unit?: string | undefined;
  size?: number;
}) {
  const t = useDvT();
  const clamp = (v: number) => Math.min(100, Math.max(0, v));
  const r = size / 2 - 8;
  const a = (v: number) => -Math.PI / 2 + (clamp(v) / 100) * Math.PI;
  const arc = d3
    .arc()
    .innerRadius(r - 10)
    .outerRadius(r)
    .cornerRadius(5);
  const col = target !== undefined && value < target ? DV.hi : "var(--dv-1)";
  return (
    <svg
      width={size}
      height={size / 2 + 14}
      role="img"
      aria-label={
        target === undefined
          ? `${fmt(value, 1)} ${unit}`
          : t("dataviz.valueOfTarget", {
              value: `${fmt(value, 1)} ${unit}`,
              target: `${fmt(target, 1)} ${unit}`,
            })
      }
    >
      <g transform={`translate(${size / 2},${size / 2})`}>
        <path
          d={
            arc({
              startAngle: -Math.PI / 2,
              endAngle: Math.PI / 2,
              innerRadius: r - 10,
              outerRadius: r,
            }) ?? ""
          }
          fill="var(--surface-3)"
          opacity={0.6}
        />
        <path
          d={
            arc({
              startAngle: -Math.PI / 2,
              endAngle: a(value),
              innerRadius: r - 10,
              outerRadius: r,
            }) ?? ""
          }
          fill={col}
        />
        {target !== undefined ? (
          <line
            x1={0}
            x2={0}
            y1={-(r - 14)}
            y2={-(r + 3)}
            stroke={DV.ink}
            strokeWidth={2.5}
            strokeLinecap="round"
            transform={`rotate(${(clamp(target) / 100) * 180 - 90})`}
          />
        ) : null}
        <text
          textAnchor="middle"
          y={-2}
          className="fill-current text-[20px] font-semibold text-text-primary"
        >
          {fmt(value, 1)}
          <tspan className={T_TICK}> {unit}</tspan>
        </text>
      </g>
    </svg>
  );
}

export type TileFace = "spark" | "bullet" | "gauge";
export function KpiTile({
  label,
  value,
  unit,
  delta,
  goodWhenUp = true,
  face,
  spark,
  target,
  max = 100,
  bands,
  sub,
}: {
  label: string;
  value: number;
  unit?: string;
  delta?: number;
  goodWhenUp?: boolean;
  face: TileFace;
  spark?: number[];
  target?: number;
  max?: number;
  bands?: number[];
  sub?: ReactNode;
}) {
  const t = useDvT();
  const good = delta === undefined ? true : goodWhenUp ? delta >= 0 : delta <= 0;
  return (
    <div className="flex min-w-0 flex-col gap-f8 rounded-tile border border-surface-border bg-surface-1 p-f13 shadow-card">
      <div className="flex items-center justify-between gap-f8">
        <span className="truncate text-[11px] font-medium uppercase tracking-wide text-text-muted">
          {label}
        </span>
        {delta !== undefined ? (
          <span
            className="flex items-center gap-[3px] text-[12px] font-semibold tabular-nums"
            style={{ color: good ? DV.good : DV.bad }}
          >
            <svg width="9" height="9" viewBox="0 0 9 9" aria-hidden>
              <path d={delta >= 0 ? "M4.5 1 L8 7 H1 Z" : "M4.5 8 L8 2 H1 Z"} fill="currentColor" />
            </svg>
            <span className="sr-only">{delta >= 0 ? t("dataviz.up") : t("dataviz.down")}</span>
            {fmt(Math.abs(delta), 1)}
          </span>
        ) : null}
      </div>
      <div className="flex items-center justify-between" style={{ gap: 8, minHeight: 64 }}>
        {face === "gauge" ? (
          <Gauge value={value} target={target} unit={unit} />
        ) : (
          <div className="text-[26px] font-semibold leading-none text-text-primary">
            {fmt(value, Number.isInteger(value) ? 0 : 1)}
            {unit ? (
              <span className="text-[13px] font-normal text-text-muted" style={{ marginLeft: 5 }}>
                {unit}
              </span>
            ) : null}
          </div>
        )}
        {face === "spark" && spark ? (
          <Spark values={spark} color={good ? "var(--dv-1)" : "var(--dv-2)"} />
        ) : null}
      </div>
      {face === "bullet" && target !== undefined ? (
        <div className="flex flex-col gap-[3px]">
          <Bullet
            value={value}
            target={target}
            max={max}
            bands={bands ?? [max * 0.6, max * 0.85, max]}
          />
          <span className="text-[11px] text-text-muted">
            {t("dataviz.target", {
              value: `${fmt(target, Number.isInteger(target) ? 0 : 1)} ${unit ?? ""}`.trim(),
            })}
          </span>
        </div>
      ) : null}
      {sub ? <div className="mt-auto text-[11px] text-text-muted">{sub}</div> : null}
    </div>
  );
}
