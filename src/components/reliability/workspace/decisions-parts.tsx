/**
 * The cards of the decisions canvas and the pieces its panel shares with them: the board of the
 * register, the counts, the measured effects, the facts of one decision with its action buttons,
 * and the confirmation and reason dialogs. Same wording, rules and commands as the step this
 * replaced; the rules themselves are in `decisions-doc.ts`.
 */
import { Check, Pencil, Play, X } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { RELIABILITY_DECISION_STATUS_TONE, type Tone, mfTone, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { StudyDecision } from "@/services/reliability-study-service";

import {
  BOARD_COLUMNS,
  type BoardColumn,
  appliedDecisions,
  decisionActions,
  decisionCounts,
  effectScale,
  groupByColumn,
  isMine,
  measuredChange,
  statusKey,
} from "./decisions-doc";
import type { DecisionsRegisterState } from "./useDecisionsRegister";

/** The texts a decision is described by (evidence, new interval, effect); as the old step wrote them. */
export function useDecisionTexts() {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDecimal, formatCurrency, currencyCode } = useFormatters();
  const hours = (v: number | null | undefined) => (v == null ? "—" : formatNumber(Math.round(v)));

  const evidence = (d: StudyDecision) => {
    const e = d.evidence;
    const parts: string[] = [];
    if (e.beta != null) parts.push(t("rams.decisions.evBeta", { beta: formatDecimal(e.beta, 2) }));
    if (e.b10 != null) parts.push(t("rams.decisions.evB10", { b10: hours(e.b10) }));
    parts.push(t("rams.decisions.evFailures", { count: e.n_failures }));
    // In the currency the costs were entered in, else the plant currency (never a bare number).
    if (e.annual_saving_vs_current != null)
      parts.push(
        t("rams.decisions.evSaving", {
          saving: formatCurrency(
            Math.round(e.annual_saving_vs_current),
            e.currency_code ?? currencyCode,
          ),
        }),
      );
    return parts.join(" · ");
  };

  /**
   * New interval of a PM decision: in the plan's unit (what the plan will say), with the hours of
   * the study it was converted from, so "24 days" and "270 h" read as one value.
   */
  const intervalText = (d: StudyDecision) => {
    const value = formatNumber(d.proposed_trigger_interval_value ?? 0);
    const unit = t(`rams.units.interval.${d.proposed_trigger_interval_unit ?? "operating_hours"}`);
    const basis =
      d.evidence.time_basis === "operating" ? t("rams.units.opHours") : t("rams.units.calHours");
    const sameUnit =
      d.proposed_trigger_interval_unit == null ||
      d.proposed_trigger_interval_unit === "operating_hours";
    return d.proposed_interval_hours != null && !sameUnit
      ? t("rams.decisions.newIntervalFrom", {
          value,
          unit,
          hours: formatNumber(Math.round(d.proposed_interval_hours)),
          basis,
        })
      : t("rams.decisions.newInterval", { value, unit });
  };

  /** "MTBF +12 %" and the before / after hours behind it, for a measured effect. */
  const measured = (d: StudyDecision): { label: string; title: string; up: boolean } | null => {
    const ef = d.effect;
    if (ef.state !== "measured" || ef.change == null) return null;
    const pct = formatDecimal(ef.change * 100, 0);
    return {
      up: ef.change >= 0,
      label: t(
        ef.after_is_lower_bound ? "rams.decisions.effectAtLeast" : "rams.decisions.effectMeasured",
        { change: `${ef.change >= 0 ? "+" : ""}${pct}` },
      ),
      title: t("rams.decisions.effectDetail", {
        before: hours(ef.mtbf_before),
        after: hours(ef.mtbf_after),
        failures: ef.failures_after,
      }),
    };
  };

  /** Why a measured effect gives no change: the decision has no MTBF before it. */
  const noBefore = (d: StudyDecision): string | undefined =>
    d.effect.state === "measured" && d.effect.change == null
      ? t("rams.decisions.effectNoBefore", { after: hours(d.effect.mtbf_after) })
      : undefined;

  const effect = (d: StudyDecision) => {
    const m = measured(d);
    if (m) return <StatusChip tone={m.up ? "success" : "danger"} label={m.label} title={m.title} />;
    return (
      <span className="text-text-muted" title={noBefore(d)}>
        {t(`rams.decisions.effect.${d.effect.state}`)}
      </span>
    );
  };

  return { evidence, intervalText, measured, noBefore, effect };
}

/** One key figure of the summary card. */
function Figure({ label, value, tone }: { label: string; value: ReactNode; tone?: Tone }) {
  return (
    <div className="grid min-w-0 content-between gap-f3 rounded-tile border border-surface-border px-f8 py-f5">
      <span className="truncate text-xs text-text-muted" title={label}>
        {label}
      </span>
      <span
        className={cn(
          "text-lg font-semibold tabular-nums",
          tone ? mfTone[tone].text : "text-text-primary",
        )}
      >
        {value}
      </span>
    </div>
  );
}

const COLUMN_TONE: Record<BoardColumn, Tone> = {
  proposed: "attention",
  approved: "info",
  applied: "success",
  closed: "neutral",
};

/** Name of a column of the board: the status for the three first, "rejected / withdrawn" for the last. */
function useColumnLabel() {
  const { t } = useTranslation("reliability");
  return (c: BoardColumn) =>
    c === "closed" ? t("rams.workspace.decisions.board.closed") : t(`rams.decisions.status.${c}`);
}

/**
 * The register as a board: one column per status with its count, one tile per decision. A press on
 * a tile selects the decision (it does not drag the card; the card moves by its title bar).
 */
export function DecisionsBoard({
  reg,
  onPick,
}: {
  reg: DecisionsRegisterState;
  onPick: (id: number) => void;
}) {
  const { t } = useTranslation("reliability");
  const label = useColumnLabel();
  const by = groupByColumn(reg.rows ?? []);
  return (
    <div className="grid h-full min-h-0 grid-cols-4 gap-f8">
      {BOARD_COLUMNS.map((c) => (
        <section
          key={c}
          aria-label={label(c)}
          className="flex min-h-0 min-w-0 flex-col gap-f5 rounded-tile bg-surface-2 p-f5"
        >
          <h4 className="m-0 flex items-center justify-between gap-f5 px-f3 text-xs font-medium text-text-secondary">
            <span className="flex min-w-0 items-center gap-f5">
              <span
                aria-hidden
                className={cn("size-f8 shrink-0 rounded-full", mfTone[COLUMN_TONE[c]].bar)}
              />
              <span className="truncate">{label(c)}</span>
            </span>
            <span className="font-mono tabular-nums">{by[c].length}</span>
          </h4>
          <ul className="m-0 grid list-none content-start gap-f5 p-0">
            {by[c].map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  aria-pressed={d.id === reg.selectedId}
                  onClick={() => onPick(d.id)}
                  className={cn(
                    "grid w-full gap-f3 rounded-tile border border-surface-border bg-surface-1 px-f8 py-f5 text-start hover:bg-surface-2",
                    d.id === reg.selectedId && "border-primary bg-primary-bg hover:bg-primary-bg",
                  )}
                >
                  <span className="line-clamp-2 text-xs font-medium text-text-primary">
                    {d.title}
                  </span>
                  <span className="truncate text-xs text-text-muted">
                    {t(`rams.decision.kinds.${d.action_kind}`)}
                    {d.asset_code ? ` · ${d.asset_code}` : ""}
                  </span>
                  {c === "closed" ? (
                    <span className="text-xs text-text-muted">
                      {t(`rams.decisions.status.${statusKey(d)}`)}
                    </span>
                  ) : null}
                  {d.sync_refused_at != null || d.self_approved ? (
                    <span className="flex flex-wrap gap-f3">
                      {d.sync_refused_at != null ? (
                        <StatusChip
                          tone="danger"
                          label={t("rams.decisions.syncRefused")}
                          title={t("rams.decisions.syncRefusedHint")}
                        />
                      ) : null}
                      {d.self_approved ? (
                        <StatusChip
                          tone="warning"
                          label={t("rams.decisions.selfApproved")}
                          title={t("rams.decisions.selfApprovedHint")}
                        />
                      ) : null}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Counts per status, what waits for this person's approval, and the decisions to look at. */
export function DecisionsSummary({ reg }: { reg: DecisionsRegisterState }) {
  const { t } = useTranslation("reliability");
  const n = decisionCounts(reg.rights, reg.rows ?? []);
  return (
    <div className="grid grid-cols-2 gap-f8">
      <Figure label={t("rams.decisions.status.proposed")} value={n.proposed} />
      <Figure label={t("rams.decisions.status.approved")} value={n.approved} />
      <Figure
        label={t("rams.decisions.status.applied")}
        value={n.applied}
        {...(n.applied > 0 ? { tone: "success" as const } : {})}
      />
      <Figure label={t("rams.workspace.decisions.board.closed")} value={n.closed} />
      <Figure
        label={t("rams.workspace.decisions.summary.awaitingMe")}
        value={n.awaitingMe}
        {...(n.awaitingMe > 0 ? { tone: "attention" as const } : {})}
      />
      <Figure
        label={t("rams.decisions.syncRefused")}
        value={n.syncRefused}
        {...(n.syncRefused > 0 ? { tone: "danger" as const } : {})}
      />
      <Figure
        label={t("rams.decisions.selfApproved")}
        value={n.selfApproved}
        {...(n.selfApproved > 0 ? { tone: "warning" as const } : {})}
      />
    </div>
  );
}

/** The measured effect of each applied decision: the change of the MTBF as a bar, else its state. */
export function DecisionsEffects({
  reg,
  onPick,
}: {
  reg: DecisionsRegisterState;
  onPick: (id: number) => void;
}) {
  const { t } = useTranslation("reliability");
  const texts = useDecisionTexts();
  const applied = appliedDecisions(reg.rows ?? []);
  if (applied.length === 0) {
    return (
      <p className="m-0 text-sm text-text-muted">{t("rams.workspace.decisions.effects.empty")}</p>
    );
  }
  const scale = effectScale(applied);
  return (
    <ul className="m-0 grid list-none gap-f3 p-0">
      {applied.map((d) => {
        const m = texts.measured(d);
        const change = measuredChange(d);
        return (
          <li key={d.id}>
            <button
              type="button"
              aria-pressed={d.id === reg.selectedId}
              title={m?.title ?? texts.noBefore(d)}
              onClick={() => onPick(d.id)}
              className={cn(
                "grid w-full grid-cols-[minmax(72px,120px)_minmax(0,1fr)] items-center gap-f8 rounded-tile px-f8 py-f3 text-start hover:bg-surface-2",
                d.id === reg.selectedId && "bg-primary-bg hover:bg-primary-bg",
              )}
            >
              <span className="truncate text-xs text-text-primary">{d.title}</span>
              {m && change != null ? (
                <span className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-f8">
                  <span className="relative h-f13 rounded-full bg-surface-2">
                    <span
                      className={cn(
                        "absolute inset-y-0 start-0 rounded-full",
                        mfTone[m.up ? "success" : "danger"].bar,
                      )}
                      style={{ width: `${(Math.abs(change) / scale) * 100}%` }}
                    />
                  </span>
                  <span className="whitespace-nowrap text-xs tabular-nums">{m.label}</span>
                </span>
              ) : (
                <span className="truncate text-xs text-text-muted">
                  {t(`rams.decisions.effect.${d.effect.state}`)}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-start gap-x-f8">
      <dt className="text-text-muted">{label}</dt>
      <dd className="m-0 min-w-0 whitespace-normal text-text-secondary">{children}</dd>
    </div>
  );
}

/** The status of a decision with the marks that say it needs attention, and the note kept with it. */
export function DecisionStatus({ d }: { d: StudyDecision }) {
  const { t } = useTranslation("reliability");
  return (
    <div className="whitespace-normal">
      <StatusChip
        tone={toneOf(RELIABILITY_DECISION_STATUS_TONE, d.status)}
        flow="decision"
        code={d.status}
        label={t(`rams.decisions.status.${statusKey(d)}`)}
      />
      {d.sync_refused_at != null ? (
        <StatusChip
          className="ml-1"
          tone="danger"
          label={t("rams.decisions.syncRefused")}
          title={t("rams.decisions.syncRefusedHint")}
        />
      ) : null}
      {d.sync_refused_at != null && d.sync_refused_reason ? (
        <p className="mt-1 text-xs text-text-muted">{d.sync_refused_reason}</p>
      ) : null}
      {d.self_approved ? (
        <StatusChip
          className="ml-1"
          tone="warning"
          label={t("rams.decisions.selfApproved")}
          title={t("rams.decisions.selfApprovedHint")}
        />
      ) : null}
      {d.decision_note ? <p className="mt-1 text-xs text-text-muted">{d.decision_note}</p> : null}
    </div>
  );
}

/** Everything the log said about a decision: what, who, why, evidence, what it created, its effect. */
export function DecisionFacts({ d }: { d: StudyDecision }) {
  const { t } = useTranslation("reliability");
  const { formatDate } = useFormatters();
  const texts = useDecisionTexts();
  return (
    <div className="grid gap-f8">
      <div className="grid gap-f3">
        <p className="m-0 text-sm font-semibold text-text-primary">{d.title}</p>
        <p className="m-0 text-xs text-text-muted">
          {t(`rams.decision.kinds.${d.action_kind}`)}
          {d.action_kind === "pm_interval" && d.proposed_trigger_interval_value != null
            ? ` · ${texts.intervalText(d)}`
            : ""}
          {d.asset_code ? ` · ${d.asset_code}` : ""}
        </p>
        <p className="m-0 text-xs text-text-muted">
          {t("rams.decisions.proposedBy", {
            name: d.proposed_by_name ?? "—",
            date: formatDate(d.proposed_at),
          })}
          {` · ${
            d.approver_name
              ? t("rams.decisions.approver", { name: d.approver_name })
              : t("rams.decisions.approverAny")
          }`}
        </p>
        {d.decided_by_name && d.decided_at && d.status !== "proposed" ? (
          <p className="m-0 text-xs text-text-muted">
            {t(`rams.decisions.decidedBy.${statusKey(d)}`, {
              name: d.decided_by_name,
              date: formatDate(d.decided_at),
            })}
          </p>
        ) : null}
        {d.justification ? (
          <p className="m-0 text-xs text-text-secondary">
            {t("rams.decisions.justificationText", { text: d.justification })}
          </p>
        ) : null}
      </div>
      <dl className="m-0 grid gap-f5 text-xs">
        <Fact label={t("rams.decisions.colStatus")}>
          <DecisionStatus d={d} />
        </Fact>
        <Fact label={t("rams.decisions.colEvidence")}>{texts.evidence(d)}</Fact>
        <Fact label={t("rams.decisions.colCreated")}>
          <span className="flex flex-wrap gap-1">
            {d.linked_pm_plan_version_id != null && d.pm_plan_code ? (
              <LinkedEntityBadge
                entity="pm_plan"
                code={`${d.pm_plan_code} v${d.linked_pm_version_no ?? ""}`}
                entityId={d.linked_pm_plan_id}
              />
            ) : null}
            {d.linked_work_order_code ? (
              <LinkedEntityBadge
                entity="work_order"
                code={d.linked_work_order_code}
                entityId={d.linked_work_order_id}
              />
            ) : null}
            {d.linked_pm_plan_version_id == null && d.linked_work_order_code == null ? (
              <span className="text-text-muted">{t("rams.decisions.nothingYet")}</span>
            ) : null}
          </span>
        </Fact>
        <Fact label={t("rams.decisions.colEffect")}>{texts.effect(d)}</Fact>
      </dl>
    </div>
  );
}

/**
 * The buttons and notes of a decision: Edit, Approve (or why not), Reject / Withdraw, Apply (or
 * which right is missing). Which of them show is `decisionActions`; the dialogs are the workspace's.
 */
export function DecisionActionsRow({
  reg,
  d,
  onRevise,
}: {
  reg: DecisionsRegisterState;
  d: StudyDecision;
  /** Edit a proposed decision (its proposer): opens the decision dialog on it. */
  onRevise: (d: StudyDecision) => void;
}) {
  const { t } = useTranslation("reliability");
  const a = decisionActions(reg.rights, d);
  if (!a.show) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {a.edit ? (
        <Button
          variant="outline"
          disabled={reg.busy}
          aria-label={t("rams.decisions.editNamed", { title: d.title })}
          onClick={() => onRevise(d)}
        >
          <Pencil aria-hidden />
          {t("rams.decisions.edit")}
        </Button>
      ) : null}
      {a.awaitingApprover ? (
        <span className="self-center text-xs text-text-muted">
          {t("rams.decisions.awaitingApprover", {
            name: d.approver_name ?? "—",
          })}
        </span>
      ) : null}
      {a.approve === "ownProposal" ? (
        <span className="self-center text-xs text-text-muted">
          {t("rams.decisions.ownProposal")}
        </span>
      ) : null}
      {a.approve === "button" ? (
        <Button variant="outline" disabled={reg.busy} onClick={() => reg.setApproveTarget(d)}>
          <Check aria-hidden />
          {t("rams.decisions.approve")}
        </Button>
      ) : null}
      {a.reject ? (
        <Button variant="ghost" disabled={reg.busy} onClick={() => reg.openReject(d)}>
          <X aria-hidden />
          {t(a.reject === "withdraw" ? "rams.decisions.withdraw" : "rams.decisions.reject")}
        </Button>
      ) : null}
      {a.apply ? (
        <Button disabled={reg.busy} onClick={() => reg.setApplyTarget(d)}>
          <Play aria-hidden />
          {t("rams.decisions.apply")}
        </Button>
      ) : null}
      {a.applyBlocked ? (
        <span className="text-xs text-text-muted" role="note">
          {t(
            a.applyBlocked === "pm_edit"
              ? "rams.decisions.applyNeedsPmEdit"
              : "rams.decisions.applyNeedsWoCreate",
          )}
        </span>
      ) : null}
    </div>
  );
}

/** The approve and apply confirmations and the reject / withdraw reason dialog (the workspace owns them). */
export function DecisionDialogs({ reg }: { reg: DecisionsRegisterState }) {
  const { t } = useTranslation("reliability");
  const { approveTarget, applyTarget, rejectTarget } = reg;
  const mine = isMine(reg.rights, rejectTarget);
  return (
    <>
      <ConfirmDialog
        open={approveTarget != null}
        onOpenChange={(o) => !o && reg.setApproveTarget(null)}
        title={t("rams.decisions.approveTitle")}
        description={t("rams.decisions.approveBody", { title: approveTarget?.title ?? "" })}
        confirmLabel={t("rams.decisions.approve")}
        onConfirm={async () => {
          if (approveTarget) await reg.approve(approveTarget);
        }}
      />
      <ConfirmDialog
        open={applyTarget != null}
        onOpenChange={(o) => !o && reg.setApplyTarget(null)}
        title={t("rams.decisions.applyTitle")}
        description={
          applyTarget?.action_kind === "pm_interval"
            ? t("rams.decisions.applyPm", { plan: applyTarget.pm_plan_code ?? "" })
            : t("rams.decisions.applyWo", { asset: applyTarget?.asset_code ?? "" })
        }
        confirmLabel={
          applyTarget?.action_kind === "pm_interval"
            ? t("rams.decisions.applyPmAction")
            : t("rams.decisions.applyWoAction")
        }
        onConfirm={async () => {
          if (!applyTarget) return;
          await reg.apply(applyTarget);
        }}
      />
      <Dialog open={rejectTarget != null} onOpenChange={(o) => !o && reg.setRejectTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t(mine ? "rams.decisions.withdrawTitle" : "rams.decisions.rejectTitle")}
            </DialogTitle>
            <DialogDescription>{rejectTarget?.title}</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1 text-sm font-medium text-text-secondary">
            {t(mine ? "rams.decisions.withdrawReason" : "rams.decisions.rejectReason")}
            <Textarea rows={3} value={reg.note} onChange={(e) => reg.setNote(e.target.value)} />
          </label>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => reg.setRejectTarget(null)}>
              {t("rams.common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={reg.note.trim().length === 0 || reg.busy}
              onClick={() => void reg.reject()}
            >
              {t(mine ? "rams.decisions.withdrawAction" : "rams.decisions.rejectAction")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
