import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReferenceAliasPanel } from "@/components/lookups/ReferenceAliasPanel";
import type { ReferenceAlias, ReferenceValue } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: () => true, isLoading: false }),
}));

const svc = vi.hoisted(() => ({
  listReferenceAliases: vi.fn(),
  createReferenceAlias: vi.fn(),
  updateReferenceAlias: vi.fn(),
  deleteReferenceAlias: vi.fn(),
}));
vi.mock("@/services/reference-service", () => svc);

const value = { id: 5, code: "PUMP", label: "Pump" } as unknown as ReferenceValue;
const alias = {
  id: 1,
  reference_value_id: 5,
  alias_label: "Centrifuge",
  locale: "en",
  alias_type: "synonym",
  is_preferred: false,
} as unknown as ReferenceAlias;

describe("ReferenceAliasPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.listReferenceAliases.mockResolvedValue([alias]);
  });

  it("lists the aliases and keeps the same field while a new alias is typed", async () => {
    render(<ReferenceAliasPanel value={value} canMutate onClose={() => undefined} />);
    expect(await screen.findByText("Centrifuge")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "alias.add" }));
    const field = screen.getByPlaceholderText("alias.labelPlaceholder") as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Pompe" } });
    const after = screen.getByPlaceholderText("alias.labelPlaceholder") as HTMLInputElement;
    expect(after).toBe(field);
    expect(after.value).toBe("Pompe");
    expect(document.activeElement).toBe(field);
  });

  it("saves the new alias trimmed, and edits an existing one", async () => {
    svc.createReferenceAlias.mockResolvedValue(undefined);
    svc.updateReferenceAlias.mockResolvedValue(undefined);
    render(<ReferenceAliasPanel value={value} canMutate onClose={() => undefined} />);
    await screen.findByText("Centrifuge");
    fireEvent.click(screen.getByRole("button", { name: "alias.add" }));
    fireEvent.change(screen.getByPlaceholderText("alias.labelPlaceholder"), {
      target: { value: "  Pompe  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "editor.save" }));
    await waitFor(() =>
      expect(svc.createReferenceAlias).toHaveBeenCalledWith(
        expect.objectContaining({ reference_value_id: 5, alias_label: "Pompe" }),
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: "alias.edit" }));
    fireEvent.change(screen.getByDisplayValue("Centrifuge"), { target: { value: "Centrifugal" } });
    fireEvent.click(screen.getByRole("button", { name: "editor.save" }));
    await waitFor(() =>
      expect(svc.updateReferenceAlias).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ alias_label: "Centrifugal" }),
      ),
    );
  });

  it("shows no edit or delete action without the right to change aliases", async () => {
    render(<ReferenceAliasPanel value={value} canMutate={false} onClose={() => undefined} />);
    expect(await screen.findByText("Centrifuge")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "alias.edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "alias.add" })).toBeNull();
  });
});
