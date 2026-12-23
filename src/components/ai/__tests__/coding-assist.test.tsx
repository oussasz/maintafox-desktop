/**
 * OT structurer at close-out: the AI fills only the empty coding fields, each marked as a
 * suggestion; nothing is saved by the AI.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  type SaveCodingState,
  acceptedFields,
  codingText,
  proposableFields,
  suggestionsFor,
  toConfirm,
} from "@/components/ai/coding-suggestions";
import type * as FieldAssist from "@/components/ai/field-assist";
import { WoCodingAssist } from "@/components/wo/WoCodingAssist";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import type { AiStatus, CodingProposal } from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count == null ? key : `${key}:${opts.count}`,
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));

const svc = vi.hoisted(() => ({ structureWorkOrder: vi.fn(), cancelAnswer: vi.fn() }));
vi.mock("@/services/ai-service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...svc,
}));

const coding = vi.hoisted(() => ({ offered: true }));
vi.mock("@/components/ai/field-assist", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canProposeCoding: () => coding.offered,
}));

const STATUS: AiStatus = {
  supported: true,
  totalRamGb: 16,
  availableRamGb: 8,
  engineBundled: true,
  recommendedModelId: "standard",
  installedModelId: "standard",
  enabled: true,
  ready: true,
  engine: "off",
  transferRunning: false,
  models: [],
};

const PROPOSAL: CodingProposal = {
  symptomId: 1,
  failureModeId: 11,
  failureCauseId: 21,
  failureMechanismId: null,
  detectionMethodId: null,
  failureEffectId: null,
  isFailure: null,
};

function permissions(granted: PermissionName[]): PermissionContextValue {
  return { can: (p: PermissionName) => granted.includes(p) } as unknown as PermissionContextValue;
}

describe("suggestionsFor", () => {
  it("fills only the empty fields", () => {
    const { values, filled } = suggestionsFor(
      { symptom: 5, mode: null, cause: null, mechanism: null, detection: null, effect: null },
      PROPOSAL,
    );
    expect(values).toEqual({ mode: 11, cause: 21 });
    expect(filled).toEqual(["mode", "cause"]);
  });

  it("labels each written part, skipping the empty ones", () => {
    expect(
      codingText([
        ["Demande", "Fuite"],
        ["Description", null],
        ["Constat", "  "],
        ["Action", "joint changé"],
      ]),
    ).toBe("Demande : Fuite\nAction : joint changé");
  });
});

describe("close-out rules for AI values", () => {
  const ALL = ["symptom", "mode", "cause", "mechanism", "detection", "effect"] as const;

  it("proposes the cause and mechanism only from a written cause", () => {
    expect(proposableFields(ALL, { causeNotDetermined: false, causeWritten: false })).toEqual([
      "symptom",
      "mode",
      "detection",
      "effect",
    ]);
    expect(proposableFields(ALL, { causeNotDetermined: false, causeWritten: true })).toEqual([
      ...ALL,
    ]);
  });

  it("proposes no cause nor mechanism under cause non déterminée, and keeps the observed mode", () => {
    expect(proposableFields(ALL, { causeNotDetermined: true, causeWritten: true })).toEqual([
      "symptom",
      "mode",
      "detection",
      "effect",
    ]);
  });

  const state = (over: Partial<SaveCodingState> = {}): SaveCodingState => ({
    ai: new Set(["symptom", "cause", "mode"]),
    unconfirmed: new Set(["cause"]),
    causeNotDetermined: false,
    saved: { symptom: 1, mode: 11, cause: 21 },
    ...over,
  });

  it("asks to confirm an AI cause before saving, and notes only kept values", () => {
    expect(toConfirm(state())).toEqual(["cause"]);
    expect(acceptedFields(state({ unconfirmed: new Set() }))).toEqual(["symptom", "cause", "mode"]);
  });

  it("never notes a value saved empty or locked by cause non déterminée", () => {
    const locked = state({ causeNotDetermined: true, unconfirmed: new Set() });
    expect(toConfirm({ ...locked, unconfirmed: new Set(["cause"]) })).toEqual([]);
    expect(acceptedFields(locked)).toEqual(["symptom", "mode"]);
    expect(
      acceptedFields(
        state({ unconfirmed: new Set(), saved: { symptom: null, mode: 11, cause: 21 } }),
      ),
    ).toEqual(["cause", "mode"]);
  });
});

describe("WoCodingAssist", () => {
  beforeEach(() => {
    svc.structureWorkOrder.mockReset();
    svc.cancelAnswer.mockReset().mockResolvedValue(undefined);
    useAiStore.setState({ status: STATUS });
    coding.offered = true;
  });

  it("is hidden without the AI right", () => {
    render(
      <PermissionContext.Provider value={permissions([])}>
        <WoCodingAssist woId={7} text={() => "fuite"} onProposal={() => 0} />
      </PermissionContext.Provider>,
    );
    expect(screen.queryByTestId("wo-coding-assist")).toBeNull();
  });

  it("hands the proposal to the form and says how many fields it filled", async () => {
    svc.structureWorkOrder.mockResolvedValue({ status: "proposed", proposal: PROPOSAL });
    const onProposal = vi.fn(() => 2);
    render(
      <PermissionContext.Provider value={permissions([P.IA_USE])}>
        <WoCodingAssist woId={7} text={() => "fuite au joint"} onProposal={onProposal} />
      </PermissionContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("wo-coding-assist"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("coding.filled:2"));
    expect(svc.structureWorkOrder).toHaveBeenCalledWith(
      expect.objectContaining({ woId: 7, text: "fuite au joint" }),
    );
    expect(onProposal).toHaveBeenCalledWith(PROPOSAL);
  });

  it("says so when the text codes nothing", async () => {
    svc.structureWorkOrder.mockResolvedValue({ status: "nothingFound", proposal: null });
    const onProposal = vi.fn(() => 0);
    render(
      <PermissionContext.Provider value={permissions([P.IA_USE])}>
        <WoCodingAssist woId={7} text={() => "ras"} onProposal={onProposal} />
      </PermissionContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("wo-coding-assist"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("coding.nothingFound"));
    expect(onProposal).not.toHaveBeenCalled();
  });

  it("applies a late answer with the latest form, and drops it for another work order", async () => {
    let answer: (v: unknown) => void = () => undefined;
    svc.structureWorkOrder.mockImplementation(() => new Promise((r) => (answer = r)));
    const first = vi.fn(() => 1);
    const latest = vi.fn(() => 1);
    const view = (woId: number, onProposal: () => number) => (
      <PermissionContext.Provider value={permissions([P.IA_USE])}>
        <WoCodingAssist woId={woId} text={() => "fuite au joint"} onProposal={onProposal} />
      </PermissionContext.Provider>
    );
    const { rerender } = render(view(7, first));
    fireEvent.click(screen.getByTestId("wo-coding-assist"));
    // The person picks a value while the answer is prepared: the form hands a new callback.
    rerender(view(7, latest));
    answer({ status: "proposed", proposal: PROPOSAL });
    await waitFor(() => expect(latest).toHaveBeenCalledWith(PROPOSAL));
    expect(first).not.toHaveBeenCalled();

    const other = vi.fn(() => 1);
    fireEvent.click(await screen.findByTestId("wo-coding-assist"));
    rerender(view(8, other));
    answer({ status: "proposed", proposal: PROPOSAL });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(""));
    expect(other).not.toHaveBeenCalled();
    // The question asked for the previous work order was stopped.
    expect(svc.cancelAnswer).toHaveBeenCalledTimes(1);
  });

  it("is not shown while the proposal is switched off, as it ships", async () => {
    const real = await vi.importActual<typeof FieldAssist>("@/components/ai/field-assist");
    expect(real.canProposeCoding()).toBe(false);

    coding.offered = false;
    render(
      <PermissionContext.Provider value={permissions([P.IA_USE])}>
        <WoCodingAssist woId={7} text={() => "fuite"} onProposal={() => 0} />
      </PermissionContext.Provider>,
    );
    expect(screen.queryByTestId("wo-coding-assist")).toBeNull();
  });

  it("cannot be used when the close-out is locked", () => {
    render(
      <PermissionContext.Provider value={permissions([P.IA_USE])}>
        <WoCodingAssist woId={7} disabled text={() => "fuite"} onProposal={() => 0} />
      </PermissionContext.Provider>,
    );
    expect(screen.getByTestId("wo-coding-assist")).toHaveProperty("disabled", true);
  });
});
