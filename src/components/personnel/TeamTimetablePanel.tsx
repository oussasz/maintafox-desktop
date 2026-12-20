/**
 * Classes horaires of a team. The team's capacity is the sum of its members' own Classes horaires;
 * the team may name a default Classe horaire for members who have none of their own (history of
 * changes, change from a date — today or later, past capacity and plans are never rewritten).
 * Members with no Classe horaire at all count 0 h and are listed here with a link to their sheet.
 * A default created by the upgrade (from the team's former capacity rule) is flagged for review
 * until a planner confirms or replaces it.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { FormField } from "@/components/ui/FormField";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import { HelpHint } from "@/components/ui/help-hint";
import { PanelHeader } from "@/components/ui/panel-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import { mfEntityForm } from "@/design-system/tokens";
import { mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { appErrorReason } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  type ScheduleClassVersion,
  type TeamDayCapacity,
  type TeamScheduleAssignment,
  confirmTeamScheduleReview,
  getTeamCapacity,
  listScheduleClassVersions,
  listTeamSchedule,
  setTeamSchedule,
} from "@/services/workforce-service";
import { P } from "@shared/rbac/permissions.generated";

const NONE = "__none__";

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Latest row starting on or before `day` (rows sorted oldest first). */
function inForceOn<T extends { effective_from: string }>(rows: T[], day: string): T | undefined {
  return [...rows].reverse().find((r) => r.effective_from <= day);
}

export function TeamTimetablePanel({
  teamId,
  onChanged,
  onOpenPersonnel,
}: {
  teamId: number;
  /** Capacity shown elsewhere on the page depends on the link. */
  onChanged?: () => void;
  /** Opens a member's sheet, where their own Classe horaire is set. */
  onOpenPersonnel?: ((personnelId: number) => void) | undefined;
}) {
  const { t, i18n } = useTranslation("personnel");
  const { can } = usePermissions();
  const canManage = can(P.PER_MANAGE);
  const today = todayIso();
  const [links, setLinks] = useState<TeamScheduleAssignment[]>([]);
  const [versions, setVersions] = useState<ScheduleClassVersion[]>([]);
  const [todayCapacity, setTodayCapacity] = useState<TeamDayCapacity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [choice, setChoice] = useState<string>(NONE);
  const [from, setFrom] = useState(today);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const { formatPercent, formatDate } = useFormatters();
  const num = useMemo(
    () => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }),
    [i18n.language],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [l, v, cap] = await Promise.all([
        listTeamSchedule(teamId),
        listScheduleClassVersions(null),
        getTeamCapacity(teamId, today, today),
      ]);
      setLinks(l);
      setVersions(v);
      setTodayCapacity(cap[0] ?? null);
      const current = inForceOn(l, today);
      setChoice(
        current?.schedule_reference_value_id != null
          ? String(current.schedule_reference_value_id)
          : NONE,
      );
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [teamId, today]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Classes horaires that have a version in force today (usable for capacity now). */
  const classes = useMemo(() => {
    const byClass = new Map<number, ScheduleClassVersion[]>();
    for (const v of versions) {
      const list = byClass.get(v.reference_value_id) ?? [];
      list.push(v);
      byClass.set(v.reference_value_id, list);
    }
    return [...byClass.entries()]
      .map(([id, list]) => ({ id, version: inForceOn(list, today) ?? list[0] }))
      .filter((c): c is { id: number; version: ScheduleClassVersion } => c.version != null)
      .sort((a, b) => a.version.class_label.localeCompare(b.version.class_label));
  }, [today, versions]);

  const current = inForceOn(links, today);
  const currentId = current?.id;
  const currentClass = classes.find((c) => c.id === current?.schedule_reference_value_id);
  const toReview = links.some((l) => l.review_status === "to_review");
  /** Members counting 0 h today because they have no usable Classe horaire. */
  const unscheduled = (todayCapacity?.members ?? []).filter(
    (m) => m.reason === "no_schedule" || m.reason === "timetable_not_set_up",
  );

  const apply = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await setTeamSchedule({
        team_id: teamId,
        schedule_reference_value_id: choice === NONE ? null : Number(choice),
        effective_from: from,
      });
      await load();
      onChanged?.();
    } catch (e) {
      setSaveError(appErrorReason(e));
    } finally {
      setSaving(false);
    }
  };

  const confirm = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      setLinks(await confirmTeamScheduleReview(teamId));
    } catch (e) {
      setSaveError(appErrorReason(e));
    } finally {
      setSaving(false);
    }
  };

  const historyColumns = useMemo<ColumnDef<TeamScheduleAssignment>[]>(
    () => [
      {
        id: "from",
        header: t("timetable.editor.from"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: l } }) => (
          <span className="tabular-nums">{formatDate(l.effective_from)}</span>
        ),
      },
      {
        id: "class",
        header: t("timetable.team.class"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[8rem]" },
        cell: ({ row: { original: l } }) => l.schedule_label ?? t("timetable.team.none"),
      },
      {
        id: "status",
        header: t("timetable.editor.status"),
        enableSorting: false,
        cell: ({ row: { original: l } }) => (
          <div className="flex items-center gap-f8">
            <StatusChip
              label={t(
                currentId === l.id
                  ? "timetable.editor.inForce"
                  : l.effective_from > today
                    ? "timetable.editor.planned"
                    : "timetable.editor.past",
              )}
              tone={currentId === l.id ? "success" : l.effective_from > today ? "info" : "neutral"}
            />
            {l.review_status === "to_review" ? (
              <StatusChip label={t("timetable.review.chip")} tone="attention" />
            ) : null}
          </div>
        ),
      },
    ],
    [t, formatDate, currentId, today],
  );

  if (error && links.length === 0) return <ErrorState error={error} onRetry={() => void load()} />;
  if (loading && links.length === 0 && versions.length === 0) return <LoadingState />;

  return (
    <div className="space-y-f13">
      {toReview ? (
        <div
          role="status"
          className={cn("rounded-tile border p-3 text-sm", mfTone.attention.panel)}
        >
          <p className="font-medium text-text-primary">{t("timetable.review.teamTitle")}</p>
          <p className="mt-1 text-text-secondary">
            {t("timetable.review.teamBody", { name: current?.schedule_label ?? "—" })}
          </p>
          {canManage ? (
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              disabled={saving}
              onClick={() => void confirm()}
            >
              {t("timetable.review.confirm")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {unscheduled.length > 0 ? (
        <div role="alert" className={cn("rounded-tile border p-3 text-sm", mfTone.warning.panel)}>
          <p className="font-medium text-text-primary">
            {t("timetable.team.withoutTitle", { count: unscheduled.length })}
          </p>
          <p className="mt-1 text-text-secondary">
            {todayCapacity?.basis === "no_schedule"
              ? t("timetable.team.withoutAllBody")
              : t("timetable.team.withoutBody")}
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {unscheduled.map((m) => (
              <li key={m.personnel_id}>
                {onOpenPersonnel ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onOpenPersonnel(m.personnel_id)}
                  >
                    {t("timetable.team.setForPerson", { name: m.full_name })}
                  </Button>
                ) : (
                  <span>{m.full_name}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <PanelHeader
        level={3}
        title={t("timetable.team.title")}
        actions={
          <HelpHint label={t("timetable.team.title")} align="end">
            <p>{t("timetable.team.inheritHint")}</p>
          </HelpHint>
        }
      />
      {!current?.schedule_reference_value_id ? (
        <p className="text-sm text-text-secondary">{t("timetable.team.noDefault")}</p>
      ) : (
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-text-muted">{t("timetable.team.current")}</dt>
            <dd className="font-semibold">{current.schedule_label}</dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">{t("timetable.editor.cycle")}</dt>
            <dd>
              {currentClass?.version.rotation_start_date
                ? t("timetable.editor.rotationOf", { days: currentClass.version.cycle_length_days })
                : t("timetable.editor.weekly")}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">{t("timetable.editor.netHours")}</dt>
            <dd className="tabular-nums">
              {currentClass
                ? t("timetable.editor.hoursPerCycle", {
                    hours: num.format(currentClass.version.net_hours_per_cycle),
                    days: currentClass.version.working_days_per_cycle,
                  })
                : t("timetable.team.notSetUp")}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">{t("timetable.editor.utilisation")}</dt>
            <dd className="tabular-nums">
              {currentClass ? formatPercent(currentClass.version.utilisation_percent) : "—"}
            </dd>
          </div>
        </dl>
      )}

      {canManage ? (
        <div className="flex flex-wrap items-end gap-3 rounded-tile border border-surface-border p-3">
          <FormField name="team-class" label={t("timetable.team.choose")} className="min-w-[16rem]">
            <Select value={choice} onValueChange={setChoice}>
              <SelectTrigger id="team-class">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t("timetable.team.none")}</SelectItem>
                {classes.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)}>
                    {t("timetable.team.option", {
                      name: c.version.class_label,
                      utilisation: num.format(c.version.utilisation_percent),
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField name="team-class-from" label={t("timetable.editor.effectiveFrom")}>
            <DateField id="team-class-from" min={today} value={from} onChange={(v) => setFrom(v)} />
          </FormField>
          <Button disabled={saving || from < today} onClick={() => void apply()}>
            {t("timetable.team.apply")}
          </Button>
          {classes.length === 0 ? (
            <p className="basis-full text-xs text-text-muted">{t("timetable.team.noClasses")}</p>
          ) : null}
        </div>
      ) : null}
      {saveError ? (
        <p className={cn("text-xs", mfTone.danger.text)} role="alert">
          {saveError}
        </p>
      ) : null}

      {links.length > 0 ? (
        <section className="space-y-f8">
          <h3 className={mfEntityForm.sectionTitle}>{t("timetable.team.history")}</h3>
          <DataTable
            columns={historyColumns}
            data={links}
            density="compact"
            paginated={false}
            scrollLabel={t("timetable.team.history")}
            storageKey="team-schedule-history"
          />
        </section>
      ) : null}
    </div>
  );
}
