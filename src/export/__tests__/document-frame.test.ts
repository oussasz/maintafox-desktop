import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n, initI18n } from "@/i18n/config";
import { applyFrameLayout, pictureColumnShare } from "@/lib/document-frame-layout";
import { sanitizeDocumentHeaderHtml } from "@/lib/document-header-sanitize";
import { useAppToastStore } from "@/store/app-toast-store";

import { loadCompanyLogo, loadDocumentFrame } from "../templates/document-header";
import { type DocumentFrame, buildDocumentHtml } from "../templates/document-page";

const { getSetting, licence, logo, shared } = vi.hoisted(() => ({
  shared: vi.fn(),
  getSetting: vi.fn(),
  licence: vi.fn(),
  logo: vi.fn(),
}));
vi.mock("@/services/settings-service", async (original) => ({
  ...(await original<object>()),
  getSetting,
  readDocumentBrandingLogoPreview: logo,
}));
vi.mock("@/services/company-logo-service", () => ({ getCompanyLogo: shared }));
vi.mock("@/services/product-license-service", () => ({ getActivationLicenseMetadata: licence }));

const store = (value: object | null) =>
  getSetting.mockResolvedValue(value && { setting_value_json: JSON.stringify(value) });
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
const print = (frame: DocumentFrame) =>
  parse(
    buildDocumentHtml(
      { lang: "fr", title: "Bon <x>", number: "BC-1", date: "24/12/2026", body: "<p>corps</p>" },
      frame,
    ),
  );

beforeEach(async () => {
  initI18n();
  await i18n.changeLanguage("fr");
  useAppToastStore.setState({ items: [] });
  licence.mockResolvedValue({ company_display_name: "Conserverie Tizra & Fils" });
  logo.mockResolvedValue(null);
  shared.mockResolvedValue(null);
  store(null);
});

describe("the company header and footer of a print", () => {
  it("prints the company name, the document and the page before anything is configured", async () => {
    const doc = print(await loadDocumentFrame());
    expect(doc.querySelector("#doc-head-source")?.textContent).toBe("Conserverie Tizra & Fils");
    const foot = doc.querySelector("#doc-foot-source");
    expect(foot?.textContent).toContain("Bon <x> BC-1");
    expect(foot?.textContent).toContain("24/12/2026");
    expect(foot?.querySelector(".doc-field-pages")).not.toBeNull();
    expect(doc.documentElement.textContent).not.toMatch(/maintafox/i);
    expect(useAppToastStore.getState().items).toHaveLength(0);
  });

  it("keeps a header saved before the footer existed, with the usual footer under it", async () => {
    store({ version: 1, html: '<h2 style="text-align: center">Usine Nord</h2>' });
    const doc = print(await loadDocumentFrame());
    const title = doc.querySelector<HTMLElement>("#doc-head-source h2");
    expect(title?.textContent).toBe("Usine Nord");
    expect(title?.style.textAlign).toBe("center");
    expect(doc.querySelector("#doc-foot-source")?.textContent).toContain("BC-1");
  });

  it("prints the company's own footer, and none when it was emptied", async () => {
    store({ version: 1, html: "<p>A</p>", footer_html: "<p>RC 00 B 000</p>" });
    expect((await loadDocumentFrame()).footerHtml).toBe("<p>RC 00 B 000</p>");
    store({ version: 1, html: "<p>A</p>", footer_html: "" });
    expect((await loadDocumentFrame()).footerHtml).toBe("");
  });

  it("prints no header when the company emptied it, and its name when nobody wrote one", async () => {
    store({ version: 1, html: "<p></p>", footer_html: "" });
    expect((await loadDocumentFrame()).headerHtml).toBe("");
    expect(useAppToastStore.getState().items).toHaveLength(0);
    store({ version: 1, html: "<p></p>" });
    expect((await loadDocumentFrame()).headerHtml).toContain("Conserverie Tizra &amp; Fils");
    store({ version: 1, html: "", footer_html: "<p>x</p>" });
    expect((await loadDocumentFrame()).headerHtml).toContain("Conserverie Tizra &amp; Fils");
  });

  it("removes what does not belong in a stored footer before printing", async () => {
    store({
      version: 1,
      html: "<p>A</p>",
      footer_html: '<p onclick="x">ok<script>alert(1)</script></p>',
    });
    expect((await loadDocumentFrame()).footerHtml).toBe("<p>ok</p>");
  });

  it("still prints when the setting and the licence cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    getSetting.mockRejectedValue(new Error("offline"));
    licence.mockRejectedValue(new Error("offline"));
    const frame = await loadDocumentFrame();
    expect(frame.headerHtml).toBe("");
    expect(frame.footerHtml).toContain("doc-field-page");
  });

  it("says so when a document leaves without any company header", async () => {
    licence.mockResolvedValue(null);
    store({ version: 1, html: "" });
    await loadDocumentFrame();
    expect(useAppToastStore.getState().items).toHaveLength(1);
    useAppToastStore.setState({ items: [] });
    store(null);
    await loadDocumentFrame();
    expect(useAppToastStore.getState().items).toHaveLength(1);
  });

  it("uses the company logo of the settings, else the one uploaded for documents before", async () => {
    logo.mockResolvedValue({ mime_type: "image/png", data_base64: "OLD", relative_path: "x" });
    expect(await loadCompanyLogo()).toBe("data:image/png;base64,OLD");
    shared.mockRejectedValueOnce(new Error("unreadable"));
    expect(await loadCompanyLogo()).toBe("data:image/png;base64,OLD");
    shared.mockResolvedValue({ dataUrl: "data:image/png;base64,NEW" });
    expect(await loadCompanyLogo()).toBe("data:image/png;base64,NEW");
  });
});

describe("a company logo on paper", () => {
  const picture = (loads: boolean) =>
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 300;
        naturalHeight = 100;
        onload?: () => void;
        onerror?: () => void;
        set src(_: string) {
          queueMicrotask(() => (loads ? this.onload?.() : this.onerror?.()));
        }
      },
    );
  beforeEach(() => shared.mockResolvedValue({ dataUrl: "data:image/png;base64,QUJD" }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("prints the logo beside the name on a window that cannot make WebP", async () => {
    picture(true);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
    } as unknown as RenderingContext);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,QQ==",
    );
    const head = print(await loadDocumentFrame()).querySelector("#doc-head-source");
    expect(head?.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,QQ==");
    expect(head?.textContent).toContain("Conserverie Tizra & Fils");
    expect(useAppToastStore.getState().items).toHaveLength(0);
  });

  it("still prints the document, and says why, when the logo cannot be read", async () => {
    picture(false);
    const doc = print(await loadDocumentFrame());
    expect(doc.querySelector("#doc-head-source")?.textContent).toBe("Conserverie Tizra & Fils");
    expect(doc.body.textContent).toContain("corps");
    const [toast] = useAppToastStore.getState().items;
    expect(toast?.description).toContain("abîmé");
    expect(toast?.description).not.toContain("lourde");
  });
});

describe("ready layouts", () => {
  const img = '<img src="data:image/png;base64,AA" alt="Logo">';
  const own = `<p>${img}</p><p><strong>ACME</strong></p><table><tbody><tr><td>NIF</td></tr></tbody></table>`;
  const cells = (html: string) =>
    Array.from(
      parse(html).querySelectorAll<HTMLElement>(".doc-zones > tbody > tr > td"),
      (td) => td,
    );

  it("puts the picture beside the text and loses nothing", () => {
    const html = applyFrameLayout(own, "side", null);
    const [left, right] = cells(html);
    expect(left?.querySelector("img")).not.toBeNull();
    expect(right?.textContent).toBe("ACME");
    expect(html).toContain("<table><tbody><tr><td>NIF</td></tr></tbody></table>");
  });

  it("goes from one layout to another and back without duplicates", () => {
    const zones = applyFrameLayout(applyFrameLayout(own, "side", null), "zones", img);
    expect(cells(zones)).toHaveLength(3);
    const centre = applyFrameLayout(zones, "centre", img);
    expect(centre).not.toContain("doc-zones");
    expect(centre.match(/<img/g)).toHaveLength(1);
    expect(centre.match(/ACME/g)).toHaveLength(1);
    expect(centre.match(/NIF/g)).toHaveLength(1);
  });

  it("gives the picture a column of its own width", () => {
    const share = (width: number) => pictureColumnShare(`<img src="x" width="${width}">`);
    expect(share(64)).toBe(13);
    expect(share(220)).toBe(35);
    expect(share(600)).toBe(40);
    expect(pictureColumnShare("<p>ACME</p>")).toBe(20);
  });

  it("adds the company logo only when there is no picture yet", () => {
    expect(applyFrameLayout("<p>ACME</p>", "side", img)).toContain("<img");
    expect(applyFrameLayout("<p>ACME</p>", "side", null)).not.toContain("<img");
  });

  it("writes only what the sanitizer keeps", () => {
    const html = applyFrameLayout(own, "zones", null);
    expect(cells(sanitizeDocumentHeaderHtml(html)).map((td) => td.style.width)).toEqual([
      "25%",
      "50%",
      "25%",
    ]);
  });
});
