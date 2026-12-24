/**
 * OrganizationDesignerPage.tsx
 *
 * Admin workspace for designing and reviewing the org model.
 * Governed lifecycle: explicit “published (read-only)” vs “draft (editing)” modes.
 */

import { Building2, MapPinOff, Network, Settings2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { DraftStatusBanner } from "@/components/org/DraftStatusBanner";
import { FirstSiteGuide } from "@/components/org/FirstSiteGuide";
import { ImpactPreviewDrawer } from "@/components/org/ImpactPreviewDrawer";
import { NodeTypeManagerPanel } from "@/components/org/NodeTypeManagerPanel";
import { OrgDesignerLifecycleBar } from "@/components/org/OrgDesignerLifecycleBar";
import { OrgDesignerPropertyPanel } from "@/components/org/OrgDesignerPropertyPanel";
import { OrgExportMenu } from "@/components/org/OrgExportMenu";
import { OrgNodeCreateDialog } from "@/components/org/OrgNodeCreateDialog";
import { OrgRelationshipRulesPanel } from "@/components/org/OrgRelationshipRulesPanel";
import { OrganizationTreePanel } from "@/components/org/OrganizationTreePanel";
import { RecordsWithoutSitePanel } from "@/components/org/RecordsWithoutSitePanel";
import type { FirstSiteStep } from "@/components/org/first-site";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { mfLayout } from "@/design-system/tokens";
import { useAccessAt } from "@/hooks/use-access-at";
import { useFormatters } from "@/hooks/use-formatters";
import { countRecordsWithoutSite, noSiteToReview } from "@/services/site-assignment-service";
import { isOrgStructureDesignMode, useOrgDesignerStore } from "@/stores/org-designer-store";
import { useOrgGovernanceStore } from "@/stores/org-governance-store";
import { P } from "@shared/rbac/permissions.generated";

const FIRST_SITE_CODE = "SITE-1";

export function OrganizationDesignerPage() {
  const { t } = useTranslation("org");
  const { formatNumber } = useFormatters();
  const [typesPanelOpen, setTypesPanelOpen] = useState(false);
  const [rulesPanelOpen, setRulesPanelOpen] = useState(false);
  const [noSitePanelOpen, setNoSitePanelOpen] = useState(false);
  /** Records "to review: no site"; null until counted. */
  const [noSiteCount, setNoSiteCount] = useState<number | null>(null);
  // Giving a site to old records is a plant-wide tool: `org.admin` for the whole plant (the
  // rights at no node are the plant-wide ones), as the backend checks.
  const plantWide = useAccessAt(0);
  const canAssignSites = plantWide.can(P.ORG_ADMIN);
  const snapshot = useOrgDesignerStore((s) => s.snapshot);
  const loading = useOrgDesignerStore((s) => s.loading);
  const error = useOrgDesignerStore((s) => s.error);
  const workspaceMode = useOrgDesignerStore((s) => s.workspaceMode);
  const loadSnapshot = useOrgDesignerStore((s) => s.loadSnapshot);
  const loadPublishValidation = useOrgGovernanceStore((s) => s.loadPublishValidation);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (!canAssignSites) return;
    let cancelled = false;
    void countRecordsWithoutSite()
      .then((counts) => {
        if (!cancelled) setNoSiteCount(noSiteToReview(counts));
      })
      .catch(() => {
        // The failure is already shown as a notification; the button stays without a count.
        if (!cancelled) setNoSiteCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [canAssignSites]);

  const nodeTypes = useMemo(() => {
    if (!snapshot) return [];
    const seen = new Map<string, string>();
    for (const node of snapshot.nodes) {
      if (!seen.has(node.node_type_code)) {
        seen.set(node.node_type_code, node.node_type_label);
      }
    }
    return Array.from(seen.entries()).map(([code, label]) => ({ code, label }));
  }, [snapshot]);

  const hasActiveModel = snapshot?.active_model_id != null;
  const hasDraftModel = snapshot?.draft_model_id != null;
  const hasWorkspace = hasActiveModel || hasDraftModel;

  const isDesign = isOrgStructureDesignMode(snapshot, workspaceMode);
  const canOpenTypeManager = hasDraftModel && isDesign;
  const draftModelId = snapshot?.draft_model_id ?? null;
  /** Draft workspace owns its tree — nodes are created on the draft model. */
  const canAddDraftNodes = isDesign && draftModelId != null;

  const [createNodeOpen, setCreateNodeOpen] = useState(false);
  const [createNodeMode, setCreateNodeMode] = useState<"root" | "child">("root");
  /**
   * The company, while its first site is added from the guide. The unit is not selected for that:
   * on a narrow window its details would open over the window being filled in.
   */
  const [firstSiteUnder, setFirstSiteUnder] = useState<number | null>(null);
  /** The step the first-site guide shows; null when it is not on the screen. */
  const [guideStep, setGuideStep] = useState<FirstSiteStep | null>(null);
  /** Bumps when draft types/rules change so create-dialog reloads allowed children. */
  const [schemaRevision, setSchemaRevision] = useState(0);
  const selectedNodeId = useOrgDesignerStore((s) => s.selectedNodeId);
  const setSelectedNodeId = useOrgDesignerStore((s) => s.setSelectedNodeId);

  const parentNodeId = firstSiteUnder ?? selectedNodeId;
  const parentNodeRow = useMemo(() => {
    if (!snapshot || parentNodeId == null) return null;
    return snapshot.nodes.find((n) => n.node_id === parentNodeId) ?? null;
  }, [snapshot, parentNodeId]);

  const onNodeCreated = useCallback(
    async (nodeId: number) => {
      await loadSnapshot();
      if (firstSiteUnder === null) setSelectedNodeId(nodeId);
    },
    [loadSnapshot, setSelectedNodeId, firstSiteUnder],
  );

  /** After draft schema mutations: refresh tree snapshot, re-run publish validation, reload create-dialog rules. */
  const refreshAfterSchemaChange = useCallback(async () => {
    await loadSnapshot();
    setSchemaRevision((n) => n + 1);
    const draftId = useOrgDesignerStore.getState().snapshot?.draft_model_id;
    if (draftId != null) {
      await loadPublishValidation(draftId);
    }
  }, [loadSnapshot, loadPublishValidation]);

  const headerActions = (
    <>
      <PermissionGate permission={P.ORG_ADMIN}>
        <Button
          variant="outline"
          data-guide="org-levels"
          onClick={() => canOpenTypeManager && setTypesPanelOpen(true)}
          disabled={!canOpenTypeManager}
          title={
            !hasDraftModel
              ? t("designer.manageTypesNoDraftHint")
              : !isDesign
                ? t("designer.manageTypesReadOnlyHint")
                : undefined
          }
          className="gap-1.5"
        >
          <Settings2 aria-hidden />
          {t("designer.manageTypes")}
        </Button>
      </PermissionGate>
      <PermissionGate permission={P.ORG_ADMIN}>
        <Button
          variant="outline"
          onClick={() => canOpenTypeManager && setRulesPanelOpen(true)}
          disabled={!canOpenTypeManager}
          title={
            !hasDraftModel
              ? t("designer.manageHierarchyRulesNoDraftHint")
              : !isDesign
                ? t("designer.manageHierarchyRulesReadOnlyHint")
                : undefined
          }
          className="gap-1.5"
        >
          <Network aria-hidden />
          {t("designer.manageHierarchyRules")}
        </Button>
      </PermissionGate>
      {canAssignSites ? (
        <Button
          variant="outline"
          onClick={() => setNoSitePanelOpen(true)}
          title={t("noSite.openHint")}
          className="gap-1.5"
        >
          <MapPinOff aria-hidden />
          {noSiteCount != null ? t("noSite.openCount", { count: noSiteCount }) : t("noSite.open")}
        </Button>
      ) : null}
      <OrgExportMenu treeContainerId="org-tree-container" />
      <RefreshButton onRefresh={() => void loadSnapshot()} loading={loading} />
    </>
  );

  // First load / failed first load: the page has nothing else to show yet.
  if (!snapshot) {
    return (
      <ModulePageShell
        icon={Building2}
        title={t("designer.title")}
        actions={<RefreshButton onRefresh={() => void loadSnapshot()} loading={loading} />}
      >
        {error != null && !loading ? (
          <ErrorState error={error} onRetry={() => void loadSnapshot()} />
        ) : (
          <LoadingState label={t("designer.loading")} />
        )}
      </ModulePageShell>
    );
  }

  return (
    <ModulePageShell
      icon={Building2}
      title={t("designer.title")}
      count={snapshot.nodes.length}
      actions={headerActions}
      bodyClassName={null}
    >
      {error != null && !loading ? (
        // A failed refresh keeps the last tree on screen but says so, with a retry.
        <div className="mx-6 mt-3 shrink-0">
          <ErrorState
            error={error}
            title={t("designer.refreshFailed")}
            onRetry={() => void loadSnapshot()}
            className="py-4"
          />
        </div>
      ) : null}

      <FirstSiteGuide
        onAddSite={(companyNodeId) => {
          setFirstSiteUnder(companyNodeId);
          setCreateNodeMode("child");
          setCreateNodeOpen(true);
        }}
        onLevelsChanged={refreshAfterSchemaChange}
        onStepShown={setGuideStep}
      />

      <OrgDesignerLifecycleBar guided={guideStep !== null} />

      <DraftStatusBanner
        draftModelId={snapshot?.draft_model_id ?? null}
        draftVersion={snapshot?.draft_model_version ?? null}
        hasActivePublished={hasActiveModel}
        visible={isDesign}
        guided={guideStep === null ? null : guideStep === "publish" ? "publish" : "before"}
      />

      {hasWorkspace && (
        <div className={mfLayout.moduleWorkspaceSplit}>
          <aside className="w-44 shrink-0 border-r border-surface-border flex min-h-0 flex-col">
            <div className="p-4 space-y-2">
              <h2 className="text-sm font-semibold text-text-secondary">
                {t("designer.modelSummary")}
              </h2>
              <div className="text-xs text-text-muted space-y-1">
                <div className="flex justify-between">
                  <span>{t("designer.totalNodes")}</span>
                  <span className="text-text-primary font-medium">
                    {formatNumber(snapshot.nodes.length)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>{t("designer.nodeTypesCount")}</span>
                  <span className="text-text-primary font-medium">
                    {formatNumber(nodeTypes.length)}
                  </span>
                </div>
              </div>
            </div>
          </aside>

          <OrgDesignerPropertyPanel
            readOnly={!isDesign}
            tree={
              <section
                id="org-tree-container"
                data-guide="org-tree"
                aria-label={t("designer.treeLabel")}
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              >
                <OrganizationTreePanel
                  readOnly={!isDesign}
                  canAddDraftNodes={canAddDraftNodes}
                  showNoActiveModelHint={false}
                  onAddRoot={() => {
                    setFirstSiteUnder(null);
                    setCreateNodeMode("root");
                    setCreateNodeOpen(true);
                  }}
                  onAddChild={() => {
                    setFirstSiteUnder(null);
                    setCreateNodeMode("child");
                    setCreateNodeOpen(true);
                  }}
                />
              </section>
            }
          />
        </div>
      )}

      {canAddDraftNodes && draftModelId != null && (
        <OrgNodeCreateDialog
          open={createNodeOpen}
          onOpenChange={setCreateNodeOpen}
          mode={createNodeMode}
          parentNode={createNodeMode === "child" ? parentNodeRow : null}
          structureModelId={draftModelId}
          schemaRevision={schemaRevision}
          suggestedCode={firstSiteUnder === null ? "" : FIRST_SITE_CODE}
          onCreated={onNodeCreated}
        />
      )}

      <NodeTypeManagerPanel
        open={typesPanelOpen}
        onOpenChange={setTypesPanelOpen}
        structureModelId={snapshot?.draft_model_id ?? null}
        onTypesChanged={() => void refreshAfterSchemaChange()}
      />

      <OrgRelationshipRulesPanel
        open={rulesPanelOpen}
        onOpenChange={setRulesPanelOpen}
        structureModelId={snapshot?.draft_model_id ?? null}
        onChanged={() => void refreshAfterSchemaChange()}
      />

      <ImpactPreviewDrawer />

      {canAssignSites ? (
        <RecordsWithoutSitePanel
          open={noSitePanelOpen}
          onOpenChange={setNoSitePanelOpen}
          onChanged={(counts) => setNoSiteCount(noSiteToReview(counts))}
        />
      ) : null}
    </ModulePageShell>
  );
}
