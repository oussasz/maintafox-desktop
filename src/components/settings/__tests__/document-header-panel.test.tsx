import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { i18n, initI18n } from "@/i18n/config";
import { useCompanyLogoStore } from "@/store/company-logo-store";

import { DocumentHeaderSettingsPanel } from "../DocumentHeaderSettingsPanel";

const { getSetting, setSetting, sharedLogo } = vi.hoisted(() => ({
  getSetting: vi.fn(),
  setSetting: vi.fn(),
  sharedLogo: vi.fn(),
}));
vi.mock("@/services/settings-service", async (original) => ({
  ...(await original<object>()),
  getSetting,
  setSetting,
  readDocumentBrandingLogoPreview: () => Promise.resolve(null),
}));
vi.mock("@/services/company-logo-service", () => ({ getCompanyLogo: sharedLogo }));
vi.mock("@/services/product-license-service", () => ({
  getActivationLicenseMetadata: () => Promise.resolve({ company_display_name: "ACME" }),
}));
vi.mock("@/lib/document-header-image", async (original) => ({
  ...(await original<object>()),
  headerPicture: (url: string) => Promise.resolve({ src: url, width: 64 }),
}));
/** The editor itself has its own tests; here it is two plain text fields. */
vi.mock("@/components/editor/DocumentFrameEditor", () => ({
  DocumentFrameEditor: (props: {
    headerHtml: string;
    footerHtml: string;
    onChange: (part: string, html: string) => void;
    onImageRejected: (problem: string) => void;
  }) => (
    <>
      <output data-testid="header">{props.headerHtml}</output>
      <button type="button" onClick={() => props.onChange("header", "<p>Usine Nord</p>")}>
        write header
      </button>
      <button type="button" onClick={() => props.onChange("header", "<p></p>")}>
        empty header
      </button>
      <button type="button" onClick={() => props.onChange("footer", "<p>RC 00</p>")}>
        write footer
      </button>
      <button type="button" onClick={() => props.onImageRejected("unreadable")}>
        reject picture
      </button>
    </>
  ),
}));

const onToast = vi.fn();
const stored = (value: object | null) =>
  getSetting.mockResolvedValue(value && { setting_value_json: JSON.stringify(value) });

async function saveAfter(button: string) {
  render(<DocumentHeaderSettingsPanel onToast={onToast} />);
  fireEvent.click(await screen.findByText(button));
  fireEvent.click(screen.getByText(i18n.t("settings:documentHeader.save")));
  await waitFor(() => expect(setSetting).toHaveBeenCalled());
  return JSON.parse(setSetting.mock.calls[0]?.[0].value_json) as Record<string, unknown>;
}

beforeEach(async () => {
  initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["settings", "inventory"]);
  setSetting.mockReset().mockResolvedValue(undefined);
  sharedLogo.mockResolvedValue(null);
  useCompanyLogoStore.setState({ logo: null });
  stored(null);
});

describe("what the header and footer panel stores", () => {
  it("keeps the default header following the company when only the footer is written", async () => {
    // Blank, saved by the version without a footer: nobody wrote it.
    stored({ version: 1, html: "<p></p>", logo_relative_path: null });
    expect(await saveAfter("write footer")).toMatchObject({
      html: "",
      footer_html: "<p>RC 00</p>",
    });
  });

  it("leaves an unwritten footer unwritten when only the header is written", async () => {
    const saved = await saveAfter("write header");
    expect(saved["html"]).toBe("<p>Usine Nord</p>");
    expect(saved).not.toHaveProperty("footer_html");
  });

  it("stores a header emptied on purpose as such", async () => {
    const saved = await saveAfter("empty header");
    expect(saved["html"]).toBe("<p></p>");
    expect(saved["footer_html"]).toContain("doc-field-page");
  });

  it("shows the logo set in the panel above without reopening the page", async () => {
    render(<DocumentHeaderSettingsPanel onToast={onToast} />);
    expect((await screen.findByTestId("header")).textContent).not.toContain("<img");
    const logo = {
      dataUrl: "data:image/png;base64,NEW",
      width: 64,
      height: 32,
      markWidth: null,
      showName: true,
      menuStyle: "original" as const,
      white: null,
    };
    sharedLogo.mockResolvedValue(logo);
    act(() => useCompanyLogoStore.setState({ logo }));
    await waitFor(() => expect(screen.getByTestId("header").textContent).toContain("base64,NEW"));
    expect(setSetting).not.toHaveBeenCalled();
  });

  it("gives the true reason when a picture cannot be placed", async () => {
    render(<DocumentHeaderSettingsPanel onToast={onToast} />);
    fireEvent.click(await screen.findByText("reject picture"));
    expect(onToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ description: expect.stringContaining("abîmé") as string }),
    );
  });
});
