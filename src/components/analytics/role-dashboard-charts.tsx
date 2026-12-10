/**
 * Charts of the "Tableaux de bord" role tabs: plain SVG (React owns the DOM), rounded bar ends,
 * one colour per series from the design tokens, and every axis carrying its unit (the tick text
 * or an axis title). Each chart renders nothing but its drawing: the card, title, unit and "?"
 * around it belong to `ChartCard`.
 */
import type { ReactNode } from "react";

import { CHART_COLORS, useContainerSize } from "@/components/charts/chart-utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { HelpHint } from "@/components/ui/help-hint";

/** One colour per series; "Non classé" is always the neutral grey (last). */
export const SERIES_COLORS = [
  CHART_COLORS.primary,
  CHART_COLORS.progress,
  CHART_COLORS.success,
  CHART_COLORS.warning,
  CHART_COLORS.danger,
  CHART_COLORS.neutral,
] as const;

const TICK = "fill-current text-[11px] text-text-muted";
const LABEL = "fill-current text-[11px] text-text-secondary";
const VALUE = "fill-current text-[11px] text-text-primary";

/** Step (1, 2, 2.5, 5, 10 × 10^n) that covers `max` in about four intervals. */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= max) return m * p;
  return 10 * p;
}

/** Path of a bar with a rounded data end (top for columns, right for horizontal bars). */
function roundedTop(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}
function roundedRight(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, h / 2, w);
  return `M${x},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h - rr}Q${x + w},${y + h} ${x + w - rr},${y + h}H${x}Z`;
}

export interface ChartCardProps {
  title: string;
  /** The unit of the figures, next to the title. */
  unit?: string;
  /** The text behind the "?". */
  help: string;
  /** Right of the title (e.g. the metric toggle). */
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
}

export function ChartCard({ title, unit, help, actions, children, testId }: ChartCardProps) {
  return (
    <Card data-testid={testId}>
      <CardHeader className="pb-2">
        <div className="flex min-h-f21 items-center gap-f8">
          <CardTitle className="text-sm font-semibold">{title}</CardTitle>
          {unit ? <span className="text-xs text-text-muted">{unit}</span> : null}
          <span className="ms-auto flex items-center gap-f8">{actions}</span>
          <HelpHint label={title}>{help}</HelpHint>
        </div>
      </CardHeader>
      <CardContent className="pb-4">{children}</CardContent>
    </Card>
  );
}

export function ChartLegend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="mb-f8 flex flex-wrap gap-x-f13 gap-y-f3 text-xs text-text-secondary">
      {items.map((it) => (
        <li key={it.label} className="inline-flex items-center gap-f5">
          <span
            aria-hidden
            className="inline-block h-f8 w-f13 rounded-sm"
            style={{ background: it.color }}
          />
          {it.label}
        </li>
      ))}
    </ul>
  );
}

export function ChartEmpty({ text }: { text: string }) {
  return (
    <div className="flex h-[120px] items-center justify-center text-sm text-text-muted">{text}</div>
  );
}

// ── 100 % stacked bars per month (work mix) ───────────────────────────────────────────────────

export interface StackedRow {
  label: string;
  /** One value per series (same order as the colours). */
  values: number[];
}

export function StackedPercentBars({
  rows,
  unit,
  format,
  ariaLabel,
}: {
  rows: StackedRow[];
  /** Printed after the axis ticks, e.g. "%". */
  unit: string;
  format: (n: number) => string;
  ariaLabel: string;
}) {
  const [ref, size] = useContainerSize<HTMLDivElement>();
  const w = size.width;
  const rh = 26;
  const h = rows.length * rh + 34;
  const L = 56;
  const R = 13;
  const pw = Math.max(0, w - L - R);
  return (
    <div ref={ref} className="w-full">
      {w > 0 ? (
        <svg width={w} height={h} role="img" aria-label={ariaLabel}>
          {[0, 25, 50, 75, 100].map((v) => {
            const x = L + (pw * v) / 100;
            return (
              <g key={v}>
                <line x1={x} x2={x} y1={0} y2={rows.length * rh} stroke="var(--surface-border)" />
                <text
                  x={x}
                  y={rows.length * rh + 18}
                  className={TICK}
                  textAnchor={v === 0 ? "start" : v === 100 ? "end" : "middle"}
                >
                  {format(v)} {unit}
                </text>
              </g>
            );
          })}
          {rows.map((row, i) => {
            const total = row.values.reduce((a, b) => a + b, 0);
            let x = L;
            const y = i * rh + 5;
            const lastIdx = row.values.reduce((acc, v, k) => (v > 0 ? k : acc), -1);
            return (
              <g key={row.label}>
                <text x={L - 8} y={y + 12} className={LABEL} textAnchor="end">
                  {row.label}
                </text>
                {total > 0
                  ? row.values.map((v, k) => {
                      if (v <= 0) return null;
                      const bw = (pw * v) / total;
                      const x0 = x;
                      x += bw;
                      return k === lastIdx ? (
                        <path
                          key={k}
                          d={roundedRight(x0, y, Math.max(bw, 1), rh - 10)}
                          fill={SERIES_COLORS[k] ?? CHART_COLORS.neutral}
                        />
                      ) : (
                        <rect
                          key={k}
                          x={x0}
                          y={y}
                          width={Math.max(bw - 2, 1)}
                          height={rh - 10}
                          fill={SERIES_COLORS[k] ?? CHART_COLORS.neutral}
                        />
                      );
                    })
                  : null}
              </g>
            );
          })}
        </svg>
      ) : null}
    </div>
  );
}

// ── Horizontal bars (bad actors, backlog by team, failure modes) ──────────────────────────────

export interface HBarRow {
  label: string;
  value: number;
  /** Text printed after the bar (value and unit already formatted). */
  text: string;
}

export function HBars({
  rows,
  rowHeight = 26,
  labelWidth = 150,
  ariaLabel,
}: {
  rows: HBarRow[];
  rowHeight?: number;
  labelWidth?: number;
  ariaLabel: string;
}) {
  const [ref, size] = useContainerSize<HTMLDivElement>();
  const w = size.width;
  const h = rows.length * rowHeight + 8;
  const valueRoom = 96;
  const pw = Math.max(0, w - labelWidth - valueRoom);
  const max = Math.max(...rows.map((r) => r.value), 0);
  return (
    <div ref={ref} className="w-full">
      {w > 0 ? (
        <svg width={w} height={h} role="img" aria-label={ariaLabel}>
          {rows.map((r, i) => {
            const y = i * rowHeight + 4;
            const bw = max > 0 ? Math.max(2, (pw * r.value) / max) : 2;
            return (
              <g key={`${r.label}-${i}`}>
                <title>{r.label}</title>
                <text x={0} y={y + rowHeight / 2 + 4} className={LABEL}>
                  {truncate(r.label, Math.floor((labelWidth - 8) / 6.2))}
                </text>
                <path
                  d={roundedRight(labelWidth, y + 5, bw, rowHeight - 10)}
                  fill={CHART_COLORS.primary}
                />
                <text x={labelWidth + bw + 8} y={y + rowHeight / 2 + 4} className={VALUE}>
                  {r.text}
                </text>
              </g>
            );
          })}
        </svg>
      ) : null}
    </div>
  );
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

// ── Columns (stacked per month, or one series) ─────────────────────────────────────────────────

export interface ColumnData {
  label: string;
  /** One value per series, bottom to top. */
  values: number[];
}

export function Columns({
  columns,
  colors,
  yUnit,
  format,
  integers = false,
  showTotals = false,
  height = 200,
  ariaLabel,
}: {
  columns: ColumnData[];
  colors: readonly string[];
  /** Unit of the vertical axis, written at its top. */
  yUnit: string;
  format: (n: number) => string;
  /** Whole-number ticks only (counts). */
  integers?: boolean;
  /** Print the total above each column (single-series count charts). */
  showTotals?: boolean;
  height?: number;
  ariaLabel: string;
}) {
  const [ref, size] = useContainerSize<HTMLDivElement>();
  const w = size.width;
  const L = 48;
  const R = 13;
  const T = 21;
  const B = 29;
  const pw = Math.max(0, w - L - R);
  const ph = height - T - B;
  const totals = columns.map((c) => c.values.reduce((a, b) => a + b, 0));
  const ymax = niceMax(Math.max(...totals, 0));
  // Whole-number ticks: 4 steps when they divide the top (20, 100), else 5 (25, 250), and one
  // per unit under 4.
  const steps = integers ? (ymax < 4 ? ymax : ymax % 4 === 0 ? 4 : 5) : 4;
  const ticks = Array.from({ length: steps + 1 }, (_, i) => (ymax * i) / steps);
  const bw = Math.min(55, (pw / Math.max(columns.length, 1)) * 0.55);
  return (
    <div ref={ref} className="w-full">
      {w > 0 ? (
        <svg width={w} height={height} role="img" aria-label={ariaLabel}>
          {/* From the left edge: a unit longer than the tick column must not be cut. */}
          <text x={0} y={10} className={TICK} textAnchor="start">
            {yUnit}
          </text>
          {ticks.map((v) => {
            const y = T + ph - (ph * v) / ymax;
            return (
              <g key={v}>
                <line x1={L} x2={w - R} y1={y} y2={y} stroke="var(--surface-border)" />
                <text x={L - 8} y={y + 4} className={TICK} textAnchor="end">
                  {format(v)}
                </text>
              </g>
            );
          })}
          {columns.map((c, i) => {
            const cx = L + (pw * (i + 0.5)) / columns.length;
            let y = T + ph;
            const lastIdx = c.values.reduce((acc, v, k) => (v > 0 ? k : acc), -1);
            return (
              <g key={c.label}>
                {c.values.map((v, k) => {
                  if (v <= 0) return null;
                  const bh = (ph * v) / ymax;
                  const top = y - bh;
                  y = top;
                  return k === lastIdx ? (
                    <path
                      key={k}
                      d={roundedTop(cx - bw / 2, top, bw, bh)}
                      fill={colors[k] ?? CHART_COLORS.primary}
                    />
                  ) : (
                    <rect
                      key={k}
                      x={cx - bw / 2}
                      y={top + 2}
                      width={bw}
                      height={Math.max(bh - 2, 0)}
                      fill={colors[k] ?? CHART_COLORS.primary}
                    />
                  );
                })}
                {showTotals ? (
                  <text x={cx} y={y - 6} className={VALUE} textAnchor="middle">
                    {format(totals[i] ?? 0)}
                  </text>
                ) : null}
                <text x={cx} y={height - B + 19} className={TICK} textAnchor="middle">
                  {c.label}
                </text>
              </g>
            );
          })}
          <line x1={L} x2={w - R} y1={T + ph} y2={T + ph} stroke="var(--surface-border)" />
        </svg>
      ) : null}
    </div>
  );
}
