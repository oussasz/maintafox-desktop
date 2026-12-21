/** Grids and rows shared by the right panels of the workspaces (RBD and fault tree). */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface Col<T> {
  key: string;
  header: string;
  numeric?: boolean;
  /** Width of the column (px); the first column takes the rest. */
  width?: number;
  cell: (row: T) => ReactNode;
}

export interface GridRow {
  id: string;
}

export function Grid<T extends GridRow>({
  cols,
  rows,
  selected,
  onPick,
  total,
  empty,
  label,
}: {
  cols: Col<T>[];
  rows: T[];
  selected: ReadonlySet<string>;
  onPick: (id: string) => void;
  total?: ReactNode;
  empty: string;
  /** Accessible name of the table. */
  label?: string;
}) {
  return rows.length === 0 && !total ? (
    <p className="px-f13 py-f8 text-sm text-text-muted">{empty}</p>
  ) : (
    <table aria-label={label} className="w-full table-fixed border-collapse text-sm">
      <colgroup>
        {cols.map((c) => (
          <col key={c.key} style={c.width ? { width: c.width } : undefined} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {cols.map((c) => (
            <th
              key={c.key}
              scope="col"
              className={cn(
                "whitespace-nowrap border-b border-surface-3 bg-surface-2 px-f8 py-f5 text-start font-normal text-text-muted first:ps-f13 last:pe-f13",
                c.numeric && "text-end",
              )}
            >
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const on = selected.has(r.id);
          return (
            <tr
              key={r.id}
              onClick={() => onPick(r.id)}
              // A row is a control: reachable with Tab, picked with Enter or Space.
              tabIndex={0}
              onKeyDown={(ev) => {
                if (ev.target !== ev.currentTarget) return;
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  onPick(r.id);
                }
              }}
              aria-selected={on}
              className={cn(
                "cursor-pointer hover:bg-surface-2",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                on && "bg-primary-bg hover:bg-primary-bg",
              )}
            >
              {cols.map((c, i) => (
                <td
                  key={c.key}
                  className={cn(
                    "overflow-hidden text-ellipsis whitespace-nowrap border-b border-surface-3 px-f8 py-f5 first:ps-f13 last:pe-f13",
                    c.numeric && "text-end tabular-nums",
                    i === 0 && on && "shadow-[inset_3px_0_0_var(--primary)]",
                  )}
                >
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          );
        })}
        {total}
      </tbody>
    </table>
  );
}

export function Kv({
  label,
  children,
  wrap,
}: {
  label: string;
  children: ReactNode;
  /** A long label wraps (and the value may drop to a second line) instead of being cut. */
  wrap?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid min-h-f34 items-center gap-x-f13 px-f13",
        wrap ? "grid-cols-[130px_minmax(0,1fr)] py-f3" : "grid-cols-[110px_minmax(0,1fr)]",
      )}
    >
      <dt className={cn("text-text-muted", wrap ? "leading-tight" : "whitespace-nowrap")}>
        {label}
      </dt>
      <dd className={cn("m-0 flex min-w-0 items-center gap-f8", wrap && "flex-wrap")}>
        {children}
      </dd>
    </div>
  );
}
