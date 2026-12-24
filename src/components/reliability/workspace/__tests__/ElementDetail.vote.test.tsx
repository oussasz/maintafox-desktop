/** The vote's number stays empty when erased, and the diagram is not rewritten meanwhile (walk A1). */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { ElementDetail } from "@/components/reliability/workspace/ElementDetail";
import { emptyDoc, type RbdDoc } from "@/components/reliability/workspace/rbd-doc";
import type { RbdWorkspace } from "@/components/reliability/workspace/useRbdWorkspace";

const i18nMock = vi.hoisted(() => ({ t: (key: string) => key, i18n: { language: "en" } }));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nMock }));
vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatDecimal: (v: number) => String(v),
    formatNumber: (v: number) => String(v),
    formatDecimalInput: (v: number | null) => (v === null ? "" : String(v)),
    parseDecimal: (raw: string) =>
      raw.trim() === ""
        ? { kind: "empty" as const }
        : { kind: "number" as const, value: Number(raw) },
  }),
}));

const base = emptyDoc("Page", "In", "Out");
const vote = {
  id: "v1",
  page: "p1",
  kind: "vote" as const,
  x: 0,
  y: 0,
  label: "Vote",
  source: null,
  mttr_hours: null,
  group: null,
  k: 2,
};
const DOC = {
  ...base,
  nodes: [...base.nodes, { ...base.nodes[0], ...vote }],
  edges: ["a", "b", "c"].map((from) => ({ id: from, from, to: "v1" })),
} as RbdDoc;

describe("ElementDetail — vote number", () => {
  it("stays empty with its reason when erased and writes only the number then typed", () => {
    const edit = vi.fn();
    const ws = { doc: DOC, selection: ["v1"], model: null, edit, select: vi.fn() };
    render(
      <MemoryRouter>
        <ElementDetail ws={ws as unknown as RbdWorkspace} editable onOpenDocument={vi.fn()} />
      </MemoryRouter>,
    );
    const field = screen.getByDisplayValue("2");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(field).toHaveValue("");
    expect(screen.getByRole("alert")).toHaveTextContent("rams.workspace.detail.voteKEmpty");
    expect(edit).not.toHaveBeenCalled();

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "3" } });
    expect(field).toHaveValue("3");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const apply = edit.mock.calls.at(-1)?.[0] as (d: RbdDoc) => RbdDoc;
    expect(apply(DOC).nodes.find((n) => n.id === "v1")?.k).toBe(3);
  });
});
