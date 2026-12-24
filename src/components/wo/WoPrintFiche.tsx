/**
 * WoPrintFiche.tsx
 *
 * Print-ready A4 WO fiche. Opens a new browser window with optimized
 * HTML layout: company header, identification, equipment, planning,
 * description, tasks, interveners, parts, closeout, signatures, footer.
 * Phase 2 – Sub-phase 05 – File 03 – Sprint S4.
 */

import QRCode from "qrcode";

import { urgencyLabelFor } from "@/components/common/urgency/use-urgency-scale";
import { shippedPermitTypeNameKey } from "@/components/permits/permit-type-name";
import { woTypeLabel } from "@/components/wo/use-wo-type-labels";
import { hasWoAnalytics } from "@/components/wo/wo-recording-status";
import { formatWoShift } from "@/components/wo/wo-shift-label";
import {
  DOCUMENT_HEADER_PRINT_CSS,
  loadDocumentHeaderHtml,
  wrapDocumentHeaderBlock,
} from "@/export/templates/document-header";
import { formatEntityCode, formatOrDash, formatPersonLabel } from "@/lib/display";
import { permitOnPaper, permitTypesAsked } from "@/lib/paper-permit";
import {
  type WoFailureDetail,
  type WoVerification,
  getWoAnalyticsSnapshot,
} from "@/services/wo-closeout-service";
import { listLabor, listParts, listTasks } from "@/services/wo-execution-service";
import { getWo } from "@/services/wo-service";
import { useLocaleStore } from "@/stores/locale-store";
import { useWorkOrderTypesCatalog } from "@/stores/work-order-types-catalog-store";
import { formatCurrency, formatHours, formatNumber } from "@/utils/formatters";
import {
  formatDate as formatLocalDate,
  formatDateTime as formatLocalDateTime,
} from "@/utils/formatters";
import { statusToI18nKey } from "@/utils/wo-status";
import type { WoExecPart, WoExecTask, WoIntervener, WorkOrder } from "@shared/ipc-types";

// ── i18n keys for the print template ────────────────────────────────────────

interface TFn {
  (key: string): string;
  (key: string, params: Record<string, string>): string;
}

const DEFAULT_T: TFn = (key) => key;

// ── Helpers ─────────────────────────────────────────────────────────────────

function fmtDate(iso: string | null | undefined, locale: string): string {
  if (!iso) return "—";
  return formatLocalDateTime(iso, locale);
}

function esc(v: string | null | undefined): string {
  if (!v) return "";
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The paper permit of the work order: what is expected, a space for its number and signature, and
 * who confirmed it. Empty when the permit is not on paper and was never confirmed so.
 */
function paperPermitHtml(wo: WorkOrder, t: TFn, locale: string): string {
  const permit = wo.paper_permit;
  if (!permit) return "";
  const types = permitTypesAsked(wo)
    .map((p) => {
      const key = shippedPermitTypeNameKey(p.permit_type_code, p.permit_type_name);
      return key ? t(`permits:${key}`) : p.permit_type_name;
    })
    .join(", ");
  const need = types ? t("paperPermit.requiredTypes", { types }) : t("paperPermit.required");
  const confirmed = !permit.confirmed_at
    ? t("paperPermit.notConfirmed")
    : permit.confirmed_by_name
      ? t("paperPermit.confirmed", {
          name: permit.confirmed_by_name,
          date: fmtDate(permit.confirmed_at, locale),
        })
      : t("paperPermit.confirmedNoName", { date: fmtDate(permit.confirmed_at, locale) });
  return `<div class="section">
    <h2>${esc(t("print.paperPermit"))}</h2>
    ${permitOnPaper(wo) ? `<p><strong>${esc(need)}</strong></p>` : ""}
    <p>${esc(confirmed)}</p>
    ${
      permitOnPaper(wo)
        ? `<p>${esc(t("print.permitNumber"))} : ____________________ &nbsp;&nbsp; ${esc(t("print.signature"))} : ____________________</p>`
        : ""
    }
  </div>`;
}

// ── Build HTML ──────────────────────────────────────────────────────────────

function buildHtml(
  wo: WorkOrder,
  tasks: WoExecTask[],
  labor: WoIntervener[],
  parts: WoExecPart[],
  failureDetails: WoFailureDetail[],
  verifications: WoVerification[],
  costTotals: {
    labor_cost: number;
    parts_cost: number;
    service_cost: number;
    total_cost: number;
  } | null,
  t: TFn,
  locale: string,
  letterheadHtml: string,
  urgencyText: string,
  typeText: string,
  qrSvg: string,
): string {
  const now = formatLocalDate(new Date(), locale);
  // Print HTML is built outside React: read the tenant currency from the locale store.
  const loc = useLocaleStore.getState();
  const money = (v: number) =>
    formatCurrency(
      v,
      locale,
      loc.activeCurrencyCode,
      loc.activeCurrencySymbol,
      loc.activeCurrencyMinorUnits,
    );
  const letterhead = wrapDocumentHeaderBlock(letterheadHtml);

  const taskRows = tasks
    .map(
      (tk) =>
        `<tr><td>${tk.sequence_order}</td><td>${esc(tk.task_description)}</td><td>${tk.is_completed ? "✓ OK" : "☐"}</td></tr>`,
    )
    .join("");

  const laborRows = labor
    .map(
      (l) =>
        `<tr><td>${esc(formatPersonLabel(l.intervener_display_name))}</td><td>${esc(formatOrDash(l.skill_label))}</td><td>${l.hours_worked != null ? formatHours(l.hours_worked, locale) : "—"}</td></tr>`,
    )
    .join("");

  // A planned line cancelled while the work order was prepared is not part of the job.
  const activeParts = parts.filter((p) => p.consumption_status !== "cancelled");
  const partRows = activeParts
    .map(
      (p) =>
        `<tr><td>${esc(formatOrDash(p.article_ref ?? p.article_label))}</td><td>${(p.quantity_used ?? p.quantity_planned) != null ? formatNumber((p.quantity_used ?? p.quantity_planned) as number, locale, { maximumFractionDigits: 3 }) : "—"}${p.unit_symbol ? ` ${esc(p.unit_symbol)}` : ""}</td><td>${p.unit_cost != null ? money(p.unit_cost) : "—"}</td></tr>`,
    )
    .join("");

  const shiftLabel = formatWoShift(wo, t);
  const shiftDisplay = shiftLabel ? esc(shiftLabel) : "—";

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <title>${esc(t("print.pageTitle"))} — ${esc(wo.code)}</title>
  <style>
    @page { size: A4; margin: 15mm; }
    body { font-family: Arial, sans-serif; margin: 0; padding: 20px 30px; font-size: 11px; color: #333; }
    h1 { font-size: 16px; text-align: center; margin: 0 0 2px; }
    .header { text-align: center; margin-bottom: 16px; }
    .header .company { font-size: 14px; font-weight: bold; }
    .header .subtitle { color: #666; font-size: 10px; }
    .ref-strip { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 6px 10px; background: #f0f0f0; border: 1px solid #ccc; margin-bottom: 12px; font-size: 11px; }
    .ref-qr { display: flex; align-items: center; gap: 6px; font-size: 9px; color: #555; }
    .ref-qr svg { width: 72px; height: 72px; }
    .section { margin-bottom: 12px; }
    .section h2 { font-size: 12px; background: #e8e8e8; padding: 4px 8px; margin: 0 0 6px; border-left: 3px solid #555; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
    td, th { border: 1px solid #ccc; padding: 4px 6px; text-align: left; font-size: 10px; }
    th { background: #f5f5f5; width: 35%; }
    .desc { white-space: pre-wrap; font-size: 10px; padding: 6px 8px; border: 1px solid #ddd; background: #fafafa; }
    .signatures { display: flex; gap: 24px; margin-top: 24px; page-break-inside: avoid; }
    .sig-box { flex: 1; border: 1px solid #ccc; padding: 10px; text-align: center; min-height: 80px; }
    .sig-box p { margin: 2px 0; font-size: 10px; }
    .footer { margin-top: 24px; font-size: 9px; color: #999; text-align: center; border-top: 1px solid #eee; padding-top: 6px; }
    @media print { body { margin: 0; padding: 10px 20px; } }
    ${DOCUMENT_HEADER_PRINT_CSS}
  </style>
</head>
<body>
  ${letterhead}
  <div class="header">
    <h1>${esc(t("print.heading"))}</h1>
    <div class="subtitle">${esc(t("print.confidential"))}</div>
  </div>

  <div class="ref-strip">
    <span>${esc(t("print.reference"))} : <strong>${esc(wo.code)}</strong></span>
    <span>${esc(t("print.issueDate"))} : ${now}</span>
    <span class="ref-qr">${qrSvg}<span>${esc(t("print.qrHint"))}</span></span>
  </div>

  <div class="section">
    <h2>${esc(t("print.identification"))}</h2>
    <table>
      <tr><th>${esc(t("print.woCode"))}</th><td>${esc(wo.code)}</td></tr>
      <tr><th>${esc(t("print.woTitle"))}</th><td>${esc(wo.title)}</td></tr>
      <tr><th>${esc(t("print.woType"))}</th><td>${esc(typeText || "—")}</td></tr>
      <tr><th>${esc(t("print.woUrgency"))}</th><td>${esc(urgencyText || "—")}</td></tr>
      <tr><th>${esc(t("print.woStatus"))}</th><td>${esc(wo.status_code ? t(`status.${statusToI18nKey(wo.status_code)}`) : "—")}</td></tr>
      <tr><th>${esc(t("print.createdAt"))}</th><td>${fmtDate(wo.created_at, locale)}</td></tr>
    </table>
  </div>

  <div class="section">
    <h2>${esc(t("print.equipment"))}</h2>
    <table>
      <tr><th>${esc(t("print.designation"))}</th><td>${esc(wo.asset_label ?? "—")}${wo.asset_code ? ` (${esc(wo.asset_code)})` : ""}</td></tr>
    </table>
  </div>

  ${paperPermitHtml(wo, t, locale)}

  <div class="section">
    <h2>${esc(t("print.planning"))}</h2>
    <table>
      <tr><th>${esc(t("print.plannedStart"))}</th><td>${fmtDate(wo.planned_start, locale)}</td></tr>
      <tr><th>${esc(t("print.plannedEnd"))}</th><td>${fmtDate(wo.planned_end, locale)}</td></tr>
      <tr><th>${esc(t("print.shift"))}</th><td>${shiftDisplay}</td></tr>
      <tr><th>${esc(t("print.estimatedDuration"))}</th><td>${wo.expected_duration_hours != null ? formatHours(wo.expected_duration_hours, locale) : "—"}</td></tr>
      <tr><th>${esc(t("print.assignedTo"))}</th><td>${esc(wo.responsible_username ?? "—")}</td></tr>
    </table>
  </div>

  <div class="section">
    <h2>${esc(t("print.description"))}</h2>
    ${
      wo.source_di_code
        ? `<p style="font-size:10px;margin-bottom:4px;">${esc(t("print.sourceDi"))} : <strong>${esc(formatEntityCode(wo.source_di_code))}</strong></p>`
        : ""
    }
    <div class="desc">${esc(wo.description ?? "—")}</div>
  </div>

  ${
    tasks.length > 0
      ? `<div class="section">
    <h2>${esc(t("print.tasks"))}</h2>
    <table>
      <tr><th style="width:8%">N°</th><th>${esc(t("print.taskDescription"))}</th><th style="width:12%">${esc(t("print.taskStatus"))}</th></tr>
      ${taskRows}
    </table>
  </div>`
      : ""
  }

  ${
    labor.length > 0
      ? `<div class="section">
    <h2>${esc(t("print.interveners"))}</h2>
    <table>
      <tr><th>${esc(t("print.name"))}</th><th>${esc(t("print.skill"))}</th><th style="width:15%">${esc(t("print.hours"))}</th></tr>
      ${laborRows}
    </table>
  </div>`
      : ""
  }

  ${
    activeParts.length > 0
      ? `<div class="section">
    <h2>${esc(t("print.partsUsed"))}</h2>
    <table>
      <tr><th>${esc(t("print.designation"))}</th><th style="width:12%">${esc(t("print.quantity"))}</th><th style="width:15%">${esc(t("print.unitCost"))}</th></tr>
      ${partRows}
    </table>
  </div>`
      : ""
  }

  ${
    failureDetails.length > 0
      ? `<div class="section">
    <h2>${esc(t("print.failureAnalysis"))}</h2>
    <table>
      ${failureDetails
        .map(
          (fd) => `
        <tr><th style="width:35%">${esc(t("print.failureMode"))}</th><td>${esc(formatOrDash(fd.failure_mode_label))}</td></tr>
        <tr><th>${esc(t("print.failureCause"))}</th><td>${esc(formatOrDash(fd.failure_cause_label))}</td></tr>
        <tr><th>${esc(t("print.failureEffect"))}</th><td>${esc(formatOrDash(fd.failure_effect_label))}</td></tr>
        <tr><th>${esc(t("print.repairType"))}</th><td>${fd.is_temporary_repair ? esc(t("print.temporary")) : fd.is_permanent_repair ? esc(t("print.permanent")) : "—"}</td></tr>
        ${fd.notes ? `<tr><th>${esc(t("print.notes"))}</th><td>${esc(fd.notes)}</td></tr>` : ""}
      `,
        )
        .join("")}
    </table>
    ${wo.root_cause_summary ? `<p><strong>${esc(t("print.rootCause"))}:</strong> ${esc(wo.root_cause_summary)}</p>` : ""}
    ${wo.corrective_action_summary ? `<p><strong>${esc(t("print.correctiveAction"))}:</strong> ${esc(wo.corrective_action_summary)}</p>` : ""}
  </div>`
      : ""
  }

  ${
    wo.conclusion?.trim()
      ? `<div class="section">
    <h2>${esc(t("completion.report"))}</h2>
    <div class="desc">${esc(wo.conclusion)}</div>
  </div>`
      : ""
  }

  ${
    verifications.length > 0
      ? `<div class="section">
    <h2>${esc(t("print.verification"))}</h2>
    <table>
      ${verifications
        .map(
          (v) => `
        <tr><th style="width:35%">${esc(t("print.verificationResult"))}</th><td>${esc(v.result)}${
          v.self_verified ? ` — ${esc(t("audit.selfVerified"))}` : ""
        }</td></tr>
        <tr><th>${esc(t("print.returnToService"))}</th><td>${v.return_to_service_confirmed ? "✓" : "✗"}</td></tr>
        ${v.notes ? `<tr><th>${esc(t("print.notes"))}</th><td>${esc(v.notes)}</td></tr>` : ""}
      `,
        )
        .join("")}
    </table>
  </div>`
      : ""
  }

  ${
    costTotals && costTotals.total_cost > 0
      ? `<div class="section">
    <h2>${esc(t("print.costSummary"))}</h2>
    <table>
      <tr><th style="width:35%">${esc(t("print.laborCost"))}</th><td>${money(costTotals.labor_cost)}</td></tr>
      <tr><th>${esc(t("print.partsCost"))}</th><td>${money(costTotals.parts_cost)}</td></tr>
      <tr><th>${esc(t("print.serviceCost"))}</th><td>${money(costTotals.service_cost)}</td></tr>
      <tr><th><strong>${esc(t("print.totalCost"))}</strong></th><td><strong>${money(costTotals.total_cost)}</strong></td></tr>
    </table>
  </div>`
      : ""
  }

  <div class="signatures">
    <div class="sig-box">
      <p><strong>${esc(t("print.requester"))}</strong></p>
      <br/><br/>
      <p>${esc(t("print.signature"))} : _______________</p>
      <p>${esc(t("print.date"))} : ___/___/______</p>
    </div>
    <div class="sig-box">
      <p><strong>${esc(t("print.technician"))}</strong></p>
      <br/><br/>
      <p>${esc(t("print.signature"))} : _______________</p>
      <p>${esc(t("print.date"))} : ___/___/______</p>
    </div>
    <div class="sig-box">
      <p><strong>${esc(t("print.maintenanceManager"))}</strong></p>
      <br/><br/>
      <p>${esc(t("print.signature"))} : _______________</p>
      <p>${esc(t("print.date"))} : ___/___/______</p>
    </div>
  </div>

  <div class="footer">
    ${esc(t("print.reference"))} : ${esc(wo.code)} | ${now} — ${esc(t("print.confidential"))}
  </div>
</body>
</html>`;
}

// ── Public API ──────────────────────────────────────────────────────────────

export async function printWoFiche(
  listed: WorkOrder,
  t: TFn = DEFAULT_T,
  locale = "fr",
): Promise<void> {
  // A row of the list does not carry the permits: the sheet of an order that needs one reads it.
  const wo =
    listed.requires_permit && listed.paper_permit === undefined
      ? (await getWo(listed.id)).wo
      : listed;
  // A sheet missing its tasks or parts would mislead the technician: any load failure stops the
  // print and is reported by the caller.
  const [tasks, labor, parts, snapshot, letterheadHtml, qrSvg, urgencyText] = await Promise.all([
    listTasks(wo.id),
    listLabor(wo.id),
    listParts(wo.id),
    hasWoAnalytics(wo) ? getWoAnalyticsSnapshot(wo.id) : null,
    loadDocumentHeaderHtml(),
    // The WO number is unique across devices (device code, SYNC_STRATEGY §6a) and is what the
    // work-order search finds: scanning it on any device leads to the same order.
    QRCode.toString(wo.code, { type: "svg", margin: 0, errorCorrectionLevel: "M" }),
    urgencyLabelFor(wo.urgency_code, locale),
  ]);
  const type = useWorkOrderTypesCatalog.getState().types.find((x) => x.code === wo.type_code);
  const typeText = type ? woTypeLabel(type, locale) : (wo.type_label ?? "");

  const failureDetails = snapshot?.failure_details ?? [];
  const verifications = snapshot?.verifications ?? [];
  const costTotals = snapshot
    ? {
        labor_cost: snapshot.labor_cost,
        parts_cost: snapshot.parts_cost,
        service_cost: snapshot.service_cost,
        total_cost: snapshot.total_cost,
      }
    : null;

  const html = buildHtml(
    wo,
    tasks,
    labor,
    parts,
    failureDetails,
    verifications,
    costTotals,
    t,
    locale,
    letterheadHtml,
    urgencyText,
    typeText,
    qrSvg,
  );

  printHtmlDocument(html);
}

/**
 * Prints a self-contained HTML document through a hidden iframe (shared by the WO fiche and
 * the LOTO card). Tauri/webview can block popup windows depending on platform settings, so
 * the iframe keeps print preview inside the current window.
 */
export function printHtmlDocument(html: string): void {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");

  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  if (!doc) return;
  doc.open();
  doc.write(html);
  doc.close();

  const w = iframe.contentWindow;
  if (!w) return;

  const cleanup = () => {
    setTimeout(() => {
      iframe.remove();
    }, 300);
  };

  // In desktop webviews, iframe `onload` can fire for the initial empty
  // document before our HTML is painted, causing a blank first preview.
  // Trigger print after the written document gets a paint frame.
  w.requestAnimationFrame(() => {
    w.requestAnimationFrame(() => {
      w.focus();
      w.print();
    });
  });

  w.onafterprint = cleanup;
  // Fallback cleanup if the runtime never emits `afterprint`.
  setTimeout(cleanup, 15000);
}
