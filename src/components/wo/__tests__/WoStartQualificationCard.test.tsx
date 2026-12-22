/**
 * The supervisor's way out before a start: who the start would refuse is shown on the work order,
 * with the override for a person and for a login without a personnel record.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enTraining from "@/i18n/locale-data/en/training.json";
import type * as GateService from "@/services/qualification-gate-service";
import type {
  PersonQualificationCheck,
  WoStartQualifications,
} from "@/services/qualification-gate-service";
import { P } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const value = key
        .split(".")
        .reduce<unknown>(
          (n, part) => (n as Record<string, unknown> | undefined)?.[part],
          enTraining,
        );
      return (typeof value === "string" ? value : key).replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
        String(opts?.[k] ?? ""),
      );
    },
    i18n: { language: "en" },
  }),
}));
const rights = vi.hoisted(() => ({
  plantWide: [] as string[],
  licensed: true,
  licenceLoading: false,
}));
vi.mock("@/components/wo/WoSiteScope", () => ({
  usePlantWideAccess: () => ({
    loading: false,
    failed: false,
    can: (permission: string) => rights.plantWide.includes(permission),
  }),
}));
// The override button of a notice reads the rights held anywhere.
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: (permission: string) => rights.plantWide.includes(permission) }),
}));
vi.mock("@/hooks/use-module-capabilities", () => ({
  useModuleLicensed: () => ({ licensed: rights.licensed, loading: rights.licenceLoading }),
}));
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({ withStepUp: <T,>(fn: () => Promise<T>) => fn(), StepUpDialogElement: null }),
}));
const gate = vi.hoisted(() => ({
  getWoStartQualifications: vi.fn(),
  recordQualificationOverride: vi.fn(),
  recordAccountQualificationOverride: vi.fn(),
}));
vi.mock("@/services/qualification-gate-service", async (orig) => ({
  ...(await orig<typeof GateService>()),
  ...gate,
}));

import { WoStartQualificationCard } from "../WoStartQualificationCard";

const REASON = "Renewal in progress, supervised on site.";
const expired: PersonQualificationCheck = {
  personnel_id: 7,
  full_name: "Samir Benali",
  employee_code: "H-1",
  roles: ["candidate"],
  qualified: false,
  gaps: [
    {
      requirement_key: "cert:3",
      kind: "certification",
      code: "HAB-B1V",
      label: "Electrical authorisation B1V",
      status: "expired",
      expires_at: "2026-12-01",
      held_level: null,
      required_level: null,
      source_kind: "work_order_type",
      source_code: "ELEC",
    },
  ],
  warnings: [],
  override_info: null,
};
const qualified: PersonQualificationCheck = {
  ...expired,
  personnel_id: 8,
  full_name: "Lina Haddad",
  qualified: true,
  gaps: [],
};

function picture(over: Partial<WoStartQualifications>): WoStartQualifications {
  return { work_order_id: 4, people: [], unidentified: [], ...over };
}

async function recordOverride() {
  fireEvent.click(await screen.findByRole("button", { name: enTraining.check.override }));
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: REASON } });
  fireEvent.click(screen.getByRole("button", { name: enTraining.check.overrideConfirm }));
}

describe("WoStartQualificationCard", () => {
  beforeEach(() => {
    rights.plantWide = [P.OT_VIEW, P.TRN_CERTIFY];
    rights.licensed = true;
    rights.licenceLoading = false;
    for (const fn of Object.values(gate)) fn.mockReset();
  });

  it("names only the crew members the start would refuse and records the override", async () => {
    gate.getWoStartQualifications
      .mockResolvedValueOnce(picture({ people: [expired, qualified] }))
      .mockResolvedValue(picture({ people: [qualified] }));
    gate.recordQualificationOverride.mockResolvedValue({ ...expired, qualified: true });
    render(<WoStartQualificationCard workOrderId={4} />);
    expect(await screen.findByText(enTraining.check.startTitle)).toBeInTheDocument();
    expect(screen.queryByText(/Lina Haddad/)).not.toBeInTheDocument();

    await recordOverride();
    await waitFor(() =>
      expect(gate.recordQualificationOverride).toHaveBeenCalledWith(
        7,
        { context_kind: "work_order", work_order_id: 4 },
        REASON,
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText(enTraining.check.startTitle)).not.toBeInTheDocument(),
    );
  });

  it("records the override of a login without a personnel record", async () => {
    gate.getWoStartQualifications
      .mockResolvedValueOnce(
        picture({ unidentified: [{ user_id: 12, name: "Temp login", role: "responsible" }] }),
      )
      .mockResolvedValue(picture({}));
    gate.recordAccountQualificationOverride.mockResolvedValue(1);
    render(<WoStartQualificationCard workOrderId={4} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Temp login");
    await recordOverride();
    await waitFor(() =>
      expect(gate.recordAccountQualificationOverride).toHaveBeenCalledWith(12, 4, REASON),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  // The engine would refuse each of them: asking gave a red line on every ordinary work order.
  it.each([
    ["without the certify right plant-wide", () => (rights.plantWide = [P.OT_VIEW])],
    ["without the work-order right plant-wide", () => (rights.plantWide = [P.TRN_CERTIFY])],
    ["with training outside the licence", () => (rights.licensed = false)],
    ["while the licence is being read", () => (rights.licenceLoading = true)],
  ])("asks and shows nothing %s", (_case, arrange) => {
    arrange();
    const { container } = render(<WoStartQualificationCard workOrderId={4} />);
    expect(container).toBeEmptyDOMElement();
    expect(gate.getWoStartQualifications).not.toHaveBeenCalled();
  });

  it("says when the qualifications could not be read", async () => {
    gate.getWoStartQualifications.mockRejectedValue(new Error("offline"));
    render(<WoStartQualificationCard workOrderId={4} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The crew's qualifications could not be read",
    );
  });
});
