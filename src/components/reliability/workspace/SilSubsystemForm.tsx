/**
 * Inspector of one subsystem of the safety function: voting, failure data, proof test and repair.
 * Shown in the right panel when a box of the chain is selected; the fields and their checks are
 * those of the former SIL screen.
 */
import { ArrowLeft, ArrowRight, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Field, RAMS_SELECT_CLASS } from "@/components/reliability/study/rams-ui";
import {
  FIT,
  HOURS_PER_YEAR,
  SIL_MAX_CHANNELS,
  SIL_MAX_NAME_CHARS,
  SIL_MIN_TEST_INTERVAL_HOURS,
  type SifForm,
  type SubsystemForm,
  isRedundant,
  resizeFirstTests,
  subsystemProblems,
} from "@/components/reliability/study/sil-defaults";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";

import { formatSci } from "./rbd-format";

const SILS = [1, 2, 3, 4] as const;

export function SilSubsystemForm({
  index,
  count,
  sub,
  form: f,
  editable: canEdit,
  canRemove,
  onChange,
  onRemove,
  onMove,
}: {
  index: number;
  count: number;
  sub: SubsystemForm;
  form: SifForm;
  editable: boolean;
  canRemove: boolean;
  onChange: (patch: Partial<SubsystemForm>) => void;
  onRemove: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const problems = new Set(subsystemProblems(sub, f.missionHours));
  const bad = (k: string) => (problems.has(k) ? true : undefined);
  const redundant = isRedundant(sub);
  const route1h = f.route === "route1h";
  const perHour = (fit: number | null) =>
    fit != null && fit > 0
      ? t("rams.sil.fitHint", {
          perHour: formatSci(fit * FIT, (m) => formatDecimal(m, 2)),
          years: formatDecimal(1 / (fit * FIT) / HOURS_PER_YEAR, 0),
        })
      : t("rams.sil.fitUnit");
  const title = t("rams.sil.subsystemTitle", {
    n: index + 1,
    name: sub.name.trim() || t("rams.sil.unnamed"),
    voting: t("rams.sil.voting", { m: sub.m, n: sub.n }),
  });
  return (
    <section
      aria-label={title}
      className="min-h-0 flex-1 overflow-auto border-t border-surface-border p-f13"
    >
      <div className="mb-f8 flex items-center justify-between gap-f8">
        <h3 className="m-0 truncate text-sm font-semibold" title={title}>
          {title}
        </h3>
        {canEdit ? (
          <div className="flex shrink-0 items-center gap-f3">
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("rams.workspace.sil.moveEarlier")}
              title={t("rams.workspace.sil.moveEarlier")}
              disabled={index === 0}
              onClick={() => onMove(-1)}
            >
              <ArrowLeft aria-hidden />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("rams.workspace.sil.moveLater")}
              title={t("rams.workspace.sil.moveLater")}
              disabled={index === count - 1}
              onClick={() => onMove(1)}
            >
              <ArrowRight aria-hidden />
            </Button>
            {canRemove ? (
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("rams.sil.removeSubsystem", { name: sub.name })}
                onClick={onRemove}
              >
                <Trash2 aria-hidden />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="grid gap-3">
        <Field label={t("rams.sil.name")}>
          <Input
            maxLength={SIL_MAX_NAME_CHARS}
            value={sub.name}
            disabled={!canEdit}
            aria-invalid={bad("name")}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </Field>
        <Field label={t("rams.sil.channels")} hint={t("rams.sil.hft", { n: sub.n - sub.m })}>
          <div className="flex items-center gap-2">
            <select
              className={cn(RAMS_SELECT_CLASS, "min-w-0")}
              aria-label={t("rams.sil.needed")}
              disabled={!canEdit}
              value={sub.m}
              onChange={(e) => onChange({ m: Number(e.target.value) })}
            >
              {Array.from({ length: sub.n }, (_, k) => k + 1).map((m) => (
                <option key={m} value={m}>
                  {formatNumber(m)}
                </option>
              ))}
            </select>
            <span className="text-sm text-text-secondary">{t("rams.sil.outOf")}</span>
            <select
              className={cn(RAMS_SELECT_CLASS, "min-w-0")}
              aria-label={t("rams.sil.installed")}
              disabled={!canEdit}
              value={sub.n}
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange({
                  n,
                  m: Math.min(sub.m, n),
                  firstTests: resizeFirstTests(sub.firstTests, n),
                });
              }}
            >
              {Array.from({ length: SIL_MAX_CHANNELS }, (_, k) => k + 1).map((n) => (
                <option key={n} value={n}>
                  {formatNumber(n)}
                </option>
              ))}
            </select>
          </div>
        </Field>
        <Field label={t("rams.sil.lambdaD")} hint={perHour(sub.lambdaDFit)}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.lambdaDFit}
            disabled={!canEdit}
            aria-invalid={bad("lambdaD")}
            onValueChange={(v) => onChange({ lambdaDFit: v })}
          />
        </Field>
        <Field label={t("rams.sil.dc")} hint={t("rams.sil.dcHint")}>
          <DecimalField
            min={0}
            max={100}
            decimals={1}
            value={sub.dcPct}
            disabled={!canEdit}
            aria-invalid={bad("dc")}
            onValueChange={(v) => onChange({ dcPct: v })}
          />
        </Field>
        {route1h ? (
          <Field label={t("rams.sil.lambdaS")} hint={t("rams.sil.lambdaSHint")}>
            <DecimalField
              min={0}
              decimals={3}
              value={sub.lambdaSFit}
              disabled={!canEdit}
              aria-invalid={bad("lambdaS")}
              onValueChange={(v) => onChange({ lambdaSFit: v })}
            />
          </Field>
        ) : null}
        {redundant ? (
          <>
            <Field label={t("rams.sil.beta")} hint={t("rams.sil.betaHint")}>
              <DecimalField
                min={0}
                max={100}
                decimals={1}
                value={sub.betaPct}
                disabled={!canEdit}
                aria-invalid={bad("beta")}
                onValueChange={(v) => onChange({ betaPct: v })}
              />
            </Field>
            <Field label={t("rams.sil.betaD")} hint={t("rams.sil.betaDHint")}>
              <DecimalField
                min={0}
                max={100}
                decimals={1}
                value={sub.betaDPct}
                disabled={!canEdit}
                aria-invalid={bad("beta")}
                onValueChange={(v) => onChange({ betaDPct: v })}
              />
            </Field>
          </>
        ) : null}
        <Field
          label={t("rams.sil.testInterval")}
          hint={
            sub.testIntervalHours != null && sub.testIntervalHours >= SIL_MIN_TEST_INTERVAL_HOURS
              ? t("rams.sil.months", {
                  value: formatDecimal((sub.testIntervalHours / HOURS_PER_YEAR) * 12, 1),
                })
              : t("rams.sil.testIntervalHint")
          }
        >
          <DecimalField
            min={0}
            value={sub.testIntervalHours}
            disabled={!canEdit}
            aria-invalid={bad("testInterval") ?? bad("missionShorter")}
            onValueChange={(v) => onChange({ testIntervalHours: v })}
          />
        </Field>
        <Field label={t("rams.sil.ptc")} hint={t("rams.sil.ptcHint")}>
          <DecimalField
            min={0}
            max={100}
            decimals={1}
            value={sub.ptcPct}
            disabled={!canEdit}
            aria-invalid={bad("ptc")}
            onValueChange={(v) => onChange({ ptcPct: v })}
          />
        </Field>
        <Field label={t("rams.sil.testDuration")}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.testDurationHours}
            disabled={!canEdit}
            aria-invalid={bad("times")}
            onValueChange={(v) => onChange({ testDurationHours: v })}
          />
        </Field>
        <Field label={t("rams.sil.mrt")} hint={t("rams.sil.mrtHint")}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.mrtHours}
            disabled={!canEdit}
            aria-invalid={bad("times")}
            onValueChange={(v) => onChange({ mrtHours: v })}
          />
        </Field>
        <Field label={t("rams.sil.mttr")} hint={t("rams.sil.mttrHint")}>
          <DecimalField
            min={0}
            decimals={3}
            value={sub.mttrHours}
            disabled={!canEdit}
            aria-invalid={bad("times")}
            onValueChange={(v) => onChange({ mttrHours: v })}
          />
        </Field>
        {route1h ? (
          <Field label={t("rams.sil.elementType")} hint={t("rams.sil.elementTypeHint")}>
            <select
              className={RAMS_SELECT_CLASS}
              disabled={!canEdit}
              value={sub.elementType ?? ""}
              onChange={(e) =>
                onChange({
                  elementType:
                    e.target.value === "type_a" || e.target.value === "type_b"
                      ? e.target.value
                      : null,
                })
              }
            >
              <option value="">{t("rams.sil.notGiven")}</option>
              <option value="type_a">{t("rams.sil.typeA")}</option>
              <option value="type_b">{t("rams.sil.typeB")}</option>
            </select>
          </Field>
        ) : null}
        <Field label={t("rams.sil.sc")} hint={t("rams.sil.scHint")}>
          <select
            className={RAMS_SELECT_CLASS}
            disabled={!canEdit}
            value={sub.systematicCapability ?? ""}
            onChange={(e) =>
              onChange({ systematicCapability: e.target.value ? Number(e.target.value) : null })
            }
          >
            <option value="">{t("rams.sil.notGiven")}</option>
            {SILS.map((c) => (
              <option key={c} value={c}>
                {t("rams.sil.scN", { n: c })}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="mt-3 grid gap-2 text-sm text-text-primary">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={sub.availableDuringTest}
            disabled={!canEdit}
            onChange={(e) => onChange({ availableDuringTest: e.target.checked })}
          />
          {t("rams.sil.availableDuringTest")}
        </label>
        {sub.n > 1 ? (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={sub.staggered}
              disabled={!canEdit}
              onChange={(e) =>
                onChange({
                  staggered: e.target.checked,
                  firstTests: resizeFirstTests(sub.firstTests, sub.n),
                })
              }
            />
            {t("rams.sil.staggered")}
          </label>
        ) : null}
      </div>
      {sub.staggered && sub.n > 1 ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {sub.firstTests.map((ft, k) => (
            <Field key={k} label={t("rams.sil.firstTest", { n: k + 1 })}>
              <DecimalField
                min={0}
                value={ft}
                disabled={!canEdit}
                aria-invalid={bad("firstTests")}
                onValueChange={(v) =>
                  onChange({ firstTests: sub.firstTests.map((x, j) => (j === k ? v : x)) })
                }
              />
            </Field>
          ))}
        </div>
      ) : null}
      {problems.has("times") ? (
        <p className="mt-2 text-xs text-tone-danger-fg">{t("rams.sil.problems.times")}</p>
      ) : null}
      {problems.has("missionShorter") ? (
        <p className="mt-2 text-xs text-tone-danger-fg">{t("rams.sil.problems.missionShorter")}</p>
      ) : null}
      {problems.has("testInterval") && sub.testIntervalHours != null ? (
        <p className="mt-2 text-xs text-tone-danger-fg">{t("rams.sil.problems.testInterval")}</p>
      ) : null}
    </section>
  );
}
