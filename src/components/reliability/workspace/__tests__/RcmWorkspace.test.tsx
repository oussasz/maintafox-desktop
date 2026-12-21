import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type { RcmRow, RcmWorksheet } from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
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
let deniedRights: string[] = [];
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !deniedRights.includes(p),
    canAny: () => true,
    isLoading: false,
  }),
}));

import { RcmWorkspace } from "../RcmWorkspace";
import { clearDocLayouts } from "../useDocLayout";

const TS = "2026-10-01T10:00:00Z";
const study: ReliabilityStudy = {
  id: 7,
  title: "P-101, P-102 · Bearing seizure",
  period_start: "2024-10-01T00:00:00Z",
  period_end: TS,
  failure_mode_id: 5,
  failure_mode_code: "BRD",
  failure_mode_label: "Bearing seizure",
  time_basis: "auto",
  planned_cost: null,
  failure_cost: null,
  cost_currency_code: null,
  pm_plan_id: null,
  competing_modes: "ignore",
  mission_hours: null,
  status: "active",
  assets: [
    {
      equipment_id: 10,
      asset_code: "P-101",
      asset_name: "Transfer pump 1",
      class_id: 3,
      class_name: "Centrifugal pump",
    },
    {
      equipment_id: 11,
      asset_code: "P-102",
      asset_name: "Transfer pump 2",
      class_id: 3,
      class_name: "Centrifugal pump",
    },
  ],
  decision_count: 0,
  created_by_name: "A. Analyst",
  row_version: 1,
  created_at: TS,
  updated_at: TS,
};

const answers = {
  failure_evident: true,
  safety_or_environmental: false,
  operational_impact: true,
  multiple_failure_affects_safety: false,
  on_condition_feasible: false,
  scheduled_restoration_feasible: true,
  scheduled_discard_feasible: true,
  failure_finding_feasible: false,
  combination_feasible: false,
  weibull_beta: 2.1,
};

const timeBased = {
  consequence_category: "operational",
  recommended_tactic: "time_based",
  redesign_compulsory: false,
  path: ["evident:yes", "safety_environmental:no", "operational:yes", "on_condition:no"],
  worth_doing_criterion: "cost_effective",
};

const rcmRow: RcmRow = {
  item_id: 31,
  component_label: "Drive-end bearing",
  mode_code: "BRD",
  mode_label: "Bearing seizure",
  functional_failure: "",
  severity: 7,
  occurrence: 5,
  detectability: 4,
  rpn: 140,
  answers,
  prefilled: answers,
  bases: [
    { question: "failure_evident", basis: "detection", score: 4, value: null },
    { question: "operational_impact", basis: "severity", score: 7, value: null },
    {
      question: "scheduled_restoration_feasible",
      basis: "weibull_wear_out",
      score: null,
      value: 2.1,
    },
    { question: "on_condition_feasible", basis: "pf_unknown", score: null, value: null },
  ],
  recommendation: timeBased,
  saved: null,
  pf_interval_hours: null,
  inspection_interval_hours: null,
  replacement_interval_hours: 2160,
  beta: 2.1,
  pattern: "wear_out",
  decision_id: null,
  decision_status: null,
};

const rcm: RcmWorksheet = {
  study_id: 7,
  rcm_study_id: 4,
  rows: [rcmRow],
  editable: true,
  time_basis: "operating",
  rows_to_review: 0,
  rpn_threshold: 150,
};

function Harness({
  study: studyProp = study,
  editable = true,
  onDecide = vi.fn(),
  onGoFmeca = vi.fn(),
}: {
  study?: ReliabilityStudy;
  editable?: boolean;
  onDecide?: (p: unknown) => void;
  onGoFmeca?: () => void;
}) {
  return (
    <RcmWorkspace
      study={studyProp}
      editable={editable}
      onDecide={onDecide}
      onGoFmeca={onGoFmeca}
      scope={<p>Scope of the study</p>}
    />
  );
}

const card = (kind: string) => document.querySelector(`[data-wid="${kind}"]`) as HTMLElement;
const inspector = () => screen.getByRole("region", { name: "Selection" });
const panel = () => within(screen.getByRole("complementary")).getByRole("tabpanel");
const modesTable = () => within(panel()).getByRole("table");
const modeRow = (name: string) => within(modesTable()).getByText(name).closest("tr") as HTMLElement;
const select = (name: string) => fireEvent.click(modeRow(name));
const selectCard = (kind: string) => {
  fireEvent.pointerDown(card(kind), { button: 0, pointerId: 1 });
  fireEvent.pointerUp(card(kind), { button: 0, pointerId: 1 });
};
function answerWith(ws: unknown, preview: unknown = timeBased) {
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_reliability_study_rcm") return ws;
    if (cmd === "preview_rcm_recommendation") return preview;
    throw new Error(`unexpected ${cmd}`);
  });
}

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

describe("substitute FMECA grids", () => {
  const warning = "Maintafox grids in place, plant grids to review";

  it("warns on the key figures card and at the top of the Modes tab while the plant grids are to review", async () => {
    answerWith({ ...rcm, grids_review: "former_grids_unreadable" });
    render(<Harness />);
    await screen.findByRole("table");
    expect(within(card("summary")).getByText(warning)).toBeInTheDocument();
    expect(within(panel()).getByText(warning)).toBeInTheDocument();
    expect(screen.getAllByText(warning)).toHaveLength(2);
  });

  it("keeps the warning in the Modes tab when the key figures card is taken off the canvas", async () => {
    answerWith({ ...rcm, grids_review: "former_grids_unreadable" });
    render(<Harness />);
    await screen.findByRole("table");
    selectCard("summary");
    fireEvent.click(within(inspector()).getByRole("button", { name: "Remove from canvas" }));
    expect(card("summary")).toBeNull();
    expect(screen.getAllByText(warning)).toHaveLength(1);
    expect(within(panel()).getByText(warning)).toBeInTheDocument();
  });

  it("says nothing when the plant grids are in place", async () => {
    answerWith(rcm);
    render(<Harness />);
    expect((await screen.findAllByText(/Bearing seizure/)).length).toBeGreaterThan(0);
    expect(
      screen.queryByText("Maintafox grids in place, plant grids to review"),
    ).not.toBeInTheDocument();
  });
});

describe("RcmWorkspace decision logic", () => {
  /** The P-F interval field, labelled for operating hours (the study's time basis). */
  const pfField = () =>
    screen.getByLabelText(
      enReliability.rams.rcm.pfInterval.replace("{{unit}}", enReliability.rams.units.opHours),
    );
  /** Answers a question of the RCM step by its plain text (en catalogue). */
  const answerQ = (q: keyof typeof enReliability.rams.rcm.q, yes: boolean) =>
    fireEvent.click(
      within(screen.getByRole("group", { name: enReliability.rams.rcm.q[q].text })).getByRole(
        "button",
        { name: yes ? "Yes" : "No" },
      ),
    );

  it("judges task questions on tolerable risk for a safety consequence, with no data suggestion (G6)", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const rq = enReliability.rams.rcm.q.scheduled_restoration_feasible;
    // Operational consequence: worth doing means cost-effective, the data suggest an answer.
    expect(await screen.findByText(rq.text)).toBeInTheDocument();
    expect(
      screen.getByText(enReliability.rams.rcm.criterionShort.cost_effective),
    ).toBeInTheDocument();
    expect(screen.getByText("Suggestion: Yes · clear wear-out, β = 2.10")).toBeInTheDocument();

    // Safety consequence: the task must bring the risk to a tolerable level; the wear-out only
    // shows the task can be done, so no answer is suggested.
    answerQ("safety_or_environmental", true);
    expect(await screen.findByText(rq.textTolerable)).toBeInTheDocument();
    expect(screen.queryByText(rq.text)).not.toBeInTheDocument();
    expect(
      screen.getByText(enReliability.rams.rcm.criterionShort.tolerable_risk),
    ).toBeInTheDocument();
    expect(screen.getByText("Clear wear-out, β = 2.10")).toBeInTheDocument();
    expect(screen.queryByText(/Suggestion: .* clear wear-out/)).not.toBeInTheDocument();
  });

  it("judges a hidden failure on tolerable risk when its multiple failure is dangerous (G6)", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const q = enReliability.rams.rcm.q;
    await screen.findByText(q.failure_evident.text);
    answerQ("failure_evident", false);
    // Hidden, multiple failure without safety effect: cost-effective.
    answerQ("multiple_failure_affects_safety", false);
    expect(
      screen.getByText(enReliability.rams.rcm.criterionShort.cost_effective),
    ).toBeInTheDocument();
    expect(screen.getByText(q.failure_finding_feasible.text)).toBeInTheDocument();
    // Dangerous multiple failure: tolerable risk, the failure-finding test asked in those terms.
    answerQ("multiple_failure_affects_safety", true);
    expect(
      screen.getByText(enReliability.rams.rcm.criterionShort.tolerable_risk),
    ).toBeInTheDocument();
    expect(screen.getByText(q.failure_finding_feasible.textTolerableHidden)).toBeInTheDocument();
    expect(screen.getByText(q.on_condition_feasible.textTolerableHidden)).toBeInTheDocument();
  });

  it("lets the analyst answer monitoring under tolerable risk, even with a known P-F interval (G6)", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const oc = enReliability.rams.rcm.q.on_condition_feasible;
    await screen.findByText(oc.text);
    answerQ("failure_evident", true);
    answerQ("safety_or_environmental", true);
    fireEvent.change(pfField(), { target: { value: "720" } });
    const group = screen.getByRole("group", { name: oc.textTolerable });
    for (const b of within(group).getAllByRole("button"))
      expect(b).toHaveAttribute("aria-pressed", "false");
    // The typed interval is shown as data for the analyst, with no suggested answer.
    expect(screen.getByText("P-F interval: 720 operating h")).toBeInTheDocument();
  });

  it("asks the task questions again when a safety failure turns out hidden (G6)", async () => {
    // Pre-filled as the study does for a safety row: its multiple failure is dangerous too.
    const safety = {
      ...answers,
      safety_or_environmental: true,
      multiple_failure_affects_safety: true,
    };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm")
        return { ...rcm, rows: [{ ...rcmRow, answers: safety, prefilled: safety }] };
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const q = enReliability.rams.rcm.q;
    await screen.findByText(q.failure_evident.text);
    answerQ("safety_or_environmental", true);
    fireEvent.click(
      within(
        screen.getByRole("group", { name: q.scheduled_restoration_feasible.textTolerable }),
      ).getByRole("button", { name: "Yes" }),
    );
    // Hidden: the restoration must now bring the multiple failure's risk to a tolerable level,
    // another judgement than the failure's; the criterion stays tolerable risk.
    answerQ("failure_evident", false);
    for (const b of within(
      screen.getByRole("group", { name: q.scheduled_restoration_feasible.textTolerableHidden }),
    ).getAllByRole("button"))
      expect(b).toHaveAttribute("aria-pressed", "false");
  });

  it("only suggests from a P-F interval: the analyst's answer stands (G6)", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const oc = enReliability.rams.rcm.q.on_condition_feasible;
    await screen.findByText(oc.text);
    const pressed = (name: "Yes" | "No") =>
      within(screen.getByRole("group", { name: oc.text })).getByRole("button", { name });
    fireEvent.change(pfField(), { target: { value: "720" } });
    expect(screen.getByText("Suggestion: Yes · P-F interval: 720 operating h")).toBeInTheDocument();
    expect(pressed("Yes")).toHaveAttribute("aria-pressed", "false");
    // The analyst judges a check inside the interval impractical: No stays through edits.
    answerQ("on_condition_feasible", false);
    fireEvent.change(pfField(), { target: { value: "800" } });
    expect(pressed("No")).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(pfField(), { target: { value: "" } });
    expect(pressed("No")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(enReliability.rams.rcm.basis.pf_unknown)).toBeInTheDocument();
  });

  it("shows the data and their suggestion when a row prepared on safety is judged on cost (G6)", async () => {
    const safetyAnswers = { ...answers, safety_or_environmental: true };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm")
        return {
          ...rcm,
          rows: [
            {
              ...rcmRow,
              answers: safetyAnswers,
              prefilled: { ...safetyAnswers, scheduled_restoration_feasible: false },
              bases: [
                {
                  question: "scheduled_restoration_feasible",
                  basis: "tolerable_risk_analyst",
                  score: null,
                  value: 2.1,
                  evidence: "weibull_wear_out",
                },
              ],
            },
          ],
        };
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const rq = enReliability.rams.rcm.q.scheduled_restoration_feasible;
    await screen.findByText(rq.textTolerable);
    // The analyst finds no safety consequence: worth doing is now a matter of cost.
    answerQ("safety_or_environmental", false);
    expect(await screen.findByText(rq.text)).toBeInTheDocument();
    expect(screen.getByText("Suggestion: Yes · clear wear-out, β = 2.10")).toBeInTheDocument();
    expect(
      screen.queryByText(new RegExp(enReliability.rams.rcm.basis.tolerable_risk_analyst)),
    ).not.toBeInTheDocument();
  });

  it("asks the task questions again when the consequence changes the criterion (G6)", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const rq = enReliability.rams.rcm.q.scheduled_restoration_feasible;
    await screen.findByText(rq.text);
    answerQ("failure_evident", true);
    answerQ("safety_or_environmental", false);
    answerQ("scheduled_restoration_feasible", true);
    expect(
      within(screen.getByRole("group", { name: rq.text })).getByRole("button", { name: "Yes" }),
    ).toHaveAttribute("aria-pressed", "true");
    // Cost-effective "Yes" does not say the task makes the risk tolerable: asked again.
    answerQ("safety_or_environmental", true);
    for (const b of within(screen.getByRole("group", { name: rq.textTolerable })).getAllByRole(
      "button",
    ))
      expect(b).toHaveAttribute("aria-pressed", "false");
    // The consequence answers stay as given.
    expect(
      within(
        screen.getByRole("group", { name: enReliability.rams.rcm.q.failure_evident.text }),
      ).getByRole("button", { name: "Yes" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the analyst basis of a safety row with the evidence the data give (G6)", async () => {
    const safetyAnswers = { ...answers, safety_or_environmental: true };
    const safety: RcmWorksheet = {
      ...rcm,
      rows: [
        {
          ...rcmRow,
          answers: safetyAnswers,
          prefilled: safetyAnswers,
          bases: [
            {
              question: "scheduled_restoration_feasible",
              basis: "tolerable_risk_analyst",
              score: null,
              value: 2.1,
              evidence: "weibull_wear_out",
            },
          ],
          recommendation: { ...timeBased, worth_doing_criterion: "tolerable_risk" },
        },
      ],
    };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return safety;
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    // One short line under the question; the analyst's part is explained behind the criterion "?".
    expect(await screen.findByText("Clear wear-out, β = 2.10")).toBeInTheDocument();
    expect(
      screen.queryByText(enReliability.rams.rcm.basis.tolerable_risk_analyst),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: `Help: ${enReliability.rams.rcm.criterionLabel}` }),
    );
    expect(
      await screen.findByText(enReliability.rams.rcm.basis.tolerable_risk_analyst),
    ).toBeInTheDocument();
    expect(screen.getByText(enReliability.rams.rcm.criterion.tolerable_risk)).toBeInTheDocument();
    expect(
      screen.getByText(enReliability.rams.rcm.q.scheduled_restoration_feasible.textTolerable),
    ).toBeInTheDocument();
  });

  it("lists the decision path step by step, names tactics briefly and keeps the P-F help behind its '?'", async () => {
    const decided: RcmRow = {
      ...rcmRow,
      item_id: rcmRow.item_id + 1,
      component_label: "Coupling bearing",
      saved: {
        decision_id: 71,
        row_version: 1,
        selected_tactic: "time_based",
        recommended_tactic: "time_based",
        justification: "Follows the RCM logic.",
        path: timeBased.path,
      },
    };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return { ...rcm, rows: [rcmRow, decided] };
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    const rcmText = enReliability.rams.rcm;

    // Mode list: a decided mode shows the tactic's short name, its full name on hover; a mode not
    // yet decided says so.
    await screen.findByRole("table");
    const chip = within(modesTable()).getByText(rcmText.tacticShort.time_based);
    expect(chip.closest("[title]")).toHaveAttribute("title", rcmText.tactic.time_based);
    expect(within(modesTable()).getByText(rcmText.undecided)).toBeInTheDocument();

    // The path is a named list: each step is heard on its own, the whole path is the hover title.
    // A saved decision counts as answered, so its path is shown.
    select("Coupling bearing");
    const path = await screen.findByRole("list", { name: rcmText.pathLabel });
    // The editor is headed by the mode alone (its tab names the step), whole on hover.
    const heading = screen.getByRole("heading", {
      name: `Coupling bearing · ${rcmRow.mode_label}`,
    });
    expect(heading).toHaveAttribute("title", `Coupling bearing · ${rcmRow.mode_label}`);
    const steps = [
      rcmText.path.evident_yes,
      rcmText.path.safety_environmental_no,
      rcmText.path.operational_yes,
      rcmText.path.on_condition_no,
    ];
    expect(
      within(path)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([steps[0], ...steps.slice(1).map((step) => `→${step}`)]);
    expect(path).toHaveAttribute("title", steps.join(" → "));

    // The P-F guidance is behind the field's "?".
    const pfLabel = rcmText.pfInterval.replace("{{unit}}", enReliability.rams.units.opHours);
    expect(screen.queryByText(rcmText.pfHelp)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `Help: ${pfLabel}` }));
    expect(await screen.findByText(rcmText.pfHelp)).toBeInTheDocument();
  });

  it("asks every question with no answer ticked in advance, shows the suggestion, then records the tactic (L2-15)", async () => {
    const saved: RcmWorksheet = {
      ...rcm,
      rows: [
        {
          ...rcmRow,
          answers: { ...answers, on_condition_feasible: true },
          pf_interval_hours: 720,
          saved: {
            decision_id: 90,
            row_version: 1,
            selected_tactic: "condition_based",
            recommended_tactic: "condition_based",
            justification: "",
            path: [],
          },
        },
      ],
    };
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") {
        const a = (args as { answers: typeof answers }).answers;
        return a.on_condition_feasible
          ? {
              ...timeBased,
              recommended_tactic: "condition_based",
              path: [...timeBased.path.slice(0, 3), "on_condition:yes"],
            }
          : timeBased;
      }
      if (cmd === "save_reliability_study_rcm_decision") return saved;
      throw new Error(`unexpected ${cmd}`);
    });
    const onDecide = vi.fn();
    render(<Harness onDecide={onDecide} />);

    // Plain labels, no answer pressed, no recommendation until every question is answered.
    expect(
      await screen.findByText(enReliability.rams.rcm.q.failure_evident.text),
    ).toBeInTheDocument();
    expect(screen.queryByText("H")).not.toBeInTheDocument();
    for (const b of screen.getAllByRole("button", { name: /^(Yes|No)$/ }))
      expect(b).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByText("Answer the 6 remaining questions to get the recommended tactic."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save the RCM decision/ })).toBeDisabled();
    // The data only suggest an answer, with their basis.
    expect(screen.getByText("Suggestion: Yes · clear wear-out, β = 2.10")).toBeInTheDocument();
    expect(screen.getByText("Suggestion: Yes · detection 4")).toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalledWith("preview_rcm_recommendation", expect.anything());

    // A known P-F interval suggests "monitoring possible"; the analyst answers.
    fireEvent.change(pfField(), { target: { value: "720" } });
    expect(screen.getByText("Suggestion: Yes · P-F interval: 720 operating h")).toBeInTheDocument();
    answerQ("on_condition_feasible", true);
    answerQ("failure_evident", true);
    answerQ("safety_or_environmental", false);
    answerQ("operational_impact", true);
    answerQ("scheduled_restoration_feasible", true);
    answerQ("scheduled_discard_feasible", true);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("preview_rcm_recommendation", {
        answers: expect.objectContaining({ on_condition_feasible: true }),
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: /Tactic retained/ })).toHaveValue(
        "condition_based",
      ),
    );
    // Monitoring at half the P-F interval: the interval is filled, never left as "…".
    expect(screen.getByText(/every 360 operating h/)).toBeInTheDocument();
    expect(screen.queryByText(/…/, { ignore: "script, style, option" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Save the RCM decision/ }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_rcm_decision", {
        input: expect.objectContaining({
          study_id: 7,
          fmeca_item_id: 31,
          selected_tactic: "condition_based",
          pf_interval_hours: 720,
          answers: expect.objectContaining({ on_condition_feasible: true, weibull_beta: 2.1 }),
        }),
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Send to decisions/ })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Send to decisions/ }));
    expect(onDecide).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "one_off_wo", fmecaItemId: 31, rcmDecisionId: 90 }),
    );
    expect(onDecide.mock.calls[0]?.[0].title).toContain("360");
  });

  it("refuses running a critical mode to failure: flagged, not offered, a task must be chosen (L2-15)", async () => {
    const runToFailure = {
      consequence_category: "operational",
      recommended_tactic: "run_to_failure",
      redesign_compulsory: false,
      path: ["evident:yes", "safety_environmental:no", "operational:yes", "on_condition:no"],
      worth_doing_criterion: "cost_effective",
    };
    const critical: RcmWorksheet = {
      ...rcm,
      rows: [{ ...rcmRow, rpn: 392, replacement_interval_hours: null }],
    };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return critical;
      if (cmd === "preview_rcm_recommendation") return runToFailure;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    await screen.findByText(enReliability.rams.rcm.q.failure_evident.text);
    answerQ("failure_evident", true);
    answerQ("safety_or_environmental", false);
    answerQ("operational_impact", true);
    answerQ("on_condition_feasible", false);
    answerQ("scheduled_restoration_feasible", false);
    answerQ("scheduled_discard_feasible", false);
    expect(
      await screen.findByText("Critical mode: RPN 392, plant critical threshold 150"),
    ).toBeInTheDocument();
    const tactic = screen.getByRole("combobox", { name: /Tactic retained/ });
    expect(tactic).toHaveValue("");
    expect(
      screen.getByRole("option", { name: "Run to failure (refused: critical mode)" }),
    ).toBeDisabled();
    const save = screen.getByRole("button", { name: /Save the RCM decision/ });
    expect(save).toBeDisabled();
    fireEvent.change(tactic, { target: { value: "redesign" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Justification/), {
      target: { value: "Bearing seizure stops the line" },
    });
    expect(save).toBeEnabled();
  });

  it("states an age-based task without an established interval in words, never with '…'", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm")
        return { ...rcm, rows: [{ ...rcmRow, replacement_interval_hours: null }] };
      if (cmd === "preview_rcm_recommendation") return timeBased;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    await screen.findByText(enReliability.rams.rcm.q.failure_evident.text);
    answerQ("failure_evident", true);
    answerQ("safety_or_environmental", false);
    answerQ("operational_impact", true);
    answerQ("on_condition_feasible", false);
    answerQ("scheduled_restoration_feasible", true);
    answerQ("scheduled_discard_feasible", true);
    expect(
      await screen.findByText(
        /Step 2 gives no economic interval: set the interval in the decision\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/…/, { ignore: "script, style, option" })).not.toBeInTheDocument();
  });

  it("sends the user back to the FMECA when no row exists", async () => {
    mockInvoke.mockResolvedValue({ ...rcm, rows: [] });
    const onGoFmeca = vi.fn();
    render(<Harness onGoFmeca={onGoFmeca} />);
    fireEvent.click(await screen.findByRole("button", { name: "Go to the FMECA" }));
    expect(onGoFmeca).toHaveBeenCalled();
  });
});

/** Answers a question by its plain text (en catalogue). */
const answerQuestion = (q: keyof typeof enReliability.rams.rcm.q, yes: boolean) =>
  fireEvent.click(
    within(screen.getByRole("group", { name: enReliability.rams.rcm.q[q].text })).getByRole(
      "button",
      { name: yes ? "Yes" : "No" },
    ),
  );
/** The six questions of a visible, operational failure, answered the way the engine reads them. */
const answerAll = () => {
  answerQuestion("failure_evident", true);
  answerQuestion("safety_or_environmental", false);
  answerQuestion("operational_impact", true);
  answerQuestion("on_condition_feasible", false);
  answerQuestion("scheduled_restoration_feasible", true);
  answerQuestion("scheduled_discard_feasible", true);
};

const decidedRow = (over: Partial<RcmRow>, tactic: string): RcmRow => ({
  ...rcmRow,
  saved: {
    decision_id: 70 + (over.item_id ?? 0),
    row_version: 1,
    selected_tactic: tactic,
    recommended_tactic: tactic,
    justification: "Follows the RCM logic.",
    path: timeBased.path,
  },
  ...over,
});

describe("RcmWorkspace canvas", () => {
  it("puts the four cards on the canvas and the two tabs in the panel", async () => {
    answerWith(rcm);
    render(<Harness />);
    await screen.findByRole("table");
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_study_rcm", { studyId: 7 });
    expect(within(panel()).getByRole("table", { name: "Modes" })).toBeInTheDocument();
    for (const kind of ["questions", "recommendation", "summary", "tactics"]) {
      expect(card(kind)).not.toBeNull();
    }
    const tabs = within(screen.getByRole("tablist", { name: "Document tables" })).getAllByRole(
      "tab",
    );
    expect(tabs.map((x) => x.textContent)).toEqual(["Modes", "Study"]);
    fireEvent.click(screen.getByRole("tab", { name: "Study" }));
    expect(screen.getByText("Scope of the study")).toBeInTheDocument();
    // Nothing to flag on a clean first view.
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  it("lists the modes in the panel and shows the selected mode's facts at its foot", async () => {
    const coupling = decidedRow(
      { item_id: 32, component_label: "Coupling bearing", rpn: 200 },
      "time_based",
    );
    answerWith({ ...rcm, rows: [rcmRow, coupling] });
    render(<Harness />);
    await screen.findByRole("table");
    // The first mode is selected: its facts are in the inspector, its questions on the canvas.
    expect(
      within(inspector()).getByText("Drive-end bearing · Bearing seizure"),
    ).toBeInTheDocument();
    expect(within(inspector()).getByText("RPN 140, threshold 150")).toBeInTheDocument();
    expect(modeRow("Drive-end bearing")).toHaveAttribute("aria-selected", "true");
    expect(
      within(card("questions")).getByRole("heading", { name: /Drive-end bearing/ }),
    ).toBeTruthy();

    select("Coupling bearing");
    expect(within(inspector()).getByText("Coupling bearing · Bearing seizure")).toBeInTheDocument();
    expect(within(inspector()).getByText("RPN 200, threshold 150")).toBeInTheDocument();
    expect(within(inspector()).getByText("Fixed-age")).toBeInTheDocument();
    expect(
      within(card("questions")).getByRole("heading", { name: /Coupling bearing/ }),
    ).toBeTruthy();

    // A card selected on the canvas keeps its own inspector.
    selectCard("tactics");
    expect(within(inspector()).getByText("Tactics")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Remove from canvas" })).toBeEnabled();
    select("Drive-end bearing");
    expect(within(inspector()).getByText("RPN 140, threshold 150")).toBeInTheDocument();
  });

  it("shows the key figures and how the decided modes spread over the tactics; a bar selects the first mode with that tactic", async () => {
    const rows = [
      rcmRow,
      decidedRow({ item_id: 32, component_label: "Coupling bearing", rpn: 200 }, "time_based"),
      decidedRow({ item_id: 33, component_label: "Shaft seal", rpn: 160 }, "redesign"),
    ];
    answerWith({ ...rcm, rows });
    render(<Harness />);
    await screen.findByRole("table");
    const figures = within(card("summary"));
    expect(figures.getByText("Modes").nextElementSibling).toHaveTextContent("3");
    expect(figures.getByText("Decided").nextElementSibling).toHaveTextContent("2");
    expect(figures.getByText("To decide").nextElementSibling).toHaveTextContent("1");
    expect(figures.getByText("Critical").nextElementSibling).toHaveTextContent("2");

    const bars = within(card("tactics"));
    expect(bars.getByRole("button", { name: /^Fixed-age/ })).toHaveTextContent("1");
    expect(bars.getByRole("button", { name: /^On-condition/ })).toBeDisabled();
    fireEvent.click(bars.getByRole("button", { name: /^Redesign/ }));
    expect(within(inspector()).getByText("Shaft seal · Bearing seizure")).toBeInTheDocument();
    expect(bars.getByRole("button", { name: /^Redesign/ })).toHaveAttribute("aria-pressed", "true");
    expect(modeRow("Shaft seal")).toHaveAttribute("aria-selected", "true");
  });

  it("says in words, on the key figures card and in the Modes tab, that rows are still to rate", async () => {
    answerWith({ ...rcm, rows_to_review: 1 });
    render(<Harness />);
    await screen.findByRole("table");
    expect(within(card("summary")).getByText("1 row to review not counted")).toBeInTheDocument();
    expect(within(panel()).getByText("1 row to review not counted")).toBeInTheDocument();
    expect(screen.getAllByText("1 row to review not counted")).toHaveLength(2);
    expect(screen.getAllByText(enReliability.rams.rcm.rowsToReviewBody)).toHaveLength(2);
    // Taking the card off the canvas does not hide the notice.
    selectCard("summary");
    fireEvent.click(within(inspector()).getByRole("button", { name: "Remove from canvas" }));
    expect(screen.getAllByText("1 row to review not counted")).toHaveLength(1);
    expect(within(panel()).getByText("1 row to review not counted")).toBeInTheDocument();
  });

  it("has a palette tool for each card, off while the card is on the canvas, and puts one back", async () => {
    answerWith(rcm);
    render(<Harness />);
    await screen.findByRole("table");
    const palette = screen.getByRole("navigation", { name: "Diagram tools" });
    for (const name of [
      "Questions card",
      "Recommended task card",
      "Key figures card",
      "Tactics card",
    ]) {
      expect(within(palette).getByRole("button", { name })).toBeDisabled();
    }
    selectCard("tactics");
    fireEvent.click(within(inspector()).getByRole("button", { name: "Remove from canvas" }));
    expect(card("tactics")).toBeNull();
    expect(within(palette).getByRole("button", { name: "Tactics card" })).toBeEnabled();
  });

  it("flags unsaved answers, and starts again from the saved decision when another mode is selected", async () => {
    const coupling = decidedRow({ item_id: 32, component_label: "Coupling bearing" }, "time_based");
    answerWith({ ...rcm, rows: [rcmRow, coupling] });
    render(<Harness />);
    await screen.findByRole("table");
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    answerQuestion("failure_evident", true);
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    expect(
      screen.getByText("Answer the 5 remaining questions to get the recommended tactic."),
    ).toBeInTheDocument();

    // Another mode: its own (saved) decision, nothing carried over.
    select("Coupling bearing");
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(screen.queryByText(/remaining questions/)).toBeNull();
    // Back on the first one: its answers wait again.
    select("Drive-end bearing");
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    for (const b of screen.getAllByRole("button", { name: /^(Yes|No)$/ })) {
      expect(b).toHaveAttribute("aria-pressed", "false");
    }
    expect(
      screen.getByText("Answer the 6 remaining questions to get the recommended tactic."),
    ).toBeInTheDocument();
  });

  it("keeps saving off and says so while the recommendation cannot be recomputed, then recovers on retry", async () => {
    let fail = true;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") {
        if (fail) throw new Error("engine down");
        return timeBased;
      }
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    await screen.findByRole("table");
    answerAll();
    expect(await screen.findByText(enReliability.rams.rcm.previewError)).toBeInTheDocument();
    expect(screen.getByText("Recommendation not recomputed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save the RCM decision/ })).toBeDisabled();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Recompute" }));
    await waitFor(() => expect(screen.queryByText("Recommendation not recomputed")).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Save the RCM decision/ })).toBeEnabled(),
    );
    expect(screen.getByRole("combobox", { name: /Tactic retained/ })).toHaveValue("time_based");
  });

  it("flags a critical mode on the canvas and in the panel", async () => {
    answerWith({ ...rcm, rows: [{ ...rcmRow, rpn: 392 }] });
    render(<Harness />);
    await screen.findByRole("table");
    expect(screen.getByText("Critical mode: RPN 392 / 150")).toBeInTheDocument();
    expect(within(card("summary")).getByText("Critical").nextElementSibling).toHaveTextContent("1");
  });

  it("keeps the save button visible but disabled, with the right it needs, and says it is read-only (L2-24)", async () => {
    answerWith(rcm);
    deniedRights = [P.RAM_ANALYZE];
    render(<Harness />);
    await screen.findByRole("table");
    const save = screen.getByRole("button", { name: /Save the RCM decision/ });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", expect.stringMatching(/^Right required: /));
    expect(screen.getAllByRole("note")[0]).toHaveTextContent(/^Read-only: /);
    expect(screen.getByRole("button", { name: /Send to decisions/ })).toBeDisabled();
  });

  it("offers no change on an archived study or a frozen worksheet", async () => {
    answerWith(rcm);
    const first = render(<Harness study={{ ...study, status: "archived" }} editable={false} />);
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: /Save the RCM decision/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Send to decisions/ })).toBeNull();
    for (const b of screen.getAllByRole("button", { name: /^(Yes|No)$/ })) expect(b).toBeDisabled();
    first.unmount();

    answerWith({ ...rcm, editable: false });
    render(<Harness />);
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: /Save the RCM decision/ })).toBeNull();
    for (const b of screen.getAllByRole("button", { name: /^(Yes|No)$/ })) expect(b).toBeDisabled();
  });

  it("offers a way to the FMECA over the empty canvas, with the notices of the worksheet", async () => {
    answerWith({ ...rcm, rows: [], grids_review: "former_grids_unreadable" });
    render(<Harness />);
    // The grid says it is empty and the callout over the canvas says so too.
    expect(await screen.findAllByText("No mode to decide")).toHaveLength(2);
    // The warning is on the key figures card and in the Modes tab, not a third time on the callout.
    expect(screen.getAllByText("Maintafox grids in place, plant grids to review")).toHaveLength(2);
    expect(
      within(panel()).getAllByText("Maintafox grids in place, plant grids to review"),
    ).toHaveLength(1);
    expect(within(card("questions")).getByText("No mode selected.")).toBeInTheDocument();
    expect(within(card("summary")).getByText("Modes").nextElementSibling).toHaveTextContent("0");
    expect(within(card("tactics")).getByText(/No decision recorded yet/)).toBeInTheDocument();
  });

  it("offers a retry when the first load fails", async () => {
    let fail = true;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd !== "get_reliability_study_rcm") throw new Error(`unexpected ${cmd}`);
      if (fail) throw new Error("engine down");
      return rcm;
    });
    render(<Harness />);
    const retry = await screen.findByRole("button", { name: /retry|try again/i });
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByRole("table")).toBeTruthy();
  });
});

describe("RcmWorkspace editor", () => {
  const pfField = () =>
    screen.getByLabelText(
      enReliability.rams.rcm.pfInterval.replace("{{unit}}", enReliability.rams.units.opHours),
    );
  const saveButton = () => screen.getByRole("button", { name: /Save the RCM decision/ });
  const sendButton = () => screen.getByRole("button", { name: /Send to decisions/ });
  const tacticBox = () => screen.getByRole("combobox", { name: /Tactic retained/ });
  const justificationBox = () => screen.getByLabelText(/Justification/) as HTMLTextAreaElement;

  /** A preview the test settles by hand, in the order it chooses. */
  function deferredPreview() {
    const calls: { answers: unknown; resolve: (v: unknown) => void }[] = [];
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_reliability_study_rcm") return { ...rcm, rows: [rcmRow, rowTwo] };
      if (cmd === "preview_rcm_recommendation") {
        return new Promise((resolve) => {
          calls.push({ answers: (args as { answers: unknown }).answers, resolve });
        });
      }
      throw new Error(`unexpected ${cmd}`);
    });
    return calls;
  }
  const rowTwo: RcmRow = { ...rcmRow, item_id: 32, component_label: "Coupling bearing" };
  const redesign = { ...timeBased, recommended_tactic: "redesign" };

  it("drops a recommendation that comes back after another mode was selected", async () => {
    const calls = deferredPreview();
    render(<Harness />);
    await screen.findByRole("table");
    answerAll();
    await waitFor(() => expect(calls).toHaveLength(1));

    select("Coupling bearing");
    calls[0]?.resolve(redesign);
    // Let the late result land (a stale one must change nothing).
    await new Promise((r) => setTimeout(r, 50));
    expect(tacticBox()).toHaveValue("");
    expect(screen.queryByText("Recommendation not recomputed")).toBeNull();

    // Back on the first mode, nothing was kept from the dropped result.
    select("Drive-end bearing");
    expect(tacticBox()).toHaveValue("");
    expect(
      screen.getByText("Answer the 6 remaining questions to get the recommended tactic."),
    ).toBeInTheDocument();
  });

  it("drops a recommendation computed for answers that changed since, keeping the latest", async () => {
    const calls = deferredPreview();
    render(<Harness />);
    await screen.findByRole("table");
    answerAll();
    await waitFor(() => expect(calls).toHaveLength(1));

    // The analyst changes an answer while the first computation is still running.
    answerQuestion("scheduled_discard_feasible", false);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]?.answers).toEqual(
      expect.objectContaining({ scheduled_discard_feasible: false }),
    );
    calls[1]?.resolve(timeBased);
    await waitFor(() => expect(tacticBox()).toHaveValue("time_based"));
    // The first one finishes last: it must not overwrite the recommendation of the latest answers.
    calls[0]?.resolve(redesign);
    await new Promise((r) => setTimeout(r, 50));
    expect(tacticBox()).toHaveValue("time_based");
  });

  it("disables saving while the P-F interval is zero, and enables it again with a valid one", async () => {
    answerWith(rcm);
    render(<Harness />);
    await screen.findByRole("table");
    answerAll();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    fireEvent.change(pfField(), { target: { value: "0" } });
    expect(pfField()).toHaveAttribute("aria-invalid", "true");
    expect(saveButton()).toBeDisabled();

    fireEvent.change(pfField(), { target: { value: "720" } });
    expect(pfField()).not.toHaveAttribute("aria-invalid");
    expect(saveButton()).toBeEnabled();
    // No interval at all is allowed.
    fireEvent.change(pfField(), { target: { value: "" } });
    expect(saveButton()).toBeEnabled();
  });

  it("records the justification trimmed, and keeps the form on screen after saving the same mode", async () => {
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "get_reliability_study_rcm") return rcm;
      if (cmd === "preview_rcm_recommendation") return timeBased;
      if (cmd === "save_reliability_study_rcm_decision") {
        const input = (
          args as {
            input: { answers: typeof answers; selected_tactic: string; justification: string };
          }
        ).input;
        return {
          ...rcm,
          rows: [
            {
              ...rcmRow,
              answers: input.answers,
              saved: {
                decision_id: 91,
                row_version: 1,
                selected_tactic: input.selected_tactic,
                recommended_tactic: "time_based",
                justification: input.justification,
                path: timeBased.path,
              },
            },
          ],
        };
      }
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    await screen.findByRole("table");
    answerAll();
    await waitFor(() => expect(tacticBox()).toHaveValue("time_based"));
    // A tactic other than the recommended one asks for a justification.
    fireEvent.change(tacticBox(), { target: { value: "redesign" } });
    expect(saveButton()).toBeDisabled();
    fireEvent.change(justificationBox(), { target: { value: "   " } });
    expect(saveButton()).toBeDisabled();
    fireEvent.change(justificationBox(), { target: { value: "  Seal leaks again  " } });
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_rcm_decision", {
        input: expect.objectContaining({
          selected_tactic: "redesign",
          justification: "Seal leaks again",
        }),
      }),
    );
    // The worksheet that comes back updates the row; the form is not started again: the text
    // being typed is still there (untrimmed), the answers and the tactic stay.
    await waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull());
    expect(justificationBox().value).toBe("  Seal leaks again  ");
    expect(tacticBox()).toHaveValue("redesign");
    expect(
      within(
        screen.getByRole("group", {
          name: enReliability.rams.rcm.q.scheduled_discard_feasible.text,
        }),
      ).getByRole("button", { name: "Yes" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(sendButton()).toBeEnabled();
  });

  it("flags a changed P-F interval or justification of a saved decision as unsaved, and clears the flag when put back", async () => {
    const saved = decidedRow({ item_id: 31, pf_interval_hours: 720 }, "redesign");
    answerWith({ ...rcm, rows: [saved] });
    render(<Harness />);
    await screen.findByRole("table");
    expect(justificationBox().value).toBe("Follows the RCM logic.");
    expect(screen.queryByText("Unsaved changes")).toBeNull();

    fireEvent.change(pfField(), { target: { value: "800" } });
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.change(pfField(), { target: { value: "720" } });
    expect(screen.queryByText("Unsaved changes")).toBeNull();

    fireEvent.change(justificationBox(), { target: { value: "Another reason" } });
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    fireEvent.change(justificationBox(), { target: { value: "Follows the RCM logic. " } });
    // Spaces at the ends are not a change: they are trimmed when saved.
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  it("does not offer a run-to-failure decision to the decision log", async () => {
    answerWith({ ...rcm, rows: [decidedRow({ item_id: 31 }, "run_to_failure")] });
    render(<Harness />);
    await screen.findByRole("table");
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAttribute("title", enReliability.rams.rcm.noTask);
  });

  it("selects a mode of the list with the keyboard", async () => {
    const coupling = decidedRow({ item_id: 32, component_label: "Coupling bearing" }, "time_based");
    answerWith({ ...rcm, rows: [rcmRow, coupling] });
    render(<Harness />);
    await screen.findByRole("table");
    const row = modeRow("Coupling bearing");
    expect(row).toHaveAttribute("tabindex", "0");
    row.focus();
    expect(row).toHaveFocus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(modeRow("Coupling bearing")).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByText("Coupling bearing · Bearing seizure")).toBeInTheDocument();
    fireEvent.keyDown(modeRow("Drive-end bearing"), { key: " " });
    expect(modeRow("Drive-end bearing")).toHaveAttribute("aria-selected", "true");
  });
});
