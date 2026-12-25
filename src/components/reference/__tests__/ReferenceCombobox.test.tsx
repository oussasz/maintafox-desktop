/** A closed list invites to choose; "nothing available" is said only by an opened, empty list. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ReferenceCombobox } from "@/components/reference/ReferenceCombobox";
import { emptyStateLabel, getReferenceTypeConfig } from "@/components/reference/reference-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));
vi.mock("@/hooks/use-permissions", () => ({ usePermissions: () => ({ can: () => false }) }));
vi.mock("@/services/reference-service", () => ({
  getReferenceGovernanceCapabilitiesByCode: vi.fn(() => Promise.resolve(null)),
  listPublishedReferenceValuesByDomainCode: vi.fn((domain: string) =>
    Promise.resolve(
      domain === "WORK.FAILURE_MODES"
        ? [
            { id: 1, code: "CONVOYEUR_CHAINE", label: "Convoyeur — Chaîne" },
            { id: 2, code: "POMPE_CAVITATION", label: "Pompe — Cavitation" },
          ]
        : [],
    ),
  ),
}));

describe("ReferenceCombobox closed state", () => {
  it("reads as an invitation, and says the list is empty only once opened", async () => {
    const empty = emptyStateLabel(getReferenceTypeConfig("equipment.criticality"), "fr");
    render(
      <ReferenceCombobox referenceType="equipment.criticality" value={null} onChange={vi.fn()} />,
    );
    const field = screen.getByRole("combobox");
    expect(field).toHaveTextContent("ds.state.choose");
    expect(screen.queryByText(empty)).not.toBeInTheDocument();
    fireEvent.click(field);
    expect(await screen.findByText(empty)).toBeInTheDocument();
  });
});

describe("ReferenceCombobox narrowed", () => {
  it("offers the fitting values first and the others on demand", async () => {
    render(
      <ReferenceCombobox
        referenceType="work.failure_mode"
        value={null}
        onChange={vi.fn()}
        narrow={{ keep: (code) => code.startsWith("CONVOYEUR_"), showAllLabel: "all of them" }}
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    expect(await screen.findByText("Convoyeur — Chaîne")).toBeInTheDocument();
    expect(screen.queryByText("Pompe — Cavitation")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "all of them" }));
    expect(screen.getByText("Pompe — Cavitation")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "all of them" })).not.toBeInTheDocument();
  });
});
