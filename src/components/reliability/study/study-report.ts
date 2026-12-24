/**
 * Printable and CSV report of a reliability study, or of its decision note for management
 * (L2-14). One model feeds both outputs, so the print, the PDF (printed to PDF from the print
 * dialog) and the CSV say the same thing. The study report also carries the FMECA worksheet and
 * the RCM table. Pure: the caller passes the data and the formatters.
 */
import type { CsvCell } from "@/export/csv";
import {
  DOCUMENT_HEADER_PRINT_CSS,
  wrapDocumentHeaderBlock,
} from "@/export/templates/document-header";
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

import { rankByRpn } from "../workspace/fmeca-doc";
import { rcmModeName } from "../workspace/rcm-doc";

import { roundInterval } from "./rams-ui";

export type StudyReportScope = "study" | "note";

export interface StudyReportFormat {
  t: (key: string, opts?: Record<string, unknown>) => string;
  number: (v: number) => string;
  decimal: (v: number, digits: number) => string;
  /** Money in the currency of the study costs (else the plant currency). */
  money: (v: number) => string;
  date: (v: string) => string;
}

export interface StudyReportTable {
  columns: { label: string; numeric?: boolean }[];
  /** `toReview`: a FMECA row whose ratings nobody chose, set apart in print. */
  rows: { cells: (string | number)[]; toReview?: boolean }[];
}

export interface StudyReportSection {
  title: string;
  /** Sentences shown before the rows. */
  text: string[];
  rows: [string, string][];
  table?: StudyReportTable;
  /** Sentences shown under the table. */
  after?: string[];
}

export interface StudyReport {
  title: string;
  /** The study report has wide tables; the decision note stays upright. */
  landscape: boolean;
  sections: StudyReportSection[];
}

/** The worksheets of the study report; null when one could not be loaded. */
export interface StudyReportWorksheets {
  fmeca: FmecaWorksheet | null;
  rcm: RcmWorksheet | null;
}

/** "Label : value" with the spacing of the language. */
function labelled(f: StudyReportFormat, label: string, value: string): string {
  return f.t("rams.export.labelled", { label, value });
}

function scopeSection(
  study: ReliabilityStudy,
  analysis: LifeAnalysis | null,
  f: StudyReportFormat,
): StudyReportSection {
  const { t } = f;
  const basis = analysis?.effective_time_basis ?? null;
  return {
    title: t("rams.export.scope"),
    text: [],
    rows: [
      [t("rams.studyName.name"), study.title],
      [
        t("rams.export.equipment"),
        study.assets.map((a) => `${a.asset_code} · ${a.asset_name}`).join(", "),
      ],
      [
        t("rams.export.period"),
        t("rams.export.periodValue", {
          from: f.date(study.period_start),
          to: f.date(study.period_end),
        }),
      ],
      [
        t("rams.export.mode"),
        study.failure_mode_label
          ? `${study.failure_mode_code ?? ""} · ${study.failure_mode_label}`
          : t("rams.study.allModes"),
      ],
      ...(basis
        ? ([
            [
              t("rams.export.basis"),
              basis === "operating"
                ? t("rams.study.basisUsedOperating")
                : t("rams.study.basisUsedCalendar"),
            ],
          ] as [string, string][])
        : []),
      ...(study.created_by_name
        ? ([[t("rams.export.author"), study.created_by_name]] as [string, string][])
        : []),
    ],
  };
}

function lifeSection(analysis: LifeAnalysis, f: StudyReportFormat): StudyReportSection {
  const { t } = f;
  const fit = analysis.fit;
  const hours = (v: number) => f.number(Math.round(v));
  if (!fit) {
    const issue = analysis.fit_issue ?? "not_enough_failures";
    return {
      title: t("rams.export.lifeTitle"),
      text: [
        labelled(f, t("rams.export.noFit"), t(`rams.life.issue.${issue}.title`)),
        t(`rams.life.issue.${issue}.body`, {
          min: analysis.min_failures,
          count: analysis.n_failures,
        }),
      ],
      rows: [],
    };
  }
  const bounds = (lo: string, hi: string) => t("rams.life.bounds", { lo, hi });
  return {
    title: t("rams.export.lifeTitle"),
    text: [
      labelled(
        f,
        t("rams.export.reading"),
        `${t(`rams.life.pattern.${fit.pattern}.title`)}. ${t(`rams.life.pattern.${fit.pattern}.body`)}`,
      ),
    ],
    rows: [
      [
        t("rams.life.beta"),
        `${f.decimal(fit.beta, 2)} (${bounds(f.decimal(fit.beta_lower, 2), f.decimal(fit.beta_upper, 2))})`,
      ],
      [
        t("rams.life.eta"),
        `${hours(fit.eta)} h (${bounds(hours(fit.eta_lower), hours(fit.eta_upper))})`,
      ],
      [t("rams.life.b10"), `${hours(fit.b10)} h`],
      [t("rams.life.mttf"), `${hours(fit.mean_life)} h`],
      [
        t("rams.life.data"),
        `${f.number(analysis.n_failures)} ${t("rams.life.failuresUnit")} · ${t(
          "rams.life.suspensions",
          { count: analysis.n_suspensions },
        )}`,
      ],
      ...(fit.rho != null
        ? ([[t("rams.life.rho"), f.decimal(fit.rho, 3)]] as [string, string][])
        : []),
    ],
  };
}

function noteSection(
  study: ReliabilityStudy,
  analysis: LifeAnalysis | null,
  f: StudyReportFormat,
): StudyReportSection {
  const { t } = f;
  const section: StudyReportSection = { title: t("rams.memo.title"), text: [], rows: [] };
  if (!analysis?.fit) {
    section.text.push(t("rams.export.noFit"));
    return section;
  }
  const cost = analysis.cost;
  if (!cost) {
    section.text.push(t("rams.export.noCosts"));
    return section;
  }
  const unit =
    analysis.effective_time_basis === "operating"
      ? t("rams.units.opHours")
      : t("rams.units.calHours");
  const plan = analysis.pm_plans.find((p) => p.pm_plan_id === analysis.selected_pm_plan_id) ?? null;
  const current = plan?.interval_hours ?? null;
  const hours = (v: number | null | undefined) => (v == null ? "—" : f.number(Math.round(v)));
  const money = (v: number | null | undefined) => (v == null ? "—" : f.money(v));
  const proposed = cost.proposed?.interval != null ? roundInterval(cost.proposed.interval) : null;
  if (proposed != null) {
    section.text.push(
      `${t(current != null ? "rams.memo.proposeVsCurrent" : "rams.memo.propose", {
        assets: study.assets.map((a) => a.asset_code).join(", "),
        interval: f.number(proposed),
        current: hours(current),
        unit,
      })} ${t("rams.memo.assumptions", {
        planned: money(cost.planned_cost),
        failure: money(cost.failure_cost),
        hpy: hours(analysis.operating_hours_per_year),
        unit,
        count: analysis.asset_count,
      })}`,
    );
  } else {
    section.text.push(t(`rams.memo.noInterval.${cost.rejection ?? "no_benefit"}`));
  }
  const strategies: [string, { cost_rate: number; annual_cost: number | null }][] = [
    [t("rams.memo.rtf"), cost.run_to_failure],
  ];
  if (cost.current)
    strategies.push([
      t("rams.memo.current", { interval: hours(cost.current.interval) }),
      cost.current,
    ]);
  if (cost.proposed && proposed != null)
    strategies.push([t("rams.memo.proposed", { interval: f.number(proposed) }), cost.proposed]);
  for (const [label, s] of strategies) {
    section.rows.push([
      label,
      `${labelled(f, t("rams.memo.colRate", { unit }), money(s.cost_rate))} · ${labelled(
        f,
        t("rams.memo.colAnnual", { count: analysis.asset_count }),
        money(s.annual_cost),
      )}`,
    ]);
  }
  section.rows.push([t("rams.export.plannedCost"), money(cost.planned_cost)]);
  section.rows.push([t("rams.export.failureCost"), money(cost.failure_cost)]);
  return section;
}

/** Status of a decision in words; a proposer's own rejection is a withdrawal. */
function statusKey(d: StudyDecision): string {
  return d.status === "rejected" && d.proposed_by_id != null && d.decided_by_id === d.proposed_by_id
    ? "withdrawn"
    : d.status;
}

function decisionsSection(decisions: StudyDecision[], f: StudyReportFormat): StudyReportSection {
  const { t } = f;
  return {
    title: t("rams.decisions.title"),
    text: decisions.length === 0 ? [t("rams.export.noDecisions")] : [],
    rows: decisions.map((d) => {
      const parts = [t(`rams.decision.kinds.${d.action_kind}`)];
      if (d.action_kind === "pm_interval" && d.proposed_trigger_interval_value != null)
        parts.push(
          t("rams.decisions.newInterval", {
            value: f.number(d.proposed_trigger_interval_value),
            unit: t(`rams.units.interval.${d.proposed_trigger_interval_unit ?? "operating_hours"}`),
          }),
        );
      if (d.asset_code) parts.push(d.asset_code);
      parts.push(t(`rams.decisions.status.${statusKey(d)}`));
      parts.push(
        t("rams.decisions.proposedBy", {
          name: d.proposed_by_name ?? "—",
          date: f.date(d.proposed_at),
        }),
      );
      parts.push(
        d.approver_name
          ? t("rams.decisions.approver", { name: d.approver_name })
          : t("rams.decisions.approverAny"),
      );
      if (d.decided_by_name && d.decided_at && d.status !== "proposed")
        parts.push(
          t(`rams.decisions.decidedBy.${statusKey(d)}`, {
            name: d.decided_by_name,
            date: f.date(d.decided_at),
          }),
        );
      if (d.justification)
        parts.push(t("rams.decisions.justificationText", { text: d.justification }));
      if (d.decision_note) parts.push(d.decision_note);
      return [d.title, parts.join(" · ")];
    }),
  };
}

/** An empty cell of a worksheet table. */
const NONE = "—";

/** Status of the decision of a worksheet row, worded as in the decisions section. */
function rowDecision(
  row: { decision_id: number | null; decision_status: string | null },
  decisions: StudyDecision[],
  f: StudyReportFormat,
): string {
  const decision = decisions.find((d) => d.id === row.decision_id);
  const status = decision ? statusKey(decision) : row.decision_status;
  return status ? f.t(`rams.decisions.status.${status}`) : NONE;
}

/** The substitute-grids warning of the FMECA and RCM screens. */
function gridsWarning(f: StudyReportFormat): string {
  return `${f.t("rams.scales.substituteTitle")}. ${f.t("rams.scales.substituteBody")}`;
}

function fmecaSection(
  ws: FmecaWorksheet | null,
  decisions: StudyDecision[],
  f: StudyReportFormat,
): StudyReportSection {
  const { t } = f;
  const section: StudyReportSection = { title: t("rams.steps.fmeca"), text: [], rows: [] };
  if (!ws) {
    section.text.push(t("rams.export.fmecaMissing"));
    return section;
  }
  const after =
    ws.rows.length > 0 ? [t("rams.fmeca.rpnThreshold", { threshold: ws.rpn_threshold })] : [];
  if (ws.rows_to_review > 0)
    after.push(
      `${t("rams.fmeca.rowsToReview", { count: ws.rows_to_review })}. ${t("rams.fmeca.rowsToReviewBody")}`,
    );
  if (ws.scales.review) after.push(gridsWarning(f));
  section.after = after;
  if (ws.rows.length === 0) {
    section.text.push(t("rams.fmeca.emptyTitle"));
    return section;
  }
  // Highest RPN first; the rows to review are not ranked (their ratings were not chosen).
  const toReview = ws.rows.filter((r) => r.review_required).sort((a, b) => b.rpn - a.rpn);
  const cells = (r: FmecaRow): (string | number)[] => [
    r.component_label || NONE,
    [
      [r.mode_code, r.mode_label].filter(Boolean).join(" · "),
      r.functional_failure
        ? t("rams.fmeca.functionalFailureShort", { text: r.functional_failure })
        : "",
    ]
      .filter(Boolean)
      .join("\n") || NONE,
    r.failure_effect || NONE,
    [r.mechanism_label, r.cause_label].filter(Boolean).join(" · ") || NONE,
    r.current_control || NONE,
    r.severity,
    r.occurrence,
    r.detectability,
    r.review_required ? t("rams.fmeca.toReview") : r.rpn,
    r.review_required ? NONE : t(`rams.fmeca.zone.${r.zone}`),
    r.recommended_action || NONE,
    rowDecision(r, decisions, f),
  ];
  section.table = {
    columns: [
      { label: t("rams.fmeca.colElement") },
      { label: t("rams.fmeca.colMode") },
      { label: t("rams.fmeca.colEffect") },
      { label: t("rams.fmeca.colMechanism") },
      { label: t("rams.fmeca.currentControl") },
      { label: t("rams.fmeca.colS"), numeric: true },
      { label: t("rams.fmeca.colO"), numeric: true },
      { label: t("rams.fmeca.colD"), numeric: true },
      { label: t("rams.fmeca.colRpn"), numeric: true },
      { label: t("rams.export.colZone") },
      { label: t("rams.fmeca.recommendedAction") },
      { label: t("rams.workspace.rcm.inspector.decision") },
    ],
    rows: [...rankByRpn(ws.rows), ...toReview].map((r) => ({
      cells: cells(r),
      ...(r.review_required ? { toReview: true } : {}),
    })),
  };
  return section;
}

/** The interval of the tactic retained: half the P-F interval, or the economic replacement age. */
function rcmInterval(r: RcmRow, unit: string, f: StudyReportFormat): string {
  const tactic = r.saved?.selected_tactic;
  const hours =
    tactic === "condition_based" && r.inspection_interval_hours != null
      ? Math.round(r.inspection_interval_hours)
      : tactic === "time_based" && r.replacement_interval_hours != null
        ? roundInterval(r.replacement_interval_hours)
        : null;
  return hours == null ? NONE : `${f.number(hours)} ${unit}`;
}

function rcmSection(
  ws: RcmWorksheet | null,
  decisions: StudyDecision[],
  f: StudyReportFormat,
): StudyReportSection {
  const { t } = f;
  const section: StudyReportSection = { title: t("rams.steps.rcm"), text: [], rows: [] };
  if (!ws) {
    section.text.push(t("rams.export.rcmMissing"));
    return section;
  }
  const after: string[] = [];
  if (ws.rows_to_review > 0)
    after.push(
      `${t("rams.fmeca.rowsToReview", { count: ws.rows_to_review })}. ${t("rams.rcm.rowsToReviewBody")}`,
    );
  if (ws.grids_review) after.push(gridsWarning(f));
  section.after = after;
  if (ws.rows.length === 0) {
    section.text.push(t("rams.rcm.emptyTitle"));
    return section;
  }
  const unit = ws.time_basis === "operating" ? t("rams.units.opHours") : t("rams.units.calHours");
  section.table = {
    columns: [
      { label: t("rams.fmeca.colMode") },
      { label: t("rams.fmeca.colRpn"), numeric: true },
      { label: t("rams.workspace.rcm.panel.colTactic") },
      { label: t("rams.export.colInterval") },
      { label: t("rams.export.colJustification") },
      { label: t("rams.workspace.rcm.inspector.decision") },
    ],
    rows: [...ws.rows]
      .sort((a, b) => b.rpn - a.rpn)
      .map((r) => ({
        cells: [
          rcmModeName(r) || NONE,
          r.rpn,
          r.saved ? t(`rams.rcm.tactic.${r.saved.selected_tactic}`) : t("rams.rcm.undecided"),
          rcmInterval(r, unit, f),
          r.saved?.justification || NONE,
          rowDecision(r, decisions, f),
        ],
      })),
  };
  return section;
}

/** The report of a whole study, or of its decision note only. */
export function buildStudyReport(
  scope: StudyReportScope,
  study: ReliabilityStudy,
  analysis: LifeAnalysis | null,
  decisions: StudyDecision[],
  f: StudyReportFormat,
  worksheets: StudyReportWorksheets = { fmeca: null, rcm: null },
): StudyReport {
  const scoped = scopeSection(study, analysis, f);
  const sections = [scoped];
  if (scope === "note") {
    sections.push(noteSection(study, analysis, f));
  } else {
    if (study.method === "system" || study.method === "ishikawa")
      scoped.text.push(f.t("rams.export.noDiagram"));
    // A study that is not about Weibull prints it only when the data gave a fit, and the
    // decision note only when that fit led to a cost comparison: never an empty section.
    const weibull = study.method == null || study.method === "weibull";
    if (analysis && (analysis.fit || weibull)) sections.push(lifeSection(analysis, f));
    if (analysis?.fit && (analysis.cost || weibull)) sections.push(noteSection(study, analysis, f));
    sections.push(
      fmecaSection(worksheets.fmeca, decisions, f),
      rcmSection(worksheets.rcm, decisions, f),
      decisionsSection(decisions, f),
    );
  }
  return {
    title:
      scope === "study"
        ? f.t("rams.export.studyTitle", { title: study.title })
        : f.t("rams.export.noteTitle", { title: study.title }),
    landscape: scope === "study",
    sections,
  };
}

/**
 * CSV lines: section, item, value (sentences as lines with an empty item). A worksheet table
 * takes one column per field after the section, under its own header line.
 */
export function studyReportCsvRows(report: StudyReport): CsvCell[][] {
  const rows: CsvCell[][] = [];
  for (const s of report.sections) {
    for (const line of s.text) rows.push([s.title, "", line]);
    for (const [item, value] of s.rows) rows.push([s.title, item, value]);
    if (s.table) {
      rows.push([s.title, ...s.table.columns.map((c) => c.label)]);
      for (const row of s.table.rows) rows.push([s.title, ...row.cells]);
    }
    for (const line of s.after ?? []) rows.push([s.title, "", line]);
  }
  return rows;
}

function esc(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function tableHtml(table: StudyReportTable): string {
  const num = (i: number) => (table.columns[i]?.numeric ? ' class="num"' : "");
  const head = table.columns.map((c, i) => `<th${num(i)}>${esc(c.label)}</th>`).join("");
  const body = table.rows
    .map(
      (r) =>
        `<tr${r.toReview ? ' class="review"' : ""}>${r.cells
          .map((v, i) => `<td${num(i)}>${esc(String(v))}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<table class="sheet"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/** Self-contained A4 document for the print transport (letterhead of the plant on top). */
export function studyReportHtml(
  report: StudyReport,
  letterheadHtml: string,
  printedAt: string,
  lang: string,
): string {
  const sections = report.sections
    .map(
      (s) => `<section${s.table ? ' class="long"' : ""}>
  <h2>${esc(s.title)}</h2>
  ${s.text.map((p) => `<p>${esc(p)}</p>`).join("\n  ")}
  ${
    s.rows.length > 0
      ? `<table class="pairs"><tbody>${s.rows
          .map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`)
          .join("")}</tbody></table>`
      : ""
  }
  ${s.table ? tableHtml(s.table) : ""}
  ${(s.after ?? []).map((p) => `<p class="after">${esc(p)}</p>`).join("\n  ")}
</section>`,
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
  <meta charset="utf-8" />
  <title>${esc(report.title)}</title>
  <style>
    @page { size: A4${report.landscape ? " landscape" : ""}; margin: ${report.landscape ? 12 : 15}mm; }
    body { font-family: Arial, sans-serif; margin: 0; padding: 16px 24px; font-size: 11px; color: #222; }
    h1 { font-size: 16px; margin: 0 0 2px; }
    .printed { color: #666; font-size: 10px; margin: 0 0 14px; }
    section { margin-bottom: 14px; page-break-inside: avoid; }
    section.long { page-break-inside: auto; }
    h2 { font-size: 12px; background: #eee; padding: 4px 8px; margin: 0 0 6px; border-left: 3px solid #555; }
    p { margin: 0 0 6px; line-height: 1.4; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #ccc; padding: 4px 6px; text-align: left; vertical-align: top; font-size: 10px; }
    th { background: #f6f6f6; font-weight: 600; }
    .pairs th { width: 32%; }
    .sheet th, .sheet td { font-size: 9px; padding: 3px 4px; overflow-wrap: break-word; }
    .sheet td { white-space: pre-line; }
    .sheet .num { text-align: right; width: 1%; white-space: nowrap; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    tr.review td { background: #fdf0d0; font-style: italic; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .after { margin: 6px 0 0; }
    ${DOCUMENT_HEADER_PRINT_CSS}
  </style>
</head>
<body>
  ${wrapDocumentHeaderBlock(letterheadHtml)}
  <h1>${esc(report.title)}</h1>
  <p class="printed">${esc(printedAt)}</p>
  ${sections}
</body>
</html>`;
}
