import { describe, expect, it } from "vitest";

import { buildPoSheet } from "../PoPrintFiche";

const MARK = "procurement.approval.selfApproved";
const body = (self_approved: boolean | undefined) =>
  buildPoSheet(
    {
      order: {
        po_number: "BC-1",
        supplier_name: "Fournisseur",
        supplier_company_name: null,
        expected_delivery_date: null,
        status: "APPROVED",
        ordered_at: null,
        approved_at: "2026-12-24T10:00:00Z",
        self_approved,
      },
      lines: [],
      grand_total: 0,
      grand_total_partial: false,
    },
    (key) => key,
    "fr",
  ).body;

describe("a purchase order approved by the person who wrote it", () => {
  it("says so on the printed order, beside the approval date, and only then", () => {
    expect(body(true)).toMatch(new RegExp(`24/12/2026 — ${MARK}`));
    expect(body(false)).not.toContain(MARK);
    expect(body(undefined)).not.toContain(MARK);
  });
});
