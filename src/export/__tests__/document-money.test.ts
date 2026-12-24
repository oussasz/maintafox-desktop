import { beforeEach, describe, expect, it } from "vitest";

import { buildPoSheet } from "@/components/inventory/PoPrintFiche";
import { useLocaleStore } from "@/stores/locale-store";

import { documentMoney } from "../document-money";

const plain = (s: string) => s.replace(/\s/g, " ");

beforeEach(() => {
  useLocaleStore.setState({
    activeCurrencyCode: "DZD",
    activeCurrencySymbol: "DA",
    activeCurrencyMinorUnits: 2,
  });
});

describe("money on printed documents", () => {
  it("uses the symbol the company chose, and a dash when the amount is unknown", () => {
    const money = documentMoney("fr-DZ");
    expect(plain(money(1500))).toContain("DA");
    expect(plain(money(1500))).not.toContain("DZD");
    expect(money(null)).toBe("—");
  });

  it("keeps the decimals of another currency", () => {
    expect(documentMoney("fr-DZ", "TND")(1.255)).toContain("1,255");
    expect(documentMoney("fr-DZ", "EUR")(1.5)).toContain("1,50");
  });

  it("prints a purchase order in the currency of the supplier, never as plant currency", () => {
    const order = (currency_code: string | null) =>
      buildPoSheet(
        {
          order: {
            po_number: "BC-1",
            supplier_name: "Fournisseur",
            supplier_company_name: null,
            expected_delivery_date: null,
            status: "APPROVED",
            ordered_at: null,
            approved_at: null,
            currency_code,
          },
          lines: [
            {
              article_code: "A",
              article_name: "Roulement",
              ordered_qty: 1,
              unit_price: 1000,
              line_total: 1000,
            },
          ],
          grand_total: 1000,
          grand_total_partial: false,
        },
        (key) => key,
        "fr-DZ",
      ).body;
    expect(order("EUR")).toContain("€");
    expect(order("EUR")).not.toContain("DA");
    expect(order(null)).toContain("DA");
    expect(order("DZD")).toContain("DA");
  });
});
