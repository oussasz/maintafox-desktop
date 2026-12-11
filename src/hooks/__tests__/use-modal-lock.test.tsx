import { act, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";

import { useModalLock } from "@/hooks/use-modal-lock";
import { isBlockingGateActive } from "@/lib/blocking-gate";

function Overlay({ open, label, empty }: { open: boolean; label: string; empty?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useModalLock(ref, open);
  if (!open) return null;
  return createPortal(
    <div ref={ref} tabIndex={-1} aria-modal="true" data-testid={label}>
      {empty ? null : (
        <>
          <button type="button">{`${label} first`}</button>
          <button type="button" disabled>
            {`${label} disabled`}
          </button>
          <button type="button" style={{ display: "none" }}>
            {`${label} hidden`}
          </button>
          <button type="button">{`${label} last`}</button>
        </>
      )}
    </div>,
    document.body,
  );
}

afterEach(() => {
  for (const el of Array.from(document.body.querySelectorAll("[data-extra]"))) el.remove();
});

describe("useModalLock", () => {
  it("focuses the overlay itself when it holds nothing focusable, and Tab stays on it", () => {
    const { getByTestId } = render(<Overlay open label="a" empty />);
    const root = getByTestId("a");
    expect(document.activeElement).toBe(root);
    expect(fireEvent.keyDown(root, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(root);
  });

  it("skips disabled and hidden elements when cycling", () => {
    const { getByText } = render(<Overlay open label="a" />);
    const first = getByText("a first");
    const last = getByText("a last");
    first.focus();
    fireEvent.keyDown(first, { key: "Tab" });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
  });

  it("holds document shortcuts off while open and restores the previous gate state", () => {
    const { rerender } = render(<Overlay open label="a" />);
    expect(isBlockingGateActive()).toBe(true);
    rerender(<Overlay open={false} label="a" />);
    expect(isBlockingGateActive()).toBe(false);
  });

  it("shares a node between two holders: it stays inert until both close", () => {
    const app = document.createElement("div");
    app.setAttribute("data-extra", "");
    document.body.append(app);
    const one = render(<Overlay open label="a" />);
    const two = render(<Overlay open label="b" />);
    expect(app).toHaveAttribute("inert");
    two.rerender(<Overlay open={false} label="b" />);
    expect(app).toHaveAttribute("inert");
    one.rerender(<Overlay open={false} label="a" />);
    expect(app.hasAttribute("inert")).toBe(false);
    expect(app.hasAttribute("aria-hidden")).toBe(false);
  });

  it("keeps the app inert while another modal screen is still on top, until it goes", async () => {
    const app = document.createElement("div");
    app.setAttribute("data-extra", "");
    document.body.append(app);
    const { rerender } = render(<Overlay open label="a" />);
    // A screen that opened on top later (like the update lock): it leaves inert nodes alone.
    const other = document.createElement("div");
    other.setAttribute("data-extra", "");
    other.setAttribute("aria-modal", "true");
    document.body.append(other);
    await act(async () => {}); // let the observer run
    expect(other.hasAttribute("inert")).toBe(false);

    rerender(<Overlay open={false} label="a" />);
    expect(app).toHaveAttribute("inert");

    await act(async () => {
      other.remove();
    });
    expect(app.hasAttribute("inert")).toBe(false);
  });

  it("puts back inert / aria-hidden someone else removes while open, and clears them on close", async () => {
    const app = document.createElement("div");
    app.setAttribute("data-extra", "");
    // Already inert from another screen (like the update lock) when the overlay opens.
    app.setAttribute("inert", "");
    document.body.append(app);
    const { rerender } = render(<Overlay open label="a" />);
    expect(app).toHaveAttribute("aria-hidden", "true");

    // The other screen closes and clears what it set: the overlay is still open.
    await act(async () => {
      app.removeAttribute("inert");
      app.removeAttribute("aria-hidden");
    });
    expect(app).toHaveAttribute("inert");
    expect(app).toHaveAttribute("aria-hidden", "true");

    // Both released: nothing left behind, and no fight over the attributes.
    rerender(<Overlay open={false} label="a" />);
    await act(async () => {});
    expect(app.hasAttribute("inert")).toBe(false);
    expect(app.hasAttribute("aria-hidden")).toBe(false);
  });

  it("keeps a node inert another holder set while that holder is still open", async () => {
    const app = document.createElement("div");
    app.setAttribute("data-extra", "");
    app.setAttribute("inert", "");
    document.body.append(app);
    const { rerender } = render(<Overlay open label="a" />);
    rerender(<Overlay open={false} label="a" />);
    await act(async () => {});
    // The other holder (still open) set it, so it stays.
    expect(app).toHaveAttribute("inert");
    app.removeAttribute("inert");
  });

  it("makes a modal screen already on the page when it opens inert, and restores it", () => {
    const screenBelow = document.createElement("div");
    screenBelow.setAttribute("data-extra", "");
    screenBelow.setAttribute("aria-modal", "true");
    document.body.append(screenBelow);
    const { rerender } = render(<Overlay open label="a" />);
    expect(screenBelow).toHaveAttribute("inert");
    expect(screenBelow).toHaveAttribute("aria-hidden", "true");
    rerender(<Overlay open={false} label="a" />);
    expect(screenBelow.hasAttribute("inert")).toBe(false);
    expect(screenBelow.hasAttribute("aria-hidden")).toBe(false);
  });

  it("keeps keys typed in the overlay from every listener of the app behind it", () => {
    const seen: string[] = [];
    // Registered before the overlay opens, like Radix's Escape handler (document capture).
    const onDocCapture = (e: KeyboardEvent) => seen.push(`doc-capture:${e.key}`);
    const onWindow = (e: KeyboardEvent) => seen.push(`window:${e.key}`);
    document.addEventListener("keydown", onDocCapture, true);
    window.addEventListener("keydown", onWindow);
    try {
      const { getByText, rerender } = render(<Overlay open label="a" />);
      const first = getByText("a first");
      first.focus();
      const escapeNotPrevented = fireEvent.keyDown(first, { key: "Escape" });
      expect(escapeNotPrevented).toBe(true); // propagation stops, the default action does not
      const letter = fireEvent.keyDown(first, { key: "a" });
      expect(letter).toBe(true);
      expect(seen).toEqual([]);

      rerender(<Overlay open={false} label="a" />);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(seen).toEqual(["doc-capture:Escape", "window:Escape"]);
    } finally {
      document.removeEventListener("keydown", onDocCapture, true);
      window.removeEventListener("keydown", onWindow);
    }
  });
});
