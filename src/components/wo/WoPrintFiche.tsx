/**
 * WoPrintFiche.tsx
 *
 * The printed work order (A4): what to do, on which equipment, with which parts, and who signs.
 */

import QRCode from "qrcode";

import { urgencyLabelFor } from "@/components/common/urgency/use-urgency-scale";
import { shippedPermitTypeNameKey } from "@/components/permits/permit-type-name";
import { woTypeLabel } from "@/components/wo/use-wo-type-labels";
import { hasWoAnalytics } from "@/components/wo/wo-recording-status";
import { formatWoShift } from "@/components/wo/wo-shift-label";
import { documentMoney } from "@/export/document-money";
import { KEEP_CLASS, TEXT_CLASS } from "@/export/paginate";
import { printDocument } from "@/export/print-document";
import {
  type PrintableSheet,
  docFacts,
  docSection,
  docSignatures,
  docTable,
  docTitle,
  esc,
} from "@/export/templates/document-page";
import { formatEntityCode, formatOrDash, formatPersonLabel } from "@/lib/display";
import { permitOnPaper, permitTypesAsked } from "@/lib/paper-permit";
import {
  type WoFailureDetail,
  type WoVerification,
  getWoAnalyticsSnapshot,
} from "@/services/wo-closeout-service";
import { listLabor, listParts, listTasks } from "@/services/wo-execution-service";
import { getWo } from "@/services/wo-service";
import { useWorkOrderTypesCatalog } from "@/stores/work-order-types-catalog-store";
import { formatHours, formatNumber } from "@/utils/formatters";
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
  const onPaper = permitOnPaper(wo);
  return docSection(
    t("print.paperPermit"),
    `<div class="${KEEP_CLASS}" style="padding:0 8px">
      ${onPaper ? `<p><strong>${esc(need)}</strong></p>` : ""}
      <p>${esc(confirmed)}</p>
      ${
        onPaper
          ? `<p>${esc(t("print.permitNumber"))} : ____________________ &nbsp;&nbsp; ${esc(t("print.signature"))} : ____________________</p>`
          : ""
      }
    </div>`,
  );
}

/** The words of the close-out screen for a stored verification result. */
const VERIFICATION_RESULT_KEY: Record<string, string> = {
  pass: "closeout.resultPass",
  fail: "closeout.resultFail",
  monitor: "closeout.resultMonitor",
};

// ── Build the sheet ─────────────────────────────────────────────────────────

interface WoSheetData {
  wo: WorkOrder;
  tasks: WoExecTask[];
  labor: WoIntervener[];
  parts: WoExecPart[];
  failureDetails: WoFailureDetail[];
  verifications: WoVerification[];
  costTotals: {
    labor_cost: number;
    parts_cost: number;
    service_cost: number;
    total_cost: number;
  } | null;
  urgencyText: string;
  typeText: string;
  qrSvg: string;
}

function buildSheet(data: WoSheetData, t: TFn, locale: string): PrintableSheet {
  const { wo, tasks, labor, parts, failureDetails, verifications, costTotals } = data;
  const now = formatLocalDate(new Date(), locale);
  const money = documentMoney(locale);
  // A planned line cancelled while the work order was prepared is not part of the job.
  const activeParts = parts.filter((p) => p.consumption_status !== "cancelled");
  const text = (v: string) => `<div class="${TEXT_CLASS}">${esc(v)}</div>`;

  const facts = docFacts([
    {
      label: t("print.equipmentName"),
      value: [wo.asset_code, wo.asset_label].filter(Boolean).join(" — "),
      wide: true,
    },
    { label: t("print.woType"), value: data.typeText },
    { label: t("print.woUrgency"), value: data.urgencyText },
    { label: t("print.plannedStart"), value: fmtDate(wo.planned_start, locale) },
    { label: t("print.plannedEnd"), value: fmtDate(wo.planned_end, locale) },
    {
      label: t("print.estimatedDuration"),
      value:
        wo.expected_duration_hours != null ? formatHours(wo.expected_duration_hours, locale) : "",
    },
    { label: t("print.shift"), value: formatWoShift(wo, t) },
    { label: t("print.assignedTo"), value: wo.responsible_username, wide: true },
    {
      label: t("print.woStatus"),
      value: wo.status_code ? t(`status.${statusToI18nKey(wo.status_code)}`) : "",
    },
    {
      label: t("print.sourceDi"),
      value: wo.source_di_code ? formatEntityCode(wo.source_di_code) : "",
    },
  ]);

  const quantity = (p: WoExecPart) => {
    const q = p.quantity_used ?? p.quantity_planned;
    return q == null
      ? "—"
      : `${formatNumber(q, locale, { maximumFractionDigits: 3 })}${p.unit_symbol ? ` ${esc(p.unit_symbol)}` : ""}`;
  };
  // `article_label` falls back to the catalogue code when the line holds no reference of its own.
  // A line planned from the catalogue holds "code - name": the sheet has a column for each.
  const partRef = (p: WoExecPart) => {
    const ref = p.article_label ?? p.article_ref ?? "";
    const named = p.article_name ? ` - ${p.article_name}` : "";
    return named && ref.endsWith(named) ? ref.slice(0, -named.length) : ref;
  };
  const partName = (p: WoExecPart) => {
    const name = p.article_name ?? p.article_label;
    return name && name !== partRef(p) ? name : "";
  };

  const body = [
    docTitle({
      title: t("print.heading"),
      subject: wo.title,
      number: wo.code,
      date: now,
      codeSvg: data.qrSvg,
    }),
    `<div class="doc-section">${facts}</div>`,
    paperPermitHtml(wo, t, locale),
    docSection(t("print.description"), wo.description?.trim() ? text(wo.description) : ""),
    docSection(
      t("print.tasks"),
      tasks.length > 0
        ? docTable(
            [
              { label: "N°", width: "8%" },
              { label: t("print.taskDescription") },
              { label: t("print.taskDone"), kind: "mid", width: "10%" },
            ],
            tasks.map((tk) => [
              String(tk.sequence_order),
              esc(tk.task_description),
              `<span class="doc-check">${tk.is_completed ? "✓" : ""}</span>`,
            ]),
          )
        : "",
    ),
    docSection(
      t("print.partsUsed"),
      activeParts.length > 0
        ? docTable(
            [
              { label: t("print.partRef"), kind: "code", width: "18%" },
              { label: t("print.designation") },
              { label: t("print.quantity"), kind: "num", width: "14%" },
              { label: t("print.unitCost"), kind: "num", width: "18%" },
            ],
            activeParts.map((p) => [
              esc(partRef(p)),
              esc(partName(p)),
              quantity(p),
              p.unit_cost != null ? esc(money(p.unit_cost)) : "—",
            ]),
          )
        : "",
    ),
    docSection(
      t("print.interveners"),
      labor.length > 0
        ? docTable(
            [
              { label: t("print.name") },
              { label: t("print.skill") },
              { label: t("print.hours"), kind: "num", width: "14%" },
            ],
            labor.map((l) => [
              esc(formatPersonLabel(l.intervener_display_name)),
              esc(formatOrDash(l.skill_label)),
              l.hours_worked != null ? formatHours(l.hours_worked, locale) : "—",
            ]),
          )
        : "",
    ),
    failureDetails.length > 0
      ? docSection(
          t("print.failureAnalysis"),
          failureDetails
            .map((fd) =>
              docFacts(
                [
                  { label: t("print.failureMode"), value: fd.failure_mode_label },
                  { label: t("print.failureCause"), value: fd.failure_cause_label },
                  { label: t("print.failureEffect"), value: fd.failure_effect_label },
                  {
                    label: t("print.repairType"),
                    value: fd.is_temporary_repair
                      ? t("print.temporary")
                      : fd.is_permanent_repair
                        ? t("print.permanent")
                        : "",
                  },
                  { label: t("print.notes"), value: fd.notes, wide: true },
                ],
                2,
              ),
            )
            .join("") +
            docFacts(
              [
                { label: t("print.rootCause"), value: wo.root_cause_summary },
                { label: t("print.correctiveAction"), value: wo.corrective_action_summary },
              ],
              2,
            ),
        )
      : "",
    docSection(t("completion.report"), wo.conclusion?.trim() ? text(wo.conclusion) : ""),
    docSection(
      t("print.verification"),
      // Oldest first, each with its date: the last one read is the result that stands.
      [...verifications]
        .sort((a, b) => String(a.verified_at).localeCompare(String(b.verified_at)) || a.id - b.id)
        .map((v) =>
          docFacts(
            [
              {
                label: t("print.verificationDate"),
                value: formatLocalDateTime(v.verified_at, locale),
                wide: true,
              },
              {
                label: t("print.verificationResult"),
                value: `${VERIFICATION_RESULT_KEY[v.result] ? t(VERIFICATION_RESULT_KEY[v.result] as string) : v.result}${v.self_verified ? ` — ${t("audit.selfVerified")}` : ""}${v.counts === false ? ` — ${t("print.verificationVoid")}` : ""}`,
              },
              {
                label: t("print.returnToService"),
                value: v.return_to_service_confirmed ? "✓" : "✗",
              },
              { label: t("print.notes"), value: v.notes, wide: true },
            ],
            2,
          ),
        )
        .join(""),
    ),
    docSection(
      t("print.costSummary"),
      costTotals && costTotals.total_cost > 0
        ? docFacts([
            { label: t("print.laborCost"), value: money(costTotals.labor_cost) },
            { label: t("print.partsCost"), value: money(costTotals.parts_cost) },
            { label: t("print.serviceCost"), value: money(costTotals.service_cost) },
            { label: t("print.totalCost"), value: money(costTotals.total_cost) },
          ])
        : "",
    ),
    docSignatures(
      [
        { who: t("print.requester") },
        { who: t("print.technician") },
        { who: t("print.maintenanceManager") },
      ],
      { signature: t("print.signature"), date: t("print.date") },
    ),
  ].join("");

  return { lang: locale, title: t("print.heading"), number: wo.code, date: now, body };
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
  const [tasks, labor, parts, snapshot, qrSvg, urgencyText] = await Promise.all([
    listTasks(wo.id),
    listLabor(wo.id),
    listParts(wo.id),
    hasWoAnalytics(wo) ? getWoAnalyticsSnapshot(wo.id) : null,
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

  await printDocument(
    buildSheet(
      {
        wo,
        tasks,
        labor,
        parts,
        failureDetails,
        verifications,
        costTotals,
        urgencyText,
        typeText,
        qrSvg,
      },
      t,
      locale,
    ),
  );
}
