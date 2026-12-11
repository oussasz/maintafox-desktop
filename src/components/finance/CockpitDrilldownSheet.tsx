/**
 * Documents behind one cockpit figure: the actuals (OT settlements, manual entries, reversals)
 * and the open commitments (purchase orders and requisitions raised for OTs, manual ones) of a
 * cost centre and category.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { DataTable } from "@/components/data/DataTable";
import { useFinanceCatalogs } from "@/components/finance/use-finance-catalogs";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState, TruncationNotice } from "@/components/ui/data-state";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { mfEntityForm } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import { reverseBudgetActual } from "@/services/budget-service";
import {
  type BudgetCockpitDrilldown,
  type DrilldownActual,
  type BudgetCockpitRow,
  getBudgetCockpitDrilldown,
} from "@/services/finance-cost-service";
import { P } from "@shared/rbac/permissions.generated";

/** Entries that follow their work order: reopening the OT reverses them, never this screen. */
const OT_SETTLEMENT_SOURCES = new Set(["wo_settlement", "wo_late_cost"]);

/** Actual lines read per page (the server allows 1 to 500). */
const DRILLDOWN_PAGE = 200;

export interface CockpitDrilldownSheetProps {
  row: BudgetCockpitRow | null;
  fiscalYear: number;
  budgetVersionId: number | null;
  currency: string | null;
  onClose: () => void;
}

export function CockpitDrilldownSheet({
  row,
  fiscalYear,
  budgetVersionId,
  currency,
  onClose,
}: CockpitDrilldownSheetProps) {
  const { t } = useTranslation("budget");
  const { formatCurrency, formatDate } = useFormatters();
  const { categoryLabel, periodLabel } = useFinanceCatalogs();
  const [data, setData] = useState<BudgetCockpitDrilldown | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { can } = usePermissions();
  const [toReverse, setToReverse] = useState<DrilldownActual | null>(null);
  const [reason, setReason] = useState("");
  // A posted manual entry that is not itself a reversal and not an OT settlement can be reversed.
  const canReverse = useCallback(
    (a: DrilldownActual) =>
      can(P.FIN_POST) &&
      a.posting_status === "posted" &&
      !a.is_reversal &&
      !OT_SETTLEMENT_SOURCES.has(a.source_type),
    [can],
  );
  const [loadingMore, setLoadingMore] = useState(false);
  /**
   * Which figure the sheet is showing. Bumped whenever the row, year, version or retry changes,
   * so an answer for an earlier figure (a late "load more" page) is dropped instead of being
   * appended to the lines and totals of the figure now on screen.
   */
  const generation = useRef(0);

  /** Next page of actual lines (the server pages them; the totals cover every line). */
  const loadMore = () => {
    if (!row || !data || loadingMore) return;
    const asked = generation.current;
    setLoadingMore(true);
    getBudgetCockpitDrilldown({
      fiscal_year: fiscalYear,
      budget_version_id: budgetVersionId,
      cost_center_id: row.cost_center_id,
      bucket: row.bucket,
      limit: DRILLDOWN_PAGE,
      offset: data.actuals.length,
    })
      .then((page) => {
        if (asked !== generation.current) return;
        setData((prev) => {
          if (!prev) return prev;
          const known = new Set(prev.actuals.map((a) => a.actual_id));
          return {
            ...prev,
            actuals: [...prev.actuals, ...page.actuals.filter((a) => !known.has(a.actual_id))],
            actuals_total: page.actuals_total,
            actuals_amount: page.actuals_amount,
          };
        });
      })
      .catch(() => {
        // The global IPC toast reports the failure; the loaded lines stay.
      })
      .finally(() => {
        if (asked === generation.current) setLoadingMore(false);
      });
  };

  useEffect(() => {
    generation.current += 1;
    setLoadingMore(false);
    if (!row) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    getBudgetCockpitDrilldown({
      fiscal_year: fiscalYear,
      budget_version_id: budgetVersionId,
      cost_center_id: row.cost_center_id,
      bucket: row.bucket,
      limit: DRILLDOWN_PAGE,
      offset: 0,
    })
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [row, fiscalYear, budgetVersionId, attempt]);

  const money = useCallback(
    (v: number) => formatCurrency(v, currency ?? undefined),
    [formatCurrency, currency],
  );

  const actualColumns = useMemo<ColumnDef<DrilldownActual>[]>(
    () => [
      {
        id: "period",
        header: t("drill.col.period"),
        enableSorting: false,
        cell: ({ row }) => {
          const a = row.original;
          return (
            <span>
              {a.period_month ? periodLabel(a.period_month) : "—"}
              <span className="ms-f8 text-text-muted">{formatDate(a.event_at)}</span>
            </span>
          );
        },
      },
      {
        id: "source",
        header: t("drill.col.source"),
        enableSorting: false,
        cell: ({ row }) => {
          const a = row.original;
          return (
            <span className="inline-flex items-center gap-f8">
              {a.work_order_id ? (
                <LinkedEntityBadge
                  entity="work_order"
                  code={a.work_order_code}
                  entityId={a.work_order_id}
                  title={a.work_order_title}
                />
              ) : (
                <span>
                  {t(`drill.sourceType.${a.source_type}`, { defaultValue: a.source_type })}
                </span>
              )}
              {a.rate_card_lane ? (
                <span className="text-text-muted">
                  {t(`drill.lane.${a.rate_card_lane}`, { defaultValue: a.rate_card_lane })}
                </span>
              ) : null}
              {a.is_reversal || a.posting_status === "reversed" ? (
                <StatusChip
                  tone="neutral"
                  label={a.is_reversal ? t("drill.reversal") : t("drill.reversed")}
                />
              ) : null}
            </span>
          );
        },
      },
      {
        id: "asset",
        header: t("drill.col.asset"),
        enableSorting: false,
        cell: ({ row }) => row.original.equipment_code ?? "—",
      },
      {
        id: "amount",
        header: t("drill.col.amount"),
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) => (
          <span
            className={cn("font-mono tabular-nums", row.original.amount < 0 && "text-text-muted")}
          >
            {money(row.original.amount)}
          </span>
        ),
      },
      {
        id: "reverse",
        header: () => <span className="sr-only">{t("drill.reverse.action")}</span>,
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row }) =>
          canReverse(row.original) ? (
            <Button
              type="button"
              variant="ghost"
              size="compact"
              onClick={() => {
                setReason("");
                setToReverse(row.original);
              }}
            >
              {t("drill.reverse.action")}
            </Button>
          ) : null,
      },
    ],
    [t, periodLabel, formatDate, money, canReverse],
  );
  const commitmentColumns = useMemo<ColumnDef<BudgetCockpitDrilldown["commitments"][number]>[]>(
    () => [
      {
        id: "document",
        header: t("drill.col.document"),
        enableSorting: false,
        cell: ({ row }) => {
          const c = row.original;
          return (
            <span>
              <span className="font-medium">{c.reference}</span>
              <span className="ms-f8 text-text-muted">
                {t(`drill.kind.${c.kind}`)}
                {c.supplier_name ? ` · ${c.supplier_name}` : ""}
              </span>
            </span>
          );
        },
      },
      {
        id: "workOrder",
        header: t("drill.col.workOrder"),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.work_order_id ? (
            <LinkedEntityBadge
              entity="work_order"
              code={row.original.work_order_code}
              entityId={row.original.work_order_id}
            />
          ) : (
            "—"
          ),
      },
      {
        id: "due",
        header: t("drill.col.due"),
        enableSorting: false,
        cell: ({ row }) => (row.original.due_at ? formatDate(row.original.due_at) : "—"),
      },
      {
        id: "open",
        header: t("drill.col.open"),
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{money(row.original.amount)}</span>
        ),
      },
    ],
    [t, formatDate, money],
  );

  return (
    <Sheet open={row != null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-3xl">
        {row ? (
          <>
            <SheetHeader>
              <SheetTitle>
                {t("drill.title", {
                  cc: row.cost_center_code,
                  bucket: categoryLabel(row.bucket),
                })}
              </SheetTitle>
              <SheetDescription>
                {t("drill.summary", {
                  actual: money(row.actual),
                  committed: money(row.committed),
                  budget: money(row.budget),
                })}
              </SheetDescription>
            </SheetHeader>
            <div className="mt-f13 space-y-f21 text-sm">
              {loading ? <LoadingState /> : null}
              {error ? (
                <ErrorState
                  error={error}
                  title={t("drill.loadError")}
                  onRetry={() => setAttempt((n) => n + 1)}
                />
              ) : null}
              {data ? (
                <>
                  <section aria-labelledby="drill-actuals" className="space-y-f8">
                    <h3 id="drill-actuals" className={mfEntityForm.sectionTitle}>
                      {t("drill.actuals", { count: data.actuals_total })}
                    </h3>
                    {data.actuals_total > 0 ? (
                      <p className="text-text-secondary" data-testid="drill-actuals-total">
                        {t("drill.actualsTotal", {
                          count: data.actuals_total,
                          amount: money(data.actuals_amount),
                        })}
                      </p>
                    ) : null}
                    {data.actuals.length === 0 ? (
                      <p className="text-text-muted">{t("drill.noActuals")}</p>
                    ) : (
                      <DataTable
                        columns={actualColumns}
                        data={data.actuals}
                        density="compact"
                        paginated={false}
                        resizableColumns={false}
                        storageKey="cockpit-drilldown-actuals"
                      />
                    )}
                    <TruncationNotice
                      shown={data.actuals.length}
                      total={data.actuals_total}
                      onLoadMore={loadMore}
                      loadingMore={loadingMore}
                    />
                  </section>
                  <section aria-labelledby="drill-commitments" className="space-y-f8">
                    <h3 id="drill-commitments" className={mfEntityForm.sectionTitle}>
                      {t("drill.commitments", { count: data.commitments.length })}
                    </h3>
                    {data.commitments.length === 0 ? (
                      <p className="text-text-muted">{t("drill.noCommitments")}</p>
                    ) : (
                      <DataTable
                        columns={commitmentColumns}
                        data={data.commitments}
                        density="compact"
                        paginated={false}
                        resizableColumns={false}
                        storageKey="cockpit-drilldown-commitments"
                      />
                    )}
                  </section>
                </>
              ) : null}
            </div>
          </>
        ) : null}
      </SheetContent>
      <ConfirmDialog
        open={toReverse !== null}
        onOpenChange={(open) => {
          if (!open) setToReverse(null);
        }}
        title={t("drill.reverse.title")}
        description={t("drill.reverse.description", {
          amount: toReverse ? money(toReverse.amount) : "",
        })}
        confirmLabel={t("drill.reverse.confirm")}
        destructive
        confirmDisabled={reason.trim().length === 0}
        onConfirm={async () => {
          if (!toReverse) return;
          try {
            await reverseBudgetActual({
              actual_id: toReverse.actual_id,
              expected_row_version: toReverse.row_version,
              reason: reason.trim(),
            });
          } catch (err) {
            // The entry may have changed elsewhere: reload so a retry sends its current version.
            setToReverse(null);
            setAttempt((n) => n + 1);
            throw err;
          }
          setAttempt((n) => n + 1);
        }}
      >
        <Textarea
          aria-label={t("drill.reverse.reason")}
          placeholder={t("drill.reverse.reason")}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
        />
      </ConfirmDialog>
    </Sheet>
  );
}
