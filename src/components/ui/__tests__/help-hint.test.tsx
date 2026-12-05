/**
 * HelpHint: the "?" that keeps an explanation off the screen (owner rule "moins de texte").
 * It must open on hover, keyboard focus and click, close on Escape, and describe its button.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HelpHint } from "@/components/ui/help-hint";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: { label?: string }) =>
      key === "ds.help.open" ? `Aide : ${o?.label ?? ""}` : key,
  }),
}));

function renderHint() {
  return render(
    <div>
      <HelpHint label="Méthode et hypothèses">Bornes à 90 % par la matrice de Fisher.</HelpHint>
      <button type="button">Ailleurs</button>
    </div>,
  );
}

describe("HelpHint", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names its button after what it explains and starts closed", () => {
    renderHint();
    expect(screen.getByRole("button", { name: "Aide : Méthode et hypothèses" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText(/matrice de Fisher/)).not.toBeInTheDocument();
  });

  it("opens on keyboard focus, describes the button, and closes on Escape", () => {
    renderHint();
    const button = screen.getByRole("button", { name: /Aide/ });
    act(() => button.focus());
    const text = screen.getByText(/matrice de Fisher/);
    expect(text).toBeInTheDocument();
    const describedBy = button.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")).toHaveTextContent(/matrice de Fisher/);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByText(/matrice de Fisher/)).not.toBeInTheDocument();
    expect(button).not.toHaveAttribute("aria-describedby");
  });

  it("opens after a short hover and closes when the pointer leaves", () => {
    renderHint();
    const button = screen.getByRole("button", { name: /Aide/ });
    fireEvent.mouseEnter(button);
    expect(screen.queryByText(/matrice de Fisher/)).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText(/matrice de Fisher/)).toBeInTheDocument();
    fireEvent.mouseLeave(button);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByText(/matrice de Fisher/)).not.toBeInTheDocument();
  });

  it("stays open after a click until clicked again or dismissed", () => {
    renderHint();
    const button = screen.getByRole("button", { name: /Aide/ });
    fireEvent.click(button);
    expect(screen.getByText(/matrice de Fisher/)).toBeInTheDocument();
    // Pinned: leaving with the pointer keeps it.
    fireEvent.mouseLeave(button);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText(/matrice de Fisher/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.queryByText(/matrice de Fisher/)).not.toBeInTheDocument();
  });

  it("pins a help already shown by focus on the first click instead of closing it", () => {
    renderHint();
    const button = screen.getByRole("button", { name: /Aide/ });
    act(() => button.focus());
    fireEvent.click(button);
    expect(screen.getByText(/matrice de Fisher/)).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("button", { name: "Ailleurs" }));
    expect(screen.queryByText(/matrice de Fisher/)).not.toBeInTheDocument();
  });
});
