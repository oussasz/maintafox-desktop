/** Shared pieces of the chart system: size hook, number formats, tooltip, empty/loading. */
import "./dv.css";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useLocaleStore } from "@/stores/locale-store";

import { useDvT } from "./use-dv-t";

export const DV = {
  series: ["var(--dv-1)", "var(--dv-2)", "var(--dv-3)", "var(--dv-4)", "var(--dv-5)"],
  hi: "var(--dv-hi)",
  good: "var(--dv-good)",
  bad: "var(--dv-bad)",
  grid: "var(--dv-grid)",
  ink: "var(--text-primary)",
  muted: "var(--text-muted)",
  surface: "var(--surface-1)",
} as const;

/** Numbers follow the active language (separators, grouping), read when the chart draws. */
export const nf = (d = 0) =>
  new Intl.NumberFormat(useLocaleStore.getState().activeLocale || "fr", {
    maximumFractionDigits: d,
  });
export const fmt = (v: number, d = 0) => nf(d).format(v);

/** Width of the parent, kept live; charts draw at that width with a fixed height. */
export function useWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((e) => setW(Math.round(e[0]?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export interface TipState {
  x: number;
  y: number;
  title?: string | undefined;
  rows: { label: string; value: string; color?: string | undefined }[];
}

/** Small floating card; positioned in the chart's own box so it never leaves the card. */
export function Tip({ tip, width }: { tip: TipState | null; width: number }) {
  if (!tip) return null;
  const flip = tip.x > width * 0.62;
  return (
    <div
      className="pointer-events-none absolute z-10 min-w-[120px] rounded-tile border border-surface-border bg-surface-1 px-f13 py-f8 text-[12px] shadow-panel"
      style={{
        left: flip ? undefined : tip.x + 13,
        right: flip ? width - tip.x + 13 : undefined,
        top: Math.max(0, tip.y - 13),
      }}
    >
      {tip.title ? (
        <div className="mb-[3px] font-semibold text-text-primary">{tip.title}</div>
      ) : null}
      {tip.rows.map((r) => (
        <div key={r.label} className="flex items-center gap-f8 text-text-secondary">
          {r.color ? (
            <span className="size-[8px] rounded-full" style={{ background: r.color }} />
          ) : null}
          <span>{r.label}</span>
          <span className="ms-auto ps-f13 font-semibold tabular-nums text-text-primary">
            {r.value}
          </span>
        </div>
      ))}
    </div>
  );
}

export function ChartBox({
  children,
  height,
  tip,
}: {
  children: (w: number) => ReactNode;
  height: number;
  tip: TipState | null;
}) {
  const [ref, w] = useWidth();
  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {w > 0 ? children(w) : null}
      <Tip tip={tip} width={w} />
    </div>
  );
}

export const T_TICK = "fill-current text-[11px] text-text-muted";
export const T_LABEL = "fill-current text-[11px] font-medium text-text-secondary";
export const T_VALUE = "fill-current text-[11px] font-semibold text-text-primary";

/** Nice ticks for a linear scale. */
export function niceTicks(max: number, n = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? p * 10;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.999; v += step) out.push(+v.toFixed(10));
  return out;
}

export function EmptyChart({ text }: { text?: string }) {
  const t = useDvT();
  return (
    <div className="flex h-full min-h-[120px] items-center justify-center gap-f8 rounded-tile border border-dashed border-surface-border text-[12px] text-text-muted">
      <svg width="34" height="21" viewBox="0 0 34 21" fill="none" aria-hidden>
        <path
          d="M2 18 Q9 18 13 11 T 32 4"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray="3 4"
          strokeLinecap="round"
        />
      </svg>
      {text ?? t("dataviz.empty")}
    </div>
  );
}

export function LoadingChart({ height }: { height: number }) {
  return (
    <div className="flex items-end gap-f5 rounded-tile p-f8" style={{ height }} aria-busy>
      {[34, 55, 21, 55, 34, 13, 34, 55].map((h, i) => (
        <span
          key={i}
          className="flex-1 animate-pulse rounded-chip bg-surface-3"
          style={{ height: `${h + 8}%`, animationDelay: `${i * 90}ms` }}
        />
      ))}
    </div>
  );
}

/** Column with rounded data end; the radius never exceeds half the bar so thin or empty bars stay valid. */
export function barPath(x: number, y: number, w: number, base: number, r = 8): string {
  const h = Math.max(0, base - y);
  const rr = Math.max(0, Math.min(r, h, w / 2));
  return `M${x},${base}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${base}Z`;
}
