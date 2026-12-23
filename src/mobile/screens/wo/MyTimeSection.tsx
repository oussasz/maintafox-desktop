import { Pencil, Plus } from "lucide-react";
import { useState } from "react";

import { invoke } from "@/lib/ipc-invoke";
import { addLabor } from "@/services/wo-execution-service";
import type { WoIntervener } from "@shared/ipc-types";

import { useMobileT } from "../../i18n";
import { useBackStep } from "../../lib/back-steps";
import {
  entryMillis,
  fromLocalInput,
  isOpen,
  ownEntries,
  parseClock,
  recentDays,
  toLocalInput,
} from "../../lib/execution";
import { formatDateTime, formatDuration } from "../../lib/format";
import { formatDay, formatClock } from "../../lib/schedule";
import { Actions, Button, PickerRow, Row, Section, Sheet, TextCell } from "../../ui/kit";

import { RefusalBanner } from "./RefusalBanner";
import type { RunAction } from "./run-action";

type Editing = { entry: WoIntervener } | { entry: null };

/** How far back a day can be picked for one's own time (the entry's own day is always offered). */
const DAYS_BACK = 31;

interface Moment {
  day: string;
  time: string;
}

/**
 * The person's own work time on this work order, with the correction of an entry (a timer started
 * late or left running over the break) and time added by hand. Time is recorded only while the work
 * is in progress or on hold (engine rule).
 */
export function MyTimeSection({
  woId,
  userId,
  labor,
  now,
  canRecord,
  stopped = false,
  run,
  busy,
  refusal,
  clearRefusal,
}: {
  woId: number;
  userId: number;
  labor: WoIntervener[];
  now: number;
  canRecord: boolean;
  /** Their start was not accepted: an entry without an end is not running, and says so. */
  stopped?: boolean;
  run: RunAction;
  busy: boolean;
  refusal: string[] | null;
  clearRefusal: () => void;
}) {
  const { t, language } = useMobileT();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [from, setFrom] = useState<Moment>({ day: "", time: "" });
  const [to, setTo] = useState<Moment>({ day: "", time: "" });
  const close = () => setEditing(null);
  useBackStep(editing !== null, close);

  const entries = ownEntries(labor, userId);
  if (!canRecord && entries.length === 0) return null;

  /** The stored instant as a day and a time; today and no time when there is none. */
  const moment = (iso: string | null | undefined): Moment => {
    const [day, time] = toLocalInput(iso).split("T");
    return day ? { day, time: time ?? "" } : { day: recentDays(now, 1)[0] ?? "", time: "" };
  };
  const instant = (m: Moment): string | null => {
    const clock = parseClock(m.time);
    return clock ? fromLocalInput(`${m.day}T${clock}`) : null;
  };
  /** The recent days, plus the older ones of the entry itself and those already picked. */
  const dayOptions = () => {
    const kept = [editing?.entry?.started_at, editing?.entry?.ended_at]
      .map((iso) => toLocalInput(iso).slice(0, 10))
      .concat(from.day, to.day)
      .filter(Boolean);
    return [...new Set([...recentDays(now, DAYS_BACK), ...kept])]
      .sort()
      .reverse()
      .map((day) => ({
        value: day,
        label: formatDay(new Date(`${day}T12:00`), language, t, now),
      }));
  };
  /** The end day follows the start day while both are the same: no 26-hour entry by omission. */
  const pickFromDay = (day: string) => {
    if (to.day === from.day) setTo((m) => ({ ...m, day }));
    setFrom((m) => ({ ...m, day }));
  };

  const open = (next: Editing) => {
    setFrom(moment(next.entry?.started_at));
    setTo(moment(next.entry?.ended_at));
    clearRefusal();
    setEditing(next);
  };

  /** An entry without an end (a running timer) keeps none: only its start is corrected. */
  const running = editing?.entry != null && !editing.entry.ended_at;
  const counting = editing?.entry != null && isOpen(editing.entry);
  const start = instant(from);
  const end = instant(to);
  const complete = start !== null && (running || end !== null);
  // Read back before saving: a wrong day or a mistyped hour shows in the duration.
  const span =
    !running && start !== null && end !== null ? Date.parse(end) - Date.parse(start) : null;
  const spanText =
    span === null
      ? undefined
      : span > 0
        ? t("exec.timeSpan", { duration: formatDuration(span, language, t) })
        : t("exec.timeBackwards");

  const save = async () => {
    if (!editing || start === null) return;
    const ok = await run("exec.time", async () => {
      if (editing.entry) {
        await invoke("correct_labor", {
          intervenerId: editing.entry.id,
          startedAt: start,
          endedAt: running ? null : end,
        });
        return;
      }
      // Also for someone who does not carry the work out: the engine lets them book their own.
      await addLabor({ wo_id: woId, intervener_id: userId, started_at: start, ended_at: end });
    });
    if (ok) setEditing(null);
  };

  const label = (entry: WoIntervener) => {
    if (!entry.started_at || (!entry.ended_at && !isOpen(entry))) {
      return t("exec.timeWithoutHours");
    }
    const day = formatDay(new Date(entry.started_at), language, t, now);
    const begin = formatClock(entry.started_at, language) ?? "";
    const finish = formatClock(entry.ended_at, language);
    if (stopped && isOpen(entry)) {
      return t("refusedChange.timeOpen", {
        time: formatDateTime(entry.started_at, language) ?? "",
      });
    }
    return finish
      ? t("exec.timeRange", { day, from: begin, to: finish })
      : t("exec.timeSince", { day, from: begin });
  };

  return (
    <>
      <Section header={t("exec.myTime")}>
        {entries.map((entry) => (
          <Row
            key={entry.id}
            title={label(entry)}
            subtitle={
              stopped && isOpen(entry)
                ? undefined
                : !isOpen(entry) || !entry.started_at
                  ? formatDuration(entryMillis(entry, now), language, t)
                  : t("exec.running")
            }
            accessory={
              canRecord ? <Pencil size={20} aria-hidden style={{ flex: "none" }} /> : undefined
            }
            {...(canRecord
              ? {
                  onClick: () => open({ entry }),
                  ariaLabel: `${t("exec.correctTime")}: ${label(entry)}`,
                }
              : {})}
          />
        ))}
        {entries.length === 0 ? (
          <div className="mf-row">
            <span className="mf-row__subtitle">{t("exec.noTime")}</span>
          </div>
        ) : null}
        {canRecord ? (
          <Row
            icon={<Plus aria-hidden />}
            title={t("exec.addTime")}
            tone="tint"
            onClick={() => open({ entry: null })}
          />
        ) : null}
      </Section>

      <Sheet
        open={editing !== null}
        title={editing?.entry ? t("exec.correctTime") : t("exec.addTime")}
        onClose={close}
        closeLabel={t("common.close")}
      >
        <RefusalBanner lines={refusal} />
        <Section
          footer={[counting ? t("exec.runningHint") : null, t("exec.timeHint")]
            .filter(Boolean)
            .join(" ")}
        >
          <PickerRow
            label={t("exec.fromDay")}
            placeholder={t("common.choose")}
            options={dayOptions()}
            value={from.day}
            onChange={pickFromDay}
          />
          <TextCell
            label={t("exec.fromTime")}
            inputMode="numeric"
            placeholder="08:30"
            value={from.time}
            onChange={(e) => setFrom((m) => ({ ...m, time: e.target.value }))}
          />
        </Section>
        {running ? null : (
          <Section footer={spanText}>
            <PickerRow
              label={t("exec.toDay")}
              placeholder={t("common.choose")}
              options={dayOptions()}
              value={to.day}
              onChange={(day) => setTo((m) => ({ ...m, day }))}
            />
            <TextCell
              label={t("exec.toTime")}
              inputMode="numeric"
              placeholder="17:00"
              value={to.time}
              onChange={(e) => setTo((m) => ({ ...m, time: e.target.value }))}
            />
          </Section>
        )}
        <Actions>
          <Button variant="go" disabled={busy || !complete} onClick={() => void save()}>
            {t("exec.saveTime")}
          </Button>
        </Actions>
      </Sheet>
    </>
  );
}
