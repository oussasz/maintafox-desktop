import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { P } from "@shared/rbac/permissions.generated";

import { TopBar } from "../TopBar";

const perms = vi.hoisted(() => ({ allowed: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: (p: string) => perms.allowed.has(p), isLoading: false }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "fr", resolvedLanguage: "fr", changeLanguage: vi.fn() },
  }),
}));
vi.mock("@/components/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("@/components/shell/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("@/components/sync/SyncCenterModal", () => ({ SyncCenterModal: () => null }));
vi.mock("@/components/layout/UserQuickSettings", () => ({ UserQuickSettings: () => null }));
vi.mock("@/hooks/use-device-trust-status", () => ({
  useDeviceTrustStatus: () => ({ trust_state: "trusted" }),
}));
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: null, logout: vi.fn() }) }));
const svc = vi.hoisted(() => ({ getUnreadMessageCount: vi.fn() }));
vi.mock("@/services/messaging-service", () => svc);

describe("TopBar Messages button", () => {
  beforeEach(() => {
    svc.getUnreadMessageCount.mockResolvedValue(3);
  });

  it("is hidden without msg.use and asks for no count", () => {
    perms.allowed = new Set();
    render(
      <MemoryRouter>
        <TopBar />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "messages.aria" })).not.toBeInTheDocument();
    expect(svc.getUnreadMessageCount).not.toHaveBeenCalled();
  });

  it("shows the unread count with msg.use", async () => {
    perms.allowed = new Set([P.MSG_USE]);
    render(
      <MemoryRouter>
        <TopBar />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "messages.aria" })).toBeInTheDocument();
    expect(await screen.findByText("3")).toBeInTheDocument();
  });
});
