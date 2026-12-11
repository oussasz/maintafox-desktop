import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type { FtResult, FtSpec } from "@/services/reliability-model-service";

import { SystemFtaEditor } from "../study/SystemFtaEditor";

// Keys resolve against the real English catalogue: a missing key fails the test.
function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}
function translate(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enReliability, key);
  if (value == null) throw new Error(`missing reliability i18n key: ${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(opts?.[n] ?? ""));
}
function translateCommon(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enCommon, key) ?? key;
  return value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(opts?.[n] ?? ""));
}
vi.mock("react-i18next", () => ({
  useTranslation: (ns?: string) => ({
    t: ns === "reliability" ? translate : translateCommon,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

const basic = (id: string, label: string) => ({
  id,
  label,
  node_type: "basic" as const,
  inputs: [],
  source: { kind: "probability" as const, value: 0.1 },
});

const tree: FtSpec = {
  top_id: "top",
  nodes: [
    { id: "top", label: "Loss of flow", node_type: "or", inputs: ["a", "b", "c"], source: null },
    basic("a", "Pump A"),
    basic("b", "Pump B"),
    basic("c", "Pump C"),
  ],
};

function Harness({
  initial,
  result = null,
  onSpec,
  selected = "top",
}: {
  initial: FtSpec;
  result?: FtResult | null;
  onSpec: (s: FtSpec) => void;
  selected?: string;
}) {
  const [spec, setSpec] = useState(initial);
  const [sel, setSel] = useState<string | null>(selected);
  return (
    <SystemFtaEditor
      spec={spec}
      onChange={(s) => {
        setSpec(s);
        onSpec(s);
      }}
      selected={sel}
      onSelect={setSel}
      result={result}
      evalError={null}
      equipment={[]}
      fit={null}
      editable
    />
  );
}

const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as FtSpec;

describe("SystemFtaEditor gates and common causes", () => {
  it("turns a gate into k out of n and asks for k", () => {
    const onSpec = vi.fn();
    render(<Harness initial={tree} onSpec={onSpec} />);
    fireEvent.click(screen.getByRole("button", { name: "k out of n" }));
    expect(last(onSpec).nodes[0]).toMatchObject({ node_type: "vote", k: null });
    const k = screen.getByLabelText(/^Failed inputs that fail the gate/);
    fireEvent.change(k, { target: { value: "2" } });
    expect(last(onSpec).nodes[0]).toMatchObject({ node_type: "vote", k: 2 });
    // Another gate type does not keep k.
    fireEvent.click(screen.getByRole("button", { name: "AND gate" }));
    expect(last(onSpec).nodes[0]).toMatchObject({ node_type: "and", k: null });
  });

  it("shows the input and condition of an inhibit gate and swaps them", () => {
    const onSpec = vi.fn();
    const inhibit: FtSpec = {
      top_id: "top",
      nodes: [
        { id: "top", label: "Overflow", node_type: "inhibit", inputs: ["a", "b"], source: null },
        basic("a", "Level high"),
        basic("b", "Bypass open"),
      ],
    };
    render(<Harness initial={inhibit} onSpec={onSpec} />);
    const roles = screen.getByText("Input event").closest("dl") as HTMLElement;
    expect(within(roles).getByText("Level high")).toBeInTheDocument();
    expect(within(roles).getByText("Bypass open")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Swap input and condition" }));
    expect(last(onSpec).nodes[0]?.inputs).toEqual(["b", "a"]);
  });

  it("adds a common-cause group with empty β, members and β in percent", () => {
    const onSpec = vi.fn();
    render(<Harness initial={tree} onSpec={onSpec} />);
    expect(
      screen.getByText("No common-cause group: the basic events fail independently."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add group" }));
    expect(last(onSpec).ccf_groups?.[0]).toMatchObject({
      label: "Common cause 1",
      model: "beta_factor",
      members: [],
      beta: null,
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pump A" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pump B" }));
    fireEvent.change(screen.getByLabelText(/^β \(%\)/), { target: { value: "10" } });
    const group = last(onSpec).ccf_groups?.[0];
    expect(group?.members).toEqual(["a", "b"]);
    expect(group?.beta).toBeCloseTo(0.1, 12);
    // MGL on two members asks β only; γ appears from three members.
    fireEvent.click(screen.getByRole("button", { name: "MGL" }));
    expect(screen.queryByLabelText(/^γ \(%\)/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Pump C" }));
    expect(screen.getByLabelText(/^γ \(%\)/)).toBeInTheDocument();
  });

  it("removing an event takes it out of its group", () => {
    const onSpec = vi.fn();
    const grouped: FtSpec = {
      ...tree,
      ccf_groups: [
        {
          id: "g1",
          label: "Pumps",
          model: "beta_factor",
          members: ["a", "b"],
          beta: 0.1,
          gamma: null,
          delta: null,
        },
      ],
    };
    render(<Harness initial={grouped} onSpec={onSpec} selected="b" />);
    fireEvent.click(screen.getByRole("button", { name: "Delete the element" }));
    expect(last(onSpec).ccf_groups?.[0]?.members).toEqual(["a"]);
  });

  it("lists common-cause events and names the group in its issues", () => {
    const grouped: FtSpec = {
      ...tree,
      ccf_groups: [
        {
          id: "g1",
          label: "Pumps",
          model: "beta_factor",
          members: ["a", "b"],
          beta: 0.1,
          gamma: null,
          delta: null,
        },
      ],
    };
    const event = (id: string, label: string, extra: Partial<FtResult["events"][number]>) => ({
      id,
      label,
      probability: 0.1,
      birnbaum: 0.5,
      fussell_vesely: 0.4,
      risk_achievement_worth: 3,
      basis: null,
      ...extra,
    });
    const result: FtResult = {
      mission_hours: 8760,
      top_probability: 0.2,
      probability_method: "exact_inclusion_exclusion",
      cut_sets: [
        { event_ids: ["ccf:g1:a+b"], labels: ["Pumps (Pump A, Pump B)"], probability: 0.01 },
      ],
      events: [
        event("ccf:g1:a+b", "Pumps (Pump A, Pump B)", {
          probability: 0.01,
          common_cause_group: "g1",
        }),
        event("a", "Pump A", { independent_probability: 0.09 }),
      ],
      issues: [],
      interpretation: null,
    };
    const { unmount } = render(<Harness initial={grouped} onSpec={vi.fn()} result={result} />);
    expect(screen.getByText("common cause")).toBeInTheDocument();
    expect(
      screen.getByText(/For a member of a common-cause group, p and the measures/),
    ).toBeInTheDocument();
    unmount();
    render(
      <Harness
        initial={grouped}
        onSpec={vi.fn()}
        result={{ ...result, issues: [{ node_id: "g1", code: "ccf_unequal" }] }}
      />,
    );
    expect(
      screen.getByText("Pumps: the members are identical components, give them the same value."),
    ).toBeInTheDocument();
  });
});
