import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { type Col, Grid } from "../workspace-grid";

interface Line {
  id: string;
  name: string;
}
const rows: Line[] = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
];
const cols: Col<Line>[] = [
  { key: "name", header: "Name", cell: (r) => r.name },
  {
    key: "field",
    header: "Field",
    width: 80,
    cell: (r) => <input aria-label={`edit ${r.name}`} />,
  },
];

function setup(onPick = vi.fn()) {
  render(
    <Grid<Line>
      cols={cols}
      rows={rows}
      selected={new Set(["a"])}
      onPick={onPick}
      empty="Nothing"
      label="Lines"
    />,
  );
  return { onPick, row: (name: string) => screen.getByText(name).closest("tr") as HTMLElement };
}

describe("Grid keyboard behaviour", () => {
  it("makes every row reachable with Tab and gives the table its accessible name", () => {
    const { row } = setup();
    expect(screen.getByRole("table", { name: "Lines" })).toBeInTheDocument();
    for (const name of ["Alpha", "Beta"]) expect(row(name)).toHaveAttribute("tabindex", "0");
    row("Beta").focus();
    expect(row("Beta")).toHaveFocus();
    // The header row is not a control.
    expect(within(screen.getByRole("table")).getAllByRole("row")[0]).not.toHaveAttribute(
      "tabindex",
    );
  });

  it("picks the row on Enter and on Space, and only on those keys", () => {
    const { onPick, row } = setup();
    fireEvent.keyDown(row("Beta"), { key: "Enter" });
    expect(onPick).toHaveBeenLastCalledWith("b");
    fireEvent.keyDown(row("Alpha"), { key: " " });
    expect(onPick).toHaveBeenLastCalledWith("a");
    expect(onPick).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(row("Beta"), { key: "a" });
    fireEvent.keyDown(row("Beta"), { key: "Tab" });
    fireEvent.keyDown(row("Beta"), { key: "ArrowDown" });
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  it("does not take a key typed in a control inside the row", () => {
    const { onPick } = setup();
    const input = screen.getByLabelText("edit Beta");
    fireEvent.keyDown(input, { key: " " });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).not.toHaveBeenCalled();
  });

  it("still picks the row on a click", () => {
    const { onPick, row } = setup();
    fireEvent.click(row("Beta"));
    expect(onPick).toHaveBeenCalledWith("b");
  });
});
