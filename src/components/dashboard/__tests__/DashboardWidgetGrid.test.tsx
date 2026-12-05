/**
 * Home block grid: every block given is shown, "Disposer" never adds or drops one, and the move
 * buttons hand the new order back to the page (which saves it in the user's layout).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DashboardWidgetGrid } from "../DashboardWidgetGrid";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const ids = ["kpis", "my_work", "planning", "supervision"];

function renderGrid(arranging: boolean, onReorder = vi.fn()) {
  render(
    <DashboardWidgetGrid
      ids={ids}
      arranging={arranging}
      labelOf={(id) => `label:${id}`}
      render={(id) => <button type="button">{`block:${id}`}</button>}
      onReorder={onReorder}
    />,
  );
  return onReorder;
}

describe("DashboardWidgetGrid", () => {
  it("shows every block, in order, with no move controls outside Disposer", () => {
    renderGrid(false);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(
      ids.map((id) => `block:${id}`),
    );
    expect(screen.queryByRole("button", { name: /layout.moveUp/ })).toBeNull();
  });

  it("pairs half-width blocks and widens the wide ones", () => {
    renderGrid(false);
    const span = (id: string) =>
      screen.getByTestId(`home-widget-${id}`).className.includes("xl:col-span-2");
    expect(span("kpis")).toBe(true);
    expect(span("my_work")).toBe(false);
    expect(span("planning")).toBe(false);
    expect(span("supervision")).toBe(true);
  });

  it("moves a block with its buttons and keeps the others", () => {
    const onReorder = renderGrid(true);
    fireEvent.click(screen.getByRole("button", { name: "layout.moveDown — label:kpis" }));
    expect(onReorder).toHaveBeenCalledWith(["my_work", "kpis", "planning", "supervision"]);
    expect(
      (screen.getByRole("button", { name: "layout.moveUp — label:kpis" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("keeps focus on the moved block and announces its new place", () => {
    const onReorder = vi.fn();
    const { rerender } = render(
      <DashboardWidgetGrid
        ids={ids}
        arranging
        labelOf={(id) => `label:${id}`}
        render={(id) => <span>{`block:${id}`}</span>}
        onReorder={onReorder}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "layout.moveDown — label:kpis" }));
    const next = onReorder.mock.calls[0]?.[0] as string[];
    rerender(
      <DashboardWidgetGrid
        ids={next}
        arranging
        labelOf={(id) => `label:${id}`}
        render={(id) => <span>{`block:${id}`}</span>}
        onReorder={onReorder}
      />,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "layout.moveDown — label:kpis" }),
    );
    expect(screen.getByRole("status").textContent).toBe("layout.moved");
  });

  it("keeps the blocks out of reach while arranging, without hiding them", () => {
    renderGrid(true);
    for (const id of ids) {
      const block = screen.getByText(`block:${id}`);
      expect(block.closest("[inert]")).not.toBeNull();
    }
  });
});
