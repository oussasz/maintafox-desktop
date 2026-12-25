import { type DocumentFrame, esc } from "@/export/templates/document-page";
import { i18n } from "@/i18n/config";
import { documentColumnsHtml, pictureColumnShare } from "@/lib/document-frame-layout";
import {
  HEADER_IMAGE_MAX_BYTES,
  type HeaderPictureProblem,
  headerPicture,
  headerPictureHtml,
} from "@/lib/document-header-image";
import {
  isDocumentHeaderHtmlEmpty,
  sanitizeDocumentHeaderHtml,
} from "@/lib/document-header-sanitize";
import { getCompanyLogo } from "@/services/company-logo-service";
import { getActivationLicenseMetadata } from "@/services/product-license-service";
import {
  DOCUMENT_HEADER_SETTING_KEY,
  type DocumentHeaderSettingValue,
  getSetting,
  parseDocumentHeaderValue,
  readDocumentBrandingLogoPreview,
} from "@/services/settings-service";
import { pushAppToast } from "@/store/app-toast-store";

/** A field of the header or footer, with the text shown until a document fills it. */
export function documentFieldHtml(field: string, text: string): string {
  return `<span class="doc-field doc-field-${field}">${esc(text)}</span>`;
}

/** The header of a company that has not written its own: its logo and its name. */
export function defaultDocumentHeaderHtml(company: string, logoHtml: string | null): string {
  const name = company
    ? `<p><strong><span style="font-size: 14pt">${documentFieldHtml("company", company)}</span></strong></p>`
    : "";
  if (!logoHtml) return name;
  const share = pictureColumnShare(logoHtml);
  return documentColumnsHtml([
    { html: `<p>${logoHtml}</p>`, share },
    { html: name, share: 100 - share },
  ]);
}

/**
 * The company logo (`data:` URL): the one of the settings, else the one uploaded for documents
 * by an earlier version. Null when there is none or it is unreadable.
 */
export async function loadCompanyLogo(): Promise<string | null> {
  try {
    const shared = await getCompanyLogo().catch(() => null);
    if (shared) return shared.dataUrl;
    const logo = await readDocumentBrandingLogoPreview();
    return logo ? `data:${logo.mime_type};base64,${logo.data_base64}` : null;
  } catch {
    return null;
  }
}

/** The reason why a picture cannot be placed in the header, in the reader's language. */
export function pictureProblemText(problem: HeaderPictureProblem): string {
  return String(
    i18n.t(`settings:documentHeader.imageProblems.${problem}`, {
      max_kb: String(Math.floor(HEADER_IMAGE_MAX_BYTES / 1000)),
    }),
  );
}

/**
 * The header that prints until the company writes its own. A logo that cannot be prepared is left
 * out and said, with the reason: the document still prints.
 */
export async function loadDefaultHeaderHtml(company: string, logo: string | null): Promise<string> {
  const picture = logo ? await headerPicture(logo) : null;
  if (!picture) return defaultDocumentHeaderHtml(company, null);
  if ("problem" in picture) {
    pushAppToast({
      title: String(i18n.t("settings:documentHeader.logoNotPrinted")),
      description: pictureProblemText(picture.problem),
    });
    return defaultDocumentHeaderHtml(company, null);
  }
  const alt = String(i18n.t("settings:documentHeader.logoLabel"));
  return defaultDocumentHeaderHtml(company, headerPictureHtml(picture, alt));
}

/**
 * A blank header saved with a footer was emptied on purpose (paper already printed with the
 * company's name); before the footer existed, blank only meant that nobody had written it.
 */
function emptiedOnPurpose(stored: DocumentHeaderSettingValue | null): boolean {
  return Boolean(stored?.html) && stored?.footer_html !== undefined;
}

/** The header that prints for a stored value: the company's own, else the default one. */
export async function headerToPrint(
  stored: DocumentHeaderSettingValue | null,
  company: string,
  loadLogo: () => Promise<string | null>,
): Promise<string> {
  const own = sanitizeDocumentHeaderHtml(stored?.html ?? "");
  if (!isDocumentHeaderHtmlEmpty(own)) return own;
  if (emptiedOnPurpose(stored)) return "";
  return loadDefaultHeaderHtml(company, await loadLogo());
}

/** The footer until the company writes its own: document, date and page number. */
export function defaultDocumentFooterHtml(): string {
  const label = (field: string) => String(i18n.t(`settings:documentHeader.fields.${field}`));
  const field = (name: string) => documentFieldHtml(name, label(name));
  const line = (align: string, html: string) => `<p style="text-align: ${align}">${html}</p>`;
  return documentColumnsHtml([
    { html: line("left", `${field("title")} ${field("number")}`), share: 50 },
    { html: line("center", field("date")), share: 25 },
    {
      html: line("right", `${esc(label("page"))} ${field("page")} / ${field("pages")}`),
      share: 25,
    },
  ]);
}

/** The name of the company on its licence; "" when unknown. */
export async function loadCompanyName(): Promise<string> {
  try {
    const meta = await getActivationLicenseMetadata();
    return meta?.company_display_name?.trim() ?? "";
  } catch {
    return "";
  }
}

/**
 * The company header and footer for a print, sanitized. Never throws: a document is still
 * printed, with what could be read, when the setting is missing, invalid or unreachable.
 */
export async function loadDocumentFrame(): Promise<DocumentFrame> {
  const [company, stored] = await Promise.all([
    loadCompanyName(),
    getSetting(DOCUMENT_HEADER_SETTING_KEY, "tenant")
      .then((row) => parseDocumentHeaderValue(row?.setting_value_json ?? null))
      .catch((err: unknown) => {
        console.error("[document-header] failed to load the company header:", err);
        return null;
      }),
    i18n.loadNamespaces("settings"),
  ]);
  const headerHtml = await headerToPrint(stored, company, loadCompanyLogo);
  if (!headerHtml && !emptiedOnPurpose(stored)) warnEmptyHeader();
  const footerHtml =
    stored?.footer_html == null
      ? defaultDocumentFooterHtml()
      : sanitizeDocumentHeaderHtml(stored.footer_html);
  return { headerHtml, footerHtml, company };
}

/**
 * The document leaves without the company logo or plant name: say so at print time, with where
 * to set it (L5-29). Shown on each print until the header is configured.
 */
function warnEmptyHeader(): void {
  pushAppToast({
    title: String(i18n.t("settings:documentHeader.emptyPrintWarning")),
    description: String(i18n.t("settings:documentHeader.emptyPrintWhere")),
  });
}
