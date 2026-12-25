/**
 * What the completion checklist says of the root cause and of the items still blocking, in the
 * real French and English texts.
 */
import { render, screen } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { describe, expect, it } from "vitest";

import enOt from "@/i18n/locale-data/en/ot.json";
import frOt from "@/i18n/locale-data/fr/ot.json";
import type { WoCompletionGate } from "@shared/ipc-types";

import { WoCompletionGatesChecklist, completionGatesProgress } from "../WoCompletionGatesChecklist";

const CATALOGS = { fr: frOt, en: enOt };

async function show(lng: "fr" | "en", gates: WoCompletionGate[]) {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng,
    ns: ["ot"],
    defaultNS: "ot",
    resources: { [lng]: { ot: CATALOGS[lng] } },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={i18n}>
      <WoCompletionGatesChecklist gates={gates} />
    </I18nextProvider>,
  );
}

const rootCause = (allowed: boolean, passed = false): WoCompletionGate => ({
  code: "ROOT_CAUSE",
  passed,
  required: true,
  undetermined_cause: { allowed, notes_min: 10 },
});
const symptom: WoCompletionGate = { code: "SYMPTOM", passed: false, required: true };
const partsAwaiting = (lines: number, other_lines: number): WoCompletionGate => ({
  code: "PARTS",
  passed: false,
  required: true,
  awaiting_purchase: { lines, other_lines },
});

describe("WoCompletionGatesChecklist", () => {
  it.each(["fr", "en"] as const)("offers the box by its own name (%s)", async (lng) => {
    await show(lng, [rootCause(true)]);
    expect(
      screen.getByText(new RegExp(CATALOGS[lng].closeout.causeNotDetermined)),
    ).toBeInTheDocument();
  });

  it.each([
    ["fr", /n'est pas autorisée sur ce site/, /cochez/],
    ["en", /is not allowed on this site/, /tick/],
  ] as const)("does not offer the box where the policy refuses it (%s)", async (lng, said, box) => {
    await show(lng, [rootCause(false)]);
    expect(screen.getByText(said)).toBeInTheDocument();
    expect(screen.queryByText(box)).not.toBeInTheDocument();
  });

  it.each(["fr", "en"] as const)(
    "shows an empty field passed by an unknown cause as not applicable, in neither count (%s)",
    async (lng) => {
      const waived: WoCompletionGate[] = [
        { code: "PARTS", passed: true, required: true },
        { code: "FAILURE_MODE", passed: true, required: true, not_applicable: true },
        { ...rootCause(true, true), not_applicable: true },
      ];
      await show(lng, waived);
      const texts = CATALOGS[lng].completion.gates;
      for (const code of ["FAILURE_MODE", "ROOT_CAUSE"] as const) {
        const line = screen.getByText(texts[code]).closest("li");
        expect(line).toHaveTextContent(texts.notApplicable);
        expect(line?.querySelector(".lucide-check")).toBeNull();
      }
      const parts = screen.getByText(texts.PARTS).closest("li");
      expect(parts).not.toHaveTextContent(texts.notApplicable);
      expect(parts?.querySelector(".lucide-check")).not.toBeNull();
      expect(completionGatesProgress(waived)).toEqual({ done: 1, total: 1 });
    },
  );

  it.each([
    ["fr", "1 élément bloquant restant (1/2 prêts).", "2 éléments bloquants restants (0/2 prêts)."],
    ["en", "1 blocking item remaining (1/2 ready).", "2 blocking items remaining (0/2 ready)."],
  ] as const)("counts what is left in the singular and the plural (%s)", async (lng, one, two) => {
    await show(lng, [rootCause(true, true), symptom]);
    expect(screen.getByText(one)).toBeInTheDocument();
    await show(lng, [rootCause(true), symptom]);
    expect(screen.getByText(two)).toBeInTheDocument();
  });

  it.each(["fr", "en"] as const)(
    "names the purchase a non-stock part waits for, not a quantity nobody can enter (%s)",
    async (lng) => {
      const fix = CATALOGS[lng].completion.gates.fix;
      await show(lng, [partsAwaiting(1, 0)]);
      const line = screen.getByText(fix.PARTS_AWAITING_PURCHASE_one);
      expect(line).not.toHaveTextContent(fix.PARTS);
    },
  );

  it.each(["fr", "en"] as const)(
    "keeps the quantity to confirm when other planned parts wait too (%s)",
    async (lng) => {
      const fix = CATALOGS[lng].completion.gates.fix;
      await show(lng, [partsAwaiting(2, 1)]);
      const purchases = fix.PARTS_AWAITING_PURCHASE_other.replace("{{count}}", "2");
      expect(screen.getByText(`${purchases} ${fix.PARTS}`)).toBeInTheDocument();
    },
  );
});
