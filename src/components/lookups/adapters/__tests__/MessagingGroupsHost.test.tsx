import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n, initI18n } from "@/i18n";
import { P } from "@shared/rbac/permissions.generated";

import { MessagingGroupsHost } from "../MessagingGroupsHost";

const perms = vi.hoisted(() => ({ allowed: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: (p: string) => perms.allowed.has(p), isLoading: false }),
}));
const svc = vi.hoisted(() => ({
  listMessagingGroups: vi.fn(),
  saveMessagingGroup: vi.fn(),
  setMessagingGroupActive: vi.fn(),
  searchRecipients: vi.fn(),
}));
vi.mock("@/services/messaging-service", () => svc);
vi.mock("@/services/org-node-service", () => ({ listOrgTree: vi.fn(async () => []) }));

const group = {
  id: 1,
  name: "Responsables maintenance",
  description: "Chefs d'atelier",
  is_active: true,
  people_count: 5,
  members: [{ kind: "user", ref_id: 8, label: "Rachid Meziane", code: null }],
  row_version: 3,
};

describe("MessagingGroupsHost", () => {
  beforeAll(async () => {
    initI18n();
    await i18n.loadNamespaces(["messaging"]);
    await i18n.changeLanguage("fr");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    perms.allowed = new Set([P.MSG_MANAGE]);
    svc.listMessagingGroups.mockResolvedValue([group]);
    svc.searchRecipients.mockResolvedValue([]);
  });

  it("is hidden without msg.manage and loads nothing", () => {
    perms.allowed = new Set();
    render(<MessagingGroupsHost />);
    expect(screen.getByText(/droit de gérer la messagerie/)).toBeInTheDocument();
    expect(svc.listMessagingGroups).not.toHaveBeenCalled();
  });

  it("lists the groups with their people count", async () => {
    render(<MessagingGroupsHost />);
    expect(await screen.findByText("Responsables maintenance")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("Actif")).toBeInTheDocument();
  });

  it("sends the row version when saving and shows the stale text on refusal", async () => {
    svc.saveMessagingGroup.mockRejectedValue(new Error("MSG_GROUP_STALE: changed"));
    render(<MessagingGroupsHost />);
    fireEvent.click(await screen.findByText("Responsables maintenance"));
    fireEvent.click(await screen.findByRole("button", { name: "Enregistrer" }));
    await waitFor(() =>
      expect(svc.saveMessagingGroup).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 1,
          expected_row_version: 3,
          members: [{ kind: "user", id: 8 }],
        }),
      ),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("modifié entre-temps");
  });

  it("deactivates a group with its row version", async () => {
    svc.setMessagingGroupActive.mockResolvedValue(undefined);
    render(<MessagingGroupsHost />);
    fireEvent.keyDown(
      await screen.findByRole("button", { name: "Actions du groupe Responsables maintenance" }),
      { key: "Enter" },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Désactiver" }));
    await waitFor(() => expect(svc.setMessagingGroupActive).toHaveBeenCalledWith(1, 3, false));
  });
});
