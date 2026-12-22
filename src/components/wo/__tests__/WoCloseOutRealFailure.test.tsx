/**
 * WoCloseOutPanel — "Vraie panne" (F4, migration 304): a corrective work order says whether the
 * equipment really failed; the switch saves at once (`set_work_order_failure_flag`) and the close
 * sends it. Only real failures count in the MTBF, the MTTR and the reliability studies.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enOt from "@/i18n/locale-data/en/ot.json";
import enPermits from "@/i18n/locale-data/en/permits.json";
import { describeAppError } from "@/lib/app-error";
import type * as CloseoutService from "@/services/wo-closeout-service";
import type * as WoService from "@/services/wo-service";
import type { WorkOrder } from "@shared/ipc-types";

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
const woService = vi.hoisted(() => ({ setWorkOrderFailureFlag: vi.fn() }));
vi.mock("@/services/wo-service", async (importOriginal) => ({
  ...(await importOriginal<typeof WoService>()),
  evaluateWoCompletionGates: vi.fn(async () => []),
  ...woService,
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
vi.mock("@/stores/wo-store", () => ({
  useWoStore: (sel: (s: { refreshActiveWo: () => Promise<void> }) => unknown) =>
    sel({ refreshActiveWo: vi.fn(async () => {}), loadWos: vi.fn(async () => {}) } as never),
}));

const WO = {
  id: 42,
  code: "OT-0042",
  status_code: "in_progress",
  nature_code: "corrective_immediate",
  is_failure: null,
  row_version: 7,
  production_impact_id: null,
} as unknown as WorkOrder;

const realFailureSwitch = () => screen.getByRole("switch", { name: enOt.closeout.realFailure });

async function confirmClose() {
  fireEvent.click(screen.getByRole("button", { name: enOt.closeout.closeWo }));
  const confirm = await screen.findByRole("dialog", { name: enOt.closeout.confirmCloseTitle });
  fireEvent.click(within(confirm).getByRole("button", { name: enOt.closeout.confirmCloseAction }));
}

describe('WoCloseOutPanel "vraie panne" (F4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeout.getWoAnalyticsSnapshot.mockResolvedValue(null);
  });

  it("asks a corrective work order, on by default, and saves a change at once", async () => {
    closeout.getWoForCloseOut.mockResolvedValue({ wo: WO, failure_detail: null });
    woService.setWorkOrderFailureFlag.mockResolvedValue({
      ...WO,
      is_failure: false,
      row_version: 8,
    });
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(closeout.getWoForCloseOut).toHaveBeenCalledWith(42));

    expect(realFailureSwitch()).toHaveAttribute("aria-checked", "true");
    fireEvent.click(realFailureSwitch());
    await waitFor(() =>
      expect(woService.setWorkOrderFailureFlag).toHaveBeenCalledWith({
        wo_id: 42,
        is_failure: false,
        expected_row_version: 7,
      }),
    );
    await waitFor(() => expect(realFailureSwitch()).toHaveAttribute("aria-checked", "false"));
  });

  it("sends the decision with the close", async () => {
    const done = { ...WO, status_code: "completed", is_failure: false } as WorkOrder;
    closeout.getWoForCloseOut.mockResolvedValue({ wo: done, failure_detail: null });
    closeout.closeWo.mockResolvedValue({ ...done, status_code: "closed" });
    const onClosed = vi.fn();
    render(<WoCloseOutPanel wo={done} canEdit onClosed={onClosed} />);
    await waitFor(() => expect(realFailureSwitch()).toHaveAttribute("aria-checked", "false"));

    fireEvent.click(screen.getByRole("button", { name: enOt.closeout.closeWo }));
    const confirm = await screen.findByRole("dialog", { name: enOt.closeout.confirmCloseTitle });
    fireEvent.click(
      within(confirm).getByRole("button", { name: enOt.closeout.confirmCloseAction }),
    );
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(closeout.closeWo).toHaveBeenCalledWith(
      expect.objectContaining({ wo_id: 42, is_failure: false }),
    );
  });

  it("closes on the version the switch saved", async () => {
    const done = { ...WO, status_code: "completed" } as WorkOrder;
    closeout.getWoForCloseOut.mockResolvedValue({ wo: done, failure_detail: null });
    woService.setWorkOrderFailureFlag.mockResolvedValue({
      ...done,
      is_failure: false,
      row_version: 8,
    });
    closeout.closeWo.mockResolvedValue({ ...done, status_code: "closed" });
    const onClosed = vi.fn();
    render(<WoCloseOutPanel wo={done} canEdit onClosed={onClosed} />);
    await waitFor(() => expect(realFailureSwitch()).toHaveAttribute("aria-checked", "true"));

    fireEvent.click(realFailureSwitch());
    await waitFor(() => expect(realFailureSwitch()).toHaveAttribute("aria-checked", "false"));
    await confirmClose();
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(closeout.closeWo).toHaveBeenCalledWith(
      expect.objectContaining({ wo_id: 42, expected_row_version: 8, is_failure: false }),
    );
  });

  it("shows why a change was not saved and keeps the switch as it was", async () => {
    closeout.getWoForCloseOut.mockResolvedValue({ wo: WO, failure_detail: null });
    const failure = new Error("GATE_RECORD_CHANGED_ELSEWHERE: changed elsewhere");
    woService.setWorkOrderFailureFlag.mockRejectedValue(failure);
    render(<WoCloseOutPanel wo={WO} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(realFailureSwitch()).toHaveAttribute("aria-checked", "true"));

    fireEvent.click(realFailureSwitch());
    expect(await screen.findByText(describeAppError(failure).title)).toBeInTheDocument();
    expect(realFailureSwitch()).toHaveAttribute("aria-checked", "true");
  });

  it("is read-only without the right to edit", async () => {
    closeout.getWoForCloseOut.mockResolvedValue({ wo: WO, failure_detail: null });
    render(<WoCloseOutPanel wo={WO} canEdit={false} onClosed={vi.fn()} />);
    await waitFor(() => expect(closeout.getWoForCloseOut).toHaveBeenCalledWith(42));
    expect(realFailureSwitch()).toBeDisabled();
    fireEvent.click(realFailureSwitch());
    expect(woService.setWorkOrderFailureFlag).not.toHaveBeenCalled();
  });

  it("sends no decision when closing work that is not corrective", async () => {
    const preventive = {
      ...WO,
      status_code: "completed",
      nature_code: "preventive_predetermined",
    } as WorkOrder;
    closeout.getWoForCloseOut.mockResolvedValue({ wo: preventive, failure_detail: null });
    closeout.closeWo.mockResolvedValue({ ...preventive, status_code: "closed" });
    const onClosed = vi.fn();
    render(<WoCloseOutPanel wo={preventive} canEdit onClosed={onClosed} />);
    await waitFor(() => expect(closeout.getWoForCloseOut).toHaveBeenCalledWith(42));
    await confirmClose();
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
    expect(closeout.closeWo.mock.calls[0]?.[0]).not.toHaveProperty("is_failure");
  });

  it("does not ask a work order that is not corrective", async () => {
    const preventive = { ...WO, nature_code: "preventive_predetermined" } as WorkOrder;
    closeout.getWoForCloseOut.mockResolvedValue({ wo: preventive, failure_detail: null });
    render(<WoCloseOutPanel wo={preventive} canEdit onClosed={vi.fn()} />);
    await waitFor(() => expect(closeout.getWoForCloseOut).toHaveBeenCalledWith(42));
    expect(screen.queryByRole("switch", { name: enOt.closeout.realFailure })).toBeNull();
  });
});
