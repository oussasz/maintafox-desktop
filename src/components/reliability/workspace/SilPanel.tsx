/**
 * Right panel of the SIL workspace: two tabs (the function's parameters, the results) and, when a
 * subsystem is picked on the canvas, its form in their place; a picked note shows its text under
 * the tabs. Picking a tab goes back to the function.
 */
import { LayoutGrid } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Choice,
  Field,
  RAMS_SELECT_CLASS,
  RamsCallout,
  RamsReadOnlyNote,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import {
  HOURS_PER_YEAR,
  SIL_MAX_MISSION_HOURS,
  SIL_TYPICAL_MISSION_HOURS,
  missionOk,
} from "@/components/reliability/study/sil-defaults";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import { SIF_DEMAND_MODES, SIF_ROUTES } from "@/services/reliability-model-service";
import { P } from "@shared/rbac/permissions.generated";

import { SilSubsystemForm } from "./SilSubsystemForm";
import { setText } from "./graph-layout";
import { moveSubsystem, removeItems, updateForm, updateSubsystem } from "./sil-doc";
import { SilResults } from "./sil-parts";
import type { SilWorkspace } from "./useSilWorkspace";

export type SilPanelTab = "function" | "results";
const TABS: readonly SilPanelTab[] = ["function", "results"];
const SILS = [1, 2, 3, 4] as const;

export function SilPanel({ sil, editable }: { sil: SilWorkspace; editable: boolean }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatDateTime } = useFormatters();
  const { can, reasonFor } = useRamsRight();
  const { draft, selection, select, edit, result, saved } = sil;
  const { form } = draft;
  const [tab, setTab] = useState<SilPanelTab>("function");
  const first = selection.length === 1 ? selection[0] : undefined;
  const subIndex = first ? form.subsystems.findIndex((s) => s.key === first) : -1;
  const sub = subIndex >= 0 ? form.subsystems[subIndex] : undefined;
  const note = first ? (draft.layout.texts.find((x) => x.id === first) ?? null) : null;
  const missionInvalid = form.missionHours != null && !missionOk(form.missionHours);

  let body: ReactNode;
  if (tab === "results") {
    body = (
      <div className="p-f13">
        {result ? (
          <SilResults result={result} />
        ) : (
          <p className="m-0 text-sm text-text-muted">
            {editable && !sil.input ? t("rams.sil.incomplete") : t("rams.workspace.sil.noResult")}
          </p>
        )}
      </div>
    );
  } else {
    body = (
      <div className="grid gap-3 p-f13">
        <Field label={t("rams.sil.demandMode")} hint={t(`rams.sil.demandHint.${form.demandMode}`)}>
          <Choice
            label={t("rams.sil.demandMode")}
            value={form.demandMode}
            disabled={!editable}
            options={SIF_DEMAND_MODES.map((m) => ({ value: m, label: t(`rams.sil.demand.${m}`) }))}
            onChange={(v) => edit((d) => updateForm(d, { demandMode: v }))}
          />
        </Field>
        <Field
          label={t("rams.sil.mission")}
          hint={
            form.missionHours != null && form.missionHours > 0
              ? t("rams.sil.years", {
                  value: formatDecimal(form.missionHours / HOURS_PER_YEAR, 1),
                })
              : t("rams.sil.missionHint")
          }
        >
          <div className="flex gap-2">
            <DecimalField
              className="w-32"
              min={0}
              max={SIL_MAX_MISSION_HOURS}
              value={form.missionHours}
              disabled={!editable}
              aria-invalid={missionInvalid ? true : undefined}
              onValueChange={(v) => edit((d) => updateForm(d, { missionHours: v }))}
            />
            {editable ? (
              <Button
                variant="outline"
                onClick={() =>
                  edit((d) => updateForm(d, { missionHours: SIL_TYPICAL_MISSION_HOURS }))
                }
              >
                {t("rams.sil.tenYears")}
              </Button>
            ) : null}
          </div>
        </Field>
        <Field label={t("rams.sil.route")} hint={t(`rams.sil.routeHint.${form.route}`)}>
          <Choice
            label={t("rams.sil.route")}
            value={form.route}
            disabled={!editable}
            options={SIF_ROUTES.map((r) => ({ value: r, label: t(`rams.sil.routes.${r}`) }))}
            onChange={(v) => edit((d) => updateForm(d, { route: v }))}
          />
        </Field>
        {form.route === "route2h" ? (
          <label className="flex items-start gap-2 text-sm text-text-primary">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-primary"
              checked={form.route2hConfirmed}
              disabled={!editable}
              onChange={(e) => edit((d) => updateForm(d, { route2hConfirmed: e.target.checked }))}
            />
            {t("rams.sil.route2hConfirm")}
          </label>
        ) : null}
        <Field label={t("rams.sil.target")}>
          <select
            className={RAMS_SELECT_CLASS}
            disabled={!editable}
            value={form.targetSil ?? ""}
            onChange={(e) =>
              edit((d) =>
                updateForm(d, { targetSil: e.target.value ? Number(e.target.value) : null }),
              )
            }
          >
            <option value="">{t("rams.sil.noTarget")}</option>
            {SILS.map((s) => (
              <option key={s} value={s}>
                {t("rams.sil.silN", { n: s })}
              </option>
            ))}
          </select>
        </Field>
        <div>
          <Button
            variant="outline"
            className="h-f34 gap-f8 rounded-full"
            disabled={!editable}
            onClick={sil.relayout}
          >
            <LayoutGrid className="size-f13" aria-hidden />
            {t("rams.workspace.sil.relayout")}
          </Button>
        </div>
        {saved ? (
          <p className="m-0 text-xs text-text-muted">
            {t("rams.sil.savedAt", { date: formatDateTime(saved.saved_at) })}
            {editable && sil.changed ? ` · ${t("rams.sil.changedSinceSave")}` : ""}
          </p>
        ) : null}
        {editable && !can(P.RAM_ANALYZE) ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
        {sil.saveError != null ? (
          <RamsCallout tone="danger" title={t("rams.availability.saveError")}>
            {describeAppError(sil.saveError).title}
          </RamsCallout>
        ) : null}
        {sil.evalError != null ? (
          <RamsCallout tone="danger" title={t("rams.system.evalError")}>
            {describeAppError(sil.evalError).title}
          </RamsCallout>
        ) : null}
        {editable && saved ? (
          <div>
            <Button
              variant="ghost"
              className="h-f34 rounded-full"
              disabled={!can(P.RAM_ANALYZE)}
              title={reasonFor(P.RAM_ANALYZE)}
              onClick={() => void sil.remove()}
            >
              {t("rams.availability.remove")}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-l border-surface-border bg-surface-1">
      <div
        role="tablist"
        aria-label={t("rams.workspace.panel.label")}
        className="mx-f13 mb-f8 mt-f13 flex gap-f3 rounded-card bg-surface-2 p-f3"
      >
        {TABS.map((k) => {
          const on = tab === k && !sub;
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => {
                setTab(k);
                if (sub) select([]);
              }}
              className={cn(
                "inline-flex h-f34 flex-1 items-center justify-center gap-f5 whitespace-nowrap rounded-full px-f8 text-sm",
                on
                  ? "bg-surface-1 font-semibold text-tone-info-fg shadow-card"
                  : "text-text-secondary hover:text-text-primary",
              )}
            >
              {t(`rams.workspace.sil.panel.${k}`)}
            </button>
          );
        })}
      </div>
      {sub ? (
        <SilSubsystemForm
          index={subIndex}
          count={form.subsystems.length}
          sub={sub}
          form={form}
          editable={editable}
          canRemove={form.subsystems.length > 1}
          onChange={(patch) => edit((d) => updateSubsystem(d, sub.key, patch))}
          onRemove={() => {
            edit((d) => removeItems(d, [sub.key]));
            select([]);
          }}
          onMove={(delta) => edit((d) => moveSubsystem(d, sub.key, delta))}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      )}
      {note ? (
        <section
          aria-label={t("rams.workspace.ft.noteTitle")}
          className="shrink-0 border-t border-surface-border p-f13"
        >
          <label className="grid gap-f5 text-xs font-medium text-text-muted">
            {t("rams.workspace.ft.noteTitle")}
            <Input
              value={note.text}
              disabled={!editable}
              onChange={(e) =>
                edit((d) => ({ ...d, layout: setText(d.layout, note.id, e.target.value) }))
              }
            />
          </label>
        </section>
      ) : null}
    </aside>
  );
}
