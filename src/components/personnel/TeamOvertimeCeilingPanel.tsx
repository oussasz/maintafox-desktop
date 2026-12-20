/**
 * The crew's overtime ceiling per day (`capacity_rules.max_overtime_hours_per_day`): what planning
 * may add on top of the members' timetables. Each rule applies from a day, until a day or with no
 * end; periods of a crew never overlap (the backend refuses it). Planning reads it for the
 * capacity check, the board's utilisation and the week load. Reading needs the planning view
 * right, changing it the planning windows right — the same rights as the commands.
 */

import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PanelHeader } from "@/components/ui/panel-header";
import { useFormatters } from "@/hooks/use-formatters";
import { useAppToast } from "@/hooks/use-toast";
import { describeAppError } from "@/lib/app-error";
import {
  createCapacityRule,
  listCapacityRules,
  updateCapacityRule,
} from "@/services/planning-service";
import type { CapacityRule } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

function errorText(err: unknown): string {
  const { title, description } = describeAppError(err);
  return description ?? title;
}

/** Today as `YYYY-MM-DD` (local day). */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A number of hours typed by the planner: `null` when it is not a number of hours ≥ 0. */
export function parseHours(raw: string): number | null {
  const value = Number(raw.replace(",", "."));
  return raw.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : null;
}

type Draft = { start: string; end: string; hours: string };
type Editing = { id: number; end: string; hours: string };

/** One rule as a table line, with the edit in progress when it is this rule's. */
interface RuleLine {
  rule: CapacityRule;
  editing: Editing | null;
}

const END = { className: "text-end" } as const;

export function TeamOvertimeCeilingPanel({
  teamId,
  onChanged,
}: {
  teamId: number;
  /** A rule was created or changed: what reads the ceiling should reload. */
  onChanged?: () => void;
}) {
  const { t } = useTranslation("personnel");
  const { formatDate, formatNumber } = useFormatters();
  const { toast } = useAppToast();
  const [rules, setRules] = useState<CapacityRule[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft>({ start: today(), end: "", hours: "" });
  const [editing, setEditing] = useState<Editing | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const rows = await listCapacityRules({ team_id: teamId });
      setRules([...rows].sort((a, b) => b.effective_start.localeCompare(a.effective_start)));
    } catch (err) {
      setLoadError(err);
    }
  }, [teamId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setFormError(null);
    try {
      await action();
      toast({ title: done, variant: "success" });
      await load();
      onChanged?.();
      return true;
    } catch (err) {
      setFormError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const draftHours = parseHours(draft.hours);

  const saveEdit = (rule: CapacityRule, edit: Editing) =>
    void run(
      () =>
        updateCapacityRule(rule.id, rule.row_version, {
          effective_end: edit.end || null,
          clear_effective_end: edit.end === "",
          max_overtime_hours_per_day: parseHours(edit.hours) ?? 0,
        }),
      t("overtimeCeiling.saved"),
    ).then((ok) => ok && setEditing(null));

  // The cells keep their identity while a field is typed in (it keeps its focus); they read the
  // latest handlers and the busy flag from this ref.
  const live = useRef({ busy, saveEdit });
  live.current = { busy, saveEdit };

  const lines = useMemo<RuleLine[]>(
    () =>
      (rules ?? []).map((rule) => ({
        rule,
        editing: editing?.id === rule.id ? editing : null,
      })),
    [rules, editing],
  );

  const columns = useMemo<ColumnDef<RuleLine>[]>(
    () => [
      {
        id: "from",
        header: t("overtimeCeiling.from"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: l } }) => (
          <span className="tabular-nums">{formatDate(l.rule.effective_start)}</span>
        ),
      },
      {
        id: "to",
        header: t("overtimeCeiling.to"),
        enableSorting: false,
        cell: ({ row: { original: l } }) =>
          l.editing ? (
            <DateField
              aria-label={t("overtimeCeiling.to")}
              className="w-40"
              min={l.rule.effective_start}
              value={l.editing.end}
              onChange={(v) => l.editing && setEditing({ ...l.editing, end: v })}
            />
          ) : l.rule.effective_end ? (
            <span className="tabular-nums">{formatDate(l.rule.effective_end)}</span>
          ) : (
            t("overtimeCeiling.noEnd")
          ),
      },
      {
        id: "hours",
        header: t("overtimeCeiling.hoursPerDay"),
        enableSorting: false,
        meta: END,
        cell: ({ row: { original: l } }) =>
          l.editing ? (
            <Input
              inputMode="decimal"
              aria-label={t("overtimeCeiling.hoursPerDay")}
              className="ml-auto w-24 text-end"
              value={l.editing.hours}
              onChange={(e) => l.editing && setEditing({ ...l.editing, hours: e.target.value })}
            />
          ) : (
            <span className="tabular-nums">
              {t("overtimeCeiling.hours", {
                hours: formatNumber(l.rule.max_overtime_hours_per_day, {
                  maximumFractionDigits: 2,
                }),
              })}
            </span>
          ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("overtimeCeiling.edit")}</span>,
        enableSorting: false,
        enableResizing: false,
        meta: END,
        cell: ({ row: { original: l } }) =>
          l.editing ? (
            <div className="flex justify-end gap-f5">
              <Button
                type="button"
                size="compact"
                disabled={live.current.busy || parseHours(l.editing.hours) == null}
                onClick={() => l.editing && live.current.saveEdit(l.rule, l.editing)}
              >
                {t("overtimeCeiling.save")}
              </Button>
              <Button
                type="button"
                size="compact"
                variant="outline"
                disabled={live.current.busy}
                onClick={() => setEditing(null)}
              >
                {t("overtimeCeiling.cancel")}
              </Button>
            </div>
          ) : (
            <PermissionGate permission={P.PLAN_WINDOWS}>
              <Button
                type="button"
                size="compact"
                variant="outline"
                disabled={live.current.busy}
                onClick={() =>
                  setEditing({
                    id: l.rule.id,
                    end: l.rule.effective_end ?? "",
                    hours: String(l.rule.max_overtime_hours_per_day),
                  })
                }
              >
                {t("overtimeCeiling.edit")}
              </Button>
            </PermissionGate>
          ),
      },
    ],
    [t, formatDate, formatNumber],
  );

  if (loadError != null) return <ErrorState error={loadError} onRetry={() => void load()} />;
  if (!rules) return <LoadingState />;

  return (
    <div className="space-y-f13 text-sm">
      <PanelHeader
        level={3}
        title={t("overtimeCeiling.title")}
        actions={
          <HelpHint label={t("overtimeCeiling.title")} align="end">
            <p>{t("overtimeCeiling.hint")}</p>
          </HelpHint>
        }
      />
      {rules.length === 0 ? (
        <p className="text-text-muted">{t("overtimeCeiling.none")}</p>
      ) : (
        <DataTable
          columns={columns}
          data={lines}
          density="compact"
          paginated={false}
          scrollLabel={t("overtimeCeiling.title")}
          storageKey="team-overtime-ceiling"
        />
      )}

      <PermissionGate permission={P.PLAN_WINDOWS}>
        <div className="flex flex-wrap items-end gap-f8 border-t border-surface-border pt-f13">
          <div>
            <Label htmlFor={`overtime-start-${teamId}`}>{t("overtimeCeiling.from")}</Label>
            <DateField
              id={`overtime-start-${teamId}`}
              className="w-40"
              value={draft.start}
              onChange={(v) => setDraft({ ...draft, start: v })}
            />
          </div>
          <div>
            <Label htmlFor={`overtime-end-${teamId}`}>{t("overtimeCeiling.toOptional")}</Label>
            <DateField
              id={`overtime-end-${teamId}`}
              className="w-40"
              min={draft.start}
              value={draft.end}
              onChange={(v) => setDraft({ ...draft, end: v })}
            />
          </div>
          <div>
            <Label htmlFor={`overtime-hours-${teamId}`}>{t("overtimeCeiling.hoursPerDay")}</Label>
            <Input
              id={`overtime-hours-${teamId}`}
              inputMode="decimal"
              className="w-24 text-right"
              value={draft.hours}
              onChange={(e) => setDraft({ ...draft, hours: e.target.value })}
            />
          </div>
          <Button
            type="button"
            size="sm"
            disabled={busy || draft.start === "" || draftHours == null}
            onClick={() =>
              void run(
                () =>
                  createCapacityRule({
                    team_id: teamId,
                    effective_start: draft.start,
                    effective_end: draft.end || null,
                    max_overtime_hours_per_day: draftHours ?? 0,
                  }),
                t("overtimeCeiling.created"),
              ).then((ok) => ok && setDraft({ start: today(), end: "", hours: "" }))
            }
          >
            {t("overtimeCeiling.add")}
          </Button>
        </div>
      </PermissionGate>
      {formError ? (
        <p role="alert" className="text-sm text-status-danger">
          {formError}
        </p>
      ) : null}
    </div>
  );
}
