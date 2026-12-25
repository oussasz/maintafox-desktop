/**
 * Text of a notification in the reader's language.
 *
 * The backend stores a message key and display parameters (`notification_events.message_key`,
 * `message_params_json`); this renders `notifications:messages.<key>.title|body` with the params
 * formatted for the reader (dates, numbers). Notifications written before message keys existed,
 * or whose key this version does not know, show the text stored at creation.
 */

import type { TFunction } from "i18next";

import { SEEDED_PERMIT_TYPE_NAMES } from "@/components/permits/permit-type-name";
import type { Formatters } from "@/hooks/use-formatters";
import type { NotificationSummary } from "@/services/notification-service";
import { DATE_PARAMS, DATE_TIME_PARAMS } from "@/utils/date-params";

/** Message keys this version renders (`notifications:messages.*`). */
export const MESSAGE_KEYS = [
  "wo_assigned",
  "wo_overdue",
  // The same, told by the plan's day (an order made from a plan date) instead of a planned end.
  "wo_overdue_day",
  // A dépannage started, or waiting for its permit (planners, node responsibles), and the permit
  // to issue for it (permit issuers of its site).
  "wo_depannage_started",
  "wo_depannage_waiting_permit",
  "wo_depannage_permit_needed",
  "inspection_round_missed",
  "stock_critical",
  // Stock left below zero or counted twice by sync (inv.manage holders).
  "stock_negative",
  "stock_double_count",
  "ptw_expiring",
  "ptw_expired",
  "sync_conflict",
  // A new request (its reviewers, not the person who entered it).
  "di_new",
  "di_pending_review",
  "di_returned",
  "di_approved",
  "di_closed",
  "di_converted",
  // The work order made from a request is closed (its requester, L1-31).
  "di_work_done",
  "di_deferred",
  "di_sla_breach_response",
  "di_sla_breach_resolution",
  "pm_due",
  "pm_missed",
  "pm_deferred",
  "pm_follow_up_created",
  "cert_expiry",
  "cert_expired",
  "personnel_critical_block",
  "daily_digest",
  // A safety rule changed on another PC, applied here (settings administrators).
  "site_rule_received_on",
  "site_rule_received_off",
  "declarer_rule_received_on",
  "declarer_rule_received_off",
  "self_verification_rule_received_on",
  "self_verification_rule_received_off",
  "three_person_received_on",
  "three_person_received_off",
  // A lock taken off by a forced removal (permit close-right holders of the site).
  "loto_forced_removal",
  // Two concurrent versions of a PM plan, or a due date planned twice by them (PM planners).
  "pm_concurrent_versions",
  "pm_duplicate_occurrence",
  // Grants received by sync from an author who lost the right (administrators).
  "admin_grants_to_review",
  "grants_from_former_authors",
  // A password change or account re-enable received without a right author (administrators).
  "password_change_refused",
  "password_change_from_older_version",
  "account_reenable_refused",
  // A running work order put on hold by its permit's suspension (its responsible).
  "permit_suspended_work_held",
  // A permit ended on another PC before or while its work ran here (responsible, close-right holders).
  "permit_ended_before_start",
  "permit_ended_during_work",
  // The same when the end has no time (a cancellation), and a suspension lifted around a start.
  "permit_ended_before_start_untimed",
  "permit_ended_during_work_untimed",
  "permit_suspended_around_start",
  "permit_suspended_during_work",
  // A lock of the permit recorded as taken off elsewhere, not settled here, while its work runs.
  "permit_lock_removal_under_work",
  // A work order received started without its plant permit rule (permit issuers of its site).
  "wo_permit_rule_missing_on_arrival",
  // The same, received with another rule or a weaker permit type (both named).
  "wo_permit_rule_other_on_arrival",
  // The permit type of a work order's plant rule changed here (permit issuers of its site).
  "wo_permit_rule_type_changed",
  // Permit types added to those a work order already required (permit issuers of its site).
  "wo_permit_types_added",
  // An inspection anomaly cancelled after it was routed (its follow-up's responsible).
  "insp_anomaly_origin_cancelled",
  // A request flagged "sécurité" (its reviewers and the permit issuers of its site).
  "di_safety_alert",
  // A work order or request open on retired equipment, crossed in sync (planner / reviewer, the
  // responsibles of its site).
  "retired_equipment_wo",
  "retired_equipment_di",
  // A reliability decision refused at synchronisation: its work order kept, or its published PM
  // version still in force (the planners and the decision's proposer).
  "rel_decision_refused_wo_kept",
  "rel_decision_refused_pm_kept",
  // A technician's phone was enrolled with a QR issued from this PC (the holders of adm.users).
  "mobile_phone_enrolled",
] as const;

type Fmt = Pick<Formatters, "formatDate" | "formatDateTime" | "formatNumber">;

/** `t` for keys built at run time (message keys, audience codes) with interpolation values. */
export type LooseT = (key: string, options?: Record<string, unknown>) => string;
export function looseT(t: TFunction<"notifications">): LooseT {
  return t as unknown as LooseT;
}

/** Message parameters holding permit type codes, or stored names, joined with ", ". */
const PERMIT_TYPE_PARAMS: ReadonlySet<string> = new Set([
  "permit_type",
  "permit_types",
  "previous_permit_type",
  "previous_permit_types",
  "received_permit_type",
]);

/** `usePermitTypeName`: the name to show for a permit type, by code and stored name. */
export type PermitTypeName = (code: string, storedName: string) => string;

/**
 * Permit types as the reader knows them. Only the code is in the message: a shipped type shows its
 * translated name, anything else (a plant's own code, a stored name) stays as written.
 */
function permitTypesText(value: string, permitTypeName: PermitTypeName): string {
  return value
    .split(", ")
    .map((code) => permitTypeName(code, SEEDED_PERMIT_TYPE_NAMES[code] ?? code))
    .join(", ");
}

/** Display value of one parameter ("—" when missing). */
export function formatParam(name: string, value: unknown, fmt: Fmt): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return fmt.formatNumber(value);
  if (typeof value === "string") {
    if (DATE_TIME_PARAMS.has(name)) return fmt.formatDateTime(value);
    if (DATE_PARAMS.has(name)) return fmt.formatDate(value);
    return value;
  }
  return String(value);
}

function isKnownKey(key: string | null): key is (typeof MESSAGE_KEYS)[number] {
  return key != null && (MESSAGE_KEYS as readonly string[]).includes(key);
}

export interface NotificationText {
  title: string;
  body: string | null;
}

/** What a `sync_conflict` notification is about (`notifications:syncKind.*`). */
export type SyncKind = "twoPcs" | "refused" | "ruleRefused" | "applied" | "notApplied";

/** Two PCs changed the same record. */
const TWO_PCS_CONFLICTS: ReadonlySet<string> = new Set([
  "SERVER_CONFLICT",
  "CONCURRENT_EDIT",
  "STALE_INBOUND",
  "EQUAL_VERSION_DIVERGENCE",
]);
/** Received and applied here, for a person to review (the engine's review-only conflicts). */
const APPLIED_CONFLICTS: ReadonlySet<string> = new Set([
  "PERMIT_ENDED_BEFORE_START",
  "PERMIT_ENDED_DURING_WORK",
  "WO_EXECUTION_UNAUTHORISED_APPLIED",
  "WO_EXECUTION_RIGHT_ENDED_SINCE",
]);
/** This PC's own changes that never reached the server's judgement. */
const NOT_SENT_CONFLICTS: ReadonlySet<string> = new Set(["OUTBOX_DEAD_LETTER", "STAGE_ERROR"]);
const SITE_RULE_ENTITIES: ReadonlySet<string> = new Set(["site_settings", "site_setting_events"]);

/** Which one, from the parameters the watcher stores (`notifications::watchers`). */
export function syncKind(row: Pick<NotificationSummary, "message_params">): SyncKind {
  const params = row.message_params ?? {};
  const type = String(params["conflict_type"] ?? "");
  if (TWO_PCS_CONFLICTS.has(type)) return "twoPcs";
  if (APPLIED_CONFLICTS.has(type)) return "applied";
  if (params["source_scope"] !== "outbox" || NOT_SENT_CONFLICTS.has(type)) return "notApplied";
  return SITE_RULE_ENTITIES.has(String(params["entity_type"] ?? "")) ? "ruleRefused" : "refused";
}

/**
 * The planning's "week frozen without approval" notice is stored with both languages in one
 * sentence (`planning::weekly_schedule`): its site and week are read back for the reader's text.
 */
function unapprovedWeek(
  row: Pick<NotificationSummary, "title" | "body">,
): { site: string; weekStart: string } | null {
  const title = /^Semaine gelée sans approbation — (.*) \/ Week frozen without approval — /.exec(
    row.title,
  );
  const body = /^La semaine du (\S+) \(/.exec(row.body ?? "");
  const site = title?.[1];
  const weekStart = body?.[1];
  return site != null && weekStart != null ? { site, weekStart } : null;
}

/** Title and body of a notification for the reader. */
export function notificationText(
  row: Pick<NotificationSummary, "title" | "body" | "message_key" | "message_params">,
  t: TFunction<"notifications">,
  fmt: Fmt,
  permitTypeName: PermitTypeName,
): NotificationText {
  const week = unapprovedWeek(row);
  if (week) {
    const params = { site: week.site, week: fmt.formatDate(week.weekStart) };
    return {
      title: looseT(t)("weekUnapproved.title", params),
      body: looseT(t)("weekUnapproved.body", params),
    };
  }
  if (!isKnownKey(row.message_key)) return { title: row.title, body: row.body };
  const tr = looseT(t);
  const raw = row.message_params ?? {};
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (name === "counts") continue;
    const shown = formatParam(name, value, fmt);
    params[name] = PERMIT_TYPE_PARAMS.has(name) ? permitTypesText(shown, permitTypeName) : shown;
  }
  if (row.message_key === "daily_digest") {
    const counts = (raw["counts"] ?? {}) as Record<string, unknown>;
    const parts = Object.entries(counts)
      .filter(([, n]) => typeof n === "number" && n > 0)
      .map(([code, n]) => `${categoryLabel(code, t)} : ${fmt.formatNumber(n as number)}`);
    return {
      title: tr("messages.daily_digest.title", params),
      body: parts.length > 0 ? parts.join(" · ") : null,
    };
  }
  if (row.message_key === "sync_conflict") {
    const kind = syncKind(row);
    if (kind !== "twoPcs") {
      return { title: t(`syncKind.${kind}.title`), body: t(`syncKind.${kind}.body`) };
    }
  }
  return {
    title: tr(`messages.${row.message_key}.title`, params),
    body: tr(`messages.${row.message_key}.body`, params),
  };
}

export function categoryLabel(code: string, t: TFunction<"notifications">): string {
  return t(`category.${code}`, { defaultValue: t("category.other") });
}

/** Why the reader received it, or null when not recorded (older notifications). */
export function notificationReason(
  row: Pick<NotificationSummary, "reason_code" | "reason_ref">,
  t: TFunction<"notifications">,
  permissionName: (code: string) => string = (code) => code,
): string | null {
  const code = row.reason_code;
  if (!code) return null;
  if (code === "permission") {
    return t("reason.permission", { permission: permissionName(row.reason_ref ?? "") });
  }
  if (code === "escalation") {
    const [level, minutes] = (row.reason_ref ?? "").split(":");
    return t("reason.escalation", { level: level ?? "", minutes: minutes ?? "" });
  }
  return t(`reason.${code}`, { defaultValue: t("reason.other") });
}

/** "Tomorrow 08:00" in the reader's time zone, for the snooze menu. */
export function tomorrowMorning(now: Date, hour: number): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** Start and end of a local calendar day ("YYYY-MM-DD") as RFC 3339 instants. */
export function localDayBounds(day: string, end: boolean): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const d = end
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999)
    : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
