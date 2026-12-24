/**
 * Issue desk: the storekeeper scans (or types) a part, picks the work order it goes to and
 * issues it. The issue posts through `issue_inventory_stock_to_work_order`, the same ISSUE
 * movement as part usage on the work order (reservation consumed, average cost, lots FEFO).
 *
 * The scan field works with a keyboard-wedge scanner: the scanner types the code and presses
 * Enter, which looks the code up; Enter in the quantity field issues.
 *
 * An open reservation of the chosen work order for the article is preselected with what is left to
 * issue; whatever the storekeeper chooses or types is never overwritten.
 *
 * The quantity may be typed in another unit than the article's stock unit (grams of a part kept
 * in kilograms, a bag of a part kept in kilograms…): the stock quantity it stands for is shown
 * live and checked against the stock; the ledger and the cost count in the stock unit, the
 * movement keeps the unit and quantity typed.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { PackageCheck, Printer, ScanLine } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { printIssueSlip } from "@/components/inventory/IssueSlipPrint";
import { PartsToIssuePanel } from "@/components/inventory/PartsToIssuePanel";
import { WorkOrderReferencePicker } from "@/components/inventory/WorkOrderReferencePicker";
import {
  compatibleEntryUnits,
  toStockQuantity,
  useEntryFactor,
} from "@/components/inventory/entered-unit";
import {
  MeasureUnitSelect,
  unitSymbol,
  useMeasureUnits,
} from "@/components/lookups/MeasureUnitPicker";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/data-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import type { Tone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  type InventoryArticleRow,
  type IssueOutcome,
  type LotStock,
  type ScanResolution,
  isLotTracked,
  issueInventoryStockToWorkOrder,
  listInventoryArticles,
  listInventoryExpiringLots,
  listInventoryLotStock,
  listInventoryReservations,
  listInventoryStockBalances,
  resolveInventoryScan,
  returnInventoryStock,
} from "@/services/inventory-service";
import { pushAppToast } from "@/store/app-toast-store";
import type { InventoryStockBalance, StockReservation, WorkOrder } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

/** Expiry warning windows offered (days). */
export const EXPIRY_WINDOWS = [30, 60, 90] as const;
const AUTO_LOT = "auto";
const DIRECT_ISSUE = "direct";
/** Reservation source types written by the WO module and by the desk. */
const WORK_ORDER_SOURCES: ReadonlySet<string> = new Set([
  "WO",
  "WORK_ORDER",
  "WORK_ORDER_PART",
  "work_order",
]);
const OPEN_RESERVATION_STATUSES: ReadonlySet<string> = new Set(["active", "partial"]);

/** First lot a FEFO pick would take: the earliest-expiring lot that has not expired. */
export function fefoSuggestion(lots: LotStock[]): LotStock | null {
  return (
    lots.find((l) => l.quantity > 0 && (l.days_to_expiry == null || l.days_to_expiry >= 0)) ?? null
  );
}

/** Tone of an expiry: expired = danger, within 30 days = warning, later = neutral. */
export function expiryTone(daysToExpiry: number | null): Tone {
  if (daysToExpiry == null) return "neutral";
  if (daysToExpiry < 0) return "danger";
  if (daysToExpiry <= 30) return "warning";
  return "neutral";
}

export interface InventoryIssueDeskProps {
  /** Bumped by the page refresh button. */
  reloadToken?: number;
}

export function InventoryIssueDesk({ reloadToken = 0 }: InventoryIssueDeskProps) {
  const { t, i18n } = useTranslation("inventory");
  const { formatNumber, formatCurrency, formatDate } = useFormatters();
  const qty = useCallback(
    (v: number) => formatNumber(v, { maximumFractionDigits: 3 }),
    [formatNumber],
  );

  const scanRef = useRef<HTMLInputElement>(null);
  const [scanValue, setScanValue] = useState("");
  // Bumped when a part "à sortir" is issued above: the stock figures below are read again.
  const [stockVersion, setStockVersion] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<unknown>(null);
  const [scan, setScan] = useState<ScanResolution | null>(null);
  const [articleRow, setArticleRow] = useState<InventoryArticleRow | null>(null);

  const [workOrder, setWorkOrder] = useState<WorkOrder | null>(null);
  const [workOrderCode, setWorkOrderCode] = useState<string | null>(null);

  // All stock rows of the scanned article, tagged with it (null until read).
  const [stock, setStock] = useState<{ articleId: number; rows: InventoryStockBalance[] } | null>(
    null,
  );
  // Location of a scanned serial / lot.
  const [lotLocationId, setLotLocationId] = useState<number | null>(null);
  const [reservations, setReservations] = useState<StockReservation[]>([]);
  // Parts already issued to the chosen work order: what can be returned to stock.
  const [returnable, setReturnable] = useState<StockReservation[]>([]);
  const [returnChoice, setReturnChoice] = useState("");
  const [returning, setReturning] = useState(false);
  const [lots, setLots] = useState<LotStock[]>([]);
  const [contextError, setContextError] = useState<unknown>(null);

  const [locationId, setLocationId] = useState<number>(0);
  const [reservationChoice, setReservationChoice] = useState<string>(DIRECT_ISSUE);
  const [lotChoice, setLotChoice] = useState<string>(AUTO_LOT);
  const [quantity, setQuantity] = useState("");
  // The quantity shown was filled from a reservation, not typed or scanned.
  const [autoQuantity, setAutoQuantity] = useState(false);
  // What the storekeeper chose or typed for this article: never overwritten.
  const pickedReservation = useRef(false);
  const typedQuantity = useRef(false);
  const chosenLocation = useRef<number | null>(null);
  /** Unit the quantity is typed in; null = the article's stock unit. */
  const [entryUnitId, setEntryUnitId] = useState<number | null>(null);
  const { units } = useMeasureUnits();
  const [issuing, setIssuing] = useState(false);
  const [issueError, setIssueError] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<{
    result: IssueOutcome;
    articleCode: string;
    articleName: string | null;
    locationLabel: string | null;
    unit: string;
  } | null>(null);

  const [expiryWindow, setExpiryWindow] = useState<number>(EXPIRY_WINDOWS[0]);
  const [expiring, setExpiring] = useState<LotStock[]>([]);
  const [expiringLoading, setExpiringLoading] = useState(false);
  const [expiringError, setExpiringError] = useState<unknown>(null);
  const [expiringVersion, setExpiringVersion] = useState(0);

  const tracked = articleRow ? isLotTracked(articleRow) : false;
  // Stock unit of the article: what balances, reservations and lots count in.
  const unit = articleRow?.unit_symbol ?? scan?.unit_code ?? "";
  const stockUnitId = articleRow?.unit_value_id ?? null;
  const entry = useEntryFactor(scan?.article_id ?? null, entryUnitId, stockUnitId);
  const entryUnit = entryUnitId != null ? units.find((u) => u.id === entryUnitId) : undefined;
  const entryUnitLabel = entryUnit ? unitSymbol(entryUnit) : unit;
  const openReservations = useMemo(
    () =>
      reservations.filter(
        (r) => r.article_id === scan?.article_id && r.source_id === workOrder?.id,
      ),
    [reservations, scan, workOrder],
  );
  const selectedReservation = useMemo(
    () => openReservations.find((r) => String(r.id) === reservationChoice) ?? null,
    [openReservations, reservationChoice],
  );
  const effectiveLocationId = selectedReservation?.location_id ?? locationId;

  const clearAutoQuantity = useCallback(() => {
    if (!autoQuantity) return;
    setQuantity("");
    setAutoQuantity(false);
  }, [autoQuantity]);

  const forgetChoices = () => {
    pickedReservation.current = false;
    typedQuantity.current = false;
    chosenLocation.current = null;
    setAutoQuantity(false);
    setLotLocationId(null);
  };

  // ── Expiry warning list ──────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setExpiringLoading(true);
    setExpiringError(null);
    listInventoryExpiringLots(expiryWindow)
      .then((rows) => {
        if (!cancelled) setExpiring(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) setExpiringError(err);
      })
      .finally(() => {
        if (!cancelled) setExpiringLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expiryWindow, expiringVersion, reloadToken, stockVersion]);

  // ── Stock of the scanned article ─────────────────────────────────────────────
  useEffect(() => {
    if (!scan) {
      setStock(null);
      setArticleRow(null);
      return;
    }
    let cancelled = false;
    setContextError(null);
    Promise.all([
      listInventoryStockBalances({ article_id: scan.article_id, warehouse_id: null }),
      listInventoryArticles({ search: scan.article_code }),
    ])
      .then(([balanceRows, articleRows]) => {
        if (cancelled) return;
        const stocked = balanceRows.filter((b) => b.available_qty > 0);
        setStock({ articleId: scan.article_id, rows: balanceRows });
        setArticleRow(articleRows.find((a) => a.id === scan.article_id) ?? null);
        setLocationId((current) => {
          if (current > 0 && stocked.some((b) => b.location_id === current)) return current;
          const preferred = articleRows.find(
            (a) => a.id === scan.article_id,
          )?.preferred_location_id;
          const pick =
            stocked.find((b) => b.location_id === preferred) ??
            [...stocked].sort((a, b) => b.available_qty - a.available_qty)[0];
          return pick?.location_id ?? 0;
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) setContextError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [scan, reloadToken, stockVersion]);

  // ── Planned parts of the work order for this article ─────────────────────────
  useEffect(() => {
    if (!scan || !workOrder) {
      setReservations([]);
      setReturnable([]);
      setReservationChoice(DIRECT_ISSUE);
      return;
    }
    let cancelled = false;
    listInventoryReservations({
      article_id: scan.article_id,
      source_id: workOrder.id,
      include_inactive: true,
    })
      .then((rows) => {
        if (cancelled) return;
        setReturnable(
          rows.filter(
            (r) =>
              r.source_id === workOrder.id &&
              WORK_ORDER_SOURCES.has(r.source_type) &&
              r.quantity_issued > 0,
          ),
        );
        setReservations(
          rows.filter(
            (r) =>
              r.source_id === workOrder.id &&
              WORK_ORDER_SOURCES.has(r.source_type) &&
              OPEN_RESERVATION_STATUSES.has(r.status) &&
              r.quantity_reserved - r.quantity_issued > 0,
          ),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) setContextError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [scan, workOrder, stockVersion]);

  // ── Lots at the chosen location ──────────────────────────────────────────────
  useEffect(() => {
    if (!scan || !tracked || effectiveLocationId <= 0) {
      setLots([]);
      return;
    }
    let cancelled = false;
    listInventoryLotStock(scan.article_id, effectiveLocationId)
      .then((rows) => {
        if (cancelled) return;
        const inStock = rows.filter((l) => l.quantity > 0);
        setLots(inStock);
        setLotChoice((current) =>
          current !== AUTO_LOT && inStock.some((l) => String(l.lot_id) === current)
            ? current
            : AUTO_LOT,
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) setContextError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [scan, tracked, effectiveLocationId]);

  // ── Preselect the reservation of this work order ─────────────────────────────
  useEffect(() => {
    if (!scan || !workOrder || stock?.articleId !== scan.article_id) return;
    const current = openReservations.find((r) => String(r.id) === reservationChoice);
    // The chosen reservation is gone (issued or released meanwhile).
    if (reservationChoice !== DIRECT_ISSUE && !current) {
      setReservationChoice(DIRECT_ISSUE);
      clearAutoQuantity();
      return;
    }
    if (pickedReservation.current) return;
    if (scan.lot_id != null && lotLocationId == null) return;
    const wanted = chosenLocation.current ?? lotLocationId;
    const candidates = openReservations.filter((r) => wanted == null || r.location_id === wanted);
    const pick =
      candidates.find((r) => r === current) ??
      candidates.find((r) =>
        stock.rows.some((b) => b.location_id === r.location_id && b.on_hand_qty > 0),
      ) ??
      candidates[0];
    if (!pick) return;
    setReservationChoice(String(pick.id));
  }, [
    scan,
    workOrder,
    stock,
    lotLocationId,
    openReservations,
    reservationChoice,
    clearAutoQuantity,
  ]);

  const returnTarget =
    returnable.find((r) => String(r.id) === returnChoice) ?? returnable[0] ?? null;
  const selectedBalance = stock?.rows.find((b) => b.location_id === effectiveLocationId) ?? null;
  // A reserved location stays listed even when nothing else is available there.
  const locationOptions =
    stock?.rows.filter(
      (b) => b.available_qty > 0 || b.location_id === selectedReservation?.location_id,
    ) ?? [];
  const stillReserved = openReservations.reduce(
    (sum, r) => sum + r.quantity_reserved - r.quantity_issued,
    0,
  );
  const chosenLot = lots.find((l) => String(l.lot_id) === lotChoice) ?? null;

  // Fill what is left on the reservation (stock unit), never more than is really on hand here or
  // in the chosen lot. A typed quantity, another unit and a scanned lot keep what they have.
  useEffect(() => {
    if (!selectedReservation || typedQuantity.current) return;
    if (entryUnitId != null || scan?.lot_id != null) return;
    const onHand =
      stock?.rows.find((b) => b.location_id === selectedReservation.location_id)?.on_hand_qty ?? 0;
    const fill = Math.min(
      selectedReservation.quantity_reserved - selectedReservation.quantity_issued,
      onHand,
      chosenLot?.quantity ?? Number.POSITIVE_INFINITY,
    );
    setQuantity(fill > 0 ? String(Number(fill.toFixed(6))) : "");
    setAutoQuantity(fill > 0);
  }, [selectedReservation, stock, chosenLot, entryUnitId, scan]);
  const fefo = fefoSuggestion(lots);
  const parsedQty = Number(quantity.replace(",", "."));
  // Quantity in the stock unit (null while the factor of the typed unit is unknown or refused).
  const stockQty =
    entry.factor != null && Number.isFinite(parsedQty)
      ? toStockQuantity(parsedQty, entry.factor)
      : null;
  const reservedLeft = selectedReservation
    ? selectedReservation.quantity_reserved - selectedReservation.quantity_issued
    : null;
  const maxQty =
    reservedLeft ??
    (chosenLot ? Math.min(chosenLot.quantity, selectedBalance?.available_qty ?? 0) : null) ??
    selectedBalance?.available_qty ??
    0;

  const blocker = !scan
    ? t("issueDesk.blockers.article")
    : !workOrder && !selectedReservation
      ? t("issueDesk.blockers.workOrder")
      : effectiveLocationId <= 0
        ? t("issueDesk.blockers.location")
        : !(parsedQty > 0)
          ? t("issueDesk.blockers.quantity")
          : entry.error
            ? t("issueDesk.blockers.unitRefused")
            : stockQty == null
              ? t("issueDesk.blockers.converting")
              : stockQty > maxQty + 1e-9
                ? t("issueDesk.blockers.tooMuch", { qty: qty(maxQty), unit })
                : null;

  // Not enough stock here: shown as a visible warning, not a small grey line (UX L3-16).
  const stockShort = blocker != null && stockQty != null && stockQty > maxQty + 1e-9;

  // The return uses the same quantity field; it goes back into the stock of the issue's location.
  const returnBlocker = !returnTarget
    ? null
    : !(parsedQty > 0)
      ? t("issueDesk.blockers.quantity")
      : // A quantity filled from a reservation is meant for the issue, never for a return.
        autoQuantity
        ? t("issueDesk.return.typeQuantity")
        : entry.error
          ? t("issueDesk.blockers.unitRefused")
          : stockQty == null
            ? t("issueDesk.blockers.converting")
            : stockQty > returnTarget.quantity_issued + 1e-9
              ? t("issueDesk.return.tooMuch", { qty: qty(returnTarget.quantity_issued), unit })
              : null;

  const resetArticle = useCallback(() => {
    setScan(null);
    setScanValue("");
    setLocationId(0);
    setLotChoice(AUTO_LOT);
    setReservationChoice(DIRECT_ISSUE);
    setQuantity("");
    setEntryUnitId(null);
    setIssueError(null);
    forgetChoices();
    window.setTimeout(() => scanRef.current?.focus(), 0);
  }, []);

  const onScan = async (event: FormEvent) => {
    event.preventDefault();
    const value = scanValue.trim();
    if (!value || scanning) return;
    setScanning(true);
    setScanError(null);
    setIssueError(null);
    setOutcome(null);
    try {
      const found = await resolveInventoryScan(value);
      setScan(found);
      setLocationId(0);
      setLotChoice(found.lot_id != null ? String(found.lot_id) : AUTO_LOT);
      setReservationChoice(DIRECT_ISSUE);
      setQuantity(found.lot_id != null ? "1" : "");
      forgetChoices();
    } catch (err) {
      setScan(null);
      setScanError(err);
    } finally {
      setScanning(false);
    }
  };

  // A scanned serial / lot sits at one location: move there once the lots are known.
  useEffect(() => {
    if (!scan?.lot_id || !stock?.rows.length) return;
    void listInventoryLotStock(scan.article_id, null)
      .then((rows) => {
        const lot = rows.find((l) => l.lot_id === scan.lot_id && l.quantity > 0);
        if (!lot) return;
        setLocationId(lot.location_id);
        setLotLocationId(lot.location_id);
      })
      .catch(() => undefined);
  }, [scan, stock?.rows.length]);

  const onIssue = async (event: FormEvent) => {
    event.preventDefault();
    if (!scan || blocker || issuing) return;
    setIssuing(true);
    setIssueError(null);
    try {
      const result = await issueInventoryStockToWorkOrder({
        article_id: scan.article_id,
        location_id: effectiveLocationId,
        quantity: parsedQty,
        work_order_id: selectedReservation ? null : (workOrder?.id ?? null),
        reservation_id: selectedReservation?.id ?? null,
        lot_id: tracked && chosenLot ? chosenLot.lot_id : null,
        notes: null,
        entered_unit_value_id: entryUnitId,
      });
      setOutcome({
        result,
        articleCode: scan.article_code,
        articleName: articleRow?.article_name ?? null,
        locationLabel: selectedBalance
          ? `${selectedBalance.warehouse_code}/${selectedBalance.location_code}`
          : null,
        unit,
      });
      pushAppToast({
        title: t("issueDesk.outcome.toast", {
          qty: qty(parsedQty),
          unit: entryUnitLabel,
          code: scan.article_code,
          wo: result.work_order_code ?? workOrder?.code ?? "",
        }),
        variant: "success",
      });
      setExpiringVersion((v) => v + 1);
      resetArticle();
    } catch (err) {
      setIssueError(err);
    } finally {
      setIssuing(false);
    }
  };

  const onReturn = async () => {
    if (!scan || !returnTarget || returnBlocker || stockQty == null || returning) return;
    setReturning(true);
    setIssueError(null);
    try {
      await returnInventoryStock({
        reservation_id: returnTarget.id,
        quantity: stockQty,
        notes: null,
      });
      pushAppToast({
        title: t("issueDesk.return.toast", {
          qty: qty(stockQty),
          unit,
          code: scan.article_code,
          wo: workOrder?.code ?? "",
        }),
        variant: "success",
      });
      setExpiringVersion((v) => v + 1);
      resetArticle();
    } catch (err) {
      setIssueError(err);
    } finally {
      setReturning(false);
    }
  };

  const lotLabel = (lot: LotStock) => lot.serial_number ?? lot.lot_number ?? "";

  const expiringColumns = useMemo<ColumnDef<LotStock>[]>(
    () => [
      {
        accessorKey: "article_code",
        header: t("issueDesk.expiring.columns.article"),
        cell: ({ row }) => (
          <span>
            <span className="font-mono text-xs">{row.original.article_code}</span>{" "}
            <span className="text-text-secondary">{row.original.article_name}</span>
          </span>
        ),
      },
      {
        id: "lot",
        header: t("issueDesk.expiring.columns.lot"),
        cell: ({ row }) => <span className="font-mono text-xs">{lotLabel(row.original)}</span>,
      },
      {
        id: "location",
        header: t("issueDesk.expiring.columns.location"),
        cell: ({ row }) => `${row.original.warehouse_code}/${row.original.location_code}`,
      },
      {
        accessorKey: "quantity",
        header: t("issueDesk.expiring.columns.quantity"),
        cell: ({ row }) => <span className="tabular-nums">{qty(row.original.quantity)}</span>,
      },
      {
        accessorKey: "expiry_date",
        header: t("issueDesk.expiring.columns.expiry"),
        cell: ({ row }) => {
          const days = row.original.days_to_expiry;
          const label =
            days == null
              ? "—"
              : days < 0
                ? t("issueDesk.expiring.expired", { count: Math.abs(days) })
                : days === 0
                  ? t("issueDesk.expiring.today")
                  : t("issueDesk.expiring.daysLeft", { count: days });
          return (
            <span className="flex flex-wrap items-center gap-2">
              <span className="tabular-nums">
                {row.original.expiry_date ? formatDate(row.original.expiry_date) : "—"}
              </span>
              <StatusChip label={label} tone={expiryTone(days)} />
            </span>
          );
        },
      },
    ],
    [formatDate, qty, t],
  );

  const unitCostLabel = (v: number | null) =>
    v == null ? t("issueDesk.outcome.unvalued") : formatCurrency(v);

  return (
    <div className="space-y-6">
      {/* Parts used on work orders by people without the stock right (backend: inv.manage). */}
      <PermissionGate permission={P.INV_MANAGE}>
        <PartsToIssuePanel
          reloadToken={reloadToken}
          onChanged={() => setStockVersion((v) => v + 1)}
        />
      </PermissionGate>
      <section
        aria-labelledby="inv-issue-desk-title"
        className="rounded-card border border-surface-border p-4"
      >
        <div className="mb-4 flex items-start gap-3">
          <PackageCheck className="mt-0.5 h-5 w-5 text-text-muted" aria-hidden />
          <div>
            <h2 id="inv-issue-desk-title" className="text-base font-semibold">
              {t("issueDesk.title")}
            </h2>
            <p className="text-sm text-text-muted">{t("issueDesk.description")}</p>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <form onSubmit={(e) => void onScan(e)} className="space-y-1">
              <Label htmlFor="inv-issue-scan">{t("issueDesk.scan.label")}</Label>
              <div className="flex gap-2">
                <Input
                  id="inv-issue-scan"
                  ref={scanRef}
                  autoFocus
                  autoComplete="off"
                  className="font-mono"
                  value={scanValue}
                  onChange={(e) => setScanValue(e.target.value)}
                  placeholder={t("issueDesk.scan.placeholder")}
                  aria-describedby="inv-issue-scan-hint"
                />
                <Button type="submit" variant="outline" disabled={scanning || !scanValue.trim()}>
                  <ScanLine className="mr-1" aria-hidden />
                  {t("issueDesk.scan.submit")}
                </Button>
              </div>
              <p id="inv-issue-scan-hint" className="text-xs text-text-muted">
                {t("issueDesk.scan.hint")}
              </p>
            </form>
            {scanError ? (
              <ErrorState error={scanError} title={t("issueDesk.scan.notFound")} />
            ) : null}
            {scan ? (
              <div className="flex flex-wrap items-center gap-2 rounded-tile border border-surface-border bg-surface-2 p-3 text-sm">
                <span className="font-mono text-xs">{scan.article_code}</span>
                <span className="font-medium">{scan.article_name}</span>
                <StatusChip label={t(`issueDesk.scan.matched.${scan.matched_on}`)} tone="info" />
                <Button type="button" variant="ghost" className="ml-auto" onClick={resetArticle}>
                  {t("issueDesk.article.clear")}
                </Button>
              </div>
            ) : null}

            <div className="space-y-1">
              <Label htmlFor="inv-issue-wo">{t("issueDesk.workOrder.label")}</Label>
              <WorkOrderReferencePicker
                id="inv-issue-wo"
                value={workOrderCode}
                onChange={setWorkOrderCode}
                onSelect={(next) => {
                  // Another work order: its own reservations decide again.
                  if (next?.id !== workOrder?.id) {
                    pickedReservation.current = false;
                    setReservationChoice(DIRECT_ISSUE);
                    clearAutoQuantity();
                  }
                  setWorkOrder(next);
                }}
              />
            </div>
          </div>

          <form
            onSubmit={(e) => void onIssue(e)}
            className="space-y-4"
            aria-label={t("issueDesk.formLabel")}
          >
            {contextError ? <ErrorState error={contextError} /> : null}
            {scan && workOrder && openReservations.length > 0 ? (
              <div className="space-y-1">
                <Label htmlFor="inv-issue-reservation">{t("issueDesk.reservation.label")}</Label>
                <Select
                  value={reservationChoice}
                  onValueChange={(v) => {
                    if (!v) return;
                    pickedReservation.current = true;
                    setReservationChoice(v);
                    if (v === DIRECT_ISSUE) clearAutoQuantity();
                  }}
                >
                  <SelectTrigger id="inv-issue-reservation">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DIRECT_ISSUE}>{t("issueDesk.reservation.none")}</SelectItem>
                    {openReservations.map((r) => (
                      <SelectItem key={r.id} value={String(r.id)}>
                        {t("issueDesk.reservation.option", {
                          qty: qty(r.quantity_reserved - r.quantity_issued),
                          unit,
                          location: `${r.warehouse_code}/${r.location_code}`,
                        })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {reservationChoice === DIRECT_ISSUE ? (
                  <p className="text-xs text-text-secondary">
                    {t("issueDesk.reservation.stillReserved", {
                      count: stillReserved,
                      qty: qty(stillReserved),
                      unit,
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1">
              <Label htmlFor="inv-issue-location">{t("issueDesk.location.label")}</Label>
              <Select
                value={String(effectiveLocationId)}
                onValueChange={(v) => {
                  // Radix reports "" while its options mount; keep the current choice.
                  if (!v) return;
                  chosenLocation.current = Number(v) || null;
                  setLocationId(Number(v));
                }}
                disabled={!scan || selectedReservation !== null}
              >
                <SelectTrigger id="inv-issue-location">
                  <SelectValue placeholder={t("issueDesk.location.placeholder")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">{t("issueDesk.location.placeholder")}</SelectItem>
                  {locationOptions.map((b) => (
                    <SelectItem key={b.location_id} value={String(b.location_id)}>
                      {b.warehouse_code}/{b.location_code} —{" "}
                      {t("issueDesk.location.available", { qty: qty(b.available_qty), unit })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {scan && locationOptions.length === 0 ? (
                <p className="text-sm font-medium text-status-warning">
                  {t("issueDesk.location.empty")}
                </p>
              ) : null}
            </div>

            {tracked ? (
              <div className="space-y-1">
                <Label htmlFor="inv-issue-lot">{t("issueDesk.lot.label")}</Label>
                <Select
                  value={lotChoice}
                  onValueChange={(v) => {
                    if (!v) return;
                    chosenLocation.current = effectiveLocationId;
                    setLotChoice(v);
                  }}
                  disabled={lots.length === 0}
                >
                  <SelectTrigger id="inv-issue-lot">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={AUTO_LOT}>
                      {fefo
                        ? t("issueDesk.lot.auto", { lot: lotLabel(fefo) })
                        : t("issueDesk.lot.autoNone")}
                    </SelectItem>
                    {lots.map((l) => (
                      <SelectItem key={l.lot_id} value={String(l.lot_id)}>
                        {t("issueDesk.lot.option", {
                          lot: lotLabel(l),
                          qty: qty(l.quantity),
                          unit,
                        })}
                        {l.expiry_date
                          ? ` · ${
                              l.days_to_expiry != null && l.days_to_expiry < 0
                                ? t("issueDesk.lot.expired")
                                : t("issueDesk.lot.expires", { date: formatDate(l.expiry_date) })
                            }`
                          : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-text-muted">{t("issueDesk.lot.hint")}</p>
              </div>
            ) : null}

            <div className="field-row grid gap-2 sm:grid-cols-[1fr_1fr]">
              <div className="space-y-1">
                <Label htmlFor="inv-issue-qty">
                  {t("issueDesk.quantity.label")}
                  {entryUnitLabel ? ` (${entryUnitLabel})` : ""}
                </Label>
                <Input
                  id="inv-issue-qty"
                  inputMode="decimal"
                  className="tabular-nums"
                  value={quantity}
                  disabled={!scan}
                  onChange={(e) => {
                    typedQuantity.current = true;
                    setAutoQuantity(false);
                    setQuantity(e.target.value);
                  }}
                  aria-describedby={
                    [
                      entryUnitId != null ? "inv-issue-stock-qty" : null,
                      blocker ? "inv-issue-blocker" : null,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="inv-issue-unit">{t("issueDesk.quantity.unit")}</Label>
                <MeasureUnitSelect
                  id="inv-issue-unit"
                  value={entryUnitId ?? stockUnitId}
                  units={compatibleEntryUnits(units, stockUnitId)}
                  disabled={!scan || stockUnitId == null}
                  onChange={(next) => {
                    // A filled quantity is in the stock unit: it means nothing in another one.
                    clearAutoQuantity();
                    setEntryUnitId(next === stockUnitId ? null : next);
                  }}
                />
              </div>
            </div>
            {entryUnitId != null && stockQty != null && !entry.error ? (
              <p id="inv-issue-stock-qty" role="status" className="text-xs text-text-secondary">
                {t("issueDesk.quantity.inStock", { qty: qty(stockQty), unit })}
              </p>
            ) : null}

            {blocker ? (
              <p
                id="inv-issue-blocker"
                role="status"
                className={cn(
                  "text-sm",
                  stockShort
                    ? "rounded-tile border border-status-warning/40 bg-status-warning/10 px-3 py-2 font-medium text-text-primary"
                    : "text-text-muted",
                )}
              >
                {blocker}
              </p>
            ) : null}
            {issueError ? <ErrorState error={issueError} title={t("issueDesk.error")} /> : null}

            <PermissionGate permission={P.INV_MANAGE}>
              <Button type="submit" className="w-full" disabled={issuing || blocker !== null}>
                {issuing ? t("issueDesk.submitting") : t("issueDesk.submit")}
              </Button>
            </PermissionGate>

            {scan && workOrder && returnTarget ? (
              <PermissionGate permission={P.INV_MANAGE}>
                <div className="space-y-2 rounded-tile border border-surface-border p-3">
                  <p className="text-sm font-medium">{t("issueDesk.return.title")}</p>
                  <p className="text-xs text-text-muted">
                    {t("issueDesk.return.hint", {
                      qty: qty(returnTarget.quantity_issued),
                      unit,
                      wo: workOrder.code,
                    })}
                  </p>
                  {returnable.length > 1 ? (
                    <Select
                      value={String(returnTarget.id)}
                      onValueChange={(v) => v && setReturnChoice(v)}
                    >
                      <SelectTrigger
                        id="inv-return-reservation"
                        aria-label={t("issueDesk.return.select")}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {returnable.map((r) => (
                          <SelectItem key={r.id} value={String(r.id)}>
                            {t("issueDesk.return.option", {
                              qty: qty(r.quantity_issued),
                              unit,
                              location: `${r.warehouse_code}/${r.location_code}`,
                            })}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                  {returnBlocker ? (
                    <p role="status" className="text-xs text-text-muted">
                      {returnBlocker}
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={returning || returnBlocker !== null}
                    onClick={() => void onReturn()}
                  >
                    {returning ? t("issueDesk.return.submitting") : t("issueDesk.return.submit")}
                  </Button>
                </div>
              </PermissionGate>
            ) : null}

            {outcome ? (
              <div
                role="status"
                className="space-y-1 rounded-tile border border-surface-border p-3 text-sm"
              >
                <p className="font-medium">
                  {t("issueDesk.outcome.title", {
                    code: outcome.articleCode,
                    wo: outcome.result.work_order_code ?? "",
                  })}
                </p>
                <ul className="space-y-0.5 text-text-secondary">
                  {outcome.result.lines.map((line) => (
                    <li key={line.transaction_id} className="tabular-nums">
                      {t("issueDesk.outcome.line", {
                        qty: qty(line.quantity),
                        unit: outcome.unit,
                        lot:
                          (line.serial_number ?? line.lot_number)
                            ? ` · ${line.serial_number ?? line.lot_number}`
                            : "",
                        cost: unitCostLabel(line.unit_cost),
                      })}
                    </li>
                  ))}
                </ul>
                {outcome.result.total_cost != null ? (
                  <p className="tabular-nums">
                    {t("issueDesk.outcome.total", {
                      total: formatCurrency(outcome.result.total_cost),
                    })}
                  </p>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1 gap-1.5"
                  onClick={() =>
                    printIssueSlip(
                      {
                        outcome: outcome.result,
                        articleCode: outcome.articleCode,
                        articleName: outcome.articleName,
                        unit: outcome.unit,
                        locationLabel: outcome.locationLabel,
                      },
                      (key) => (t as (k: string) => string)(key),
                      i18n.language,
                    ).catch((err: unknown) =>
                      pushAppToast({ title: describeAppError(err).title, variant: "destructive" }),
                    )
                  }
                >
                  <Printer aria-hidden />
                  {t("issueDesk.slip.print")}
                </Button>
              </div>
            ) : null}
          </form>
        </div>
      </section>

      <section
        aria-labelledby="inv-expiring-title"
        className="rounded-card border border-surface-border p-4"
      >
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 id="inv-expiring-title" className="text-base font-semibold">
            {t("issueDesk.expiring.title", { days: expiryWindow })}
          </h2>
          <div className="space-y-1">
            <Label htmlFor="inv-expiring-window">{t("issueDesk.expiring.window")}</Label>
            <Select
              value={String(expiryWindow)}
              onValueChange={(v) => v && setExpiryWindow(Number(v))}
            >
              <SelectTrigger id="inv-expiring-window" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY_WINDOWS.map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {t("issueDesk.expiring.windowOption", { count: d })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {expiringError ? (
          <ErrorState
            error={expiringError}
            title={t("issueDesk.expiring.loadError")}
            onRetry={() => setExpiringVersion((v) => v + 1)}
          />
        ) : !expiringLoading && expiring.length === 0 ? (
          <p className="text-sm text-text-muted">
            {t("issueDesk.expiring.empty", { days: expiryWindow })}
          </p>
        ) : (
          <DataTable
            columns={expiringColumns}
            data={expiring}
            isLoading={expiringLoading}
            searchable={false}
          />
        )}
      </section>
    </div>
  );
}
