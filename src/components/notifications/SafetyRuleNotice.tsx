// Persistent notice to each settings administrator that a safety rule (a site's four-eyes
// opt-out, a permit type's three-person lock removal) was changed on another PC and applied here
// (`settings::received_notice`). Shown after every sign-in on this PC until that administrator
// acknowledges it (CMMS Advisor, as the recovery-code notice); the acknowledgement is audited by the
// backend. It cannot be archived, snoozed or deleted before.
//
// Many notices (CMMS Advisor 2026-12-22, alarm-flood practice): the number still to acknowledge is
// always shown, the notices come most serious first then newest first, the first
// `SHOWN_WITHOUT_CLICK` are in full and one button opens the others in place. The list never takes
// more than 30 % of the window height (it scrolls), so the page and the number stay in view. Each
// notice keeps its own full text and its own acknowledgement; there is no "acknowledge all".

import { ChevronDown, ChevronUp, ClipboardList, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { notificationText } from "@/components/notifications/notification-text";
import { usePermitTypeName } from "@/components/permits/permit-type-name";
import { Button } from "@/components/ui/button";
import { mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { appErrorText } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  type SafetyRuleNotice as Notice,
  acknowledgeSafetyRuleNotice,
  getSafetyRuleNotices,
} from "@/services/notification-service";

/** The category of the notice (`settings::received_notice::RECEIVED_RULE_CATEGORY`). */
export const SAFETY_NOTICE_CATEGORY = "safety_rule_received";
/**
 * Every category of a persistent safety notice (`settings::received_notice::SAFETY_NOTICE_CATEGORIES`):
 * a safety rule changed on another PC, a lock taken off by a forced removal (shown to the
 * permit close-right holders of the site), two concurrent versions of a PM plan (shown to the
 * PM planners), a work order held or a permit ended under work, and a work order received started
 * without its plant permit rule (shown to the permit issuers of its site), and an inspection anomaly
 * cancelled after it was routed (shown to its follow-up's responsible), and a request flagged
 * "sécurité" (shown to its reviewers and the permit issuers of its site). Each recipient acknowledges
 * their own.
 */
export const SAFETY_NOTICE_CATEGORIES: ReadonlySet<string> = new Set([
  SAFETY_NOTICE_CATEGORY,
  "loto_forced_removal",
  "pm_concurrent_versions",
  "permit_suspended_work_held",
  "permit_ended_under_work",
  "wo_permit_rule_missing",
  "insp_anomaly_origin_cancelled",
  "di_safety_alert",
]);
/** Message keys of the PM planning notices (not safety): shown with a planning icon. */
const PM_NOTICE_KEYS: ReadonlySet<string> = new Set([
  "pm_concurrent_versions",
  "pm_duplicate_occurrence",
]);

/** Notices shown in full before the user opens the others. */
const SHOWN_WITHOUT_CLICK = 2;

/** A protection was relaxed or changed: to check before the work starts. */
const PROTECTION_CHANGED_KEYS: ReadonlySet<string> = new Set([
  "wo_permit_types_added",
  "wo_permit_rule_type_changed",
  "three_person_received_off",
  "site_rule_received_on",
]);
/** Nobody is exposed: a rule made stricter, a cancelled finding, PM planning. */
const INFORMATION_KEYS: ReadonlySet<string> = new Set([
  "three_person_received_on",
  "site_rule_received_off",
  "insp_anomaly_origin_cancelled",
  ...PM_NOTICE_KEYS,
]);

/**
 * 0 = people may be in danger (safety report, forced lock removal, work without its permit), 1 = a
 * protection changed, 2 = information. A notice this version does not know counts as danger, so it
 * is never pushed down the list.
 */
function noticeRank(notice: Notice): number {
  const key = notice.message_key ?? "";
  if (PROTECTION_CHANGED_KEYS.has(key)) return 1;
  return INFORMATION_KEYS.has(key) ? 2 : 0;
}

/** Most serious first, then newest first (the backend gives them oldest first). */
function orderNotices(notices: readonly Notice[]): Notice[] {
  return [...notices].reverse().sort((a, b) => noticeRank(a) - noticeRank(b));
}

/** Sent when a notice is acknowledged elsewhere (the inbox): the banner reads its list again. */
export const SAFETY_NOTICE_ACKNOWLEDGED_EVENT = "maintafox:safety-notice-acknowledged";

interface SafetyRuleNoticeProps {
  /** Re-read when the signed-in account changes (its user id, or null when signed out). */
  sessionUserId: number | null;
  className?: string;
}

export function SafetyRuleNotice({ sessionUserId, className }: SafetyRuleNoticeProps) {
  const { t } = useTranslation("notifications");
  const fmt = useFormatters();
  const permitTypeName = usePermitTypeName();
  const listId = useId();
  const countId = useId();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLElement | null>(null);
  /** Place in the list of the notice just acknowledged, while the focus has to move on. */
  const focusIndexRef = useRef<number | null>(null);

  const load = useCallback(async (isCancelled: () => boolean) => {
    try {
      const next = await getSafetyRuleNotices();
      if (!isCancelled()) {
        setNotices(next);
        setLoadFailed(false);
      }
    } catch {
      // The notices stay stored; say they could not be read rather than show nothing.
      if (!isCancelled()) {
        setNotices([]);
        setLoadFailed(true);
      }
    }
  }, []);

  useEffect(() => {
    setError(null);
    setExpanded(false);
    if (sessionUserId === null) {
      setNotices([]);
      return;
    }
    let cancelled = false;
    void load(() => cancelled);
    const reload = () => void load(() => cancelled);
    window.addEventListener(SAFETY_NOTICE_ACKNOWLEDGED_EVENT, reload);
    return () => {
      cancelled = true;
      window.removeEventListener(SAFETY_NOTICE_ACKNOWLEDGED_EVENT, reload);
    };
  }, [sessionUserId, load]);

  const ordered = useMemo(() => orderNotices(notices), [notices]);

  // The focus goes to the notice that took the place of the acknowledged one, not to its button:
  // a repeated Enter must not confirm a notice nobody read. After the last one, to the page.
  useLayoutEffect(() => {
    const index = focusIndexRef.current;
    if (index === null) return;
    focusIndexRef.current = null;
    const items = listRef.current?.children;
    const next = items?.[Math.min(index, items.length - 1)] ?? pageRef.current;
    if (next instanceof HTMLElement) next.focus();
  }, [notices]);

  const acknowledge = async (id: number, box: HTMLElement | null) => {
    if (busyId === id) return;
    setBusyId(id);
    setError(null);
    try {
      await acknowledgeSafetyRuleNotice(id);
      const active = document.activeElement;
      // Only when the focus would be lost: the user may already be typing in the page.
      if (box && (active === null || active === document.body || box.contains(active))) {
        const index = Array.from(listRef.current?.children ?? []).indexOf(box);
        focusIndexRef.current = index >= 0 ? index : null;
        pageRef.current = box.closest("main");
      }
      setNotices((current) => current.filter((n) => n.id !== id));
    } catch (err) {
      setError(appErrorText(err));
    } finally {
      setBusyId(null);
    }
  };

  if (notices.length === 0 && !loadFailed) return null;

  const many = ordered.length > 1;
  const shown = expanded ? ordered : ordered.slice(0, SHOWN_WITHOUT_CLICK);
  const others = ordered.length - SHOWN_WITHOUT_CLICK;

  return (
    <div
      // Several notices: only their number is announced, the list is a named region to read.
      role={many ? "region" : "alert"}
      aria-labelledby={many ? countId : undefined}
      className={cn("space-y-2", className)}
      data-testid="safety-rule-notices"
    >
      {loadFailed ? (
        <p className="text-sm text-text-danger" data-testid="safety-rule-notices-error">
          {t("safetyNotice.loadError")}
        </p>
      ) : null}
      {many ? (
        <div className="flex flex-wrap items-center gap-x-f13 gap-y-1">
          <p
            id={countId}
            role="alert"
            className="text-sm font-semibold text-text-primary"
            data-testid="safety-rule-notices-count"
          >
            {t("safetyNotice.count", { count: ordered.length })}
          </p>
          <p className="min-w-0 flex-1 basis-64 text-xs text-text-secondary">
            {t("safetyNotice.hintMany")}
          </p>
          {others > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((open) => !open)}
            >
              {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
              {expanded
                ? t("safetyNotice.showLess")
                : t("safetyNotice.showOthers", { count: others })}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div
        ref={listRef}
        id={listId}
        className={cn("space-y-2", many && "max-h-[30vh] overflow-y-auto")}
      >
        {shown.map((notice) => {
          const text = notificationText(notice, t, fmt, permitTypeName);
          const titleId = `safety-rule-notice-${notice.id}`;
          return (
            <div
              key={notice.id}
              role="group"
              aria-labelledby={titleId}
              tabIndex={-1}
              data-testid="safety-rule-notice"
              className={cn(
                "flex flex-wrap items-start gap-2 rounded-tile border p-3 text-sm sm:flex-nowrap",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                mfTone.warning.panel,
                mfTone.warning.text,
              )}
            >
              {notice.message_key && PM_NOTICE_KEYS.has(notice.message_key) ? (
                <ClipboardList className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              )}
              {/* In a narrow window the button goes under the text. */}
              <div className="min-w-0 flex-1 basis-4/5 space-y-1 sm:basis-0">
                <p id={titleId} className="font-semibold">
                  {text.title}
                </p>
                {text.body ? <p>{text.body}</p> : null}
                {many ? null : <p className="text-xs">{t("safetyNotice.hint")}</p>}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ms-6 aria-disabled:pointer-events-none aria-disabled:opacity-50 sm:ms-0"
                // Not `disabled`: that would drop the keyboard focus while the answer is awaited.
                aria-disabled={busyId === notice.id}
                aria-describedby={titleId}
                onClick={(event) => {
                  // Second click of a double click: the next notice may have moved under the pointer.
                  if (event.detail > 1) return;
                  void acknowledge(notice.id, event.currentTarget.parentElement);
                }}
              >
                {t("safetyNotice.acknowledge")}
              </Button>
            </div>
          );
        })}
      </div>
      {error ? (
        <p role={many ? "alert" : undefined} className="text-sm text-text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
