/**
 * The cards of the data canvas and the small pieces its panel shares with them: the records table,
 * the retained figures, the data checks with their correction actions, the strip of the records
 * over the study period and the reason dialog. Same columns, wording, rules and commands as the
 * step this replaced.
 */
import { ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { KpiTile } from "@/components/metrics/KpiTile";
import { RamsCallout, useShortList } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { mfLayout } from "@/design-system/tokens";
import { RELIABILITY_CHECK_TONE, type Tone, mfTone, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { DataCheck, StudyDataset, StudyRecord } from "@/services/reliability-study-service";

import {
  type MarkTone,
  RECORD_FILTERS,
  filterRecords,
  isToCheck,
  recordName,
  timelineLanes,
} from "./data-doc";
import type { DataRecordsState } from "./useDataRecords";

/** Records shown before "Voir tout": a study can hold hundreds of failures. */
const RECORDS_SHOWN = 20;

/** The unit of the ages: operating or calendar hours, as the study's time basis says. */
export function useAgeUnit(dataset: StudyDataset): string {
  const { t } = useTranslation("reliability");
  return dataset.effective_time_basis === "operating"
    ? t("rams.units.opHours")
    : t("rams.units.calHours");
}

/** The texts a record is described by (time source, flags, reason, mode and cause). */
export function useRecordTexts() {
  const { t } = useTranslation("reliability");
  return (r: StudyRecord) => {
    const timeSource = String(t(`rams.data.timeSource.${r.event_time_source}`));
    const flags = r.flags
      .filter((f) => f !== "no_known_start")
      .map((f) => String(t(`rams.data.flag.${f}`, { defaultValue: f })))
      .join(" · ");
    const reason = r.state_reason
      ? `${String(t(`rams.data.reason.${r.state_reason}`))}${r.analyst_note ? ` — ${r.analyst_note}` : ""}`
      : "";
    const coding =
      r.kind === "failure"
        ? [
            r.failure_mode_code
              ? `${r.failure_mode_code} ${r.failure_mode_label ?? ""}`.trim()
              : String(t("rams.data.modeMissing")),
            r.failure_cause_label ??
              String(
                r.cause_not_determined
                  ? t("rams.data.causeNotDetermined")
                  : t("rams.data.causeMissing"),
              ),
          ].join(" · ")
        : String(t(`rams.data.kindHint.${r.kind}`));
    return {
      timeSource,
      coding,
      typeNote: [flags, reason].filter(Boolean).join(" — "),
    };
  };
}

/** Why a record cannot be used or left out right now (read only, age unknown); else nothing. */
export function useToggleBlocker() {
  const { t } = useTranslation("reliability");
  return (rec: DataRecordsState, r: StudyRecord): string | undefined =>
    !rec.editable
      ? String(t("rams.data.readOnlyReason"))
      : r.age_hours == null
        ? String(t("rams.data.reason.no_known_start"))
        : undefined;
}

/** The filter of the records, as a row of pressed / not pressed buttons with their counts. */
export function RecordFilterChips({
  dataset,
  rec,
}: {
  dataset: StudyDataset;
  rec: DataRecordsState;
}) {
  const { t } = useTranslation("reliability");
  return (
    <div className="flex flex-wrap gap-f5" role="group" aria-label={t("rams.data.filterLabel")}>
      {RECORD_FILTERS.map((f) => {
        const on = rec.filter === f;
        return (
          <Button
            key={f}
            size="compact"
            variant={on ? "default" : "outline"}
            aria-pressed={on}
            onClick={() => rec.setFilter(f)}
          >
            {t(`rams.data.filter.${f}`, { count: filterRecords(dataset.records, f).length })}
          </Button>
        );
      })}
    </div>
  );
}

/**
 * The records card: filter, then one line per record. A press on a row selects it (it does not
 * drag the card; the card moves by its title bar); the box of the first column uses or leaves out
 * the record.
 */
export function RecordsCard({
  dataset,
  rec,
  onPick,
}: {
  dataset: StudyDataset;
  rec: DataRecordsState;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDateTime } = useFormatters();
  const unit = useAgeUnit(dataset);
  const describe = useRecordTexts();
  const blocker = useToggleBlocker();
  const records = useShortList(rec.filtered, RECORDS_SHOWN);

  if (dataset.records.length === 0) {
    return <EmptyState title={t("rams.data.emptyTitle")} description={t("rams.data.emptyBody")} />;
  }
  const th = "sticky top-0 z-10 bg-surface-2 px-f8 py-f5 font-normal";
  return (
    <div className="grid gap-f8">
      <RecordFilterChips dataset={dataset} rec={rec} />
      <table className="w-full min-w-[820px] text-sm" aria-label={t("rams.data.title")}>
        <thead>
          <tr className="whitespace-nowrap text-[11px] uppercase tracking-wide text-text-secondary">
            <th className={cn(th, "text-start")}>{t("rams.data.colUsed")}</th>
            <th className={cn(th, "text-start")}>{t("rams.data.colSource")}</th>
            <th className={cn(th, "text-start")}>{t("rams.data.colAsset")}</th>
            <th className={cn(th, "text-start")}>{t("rams.data.colEventAt")}</th>
            <th className={cn(th, "text-start")}>{t("rams.data.colRestored")}</th>
            <th className={cn(th, "text-end")}>{t("rams.data.colAge", { unit })}</th>
            <th className={cn(th, "text-start")}>{t("rams.data.colType")}</th>
            <th className={cn(th, "text-start")}>{t("rams.data.colCoding")}</th>
          </tr>
        </thead>
        <tbody>
          {records.shown.map((r) => {
            const on = r.key === rec.selectedKey;
            const { timeSource, coding, typeNote } = describe(r);
            return (
              <tr
                key={r.key}
                aria-selected={on}
                // The canvas would take the press to drag the card: a row is for selecting.
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onPick(r.key)}
                // A row is a control: reachable with Tab, picked with Enter or Space
                // (keys typed in the checkbox or a link inside the row are left alone).
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onPick(r.key);
                  }
                }}
                className={cn(
                  // One line per row, all rows the same height; notes are on hover.
                  "h-9 cursor-pointer whitespace-nowrap border-t border-surface-border hover:bg-surface-2",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  !r.included && "text-text-muted",
                  on && "bg-primary-bg hover:bg-primary-bg",
                )}
              >
                <td className="px-f8" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    className="h-f13 w-f13 accent-primary"
                    checked={r.included}
                    disabled={!rec.canToggle(r)}
                    aria-label={t("rams.data.useRecord", { record: recordName(r) })}
                    title={blocker(rec, r)}
                    onChange={() => rec.toggle(r)}
                  />
                </td>
                <td className="px-f8">
                  {r.work_order_code ? (
                    <LinkedEntityBadge
                      entity="work_order"
                      code={r.work_order_code}
                      entityId={r.work_order_id}
                    />
                  ) : (
                    <span className="text-xs">{t("rams.data.endSource")}</span>
                  )}
                </td>
                <td className="px-f8 font-mono text-xs">{r.asset_code}</td>
                <td
                  className={cn("px-f8 tabular-nums", !r.included && "line-through")}
                  title={timeSource}
                >
                  {formatDateTime(r.event_at)}
                  <span className="sr-only"> ({timeSource})</span>
                </td>
                <td className="px-f8 tabular-nums">
                  {r.restored_at ? formatDateTime(r.restored_at) : "—"}
                </td>
                <td className="px-f8 text-end font-mono tabular-nums">
                  {r.age_hours == null ? "—" : formatNumber(Math.round(r.age_hours))}
                </td>
                <td className="px-f8" title={typeNote || undefined}>
                  <div className="flex gap-f5">
                    <StatusChip
                      tone={r.kind === "failure" ? "danger" : "neutral"}
                      label={t(`rams.data.kind.${r.kind}`)}
                    />
                    {isToCheck(r) ? (
                      <StatusChip tone="warning" label={t("rams.data.toCheck")} />
                    ) : null}
                  </div>
                  {typeNote ? <span className="sr-only">{typeNote}</span> : null}
                </td>
                <td className="px-f8 text-xs">
                  <span className="block max-w-[233px] truncate" title={coding}>
                    {coding}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {records.toggle}
    </div>
  );
}

/** Retained figures, the number of recorded choices and the way on to the next analysis. */
export function RetainedFigures({
  dataset,
  onNext,
  nextLabel,
}: {
  dataset: StudyDataset;
  onNext: () => void;
  nextLabel: string | undefined;
}) {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  return (
    <div className="grid gap-f8">
      <KpiTile label={t("rams.data.failures")} value={formatNumber(dataset.failures_used)} />
      <KpiTile label={t("rams.data.suspensions")} value={formatNumber(dataset.suspensions_used)} />
      <KpiTile label={t("rams.data.excluded")} value={formatNumber(dataset.excluded)} />
      <p className="m-0 text-xs text-text-muted">
        {t("rams.data.history", { count: dataset.history.length })}
      </p>
      <Button className={mfLayout.primaryAction} onClick={onNext}>
        {nextLabel ?? t("rams.data.next")}
        <ArrowRight aria-hidden />
      </Button>
    </div>
  );
}

/** The data checks, each with the action that corrects it (the card and the panel show this list). */
export function ChecksList({ dataset, rec }: { dataset: StudyDataset; rec: DataRecordsState }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const navigate = useNavigate();
  if (dataset.checks.length === 0) {
    return <p className="m-0 text-sm text-text-muted">{t("rams.data.noChecks")}</p>;
  }
  return (
    <div className="grid gap-f8">
      {dataset.checks.map((c, i) => (
        <CheckCallout
          key={`${c.kind}-${c.record_key ?? c.equipment_id ?? i}`}
          check={c}
          editable={rec.editable}
          busy={rec.busy != null}
          onUseDi={rec.useDiTime}
          onOpenWo={(id) => navigate(`/work-orders?openWo=${id}`)}
          formatDecimal={formatDecimal}
        />
      ))}
    </div>
  );
}

function CheckCallout({
  check,
  editable,
  busy,
  onUseDi,
  onOpenWo,
  formatDecimal,
}: {
  check: DataCheck;
  editable: boolean;
  busy: boolean;
  onUseDi: (key: string) => void;
  onOpenWo: (id: number) => void;
  formatDecimal: (v: number, dp?: number) => string;
}) {
  const { t } = useTranslation("reliability");
  const tone = toneOf(RELIABILITY_CHECK_TONE, check.severity);
  const vars = {
    wo: check.work_order_code ?? "",
    di: check.di_code ?? "",
    asset: check.asset_code ?? "",
    hours: formatDecimal(check.hours ?? 0, 0),
    count: check.count ?? 0,
    coverage: formatDecimal((check.coverage ?? 0) * 100, 0),
  };
  let action = null;
  if (check.kind === "di_earlier" && check.record_key && editable) {
    const key = check.record_key;
    action = (
      <Button variant="outline" disabled={busy} onClick={() => onUseDi(key)}>
        {t("rams.checks.useDi")}
      </Button>
    );
  } else if (
    (check.kind === "cause_missing" || check.kind === "mode_missing") &&
    check.work_order_id != null
  ) {
    const id = check.work_order_id;
    action = (
      <Button variant="outline" onClick={() => onOpenWo(id)}>
        {t("rams.checks.openWo")}
      </Button>
    );
  }
  const kindKey =
    check.kind === "operating_hours" && check.severity !== "success"
      ? "operating_hours_low"
      : check.kind;
  return (
    <RamsCallout tone={tone} title={t(`rams.checks.${kindKey}.title`, vars)} action={action}>
      {t(`rams.checks.${kindKey}.body`, vars)}
    </RamsCallout>
  );
}

const MARK_TONE: Record<MarkTone, Tone | null> = {
  failure: "danger",
  suspension: "info",
  excluded: null,
};

/** Name of each kind of mark in the legend, from the labels the step already has. */
function useMarkLabels(): Record<MarkTone, string> {
  const { t } = useTranslation("reliability");
  return {
    failure: t("rams.data.failures"),
    suspension: t("rams.data.suspensions"),
    excluded: t("rams.data.excluded"),
  };
}

/**
 * The records over the study period: one lane per equipment, one mark per record at its date;
 * failures, suspensions and records left out of the analysis have their own look. A mark is a
 * button (the canvas keeps out of it): it selects the record.
 */
export function TimelineStrip({
  dataset,
  selectedKey,
  onPick,
}: {
  dataset: StudyDataset;
  selectedKey: string | null;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDate, formatDateTime } = useFormatters();
  const labels = useMarkLabels();
  const describe = useRecordTexts();
  if (dataset.records.length === 0) {
    return <p className="m-0 text-sm text-text-muted">{t("rams.data.emptyTitle")}</p>;
  }
  const { period_start: start, period_end: end } = dataset.study;
  const lanes = timelineLanes(dataset.records, start, end);
  const swatch = (m: MarkTone) => {
    const tone = MARK_TONE[m];
    return cn(
      "inline-block size-f13 shrink-0 rounded-full",
      tone ? mfTone[tone].bar : "border-2 border-text-muted bg-surface-1",
    );
  };
  return (
    <div className="grid gap-f8">
      <ul className="m-0 flex list-none flex-wrap gap-x-f13 gap-y-f3 p-0 text-xs text-text-secondary">
        {(Object.keys(labels) as MarkTone[]).map((m) => (
          <li key={m} className="flex items-center gap-f5">
            <span aria-hidden className={swatch(m)} />
            {labels[m]}
          </li>
        ))}
      </ul>
      <div
        role="group"
        aria-label={t("rams.workspace.data.timeline.label")}
        className="grid gap-f5"
      >
        {lanes.map((lane) => (
          <div key={lane.asset} className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-f8">
            <span className="truncate font-mono text-xs text-text-secondary" title={lane.asset}>
              {lane.asset}
            </span>
            <div className="relative h-f21 rounded-full bg-surface-2">
              {lane.marks.map((mk) => {
                const on = mk.key === selectedKey;
                const name = `${recordName(mk.record)} · ${t(`rams.data.kind.${mk.record.kind}`)} · ${formatDateTime(mk.at)}`;
                return (
                  <button
                    key={mk.key}
                    type="button"
                    aria-pressed={on}
                    aria-label={name}
                    title={`${name} (${describe(mk.record).timeSource})`}
                    onClick={() => onPick(mk.key)}
                    className={cn(
                      "absolute top-1/2 size-f13 -translate-y-1/2 rounded-full",
                      swatch(mk.tone),
                      on && "ring-2 ring-primary ring-offset-1 ring-offset-surface-2",
                    )}
                    style={{
                      insetInlineStart: `${mk.x * 100}%`,
                      marginInlineStart: "calc(var(--fib-13) / -2)",
                    }}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-f8 text-xs text-text-muted">
        <span aria-hidden />
        <div className="flex justify-between tabular-nums">
          <span>{formatDate(start)}</span>
          <span>{formatDate(end)}</span>
        </div>
      </div>
    </div>
  );
}

/** What was chosen on the records and why, newest first as the backend gives them. */
export function HistoryList({ dataset }: { dataset: StudyDataset }) {
  const { t } = useTranslation("reliability");
  const { formatDateTime } = useFormatters();
  if (dataset.history.length === 0) {
    return <p className="m-0 text-sm text-text-muted">{t("rams.data.historyEmpty")}</p>;
  }
  return (
    <ul className="m-0 grid list-none gap-f8 p-0 text-xs text-text-secondary">
      {dataset.history.map((h, i) => (
        <li key={i}>
          <span className="font-medium text-text-primary">{t(`rams.data.action.${h.action}`)}</span>{" "}
          · {h.work_order_code ?? h.asset_code ?? ""} · {formatDateTime(h.created_at)}
          {h.actor_name ? ` · ${h.actor_name}` : ""}
          {h.reason ? ` — ${h.reason}` : ""}
        </li>
      ))}
    </ul>
  );
}

/** The reason asked before a record is left out of the analyses (kept in the study history). */
export function ExcludeDialog({ rec }: { rec: DataRecordsState }) {
  const { t } = useTranslation("reliability");
  const { target, reason, setReason, cancel, confirm } = rec.exclusion;
  return (
    <Dialog open={target != null} onOpenChange={(o) => !o && cancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("rams.data.excludeTitle")}</DialogTitle>
          <DialogDescription>
            {t("rams.data.excludeBody", { record: target ? recordName(target) : "" })}
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm font-medium text-text-secondary">
          {t("rams.data.excludeReason")}
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </label>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={cancel}>
            {t("rams.common.cancel")}
          </Button>
          <Button disabled={reason.trim().length === 0 || rec.busy != null} onClick={confirm}>
            {t("rams.data.excludeAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
