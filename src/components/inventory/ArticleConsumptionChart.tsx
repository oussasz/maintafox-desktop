/**
 * Monthly article consumption chart (issue / adjust-out).
 */

import { BarChart3 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, Histogram } from "@/components/dataviz";
import { useFormatters } from "@/hooks/use-formatters";
import { appErrorReason } from "@/lib/app-error";
import { onStockChanged } from "@/lib/stock-events";
import { getArticleConsumptionMonthly } from "@/services/inventory-service";
import type { ArticleConsumptionMonth } from "@shared/ipc-types";

export interface ArticleConsumptionChartProps {
  articleId: number;
  months?: number;
}

const HEIGHT = 200;

export function ArticleConsumptionChart({ articleId, months = 12 }: ArticleConsumptionChartProps) {
  const { t } = useTranslation("inventory");
  const { t: td } = useTranslation("common");
  const { formatYearMonth, formatNumber } = useFormatters();
  const [rows, setRows] = useState<ArticleConsumptionMonth[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stockVersion, setStockVersion] = useState(0);
  useEffect(() => onStockChanged(() => setStockVersion((v) => v + 1)), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a stock movement re-reads the months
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
  }, [articleId, months, stockVersion]);

  const monthLabels = useMemo(
    () => rows.map((row) => formatYearMonth(row.year_month)),
    [rows, formatYearMonth],
  );
  const title = t("article.consumption.title", { defaultValue: "Monthly consumption" });

  if (loading || error || rows.length === 0) {
    return (
      <div className="rounded-tile border border-surface-border p-3">
        <h4 className="mb-2 text-sm font-medium">{title}</h4>
        {loading ? (
          <p className="text-sm text-text-muted">
            {t("article.consumption.loading", { defaultValue: "Loading…" })}
          </p>
        ) : error ? (
          <p className="text-sm text-status-danger">{error}</p>
        ) : (
          <p className="text-sm text-text-muted">
            {t("article.consumption.empty", { defaultValue: "No consumption in period." })}
          </p>
        )}
      </div>
    );
  }

  // Quantities are shown as recorded: a part issued by the litre or the metre keeps its decimals.
  const exact = (v: number) => formatNumber(v, { maximumFractionDigits: 6 });
  // One bar per month that has a consumption, as returned by the query.
  const bins = rows.map((row, i) => ({ from: i, to: i + 1, count: row.issued_qty }));
  const quantity = t("valuation.columns.quantity");

  return (
    <ChartCard
      testId="article-consumption"
      title={title}
      height={HEIGHT}
      exportName="consommation-mensuelle"
      views={[
        {
          id: "distribution",
          label: td("dataviz.views.distribution"),
          icon: BarChart3,
          render: () => (
            <Histogram
              bins={bins}
              labels={monthLabels}
              unit=""
              countLabel={quantity}
              format={exact}
              thinLabels
              height={HEIGHT}
            />
          ),
        },
      ]}
      table={{
        columns: [
          { key: "month", label: td("dataviz.period") },
          { key: "quantity", label: quantity, align: "end" },
        ],
        rows: rows.map((row) => ({
          month: formatYearMonth(row.year_month),
          quantity: row.issued_qty,
        })),
      }}
    />
  );
}
