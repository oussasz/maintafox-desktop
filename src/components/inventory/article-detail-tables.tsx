/**
 * Tables of the article detail views (stock positions, purchase history, where-used, equivalents,
 * repairable history, document links). Each is a compact shared `DataTable`: one line per row, the
 * identifying column frozen, quantities and amounts right-aligned with the shared formatters.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { Star } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { NegativeStockBadge } from "@/components/inventory/NegativeStockBadge";
import { StockTransferAction } from "@/components/inventory/StockTransferAction";
import {
  type PricedPurchase,
  type SupplierPriceSummary,
  summarizeSupplierPrices,
} from "@/components/inventory/supplier-price-history";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { mfEntityForm } from "@/design-system/tokens";
import { PROCUREMENT_STATUS_TONE, REPAIRABLE_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { formatSiteLabel } from "@/lib/display";
import { cn } from "@/lib/utils";
import type { InventoryArticleRow, InventoryStockBalanceRow } from "@/services/inventory-service";
import type {
  ArticleAssetUsage,
  ArticleEquivalent,
  ArticlePurchaseHistoryRow,
  ArticleRepairableHistory,
  InventoryDocumentLink,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

const END = { className: "text-end" } as const;

/** "—" in a cell without a value. */
function Dash() {
  return <span className="text-text-muted">—</span>;
}

// ─── Stock positions ───────────────────────────────────────────────

export function StockPositionsTable({
  rows,
  article,
  onTransferred,
}: {
  rows: InventoryStockBalanceRow[];
  article: InventoryArticleRow;
  onTransferred: () => void;
}) {
  const { t } = useTranslation("inventory");
  const { formatNumber, formatCurrency } = useFormatters();
  const columns = useMemo<ColumnDef<InventoryStockBalanceRow>[]>(() => {
    const qty = (n: number) => formatNumber(n, { maximumFractionDigits: 3 });
    return [
      {
        id: "location",
        header: t("detail.kpis.locations"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: b } }) => (
          <div className="flex items-center gap-f8">
            <span className="font-medium">
              {formatSiteLabel(b.warehouse_code, b.warehouse_name)}
              <span className="text-text-muted"> / </span>
              {formatSiteLabel(b.location_code, b.location_name)}
            </span>
            <NegativeStockBadge onHand={b.on_hand_qty} available={b.available_qty} />
          </div>
        ),
      },
      {
        id: "onHand",
        header: t("detail.kpis.onHand"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => <span className="tabular-nums">{qty(row.original.on_hand_qty)}</span>,
      },
      {
        id: "reserved",
        header: t("detail.kpis.reserved"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => <span className="tabular-nums">{qty(row.original.reserved_qty)}</span>,
      },
      {
        id: "available",
        header: t("detail.kpis.available"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => <span className="tabular-nums">{qty(row.original.available_qty)}</span>,
      },
      {
        id: "avgCost",
        header: t("detail.kpis.avgCost"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) =>
          row.original.moving_avg_unit_cost != null ? (
            <span className="tabular-nums">
              {formatCurrency(row.original.moving_avg_unit_cost)}
            </span>
          ) : (
            <span className="text-text-muted">{t("detail.stockPositions.notValued")}</span>
          ),
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        enableResizing: false,
        meta: END,
        cell: ({ row }) => (
          <div className="flex justify-end">
            <StockTransferAction
              article={article}
              balance={row.original}
              onTransferred={onTransferred}
            />
          </div>
        ),
      },
    ];
  }, [t, formatNumber, formatCurrency, article, onTransferred]);
  return (
    <DataTable
      columns={columns}
      data={rows}
      density="compact"
      paginated={false}
      scrollLabel={t("detail.tabs.stockPositions")}
      storageKey="article-stock-positions"
    />
  );
}

// ─── Purchase history ──────────────────────────────────────────────

/** Price history per supplier (UX L3-13): last and previous price, change, lowest and highest. */
function SupplierPriceTable({ rows }: { rows: readonly PricedPurchase[] }) {
  const { t } = useTranslation("inventory");
  const { formatCurrency, formatNumber, formatDate } = useFormatters();
  const summaries = useMemo(() => summarizeSupplierPrices(rows), [rows]);
  const columns = useMemo<ColumnDef<SupplierPriceSummary>[]>(
    () => [
      {
        id: "supplier",
        header: t("article.priceHistory.supplier"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: s } }) => (
          <div className="flex items-center gap-f8">
            <span>{s.supplierName ?? t("article.priceHistory.noSupplier")}</span>
            {s.lastOrderedAt ? (
              <span className="text-xs text-text-muted">({formatDate(s.lastOrderedAt)})</span>
            ) : null}
          </div>
        ),
      },
      {
        id: "last",
        header: t("article.priceHistory.last"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => (
          <span className="tabular-nums">{formatCurrency(row.original.lastPrice)}</span>
        ),
      },
      {
        id: "previous",
        header: t("article.priceHistory.previous"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) =>
          row.original.previousPrice != null ? (
            <span className="tabular-nums">{formatCurrency(row.original.previousPrice)}</span>
          ) : (
            <Dash />
          ),
      },
      {
        id: "change",
        header: t("article.priceHistory.change"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: s } }) =>
          s.changePct != null ? (
            <span
              className={cn(
                "tabular-nums",
                s.changePct > 0 && "text-tone-danger-fg",
                s.changePct < 0 && "text-tone-success-fg",
              )}
            >
              {`${s.changePct > 0 ? "+" : ""}${formatNumber(s.changePct, { maximumFractionDigits: 1 })} %`}
            </span>
          ) : (
            <Dash />
          ),
      },
      {
        id: "range",
        header: t("article.priceHistory.range"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: s } }) => (
          <span className="tabular-nums">
            {formatCurrency(s.minPrice)} – {formatCurrency(s.maxPrice)}
          </span>
        ),
      },
      {
        id: "purchases",
        header: t("article.priceHistory.purchases"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => (
          <span className="tabular-nums">{formatNumber(row.original.purchases)}</span>
        ),
      },
    ],
    [t, formatCurrency, formatNumber, formatDate],
  );
  if (summaries.length === 0) return null;
  return (
    <section className="space-y-f8" aria-labelledby="article-price-history">
      <h3 id="article-price-history" className={mfEntityForm.sectionTitle}>
        {t("article.priceHistory.title")}
      </h3>
      <DataTable
        columns={columns}
        data={summaries}
        density="compact"
        paginated={false}
        scrollLabel={t("article.priceHistory.title")}
        storageKey="article-price-history"
      />
    </section>
  );
}

export function PurchaseHistoryTable({
  rows,
  onOpenPurchaseOrder,
}: {
  rows: ArticlePurchaseHistoryRow[];
  onOpenPurchaseOrder?: ((purchaseOrderId: number) => void) | undefined;
}) {
  const { t } = useTranslation("inventory");
  const { formatNumber, formatCurrency, formatDate } = useFormatters();
  const columns = useMemo<ColumnDef<ArticlePurchaseHistoryRow>[]>(() => {
    const qty = (n: number) => formatNumber(n, { maximumFractionDigits: 3 });
    return [
      {
        id: "po",
        header: t("article.purchaseHistory.columns.po"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: r } }) =>
          onOpenPurchaseOrder ? (
            <Button
              type="button"
              variant="link"
              size="compact"
              className="px-0 font-medium"
              onClick={() => onOpenPurchaseOrder(r.purchase_order_id)}
            >
              {r.po_number}
            </Button>
          ) : (
            <span className="font-medium">{r.po_number}</span>
          ),
      },
      {
        id: "status",
        header: t("article.purchaseHistory.columns.status"),
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <StatusChip
            label={t(`procurement.statuses.${r.status}`, { defaultValue: r.status })}
            tone={toneOf(PROCUREMENT_STATUS_TONE, r.status)}
            flow="procurement"
            code={r.status}
          />
        ),
      },
      {
        id: "supplier",
        header: t("article.purchaseHistory.columns.supplier"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[9rem]" },
        cell: ({ row: { original: r } }) =>
          r.supplier_name ? <span title={r.supplier_name}>{r.supplier_name}</span> : <Dash />,
      },
      {
        id: "orderedQty",
        header: t("article.purchaseHistory.columns.orderedQty"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => <span className="tabular-nums">{qty(row.original.ordered_qty)}</span>,
      },
      {
        id: "receivedQty",
        header: t("article.purchaseHistory.columns.receivedQty"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => <span className="tabular-nums">{qty(row.original.received_qty)}</span>,
      },
      {
        id: "unitPrice",
        header: t("article.purchaseHistory.columns.unitPrice"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) =>
          row.original.unit_price != null ? (
            <span className="tabular-nums">{formatCurrency(row.original.unit_price)}</span>
          ) : (
            <Dash />
          ),
      },
      {
        id: "orderedAt",
        header: t("article.purchaseHistory.columns.orderedAt"),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.ordered_at ? formatDate(row.original.ordered_at) : <Dash />,
      },
    ];
  }, [t, formatNumber, formatCurrency, formatDate, onOpenPurchaseOrder]);
  return (
    <div className="space-y-f13">
      <SupplierPriceTable rows={rows} />
      <DataTable
        columns={columns}
        data={rows}
        density="compact"
        paginated={false}
        scrollLabel={t("article.sections.purchaseHistory")}
        storageKey="article-purchase-history"
      />
    </div>
  );
}

// ─── Where used ────────────────────────────────────────────────────

export function UsedOnTable({ rows }: { rows: ArticleAssetUsage[] }) {
  const { t } = useTranslation("inventory");
  const { formatNumber } = useFormatters();
  const columns = useMemo<ColumnDef<ArticleAssetUsage>[]>(
    () => [
      {
        id: "equipment",
        header: t("article.usedOn.columns.equipment"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: u } }) => (
          <div className="flex items-center gap-f8">
            <span className="font-medium">{u.asset_code}</span>
            <span className="text-text-secondary">{u.asset_name}</span>
          </div>
        ),
      },
      {
        id: "quantity",
        header: t("article.usedOn.columns.quantity"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => (
          <span className="tabular-nums">{formatNumber(row.original.quantity)}</span>
        ),
      },
      {
        id: "critical",
        header: t("article.usedOn.columns.critical"),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.is_critical_spare ? (
            <StatusChip tone="danger" label={t("article.usedOn.critical")} />
          ) : (
            <Dash />
          ),
      },
    ],
    [t, formatNumber],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      density="compact"
      paginated={false}
      scrollLabel={t("article.sections.usedOn")}
      storageKey="article-used-on"
    />
  );
}

// ─── Equivalents ───────────────────────────────────────────────────

export function EquivalentsTable({
  rows,
  typeLabel,
  onRemove,
}: {
  rows: ArticleEquivalent[];
  typeLabel: (code: string) => string;
  onRemove: (row: ArticleEquivalent) => void;
}) {
  const { t } = useTranslation("inventory");
  const { t: tc } = useTranslation("common");
  const columns = useMemo<ColumnDef<ArticleEquivalent>[]>(
    () => [
      {
        id: "equivalent",
        header: t("article.equivalents.columns.equivalent"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: eq } }) => (
          <span className="font-medium">
            {eq.equivalent_code} — {eq.equivalent_name}
          </span>
        ),
      },
      {
        id: "type",
        header: t("article.equivalents.columns.type"),
        enableSorting: false,
        cell: ({ row }) => typeLabel(row.original.equivalence_type),
      },
      {
        id: "bidirectional",
        header: t("article.equivalents.columns.bidirectional"),
        enableSorting: false,
        cell: ({ row }) => (row.original.is_bidirectional === 1 ? tc("action.yes") : <Dash />),
      },
      {
        id: "notes",
        header: t("article.equivalents.columns.notes"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[9rem]" },
        cell: ({ row }) =>
          row.original.notes ? (
            <span title={row.original.notes}>{row.original.notes}</span>
          ) : (
            <Dash />
          ),
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        enableResizing: false,
        meta: END,
        cell: ({ row }) => (
          <PermissionGate permission={P.INV_MANAGE}>
            <Button
              size="compact"
              variant="ghost"
              className="text-tone-danger-fg hover:text-tone-danger-fg"
              onClick={() => onRemove(row.original)}
            >
              {t("article.equivalents.remove")}
            </Button>
          </PermissionGate>
        ),
      },
    ],
    [t, tc, typeLabel, onRemove],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      density="compact"
      paginated={false}
      scrollLabel={t("article.sections.equivalents")}
      storageKey="article-equivalents"
    />
  );
}

// ─── Repairable history ────────────────────────────────────────────

export function RepairableHistoryTable({ rows }: { rows: ArticleRepairableHistory[] }) {
  const { t } = useTranslation("inventory");
  const { formatNumber, formatCurrency, formatDate } = useFormatters();
  const columns = useMemo<ColumnDef<ArticleRepairableHistory>[]>(
    () => [
      {
        id: "order",
        header: t("article.repairableHistory.columns.order"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row }) => <span className="font-medium">{row.original.order_code}</span>,
      },
      {
        id: "status",
        header: t("article.repairableHistory.columns.status"),
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <StatusChip
            label={t(`procurement.repairableStatuses.${r.status}`, { defaultValue: r.status })}
            tone={toneOf(REPAIRABLE_STATUS_TONE, r.status)}
            flow="repairable"
            code={r.status}
          />
        ),
      },
      {
        id: "qty",
        header: t("article.repairableHistory.columns.qty"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) => (
          <span className="tabular-nums">
            {formatNumber(row.original.quantity, { maximumFractionDigits: 3 })}
          </span>
        ),
      },
      {
        id: "reason",
        header: t("article.repairableHistory.columns.reason"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[9rem]" },
        cell: ({ row }) =>
          row.original.reason ? (
            <span title={row.original.reason}>{row.original.reason}</span>
          ) : (
            <Dash />
          ),
      },
      {
        id: "cost",
        header: t("article.repairableHistory.columns.cost"),
        enableSorting: false,
        meta: END,
        cell: ({ row }) =>
          row.original.repair_cost != null ? (
            <span className="tabular-nums">{formatCurrency(row.original.repair_cost)}</span>
          ) : (
            <Dash />
          ),
      },
      {
        id: "date",
        header: t("article.repairableHistory.columns.date"),
        enableSorting: false,
        cell: ({ row }) => formatDate(row.original.created_at),
      },
    ],
    [t, formatNumber, formatCurrency, formatDate],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      density="compact"
      paginated={false}
      scrollLabel={t("article.sections.repairableHistory")}
      storageKey="article-repairable-history"
    />
  );
}

// ─── Document links ────────────────────────────────────────────────

export function DocumentLinksTable({
  rows,
  purposeLabel,
}: {
  rows: InventoryDocumentLink[];
  purposeLabel: (code: string) => string;
}) {
  const { t } = useTranslation("inventory");
  const { formatDate } = useFormatters();
  const columns = useMemo<ColumnDef<InventoryDocumentLink>[]>(
    () => [
      {
        id: "ref",
        header: t("article.documents.columns.ref"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row }) => <span className="font-medium">{row.original.document_ref}</span>,
      },
      {
        id: "purpose",
        header: t("article.documents.columns.purpose"),
        enableSorting: false,
        cell: ({ row }) => purposeLabel(row.original.link_purpose),
      },
      {
        id: "primary",
        header: t("article.documents.columns.primary"),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.is_primary === 1 ? (
            <StatusChip tone="info" icon={Star} label={t("article.documents.columns.primary")} />
          ) : (
            <Dash />
          ),
      },
      {
        id: "validFrom",
        header: t("article.documents.columns.validFrom"),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.valid_from ? formatDate(row.original.valid_from) : <Dash />,
      },
    ],
    [t, purposeLabel, formatDate],
  );
  return (
    <DataTable
      columns={columns}
      data={rows}
      density="compact"
      paginated={false}
      scrollLabel={t("article.sections.documents")}
      storageKey="article-documents"
    />
  );
}
