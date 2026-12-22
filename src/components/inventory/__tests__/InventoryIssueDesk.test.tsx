/**
 * Issue desk — a keyboard-wedge scan (code + Enter) finds the article, the storekeeper picks the
 * work order, and Enter in the quantity field issues through the one inventory issue command.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  InventoryIssueDesk,
  expiryTone,
  fefoSuggestion,
} from "@/components/inventory/InventoryIssueDesk";
import enCommon from "@/i18n/en/common.json";
import enInventory from "@/i18n/locale-data/en/inventory.json";
import type * as InventoryService from "@/services/inventory-service";
import type { LotStock } from "@/services/inventory-service";

type InventoryServiceModule = typeof InventoryService;

const svc = vi.hoisted(() => ({
  resolveInventoryScan: vi.fn(),
  issueInventoryStockToWorkOrder: vi.fn(),
  returnInventoryStock: vi.fn(),
  listInventoryArticles: vi.fn(),
  listInventoryStockBalances: vi.fn(),
  listInventoryReservations: vi.fn(),
  listInventoryLotStock: vi.fn(),
  listInventoryExpiringLots: vi.fn(),
}));
const wo = vi.hoisted(() => ({ listWos: vi.fn() }));
const ref = vi.hoisted(() => ({ listPublishedReferenceValuesByDomainCode: vi.fn() }));
const conv = vi.hoisted(() => ({ previewInventoryStockQuantity: vi.fn() }));

vi.mock("@/services/inventory-service", async (importOriginal) => {
  const actual = await importOriginal<InventoryServiceModule>();
  return { ...actual, ...svc };
});
vi.mock("@/services/wo-service", () => wo);
// The list of parts "à sortir" above the desk (its own test: PartsToIssuePanel.test.tsx).
vi.mock("@/services/wo-execution-service", () => ({
  listWoPartsToIssue: vi.fn().mockResolvedValue([]),
  issueWoPartToIssue: vi.fn(),
  cancelWoPartToIssue: vi.fn(),
}));
vi.mock("@/services/reference-service", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...ref };
});
vi.mock("@/services/unit-conversion-service", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...conv };
});

/** A unit of MEASURE.UNITS as the reference service returns it. */
function unitValue(id: number, code: string, symbol: string, label: string) {
  return {
    id,
    set_id: 1,
    parent_id: null,
    code,
    label,
    description: null,
    sort_order: id,
    color_hex: null,
    icon_name: null,
    semantic_tag: "mass",
    external_code: null,
    is_active: true,
    metadata_json: JSON.stringify({ origin: "system", symbol, label_en: label }),
  };
}
vi.mock("@/components/PermissionGate", () => ({
  PermissionGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function lot(partial: Partial<LotStock>): LotStock {
  return {
    lot_id: 1,
    article_id: 4,
    article_code: "ART-001",
    article_name: "Filter",
    lot_number: "L-1",
    serial_number: null,
    expiry_date: "2026-12-01",
    location_id: 3,
    location_code: "A-01",
    warehouse_id: 2,
    warehouse_code: "WH1",
    quantity: 5,
    days_to_expiry: 40,
    ...partial,
  };
}

describe("issue desk helpers", () => {
  it("suggests the first lot in stock that has not expired", () => {
    const lots = [
      lot({ lot_id: 1, days_to_expiry: -2 }),
      lot({ lot_id: 2, days_to_expiry: 5, quantity: 0 }),
      lot({ lot_id: 3, days_to_expiry: 12 }),
    ];
    expect(fefoSuggestion(lots)?.lot_id).toBe(3);
    expect(fefoSuggestion([])).toBeNull();
  });

  it("colours expiry by urgency", () => {
    expect(expiryTone(-1)).toBe("danger");
    expect(expiryTone(10)).toBe("warning");
    expect(expiryTone(90)).toBe("neutral");
    expect(expiryTone(null)).toBe("neutral");
  });
});

describe("InventoryIssueDesk", () => {
  beforeAll(async () => {
    Element.prototype.scrollIntoView = vi.fn();
    if (!i18next.isInitialized) {
      await i18next.use(initReactI18next).init({
        lng: "en",
        fallbackLng: "en",
        ns: ["inventory", "common"],
        defaultNS: "inventory",
        resources: { en: { inventory: enInventory, common: enCommon } },
        interpolation: { escapeValue: false },
      });
    }
  });

  beforeEach(() => {
    Object.values(svc).forEach((fn) => fn.mockReset());
    wo.listWos.mockReset();
    ref.listPublishedReferenceValuesByDomainCode.mockReset().mockResolvedValue([]);
    conv.previewInventoryStockQuantity.mockReset();
    svc.listInventoryExpiringLots.mockResolvedValue([
      lot({ lot_id: 9, lot_number: "L-NEAR", days_to_expiry: 6, expiry_date: "2026-10-20" }),
    ]);
    svc.resolveInventoryScan.mockResolvedValue({
      article_id: 4,
      article_code: "ART-001",
      article_name: "Bearing",
      unit_code: "PCS",
      lot_id: null,
      matched_on: "barcode",
    });
    svc.listInventoryStockBalances.mockResolvedValue([
      {
        article_id: 4,
        location_id: 3,
        location_code: "A-01",
        warehouse_code: "WH1",
        on_hand_qty: 10,
        reserved_qty: 0,
        available_qty: 10,
      },
    ]);
    svc.listInventoryArticles.mockResolvedValue([
      {
        id: 4,
        article_code: "ART-001",
        article_name: "Bearing",
        is_active: 1,
        requires_batch_tracking: 0,
        requires_serial_tracking: 0,
        preferred_location_id: 3,
      },
    ]);
    svc.listInventoryReservations.mockResolvedValue([]);
    svc.listInventoryLotStock.mockResolvedValue([]);
    svc.issueInventoryStockToWorkOrder.mockResolvedValue({
      reservation_id: 70,
      work_order_id: 81,
      work_order_code: "OT-2026-0144",
      lines: [
        {
          transaction_id: 900,
          lot_id: null,
          lot_number: null,
          serial_number: null,
          quantity: 2,
          unit_cost: 4,
          extended_cost: 8,
        },
      ],
      total_cost: 8,
    });
    wo.listWos.mockResolvedValue({
      items: [{ id: 81, code: "OT-2026-0144", title: "Pump P-101 bearing change" }],
      total: 1,
    });
  });

  it("scans with Enter, issues to the chosen work order with Enter and shows the cost", async () => {
    render(<InventoryIssueDesk />);
    expect(await screen.findByText(/L-NEAR/)).toBeInTheDocument();
    expect(screen.getByText("6 days left")).toBeInTheDocument();

    const scan = screen.getByLabelText("Scan or type an article");
    expect(scan).toHaveFocus();
    fireEvent.change(scan, { target: { value: "3760000000017" } });
    fireEvent.submit(scan);
    await waitFor(() => expect(svc.resolveInventoryScan).toHaveBeenCalledWith("3760000000017"));
    expect(await screen.findByText("Found by barcode")).toBeInTheDocument();

    const issue = screen.getByRole("button", { name: "Issue to work order" });
    expect(issue).toBeDisabled();
    expect(screen.getByText("Choose the work order the parts go to.")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("option", { name: /OT-2026-0144/ }));
    const qty = screen.getByLabelText("Quantity (PCS)");
    fireEvent.change(qty, { target: { value: "2" } });
    await waitFor(() => expect(issue).toBeEnabled());
    fireEvent.submit(qty);

    await waitFor(() =>
      expect(svc.issueInventoryStockToWorkOrder).toHaveBeenCalledWith({
        article_id: 4,
        location_id: 3,
        quantity: 2,
        work_order_id: 81,
        reservation_id: null,
        lot_id: null,
        notes: null,
        entered_unit_value_id: null,
      }),
    );
    expect(await screen.findByText("ART-001 issued to OT-2026-0144")).toBeInTheDocument();
    // Ready for the next scan.
    await waitFor(() => expect(screen.getByLabelText("Scan or type an article")).toHaveValue(""));
  });

  it("returns unused parts already issued to the work order back to stock", async () => {
    svc.listInventoryReservations.mockResolvedValue([
      {
        id: 70,
        article_id: 4,
        article_code: "ART-001",
        article_name: "Bearing",
        warehouse_id: 1,
        warehouse_code: "WH1",
        warehouse_name: null,
        location_id: 3,
        location_code: "A-01",
        location_name: null,
        source_type: "WORK_ORDER_PART",
        source_id: 81,
        source_ref: null,
        work_order_code: "OT-2026-0144",
        quantity_reserved: 3,
        quantity_issued: 3,
        status: "consumed",
        notes: null,
        created_by_id: null,
        created_at: "2026-10-01T08:00:00Z",
        updated_at: "2026-10-01T08:00:00Z",
        released_at: null,
      },
    ]);
    svc.returnInventoryStock.mockResolvedValue({});

    render(<InventoryIssueDesk />);
    const scan = screen.getByLabelText("Scan or type an article");
    fireEvent.change(scan, { target: { value: "ART-001" } });
    fireEvent.submit(scan);
    await screen.findByText("Found by barcode");
    fireEvent.click(await screen.findByRole("option", { name: /OT-2026-0144/ }));

    expect(await screen.findByText("Return unused parts from this work order")).toBeInTheDocument();
    const back = screen.getByRole("button", { name: "Return to stock" });
    fireEvent.change(screen.getByLabelText("Quantity (PCS)"), { target: { value: "5" } });
    expect(
      await screen.findByText(
        "You can only return 3 PCS (the quantity already issued for this work order).",
      ),
    ).toBeInTheDocument();
    expect(back).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Quantity (PCS)"), { target: { value: "1" } });
    await waitFor(() => expect(back).toBeEnabled());
    fireEvent.click(back);
    await waitFor(() =>
      expect(svc.returnInventoryStock).toHaveBeenCalledWith({
        reservation_id: 70,
        quantity: 1,
        notes: null,
      }),
    );
  });

  it("refuses more than the location holds", async () => {
    render(<InventoryIssueDesk />);
    const scan = screen.getByLabelText("Scan or type an article");
    fireEvent.change(scan, { target: { value: "ART-001" } });
    fireEvent.submit(scan);
    await screen.findByText("Found by barcode");
    fireEvent.click(await screen.findByRole("option", { name: /OT-2026-0144/ }));
    fireEvent.change(screen.getByLabelText("Quantity (PCS)"), { target: { value: "12" } });
    expect(await screen.findByText("Only 10 PCS can be issued from here.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Issue to work order" })).toBeDisabled();
  });

  it("offers the lots of a tracked article with the first-expiring one suggested", async () => {
    svc.listInventoryArticles.mockResolvedValue([
      {
        id: 4,
        article_code: "ART-001",
        article_name: "Bearing",
        is_active: 1,
        requires_batch_tracking: 1,
        requires_serial_tracking: 0,
        preferred_location_id: 3,
      },
    ]);
    svc.listInventoryLotStock.mockResolvedValue([
      lot({ lot_id: 21, lot_number: "L-A", days_to_expiry: 10 }),
      lot({ lot_id: 22, lot_number: "L-B", days_to_expiry: 50 }),
    ]);
    render(<InventoryIssueDesk />);
    const scan = screen.getByLabelText("Scan or type an article");
    fireEvent.change(scan, { target: { value: "ART-001" } });
    fireEvent.submit(scan);
    const lotField = await screen.findByLabelText("Lot / serial number");
    await waitFor(() =>
      expect(lotField).toHaveTextContent("Automatic — first expiring first (L-A)"),
    );
    fireEvent.click(lotField);
    fireEvent.click(await screen.findByRole("option", { name: /L-B/ }));
    fireEvent.click(await screen.findByRole("option", { name: /OT-2026-0144/ }));
    fireEvent.change(screen.getByLabelText("Quantity (PCS)"), { target: { value: "1" } });
    const issue = screen.getByRole("button", { name: "Issue to work order" });
    await waitFor(() => expect(issue).toBeEnabled());
    fireEvent.click(issue);
    await waitFor(() =>
      expect(svc.issueInventoryStockToWorkOrder).toHaveBeenCalledWith(
        expect.objectContaining({ lot_id: 22, quantity: 1 }),
      ),
    );
  });

  it("issues in another unit, shows the stock quantity live and checks it against the stock", async () => {
    svc.listInventoryArticles.mockResolvedValue([
      {
        id: 4,
        article_code: "ART-001",
        article_name: "Grease",
        is_active: 1,
        requires_batch_tracking: 0,
        requires_serial_tracking: 0,
        preferred_location_id: 3,
        unit_value_id: 10,
        unit_symbol: "kg",
      },
    ]);
    ref.listPublishedReferenceValuesByDomainCode.mockResolvedValue([
      unitValue(10, "KG", "kg", "Kilogram"),
      unitValue(11, "G", "g", "Gram"),
    ]);
    conv.previewInventoryStockQuantity.mockResolvedValue({
      stock_quantity: 0.001,
      stock_unit_value_id: 10,
      entered_unit_value_id: 11,
      entered_quantity: 1,
      factor: 0.001,
      path: "direct",
    });
    render(<InventoryIssueDesk />);
    const scan = screen.getByLabelText("Scan or type an article");
    fireEvent.change(scan, { target: { value: "ART-001" } });
    fireEvent.submit(scan);
    await screen.findByText("Found by barcode");
    fireEvent.click(await screen.findByRole("option", { name: /OT-2026-0144/ }));

    const unit = await screen.findByLabelText("Issue unit");
    await waitFor(() => expect(unit).toBeEnabled());
    await screen.findByRole("option", { name: "Gram (g)" });
    fireEvent.change(unit, { target: { value: "11" } });
    await waitFor(() => expect(conv.previewInventoryStockQuantity).toHaveBeenCalledWith(4, 11, 1));
    const qty = screen.getByLabelText("Quantity (g)");
    // 20 000 g = 20 kg: more than the 10 kg the location holds.
    fireEvent.change(qty, { target: { value: "20000" } });
    expect(await screen.findByText("Only 10 kg can be issued from here.")).toBeInTheDocument();
    fireEvent.change(qty, { target: { value: "500" } });
    // 500 g = 0.5 kg (formatted in the app locale).
    expect(await screen.findByText(/^= 0[.,]5 kg in the stock unit$/)).toBeInTheDocument();
    const issue = screen.getByRole("button", { name: "Issue to work order" });
    await waitFor(() => expect(issue).toBeEnabled());
    fireEvent.click(issue);
    await waitFor(() =>
      expect(svc.issueInventoryStockToWorkOrder).toHaveBeenCalledWith(
        expect.objectContaining({ quantity: 500, entered_unit_value_id: 11 }),
      ),
    );
  });

  function reservation(partial: Record<string, unknown>) {
    return {
      id: 70,
      article_id: 4,
      warehouse_code: "WH1",
      location_id: 3,
      location_code: "A-01",
      source_type: "WORK_ORDER_PART",
      source_id: 81,
      quantity_reserved: 1,
      quantity_issued: 0,
      status: "active",
      ...partial,
    };
  }

  function balance(location_id: number, location_code: string, on: number, available: number) {
    return {
      article_id: 4,
      location_id,
      location_code,
      warehouse_code: "WH1",
      on_hand_qty: on,
      reserved_qty: on - available,
      available_qty: available,
    };
  }

  async function scanAndPickWorkOrder() {
    const scan = screen.getByLabelText("Scan or type an article");
    fireEvent.change(scan, { target: { value: "ART-001" } });
    fireEvent.submit(scan);
    await screen.findByText("Found by barcode");
    fireEvent.click(await screen.findByRole("option", { name: /OT-2026-0144/ }));
  }

  const note = /stays? reserved for this work order/;

  it("preselects the reservation with its location and what is left to issue", async () => {
    svc.listInventoryStockBalances.mockResolvedValue([
      balance(3, "A-01", 10, 10),
      balance(5, "B-02", 1, 0),
    ]);
    svc.listInventoryReservations.mockResolvedValue([
      reservation({ location_id: 5, location_code: "B-02" }),
    ]);
    render(<InventoryIssueDesk />);
    await scanAndPickWorkOrder();

    await waitFor(() => expect(screen.getByLabelText("Quantity (PCS)")).toHaveValue("1"));
    expect(screen.getByLabelText("Planned parts (reservation)")).toHaveTextContent(
      "1 PCS reserved — WH1/B-02",
    );
    expect(screen.getByLabelText("Store location")).toHaveTextContent("WH1/B-02");
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    const issue = screen.getByRole("button", { name: "Issue to work order" });
    await waitFor(() => expect(issue).toBeEnabled());
    fireEvent.click(issue);
    await waitFor(() =>
      expect(svc.issueInventoryStockToWorkOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          reservation_id: 70,
          work_order_id: null,
          location_id: 5,
          quantity: 1,
        }),
      ),
    );
  });

  it("keeps a chosen direct issue after a refresh and says what stays reserved", async () => {
    svc.listInventoryReservations.mockResolvedValue([reservation({})]);
    const view = render(<InventoryIssueDesk />);
    await scanAndPickWorkOrder();
    const qty = screen.getByLabelText("Quantity (PCS)");
    await waitFor(() => expect(qty).toHaveValue("1"));

    const field = screen.getByLabelText("Planned parts (reservation)");
    fireEvent.click(field);
    fireEvent.click(await screen.findByRole("option", { name: "Direct issue (no reservation)" }));
    expect(qty).toHaveValue("");
    expect(screen.getByText("1 PCS stays reserved for this work order.")).toBeInTheDocument();

    view.rerender(<InventoryIssueDesk reloadToken={1} />);
    await waitFor(() => expect(svc.listInventoryStockBalances).toHaveBeenCalledTimes(2));
    expect(field).toHaveTextContent("Direct issue (no reservation)");
    expect(qty).toHaveValue("");
  });

  it("never overwrites a typed quantity, also when another reservation is chosen", async () => {
    svc.listInventoryReservations.mockResolvedValue([
      reservation({ quantity_reserved: 3 }),
      reservation({ id: 71, quantity_reserved: 4 }),
    ]);
    const view = render(<InventoryIssueDesk />);
    await scanAndPickWorkOrder();
    const qty = screen.getByLabelText("Quantity (PCS)");
    await waitFor(() => expect(qty).toHaveValue("3"));
    fireEvent.change(qty, { target: { value: "2" } });
    const field = screen.getByLabelText("Planned parts (reservation)");
    fireEvent.click(field);
    fireEvent.click(await screen.findByRole("option", { name: /^4 PCS/ }));
    view.rerender(<InventoryIssueDesk reloadToken={1} />);
    await waitFor(() => expect(svc.listInventoryStockBalances).toHaveBeenCalledTimes(2));
    expect(field).toHaveTextContent("4 PCS reserved");
    expect(qty).toHaveValue("2");
  });

  it("takes the first reservation with stock and follows another choice", async () => {
    svc.listInventoryReservations.mockResolvedValue([
      reservation({ location_id: 9, location_code: "Z-09", quantity_reserved: 2 }),
      reservation({ id: 71, quantity_reserved: 4, quantity_issued: 1, status: "partial" }),
    ]);
    render(<InventoryIssueDesk />);
    await scanAndPickWorkOrder();
    const qty = screen.getByLabelText("Quantity (PCS)");
    await waitFor(() => expect(qty).toHaveValue("3"));
    // The filled quantity is for the issue: it does not arm the return.
    expect(screen.getByRole("button", { name: "Return to stock" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Planned parts (reservation)"));
    // Nothing on hand there: no quantity is proposed.
    fireEvent.click(await screen.findByRole("option", { name: /Z-09/ }));
    expect(qty).toHaveValue("");
  });

  it("never fills more than what is on hand", async () => {
    svc.listInventoryStockBalances.mockResolvedValue([balance(3, "A-01", 2, 0)]);
    svc.listInventoryReservations.mockResolvedValue([reservation({ quantity_reserved: 5 })]);
    render(<InventoryIssueDesk />);
    await scanAndPickWorkOrder();
    await waitFor(() => expect(screen.getByLabelText("Quantity (PCS)")).toHaveValue("2"));
  });

  it("caps the filled quantity at the chosen lot", async () => {
    svc.listInventoryArticles.mockResolvedValue([
      { id: 4, article_code: "ART-001", requires_batch_tracking: 1, preferred_location_id: 3 },
    ]);
    svc.listInventoryLotStock.mockResolvedValue([
      lot({ lot_id: 21, lot_number: "L-A", quantity: 8 }),
      lot({ lot_id: 22, lot_number: "L-B", quantity: 1 }),
    ]);
    svc.listInventoryReservations.mockResolvedValue([reservation({ quantity_reserved: 4 })]);
    render(<InventoryIssueDesk />);
    await scanAndPickWorkOrder();
    const qty = screen.getByLabelText("Quantity (PCS)");
    await waitFor(() => expect(qty).toHaveValue("4"));
    fireEvent.click(screen.getByLabelText("Lot / serial number"));
    fireEvent.click(await screen.findByRole("option", { name: /L-B/ }));
    await waitFor(() => expect(qty).toHaveValue("1"));
  });
});
