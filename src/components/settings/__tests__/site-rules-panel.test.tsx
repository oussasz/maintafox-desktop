/**
 * Rules per site: a site's four-eyes opt-out changes only with a reason, under step-up; a site
 * without a rule shows the default; failures to load are shown with a retry.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DECLARER_DECISION_SITE_RULE,
  PLAN_APPROVAL_SITE_RULE,
  PURCHASE_APPROVAL_SITE_RULE,
  SELF_APPROVAL_SITE_RULE,
  SELF_VERIFICATION_SITE_RULE,
  SiteRulesPanel,
} from "@/components/settings/SiteRulesPanel";
import { useAppStore } from "@/store/app-store";
import { P } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const svc = vi.hoisted(() => ({
  listSiteSettings: vi.fn(),
  listSiteSettingEvents: vi.fn(),
  setSiteSetting: vi.fn(),
}));
vi.mock("@/services/settings-service", () => svc);

const rights = vi.hoisted(() => ({ administrator: true }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (right: string) => right !== P.ADM_ROLES || rights.administrator,
  }),
}));

const stepUp = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({
    withStepUp: <T,>(action: () => Promise<T>) => {
      stepUp.calls += 1;
      return action();
    },
    StepUpDialogElement: null,
  }),
}));

// Radix Select is replaced by a native one so the test picks a site directly.
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    children: React.ReactNode;
  }) => (
    <select
      aria-label="siteRules.site"
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const SITES = [
  {
    site_node_id: 7,
    site_code: "ORAN",
    site_name: "Usine d'Oran",
    value: null,
    value_unreadable: false,
    default_value: false,
    updated_by_name: null,
    updated_at: null,
    row_version: null,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  stepUp.calls = 0;
  rights.administrator = true;
  svc.listSiteSettings.mockResolvedValue(SITES);
  svc.listSiteSettingEvents.mockResolvedValue([]);
  svc.setSiteSetting.mockResolvedValue(undefined);
});

describe("SiteRulesPanel", () => {
  it("lifts four-eyes for one site only with a reason, under step-up", async () => {
    const onToast = vi.fn();
    render(<SiteRulesPanel onToast={onToast} />);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    expect(await screen.findByText("siteRules.notSet")).toBeInTheDocument();
    expect(svc.listSiteSettingEvents).toHaveBeenCalledWith(7, SELF_APPROVAL_SITE_RULE);

    const toggle = screen.getByRole("switch");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    const ask = await screen.findByRole("dialog", { name: "siteRules.confirmTitle" });
    expect(within(ask).getByText("siteRules.confirmOnBody")).toBeInTheDocument();
    const confirm = within(ask).getByRole("button", { name: "siteRules.confirm" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(ask).getByRole("textbox"), { target: { value: "too short" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(ask).getByRole("textbox"), {
      target: { value: "  One reliability engineer on this site  " },
    });
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(svc.setSiteSetting).toHaveBeenCalledWith({
        site_node_id: 7,
        key: SELF_APPROVAL_SITE_RULE,
        value: true,
        reason: "One reliability engineer on this site",
        expected_row_version: null,
      }),
    );
    expect(stepUp.calls).toBe(1);
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith({ title: "siteRules.saved", variant: "success" }),
    );
  });

  it("keeps the dialog open when the change is refused", async () => {
    svc.setSiteSetting.mockRejectedValueOnce({ code: "VALIDATION_FAILED", message: "stale" });
    render(<SiteRulesPanel onToast={() => undefined} />);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    fireEvent.click(await screen.findByRole("switch"));
    const ask = await screen.findByRole("dialog", { name: "siteRules.confirmTitle" });
    fireEvent.change(within(ask).getByRole("textbox"), {
      target: { value: "One reliability engineer on this site" },
    });
    fireEvent.click(within(ask).getByRole("button", { name: "siteRules.confirm" }));
    await waitFor(() => expect(svc.setSiteSetting).toHaveBeenCalled());
    expect(screen.getByRole("dialog", { name: "siteRules.confirmTitle" })).toBeInTheDocument();
  });

  it("after a refusal, reads the site again so a retry carries the current version", async () => {
    const changedElsewhere = {
      ...SITES[0],
      value: false,
      updated_by_name: "Nadia",
      updated_at: "2026-10-18T09:00:00Z",
      row_version: 4,
    };
    svc.listSiteSettings.mockResolvedValueOnce(SITES).mockResolvedValue([changedElsewhere]);
    svc.setSiteSetting.mockRejectedValueOnce({
      code: "VALIDATION_FAILED",
      message: "SITE_SETTING_STALE",
    });
    render(<SiteRulesPanel onToast={() => undefined} />);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    fireEvent.click(await screen.findByRole("switch"));
    const ask = await screen.findByRole("dialog", { name: "siteRules.confirmTitle" });
    fireEvent.change(within(ask).getByRole("textbox"), {
      target: { value: "One reliability engineer on this site" },
    });
    fireEvent.click(within(ask).getByRole("button", { name: "siteRules.confirm" }));

    await waitFor(() => expect(svc.listSiteSettings).toHaveBeenCalledTimes(2));
    expect(svc.listSiteSettingEvents).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog", { name: "siteRules.confirmTitle" })).toBeInTheDocument();

    const retry = within(screen.getByRole("dialog", { name: "siteRules.confirmTitle" }));
    await waitFor(() =>
      expect(retry.getByRole("button", { name: "siteRules.confirm" })).toBeEnabled(),
    );
    fireEvent.click(retry.getByRole("button", { name: "siteRules.confirm" }));
    await waitFor(() => expect(svc.setSiteSetting).toHaveBeenCalledTimes(2));
    expect(svc.setSiteSetting).toHaveBeenLastCalledWith(
      expect.objectContaining({ site_node_id: 7, value: true, expected_row_version: 4 }),
    );
  });

  it("reads the rule and its history again after a synchronisation", async () => {
    svc.listSiteSettings.mockResolvedValue([SITES[0]]);
    render(<SiteRulesPanel onToast={() => undefined} />);
    await waitFor(() => expect(svc.listSiteSettingEvents).toHaveBeenCalledTimes(1));
    act(() => useAppStore.getState().setSyncStatus({ lastSyncAt: "2026-12-24T10:00:00Z" }));
    await waitFor(() => expect(svc.listSiteSettings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(svc.listSiteSettingEvents).toHaveBeenCalledTimes(2));
  });

  it("does not read again while a change waits for its confirmation", async () => {
    svc.listSiteSettings.mockResolvedValue([SITES[0]]);
    render(<SiteRulesPanel onToast={() => undefined} />);
    fireEvent.click(await screen.findByRole("switch"));
    act(() => useAppStore.getState().setSyncStatus({ lastSyncAt: "2026-12-24T11:00:00Z" }));
    expect(svc.listSiteSettings).toHaveBeenCalledTimes(1);
  });

  it("says when the stored rule cannot be read (the default applies)", async () => {
    svc.listSiteSettings.mockResolvedValueOnce([{ ...SITES[0], value_unreadable: true }]);
    render(<SiteRulesPanel onToast={() => undefined} />);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    expect(await screen.findByText("siteRules.unreadable")).toBeInTheDocument();
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  });

  it("lets only an administrator switch a rule on; the settings right switches it off", async () => {
    rights.administrator = false;
    svc.listSiteSettings.mockResolvedValue([
      SITES[0],
      { ...SITES[0], site_node_id: 8, site_name: "Usine de Blida", value: true, row_version: 2 },
    ]);
    render(<SiteRulesPanel onToast={() => undefined} />);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    expect(await screen.findByText("siteRules.adminOnly")).toBeInTheDocument();
    expect(screen.getByRole("switch")).toBeDisabled();

    fireEvent.change(screen.getByLabelText("siteRules.site"), { target: { value: "8" } });
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    expect(screen.queryByText("siteRules.adminOnly")).toBeNull();
    fireEvent.click(screen.getByRole("switch"));
    expect(
      await screen.findByRole("dialog", { name: "siteRules.confirmTitle" }),
    ).toBeInTheDocument();
  });

  it("says when the server refused the last change", async () => {
    svc.listSiteSettings.mockResolvedValue([
      { ...SITES[0], value: false, refused_value: true, row_version: 1 },
      { ...SITES[0], site_node_id: 8, value: false, refused_value: false, row_version: 2 },
    ]);
    svc.listSiteSettingEvents.mockResolvedValue([
      {
        id: 1,
        old_value: null,
        new_value: true,
        reason: "Un seul responsable",
        changed_by_name: "Nadia",
        required_step_up: true,
        changed_at: "2026-12-24T09:00:00Z",
        refused: true,
      },
    ]);
    render(<SiteRulesPanel onToast={() => undefined} />);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    expect(await screen.findByText("siteRules.refusedOn")).toBeInTheDocument();
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(await screen.findByText(/siteRules\.refusedChange/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("siteRules.site"), { target: { value: "8" } });
    expect(await screen.findByText("siteRules.refusedOff")).toBeInTheDocument();
  });

  it("shows a failed load with a retry", async () => {
    svc.listSiteSettings.mockRejectedValueOnce({ code: "DATABASE_ERROR", message: "busy" });
    render(<SiteRulesPanel onToast={() => undefined} />);
    expect(await screen.findByText("siteRules.loadError")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });
});

describe("the working rules of a plant", () => {
  const second = { ...SITES[0], site_node_id: 8, site_name: "Usine de Blida", row_version: 4 };
  const already = { ...SITES[0], site_node_id: 9, site_name: "Usine d'Alger", value: true };
  const flip = async () => {
    fireEvent.click(await screen.findByRole("switch"));
    const dialog = await screen.findByRole("dialog", { name: "siteRules.confirmTitle" });
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Un seul responsable" },
    });
    return dialog;
  };

  it("chooses the only site by itself and says how often one person decided alone", async () => {
    svc.listSiteSettings.mockResolvedValue([{ ...SITES[0], self_decisions_this_month: 3 }]);
    render(
      <SiteRulesPanel
        onToast={vi.fn()}
        rule={SELF_VERIFICATION_SITE_RULE}
        textKey="selfVerification"
      />,
    );
    expect(await screen.findByText("siteRules.selfVerification.label")).toBeInTheDocument();
    expect(screen.getByText("siteRules.thisMonth")).toBeInTheDocument();
    expect(svc.listSiteSettings).toHaveBeenCalledWith(SELF_VERIFICATION_SITE_RULE);
    const dialog = await flip();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
  });

  it("says the purchase rule has no effect until every site has it on", async () => {
    svc.listSiteSettings.mockResolvedValue([{ ...SITES[0], value: true }, second]);
    const panel = (
      <SiteRulesPanel
        onToast={vi.fn()}
        rule={PURCHASE_APPROVAL_SITE_RULE}
        textKey="purchaseApproval"
      />
    );
    const { unmount } = render(panel);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    expect(await screen.findByText("siteRules.purchaseApproval.waitsForSites")).toBeInTheDocument();
    unmount();

    svc.listSiteSettings.mockResolvedValue([{ ...SITES[0], value: true }, already]);
    render(panel);
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    expect(await screen.findByText("siteRules.purchaseApproval.active")).toBeInTheDocument();
  });

  it("says that plans follow the shared rule while their own is not set", async () => {
    svc.listSiteSettings.mockResolvedValue([{ ...SITES[0], default_value: true }]);
    render(
      <SiteRulesPanel onToast={vi.fn()} rule={PLAN_APPROVAL_SITE_RULE} textKey="planApproval" />,
    );
    expect(await screen.findByText("siteRules.planApproval.notSet")).toBeInTheDocument();
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  });

  it("does not say that plans follow the shared rule when they are strict without it", async () => {
    render(
      <SiteRulesPanel onToast={vi.fn()} rule={PLAN_APPROVAL_SITE_RULE} textKey="planApproval" />,
    );
    expect(await screen.findByText("siteRules.notSet")).toBeInTheDocument();
    expect(screen.queryByText("siteRules.planApproval.notSet")).toBeNull();
  });

  it("tells the page when a change of every site stops after the first", async () => {
    svc.listSiteSettings.mockResolvedValue([SITES[0], second]);
    svc.setSiteSetting
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ code: "DATABASE_ERROR" });
    const onChanged = vi.fn();
    render(
      <SiteRulesPanel
        onToast={vi.fn()}
        rule={DECLARER_DECISION_SITE_RULE}
        textKey="declarerDecision"
        onChanged={onChanged}
      />,
    );
    fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    const dialog = await flip();
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(within(dialog).getByText("siteRules.confirm"));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(svc.setSiteSetting).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("changes this site only, or every site that differs when asked", async () => {
    svc.listSiteSettings.mockResolvedValue([SITES[0], second, already]);
    render(
      <SiteRulesPanel
        onToast={vi.fn()}
        rule={DECLARER_DECISION_SITE_RULE}
        textKey="declarerDecision"
      />,
    );
    const pick = async () =>
      fireEvent.change(await screen.findByLabelText("siteRules.site"), { target: { value: "7" } });
    await pick();
    let dialog = await flip();
    fireEvent.click(within(dialog).getByText("siteRules.confirm"));
    await waitFor(() => expect(svc.setSiteSetting).toHaveBeenCalledTimes(1));
    expect(svc.setSiteSetting.mock.calls[0]?.[0]).toMatchObject({
      site_node_id: 7,
      key: DECLARER_DECISION_SITE_RULE,
      value: true,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    svc.setSiteSetting.mockClear();
    dialog = await flip();
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(within(dialog).getByText("siteRules.confirm"));
    await waitFor(() => expect(svc.setSiteSetting).toHaveBeenCalledTimes(2));
    expect(
      svc.setSiteSetting.mock.calls.map(([i]) => [i.site_node_id, i.expected_row_version]),
    ).toEqual([
      [7, null],
      [8, 4],
    ]);
  });
});
