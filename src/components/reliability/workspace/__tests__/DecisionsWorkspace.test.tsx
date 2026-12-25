import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type { ReliabilityStudy, StudyDecision } from "@/services/reliability-study-service";
import { useLocaleStore } from "@/stores/locale-store";
import { mockInvoke } from "@/test/mocks/tauri";
import { P } from "@shared/rbac/permissions.generated";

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
const interpolate = (v: string, o?: Record<string, unknown>) =>
  v.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(o?.[n] ?? ""));
function translate(key: string, opts?: Record<string, unknown>): string {
  const count = opts?.["count"];
  const plural = typeof count === "number" ? `${key}_${count === 1 ? "one" : "other"}` : null;
  const value = (plural ? lookup(enReliability, plural) : undefined) ?? lookup(enReliability, key);
  if (value != null) return interpolate(value, opts);
  if (typeof opts?.["defaultValue"] === "string") return opts["defaultValue"];
  throw new Error(`missing reliability i18n key: ${key}`);
}
function translateCommon(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enCommon, key);
  return value != null ? interpolate(value, opts) : key;
}
vi.mock("react-i18next", () => ({
  useTranslation: (ns?: string) => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      ns === "reliability" ? translate(key, opts) : translateCommon(key, opts),
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

// Signed in as user 3.
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 3 } }) }));
let deniedRights: string[] = [];
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !deniedRights.includes(p),
    canAny: () => true,
    isLoading: false,
  }),
}));

import { DecisionsWorkspace } from "../DecisionsWorkspace";
import { clearDocLayouts } from "../useDocLayout";

import { makeDecision, makeStudy } from "./decisions-fixture";

const measured = {
  state: "measured",
  mtbf_before: 1000,
  mtbf_after: 1200,
  after_is_lower_bound: false,
  change: 0.2,
  failures_after: 1,
  hours_after: 5000,
};

/** One decision of every kind the register has, for user 3. */
const register: StudyDecision[] = [
  makeDecision({ id: 1, title: "Mine", proposed_by_id: 3, row_version: 11 }),
  makeDecision({
    id: 2,
    title: "For J. Lead",
    approver_id: 8,
    approver_name: "J. Lead",
    row_version: 12,
  }),
  makeDecision({ id: 3, title: "Open to me", row_version: 13 }),
  makeDecision({
    id: 4,
    title: "Interval",
    action_kind: "pm_interval",
    pm_plan_code: "PM-PMP-014",
    status: "approved",
    row_version: 14,
  }),
  makeDecision({ id: 5, title: "Repair", status: "approved", row_version: 15 }),
  makeDecision({
    id: 6,
    title: "Done one",
    status: "applied",
    effect: measured,
    decided_by_id: 8,
    decided_by_name: "J. Lead",
    decided_at: "2026-10-02T10:00:00Z",
  }),
  makeDecision({
    id: 7,
    title: "Withdrawn one",
    status: "rejected",
    proposed_by_id: 9,
    decided_by_id: 9,
    decided_by_name: "B. Planner",
    decided_at: "2026-10-02T10:00:00Z",
  }),
];

function Harness({
  study = makeStudy(),
  version = 0,
  editable = true,
  onRecord = vi.fn(),
  onRevise = vi.fn(),
}: {
  study?: ReliabilityStudy;
  version?: number;
  editable?: boolean;
  onRecord?: () => void;
  onRevise?: (d: StudyDecision) => void;
}) {
  return (
    <MemoryRouter>
      <DecisionsWorkspace
        study={study}
        version={version}
        editable={editable}
        onRecord={onRecord}
        onRevise={onRevise}
        scope={<p>Scope of the study</p>}
      />
    </MemoryRouter>
  );
}

const card = (kind: string) => document.querySelector(`[data-wid="${kind}"]`) as HTMLElement;
const panel = () => within(screen.getByRole("complementary")).getByRole("tabpanel");
const inspector = () => screen.getByRole("region", { name: "Selection" });
const openTab = (name: string) =>
  fireEvent.click(within(screen.getByRole("complementary")).getByRole("tab", { name }));
const tile = (title: string) =>
  within(card("board")).getByText(title).closest("button") as HTMLElement;
/** The register is read and the canvas is drawn. */
const loaded = () => waitFor(() => expect(card("board")).not.toBeNull());
/** Selects a decision from the register grid of the panel. */
const pickRow = (title: string) => fireEvent.click(within(panel()).getByText(title));
const mockRegister = (rows: StudyDecision[] = register) =>
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "list_reliability_study_decisions") return rows;
    // The decision commands answer with the decision they changed.
    if (/^(approve|reject|apply)_reliability_study_decision$/.test(cmd)) return rows[0];
    throw new Error(`unexpected ${cmd}`);
  });
const commands = (name: string) => mockInvoke.mock.calls.filter(([c]) => c === name);

beforeAll(() => {
  // jsdom has no pointer capture.
  HTMLElement.prototype.setPointerCapture = () => {};
});

beforeEach(() => {
  mockInvoke.mockReset();
  deniedRights = [];
  clearDocLayouts();
  useLocaleStore.setState({ activeLocale: "en", activeCurrencyCode: "DZD" });
});

describe("DecisionsWorkspace cards and panel", () => {
  it("shows the three cards and the two tabs of the panel", async () => {
    mockRegister();
    render(<Harness />);
    await screen.findByRole("button", { name: "Record a decision" });
    for (const kind of ["board", "summary", "effects"]) expect(card(kind)).not.toBeNull();
    const tabs = within(screen.getByRole("complementary"))
      .getAllByRole("tab")
      .map((x) => x.textContent);
    expect(tabs).toEqual(["Decisions", "Study"]);
    openTab("Study");
    expect(within(panel()).getByText("Scope of the study")).toBeInTheDocument();
  });

  it("sorts the decisions into the columns of the board, with their counts", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    const column = (name: string) => within(card("board")).getByRole("region", { name });
    expect(within(column("Awaiting approval")).getAllByRole("button")).toHaveLength(3);
    expect(within(column("Approved")).getAllByRole("button")).toHaveLength(2);
    expect(within(column("Applied")).getAllByRole("button")).toHaveLength(1);
    const closed = column("Rejected or withdrawn");
    expect(within(closed).getAllByRole("button")).toHaveLength(1);
    expect(within(closed).getByText("Withdrawn")).toBeInTheDocument();
  });

  it("counts the register and what waits for the signed-in person's approval", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    const summary = card("summary");
    // "Mine" (own proposal) and "For J. Lead" (designated elsewhere) are not mine to approve.
    expect(within(summary).getByText("Awaiting my approval").nextSibling).toHaveTextContent("1");
    expect(within(summary).getByText("Awaiting approval").nextSibling).toHaveTextContent("3");
    expect(within(summary).getByText("Applied").nextSibling).toHaveTextContent("1");
    expect(screen.getByText("1 decision awaits your approval")).toBeInTheDocument();
  });

  it("draws the measured effect of an applied decision as a bar, else says its state", async () => {
    mockRegister([
      ...register,
      makeDecision({
        id: 8,
        title: "Fresh one",
        status: "applied",
        effect: { ...measured, state: "not_yet_measured", change: null },
      }),
    ]);
    render(<Harness />);
    await loaded();
    const effects = card("effects");
    const done = within(effects).getByRole("button", { name: /Done one/ });
    expect(done).toHaveTextContent("MTBF +20 %");
    expect(done).toHaveAttribute(
      "title",
      "MTBF before 1,000 h, since the decision 1,200 h (1 failure(s))",
    );
    expect(within(effects).getByRole("button", { name: /Fresh one/ })).toHaveTextContent(
      "Not measured yet",
    );
    expect(within(effects).queryByText("Open to me")).not.toBeInTheDocument();
  });

  it("says why an applied decision without an MTBF before it shows no change", async () => {
    mockRegister([
      ...register,
      makeDecision({
        id: 9,
        title: "New machine",
        status: "applied",
        effect: { ...measured, mtbf_before: null, change: null },
      }),
    ]);
    render(<Harness />);
    await loaded();
    const row = within(card("effects")).getByRole("button", { name: /New machine/ });
    expect(row).toHaveTextContent("MTBF before not available");
    expect(row.title).toContain("followed for 90 days");
    expect(row.title).toContain("1,200 h");
  });
});

describe("DecisionsWorkspace selection and facts", () => {
  it("selects a decision from a tile of the board and shows its facts and buttons", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Open to me"));
    expect(tile("Open to me")).toHaveAttribute("aria-pressed", "true");
    expect(tile("Mine")).toHaveAttribute("aria-pressed", "false");
    expect(within(inspector()).getByText("Open to me")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(within(inspector()).getByRole("button", { name: "Reject" })).toBeEnabled();
    // The register grid of the panel marks the same decision.
    expect(within(panel()).getByText("Open to me").closest("tr")).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("selects a decision from a row of the register grid, then from an effects bar", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    pickRow("Repair");
    expect(tile("Repair")).toHaveAttribute("aria-pressed", "true");
    expect(within(inspector()).getByRole("button", { name: "Apply" })).toBeEnabled();
    fireEvent.click(within(card("effects")).getByRole("button", { name: /Done one/ }));
    expect(within(inspector()).getByText("Done one")).toBeInTheDocument();
    expect(within(inspector()).getByText(/^Approved by J\. Lead on /)).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("lists the register in the panel with title, status and equipment", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    const rows = within(panel()).getAllByRole("row");
    expect(rows).toHaveLength(register.length + 1);
    const withdrawn = within(panel()).getByText("Withdrawn one").closest("tr") as HTMLElement;
    expect(within(withdrawn).getByText("Withdrawn")).toBeInTheDocument();
    expect(within(withdrawn).getByText("P-101")).toBeInTheDocument();
  });

  it("shows who approves, who decided, why, the saving in a currency and both interval units; the proposer edits", async () => {
    mockRegister([
      makeDecision({
        id: 1,
        title: "Mine, interval",
        proposed_by_id: 3,
        action_kind: "pm_interval",
        pm_plan_code: "PM-PMP-014",
        proposed_interval_hours: 270,
        proposed_trigger_interval_value: 24,
        proposed_trigger_interval_unit: "day",
        justification: "Two seizures in six months",
        evidence: {
          ...makeDecision().evidence,
          time_basis: "operating",
          annual_saving_vs_current: 4400000,
        },
      }),
    ]);
    const onRevise = vi.fn();
    render(<Harness onRevise={onRevise} />);
    await loaded();
    pickRow("Mine, interval");
    const facts = within(inspector());
    expect(facts.getByText(/approver: anyone authorised/)).toBeInTheDocument();
    expect(facts.getByText("Justification: Two seizures in six months")).toBeInTheDocument();
    // "24 days" and "270 h" read as one value.
    expect(
      facts.getByText(/new interval 24 day\(s\) \(that is 270 operating h of the study/),
    ).toBeInTheDocument();
    // The saving carries a currency (the plant's when the costs named none).
    const saving = facts.getByText(/saving .*4,400,000.*\/yr/);
    expect(saving.textContent).not.toMatch(/saving 4,400,000\/yr/);
    fireEvent.click(facts.getByRole("button", { name: "Edit the decision Mine, interval" }));
    expect(onRevise).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  });

  it("names what a decision created in maintenance", async () => {
    mockRegister([
      makeDecision({
        id: 1,
        title: "Applied PM",
        status: "applied",
        linked_pm_plan_id: 4,
        linked_pm_plan_version_id: 9,
        linked_pm_version_no: 3,
        pm_plan_code: "PM-PMP-014",
        linked_work_order_id: 5,
        linked_work_order_code: "OT-2026-0001",
      }),
      makeDecision({ id: 2, title: "Nothing created" }),
    ]);
    render(<Harness />);
    await loaded();
    pickRow("Applied PM");
    expect(within(inspector()).getAllByText(/PM-PMP-014/).length).toBeGreaterThan(0);
    expect(within(inspector()).getAllByText(/OT-2026-0001/).length).toBeGreaterThan(0);
    pickRow("Nothing created");
    expect(within(inspector()).getByText("Nothing yet")).toBeInTheDocument();
  });

  it("marks a decision refused at synchronisation and a self-approved one", async () => {
    const reason = "refusé (sync) : contenu modifié après approbation";
    mockRegister([
      makeDecision({
        id: 1,
        title: "Refused approved",
        status: "approved",
        sync_refused_at: "2026-10-26T10:00:00Z",
        sync_refused_reason: reason,
      }),
      makeDecision({
        id: 2,
        title: "Old self-approval",
        status: "approved",
        proposed_by_id: 9,
        decided_by_id: 9,
        self_approved: true,
      }),
    ]);
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Refused approved"));
    expect(within(inspector()).getByText("Refused at synchronisation")).toBeInTheDocument();
    expect(within(inspector()).getByText(reason)).toBeInTheDocument();
    // Neither Approve nor Apply is offered on a refused decision.
    expect(within(inspector()).queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    fireEvent.click(tile("Old self-approval"));
    expect(
      within(inspector()).getByTitle("Approved by the person who proposed it."),
    ).toHaveTextContent("Self-approved");
  });
});

describe("DecisionsWorkspace actions", () => {
  it("approves after the confirmation, with the row version of the decision", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Open to me"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Approve" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Approve this decision?")).toBeInTheDocument();
    expect(commands("approve_reliability_study_decision")).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("approve_reliability_study_decision", {
        input: { decision_id: 3, expected_row_version: 13 },
      }),
    );
    // The register is reloaded once the decision is approved.
    await waitFor(() => expect(commands("list_reliability_study_decisions")).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the approval open when the backend refuses it", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_reliability_study_decisions") return register;
      throw new Error("not the designated approver");
    });
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Open to me"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Approve" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(commands("approve_reliability_study_decision")).toHaveLength(1));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(commands("list_reliability_study_decisions")).toHaveLength(1);
  });

  it("applies a work-order decision and a PM decision after their confirmation", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Repair"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Apply" }));
    let dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("A work order is created on P-101, linked to this decision."),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create the work order" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("apply_reliability_study_decision", {
        input: { decision_id: 5, expected_row_version: 15 },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(tile("Interval"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Apply" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/A new draft version of plan PM-PMP-014/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create the plan version" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("apply_reliability_study_decision", {
        input: { decision_id: 4, expected_row_version: 14 },
      }),
    );
  });

  it("rejects only with a reason, which is sent trimmed with the row version", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Open to me"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Reject the decision" }),
    ).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "Reject the decision" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "   " } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "  Not worth it  " },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("reject_reliability_study_decision", {
        input: { decision_id: 3, expected_row_version: 13, note: "Not worth it" },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(commands("list_reliability_study_decisions")).toHaveLength(2));
  });

  it("lets the proposer withdraw their own proposal, whoever was designated, never approve it", async () => {
    mockRegister([
      makeDecision({
        id: 1,
        title: "Mine, for J. Lead",
        proposed_by_id: 3,
        approver_id: 8,
        approver_name: "J. Lead",
        row_version: 21,
      }),
      makeDecision({ id: 2, title: "Mine", proposed_by_id: 3, row_version: 22 }),
    ]);
    render(<Harness />);
    await loaded();
    pickRow("Mine, for J. Lead");
    expect(within(inspector()).getByText("Awaiting J. Lead")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Reject" })).not.toBeInTheDocument();

    pickRow("Mine");
    // The proposer does not approve their own decision: another person does.
    expect(
      within(inspector()).getByText("You proposed it: another person approves."),
    ).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    fireEvent.click(within(inspector()).getByRole("button", { name: "Withdraw" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Withdraw your proposal")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Wrong asset" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw the proposal" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("reject_reliability_study_decision", {
        input: { decision_id: 2, expected_row_version: 22, note: "Wrong asset" },
      }),
    );
  });

  it("offers the proposer's Approve when the decision's site opted out of four-eyes", async () => {
    mockRegister([
      makeDecision({ id: 1, title: "Mine", proposed_by_id: 3, site_allows_self_approval: true }),
    ]);
    render(<Harness />);
    await loaded();
    pickRow("Mine");
    expect(within(inspector()).getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(
      within(inspector()).queryByText("You proposed it: another person approves."),
    ).not.toBeInTheDocument();
  });

  it("keeps the reject dialog open when the command fails", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_reliability_study_decisions") return register;
      throw new Error("refused");
    });
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Open to me"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "No" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject the decision" }));
    await waitFor(() => expect(commands("reject_reliability_study_decision")).toHaveLength(1));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Reject the decision" })).toBeEnabled(),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("asks for the reason afresh each time the reject dialog opens", async () => {
    mockRegister();
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Open to me"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Reject" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "First" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(within(inspector()).getByRole("button", { name: "Reject" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("textbox")).toHaveValue("");
  });
});

describe("DecisionsWorkspace rights, read only and states", () => {
  it("keeps 'Record a decision' visible but disabled and notes that approving needs ram.manage", async () => {
    mockRegister([makeDecision({ id: 1, title: "Interval" })]);
    deniedRights = [P.RAM_ANALYZE, P.RAM_MANAGE];
    render(<Harness editable={false} />);
    const record = await screen.findByRole("button", { name: "Record a decision" });
    expect(record).toBeDisabled();
    expect(record).toHaveAttribute("title", expect.stringMatching(/^Right required: /));
    expect(screen.getByRole("note")).toHaveTextContent(/^Read-only: /);
    fireEvent.click(tile("Interval"));
    expect(within(inspector()).queryByRole("button")).not.toBeInTheDocument();
  });

  it("records a decision through the page's callback", async () => {
    mockRegister();
    const onRecord = vi.fn();
    render(<Harness onRecord={onRecord} />);
    fireEvent.click(await screen.findByRole("button", { name: "Record a decision" }));
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it("offers Apply only with the right of the module it writes in, and says so otherwise", async () => {
    mockRegister();
    deniedRights = [P.PM_EDIT];
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Interval"));
    expect(within(inspector()).queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    expect(
      within(inspector()).getByText("Applying requires the right to edit preventive plans."),
    ).toBeInTheDocument();
    fireEvent.click(tile("Repair"));
    expect(within(inspector()).getByRole("button", { name: "Apply" })).toBeInTheDocument();
  });

  it("says which right is missing to apply a work-order decision", async () => {
    mockRegister();
    deniedRights = [P.OT_CREATE];
    render(<Harness />);
    await loaded();
    fireEvent.click(tile("Repair"));
    expect(
      within(inspector()).getByText("Applying requires the right to create work orders."),
    ).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("offers no action and no way to record on an archived study", async () => {
    mockRegister();
    render(<Harness study={makeStudy({ status: "archived" })} editable={false} />);
    await loaded();
    expect(screen.queryByRole("button", { name: "Record a decision" })).not.toBeInTheDocument();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    for (const title of ["Mine", "Open to me", "Repair"]) {
      fireEvent.click(tile(title));
      expect(within(inspector()).getByText(title)).toBeInTheDocument();
      expect(within(inspector()).queryByRole("button")).not.toBeInTheDocument();
    }
    // The facts stay readable, and the canvas layout cannot be changed.
    expect(screen.queryByRole("button", { name: "Remove this card from the canvas" })).toBeNull();
  });

  it("says so, on the canvas, when the study has no decision", async () => {
    mockRegister([]);
    render(<Harness />);
    expect(await screen.findByText(/Record a decision from the step 2 note/)).toBeInTheDocument();
    expect(screen.getAllByText("No decisions").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("button", { name: "Record a decision" })).toBeEnabled();
    expect(within(card("effects")).getByText(/No decision applied yet/)).toBeInTheDocument();
  });

  it("offers a retry when the first load fails, and reloads when the page says so", async () => {
    let fail = true;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd !== "list_reliability_study_decisions") throw new Error(`unexpected ${cmd}`);
      if (fail) throw new Error("engine down");
      return register;
    });
    const { rerender } = render(<Harness />);
    const retry = await screen.findByRole("button", { name: /retry|try again/i });
    fail = false;
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "Record a decision" });
    expect(commands("list_reliability_study_decisions")).toHaveLength(2);

    // The page records or edits a decision and bumps `version`: the register is read again.
    rerender(<Harness version={1} />);
    await waitFor(() => expect(commands("list_reliability_study_decisions")).toHaveLength(3));
    expect(mockInvoke).toHaveBeenCalledWith("list_reliability_study_decisions", { studyId: 7 });
  });
});
