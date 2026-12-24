// DESIGN PREVIEW ONLY (documents-preview.html, `vite --config vite.mobile-preview.config.ts`):
// prints every document of the app with sample data. `window.printed` receives the page the
// print dialog would get, so a script can turn it into a PDF.
import { printPoFiche } from "@/components/inventory/PoPrintFiche";
import { buildApprovalSheet } from "@/components/di/di-approval-sheet";
import { printDiFiche } from "@/components/di/DiPrintFiche";
import { printIssueSlip } from "@/components/inventory/IssueSlipPrint";
import { printLotoCard, printPermitLotoSheet } from "@/components/permits/loto-card-print";
import { printWoFiche } from "@/components/wo/WoPrintFiche";
import { studyReportSheet } from "@/components/reliability/study/study-report";
import { printDocument } from "@/export/print-document";
import { ALL_NAMESPACES, i18n, initI18n } from "@/i18n";
import { installFakeEngine } from "@/mobile/preview/fake-engine";
import { SETTINGS_TAB_ANSWERS } from "@/preview/operations/settings-data";
import { OPERATIONS_ANSWERS } from "@/preview/operations/sample-data";

import {
  SAMPLE_CARDS,
  SAMPLE_DI,
  SAMPLE_LABOR,
  SAMPLE_PARTS,
  SAMPLE_PO,
  SAMPLE_SLIP,
  SAMPLE_STUDY,
  SAMPLE_TASKS,
  SAMPLE_WO,
} from "./sample-data";

declare global {
  interface Window {
    printed: Record<string, string>;
    printDocument: (name: string) => Promise<string>;
    headerHtml: string;
    footerHtml: string | undefined;
  }
}

window.printed = {};
window.headerHtml ??= "";

installFakeEngine({
  ...OPERATIONS_ANSWERS,
  ...SETTINGS_TAB_ANSWERS,
  get_activation_license_metadata: () => ({
    tenant_id: "sample",
    license_id: "sample",
    machine_fingerprint: "sample",
    company_display_name: "Conserverie Tizra SARL",
  }),
  get_setting: (args) =>
    args?.["key"] === "documents.default_header"
      ? {
          id: 1,
          setting_key: "documents.default_header",
          setting_scope: "tenant",
          setting_value_json: JSON.stringify({
            version: 1,
            html: window.headerHtml,
            footer_html: window.footerHtml,
            logo_relative_path: null,
          }),
          category: "documents",
          setting_risk: "low",
          validation_status: "valid",
          secret_ref_id: null,
          last_modified_by_id: null,
          last_modified_at: "2026-12-24T08:00:00Z",
        }
      : null,
  list_tasks: () => SAMPLE_TASKS,
  list_labor: () => SAMPLE_LABOR,
  list_wo_labor: () => SAMPLE_LABOR,
  list_wo_parts: () => SAMPLE_PARTS,
  list_parts: () => SAMPLE_PARTS,
});

/** The frame's page as the print dialog receives it. */
function captureNextPrint(): Promise<string> {
  return new Promise((resolve) => {
    const append = document.body.appendChild.bind(document.body);
    document.body.appendChild = ((node: Node) => {
      const added = append(node);
      if (node instanceof HTMLIFrameElement && node.contentWindow) {
        document.body.appendChild = append;
        const frame = node.contentWindow;
        frame.print = () =>
          resolve(`<!DOCTYPE html>${node.contentDocument?.documentElement.outerHTML ?? ""}`);
      }
      return added;
    }) as typeof document.body.appendChild;
  });
}

type Any = never;

window.printDocument = async (name) => {
  const captured = captureNextPrint();
  const lang = i18n.language;
  const t = (ns: string) => i18n.getFixedT(lang, ns) as Any;
  const locale = lang === "fr" ? "fr-DZ" : "en-GB";
  const longText = `${SAMPLE_WO.description} `.repeat(60);
  const jobs: Record<string, () => Promise<void>> = {
    wo: () => printWoFiche(SAMPLE_WO as Any, t("ot"), locale),
    "wo-long": () => printWoFiche({ ...SAMPLE_WO, description: longText } as Any, t("ot"), locale),
    "sheet-long": () =>
      printPermitLotoSheet(
        Array.from({ length: 24 }, (_, i) => SAMPLE_CARDS[i % SAMPLE_CARDS.length]) as Any,
        t("permits"),
        locale,
      ),
    approval: () =>
      printDocument(
        buildApprovalSheet(
          SAMPLE_DI as Any,
          "Karim Belaïd",
          "Accord pour intervention pendant l'arrêt du 28 décembre.",
          t("di"),
          locale,
          "Opérateur",
          "Bruit anormal",
          "Élevée",
        ),
      ),
    study: () => printDocument(studyReportSheet(SAMPLE_STUDY, "24/12/2026", lang)),
    di: () => printDiFiche(SAMPLE_DI as Any),
    po: () => printPoFiche(SAMPLE_PO as Any, t("inventory"), locale, "DZD"),
    slip: () => printIssueSlip(SAMPLE_SLIP as Any, t("inventory"), locale, "DZD"),
    tag: () => printLotoCard(SAMPLE_CARDS[0] as Any, t("permits"), locale),
    sheet: () => printPermitLotoSheet(SAMPLE_CARDS as Any, t("permits"), locale),
  };
  await jobs[name]?.();
  const html = await captured;
  window.printed[name] = html;
  return html;
};

void (async () => {
  initI18n();
  await i18n.changeLanguage(new URLSearchParams(location.search).get("lang") ?? "fr");
  await i18n.loadNamespaces([...ALL_NAMESPACES]);
  document.body.dataset["ready"] = "1";
})();
