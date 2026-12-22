import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enInspections from "@/i18n/locale-data/en/inspections.json";
import type {
  InspectionCheckpoint,
  InspectionRoundRunner,
  InspectionRunnerCheckpoint,
} from "@shared/ipc-types";

import { InspectionRunner } from "../InspectionRunner";

// Resolve keys against the real English catalogue so a missing key fails the test.
function translate(key: string, opts?: Record<string, unknown>): string {
  // Shared components (states, linked badges) read the common namespace.
  if (/^(ds|action|label|table|pagination|discardGuard)\./.test(key)) return key;
  if (key.startsWith("linkedEntity.")) return String(opts?.["code"] ?? key);
  const count = typeof opts?.["count"] === "number" ? opts["count"] : undefined;
  const lookup = (k: string) =>
    k
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        enInspections,
      );
  let value = lookup(key);
  if (value === undefined && count !== undefined) {
    value = lookup(`${key}_${count === 1 ? "one" : "other"}`);
  }
  if (typeof value !== "string") {
    if (typeof opts?.["defaultValue"] === "string") return opts["defaultValue"];
    throw new Error(`missing inspections i18n key: ${key}`);
  }
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(opts?.[name] ?? ""));
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate, i18n: { language: "en" } }),
}));

const svc = vi.hoisted(() => ({
  getInspectionRoundRunner: vi.fn(),
  recordInspectionResult: vi.fn(),
  addInspectionPhotoEvidence: vi.fn(),
  completeInspectionRound: vi.fn(),
  reviewInspectionRound: vi.fn(),
  routeInspectionAnomalyToDi: vi.fn(),
  routeInspectionAnomalyToWo: vi.fn(),
  deferInspectionAnomaly: vi.fn(),
  listInspectionAnomalyRows: vi.fn(),
  getInspectionAnomalyRow: vi.fn(),
}));
vi.mock("@/services/inspection-service", () => svc);
vi.mock("@/services/wo-service", () => ({
  listWorkOrderTypes: vi
    .fn()
    .mockResolvedValue([
      { id: 1, code: "corrective", label: "Corrective", is_system: true, is_active: true },
    ]),
}));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: () => true, canAny: () => true, isLoading: false }),
}));

function checkpoint(id: number, partial: Partial<InspectionCheckpoint>): InspectionCheckpoint {
  return {
    id,
    entity_sync_id: `cp-${id}`,
    template_version_id: 1,
    sequence_order: id,
    asset_id: null,
    component_id: null,
    checkpoint_code: `CP-${id}`,
    description: null,
    check_type: "pass_fail",
    measurement_unit_id: null,
    measurement_unit: null,
    normal_min: null,
    normal_max: null,
    warning_min: null,
    warning_max: null,
    requires_photo: false,
    requires_comment_on_exception: false,
    row_version: 1,
    ...partial,
  };
}

function runnerRow(
  cp: InspectionCheckpoint,
  partial: Partial<InspectionRunnerCheckpoint> = {},
): InspectionRunnerCheckpoint {
  return {
    checkpoint: cp,
    asset_code: null,
    asset_name: null,
    result: null,
    evidence: [],
    open_anomalies: [],
    sync_state: "not_recorded",
    missing: ["result"],
    history: [],
    ...partial,
  };
}

function runner(status: string, rows: InspectionRunnerCheckpoint[]): InspectionRoundRunner {
  return {
    summary: {
      round: {
        id: 42,
        entity_sync_id: "r-42",
        template_id: 3,
        template_version_id: 1,
        scheduled_at: null,
        assigned_to_id: null,
        status,
        started_at: null,
        completed_at: null,
        reviewed_at: null,
        reviewed_by_id: null,
        review_note: null,
        completion_percentage: null,
        row_version: 5,
        schedule_id: null,
        due_basis: null,
        window_end_at: null,
        assigned_team_id: null,
        due_meter_value: null,
        missed_at: null,
      },
      template_code: "RND-PUMPS",
      template_name: "Pump house round",
      version_no: 1,
      requires_review: false,
      assigned_to_name: "Amina Tech",
      assigned_team_name: null,
      schedule_code: null,
      schedule_name: null,
      is_overdue: false,
      reviewed_by_name: null,
      checkpoint_count: rows.length,
      recorded_count: rows.filter((r) => r.result).length,
      exception_count: 0,
      open_anomaly_count: 0,
      pending_sync_count: 0,
    },
    checkpoints: rows,
  };
}

const temperature = checkpoint(1, {
  checkpoint_code: "TEMP-BRG",
  description: "Bearing temperature, drive end",
  check_type: "numeric",
  measurement_unit: "°C",
  normal_max: 70,
  warning_max: 85,
  requires_comment_on_exception: true,
});
const leak = checkpoint(2, { checkpoint_code: "VIS-LEAK", description: "No visible leak" });

const savedResult = {
  id: 9,
  entity_sync_id: "res-9",
  round_id: 42,
  checkpoint_id: 2,
  result_status: "pass",
  numeric_value: null,
  text_value: null,
  boolean_value: null,
  comment: null,
  recorded_at: "2026-10-12T06:10:00Z",
  recorded_by_id: 1,
  row_version: 1,
};

describe("InspectionRunner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.listInspectionAnomalyRows.mockResolvedValue({ items: [], total: 0 });
  });

  it("shows labels and the offline queue, never raw ids", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [
        runnerRow(temperature, { asset_code: "PMP-101", asset_name: "Feed pump 101" }),
        runnerRow(leak, { result: savedResult, sync_state: "waiting", missing: [] }),
      ]),
    );
    render(<InspectionRunner roundId={42} onClose={vi.fn()} />);
    expect(await screen.findByText("Pump house round")).toBeInTheDocument();
    expect(screen.getByText("Bearing temperature, drive end")).toBeInTheDocument();
    expect(screen.getByText("PMP-101")).toBeInTheDocument();
    expect(screen.getByTestId("inspection-sync-banner")).toHaveTextContent(
      "1 result saved on this device, waiting to sync.",
    );
    expect(screen.queryByText(/res-9|cp-1|r-42/)).not.toBeInTheDocument();
  });

  it("says Retour and goes back to the origin screen when opened from another screen", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(runner("in_progress", [runnerRow(temperature)]));
    const onClose = vi.fn();
    render(<InspectionRunner roundId={42} onClose={onClose} backToOrigin />);
    fireEvent.click(await screen.findByRole("button", { name: "action.back" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: enInspections.runner.back })).toBeNull();
  });

  it("keeps 'Back to rounds' when the round was opened from the rounds list", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(runner("in_progress", [runnerRow(temperature)]));
    render(<InspectionRunner roundId={42} onClose={vi.fn()} />);
    expect(
      await screen.findByRole("button", { name: enInspections.runner.back }),
    ).toBeInTheDocument();
  });

  it("previews the status of a reading and requires a comment out of tolerance", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [runnerRow(temperature), runnerRow(leak)]),
    );
    svc.recordInspectionResult.mockResolvedValue({ ...savedResult, checkpoint_id: 1 });
    render(<InspectionRunner roundId={42} onClose={vi.fn()} />);
    const input = await screen.findByLabelText("Reading");
    fireEvent.change(input, { target: { value: "80,5" } });
    expect(await screen.findByTestId("predicted-status")).toHaveTextContent("Warning");
    const save = screen.getByRole("button", { name: "Save and next" });
    expect(save).toBeDisabled();
    expect(
      screen.getByText("This reading is outside its limits: say what you saw."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("violation")).toHaveTextContent(/80[.,]5 °C > 70 °C/);

    fireEvent.change(screen.getByLabelText("Comment (required)"), { target: { value: "Warm" } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(svc.recordInspectionResult).toHaveBeenCalledTimes(1));
    expect(svc.recordInspectionResult).toHaveBeenCalledWith(
      expect.objectContaining({
        round_id: 42,
        checkpoint_id: 1,
        numeric_value: 80.5,
        result_status: null,
        comment: "Warm",
      }),
    );
  });

  it("asks for a reason when a check cannot be performed", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(runner("in_progress", [runnerRow(leak)]));
    svc.recordInspectionResult.mockResolvedValue(savedResult);
    render(<InspectionRunner roundId={42} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Not accessible" }));
    expect(screen.getByLabelText("Reason (required)")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Reason (required)"), {
      target: { value: "Area fenced off" },
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(svc.recordInspectionResult).toHaveBeenCalledWith(
        expect.objectContaining({ result_status: "not_accessible", numeric_value: null }),
      ),
    );
  });

  it("completes the round only when every check is done", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [
        runnerRow(leak, { result: savedResult, sync_state: "synced", missing: [] }),
      ]),
    );
    svc.completeInspectionRound.mockResolvedValue({});
    render(<InspectionRunner roundId={42} onClose={vi.fn()} />);
    const complete = await screen.findByRole("button", { name: "Complete the round" });
    expect(complete).toBeEnabled();
    fireEvent.click(complete);
    // L1-32: finishing is final, so it is confirmed first.
    expect(svc.completeInspectionRound).not.toHaveBeenCalled();
    const confirm = await screen.findByRole("dialog", { name: "Finish the round?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Complete the round" }));
    await waitFor(() =>
      expect(svc.completeInspectionRound).toHaveBeenCalledWith({
        round_id: 42,
        expected_row_version: 5,
      }),
    );
  });

  it("is read-only once completed and lists the findings to decide", async () => {
    const anomaly = {
      id: 77,
      round_id: 42,
      result_id: 9,
      anomaly_type: "threshold_breach",
      severity: 2,
      description: "Result outside normal or warning tolerance bands.",
      linked_di_id: null,
      linked_work_order_id: null,
      requires_permit_review: false,
      resolution_status: "open",
      routing_decision: null,
      entity_sync_id: "an-77",
      row_version: 1,
    };
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("completed_with_findings", [
        runnerRow(leak, {
          result: { ...savedResult, result_status: "warning" },
          sync_state: "synced",
          missing: [],
          open_anomalies: [anomaly],
        }),
      ]),
    );
    svc.deferInspectionAnomaly.mockResolvedValue({ ...anomaly, resolution_status: "deferred" });
    render(<InspectionRunner roundId={42} onClose={vi.fn()} />);
    expect(await screen.findByText(/results can no longer be changed/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "OK" })).toBeDisabled();
    expect(screen.getByTestId("review-finding")).toHaveTextContent(
      /To watch\s*\(Severity 2 of 5\)/,
    );
    expect(screen.getByRole("button", { name: "Mark as reviewed" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Defer" }));
    // The deferral is confirmed in a dialog naming the action.
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Defer" }));
    await waitFor(() =>
      expect(svc.deferInspectionAnomaly).toHaveBeenCalledWith({
        anomaly_id: 77,
        expected_row_version: 1,
      }),
    );
  });
});

describe("InspectionRoundReview — decided findings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("says the decided findings could not be read instead of showing none, and retries", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("completed_with_findings", [
        runnerRow(leak, { result: savedResult, sync_state: "synced", missing: [] }),
      ]),
    );
    svc.listInspectionAnomalyRows
      .mockRejectedValueOnce(new Error("db locked"))
      .mockResolvedValue({ items: [], total: 0 });
    render(<InspectionRunner roundId={42} onClose={vi.fn()} />);
    const alert = await screen.findByText(enInspections.review.decidedLoadError);
    const box = alert.closest("[role=alert]") as HTMLElement;
    fireEvent.click(within(box).getByRole("button"));
    await waitFor(() =>
      expect(screen.queryByText(enInspections.review.decidedLoadError)).not.toBeInTheDocument(),
    );
  });
});

describe("InspectionRunner — progress, history, keyboard and follow-up", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.listInspectionAnomalyRows.mockResolvedValue({ items: [], total: 0 });
  });

  it("shows n of m checkpoints and the history of the checkpoint with its trend", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [
        runnerRow(temperature, {
          history: [
            {
              round_id: 40,
              round_scheduled_at: "2026-10-11T06:00:00Z",
              recorded_at: "2026-10-11T06:05:00Z",
              result_status: "warning",
              numeric_value: 78,
              text_value: null,
              boolean_value: null,
              comment: "Warm",
            },
            {
              round_id: 39,
              round_scheduled_at: "2026-10-10T06:00:00Z",
              recorded_at: "2026-10-10T06:05:00Z",
              result_status: "pass",
              numeric_value: 64,
              text_value: null,
              boolean_value: null,
              comment: null,
            },
          ],
        }),
        runnerRow(leak, { result: savedResult, sync_state: "synced", missing: [] }),
      ]),
    );
    render(
      <MemoryRouter>
        <InspectionRunner roundId={42} onClose={vi.fn()} />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId("runner-progress")).toHaveTextContent(
      "1 of 2 checkpoints done",
    );
    expect(screen.getByRole("progressbar", { name: "1 of 2 checkpoints done" })).toHaveAttribute(
      "aria-valuenow",
      "1",
    );
    const history = screen.getByTestId("checkpoint-history");
    expect(within(history).getByText("Previous results")).toBeInTheDocument();
    expect(
      within(history).getByRole("img", { name: /Trend of the last readings/ }),
    ).toBeInTheDocument();
    expect(within(history).getAllByRole("listitem")).toHaveLength(2);
  });

  it("moves between checkpoints with the arrows and answers with digits", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [runnerRow(leak), runnerRow(temperature)]),
    );
    render(
      <MemoryRouter>
        <InspectionRunner roundId={42} onClose={vi.fn()} />
      </MemoryRouter>,
    );
    const root = await screen.findByTestId("inspection-runner");
    expect(screen.getByText("No visible leak")).toBeInTheDocument();
    fireEvent.keyDown(root, { key: "1" });
    expect(screen.getByRole("radio", { name: "OK" })).toHaveAttribute("aria-checked", "true");
    // The changed answer is saved before moving.
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(await screen.findByText("Bearing temperature, drive end")).toBeInTheDocument();
    expect(svc.recordInspectionResult).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(root, { key: "ArrowLeft" });
    expect(screen.getByText("No visible leak")).toBeInTheDocument();
    // Typing in a field never triggers a shortcut.
    fireEvent.keyDown(screen.getByLabelText("Comment"), { key: "ArrowRight" });
    expect(screen.getByText("No visible leak")).toBeInTheDocument();
  });

  it("proposes a request for an out-of-tolerance reading and links the created request", async () => {
    const anomaly = {
      id: 77,
      round_id: 42,
      result_id: 9,
      anomaly_type: "threshold_breach",
      severity: 4,
      description: "Result outside normal or warning tolerance bands.",
      linked_di_id: null,
      linked_work_order_id: null,
      requires_permit_review: false,
      resolution_status: "open",
      routing_decision: null,
      entity_sync_id: "an-77",
      row_version: 1,
    };
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [
        runnerRow(temperature, {
          asset_code: "PMP-101",
          asset_name: "Feed pump 101",
          result: {
            ...savedResult,
            checkpoint_id: 1,
            result_status: "fail",
            numeric_value: 90,
            comment: "Hot",
          },
          sync_state: "synced",
          missing: [],
          open_anomalies: [anomaly],
        }),
      ]),
    );
    svc.getInspectionAnomalyRow.mockResolvedValue({
      anomaly,
      round_status: "in_progress",
      round_scheduled_at: "2026-10-12T06:00:00Z",
      round_completed_at: null,
      template_code: "RND-PUMPS",
      template_name: "Pump house round",
      checkpoint_id: 1,
      checkpoint_code: "TEMP-BRG",
      checkpoint_description: "Bearing temperature, drive end",
      check_type: "numeric",
      measurement_unit: "°C",
      normal_min: null,
      normal_max: 70,
      warning_min: null,
      warning_max: 85,
      asset_id: 5,
      asset_code: "PMP-101",
      asset_name: "Feed pump 101",
      asset_has_location: true,
      result_status: "fail",
      numeric_value: 90,
      text_value: null,
      result_comment: "Hot",
      recorded_at: "2026-10-12T06:10:00Z",
      violation_direction: "above",
      violation_limit: 85,
      linked_di_code: null,
      linked_di_title: null,
      linked_di_status: null,
      linked_wo_code: null,
      linked_wo_title: null,
    });
    svc.routeInspectionAnomalyToDi.mockResolvedValue([
      { id: 55, code: "DI-2026-0042", title: "Bearing hot" },
      { ...anomaly, linked_di_id: 55, resolution_status: "triaged" },
    ]);
    render(
      <MemoryRouter>
        <InspectionRunner roundId={42} onClose={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Create a request" }));
    const title = await screen.findByLabelText(/^Title/);
    expect((title as HTMLInputElement).value).toBe(
      "Bearing temperature, drive end out of tolerance on PMP-101: 90 °C > 85 °C",
    );
    const description = screen.getByLabelText("Description") as HTMLTextAreaElement;
    expect(description.value).toContain("Technician comment: Hot");
    fireEvent.change(title, { target: { value: "Bearing hot" } });
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Create the request" }));
    await waitFor(() =>
      expect(svc.routeInspectionAnomalyToDi).toHaveBeenCalledWith(
        expect.objectContaining({
          anomaly_id: 77,
          expected_row_version: 1,
          title: "Bearing hot",
          danger_to_people: false,
        }),
      ),
    );
    expect(await screen.findByTestId("follow-up-created")).toHaveTextContent("DI-2026-0042");
  });

  it("proposes a request for a check without equipment", async () => {
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [
        runnerRow(temperature, {
          result: { ...savedResult, checkpoint_id: 1, result_status: "fail", numeric_value: 90 },
          sync_state: "synced",
          missing: [],
          open_anomalies: [
            {
              id: 78,
              round_id: 42,
              result_id: 9,
              anomaly_type: "threshold_breach",
              severity: 4,
              description: "Result outside normal or warning tolerance bands.",
              linked_di_id: null,
              linked_work_order_id: null,
              requires_permit_review: false,
              resolution_status: "open",
              routing_decision: null,
              entity_sync_id: "an-78",
              row_version: 1,
            },
          ],
        }),
      ]),
    );
    render(
      <MemoryRouter>
        <InspectionRunner roundId={42} onClose={vi.fn()} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Create a request" })).toBeEnabled();
  });
});

describe("InspectionRunner — leaving a check never drops what was entered", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.listInspectionAnomalyRows.mockResolvedValue({ items: [], total: 0 });
    svc.recordInspectionResult.mockResolvedValue(savedResult);
  });

  const fan = checkpoint(3, { checkpoint_code: "VIS-FAN", description: "Fan guard in place" });

  async function open(rows = [runnerRow(leak), runnerRow(fan)], onClose = vi.fn()) {
    svc.getInspectionRoundRunner.mockResolvedValue(runner("in_progress", rows));
    render(<InspectionRunner roundId={42} onClose={onClose} />);
    await screen.findByTestId("inspection-runner");
    return onClose;
  }
  const ok = () => fireEvent.click(screen.getByRole("radio", { name: "OK" }));
  const next = () => fireEvent.click(screen.getByRole("button", { name: "Next" }));

  it("saves a valid changed answer, then goes where asked, once only", async () => {
    await open();
    ok();
    next();
    next();
    expect(await screen.findByText("Fan guard in place")).toBeInTheDocument();
    expect(svc.recordInspectionResult).toHaveBeenCalledTimes(1);
    expect(svc.recordInspectionResult).toHaveBeenCalledWith(
      expect.objectContaining({ checkpoint_id: 2, result_status: "pass" }),
    );
  });

  it("stays with the answer when saving fails", async () => {
    svc.recordInspectionResult.mockRejectedValue(new Error("refused"));
    await open();
    ok();
    next();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "discardGuard.keep" }));
    expect(screen.getByText("No visible leak")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "OK" })).toHaveAttribute("aria-checked", "true");
  });

  it("moves at once without writing when nothing changed", async () => {
    await open();
    next();
    expect(screen.getByText("Fan guard in place")).toBeInTheDocument();
    expect(svc.recordInspectionResult).not.toHaveBeenCalled();
  });

  it("keeps an invalid answer, focuses the field and leaves only when confirmed", async () => {
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "Not accessible" }));
    next();
    let dialog = await screen.findByRole("dialog");
    expect(svc.recordInspectionResult).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "discardGuard.keep" }));
    await waitFor(() => expect(screen.getByLabelText("Reason (required)")).toHaveFocus());
    next();
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "discardGuard.leave" }));
    expect(await screen.findByText("Fan guard in place")).toBeInTheDocument();
    expect(svc.recordInspectionResult).not.toHaveBeenCalled();
  });

  it("says an answer is needed when only a comment was typed", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Noisy" } });
    next();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "discardGuard.keep" }));
    expect(screen.getByText(enInspections.runner.answerRequired)).toBeInTheDocument();
    expect(screen.getByLabelText("Comment")).toHaveValue("Noisy");
  });

  it("saves a reading out of limits and stays on it the first time", async () => {
    await open([runnerRow(temperature), runnerRow(leak)]);
    fireEvent.change(screen.getByLabelText("Reading"), { target: { value: "90" } });
    fireEvent.change(screen.getByLabelText("Comment (required)"), { target: { value: "Hot" } });
    next();
    await waitFor(() => expect(svc.recordInspectionResult).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(enInspections.runner.saved)).toBeInTheDocument();
    expect(screen.getByText("Bearing temperature, drive end")).toBeInTheDocument();
  });

  it("saves before going back to the rounds", async () => {
    const onClose = await open();
    ok();
    fireEvent.click(screen.getByRole("button", { name: enInspections.runner.back }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(svc.recordInspectionResult).toHaveBeenCalledTimes(1);
  });

  it("saves a changed answer before asking to finish the round", async () => {
    await open([runnerRow(leak, { result: savedResult, sync_state: "synced", missing: [] })]);
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Dry" } });
    fireEvent.click(screen.getByRole("button", { name: "Complete the round" }));
    expect(await screen.findByRole("dialog", { name: "Finish the round?" })).toBeInTheDocument();
    expect(svc.recordInspectionResult).toHaveBeenCalledWith(
      expect.objectContaining({ comment: "Dry", expected_row_version: 1 }),
    );
  });

  it("offers to leave when the save is refused, keeps the draft and takes the new version", async () => {
    svc.recordInspectionResult.mockRejectedValueOnce(new Error("stale"));
    await open();
    const elsewhere = runnerRow(leak, {
      result: { ...savedResult, result_status: "fail", comment: "Seen", row_version: 4 },
      missing: [],
    });
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [elsewhere, runnerRow(fan)]),
    );
    ok();
    next();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "discardGuard.keep" }));
    expect(screen.getByRole("radio", { name: "OK" })).toHaveAttribute("aria-checked", "true");
    const notice = screen.getByTestId("runner-conflict");
    expect(notice).toHaveTextContent("Seen");
    expect(notice).toHaveTextContent(enInspections.runner.conflictReplace);
    next();
    expect(await screen.findByText("Fan guard in place")).toBeInTheDocument();
    expect(screen.queryByTestId("runner-conflict")).not.toBeInTheDocument();
    expect(svc.recordInspectionResult).toHaveBeenLastCalledWith(
      expect.objectContaining({ expected_row_version: 4 }),
    );
  });

  it("leaves without saving after a refused save when confirmed", async () => {
    svc.recordInspectionResult.mockRejectedValue(new Error("round completed"));
    const onClose = await open();
    ok();
    fireEvent.click(screen.getByRole("button", { name: enInspections.runner.back }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "discardGuard.leave" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not offer to drop the answer while a photo is being sent", async () => {
    svc.addInspectionPhotoEvidence.mockReturnValue(new Promise(() => undefined));
    await open([runnerRow(leak, { result: savedResult, missing: ["photo"] }), runnerRow(fan)]);
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Dry" } });
    const file = new File(["x"], "p.jpg", { type: "image/jpeg" });
    file.arrayBuffer = () => Promise.resolve(new ArrayBuffer(1));
    fireEvent.change(screen.getByTestId("inspection-photo-input"), {
      target: { files: [file] },
    });
    next();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("No visible leak")).toBeInTheDocument();
    expect(svc.recordInspectionResult).not.toHaveBeenCalled();
  });

  it("ignores the shortcuts while the confirmation is open", async () => {
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "Not accessible" }));
    next();
    const dialog = await screen.findByRole("dialog");
    const keep = within(dialog).getByRole("button", { name: "discardGuard.keep" });
    fireEvent.keyDown(keep, { key: "1" });
    fireEvent.keyDown(keep, { key: "ArrowRight" });
    fireEvent.click(keep);
    expect(screen.getByRole("radio", { name: "Not accessible" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByText("No visible leak")).toBeInTheDocument();
  });

  it("focuses the reading when a numeric check only has a comment", async () => {
    await open([runnerRow(temperature), runnerRow(leak)]);
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "Noisy" } });
    next();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "discardGuard.keep" }));
    await waitFor(() => expect(screen.getByLabelText("Reading")).toHaveFocus());
  });

  it("takes the answer saved by someone else when asked, after a refused Save", async () => {
    svc.recordInspectionResult.mockRejectedValue(new Error("stale"));
    await open([runnerRow(temperature), runnerRow(leak)]);
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("in_progress", [
        runnerRow(temperature, {
          result: {
            ...savedResult,
            checkpoint_id: 1,
            numeric_value: 64,
            comment: "Cool",
            row_version: 2,
          },
          missing: [],
        }),
        runnerRow(leak),
      ]),
    );
    fireEvent.change(screen.getByLabelText("Reading"), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and next" }));
    const notice = await screen.findByTestId("runner-conflict");
    expect(notice).toHaveTextContent(/64 °C · Cool/);
    expect(screen.getByLabelText("Reading")).toHaveValue("60");
    fireEvent.click(within(notice).getByRole("button", { name: enInspections.runner.keepSaved }));
    expect(screen.getByLabelText("Reading")).toHaveValue("64");
    expect(screen.queryByTestId("runner-conflict")).not.toBeInTheDocument();
    expect(svc.recordInspectionResult).toHaveBeenCalledTimes(1);
  });

  it("shows the saved answers read-only when the round was completed meanwhile", async () => {
    svc.recordInspectionResult.mockRejectedValue(new Error("completed"));
    await open();
    svc.getInspectionRoundRunner.mockResolvedValue(
      runner("completed", [
        runnerRow(leak, { result: { ...savedResult, result_status: "fail" }, missing: [] }),
        runnerRow(fan),
      ]),
    );
    ok();
    next();
    expect(await screen.findByTestId("runner-conflict")).toHaveTextContent(
      enInspections.runner.closedMeanwhile,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: enInspections.runner.keepSaved })).toBeNull();
    expect(screen.getByRole("radio", { name: "Not OK" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "OK" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save and next" })).not.toBeInTheDocument();
  });
});
