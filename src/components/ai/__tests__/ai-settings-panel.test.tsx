/**
 * Settings › Assistant IA: the hardware check and models are shown; a download runs under
 * step-up and the returned status replaces the shown one; a pause is not shown as an error.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AiSettingsPanel } from "@/components/ai/AiSettingsPanel";
import type { AiStatus } from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));

const svc = vi.hoisted(() => ({
  getAiStatus: vi.fn(),
  downloadModel: vi.fn(),
  importModel: vi.fn(),
  cancelTransfer: vi.fn(),
  removeModel: vi.fn(),
  setAiEnabled: vi.fn(),
}));
vi.mock("@/services/ai-service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...svc,
}));

const stepUp = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({
    withStepUp: <T,>(action: () => Promise<T>) => {
      stepUp.calls += 1;
      return action();
    },
    StepUpDialogElement: null,
  }),
}));

const MODEL = {
  id: "standard",
  label: "Maintafox IA Standard",
  sizeBytes: 3032091584,
  minTotalRamGb: 12,
  needFreeRamGb: 4.5,
  contextTokens: 8192,
  installed: false,
  partialBytes: 0,
};

const STATUS: AiStatus = {
  supported: true,
  totalRamGb: 16,
  availableRamGb: 8,
  engineBundled: true,
  recommendedModelId: MODEL.id,
  installedModelId: null,
  enabled: true,
  ready: false,
  engine: "off",
  transferRunning: false,
  models: [MODEL],
};

beforeEach(() => {
  Object.values(svc).forEach((f) => f.mockReset());
  stepUp.calls = 0;
  svc.getAiStatus.mockResolvedValue(STATUS);
  useAiStore.setState({ status: null, engine: "off" });
});

describe("AiSettingsPanel", () => {
  it("offers Pause for a download started before the page was left", async () => {
    useAiStore.setState({ status: { ...STATUS, transferRunning: true }, engine: "off" });
    svc.getAiStatus.mockResolvedValue({ ...STATUS, transferRunning: true });
    svc.cancelTransfer.mockResolvedValue(undefined);
    render(<AiSettingsPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /settings.pause/ }));
    expect(svc.cancelTransfer).toHaveBeenCalled();
  });

  it("shows the PC check and the recommended model", async () => {
    render(<AiSettingsPanel />);
    expect(await screen.findByText("settings.pcOk")).toBeInTheDocument();
    // White label: the model is named from our own id, never from an upstream name.
    expect(screen.getByText("settings.model.standard")).toBeInTheDocument();
    expect(screen.getByText("settings.recommended")).toBeInTheDocument();
    expect(screen.queryByText("settings.enabled")).not.toBeInTheDocument();
  });

  it("downloads under step-up and shows the installed model", async () => {
    svc.downloadModel.mockResolvedValue({
      ...STATUS,
      installedModelId: MODEL.id,
      ready: true,
      models: [{ ...MODEL, installed: true }],
    });
    render(<AiSettingsPanel />);
    fireEvent.click(await screen.findByText("settings.download"));
    await waitFor(() => expect(screen.getByText("settings.installed")).toBeInTheDocument());
    expect(svc.downloadModel).toHaveBeenCalledWith(MODEL.id, expect.any(Function));
    expect(stepUp.calls).toBe(1);
    expect(screen.getByText("settings.enabled")).toBeInTheDocument();
  });

  it("does not show a pause as an error", async () => {
    svc.downloadModel.mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "paused",
      details: [{ code: "AI_DOWNLOAD_CANCELLED", message: "cancelled", severity: "error" }],
    });
    render(<AiSettingsPanel />);
    fireEvent.click(await screen.findByText("settings.download"));
    await waitFor(() => expect(svc.getAiStatus).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
