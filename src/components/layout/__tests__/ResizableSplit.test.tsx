/**
 * The shared list | detail split: separator semantics, keyboard resize inside both minimums, width
 * kept per screen, double click back to the default, and the first side alone without a second.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ResizableSplit } from "../ResizableSplit";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

const WIDTH = 1000;

beforeEach(() => {
  window.localStorage.clear();
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return WIDTH;
    },
  });
});

function setup(props: Partial<React.ComponentProps<typeof ResizableSplit>> = {}) {
  render(
    <ResizableSplit
      storageKey="test.screen"
      start={<div>list</div>}
      end={<div>detail</div>}
      {...props}
    />,
  );
  return screen.getByRole("separator");
}

describe("ResizableSplit", () => {
  it("shows a keyboard-focusable vertical separator between the two sides", () => {
    const sep = setup();
    expect(sep).toHaveAttribute("aria-orientation", "vertical");
    expect(sep).toHaveAttribute("tabindex", "0");
    expect(sep).toHaveAttribute("aria-valuenow", "55");
    expect(screen.getByText("list")).toBeInTheDocument();
    expect(screen.getByText("detail")).toBeInTheDocument();
  });

  it("moves with the arrow keys, never past either minimum, and keeps the width", () => {
    const sep = setup({ minStart: 400, minEnd: 300 });
    fireEvent.keyDown(sep, { key: "ArrowLeft", shiftKey: true });
    expect(Number(sep.getAttribute("aria-valuenow"))).toBeLessThan(55);
    fireEvent.keyDown(sep, { key: "Home" });
    expect(sep).toHaveAttribute("aria-valuenow", "40");
    fireEvent.keyDown(sep, { key: "ArrowLeft" });
    expect(sep).toHaveAttribute("aria-valuenow", "40");
    fireEvent.keyDown(sep, { key: "End" });
    expect(sep).toHaveAttribute("aria-valuenow", "70");
    fireEvent.keyDown(sep, { key: "ArrowRight", shiftKey: true });
    expect(sep).toHaveAttribute("aria-valuenow", "70");
    expect(Number(window.localStorage.getItem("maintafox:split:test.screen"))).toBeCloseTo(0.7);
  });

  it("restores the width kept for this screen", () => {
    window.localStorage.setItem("maintafox:split:test.screen", "0.4");
    const sep = setup();
    expect(sep).toHaveAttribute("aria-valuenow", "40");
  });

  it("goes back to the default on double click and Enter, and forgets the kept width", () => {
    window.localStorage.setItem("maintafox:split:test.screen", "0.4");
    const sep = setup({ defaultShare: 0.6 });
    fireEvent.doubleClick(sep);
    expect(sep).toHaveAttribute("aria-valuenow", "60");
    expect(window.localStorage.getItem("maintafox:split:test.screen")).toBeNull();
    fireEvent.keyDown(sep, { key: "Home" });
    fireEvent.keyDown(sep, { key: "Enter" });
    expect(sep).toHaveAttribute("aria-valuenow", "60");
  });

  it("gives the first side the whole width when there is no second side", () => {
    render(<ResizableSplit storageKey="test.alone" start={<div>list</div>} end={null} />);
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByText("list")).toBeInTheDocument();
  });
});
