/**
 * Ending a running labour entry on the PC (hours started on a phone block "Terminé" until they
 * are ended): the real stop date and time are typed, never taken from the clock by itself, and
 * the button shows only to someone who may end that entry.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import frErrors from "@/i18n/fr/errors.json";
import frOt from "@/i18n/locale-data/fr/ot.json";
import { useLicenceModulesStore } from "@/stores/licence-modules-store";
import { mockInvoke } from "@/test/mocks/tauri";
import type { WoIntervener, WorkOrder } from "@shared/ipc-types";

import { WoExecutionControls, type WoExecutionControlsHandle } from "../WoExecutionControls";

function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}

vi.mock("react-i18next", () => {
  const made = new Map<string, unknown>();
  const catalogs: Record<string, unknown> = { ot: frOt, errors: frErrors };
  return {
    useTranslation: (ns = "ot") => {
      if (!made.has(ns)) {
        made.set(ns, {
          t: (key: string, opts?: Record<string, unknown>) =>
            (
              lookup(catalogs[ns], key) ??
              (typeof opts?.["defaultValue"] === "string" ? opts["defaultValue"] : key)
            ).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(opts?.[name] ?? "")),
          i18n: { language: "fr" },
        });
      }
      return made.get(ns);
    },
  };
});
vi.mock("@/hooks/use-permissions", () => ({ usePermissions: () => ({ can: () => false }) }));
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 5 } }) }));
vi.mock("@/components/permits/WoPermitGateCard", () => ({
  WoPermitGateCard: () => <div data-testid="permit-gate-card" />,
}));
vi.mock("../WoStartQualificationCard", () => ({ WoStartQualificationCard: () => null }));

const entry = (overrides: Partial<WoIntervener>): WoIntervener => ({
  id: 9,
  work_order_id: 42,
  intervener_id: 12,
  personnel_id: 31,
  skill_id: null,
  // Local time, so that the worked duration shown does not depend on the machine's zone.
  started_at: new Date("2026-12-20T08:00").toISOString(),
  ended_at: null,
  hours_worked: null,
  hourly_rate: null,
  notes: null,
  intervener_display_name: "Karim Benali",
  ...overrides,
});

const order = (status: string) =>
  ({
    id: 42,
    code: "OT-0042",
    status_code: status,
    row_version: 7,
    entity_id: 5,
  }) as unknown as WorkOrder;

function engine(labor: WoIntervener[], { blocked = false } = {}) {
  let rows = labor;
  mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === "list_labor") return rows;
    if (cmd === "close_labor") {
      const { intervenerId, endedAt } = args as { intervenerId: number; endedAt: string };
      rows = rows.map((r) => (r.id === intervenerId ? { ...r, ended_at: endedAt } : r));
      return rows.find((r) => r.id === intervenerId);
    }
    if (cmd === "get_wo_execution_standing") {
      return blocked
        ? {
            actor: null,
            refusal: { code: "GATE_WO_EXECUTION_UNASSIGNED", params: {} },
            own_draft: false,
          }
        : { actor: "assignee", refusal: null, own_draft: false };
    }
    if (cmd.startsWith("list_")) return [];
    return null;
  });
}

const texts = frOt.execution.endLabor;
const endName = (person: string) => texts.actionFor.replace("{{person}}", person);
const closeCalls = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "close_labor");

const worked = () => screen.getByText(new RegExp(frOt.execution.laborDialog.workedPreview));

function typeStop(date: string, time: string, { save = true } = {}) {
  fireEvent.change(screen.getByLabelText(texts.date), { target: { value: date } });
  fireEvent.change(screen.getByLabelText(texts.time), { target: { value: time } });
  if (save) fireEvent.click(screen.getByRole("button", { name: texts.confirm }));
}

describe("ending a running labour entry on the PC", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("asks for the real stop date and time, then ends the entry with it", async () => {
    engine([entry({})]);
    render(<WoExecutionControls wo={order("on_hold")} canEdit />);
    fireEvent.click(await screen.findByRole("button", { name: endName("Karim Benali") }));

    expect(screen.getByLabelText(texts.date)).toHaveValue("");
    expect(screen.getByLabelText(texts.time)).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: texts.confirm }));
    expect(screen.getByText(texts.required)).toBeInTheDocument();

    typeStop("19/12/2026", "17:30");
    expect(screen.getByText(frOt.execution.laborDialog.endAfterStart)).toBeInTheDocument();
    expect(closeCalls()).toHaveLength(0);

    // The worked duration is shown before saving, so a wrong day is seen.
    typeStop("21/12/2026", "17:30", { save: false });
    expect(worked()).toHaveTextContent(/33\s*h\s*30/);
    expect(closeCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: texts.confirm }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(closeCalls()).toEqual([
      [
        "close_labor",
        { intervenerId: 9, endedAt: new Date("2026-12-21T17:30").toISOString(), actorId: 5 },
      ],
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: endName("Karim Benali") }),
      ).not.toBeInTheDocument(),
    );
  });

  it("offers the hors-stock purchase only where the licence includes the inventory", async () => {
    engine([]);
    render(<WoExecutionControls wo={order("in_progress")} canEdit />);
    const purchase = () => screen.queryByRole("button", { name: frOt.nonStockPurchase.open });
    await waitFor(() => expect(purchase()).toBeInTheDocument());
    act(() => useLicenceModulesStore.setState({ map: { inventory: false }, loaded: true }));
    expect(purchase()).not.toBeInTheDocument();
    act(() => useLicenceModulesStore.setState({ map: {}, loaded: false }));
  });

  it("shows the permits of the order, except where they are handled on paper", async () => {
    engine([]);
    const needsPermit = { ...order("on_hold"), requires_permit: true, required_permits: [] };
    const { rerender } = render(<WoExecutionControls wo={needsPermit} canEdit />);
    expect(await screen.findByTestId("permit-gate-card")).toBeInTheDocument();
    rerender(
      <WoExecutionControls
        wo={{
          ...needsPermit,
          paper_permit: { on_paper: true, confirmed_at: null, confirmed_by_name: null },
        }}
        canEdit
      />,
    );
    expect(screen.queryByTestId("permit-gate-card")).toBeNull();
    expect(screen.getByTestId("wo-paper-permit")).toBeInTheDocument();
  });

  it("shows the paper permit question of its own start, then starts the order", async () => {
    engine([]);
    const others = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== "start_wo") return others?.(cmd, args as never);
      if ((args as { input: { paper_permit_confirmed: boolean } }).input.paper_permit_confirmed) {
        return order("in_progress");
      }
      throw { details: [{ code: "PAPER_PERMIT_TO_CONFIRM", params: null, message: "x" }] };
    });
    const starts = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "start_wo");
    const controls = createRef<WoExecutionControlsHandle>();
    render(<WoExecutionControls ref={controls} wo={order("ready")} canEdit />);
    await waitFor(() => expect(controls.current).not.toBeNull());
    act(() => void controls.current?.start());
    expect(await screen.findByTestId("paper-permit-question")).toHaveTextContent("OT-0042");
    expect(starts()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: frOt.paperPermit.inPlace }));
    await waitFor(() => expect(starts()).toHaveLength(2));
    expect(starts()[1]?.[1]).toMatchObject({ input: { paper_permit_confirmed: true } });
  });

  it("says who must correct a start recorded in the future", async () => {
    engine([entry({ started_at: new Date(Date.now() + 3_600_000).toISOString() })]);
    render(<WoExecutionControls wo={order("in_progress")} canEdit />);
    fireEvent.click(await screen.findByRole("button", { name: endName("Karim Benali") }));
    expect(screen.getByText(frErrors.gateError.GATE_WO_LABOR_START_IN_FUTURE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: texts.confirm })).toBeDisabled();
  });

  it("offers no end on a finished entry or on hours entered without times", async () => {
    engine([
      entry({ ended_at: "2026-12-20T10:00:00Z", hours_worked: 2 }),
      entry({ id: 10, started_at: null, hours_worked: 1.5 }),
    ]);
    render(<WoExecutionControls wo={order("in_progress")} canEdit />);
    await screen.findAllByText("Karim Benali");
    expect(screen.queryByRole("button", { name: endName("Karim Benali") })).not.toBeInTheDocument();
  });

  it("offers someone who does not carry out the work order their own entry only", async () => {
    engine(
      [entry({}), entry({ id: 10, intervener_id: 5, intervener_display_name: "Nadia Cherif" })],
      { blocked: true },
    );
    render(<WoExecutionControls wo={order("in_progress")} canEdit />);
    await screen.findByRole("button", { name: endName("Nadia Cherif") });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: endName("Karim Benali") }),
      ).not.toBeInTheDocument(),
    );
  });

  it.each([
    ["without the edit right", "in_progress", false],
    ["once the work is completed", "completed", true],
  ])("offers no end %s", async (_, status, canEdit) => {
    engine([entry({})]);
    render(<WoExecutionControls wo={order(status)} canEdit={canEdit} />);
    await screen.findAllByText("Karim Benali");
    expect(screen.queryByRole("button", { name: endName("Karim Benali") })).not.toBeInTheDocument();
  });
});
