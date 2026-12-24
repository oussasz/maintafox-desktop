import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GuidedTour } from "../GuidedTour";
import type { GuidedTourDefinition } from "../tours";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const TOUR: GuidedTourDefinition = { id: "equipment", navKey: "equipment", stops: ["a", "b", "c"] };

function screenWith(...marks: string[]) {
  const page = document.createElement("main");
  page.innerHTML = marks.map((m) => `<button data-guide="${m}">${m}</button>`).join("");
  document.body.append(page);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 80, 34),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.querySelectorAll("main").forEach((m) => m.remove());
});

function start(from: string | null = null) {
  const on = { onStop: vi.fn(), onLeave: vi.fn(), onDone: vi.fn() };
  render(<GuidedTour tour={TOUR} from={from} {...on} />);
  return on;
}

const title = (stop: string) => screen.queryByText(`tours.equipment.${stop}.title`);
const key = (k: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k });

describe("a guided tour", () => {
  it("goes through its stops, tells which one is shown, and ends", () => {
    screenWith("a", "b", "c");
    const on = start();
    expect(title("a")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "tour.next" }));
    expect(title("b")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "tour.back" }));
    expect(title("a")).toBeInTheDocument();
    key("ArrowRight");
    key("ArrowRight");
    expect(on.onStop.mock.calls.map((c) => c[0] as string)).toEqual(["a", "b", "a", "b", "c"]);
    fireEvent.click(screen.getByRole("button", { name: "tour.finish" }));
    expect(on.onDone).toHaveBeenCalledOnce();
    expect(on.onLeave).not.toHaveBeenCalled();
  });

  it("can be left at every stop, by the button and by Escape", () => {
    screenWith("a", "b", "c");
    const on = start();
    for (const stop of ["a", "b", "c"]) {
      expect(title(stop)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "tour.skip" }));
      key("Escape");
      if (stop !== "c") key("ArrowRight");
    }
    expect(on.onLeave).toHaveBeenCalledTimes(6);
  });

  it("goes on from the stop it was left at, or from the first when that one is gone", () => {
    screenWith("a", "b", "c");
    start("b");
    expect(title("b")).toBeInTheDocument();
  });

  it("leaves out a stop whose target is not on screen", () => {
    screenWith("a", "c");
    const on = start("b");
    expect(title("a")).toBeInTheDocument();
    key("ArrowRight");
    expect(title("c")).toBeInTheDocument();
    expect(on.onStop.mock.calls.map((c) => c[0] as string)).toEqual(["a", "c"]);
  });

  it("dims nothing and leaves when none of its targets is on screen", () => {
    screenWith();
    const on = start();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(on.onLeave).toHaveBeenCalledOnce();
  });

  it("moves on when what it points at goes away, and leaves when nothing is left", () => {
    screenWith("a", "b");
    const on = start();
    document.querySelector('[data-guide="a"]')?.remove();
    act(() => void vi.advanceTimersByTime(250));
    expect(title("b")).toBeInTheDocument();
    document.querySelector('[data-guide="b"]')?.remove();
    act(() => void vi.advanceTimersByTime(250));
    expect(on.onLeave).toHaveBeenCalled();
  });

  it("gives the keyboard back to where it was", () => {
    screenWith("a", "b", "c");
    const button = document.querySelector<HTMLElement>('[data-guide="c"]');
    button?.focus();
    const { unmount } = render(
      <GuidedTour tour={TOUR} onStop={vi.fn()} onLeave={vi.fn()} onDone={vi.fn()} />,
    );
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    unmount();
    expect(document.activeElement).toBe(button);
  });
});
