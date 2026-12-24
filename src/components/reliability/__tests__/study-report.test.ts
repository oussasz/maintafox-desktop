import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";

import { buildCsv } from "@/export/csv";
import en from "@/i18n/locale-data/en/reliability.json";
import fr from "@/i18n/locale-data/fr/reliability.json";
import type {
  FmecaRow,
  FmecaWorksheet,
  RcmRow,
  RcmWorksheet,
} from "@/services/reliability-model-service";
import type {
  LifeAnalysis,
  ReliabilityStudy,
  StudyDecision,
} from "@/services/reliability-study-service";

import {
  type StudyReport,
  type StudyReportFormat,
  type StudyReportSection,
  type StudyReportWorksheets,
  buildStudyReport,
  studyReportCsvRows,
  studyReportSheet,
} from "../study/study-report";

function format(lng: "fr" | "en" = "fr"): StudyReportFormat {
  const i18n = createInstance();
  void i18n.init({
    lng,
    initImmediate: false,
    ns: ["reliability"],
    defaultNS: "reliability",
    resources: { fr: { reliability: fr }, en: { reliability: en } },
    interpolation: { escapeValue: false },
    parseMissingKeyHandler: (key: string) => `MISSING:${key}`,
  });
  return {
    t: (key, opts) => String(i18n.t(key, opts ?? {})),
    number: (v) => String(v),
    decimal: (v, d) => v.toFixed(d),
    money: (v) => `${v} DA`,
    date: (v) => v.slice(0, 10),
  };
}

const study = (over: Partial<ReliabilityStudy> = {}) =>
  ({
    id: 7,
    title: "Pompes",
    period_start: "2024-10-01T00:00:00Z",
    period_end: "2026-10-01T00:00:00Z",
    failure_mode_code: null,
    failure_mode_label: null,
    method: "fmeca",
    assets: [{ equipment_id: 1, asset_code: "P-101", asset_name: "Pompe" }],
    created_by_name: null,
    ...over,
  }) as ReliabilityStudy;

const noFit = {
  effective_time_basis: "operating",
  n_failures: 1,
  n_suspensions: 0,
  min_failures: 3,
  fit: null,
  fit_issue: "not_enough_failures",
  cost: null,
  pm_plans: [],
  selected_pm_plan_id: null,
} as unknown as LifeAnalysis;

const fitted = {
  ...noFit,
  fit: {
    pattern: "wear_out",
    beta: 2,
    beta_lower: 1.5,
    beta_upper: 3,
    eta: 1000,
    eta_lower: 800,
    eta_upper: 1200,
    b10: 300,
    mean_life: 900,
    rho: null,
  },
  fit_issue: null,
} as unknown as LifeAnalysis;

const fmecaRow = (over: Partial<FmecaRow>): FmecaRow => ({
  item_id: 1,
  row_version: 1,
  component_label: "Roulement",
  failure_mode_id: 5,
  mode_code: "BRD",
  mode_label: "Grippage",
  functional_failure: "",
  failure_effect: "Arrêt",
  failure_mechanism_id: null,
  mechanism_label: "Usure",
  failure_cause_id: null,
  cause_label: "Graissage",
  severity: 7,
  occurrence: 5,
  detectability: 4,
  rpn: 140,
  current_control: "Ronde",
  recommended_action: "Analyse vibratoire",
  occurrence_source: "analyst",
  occurrence_events_per_year: null,
  occurrence_proposal: null,
  severity_class: 4,
  occurrence_class: 3,
  zone: "reduce",
  rcm_decision_id: null,
  rcm_tactic: null,
  decision_id: null,
  decision_status: null,
  review_required: false,
  ...over,
});

const fmeca = (rows: FmecaRow[], review: string | null = null): FmecaWorksheet =>
  ({
    study_id: 7,
    rows,
    rpn_threshold: 120,
    rows_to_review: rows.filter((r) => r.review_required).length,
    scales: { review },
  }) as unknown as FmecaWorksheet;

const rcmRow = (over: Partial<RcmRow>): RcmRow =>
  ({
    item_id: 1,
    component_label: "Roulement",
    mode_label: "Grippage",
    mode_code: "BRD",
    rpn: 140,
    saved: null,
    inspection_interval_hours: null,
    replacement_interval_hours: null,
    decision_id: null,
    decision_status: null,
    ...over,
  }) as RcmRow;

const rcm = (rows: RcmRow[], over: Partial<RcmWorksheet> = {}): RcmWorksheet =>
  ({
    study_id: 7,
    rows,
    time_basis: "operating",
    rows_to_review: 0,
    rpn_threshold: 120,
    ...over,
  }) as RcmWorksheet;

const saved = (tactic: string, justification = ""): RcmRow["saved"] => ({
  decision_id: 3,
  row_version: 1,
  selected_tactic: tactic,
  recommended_tactic: tactic,
  justification,
  path: [],
});

const sheets = (over: Partial<StudyReportWorksheets> = {}): StudyReportWorksheets => ({
  fmeca: fmeca([fmecaRow({})]),
  rcm: rcm([rcmRow({})]),
  ...over,
});

const build = (
  w: StudyReportWorksheets = sheets(),
  s: ReliabilityStudy = study(),
  analysis: LifeAnalysis | null = noFit,
  decisions: StudyDecision[] = [],
  f = format(),
) => buildStudyReport("study", s, analysis, decisions, f, w);

const titles = (r: StudyReport) => r.sections.map((s) => s.title);
const section = (r: StudyReport, title: string) =>
  r.sections.find((s) => s.title === title) as StudyReportSection;

describe("FMECA worksheet in the study report", () => {
  it("has the columns in order and the rows by decreasing RPN, the rows to review last", () => {
    const report = build(
      sheets({
        fmeca: fmeca([
          fmecaRow({ item_id: 1, component_label: "Low", rpn: 60 }),
          fmecaRow({ item_id: 2, component_label: "Old", rpn: 900, review_required: true }),
          fmecaRow({
            item_id: 3,
            component_label: "High",
            rpn: 300,
            zone: "unacceptable",
            functional_failure: "débit nul",
          }),
        ]),
      }),
    );
    const table = section(report, "AMDEC").table;
    expect(table?.columns.map((c) => c.label)).toEqual([
      "Élément",
      "Mode de défaillance",
      "Effet",
      "Mécanisme · cause",
      "Contrôle actuel",
      "G",
      "O",
      "D",
      "IPR",
      "Zone",
      "Action recommandée",
      "Décision de l’étude",
    ]);
    expect(table?.rows.map((r) => r.cells[0])).toEqual(["High", "Low", "Old"]);
    expect(table?.rows[0]?.cells).toEqual([
      "High",
      "BRD · Grippage\nFonction perdue : débit nul",
      "Arrêt",
      "Usure · Graissage",
      "Ronde",
      7,
      5,
      4,
      300,
      "Inacceptable",
      "Analyse vibratoire",
      "—",
    ]);
    expect(table?.rows[2]).toMatchObject({ toReview: true });
    expect(table?.rows[2]?.cells.slice(8, 10)).toEqual(["À revoir", "—"]);
    const after = section(report, "AMDEC").after ?? [];
    expect(after[0]).toContain("Seuil IPR critique de l'usine : 120.");
    expect(after[1]).toContain("1 ligne à revoir non comptée");
    expect(after).toHaveLength(2);
  });

  it("repeats the substitute-grids warning of the screens", () => {
    const report = build(
      sheets({
        fmeca: fmeca([fmecaRow({})], "former_grids_unreadable"),
        rcm: rcm([rcmRow({})], { grids_review: "former_grids_unreadable" }),
      }),
    );
    for (const title of ["AMDEC", "Décision MBF (RCM)"])
      expect(section(report, title).after?.join()).toContain(
        "Grilles Maintafox en place, grilles du site à revoir",
      );
    expect(JSON.stringify(build())).not.toContain("Grilles Maintafox");
  });

  it("words the decision of a row as the decisions section does", () => {
    const decision = {
      id: 9,
      title: "Surveiller",
      action_kind: "one_off_wo",
      status: "rejected",
      proposed_by_id: 1,
      decided_by_id: 1,
      proposed_at: "2026-10-01T00:00:00Z",
    } as StudyDecision;
    const report = build(
      sheets({ fmeca: fmeca([fmecaRow({ decision_id: 9, decision_status: "rejected" })]) }),
      study(),
      noFit,
      [decision],
    );
    expect(section(report, "AMDEC").table?.rows[0]?.cells.at(-1)).toBe("Retirée");
  });
});

describe("RCM table in the study report", () => {
  it("lists mode, RPN, tactic, interval, justification and decision", () => {
    const report = build(
      sheets({
        rcm: rcm([
          rcmRow({ item_id: 1, rpn: 50 }),
          rcmRow({
            item_id: 2,
            rpn: 200,
            saved: saved("condition_based", "Signe visible"),
            inspection_interval_hours: 250,
            replacement_interval_hours: 2160,
            decision_status: "approved",
          }),
          rcmRow({
            item_id: 3,
            rpn: 100,
            saved: saved("time_based"),
            replacement_interval_hours: 2160,
          }),
        ]),
      }),
    );
    const table = section(report, "Décision MBF (RCM)").table;
    expect(table?.columns.map((c) => c.label)).toEqual([
      "Mode de défaillance",
      "IPR",
      "Tactique",
      "Intervalle",
      "Justification",
      "Décision de l’étude",
    ]);
    expect(table?.rows.map((r) => r.cells)).toEqual([
      [
        "Roulement · Grippage",
        200,
        "Maintenance conditionnelle",
        "250 h de marche",
        "Signe visible",
        "Approuvée",
      ],
      [
        "Roulement · Grippage",
        100,
        "Remplacement ou remise en état à âge fixe",
        "2200 h de marche",
        "—",
        "—",
      ],
      ["Roulement · Grippage", 50, "À décider", "—", "—", "—"],
    ]);
  });
});

describe("missing and empty data", () => {
  it("says a worksheet that could not be loaded is missing, with no table", () => {
    const report = build({ fmeca: null, rcm: null });
    for (const title of ["AMDEC", "Décision MBF (RCM)"]) {
      expect(section(report, title).table).toBeUndefined();
      expect(section(report, title).text.join()).toContain("elle manque dans ce rapport");
    }
  });

  it("says an empty worksheet is empty, not missing", () => {
    const report = build({ fmeca: fmeca([]), rcm: rcm([]) });
    expect(section(report, "AMDEC").text).toEqual(["AMDEC vide"]);
    expect(section(report, "AMDEC").table).toBeUndefined();
    expect(section(report, "Décision MBF (RCM)").text).toEqual(["Aucun mode à décider"]);
  });
});

describe("Weibull, decision note and diagrams", () => {
  const weibull = "Analyse de durée de vie (Weibull)";
  const note = fr.rams.memo.title;

  it("prints neither Weibull nor note for a study without Weibull", () => {
    for (const analysis of [noFit, null]) {
      const report = build(sheets(), study(), analysis);
      expect(titles(report)).not.toContain(weibull);
      expect(titles(report)).not.toContain(note);
    }
    // A fit the data gave anyway is shown; a note with no costs is not.
    const report = build(sheets(), study(), fitted);
    expect(titles(report)).toContain(weibull);
    expect(titles(report)).not.toContain(note);
  });

  it("tells a Weibull study why there is no fit, without an empty note", () => {
    const report = build(sheets(), study({ method: "weibull" }), noFit);
    expect(titles(report)).toContain(weibull);
    expect(titles(report)).not.toContain(note);
    expect(titles(build(sheets(), study({ method: "weibull" }), fitted))).toContain(note);
  });

  it("says the diagram or model is not in the report", () => {
    const line = "Ce rapport ne contient pas le diagramme / le modèle : voir l'écran de l'étude.";
    for (const method of ["system", "ishikawa"])
      expect(build(sheets(), study({ method })).sections[0]?.text).toEqual([line]);
    for (const method of ["weibull", "fmeca", "rcm", null])
      expect(build(sheets(), study({ method })).sections[0]?.text).toEqual([]);
  });

  it("keeps the decision note as it was, upright and without worksheets", () => {
    const report = buildStudyReport("note", study(), noFit, [], format());
    expect(report.landscape).toBe(false);
    expect(titles(report)).toEqual([fr.rams.export.scope, note]);
  });
});

describe("outputs", () => {
  const report = () =>
    build(
      sheets({
        fmeca: fmeca([
          fmecaRow({
            component_label: "=HYPERLINK(1)",
            failure_effect: "+cmd",
            current_control: "@sum",
            recommended_action: "- remplacer <b>",
          }),
          fmecaRow({ item_id: 2, rpn: 900, review_required: true }),
        ]),
        rcm: rcm([rcmRow({ saved: saved("redesign", "=1+1") })]),
      }),
    );

  it("gives each worksheet field its own CSV column and neutralises formulas", () => {
    const rows = studyReportCsvRows(report());
    const header = rows.find((r) => r[0] === "AMDEC" && r[1] === "Élément");
    expect(header).toHaveLength(13);
    const csv = buildCsv(["a", "b", "c"], rows);
    expect(csv).toContain("'=HYPERLINK(1);");
    expect(csv).toContain("'+cmd;");
    expect(csv).toContain("'@sum;");
    expect(csv).toContain("'- remplacer <b>;");
    expect(csv).toContain("'=1+1;");
  });

  it("prints the tables landscape, escaped, with the rows to review set apart", () => {
    const sheet = studyReportSheet(report(), "Édité", "fr");
    expect(sheet.paper).toBe("A4-landscape");
    const doc = new DOMParser().parseFromString(sheet.body, "text/html");
    const tables = doc.querySelectorAll("table.sheet");
    expect(tables).toHaveLength(2);
    expect(tables[0]?.querySelectorAll("thead th")).toHaveLength(12);
    expect(tables[0]?.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(tables[0]?.querySelector("tr.review")?.textContent).toContain("À revoir");
    expect(tables[0]?.textContent).toContain("- remplacer <b>");
    expect(doc.querySelector("b")).toBeNull();
    expect(doc.body.textContent).toContain("Seuil IPR critique");
  });

  it.each(["fr", "en"] as const)("has every text in %s", (lng) => {
    for (const w of [
      { fmeca: null, rcm: null },
      { fmeca: fmeca([]), rcm: rcm([]) },
      sheets({
        fmeca: fmeca([fmecaRow({ review_required: true, functional_failure: "x" })], "x"),
        rcm: rcm([rcmRow({ saved: saved("run_to_failure") })], {
          rows_to_review: 2,
          time_basis: "calendar",
          grids_review: "x",
        }),
      }),
    ]) {
      const r = build(w, study({ method: "system" }), fitted, [], format(lng));
      expect(JSON.stringify(r)).not.toContain("MISSING:");
    }
  });
});
