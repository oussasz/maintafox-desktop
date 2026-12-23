import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";

import { resetBackStepsForTests } from "../lib/back-steps";
import { SAMPLE_CATALOG, SAMPLE_HISTORY, sampleAsset } from "../preview/sample-data";
import { SAMPLE_ASSETS } from "../preview/sample-data";
import { ScanScreen } from "../screens/scan/ScanScreen";

import { type IpcHandlers, ipcAnswering, renderMobile } from "./helpers";

const scanner = vi.hoisted(() => ({
  scan: vi.fn(),
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-barcode-scanner", () => ({
  Format: { QRCode: "QR_CODE" },
  ...scanner,
}));

const PUMP = SAMPLE_ASSETS[0] as (typeof SAMPLE_ASSETS)[number];
const CODE = "PMP-101";
const NAME = "Pompe de reprise eau brute";
const NONE = { items: [], total: 0, hidden_outside_scope: 0, hidden_without_site: 0 };

function engine(over: IpcHandlers = {}): IpcHandlers {
  return {
    search_assets: () => [PUMP],
    get_asset_by_id: () => sampleAsset(PUMP.id),
    get_equipment_taxonomy_catalog: () => SAMPLE_CATALOG,
    list_refused_wo_changes: () => [],
    list_wo: () => NONE,
    list_di: () => NONE,
    list_asset_history_events: () => SAMPLE_HISTORY,
    get_sync_worker_status: () => null,
    ...over,
  };
}

const answer = (handlers: IpcHandlers) => mockInvoke.mockImplementation(ipcAnswering(handlers));
const scanButton = () => screen.getByRole("button", { name: "Scanner le QR code" });

beforeEach(() => {
  resetBackStepsForTests();
  scanner.cancel.mockReset();
  scanner.scan.mockReset();
  scanner.checkPermissions.mockReset().mockResolvedValue("granted");
  scanner.requestPermissions.mockReset().mockResolvedValue("granted");
});

describe("scan and equipment card", () => {
  it("opens the card of the exact code on the label, with what is known about the machine", async () => {
    answer(engine());
    scanner.scan.mockResolvedValue({ content: "maintafox://asset/code/PMP-101" });
    renderMobile(<ScanScreen userId={12} active />);
    fireEvent.click(scanButton());

    expect(await screen.findByRole("heading", { name: NAME })).toBeTruthy();
    expect(await screen.findByText("En service")).toBeTruthy();
    expect(screen.getByText("Criticité : Critique")).toBeTruthy();
    expect(await screen.findByText("OT-2026-0288 clôturé")).toBeTruthy();
    expect(await screen.findByText("KSB")).toBeTruthy();
  });

  it("never opens another machine when the scanned code is not on the phone", async () => {
    // The search finds a near match (PMP-101 for PMP-1010): not the machine on the label.
    answer(engine());
    scanner.scan.mockResolvedValue({ content: "maintafox://asset/code/PMP-1010" });
    renderMobile(<ScanScreen userId={12} active />);
    fireEvent.click(scanButton());

    expect(
      await screen.findByText(/Aucun équipement avec le code \u2068PMP-1010\u2069/),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: NAME })).toBeNull();
  });

  it("asks to reprint an old label that carries a local number", async () => {
    answer(engine());
    scanner.scan.mockResolvedValue({ content: "maintafox://asset/100" });
    renderMobile(<ScanScreen userId={12} active />);
    fireEvent.click(scanButton());
    expect(await screen.findByText(/Ancienne étiquette/)).toBeTruthy();
  });

  it("says nothing when the camera is closed, and says why when it is refused", async () => {
    answer(engine());
    scanner.scan.mockRejectedValue(new Error("cancelled"));
    renderMobile(<ScanScreen userId={12} active />);
    fireEvent.click(scanButton());
    await waitFor(() => expect((scanButton() as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();

    scanner.checkPermissions.mockResolvedValue("denied");
    scanner.requestPermissions.mockResolvedValue("denied");
    fireEvent.click(scanButton());
    expect(await screen.findByText(/appareil photo n'est pas autorisé/)).toBeTruthy();
  });

  it("opens the card from a search and reports a fault on that machine", async () => {
    answer(engine({ list_reference_domains: () => [], list_urgency_levels: () => [] }));
    renderMobile(<ScanScreen userId={12} active />);
    fireEvent.change(screen.getByPlaceholderText("Code ou nom de l'équipement"), {
      target: { value: "PMP" },
    });
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(NAME) }));
    fireEvent.click(await screen.findByRole("button", { name: "Signaler une panne" }));
    // The request form, back to the machine it was opened from.
    expect(await screen.findByRole("button", { name: CODE })).toBeTruthy();
  });

  it("keeps the rest of the card when the engine refuses one part", async () => {
    answer(
      engine({
        list_di: () => {
          throw { code: "PERMISSION_DENIED", message: "Permission requise : di.view" };
        },
      }),
    );
    scanner.scan.mockResolvedValue({ content: "maintafox://asset/code/PMP-101" });
    renderMobile(<ScanScreen userId={12} active />);
    fireEvent.click(scanButton());

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(await screen.findByText("OT-2026-0288 clôturé")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Signaler une panne" })).toBeTruthy();
  });

  it("closes the camera on Android Back", async () => {
    answer(engine());
    let closeCamera: (reason: Error) => void = () => undefined;
    scanner.scan.mockImplementation(
      () => new Promise((_, reject: (reason: Error) => void) => (closeCamera = reject)),
    );
    scanner.cancel.mockImplementation(async () => closeCamera(new Error("cancelled")));
    renderMobile(<ScanScreen userId={12} active />);
    fireEvent.click(scanButton());
    await waitFor(() => expect(scanner.scan).toHaveBeenCalled());

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(scanner.cancel).toHaveBeenCalled();
    await waitFor(() => expect((scanButton() as HTMLButtonElement).disabled).toBe(false));
  });

  it("leaves a half-filled request alone when Back is pressed on another tab", async () => {
    answer(engine({ list_reference_domains: () => [], list_urgency_levels: () => [] }));
    scanner.scan.mockResolvedValue({ content: "maintafox://asset/code/PMP-101" });
    const { i18n, rerender } = renderMobile(<ScanScreen userId={12} active />);
    const tab = (active: boolean) =>
      rerender(
        <I18nextProvider i18n={i18n}>
          <ScanScreen userId={12} active={active} />
        </I18nextProvider>,
      );
    fireEvent.click(scanButton());
    fireEvent.click(await screen.findByRole("button", { name: "Signaler une panne" }));
    const subject = await screen.findByLabelText("Objet");
    fireEvent.change(subject, { target: { value: "Fuite" } });

    tab(false);
    // The app's own removal of its history entries, then the technician's Back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    tab(true);
    expect((screen.getByLabelText("Objet") as HTMLInputElement).value).toBe("Fuite");
  });
});
