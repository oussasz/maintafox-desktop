/** Ranking, proportion, distribution and matrix forms. */
import * as d3 from "d3";
import { useState } from "react";

import {
  ChartBox,
  DV,
  EmptyChart,
  T_LABEL,
  T_TICK,
  T_VALUE,
  type TipState,
  barPath,
  fmt,
} from "./primitives";
import { useDvT } from "./use-dv-t";

/** Pareto: sorted bars, cumulative line, 80 % rule; the "vital few" are solid, the rest faded. */
/** A category name that fits its slot (about 6 px per character at 11 px); the full name stays in the tooltip. */
function fitLabel(label: string, slot: number): string {
  const max = Math.max(4, Math.floor(slot / 6));
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

export function ParetoPlus({
  items,
  unit,
  height,
  noun,
  valueLabel,
  total: wholeTotal,
}: {
  items: { label: string; value: number }[];
  unit: string;
  height: number;
  noun?: string;
  valueLabel?: string;
  /** Total of ALL items when only the biggest are shown: the cumulative share is taken against it. */
  total?: number;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const m = { l: 44, r: 44, t: 48, b: 28 };
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const ih = height - m.t - m.b;
        const total = wholeTotal ?? d3.sum(items, (d) => d.value);
        let acc = 0;
        const rows = items.map((d) => ({ ...d, cum: total > 0 ? (acc += d.value) / total : 0 }));
        const few = total > 0 ? rows.findIndex((r) => r.cum >= 0.8) + 1 : 0;
        const x = d3
          .scaleBand<string>()
          .domain(rows.map((r) => r.label))
          .range([0, iw])
          .paddingInner(0.28);
        const yv = d3
          .scaleLinear()
          .domain([0, d3.max(rows, (r) => r.value) || 1])
          .nice(4)
          .range([ih, 0]);
        const yp = d3.scaleLinear().domain([0, 1]).range([ih, 0]);
        const cx = (i: number) => (x(rows[i]?.label ?? "") ?? 0) + x.bandwidth() / 2;
        const path =
          d3
            .line<(typeof rows)[number]>()
            .x((_, i) => cx(i))
            .y((r) => yp(r.cum))
            .curve(d3.curveMonotoneX)(rows) ?? "";
        const fewW = (x(rows[few - 1]?.label ?? "") ?? 0) + x.bandwidth();
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.pareto.aria")}>
            <g transform={`translate(${m.l},${m.t})`}>
              {yv.ticks(4).map((t) => (
                <g key={t} transform={`translate(0,${yv(t)})`}>
                  <line x2={iw} stroke={DV.grid} strokeDasharray="2 4" />
                  <text x={-8} dy="0.32em" textAnchor="end" className={T_TICK}>
                    {fmt(t)}
                  </text>
                </g>
              ))}
              {[0, 0.5, 1].map((t) => (
                <text key={t} x={iw + 8} y={yp(t)} dy="0.32em" className={T_TICK}>
                  {t * 100} %
                </text>
              ))}
              {few > 0 ? (
                <>
                  <path
                    d={`M0,-12 V-18 H${fewW} V-12`}
                    fill="none"
                    stroke={DV.hi}
                    strokeWidth={1.5}
                    strokeLinecap="round"
                  />
                  <text
                    x={fewW / 2}
                    y={-24}
                    textAnchor="middle"
                    className="fill-current text-[11px] font-semibold"
                    style={{ color: DV.hi }}
                  >
                    {t("dataviz.pareto.vitalFew", {
                      count: few,
                      noun: noun ?? t("dataviz.pareto.items"),
                    })}
                  </text>
                </>
              ) : null}
              <line
                x1={0}
                x2={iw}
                y1={yp(0.8)}
                y2={yp(0.8)}
                stroke={DV.hi}
                strokeWidth={1.25}
                strokeDasharray="5 4"
              />
              {rows.map((r, i) => (
                <g key={r.label}>
                  <path
                    d={barPath(x(r.label) ?? 0, yv(r.value), x.bandwidth(), ih)}
                    fill="var(--dv-1)"
                    opacity={i < few ? 1 : 0.32}
                    onMouseMove={(e) => {
                      const rr = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                      if (rr)
                        setTip({
                          x: e.clientX - rr.left,
                          y: e.clientY - rr.top,
                          title: r.label,
                          rows: [
                            {
                              label: valueLabel ?? t("dataviz.value"),
                              value: `${fmt(r.value)} ${unit}`,
                            },
                            {
                              label: t("dataviz.pareto.cumulative"),
                              value: `${fmt(r.cum * 100)} %`,
                            },
                          ],
                        });
                    }}
                    onMouseLeave={() => setTip(null)}
                  />
                  <text x={cx(i)} y={ih + 18} textAnchor="middle" className={T_TICK}>
                    {fitLabel(r.label, x.bandwidth())}
                  </text>
                </g>
              ))}
              <path
                d={path}
                fill="none"
                stroke="var(--dv-2)"
                strokeWidth={2}
                strokeLinecap="round"
              />
              {rows.map((r, i) =>
                i === 0 || i === few - 1 || i === rows.length - 1 ? (
                  <circle
                    key={r.label}
                    cx={cx(i)}
                    cy={yp(r.cum)}
                    r={4}
                    fill="var(--dv-2)"
                    stroke={DV.surface}
                    strokeWidth={2}
                  />
                ) : null,
              )}
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}

/** Lollipop: a ranking with the quiet weight of a thin stem, values next to the dot. */
export function Lollipop({
  items,
  unit,
  height,
  highlight = 0,
  format,
}: {
  items: { label: string; value: number; sub?: string }[];
  unit: string;
  height: number;
  highlight?: number;
  /** Full text of a value including its unit (plural forms, thousands); default "12,5 h". */
  format?: (v: number) => string;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const txt = format ?? ((v: number) => `${fmt(v, 1)} ${unit}`);
  // Margins follow the longest name and the longest value text (about 6.3 px per character at 11 px).
  const nameChars = Math.min(34, Math.max(0, ...items.map((d) => d.label.length)));
  // A short note after the value ("avg 3.2 d") is part of the value text.
  const valueText = (d: { value: number; sub?: string }) =>
    d.sub ? `${txt(d.value)} · ${d.sub}` : txt(d.value);
  const valueChars = Math.max(0, ...items.map((d) => valueText(d).length));
  const m = {
    l: Math.min(232, Math.max(96, Math.round(nameChars * 6.3) + 24)),
    r: Math.max(64, Math.round(valueChars * 6.8) + 22),
    t: 4,
    b: 4,
  };
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const rh = (height - m.t - m.b) / items.length;
        const x = d3
          .scaleLinear()
          .domain([0, d3.max(items, (d) => d.value) || 1])
          .range([0, iw]);
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.ranking")}>
            <g transform={`translate(${m.l},${m.t})`}>
              {items.map((d, i) => {
                const hot = i < highlight;
                return (
                  <g
                    key={d.label}
                    transform={`translate(0,${i * rh + rh / 2})`}
                    onMouseMove={(e) => {
                      const r = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                      if (r)
                        setTip({
                          x: e.clientX - r.left,
                          y: e.clientY - r.top,
                          title: d.label,
                          rows: [{ label: t("dataviz.value"), value: valueText(d) }],
                        });
                    }}
                    onMouseLeave={() => setTip(null)}
                  >
                    <rect x={-m.l} y={-rh / 2} width={w} height={rh} fill="transparent" />
                    <line x1={0} x2={iw} stroke={DV.grid} strokeDasharray="2 4" />
                    <text x={-12} dy="0.32em" textAnchor="end" className={T_LABEL}>
                      {d.label.length > 34 ? `${d.label.slice(0, 33)}…` : d.label}
                    </text>
                    <line
                      x1={0}
                      x2={x(d.value)}
                      stroke={hot ? DV.hi : "var(--dv-1)"}
                      strokeWidth={2}
                      strokeLinecap="round"
                    />
                    <circle
                      cx={x(d.value)}
                      r={5.5}
                      fill={hot ? DV.hi : "var(--dv-1)"}
                      stroke={DV.surface}
                      strokeWidth={2}
                    />
                    <text x={x(d.value) + 12} dy="0.32em" className={T_VALUE}>
                      {txt(d.value)}
                      {d.sub ? (
                        <tspan className={T_TICK} dx={6}>
                          {`· ${d.sub}`}
                        </tspan>
                      ) : null}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}

/** Donut — only for 2 to 5 parts of one whole; the centre carries the total, labels are direct. */
export function Donut({
  parts,
  centre,
  unit,
  height,
}: {
  parts: { label: string; value: number }[];
  centre: string;
  unit?: string;
  height: number;
}) {
  const t = useDvT();
  const [hi, setHi] = useState<number | null>(null);
  const total = d3.sum(parts, (p) => p.value);
  const share = (v: number) => (total > 0 ? v / total : 0);
  const r = height / 2 - 6;
  const arcs = d3
    .pie<{ label: string; value: number }>()
    .value((d) => d.value)
    .padAngle(0.03)
    .sort(null)(parts);
  const arc = d3
    .arc<d3.PieArcDatum<{ label: string; value: number }>>()
    .innerRadius(r * 0.68)
    .outerRadius(r)
    .cornerRadius(5);
  return (
    <div className="flex h-full items-center gap-f34">
      <svg
        width={height}
        height={height}
        className="shrink-0"
        role="img"
        aria-label={t("dataviz.share")}
      >
        <g transform={`translate(${height / 2},${height / 2})`}>
          {arcs.map((a, i) => (
            <path
              key={a.data.label}
              d={arc(a) ?? ""}
              fill={DV.series[i % DV.series.length]}
              opacity={hi === null || hi === i ? 1 : 0.35}
              onMouseEnter={() => setHi(i)}
              onMouseLeave={() => setHi(null)}
            />
          ))}
          <text
            textAnchor="middle"
            dy="-0.1em"
            className="fill-current text-[26px] font-semibold text-text-primary"
          >
            {hi === null ? centre : fmt(share(parts[hi]?.value ?? 0) * 100) + " %"}
          </text>
          <text textAnchor="middle" dy="1.7em" className={T_TICK}>
            {hi === null ? unit : parts[hi]?.label}
          </text>
        </g>
      </svg>
      <ul className="flex flex-1 flex-col gap-f8 text-[12px]">
        {parts.map((p, i) => (
          <li
            key={p.label}
            className="flex items-center gap-f8"
            onMouseEnter={() => setHi(i)}
            onMouseLeave={() => setHi(null)}
          >
            <span
              className="size-f8 rounded-full"
              style={{ background: DV.series[i % DV.series.length] }}
            />
            <span className="text-text-secondary">{p.label}</span>
            <span className="ms-auto font-semibold tabular-nums text-text-primary">
              {fmt(share(p.value) * 100)} %
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Matrix heatmap: one hue, light to dark; value on hover; rounded cells with a 3 px gap. */
export function Heatmap({
  rows,
  cols,
  values,
  unit,
  height,
  colEvery = 1,
  zeroLabel = "0",
  hotAbove,
  hotLabel,
  valueSuffix = "",
  hot: hotCells,
  details,
  cellValue,
  max: maxValue,
  bad,
  bare,
}: {
  rows: string[];
  cols: string[];
  values: number[][];
  unit: string;
  height: number;
  colEvery?: number;
  zeroLabel?: string;
  hotAbove?: number;
  hotLabel?: string;
  valueSuffix?: string;
  /** Cells to flag in the attention colour, one by one (overrides `hotAbove`: e.g. a different capacity per day). */
  hot?: boolean[][];
  /** Extra tooltip lines per cell (same shape as `values`). */
  details?: (string | undefined)[][];
  /** Tooltip text of a cell instead of its number (states rather than quantities). */
  cellValue?: string[][];
  /** The value drawn darkest, when the largest one present must not set it. */
  max?: number;
  /** Cells in the critical colour, ahead of `hot`. */
  bad?: boolean[][];
  /**
   * Cells only, edge to edge: the caller draws the row and column names (to keep them in view).
   * The cell text is then the browser's own tooltip, which cannot widen the caller's scroll box.
   */
  bare?: boolean;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  // The row names set the left margin (about 6.3 px a character at 11 px), never below 128.
  const nameChars = Math.min(30, Math.max(0, ...rows.map((r) => r.length)));
  const m = bare
    ? { l: 0, r: 0, t: 0, b: 0 }
    : { l: Math.max(128, Math.round(nameChars * 6.3) + 24), r: 14, t: 6, b: 40 };
  const max = maxValue ?? (hotCells ? undefined : hotAbove) ?? d3.max(values.flat()) ?? 1;
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const ih = height - m.t - m.b;
        if (cols.length === 0 || rows.length === 0 || iw <= 0) return <EmptyChart />;
        const cw = iw / cols.length;
        const rh = ih / rows.length;
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.heatmap")}>
            <g transform={`translate(${m.l},${m.t})`}>
              {rows.map((r, i) => (
                <g key={r}>
                  {bare ? null : (
                    <text
                      x={-10}
                      y={i * rh + rh / 2}
                      dy="0.32em"
                      textAnchor="end"
                      className={T_LABEL}
                    >
                      {r}
                    </text>
                  )}
                  {cols.map((c, j) => {
                    const v = values[i]?.[j] ?? 0;
                    const k = Math.min(1, v / max);
                    const hot = hotCells
                      ? Boolean(hotCells[i]?.[j])
                      : hotAbove !== undefined && v > hotAbove;
                    const text =
                      cellValue?.[i]?.[j] ?? (v === 0 ? zeroLabel : fmt(v) + valueSuffix);
                    return (
                      <rect
                        key={c}
                        x={j * cw + 1.5}
                        y={i * rh + 1.5}
                        width={cw - 3}
                        height={rh - 3}
                        rx={5}
                        fill={
                          bad?.[i]?.[j]
                            ? DV.bad
                            : hot
                              ? DV.hi
                              : v === 0
                                ? "var(--surface-2)"
                                : `color-mix(in srgb, var(--dv-1) ${Math.round(14 + k * 86)}%, var(--surface-1))`
                        }
                        onMouseMove={(e) => {
                          if (bare) return;
                          const rr = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                          if (rr)
                            setTip({
                              x: e.clientX - rr.left,
                              y: e.clientY - rr.top,
                              title: `${r} · ${c}`,
                              rows: [
                                { label: unit, value: text },
                                ...(details?.[i]?.[j]
                                  ? [{ label: details[i]?.[j] as string, value: "" }]
                                  : []),
                              ],
                            });
                        }}
                        onMouseLeave={() => setTip(null)}
                      >
                        {bare ? (
                          <title>
                            {[`${r} · ${c}`, `${unit}: ${text}`, details?.[i]?.[j]]
                              .filter(Boolean)
                              .join("\n")}
                          </title>
                        ) : null}
                      </rect>
                    );
                  })}
                </g>
              ))}
              {cols.map((c, j) =>
                !bare && j % colEvery === 0 ? (
                  <text
                    key={c}
                    x={j * cw + cw / 2}
                    y={ih + 16}
                    textAnchor="middle"
                    className={T_TICK}
                  >
                    {c}
                  </text>
                ) : null,
              )}
              <g
                display={bare ? "none" : undefined}
                transform={`translate(${iw - (hotLabel ? 290 : 150)},${ih + 26})`}
              >
                <text x={-6} y={8} textAnchor="end" className={T_TICK}>
                  {t("dataviz.less")}
                </text>
                {[0.1, 0.3, 0.5, 0.7, 0.9].map((k, i) => (
                  <rect
                    key={k}
                    x={i * 20}
                    width={18}
                    height={10}
                    rx={3}
                    fill={`color-mix(in srgb, var(--dv-1) ${Math.round(14 + k * 86)}%, var(--surface-1))`}
                  />
                ))}
                <text x={106} y={8} className={T_TICK}>
                  {t("dataviz.more")}
                </text>
                {hotLabel ? (
                  <g>
                    <rect x={146} width={18} height={10} rx={3} fill={DV.hi} />
                    <text x={170} y={8} className={T_TICK}>
                      {hotLabel}
                    </text>
                  </g>
                ) : null}
              </g>
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}

/** Histogram: the shape of a distribution, with its median/mean marked and an optional fit curve. */
export function Histogram({
  bins,
  markers,
  curve,
  unit,
  height,
  labels,
  countLabel,
  format,
  thinLabels = false,
}: {
  labels?: string[];
  countLabel?: string;
  /** For measured quantities: text of a value (tooltip and axis), which may then have decimals. */
  format?: (v: number) => string;
  /** Labels of a sequence (months): write every n-th one when they would overlap. */
  thinLabels?: boolean;
  bins: { from: number; to: number; count: number; hot?: boolean }[];
  markers?: { x: number; label: string; tone?: "hi" | "ink" }[];
  curve?: { x: number; y: number }[];
  unit: string;
  height: number;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const text = format ?? ((v: number) => fmt(v));
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const top = d3.max(bins, (b) => b.count) || 1;
        // Long figures widen the left margin instead of being cut.
        const chars = Math.max(0, ...d3.ticks(0, top, 4).map((v) => text(v).length));
        const m = { l: Math.max(40, Math.ceil(chars * 6.3) + 10), r: 14, t: 22, b: 40 };
        const iw = w - m.l - m.r;
        const ih = height - m.t - m.b;
        const x = d3
          .scaleLinear()
          .domain([bins[0]?.from ?? 0, bins[bins.length - 1]?.to ?? 1])
          .range([0, iw]);
        const y = d3.scaleLinear().domain([0, top]).nice(4).range([ih, 0]);
        // About 64 px for a label such as "sept. 2026".
        const every = thinLabels ? Math.max(1, Math.ceil((bins.length * 64) / iw)) : 1;
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.histogram")}>
            <g transform={`translate(${m.l},${m.t})`}>
              {y
                .ticks(4)
                .filter((v) => format !== undefined || Number.isInteger(v))
                .map((t) => (
                  <g key={t} transform={`translate(0,${y(t)})`}>
                    <line x2={iw} stroke={DV.grid} strokeDasharray="2 4" />
                    <text x={-8} dy="0.32em" textAnchor="end" className={T_TICK}>
                      {text(t)}
                    </text>
                  </g>
                ))}
              {bins.map((b, bi) => {
                const bx = x(b.from) + 1;
                const bw = x(b.to) - x(b.from) - 2;
                const by = y(b.count);
                return (
                  <g key={b.from}>
                    <path
                      d={barPath(bx, by, Math.max(1, bw), ih)}
                      fill={b.hot ? DV.hi : "var(--dv-1)"}
                      opacity={b.hot ? 1 : 0.85}
                      onMouseMove={(e) => {
                        const r = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                        if (r)
                          setTip({
                            x: e.clientX - r.left,
                            y: e.clientY - r.top,
                            title: labels?.[bi] ?? `${fmt(b.from)} – ${fmt(b.to)} ${unit}`,
                            rows: [
                              { label: countLabel ?? t("dataviz.count"), value: text(b.count) },
                            ],
                          });
                      }}
                      onMouseLeave={() => setTip(null)}
                    />
                  </g>
                );
              })}
              {curve ? (
                <path
                  d={
                    d3
                      .line<{ x: number; y: number }>()
                      .x((q) => x(q.x))
                      .y((q) => y(q.y))
                      .curve(d3.curveBasis)(curve) ?? ""
                  }
                  fill="none"
                  stroke="var(--dv-2)"
                  strokeWidth={2}
                />
              ) : null}
              {labels
                ? bins.map((b, i) =>
                    i % every === 0 ? (
                      <text
                        key={b.from}
                        x={(x(b.from) + x(b.to)) / 2}
                        y={ih + 16}
                        textAnchor="middle"
                        className={T_TICK}
                      >
                        {labels[i]}
                      </text>
                    ) : null,
                  )
                : x.ticks(6).map((t) => (
                    <text key={t} x={x(t)} y={ih + 16} textAnchor="middle" className={T_TICK}>
                      {fmt(t)}
                    </text>
                  ))}
              {labels ? null : (
                <text x={iw} y={ih + 34} textAnchor="end" className={T_TICK}>
                  {unit}
                </text>
              )}
              {markers?.map((mk) => (
                <g key={mk.label}>
                  <line
                    x1={x(mk.x)}
                    x2={x(mk.x)}
                    y1={-8}
                    y2={ih}
                    stroke={mk.tone === "hi" ? DV.hi : DV.ink}
                    strokeWidth={1.5}
                    strokeDasharray="5 4"
                  />
                  <text
                    x={x(mk.x) + (x(mk.x) > iw * 0.6 ? -6 : 6)}
                    y={-10}
                    textAnchor={x(mk.x) > iw * 0.6 ? "end" : "start"}
                    className="fill-current text-[11px] font-semibold"
                    style={{ color: mk.tone === "hi" ? DV.hi : DV.ink }}
                  >
                    {mk.label}
                  </text>
                </g>
              ))}
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}

export interface QPoint {
  label: string;
  x: number;
  y: number;
  r: number;
}
/** Quadrant scatter: two measures + a third as bubble size; the bad corner is named, the rest quiet. */
export function Quadrant({
  points,
  xTitle,
  yTitle,
  rTitle,
  height,
  label = 5,
  zoneLabel,
}: {
  zoneLabel?: string;
  points: QPoint[];
  xTitle: string;
  yTitle: string;
  rTitle: string;
  height: number;
  label?: number;
}) {
  const t = useDvT();
  const [tip, setTip] = useState<TipState | null>(null);
  const m = { l: 48, r: 18, t: 30, b: 38 };
  return (
    <ChartBox height={height} tip={tip}>
      {(w) => {
        const iw = w - m.l - m.r;
        const ih = height - m.t - m.b;
        const x = d3
          .scaleLinear()
          .domain([0, (d3.max(points, (p) => p.x) || 1) * 1.05])
          .nice()
          .range([0, iw]);
        const y = d3
          .scaleLinear()
          .domain([0, (d3.max(points, (p) => p.y) || 1) * 1.32])
          .nice()
          .range([ih, 0]);
        const rs = d3
          .scaleSqrt()
          .domain([0, d3.max(points, (p) => p.r) || 1])
          .range([4, 15]);
        const mx = d3.median(points, (p) => p.x) ?? 0;
        const my = d3.median(points, (p) => p.y) ?? 0;
        const top = [...points]
          .sort((a, b) => b.r - a.r)
          .slice(0, label)
          .sort((a, b) => a.x - b.x)
          .map((p) => p.label);
        return (
          <svg width={w} height={height} role="img" aria-label={t("dataviz.quadrant.aria")}>
            <g transform={`translate(${m.l},${m.t})`}>
              <rect x={0} y={0} width={x(mx)} height={y(my)} rx={13} fill={DV.hi} opacity={0.08} />
              <text
                x={10}
                y={18}
                className="fill-current text-[11px] font-semibold"
                style={{ color: DV.hi }}
              >
                {zoneLabel ?? t("dataviz.quadrant.zone")}
              </text>
              {y.ticks(4).map((t) => (
                <g key={t} transform={`translate(0,${y(t)})`}>
                  <line x2={iw} stroke={DV.grid} strokeDasharray="2 4" />
                  <text x={-8} dy="0.32em" textAnchor="end" className={T_TICK}>
                    {fmt(t)}
                  </text>
                </g>
              ))}
              {x.ticks(5).map((t) => (
                <text key={t} x={x(t)} y={ih + 16} textAnchor="middle" className={T_TICK}>
                  {fmt(t)}
                </text>
              ))}
              <line x1={x(mx)} x2={x(mx)} y1={0} y2={ih} stroke={DV.muted} strokeDasharray="3 4" />
              <line x1={0} x2={iw} y1={y(my)} y2={y(my)} stroke={DV.muted} strokeDasharray="3 4" />
              <text x={iw} y={ih + 34} textAnchor="end" className={T_TICK}>
                {xTitle} →
              </text>
              <text x={-m.l + 4} y={-16} className={T_TICK}>
                ↑ {yTitle}
              </text>
              {points.map((p) => {
                const bad = p.x < mx && p.y > my;
                return (
                  <g
                    key={p.label}
                    onMouseMove={(e) => {
                      const rr = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                      if (rr)
                        setTip({
                          x: e.clientX - rr.left,
                          y: e.clientY - rr.top,
                          title: p.label,
                          rows: [
                            { label: xTitle, value: fmt(p.x) },
                            { label: yTitle, value: fmt(p.y, 1) },
                            { label: rTitle, value: fmt(p.r) },
                          ],
                        });
                    }}
                    onMouseLeave={() => setTip(null)}
                  >
                    <circle
                      cx={x(p.x)}
                      cy={y(p.y)}
                      r={rs(p.r)}
                      fill={bad ? DV.hi : "var(--dv-1)"}
                      opacity={0.75}
                      stroke={DV.surface}
                      strokeWidth={2}
                    />
                  </g>
                );
              })}
              {points
                .filter((p) => top.includes(p.label))
                .sort((a, b) => a.x - b.x)
                .map((p, idx, arr) => {
                  const up = p.y > my;
                  const k = arr.slice(0, idx).filter((q) => q.y > my).length;
                  const anchor = !up ? "middle" : k % 2 === 0 ? "end" : "start";
                  const dx = !up ? 0 : k % 2 === 0 ? -3 : 3;
                  return (
                    <text
                      key={p.label}
                      x={x(p.x) + dx}
                      y={y(p.y) + (up ? -rs(p.r) - 6 : rs(p.r) + 13)}
                      textAnchor={anchor}
                      className={T_LABEL}
                      style={{
                        paintOrder: "stroke",
                        stroke: DV.surface,
                        strokeWidth: 4,
                        strokeLinejoin: "round",
                      }}
                    >
                      {p.label}
                    </text>
                  );
                })}
            </g>
          </svg>
        );
      }}
    </ChartBox>
  );
}
