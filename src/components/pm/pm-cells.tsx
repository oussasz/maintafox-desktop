/** Small PM display pieces shared by the due queue, plan list, plan detail and calendar. */
import { useTranslation } from "react-i18next";

import { StatusChip } from "@/components/ui/status-chip";
import { PM_OCCURRENCE_STATUS_TONE, PM_TIMING_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { PmOccurrenceRow } from "@/services/pm-service";

import { isOccurrenceOverdue, pmDueDay, pmLastOnTimeDay } from "./pm-model";

/** Asset code then its name; "—" when the plan has no single equipment. `clip` keeps a list row on
 *  one line; a record's own page shows the whole name. */
export function PmAssetCell({
  code,
  name,
  clip,
}: {
  code: string | null | undefined;
  name: string | null | undefined;
  clip?: boolean;
}) {
  const { t } = useTranslation("pm");
  if (!code && !name) {
    return <span className="text-xs text-text-muted">{t("labels.none")}</span>;
  }
  return (
    <div
      className={cn(
        "flex min-w-0 items-baseline gap-x-f8",
        clip ? "whitespace-nowrap" : "flex-wrap",
      )}
    >
      {code ? <span className="font-mono text-xs">{code}</span> : null}
      {name ? (
        <span
          className={cn(
            "text-xs text-text-muted",
            clip && "max-w-[10rem] truncate max-[1299px]:max-w-[8rem] max-[1099px]:max-w-[5rem]",
          )}
          title={clip ? name : undefined}
        >
          {name}
        </span>
      ) : null}
    </div>
  );
}

/** "Asset code — name" for one-line places (dialog headers, overview). */
export function formatPmAsset(
  code: string | null | undefined,
  name: string | null | undefined,
): string | null {
  if (code && name) return `${code} — ${name}`;
  return code || name || null;
}

/** Due date (and meter threshold), with the tolerance window when it is wider than the day. */
export function PmDueLabel({
  occurrence,
  flagOverdue,
}: {
  occurrence: PmOccurrenceRow;
  /** Say under the date that an open occurrence is past due (the due list). */
  flagOverdue?: boolean;
}) {
  const { t } = useTranslation("pm");
  const { formatDate, formatNumber } = useFormatters();
  const lines: string[] = [];
  if (occurrence.window_start_meter != null && occurrence.window_end_meter != null) {
    lines.push(
      t("labels.meterWindow", {
        from: formatNumber(occurrence.window_start_meter),
        to: formatNumber(occurrence.window_end_meter),
      }),
    );
  }
  if (occurrence.window_start_at && occurrence.window_end_at) {
    lines.push(
      t("labels.window", {
        from: formatDate(occurrence.window_start_at),
        // The last day on time: the window closes at 23:59 UTC, the next day here.
        to: formatDate(pmLastOnTimeDay(occurrence)),
      }),
    );
  }
  const main = occurrence.due_at
    ? formatDate(pmDueDay(occurrence.due_at))
    : occurrence.due_meter_value != null
      ? t("labels.dueAtReading", { value: formatNumber(occurrence.due_meter_value) })
      : null;
  if (!main) return <span className="text-xs text-text-muted">{t("labels.none")}</span>;
  return (
    <div className="text-xs">
      <div>{main}</div>
      {occurrence.due_at && occurrence.due_meter_value != null ? (
        <div className="text-text-muted">
          {t("labels.dueAtReading", { value: formatNumber(occurrence.due_meter_value) })}
        </div>
      ) : null}
      {lines.map((line) => (
        <div key={line} className="text-text-muted">
          {line}
        </div>
      ))}
      {flagOverdue && isOccurrenceOverdue(occurrence) ? (
        <StatusChip label={t("labels.overdue")} tone="danger" />
      ) : null}
    </div>
  );
}

/** On time / early / late chip of completed work. */
export function PmTimingChip({ timing }: { timing: string | null | undefined }) {
  const { t } = useTranslation("pm");
  if (!timing) return null;
  return (
    <StatusChip
      label={t(`timing.${timing}`, { defaultValue: timing })}
      tone={toneOf(PM_TIMING_TONE, timing)}
    />
  );
}

/** Occurrence status chip, plus an "Overdue" chip for an open occurrence past its due date. */
export function PmOccurrenceStatus({
  occurrence,
  hideOverdue,
}: {
  occurrence: PmOccurrenceRow;
  hideOverdue?: boolean;
}) {
  const { t } = useTranslation("pm");
  return (
    <div className="flex items-center gap-f8">
      <StatusChip
        label={t(`occurrenceStatus.${occurrence.status}`, { defaultValue: occurrence.status })}
        tone={toneOf(PM_OCCURRENCE_STATUS_TONE, occurrence.status)}
        flow="pmOccurrence"
        code={occurrence.status}
      />
      {!hideOverdue && isOccurrenceOverdue(occurrence) ? (
        <StatusChip label={t("labels.overdue")} tone="danger" />
      ) : null}
      {occurrence.work_finished &&
      !["completed", "cancelled", "missed"].includes(occurrence.status) ? (
        <>
          <StatusChip label={t("labels.toClose")} tone="info" />
          {occurrence.timing_status === "late" ? (
            <StatusChip label={t("labels.outsideWindow")} tone="warning" />
          ) : null}
        </>
      ) : null}
      {occurrence.status === "completed" ? (
        <PmTimingChip timing={occurrence.timing_status} />
      ) : null}
    </div>
  );
}
