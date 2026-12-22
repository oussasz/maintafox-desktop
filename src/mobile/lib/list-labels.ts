// Labels of the plant's list values on the phone (urgency, work-order type, permit type). The
// plant's lists keep a French label, often an English one, and an optional Arabic one for the phone
// (`reference::label_ar` in the engine). An Arabic screen shows the Arabic label and falls back to
// the French one; a list value is never shown by its code.

import { SEEDED_PERMIT_TYPE_NAMES } from "@/components/permits/permit-type-name";
import { shippedDelayReasonCode } from "@/components/reference/delay-reason-name";
import type { RequiredPermitView, UrgencyLevel, WorkOrder } from "@shared/ipc-types";

import type { MobileLanguage } from "../i18n";

/** The Arabic label on an Arabic screen when there is one, otherwise the (French) label. */
export function listLabel(
  language: MobileLanguage,
  label: string,
  labelAr: string | null | undefined,
): string {
  const arabic = labelAr?.trim();
  return language === "ar" && arabic ? arabic : label;
}

/** The urgency level of a work order, or null when it has none. */
export function woUrgencyText(
  wo: Pick<WorkOrder, "urgency_label" | "urgency_label_ar">,
  language: MobileLanguage,
): string | null {
  return wo.urgency_label ? listLabel(language, wo.urgency_label, wo.urgency_label_ar) : null;
}

/** The type of a work order, or null when it has none. */
export function woTypeText(
  wo: Pick<WorkOrder, "type_label" | "type_label_ar">,
  language: MobileLanguage,
): string | null {
  return wo.type_label ? listLabel(language, wo.type_label, wo.type_label_ar) : null;
}

/** A level of the urgency scale: English, Arabic (French when it has none) or French. */
export function urgencyLevelText(
  level: Pick<UrgencyLevel, "label_fr" | "label_en" | "label_ar">,
  language: MobileLanguage,
): string {
  return language === "en" ? level.label_en : listLabel(language, level.label_fr, level.label_ar);
}

/**
 * The name of a required permit type. Its Arabic name on an Arabic screen; a type Maintafox ships,
 * still under the name it was seeded with, by its translated name (as the desktop shows it); any
 * other type by the name the plant gave it.
 */
export function permitTypeText(
  permit: Pick<RequiredPermitView, "permit_type_code" | "permit_type_name" | "permit_type_name_ar">,
  language: MobileLanguage,
  t: (key: string) => string,
): string {
  const arabic = permit.permit_type_name_ar?.trim();
  if (language === "ar" && arabic) return arabic;
  const code = permit.permit_type_code;
  const seeded = Object.prototype.hasOwnProperty.call(SEEDED_PERMIT_TYPE_NAMES, code)
    ? SEEDED_PERMIT_TYPE_NAMES[code]
    : undefined;
  return seeded !== undefined && permit.permit_type_name.trim() === seeded
    ? t(`wo.shippedPermit.${code}`)
    : permit.permit_type_name;
}

/**
 * The name of a pause reason: a reason Maintafox ships, still under its seeded name, by its
 * translated name (as the desktop shows it); any other by the name the plant gave it.
 */
export function delayReasonText(
  reason: { code: string; label: string },
  t: (key: string) => string,
): string {
  const shipped = shippedDelayReasonCode(reason.code, reason.label);
  return shipped ? t(`exec.shippedDelayReason.${shipped}`) : reason.label;
}
