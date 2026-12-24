/**
 * The printed purchase order (A4), as it is sent to the supplier.
 */

import { KEEP_WITH_PREVIOUS_CLASS } from "@/export/paginate";
import { printDocument } from "@/export/print-document";
import {
  type PrintableSheet,
  docFacts,
  docSection,
  docSignatures,
  docTable,
  docTitle,
  esc,
} from "@/export/templates/document-page";
import { formatEntityCode } from "@/lib/display";
import { formatDate as formatLocalDate } from "@/utils/formatters";
import type { PurchaseOrderDetail } from "@shared/ipc-types";

type TFn = (key: string, options?: Record<string, unknown>) => string;

function fmtDate(iso: string | null | undefined, locale: string): string {
  if (!iso) return "—";
  return formatLocalDate(iso, locale);
}

/** Money in the tenant currency, in the sheet's language. */
function fmtMoney(n: number | null | undefined, locale: string, currency: string): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(n);
}

function fmtQty(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(n);
}

/** What the sheet shows of an order; the settings preview prints an example with it. */
export interface PoSheetData extends Pick<
  PurchaseOrderDetail,
  "grand_total" | "grand_total_partial"
> {
  order: Pick<
    PurchaseOrderDetail["order"],
    | "po_number"
    | "supplier_name"
    | "supplier_company_name"
    | "expected_delivery_date"
    | "status"
    | "ordered_at"
    | "approved_at"
  >;
  lines: Pick<
    PurchaseOrderDetail["lines"][number],
    "article_code" | "article_name" | "ordered_qty" | "unit_price" | "line_total"
  >[];
}

export function buildPoSheet(
  detail: PoSheetData,
  t: TFn,
  locale: string,
  currency: string,
): PrintableSheet {
  const { order, lines, grand_total, grand_total_partial } = detail;
  const p = (key: string) => t(`procurement.poWorkspace.${key}`);
  const now = formatLocalDate(new Date(), locale);
  const number = formatEntityCode(order.po_number);
  const supplier =
    order.supplier_name?.trim() || order.supplier_company_name?.trim() || p("noSupplier");
  const total = `${fmtMoney(grand_total, locale, currency)}${grand_total_partial ? ` (${p("grandTotalPartial")})` : ""}`;

  const body = [
    docTitle({ title: p("print.heading"), number, date: now }),
    `<div class="doc-section">${docFacts([
      { label: p("fields.supplier"), value: supplier, wide: true },
      { label: p("fields.expectedDelivery"), value: fmtDate(order.expected_delivery_date, locale) },
      { label: p("fields.status"), value: t(`procurement.statuses.${order.status}`) },
      { label: p("fields.orderedAt"), value: fmtDate(order.ordered_at, locale) },
      { label: p("fields.approvedAt"), value: fmtDate(order.approved_at, locale) },
    ])}</div>`,
    docSection(
      "",
      docTable(
        [
          { label: "N°", width: "6%" },
          { label: p("print.articleRef"), kind: "code", width: "17%" },
          { label: p("lines.article") },
          { label: p("print.quantity"), kind: "num", width: "10%" },
          { label: p("lines.unitPrice"), kind: "num", width: "16%" },
          { label: p("print.lineTotal"), kind: "num", width: "17%" },
        ],
        lines.map((line, i) => [
          String(i + 1),
          esc(line.article_code),
          esc(line.article_name),
          esc(fmtQty(line.ordered_qty, locale)),
          esc(fmtMoney(line.unit_price, locale, currency)),
          esc(fmtMoney(line.line_total, locale, currency)),
        ]),
        lines.length > 0
          ? `<tr class="doc-total ${KEEP_WITH_PREVIOUS_CLASS}"><td colspan="4">${esc(p("grandTotal"))}</td><td colspan="2" class="num">${esc(total)}</td></tr>`
          : `<tr><td colspan="6">${esc(p("lines.empty"))}</td></tr>`,
      ),
    ),
    docSignatures(
      [{ who: p("print.buyer") }, { who: p("print.approver") }, { who: p("print.supplierSig") }],
      { signature: p("print.signature"), date: p("print.date") },
    ),
  ].join("");

  return { lang: locale, title: p("print.heading"), number, date: now, body };
}

export async function printPoFiche(
  detail: PurchaseOrderDetail,
  t: TFn,
  locale: string,
  /** Tenant currency (`useFormatters().currencyCode`); prices carry no currency of their own. */
  currency: string,
): Promise<void> {
  await printDocument(buildPoSheet(detail, t, locale, currency));
}
