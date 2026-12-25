/**
 * WoCloseOutPanel — closing a work order is confirmed in a dialog that names the OT
 * (owner decision 2026-10-14: no password re-entry; RBAC and audit stay on the backend).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n/config";
import enCommon from "@/i18n/en/common.json";
import enErrors from "@/i18n/en/errors.json";
import enOt from "@/i18n/locale-data/en/ot.json";
import enPermits from "@/i18n/locale-data/en/permits.json";
import { CloseoutBlockingError } from "@/services/wo-closeout-service";
import type * as CloseoutService from "@/services/wo-closeout-service";
import type * as WoService from "@/services/wo-service";
import type { WoCompletionGate, WorkOrder } from "@shared/ipc-types";

import { WoCloseOutPanel } from "../WoCloseOutPanel";

function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}

const CATALOGS: Record<string, unknown> = { ot: enOt, permits: enPermits, common: enCommon };

vi.mock("react-i18next", () => ({
  useTranslation: (ns?: string) => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const value = lookup(CATALOGS[ns ?? "ot"], key);
      if (value == null)
        return typeof opts?.["defaultValue"] === "string" ? opts["defaultValue"] : key;
      return value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(opts?.[n] ?? ""));
    },
    i18n: { language: "en" },
  }),
}));

// The reasons of a refusal are read outside React (`app-error.ts`).
beforeAll(async () => {
  await i18n.init({ lng: "en", resources: { en: { errors: enErrors } } });
});

// The way out itself is tested in `working-rules-link.test.tsx`.
vi.mock("@/components/settings/WorkingRulesLink", () => ({
  WorkingRulesLink: () => <button type="button">workingRulesLink</button>,
}));
vi.mock("@/components/wo/OtherVerifierHelp", () => ({
  OtherVerifierHelp: () => <p>otherVerifierHelp</p>,
}));
const closeout = vi.hoisted(() => ({
  saveFailureDetail: vi.fn(),
  saveVerification: vi.fn(),
  closeWo: vi.fn(),
  reopenWo: vi.fn(),
  updateWoRca: vi.fn(),
  updateServiceCost: vi.fn(),
  getWoAnalyticsSnapshot: vi.fn(),
  getWoForCloseOut: vi.fn(),
}));
vi.mock("@/services/wo-closeout-service", async (importOriginal) => {
  const actual = await importOriginal<typeof CloseoutService>();
  return { ...actual, ...closeout };
});
const gates = vi.hoisted(() => ({
  evaluateWoCompletionGates: vi.fn(async (): Promise<WoCompletionGate[]> => []),
}));
vi.mock("@/services/wo-service", async (importOriginal) => ({
  ...(await importOriginal<typeof WoService>()),
  ...gates,
}));
vi.mock("@/services/settings-service", () => ({ getSetting: vi.fn(async () => null) }));
vi.mock("@/components/reference/ReferenceCombobox", () => ({ ReferenceCombobox: () => null }));
vi.mock("@/components/common/LinkedEntityBadge", () => ({ LinkedEntityBadge: () => null }));
vi.mock("../use-wo-people", () => ({
  useWoPeopleOptions: () => ({ options: [], loading: false, failed: false }),
  mergeWoPersonOptions: (base: unknown[]) => base,
}));
vi.mock("@/hooks/use-permissions", () => ({ usePermissions: () => ({ can: () => true }) }));
// Rights at the work order’s site (`useWoAccess`): granted here.
vi.mock("@/hooks/use-access-at", () => ({
  useAccessAt: () => ({ loading: false, can: () => true }),
}));
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 5 } }) }));
const stepUp = vi.hoisted(() => ({ withStepUp: vi.fn() }));
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({ withStepUp: stepUp.withStepUp, StepUpDialogElement: null }),
}));
// The list and the board follow the refreshed order (wo-store).
const refreshActiveWo = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/stores/wo-store", () => ({
  useWoStore: (sel: (s: { refreshActiveWo: () => Promise<void> }) => unknown) =>
    sel({ refreshActiveWo }),
}));

const WO = {
  id: 42,
  code: "OT-0042",
  status_code: "completed",
  row_version: 7,
  production_impact_id: null,
} as unknown as WorkOrder;

describe("WoCloseOutPanel close confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gates.evaluateWoCompletionGates.mockResolvedValue([]);
    closeout.getWoAnalyticsSnapshot.mockResolvedValue(null);
    closeout.getWoForCloseOut.mockResolvedValue({ wo: WO, failure_detail: null });
  });

  it("refreshes the order once a technical verification is saved", async () => {
    closeout.saveVerification.mockResolvedValue([{}, { ...WO, row_version: 8 }]);
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);

    fireEvent.click(await screen.findByRole("radio", { name: enOt.closeout.resultFail }));
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.submitVerification }));
    fireEvent.click(await screen.findByRole("button", { name: enOt.closeout.confirmVerifyAction }));
    await waitFor(() => expect(refreshActiveWo).toHaveBeenCalledTimes(1));
  });

  it("closes only after the user confirms a summary naming the work order, without a password", async () => {
    const onClosed = vi.fn();
    closeout.closeWo.mockResolvedValue({ ...WO, status_code: "closed" });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={onClosed} />);

    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.closeWo }));
    const confirm = await screen.findByRole("dialog", { name: enOt.closeout.confirmCloseTitle });
    expect(confirm).toHaveTextContent("OT-0042 will be closed and become read-only");
    expect(closeout.closeWo).not.toHaveBeenCalled();

    fireEvent.click(
      within(confirm).getByRole("button", { name: enOt.closeout.confirmCloseAction }),
    );
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    // The list and the board move the order to its archive without a manual refresh.
    expect(refreshActiveWo).toHaveBeenCalledTimes(1);
    expect(closeout.closeWo).toHaveBeenCalledTimes(1);
    expect(closeout.closeWo).toHaveBeenCalledWith(
      expect.objectContaining({ wo_id: 42, actor_id: 5, expected_row_version: 7 }),
    );
    expect(stepUp.withStepUp).not.toHaveBeenCalled();
  });

  it("keeps the close-out blocking reasons visible when the close is refused", async () => {
    closeout.closeWo.mockRejectedValue(
      new CloseoutBlockingError("blocked", [{ code: null, text: "Failure coding is incomplete" }]),
    );
    const onClosed = vi.fn();
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={onClosed} />);

    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.closeWo }));
    const confirm = await screen.findByRole("dialog", { name: enOt.closeout.confirmCloseTitle });
    fireEvent.click(
      within(confirm).getByRole("button", { name: enOt.closeout.confirmCloseAction }),
    );

    expect(await screen.findByText("Failure coding is incomplete")).toBeInTheDocument();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it.each([
    ["GATE_WO_DEPANNAGE_NOT_VALIDATED", true],
    ["GATE_CLOSEOUT_SELF_VERIFICATION", true],
    // A permit or a safety request: always another person, no rule lifts it.
    ["GATE_CLOSEOUT_VERIFIER_ALWAYS_OTHER", false],
  ])(
    "offers the rules page under a refused close only when a rule lifts it: %s",
    async (code, lifted) => {
      closeout.closeWo.mockRejectedValue(
        new CloseoutBlockingError("blocked", [{ code, text: "Refused by a rule" }]),
      );
      render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: enOt.closeout.closeWo }));
      const confirm = await screen.findByRole("dialog", { name: enOt.closeout.confirmCloseTitle });
      fireEvent.click(
        within(confirm).getByRole("button", { name: enOt.closeout.confirmCloseAction }),
      );
      expect(await screen.findByText("Refused by a rule")).toBeInTheDocument();
      expect(screen.queryAllByText("workingRulesLink")).toHaveLength(lifted ? 1 : 0);
    },
  );

  it("asks for a supervisor only once a close is refused for the FMECA parts", async () => {
    closeout.closeWo.mockRejectedValue(
      new CloseoutBlockingError("blocked", [
        { code: "GATE_CLOSEOUT_FMECA_PARTS_REQUIRED", text: "Parts required" },
      ]),
    );
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    expect(screen.queryByText(enOt.closeout.fmecaOverrideSignerId)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.closeWo }));
    const confirm = await screen.findByRole("dialog", { name: enOt.closeout.confirmCloseTitle });
    fireEvent.click(
      within(confirm).getByRole("button", { name: enOt.closeout.confirmCloseAction }),
    );
    expect(await screen.findByText(enOt.closeout.fmecaOverrideSignerId)).toBeInTheDocument();
  });

  it("offers the rules page when one's own work cannot be verified alone", async () => {
    closeout.saveVerification.mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "Validation failed",
      details: [
        {
          field: "verified_by_id",
          message: "refused",
          code: "GATE_CLOSEOUT_SELF_VERIFICATION",
          params: {},
        },
      ],
    });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    fireEvent.click(await screen.findByRole("radio", { name: enOt.closeout.resultFail }));
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.submitVerification }));
    fireEvent.click(await screen.findByRole("button", { name: enOt.closeout.confirmVerifyAction }));
    expect(await screen.findByText("workingRulesLink")).toBeInTheDocument();
    expect(screen.queryByText("otherVerifierHelp")).toBeNull();
    // The reason itself, not only "Action not possible".
    expect(screen.getByText(/someone else must verify it/)).toBeInTheDocument();
  });

  it("says what to do, and offers no rule, when a permit or safety order needs another person", async () => {
    closeout.saveVerification.mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "Validation failed",
      details: [{ message: "refused", code: "GATE_CLOSEOUT_VERIFIER_ALWAYS_OTHER", params: {} }],
    });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    fireEvent.click(await screen.findByRole("radio", { name: enOt.closeout.resultFail }));
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.submitVerification }));
    fireEvent.click(await screen.findByRole("button", { name: enOt.closeout.confirmVerifyAction }));
    expect(await screen.findByText("otherVerifierHelp")).toBeInTheDocument();
    expect(screen.getByText(/no rule lifts this/)).toBeInTheDocument();
    expect(screen.queryByText("workingRulesLink")).toBeNull();
  });

  it("says why a reopening is refused, not only that it is", async () => {
    stepUp.withStepUp.mockImplementation((fn: () => Promise<unknown>) => fn());
    closeout.reopenWo.mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "Validation failed.",
      details: [{ message: "Samir Benali does not hold Electrical authorisation B1V." }],
    });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(new RegExp(enOt.closeout.reopenReason)), {
      target: { value: "Seal leaking again after the restart." },
    });
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.reopenSubmit }));
    expect(await screen.findByText(/Samir Benali/)).toBeInTheDocument();
  });

  it("reads the order again when a reopening is refused because it changed elsewhere", async () => {
    stepUp.withStepUp.mockImplementation((fn: () => Promise<unknown>) => fn());
    closeout.reopenWo.mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "Validation failed.",
      details: [{ code: "GATE_RECORD_CHANGED_ELSEWHERE", params: {}, message: "x" }],
    });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(new RegExp(enOt.closeout.reopenReason)), {
      target: { value: "Seal leaking again after the restart." },
    });
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.reopenSubmit }));
    await waitFor(() => expect(refreshActiveWo).toHaveBeenCalledTimes(1));
    expect(closeout.reopenWo).toHaveBeenCalledTimes(1);
  });

  it("asks for the paper permit before reopening, and reopens once it is said in place", async () => {
    stepUp.withStepUp.mockImplementation((fn: () => Promise<unknown>) => fn());
    closeout.reopenWo
      .mockRejectedValueOnce({
        code: "VALIDATION_FAILED",
        message: "x",
        details: [{ code: "PAPER_PERMIT_TO_CONFIRM", params: {}, message: "x" }],
      })
      .mockResolvedValueOnce({ ...WO, status_code: "in_progress", row_version: 8 });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(new RegExp(enOt.closeout.reopenReason)), {
      target: { value: "Seal leaking again after the restart." },
    });
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.reopenSubmit }));
    fireEvent.click(await screen.findByRole("button", { name: enOt.paperPermit.inPlace }));
    await waitFor(() => expect(closeout.reopenWo).toHaveBeenCalledTimes(2));
    expect(closeout.reopenWo).toHaveBeenLastCalledWith(
      expect.objectContaining({ wo_id: 42, paper_permit_confirmed: true }),
    );
  });

  it("does not reopen when the paper permit is not in place yet", async () => {
    stepUp.withStepUp.mockImplementation((fn: () => Promise<unknown>) => fn());
    closeout.reopenWo.mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "x",
      details: [{ code: "PAPER_PERMIT_TO_CONFIRM", params: {}, message: "x" }],
    });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(new RegExp(enOt.closeout.reopenReason)), {
      target: { value: "Seal leaking again after the restart." },
    });
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.reopenSubmit }));
    fireEvent.click(await screen.findByRole("button", { name: enOt.paperPermit.notYet }));
    await waitFor(() => expect(screen.queryByTestId("paper-permit-question")).toBeNull());
    expect(closeout.reopenWo).toHaveBeenCalledTimes(1);
    expect(refreshActiveWo).not.toHaveBeenCalled();
  });

  const CONFLICT = {
    code: "VALIDATION_FAILED",
    message:
      "Validation failed: GATE_RECORD_CHANGED_ELSEWHERE: Conflit de version : cet enregistrement a ete modifie par un autre utilisateur.",
  };
  const CODING = {
    id: 1,
    work_order_id: 42,
    symptom_id: null,
    failure_mode_id: 501,
    failure_cause_id: 601,
    failure_effect_id: null,
    is_temporary_repair: false,
    is_permanent_repair: true,
    cause_not_determined: false,
    notes: "Roulement grippé",
  };
  const narrativeField = () =>
    screen.getByLabelText(enOt.closeout.narrative) as HTMLTextAreaElement;

  describe("cause not determined", () => {
    const rule = (allowed: boolean) =>
      gates.evaluateWoCompletionGates.mockResolvedValue([
        {
          code: "ROOT_CAUSE",
          passed: false,
          required: true,
          undetermined_cause: { allowed, notes_min: 10 },
        },
      ]);
    const box = () => screen.getByRole("checkbox", { name: enOt.closeout.causeNotDetermined });
    afterEach(() => {
      gates.evaluateWoCompletionGates.mockResolvedValue([]);
    });

    it("says, once ticked, which field the close asks for and how long, until it is filled", async () => {
      rule(true);
      render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
      await screen.findByText(enOt.completion.gates.fix.ROOT_CAUSE);
      const hint = /say what was found in “Description \/ Narrative” \(at least 10 characters\)/;
      expect(screen.queryByText(hint)).not.toBeInTheDocument();

      fireEvent.click(box());
      expect(await screen.findByText(hint)).toBeInTheDocument();
      expect(box()).toHaveAccessibleDescription(hint);
      fireEvent.change(narrativeField(), { target: { value: "Leak at the bearing" } });
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
    });

    it("cannot be ticked where the policy refuses it, and says so", async () => {
      rule(false);
      render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
      expect(await screen.findByText(enOt.closeout.causeNotDeterminedRefused)).toBeInTheDocument();
      expect(box()).toBeDisabled();
    });

    it("can still be unticked where the policy refuses it", async () => {
      rule(false);
      closeout.getWoForCloseOut.mockResolvedValue({
        wo: WO,
        failure_detail: { ...CODING, cause_not_determined: true },
      });
      render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
      await screen.findByText(enOt.closeout.causeNotDeterminedRefused);
      await waitFor(() => expect(box()).toBeChecked());
      expect(box()).toBeEnabled();
    });
  });

  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.saveDetails }));

  it("takes a blocking reason off the screen once what it names is saved", async () => {
    const stored = { ...CODING, cause_not_determined: true, failure_cause_id: null, notes: null };
    closeout.getWoForCloseOut.mockResolvedValue({ wo: WO, failure_detail: stored });
    closeout.closeWo.mockRejectedValue(
      new CloseoutBlockingError("blocked", [
        { code: "GATE_CLOSEOUT_CND_NOTES_REQUIRED", text: "Say what was found" },
        { code: "GATE_CLOSEOUT_RTS_VERIFICATION_REQUIRED", text: "Verification needed" },
        { code: "GATE_CLOSEOUT_PARTS_TO_ISSUE", text: "Parts to issue" },
      ]),
    );
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(closeout.getWoForCloseOut).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.closeWo }));
    fireEvent.click(await screen.findByRole("button", { name: enOt.closeout.confirmCloseAction }));
    await screen.findByText("Say what was found");

    fireEvent.change(narrativeField(), { target: { value: "Leak at the bearing" } });
    closeout.saveFailureDetail.mockResolvedValue({ ...stored, wo_row_version: 8 });
    closeout.updateWoRca.mockResolvedValue(9);
    // The policy rule, not read when the panel opened, is read again with the save.
    gates.evaluateWoCompletionGates.mockResolvedValue([
      {
        code: "ROOT_CAUSE",
        passed: true,
        required: true,
        undetermined_cause: { allowed: true, notes_min: 10 },
      },
    ]);
    save();
    await waitFor(() => expect(screen.queryByText("Say what was found")).not.toBeInTheDocument());
    expect(screen.getByText("Verification needed")).toBeInTheDocument();

    closeout.saveVerification.mockResolvedValue([{}, { ...WO, row_version: 10 }]);
    fireEvent.click(screen.getByRole("radio", { name: enOt.closeout.resultPass }));
    fireEvent.click(await screen.findByRole("checkbox", { name: enOt.closeout.returnToService }));
    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.submitVerification }));
    fireEvent.click(await screen.findByRole("button", { name: enOt.closeout.confirmVerifyAction }));
    await waitFor(() => expect(screen.queryByText("Verification needed")).not.toBeInTheDocument());
    // Nothing done here answers this one.
    expect(screen.getByText("Parts to issue")).toBeInTheDocument();
    expect(closeout.closeWo).toHaveBeenCalledTimes(1);
  });

  it("shows the stored failure coding of an open work order, without the analytics snapshot (AU-18)", async () => {
    const open = { ...WO, status_code: "in_progress" } as WorkOrder;
    closeout.getWoAnalyticsSnapshot.mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "Validation failed: GATE_WO_ANALYTICS_STATUS:status=in_progress: refused",
    });
    closeout.getWoForCloseOut.mockResolvedValue({ wo: open, failure_detail: CODING });
    render(<WoCloseOutPanel wo={open} canEdit onClosed={vi.fn()} />);

    await waitFor(() => expect(narrativeField().value).toBe("Roulement grippé"));
    closeout.saveFailureDetail.mockResolvedValue({ ...CODING, wo_row_version: 8 });
    closeout.updateWoRca.mockResolvedValue(9);
    save();
    await waitFor(() => expect(closeout.updateWoRca).toHaveBeenCalledTimes(1));
    // The stored coding is saved back as it was loaded, never blanked.
    expect(closeout.saveFailureDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        expected_row_version: 7,
        failure_mode_id: 501,
        failure_cause_id: 601,
        notes: "Roulement grippé",
      }),
    );
    expect(screen.queryByText(/refused/)).not.toBeInTheDocument();
  });

  it("saves the close-out coding at the version it loaded, chaining each save's new version (AU-18)", async () => {
    closeout.saveFailureDetail.mockResolvedValue({ id: 1, work_order_id: 42, wo_row_version: 8 });
    closeout.updateWoRca.mockResolvedValue(9);
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(closeout.getWoForCloseOut).toHaveBeenCalledWith(42));

    save();
    await waitFor(() => expect(closeout.updateWoRca).toHaveBeenCalledTimes(1));
    expect(closeout.saveFailureDetail).toHaveBeenCalledWith(
      expect.objectContaining({ wo_id: 42, expected_row_version: 7 }),
    );
    expect(closeout.updateWoRca).toHaveBeenCalledWith(
      expect.objectContaining({ wo_id: 42, expected_row_version: 8 }),
    );

    // The next save starts from the version the last one left.
    save();
    await waitFor(() => expect(closeout.saveFailureDetail).toHaveBeenCalledTimes(2));
    expect(closeout.saveFailureDetail).toHaveBeenLastCalledWith(
      expect.objectContaining({ expected_row_version: 9 }),
    );
  });

  it("keeps the version of a step that succeeded when a later step fails (AU-18)", async () => {
    closeout.saveFailureDetail.mockResolvedValue({ id: 1, work_order_id: 42, wo_row_version: 8 });
    closeout.updateWoRca.mockRejectedValueOnce({ code: "INTERNAL", message: "disk full" });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(closeout.getWoForCloseOut).toHaveBeenCalledTimes(1));

    save();
    await waitFor(() => expect(closeout.updateWoRca).toHaveBeenCalledTimes(1));
    closeout.updateWoRca.mockResolvedValue(10);
    closeout.saveFailureDetail.mockResolvedValue({ id: 1, work_order_id: 42, wo_row_version: 9 });
    save();
    await waitFor(() => expect(closeout.saveFailureDetail).toHaveBeenCalledTimes(2));
    // Saved at the version the first step left, not refused as "changed by someone else".
    expect(closeout.saveFailureDetail).toHaveBeenLastCalledWith(
      expect.objectContaining({ expected_row_version: 8 }),
    );
  });

  it("shows a close-out change made elsewhere instead of saving over it (AU-18)", async () => {
    closeout.getWoForCloseOut.mockResolvedValueOnce({ wo: WO, failure_detail: CODING });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(narrativeField().value).toBe("Roulement grippé"));
    fireEvent.change(narrativeField(), { target: { value: "Mine" } });

    // Someone else changed the coding: the save is refused and their values replace the screen.
    closeout.saveFailureDetail.mockRejectedValueOnce(CONFLICT);
    closeout.getWoForCloseOut.mockResolvedValue({
      wo: { ...WO, row_version: 8 },
      failure_detail: { ...CODING, failure_mode_id: 777, notes: "Theirs" },
    });
    save();
    await waitFor(() => expect(narrativeField().value).toBe("Theirs"));
    expect(closeout.saveFailureDetail).toHaveBeenCalledTimes(1);
    expect(closeout.updateWoRca).not.toHaveBeenCalled();

    // The next save is made on their version, with the values now on screen.
    closeout.saveFailureDetail.mockResolvedValue({ ...CODING, wo_row_version: 9 });
    closeout.updateWoRca.mockResolvedValue(10);
    save();
    await waitFor(() => expect(closeout.saveFailureDetail).toHaveBeenCalledTimes(2));
    expect(closeout.saveFailureDetail).toHaveBeenLastCalledWith(
      expect.objectContaining({ expected_row_version: 8, failure_mode_id: 777, notes: "Theirs" }),
    );
  });

  it("saves what was typed when only another field of the work order moved (AU-18)", async () => {
    closeout.getWoForCloseOut.mockResolvedValueOnce({ wo: WO, failure_detail: CODING });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(narrativeField().value).toBe("Roulement grippé"));
    fireEvent.change(narrativeField(), { target: { value: "Mine" } });

    // A header action (e.g. Terminer) moved the version; the close-out is as it was loaded.
    closeout.saveFailureDetail
      .mockRejectedValueOnce(CONFLICT)
      .mockResolvedValue({ ...CODING, wo_row_version: 9 });
    closeout.getWoForCloseOut.mockResolvedValue({
      wo: { ...WO, row_version: 8 },
      failure_detail: CODING,
    });
    closeout.updateWoRca.mockResolvedValue(10);
    save();
    await waitFor(() => expect(closeout.updateWoRca).toHaveBeenCalledTimes(1));
    expect(closeout.saveFailureDetail).toHaveBeenLastCalledWith(
      expect.objectContaining({ expected_row_version: 8, notes: "Mine" }),
    );
    expect(narrativeField().value).toBe("Mine");
  });
});
