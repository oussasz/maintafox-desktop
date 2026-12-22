/**
 * Each assistant is asked with its own exchanges only, while the page keeps showing both.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { AssistantPage } from "@/pages/AssistantPage";

const askAssistant = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));
vi.mock("@/services/ai-service", () => ({
  askAssistant,
  cancelAnswer: vi.fn(),
  warmUpAssistant: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/wo-service", () => ({
  getWo: vi.fn(),
  listWos: vi.fn(),
  listWorkOrderTypes: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/store/ai-store", () => ({
  useAiStore: (select: (s: object) => unknown) =>
    select({ status: { ready: true }, engine: "ready" }),
}));
vi.mock("@/components/assets/AssetPicker", () => ({ AssetPicker: () => null }));

// jsdom has no scrolling.
HTMLElement.prototype.scrollTo = vi.fn();

async function ask(question: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "chat.inputLabel" }), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole("button", { name: "chat.send" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "chat.stop" })).toBeNull());
}

describe("AssistantPage history", () => {
  it("does not give Marko what Dalil was asked and answered", async () => {
    askAssistant.mockImplementation(({ persona }: { persona: string }) =>
      Promise.resolve({
        gate: "maintenance",
        answer: `RESUME: ${persona}`,
        items: [{ kind: "summary", text: `answer of ${persona}`, sources: [] }],
        cards: [],
        cancelled: false,
      }),
    );
    render(
      <MemoryRouter>
        <AssistantPage />
      </MemoryRouter>,
    );
    await ask("question dalil");
    // Radix tabs select on mouse down.
    fireEvent.mouseDown(screen.getByRole("tab", { name: /persona\.marko\.name/ }));
    await ask("question marko");

    expect(askAssistant.mock.lastCall?.[0]).toMatchObject({
      persona: "marko",
      messages: [{ role: "user", content: "question marko" }],
    });
    expect(askAssistant.mock.lastCall?.[0].messages).toHaveLength(1);
    expect(screen.getByText("answer of dalil")).toBeInTheDocument();
  });
});
