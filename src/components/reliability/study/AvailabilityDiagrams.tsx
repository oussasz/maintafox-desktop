/**
 * Read-only drawings of the availability models: the Markov state diagram (states on a line by
 * number of failed units, failures above, repairs below) and the Petri net of a redundancy (its
 * fixed places and transitions, with the tokens of the initial marking and the parameters).
 */
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/hooks/use-formatters";
import type { Architecture, MarkovChain } from "@/services/reliability-model-service";

import { failedCount } from "./availability-defaults";

const R = 24;
const GAP = 132;

/** Label of a state: "2 en marche · 0 en panne" for a generated state, the typed label otherwise. */
export function useStateLabel(units: number | null) {
  const { t } = useTranslation("reliability");
  return (id: string, label: string) => {
    const j = failedCount(id);
    return j == null || units == null
      ? label
      : t("rams.availability.markov.stateLabel", { working: units - j, failed: j });
  };
}

export function MarkovStateDiagram({ chain, units }: { chain: MarkovChain; units: number | null }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const marker = useId().replace(/:/g, "");
  const stateLabel = useStateLabel(units);
  const index = new Map(chain.states.map((s, i) => [s.id, i]));
  const width = Math.max(chain.states.length, 2) * GAP;
  const height = 210;
  const cy = height / 2;
  const x = (i: number) => GAP / 2 + i * GAP;
  const rate = (v: number) => `${formatDecimal(v, v >= 0.01 ? 3 : 5)} /h`;
  return (
    <svg
      role="img"
      aria-label={t("rams.availability.markov.diagram")}
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full max-w-[640px]"
    >
      <defs>
        <marker
          id={marker}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" className="fill-text-muted" />
        </marker>
      </defs>
      {chain.transitions.map((tr) => {
        const i = index.get(tr.from);
        const j = index.get(tr.to);
        if (i == null || j == null) return null;
        const forward = j > i;
        const span = Math.abs(j - i);
        const lift = 30 + span * 16;
        const y0 = forward ? cy - R + 6 : cy + R - 6;
        const yc = forward ? cy - R - lift : cy + R + lift;
        const x0 = x(i) + (forward ? 10 : -10);
        const x1 = x(j) + (forward ? -10 : 10);
        const mx = (x0 + x1) / 2;
        return (
          <g key={`${tr.from}-${tr.to}`}>
            <path
              d={`M${x0},${y0} Q${mx},${yc} ${x1},${y0}`}
              fill="none"
              strokeWidth={1.4}
              className={forward ? "stroke-tone-danger-fg" : "stroke-tone-success-fg"}
              markerEnd={`url(#${marker})`}
            />
            <text
              x={mx}
              y={forward ? (y0 + yc) / 2 - 2 : (y0 + yc) / 2 + 10}
              textAnchor="middle"
              className="fill-text-secondary text-[12px]"
            >
              {rate(tr.rate_per_hour)}
            </text>
          </g>
        );
      })}
      {chain.states.map((s, i) => (
        <g key={s.id}>
          <circle
            cx={x(i)}
            cy={cy}
            r={R}
            strokeWidth={1.6}
            className={
              s.up
                ? "fill-tone-success-bg stroke-tone-success-border"
                : "fill-tone-danger-bg stroke-tone-danger-border"
            }
          />
          <text
            x={x(i)}
            y={cy + 4}
            textAnchor="middle"
            className="fill-text-primary text-[12px] font-semibold"
          >
            {failedCount(s.id) ?? i + 1}
          </text>
          <title>{stateLabel(s.id, s.label)}</title>
        </g>
      ))}
    </svg>
  );
}

/** One place of the net: a circle with its tokens (dots up to 4, a number above). */
function Place({
  x,
  y,
  tokens,
  label,
  labelAt = "below",
}: {
  x: number;
  y: number;
  tokens: number;
  label: string;
  /** Where the label goes: under the circle, or over / left of it where an arc passes below. */
  labelAt?: "below" | "above" | "left";
}) {
  const dots = tokens <= 4 ? tokens : 0;
  const offsets: [number, number][] = [
    [-6, -6],
    [6, -6],
    [-6, 6],
    [6, 6],
  ];
  return (
    <g>
      <circle cx={x} cy={y} r={22} strokeWidth={1.6} className="fill-surface-1 stroke-text-muted" />
      {dots === 1 ? <circle cx={x} cy={y} r={4.5} className="fill-text-primary" /> : null}
      {dots > 1
        ? offsets
            .slice(0, dots)
            .map(([dx, dy]) => (
              <circle
                key={`${dx}${dy}`}
                cx={x + dx}
                cy={y + dy}
                r={4}
                className="fill-text-primary"
              />
            ))
        : null}
      {tokens > 4 ? (
        <text x={x} y={y + 4} textAnchor="middle" className="fill-text-primary text-[12px]">
          {tokens}
        </text>
      ) : null}
      <text
        x={labelAt === "left" ? x - 28 : x}
        y={labelAt === "above" ? y - 30 : labelAt === "left" ? y + 4 : y + 38}
        textAnchor={labelAt === "left" ? "end" : "middle"}
        className="fill-text-secondary text-[12px]"
      >
        {label}
      </text>
    </g>
  );
}

/** One transition: a bar, filled when timed, thin and hollow when immediate. */
function Transition({
  x,
  y,
  label,
  timed,
  vertical = true,
  labelRight = false,
  labelBelow = false,
}: {
  x: number;
  y: number;
  label: string;
  timed: boolean;
  vertical?: boolean;
  /** Label beside the bar instead of above it (where an arc leaves the bar's top). */
  labelRight?: boolean;
  /** Label under the bar (where an arc leaves the bar's top). */
  labelBelow?: boolean;
}) {
  const w = vertical ? (timed ? 10 : 4) : 34;
  const h = vertical ? 34 : timed ? 10 : 4;
  return (
    <g>
      <rect
        x={x - w / 2}
        y={y - h / 2}
        width={w}
        height={h}
        strokeWidth={1.2}
        className={
          timed ? "fill-text-primary stroke-text-primary" : "fill-surface-0 stroke-text-primary"
        }
      />
      <text
        x={labelRight ? x + 12 : x}
        y={labelRight ? y + 4 : labelBelow ? y + 32 : vertical ? y - 24 : y - 12}
        textAnchor={labelRight ? "start" : "middle"}
        className="fill-text-secondary text-[12px]"
      >
        {label}
      </text>
    </g>
  );
}

function Arc({ d, marker }: { d: string; marker: string }) {
  return (
    <path
      d={d}
      fill="none"
      strokeWidth={1.2}
      className="stroke-text-muted"
      markerEnd={`url(#${marker})`}
    />
  );
}

/**
 * The redundancy net. Places: running, standby (cold standby only), waiting for a crew, in
 * repair, free crews. Transitions: failure, common cause (when β > 0), start / failed start
 * (cold standby), start of repair, end of repair.
 */
export function PetriNetDiagram({ arch }: { arch: Architecture }) {
  const { t } = useTranslation("reliability");
  const marker = useId().replace(/:/g, "");
  const standby = arch.mode === "standby";
  const running = standby ? arch.required : arch.units;
  const ccf = arch.common_cause_beta > 0;
  const k = (s: string) => t(`rams.availability.petri.net.${s}`);
  // Layout: running (left) → failure → waiting → start repair (← crews) → in repair → end repair
  // back to running (active) or standby (cold standby), standby → start → running.
  const P = {
    run: [70, 110],
    wait: [300, 110],
    rep: [500, 110],
    crews: [400, 225],
    sb: [300, 225],
  } as const;
  return (
    <svg
      role="img"
      aria-label={t("rams.availability.petri.net.title")}
      viewBox="0 0 680 300"
      className="h-auto w-full max-w-[680px]"
    >
      <defs>
        <marker
          id={marker}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" className="fill-text-muted" />
        </marker>
      </defs>
      {/* failure: running → waiting */}
      <Arc d={`M${P.run[0] + 22},${P.run[1]} L178,${P.run[1]}`} marker={marker} />
      <Transition x={185} y={P.run[1]} label={k("failure")} timed />
      <Arc d={`M192,${P.run[1]} L${P.wait[0] - 24},${P.wait[1]}`} marker={marker} />
      {ccf ? (
        <>
          <Arc d={`M${P.run[0] + 14},${P.run[1] - 18} Q130,28 178,40`} marker={marker} />
          <Transition x={185} y={40} label={k("commonCause")} timed />
          <Arc d={`M192,40 Q250,28 ${P.wait[0] - 16},${P.wait[1] - 18}`} marker={marker} />
        </>
      ) : null}
      {/* start of repair: waiting + crew → in repair */}
      <Arc d={`M${P.wait[0] + 22},${P.wait[1]} L394,${P.wait[1]}`} marker={marker} />
      <Transition x={400} y={P.wait[1]} label={k("startRepair")} timed={false} />
      <Arc d={`M${P.crews[0]},${P.crews[1] - 22} L400,${P.wait[1] + 20}`} marker={marker} />
      <Arc d={`M404,${P.wait[1]} L${P.rep[0] - 24},${P.rep[1]}`} marker={marker} />
      {/* end of repair: in repair → running / standby, + crew */}
      <Transition x={570} y={P.rep[1]} label={k("endRepair")} timed labelRight />
      <Arc d={`M${P.rep[0] + 22},${P.rep[1]} L564,${P.rep[1]}`} marker={marker} />
      <Arc
        d={`M570,${P.rep[1] + 18} Q560,${P.crews[1]} ${P.crews[0] + 24},${P.crews[1]}`}
        marker={marker}
      />
      {standby ? (
        <>
          <Arc
            d={`M570,${P.rep[1] + 18} Q575,300 ${P.sb[0] + 14},${P.sb[1] + 18}`}
            marker={marker}
          />
          <Arc d={`M${P.sb[0] - 22},${P.sb[1]} L156,${P.sb[1]}`} marker={marker} />
          <Transition x={150} y={P.sb[1]} label={k("start")} timed={false} labelBelow />
          <Arc d={`M150,${P.sb[1] - 18} L${P.run[0] + 12},${P.run[1] + 22}`} marker={marker} />
          {arch.start_failure > 0 ? (
            <>
              <Transition x={215} y={P.sb[1] - 50} label={k("failedStart")} timed={false} />
              <Arc d={`M${P.sb[0] - 14},${P.sb[1] - 18} L219,${P.sb[1] - 50}`} marker={marker} />
              <Arc
                d={`M218,${P.sb[1] - 68} L${P.wait[0] - 16},${P.wait[1] + 18}`}
                marker={marker}
              />
            </>
          ) : null}
          <Place x={P.sb[0]} y={P.sb[1]} tokens={arch.units - running} label={k("standby")} />
        </>
      ) : (
        <Arc
          d={`M570,${P.rep[1] - 18} Q330,-10 ${P.run[0] + 14},${P.run[1] - 20}`}
          marker={marker}
        />
      )}
      <Place
        x={P.run[0]}
        y={P.run[1]}
        tokens={running}
        label={k("running")}
        labelAt={standby ? "above" : "below"}
      />
      <Place x={P.wait[0]} y={P.wait[1]} tokens={0} label={k("waiting")} />
      <Place x={P.rep[0]} y={P.rep[1]} tokens={0} label={k("inRepair")} />
      <Place
        x={P.crews[0]}
        y={P.crews[1]}
        tokens={arch.crews}
        label={k("crews")}
        labelAt={standby ? "left" : "below"}
      />
    </svg>
  );
}
