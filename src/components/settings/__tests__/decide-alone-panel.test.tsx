/**
 * "Je décide seul": one password and one reason switch on the five rules at every site, as ordinary
 * changes; the shared four-eyes rule (permits) is never written; a stop half way is shown as it is.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DecideAlonePanel } from "@/components/settings/DecideAlonePanel";
import {
  DECLARER_DECISION_SITE_RULE,
  DEPANNAGE_AUTO_VALIDATION_SITE_RULE,
  PLAN_APPROVAL_SITE_RULE,
  PURCHASE_APPROVAL_SITE_RULE,
  SELF_APPROVAL_SITE_RULE,
  SELF_VERIFICATION_SITE_RULE,
} from "@/components/settings/SiteRulesPanel";
import { P } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) =>
      o && "on" in o ? `${key} ${String(o["on"])}/${String(o["total"])}` : key,
  }),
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
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({
    withStepUp: <T,>(action: () => Promise<T>) => action(),
    StepUpDialogElement: null,
  }),
}));

const FIVE = [
  DECLARER_DECISION_SITE_RULE,
  SELF_VERIFICATION_SITE_RULE,
  DEPANNAGE_AUTO_VALIDATION_SITE_RULE,
  PLAN_APPROVAL_SITE_RULE,
  PURCHASE_APPROVAL_SITE_RULE,
];

/** The rows as stored: `key@site` → version of a rule that is on. */
let stored: Map<string, number>;
let siteIds: number[];

beforeEach(() => {
  vi.clearAllMocks();
  rights.administrator = true;
  stored = new Map();
  siteIds = [7];
  svc.listSiteSettings.mockImplementation(async (key: string) =>
    siteIds.map((id) => ({
      site_node_id: id,
      site_name: `Site ${id}`,
      value: stored.has(`${key}@${id}`) ? true : null,
      value_unreadable: false,
      default_value: false,
      row_version: stored.get(`${key}@${id}`) ?? null,
    })),
  );
  svc.setSiteSetting.mockImplementation(async (i: { key: string; site_node_id: number }) => {
    stored.set(`${i.key}@${i.site_node_id}`, 1);
  });
});

const show = () => {
  const props = { onToast: vi.fn(), onChanged: vi.fn(), reloadKey: 0 };
  render(<DecideAlonePanel {...props} />);
  return props;
};
const ask = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "siteRules.decideAlone.button" }));
  return within(await screen.findByRole("dialog"));
};
const written = () =>
  svc.setSiteSetting.mock.calls.map(([i]) => `${i.key}@${i.site_node_id}` as string);

describe("DecideAlonePanel", () => {
  it("switches the five rules on at every site, with one reason, and never the shared rule", async () => {
    siteIds = [7, 8];
    stored.set(`${SELF_VERIFICATION_SITE_RULE}@7`, 3);
    const props = show();
    expect(await screen.findByText("siteRules.decideAlone.count 0/5")).toBeInTheDocument();
    const dialog = await ask();
    // The person sees the five rules, and what stays strict, before the password.
    for (const rule of [
      "declarerDecision",
      "selfVerification",
      "depannageValidation",
      "planApproval",
      "purchaseApproval",
    ]) {
      expect(dialog.getByText(`siteRules.decideAlone.rules.${rule}`)).toBeInTheDocument();
    }
    expect(dialog.getByText("siteRules.decideAlone.unchanged")).toBeInTheDocument();
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: "  Seul responsable  " } });
    fireEvent.click(dialog.getByRole("button", { name: "siteRules.decideAlone.confirm" }));

    await waitFor(() => expect(props.onChanged).toHaveBeenCalledTimes(1));
    // Nine rows: the rule already on at site 7 is not written again.
    expect(written().sort()).toEqual(
      FIVE.flatMap((k) => [`${k}@7`, `${k}@8`])
        .filter((row) => row !== `${SELF_VERIFICATION_SITE_RULE}@7`)
        .sort(),
    );
    expect(written().some((row) => row.startsWith(SELF_APPROVAL_SITE_RULE))).toBe(false);
    for (const [input] of svc.setSiteSetting.mock.calls) {
      expect(input).toMatchObject({ value: true, reason: "Seul responsable" });
    }
  });

  it("needs a reason", async () => {
    show();
    const dialog = await ask();
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: "court" } });
    expect(dialog.getByRole("button", { name: "siteRules.decideAlone.confirm" })).toBeDisabled();
  });

  it("stopped half way, shows what is on and writes only the rest on a second try", async () => {
    const write = svc.setSiteSetting.getMockImplementation();
    svc.setSiteSetting.mockImplementation(async (i: { key: string }) => {
      if (i.key === DEPANNAGE_AUTO_VALIDATION_SITE_RULE) throw { code: "DATABASE_ERROR" };
      return write?.(i);
    });
    const props = show();
    const dialog = await ask();
    const confirm = dialog.getByRole("button", { name: "siteRules.decideAlone.confirm" });
    fireEvent.click(confirm);
    expect(await dialog.findByText("siteRules.decideAlone.stopped 2/5")).toBeInTheDocument();
    expect(props.onToast).not.toHaveBeenCalled();
    expect(props.onChanged).toHaveBeenCalledTimes(1);

    svc.setSiteSetting.mockClear();
    svc.setSiteSetting.mockImplementation(async (i) => write?.(i));
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(props.onToast).toHaveBeenCalledTimes(1));
    expect(written()).toEqual([
      `${DEPANNAGE_AUTO_VALIDATION_SITE_RULE}@7`,
      `${PLAN_APPROVAL_SITE_RULE}@7`,
      `${PURCHASE_APPROVAL_SITE_RULE}@7`,
    ]);
  });

  it("stopped between two sites, counts no rule that is on at one of them only", async () => {
    siteIds = [7, 8];
    const write = svc.setSiteSetting.getMockImplementation();
    svc.setSiteSetting.mockImplementation(async (i: { site_node_id: number }) => {
      if (i.site_node_id === 8) throw { code: "DATABASE_ERROR" };
      return write?.(i);
    });
    const props = show();
    const dialog = await ask();
    fireEvent.click(dialog.getByRole("button", { name: "siteRules.decideAlone.confirm" }));
    expect(await dialog.findByText("siteRules.decideAlone.stopped 0/5")).toBeInTheDocument();
    expect(stored.has(`${DECLARER_DECISION_SITE_RULE}@7`)).toBe(true);
    // The panels below read again and show that site.
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it("counts a rule only when it is on at every site, and stays until all five are", async () => {
    siteIds = [7, 8];
    for (const key of FIVE) stored.set(`${key}@7`, 1);
    for (const key of FIVE.slice(0, 3)) stored.set(`${key}@8`, 1);
    show();
    expect(await screen.findByText("siteRules.decideAlone.count 3/5")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "siteRules.decideAlone.button" })).toBeEnabled();
  });

  it("offers no button once the five rules are on", async () => {
    for (const key of FIVE) stored.set(`${key}@7`, 1);
    show();
    expect(await screen.findByText("siteRules.decideAlone.allOn")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is greyed, with the reason, for a user who may only switch rules off", async () => {
    rights.administrator = false;
    show();
    expect(await screen.findByText("siteRules.decideAlone.adminOnly")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "siteRules.decideAlone.button" })).toBeDisabled();
  });
});
