/**
 * Reliability module — data quality: what keeps failure records out of the analyses, each with
 * the record to open or the action that fixes it (replaces the former "foundation" screen).
 * Period, site and class come from the RAMS home page (same filters, same completeness figure).
 */
import type { ColumnDef } from "@tanstack/react-table";
import { ClipboardCheck, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { PermissionGate } from "@/components/PermissionGate";
import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { DataTable } from "@/components/data/DataTable";
import { EntityFormDialog, EntityFormFooter } from "@/components/entity-form";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { KpiTile } from "@/components/metrics/KpiTile";
import {
  RAMS_DEFAULT_MONTHS,
  RAMS_PERIOD_MONTHS,
  RamsCard,
  useShortList,
  dataQualityParams,
  dataQualitySearch,
  periodFromMonths,
} from "@/components/reliability/study/rams-ui";
import { FormField } from "@/components/ui/FormField";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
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
const noop = () => undefined;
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
  const siteOptions = (view?.org_nodes ?? []).map((n) => ({
    value: String(n.id),
    label: `${"\u00a0\u00a0".repeat(Math.max(0, n.depth))}${n.label}`,
  }));
  const classOptions = (view?.equipment_classes ?? []).map((c) => ({
    value: String(c.id),
    label: c.label,
  }));
  const gaps = useShortList(view?.coding_gaps ?? [], LIST_SHOWN);
  const noHours = useShortList(view?.no_operating_hours ?? [], LIST_SHOWN);
  const reviews = useShortList(view?.review_issues ?? [], LIST_SHOWN);
  const gapColumns: ColumnDef<DataQualityView["coding_gaps"][number]>[] = [
    {
      id: "source",
      header: t("rams.data.colSource"),
      cell: ({ row }) => (
        <LinkedEntityBadge
          entity="work_order"
          code={row.original.work_order_code}
          entityId={row.original.work_order_id}
        />
      ),
    },
    {
      id: "asset",
      header: t("rams.data.colAsset"),
      cell: ({ row }) => (
        <span className="font-mono text-xs">{row.original.asset_code ?? "—"}</span>
      ),
    },
    {
      id: "closedAt",
      header: t("rams.quality.closedAt"),
      cell: ({ row }) => (row.original.closed_at ? formatDate(row.original.closed_at) : "—"),
    },
    {
      id: "gap",
      header: t("rams.quality.gap"),
      cell: ({ row }) => (
        <StatusChip tone="warning" label={t(`rams.quality.gapKind.${row.original.gap}`)} />
      ),
    },
    {
      id: "action",
      header: () => <span className="sr-only">{t("rams.checks.openWo")}</span>,
      meta: { className: "text-end" },
      cell: ({ row }) => (
        <Button
          variant="outline"
          size="compact"
          onClick={() => navigate(`/work-orders?openWo=${row.original.work_order_id}`)}
        >
          {t("rams.checks.openWo")}
        </Button>
      ),
    },
  ];
  const hoursColumns: ColumnDef<DataQualityView["no_operating_hours"][number]>[] = [
    {
      id: "asset",
      header: t("rams.fleet.colAsset"),
      meta: { grow: true, growMinClass: "min-w-[12rem]" },
      cell: ({ row }) => (
        <span title={row.original.asset_name}>
          <span className="font-mono text-xs font-semibold">{row.original.asset_code}</span>{" "}
          {row.original.asset_name}
        </span>
      ),
    },
    {
      id: "failures",
      header: t("rams.fleet.colFailures"),
      meta: { className: "text-end font-mono tabular-nums" },
      cell: ({ row }) => formatNumber(row.original.failures),
    },
    {
      id: "action",
      header: () => <span className="sr-only">{t("rams.quality.addHours")}</span>,
      meta: { className: "text-end" },
      cell: ({ row }) => (
        <PermissionGate permission={P.RAM_MANAGE}>
          <Button
            variant="outline"
            size="compact"
            onClick={() => {
              // Today in the site's local calendar (not the UTC day).
              setDay(localDay(new Date()));
              setHours("");
              setHoursTarget({ id: row.original.equipment_id, code: row.original.asset_code });
            }}
          >
            {t("rams.quality.addHours")}
          </Button>
        </PermissionGate>
      ),
    },
  ];
  return (
    <ModulePageShell
      icon={ShieldCheck}
      title={t("rams.nav.dataQuality")}
      actions={<RefreshButton onRefresh={() => void load()} loading={loading} />}
      filterBar={
        <SmartFilterBar
          showSearch={false}
          searchPlaceholder=""
          searchValue=""
          onSearchChange={noop}
          filters={[
            {
              id: "period",
              kind: "select",
              label: t("rams.fleet.period"),
              hideAll: true,
              options: RAMS_PERIOD_MONTHS.map((m) => ({
                value: String(m),
                label: t("rams.fleet.periodMonths", { count: m }),
              })),
              value: String(months),
              onChange: (v) => setFilters({ months: Number(v ?? RAMS_DEFAULT_MONTHS) }),
            },
            {
              id: "site",
              kind: "select",
              label: t("rams.fleet.site"),
              allLabel: t("rams.fleet.allSites"),
              // Indented by depth with non-breaking spaces (plain spaces collapse).
              options: siteOptions,
              // Never a raw id: empty until the id is found in the loaded options.
              value:
                orgNodeId != null && siteOptions.some((o) => o.value === String(orgNodeId))
                  ? String(orgNodeId)
                  : null,
              onChange: (v) => setFilters({ orgNodeId: v ? Number(v) : null }),
            },
            {
              id: "class",
              kind: "select",
              label: t("rams.fleet.class"),
              allLabel: t("rams.fleet.allClasses"),
              options: classOptions,
              // Never a raw id: empty until the id is found in the loaded options.
              value:
                classId != null && classOptions.some((o) => o.value === String(classId))
                  ? String(classId)
                  : null,
              onChange: (v) => setFilters({ classId: v ? Number(v) : null }),
            },
          ]}
          onReset={() =>
            setFilters({ months: RAMS_DEFAULT_MONTHS, orgNodeId: null, classId: null })
          }
        />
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
              help={t("rams.quality.codingHint")}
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
                <DataTable
                  columns={gapColumns}
                  data={[...gaps.shown]}
                  density="compact"
                  paginated={false}
                  scrollLabel={t("rams.quality.codingTitle")}
                />
              )}
              {gaps.toggle}
            </RamsCard>
          ) : null}

          {section === "hours" ? (
            <RamsCard
              title={t("rams.quality.hoursTitle")}
              help={t("rams.quality.hoursHint")}
              headingId="dq-hours"
            >
              {view.no_operating_hours.length === 0 ? (
                <p className="text-sm text-text-muted">{t("rams.quality.noHoursGap")}</p>
              ) : (
                <DataTable
                  columns={hoursColumns}
                  data={[...noHours.shown]}
                  density="compact"
                  paginated={false}
                  scrollLabel={t("rams.quality.hoursTitle")}
                />
              )}
              {noHours.toggle}
            </RamsCard>
          ) : null}

          {section === "review" ? (
            <RamsCard
              title={t("rams.quality.reviewTitle")}
              help={t("rams.quality.reviewHint")}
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
                        className="flex flex-wrap items-center justify-between gap-2 rounded-tile border border-surface-border px-3 py-2"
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
                            <Button variant="outline" onClick={() => navigate("/inspections")}>
                              <ClipboardCheck aria-hidden />
                              {t("rams.quality.openInspections")}
                            </Button>
                          ) : null}
                          <PermissionGate permission={P.RAM_MANAGE}>
                            {i.issue_code === "LOW_SAMPLE" ? (
                              <Button
                                variant="outline"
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
      <EntityFormDialog
        open={hoursTarget != null}
        onOpenChange={(o) => !o && setHoursTarget(null)}
        title={t("rams.quality.hoursDialogTitle", { code: hoursTarget?.code ?? "" })}
        description={t("rams.quality.hoursDialogHint")}
        contentClassName="max-w-md"
        footer={
          <EntityFormFooter
            cancelLabel={t("rams.common.cancel")}
            primaryLabel={t("rams.quality.saveHours")}
            onCancel={() => setHoursTarget(null)}
            primaryType="button"
            primaryDisabled={!day || !(Number.isFinite(hoursN) && hoursN > 0) || busy != null}
            onPrimary={() => {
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
          />
        }
      >
        <div className="field-row grid items-start gap-f13 sm:grid-cols-2">
          <FormField name="dq-hours-date" label={t("rams.quality.hoursDate")}>
            <DateField id="dq-hours-date" value={day} onChange={(v) => setDay(v)} />
          </FormField>
          <FormField name="dq-hours-value" label={t("rams.quality.hoursValue")}>
            <Input
              id="dq-hours-value"
              inputMode="decimal"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
            />
          </FormField>
        </div>
      </EntityFormDialog>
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
