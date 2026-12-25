/**
 * WoDetailDialog.tsx
 *
 * Full detail dialog for a work order (Option B lifecycle).
 * Single footer action line owns lifecycle CTAs; panels own form fields only.
 *
 * Tab visibility:
 *   Plan        — always (draft = submit hint only)
 *   Execution   — ready, in_progress, on_hold, completed, closed
 *   Close-out   — completed, closed
 *   Audit / Attachments — always (attachments blocked when closed/cancelled)
 */

import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  History,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Printer,
  RotateCcw,
  Settings,
  UserPlus,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { LinkedEntityBadge, roundTitle } from "@/components/common/LinkedEntityBadge";
import { UrgencyBadge } from "@/components/common/urgency/UrgencyBadge";
import { WoCostPanel } from "@/components/finance/WoCostPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { StatusChip } from "@/components/ui/status-chip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WoAssetDocumentsCard } from "@/components/wo/WoAssetDocumentsCard";
import { WoAttachmentPanel } from "@/components/wo/WoAttachmentPanel";
import { WoAuditTimeline } from "@/components/wo/WoAuditTimeline";
import { WoCancelDialog } from "@/components/wo/WoCancelDialog";
import {
  WO_CLOSURE_ANCHOR,
  WO_VERIFICATION_ANCHOR,
  WoCloseOutPanel,
} from "@/components/wo/WoCloseOutPanel";
import { WoCompletionDialog } from "@/components/wo/WoCompletionDialog";
import { completionGatesProgress } from "@/components/wo/WoCompletionGatesChecklist";
import { WoDeisolationBadge } from "@/components/wo/WoDeisolationBadge";
import { WoDepannageFacts } from "@/components/wo/WoDepannageFacts";
import {
  WoExecutionControls,
  type WoExecutionControlsHandle,
} from "@/components/wo/WoExecutionControls";
import { WoNoTechnicianWarning } from "@/components/wo/WoNoTechnicianWarning";
import { WoPartsRequisitionEntry } from "@/components/wo/WoPartsRequisitionEntry";
import { permitRuleName } from "@/components/wo/WoPermitRuleNote";
import { WoPlanningPanel } from "@/components/wo/WoPlanningPanel";
import { printWoFiche } from "@/components/wo/WoPrintFiche";
import { WoReportSection } from "@/components/wo/WoReportSection";
import { WoResumeDialog } from "@/components/wo/WoResumeDialog";
import { WoShutdownBadge } from "@/components/wo/WoShutdownRequirementField";
import { WoNoSiteBadge, useWoAccess } from "@/components/wo/WoSiteScope";
import { WoSubcontractingCard } from "@/components/wo/WoSubcontractingCard";
import { useWoExecutionStanding } from "@/components/wo/use-wo-execution-standing";
import { useWoTypeLabels } from "@/components/wo/use-wo-type-labels";
import { formatWoShift } from "@/components/wo/wo-shift-label";
import { WO_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { needsPlanningApproval, useWoLifecycleActions } from "@/hooks/use-wo-lifecycle-actions";
import { describeAppError } from "@/lib/app-error";
import { formatAssetLabel } from "@/lib/display";
import { listLinks } from "@/lib/list-links";
import { permitOnPaper } from "@/lib/paper-permit";
import { listWoChangeEvents } from "@/services/wo-audit-service";
import { joinWo } from "@/services/wo-execution-service";
import { evaluateWoCompletionGates } from "@/services/wo-service";
import { pushAppToast } from "@/store/app-toast-store";
import { useSessionStore } from "@/store/session-store";
import { useWoStore } from "@/stores/wo-store";
import { formatDate } from "@/utils/format-date";
import { isWoLifecycleState } from "@/utils/wo-lifecycle";
import { statusToI18nKey } from "@/utils/wo-status";
import type { WoCompletionGate, WoStatus, WorkOrder } from "@shared/ipc-types";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

const EXECUTION_VISIBLE: Set<string> = new Set([
  "ready",
  "in_progress",
  "on_hold",
  "completed",
  "closed",
]);

const CLOSEOUT_VISIBLE: Set<string> = new Set(["in_progress", "on_hold", "completed", "closed"]);
// L1-33: a finished ("Terminé") work order goes to its close, not to a cancellation.
const CANCELLABLE_DENY = new Set(["completed", "closed", "cancelled"]);
/** Statuses whose footer offers execution steps (start, hold, resume, complete). */
const FOOTER_EXECUTION_STATES = new Set(["ready", "in_progress", "on_hold"]);
const ATTACHMENT_UPLOAD_DENY = new Set(["closed", "cancelled"]);

interface WoDetailDialogProps {
  wo: WorkOrder | null;
  open: boolean;
  loading?: boolean;
  onClose: () => void;
  /**
   * Set when the work order was opened from another screen (a study, a request, the home page):
   * shows "← Retour", which closes the detail and returns to that screen.
   */
  onBackToOrigin?: () => void;
}

export function WoDetailDialog({
  wo,
  open,
  loading = false,
  onClose,
  onBackToOrigin,
}: WoDetailDialogProps) {
  const { t, i18n } = useTranslation("ot");
  const navigate = useNavigate();
  const { can: canGlobal } = usePermissions();
  const { formatHours } = useFormatters();
  const { typeLabel, natureLabel } = useWoTypeLabels();
  // The actions offered are the user's rights at this work order's site (its org node), not
  // anywhere in the plant; the backend checks the same and stays the authority.
  const { can } = useWoAccess(wo);
  const sessionInfo = useSessionStore((s) => s.info);
  const reopenWo = useWoStore((s) => s.openWo);
  const [joining, setJoining] = useState(false);
  // "Terminé" and "Annuler l'OT" are execution actions (L5-08): greyed with who it is assigned to.
  const execution = useWoExecutionStanding(wo);
  // The reason under the footer: the execution steps (start … complete) where they are offered,
  // else cancelling only (which the creator of a draft keeps).
  const footerStatus = wo?.status_code ?? "";
  const footerExecutionReason = !can(P.OT_EDIT)
    ? null
    : FOOTER_EXECUTION_STATES.has(footerStatus)
      ? execution.blocker
      : CANCELLABLE_DENY.has(footerStatus)
        ? null
        : execution.cancelBlocker;

  const saving = useWoStore((s) => s.saving);
  const openCreateForm = useWoStore((s) => s.openCreateForm);
  const openCompletionDialog = useWoStore((s) => s.openCompletionDialog);

  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [showResumeDialog, setShowResumeDialog] = useState(false);
  const [showReadinessDialog, setShowReadinessDialog] = useState(false);
  const [readinessDialogBlocking, setReadinessDialogBlocking] = useState<string[]>([]);
  const [closeoutGates, setCloseoutGates] = useState<WoCompletionGate[]>([]);
  const executionRef = useRef<WoExecutionControlsHandle>(null);

  const lifecycle = useWoLifecycleActions(wo);

  useEffect(() => {
    if (wo?.status_code === "planning") {
      void lifecycle.refreshReadiness();
    }
    // Only re-run when WO id/status changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wo?.id, wo?.status_code, wo?.row_version]);

  const showExecution = wo ? EXECUTION_VISIBLE.has(wo.status_code ?? "") : false;
  const showCloseout = wo ? CLOSEOUT_VISIBLE.has(wo.status_code ?? "") : false;

  useEffect(() => {
    if (!wo || !showCloseout) {
      setCloseoutGates([]);
      return;
    }
    let cancelled = false;
    void evaluateWoCompletionGates(wo.id)
      .then((rows) => {
        if (!cancelled) setCloseoutGates(rows);
      })
      .catch(() => {
        if (!cancelled) setCloseoutGates([]);
      });
    return () => {
      cancelled = true;
    };
  }, [wo, wo?.id, wo?.row_version, wo?.parts_actuals_confirmed, showCloseout]);

  const closeoutProgress = useMemo(() => completionGatesProgress(closeoutGates), [closeoutGates]);

  const [printError, setPrintError] = useState<string | null>(null);
  const handlePrint = useCallback(() => {
    if (!wo) return;
    setPrintError(null);
    printWoFiche(wo, t, i18n.resolvedLanguage || i18n.language || "fr").catch((err: unknown) =>
      setPrintError(describeAppError(err).title),
    );
  }, [wo, t, i18n.resolvedLanguage, i18n.language]);

  const canEditWo = can(P.OT_EDIT);
  const canUploadAttachments =
    canEditWo && wo != null && !ATTACHMENT_UPLOAD_DENY.has(wo.status_code ?? "");
  // `delete_wo_attachment` requires ot.admin (backend), not the edit right used for upload.
  const canDeleteAttachments = canUploadAttachments && can(P.OT_ADMIN);

  // A finished order checked but not verified ("to watch", "failed"): a new check is expected.
  // The order itself keeps no trace of such a check; its history does, since the last reopening.
  const [checkAgain, setCheckAgain] = useState(false);
  useEffect(() => {
    setCheckAgain(false);
    if (wo?.status_code !== "completed" || wo.technically_verified_at) return;
    let cancelled = false;
    listWoChangeEvents(wo.id)
      .then((events) => {
        const last = [...events]
          .reverse()
          // A refused action (a reopening without its password) is on record and changed nothing.
          .find(
            (e) =>
              e.apply_result === "applied" &&
              (e.action === "verification_saved" || e.action === "reopened"),
          );
        if (!cancelled) setCheckAgain(last?.action === "verification_saved");
      })
      .catch(() => {
        /* the general wording stays */
      });
    return () => {
      cancelled = true;
    };
  }, [wo]);

  const computedDefaultTab = useMemo(() => {
    if (!wo) return "plan";
    const sc = wo.status_code ?? "";
    if (sc === "cancelled") return "audit";
    if (sc === "ready" || sc === "in_progress" || sc === "on_hold") return "execution";
    if (CLOSEOUT_VISIBLE.has(sc)) return "closeout";
    return "plan";
  }, [wo]);

  const [activeTab, setActiveTab] = useState(computedDefaultTab);

  useEffect(() => {
    setActiveTab(computedDefaultTab);
  }, [computedDefaultTab]);

  /** The footer's next step: the closing tab, at the block to fill in. */
  const [verificationAsked, setVerificationAsked] = useState(false);
  const verificationOpened = useCallback(() => setVerificationAsked(false), []);

  const goToCloseout = useCallback((anchor: string) => {
    setActiveTab("closeout");
    const show = () =>
      document.getElementById(anchor)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    // Again once the tab has read its lists, which push the block down.
    window.setTimeout(show, 0);
    window.setTimeout(show, 350);
  }, []);

  const handleMarkReady = useCallback(async () => {
    const result = await lifecycle.markReady();
    if (result.ok) return;
    setReadinessDialogBlocking(result.blocking);
    setShowReadinessDialog(true);
    setActiveTab("plan");
    pushAppToast({
      title: t("planning.readinessBlocking"),
      ...(result.blocking.length > 0
        ? { description: result.blocking.slice(0, 3).join(" · ") }
        : {}),
      variant: "destructive",
    });
  }, [lifecycle, t]);

  if (!open) return null;

  if (loading && !wo) {
    return (
      <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
        <DialogContent className="w-full max-w-5xl max-h-[90vh] flex flex-col p-0 gap-0">
          <DialogHeader className="px-6 pe-f55 pt-5 pb-3">
            <DialogTitle>{t("detail.loading")}</DialogTitle>
            <DialogDescription>{t("detail.loadingHint")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-1 items-center justify-center px-6 py-16 text-sm text-muted-foreground">
            {t("detail.loading")}
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  if (!wo) return null;

  const statusKey = statusToI18nKey(wo.status_code ?? "draft");
  const isCancelled = (wo.status_code ?? "") === "cancelled";
  const footerBusy = saving || lifecycle.busy || joining;

  return (
    <>
      <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
        <DialogContent
          className="w-full max-w-5xl max-h-[90vh] flex flex-col p-0 gap-0"
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader className="px-6 pe-f55 pt-5 pb-3">
            {onBackToOrigin ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-2 mb-1 w-fit gap-1.5 self-start"
                onClick={onBackToOrigin}
              >
                <ArrowLeft aria-hidden />
                {t("detail.backToOrigin")}
              </Button>
            ) : null}
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <DialogTitle className="text-lg font-bold flex items-center gap-2">
                  <span className="shrink-0 whitespace-nowrap font-mono text-base text-muted-foreground">
                    {wo.code}
                  </span>
                  <span className="truncate">{wo.title}</span>
                </DialogTitle>
                {/* Read once, in the body; here for screen readers only. */}
                <DialogDescription className="sr-only">{wo.description}</DialogDescription>
                {printError ? (
                  <p role="alert" className="text-sm text-tone-danger-fg">
                    {t("print.failed", { message: printError })}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <StatusChip
                  label={t(`status.${statusKey}` as const)}
                  tone={toneOf(WO_STATUS_TONE, wo.status_code ?? "draft")}
                  flow="wo"
                  code={wo.status_code ?? "draft"}
                  size="md"
                />
                {/* L1-33: the lifecycle badge only when it says more than the status. */}
                {isWoLifecycleState(wo.lifecycle_state) &&
                // "Terminé" and "Terminé mécaniquement" are one state.
                !(statusKey === "completed" && wo.lifecycle_state === "mechanically_complete") &&
                t(`lifecycle.${wo.lifecycle_state}`) !== t(`status.${statusKey}` as const) ? (
                  <StatusChip
                    label={t(`lifecycle.${wo.lifecycle_state}`)}
                    tone="neutral"
                    size="md"
                    title={t("lifecycle.title")}
                  />
                ) : null}
                <WoDeisolationBadge wo={wo} />
                {wo.requires_shutdown ? <WoShutdownBadge /> : null}
                <UrgencyBadge code={wo.urgency_code} size="md" />
                <WoNoSiteBadge wo={wo} size="md" />
              </div>
            </div>
          </DialogHeader>

          <Separator />

          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
            {isCancelled && (
              <div className="rounded-tile border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
                <p className="font-medium text-destructive">{t("detail.cancelledBanner")}</p>
                {wo.cancel_reason ? (
                  <p className="mt-1 text-muted-foreground">{wo.cancel_reason}</p>
                ) : null}
                {wo.cancelled_at ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatDate(wo.cancelled_at, i18n.language)}
                  </p>
                ) : null}
              </div>
            )}

            {lifecycle.error && (
              <div className="rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
                {lifecycle.error}
              </div>
            )}

            <WoNoTechnicianWarning wo={wo} canEdit={canEditWo} />

            {wo.description?.trim() ? (
              <section aria-labelledby="wo-detail-description" className="space-y-1">
                <h3 id="wo-detail-description" className="text-xs font-semibold text-text-muted">
                  {t("form.description.label")}
                </h3>
                <p className="whitespace-pre-wrap break-words text-sm text-text-primary">
                  {wo.description}
                </p>
              </section>
            ) : null}

            <WoReportSection report={wo.conclusion} />

            <Card>
              <CardContent className="p-3 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2 text-xs">
                <WoDepannageFacts
                  wo={wo}
                  canEdit={can(P.OT_EDIT)}
                  canApprove={can(P.OT_APPROVE)}
                  userId={sessionInfo?.user_id ?? null}
                  onChanged={(updated) => void reopenWo(updated.id)}
                />
                <InfoRow
                  label={t("detail.fields.type")}
                  value={typeLabel(wo.type_code, wo.type_label) || "—"}
                />
                {wo.subtype_label ? (
                  <InfoRow label={t("detail.fields.subtype")} value={wo.subtype_label} />
                ) : null}
                <InfoRow
                  label={t("detail.fields.nature")}
                  value={natureLabel(wo.type_code) ?? wo.nature_label ?? "—"}
                />
                <InfoRow
                  label={t("detail.fields.equipment")}
                  value={formatAssetLabel(wo.asset_code, wo.asset_label)}
                />
                <InfoRow
                  label={t("permitRequirement.short")}
                  wrap
                  value={
                    wo.requires_permit
                      ? permitOnPaper(wo)
                        ? t("paperPermit.short")
                        : wo.permit_rule_code != null && wo.permit_rule_cleared_at == null
                          ? t("permitRule.requiredShort", {
                              rule: permitRuleName(wo.permit_rule_code, t),
                            })
                          : t("permitRequirement.required")
                      : t("permitRequirement.notRequired")
                  }
                />
                <InfoRow
                  label={t("shutdownRequirement.short")}
                  value={
                    wo.requires_shutdown
                      ? t("shutdownRequirement.required")
                      : t("shutdownRequirement.notRequired")
                  }
                />
                <InfoRow
                  label={t("detail.fields.assignedTo")}
                  value={wo.responsible_display_name ?? wo.responsible_username ?? "—"}
                />
                <InfoRow
                  label={t("detail.fields.planner")}
                  value={
                    wo.planner_display_name ??
                    wo.planner_username ??
                    (wo.planner_id == null ? t("planning.plannerToName") : "—")
                  }
                />
                <InfoRow
                  label={t("detail.fields.plannedStart")}
                  value={wo.planned_start ? formatDate(wo.planned_start, i18n.language) : "—"}
                />
                <InfoRow
                  label={t("detail.fields.plannedEnd")}
                  value={wo.planned_end ? formatDate(wo.planned_end, i18n.language) : "—"}
                />
                <InfoRow label={t("detail.fields.shift")} value={formatWoShift(wo, t) ?? "—"} />
                <InfoRow
                  label={t("detail.fields.estimatedHours")}
                  value={
                    wo.expected_duration_hours != null
                      ? formatHours(wo.expected_duration_hours)
                      : "—"
                  }
                />
                {(wo.source_di_code ?? "").trim() !== "" && (
                  <InfoRow
                    label={t("detail.fields.sourceDi")}
                    value={
                      <LinkedEntityBadge
                        entity="di"
                        code={wo.source_di_code}
                        entityId={wo.source_di_id}
                        title={wo.source_di_title}
                      />
                    }
                  />
                )}
                {wo.source_inspection_round_id != null && (
                  <InfoRow
                    label={t("detail.fields.sourceInspectionRound")}
                    value={
                      <LinkedEntityBadge
                        entity="inspection_round"
                        code={wo.source_inspection_round_code}
                        entityId={wo.source_inspection_round_id}
                        title={roundTitle(
                          wo.source_inspection_round_title,
                          wo.source_inspection_round_scheduled_at,
                          i18n.language,
                        )}
                      />
                    }
                  />
                )}
                {wo.source_pm_plan_id != null && (
                  <InfoRow
                    label={t("detail.fields.sourcePmPlan")}
                    value={
                      <LinkedEntityBadge
                        entity="pm_plan"
                        code={wo.source_pm_plan_code}
                        entityId={wo.source_pm_plan_id}
                        title={wo.source_pm_plan_title}
                      />
                    }
                  />
                )}
                {wo.source_ram_ishikawa_diagram_id != null && wo.source_rca_cause_text && (
                  <InfoRow
                    label={t("detail.fields.sourceRca")}
                    value={
                      <span className="flex flex-col items-end gap-1 text-text-secondary">
                        <span>
                          {t("detail.fields.sourceRcaCause")}: {wo.source_rca_cause_text}
                        </span>
                        {canGlobal(P.RAM_VIEW) && wo.equipment_id != null ? (
                          <Button
                            variant="link"
                            className="h-auto min-h-f34 p-0 text-xs"
                            onClick={() => {
                              if (wo.equipment_id != null)
                                void navigate(listLinks.ramsAsset(wo.equipment_id));
                            }}
                          >
                            {t("detail.fields.sourceRcaOpen")}
                          </Button>
                        ) : null}
                      </span>
                    }
                  />
                )}
              </CardContent>
            </Card>

            <WoCostPanel
              key={wo.id}
              woId={wo.id}
              status={wo.status_code ?? "draft"}
              rowVersion={wo.row_version}
              // "Créer une demande d'achat" (L6-11): on the sheet itself; on the Plan tab of an
              // order in planning the planning panel already shows the block it opens.
              actions={
                <WoPartsRequisitionEntry
                  woId={wo.id}
                  statusCode={wo.status_code ?? ""}
                  shownInPlan={activeTab === "plan" && wo.status_code === "planning"}
                  refreshKey={`${wo.row_version}:${activeTab}`}
                />
              }
            />

            <Tabs value={activeTab} onValueChange={setActiveTab}>
              <TabsList className="w-full justify-start">
                <TabsTrigger value="plan" className="gap-1.5 text-xs">
                  <Settings className="h-3.5 w-3.5" />
                  {t("detail.sections.planning")}
                </TabsTrigger>
                {showExecution && (
                  <TabsTrigger value="execution" className="gap-1.5 text-xs">
                    <Play className="h-3.5 w-3.5" />
                    {t("execution.title")}
                  </TabsTrigger>
                )}
                {showCloseout && (
                  <TabsTrigger value="closeout" className="gap-1.5 text-xs">
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    {t("detail.sections.closeout")}
                    {closeoutProgress.total > 0 && (
                      <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">
                        {closeoutProgress.done}/{closeoutProgress.total}
                      </Badge>
                    )}
                  </TabsTrigger>
                )}
                <TabsTrigger value="audit" className="gap-1.5 text-xs">
                  <History className="h-3.5 w-3.5" />
                  {t("detail.sections.history")}
                </TabsTrigger>
                <TabsTrigger value="attachments" className="gap-1.5 text-xs">
                  <Paperclip className="h-3.5 w-3.5" />
                  {t("execution.attachments")}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="plan" className="pt-3">
                <WoPlanningPanel wo={wo} canEdit={canEditWo} />
                <div className="mt-4">
                  <WoSubcontractingCard wo={wo} canEdit={canEditWo} />
                </div>
              </TabsContent>

              {showExecution && (
                <TabsContent value="execution" className="pt-3">
                  <WoExecutionControls ref={executionRef} wo={wo} canEdit={canEditWo} />
                </TabsContent>
              )}

              {showCloseout && (
                <TabsContent value="closeout" className="pt-3">
                  <WoCloseOutPanel
                    wo={wo}
                    canEdit={canEditWo}
                    onClosed={onClose}
                    openVerification={verificationAsked}
                    onVerificationOpened={verificationOpened}
                  />
                </TabsContent>
              )}

              <TabsContent value="audit" className="pt-3">
                <WoAuditTimeline woId={wo.id} />
              </TabsContent>

              <TabsContent value="attachments" className="space-y-4 pt-3">
                <WoAssetDocumentsCard
                  equipmentId={wo.equipment_id}
                  assetLabel={formatAssetLabel(wo.asset_code, wo.asset_label)}
                />
                <WoAttachmentPanel
                  woId={wo.id}
                  canUpload={canUploadAttachments}
                  canDelete={canDeleteAttachments}
                />
              </TabsContent>
            </Tabs>
          </div>

          <Separator />
          {lifecycle.readinessBlocking.length > 0 && (wo.status_code ?? "") === "planning" && (
            <div className="mx-6 mt-3 rounded-tile border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg">
              <p className="mb-1 font-medium">{t("planning.readinessBlocking")}</p>
              <ul className="list-disc list-inside space-y-0.5">
                {lifecycle.readinessBlocking.map((msg, i) => (
                  <li key={i}>{msg}</li>
                ))}
              </ul>
            </div>
          )}
          {/* Said once, under the actions it greys: open work orders only. */}
          {footerExecutionReason ? (
            <p id="wo-execution-blocker" className="px-6 pt-3 text-xs text-text-muted">
              {footerExecutionReason}
            </p>
          ) : null}
          {/* Single footer action line */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={handlePrint} className="gap-1.5">
                <Printer />
                {t("action.print")}
              </Button>
              {/* Kept away from the next step: a second click on "Démarrer" must not reach it. */}
              {!CANCELLABLE_DENY.has(wo.status_code ?? "") && can(P.OT_EDIT) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowCancelDialog(true)}
                  disabled={footerBusy || execution.cancelBlocker !== null}
                  title={execution.cancelBlocker ?? undefined}
                  aria-describedby={execution.cancelBlocker ? "wo-execution-blocker" : undefined}
                  className="gap-1.5 text-destructive"
                >
                  <XCircle />
                  {t("action.cancelWo")}
                </Button>
              )}
            </div>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <FooterActions
                wo={wo}
                busy={footerBusy}
                can={can}
                executionBlocker={execution.blocker}
                cancelBlocker={execution.cancelBlocker}
                t={t}
                needsApproval={
                  lifecycle.readinessReport
                    ? needsPlanningApproval(lifecycle.readinessReport.checks)
                    : false
                }
                onEdit={() => {
                  openCreateForm(wo);
                  onClose();
                }}
                onSubmit={() => void lifecycle.submit()}
                onApprove={() => void lifecycle.approve()}
                onMarkReady={() => void handleMarkReady()}
                onReturnToPlanning={() => void lifecycle.returnToPlan()}
                onStart={() => {
                  setActiveTab("execution");
                  void lifecycle.start();
                }}
                onHold={() => {
                  setActiveTab("execution");
                  executionRef.current?.openHoldForm();
                }}
                onResume={() => {
                  // On paper no permit's end is compared with the remaining time: the engine
                  // asks its own question.
                  if (permitOnPaper(wo)) void lifecycle.resume();
                  else setShowResumeDialog(true);
                }}
                onComplete={openCompletionDialog}
                checkAgain={checkAgain}
                onVerify={() => {
                  setVerificationAsked(true);
                  goToCloseout(WO_VERIFICATION_ANCHOR);
                }}
                onGoToClose={() => goToCloseout(WO_CLOSURE_ANCHOR)}
                onJoin={() => {
                  if (joining) return;
                  setJoining(true);
                  setActiveTab("execution");
                  joinWo({ wo_id: wo.id })
                    .then(() => {
                      pushAppToast({ title: t("join.done"), variant: "success" });
                      void reopenWo(wo.id);
                    })
                    .catch((err: unknown) =>
                      pushAppToast({ title: describeAppError(err).title, variant: "destructive" }),
                    )
                    .finally(() => setJoining(false));
                }}
              />
              <Button variant="outline" size="sm" onClick={onClose} className="gap-1.5">
                <X />
                {t("detail.close")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showReadinessDialog} onOpenChange={setShowReadinessDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("planning.readinessBlocking")}</DialogTitle>
            <DialogDescription>{t("planning.readinessBlockingHint")}</DialogDescription>
          </DialogHeader>
          {readinessDialogBlocking.length > 0 ? (
            <ul className="list-disc list-inside space-y-1 text-sm text-tone-warning-fg">
              {readinessDialogBlocking.map((msg, i) => (
                <li key={i}>{msg}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t("planning.readinessBlockingEmpty")}</p>
          )}
          <div className="flex justify-end">
            <Button size="sm" onClick={() => setShowReadinessDialog(false)}>
              {t("detail.close")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <WoResumeDialog
        open={showResumeDialog}
        busy={footerBusy}
        onOpenChange={setShowResumeDialog}
        onConfirm={(remainingHours) => {
          setShowResumeDialog(false);
          void lifecycle.resume(remainingHours);
        }}
      />
      {lifecycle.paperPermitDialog}
      <WoCompletionDialog
        wo={wo}
        onCompleteInCloseout={() => setActiveTab("closeout")}
        onBookLabor={() => setActiveTab("execution")}
      />
      <WoCancelDialog wo={wo} open={showCancelDialog} onOpenChange={setShowCancelDialog} />
    </>
  );
}

interface FooterActionsProps {
  wo: WorkOrder;
  busy: boolean;
  can: (p: PermissionName) => boolean;
  /** Why the execution actions (start, hold, resume, complete) are greyed; null when open. */
  executionBlocker: string | null;
  /** Why cancelling is greyed (the creator of a draft cancels it); null when open. */
  cancelBlocker: string | null;
  t: (key: string) => string;
  needsApproval: boolean;
  onEdit: () => void;
  onSubmit: () => void;
  onApprove: () => void;
  onMarkReady: () => void;
  onReturnToPlanning: () => void;
  onStart: () => void;
  onHold: () => void;
  onResume: () => void;
  onComplete: () => void;
  /** A check is on record and the work is still not verified. */
  checkAgain: boolean;
  onVerify: () => void;
  onGoToClose: () => void;
  /** "Rejoindre": start one's own labour on a work order one does not carry out. */
  onJoin: () => void;
}

function FooterActions({
  wo,
  busy,
  can,
  executionBlocker,
  cancelBlocker,
  t,
  needsApproval,
  onEdit,
  onSubmit,
  onApprove,
  onMarkReady,
  onReturnToPlanning,
  onStart,
  onHold,
  onResume,
  onComplete,
  checkAgain,
  onVerify,
  onGoToClose,
  onJoin,
}: FooterActionsProps) {
  const s = (wo.status_code ?? "") as WoStatus;

  return (
    <>
      {s === "draft" && can(P.OT_EDIT) && (
        <>
          {/* L1-35: a draft is edited by its creator or its execution actors (the cancel rule). */}
          <Button
            size="sm"
            variant="outline"
            onClick={onEdit}
            disabled={busy || cancelBlocker !== null}
            title={cancelBlocker ?? undefined}
            aria-describedby={cancelBlocker ? "wo-execution-blocker" : undefined}
            className="gap-1.5"
          >
            <Pencil />
            {t("action.edit")}
          </Button>
          <Button size="sm" onClick={onSubmit} disabled={busy} className="gap-1.5">
            <Settings />
            {t("planning.submit")}
          </Button>
        </>
      )}

      {s === "planning" && can(P.OT_EDIT) && (
        <>
          {needsApproval && !can(P.OT_APPROVE) && (
            <Badge tone="attention">{t("status.awaitingApproval")}</Badge>
          )}
          {needsApproval && can(P.OT_APPROVE) && (
            <Button
              size="sm"
              variant="outline"
              onClick={onApprove}
              disabled={busy}
              className="gap-1.5"
            >
              <FileCheck2 />
              {t("planning.approvePlanning")}
            </Button>
          )}
          <Button size="sm" onClick={onMarkReady} disabled={busy} className="gap-1.5">
            <CheckCircle2 />
            {t("planning.markReady")}
          </Button>
        </>
      )}

      {s === "ready" && can(P.OT_EDIT) && (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={onReturnToPlanning}
            disabled={busy}
            className="gap-1.5"
          >
            <RotateCcw />
            {t("planning.returnToPlanning")}
          </Button>
          <Button
            size="sm"
            onClick={onStart}
            disabled={busy || executionBlocker !== null}
            title={executionBlocker ?? undefined}
            aria-describedby={executionBlocker ? "wo-execution-blocker" : undefined}
            className="gap-1.5"
          >
            <Play />
            {t("action.start")}
          </Button>
        </>
      )}

      {s === "in_progress" && can(P.OT_EDIT) && (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={onHold}
            disabled={busy || executionBlocker !== null}
            title={executionBlocker ?? undefined}
            aria-describedby={executionBlocker ? "wo-execution-blocker" : undefined}
            className="gap-1.5"
          >
            <Pause />
            {t("action.hold")}
          </Button>
          <Button
            size="sm"
            onClick={onComplete}
            disabled={busy || executionBlocker !== null}
            title={executionBlocker ?? undefined}
            aria-describedby={executionBlocker ? "wo-execution-blocker" : undefined}
            className="gap-1.5"
          >
            <CheckCircle2 />
            {t("action.complete")}
          </Button>
        </>
      )}

      {s === "on_hold" && can(P.OT_EDIT) && (
        <Button
          size="sm"
          onClick={onResume}
          disabled={busy || executionBlocker !== null}
          title={executionBlocker ?? undefined}
          aria-describedby={executionBlocker ? "wo-execution-blocker" : undefined}
          className="gap-1.5"
        >
          <Play />
          {t("footer.resume")}
        </Button>
      )}

      {(s === "in_progress" || s === "on_hold") && can(P.OT_EDIT) && executionBlocker !== null && (
        <Button
          size="sm"
          variant="outline"
          onClick={onJoin}
          disabled={busy}
          title={t("join.hint")}
          className="gap-1.5"
          data-testid="wo-join"
        >
          <UserPlus />
          {t("join.action")}
        </Button>
      )}

      {/* A finished work order is verified, then closed: the next of the two, one click away. */}
      {s === "completed" && !wo.technically_verified_at && can(P.OT_EDIT) && (
        <Button size="sm" onClick={onVerify} className="gap-1.5" data-testid="wo-next-step">
          <ClipboardCheck />
          {checkAgain ? t("footer.verifyAgain") : t("footer.verify")}
        </Button>
      )}
      {s === "completed" && wo.technically_verified_at && can(P.OT_CLOSE) && (
        <Button size="sm" onClick={onGoToClose} className="gap-1.5" data-testid="wo-next-step">
          <ArrowRight />
          {t("footer.goToClose")}
        </Button>
      )}
    </>
  );
}

function InfoRow({
  label,
  value,
  wrap = false,
}: {
  label: string;
  value: React.ReactNode;
  /** A sentence that must be read whole: it takes a second line instead of being cut. */
  wrap?: boolean;
}) {
  const { t } = useTranslation("common");
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="shrink-0 whitespace-nowrap text-muted-foreground">
        {t("label.withColon", { label })}
      </span>
      {typeof value === "string" && !wrap ? (
        <span className="min-w-0 truncate font-medium" title={value}>
          {value}
        </span>
      ) : (
        <span className="min-w-0 font-medium">{value}</span>
      )}
    </div>
  );
}
