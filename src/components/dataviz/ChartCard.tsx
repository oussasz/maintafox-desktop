/**
 * ChartCard: the one frame of every chart. Title + unit + "?" on the left; on the right the VIEW
 * SWITCHER (chart / other chart / table) and the export button. Same radius, same 34 control height
 * as the rest of the app. The table view is built from the same rows as the chart, so the numbers
 * are always readable and copyable.
 */
import { Download, type LucideIcon, Table2 } from "lucide-react";
import { type ReactNode, useState } from "react";

import { HelpHint } from "@/components/ui/help-hint";
import { cn } from "@/lib/utils";

import { EmptyChart, LoadingChart } from "./primitives";
import { useDvT } from "./use-dv-t";

export interface ChartView {
  id: string;
  /** Spoken/tooltip name, e.g. "Courbe", "Barres", "Carte de chaleur". */
  label: string;
  icon: LucideIcon;
  render: () => ReactNode;
}
export interface ChartTable {
  columns: { key: string; label: string; align?: "start" | "end" }[];
  rows: Record<string, string | number>[];
}
export interface ChartCardProps {
  title: string;
  unit?: string;
  help?: string;
  views: ChartView[];
  table?: ChartTable;
  defaultView?: string;
  /** One-line verdict under the title: the figure that matters, not a paragraph. */
  verdict?: ReactNode;
  legend?: { label: string; color: string; kind?: "dot" | "line" | "bar" }[];
  state?: "ready" | "loading" | "empty";
  height?: number;
  exportName?: string;
  className?: string;
}

function toCsv(t: ChartTable): string {
  const esc = (v: string | number) => `"${String(v).replaceAll('"', '""')}"`;
  return [
    t.columns.map((c) => esc(c.label)).join(";"),
    ...t.rows.map((r) => t.columns.map((c) => esc(r[c.key] ?? "")).join(";")),
  ].join("\n");
}

export function ChartLegend({ items }: { items: NonNullable<ChartCardProps["legend"]> }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-f13 gap-y-[3px] text-[12px] text-text-secondary">
      {items.map((i) => (
        <li key={i.label} style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {i.kind === "line" ? (
            <span
              style={{ width: 13, height: 2, borderRadius: 2, background: i.color, flexShrink: 0 }}
            />
          ) : i.kind === "bar" ? (
            <span
              style={{ width: 8, height: 8, borderRadius: 3, background: i.color, flexShrink: 0 }}
            />
          ) : (
            <span
              style={{ width: 8, height: 8, borderRadius: 8, background: i.color, flexShrink: 0 }}
            />
          )}
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export function ChartCard({
  title,
  unit,
  help,
  views,
  table,
  defaultView,
  verdict,
  legend,
  state = "ready",
  height = 233,
  exportName,
  className,
}: ChartCardProps) {
  const t = useDvT();
  const all: ChartView[] = table
    ? [
        ...views,
        {
          id: "table",
          label: t("dataviz.table"),
          icon: Table2,
          render: () => (
            <div className="max-h-full overflow-auto rounded-tile border border-surface-border">
              <table className="w-full text-[12px]">
                <thead className="sticky top-0 bg-surface-2 text-text-muted">
                  <tr>
                    {table.columns.map((c) => (
                      <th
                        key={c.key}
                        className={cn(
                          "px-f13 py-f5 font-medium",
                          c.align === "end" ? "text-end" : "text-start",
                        )}
                      >
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((r, i) => (
                    <tr key={i} className="border-t border-surface-border">
                      {table.columns.map((c) => (
                        <td
                          key={c.key}
                          className={cn(
                            "px-f13 py-[5px] tabular-nums",
                            c.align === "end" ? "text-end" : "text-start",
                          )}
                        >
                          {r[c.key]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ),
        },
      ]
    : views;
  const [view, setView] = useState(defaultView ?? all[0]?.id);
  const current = all.find((v) => v.id === view) ?? all[0];

  const exportCsv = () => {
    if (!table) return;
    const url = URL.createObjectURL(
      new Blob(["﻿", toCsv(table)], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `${exportName ?? "chart"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      className={cn(
        "flex flex-col gap-f13 rounded-card border border-surface-border bg-surface-1 p-f21 shadow-card",
        className,
      )}
    >
      <header className="flex items-center gap-f8">
        <div className="flex min-w-0 flex-col gap-[3px]">
          <div className="flex items-center gap-f8">
            <h3 className="whitespace-nowrap text-[14px] font-semibold text-text-primary">
              {title}
            </h3>
            {unit ? (
              <span className="shrink-0 whitespace-nowrap text-[12px] text-text-muted">{unit}</span>
            ) : null}
            {help ? <HelpHint label={title}>{help}</HelpHint> : null}
          </div>
          {verdict ? <p className="text-[12px] text-text-secondary">{verdict}</p> : null}
        </div>
        <div className="ms-auto flex items-center gap-f8">
          {all.length > 1 ? (
            <div
              role="tablist"
              aria-label={t("dataviz.viewSwitch")}
              className="flex h-f34 items-center gap-[3px] rounded-control bg-surface-2 p-[3px]"
            >
              {all.map((v) => {
                const Icon = v.icon;
                const on = v.id === current?.id;
                return (
                  <button
                    key={v.id}
                    role="tab"
                    aria-selected={on}
                    aria-label={v.label}
                    title={v.label}
                    onClick={() => setView(v.id)}
                    style={{ gap: 7 }}
                    className={cn(
                      "flex h-[28px] items-center gap-[5px] rounded-control px-f8 text-[12px] transition-colors",
                      on
                        ? "bg-surface-1 font-semibold text-text-primary shadow-card"
                        : "text-text-muted hover:text-text-primary",
                    )}
                  >
                    <Icon
                      className="size-[15px]"
                      style={on ? { color: "var(--dv-1)" } : undefined}
                      aria-hidden
                    />
                    {on ? <span>{v.label}</span> : null}
                  </button>
                );
              })}
            </div>
          ) : null}
          {table ? (
            <button
              type="button"
              onClick={exportCsv}
              aria-label={t("dataviz.exportCsv")}
              title={t("dataviz.exportCsv")}
              className="flex size-f34 items-center justify-center rounded-control border border-surface-border text-text-muted hover:text-text-primary"
            >
              <Download className="size-[15px]" aria-hidden />
            </button>
          ) : null}
        </div>
      </header>
      {legend && current?.id !== "table" ? <ChartLegend items={legend} /> : null}
      <div style={{ height }} className="min-h-0">
        {state === "loading" ? (
          <LoadingChart height={height} />
        ) : state === "empty" ? (
          <EmptyChart />
        ) : (
          current?.render()
        )}
      </div>
    </section>
  );
}
