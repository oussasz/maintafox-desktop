/**
 * Each time the work was paused or put on hold: why, from when to when, for how long, who, and the
 * hand-over note. Nothing is shown when the work was never interrupted.
 */

import { useTranslation } from "react-i18next";

import { useDelayReasonName } from "@/components/reference/delay-reason-name";
import { Badge } from "@/components/ui/badge";
import { elapsedMinutesBetween, formatDurationMinutes } from "@/lib/display/format-duration";
import { formatDateTime } from "@/utils/format-date";
import type { WoDelaySegment } from "@shared/ipc-types";

export function WoInterruptions({ segments }: { segments: WoDelaySegment[] }) {
  const { t, i18n } = useTranslation("ot");
  const reasonName = useDelayReasonName();
  if (segments.length === 0) return null;

  const durationLabels = {
    hours: t("execution.durationHours"),
    minutes: t("execution.durationMinutes"),
  };
  const now = new Date().toISOString();

  return (
    <section className="space-y-3" aria-label={t("execution.sectionInterruptions")}>
      <h3 className="text-base font-semibold tracking-tight">
        {t("execution.sectionInterruptions")}
      </h3>
      <ul>
        {segments.map((segment) => (
          <li
            key={segment.id}
            className="grid gap-2 border-b border-border/60 py-2 text-sm last:border-0 md:grid-cols-[1.2fr_1fr_1fr_90px_1fr]"
          >
            <div className="font-medium">
              {reasonName(segment.delay_reason_code, segment.delay_reason_label) ||
                t("execution.interruptionNoReason")}
            </div>
            <div className="text-muted-foreground">
              {formatDateTime(segment.started_at, i18n.language)}
            </div>
            <div className="text-muted-foreground">
              {segment.ended_at ? (
                formatDateTime(segment.ended_at, i18n.language)
              ) : (
                <Badge tone="warning">{t("execution.interruptionOngoing")}</Badge>
              )}
            </div>
            <div className="font-medium tabular-nums">
              {formatDurationMinutes(
                elapsedMinutesBetween(segment.started_at, segment.ended_at ?? now) ?? 0,
                "auto",
                durationLabels,
              )}
            </div>
            <div>{segment.entered_by_name}</div>
            {segment.comment?.trim() ? (
              <p className="whitespace-pre-wrap text-muted-foreground md:col-span-5">
                {segment.comment}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
