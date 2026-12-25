/**
 * A number field erased stays empty, takes what is typed next as it is, and nothing is saved while
 * it is empty (0.9.5 walk A1: erase, type 1, and a weekly plan was published for every 11 weeks).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PmRefreshForecastDialog } from "@/components/pm/PmRefreshForecastDialog";
import { PmVersionFormDialog } from "@/components/pm/PmVersionFormDialog";
import { pmTriggerWords } from "@/components/pm/pm-interval-words";
import type { PmPlanRow } from "@/services/pm-service";
import type { PmPlanVersion } from "@shared/ipc-types";

import { translatePm } from "./pm-test-i18n";

vi.mock("react-i18next", async () => (await import("./pm-test-i18n")).pmI18nMock);
vi.mock("@/services/inventory-service", () => ({
  listInventoryArticles: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/lookup-service", () => ({
  getLookupValues: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/pm-service", () => ({
  listPmAssetMeters: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/reference-service", () => ({
  listPublishedReferenceValuesByDomainCode: vi.fn().mockResolvedValue([]),
}));

const plan = {
  id: 1,
  code: "PM-PUMP",
  title: "Graissage pompe",
  asset_scope_type: "equipment",
  asset_scope_id: 10,
  strategy_type: "fixed",
  lifecycle_status: "approved",
} as PmPlanRow;

function type(field: HTMLElement, value: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
}

function renderVersionForm() {
  const onCreate = vi.fn().mockResolvedValue(undefined);
  render(
    <PmVersionFormDialog
      open
      mode="create"
      plan={plan}
      onClose={vi.fn()}
      onCreate={onCreate}
      onUpdate={vi.fn()}
    />,
  );
  return onCreate;
}

const create = () => fireEvent.click(screen.getByRole("button", { name: "Create" }));

describe("preventive number fields", () => {
  it("keeps an erased interval empty, refuses to save it, then takes 1 as 1", async () => {
    const onCreate = renderVersionForm();
    const field = screen.getByLabelText("Interval value");
    type(field, "");
    expect(field).toHaveValue("");
    create();
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the interval value");
    expect(onCreate).not.toHaveBeenCalled();

    type(field, "1");
    expect(field).toHaveValue("1");
    // The refusal leaves the form with the fault it was about.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("pm-version-interval-words")).toHaveTextContent("Every day");
    create();
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    const payload = onCreate.mock.calls[0]?.[1] as Record<string, string>;
    expect(JSON.parse(String(payload["trigger_definition_json"]))).toEqual({
      interval_unit: "day",
      interval_value: 1,
    });
  });

  it("keeps an erased tolerance and meter interval empty and refuses to save them", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const version = {
      id: 3,
      row_version: 1,
      effective_from: "2026-10-01T00:00:00Z",
      trigger_definition_json: JSON.stringify({
        interval_unit: "week",
        interval_value: 1,
        meter: { interval_value: 250, meter_type: "HOURS" },
        tolerance: { unit: "days", early: 1, late: 2 },
      }),
    } as PmPlanVersion;
    render(
      <PmVersionFormDialog
        open
        mode="edit"
        plan={{ ...plan, asset_scope_type: "family" }}
        version={version}
        onClose={vi.fn()}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
      />,
    );
    const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const meter = screen.getByLabelText("Every (meter units)");
    type(meter, "");
    expect(meter).toHaveValue("");
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter the meter interval");
    type(meter, "5");
    expect(meter).toHaveValue("5");

    const early = screen.getByLabelText("Early by");
    type(early, "");
    expect(early).toHaveValue("");
    save();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Enter the tolerance"));
    expect(onUpdate).not.toHaveBeenCalled();
    type(early, "3");
    save();
    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    const payload = onUpdate.mock.calls[0]?.[2] as Record<string, string>;
    expect(JSON.parse(String(payload["trigger_definition_json"]))).toMatchObject({
      meter: { interval_value: 5 },
      tolerance: { early: 3, late: 2 },
    });
  });

  it("does not run a forecast over an erased number of days", async () => {
    const onRun = vi.fn().mockResolvedValue(undefined);
    render(
      <PmRefreshForecastDialog
        open
        plans={[]}
        activePlanId={null}
        onClose={vi.fn()}
        onRun={onRun}
      />,
    );
    const field = screen.getByLabelText("Horizon (days)");
    type(field, "");
    expect(field).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Run forecast" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("between 1 and 365");
    expect(onRun).not.toHaveBeenCalled();

    type(field, "7");
    fireEvent.click(screen.getByRole("button", { name: "Run forecast" }));
    await waitFor(() => expect(onRun).toHaveBeenCalled());
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({ horizon_days: 7 });
  });

  it("says nothing for a saved trigger without a period", () => {
    const words = (strategy: string, json: string) =>
      pmTriggerWords(translatePm as never, String, strategy, json);
    expect(words("fixed", '{"interval_unit":"week","interval_value":1}')).toBe("Every week");
    expect(words("fixed", '{"interval_unit":"week"}')).toBeNull();
    expect(words("meter", '{"interval_value":250}')).toBe("Every 250 on the meter");
    expect(words("meter", '{"threshold_value":900,"interval_value":250}')).toBe(
      "Once, at reading 900",
    );
    expect(words("fixed", "not json")).toBeNull();
  });
});
