import { i18n } from "@/i18n/config";
import { describeAppError } from "@/lib/app-error";
import type { MessageCategoryOption } from "@/services/messaging-service";
import { toErrorMessage } from "@/utils/errors";

export const SUBJECT_MAX = 200;
export const BODY_MAX = 10_000;
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

function lang(): string {
  return (i18n.resolvedLanguage || i18n.language || "fr").split("-")[0] ?? "fr";
}

/** Today: the time; this year: day and month; older: with the year. */
export function formatMessageTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso.includes("T") || iso.endsWith("Z") ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return "";
  const locale = lang();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" });
  }
  return d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function formatFileSize(bytes: number): string {
  const unit = lang() === "fr" ? { b: "o", k: "Ko", m: "Mo" } : { b: "B", k: "KB", m: "MB" };
  if (bytes < 1024) return `${bytes} ${unit.b}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} ${unit.k}`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} ${unit.m}`;
}

/** The category's label in the UI language (English label when set and the UI is English). */
export function categoryText(c: Pick<MessageCategoryOption, "label" | "label_en">): string {
  return lang() === "en" && c.label_en ? c.label_en : c.label;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const a = parts[0]?.charAt(0) ?? "";
  const b = parts.length > 1 ? (parts[parts.length - 1]?.charAt(0) ?? "") : "";
  return (a + b).toUpperCase();
}

const MSG_CODE = /\b(MSG_[A-Z0-9_]+)\b/;

/** Readable text of a refused messaging action: `messaging:errors.<CODE>` or the generic text. */
export function messagingErrorText(err: unknown): string {
  const code = MSG_CODE.exec(toErrorMessage(err))?.[1];
  if (code) {
    const key = `messaging:errors.${code}`;
    if (i18n.exists(key)) return String(i18n.t(key));
  }
  return describeAppError(err).title;
}
