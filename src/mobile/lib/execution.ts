// What the execution screen reads of one work order, and the sums it shows. Every rule (who may
// act, when time and results are recorded, the permit gate) is the engine's.

import {
  getReferenceTypeConfig,
  type ReferenceTypeId,
} from "@/components/reference/reference-types";
import { listPublishedReferenceValuesByDomainCode } from "@/services/reference-service";
import {
  listDelaySegments,
  listLabor,
  listParts,
  listTasks,
} from "@/services/wo-execution-service";
import { getWo, getWoExecutionStanding } from "@/services/wo-service";
import type {
  ReferenceValue,
  WoDelaySegment,
  WoExecPart,
  WoExecTask,
  WoExecutionStanding,
  WoIntervener,
  WorkOrder,
} from "@shared/ipc-types";

export interface ExecutionData {
  wo: WorkOrder;
  standing: WoExecutionStanding;
  tasks: WoExecTask[];
  labor: WoIntervener[];
  delays: WoDelaySegment[];
  parts: WoExecPart[];
}

export async function readExecution(woId: number): Promise<ExecutionData> {
  const [detail, standing, tasks, labor, delays, parts] = await Promise.all([
    getWo(woId),
    getWoExecutionStanding(woId),
    listTasks(woId),
    listLabor(woId),
    listDelaySegments(woId),
    listParts(woId),
  ]);
  return { wo: detail.wo, standing, tasks, labor, delays, parts };
}

/** The published values of a list of Données de référence. */
export function readReference(type: ReferenceTypeId): Promise<ReferenceValue[]> {
  return listPublishedReferenceValuesByDomainCode(getReferenceTypeConfig(type).domainCode);
}

/** The person's own labour entries, oldest first. */
export function ownEntries(labor: WoIntervener[], userId: number): WoIntervener[] {
  return labor
    .filter((entry) => entry.intervener_id === userId)
    .sort((a, b) => (a.started_at ?? "").localeCompare(b.started_at ?? ""));
}

/** A timer still running, as the engine's completion gate reads it: no end and no hours. */
export function isOpen(entry: WoIntervener): boolean {
  return !entry.ended_at && !(entry.hours_worked != null && entry.hours_worked > 0);
}

/** The person's running timer on this work order. */
export function runningEntry(labor: WoIntervener[], userId: number): WoIntervener | null {
  return ownEntries(labor, userId).find((entry) => isOpen(entry) && entry.started_at) ?? null;
}

/** Milliseconds worked by one entry, up to `now` while it runs. */
export function entryMillis(entry: WoIntervener, now: number): number {
  if (entry.hours_worked != null && entry.hours_worked > 0) return entry.hours_worked * 3_600_000;
  if (!entry.started_at || entry.ended_at) return 0;
  return Math.max(0, now - new Date(entry.started_at).getTime());
}

export function workedMillis(entries: WoIntervener[], now: number): number {
  return entries.reduce((sum, entry) => sum + entryMillis(entry, now), 0);
}

/** A stopwatch reading, "1:05:09". */
export function stopwatch(millis: number): string {
  const seconds = Math.floor(millis / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

/** The note left by the last person who put the work on hold, if any. */
export function lastHandover(delays: WoDelaySegment[]): WoDelaySegment | null {
  const noted = delays.filter((d) => d.comment?.trim());
  noted.sort((a, b) => a.started_at.localeCompare(b.started_at) || a.id - b.id);
  return noted[noted.length - 1] ?? null;
}

/** An instant as local `YYYY-MM-DDTHH:mm` (the phone's time zone). */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

/** A local `YYYY-MM-DDTHH:mm` as a UTC instant, or null while incomplete. */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/**
 * A time of day as typed on the number pad ("0830", "830") or with a separator ("8:30", "08h30"),
 * as `HH:mm` on the 24-hour clock; null when it is not one. An Arabic keyboard's digits count.
 */
export function parseClock(text: string): string | null {
  const western = text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) =>
    String(d.charCodeAt(0) & 0xf),
  );
  const match = /^(\d{1,2})[:h.,]?(\d{2})$/i.exec(western.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, "0")}:${match[2]}`;
}

/** The last `count` calendar days, today first, as `YYYY-MM-DD`. */
export function recentDays(now: number, count: number): string[] {
  const today = new Date(now);
  return Array.from({ length: count }, (_, back) => {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back, 12);
    return toLocalInput(day.toISOString()).slice(0, 10);
  });
}
