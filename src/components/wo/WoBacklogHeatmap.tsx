/**
 * Backlog heatmap (PRD §6.5): weeks × days grid of planned work against crew capacity (a day over
 * its capacity is flagged in the attention colour), the work that is not on the calendar, and
 * blocked work by delay reason category. The grid is a chart card: heatmap, table and CSV.
 */
import { AlertTriangle, Grid3x3 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, Heatmap } from "@/components/dataviz";
import { Button } from "@/components/ui/button";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { getWoBacklogHeatmap } from "@/services/wo-service";
import { useLocaleStore } from "@/stores/locale-store";
import type { WoBacklogDay, WoBacklogHeatmap as BacklogData } from "@shared/ipc-types";

const WEEK_OPTIONS = [2, 4, 8, 12] as const;

/** A day is over capacity when the backend says so or when the planned hours exceed a known capacity. */
export function isOverCapacity(day: WoBacklogDay): boolean {
  return (
    day.overloaded ||
    (day.capacity_hours != null && day.capacity_hours > 0 && day.planned_hours > day.capacity_hours)
  );
}

export function WoBacklogHeatmap() {
  const { t } = useTranslation("ot");
  const { t: td } = useTranslation("common");
  const { formatDate, formatNumber } = useFormatters();
  const [weeks, setWeeks] = useState<number>(4);
  const [data, setData] = useState<BacklogData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await getWoBacklogHeatmap({ weeks }));
      setError(null);
    } catch (err) {
      setError(describeAppError(err).title);
    }
  }, [weeks]);

  useEffect(() => {
    void load();
  }, [load]);

  const h = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });
  const days = data?.days ?? [];
  const grid: WoBacklogDay[][] = [];
  for (let i = 0; i < days.length; i += 7) grid.push(days.slice(i, i + 7));
  const locale = useLocaleStore.getState().activeLocale || "fr";
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const cols = (grid[0] ?? []).map((d) => weekday.format(new Date(`${d.date}T12:00:00`)));
  const height = Math.min(377, 70 + weeks * 28);
  const detail = (d: WoBacklogDay) =>
    [
      d.capacity_hours != null
        ? t("dashboard.backlogHeatmap.capacity", { hours: h(d.capacity_hours) })
        : null,
      t("dashboard.backlogHeatmap.orders", { count: d.wo_count }),
      d.unestimated_count > 0
        ? t("dashboard.backlogHeatmap.unestimated", { count: d.unestimated_count })
        : null,
      isOverCapacity(d) ? t("dashboard.backlogHeatmap.overloaded") : null,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <section aria-label={t("dashboard.backlogHeatmap.title")} data-testid="wo-backlog-heatmap">
      {error ? (
        <p role="alert" className="mb-2 text-xs text-tone-danger-fg">
          {error}
        </p>
      ) : null}
      {data && !data.capacity_configured ? (
        <p className="mb-2 text-xs text-tone-warning-fg">
          {t("dashboard.backlogHeatmap.noCapacity")}
        </p>
      ) : null}
      <ChartCard
        testId="wo-backlog-card"
        title={t("dashboard.backlogHeatmap.title")}
        unit={t("dashboard.backlogHeatmap.unit")}
        help={t("dashboard.backlogHeatmap.subtitle", { weeks })}
        state={data == null ? (error ? "empty" : "loading") : days.length === 0 ? "empty" : "ready"}
        height={height}
        exportName="charge-carnet"
        actions={
          <div className="flex items-center gap-f5 text-xs">
            <span className="text-text-muted">{t("dashboard.backlogHeatmap.weeks")}</span>
            {WEEK_OPTIONS.map((w) => (
              <Button
                key={w}
                type="button"
                size="compact"
                variant={weeks === w ? "default" : "outline"}
                aria-pressed={weeks === w}
                onClick={() => setWeeks(w)}
              >
                {w}
              </Button>
            ))}
          </div>
        }
        views={[
          {
            id: "heatmap",
            label: td("dataviz.heatmap"),
            icon: Grid3x3,
            render: () => (
              <Heatmap
                rows={grid.map((w) =>
                  t("dashboard.backlogHeatmap.weekOf", { date: formatDate(w[0]?.date ?? "") }),
                )}
                cols={cols}
                values={grid.map((w) => w.map((d) => d.planned_hours))}
                hot={grid.map((w) => w.map(isOverCapacity))}
                details={grid.map((w) => w.map(detail))}
                unit={t("dashboard.backlogHeatmap.plannedHours")}
                valueSuffix=" h"
                hotLabel={t("dashboard.backlogHeatmap.overloaded")}
                height={height}
              />
            ),
          },
        ]}
        table={{
          columns: [
            { key: "date", label: t("dashboard.backlogHeatmap.col.date") },
            { key: "hours", label: t("dashboard.backlogHeatmap.col.hours"), align: "end" },
            { key: "capacity", label: t("dashboard.backlogHeatmap.col.capacity"), align: "end" },
            { key: "orders", label: t("dashboard.backlogHeatmap.col.orders"), align: "end" },
            {
              key: "unestimated",
              label: t("dashboard.backlogHeatmap.col.unestimated"),
              align: "end",
            },
            { key: "over", label: t("dashboard.backlogHeatmap.overloaded") },
          ],
          rows: days.map((d) => ({
            date: formatDate(d.date),
            hours: Math.round(d.planned_hours * 10) / 10,
            capacity: d.capacity_hours != null ? Math.round(d.capacity_hours * 10) / 10 : "",
            orders: d.wo_count,
            unestimated: d.unestimated_count,
            over: isOverCapacity(d) ? "●" : "",
          })),
        }}
      />
      {data ? (
        <div className="mt-f13 grid gap-f13 md:grid-cols-3">
          <div className="rounded-tile border border-surface-border p-f8 text-xs">
            <p className="font-medium">{t("dashboard.backlogHeatmap.unscheduled")}</p>
            <p>
              {t("dashboard.backlogHeatmap.orders", { count: data.unscheduled.wo_count })} ·{" "}
              {t("dashboard.backlogHeatmap.hours", {
                hours: h(data.unscheduled.estimated_hours),
              })}
            </p>
          </div>
          <div className="rounded-tile border border-surface-border p-f8 text-xs">
            <p className="flex items-center gap-f5 font-medium">
              <AlertTriangle className="size-f13 text-tone-warning-fg" aria-hidden />
              {t("dashboard.backlogHeatmap.overdue")}
            </p>
            <p>
              {t("dashboard.backlogHeatmap.orders", { count: data.overdue.wo_count })} ·{" "}
              {t("dashboard.backlogHeatmap.hours", { hours: h(data.overdue.estimated_hours) })}
            </p>
          </div>
          <div className="rounded-tile border border-surface-border p-f8 text-xs">
            <p className="mb-1 font-medium">{t("dashboard.backlogHeatmap.blocked")}</p>
            {data.blocked.length === 0 ? (
              <p className="text-text-muted">{t("dashboard.backlogHeatmap.noBlocked")}</p>
            ) : (
              <ul className="space-y-0.5">
                {data.blocked.map((b) => (
                  <li key={b.category} className="flex justify-between gap-2">
                    <span>
                      {t(`dashboard.backlogHeatmap.category.${b.category}`, {
                        defaultValue: b.category,
                      })}
                    </span>
                    <span className="text-text-muted">
                      {t("dashboard.backlogHeatmap.orders", { count: b.wo_count })} ·{" "}
                      {t("dashboard.backlogHeatmap.waiting", { hours: h(b.waiting_hours) })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
