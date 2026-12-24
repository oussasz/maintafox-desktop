/**
 * Governs the organization designer “view published” vs “edit draft” mode and
 * the explicit actions to create, fork, abandon, or publish structure drafts.
 */

import { BookOpen, Loader2, PenLine, Plus, Upload } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { Button } from "@/components/ui/button";
import { mfAlert } from "@/design-system/tokens";
import { useStepUp } from "@/hooks/use-step-up";
import { cn } from "@/lib/utils";
import {
  type OrgDesignerWorkspaceMode,
  isOrgStructureDesignMode,
  useOrgDesignerStore,
} from "@/stores/org-designer-store";
import { useOrgGovernanceStore } from "@/stores/org-governance-store";
import { P } from "@shared/rbac/permissions.generated";

import { AbandonOrgDraftDialog, OrgStructureDraftDialog } from "./OrgStructureDraftDialog";
import type { FirstSiteStep } from "./first-site";

function AbandonDraftButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation("org");
  return (
    <PermissionGate permission={P.ORG_ADMIN}>
      <Button
        variant="outline"
        onClick={onClick}
        className="text-status-danger border-status-danger/50 hover:bg-status-danger/10 hover:text-status-danger"
      >
        {t("lifecycle.abandonDraft")}
      </Button>
    </PermissionGate>
  );
}

/** One at a time: in the bar, or in the first-site guide while it is shown. */
export function PublishDraftButton({ draftModelId }: { draftModelId: number }) {
  const { t } = useTranslation("org");
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const validation = useOrgGovernanceStore((s) => s.publishValidation);
  const validationLoading = useOrgGovernanceStore((s) => s.validationLoading);
  const storeError = useOrgGovernanceStore((s) => s.error);
  const publishModel = useOrgGovernanceStore((s) => s.publishModel);
  const loadAuditEvents = useOrgGovernanceStore((s) => s.loadAuditEvents);
  const loadSnapshot = useOrgDesignerStore((s) => s.loadSnapshot);

  const canPublish = validation?.can_publish === true && !storeError && !validationLoading;

  const handlePublish = async () => {
    try {
      // Backend `publish_org_model` requires step-up; without withStepUp the
      // STEP_UP_REQUIRED error is silenced (no toast) and nothing appears to happen.
      await withStepUp(() => publishModel(draftModelId));
      void loadSnapshot();
      void loadAuditEvents();
    } catch {
      // Cancelled step-up or non-step-up failure already reflected in store error/banner.
    }
  };

  return (
    <>
      <Button
        disabled={!canPublish}
        onClick={() => void handlePublish()}
        className="gap-1.5"
        data-testid="publish-button"
        data-guide="org-publish"
      >
        {validationLoading ? (
          <Loader2 className="animate-spin" aria-hidden />
        ) : (
          <Upload aria-hidden />
        )}
        {t("governance.publish")}
      </Button>
      {StepUpDialogElement}
    </>
  );
}

function DraftPrimaryActions({
  draftModelId,
  onAbandon,
  guided,
}: {
  draftModelId: number;
  onAbandon: () => void;
  guided: boolean;
}) {
  return (
    <div className="ml-auto flex items-center gap-2 shrink-0">
      <AbandonDraftButton onClick={onAbandon} />
      {guided ? null : <PublishDraftButton draftModelId={draftModelId} />}
    </div>
  );
}

interface OrgDesignerLifecycleBarProps {
  /**
   * The step the first-site guide shows above, null without it: its command is not repeated here.
   * At `done` the guide leads elsewhere, so the way to start a draft stays, as a quiet button.
   */
  guideStep?: FirstSiteStep | null;
}

export function OrgDesignerLifecycleBar({ guideStep = null }: OrgDesignerLifecycleBarProps) {
  const guided = guideStep !== null;
  const { t } = useTranslation("org");
  const snapshot = useOrgDesignerStore((s) => s.snapshot);
  const workspaceMode = useOrgDesignerStore((s) => s.workspaceMode);
  const setWorkspaceMode = useOrgDesignerStore((s) => s.setWorkspaceMode);
  const loadSnapshot = useOrgDesignerStore((s) => s.loadSnapshot);

  const [bootstrapOpen, setBootstrapOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [abandonOpen, setAbandonOpen] = useState(false);

  const hasActive = snapshot?.active_model_id != null;
  const hasDraft = snapshot?.draft_model_id != null;
  const draftModelId = snapshot?.draft_model_id ?? null;
  const draftVersion = snapshot?.draft_model_version;

  const isDesign = isOrgStructureDesignMode(snapshot, workspaceMode);
  const canUseModeSwitch = hasActive && hasDraft;
  const showDraftActions = hasDraft && isDesign && draftModelId != null;

  const onWorkspaceChange = (mode: OrgDesignerWorkspaceMode) => {
    setWorkspaceMode(mode);
  };

  const afterDraftMutation = () => {
    void loadSnapshot();
  };

  return (
    <div className="mx-6 mt-3 space-y-2 shrink-0">
      {/* Mode switch — only when both published and a draft exist */}
      {canUseModeSwitch && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-tile border border-surface-border bg-surface-1/50 p-2"
          role="group"
          aria-label={t("lifecycle.modeGroupLabel")}
        >
          <span className="text-xs text-text-muted px-1 shrink-0" id="org-mode-label">
            {t("lifecycle.modeLabel")}:
          </span>
          <div
            role="radiogroup"
            aria-labelledby="org-mode-label"
            className="inline-flex h-f34 items-center rounded-control border border-surface-border bg-surface-0 p-f3"
          >
            <button
              type="button"
              role="radio"
              aria-checked={workspaceMode === "published"}
              onClick={() => onWorkspaceChange("published")}
              className={cn(
                "inline-flex h-full items-center gap-1.5 rounded-control px-f13 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                workspaceMode === "published"
                  ? "bg-primary text-primary-foreground"
                  : "text-text-muted hover:text-text-primary",
              )}
            >
              <BookOpen className="size-f13" aria-hidden />
              {t("lifecycle.modePublished")}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={workspaceMode === "draft"}
              onClick={() => onWorkspaceChange("draft")}
              className={cn(
                "inline-flex h-full items-center gap-1.5 rounded-control px-f13 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                workspaceMode === "draft"
                  ? "bg-primary text-primary-foreground"
                  : "text-text-muted hover:text-text-primary",
              )}
            >
              <PenLine className="size-f13" aria-hidden />
              {t("lifecycle.modeDraft", { version: draftVersion ?? "—" })}
            </button>
          </div>
          {showDraftActions && draftModelId != null && (
            <DraftPrimaryActions
              draftModelId={draftModelId}
              onAbandon={() => setAbandonOpen(true)}
              guided={guided}
            />
          )}
        </div>
      )}

      {hasDraft && !hasActive && showDraftActions && draftModelId != null && (
        <div className="flex flex-wrap justify-end gap-2">
          <DraftPrimaryActions
            draftModelId={draftModelId}
            onAbandon={() => setAbandonOpen(true)}
            guided={guided}
          />
        </div>
      )}

      {!isDesign && hasDraft && !guided && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-tile border border-surface-border bg-surface-0 px-3 py-2">
          <p className="text-xs text-text-muted max-w-prose">
            {t("lifecycle.publishedViewBanner")}
          </p>
          <PermissionGate permission={P.ORG_ADMIN}>
            <Button
              variant="outline"
              className="gap-1.5"
              onClick={() => onWorkspaceChange("draft")}
            >
              <PenLine aria-hidden />
              {t("lifecycle.openDraft")}
            </Button>
          </PermissionGate>
        </div>
      )}

      {!hasActive && !hasDraft && (
        <div className={cn(mfAlert.warning, "flex flex-wrap items-center justify-between gap-2")}>
          <p className="text-sm text-text-primary">{t("lifecycle.noModelYet")}</p>
          <PermissionGate permission={P.ORG_ADMIN}>
            <Button className="gap-1.5" onClick={() => setBootstrapOpen(true)}>
              <Plus aria-hidden />
              {t("lifecycle.createInitialDraft")}
            </Button>
          </PermissionGate>
        </div>
      )}

      {hasActive && !hasDraft && !guided && (
        <div className="rounded-tile border border-surface-border bg-surface-0 p-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-text-primary max-w-prose">{t("lifecycle.publishedNoDraft")}</p>
          <PermissionGate permission={P.ORG_ADMIN}>
            <Button className="gap-1.5" onClick={() => setForkOpen(true)} data-guide="org-draft">
              <Plus aria-hidden />
              {t("lifecycle.startVersionFromPublished")}
            </Button>
          </PermissionGate>
        </div>
      )}

      {hasActive && !hasDraft && guideStep === "done" && (
        <PermissionGate permission={P.ORG_ADMIN}>
          <div className="flex justify-end pb-f8">
            <Button
              variant="outline"
              className="gap-1.5"
              onClick={() => setForkOpen(true)}
              data-guide="org-draft"
            >
              <Plus aria-hidden />
              {t("lifecycle.startVersionFromPublished")}
            </Button>
          </div>
        </PermissionGate>
      )}

      <OrgStructureDraftDialog
        open={bootstrapOpen}
        onOpenChange={setBootstrapOpen}
        variant="bootstrap"
        onSuccess={afterDraftMutation}
      />
      <OrgStructureDraftDialog
        open={forkOpen}
        onOpenChange={setForkOpen}
        variant="fork"
        onSuccess={afterDraftMutation}
      />
      {snapshot?.draft_model_id != null && (
        <AbandonOrgDraftDialog
          open={abandonOpen}
          onOpenChange={setAbandonOpen}
          draftModelId={snapshot.draft_model_id}
          onSuccess={afterDraftMutation}
        />
      )}
    </div>
  );
}
