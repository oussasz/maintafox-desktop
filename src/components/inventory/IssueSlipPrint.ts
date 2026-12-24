/**
 * Printable stock issue slip ("bon de sortie", UX L3-16): what left the store, for which work
 * order, at what cost, with signature boxes for the storekeeper and the receiver.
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
import type { IssueOutcome } from "@/services/inventory-service";
import { formatDateTime } from "@/utils/formatters";

type TFn = (key: string, options?: Record<string, unknown>) => string;

export interface IssueSlipData {
  outcome: IssueOutcome;
  articleCode: string;
  articleName: string | null;
  unit: string;
  locationLabel: string | null;
}

export function buildIssueSlipSheet(
  data: IssueSlipData,
  t: TFn,
  locale: string,
  currency: string,
  now: Date = new Date(),
): PrintableSheet {
  const s = (key: string) => t(`issueDesk.slip.${key}`);
  const qty = (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(n);
  const money = (n: number | null) =>
    n == null ? "—" : new Intl.NumberFormat(locale, { style: "currency", currency }).format(n);
  const when = formatDateTime(now, locale);
  const workOrder = data.outcome.work_order_code ?? "";

  const body = [
    docTitle({ title: s("title"), date: when }),
    `<div class="doc-section">${docFacts(
      [
        { label: s("workOrder"), value: workOrder },
        { label: s("location"), value: data.locationLabel },
      ],
      2,
    )}</div>`,
    docSection(
      "",
      docTable(
        [
          { label: s("article") },
          { label: s("lot"), width: "18%" },
          { label: s("quantity"), kind: "num", width: "16%" },
          { label: s("unitCost"), kind: "num", width: "22%" },
        ],
        data.outcome.lines.map((line) => [
          `<strong>${esc(data.articleCode)}</strong>${data.articleName ? `<br />${esc(data.articleName)}` : ""}`,
          esc(line.serial_number ?? line.lot_number ?? "—"),
          `${esc(qty(line.quantity))} ${esc(data.unit)}`,
          esc(money(line.unit_cost)),
        ]),
        `<tr class="doc-total ${KEEP_WITH_PREVIOUS_CLASS}"><td colspan="2">${esc(s("total"))}</td><td colspan="2" class="num">${esc(money(data.outcome.total_cost))}</td></tr>`,
      ),
    ),
    docSignatures([{ who: s("issuedBy") }, { who: s("receivedBy") }], {
      signature: s("signature"),
      date: s("date"),
    }),
  ].join("");

  return { lang: locale, title: s("title"), number: workOrder, date: when, paper: "A5", body };
}

export async function printIssueSlip(
  data: IssueSlipData,
  t: TFn,
  locale: string,
  currency: string,
): Promise<void> {
  await printDocument(buildIssueSlipSheet(data, t, locale, currency));
}
