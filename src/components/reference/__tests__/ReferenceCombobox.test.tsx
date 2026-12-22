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
  listPublishedReferenceValuesByDomainCode: vi.fn(() => Promise.resolve([])),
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
