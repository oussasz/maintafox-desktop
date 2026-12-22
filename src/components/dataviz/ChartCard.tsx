/**
 * ChartCard: the one frame of every chart. Title + unit + "?" on the left; on the right the VIEW
 * SWITCHER (chart / other chart / table) and the export button. Same radius, same 34 control height
 * as the rest of the app. The table view is built from the same rows as the chart, so the numbers
 * are always readable and copyable.
 */
import { Download, type LucideIcon, Table2 } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";

import { HelpHint } from "@/components/ui/help-hint";
import { type CsvCell, saveCsvWithDialog } from "@/export/csv";
import { isExportCancelled } from "@/export/types";
import { appErrorReason } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import { pushAppToast } from "@/store/app-toast-store";
import { useLocaleStore } from "@/stores/locale-store";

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
  /** Empty when the page already shows a heading above the card (then no title block is drawn). */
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
  /** Test hook of the card. */
  testId?: string;
  /** A control of the card itself (e.g. the metric toggle), left of the view switcher. */
  actions?: ReactNode;
}

/**
 * A number of the table view and of the export: a plain decimal in the active language, without
 * grouping, so Excel reads it as a number, and without the tail of a floating-point sum.
 */
function cellFormat(locale: string): Intl.NumberFormat {
  return new Intl.NumberFormat(locale || "fr", { useGrouping: false, maximumFractionDigits: 6 });
}

function csvRows(t: ChartTable): CsvCell[][] {
  const nf = cellFormat(useLocaleStore.getState().activeLocale);
  return t.rows.map((r) =>
    t.columns.map((col) => {
      const v = r[col.key];
      return typeof v === "number" ? nf.format(v) : (v ?? "");
    }),
  );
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
  testId,
  actions,
}: ChartCardProps) {
  const t = useDvT();
  const cells = cellFormat(useLocaleStore((st) => st.activeLocale));
  const cellText = (v: string | number | undefined) =>
    typeof v === "number" ? cells.format(v) : v;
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
                          {cellText(r[c.key])}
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

  const exportCsv = async () => {
    if (!table) return;
    try {
      const path = await saveCsvWithDialog(
        `${exportName ?? "chart"}.csv`,
        table.columns.map((col) => col.label),
        csvRows(table),
        t("listExport.title"),
      );
      pushAppToast({ title: t("listExport.saved"), description: path, variant: "success" });
    } catch (err) {
      if (isExportCancelled(err)) return;
      pushAppToast({
        title: t("listExport.failed"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    }
  };

  const uid = useId();
  const tabId = (id: string) => `${uid}-tab-${id}`;
  const panelId = `${uid}-panel`;
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
    if (!keys.includes(e.key) || all.length === 0) return;
    e.preventDefault();
    const i = all.findIndex((v) => v.id === current?.id);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? all.length - 1
          : (i + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length;
    const target = all[next];
    if (!target) return;
    setView(target.id);
    document.getElementById(tabId(target.id))?.focus();
  };

  return (
    <section
      data-testid={testId}
      className={cn(
        "dv-card flex flex-col gap-f13 rounded-card border border-surface-border bg-surface-1 p-f21 shadow-card",
        className,
      )}
    >
      <header className="flex flex-wrap items-center gap-x-f8 gap-y-f8">
        {title || verdict ? (
          <div className="flex min-w-0 flex-col gap-[3px]">
            {title ? (
              <div className="flex items-center gap-f8">
                <h3 className="whitespace-nowrap text-[14px] font-semibold text-text-primary">
                  {title}
                </h3>
                {unit ? (
                  <span className="shrink-0 whitespace-nowrap text-[12px] text-text-muted">
                    {unit}
                  </span>
                ) : null}
                {help ? <HelpHint label={title}>{help}</HelpHint> : null}
              </div>
            ) : null}
            {verdict ? <p className="text-[12px] text-text-secondary">{verdict}</p> : null}
          </div>
        ) : null}
        <div className="ms-auto flex items-center gap-f8">
          {actions}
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
                    id={tabId(v.id)}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-controls={panelId}
                    tabIndex={on ? 0 : -1}
                    onKeyDown={onTabKey}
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
                    {on && !actions ? <span className="dv-tab-label">{v.label}</span> : null}
                  </button>
                );
              })}
            </div>
          ) : null}
          {table ? (
            <button
              type="button"
              onClick={() => void exportCsv()}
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
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={current ? tabId(current.id) : undefined}
        style={{ height }}
        className="min-h-0"
      >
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
