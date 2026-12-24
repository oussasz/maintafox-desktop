/**
 * DiReviewTimeline.tsx
 *
 * Renders di_review_events including SLA snapshot fields.
 * Presentation via shared Timeline.
 */

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { useDiDecisionReasonLabels } from "@/components/di/di-reference-labels";
import { dispositionLabelKey } from "@/components/di/disposition-meta";
import { diStatusToI18nKey } from "@/components/di/status-meta";
import { Timeline } from "@/components/timeline";
import type { TimelineEntry } from "@/components/timeline";
import { formatOrDash, formatPersonLabel } from "@/lib/display";
import { getDiReviewEvents } from "@/services/di-review-service";
import { formatDate as formatDiDate, intlLocaleForLanguage } from "@/utils/format-date";
import type { DiReviewEvent } from "@shared/ipc-types";

interface DiReviewTimelineProps {
  diId: number;
  /** Who declared the request: their own decisions are marked. */
  submitterId: number;
}

function isPastDeadline(deadline: string | null, actedAt: string): boolean {
  if (!deadline) return false;
  return actedAt > deadline;
}

/** Decisions the declarer takes on their own request where the site allows it. */
const OWN_DECISION = {
  approved: "review.selfApproved",
  converted: "review.selfConverted",
} as const;

export function DiReviewTimeline({ diId, submitterId }: DiReviewTimelineProps) {
  const { t, i18n } = useTranslation("di");
  const dateLocale = intlLocaleForLanguage(i18n.language);
  const [events, setEvents] = useState<DiReviewEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const { returnReasonLabel, deferralReasonLabel } = useDiDecisionReasonLabels();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void getDiReviewEvents(diId)
      .then((rows) => {
        if (!cancelled) setEvents(rows);
      })
      .catch(() => {
        if (!cancelled) setEvents([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [diId]);

  const entries: TimelineEntry[] = useMemo(
    () =>
      events.map((ev) => {
        const breached = ev.sla_deadline != null && isPastDeadline(ev.sla_deadline, ev.acted_at);
        const eventLabel = t(`reviewTimeline.eventType.${ev.event_type}`, {
          defaultValue: ev.event_type,
        });
        const hasSla =
          ev.sla_target_hours != null ||
          ev.sla_deadline != null ||
          ev.sla_resolution_target_hours != null ||
          ev.sla_resolution_deadline != null;

        const dispositionKey =
          ev.event_type === "closed" ? dispositionLabelKey(ev.reason_code) : null;
        const reasonText =
          ev.event_type === "closed"
            ? dispositionKey
              ? t(dispositionKey as "disposition.other")
              : null
            : ev.event_type === "returned_for_clarification" && ev.reason_code
              ? returnReasonLabel(ev.reason_code)
              : ev.event_type === "deferred" && ev.reason_code
                ? deferralReasonLabel(ev.reason_code)
                : null;
        const statusText = (code: string) =>
          code === "none" ? "—" : t(`status.${diStatusToI18nKey(code)}` as const);
        const move =
          ev.from_status === ev.to_status
            ? statusText(ev.to_status)
            : `${statusText(ev.from_status)} → ${statusText(ev.to_status)}`;

        return {
          id: String(ev.id),
          title: eventLabel,
          subtitle: reasonText != null ? `${move} · ${reasonText}` : move,
          description: ev.notes ?? undefined,
          timestamp: ev.acted_at,
          actor: `${t("reviewTimeline.actor")}: ${
            ev.actor_id != null
              ? formatPersonLabel(ev.actor_display_name)
              : t("reviewTimeline.systemActor")
          }`,
          badges:
            ev.actor_id != null && ev.actor_id === submitterId && ev.event_type in OWN_DECISION
              ? [
                  {
                    label: t(OWN_DECISION[ev.event_type as keyof typeof OWN_DECISION]),
                    tone: "warning" as const,
                  },
                ]
              : [],
          tone: breached ? ("danger" as const) : undefined,
          details: hasSla ? (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <span className="text-text-muted">{t("reviewTimeline.slaTarget")}: </span>
                {ev.sla_target_hours != null
                  ? t("reviewTimeline.hours", { hours: ev.sla_target_hours })
                  : formatOrDash(null)}
              </div>
              <div>
                <span className="text-text-muted">{t("reviewTimeline.slaDeadline")}: </span>
                {ev.sla_deadline ? formatDiDate(ev.sla_deadline, dateLocale) : formatOrDash(null)}
              </div>
              <div>
                <span className="text-text-muted">{t("reviewTimeline.slaResolutionTarget")}: </span>
                {ev.sla_resolution_target_hours != null
                  ? t("reviewTimeline.hours", { hours: ev.sla_resolution_target_hours })
                  : formatOrDash(null)}
              </div>
              <div>
                <span className="text-text-muted">
                  {t("reviewTimeline.slaResolutionDeadline")}:{" "}
                </span>
                {ev.sla_resolution_deadline
                  ? formatDiDate(ev.sla_resolution_deadline, dateLocale)
                  : formatOrDash(null)}
              </div>
              {breached ? (
                <div className="col-span-2 font-medium text-tone-danger-fg">
                  {t("reviewTimeline.breachHint")}
                </div>
              ) : null}
            </div>
          ) : undefined,
          detailsLabel: t("reviewTimeline.slaDetails"),
        };
      }),
    [events, submitterId, t, dateLocale, returnReasonLabel, deferralReasonLabel],
  );

  return (
    <Timeline
      items={entries}
      loading={loading}
      locale={dateLocale}
      density="compact"
      empty={t("reviewTimeline.empty")}
      aria-label={t("reviewTimeline.title")}
    />
  );
}
