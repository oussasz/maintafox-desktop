import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WoCompletionDialog } from "@/components/wo/WoCompletionDialog";
import type { WorkOrder } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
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
});
