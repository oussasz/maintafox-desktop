/** A licence without the permits module shows no permit or padlock notices. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NotificationPreferencesPanel } from "@/components/notifications/NotificationPreferencesPanel";

const licence = vi.hoisted(() => ({ permits: false }));
const row = (category_code: string, module_code: string) => ({
  category_code,
  module_code,
  label: category_code,
  is_user_configurable: false,
  in_app_enabled: true,
  os_enabled: true,
  email_enabled: false,
  sms_enabled: false,
  digest_mode: "instant",
  muted_until: null,
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));
vi.mock("@/hooks/use-permit-wording", () => ({
  usePermitWording: () => ({ permits: licence.permits, context: undefined }),
}));
vi.mock("@/services/notification-service", () => ({
  getNotificationChannelStatus: vi.fn(() =>
    Promise.resolve({ email: { available: true, reason: null } }),
  ),
  getNotificationPreferences: vi.fn(() =>
    Promise.resolve([
      row("ptw_expiring", "ptw"),
      row("loto_forced_removal", "system"),
      row("di_safety_alert", "system"),
    ]),
  ),
  updateNotificationPreference: vi.fn(),
}));

describe("notification preferences and the permits module", () => {
  it("leaves permit and padlock notices out without the module", async () => {
    licence.permits = false;
    render(<NotificationPreferencesPanel />);
    expect(await screen.findByText("category.di_safety_alert")).toBeInTheDocument();
    expect(screen.queryByText("category.ptw_expiring")).not.toBeInTheDocument();
    expect(screen.queryByText("category.loto_forced_removal")).not.toBeInTheDocument();
    expect(screen.queryByText("module.ptw")).not.toBeInTheDocument();
  });

  it("lists them all with the module", async () => {
    licence.permits = true;
    render(<NotificationPreferencesPanel />);
    expect(await screen.findByText("category.ptw_expiring")).toBeInTheDocument();
    expect(screen.getByText("category.loto_forced_removal")).toBeInTheDocument();
  });
});
