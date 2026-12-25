/**
 * L6-11: "Créer une demande d'achat" on the work order sheet. Offered with inv.procure on an open
 * work order with a parts shortage; hidden without the right, on a closed order, or with no
 * shortage. Same command, pre-filled from the work order's part line.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WoPartsRequisitionEntry } from "@/components/wo/WoPartsRequisitionEntry";
import { WO_SHORTAGE_ANCHOR, WoShortageSection } from "@/components/wo/WoShortageSection";
import { notifyWoCostChanged } from "@/lib/wo-cost-events";
import type { WoMaterialReadiness } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

const i18nMock = vi.hoisted(() => ({
  t: (key: string, o?: { number?: string }) => (o?.number ? `${key}:${o.number}` : key),
  i18n: { language: "en" },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nMock }));

const access = vi.hoisted(() => ({ granted: true, denied: [] as string[] }));
vi.mock("@/hooks/use-access-at", () => ({
  useAccessAt: () => ({
    loading: false,
    can: (p: string) => access.granted && !access.denied.includes(p),
  }),
}));

const inv = vi.hoisted(() => ({
  checkWoPartStockAvailability: vi.fn(),
  createProcurementRequisitionFromWoPart: vi.fn(),
  listWorkOrderRequisitionNumbers: vi.fn(),
}));
vi.mock("@/services/inventory-service", () => inv);

const readiness = {
  work_order_id: 42,
  work_order_code: "OT-0042",
  is_fully_available: false,
  shortages: [
    {
      work_order_part_id: 31,
      article_id: 9,
      article_code: "ROU-6204",
      article_name: "Roulement 6204",
      requested_qty: 4,
      available_qty: 1,
      shortage_qty: 3,
      preferred_location_id: 5,
    },
  ],
};

/** The cost line's button, closed: the block it opens has the buttons per article. */
const lineButton = (name: string) => screen.findByRole("button", { name, expanded: false });

describe("WoPartsRequisitionEntry", () => {
  beforeEach(() => {
    access.granted = true;
    access.denied = [];
    inv.listWorkOrderRequisitionNumbers.mockReset().mockResolvedValue({});
    inv.checkWoPartStockAvailability.mockReset().mockResolvedValue(readiness);
    inv.createProcurementRequisitionFromWoPart
      .mockReset()
      .mockResolvedValue({ id: 1, req_number: "DA-0007" });
  });

  it("is visible with the right and creates the request from the order's shortage", async () => {
    render(<WoPartsRequisitionEntry woId={42} statusCode="in_progress" />);
    fireEvent.click(await lineButton("planning.shortage.createRequisition"));
    const block = screen.getByText("planning.shortage.title").closest("section") as HTMLElement;
    fireEvent.click(
      within(block).getByRole("button", { name: "planning.shortage.createRequisition" }),
    );
    await waitFor(() =>
      expect(inv.createProcurementRequisitionFromWoPart).toHaveBeenCalledWith(42, 9, 3, 5),
    );
    expect(
      await screen.findByText(/planning\.shortage\.requisitionCreatedNumber:DA-0007/),
    ).toBeTruthy();
  });

  it("asks once for all the short lines of an article", async () => {
    const [line] = readiness.shortages;
    render(
      <WoShortageSection
        woId={42}
        readiness={
          {
            ...readiness,
            shortages: [
              line,
              { ...line, work_order_part_id: 32, available_qty: 0, shortage_qty: 4 },
              { ...line, work_order_part_id: 33, available_qty: 0, shortage_qty: 0.1 },
              { ...line, work_order_part_id: 34, available_qty: 0, shortage_qty: 0.2 },
            ],
          } as WoMaterialReadiness
        }
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "planning.shortage.createRequisition" }),
    );
    await waitFor(() =>
      expect(inv.createProcurementRequisitionFromWoPart).toHaveBeenCalledWith(42, 9, 7.3, 5),
    );
  });

  it("is hidden without the right and does not read the stock", () => {
    access.granted = false;
    render(<WoPartsRequisitionEntry woId={42} statusCode="in_progress" />);
    expect(screen.queryByText("planning.shortage.title")).toBeNull();
    expect(inv.checkWoPartStockAvailability).not.toHaveBeenCalled();
  });

  it("is hidden on a closed work order", () => {
    render(<WoPartsRequisitionEntry woId={42} statusCode="closed" />);
    expect(screen.queryByText("planning.shortage.title")).toBeNull();
    expect(inv.checkWoPartStockAvailability).not.toHaveBeenCalled();
  });

  it("is hidden when no part is short", async () => {
    inv.checkWoPartStockAvailability.mockResolvedValue({
      ...readiness,
      is_fully_available: true,
      shortages: [],
    });
    render(<WoPartsRequisitionEntry woId={42} statusCode="ready" />);
    await waitFor(() => expect(inv.checkWoPartStockAvailability).toHaveBeenCalled());
    expect(screen.queryByText("planning.shortage.title")).toBeNull();
  });

  it("planning block: short parts stay visible without the right, but no request button", () => {
    access.granted = false;
    render(<WoShortageSection woId={42} readiness={readiness} />);
    expect(screen.getByText("ROU-6204")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "planning.shortage.createRequisition" }),
    ).toBeNull();
  });

  it("is hidden for a user with inv.procure but no inv.view, and reads nothing", () => {
    access.denied = [P.INV_VIEW];
    render(<WoPartsRequisitionEntry woId={42} statusCode="in_progress" />);
    expect(screen.queryByText("planning.shortage.title")).toBeNull();
    expect(inv.checkWoPartStockAvailability).not.toHaveBeenCalled();
  });

  it("after a remount, an article with a request in progress shows its number, no button", async () => {
    inv.listWorkOrderRequisitionNumbers.mockResolvedValue({ 9: "DA-0007" });
    render(<WoPartsRequisitionEntry woId={42} statusCode="in_progress" />);
    fireEvent.click(await lineButton("planning.shortage.requestPending"));
    expect(
      await screen.findByText(/planning\.shortage\.requisitionInProgress:DA-0007/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "planning.shortage.createRequisition" }),
    ).toBeNull();
  });

  it("reads the stock again when a part changes, and goes when nothing is short", async () => {
    render(<WoPartsRequisitionEntry woId={42} statusCode="planning" shownInPlan />);
    await screen.findByRole("button", { name: "planning.shortage.createRequisition" });
    inv.checkWoPartStockAvailability.mockResolvedValue({
      ...readiness,
      is_fully_available: true,
      shortages: [],
    });
    act(() => notifyWoCostChanged(42));
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
  });

  it("goes to the planning panel's block instead of showing a second one", async () => {
    const scroll = vi.fn();
    const anchor = document.createElement("div");
    anchor.id = WO_SHORTAGE_ANCHOR;
    anchor.scrollIntoView = scroll;
    document.body.append(anchor);
    render(<WoPartsRequisitionEntry woId={42} statusCode="planning" shownInPlan />);
    fireEvent.click(
      await screen.findByRole("button", { name: "planning.shortage.createRequisition" }),
    );
    expect(scroll).toHaveBeenCalled();
    expect(screen.queryByText("planning.shortage.title")).toBeNull();
    anchor.remove();
  });
});
