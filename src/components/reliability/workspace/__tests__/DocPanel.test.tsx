import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import enReliability from "@/i18n/locale-data/en/reliability.json";

function lookup(key: string): string {
  const value = key
    .split(".")
    .reduce<unknown>(
      (n, part) => (n as Record<string, unknown> | undefined)?.[part],
      enReliability,
    );
  if (typeof value !== "string") throw new Error(`missing reliability i18n key: ${key}`);
  return value;
}
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => lookup(key) }),
}));

import { DocPanel } from "../DocPanel";
import { emptyGraphLayout } from "../graph-layout";
import { type DocLayoutState } from "../useDocLayout";

type K = "a";

function stub(selection: string[]): DocLayoutState<K> {
  const layout = emptyGraphLayout<K>(1);
  layout.widgets.push({ id: "a", kind: "a", x: 0, y: 0, w: 100, h: 100 });
  return {
    layout,
    selection,
    select: vi.fn(),
    edit: vi.fn(),
    removeItems: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    reset: vi.fn(),
  };
}

const tabs = [{ key: "one", label: "One", body: <p>Body of one</p> }];

describe("DocPanel inspector", () => {
  it("shows the selected card by default, with the button to take it off", () => {
    const doc = stub(["a"]);
    render(<DocPanel doc={doc} editable tabs={tabs} cardTitle={() => "Card A"} />);
    const inspector = screen.getByRole("region", { name: "Selection" });
    expect(within(inspector).getByText("Card A")).toBeInTheDocument();
    fireEvent.click(within(inspector).getByRole("button", { name: "Remove from canvas" }));
    expect(doc.removeItems).toHaveBeenCalledWith(["a"]);
  });

  it("shows the inspector the study gives in place of the card's, and keeps the layout reset", () => {
    const doc = stub(["a"]);
    render(
      <DocPanel
        doc={doc}
        editable
        tabs={tabs}
        cardTitle={() => "Card A"}
        inspector={<p>Row details</p>}
      />,
    );
    const inspector = screen.getByRole("region", { name: "Selection" });
    expect(within(inspector).getByText("Row details")).toBeInTheDocument();
    expect(within(inspector).queryByText("Card A")).not.toBeInTheDocument();
    expect(
      within(inspector).queryByRole("button", { name: "Remove from canvas" }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(inspector).getByRole("button", { name: "Reset the layout" }));
    expect(doc.reset).toHaveBeenCalled();
  });

  it("falls back to the default message when nothing is selected and no inspector is given", () => {
    render(<DocPanel doc={stub([])} editable tabs={tabs} cardTitle={() => "Card A"} />);
    expect(screen.getByText("Select a card or a note on the canvas.")).toBeInTheDocument();
  });
});
