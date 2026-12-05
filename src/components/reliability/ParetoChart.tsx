/**
 * Pareto of downtime: one bar per equipment (hours stopped), largest first, and the cumulative
 * share of the scope's downtime as a line, with the 80 % mark.
 */
import { useTranslation } from "react-i18next";

import { ChartDataTable } from "@/components/reliability/study/rams-ui";
import { useFormatters } from "@/hooks/use-formatters";

export interface ParetoBar {
  label: string;
  hours: number;
  /** Share of the scope's downtime, 0–1. */
  share: number;
}

const W = 720;
const H = 240;
const PAD = { top: 16, right: 44, bottom: 44, left: 48 };

export function ParetoChart({ bars }: { bars: readonly ParetoBar[] }) {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatPercent } = useFormatters();
  if (bars.length === 0) return null;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const maxH = Math.max(...bars.map((b) => b.hours), 1);
  const step = plotW / bars.length;
  const barW = Math.min(48, step * 0.6);
  let acc = 0;
  const cumulative = bars.map((b) => {
    acc += b.share;
    return Math.min(1, acc);
  });
  const x = (i: number) => PAD.left + step * i + step / 2;
  const yH = (h: number) => PAD.top + plotH - (h / maxH) * plotH;
  const yP = (p: number) => PAD.top + plotH - p * plotH;
  const line = cumulative.map((p, i) => `${i === 0 ? "M" : "L"}${x(i)},${yP(p)}`).join(" ");
  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full max-w-4xl"
        role="img"
        aria-label={t("rams.badActors.paretoLabel")}
      >
        {[0, 0.5, 1].map((p) => (
          <g key={p}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={yP(p)}
              y2={yP(p)}
              className="stroke-surface-border"
              strokeWidth={1}
            />
            <text x={W - PAD.right + 6} y={yP(p) + 4} className="fill-text-muted" fontSize={11}>
              {formatPercent(p * 100)}
            </text>
            <text
              x={PAD.left - 6}
              y={yP(p) + 4}
              textAnchor="end"
              className="fill-text-muted"
              fontSize={11}
            >
              {formatNumber(Math.round(maxH * p))}
            </text>
          </g>
        ))}
        <line
          x1={PAD.left}
          x2={W - PAD.right}
          y1={yP(0.8)}
          y2={yP(0.8)}
          className="stroke-tone-warning-fg"
          strokeDasharray="4 4"
          strokeWidth={1}
        />
        <text
          x={W - PAD.right - 4}
          y={yP(0.8) - 4}
          textAnchor="end"
          className="fill-tone-warning-fg"
          fontSize={11}
        >
          {t("rams.badActors.pareto80")}
        </text>
        {bars.map((b, i) => (
          <g key={`${b.label}-${i}`}>
            <rect
              x={x(i) - barW / 2}
              y={yH(b.hours)}
              width={barW}
              height={Math.max(1, PAD.top + plotH - yH(b.hours))}
              rx={3}
              className="fill-primary"
              opacity={0.85}
            />
            <text
              x={x(i)}
              y={H - PAD.bottom + 16}
              textAnchor="middle"
              className="fill-text-secondary font-mono"
              fontSize={11}
            >
              {b.label}
            </text>
          </g>
        ))}
        <path d={line} fill="none" className="stroke-tone-danger-fg" strokeWidth={2} />
        {cumulative.map((p, i) => (
          <circle key={i} cx={x(i)} cy={yP(p)} r={3} className="fill-tone-danger-fg" />
        ))}
        <text x={PAD.left} y={H - 6} className="fill-text-muted" fontSize={11}>
          {t("rams.badActors.paretoAxis")}
        </text>
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-4 text-xs text-text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary" aria-hidden />
          {t("rams.badActors.legendHours")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 bg-tone-danger-fg" aria-hidden />
          {t("rams.badActors.legendCumulative")}
        </span>
      </figcaption>
      <ChartDataTable
        caption={t("rams.badActors.paretoLabel")}
        headers={[
          t("rams.fleet.colAsset"),
          t("rams.fleet.colDowntime"),
          t("rams.badActors.legendCumulative"),
        ]}
        rows={bars.map((b, i) => [
          b.label,
          formatNumber(Math.round(b.hours)),
          formatPercent((cumulative[i] ?? 0) * 100),
        ])}
      />
    </figure>
  );
}
