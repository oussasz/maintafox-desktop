/**
 * AssetRecord.tsx
 *
 * Asset record, a full page (`/equipment/:assetId`): a sticky header (back, code and name, QR, the
 * OT / DI actions and the "…" menu, then the status, class, location, components, criticality,
 * health and warranty capsules) and a section rail holding overview, structure, maintenance
 * (costs, OT/DI/PM), meters, isolation, spare parts, documents & photos, criticality, repeat
 * failures and history. One section is shown at a time; the page keeps it in the address.
 */

import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Box,
  ClipboardList,
  FileText,
  Gauge,
  GitFork,
  History,
  Info,
  Lock,
  MapPin,
  MoreHorizontal,
  Package,
  Pencil,
  QrCode,
  Receipt,
  Repeat,
  RotateCcw,
  ShieldAlert,
  Tag,
  Wrench,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { AssetDecommissionModal } from "@/components/assets/AssetDecommissionModal";
import { AssetHealthBadge } from "@/components/assets/AssetHealthBadge";
import { AssetQrCode } from "@/components/assets/AssetQrCode";
import { AssetRecommissionDialog } from "@/components/assets/AssetRecommissionDialog";
import { AssetStatusBadge } from "@/components/assets/AssetStatusBadge";
import { AssetTransferDialog } from "@/components/assets/AssetTransferDialog";
import { CriticalityBadge } from "@/components/assets/CriticalityBadge";
import { CriticalityReviewMark } from "@/components/assets/CriticalityReviewMark";
import { isRetiredStatus } from "@/components/assets/asset-tones";
import { AssetCommercialDialog } from "@/components/assets/detail/AssetCommercialDialog";
import { AssetCriticalityTab } from "@/components/assets/detail/AssetCriticalityTab";
import { AssetDocumentsTab } from "@/components/assets/detail/AssetDocumentsTab";
import { AssetIsolationPointsTab } from "@/components/assets/detail/AssetIsolationPointsTab";
import { AssetMaintenanceTab } from "@/components/assets/detail/AssetMaintenanceTab";
import { AssetMetersTab } from "@/components/assets/detail/AssetMetersTab";
import { AssetOverviewTab } from "@/components/assets/detail/AssetOverviewTab";
import { AssetRepeatFailureTab } from "@/components/assets/detail/AssetRepeatFailureTab";
import { AssetSparePartsTab } from "@/components/assets/detail/AssetSparePartsTab";
import { AssetStructureTab } from "@/components/assets/detail/AssetStructureTab";
import { useLoad } from "@/components/assets/detail/use-load";
import { WARRANTY_TONE, warrantyState } from "@/components/assets/detail/warranty";
import { AssetHistoryView } from "@/components/assets/history/AssetHistoryView";
import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { BackToOriginButton } from "@/components/ui/back-to-origin-button";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HelpHint } from "@/components/ui/help-hint";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { assetToSearchResult } from "@/lib/asset-to-search-result";
import { cn } from "@/lib/utils";
import { getAssetById, listAssetChildren } from "@/services/asset-service";
import { pushAppToast } from "@/store/app-toast-store";
import { useAssetSearchStore } from "@/stores/asset-search-store";
import { useAssetStore } from "@/stores/asset-store";
import { useBreakdownStop } from "@/stores/breakdown-stops-store";
import { useDiStore } from "@/stores/di-store";
import { useEquipmentTaxonomy } from "@/stores/equipment-taxonomy-store";
import { useWoStore } from "@/stores/wo-store";
import type { Asset } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

export const ASSET_SECTION_IDS = [
  "overview",
  "structure",
  "maintenance",
  "meters",
  "isolation",
  "spares",
  "documents",
  "criticality",
  "repeatFailures",
  "history",
] as const;
export type AssetSection = (typeof ASSET_SECTION_IDS)[number];

/** The section named by an address value; anything else is the overview. */
export function parseAssetSection(value: string | null): AssetSection {
  return ASSET_SECTION_IDS.find((id) => id === value) ?? "overview";
}

const SECTION_ICON: Record<AssetSection, typeof Info> = {
  overview: Info,
  structure: GitFork,
  maintenance: Wrench,
  meters: Gauge,
  isolation: Lock,
  spares: Package,
  documents: FileText,
  criticality: ShieldAlert,
  repeatFailures: Repeat,
  history: History,
};

interface AssetRecordProps {
  assetId: number;
  section: AssetSection;
  onSectionChange: (section: AssetSection) => void;
  /** Back to the registry. */
  onBack: () => void;
  /** Set when the record was opened from another screen: "Retour" replaces the registry button. */
  onBackToOrigin?: () => void;
  /** A linked asset (parent, component) opens its own record. */
  onOpenAsset: (assetId: number) => void;
}

export function AssetRecord({
  assetId,
  section,
  onSectionChange,
  onBack,
  onBackToOrigin,
  onOpenAsset,
}: AssetRecordProps) {
  const { t } = useTranslation("equipment");
  const { formatDate } = useFormatters();
  const runSearch = useAssetSearchStore((s) => s.runSearch);
  const openEditForm = useAssetStore((s) => s.openEditForm);
  const showEditForm = useAssetStore((s) => s.showEditForm);
  const transferRequestAssetId = useAssetStore((s) => s.transferRequestAssetId);
  const clearTransferRequest = useAssetStore((s) => s.clearTransferRequest);
  const openCreateWo = useWoStore((s) => s.openCreateForm);
  const openCreateDi = useDiStore((s) => s.openCreateForm);

  const [showDecommission, setShowDecommission] = useState(false);
  const [showCommercial, setShowCommercial] = useState(false);
  const [showRecommission, setShowRecommission] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);

  const load = useCallback(() => getAssetById(assetId), [assetId]);
  const { data: asset, error, loading, reload, setData } = useLoad<Asset>(load, String(assetId));

  // Active components of the asset, for the header capsule.
  const loadComponents = useCallback(async () => {
    const rows = await listAssetChildren(assetId);
    return rows.filter((r) => r.effective_to == null).length;
  }, [assetId]);
  const { data: componentCount } = useLoad<number>(
    loadComponents,
    `${assetId}:${asset?.updated_at ?? ""}`,
  );

  // The identity form is a separate dialog: refresh the record once it closes.
  const editWasOpen = useRef(false);
  useEffect(() => {
    if (editWasOpen.current && !showEditForm) void reload();
    editWasOpen.current = showEditForm;
  }, [showEditForm, reload]);

  // "Transférer" asked for from the edit form (the location is changed only here).
  useEffect(() => {
    if (asset && transferRequestAssetId === asset.id) {
      clearTransferRequest();
      setShowTransfer(true);
    }
  }, [asset, transferRequestAssetId, clearTransferRequest]);

  const onAssetChanged = useCallback(
    (next: Asset) => {
      setData(next);
      void runSearch();
    },
    [setData, runSearch],
  );

  const { catalog: taxonomy } = useEquipmentTaxonomy();
  const breakdownStop = useBreakdownStop(assetId);
  const warranty = warrantyState(asset?.warranty_expiry_date, new Date());
  // Retired = the status carries the `retired` tag in EQUIPMENT.STATUS.
  const retired = isRetiredStatus(taxonomy, asset?.status_code);

  const backButton = useMemo(
    () =>
      onBackToOrigin ? (
        <BackToOriginButton onClick={onBackToOrigin} />
      ) : (
        <Button variant="outline" className="shrink-0 gap-f8 rounded-full" onClick={onBack}>
          <ArrowLeft aria-hidden />
          {t("record.back")}
        </Button>
      ),
    [onBack, onBackToOrigin, t],
  );

  if (loading && !asset) {
    return (
      <div className={mfLayout.moduleRoot}>
        <LoadingState className="py-16" label={t("detail.loadingTitle")} />
      </div>
    );
  }

  if (error || !asset) {
    return (
      <div className={cn(mfLayout.moduleRoot, "gap-f13 p-f21")}>
        <div className="flex">{backButton}</div>
        <ErrorState
          title={t("registry.detail.loadError")}
          error={error}
          onRetry={() => void reload()}
          retrying={loading}
        />
      </div>
    );
  }

  const classification = [asset.class_name, asset.family_name].filter(Boolean).join(" · ");

  const sectionBody: Record<AssetSection, ReactNode> = {
    overview: <AssetOverviewTab asset={asset} onEditCommercial={() => setShowCommercial(true)} />,
    structure: (
      <AssetStructureTab
        asset={asset}
        onOpenAsset={onOpenAsset}
        onMoved={async () => {
          pushAppToast({
            title: t("moveComponent.done", { code: asset.asset_code }),
            variant: "success",
          });
          await reload();
          void runSearch();
        }}
      />
    ),
    maintenance: <AssetMaintenanceTab asset={asset} />,
    meters: <AssetMetersTab asset={asset} />,
    isolation: <AssetIsolationPointsTab asset={asset} />,
    spares: <AssetSparePartsTab asset={asset} />,
    documents: <AssetDocumentsTab asset={asset} />,
    criticality: <AssetCriticalityTab asset={asset} onAssetChanged={onAssetChanged} />,
    repeatFailures: <AssetRepeatFailureTab assetId={asset.id} />,
    history: <AssetHistoryView assetId={asset.id} />,
  };

  return (
    <div className={mfLayout.moduleRoot}>
      <header className="shrink-0 space-y-f8 border-b border-surface-border bg-surface-1 px-f21 py-f13">
        <div className="flex flex-wrap items-center justify-between gap-x-f13 gap-y-f8">
          <div className="flex min-w-0 flex-1 items-center gap-f13">
            {backButton}
            <h1 className="flex min-w-0 items-baseline gap-f8 text-title font-semibold tracking-tight text-text-primary">
              <span className="shrink-0 font-mono text-base text-text-muted">
                {asset.asset_code}
              </span>
              <span className="text-text-muted" aria-hidden>
                ·
              </span>
              <span className="min-w-0 break-words">{asset.asset_name}</span>
            </h1>
          </div>
          <div className={mfLayout.moduleHeaderActions}>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(mfLayout.toolbarIconButton, "rounded-full")}
                  aria-label={t("record.qr")}
                >
                  <QrCode aria-hidden />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-auto">
                <AssetQrCode asset={asset} />
              </PopoverContent>
            </Popover>
            <PermissionGate permission={P.DI_CREATE}>
              <Button
                className={mfLayout.primaryAction}
                disabled={retired}
                onClick={() => openCreateDi(undefined, assetToSearchResult(asset))}
              >
                <ClipboardList aria-hidden />
                {t("record.newDi")}
              </Button>
            </PermissionGate>
            <PermissionGate permission={P.OT_CREATE}>
              <Button
                variant="outline"
                className="h-f34 gap-f8 px-f13"
                disabled={retired}
                onClick={() => openCreateWo(undefined, assetToSearchResult(asset))}
              >
                <Wrench aria-hidden />
                {t("record.newWo")}
              </Button>
            </PermissionGate>
            {retired ? (
              <HelpHint label={t("record.retired")}>{t("detail.retiredHint")}</HelpHint>
            ) : null}
            <PermissionGate permission={P.EQ_MANAGE}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    className={mfLayout.toolbarIconButton}
                    aria-label={t("actions.more")}
                  >
                    <MoreHorizontal aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem className="gap-2" onSelect={() => openEditForm(asset)}>
                    <Pencil className="h-4 w-4" aria-hidden />
                    {t("editForm.button")}
                  </DropdownMenuItem>
                  {!retired ? (
                    <DropdownMenuItem className="gap-2" onSelect={() => setShowTransfer(true)}>
                      <ArrowRightLeft className="h-4 w-4" aria-hidden />
                      {t("transfer.action")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem className="gap-2" onSelect={() => setShowCommercial(true)}>
                    <Receipt className="h-4 w-4" aria-hidden />
                    {t("commercial.edit")}
                  </DropdownMenuItem>
                  {retired ? (
                    <DropdownMenuItem className="gap-2" onSelect={() => setShowRecommission(true)}>
                      <RotateCcw className="h-4 w-4" aria-hidden />
                      {t("recommission.action")}
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      className="gap-2 text-status-danger"
                      onSelect={() => setShowDecommission(true)}
                    >
                      <AlertTriangle className="h-4 w-4" aria-hidden />
                      {t("decommission.action")}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </PermissionGate>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-f21 gap-y-f8">
          <AssetStatusBadge
            code={asset.status_code}
            assetId={asset.id}
            showOrder={false}
            size="md"
          />
          {breakdownStop?.wo_code ? (
            <LinkedEntityBadge
              entity="work_order"
              code={breakdownStop.wo_code}
              entityId={breakdownStop.wo_id}
            />
          ) : null}
          {classification ? <StatusChip tone="neutral" icon={Tag} label={classification} /> : null}
          {asset.org_node_name ? (
            <StatusChip tone="neutral" icon={MapPin} label={asset.org_node_name} />
          ) : null}
          {componentCount ? (
            <button
              type="button"
              className="inline-flex rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onSectionChange("structure")}
            >
              <StatusChip
                tone="info"
                icon={Box}
                label={t("record.components", { count: componentCount })}
              />
            </button>
          ) : null}
          <span className="inline-flex items-center gap-f5">
            <CriticalityBadge criticality={asset.criticality_code} />
            {asset.criticality_to_review ? <CriticalityReviewMark /> : null}
            <HelpHint label={t("asset.criticality")}>{t("record.help.criticality")}</HelpHint>
          </span>
          <span className="inline-flex items-center gap-f5">
            <AssetHealthBadge assetId={asset.id} />
            <HelpHint label={t("health.title")}>{t("health.hint")}</HelpHint>
          </span>
          {warranty !== "none" ? (
            <StatusChip
              tone={WARRANTY_TONE[warranty]}
              label={t(`warranty.state.${warranty}`, {
                date: formatDate(asset.warranty_expiry_date ?? null),
              })}
            />
          ) : null}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={t("record.sections")}
          className="w-[13.5rem] shrink-0 space-y-f3 overflow-y-auto border-r border-surface-border p-f13"
        >
          {ASSET_SECTION_IDS.map((id) => {
            const Icon = SECTION_ICON[id];
            const active = id === section;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSectionChange(id)}
                className={cn(
                  "flex min-h-f34 w-full items-center gap-f8 rounded-control px-f13 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-surface-2 font-semibold text-text-primary"
                    : "text-text-secondary hover:bg-surface-2",
                )}
              >
                <Icon
                  className={cn(
                    "size-[17px] shrink-0",
                    active ? "text-primary" : "text-text-muted",
                  )}
                  aria-hidden
                />
                <span className="truncate">{t(`detail.tabs.${id}`)}</span>
              </button>
            );
          })}
        </nav>
        <section
          aria-labelledby="asset-section-title"
          className="min-w-0 flex-1 space-y-f13 overflow-y-auto p-f21"
        >
          <h2
            id="asset-section-title"
            className="text-xl font-semibold tracking-tight text-text-primary"
          >
            {t(`detail.tabs.${section}`)}
          </h2>
          {sectionBody[section]}
        </section>
      </div>

      <AssetDecommissionModal
        open={showDecommission}
        asset={asset}
        onClose={() => setShowDecommission(false)}
        onDecommissioned={(updated) => {
          setShowDecommission(false);
          onAssetChanged(updated);
        }}
      />
      <AssetRecommissionDialog
        open={showRecommission}
        asset={asset}
        onClose={() => setShowRecommission(false)}
        onRecommissioned={async (statusLabel) => {
          setShowRecommission(false);
          pushAppToast({
            title: t("recommission.done", { code: asset.asset_code, status: statusLabel }),
            variant: "success",
          });
          await reload();
          void runSearch();
        }}
      />
      <AssetTransferDialog
        open={showTransfer}
        asset={asset}
        onClose={() => setShowTransfer(false)}
        onTransferred={(updated) => {
          setShowTransfer(false);
          pushAppToast({
            title: t("transfer.done", {
              code: updated.asset_code,
              to: updated.org_node_name ?? "",
            }),
            variant: "success",
          });
          onAssetChanged(updated);
        }}
      />
      <AssetCommercialDialog
        open={showCommercial}
        asset={asset}
        onClose={() => setShowCommercial(false)}
        onSaved={(updated) => {
          setShowCommercial(false);
          onAssetChanged(updated);
        }}
      />
    </div>
  );
}
