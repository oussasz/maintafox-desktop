/**
 * DiPrintFiche.tsx
 *
 * The printed intervention request (A4). Strings and dates follow the current i18n language.
 */

import type { TFunction } from "i18next";

import { urgencyLabelFor } from "@/components/common/urgency/use-urgency-scale";
import {
  fetchDiSymptomLabel,
  loadDiOriginLabelMap,
  resolveDiOriginLabel,
} from "@/components/di/di-reference-labels";
import { diStatusToI18nKey } from "@/components/di/status-meta";
import { TEXT_CLASS } from "@/export/paginate";
import { printDocument } from "@/export/print-document";
import {
  type PrintableSheet,
  docFacts,
  docSection,
  docSignatures,
  docTitle,
  esc,
} from "@/export/templates/document-page";
import { i18n } from "@/i18n";
import {
  formatAssetLabel,
  formatEntityCode,
  formatOrgNodeLabel,
  formatPersonLabel,
} from "@/lib/display";
import { intlLocaleForLanguage } from "@/utils/format-date";
import {
  formatDate as formatLocalDate,
  formatDateTime as formatLocalDateTime,
} from "@/utils/formatters";
import type { InterventionRequest } from "@shared/ipc-types";

interface DiSheetLabels {
  origin: string;
  symptom: string;
  urgencyReported: string;
  urgencyValidated: string | null;
}

function buildSheet(
  di: InterventionRequest,
  t: TFunction<"di">,
  locale: string,
  labels: DiSheetLabels,
): PrintableSheet {
  const fmt = (iso: string | null | undefined) => (iso ? formatLocalDateTime(iso, locale) : "");
  const now = formatLocalDate(new Date(), locale);
  const statusText = t(`status.${diStatusToI18nKey(di.status)}` as "status.new");
  const impactText = t(`form.impact.${di.impact_level}` as "form.impact.unknown", {
    defaultValue: di.impact_level,
  });
  const flags = [
    di.safety_flag && t("print.flagSafety"),
    di.environmental_flag && t("print.flagEnv"),
    di.quality_flag && t("print.flagQuality"),
    di.production_impact && t("print.flagProd"),
  ].filter(Boolean);
  const text = (v: string | null | undefined) =>
    v?.trim() ? `<div class="${TEXT_CLASS}">${esc(v)}</div>` : "";

  const body = [
    docTitle({ title: t("print.ficheTitle"), subject: di.title, number: di.code, date: now }),
    `<div class="doc-section">${docFacts([
      {
        label: t("print.asset"),
        value: `${formatAssetLabel(di.asset_code, di.asset_label)}${
          di.sub_asset_ref ? ` — ${t("print.subAsset")} : ${di.sub_asset_ref}` : ""
        }`,
        wide: true,
      },
      {
        label: t("print.orgNode"),
        value: formatOrgNodeLabel(di.org_node_code, di.org_node_label),
        wide: true,
      },
      { label: t("print.urgencyReported"), value: labels.urgencyReported },
      { label: t("print.urgencyValidated"), value: labels.urgencyValidated },
      { label: t("print.impactLevel"), value: impactText },
      { label: t("print.flags"), value: flags.join(", ") },
      { label: t("print.declarant"), value: formatPersonLabel(di.submitter_display_name) },
      { label: t("print.origin"), value: labels.origin },
      { label: t("print.symptom"), value: labels.symptom },
      { label: t("print.observedOn"), value: fmt(di.observed_at) },
      { label: t("print.submittedAt"), value: fmt(di.submitted_at) },
      {
        label: t("print.status"),
        value: `${statusText}${di.approved_by_declarer ? ` — ${t("review.selfApproved")}` : ""}`,
      },
    ])}</div>`,
    docSection(t("print.description"), text(di.description)),
    docSection(t("print.reviewNotes"), text(di.reviewer_note)),
    docSection(
      t("print.conversion"),
      di.converted_to_wo_id
        ? docFacts([
            {
              label: t("print.convertedToWo"),
              value: [formatEntityCode(di.converted_to_wo_code), di.converted_to_wo_title]
                .filter(Boolean)
                .join(" — "),
              wide: true,
            },
            { label: t("print.convertedAt"), value: fmt(di.converted_at) },
          ])
        : "",
    ),
    docSignatures(
      [
        { who: t("print.sigReporter") },
        { who: t("print.sigChecker") },
        { who: t("print.sigMaint") },
      ],
      { signature: t("print.signature"), date: t("print.date") },
    ),
  ].join("");

  return { lang: locale, title: t("print.ficheTitle"), number: di.code, date: now, body };
}

// ── Public API ──────────────────────────────────────────────────────────────

/** Any failure to read a label stops the print and is reported by the caller. */
export async function printDiFiche(di: InterventionRequest): Promise<void> {
  const t = i18n.getFixedT(i18n.language, "di");
  const locale = intlLocaleForLanguage(i18n.language);
  const [originMap, symptom, urgencyReported, urgencyValidated] = await Promise.all([
    loadDiOriginLabelMap(),
    fetchDiSymptomLabel(di.symptom_code_id),
    urgencyLabelFor(di.reported_urgency, i18n.language),
    di.validated_urgency ? urgencyLabelFor(di.validated_urgency, i18n.language) : null,
  ]);
  const origin = resolveDiOriginLabel(originMap, di.origin_type);
  await printDocument(
    buildSheet(di, t, locale, { origin, symptom, urgencyReported, urgencyValidated }),
  );
}
