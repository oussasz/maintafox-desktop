/**
 * Monthly article consumption chart (issue / adjust-out).
 */

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { BarChart } from "@/components/charts/BarChart";
import { useFormatters } from "@/hooks/use-formatters";
import { appErrorReason } from "@/lib/app-error";
import { getArticleConsumptionMonthly } from "@/services/inventory-service";
import type { ArticleConsumptionMonth } from "@shared/ipc-types";

export interface ArticleConsumptionChartProps {
  articleId: number;
  months?: number;
}

export function ArticleConsumptionChart({ articleId, months = 12 }: ArticleConsumptionChartProps) {
  const { t } = useTranslation("inventory");
  const { formatYearMonth } = useFormatters();
  const [rows, setRows] = useState<ArticleConsumptionMonth[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (articleId <= 0) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getArticleConsumptionMonthly(articleId, months)
      .then((data) => {
        if (!cancelled) setRows(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setRows([]);
          setError(appErrorReason(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [articleId, months]);

  const chartData = useMemo(
    () =>
      rows.map((row) => ({
        label: formatYearMonth(row.year_month),
        value: row.issued_qty,
      })),
    [rows, formatYearMonth],
  );

  return (
    <div className="rounded-tile border border-surface-border p-3">
      <h4 className="mb-2 text-sm font-medium">
        {t("article.consumption.title", { defaultValue: "Monthly consumption" })}
      </h4>
      {loading ? (
        <p className="text-sm text-text-muted">
          {t("article.consumption.loading", { defaultValue: "Loading…" })}
        </p>
      ) : error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : chartData.length === 0 ? (
        <p className="text-sm text-text-muted">
          {t("article.consumption.empty", { defaultValue: "No consumption in period." })}
        </p>
      ) : (
        <div className="h-48 w-full">
          <BarChart data={chartData} height={180} />
        </div>
      )}
    </div>
  );
}
