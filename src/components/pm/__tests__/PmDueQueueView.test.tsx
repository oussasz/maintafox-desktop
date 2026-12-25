import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { PmDueQueueView } from "@/components/pm/PmDueQueueView";
import type { PmOccurrenceRow } from "@/services/pm-service";

vi.mock("react-i18next", async () => (await import("./pm-test-i18n")).pmI18nMock);
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: () => true, canAny: () => true, isLoading: false }),
}));

const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useNavigate: () => navigate,
}));

function occ(overrides: Partial<PmOccurrenceRow> = {}): PmOccurrenceRow {
  return {
    id: 1,
    pm_plan_id: 3,
    plan_version_id: 4,
    due_basis: "fixed:2099-01-10T00:00:00Z",
    due_at: "2099-01-10T00:00:00Z",
    due_meter_value: null,
    generated_at: "2026-01-01T00:00:00Z",
    status: "scheduled",
    linked_work_order_id: 88,
    linked_work_order_code: "OT-2026-0144",
    deferral_reason: null,
    missed_reason: null,
    row_version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    plan_code: "PM-PUMP",
    plan_title: "Graissage pompe",
    strategy_type: "fixed",
    asset_code: "P-101",
    asset_name: "Pompe de reprise",
    ...overrides,
  };
}

function renderQueue(rows: PmOccurrenceRow[], handlers: Partial<Record<string, () => void>> = {}) {
  return render(
    <MemoryRouter>
      <PmDueQueueView
        occurrences={rows}
        loading={false}
        onOpenPlan={handlers["open"] ?? vi.fn()}
        onTransition={handlers["transition"] ?? vi.fn()}
        onExecute={handlers["execute"] ?? vi.fn()}
        onCreateWorkOrder={handlers["createWo"] ?? vi.fn()}
      />
    </MemoryRouter>,
  );
}

describe("PmDueQueueView", () => {
  it("creates the work order of a due date that has none, in one click", () => {
    const createWo = vi.fn();
    const without = occ({
      status: "generated",
      linked_work_order_id: null,
      linked_work_order_code: null,
    });
    renderQueue([without], { createWo });
    fireEvent.click(screen.getByRole("button", { name: "Create the work order" }));
    expect(createWo).toHaveBeenCalledWith(without);
  });

  it("offers no second work order on a due date that has one", () => {
    renderQueue([occ({ status: "generated" })]);
    expect(screen.queryByRole("button", { name: "Create the work order" })).toBeNull();
  });

  it("shows the asset, a translated status and the OT as a link", () => {
    renderQueue([occ()]);
    expect(screen.getByText("P-101")).toBeInTheDocument();
    expect(screen.getByText("Pompe de reprise")).toBeInTheDocument();
    expect(screen.getByText("Scheduled")).toBeInTheDocument();
    const link = screen.getByRole("link");
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith("/work-orders?openWo=88");
    expect(screen.queryByText("scheduled")).not.toBeInTheDocument();
  });

  it("offers Log execution only for an in-progress occurrence", () => {
    const execute = vi.fn();
    const transition = vi.fn();
    renderQueue(
      [
        occ({ id: 1, status: "scheduled", plan_code: "PM-A" }),
        occ({ id: 2, status: "in_progress", plan_code: "PM-B" }),
      ],
      { execute, transition },
    );
    const buttons = screen.getAllByRole("button", { name: "Log execution" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0] as HTMLElement);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
    const menus = screen.getAllByRole("button", { name: /^Actions for the due date of/ });
    expect(menus).toHaveLength(2);
    // The state change sits in the row menu.
    fireEvent.keyDown(menus[0] as HTMLElement, { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Change the due date's state" }));
    expect(transition).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  });

  it("flags an open occurrence past its due date as overdue", () => {
    renderQueue([occ({ due_at: "2020-01-01T00:00:00Z" })]);
    const row = screen.getByText("PM-PUMP").closest("tr") as HTMLElement;
    expect(within(row).getByText("Overdue")).toBeInTheDocument();
  });

  it("says on the line that finished work still to close ran past its window", () => {
    // Walk 6: the visit of 04/01 done late, its order not closed: the line said "to close" alone.
    renderQueue([
      occ({
        id: 1,
        plan_code: "PM-LATE",
        status: "in_progress",
        due_at: "2020-01-04T00:00:00Z",
        work_finished: true,
        timing_status: "late",
      }),
      occ({
        id: 2,
        plan_code: "PM-ONTIME",
        status: "in_progress",
        work_finished: true,
        timing_status: "on_time",
      }),
    ]);
    const late = within(screen.getByText("PM-LATE").closest("tr") as HTMLElement);
    expect(late.getByText("Done, to close")).toBeInTheDocument();
    expect(late.getByText("Late")).toBeInTheDocument();
    expect(late.queryByText("Overdue")).not.toBeInTheDocument();
    // Done work is not also shown by its stored state ("Ready to plan", "In progress").
    expect(late.queryByText("In progress")).not.toBeInTheDocument();
    const onTime = within(screen.getByText("PM-ONTIME").closest("tr") as HTMLElement);
    expect(onTime.getByText("Done, to close")).toBeInTheDocument();
    expect(onTime.queryByText("Late")).not.toBeInTheDocument();
  });

  it("shows a meter-due occurrence by its reading", () => {
    renderQueue([occ({ due_at: null, due_meter_value: 1250, linked_work_order_code: null })]);
    expect(screen.getByText(/At 1[\s,.]?250 on the meter/)).toBeInTheDocument();
  });
});
