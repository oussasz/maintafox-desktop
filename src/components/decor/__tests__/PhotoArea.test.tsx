import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PhotoBackground } from "../PhotoArea";

describe("photo behind a navy area", () => {
  it("is decoration, faint, shown once loaded", () => {
    const first = render(<PhotoBackground photo="hall" />);
    const img = () => screen.getByTestId("photo-hall");
    expect(img()).toHaveAttribute("aria-hidden", "true");
    expect(img()).toHaveAttribute("alt", "");
    expect(img()).toHaveClass("pointer-events-none", "forced-colors:hidden", "opacity-0");
    // Missing file: nothing changes, the area stays plain navy.
    fireEvent.error(img());
    expect(img()).toHaveClass("opacity-0");
    fireEvent.load(img());
    expect(img()).toHaveClass("opacity-[0.18]");
    // The same photo again in this window: no second fade.
    first.unmount();
    render(<PhotoBackground photo="hall" />);
    expect(img()).toHaveClass("opacity-[0.18]");
  });
});
