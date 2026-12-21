import { fireEvent, render, screen } from "@testing-library/react";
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

import { type MenuActions, WorkspaceMenuBar } from "../WorkspaceMenuBar";

function actions(over: Partial<MenuActions> = {}): MenuActions {
  const fn = () => vi.fn();
  return {
    editable: true,
    save: fn(),
    saveDisabled: true,
    back: fn(),
    undo: fn(),
    redo: fn(),
    canUndo: true,
    canRedo: true,
    selectAll: fn(),
    deleteSelection: fn(),
    hasSelection: true,
    openDocument: fn(),
    addPage: fn(),
    renamePage: fn(),
    removePage: fn(),
    canRemovePage: true,
    fit: fn(),
    zoom: fn(),
    addVote: fn(),
    addSubsystem: fn(),
    groupSelection: fn(),
    canGroup: true,
    ungroup: fn(),
    canUngroup: true,
    fromEquipment: fn(),
    canFromEquipment: true,
    calculate: fn(),
    calculateDisabled: false,
    calculating: false,
    documents: ["life"],
    badges: {},
    ...over,
  };
}

function openMenu(name: string) {
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
}
const item = (name: string) =>
  screen.getByRole("menuitem", { name: (n) => n === name || n.startsWith(`${name} `) });
const disabled = (name: string) => item(name).hasAttribute("data-disabled");

describe("WorkspaceMenuBar on a document tab", () => {
  /** Opens one menu of a fresh bar and reports, per entry, whether it is disabled. */
  function inMenu(menu: string, names: string[], over: Partial<MenuActions>) {
    const a = actions(over);
    const view = render(<WorkspaceMenuBar a={a} />);
    openMenu(menu);
    const off = names.map((n) => disabled(n));
    view.unmount();
    return off;
  }

  it("turns the block-diagram entries off", () => {
    const doc = { docMode: true };
    expect(
      inMenu(
        "Diagram",
        ["Add a page", "Rename the page", "Delete the page", "Start from the study’s equipment"],
        doc,
      ),
    ).toEqual([true, true, true, true]);
    expect(inMenu("Data and calculations", ["Calculate"], doc)).toEqual([true]);
    expect(inMenu("Simulation", ["Calculate with simulation"], doc)).toEqual([true]);
    expect(
      inMenu(
        "Group",
        ["Group as common cause", "Ungroup", "Add a k-out-of-n vote", "Add a subsystem"],
        doc,
      ),
    ).toEqual([true, true, true, true]);
  });

  it("keeps the entries that act on the cards", () => {
    const a = actions({ docMode: true });
    render(<WorkspaceMenuBar a={a} />);
    openMenu("Edit");
    expect(disabled("Undo")).toBe(false);
    expect(disabled("Delete selection")).toBe(false);
    fireEvent.click(item("Select all"));
    expect(a.selectAll).toHaveBeenCalled();
  });

  it("does not run the calculation from the Calculate button", () => {
    const a = actions({ docMode: true });
    render(<WorkspaceMenuBar a={a} />);
    const button = screen.getByRole("button", { name: /Calculate$/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(a.calculate).not.toHaveBeenCalled();
  });

  it("keeps every entry available on the block diagram", () => {
    expect(inMenu("Diagram", ["Add a page", "Rename the page"], {})).toEqual([false, false]);
    expect(inMenu("Group", ["Add a k-out-of-n vote", "Add a subsystem"], {})).toEqual([
      false,
      false,
    ]);
    render(<WorkspaceMenuBar a={actions()} />);
    expect(screen.getByRole("button", { name: /Calculate$/ })).toBeEnabled();
  });
});
