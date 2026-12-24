// Persistent notice to each settings administrator that a safety rule (a site's four-eyes
// opt-out, a permit type's three-person lock removal) was changed on another PC and applied here
// (`settings::received_notice`). Shown after every sign-in on this PC until that administrator
// acknowledges it (CMMS Advisor, as the recovery-code notice); the acknowledgement is audited by the
// backend. It cannot be archived, snoozed or deleted before.
//
// Many notices (CMMS Advisor 2026-12-22, alarm-flood practice): the number still to acknowledge is
// always shown, the notices come most serious first then newest first, the first
// `SHOWN_WITHOUT_CLICK` are in full and one button opens the others in place. The opened list is
// limited to 30 % of the window height (16 rem at least, so one whole notice is readable) and
// scrolls; the line with the number stays on top when the area itself scrolls. Each notice keeps
// its own full text and its own acknowledgement; there is no "acknowledge all".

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
/**
 * Pointer clicks ignored after the list moved: the notice now under the pointer was not read. The
 * keyboard needs no such delay, its focus never lands on a button by itself.
 */
const POINTER_PAUSE_MS = 700;

/** A protection, a right or an account was changed or refused: to check, nobody is exposed now. */
const PROTECTION_CHANGED_KEYS: ReadonlySet<string> = new Set([
  "wo_permit_types_added",
  "wo_permit_rule_type_changed",
  "three_person_received_off",
  "site_rule_received_on",
  "declarer_rule_received_on",
  "self_verification_rule_received_on",
  "admin_grants_to_review",
  "grants_from_former_authors",
  "password_change_refused",
  "password_change_from_older_version",
  "account_reenable_refused",
]);
/** Nobody is exposed: a rule made stricter, a cancelled finding, PM planning. */
const INFORMATION_KEYS: ReadonlySet<string> = new Set([
  "three_person_received_on",
  "site_rule_received_off",
  "declarer_rule_received_off",
  "self_verification_rule_received_off",
  "insp_anomaly_origin_cancelled",
  ...PM_NOTICE_KEYS,
]);

/**
 * 0 = people may be in danger (safety report, forced lock removal, work without its permit), 1 = a
 * protection changed, 2 = information. A notice this version does not know counts as danger, so it
 * is never pushed down the list.
 */
export function safetyNoticeRank(messageKey: string | null): 0 | 1 | 2 {
  const key = messageKey ?? "";
  if (PROTECTION_CHANGED_KEYS.has(key)) return 1;
  return INFORMATION_KEYS.has(key) ? 2 : 0;
}

/** Most serious first, then newest first (the backend gives them oldest first). */
function orderNotices(notices: readonly Notice[]): Notice[] {
  return [...notices]
    .reverse()
    .sort((a, b) => safetyNoticeRank(a.message_key) - safetyNoticeRank(b.message_key));
}

/**
 * Gives the focus to the page. It is focusable only for that moment: a page area left focusable
 * takes the focus at each click on plain text, and the scrolling keys then stop moving the page.
 */
function focusPage(page: HTMLElement): void {
  if (!page.hasAttribute("tabindex")) {
    page.setAttribute("tabindex", "-1");
    const release = () => {
      page.removeEventListener("blur", release);
      page.removeEventListener("pointerdown", release, true);
      page.removeAttribute("tabindex");
    };
    page.addEventListener("blur", release);
    // A click inside the focused page does not blur it.
    page.addEventListener("pointerdown", release, true);
  }
  page.focus({ preventScroll: true });
}

/**
 * Sent when a notice is acknowledged elsewhere (the inbox), a `CustomEvent<number>` with its id: the
 * banner takes it off and reads its list again.
 */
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
  const [retrying, setRetrying] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLElement | null>(null);
  /** Place in the list of the notice just acknowledged, while the focus has to move on. */
  const focusIndexRef = useRef<number | null>(null);
  /** Only the last read counts. */
  const readRef = useRef(0);
  /** Acknowledged since sign-in: a read started before does not bring them back. */
  const acknowledgedRef = useRef(new Set<number>());
  const movedAtRef = useRef(0);

  /** Keeps the place `index` for the focus when `box`, about to go away, holds it. */
  const keepFocus = useCallback((box: HTMLElement | null, index: number) => {
    const active = document.activeElement;
    // Only when the focus would be lost: the user may already be typing in the page.
    if (!box || index < 0) return;
    if (active !== null && active !== document.body && !box.contains(active)) return;
    focusIndexRef.current = index;
    pageRef.current = box.closest("main");
  }, []);

  const load = useCallback(
    async (retryBox?: HTMLElement | null) => {
      const read = ++readRef.current;
      setRetrying(retryBox != null);
      try {
        const next = await getSafetyRuleNotices();
        if (read !== readRef.current) return;
        if (retryBox) keepFocus(retryBox, 0);
        setNotices(next.filter((n) => !acknowledgedRef.current.has(n.id)));
        setLoadFailed(false);
      } catch {
        // The notices stay stored: say they could not be read, and keep those already shown.
        if (read !== readRef.current) return;
        setLoadFailed(true);
      }
      setRetrying(false);
    },
    [keepFocus],
  );

  const dropReads = useCallback(() => {
    readRef.current += 1;
  }, []);

  useEffect(() => {
    // Nothing of the account before stays on screen.
    acknowledgedRef.current.clear();
    setNotices([]);
    setError(null);
    setLoadFailed(false);
    setExpanded(false);
    if (sessionUserId === null) return;
    void load();
    const reload = (event: Event) => {
      const id: unknown = event instanceof CustomEvent ? event.detail : null;
      if (typeof id === "number") {
        acknowledgedRef.current.add(id);
        setNotices((current) => current.filter((n) => n.id !== id));
      }
      void load();
    };
    window.addEventListener(SAFETY_NOTICE_ACKNOWLEDGED_EVENT, reload);
    return () => {
      // The answer of a read under way is for the account before.
      dropReads();
      window.removeEventListener(SAFETY_NOTICE_ACKNOWLEDGED_EVENT, reload);
    };
  }, [sessionUserId, load, dropReads]);

  const ordered = useMemo(() => orderNotices(notices), [notices]);

  // The focus goes to the notice that took the place of the acknowledged one, not to its button:
  // a repeated Enter must not confirm a notice nobody read. After the last one, to the page.
  useLayoutEffect(() => {
    const index = focusIndexRef.current;
    if (index === null) return;
    focusIndexRef.current = null;
    const items = listRef.current?.children;
    const next = items?.[Math.min(index, items.length - 1)];
    if (next instanceof HTMLElement) next.focus();
    else if (pageRef.current) focusPage(pageRef.current);
  }, [notices]);

  // The notices moved: one gone or added, or the line of a failed read above them.
  useLayoutEffect(() => {
    movedAtRef.current = performance.now();
  }, [notices, loadFailed]);

  const acknowledge = async (id: number, box: HTMLElement | null) => {
    if (busyId === id) return;
    setBusyId(id);
    setError(null);
    try {
      await acknowledgeSafetyRuleNotice(id);
      acknowledgedRef.current.add(id);
      if (box) keepFocus(box, Array.from(listRef.current?.children ?? []).indexOf(box));
      setNotices((current) => current.filter((n) => n.id !== id));
    } catch (err) {
      setError(appErrorText(err));
    } finally {
      // Another notice may be under way since.
      setBusyId((current) => (current === id ? null : current));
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
        <div className="flex flex-wrap items-center gap-x-f13 gap-y-1">
          <p
            role={many ? "alert" : undefined}
            className="text-sm text-text-danger"
            data-testid="safety-rule-notices-error"
          >
            {t("safetyNotice.loadError")}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            aria-disabled={retrying}
            onClick={(event) => {
              if (!retrying) void load(event.currentTarget.parentElement);
            }}
          >
            {t("safetyNotice.retry")}
          </Button>
        </div>
      ) : null}
      {many ? (
        <div className="sticky top-0 z-[1] flex flex-wrap items-center gap-x-f13 gap-y-1 bg-surface-0">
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
        className={cn(
          "space-y-2",
          expanded && others > 0 && "max-h-[max(30vh,16rem)] overflow-y-auto",
        )}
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
                // Not under the line with the number when the focus scrolls it into view.
                "scroll-mt-f55 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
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
                className="ms-6 scroll-mt-f55 aria-disabled:pointer-events-none aria-disabled:opacity-50 sm:ms-0"
                // Not `disabled`: that would drop the keyboard focus while the answer is awaited.
                aria-disabled={busyId === notice.id}
                aria-describedby={titleId}
                onClick={(event) => {
                  // A pointer click (`detail` counts them; 0 from the keyboard): never the second one
                  // of a double click, nor one right after the notices moved under the pointer.
                  const paused = performance.now() - movedAtRef.current < POINTER_PAUSE_MS;
                  if (event.detail > 1 || (event.detail > 0 && paused)) return;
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
