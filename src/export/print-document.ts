/** Prints a document of the app on the shared page, with the company header and footer. */

import { paginateDocument } from "@/export/paginate";
import { printHtml } from "@/export/print-manager";
import { loadDocumentFrame } from "@/export/templates/document-header";
import { type PrintableSheet, buildDocumentHtml } from "@/export/templates/document-page";

export async function printDocument(sheet: PrintableSheet): Promise<void> {
  const html = buildDocumentHtml(sheet, await loadDocumentFrame());
  await printHtml(html, {
    // Also the file name proposed by "Save as PDF".
    title: [sheet.title, sheet.number].filter(Boolean).join(" "),
    prepare: (doc) => paginateDocument(doc),
  });
}
