import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MessagingSettingsPanel } from "../MessagingSettingsPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) =>
      o && "conversations" in o ? `${key}:${o["conversations"]}/${o["messages"]}` : key,
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));
const stepUp = vi.hoisted(() => ({ withStepUp: vi.fn(async (a: () => Promise<unknown>) => a()) }));
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({ withStepUp: stepUp.withStepUp, StepUpDialogElement: null }),
  isStepUpCancelled: () => false,
}));
const svc = vi.hoisted(() => ({
  getMessageRetention: vi.fn(),
  previewMessageRetention: vi.fn(),
  setMessageRetention: vi.fn(),
}));
vi.mock("@/services/messaging-service", () => svc);
vi.mock("@/lib/app-error", () => ({ describeAppError: () => ({ title: "generic" }) }));

const range = { min_years: 1, max_years: 10, default_years: 3 };

describe("MessagingSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.getMessageRetention.mockResolvedValue({ retention_years: 3, ...range });
    svc.previewMessageRetention.mockResolvedValue({
      retention_years: 2,
      conversations_removed: 12,
      messages_removed: 40,
      cutoff: "2024-12-09T00:00:00Z",
    });
    svc.setMessageRetention.mockResolvedValue({ retention_years: 2, ...range });
  });

  it("shows the preview of the change before anything is saved", async () => {
    render(<MessagingSettingsPanel />);
    const input = await screen.findByLabelText("retention.years");
    fireEvent.change(input, { target: { value: "2" } });
    expect(await screen.findByText("retention.previewResult:12/40")).toBeInTheDocument();
    expect(svc.previewMessageRetention).toHaveBeenCalledWith(2);
    expect(svc.setMessageRetention).not.toHaveBeenCalled();
  });

  it("saves through the step-up wrapper", async () => {
    render(<MessagingSettingsPanel />);
    fireEvent.change(await screen.findByLabelText("retention.years"), { target: { value: "2" } });
    await screen.findByText("retention.previewResult:12/40");
    fireEvent.click(screen.getByRole("button", { name: "retention.save" }));
    await waitFor(() => expect(svc.setMessageRetention).toHaveBeenCalledWith(2));
    expect(stepUp.withStepUp).toHaveBeenCalledTimes(1);
  });

  it("keeps save disabled while the period is unchanged or out of range", async () => {
    render(<MessagingSettingsPanel />);
    const input = await screen.findByLabelText("retention.years");
    const save = screen.getByRole("button", { name: "retention.save" });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: "11" } });
    expect(save).toBeDisabled();
  });
});
