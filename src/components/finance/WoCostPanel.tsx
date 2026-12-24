/**
 * OT cost panel (OT detail). Closed, one line: estimate, actual, what needs attention and the
 * settlement state. "Détail" opens estimated vs planned vs committed vs actual by category, the
 * cost centre the OT settles to and its settlement into the budget (posted / pending with the
 * reason).
 *
 * Every figure comes from the record that carries it (labour entries, stock ledger, purchase
 * documents, OT estimate) — see `finance::wo_costing`. Nothing is typed twice and no missing
 * figure is shown as zero: a missing estimate or plan reads "—", unpriced hours and unvalued
 * parts are listed so they can be fixed.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, PencilLine } from "lucide-react";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { WoCostEstimateDialog } from "@/components/finance/WoCostEstimateDialog";
import { COST_BUCKETS, SETTLEMENT_STATUS_TONE } from "@/components/finance/finance-tone";
import { useFinanceCatalogs } from "@/components/finance/use-finance-catalogs";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { mfCard, mfEntityForm } from "@/design-system/tokens";
import { type Tone, mfTone, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import { onWoCostChanged } from "@/lib/wo-cost-events";
import {
  type WoCostFigures,
  type WoCostView,
  getWoCostView,
} from "@/services/finance-cost-service";
import { P } from "@shared/rbac/permissions.generated";

export interface WoCostPanelProps {
  woId: number;
  /** OT status code; a change reloads the panel (close settles, reopen reverses). */
  status: string;
  /** Version of the OT record: a saved plan or an assignment re-reads the cost. */
  rowVersion: number;
  /** Actions of the closed line, before "Détail"; a full-width child drops under the line. */
  actions?: ReactNode;
}

const ROWS = [...COST_BUCKETS, "total"] as const;
/** The closed card: one wrapping line; the detail and any full-width action drop under it. */
const LINE = cn(mfCard.panel, "flex flex-wrap items-center gap-x-f13 gap-y-f8 py-f8");
type Row = (typeof ROWS)[number];

/** Variance of the actual against the estimate, else against the plan. */
export function costVariance(
  f: WoCostFigures,
): { base: "estimated" | "planned"; amount: number } | null {
  // Nothing booked yet: no gap to show (not "-<estimate>" before the first entry, L7-23).
  if (Math.abs(f.actual) < 0.005) return null;
  if (f.estimated != null && f.estimated > 0) {
    return { base: "estimated", amount: f.actual - f.estimated };
  }
  if (f.planned != null && f.planned > 0) return { base: "planned", amount: f.actual - f.planned };
  return null;
}

/**
 * A gap under 2 % of its base (rounding, a rate change of a few dinars) is not a drift: it is
 * shown as "—", never in red (L7-23).
 */
export function isNegligibleVariance(
  variance: { base: "estimated" | "planned"; amount: number },
  f: WoCostFigures,
): boolean {
  const base = (variance.base === "estimated" ? f.estimated : f.planned) ?? 0;
  return Math.abs(variance.amount) < Math.max(0.005, base * 0.02);
}

export function WoCostPanel({ woId, status, rowVersion, actions }: WoCostPanelProps) {
  const { t } = useTranslation("budget");
  const { formatCurrency, formatNumber, formatDate } = useFormatters();
  const { can } = usePermissions();
  const { periodLabel } = useFinanceCatalogs();
  const [view, setView] = useState<WoCostView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [showLines, setShowLines] = useState(false);
  const [estimateOpen, setEstimateOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setView(await getWoCostView(woId));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [woId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the OT re-reads the cost
  useEffect(() => {
    void load();
  }, [load, status, rowVersion]);

  // Labour or parts booked on this work order (execution controls) change its actuals: re-read.
  useEffect(() => onWoCostChanged(woId, () => void load()), [woId, load]);

  if (loading && !view) {
    return (
      <div className={LINE}>
        <LoadingState label={t("woCost.loading")} />
        <Fragment key="actions">{actions}</Fragment>
      </div>
    );
  }
  if (error && !view) {
    return (
      <div className={LINE}>
        <div className="basis-full">
          <ErrorState error={error} title={t("woCost.loadError")} onRetry={() => void load()} />
        </div>
        <Fragment key="actions">{actions}</Fragment>
      </div>
    );
  }
  if (!view) return null;

  const b = view.breakdown;
  // A rounding residue is 0, never "-0,00 DA".
  const money = (v: number | null | undefined) =>
    v == null ? "—" : formatCurrency(Math.abs(v) < 0.005 ? 0 : v, b.currency_code);
  const settlement = view.settlements[0] ?? null;
  const editable = can(P.OT_EDIT) && b.status_code !== "closed" && b.status_code !== "cancelled";

  const notices: { key: string; tone: Tone; text: string }[] = [];
  if (!b.cost_center) {
    notices.push({ key: "cc", tone: "attention", text: t("woCost.notice.noCostCenter") });
  }
  if (b.unpriced_labor_hours > 0) {
    notices.push({
      key: "rate",
      tone: "warning",
      text: t("woCost.notice.unpricedHours", { hours: formatNumber(b.unpriced_labor_hours) }),
    });
  }
  if (b.unvalued_parts_qty > 0) {
    notices.push({
      key: "unvalued",
      tone: "warning",
      text: t("woCost.notice.unvaluedParts", { qty: formatNumber(b.unvalued_parts_qty) }),
    });
  }
  if (!b.overtime_captured && b.labor_hours > 0) {
    notices.push({ key: "ot", tone: "info", text: t("woCost.notice.overtimeNotCaptured") });
  }
  if (settlement?.duplicate_active) {
    notices.push({ key: "dup", tone: "danger", text: t("woCost.notice.duplicateSettlement") });
  }

  // Said on the closed line: the missing cost centre and a double settlement by name, the other
  // warnings by their number.
  const otherWarnings = notices.filter(
    (n) => n.key !== "cc" && n.key !== "dup" && n.tone !== "info",
  ).length;

  return (
    <div className={LINE}>
      <h4 className={mfEntityForm.sectionTitle}>{t("woCost.summary.title")}</h4>
      {(["estimated", "actual"] as const).map((figure) => (
        <p key={figure} className="whitespace-nowrap text-sm">
          <span className="text-text-muted">{t(`woCost.col.${figure}`)} </span>
          <span className="font-semibold tabular-nums">{money(b.total[figure])}</span>
        </p>
      ))}
      {!b.cost_center ? (
        <p className={cn("flex items-center gap-f5 text-sm", mfTone.attention.text)}>
          <AlertTriangle className="size-f13 shrink-0" aria-hidden />
          {t("woCost.summary.noCostCenter")}
        </p>
      ) : null}
      {settlement?.duplicate_active ? (
        <p className={cn("flex items-center gap-f5 text-sm font-medium", mfTone.danger.text)}>
          <AlertTriangle className="size-f13 shrink-0" aria-hidden />
          {t("woCost.summary.duplicateSettlement")}
        </p>
      ) : null}
      {otherWarnings > 0 ? (
        <p className={cn("flex items-center gap-f5 text-sm", mfTone.warning.text)}>
          <AlertTriangle className="size-f13 shrink-0" aria-hidden />
          {t(b.cost_center ? "woCost.summary.warnings" : "woCost.summary.otherWarnings", {
            count: otherWarnings,
          })}
        </p>
      ) : null}
      {settlement ? (
        <StatusChip
          tone={toneOf(SETTLEMENT_STATUS_TONE, settlement.status)}
          flow="settlement"
          code={settlement.status}
          label={t(`settlement.status.${settlement.status}`)}
          {...(settlement.pending_reason
            ? { title: t(`settlement.reason.${settlement.pending_reason}`) }
            : {})}
        />
      ) : null}
      <span className="ms-auto" aria-hidden />
      <Fragment key="actions">{actions}</Fragment>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {t("woCost.summary.detail")}
        {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
      </Button>
      {expanded ? (
        <div className="order-last basis-full space-y-f13 border-t border-surface-border pt-f13">
          <div className="flex flex-wrap items-center justify-between gap-f8">
            <p className="min-w-0 text-xs text-text-muted">
              {b.cost_center
                ? t("woCost.costCenter", {
                    code: b.cost_center.code,
                    name: b.cost_center.name,
                    source: t(`woCost.ccSource.${b.cost_center.source}`),
                  })
                : t("woCost.noCostCenter")}
            </p>
            {editable ? (
              <Button size="sm" variant="outline" onClick={() => setEstimateOpen(true)}>
                <PencilLine aria-hidden />
                {b.estimate ? t("woCost.editEstimate") : t("woCost.addEstimate")}
              </Button>
            ) : null}
          </div>

          <CategoryTable breakdown={b} money={money} />
          {b.labor_overtime_amount > 0 ? (
            <p className="text-xs text-text-muted">
              {t("woCost.overtimeShare", { amount: money(b.labor_overtime_amount) })}
            </p>
          ) : null}
          {b.planned_labor_gap ? (
            <p className="text-xs text-text-muted">
              {t(`woCost.plannedGap.${b.planned_labor_gap}`)}
            </p>
          ) : null}

          {notices.length > 0 ? (
            <ul className="space-y-f5">
              {notices.map((n) => (
                <li
                  key={n.key}
                  className={cn(
                    "flex items-start gap-f8 rounded-tile border px-f13 py-f8 text-sm",
                    mfTone[n.tone].panel,
                  )}
                >
                  <AlertTriangle
                    className={cn("mt-f3 size-f13 shrink-0", mfTone[n.tone].text)}
                    aria-hidden
                  />
                  <span>{n.text}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {settlement ? (
            <div className="rounded-tile border border-surface-border bg-surface-2/80 px-f13 py-f8 text-sm">
              {settlement.status === "posted" ? (
                <span>
                  {t("woCost.settlement.posted", {
                    amount: money(settlement.total_amount),
                    cc: settlement.cost_center_code ?? "—",
                    period: settlement.period_month
                      ? `${periodLabel(settlement.period_month)} · ${settlement.fiscal_year ?? ""}`
                      : "—",
                    date: formatDate(settlement.posted_at),
                  })}
                  {Math.abs(view.late_cost_total) >= 0.005
                    ? ` ${t("woCost.settlement.lateCosts", { amount: money(view.late_cost_total) })}`
                    : null}
                </span>
              ) : settlement.status === "pending" ? (
                <span>
                  {t("woCost.settlement.pending", {
                    reason: t(`settlement.reason.${settlement.pending_reason ?? "unknown"}`),
                  })}{" "}
                  {t(`settlement.fix.${settlement.pending_reason ?? "unknown"}`)}
                </span>
              ) : (
                <span>
                  {t("woCost.settlement.reversed", {
                    date: formatDate(settlement.reversed_at),
                    reason: settlement.reversal_reason ?? "—",
                  })}
                </span>
              )}
            </div>
          ) : b.status_code === "closed" ? null : (
            <p className="text-xs text-text-muted">{t("woCost.settlement.onClose")}</p>
          )}

          <Button
            type="button"
            variant="ghost"
            size="compact"
            aria-expanded={showLines}
            onClick={() => setShowLines((v) => !v)}
          >
            {showLines ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            {t("woCost.details", {
              // Not the lines: they are withheld without the finance right.
              labor: view.labor_line_count,
              parts: b.parts_lines.length,
              purchases: b.purchase_lines.length,
            })}
          </Button>
          {showLines ? (
            <div className="space-y-f13 text-sm">
              <CostLines
                title={t("woCost.lines.labor")}
                empty={
                  view.labor_lines_hidden
                    ? t("woCost.lines.laborHidden")
                    : t("woCost.lines.noLabor")
                }
                head={[
                  t("woCost.lines.who"),
                  t("woCost.lines.craft"),
                  t("woCost.lines.hours"),
                  t("woCost.lines.rate"),
                  t("woCost.lines.amount"),
                ]}
                rows={b.labor_lines.map((l) => [
                  `${l.person_name ?? "—"}${l.is_overtime ? ` · ${t("woCost.lines.overtime")}` : ""}`,
                  l.skill_label ?? "—",
                  formatNumber(l.hours),
                  l.hourly_rate == null
                    ? t("woCost.lines.noRate")
                    : l.rate_source === "rate_card"
                      ? `${money(l.hourly_rate)} · ${t("woCost.lines.rateCard")}`
                      : money(l.hourly_rate),
                  money(l.amount),
                ])}
              />
              <CostLines
                title={t("woCost.lines.parts")}
                empty={t("woCost.lines.noParts")}
                head={[
                  t("woCost.lines.article"),
                  t("woCost.lines.issued"),
                  t("woCost.lines.returned"),
                  t("woCost.lines.amount"),
                ]}
                rows={b.parts_lines.map((l) => [
                  `${l.article_code} — ${l.article_name}${l.stock_backed ? "" : ` · ${t("woCost.lines.nonStock")}`}`,
                  formatNumber(l.issued_qty),
                  formatNumber(l.returned_qty),
                  money(l.amount),
                ])}
              />
              <CostLines
                title={t("woCost.lines.purchases")}
                empty={t("woCost.lines.noPurchases")}
                head={[
                  t("woCost.lines.po"),
                  t("woCost.lines.item"),
                  t("woCost.lines.ordered"),
                  t("woCost.lines.received"),
                  t("woCost.lines.open"),
                ]}
                rows={b.purchase_lines.map((l) => [
                  `${l.po_number}${l.supplier_name ? ` · ${l.supplier_name}` : ""}`,
                  `${l.article_name} (${t(`woCost.lines.demand.${l.demand_source_type}`)})`,
                  money(l.ordered_amount),
                  money(l.received_amount),
                  l.open_commitment > 0 ? money(l.open_commitment) : "—",
                ])}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {estimateOpen ? (
        <WoCostEstimateDialog
          open={estimateOpen}
          onOpenChange={setEstimateOpen}
          workOrderId={woId}
          workOrderCode={b.work_order_code}
          estimate={b.estimate}
          currentCostCenterLabel={
            b.cost_center ? `${b.cost_center.code} — ${b.cost_center.name}` : null
          }
          canChangeCostCenter={can(P.FIN_POST)}
          resolvedCostCenterLabel={
            b.cost_center && b.cost_center.source !== "estimate_override"
              ? `${b.cost_center.code} — ${b.cost_center.name}`
              : null
          }
          onSaved={() => void load()}
        />
      ) : null}
    </div>
  );
}

/** The costs of an OT by category and figure; the last row is the total. */
function CategoryTable({
  breakdown: b,
  money,
}: {
  breakdown: WoCostView["breakdown"];
  money: (v: number | null | undefined) => string;
}) {
  const { t } = useTranslation("budget");
  const { categoryLabel } = useFinanceCatalogs();
  const rows = useMemo<{ row: Row; f: WoCostFigures }[]>(
    () => ROWS.map((row) => ({ row, f: b[row] })),
    [b],
  );
  const columns = useMemo<ColumnDef<{ row: Row; f: WoCostFigures }>[]>(() => {
    const figure = (
      id: "estimated" | "planned" | "committed" | "actual",
    ): ColumnDef<{ row: Row; f: WoCostFigures }> => ({
      id,
      header: t(`woCost.col.${id}`),
      enableSorting: false,
      meta: { className: "text-end" },
      cell: ({ row }) => {
        const { f } = row.original;
        const value = id === "committed" ? (f.committed > 0 ? f.committed : null) : f[id];
        return (
          <span
            className={cn(
              "font-mono tabular-nums",
              row.original.row === "total" && "font-semibold",
            )}
          >
            {money(value)}
          </span>
        );
      },
    });
    return [
      {
        id: "category",
        header: t("woCost.col.category"),
        enableSorting: false,
        cell: ({ row }) => (
          <span className={cn(row.original.row === "total" && "font-semibold text-text-primary")}>
            {row.original.row === "total" ? t("woCost.total") : categoryLabel(row.original.row)}
          </span>
        ),
      },
      figure("estimated"),
      figure("planned"),
      figure("committed"),
      figure("actual"),
      {
        id: "variance",
        header: t("woCost.col.variance"),
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) => {
          const { f } = row.original;
          const gap = costVariance(f);
          const negligible = gap != null && isNegligibleVariance(gap, f);
          const variance = negligible ? null : gap;
          const over = variance != null && variance.amount > 0;
          return (
            <span
              className={cn(
                "font-mono tabular-nums",
                row.original.row === "total" && "font-semibold",
                over ? mfTone.danger.text : "text-text-muted",
              )}
              title={
                variance
                  ? t(`woCost.varianceBase.${variance.base}`)
                  : negligible
                    ? t("woCost.varianceNegligible")
                    : undefined
              }
            >
              {variance ? `${over ? "+" : ""}${money(variance.amount)}` : "—"}
            </span>
          );
        },
      },
    ];
  }, [t, money, categoryLabel]);
  return (
    <DataTable
      columns={columns}
      data={rows}
      density="compact"
      paginated={false}
      resizableColumns={false}
      scrollLabel={t("woCost.tableCaption", { code: b.work_order_code })}
      storageKey="wo-cost-categories"
    />
  );
}

/** One list of the OT's cost lines (time, parts, purchases): the first column text, the rest figures. */
function CostLines({
  title,
  empty,
  head,
  rows,
}: {
  title: string;
  empty: string;
  head: string[];
  rows: string[][];
}) {
  const columns = useMemo<ColumnDef<string[]>[]>(
    () =>
      head.map((h, i) => ({
        id: `col-${i}`,
        header: h,
        enableSorting: false,
        meta: i === 0 ? { grow: true, growMinClass: "min-w-[9rem]" } : { className: "text-end" },
        cell: ({ row }) => {
          const text = row.original[i] ?? "";
          return i === 0 ? (
            <span title={text}>{text}</span>
          ) : (
            <span className="font-mono tabular-nums">{text}</span>
          );
        },
      })),
    [head],
  );
  return (
    <section aria-label={title} className="space-y-f5">
      <h5 className="font-semibold text-text-secondary">{title}</h5>
      {rows.length === 0 ? (
        <p className="text-text-muted">{empty}</p>
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          density="compact"
          paginated={false}
          resizableColumns={false}
          storageKey={`wo-cost-lines-${head.length}`}
        />
      )}
    </section>
  );
}
