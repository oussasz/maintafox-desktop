/**
 * "IA" in a long text field (owner decision 2026-12-09): only on what the person wrote; the
 * proposal replaces the field's text only when the person accepts it; nothing else is written.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fieldAssistState, hasAssistableText } from "@/components/ai/field-assist";
import { Textarea } from "@/components/ui/textarea";
import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import type { AiStatus } from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));

const svc = vi.hoisted(() => ({ assistText: vi.fn(), cancelAnswer: vi.fn() }));
vi.mock("@/services/ai-service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...svc,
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

function permissions(granted: PermissionName[]): PermissionContextValue {
  return { can: (p: PermissionName) => granted.includes(p) } as unknown as PermissionContextValue;
}

function Field({ initial, onSaved }: { initial: string; onSaved?: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Textarea
        aiAssist
        aria-label="note"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="button" onClick={() => onSaved?.(value)}>
        save
      </button>
    </>
  );
}

function renderField(initial: string, granted: PermissionName[] = [P.IA_USE]) {
  const saved = vi.fn();
  render(
    <PermissionContext.Provider value={permissions(granted)}>
      <Field initial={initial} onSaved={saved} />
    </PermissionContext.Provider>,
  );
  return saved;
}

function openMenu() {
  const trigger = screen.getByTestId("ai-field-assist");
  fireEvent.keyDown(trigger, { key: "Enter" });
}

beforeEach(() => {
  svc.assistText.mockReset();
  svc.cancelAnswer.mockReset().mockResolvedValue(undefined);
  useAiStore.setState({ status: STATUS, engine: "off" });
});

describe("fieldAssistState", () => {
  it("is ready only for an installed model and the right to use it", () => {
    expect(fieldAssistState(null, true, true)).toBe("hidden");
    expect(fieldAssistState(STATUS, true, false)).toBe("ready");
    expect(fieldAssistState(STATUS, false, false)).toBe("hidden");
    const notInstalled = { ...STATUS, ready: false, installedModelId: null };
    expect(fieldAssistState(notInstalled, true, true)).toBe("install");
    expect(fieldAssistState(notInstalled, true, false)).toBe("unavailable");
    expect(fieldAssistState({ ...notInstalled, supported: false }, true, true)).toBe("hidden");
  });

  it("needs text the person wrote", () => {
    expect(hasAssistableText("  ")).toBe(false);
    expect(hasAssistableText("ok")).toBe(false);
    expect(hasAssistableText("fuite")).toBe(true);
  });
});

describe("Textarea aiAssist", () => {
  it("shows nothing outside the signed-in shell or without a status", () => {
    useAiStore.setState({ status: null, engine: "off" });
    renderField("fuite au joint");
    expect(screen.queryByTestId("ai-field-assist")).toBeNull();
    expect(screen.getByLabelText("note")).toBeInTheDocument();
  });

  it("offers nothing on an empty field", async () => {
    renderField("");
    openMenu();
    expect(await screen.findByText("field.writeFirst")).toBeInTheDocument();
    expect(screen.queryByTestId("ai-field-assist-correct")).toBeNull();
    expect(svc.assistText).not.toHaveBeenCalled();
  });

  it("replaces the text only when the proposal is accepted", async () => {
    svc.assistText.mockResolvedValue({ status: "proposed", proposal: "Fuite au joint." });
    const saved = renderField("fuite au jont");
    openMenu();
    fireEvent.click(await screen.findByTestId("ai-field-assist-correct"));
    expect(await screen.findByTestId("ai-field-proposal")).toHaveTextContent("Fuite au joint.");
    expect(svc.assistText).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "correct", text: "fuite au jont", language: "fr" }),
    );
    // Not in the field until accepted.
    expect(screen.getByLabelText("note")).toHaveValue("fuite au jont");
    fireEvent.click(screen.getByText("field.accept"));
    expect(screen.getByLabelText("note")).toHaveValue("Fuite au joint.");
    // The form's own state follows (the person then saves as usual).
    fireEvent.click(screen.getByText("save"));
    expect(saved).toHaveBeenCalledWith("Fuite au joint.");
  });

  it("leaves the text as it is when the proposal is refused", async () => {
    svc.assistText.mockResolvedValue({
      status: "proposed",
      proposal: "fuite au jont\n[à préciser : cause de la fuite]",
    });
    renderField("fuite au jont");
    openMenu();
    fireEvent.click(await screen.findByTestId("ai-field-assist-complete"));
    await screen.findByTestId("ai-field-proposal");
    fireEvent.click(screen.getByText("field.refuse"));
    expect(screen.queryByTestId("ai-field-proposal")).toBeNull();
    expect(screen.getByLabelText("note")).toHaveValue("fuite au jont");
  });

  it("does not apply a proposal after the person typed meanwhile", async () => {
    svc.assistText.mockResolvedValue({ status: "proposed", proposal: "Fuite au joint." });
    renderField("fuite au jont");
    openMenu();
    fireEvent.click(await screen.findByTestId("ai-field-assist-correct"));
    await screen.findByTestId("ai-field-proposal");
    fireEvent.change(screen.getByLabelText("note"), { target: { value: "fuite au jont, P-101" } });
    fireEvent.click(screen.getByText("field.accept"));
    expect(screen.getByLabelText("note")).toHaveValue("fuite au jont, P-101");
    expect(screen.getByRole("status")).toHaveTextContent("field.changed");
  });

  it("says so when the proposal was dropped for changing the facts", async () => {
    svc.assistText.mockResolvedValue({ status: "rejected", proposal: null });
    renderField("fuite au jont");
    openMenu();
    fireEvent.click(await screen.findByTestId("ai-field-assist-rephrase"));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("field.rejected"));
    expect(screen.getByLabelText("note")).toHaveValue("fuite au jont");
  });

  it("does not push a proposal past the field's length limit", async () => {
    svc.assistText.mockResolvedValue({ status: "proposed", proposal: "x".repeat(30) });
    render(
      <PermissionContext.Provider value={permissions([P.IA_USE])}>
        <Textarea aiAssist aria-label="note" maxLength={20} defaultValue="fuite au jont" />
      </PermissionContext.Provider>,
    );
    openMenu();
    fireEvent.click(await screen.findByTestId("ai-field-assist-rephrase"));
    await screen.findByTestId("ai-field-proposal");
    fireEvent.click(screen.getByText("field.accept"));
    expect(screen.getByLabelText("note")).toHaveValue("fuite au jont");
    expect(screen.getByRole("status")).toHaveTextContent("field.tooLong");
  });

  it("keeps the same field when the AI becomes ready (no remount)", () => {
    useAiStore.setState({ status: null, engine: "off" });
    renderField("fuite au jont");
    const before = screen.getByLabelText("note");
    act(() => useAiStore.setState({ status: STATUS }));
    expect(screen.getByLabelText("note")).toBe(before);
    expect(screen.getByTestId("ai-field-assist")).toBeInTheDocument();
  });

  it("is greyed, not usable, while the model is not installed", () => {
    useAiStore.setState({ status: { ...STATUS, ready: false, installedModelId: null } });
    renderField("fuite au jont", [P.IA_USE, P.IA_MANAGE]);
    const mark = screen.getByTestId("ai-field-assist");
    expect(mark).toHaveAttribute("title", "field.install");
    act(() => {
      fireEvent.keyDown(mark, { key: "Enter" });
    });
    expect(screen.queryByText("field.correct")).toBeNull();
  });
});
