/**
 * What a supervisor reads of the pauses of a work order on the PC, and how the shipped pause
 * reasons are named there.
 */
import { readFileSync } from "node:fs";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReferenceCombobox } from "@/components/reference/ReferenceCombobox";
import { SEEDED_DELAY_REASON_NAMES } from "@/components/reference/delay-reason-name";
import enOt from "@/i18n/locale-data/en/ot.json";
import enReference from "@/i18n/locale-data/en/reference.json";
import frOt from "@/i18n/locale-data/fr/ot.json";
import frReference from "@/i18n/locale-data/fr/reference.json";
import arMobile from "@/mobile/locales/ar.json";
import enMobile from "@/mobile/locales/en.json";
import frMobile from "@/mobile/locales/fr.json";
import { mockInvoke } from "@/test/mocks/tauri";
import type { WoDelaySegment, WorkOrder } from "@shared/ipc-types";

import { WoExecutionControls } from "../WoExecutionControls";

function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}

const CATALOGS: Record<string, unknown> = { ot: frOt, reference: frReference };

vi.mock("react-i18next", () => {
  const made = new Map<string, unknown>();
  return {
    useTranslation: (ns = "ot") => {
      if (!made.has(ns)) {
        made.set(ns, {
          t: (key: string, opts?: Record<string, unknown>) =>
            lookup(CATALOGS[ns], key) ??
            (typeof opts?.["defaultValue"] === "string" ? opts["defaultValue"] : key),
          i18n: { language: "fr" },
        });
      }
      return made.get(ns);
    },
  };
});
vi.mock("@/hooks/use-permissions", () => ({ usePermissions: () => ({ can: () => false }) }));
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 5 } }) }));
vi.mock("@/components/permits/WoPermitGateCard", () => ({ WoPermitGateCard: () => null }));
vi.mock("../WoStartQualificationCard", () => ({ WoStartQualificationCard: () => null }));
vi.mock("@/services/reference-service", () => ({
  getReferenceGovernanceCapabilitiesByCode: vi.fn(() => Promise.resolve(null)),
  listPublishedReferenceValuesByDomainCode: vi.fn(() =>
    Promise.resolve([
      { id: 1, code: "no_parts", label: "Awaiting Spare Parts", parent_id: null },
      { id: 2, code: "crane", label: "Waiting for the crane", parent_id: null },
    ]),
  ),
}));

const segment = (overrides: Partial<WoDelaySegment>): WoDelaySegment => ({
  id: 1,
  work_order_id: 42,
  started_at: "2026-12-22T08:00:00Z",
  ended_at: "2026-12-22T09:30:00Z",
  delay_reason_id: 1,
  comment: null,
  entered_by_id: 12,
  delay_reason_code: "no_parts",
  delay_reason_label: "Awaiting Spare Parts",
  entered_by_name: "Karim Benali",
  ...overrides,
});

const WO = {
  id: 42,
  code: "OT-0042",
  status_code: "on_hold",
  row_version: 7,
  entity_id: 5,
} as unknown as WorkOrder;

function engine(segments: WoDelaySegment[]) {
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "list_delay_segments") return segments;
    if (cmd.startsWith("list_")) return [];
    return null;
  });
}

const heading = frOt.execution.sectionInterruptions;

describe("interruptions of a work order on the PC", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("shows reason, times, duration, who and the hand-over note", async () => {
    engine([
      segment({ comment: "Filtre commandé, attendu demain." }),
      segment({
        id: 2,
        started_at: "2026-12-22T10:00:00Z",
        ended_at: null,
        delay_reason_code: "crane",
        delay_reason_label: "Waiting for the crane",
      }),
    ]);
    render(<WoExecutionControls wo={WO} canEdit={false} />);
    const section = await screen.findByRole("region", { name: heading });
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("En attente de pièces");
    expect(rows[0]).toHaveTextContent("Karim Benali");
    expect(rows[0]).toHaveTextContent("Filtre commandé, attendu demain.");
    expect(rows[0]).toHaveTextContent(/1\s*h\s*30/);
    expect(rows[0]).not.toHaveTextContent(frOt.execution.interruptionOngoing);
    expect(rows[1]).toHaveTextContent("Waiting for the crane");
    expect(rows[1]).toHaveTextContent(frOt.execution.interruptionOngoing);
  });

  it("shows nothing when the work was never interrupted", async () => {
    engine([]);
    render(<WoExecutionControls wo={WO} canEdit={false} />);
    await screen.findByText(frOt.execution.sectionLabor);
    expect(mockInvoke).toHaveBeenCalledWith("list_delay_segments", { woId: 42 });
    expect(screen.queryByText(heading)).not.toBeInTheDocument();
  });
});

describe("shipped pause reason names", () => {
  it("names a shipped reason in French in the PC's picker, the plant's own as stored", async () => {
    const onChange = vi.fn();
    render(
      <ReferenceCombobox
        referenceType="work.delay_reason"
        valueMode="id"
        value="1"
        onChange={onChange}
      />,
    );
    expect(await screen.findByText("En attente de pièces")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.getByText("Waiting for the crane")).toBeInTheDocument();
    expect(screen.queryByText("Awaiting Spare Parts")).not.toBeInTheDocument();
  });

  it("lists exactly the names the engine and the migration seed, by code", () => {
    const rust = readFileSync("src-tauri/src/reference/system_catalog_integrity.rs", "utf8");
    const list = rust.slice(rust.indexOf("const WORK_DELAY_REASONS"));
    const seeded = [
      ...list.slice(0, list.indexOf("\n];")).matchAll(/seed\("(\w+)", "([^"]+)"/g),
    ].map((m) => [m[1], m[2]]);
    expect(Object.fromEntries(seeded)).toEqual(SEEDED_DELAY_REASON_NAMES);
    const migration = readFileSync(
      "src-tauri/src/migrations/m20260728_000131_work_delay_reasons_reference.rs",
      "utf8",
    );
    for (const m of migration.matchAll(/(?:SELECT|UNION ALL SELECT) '(\w+)'[^,]*, '([^']+)'/g)) {
      expect(SEEDED_DELAY_REASON_NAMES[String(m[1])]).toBe(m[2]);
    }
  });

  it("has a text in every language for every shipped reason", () => {
    const codes = Object.keys(SEEDED_DELAY_REASON_NAMES).sort();
    for (const texts of [
      frReference.shippedDelayReason,
      enReference.shippedDelayReason,
      frMobile.exec.shippedDelayReason,
      enMobile.exec.shippedDelayReason,
      arMobile.exec.shippedDelayReason,
    ]) {
      expect(Object.keys(texts).sort()).toEqual(codes);
    }
    expect(Object.keys(enOt.execution).sort()).toEqual(Object.keys(frOt.execution).sort());
  });
});
