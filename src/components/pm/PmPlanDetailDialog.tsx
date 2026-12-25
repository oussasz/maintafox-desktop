import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { DataTable } from "@/components/data/DataTable";
import { KpiTile } from "@/components/metrics/KpiTile";
import { WorkingRulesLink } from "@/components/settings/WorkingRulesLink";
import { BackToOriginButton } from "@/components/ui/back-to-origin-button";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StatusChip } from "@/components/ui/status-chip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  PM_EXECUTION_RESULT_TONE,
  PM_FINDING_SEVERITY_LEVEL,
  PM_FINDING_SEVERITY_TONE,
  PM_PLAN_LIFECYCLE_TONE,
  PM_VERSION_STATUS_TONE,
  levelOf,
  toneOf,
} from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { type RefusalReason, appErrorReason, appErrorReasons } from "@/lib/app-error";
import { checkPmPlanApproval, checkPmVersionPublish } from "@/services/pm-service";
import type { PmExecutionRow, PmOccurrenceRow, PmPlanRow } from "@/services/pm-service";
import { PM_RECURRING_FINDINGS_WINDOW_DAYS } from "@/stores/pm-store";
import type {
  PmFinding,
  PmGovernanceKpiReport,
  PmPlanVersion,
  PmPlanningReadinessProjection,
  PmRateKpi,
  PmRecurringFinding,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { PmPlanCoveragePanel } from "./PmPlanCoveragePanel";
import { PmWorkOrderCell } from "./PmWorkOrderCell";
import {
  PmAssetCell,
  PmDueLabel,
  PmOccurrenceStatus,
  PmTimingChip,
  formatPmAsset,
} from "./pm-cells";
import { pmTriggerWords } from "./pm-interval-words";
import {
  PM_READINESS_BLOCKERS,
  PUBLISHABLE_PLAN_LIFECYCLES,
  allowedOccurrenceTargets,
  allowedPlanLifecycleTargets,
} from "./pm-labels";
import { canLogExecution } from "./pm-model";
import { pmRemainingSteps } from "./pm-remaining-steps";
import { usePmPlanActions } from "./pm-site-scope";
import { usePmFindingTypeLabel } from "./use-pm-finding-type-label";

/** The server's reason of a refused approval or publish, with its code. */
const refusalOf = (e: unknown): RefusalReason => ({
  code: appErrorReasons(e)[0]?.code ?? null,
  text: appErrorReason(e),
});

/** Refused only because the signed-in user wrote it: a rule of Settings › Working rules lifts it. */
const liftedByARule = (refusal: RefusalReason) =>
  refusal.code === "PM_APPROVER_IS_AUTHOR" || refusal.code === "PM_PUBLISHER_IS_AUTHOR";

interface PmPlanDetailDialogProps {
  open: boolean;
  plan: PmPlanRow | null;
  versions: PmPlanVersion[];
  occurrences: PmOccurrenceRow[];
  executions: PmExecutionRow[];
  findingsByExecutionId: Record<number, PmFinding[]>;
  recurringFindings: PmRecurringFinding[];
  planningReadiness: PmPlanningReadinessProjection | null;
  governanceKpis: PmGovernanceKpiReport | null;
  saving?: boolean;
  detailLoading?: boolean;
  detailError?: unknown;
  onRetryDetail: () => void;
  onClose: () => void;
  /** Set when the plan was opened by a link from another screen: shows "← Retour". */
  onBackToOrigin?: () => void;
  onEditPlan: () => void;
  /** "Dupliquer ce plan": opens the copy dialog. */
  onDuplicatePlan: () => void;
  onDeletePlan: () => void;
  onLifecycle: (next: string) => void;
  onNewVersion: () => void;
  onEditVersion: (version: PmPlanVersion) => void;
  onPublishVersion: (version: PmPlanVersion) => void;
  onDeleteVersion: (version: PmPlanVersion) => void;
  onTransitionOccurrence: (occurrence: PmOccurrenceRow) => void;
  onExecuteOccurrence: (occurrence: PmOccurrenceRow) => void;
  /** "Rafraîchir la prévision", offered where a published plan has no due date yet. */
  onRefreshForecast: () => void;
  /** "Créer l'ordre de travail" of a due date: creates it and opens it. */
  onCreateWorkOrder: (occurrence: PmOccurrenceRow) => void;
  onLoadFindings: (executionId: number) => void;
  /** "Revise the plan" from a finding (draft version); resolves when created. */
  onReviseFromFinding: (finding: PmFinding) => Promise<void>;
  /** Occurrence to show first (deep link `/pm?occurrence=<id>`). */
  focusOccurrenceId?: number | null;
}

const KNOWN_BLOCKERS = new Set<string>(PM_READINESS_BLOCKERS);

export function PmPlanDetailDialog({
  open,
  plan,
  versions,
  occurrences,
  executions,
  findingsByExecutionId,
  recurringFindings,
  planningReadiness,
  governanceKpis,
  saving,
  detailLoading,
  detailError,
  onRetryDetail,
  onClose,
  onBackToOrigin,
  onEditPlan,
  onDuplicatePlan,
  onDeletePlan,
  onLifecycle,
  onNewVersion,
  onEditVersion,
  onPublishVersion,
  onDeleteVersion,
  onTransitionOccurrence,
  onExecuteOccurrence,
  onRefreshForecast,
  onCreateWorkOrder,
  onLoadFindings,
  onReviseFromFinding,
  focusOccurrenceId,
}: PmPlanDetailDialogProps) {
  const { t } = useTranslation("pm");
  const { formatDate, formatDateTime, formatNumber, formatPercent } = useFormatters();
  const findingTypeLabel = usePmFindingTypeLabel();
  const [tab, setTab] = useState("overview");
  const [findingsFor, setFindingsFor] = useState<number | null>(null);
  const [revising, setRevising] = useState<number | null>(null);
  // The plan's rights at its site (plant-wide only for a family / criticality-group plan): hidden
  // when held nowhere, disabled with the reason when held only elsewhere (L6-08).
  const planAction = usePmPlanActions(plan);
  const editAction = planAction(P.PM_EDIT);
  const approveAction = planAction(P.PM_APPROVE);
  const deleteAction = planAction(P.PM_DELETE);
  const createAction = planAction(P.PM_CREATE);
  const siteReason =
    editAction.reason ?? approveAction.reason ?? deleteAction.reason ?? createAction.reason;

  useEffect(() => {
    if (focusOccurrenceId != null) setTab("occurrences");
  }, [focusOccurrenceId]);
  const focused =
    focusOccurrenceId != null
      ? (occurrences.find((o) => o.id === focusOccurrenceId) ?? null)
      : null;

  const lifecycleTargets = plan ? allowedPlanLifecycleTargets(plan.lifecycle_status) : [];

  /**
   * Four-eyes for the session user, asked of the server without approving: the approve step is
   * greyed with the server's own reason instead of failing after the click. `undefined` while it
   * is asked; the approval itself is checked again when made.
   */
  const [approvalRefusal, setApprovalRefusal] = useState<RefusalReason | null | undefined>(null);
  const mayApprove =
    plan != null &&
    lifecycleTargets.includes("approved") &&
    approveAction.show &&
    !approveAction.disabled;
  const planId = plan?.id;
  const planRowVersion = plan?.row_version;
  useEffect(() => {
    if (planId == null || !mayApprove) {
      setApprovalRefusal(null);
      return;
    }
    let cancelled = false;
    setApprovalRefusal(undefined);
    checkPmPlanApproval(planId)
      .then(() => {
        if (!cancelled) setApprovalRefusal(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setApprovalRefusal(refusalOf(e));
      });
    return () => {
      cancelled = true;
    };
  }, [planId, planRowVersion, mayApprove]);

  /** The same for each draft version's publish (version id → reason; absent while asked). */
  const [publishRefusals, setPublishRefusals] = useState<Record<number, RefusalReason | null>>({});
  const mayPublish = editAction.show && !editAction.disabled;
  const draftKey = versions
    .filter((v) => v.status === "draft")
    .map((v) => `${v.id}:${v.row_version}`)
    .join(",");
  useEffect(() => {
    const drafts = versions.filter((v) => v.status === "draft");
    if (!mayPublish || drafts.length === 0) {
      setPublishRefusals({});
      return;
    }
    let cancelled = false;
    setPublishRefusals({});
    for (const v of drafts) {
      checkPmVersionPublish(v.id)
        .then(() => {
          if (!cancelled) setPublishRefusals((r) => ({ ...r, [v.id]: null }));
        })
        .catch((e: unknown) => {
          if (!cancelled) setPublishRefusals((r) => ({ ...r, [v.id]: refusalOf(e) }));
        });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `draftKey` stands for the drafts.
  }, [draftKey, mayPublish]);

  /** Why each draft version cannot be published (one line alone when the plan's state stops them all). */
  const publishReasons = useMemo(() => {
    const drafts = versions.filter((v) => v.status === "draft");
    if (!mayPublish || !plan || drafts.length === 0) return [];
    if (!PUBLISHABLE_PLAN_LIFECYCLES.has(plan.lifecycle_status)) {
      return [{ id: 0, text: t("hints.publishBlockedByLifecycle"), lifted: false }];
    }
    return drafts.flatMap((v) => {
      const refusal = publishRefusals[v.id];
      return refusal ? [{ id: v.id, text: refusal.text, lifted: liftedByARule(refusal) }] : [];
    });
  }, [versions, mayPublish, plan, publishRefusals, t]);

  /** "Name, date" of a recorded step; the date alone when the name is not recorded. */
  const byOn = useCallback(
    (name: string | null | undefined, at: string | null | undefined) =>
      name ? (at ? t("labels.byOn", { name, date: formatDateTime(at) }) : name) : null,
    [t, formatDateTime],
  );

  const versionColumns: ColumnDef<PmPlanVersion>[] = useMemo(
    () => [
      {
        accessorKey: "version_no",
        header: t("table.version"),
        cell: ({ row }) => `v${row.original.version_no}`,
      },
      {
        accessorKey: "status",
        header: t("table.status"),
        cell: ({ row }) => (
          <StatusChip
            label={t(`versionStatus.${row.original.status}`, {
              defaultValue: row.original.status,
            })}
            tone={toneOf(PM_VERSION_STATUS_TONE, row.original.status)}
            flow="pmVersion"
            code={row.original.status}
          />
        ),
      },
      {
        id: "frequency",
        header: t("table.frequency"),
        cell: ({ row }) =>
          (plan
            ? pmTriggerWords(
                t,
                formatNumber,
                plan.strategy_type,
                row.original.trigger_definition_json,
              )
            : null) ?? "—",
      },
      {
        id: "window",
        header: t("table.window"),
        cell: ({ row }) =>
          `${formatDate(row.original.effective_from)}${
            row.original.effective_to ? ` → ${formatDate(row.original.effective_to)}` : ""
          }`,
      },
      {
        id: "publishedBy",
        header: t("table.publishedBy"),
        cell: ({ row }) => {
          const v = row.original;
          const by = byOn(v.published_by_name, v.published_at);
          if (!by) return "—";
          return v.self_published === 1 ? (
            <span>
              {by}
              <span className="block text-xs text-text-muted">{t("labels.selfApproved")}</span>
            </span>
          ) : (
            by
          );
        },
      },
      {
        id: "actions",
        header: t("table.actions"),
        cell: ({ row }) => {
          const v = row.original;
          const isDraft = v.status === "draft";
          const publishBlocked = !plan || !PUBLISHABLE_PLAN_LIFECYCLES.has(plan.lifecycle_status);
          // Four-eyes asked of the server (undefined: still asked).
          const publishRefusal = isDraft && mayPublish ? publishRefusals[v.id] : null;
          return (
            <div className="flex flex-wrap gap-1">
              {editAction.show ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!isDraft || saving || editAction.disabled}
                  title={
                    editAction.reason ?? (!isDraft ? t("hints.editVersionDraftOnly") : undefined)
                  }
                  onClick={() => onEditVersion(v)}
                >
                  {t("actions.editVersion")}
                </Button>
              ) : null}
              {editAction.show ? (
                <Button
                  size="sm"
                  disabled={
                    !isDraft ||
                    saving ||
                    publishBlocked ||
                    editAction.disabled ||
                    publishRefusal !== null
                  }
                  title={
                    editAction.reason ??
                    (!isDraft
                      ? t("hints.publishDraftOnly")
                      : publishBlocked
                        ? t("hints.publishBlockedByLifecycle")
                        : publishRefusal?.text)
                  }
                  onClick={() => onPublishVersion(v)}
                >
                  {t("actions.publish")}
                </Button>
              ) : null}
              {deleteAction.show ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={!isDraft || saving || deleteAction.disabled}
                  title={
                    deleteAction.reason ??
                    (!isDraft ? t("hints.deleteVersionDraftOnly") : undefined)
                  }
                  onClick={() => onDeleteVersion(v)}
                >
                  {t("actions.deleteVersion")}
                </Button>
              ) : null}
            </div>
          );
        },
      },
    ],
    [
      t,
      formatDate,
      formatNumber,
      saving,
      plan,
      editAction,
      deleteAction,
      onEditVersion,
      onPublishVersion,
      onDeleteVersion,
      mayPublish,
      publishRefusals,
      byOn,
    ],
  );

  const occurrenceColumns: ColumnDef<PmOccurrenceRow>[] = useMemo(
    () => [
      {
        id: "due",
        header: t("table.due"),
        cell: ({ row }) => <PmDueLabel occurrence={row.original} />,
      },
      {
        id: "asset",
        header: t("table.asset"),
        cell: ({ row }) => (
          <PmAssetCell code={row.original.asset_code} name={row.original.asset_name} />
        ),
      },
      {
        accessorKey: "status",
        header: t("table.status"),
        cell: ({ row }) => <PmOccurrenceStatus occurrence={row.original} />,
      },
      {
        id: "wo",
        header: t("table.workOrder"),
        cell: ({ row }) => (
          <PmWorkOrderCell occurrence={row.original} saving={saving} onCreate={onCreateWorkOrder} />
        ),
      },
      {
        id: "actions",
        header: t("table.actions"),
        cell: ({ row }) => {
          const occ = row.original;
          return (
            <PermissionGate permission={P.PM_EDIT}>
              <div className="flex flex-wrap gap-1">
                {allowedOccurrenceTargets(occ.status).length > 0 ? (
                  <Button size="sm" variant="outline" onClick={() => onTransitionOccurrence(occ)}>
                    {t("actions.transitionOccurrence")}
                  </Button>
                ) : null}
                {canLogExecution(occ) ? (
                  <Button size="sm" variant="secondary" onClick={() => onExecuteOccurrence(occ)}>
                    {t("actions.logExecution")}
                  </Button>
                ) : null}
              </div>
            </PermissionGate>
          );
        },
      },
    ],
    [t, onTransitionOccurrence, onExecuteOccurrence, onCreateWorkOrder, saving],
  );

  const executionColumns: ColumnDef<PmExecutionRow>[] = useMemo(
    () => [
      {
        accessorKey: "executed_at",
        header: t("table.executedAt"),
        cell: ({ row }) => formatDateTime(row.original.work_ended_at ?? row.original.executed_at),
      },
      {
        accessorKey: "execution_result",
        header: t("table.result"),
        cell: ({ row }) => (
          <StatusChip
            label={t(`executionResult.${row.original.execution_result}`, {
              defaultValue: row.original.execution_result,
            })}
            tone={toneOf(PM_EXECUTION_RESULT_TONE, row.original.execution_result)}
          />
        ),
      },
      {
        id: "timing",
        header: t("table.timing"),
        cell: ({ row }) =>
          row.original.timing_status ? (
            <PmTimingChip timing={row.original.timing_status} />
          ) : (
            <span className="text-xs text-text-muted">{t("labels.none")}</span>
          ),
      },
      {
        id: "wo",
        header: t("table.workOrder"),
        cell: ({ row }) =>
          row.original.work_order_code ? (
            <LinkedEntityBadge
              entity="work_order"
              code={row.original.work_order_code}
              entityId={row.original.work_order_id}
            />
          ) : (
            <span className="text-xs text-text-muted">{t("labels.none")}</span>
          ),
      },
      {
        id: "notes",
        header: t("table.notes"),
        cell: ({ row }) => (
          <span className="block max-w-[260px] whitespace-pre-line text-xs">
            {row.original.notes || t("labels.none")}
          </span>
        ),
      },
      {
        id: "duration",
        header: t("table.actualDuration"),
        cell: ({ row }) =>
          row.original.actual_duration_hours != null
            ? formatNumber(row.original.actual_duration_hours)
            : t("labels.none"),
      },
      {
        id: "actions",
        header: t("table.actions"),
        cell: ({ row }) => (
          <Button
            size="sm"
            variant="outline"
            aria-pressed={findingsFor === row.original.id}
            onClick={() => {
              setFindingsFor(row.original.id);
              onLoadFindings(row.original.id);
            }}
          >
            {t("actions.viewFindings")}
          </Button>
        ),
      },
    ],
    [t, formatDateTime, formatNumber, onLoadFindings, findingsFor],
  );

  if (!plan) return null;

  // While the versions load nobody can say whether one is published: nothing is told.
  const remainingSteps =
    detailLoading || detailError ? [] : pmRemainingSteps(plan.lifecycle_status, versions);

  // A published, running plan without a due date: the dates come from the forecast, said and
  // offered here (walk A7), only when the forecast can work for this plan.
  const forecastable =
    (plan.lifecycle_status === "active" || plan.lifecycle_status === "suspended") &&
    plan.is_active === 1 &&
    plan.current_version_id != null;
  const awaitingForecast =
    forecastable && !detailLoading && detailError == null && occurrences.length === 0;

  // The version whose frequency the overview says: the one in force, else the newest one written.
  const describedVersion =
    versions.find((v) => v.id === plan.current_version_id) ??
    [...versions].sort((x, y) => y.version_no - x.version_no)[0];

  const findings = findingsFor != null ? (findingsByExecutionId[findingsFor] ?? []) : [];
  const asset = formatPmAsset(plan.asset_code, plan.asset_name);
  const pct = (kpi: PmRateKpi) => (kpi.value_pct != null ? formatPercent(kpi.value_pct) : "—");
  const ratio = (kpi: PmRateKpi) =>
    t("kpi.sample", {
      numerator: formatNumber(kpi.numerator),
      denominator: formatNumber(kpi.denominator),
    });

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className="flex max-h-[90vh] max-w-5xl flex-col gap-0 p-0"
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="border-b px-6 py-4">
          {onBackToOrigin ? <BackToOriginButton onClick={onBackToOrigin} /> : null}
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-base">{plan.code}</span>
            <span className="font-normal">{plan.title}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">{t("sections.overview")}</DialogDescription>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StatusChip
              label={t(`lifecycle.${plan.lifecycle_status}`, {
                defaultValue: plan.lifecycle_status,
              })}
              tone={toneOf(PM_PLAN_LIFECYCLE_TONE, plan.lifecycle_status)}
              flow="pmPlan"
              code={plan.lifecycle_status}
              size="md"
            />
            <StatusChip
              label={t(`strategy.${plan.strategy_type}`, { defaultValue: plan.strategy_type })}
              tone="neutral"
              size="md"
            />
            {asset ? <StatusChip label={asset} tone="info" size="md" /> : null}
            {plan.source_decision_to_review ? (
              <StatusChip
                label={t("sourceDecision.toReview")}
                title={t("sourceDecision.toReviewHint")}
                tone="warning"
                size="md"
              />
            ) : null}
            {plan.assigned_team_label || plan.assigned_team_name ? (
              <StatusChip
                label={plan.assigned_team_label || plan.assigned_team_name || ""}
                tone="neutral"
                size="md"
              />
            ) : null}
            <PermissionGate permission={P.PM_CREATE}>
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                disabled={saving}
                onClick={onDuplicatePlan}
              >
                {t("actions.duplicatePlan")}
              </Button>
            </PermissionGate>
          </div>
          {remainingSteps.length > 0 ? (
            <p className="mt-2 text-sm text-tone-warning-fg" data-testid="pm-remaining-steps">
              {t("remaining.line", {
                steps: remainingSteps.map((step) => t(`remaining.${step}`)).join(", "),
              })}
            </p>
          ) : null}
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {detailError != null ? (
            <ErrorState
              error={detailError}
              title={t("page.detailLoadFailed")}
              onRetry={onRetryDetail}
              retrying={detailLoading ?? false}
              className="mb-4"
            />
          ) : null}
          {detailLoading ? <LoadingState /> : null}
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="mb-4 flex h-auto flex-wrap">
              <TabsTrigger value="overview">{t("sections.overview")}</TabsTrigger>
              <TabsTrigger value="versions">{t("sections.versions")}</TabsTrigger>
              <TabsTrigger value="occurrences">{t("sections.occurrences")}</TabsTrigger>
              <TabsTrigger value="executions">{t("sections.executions")}</TabsTrigger>
              <TabsTrigger value="governance">{t("sections.governance")}</TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="space-y-4">
              <dl className="grid gap-x-6 gap-y-2 rounded-tile border p-4 text-sm sm:grid-cols-[max-content_1fr]">
                <dt className="text-text-muted">{t("fields.scopeType")}</dt>
                <dd>
                  {t(`scope.${plan.asset_scope_type}`, { defaultValue: plan.asset_scope_type })}
                </dd>
                <dt className="text-text-muted">{t("fields.asset")}</dt>
                <dd>
                  {plan.asset_scope_type === "equipment" ? (
                    <PmAssetCell code={plan.asset_code} name={plan.asset_name} />
                  ) : (
                    <span>
                      {t("labels.scopeOf", {
                        scope: t(`scope.${plan.asset_scope_type}`, {
                          defaultValue: plan.asset_scope_type,
                        }),
                        value: plan.asset_scope_label ?? t("labels.none"),
                      })}
                      <span className="block text-xs text-text-muted">{t("hints.fanOut")}</span>
                    </span>
                  )}
                </dd>
                <dt className="text-text-muted">{t("table.frequency")}</dt>
                <dd data-testid="pm-plan-frequency">
                  {detailLoading || detailError != null ? (
                    t("labels.none")
                  ) : describedVersion ? (
                    <>
                      {pmTriggerWords(
                        t,
                        formatNumber,
                        plan.strategy_type,
                        describedVersion.trigger_definition_json,
                      ) ?? t("labels.none")}
                      {describedVersion.id !== plan.current_version_id ? (
                        <span className="ms-f8 text-xs text-text-muted">
                          {t("labels.draftVersion", { number: describedVersion.version_no })}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="flex flex-wrap items-center gap-x-f13">
                      {t("labels.noFrequency")}
                      {createAction.show ? (
                        <Button
                          variant="link"
                          className="h-auto p-0"
                          disabled={createAction.disabled}
                          title={createAction.reason ?? undefined}
                          onClick={onNewVersion}
                        >
                          {t("actions.setFrequency")}
                        </Button>
                      ) : null}
                    </span>
                  )}
                </dd>
                <dt className="text-text-muted">{t("fields.criticality")}</dt>
                <dd>{plan.criticality_label || t("labels.none")}</dd>
                <dt className="text-text-muted">{t("fields.requiresShutdown")}</dt>
                <dd>{plan.requires_shutdown === 1 ? t("labels.yes") : t("labels.no")}</dd>
                <dt className="text-text-muted">{t("fields.requiresPermit")}</dt>
                <dd>{plan.requires_permit === 1 ? t("labels.yes") : t("labels.no")}</dd>
                <dt className="text-text-muted">{t("fields.description")}</dt>
                <dd className="whitespace-pre-line">{plan.description || t("labels.none")}</dd>
                <dt className="text-text-muted">{t("fields.isActive")}</dt>
                {/* Active means running: a plan still to be approved or put in service is not. */}
                <dd>
                  {plan.is_active === 1 && plan.lifecycle_status === "active"
                    ? t("labels.yes")
                    : t("labels.no")}
                </dd>
                <dt className="text-text-muted">{t("table.updated")}</dt>
                <dd>{formatDate(plan.updated_at)}</dd>
                {/* Who wrote, proposed and approved the plan (four-eyes record); not recorded on a
                    plan written before that was kept: the line is left out. */}
                {plan.created_by_name ? (
                  <>
                    <dt className="text-text-muted">{t("fields.createdBy")}</dt>
                    <dd>{byOn(plan.created_by_name, plan.created_at)}</dd>
                  </>
                ) : null}
                {plan.proposed_by_name ? (
                  <>
                    <dt className="text-text-muted">{t("fields.proposedBy")}</dt>
                    <dd>{byOn(plan.proposed_by_name, plan.proposed_at)}</dd>
                  </>
                ) : null}
                {plan.approved_by_name ? (
                  <>
                    <dt className="text-text-muted">{t("fields.approvedBy")}</dt>
                    <dd>
                      {byOn(plan.approved_by_name, plan.approved_at)}
                      {plan.self_approved === 1 ? (
                        <span className="block text-xs text-text-muted">
                          {t("labels.selfApproved")}
                        </span>
                      ) : null}
                    </dd>
                  </>
                ) : null}
              </dl>
              <PmPlanCoveragePanel plan={plan} canEdit={!editAction.disabled && editAction.show} />
              {/* L1-27: the activation path only while the plan is not yet active. */}
              {["draft", "proposed", "approved"].includes(plan.lifecycle_status) ? (
                <div className="space-y-2 rounded-tile border border-dashed p-4">
                  <h3 className="font-medium">{t("guidance.activationTitle")}</h3>
                  <p className="text-sm text-text-muted">{t("guidance.activationPath")}</p>
                  <p className="text-sm text-text-muted">{t("guidance.woCloseOutcome")}</p>
                  <p className="text-sm">
                    {t("guidance.currentStatus", {
                      status: t(`lifecycle.${plan.lifecycle_status}`, {
                        defaultValue: plan.lifecycle_status,
                      }),
                    })}
                  </p>
                </div>
              ) : null}
            </TabsContent>

            <TabsContent value="versions" className="space-y-3">
              {createAction.show ? (
                <Button
                  size="sm"
                  disabled={createAction.disabled}
                  title={createAction.reason ?? undefined}
                  onClick={onNewVersion}
                >
                  {t("actions.newVersion")}
                </Button>
              ) : null}
              {/* L1-27: what a new version does to the work orders already generated. */}
              <p className="text-xs text-text-muted" data-testid="pm-version-effect">
                {t("guidance.versionEffect")}
              </p>
              <DataTable
                columns={versionColumns}
                data={versions}
                isLoading={detailLoading === true && versions.length === 0}
                emptyMessage={t("empty.noVersions")}
              />
              {/* Why "Publier" is greyed, said in the window, not only in a tooltip. */}
              {publishReasons.map((r) => (
                <p
                  key={r.id}
                  className="text-xs text-text-muted"
                  data-testid="pm-version-publish-refusal"
                >
                  {r.text}
                </p>
              ))}
              {publishReasons.some((r) => r.lifted) ? <WorkingRulesLink /> : null}
            </TabsContent>

            <TabsContent value="occurrences" className="space-y-3">
              {focused ? (
                <section
                  className="space-y-2 rounded-tile border border-tone-info-border bg-tone-info-bg p-3"
                  aria-label={t("sections.focusedOccurrence")}
                >
                  <h4 className="text-sm font-medium">{t("sections.focusedOccurrence")}</h4>
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <PmDueLabel occurrence={focused} />
                    <PmAssetCell code={focused.asset_code} name={focused.asset_name} />
                    <PmOccurrenceStatus occurrence={focused} />
                    <PmWorkOrderCell
                      occurrence={focused}
                      saving={saving}
                      onCreate={onCreateWorkOrder}
                    />
                    <PermissionGate permission={P.PM_EDIT}>
                      {allowedOccurrenceTargets(focused.status).length > 0 ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onTransitionOccurrence(focused)}
                        >
                          {t("actions.transitionOccurrence")}
                        </Button>
                      ) : null}
                      {canLogExecution(focused) ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onExecuteOccurrence(focused)}
                        >
                          {t("actions.logExecution")}
                        </Button>
                      ) : null}
                    </PermissionGate>
                  </div>
                </section>
              ) : null}
              <DataTable
                columns={occurrenceColumns}
                data={occurrences}
                isLoading={detailLoading === true && occurrences.length === 0}
                emptyMessage={t(
                  awaitingForecast && createAction.show
                    ? "empty.noOccurrencesYet"
                    : "empty.noOccurrences",
                )}
              />
              {awaitingForecast && createAction.show ? (
                <div className="flex justify-center">
                  <Button
                    size="sm"
                    disabled={saving || createAction.disabled}
                    title={createAction.reason ?? undefined}
                    onClick={onRefreshForecast}
                  >
                    {t("actions.refreshForecast")}
                  </Button>
                </div>
              ) : null}
            </TabsContent>

            <TabsContent value="executions" className="space-y-3">
              <DataTable
                columns={executionColumns}
                data={executions}
                isLoading={detailLoading === true && executions.length === 0}
                emptyMessage={t("empty.noExecutions")}
              />
              {findingsFor != null ? (
                <section className="space-y-2 rounded-tile border p-3" aria-live="polite">
                  <h4 className="text-sm font-medium">{t("sections.findings")}</h4>
                  {findings.length === 0 ? (
                    <p className="text-sm text-text-muted">{t("empty.noFindings")}</p>
                  ) : (
                    <ul className="divide-y">
                      {findings.map((f) => (
                        <li key={f.id} className="space-y-1 py-2 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{findingTypeLabel(f.finding_type)}</span>
                            {f.severity ? (
                              <StatusChip
                                label={t(`severity.${f.severity}`, { defaultValue: f.severity })}
                                tone={toneOf(PM_FINDING_SEVERITY_TONE, f.severity)}
                                level={levelOf(PM_FINDING_SEVERITY_LEVEL, f.severity)}
                              />
                            ) : null}
                          </div>
                          <p className="whitespace-pre-line text-text-muted">{f.description}</p>
                          {createAction.show ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                saving ||
                                revising === f.id ||
                                plan.lifecycle_status === "retired" ||
                                createAction.disabled
                              }
                              title={
                                createAction.reason ??
                                (plan.lifecycle_status === "retired"
                                  ? t("hints.reviseRetired")
                                  : t("hints.reviseFromFinding"))
                              }
                              onClick={() => {
                                setRevising(f.id);
                                onReviseFromFinding(f)
                                  .then(() => setTab("versions"))
                                  .catch(() => {
                                    // Reported by the global IPC toast.
                                  })
                                  .finally(() => setRevising(null));
                              }}
                            >
                              {t("actions.revisePlan")}
                            </Button>
                          ) : null}
                          {f.follow_up_di_code || f.follow_up_work_order_code ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs text-text-muted">
                                {t("labels.followUps")}
                              </span>
                              <LinkedEntityBadge
                                entity="di"
                                code={f.follow_up_di_code}
                                entityId={f.follow_up_di_id}
                              />
                              <LinkedEntityBadge
                                entity="work_order"
                                code={f.follow_up_work_order_code}
                                entityId={f.follow_up_work_order_id}
                              />
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ) : null}
              {recurringFindings.length > 0 ? (
                <section className="space-y-2 rounded-tile border p-3">
                  <h4 className="text-sm font-medium">
                    {t("sections.recurringFindings", { days: PM_RECURRING_FINDINGS_WINDOW_DAYS })}
                  </h4>
                  <ul className="space-y-1">
                    {recurringFindings.map((r) => (
                      <li
                        key={`${r.pm_plan_id}-${r.finding_type}`}
                        className="flex items-center justify-between gap-2 text-sm"
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          {findingTypeLabel(r.finding_type)}
                          {r.latest_severity ? (
                            <StatusChip
                              label={t(`severity.${r.latest_severity}`, {
                                defaultValue: r.latest_severity,
                              })}
                              tone={toneOf(PM_FINDING_SEVERITY_TONE, r.latest_severity)}
                              level={levelOf(PM_FINDING_SEVERITY_LEVEL, r.latest_severity)}
                            />
                          ) : null}
                          <span className="text-xs text-text-muted">
                            {t("labels.lastSeenOn", { date: formatDate(r.last_seen_at) })}
                          </span>
                        </span>
                        <span className="tabular-nums text-text-muted">
                          {formatNumber(r.occurrence_count)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </TabsContent>

            <TabsContent value="governance" className="space-y-4">
              <section className="space-y-2 rounded-tile border p-4">
                <h4 className="font-medium">{t("sections.readiness")}</h4>
                {!planningReadiness || planningReadiness.candidates.length === 0 ? (
                  <p className="text-sm text-text-muted">{t("empty.noReadiness")}</p>
                ) : (
                  <ul className="divide-y">
                    {planningReadiness.candidates.map((c) => (
                      <li
                        key={c.occurrence.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                      >
                        <span className="flex items-center gap-2">
                          <PmDueLabel occurrence={c.occurrence} />
                        </span>
                        <span className="flex flex-wrap gap-1">
                          {c.ready_for_scheduling ? (
                            <StatusChip label={t("labels.ready")} tone="success" />
                          ) : (
                            Array.from(new Set(c.blockers.map((b) => b.code))).map((code) => (
                              <StatusChip
                                key={code}
                                label={
                                  KNOWN_BLOCKERS.has(code)
                                    ? t(`blocker.${code}`)
                                    : t("labels.blockers", { count: 1 })
                                }
                                tone="warning"
                              />
                            ))
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="space-y-2 rounded-tile border p-4">
                <h4 className="font-medium">{t("sections.kpis")}</h4>
                {!governanceKpis ? (
                  <p className="text-sm text-text-muted">{t("empty.noKpis")}</p>
                ) : (
                  <>
                    <p className="text-xs text-text-muted">
                      {t("kpi.period", {
                        from: formatDate(governanceKpis.from),
                        to: formatDate(governanceKpis.to),
                      })}
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <KpiTile
                        label={t("kpi.compliance")}
                        value={pct(governanceKpis.compliance)}
                        hint={ratio(governanceKpis.compliance)}
                      />
                      <KpiTile
                        label={t("kpi.overdueRisk")}
                        value={pct(governanceKpis.overdue_risk)}
                        hint={ratio(governanceKpis.overdue_risk)}
                      />
                      <KpiTile
                        label={t("kpi.firstPass")}
                        value={pct(governanceKpis.first_pass_completion)}
                        hint={ratio(governanceKpis.first_pass_completion)}
                      />
                      <KpiTile
                        label={t("kpi.followUpRatio")}
                        value={pct(governanceKpis.follow_up_ratio)}
                        hint={ratio(governanceKpis.follow_up_ratio)}
                      />
                      <KpiTile
                        label={t("kpi.failuresFoundByPm")}
                        value={formatNumber(governanceKpis.failures_found_by_pm)}
                        hint={t("kpi.failuresFoundByPmHint")}
                      />
                      <KpiTile
                        label={t("kpi.effortVariance")}
                        value={
                          governanceKpis.effort_variance.variance_pct != null
                            ? t("kpi.effortVarianceValue", {
                                hours: formatNumber(governanceKpis.effort_variance.variance_hours),
                                pct: formatPercent(governanceKpis.effort_variance.variance_pct),
                              })
                            : t("kpi.effortVarianceHours", {
                                hours: formatNumber(governanceKpis.effort_variance.variance_hours),
                              })
                        }
                        hint={t("kpi.sampleSize", {
                          count: governanceKpis.effort_variance.sample_size,
                        })}
                      />
                    </div>
                  </>
                )}
              </section>
            </TabsContent>
          </Tabs>
        </div>

        {/* The next step and the other actions of the plan, in view on every tab (walk A8). */}
        <DialogFooter className="flex-col gap-2 border-t px-6 py-3 sm:flex-col sm:space-x-0">
          {/* L1-27: why "Modifier" is greyed, said in the window, not only in a tooltip. */}
          {editAction.show && editAction.disabled && editAction.reason ? (
            <p className="text-xs text-text-muted" data-testid="pm-plan-edit-reason">
              {editAction.reason}
            </p>
          ) : null}
          {/* Four-eyes: why "Approuver" is greyed, the server's own reason. */}
          {mayApprove && approvalRefusal ? (
            <div className="space-y-1">
              <p className="text-xs text-text-muted" data-testid="pm-plan-approval-refusal">
                {approvalRefusal.text}
              </p>
              {liftedByARule(approvalRefusal) ? <WorkingRulesLink /> : null}
            </div>
          ) : null}
          {siteReason ? (
            <p className="text-xs text-text-muted" data-testid="pm-plan-site-reason">
              {siteReason}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {editAction.show ? (
              <Button
                variant="outline"
                disabled={editAction.disabled}
                title={editAction.reason ?? undefined}
                onClick={onEditPlan}
              >
                {t("actions.editPlan")}
              </Button>
            ) : null}
            {lifecycleTargets.includes("proposed") && editAction.show ? (
              <Button
                disabled={saving || editAction.disabled}
                title={editAction.reason ?? undefined}
                onClick={() => onLifecycle("proposed")}
              >
                {t("actions.propose")}
              </Button>
            ) : null}
            {lifecycleTargets.includes("approved") && approveAction.show ? (
              <Button
                disabled={saving || approveAction.disabled || approvalRefusal !== null}
                title={approveAction.reason ?? approvalRefusal?.text}
                onClick={() => onLifecycle("approved")}
              >
                {t("actions.approve")}
              </Button>
            ) : null}
            {lifecycleTargets.includes("active") && editAction.show ? (
              <Button
                disabled={saving || editAction.disabled}
                title={editAction.reason ?? undefined}
                onClick={() => onLifecycle("active")}
              >
                {t("actions.activate")}
              </Button>
            ) : null}
            {editAction.show
              ? lifecycleTargets
                  .filter((s) => !["proposed", "approved", "active"].includes(s))
                  .map((s) => (
                    <Button
                      key={s}
                      variant="outline"
                      disabled={saving || editAction.disabled}
                      title={editAction.reason ?? undefined}
                      onClick={() => onLifecycle(s)}
                    >
                      {/* L1-27: an action ("Suspendre le plan"), not the state's name. */}
                      {t(`lifecycleAction.${s}`, { defaultValue: t(`lifecycle.${s}`) })}
                    </Button>
                  ))
              : null}
            {plan.lifecycle_status === "draft" && deleteAction.show ? (
              <Button
                variant="destructive"
                disabled={saving || deleteAction.disabled}
                title={deleteAction.reason ?? undefined}
                onClick={onDeletePlan}
              >
                {t("actions.deletePlan")}
              </Button>
            ) : null}
            <Button variant="outline" onClick={onClose}>
              {t("actions.close")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
