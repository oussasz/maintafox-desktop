/**
 * The shared `Heatmap` for people × qualifications, with the person and qualification names drawn
 * beside and above it so they stay in view while the card scrolls either way.
 */

import { Heatmap } from "@/components/dataviz";
import { useWidth } from "@/components/dataviz/primitives";
import { uniqueLabels } from "@/components/personnel/heatmap-labels";

/** Height of the column names, and room under the last row for the tooltip. */
const HEAD = 120;
const FOOT = 40;
const MIN_COL = 32;
/** What a card needs for the drawing besides its rows. */
export const HEATMAP_CHROME = HEAD + FOOT;

export interface PinnedHeatmapProps {
  people: { name: string; code: string }[];
  columns: string[];
  values: number[][];
  hot?: boolean[][];
  bad?: boolean[][];
  cellValue: string[][];
  details?: (string | undefined)[][];
  unit: string;
  rowHeight: number;
}

export function PinnedHeatmap({ people, columns, rowHeight, ...cells }: PinnedHeatmapProps) {
  const [ref, width] = useWidth();
  const nameWidth = Math.max(112, Math.min(240, Math.round(width * 0.32)));
  const cols = uniqueLabels(columns);
  const colsWidth = cols.length * MIN_COL;

  return (
    <div ref={ref} className="h-full overflow-auto">
      <div className="flex" style={{ minWidth: nameWidth + colsWidth, paddingBottom: FOOT }}>
        <div className="sticky left-0 z-20 shrink-0 bg-surface-1" style={{ width: nameWidth }}>
          <div className="sticky top-0 bg-surface-1" style={{ height: HEAD }} />
          {people.map((p) => (
            <div
              key={`${p.code}:${p.name}`}
              className="flex flex-col justify-center overflow-hidden pe-f8 text-right leading-tight"
              style={{ height: rowHeight }}
              title={`${p.name} · ${p.code}`}
            >
              <span className="truncate text-[11px] font-medium text-text-secondary">{p.name}</span>
              <span className="truncate text-[10px] text-text-muted">{p.code}</span>
            </div>
          ))}
        </div>
        <div className="flex-1" style={{ minWidth: colsWidth }}>
          <div
            className="sticky top-0 z-10 grid bg-surface-1"
            style={{
              height: HEAD,
              gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))`,
            }}
          >
            {cols.map((c) => (
              <div key={c} className="flex min-h-0 items-end justify-center pb-[5px]" title={c}>
                <span className="max-h-full rotate-180 truncate text-[11px] text-text-muted [writing-mode:vertical-rl]">
                  {c}
                </span>
              </div>
            ))}
          </div>
          <Heatmap
            {...cells}
            rows={people.map((p) => `${p.name} · ${p.code}`)}
            cols={cols}
            max={1}
            height={people.length * rowHeight}
            bare
          />
        </div>
      </div>
    </div>
  );
}
