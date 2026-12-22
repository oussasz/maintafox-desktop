import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WoCompletionDialog } from "@/components/wo/WoCompletionDialog";
import type { WorkOrder } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 1 } }) }));
vi.mock("@/services/wo-execution-service", () => ({
  getPlanAdherence: vi.fn().mockRejectedValue(new Error("none")),
}));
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

describe("WoCompletionDialog", () => {
  it("leads to the Closeout tab when something to fill in there is missing", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([
      { code: "SYMPTOM", required: true, passed: false },
    ]);
    const onCompleteInCloseout = vi.fn();
    render(<WoCompletionDialog wo={wo} onCompleteInCloseout={onCompleteInCloseout} />);

    fireEvent.click(await screen.findByRole("button", { name: "completion.completeInCloseout" }));
    expect(store.closeCompletionDialog).toHaveBeenCalled();
    expect(onCompleteInCloseout).toHaveBeenCalled();
  });

  it("offers no such button when only the Execution tab has something missing", async () => {
    gates.evaluateWoCompletionGates.mockResolvedValue([
      { code: "PARTS", required: true, passed: false },
    ]);
    render(<WoCompletionDialog wo={wo} onCompleteInCloseout={vi.fn()} />);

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
      <WoCompletionDialog wo={order} onCompleteInCloseout={onCompleteInCloseout} />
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
      const dialog = () => <WoCompletionDialog wo={wo} onCompleteInCloseout={vi.fn()} />;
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
});
