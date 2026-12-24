import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { buildPoSheet } from "@/components/inventory/PoPrintFiche";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { paginateDocument } from "@/export/paginate";
import { type DocumentFrame, buildDocumentHtml } from "@/export/templates/document-page";

/** Enough lines for a second page, so the repeated header and page number are seen. */
const SAMPLE_LINES = 34;

const PREVIEW_CSS = `
  body { background: #dfe3e8; padding: 21px 0; }
  .doc-page { margin: 0 auto 21px; box-shadow: 0 2px 13px rgba(27, 36, 48, 0.18); }
`;

export interface DocumentPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  frame: DocumentFrame;
}

/** A whole example document with the header and footer being written: the pages the printer gets. */
export function DocumentPreviewDialog({ open, onOpenChange, frame }: DocumentPreviewDialogProps) {
  const { t } = useTranslation("settings");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="h-[92vh] max-w-[min(900px,94vw)] grid-rows-[auto_1fr]"
      >
        <DialogHeader>
          <DialogTitle>{t("documentHeader.previewLabel")}</DialogTitle>
        </DialogHeader>
        <PreviewPages frame={frame} title={t("documentHeader.previewLabel")} />
      </DialogContent>
    </Dialog>
  );
}

function PreviewPages({ frame, title }: { frame: DocumentFrame; title: string }) {
  const { t, i18n } = useTranslation("inventory");
  const { t: ts } = useTranslation("settings");
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const holder = ref.current;
    const doc = holder?.contentDocument;
    if (!doc) return;
    const lines = Array.from({ length: SAMPLE_LINES }, (_, i) => {
      const qty = (i % 5) + 1;
      const price = 1000 + (i % 7) * 250;
      return {
        article_code: `ART-${String(i + 1).padStart(3, "0")}`,
        article_name: ts("documentHeader.sampleArticle", { n: i + 1 }),
        ordered_qty: qty,
        unit_price: price,
        line_total: qty * price,
      };
    });
    const today = new Date().toISOString();
    const sheet = buildPoSheet(
      {
        order: {
          po_number: "BC-2026-0001",
          supplier_name: ts("documentHeader.sampleSupplier"),
          supplier_company_name: null,
          expected_delivery_date: today,
          status: "APPROVED",
          ordered_at: today,
          approved_at: today,
        },
        lines,
        grand_total: lines.reduce((sum, l) => sum + l.line_total, 0),
        grand_total_partial: false,
      },
      (key) => (t as (k: string) => string)(key),
      i18n.language,
    );
    // Written, not loaded: the CSP of the app allows no other frame content.
    doc.open();
    doc.write(buildDocumentHtml({ ...sheet, css: `${sheet.css ?? ""}${PREVIEW_CSS}` }, frame));
    doc.close();
    // The page holds the keyboard: Escape is passed on, or it would not close the window.
    doc.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      holder.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    void paginateDocument(doc);
  }, [frame, i18n.language, t, ts]);

  return (
    <iframe
      ref={ref}
      title={title}
      className="h-full w-full rounded-tile border border-surface-border bg-white"
    />
  );
}
