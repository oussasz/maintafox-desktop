/**
 * The pause reasons Maintafox ships (`WORK.DELAY_REASONS`) show their name in the user's language
 * while the stored name is still the seeded one (`system_catalog_integrity.rs`, migration 131).
 * The reason is recognised by its code, never by the name text; a reason the plant added or renamed
 * is shown exactly as stored. Stored data is never rewritten.
 */

import { useCallback } from "react";
import { useTranslation } from "react-i18next";

/** Seeded stored name of each shipped reason, by code (same text as the Rust seed). */
export const SEEDED_DELAY_REASON_NAMES: Readonly<Record<string, string>> = {
  no_parts: "Awaiting Spare Parts",
  backordered: "Parts Backordered",
  no_permit: "Permit Not Issued",
  permit_expired: "Permit Expired / Revoked",
  no_shutdown: "Shutdown Window Unavailable",
  vendor_delay: "Vendor / Contractor Delay",
  no_labor: "Insufficient Labor",
  no_access: "Access to Equipment Denied",
  diagnosis: "Awaiting Diagnosis Result",
  other: "Other (see notes)",
  permit_suspended: "Permit Suspended",
  permit_ended: "Permit Ended Elsewhere",
};

/** The code of a shipped reason still under its seeded name, else null. */
export function shippedDelayReasonCode(
  code: string | null | undefined,
  storedName: string | null | undefined,
): string | null {
  if (!code || storedName == null) return null;
  // The list editor stores codes in capitals; the seed writes them in lower case.
  const key = code.trim().toLowerCase();
  const seeded = Object.prototype.hasOwnProperty.call(SEEDED_DELAY_REASON_NAMES, key)
    ? SEEDED_DELAY_REASON_NAMES[key]
    : undefined;
  return seeded !== undefined && storedName.trim() === seeded ? key : null;
}

/** Returns a function giving the name to show for a pause reason (code + stored name). */
export function useDelayReasonName(): (
  code: string | null | undefined,
  storedName: string | null | undefined,
) => string {
  const { t } = useTranslation("reference");
  return useCallback(
    (code, storedName) => {
      const shipped = shippedDelayReasonCode(code, storedName);
      return shipped
        ? t(`shippedDelayReason.${shipped}`, { defaultValue: storedName ?? "" })
        : (storedName ?? "");
    },
    [t],
  );
}
