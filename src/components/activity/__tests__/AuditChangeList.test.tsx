/**
 * The recorded changes of a work order in the real French and English texts: field names and
 * statuses are translated, a value this version does not know stays as recorded.
 */
import { render, screen } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { describe, expect, it, vi } from "vitest";

import { AuditChangeList } from "@/components/activity/AuditChangeList";
import enActivity from "@/i18n/locale-data/en/activity.json";
import enOt from "@/i18n/locale-data/en/ot.json";
import frActivity from "@/i18n/locale-data/fr/activity.json";
import frOt from "@/i18n/locale-data/fr/ot.json";

vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatDate: (v: string) => v,
    formatDateTime: (v: string) => v,
    formatNumber: (v: number) => String(v),
  }),
}));

const CATALOGS = {
  fr: { activity: frActivity, ot: frOt },
  en: { activity: enActivity, ot: enOt },
};

async function lines(lng: "fr" | "en") {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng,
    ns: ["activity", "ot"],
    resources: { [lng]: CATALOGS[lng] },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={i18n}>
      <AuditChangeList
        changes={[
          { field: "is_failure", old: null, new: true },
          { field: "status", old: "Draft", new: "Planning" },
          { field: "status", old: "Ready", new: "In Progress" },
          { field: "status", old: "Completed", new: "Closed" },
          { field: "status", old: "on_hold", new: "Attente grue" },
          { field: "title", old: "Ready", new: "Closed" },
        ]}
      />
    </I18nextProvider>,
  );
  return screen.getAllByRole("listitem").map((li) => li.textContent);
}

describe("AuditChangeList", () => {
  it("names the fields and the statuses in French", async () => {
    expect(await lines("fr")).toEqual([
      "Vraie panne : — → Oui",
      "Statut : Brouillon → En planification",
      "Statut : Prêt → En cours",
      "Statut : Terminé → Clôturé",
      "Statut : En attente → Attente grue",
      "Titre : Ready → Closed",
    ]);
  });

  it("names them in English", async () => {
    expect(await lines("en")).toEqual([
      "Real failure : — → Yes",
      "Status : Draft → Planning",
      "Status : Ready → In progress",
      "Status : Completed → Closed",
      "Status : On hold → Attente grue",
      "Title : Ready → Closed",
    ]);
  });
});
