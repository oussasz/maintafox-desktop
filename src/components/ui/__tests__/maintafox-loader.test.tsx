import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mountMock = vi.hoisted(() => vi.fn(() => ({ destroy: vi.fn() })));
vi.mock("@/lib/maintafox-loader/engine", () => ({ mount: mountMock }));

import { BusyPanel, LoadingScreen, MaintafoxLoader, PageLoader } from "../maintafox-loader";

beforeAll(() => {
  // The component draws only where a 2D canvas exists; jsdom has none, so pretend it does.
  HTMLCanvasElement.prototype.getContext =
    (() => ({})) as unknown as HTMLCanvasElement["getContext"];
});

afterEach(() => {
  mountMock.mockClear();
  document.documentElement.classList.remove("dark", "light");
});

describe("MaintafoxLoader", () => {
  it("uses the coloured logo on the light theme", () => {
    document.documentElement.classList.add("light");
    render(<MaintafoxLoader size={55} />);
    expect(mountMock).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ variant: "color", size: 55 }),
    );
  });

  it("switches to the white logo when the theme turns dark", () => {
    document.documentElement.classList.add("light");
    render(<MaintafoxLoader />);
    act(() => {
      document.documentElement.classList.replace("light", "dark");
    });
    // MutationObserver callbacks are microtasks: wait for the re-mount.
    return vi.waitFor(() =>
      expect(mountMock).toHaveBeenLastCalledWith(
        expect.any(HTMLElement),
        expect.objectContaining({ variant: "white" }),
      ),
    );
  });

  it("lets a caller force a palette", () => {
    document.documentElement.classList.add("dark");
    render(<MaintafoxLoader variant="color" />);
    expect(mountMock).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ variant: "color" }),
    );
  });
});

describe("loading surfaces", () => {
  it("LoadingScreen announces the wait with its message", () => {
    render(<LoadingScreen message="Démarrage…" />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("Démarrage…");
  });

  it("PageLoader and BusyPanel are status regions that appear after a delay", () => {
    render(
      <>
        <PageLoader message="Page" />
        <BusyPanel message="Calcul" />
      </>,
    );
    const regions = screen.getAllByRole("status");
    expect(regions).toHaveLength(2);
    for (const region of regions) expect(region.className).toContain("mf-delayed-in");
  });
});
