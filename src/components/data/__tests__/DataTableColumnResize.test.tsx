/**
 * Draggable column widths of the shared table: a focusable edge per column, keyboard and pointer
 * resize inside a minimum, the width kept per table, a double click back to the default, and no
 * sort triggered by the edge.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DataTable } from "../DataTable";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

interface Row {
  id: number;
  code: string;
  name: string;
}
const data: Row[] = [
  { id: 1, code: "OT-1", name: "Fuite au presse-étoupe" },
  { id: 2, code: "OT-2", name: "Contrôle des courroies" },
];
const columns: ColumnDef<Row>[] = [
  { accessorKey: "code", header: "Code" },
  { accessorKey: "name", header: "Name", meta: { minWidth: 100 } },
  { id: "actions", header: "Actions", enableResizing: false, cell: () => "…" },
];

beforeEach(() => {
  window.localStorage.clear();
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 120,
    height: 34,
    top: 0,
    left: 0,
    right: 120,
    bottom: 34,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
});

/** The default key: the screen (jsdom: "/") and the first three columns. */
const KEY = "/::code|name|actions";

function edges() {
  return screen.getAllByRole("separator");
}

describe("DataTable column resize", () => {
  it("shows one keyboard-focusable edge per resizable column, none for a fixed column", () => {
    render(<DataTable columns={columns} data={data} density="compact" />);
    expect(edges()).toHaveLength(2);
    for (const edge of edges()) {
      expect(edge).toHaveAttribute("aria-orientation", "vertical");
      expect(edge).toHaveAttribute("tabindex", "0");
    }
  });

  it("widens and narrows with the arrow keys, never below the minimum, and keeps the width", () => {
    const { unmount } = render(<DataTable columns={columns} data={data} density="compact" />);
    const [codeEdge, nameEdge] = edges() as [HTMLElement, HTMLElement];
    fireEvent.keyDown(codeEdge, { key: "ArrowRight" });
    const codeHead = screen.getByRole("columnheader", { name: /Code/ });
    expect(codeHead).toHaveStyle({ width: "141px", minWidth: "141px", maxWidth: "141px" });
    fireEvent.keyDown(nameEdge, { key: "Home" });
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveStyle({ width: "100px" });
    fireEvent.keyDown(nameEdge, { key: "ArrowLeft", shiftKey: true });
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveStyle({ width: "100px" });
    // A cell of the column follows its header.
    expect(
      within(screen.getAllByRole("row")[1] as HTMLElement).getAllByRole("cell")[0],
    ).toHaveStyle({ width: "141px" });
    unmount();
    // The same table, mounted again, reads the widths kept on this computer.
    render(<DataTable columns={columns} data={data} density="compact" />);
    expect(screen.getByRole("columnheader", { name: /Code/ })).toHaveStyle({ width: "141px" });
  });

  it("follows a pointer drag and keeps the width when the pointer is released", () => {
    render(<DataTable columns={columns} data={data} density="compact" />);
    const edge = edges()[0] as HTMLElement;
    // jsdom has no PointerEvent: a mouse event of the pointer type carries the coordinates.
    const pointer = (type: string, clientX: number) =>
      fireEvent(edge, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    pointer("pointerdown", 100);
    pointer("pointermove", 180);
    pointer("pointerup", 180);
    expect(screen.getByRole("columnheader", { name: /Code/ })).toHaveStyle({ width: "200px" });
    expect(JSON.parse(window.localStorage.getItem(`maintafox:cols:${KEY}`) ?? "{}")).toEqual({
      code: 200,
    });
  });

  it("drops a drag the system cancels and restores the width it had", () => {
    render(<DataTable columns={columns} data={data} density="compact" />);
    const edge = edges()[0] as HTMLElement;
    const pointer = (type: string, clientX: number) =>
      fireEvent(edge, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    pointer("pointerdown", 100);
    pointer("pointermove", 180);
    pointer("pointercancel", 0);
    expect(
      screen.getByRole("columnheader", { name: /Code/ }).getAttribute("style") ?? "",
    ).not.toContain("width");
    expect(window.localStorage.getItem(`maintafox:cols:${KEY}`)).toBeNull();
  });

  it("goes back to the default width on a double click or Enter", () => {
    render(<DataTable columns={columns} data={data} density="compact" />);
    const [codeEdge, nameEdge] = edges() as [HTMLElement, HTMLElement];
    fireEvent.keyDown(codeEdge, { key: "ArrowRight" });
    fireEvent.keyDown(nameEdge, { key: "ArrowRight" });
    fireEvent.doubleClick(codeEdge);
    expect(
      screen.getByRole("columnheader", { name: /Code/ }).getAttribute("style") ?? "",
    ).not.toContain("width");
    fireEvent.keyDown(nameEdge, { key: "Enter" });
    expect(window.localStorage.getItem(`maintafox:cols:${KEY}`)).toBeNull();
  });

  it("does not sort the column when its edge is clicked", () => {
    render(<DataTable columns={columns} data={data} density="compact" />);
    fireEvent.click(edges()[0] as HTMLElement);
    expect(screen.getByRole("columnheader", { name: /Code/ })).toHaveAttribute("aria-sort", "none");
  });

  it("can be switched off, and keeps separate widths under an explicit storage key", () => {
    const { unmount } = render(
      <DataTable columns={columns} data={data} density="compact" resizableColumns={false} />,
    );
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    unmount();
    render(<DataTable columns={columns} data={data} density="compact" storageKey="wo.list" />);
    fireEvent.keyDown(edges()[0] as HTMLElement, { key: "ArrowRight" });
    expect(window.localStorage.getItem("maintafox:cols:wo.list")).not.toBeNull();
  });

  it("shares the widths of a screen across the records of a parameter route", () => {
    let go: (to: string) => void = () => {};
    function Nav() {
      const navigate = useNavigate();
      go = (to) => navigate(to);
      return null;
    }
    render(
      <MemoryRouter initialEntries={["/studies/1"]}>
        <Nav />
        <Routes>
          <Route
            path="studies/:studyId"
            element={<DataTable columns={columns} data={data} density="compact" />}
          />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.keyDown(edges()[0] as HTMLElement, { key: "ArrowRight" });
    expect(
      window.localStorage.getItem("maintafox:cols:studies/:studyId::code|name|actions"),
    ).not.toBeNull();
    act(() => go("/studies/2"));
    expect(screen.getByRole("columnheader", { name: /Code/ })).toHaveStyle({ width: "141px" });
  });
});
