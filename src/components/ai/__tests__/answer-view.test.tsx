/**
 * The assistant answers with the plant's own cards and typed lines, not free text: records link
 * to their screens, figures are formatted, and each line shows the record it relies on by code.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { AnswerItems, PlantCards } from "@/components/ai/AnswerView";
import type { AiItem, AiSource } from "@/services/ai-service";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: { value?: string }) => (o?.value ? `${key}(${o.value})` : key),
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));

vi.mock("@/services/wo-service", () => ({
  listWorkOrderTypes: vi
    .fn()
    .mockResolvedValue([
      { code: "emergency", label: "Dépannage d'urgence", label_en: "Emergency repair" },
    ]),
}));
vi.mock("@/components/assets/CriticalityBadge", () => ({
  CriticalityBadge: ({ criticality }: { criticality: string }) => (
    <span>{`criticality:${criticality}`}</span>
  ),
}));
vi.mock("@/components/assets/AssetStatusBadge", () => ({
  AssetStatusBadge: ({ code, title }: { code: string; title?: string }) => (
    <span title={title}>{`badge:${code}`}</span>
  ),
}));

const EQUIPMENT: AiSource = {
  key: "S2",
  kind: "equipment",
  id: 1,
  label: "CHD-01 — Chaudière vapeur 1",
  fields: [
    { key: "criticality", value: "A" },
    { key: "assetStatus", value: "ACTIVE_IN_SERVICE" },
    { key: "workOrders", value: "14" },
    { key: "availabilityPercent", value: "97.5" },
    { key: "manufacturer", value: "Babcock" },
    { key: "notes", value: "long internal notes" },
  ],
  primary: true,
};
const RECENT: AiSource = {
  key: "S3",
  kind: "workOrder",
  id: 9,
  label: "OT-2026-0301 — Fuite vanne",
  fields: [
    { key: "type", value: "emergency", label: "stored label" },
    { key: "status", value: "closed" },
  ],
  primary: false,
};

const renderIn = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("PlantCards", () => {
  it("shows a record card with figures and the recent history", async () => {
    renderIn(<PlantCards cards={[EQUIPMENT, RECENT]} />);
    expect(screen.getByRole("link", { name: "CHD-01 — Chaudière vapeur 1" })).toHaveAttribute(
      "href",
      "/equipment?assetId=1",
    );
    expect(screen.getByText("card.percent(97,5)")).toBeInTheDocument();
    expect(screen.getByText("Babcock")).toBeInTheDocument();
    // The lifecycle code is shown through the shared translated badge, never raw.
    expect(screen.getByText("badge:ACTIVE_IN_SERVICE")).toBeInTheDocument();
    expect(screen.queryByText("ACTIVE_IN_SERVICE")).not.toBeInTheDocument();
    expect(screen.getByTitle("card.field.assetStatus")).toBeInTheDocument();
    // A lone criticality letter goes through the shared badge (level name and bars).
    expect(screen.getByText("criticality:A")).toBeInTheDocument();
    expect(screen.queryByText(/^A$/)).not.toBeInTheDocument();
    expect(screen.queryByText("long internal notes")).not.toBeInTheDocument();
    expect(screen.getByText("card.history")).toBeInTheDocument();
    // Type from the order-type list, status translated by code, as on the order screens.
    expect(await screen.findByText("Dépannage d'urgence · ot:status.closed")).toBeInTheDocument();
    expect(screen.queryByText(/^1$/)).not.toBeInTheDocument();
  });
});

describe("order status and type on a card", () => {
  it("are never shown as stored codes or English labels", () => {
    const order: AiSource = {
      key: "S1",
      kind: "workOrder",
      id: 4,
      label: "OT-4",
      fields: [
        { key: "type", value: "plant_type", label: "Retouche" },
        { key: "status", value: "ready" },
      ],
      primary: true,
    };
    renderIn(<PlantCards cards={[order]} />);
    expect(screen.getByTitle("card.field.status")).toHaveTextContent("ot:status.ready");
    // A type the list does not hold keeps its stored label, not its code.
    expect(screen.getByTitle("card.field.type")).toHaveTextContent("Retouche");
  });
});

describe("AnswerItems", () => {
  it("groups typed lines and links each to its record by code", () => {
    const items: AiItem[] = [
      { kind: "summary", text: "Joint usé.", sources: [] },
      { kind: "step", text: "Consigner la chaudière.", sources: ["S2"] },
      { kind: "step", text: "Changer le joint.", sources: [] },
      { kind: "safety", text: "Gants thermiques.", sources: [] },
    ];
    renderIn(<AnswerItems items={items} cards={[EQUIPMENT]} partial="Contrô" />);
    expect(screen.getByText("Joint usé.")).toBeInTheDocument();
    expect(screen.getByText("answer.section.step")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "CHD-01" })).toHaveAttribute(
      "href",
      "/equipment?assetId=1",
    );
    expect(screen.getByText("answer.section.safety")).toBeInTheDocument();
    expect(screen.queryByText("answer.section.finding")).not.toBeInTheDocument();
    expect(screen.getByText("Contrô")).toBeInTheDocument();
  });
});
