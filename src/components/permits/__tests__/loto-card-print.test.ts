import { describe, expect, it, vi } from "vitest";

import { buildDocumentHtml } from "@/export/templates/document-page";
import type { LotoCardViewRecord } from "@/services/permit-service";

import { buildLotoCardSheet, buildPermitLotoSheet } from "../loto-card-print";

vi.mock("@/export/print-document", () => ({ printDocument: vi.fn() }));

const t = (key: string) => `[${key}]`;
/** What the tag itself says, without the company header and footer around it. */
const cardHtml = (card: LotoCardViewRecord) => buildLotoCardSheet(card, t, "fr").body;
const sheetHtml = (cards: LotoCardViewRecord[]) => buildPermitLotoSheet(cards, t, "fr").body;

describe("buildLotoCardSheet", () => {
  it("prints every isolation field with translated labels and escapes user text", () => {
    const html = cardHtml({
      permit_code: "PTW-2026-000041",
      equipment_label: "PMP-101 — Feed <pump>",
      energy_type: "electrical",
      isolation_id: 300,
      isolation_point: "MCC-1 breaker",
      lock_number: null,
      verifier_signature: "Sara Sup",
      zero_energy_note: "Essai de démarrage refusé, VAT 0 V",
      expires_at: null,
      forced_removal: false,
      forced_authorized_by: null,
      forced_removed_at: null,
      forced_reason: null,
      removal_unsettled: false,
    });
    expect(html).toContain("[card.title]");
    expect(html).toContain("[card.doNotOperate]");
    expect(html).toContain("PTW-2026-000041");
    expect(html).toContain("PMP-101 — Feed &lt;pump&gt;");
    expect(html).not.toContain("<pump>");
    expect(html).toContain("MCC-1 breaker");
    expect(html).toContain("Sara Sup");
    expect(html).toContain("[card.zeroEnergy]");
    expect(html).toContain("Essai de démarrage refusé, VAT 0 V");
    // Missing lock number / expiry fall back to the translated "none" value.
    expect(html.match(/\[detail\.none\]/g)?.length).toBe(2);
    // Not a forced removal: no such line.
    expect(html).not.toContain("[card.forcedRemoval]");
  });

  it("prints a forced removal with who authorised it, when and why", () => {
    const html = cardHtml({
      permit_code: "PTW-2026-000041",
      equipment_label: "PMP-101",
      energy_type: "electrical",
      isolation_id: 300,
      isolation_point: "MCC-1 breaker",
      lock_number: "L-12",
      verifier_signature: "Sara Sup",
      // Verified before the zero-energy test was recorded.
      zero_energy_note: null,
      expires_at: "2099-01-01T00:00:00Z",
      forced_removal: true,
      forced_authorized_by: "Chef <Site>",
      forced_removed_at: "2026-10-10T17:00:00Z",
      forced_reason: "Fin de poste, travailleur parti",
      removal_unsettled: false,
    });
    expect(html).toContain("[card.forcedRemoval]");
    expect(html).toContain("[isolation.zeroEnergyNotRecorded]");
    expect(html).toContain("[card.forcedRemovalYes]");
    expect(html).toContain("Chef &lt;Site&gt;");
    expect(html).toContain("Fin de poste, travailleur parti");
    expect(html).toContain("[card.forcedAt]");
  });
});

describe("a lock another device recorded as taken off", () => {
  const card = {
    permit_code: "PTW-2026-000041",
    equipment_label: "PMP-101",
    energy_type: "electrical",
    isolation_id: 300,
    isolation_point: "MCC-1 breaker",
    lock_number: "L-12",
    verifier_signature: "Sara Sup",
    zero_energy_note: null,
    expires_at: null,
    forced_removal: false,
    forced_authorized_by: null,
    forced_removed_at: null,
    forced_reason: null,
    removal_unsettled: false,
  };
  const said = "[isolation.removalReported]";

  it("is said on the card and on the permit's sheet, only while it is not settled", () => {
    const reported = { ...card, removal_unsettled: true };
    expect(cardHtml(reported)).toContain(said);
    expect(sheetHtml([reported])).toContain(said);
    expect(cardHtml(card)).not.toContain(said);
    expect(sheetHtml([card])).not.toContain(said);
  });
});

describe("the page around an isolation tag and sheet", () => {
  const card = {
    permit_code: "PTW-2026-000041",
    equipment_label: "PMP-101",
    energy_type: "electrical",
    isolation_id: 300,
    isolation_point: "MCC-1 breaker",
    lock_number: "L-12",
    verifier_signature: "Sara Sup",
    zero_energy_note: null,
    expires_at: null,
    forced_removal: false,
    forced_authorized_by: null,
    forced_removed_at: null,
    forced_reason: null,
    removal_unsettled: false,
  };
  const foot = (frame: { headerHtml: string; footerHtml: string }) =>
    new DOMParser()
      .parseFromString(
        buildDocumentHtml(buildPermitLotoSheet([card], t, "fr"), { company: "ACME", ...frame }),
        "text/html",
      )
      .querySelector("#doc-foot-source")?.textContent;

  it("carries the permit number", () => {
    expect(buildLotoCardSheet(card, t, "fr").number).toBe("PTW-2026-000041");
    expect(buildPermitLotoSheet([card], t, "fr").number).toBe("PTW-2026-000041");
  });

  it("says the permit and the page on each page, even when the company emptied its footer", () => {
    expect(foot({ headerHtml: "", footerHtml: "" })).toBe("PTW-2026-000041 · 1 / 1");
    expect(foot({ headerHtml: "", footerHtml: "<p>RC 00</p>" })).toContain("PTW-2026-000041 · 1");
    const field = (name: string) => `<span class="doc-field doc-field-${name}">x</span>`;
    const full = `<p>${field("number")} ${field("page")}/${field("pages")}</p>`;
    expect(foot({ headerHtml: "", footerHtml: full })).toBe("PTW-2026-000041 1/1");
  });
});

describe("buildPermitLotoSheet (L4-17)", () => {
  const card = (id: number, point: string, verifier: string | null) => ({
    permit_code: "PTW-2026-000041",
    equipment_label: "PMP-101 — Feed pump",
    energy_type: "electrical",
    isolation_id: id,
    isolation_point: point,
    lock_number: `L-${id}`,
    verifier_signature: verifier,
    zero_energy_note: null,
    expires_at: null,
    forced_removal: false,
    forced_authorized_by: null,
    forced_removed_at: null,
    forced_reason: null,
    removal_unsettled: false,
  });

  it("puts every point of the permit on one sheet, with the verifier's name", () => {
    const html = sheetHtml([
      card(1, "MCC-1 breaker", "Sara Belkacem"),
      card(2, "Valve <V-12>", null),
    ]);
    expect(html.match(/PTW-2026-000041/g)?.length).toBe(1); // the header row; the page title and footer carry it too
    expect(html).toContain("MCC-1 breaker");
    expect(html).toContain("Valve &lt;V-12&gt;");
    expect(html).toContain("Sara Belkacem");
    expect(html).toContain("L-1");
    expect(html).toContain("L-2");
    expect(html).toContain("[card.signature]");
  });
});
