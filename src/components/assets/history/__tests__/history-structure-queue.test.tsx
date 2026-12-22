/**
 * "À structurer" queue (OT structurer, part 2): the AI proposes the coding of an imported failure
 * or a closed work order line by line; the person keeps, changes or clears each value and saves
 * through the history coding command or the post-close work order coding command; the next
 * proposal is prepared ahead; leaving stops it.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HistoryStructureQueue } from "@/components/assets/history/HistoryStructureQueue";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import type { HistoryLine, HistoryQueue } from "@/services/ai-history-service";
import type { AiStatus, AiStructureOutcome } from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count == null ? key : `${key}:${opts.count}`,
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));

vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatDate: (v: string) => v.slice(0, 10),
    formatNumber: (v: number) => String(v),
  }),
}));

// The reference field as a plain input: its value is the reference value id.
vi.mock("@/components/reference/ReferenceCombobox", () => ({
  ReferenceCombobox: ({
    id,
    value,
    onChange,
    disabled,
  }: {
    id: string;
    value: string | null;
    onChange: (v: string | null) => void;
    disabled?: boolean;
  }) => (
    <input
      data-testid={id}
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
    />
  ),
}));

const svc = vi.hoisted(() => ({
  listHistoryToStructure: vi.fn(),
  proposeHistoryCoding: vi.fn(),
  cancelAnswer: vi.fn(),
  saveWoHistoryCoding: vi.fn(),
  completeClosedWoCoding: vi.fn(),
}));
vi.mock("@/services/ai-history-service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listHistoryToStructure: svc.listHistoryToStructure,
  proposeHistoryCoding: svc.proposeHistoryCoding,
}));
vi.mock("@/services/ai-service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cancelAnswer: svc.cancelAnswer,
}));
vi.mock("@/services/asset-history-service", () => ({
  saveWoHistoryCoding: svc.saveWoHistoryCoding,
}));
vi.mock("@/services/wo-closeout-service", () => ({
  completeClosedWoCoding: svc.completeClosedWoCoding,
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

function line(recordId: number, over: Partial<HistoryLine> = {}): HistoryLine {
  return {
    kind: "historyRecord",
    recordId,
    reference: `OT-${recordId}`,
    rowVersion: 3,
    startedAt: "2025-03-10T08:00:00Z",
    endedAt: "2025-03-10T12:00:00Z",
    natureLabel: "Corrective",
    description: "Bruit palier côté accouplement",
    workDone: "Remplacement roulement",
    writtenCause: null,
    causeNotDetermined: false,
    downtimeHours: 6,
    failureCauseId: null,
    failureMechanismId: null,
    detectionMethodId: null,
    failureEffectId: null,
    ...over,
  };
}

const proposed = (
  over: Partial<NonNullable<AiStructureOutcome["proposal"]>> = {},
): AiStructureOutcome => ({
  status: "proposed",
  proposal: {
    symptomId: null,
    failureModeId: 11,
    failureCauseId: 21,
    failureMechanismId: 31,
    detectionMethodId: 41,
    failureEffectId: null,
    isFailure: null,
    ...over,
  },
});

function permissions(granted: PermissionName[]): PermissionContextValue {
  return { can: (p: PermissionName) => granted.includes(p) } as unknown as PermissionContextValue;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function show(
  queue: HistoryQueue,
  granted: PermissionName[] = [P.IA_USE, P.OT_EDIT],
  onSaved = vi.fn(),
) {
  svc.listHistoryToStructure.mockResolvedValue(queue);
  return render(
    <PermissionContext.Provider value={permissions(granted)}>
      <HistoryStructureQueue assetId={7} onSaved={onSaved} />
    </PermissionContext.Provider>,
  );
}

async function openQueue() {
  fireEvent.click(await screen.findByText("history.structure.open"));
}

const field = (name: string) => screen.getByTestId(`structure-${name}`) as HTMLInputElement;

describe("HistoryStructureQueue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.cancelAnswer.mockResolvedValue(undefined);
    useAiStore.setState({ status: STATUS });
  });

  it("shows the count and is hidden without lines, without the AI or without the rights", async () => {
    show({ total: 2, lines: [line(1), line(2)] });
    expect(await screen.findByText("history.structure.count:2")).toBeInTheDocument();

    const empty = show({ total: 0, lines: [] });
    await waitFor(() => expect(svc.listHistoryToStructure).toHaveBeenCalledTimes(2));
    expect(empty.container.querySelector("[data-testid=history-structure-queue]")).toBeNull();
    empty.unmount();

    useAiStore.setState({ status: { ...STATUS, ready: false } });
    const notReady = show({ total: 2, lines: [line(1)] });
    expect(notReady.container).toBeEmptyDOMElement();
    notReady.unmount();

    useAiStore.setState({ status: STATUS });
    const noEdit = show({ total: 2, lines: [line(1)] }, [P.IA_USE]);
    expect(noEdit.container).toBeEmptyDOMElement();
  });

  it("on the Léger model, proposes nothing and still saves a coding chosen by hand", async () => {
    useAiStore.setState({ status: { ...STATUS, installedModelId: "light" } });
    svc.saveWoHistoryCoding.mockResolvedValue({ record_id: 1, row_version: 4 });
    show({ total: 1, lines: [line(1)] });
    await openQueue();
    expect(screen.queryByTestId("history-structure-propose")).toBeNull();
    expect(screen.getByTestId("coding-needs-standard")).toBeInTheDocument();

    fireEvent.change(field("mode"), { target: { value: "11" } });
    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() =>
      expect(svc.saveWoHistoryCoding).toHaveBeenCalledWith(
        expect.objectContaining({ record_id: 1, failure_mode_id: 11 }),
      ),
    );
    expect(svc.proposeHistoryCoding).not.toHaveBeenCalled();
  });

  it("prepares nothing more once the model is changed to Léger", async () => {
    const answer = deferred<AiStructureOutcome>();
    svc.proposeHistoryCoding.mockReturnValue(answer.promise);
    show({ total: 2, lines: [line(1), line(2)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    act(() => useAiStore.setState({ status: { ...STATUS, installedModelId: "light" } }));
    await act(async () => answer.resolve(proposed()));
    expect(svc.proposeHistoryCoding).toHaveBeenCalledTimes(1);
  });

  it("fills the empty fields with the proposal, never the cause or mechanism, and saves through the history command", async () => {
    svc.proposeHistoryCoding.mockResolvedValue(proposed());
    svc.saveWoHistoryCoding.mockResolvedValue({ record_id: 1, row_version: 4 });
    const onSaved = vi.fn();
    show({ total: 1, lines: [line(1, { failureEffectId: 51 })] }, [P.IA_USE, P.OT_EDIT], onSaved);
    await openQueue();
    expect(screen.getByTestId("history-structure-save")).toBeDisabled();

    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("11"));
    expect(svc.proposeHistoryCoding).toHaveBeenCalledWith(expect.objectContaining({ recordId: 1 }));
    expect(field("detection").value).toBe("41");
    // No written cause: the AI's cause and mechanism are never filled; the stored effect stays.
    expect(field("cause").value).toBe("");
    expect(field("mechanism").value).toBe("");
    expect(field("effect").value).toBe("51");
    expect(screen.getAllByTestId("ai-suggestion-chip")).toHaveLength(2);
    expect(screen.getByText("history.structure.filled:2")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() => expect(svc.saveWoHistoryCoding).toHaveBeenCalledTimes(1));
    expect(svc.saveWoHistoryCoding).toHaveBeenCalledWith({
      record_id: 1,
      expected_row_version: 3,
      failure_mode_id: 11,
      failure_cause_id: null,
      failure_mechanism_id: null,
      detection_method_id: 41,
      failure_effect_id: 51,
    });
    // The line leaves the queue; with none left, the queue goes away.
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByTestId("history-structure-queue")).not.toBeInTheDocument(),
    );
  });

  it("lets the person change or clear a suggested value, which then loses its mark", async () => {
    svc.proposeHistoryCoding.mockResolvedValue(proposed());
    svc.saveWoHistoryCoding.mockResolvedValue({ record_id: 1, row_version: 4 });
    show({ total: 1, lines: [line(1)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("11"));

    fireEvent.change(field("mode"), { target: { value: "12" } });
    fireEvent.change(field("detection"), { target: { value: "" } });
    expect(screen.queryByTestId("ai-suggestion-chip")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() =>
      expect(svc.saveWoHistoryCoding).toHaveBeenCalledWith(
        expect.objectContaining({ failure_mode_id: 12, detection_method_id: null }),
      ),
    );
  });

  it("keeps a value the person chose while the proposal was being prepared", async () => {
    const answer = deferred<AiStructureOutcome>();
    svc.proposeHistoryCoding.mockReturnValue(answer.promise);
    show({ total: 1, lines: [line(1)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    expect(await screen.findByText("history.structure.working")).toBeInTheDocument();
    fireEvent.change(field("mode"), { target: { value: "15" } });

    await act(async () => answer.resolve(proposed()));
    await waitFor(() => expect(field("detection").value).toBe("41"));
    expect(field("mode").value).toBe("15");
    expect(screen.getAllByTestId("ai-suggestion-chip")).toHaveLength(1);
  });

  it("prepares the next line's proposal in the background, and applies it when the person gets there", async () => {
    svc.proposeHistoryCoding.mockImplementation(({ recordId }: { recordId: number }) =>
      Promise.resolve(proposed({ failureModeId: recordId * 100 })),
    );
    svc.saveWoHistoryCoding.mockResolvedValue({ record_id: 1, row_version: 4 });
    show({ total: 2, lines: [line(1), line(2)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("100"));
    // The next one is asked without a click.
    await waitFor(() => expect(svc.proposeHistoryCoding).toHaveBeenCalledTimes(2));
    expect(svc.proposeHistoryCoding.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ recordId: 2 }),
    );

    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() => expect(screen.getByText("OT-2")).toBeInTheDocument());
    expect(field("mode").value).toBe("200");
    expect(screen.getByText("history.structure.position")).toBeInTheDocument();
    expect(svc.proposeHistoryCoding).toHaveBeenCalledTimes(2);
  });

  it("shows a refusal and keeps the line when the save is refused", async () => {
    svc.proposeHistoryCoding.mockResolvedValue(proposed());
    svc.saveWoHistoryCoding.mockRejectedValue({
      code: "PERMISSION_DENIED",
      message: "Permission requise : ot.edit",
    });
    const onSaved = vi.fn();
    show({ total: 1, lines: [line(1)] }, [P.IA_USE, P.OT_EDIT], onSaved);
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("11"));
    fireEvent.click(screen.getByTestId("history-structure-save"));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    // The line is read again (its version may have changed).
    await waitFor(() => expect(svc.listHistoryToStructure).toHaveBeenCalledTimes(2));
    expect(screen.getByText("OT-1")).toBeInTheDocument();
    expect(field("mode").value).toBe("11");
  });

  it("reads the line again after a refused save, keeping the values on screen", async () => {
    svc.proposeHistoryCoding.mockResolvedValue(proposed());
    svc.saveWoHistoryCoding
      .mockRejectedValueOnce({
        code: "VALIDATION_FAILED",
        message: "GATE_RECORD_CHANGED_ELSEWHERE",
      })
      .mockResolvedValueOnce({ record_id: 1, row_version: 6 });
    const view = show({ total: 1, lines: [line(1)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("11"));
    // Changed elsewhere meanwhile: the reload brings version 5.
    svc.listHistoryToStructure.mockResolvedValue({ total: 1, lines: [line(1, { rowVersion: 5 })] });
    fireEvent.click(screen.getByTestId("history-structure-save"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(svc.listHistoryToStructure).toHaveBeenCalledTimes(2));
    expect(field("mode").value).toBe("11");

    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() => expect(svc.saveWoHistoryCoding).toHaveBeenCalledTimes(2));
    expect(svc.saveWoHistoryCoding).toHaveBeenLastCalledWith(
      expect.objectContaining({ record_id: 1, expected_row_version: 5, failure_mode_id: 11 }),
    );
    view.unmount();
  });

  it("stops the question of a saved line, so the next line can be asked", async () => {
    const first = deferred<AiStructureOutcome>();
    svc.proposeHistoryCoding
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(proposed({ failureModeId: 200 }));
    svc.saveWoHistoryCoding.mockResolvedValue({ record_id: 1, row_version: 4 });
    show({ total: 2, lines: [line(1), line(2)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(svc.proposeHistoryCoding).toHaveBeenCalledTimes(1));
    const requestId = (svc.proposeHistoryCoding.mock.calls[0]?.[0] as { requestId: string })
      .requestId;
    // The person codes line 1 without waiting for the AI.
    fireEvent.change(field("mode"), { target: { value: "15" } });
    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() => expect(svc.cancelAnswer).toHaveBeenCalledWith(requestId));
    // Line 2 is asked at once and filled; the late answer of line 1 is dropped.
    await waitFor(() => expect(field("mode").value).toBe("200"));
    expect(svc.proposeHistoryCoding.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ recordId: 2 }),
    );
    await act(async () => first.resolve({ status: "cancelled", proposal: null }));
    expect(field("mode").value).toBe("200");
  });

  it("shows Arrêter while the next line is prepared, and stops it", async () => {
    const ahead = deferred<AiStructureOutcome>();
    svc.proposeHistoryCoding.mockResolvedValueOnce(proposed()).mockReturnValueOnce(ahead.promise);
    show({ total: 2, lines: [line(1), line(2)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("11"));
    expect(await screen.findByText("history.structure.preparingNext")).toBeInTheDocument();
    fireEvent.click(screen.getByText("history.structure.stop"));
    const requestId = (svc.proposeHistoryCoding.mock.calls[1]?.[0] as { requestId: string })
      .requestId;
    expect(svc.cancelAnswer).toHaveBeenCalledWith(requestId);
    await act(async () => ahead.resolve({ status: "cancelled", proposal: null }));
    expect(svc.proposeHistoryCoding).toHaveBeenCalledTimes(2);
  });

  it("says when the AI found nothing, and when a proposal fails", async () => {
    svc.proposeHistoryCoding
      .mockResolvedValueOnce({ status: "nothingFound", proposal: null })
      .mockRejectedValueOnce({ code: "AI_ENGINE_FAILED", message: "The AI engine did not answer" });
    show({ total: 2, lines: [line(1), line(2)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    expect(await screen.findByText("history.structure.nothingFound")).toBeInTheDocument();
    expect(field("mode").value).toBe("");

    fireEvent.click(screen.getByText("history.structure.skip"));
    await waitFor(() => expect(screen.getByText("OT-2")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("status").textContent).not.toBe(""));
    expect(field("mode").value).toBe("");
  });

  it("stops the proposal with Arrêter and when the person leaves the page", async () => {
    const first = deferred<AiStructureOutcome>();
    svc.proposeHistoryCoding.mockReturnValueOnce(first.promise);
    const view = show({ total: 2, lines: [line(1), line(2)] });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    fireEvent.click(await screen.findByText("history.structure.stop"));
    const requestId = (svc.proposeHistoryCoding.mock.calls[0]?.[0] as { requestId: string })
      .requestId;
    expect(svc.cancelAnswer).toHaveBeenCalledWith(requestId);

    // The engine answers "cancelled": nothing is filled and no next question starts.
    await act(async () => first.resolve({ status: "cancelled", proposal: null }));
    expect(await screen.findByTestId("history-structure-propose")).toBeEnabled();
    expect(field("mode").value).toBe("");
    expect(svc.proposeHistoryCoding).toHaveBeenCalledTimes(1);

    // Asked again, then the page is left while it is being prepared.
    const second = deferred<AiStructureOutcome>();
    svc.proposeHistoryCoding.mockReturnValueOnce(second.promise);
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(svc.proposeHistoryCoding).toHaveBeenCalledTimes(2));
    const again = (svc.proposeHistoryCoding.mock.calls[1]?.[0] as { requestId: string }).requestId;
    view.unmount();
    expect(svc.cancelAnswer).toHaveBeenCalledWith(again);
  });

  it("reads the next lines once the loaded ones are saved, without looping on an empty answer", async () => {
    svc.saveWoHistoryCoding.mockResolvedValue({ record_id: 1, row_version: 4 });
    show({ total: 2, lines: [line(1)] });
    await openQueue();
    fireEvent.change(field("mode"), { target: { value: "15" } });
    // The server answers an empty page although it still counts one line.
    svc.listHistoryToStructure.mockResolvedValue({ total: 1, lines: [] });
    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() => expect(svc.listHistoryToStructure).toHaveBeenCalledTimes(2));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(svc.listHistoryToStructure).toHaveBeenCalledTimes(2);
  });

  it("codes a closed work order: the cause only from its written cause, confirmed, saved after the close", async () => {
    svc.proposeHistoryCoding.mockResolvedValue(proposed({ failureEffectId: 51 }));
    svc.completeClosedWoCoding.mockResolvedValue({ wo_id: 1, wo_row_version: 8 });
    const wo = line(1, {
      kind: "workOrder",
      reference: "OT-2026-0318",
      rowVersion: 7,
      writtenCause: "Graissage non fait",
    });
    // An imported record with the same id stays a line of its own.
    show({ total: 2, lines: [wo, line(1)] });
    await openQueue();
    expect(screen.getByText("history.structure.kindWorkOrder")).toBeInTheDocument();
    expect(screen.getByText("Graissage non fait")).toBeInTheDocument();
    expect(screen.getByText("history.structure.closedNote")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("11"));
    expect(svc.proposeHistoryCoding).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "workOrder", recordId: 1 }),
    );
    // A written cause: the cause and mechanism are filled, each to confirm before saving.
    expect(field("cause").value).toBe("21");
    expect(field("mechanism").value).toBe("31");
    expect(screen.getAllByTestId("ai-suggestion-confirm")).toHaveLength(2);
    expect(screen.getByTestId("history-structure-save")).toBeDisabled();
    expect(screen.getByText("history.structure.confirmFirst")).toBeInTheDocument();
    for (const button of screen.getAllByTestId("ai-suggestion-confirm")) fireEvent.click(button);
    expect(screen.getByTestId("history-structure-save")).toBeEnabled();

    fireEvent.click(screen.getByTestId("history-structure-save"));
    await waitFor(() => expect(svc.completeClosedWoCoding).toHaveBeenCalledTimes(1));
    expect(svc.completeClosedWoCoding).toHaveBeenCalledWith({
      wo_id: 1,
      expected_row_version: 7,
      failure_mode_id: 11,
      failure_cause_id: 21,
      failure_mechanism_id: 31,
      detection_method_id: 41,
      failure_effect_id: 51,
    });
    expect(svc.saveWoHistoryCoding).not.toHaveBeenCalled();
    // Only the work order leaves: the imported record with the same id is now shown.
    await waitFor(() =>
      expect(screen.getByText("history.structure.kindRecord")).toBeInTheDocument(),
    );
    expect(screen.getByText("history.structure.count:1")).toBeInTheDocument();
  });

  it("keeps the cause and mechanism empty and locked after cause non déterminée", async () => {
    svc.proposeHistoryCoding.mockResolvedValue(proposed());
    show({
      total: 1,
      lines: [line(2, { kind: "workOrder", writtenCause: "Inconnue", causeNotDetermined: true })],
    });
    await openQueue();
    fireEvent.click(screen.getByTestId("history-structure-propose"));
    await waitFor(() => expect(field("mode").value).toBe("11"));
    expect(field("cause").value).toBe("");
    expect(field("mechanism").value).toBe("");
    expect(field("cause")).toBeDisabled();
    expect(field("mechanism")).toBeDisabled();
    expect(field("mode")).toBeEnabled();
    expect(screen.getAllByText("history.structure.lockedByCauseNd")).toHaveLength(2);
    expect(screen.queryByTestId("ai-suggestion-confirm")).not.toBeInTheDocument();
    expect(screen.getByTestId("history-structure-save")).toBeEnabled();
  });
});
