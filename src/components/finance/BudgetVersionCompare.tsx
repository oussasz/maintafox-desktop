/**
 * Side-by-side comparison of two budget versions of the year (L7-11): per cost centre and
 * category, the amount of each version and the gap between them.
 */

import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { compareBudgetLines, roundCents } from "@/components/finance/budget-compare";
import { useFinanceCatalogs } from "@/components/finance/use-finance-catalogs";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { HelpHint } from "@/components/ui/help-hint";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { mfEntityForm } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { listBudgetLines } from "@/services/budget-service";
import type { BudgetLine, BudgetVersion } from "@shared/ipc-types";

/** One line of the comparison table: a cost centre × category, or the closing total. */
interface CompareRow {
  key: string;
  total: boolean;
  costCenterCode: string;
  costCenterName: string;
  bucket: string;
  left: number;
  right: number;
  delta: number;
}

function versionName(v: BudgetVersion, untitled: string): string {
  return `${v.title ?? untitled} · v${v.version_no}`;
}

export function BudgetVersionCompare({
  versions,
  referenceVersionId,
}: {
  versions: BudgetVersion[];
  referenceVersionId: number | null;
}) {
  const { t } = useTranslation("budget");
  const { categoryLabel } = useFinanceCatalogs();
  const { formatCurrency } = useFormatters();
  const [leftId, setLeftId] = useState<number | null>(referenceVersionId);
  const [rightId, setRightId] = useState<number | null>(null);
  const [leftLines, setLeftLines] = useState<BudgetLine[]>([]);
  const [rightLines, setRightLines] = useState<BudgetLine[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLeftId((cur) => cur ?? referenceVersionId);
  }, [referenceVersionId]);

  useEffect(() => {
    if (leftId == null || rightId == null || leftId === rightId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setError(null);
    setLoading(true);
    // Never show the previous pair's amounts under the new version names.
    setLeftLines([]);
    setRightLines([]);
    void Promise.all([
      listBudgetLines({ budget_version_id: leftId }),
      listBudgetLines({ budget_version_id: rightId }),
    ])
      .then(([l, r]) => {
        if (cancelled) return;
        setLeftLines(l);
        setRightLines(r);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLeftLines([]);
        setRightLines([]);
        setError(err);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [leftId, rightId]);

  const rows = useMemo(
    () => (leftId != null && rightId != null ? compareBudgetLines(leftLines, rightLines) : []),
    [leftId, rightId, leftLines, rightLines],
  );
  const left = versions.find((v) => v.id === leftId) ?? null;
  const right = versions.find((v) => v.id === rightId) ?? null;
  const currencyLeft = left?.currency_code ?? "";
  const currencyRight = right?.currency_code ?? "";
  // Amounts in two currencies can sit side by side but are never added or subtracted.
  const sameCurrency = currencyLeft === currencyRight;
  const sameVersion = leftId != null && leftId === rightId;
  const totalLeft = roundCents(rows.reduce((s, r) => s + r.left, 0));
  const totalRight = roundCents(rows.reduce((s, r) => s + r.right, 0));
  const totalGap = roundCents(totalRight - totalLeft);
  const untitled = t("planning.untitled");

  const gap = useCallback(
    (value: number): string =>
      !sameCurrency || value === 0
        ? "—"
        : `${value > 0 ? "+" : ""}${formatCurrency(value, currencyLeft)}`,
    [sameCurrency, formatCurrency, currencyLeft],
  );

  const tableRows = useMemo<CompareRow[]>(
    () =>
      rows.length === 0
        ? []
        : [
            ...rows.map((r) => ({
              key: r.key,
              total: false,
              costCenterCode: r.costCenterCode,
              costCenterName: r.costCenterName,
              bucket: r.bucket,
              left: r.left,
              right: r.right,
              delta: r.delta,
            })),
            {
              key: "total",
              total: true,
              costCenterCode: "",
              costCenterName: "",
              bucket: "",
              left: totalLeft,
              right: totalRight,
              delta: totalGap,
            },
          ],
    [rows, totalLeft, totalRight, totalGap],
  );
  const leftName = left ? versionName(left, untitled) : "";
  const rightName = right ? versionName(right, untitled) : "";
  const columns = useMemo<ColumnDef<CompareRow>[]>(() => {
    const money = (r: CompareRow, value: number, currency: string) => (
      <span className={r.total ? "font-mono font-semibold tabular-nums" : "font-mono tabular-nums"}>
        {formatCurrency(value, currency)}
      </span>
    );
    return [
      {
        id: "costCenter",
        header: t("planning.col.costCenter"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[13rem]" },
        cell: ({ row }) => {
          const r = row.original;
          if (r.total) return <span className="font-semibold">{t("compare.total")}</span>;
          return (
            <span title={`${r.costCenterCode} ${r.costCenterName}`}>
              {r.costCenterCode}
              <span className="ms-f8 text-xs text-text-muted">{r.costCenterName}</span>
            </span>
          );
        },
      },
      {
        id: "category",
        header: t("planning.col.category"),
        enableSorting: false,
        cell: ({ row }) => (row.original.total ? null : categoryLabel(row.original.bucket)),
      },
      {
        id: "left",
        header: leftName,
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) => money(row.original, row.original.left, currencyLeft),
      },
      {
        id: "right",
        header: rightName,
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) => money(row.original, row.original.right, currencyRight),
      },
      {
        id: "gap",
        header: t("compare.gap"),
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) => (
          <span
            className={
              row.original.total ? "font-mono font-semibold tabular-nums" : "font-mono tabular-nums"
            }
          >
            {gap(row.original.delta)}
          </span>
        ),
      },
    ];
  }, [t, categoryLabel, formatCurrency, gap, leftName, rightName, currencyLeft, currencyRight]);

  const picker = (label: string, value: number | null, onChange: (id: number) => void) => (
    <div className="space-y-f5">
      <Label>{label}</Label>
      <Select value={value == null ? "" : String(value)} onValueChange={(v) => onChange(Number(v))}>
        <SelectTrigger className="w-64" aria-label={label}>
          <SelectValue placeholder={t("compare.choose")} />
        </SelectTrigger>
        <SelectContent>
          {versions.map((v) => (
            <SelectItem key={v.id} value={String(v.id)}>
              {versionName(v, untitled)} · {t(`versionStatus.${v.status}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <section aria-labelledby="compare-title" className="space-y-f8">
      <div className="flex items-center gap-f5">
        <h3 id="compare-title" className={mfEntityForm.sectionTitle}>
          {t("compare.title")}
        </h3>
        <HelpHint label={t("compare.title")}>
          <p>{t("compare.hint")}</p>
        </HelpHint>
      </div>
      <div className="flex flex-wrap gap-f13">
        {picker(t("compare.versionA"), leftId, setLeftId)}
        {picker(t("compare.versionB"), rightId, setRightId)}
      </div>
      {sameVersion ? (
        <p role="status" className="text-xs text-text-muted">
          {t("compare.sameVersion")}
        </p>
      ) : null}
      {loading ? <LoadingState label={t("compare.loading")} /> : null}
      {left && right && !sameVersion && !sameCurrency ? (
        <p role="status" className="text-xs text-text-muted">
          {t("compare.differentCurrencies")}
        </p>
      ) : null}
      {error ? <ErrorState error={error} title={t("planning.loadError")} /> : null}
      {left && right && !sameVersion && !error && !loading ? (
        <DataTable
          columns={columns}
          data={tableRows}
          density="compact"
          paginated={false}
          emptyMessage={t("compare.noLines")}
          storageKey="budget-version-compare"
        />
      ) : null}
    </section>
  );
}
