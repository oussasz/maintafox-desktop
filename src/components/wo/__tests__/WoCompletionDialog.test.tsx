import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WoCompletionDialog } from "@/components/wo/WoCompletionDialog";
import type { WoPlanAdherence, WorkOrder } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 1 } }) }));
const execution = vi.hoisted(() => ({
  getPlanAdherence: vi.fn().mockRejectedValue(new Error("none")),
  listLabor: vi.fn().mockResolvedValue([{ hours_worked: 1 }]),
}));
vi.mock("@/services/wo-execution-service", () => execution);
const gates = vi.hoisted(() => ({ evaluateWoCompletionGates: vi.fn() }));
vi.mock("@/services/wo-service", () => gates);
const store = vi.hoisted(() => ({
  showCompletionDialog: true,
  closeCompletionDialog: vi.fn(),
  completeWorkOrder: vi.fn(),
  completionErrors: [] as string[],
}));
vi.mock("@/stores/wo-store", () => ({
  useWoStore: (select: (s: typeof store) => unknown) => select(store),
}));

const wo = { id: 7, row_version: 1 } as WorkOrder;

const adherence: WoPlanAdherence = {
  wo_id: 7,
  parts_planned: 1,
  parts_used: 1,
  parts_unused: 0,
  parts_extra: 0,
  tasks_planned: 2,
  tasks_done: 2,
  tasks_added: 0,
  tasks_cancelled: 0,
  planned_hours: 2,
  actual_hours: 1.5,
  time_variance_hours: -0.5,
  efficiency_pct: 133,
  planned_parts_cost: 10,
  actual_parts_cost: 10,
  planned_labor_cost: null,
  actual_labor_cost: 1275,
  cost_variance_pct: null,
  planned_downtime_hours: null,
  actual_downtime_hours: 0,
  downtime_variance_hours: null,
  primary_downtime_cause: null,
};

describe("WoCompletionDialog", () => {
  it("does not finish an order with no booked hours, and leads to labour", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([]);
    execution.listLabor.mockResolvedValueOnce([{ hours_worked: null }]);
    const onBookLabor = vi.fn();
    render(<WoCompletionDialog wo={wo} onCompleteInCloseout={vi.fn()} onBookLabor={onBookLabor} />);
    const confirm = screen.getByRole("button", { name: "completion.summary.confirm" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    expect(await screen.findByText("completion.noBookedHours")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "completion.submit" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "completion.bookHours" }));
    expect(onBookLabor).toHaveBeenCalled();
  });

  it("shows hours, parts and tasks without a cost comparison", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([]);
    execution.getPlanAdherence.mockResolvedValueOnce(adherence);
    render(<WoCompletionDialog wo={wo} onCompleteInCloseout={vi.fn()} onBookLabor={vi.fn()} />);

    const cost = await screen.findByText("completion.summary.costTitle");
    expect(cost.parentElement).toHaveTextContent("—");
    expect(screen.getByText("completion.summary.partsLine")).toBeInTheDocument();
    expect(screen.getByText("completion.summary.tasksLine")).toBeInTheDocument();
    expect(screen.getByText("133 %")).toBeInTheDocument();
  });

  it("says when the comparison could not be read, and reads it again on request", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([]);
    execution.getPlanAdherence.mockRejectedValueOnce(new Error("none"));
    render(<WoCompletionDialog wo={wo} onCompleteInCloseout={vi.fn()} onBookLabor={vi.fn()} />);

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("completion.summary.loading")).not.toBeInTheDocument();
    execution.getPlanAdherence.mockResolvedValueOnce(adherence);
    fireEvent.click(screen.getByRole("button", { name: "ds.state.retry" }));
    expect(await screen.findByText("completion.summary.partsLine")).toBeInTheDocument();
  });

  it("leads to the Closeout tab when something to fill in there is missing", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([
      { code: "SYMPTOM", required: true, passed: false },
    ]);
    const onCompleteInCloseout = vi.fn();
    render(
      <WoCompletionDialog
        wo={wo}
        onCompleteInCloseout={onCompleteInCloseout}
        onBookLabor={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "completion.completeInCloseout" }));
    expect(store.closeCompletionDialog).toHaveBeenCalled();
    expect(onCompleteInCloseout).toHaveBeenCalled();
  });

  it("offers no such button when only the Execution tab has something missing", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([
      { code: "PARTS", required: true, passed: false },
    ]);
    render(<WoCompletionDialog wo={wo} onCompleteInCloseout={vi.fn()} onBookLabor={vi.fn()} />);

    await screen.findByText("completion.gates.PARTS");
    expect(
      screen.queryByRole("button", { name: "completion.completeInCloseout" }),
    ).not.toBeInTheDocument();
  });

  it("keeps what was typed for the same order after a detour to the Closeout tab only", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([
      { code: "SYMPTOM", required: true, passed: false },
    ]);
    const onCompleteInCloseout = vi.fn();
    const dialog = (order: WorkOrder) => (
      <WoCompletionDialog
        wo={order}
        onCompleteInCloseout={onCompleteInCloseout}
        onBookLabor={vi.fn()}
      />
    );
    const { rerender } = render(dialog(wo));
    const reopen = (order: WorkOrder) => {
      store.showCompletionDialog = false;
      rerender(dialog(order));
      store.showCompletionDialog = true;
      rerender(dialog(order));
    };
    const toForm = async () => {
      const next = await screen.findByRole("button", { name: "completion.summary.confirm" });
      await waitFor(() => expect(next).toBeEnabled());
      fireEvent.click(next);
    };
    const report = () => screen.getByLabelText("completion.report");
    const hours = () => screen.getByLabelText("completion.hoursWorked");

    await toForm();
    fireEvent.change(report(), { target: { value: "Roulement remplacé" } });
    fireEvent.change(hours(), { target: { value: "3" } });
    fireEvent.blur(hours());
    fireEvent.click(await screen.findByRole("button", { name: "completion.completeInCloseout" }));

    reopen(wo);
    await toForm();
    expect(report()).toHaveValue("Roulement remplacé");
    expect(hours()).toHaveValue("3");

    // Left without that button: the next opening starts empty.
    reopen(wo);
    await toForm();
    expect(report()).toHaveValue("");

    fireEvent.change(report(), { target: { value: "Pompe" } });
    fireEvent.click(await screen.findByRole("button", { name: "completion.completeInCloseout" }));
    reopen({ ...wo, id: 8 });
    await toForm();
    expect(report()).toHaveValue("");
  });

  it("keeps a typed end date through the Closeout detour, never the automatic one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 9, 1, 8, 0));
      store.showCompletionDialog = true;
      gates.evaluateWoCompletionGates.mockResolvedValue([
        { code: "SYMPTOM", required: true, passed: false },
      ]);
      const dialog = () => (
        <WoCompletionDialog wo={wo} onCompleteInCloseout={vi.fn()} onBookLabor={vi.fn()} />
      );
      const { rerender } = render(dialog());
      const detour = async () => {
        fireEvent.click(
          await screen.findByRole("button", { name: "completion.completeInCloseout" }),
        );
        store.showCompletionDialog = false;
        rerender(dialog());
        store.showCompletionDialog = true;
        rerender(dialog());
        const next = await screen.findByRole("button", { name: "completion.summary.confirm" });
        await waitFor(() => expect(next).toBeEnabled());
        fireEvent.click(next);
      };
      const time = () => document.getElementById("wo-complete-end-time") as HTMLInputElement;

      vi.setSystemTime(new Date(2026, 9, 1, 11, 30));
      await detour();
      expect(time()).toHaveValue("11:30");

      fireEvent.change(time(), { target: { value: "10:15" } });
      fireEvent.blur(time());
      vi.setSystemTime(new Date(2026, 9, 1, 14, 0));
      await detour();
      expect(time()).toHaveValue("10:15");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an end in the future and only warns about one before the start", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([]);
    render(
      <WoCompletionDialog
        wo={{ ...wo, actual_start: "2026-03-10T08:00:00Z" } as WorkOrder}
        onCompleteInCloseout={vi.fn()}
        onBookLabor={vi.fn()}
      />,
    );
    const confirm = screen.getByRole("button", { name: "completion.summary.confirm" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    const submit = await screen.findByRole("button", { name: "completion.submit" });
    await waitFor(() => expect(submit).toBeEnabled());

    const date = document.getElementById("wo-complete-end") as HTMLInputElement;
    fireEvent.change(date, { target: { value: "2026-03-09" } });
    fireEvent.blur(date);
    expect(await screen.findByText("completion.endBeforeStart")).toBeInTheDocument();
    expect(submit).toBeEnabled();

    fireEvent.change(date, { target: { value: "2100-01-01" } });
    fireEvent.blur(date);
    expect(await screen.findByText("completion.endInFuture")).toBeInTheDocument();
    expect(submit).toBeDisabled();
  });
});
