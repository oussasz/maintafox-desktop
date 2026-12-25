import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WoDepannageForm } from "@/components/wo/WoDepannageDialog";
import { P } from "@shared/rbac/permissions.generated";

const i18nMock = vi.hoisted(() => ({
  t: (key: string, opts?: Record<string, unknown>) => {
    if (opts && "fields" in opts) return `${key}:${String(opts["fields"])}`;
    if (opts && "types" in opts) return `${key}:${String(opts["types"])}`;
    if (opts && "count" in opts && "code" in opts)
      return `${key}:${String(opts["code"])}:${String(opts["count"])}`;
    if (opts && "rules" in opts) return `${key}:${String(opts["rules"])}`;
    return opts && "code" in opts ? `${key}:${String(opts["code"])}` : key;
  },
  i18n: { language: "fr" },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nMock }));
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 1 } }) }));
const perms = vi.hoisted(() => ({ emergency: false }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => (p === P.OT_EMERGENCY_ASSIGN ? perms.emergency : true),
  }),
}));
const svc = vi.hoisted(() => ({ listWos: vi.fn(), startDepannageWo: vi.fn(), getWo: vi.fn() }));
vi.mock("@/services/wo-service", () => svc);
const permits = vi.hoisted(() => ({ previewPermitRequirement: vi.fn() }));
vi.mock("@/services/permit-service", () => permits);
const licence = vi.hoisted(() => ({ permits: true }));
vi.mock("@/hooks/use-licence-modules", () => ({
  useLicenceModules: () => ({ loading: false, includes: () => licence.permits }),
}));
vi.mock("@/components/wo/use-wo-people", () => ({
  useWoPeopleOptions: () => ({ options: [], loading: false, failed: false }),
}));
vi.mock("@/stores/work-order-types-catalog-store", () => ({
  useWorkOrderTypesCatalog: (sel: (s: unknown) => unknown) =>
    sel({ types: [], load: () => Promise.resolve() }),
}));
vi.mock("@/components/common/urgency/UrgencySelect", () => ({ UrgencySelect: () => null }));
vi.mock("@/components/wo/WoPermitRequirementField", () => ({
  WoPermitRequirementField: ({ checked, disabled }: { checked: boolean; disabled?: boolean }) => (
    <input type="checkbox" aria-label="permit-box" checked={checked} disabled={disabled} readOnly />
  ),
}));
vi.mock("@/components/assets/AssetPicker", () => ({
  AssetPicker: ({ onChange }: { onChange: (a: { id: number; asset_code: string }) => void }) => (
    <button type="button" onClick={() => onChange({ id: 9, asset_code: "P-01" })}>
      pick-asset
    </button>
  ),
}));

const wo = (id: number, code: string) => ({ id, code, title: `t${id}`, status_code: "ready" });

beforeEach(() => {
  vi.clearAllMocks();
  svc.listWos.mockResolvedValue({ items: [], total: 0 });
  svc.getWo.mockResolvedValue({ wo: { required_permits: [] } });
  permits.previewPermitRequirement.mockResolvedValue([]);
  licence.permits = true;
});

function fillRequired() {
  fireEvent.click(screen.getByText("pick-asset"));
  fireEvent.click(screen.getByText("depannage.machineStopped.yes"));
  fireEvent.change(screen.getByPlaceholderText("depannage.titlePlaceholder"), {
    target: { value: "  Fuite huile  " },
  });
}

describe("WoDepannageForm", () => {
  it("keeps the launch greyed until machine stopped is answered (no default)", () => {
    render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
    fireEvent.click(screen.getByText("pick-asset"));
    fireEvent.change(screen.getByPlaceholderText("depannage.titlePlaceholder"), {
      target: { value: "Fuite" },
    });
    expect(screen.getByTestId("depannage-submit")).toBeDisabled();
    fireEvent.click(screen.getByText("depannage.machineStopped.no"));
    expect(screen.getByTestId("depannage-submit")).toBeEnabled();
  });

  it("asks for the time, not the whole breakdown field, when only the time cannot be read", () => {
    render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
    fillRequired();
    const time = document.querySelector<HTMLInputElement>('input[id$="-time"]') as HTMLInputElement;
    fireEvent.change(time, { target: { value: "25:99" } });
    expect(screen.getByText("form.missingFields:depannage.breakdownAt.time")).toBeInTheDocument();
    expect(screen.getByTestId("depannage-submit")).toBeDisabled();
  });

  it("sends the facts with the breakdown time defaulted to now, and shows the started outcome", async () => {
    svc.startDepannageWo.mockResolvedValue({
      wo: wo(5, "OT-0005"),
      breakdown_old_warning: false,
      outcome: "started",
      required_permit_types: [],
      permit_draft_ids: [],
    });
    const onCreated = vi.fn();
    const before = Date.now();
    render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} onCreated={onCreated} />);
    fillRequired();
    fireEvent.click(screen.getByTestId("depannage-submit"));
    await waitFor(() => expect(svc.startDepannageWo).toHaveBeenCalledTimes(1));
    const input = svc.startDepannageWo.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).toMatchObject({
      equipment_id: 9,
      title: "Fuite huile",
      machine_stopped: true,
      type_code: null,
      assignee_id: null,
      requires_permit: false,
    });
    // Minute precision: no earlier than the minute the form opened, never after now.
    const at = new Date(String(input["breakdown_at"])).getTime();
    expect(at).toBeGreaterThan(before - 120_000);
    expect(at).toBeLessThanOrEqual(Date.now());
    expect(await screen.findByText("depannage.result.started:OT-0005")).toBeInTheDocument();
    expect(onCreated).toHaveBeenCalled();
  });

  describe("permit told before launching (B2)", () => {
    const rule = {
      rule_code: "CRITICITE_A",
      rule_label: "Équipement critique",
      permit_type_code: "loto",
      permit_type_name: "LOTO",
    };

    it("names the plant rule that matches the chosen machine, and ticks the box", async () => {
      permits.previewPermitRequirement.mockResolvedValue([rule]);
      render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
      expect(permits.previewPermitRequirement).not.toHaveBeenCalled();
      expect(screen.getByLabelText("permit-box")).not.toBeChecked();
      fireEvent.click(screen.getByText("pick-asset"));
      expect(await screen.findByTestId("permit-preview")).toHaveTextContent(
        "permitPreview.order:Équipement critique",
      );
      expect(permits.previewPermitRequirement).toHaveBeenCalledWith({
        equipment_id: 9,
        work_type_code: null,
        breakdown: true,
      });
      expect(screen.getByLabelText("permit-box")).toBeChecked();
      expect(screen.getByLabelText("permit-box")).toBeDisabled();
    });

    it("says nothing when no rule matches", async () => {
      render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
      fireEvent.click(screen.getByText("pick-asset"));
      await waitFor(() => expect(permits.previewPermitRequirement).toHaveBeenCalled());
      await act(async () => {
        await permits.previewPermitRequirement.mock.results[0]?.value;
      });
      expect(screen.queryByTestId("permit-preview")).toBeNull();
      expect(screen.queryByTestId("permit-preview-failed")).toBeNull();
      expect(screen.getByLabelText("permit-box")).toBeEnabled();
    });

    it("only tells: the order is sent with what the person ticked", async () => {
      permits.previewPermitRequirement.mockResolvedValue([rule]);
      svc.startDepannageWo.mockReturnValue(new Promise(() => {}));
      render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
      fillRequired();
      await screen.findByTestId("permit-preview");
      fireEvent.click(screen.getByTestId("depannage-submit"));
      await waitFor(() => expect(svc.startDepannageWo).toHaveBeenCalledTimes(1));
      expect(svc.startDepannageWo.mock.calls[0]?.[0]).toMatchObject({ requires_permit: false });
    });

    it("speaks of a paper permit where the permits module is not in the licence", async () => {
      licence.permits = false;
      permits.previewPermitRequirement.mockResolvedValue([rule]);
      render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
      fireEvent.click(screen.getByText("pick-asset"));
      expect(await screen.findByText(/^permitPreview\.orderPaper/)).toBeInTheDocument();
    });

    it("says it does not know when the rules cannot be read, never that no permit is needed", async () => {
      permits.previewPermitRequirement.mockRejectedValue(new Error("down"));
      render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
      fireEvent.click(screen.getByText("pick-asset"));
      expect(await screen.findByTestId("permit-preview-failed")).toHaveTextContent(
        "permitPreview.unread",
      );
    });
  });

  it("explains a dépannage left waiting for its permit", async () => {
    svc.startDepannageWo.mockResolvedValue({
      wo: wo(6, "OT-0006"),
      breakdown_old_warning: true,
      outcome: "waiting_for_permit",
      required_permit_types: ["HOT_WORK"],
      permit_draft_ids: [11],
    });
    render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
    fillRequired();
    fireEvent.click(screen.getByTestId("depannage-submit"));
    expect(await screen.findByText("depannage.result.waiting:OT-0006:1")).toBeInTheDocument();
    expect(screen.getByText("depannage.result.permitTypes:HOT_WORK")).toBeInTheDocument();
    expect(screen.getByText("depannage.result.draftsWritten")).toBeInTheDocument();
    expect(screen.getByText("depannage.result.issuersNotified")).toBeInTheDocument();
    expect(screen.getByText("depannage.result.oldBreakdown")).toBeInTheDocument();
  });

  const waiting = {
    wo: wo(6, "OT-0006"),
    breakdown_old_warning: false,
    outcome: "waiting_for_permit",
    required_permit_types: ["hot_work", "loto"],
    permit_draft_ids: [],
  };
  const launch = () => {
    render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
    fillRequired();
    fireEvent.click(screen.getByTestId("depannage-submit"));
  };

  describe("with the permit handled on paper", () => {
    const asked = {
      code: "VALIDATION_FAILED",
      message: "x",
      details: [{ code: "PAPER_PERMIT_TO_CONFIRM", params: {}, message: "x" }],
    };
    const confirmedSent = () =>
      svc.startDepannageWo.mock.calls.map(
        ([input]) => (input as { paper_permit_confirmed?: boolean }).paper_permit_confirmed,
      );

    it("creates the order without starting it on 'not yet', and tells no issuer", async () => {
      svc.startDepannageWo.mockRejectedValueOnce(asked).mockResolvedValueOnce(waiting);
      launch();
      expect(await screen.findByText("paperPermit.notYetDepannage")).toBeInTheDocument();
      fireEvent.click(screen.getByText("paperPermit.notYet"));
      expect(
        await screen.findByText("depannage.result.waitingOnPaper:OT-0006"),
      ).toBeInTheDocument();
      expect(screen.queryByText("depannage.result.issuersNotified")).toBeNull();
      expect(confirmedSent()).toEqual([undefined, false]);
    });

    it("starts it once the permit is said in place", async () => {
      svc.startDepannageWo
        .mockRejectedValueOnce(asked)
        .mockResolvedValueOnce({ ...waiting, outcome: "started", required_permit_types: [] });
      launch();
      fireEvent.click(await screen.findByText("paperPermit.inPlace"));
      expect(await screen.findByText("depannage.result.started:OT-0006")).toBeInTheDocument();
      expect(confirmedSent()).toEqual([undefined, true]);
    });

    it("creates nothing when the question is closed", async () => {
      svc.startDepannageWo.mockRejectedValueOnce(asked);
      launch();
      fireEvent.keyDown(await screen.findByTestId("paper-permit-question"), { key: "Escape" });
      await waitFor(() => expect(screen.getByTestId("depannage-submit")).toBeEnabled());
      expect(svc.startDepannageWo).toHaveBeenCalledTimes(1);
    });
  });

  it("names the permit types waited for, with the plant's own name when it changed it", async () => {
    svc.startDepannageWo.mockResolvedValue(waiting);
    svc.getWo.mockResolvedValue({
      wo: {
        required_permits: [
          { permit_type_code: "loto", permit_type_name: "LOTO" },
          { permit_type_code: "hot_work", permit_type_name: "Permis de feu atelier" },
        ],
      },
    });
    launch();
    expect(
      await screen.findByText(
        "depannage.result.permitTypes:Permis de feu atelier, types.shipped.loto",
      ),
    ).toBeInTheDocument();
    expect(svc.getWo).toHaveBeenCalledWith(6, { notifyOnError: false });
  });

  it("keeps the shipped names when the work order cannot be read", async () => {
    svc.startDepannageWo.mockResolvedValue(waiting);
    svc.getWo.mockRejectedValue(new Error("denied"));
    launch();
    expect(
      await screen.findByText(
        "depannage.result.permitTypes:types.shipped.hot_work, types.shipped.loto",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    [[], 1],
    [["hot_work"], 1],
    [["hot_work", "loto"], 2],
  ])("words the waiting sentence by the number of types waited for (%j)", async (types, count) => {
    svc.startDepannageWo.mockResolvedValue({ ...waiting, required_permit_types: types });
    launch();
    expect(
      await screen.findByText(`depannage.result.waiting:OT-0006:${count}`),
    ).toBeInTheDocument();
  });

  it("lists the open work orders on the equipment and opens one instead", async () => {
    svc.listWos.mockResolvedValue({ items: [wo(3, "OT-0003")], total: 1 });
    const onOpenWo = vi.fn();
    render(<WoDepannageForm onClose={vi.fn()} onOpenWo={onOpenWo} />);
    fireEvent.click(screen.getByText("pick-asset"));
    await screen.findByTestId("depannage-open-wos");
    expect(svc.listWos).toHaveBeenCalledWith(
      expect.objectContaining({ equipment_id: 9, not_closed_only: true }),
    );
    fireEvent.click(screen.getByText("depannage.openWos.open"));
    expect(onOpenWo).toHaveBeenCalledWith(3);
  });

  it("offers only the user as assignee without the emergency assignment right", () => {
    perms.emergency = false;
    render(<WoDepannageForm onClose={vi.fn()} onOpenWo={vi.fn()} />);
    expect(screen.getByText("depannage.assignee.onlyMe")).toBeInTheDocument();
  });
});
