/** The "how many are needed" field of a parallel group stays empty when erased (walk A1). */
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { SystemRbdEditor } from "@/components/reliability/study/SystemRbdEditor";
import type { RbdSpec } from "@/services/reliability-model-service";

const i18nMock = vi.hoisted(() => ({ t: (key: string) => key, i18n: { language: "en" } }));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nMock }));
vi.mock("@/hooks/use-formatters", () => ({
  useFormatters: () => ({
    formatDecimal: (v: number) => String(v),
    formatDecimalInput: (v: number | null) => (v === null ? "" : String(v)),
    parseDecimal: (raw: string) =>
      raw.trim() === ""
        ? { kind: "empty" as const }
        : { kind: "number" as const, value: Number(raw) },
  }),
}));

const block = (id: string) => ({
  id,
  label: id,
  node_type: "block" as const,
  children: [],
  k: null,
  source: null,
  group: null,
  mttr_hours: null,
});

const SPEC = {
  root_id: "s",
  nodes: [
    { ...block("s"), node_type: "parallel" as const, children: ["a", "b"], k: 2 },
    block("a"),
    block("b"),
  ],
} as RbdSpec;

function Harness({ onSpec }: { onSpec: (spec: RbdSpec) => void }) {
  const [spec, setSpec] = useState(SPEC);
  return (
    <SystemRbdEditor
      spec={spec}
      onChange={(next) => {
        setSpec(next);
        onSpec(next);
      }}
      selected="s"
      onSelect={vi.fn()}
      result={null}
      evalError={null}
      equipment={[]}
      fit={null}
      editable
    />
  );
}

describe("SystemRbdEditor — k", () => {
  it("stays empty with its reason when erased, then takes the number typed", () => {
    const onSpec = vi.fn();
    render(<Harness onSpec={onSpec} />);
    const field = screen.getByLabelText(/rams.system.kLabel/);
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(field).toHaveValue("");
    expect(screen.getByText("rams.system.kRequired")).toBeInTheDocument();

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "1" } });
    expect(field).toHaveValue("1");
    expect(screen.queryByText("rams.system.kRequired")).not.toBeInTheDocument();
    expect(onSpec.mock.calls.at(-1)?.[0].nodes[0].k).toBe(1);
  });
});
