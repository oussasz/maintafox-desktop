/**
 * Reliability module — data quality: what keeps failure records out of the analyses, each with
 * the record to open or the action that fixes it (replaces the former "foundation" screen).
 * Period, site and class come from the RAMS home page (same filters, same completeness figure).
 */
import { ClipboardCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { PermissionGate } from "@/components/PermissionGate";
import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { KpiTile } from "@/components/metrics/KpiTile";
import {
  RAMS_PATH,
  RamsDataTabs,
  RamsPageHeader,
  useRamsScope,
} from "@/components/reliability/rams-nav";
import {
  RAMS_FILTER_LABEL,
  RAMS_PERIOD_MONTHS,
  RAMS_SELECT_CLASS,
  RAMS_TABLE_FRAME,
  RamsCard,
  useShortList,
  dataQualityParams,
  dataQualitySearch,
  periodFromMonths,
} from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import {
  type DataQualityView,
  getReliabilityDataQuality,
} from "@/services/reliability-model-service";
import {
  dismissRamDataQualityIssue,
  refreshReliabilityKpiSnapshot,
  upsertRuntimeExposureLog,
} from "@/services/reliability-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

/** `YYYY-MM-DD` of a date in the local calendar. */
function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Rows of a worklist before "Voir tout". */
const LIST_SHOWN = 10;
type Section = "coding" | "hours" | "review";

export function RamsDataQualityPage() {
  const { t } = useTranslation("reliability");
  const { formatDate, formatNumber, formatDecimal } = useFormatters();
  const navigate = useNavigate();
  // The filters live in the address, so the link from the RAMS home page opens the same scope.
  const [searchParams, setSearchParams] = useSearchParams();
  const { months, orgNodeId, classId } = dataQualityParams(searchParams);
  const setFilters = (next: {
    months?: number;
    orgNodeId?: number | null;
    classId?: number | null;
  }) =>
    setSearchParams(
      dataQualitySearch(
        next.months ?? months,
        next.orgNodeId === undefined ? orgNodeId : next.orgNodeId,
        next.classId === undefined ? classId : next.classId,
      ),
      { replace: true },
    );
  const period = useMemo(() => periodFromMonths(months), [months]);
  const homeHref = useRamsScope().href(RAMS_PATH.home);
  const [view, setView] = useState<DataQualityView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [hoursTarget, setHoursTarget] = useState<{ id: number; code: string } | null>(null);
  const [day, setDay] = useState("");
  const [hours, setHours] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [dismissTarget, setDismissTarget] = useState<{
    equipment_id: number;
    issue_code: string;
    asset_code: string;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setView(
        await getReliabilityDataQuality({
          period_start: period.start,
          period_end: period.end,
          org_node_id: orgNodeId,
          equipment_class_id: classId,
        }),
      );
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [period, orgNodeId, classId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Runs one correction and reloads the worklist; false when it failed (IPC toast shown). */
  const act = async (
    key: string,
    fn: () => Promise<unknown>,
    doneMessage?: string,
  ): Promise<boolean> => {
    setBusy(key);
    try {
      await fn();
      await load();
      if (doneMessage) pushAppToast({ title: doneMessage, variant: "success" });
      return true;
    } catch {
      return false;
    } finally {
      setBusy(null);
    }
  };

  const hoursN = Number(hours.replace(",", "."));
  const share = view && view.records > 0 ? view.records_complete / view.records : null;
  /** Incomplete records of the scope (all sources), the same count as the RAMS home card. */
  const incomplete = view ? Math.max(0, view.records - view.records_complete) : 0;
  /** Incomplete records not raised from a work order (imported): not in the work-order list. */
  const notListed =
    view && !view.coding_gaps_truncated ? Math.max(0, incomplete - view.coding_gaps.length) : 0;
  /** "300+" when the backend stopped the list at its maximum. */
  const atLeast = (n: number, truncated: boolean) =>
    truncated ? `${formatNumber(n)}+` : formatNumber(n);
  // One worklist on screen at a time, picked from its counter: the first one with work to do.
  const [picked, setPicked] = useState<Section | null>(null);
  const section: Section =
    picked ??
    (incomplete > 0
      ? "coding"
      : (view?.no_operating_hours.length ?? 0) > 0
        ? "hours"
        : (view?.review_issues.length ?? 0) > 0
          ? "review"
          : "coding");
  const gaps = useShortList(view?.coding_gaps ?? [], LIST_SHOWN);
  const noHours = useShortList(view?.no_operating_hours ?? [], LIST_SHOWN);
  const reviews = useShortList(view?.review_issues ?? [], LIST_SHOWN);
  return (
    <ModulePageShell
      headerLeft={
        <RamsPageHeader
          title={t("rams.modules.data.title")}
          backTo={homeHref}
          backLabel={t("rams.module.backLabel")}
        />
      }
      actions={<RefreshButton onRefresh={() => void load()} loading={loading} />}
      filterBar={
        <>
          <RamsDataTabs current="quality" search={`?${searchParams.toString()}`} />
          <div className={mfLayout.moduleFilterBar}>
            <label className="flex items-center gap-2">
              <span className={RAMS_FILTER_LABEL}>{t("rams.fleet.period")}</span>
              <select
                className={RAMS_SELECT_CLASS}
                value={months}
                onChange={(e) => setFilters({ months: Number(e.target.value) })}
              >
                {RAMS_PERIOD_MONTHS.map((m) => (
                  <option key={m} value={m}>
                    {t("rams.fleet.periodMonths", { count: m })}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <span className={RAMS_FILTER_LABEL}>{t("rams.fleet.site")}</span>
              <select
                className={RAMS_SELECT_CLASS}
                value={orgNodeId ?? ""}
                onChange={(e) =>
                  setFilters({ orgNodeId: e.target.value ? Number(e.target.value) : null })
                }
              >
                <option value="">{t("rams.fleet.allSites")}</option>
                {(view?.org_nodes ?? []).map((n) => (
                  <option key={n.id} value={n.id}>
                    {`${"  ".repeat(Math.max(0, n.depth))}${n.label}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <span className={RAMS_FILTER_LABEL}>{t("rams.fleet.class")}</span>
              <select
                className={RAMS_SELECT_CLASS}
                value={classId ?? ""}
                onChange={(e) =>
                  setFilters({ classId: e.target.value ? Number(e.target.value) : null })
                }
              >
                <option value="">{t("rams.fleet.allClasses")}</option>
                {(view?.equipment_classes ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      }
    >
      {error != null && view == null ? (
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      ) : view == null ? (
        <LoadingState />
      ) : (
        <div id="ram-data-quality" className="grid gap-4">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
            <KpiTile
              label={t("rams.quality.complete")}
              value={share == null ? "—" : formatDecimal(share * 100, 0)}
              {...(share == null ? {} : { unit: "%" })}
              hint={t("rams.quality.completeHint", {
                complete: view.records_complete,
                total: view.records,
              })}
            />
            <KpiTile
              label={t("rams.quality.codingGaps")}
              value={formatNumber(incomplete)}
              onOpen={() => setPicked("coding")}
              hint={t("rams.quality.codingGapsHint", {
                mode: view.records_missing_mode,
                cause: view.records_missing_cause,
                mechanism: view.records_missing_mechanism,
              })}
              {...(incomplete > 0 ? { tone: "warning" as const } : {})}
            />
            <KpiTile
              label={t("rams.quality.noHours")}
              value={atLeast(view.no_operating_hours.length, view.no_operating_hours_truncated)}
              onOpen={() => setPicked("hours")}
              {...(view.no_operating_hours_truncated ? { hint: t("rams.quality.truncated") } : {})}
            />
            <KpiTile
              label={t("rams.quality.review")}
              value={atLeast(view.review_issues.length, view.review_issues_truncated)}
              onOpen={() => setPicked("review")}
              {...(view.review_issues_truncated ? { hint: t("rams.quality.truncated") } : {})}
            />
          </div>

          {section === "coding" ? (
            <RamsCard
              title={t("rams.quality.codingTitle")}
              subtitle={t("rams.quality.codingHint")}
              headingId="dq-coding"
            >
              {incomplete === 0 ? (
                <p className="text-sm text-text-muted">{t("rams.quality.noCodingGap")}</p>
              ) : null}
              {notListed > 0 ? (
                <p className="mb-3 text-sm text-text-secondary">
                  {t("rams.quality.notListed", { count: notListed })}
                </p>
              ) : null}
              {view.coding_gaps_truncated ? (
                <p className="mb-3 text-sm text-text-secondary">{t("rams.quality.truncated")}</p>
              ) : null}
              {view.coding_gaps.length === 0 ? null : (
                <div className={RAMS_TABLE_FRAME}>
                  <div className="max-h-[420px] overflow-auto">
                    <table className="w-full text-sm" aria-labelledby="dq-coding">
                      <thead>
                        <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                          <th className="px-3 py-2 text-start">{t("rams.data.colSource")}</th>
                          <th className="px-3 py-2 text-start">{t("rams.data.colAsset")}</th>
                          <th className="px-3 py-2 text-start">{t("rams.quality.closedAt")}</th>
                          <th className="px-3 py-2 text-start">{t("rams.quality.gap")}</th>
                          <th className="px-3 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {gaps.shown.map((g) => (
                          <tr
                            key={`${g.work_order_id}-${g.gap}`}
                            className="h-11 border-t border-surface-border"
                          >
                            <td className="px-3">
                              <LinkedEntityBadge
                                entity="work_order"
                                code={g.work_order_code}
                                entityId={g.work_order_id}
                              />
                            </td>
                            <td className="px-3 font-mono text-xs">{g.asset_code ?? "—"}</td>
                            <td className="px-3">{g.closed_at ? formatDate(g.closed_at) : "—"}</td>
                            <td className="px-3">
                              <StatusChip
                                tone="warning"
                                label={t(`rams.quality.gapKind.${g.gap}`)}
                              />
                            </td>
                            <td className="px-3 text-end">
                              <Button
                                variant="outline"
                                className="h-10"
                                onClick={() => navigate(`/work-orders?openWo=${g.work_order_id}`)}
                              >
                                {t("rams.checks.openWo")}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {gaps.toggle}
            </RamsCard>
          ) : null}

          {section === "hours" ? (
            <RamsCard
              title={t("rams.quality.hoursTitle")}
              subtitle={t("rams.quality.hoursHint")}
              headingId="dq-hours"
            >
              {view.no_operating_hours.length === 0 ? (
                <p className="text-sm text-text-muted">{t("rams.quality.noHoursGap")}</p>
              ) : (
                <div className={RAMS_TABLE_FRAME}>
                  <table className="w-full text-sm" aria-labelledby="dq-hours">
                    <thead>
                      <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                        <th className="px-3 py-2 text-start">{t("rams.fleet.colAsset")}</th>
                        <th className="px-3 py-2 text-end">{t("rams.fleet.colFailures")}</th>
                        <th className="px-3 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {noHours.shown.map((e) => (
                        <tr key={e.equipment_id} className="h-11 border-t border-surface-border">
                          <td className="px-3">
                            <span className="font-mono text-xs font-semibold">{e.asset_code}</span>{" "}
                            {e.asset_name}
                          </td>
                          <td className="px-3 text-end font-mono">{formatNumber(e.failures)}</td>
                          <td className="px-3 text-end">
                            <PermissionGate permission={P.RAM_MANAGE}>
                              <Button
                                variant="outline"
                                className="h-10"
                                onClick={() => {
                                  // Today in the site's local calendar (not the UTC day).
                                  setDay(localDay(new Date()));
                                  setHours("");
                                  setHoursTarget({ id: e.equipment_id, code: e.asset_code });
                                }}
                              >
                                {t("rams.quality.addHours")}
                              </Button>
                            </PermissionGate>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {noHours.toggle}
            </RamsCard>
          ) : null}

          {section === "review" ? (
            <RamsCard
              title={t("rams.quality.reviewTitle")}
              subtitle={t("rams.quality.reviewHint")}
              headingId="dq-review"
            >
              {view.review_issues.length === 0 ? (
                <p className="text-sm text-text-muted">{t("rams.quality.noReview")}</p>
              ) : (
                <ul className="grid gap-2">
                  {reviews.shown.map((i) => {
                    const key = `${i.issue_code}:${i.equipment_id}`;
                    return (
                      <li
                        key={key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-surface-border px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium">
                            <span className="font-mono text-xs">{i.asset_code}</span> {i.asset_name}
                          </p>
                          <p className="text-xs text-text-muted">
                            {t(`rams.quality.issue.${i.issue_code}`)}
                          </p>
                        </div>
                        <div className={cn("flex flex-wrap gap-2")}>
                          {i.issue_code === "MISSING_INSPECTION_COVERAGE" ? (
                            <Button
                              variant="outline"
                              className="h-10"
                              onClick={() => navigate("/inspections")}
                            >
                              <ClipboardCheck className="h-4 w-4" aria-hidden />
                              {t("rams.quality.openInspections")}
                            </Button>
                          ) : null}
                          <PermissionGate permission={P.RAM_MANAGE}>
                            {i.issue_code === "LOW_SAMPLE" ? (
                              <Button
                                variant="outline"
                                className="h-10"
                                disabled={busy != null}
                                onClick={() =>
                                  void act(
                                    key,
                                    () => {
                                      const end = new Date();
                                      const start = new Date(end);
                                      start.setMonth(start.getMonth() - months);
                                      return refreshReliabilityKpiSnapshot({
                                        equipment_id: i.equipment_id,
                                        period_start: start.toISOString(),
                                        period_end: end.toISOString(),
                                        min_sample_n: null,
                                        repeat_lookback_days: null,
                                      });
                                    },
                                    t("rams.quality.refreshKpiDone", { code: i.asset_code }),
                                  )
                                }
                              >
                                {t("rams.quality.refreshKpi")}
                              </Button>
                            ) : null}
                            <Button
                              variant="ghost"
                              className="h-10"
                              disabled={busy != null}
                              title={t("rams.quality.dismissHint")}
                              onClick={() =>
                                setDismissTarget({
                                  equipment_id: i.equipment_id,
                                  issue_code: i.issue_code,
                                  asset_code: i.asset_code,
                                })
                              }
                            >
                              {t("rams.quality.dismiss")}
                            </Button>
                          </PermissionGate>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {reviews.toggle}
            </RamsCard>
          ) : null}
        </div>
      )}
      <Dialog open={hoursTarget != null} onOpenChange={(o) => !o && setHoursTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("rams.quality.hoursDialogTitle", { code: hoursTarget?.code ?? "" })}
            </DialogTitle>
            <DialogDescription>{t("rams.quality.hoursDialogHint")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-medium text-text-secondary">
              {t("rams.quality.hoursDate")}
              <DateField className="h-10" value={day} onChange={(v) => setDay(v)} />
            </label>
            <label className="grid gap-1 text-xs font-medium text-text-secondary">
              {t("rams.quality.hoursValue")}
              <Input
                inputMode="decimal"
                className="h-10"
                value={hours}
                onChange={(e) => setHours(e.target.value)}
              />
            </label>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="h-11" onClick={() => setHoursTarget(null)}>
              {t("rams.common.cancel")}
            </Button>
            <Button
              className="h-11"
              disabled={!day || !(Number.isFinite(hoursN) && hoursN > 0) || busy != null}
              onClick={() => {
                const target = hoursTarget;
                if (!target) return;
                void act(`hours:${target.id}`, () =>
                  upsertRuntimeExposureLog({
                    id: null,
                    expected_row_version: null,
                    equipment_id: target.id,
                    exposure_type: "hours",
                    value: hoursN,
                    // End of that day in local time, stored as an instant.
                    recorded_at: new Date(`${day}T23:59:59`).toISOString(),
                    source_type: "manual",
                  }),
                ).then((ok) => {
                  if (ok) setHoursTarget(null);
                });
              }}
            >
              {t("rams.quality.saveHours")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={dismissTarget != null}
        onOpenChange={(o) => !o && setDismissTarget(null)}
        title={t("rams.quality.dismissTitle")}
        description={t("rams.quality.dismissBody", {
          issue: dismissTarget ? t(`rams.quality.issue.${dismissTarget.issue_code}`) : "",
          asset: dismissTarget?.asset_code ?? "",
        })}
        confirmLabel={t("rams.quality.dismiss")}
        onConfirm={async () => {
          if (!dismissTarget) return;
          const { equipment_id, issue_code } = dismissTarget;
          const ok = await act(`${issue_code}:${equipment_id}`, () =>
            dismissRamDataQualityIssue({ equipment_id, issue_code }),
          );
          if (!ok) throw new Error("dismiss failed");
        }}
      />
    </ModulePageShell>
  );
}
