/**
 * A failure in the equipment history says its state in words: the state recorded at the close of
 * the work order is the result of its technical verification (pass / fail / monitor).
 */
import { render, screen } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { describe, expect, it, vi } from "vitest";

import { AssetTimelineList } from "@/components/assets/history/AssetTimelineList";
import enEquipment from "@/i18n/locale-data/en/equipment.json";
import frEquipment from "@/i18n/locale-data/fr/equipment.json";
import type { AssetHistoryEvent } from "@shared/ipc-types";

vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({ formatDate: (v: string) => v }),
}));

const failure = (id: string, status: string) =>
  ({
    id,
    asset_id: 1,
    event_type: "failure_recorded",
    occurred_at: "2026-12-20T08:00:00Z",
    title: "Failure recorded",
    description: null,
    actor_label: null,
    duration_minutes: null,
    status_label: status,
    metadata: { source_type: "work_order" },
    ref: null,
  }) as unknown as AssetHistoryEvent;

describe("AssetTimelineList failures", () => {
  it.each([
    ["fr", frEquipment, ["Vérification approuvée", "Vérification refusée", "À surveiller"]],
    ["en", enEquipment, ["Verification approved", "Verification rejected", "To be monitored"]],
  ] as const)("shows the verification result in words (%s)", async (lng, equipment, texts) => {
    const i18n = createInstance();
    await i18n.use(initReactI18next).init({
      lng,
      ns: ["equipment"],
      defaultNS: "equipment",
      resources: { [lng]: { equipment } },
      interpolation: { escapeValue: false },
    });
    render(
      <I18nextProvider i18n={i18n}>
        <AssetTimelineList
          events={["pass", "fail", "monitor", "other_state"].map((s, i) => failure(`f${i}`, s))}
          onOpenRef={vi.fn()}
        />
      </I18nextProvider>,
    );
    for (const text of texts) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText("pass")).not.toBeInTheDocument();
    // A state this version does not know stays readable.
    expect(screen.getByText("other_state")).toBeInTheDocument();
  });
});
