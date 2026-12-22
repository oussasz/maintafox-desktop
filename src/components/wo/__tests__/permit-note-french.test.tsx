/**
 * The permit named on a work order is told with its status in the user's language: the planning tab
 * read "Permis PTW-2026-CN4X-000002 (draft)" in French.
 */
import { render, screen } from "@testing-library/react";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { beforeAll, describe, expect, it, vi } from "vitest";

import frOt from "@/i18n/locale-data/fr/ot.json";
import frPermits from "@/i18n/locale-data/fr/permits.json";
import type { WorkOrder } from "@shared/ipc-types";

vi.mock("@/hooks/use-access-at", () => ({
  useAccessAt: () => ({ loading: false, can: () => false }),
}));

import { WoPermitRuleNote } from "../WoPermitRuleNote";

function wo(status: string): WorkOrder {
  return {
    id: 12,
    code: "OT-0012",
    status_code: "planning",
    row_version: 3,
    requires_permit: true,
    permit_rule_code: "CRITICITE_A",
    permit_rule_permit_type: "loto",
    permit_rule_cleared_by_id: null,
    permit_rule_cleared_at: null,
    permit_rule_clear_reason: null,
    required_permits: [
      {
        permit_type_code: "loto",
        permit_type_name: "Consignation",
        rule_code: "CRITICITE_A",
        primary: true,
        cleared_at: null,
        cleared_by_name: null,
        clear_reason: null,
        live_permit_code: "PTW-2026-CN4X-000002",
        live_permit_status: status,
        state: "live",
      },
    ],
  } as unknown as WorkOrder;
}

describe("the permit of a work order, in French", () => {
  beforeAll(async () => {
    await i18next.use(initReactI18next).init({
      lng: "fr",
      ns: ["ot", "permits"],
      resources: { fr: { ot: frOt, permits: frPermits } },
      interpolation: { escapeValue: false },
    });
  });

  it.each([
    ["draft", "Permis PTW-2026-CN4X-000002 (Brouillon)"],
    ["pending_review", "Permis PTW-2026-CN4X-000002 (En revue)"],
    ["not_a_status", "Permis PTW-2026-CN4X-000002 (Statut inconnu)"],
  ])("says the status %s in words", (status, text) => {
    render(<WoPermitRuleNote wo={wo(status)} />);
    expect(screen.getByTestId("wo-required-permit-loto")).toHaveTextContent(text);
  });
});
