/** "Create" says which required fields are still missing while it is disabled. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PmPlanFormDialog } from "@/components/pm/PmPlanFormDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { fields?: string }) =>
      values?.fields ? `${key}: ${values.fields}` : key,
    i18n: { language: "fr" },
  }),
}));
vi.mock("@/services/personnel-service", () => ({
  listActiveTeams: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/components/assets/AssetPicker", () => ({
  AssetPicker: ({ onChange }: { onChange: (a: { id: number }) => void }) => (
    <button type="button" onClick={() => onChange({ id: 9 })}>
      pick-asset
    </button>
  ),
}));
vi.mock("@/components/reference/ReferenceCombobox", () => ({ ReferenceCombobox: () => null }));

describe("PmPlanFormDialog required fields", () => {
  it("names what is missing and enables Create once nothing is", () => {
    render(
      <PmPlanFormDialog
        open
        mode="create"
        onClose={vi.fn()}
        onCreate={vi.fn(() => Promise.resolve())}
        onUpdate={vi.fn(() => Promise.resolve())}
      />,
    );
    const create = screen.getByRole("button", { name: "actions.create" });
    const hint = screen.getByText(/^errors\.missingRequired/);
    expect(hint).toHaveTextContent("fields.code, fields.title, fields.asset");
    fireEvent.change(screen.getByLabelText("fields.code"), { target: { value: "PM-1" } });
    fireEvent.change(screen.getByLabelText("fields.title"), { target: { value: "Graissage" } });
    expect(hint).toHaveTextContent("errors.missingRequired: fields.asset");
    expect(create).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "pick-asset" }));
    expect(create).toBeEnabled();
    expect(screen.queryByText(/^errors\.missingRequired/)).not.toBeInTheDocument();
  });
});
