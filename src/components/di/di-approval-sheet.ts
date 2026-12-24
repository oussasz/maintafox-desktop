import type { TFunction } from "i18next";

import { diStatusToI18nKey } from "@/components/di/status-meta";
import { TEXT_CLASS } from "@/export/paginate";
import {
  type PrintableSheet,
  docFacts,
  docSection,
  docSignatures,
  docTitle,
  esc,
} from "@/export/templates/document-page";
import { formatAssetLabel, formatOrgNodeLabel, formatPersonLabel } from "@/lib/display";
import { formatDateTime as formatLocalDateTime } from "@/utils/formatters";
import type { InterventionRequest } from "@shared/ipc-types";

/** The approval of a request, to sign on paper. */
export function buildApprovalSheet(
  di: InterventionRequest,
  approverName: string,
  note: string,
  t: TFunction<"di">,
  locale: string,
  originLabel: string,
  symptomLabel: string,
  urgencyLabel: string,
): PrintableSheet {
  const now = formatLocalDateTime(new Date(), locale);
  const text = (v: string | null | undefined) =>
    v?.trim() ? `<div class="${TEXT_CLASS}">${esc(v)}</div>` : "";

  const body = [
    docTitle({ title: t("approvalPrint.title"), subject: di.title, number: di.code, date: now }),
    `<div class="doc-section">${docFacts([
      {
        label: t("approvalPrint.thAsset"),
        value: formatAssetLabel(di.asset_code, di.asset_label),
        wide: true,
      },
      {
        label: t("approvalPrint.thOrg"),
        value: formatOrgNodeLabel(di.org_node_code, di.org_node_label),
        wide: true,
      },
      { label: t("approvalPrint.thStatus"), value: t(`status.${diStatusToI18nKey(di.status)}`) },
      { label: t("approvalPrint.thPriority"), value: urgencyLabel },
      {
        label: t("approvalPrint.thImpact"),
        value: t(`form.impact.${di.impact_level}` as "form.impact.unknown", {
          defaultValue: di.impact_level,
        }),
      },
      {
        label: t("approvalPrint.thSubmitted"),
        value: formatLocalDateTime(di.submitted_at, locale),
      },
      { label: t("approvalPrint.thOrigin"), value: originLabel },
      { label: t("detail.fields.symptom"), value: symptomLabel },
    ])}</div>`,
    docSection(t("approvalPrint.thDescription"), text(di.description)),
    docSection(t("approvalPrint.thReviewerNote"), text(di.reviewer_note)),
    docSection(t("approvalPrint.thApprovalNote"), text(note)),
    docSignatures(
      [
        {
          who: t("approvalPrint.sigDeclarant"),
          name: formatPersonLabel(di.submitter_display_name),
        },
        { who: t("approvalPrint.sigApprover"), name: approverName },
        { who: t("approvalPrint.sigResp") },
      ],
      { signature: t("print.signature"), date: t("print.date") },
    ),
  ].join("");

  return {
    lang: locale,
    title: t("approvalPrint.title"),
    number: di.code,
    date: now,
    body,
  };
}
