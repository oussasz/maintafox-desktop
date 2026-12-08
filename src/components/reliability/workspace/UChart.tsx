/**
 * The curve of the system's unavailability U(t) = 1 − R(t) over the mission, as a card placed on
 * the canvas: its mean (dashed line), maximum and minimum are the figures of the engine's curve.
 * Without a calculation the card says so; it never draws a made-up curve.
 */
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { HelpHint } from "@/components/ui/help-hint";
import { useFormatters } from "@/hooks/use-formatters";

import { CHART_W } from "./rbd-doc";
import { formatSci, niceTicks, superscript } from "./rbd-format";
import type { CalcResult } from "./rbd-results";

const L = 47;
const R = 13;
const T = 8;
const B = 21;

export function UChart({ calc }: { calc: CalcResult | null }) {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDecimal } = useFormatters();
  const titleId = useId();
  const sci = (v: number) => formatSci(v, (m) => formatDecimal(m, 2));
  const curve = calc?.curve ?? [];
  const stats = calc?.stats ?? null;
  const w = CHART_W - 26;
  const h = 178;
  const pw = w - L - R;
  const ph = h - T - B;
  const mission = calc?.mission ?? 1;
  const ticks = niceTicks((stats?.max ?? 0) * 1.05);
  const X = (hours: number) => L + (pw * hours) / mission;
  const Y = (u: number) => T + ph * (1 - u / ticks.max);
  const path = curve
    .map((p, i) => `${i === 0 ? "M" : "L"}${X(p.t).toFixed(1)} ${Y(p.u).toFixed(1)}`)
    .join("");
  const xTicks = [0, mission / 3, (2 * mission) / 3, mission];
  const label = (v: number) => {
    if (v === 0) return "0";
    return `${formatDecimal(v / 10 ** ticks.exponent, 1)}·10${superscript(ticks.exponent)}`;
  };

  return (
    <section
      aria-labelledby={titleId}
      className="flex h-full flex-col gap-f3 rounded-card border border-surface-border bg-surface-1 p-f13 shadow-card"
    >
      <h3 id={titleId} className="flex items-center gap-f8 whitespace-nowrap text-sm font-bold">
        {t("rams.workspace.chart.title")}
        <HelpHint label={t("rams.workspace.chart.title")}>
          {t("rams.workspace.chart.help")}
        </HelpHint>
      </h3>
      {stats ? (
        <p className="flex h-f21 items-center gap-f8 whitespace-nowrap text-xs text-text-muted">
          <span aria-hidden className="w-f13 shrink-0 border-t-2 border-dashed border-accent" />
          <b className="font-semibold text-tone-attention-fg">
            {t("rams.workspace.chart.mean", { value: sci(stats.mean) })}
          </b>
          <span>{t("rams.workspace.chart.max", { value: sci(stats.max) })}</span>
          <span>{t("rams.workspace.chart.min", { value: sci(stats.min) })}</span>
        </p>
      ) : (
        <p className="h-f21 text-xs text-text-muted">{t("rams.workspace.chart.empty")}</p>
      )}
      <div className="relative min-h-0 flex-1">
        {stats ? (
          <svg
            viewBox={`0 0 ${w} ${h}`}
            className="absolute inset-0 size-full"
            role="img"
            aria-label={t("rams.workspace.chart.title")}
          >
            <rect x={L} y={T} width={pw} height={ph} className="fill-surface-0" />
            {ticks.values.map((v) => (
              <g key={v}>
                <line x1={L} x2={w - R} y1={Y(v)} y2={Y(v)} className="stroke-surface-border" />
                <text
                  x={L - 8}
                  y={Y(v) + 4}
                  textAnchor="end"
                  fontSize={11}
                  className="fill-text-muted"
                >
                  {label(v)}
                </text>
              </g>
            ))}
            {xTicks.map((v, i) => (
              <text
                key={v}
                x={i === 0 ? L : i === 3 ? w - R : X(v)}
                y={h - 4}
                textAnchor={i === 0 ? "start" : i === 3 ? "end" : "middle"}
                fontSize={11}
                className="fill-text-muted"
              >
                {formatNumber(Math.round(v))}
                {i === 3 ? ` ${t("rams.workspace.chart.hoursUnit")}` : ""}
              </text>
            ))}
            <path
              d={path}
              fill="none"
              strokeWidth={1.6}
              strokeLinejoin="round"
              className="stroke-primary"
            />
            <line
              x1={L}
              x2={w - R}
              y1={Y(stats.mean)}
              y2={Y(stats.mean)}
              strokeWidth={1.5}
              strokeDasharray="5 4"
              className="stroke-accent"
            />
          </svg>
        ) : null}
      </div>
    </section>
  );
}
