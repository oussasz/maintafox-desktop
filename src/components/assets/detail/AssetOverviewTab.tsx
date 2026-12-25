/**
 * Overview tab of the asset record: identification, technical data and the technical
 * characteristics of its family, location and cost centre,
 * commercial / warranty data, reliability profile and the records linked to the asset.
 */

import { Activity, Building2, Cog, Receipt, Tag } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { PermissionGate } from "@/components/PermissionGate";
import { AssetBindingSummary } from "@/components/assets/AssetBindingSummary";
import { AssetCharacteristicsCard } from "@/components/assets/detail/AssetCharacteristicsCard";
import { useAssetRamFigures } from "@/components/assets/detail/use-asset-ram-figures";
import {
  WARRANTY_TONE,
  warrantyDaysLeft,
  warrantyState,
} from "@/components/assets/detail/warranty";
import { DetailFieldRow, DetailSectionCard } from "@/components/detail";
import { useFleetKpiText } from "@/components/reliability/use-fleet-kpi-text";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { listLinks } from "@/lib/list-links";
import { useAssetStore } from "@/stores/asset-store";
import type { Asset } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

interface AssetOverviewTabProps {
  asset: Asset;
  onEditCommercial: () => void;
}

export function AssetOverviewTab({ asset, onEditCommercial }: AssetOverviewTabProps) {
  const { t } = useTranslation("equipment");
  const { formatDate, formatCurrency, formatDecimal, formatNumber } = useFormatters();
  const navigate = useNavigate();
  const ram = useAssetRamFigures(asset.id);
  const fleetText = useFleetKpiText();
  const openEditForm = useAssetStore((s) => s.openEditForm);
  const observed = ram.data?.observed ?? null;
  // Observed under 90 days: the figure's place says when it will be available.
  const pending =
    ram.data && !ram.data.window_too_short && observed?.too_short
      ? fleetText.availableFrom(observed.rates_available_from)
      : null;
  const today = new Date();
  const warranty = warrantyState(asset.warranty_expiry_date, today);
  const daysLeft = warrantyDaysLeft(asset.warranty_expiry_date, today);
  const ownCostCenter = asset.cost_center_code ?? null;
  const effectiveCostCenter = ownCostCenter ?? asset.org_cost_center_code ?? null;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <DetailSectionCard title={t("form.classification.title")} icon={Tag}>
        <DetailFieldRow label={t("detail.fields.code")} value={asset.asset_code} mono />
        <DetailFieldRow label={t("detail.fields.class")} value={asset.class_name} />
        <DetailFieldRow label={t("detail.fields.family")} value={asset.family_name} />
        <DetailFieldRow label={t("detail.fields.subfamily")} value={asset.subfamily_name} />
        <DetailFieldRow
          label={t("detail.fields.maintainableBoundary")}
          value={asset.maintainable_boundary ? t("detail.yes") : t("detail.no")}
        />
      </DetailSectionCard>

      <DetailSectionCard title={t("detail.sections.technical")} icon={Cog}>
        <DetailFieldRow label={t("detail.fields.manufacturer")} value={asset.manufacturer} />
        <DetailFieldRow label={t("detail.fields.model")} value={asset.model} />
        <DetailFieldRow label={t("detail.fields.serialNumber")} value={asset.serial_number} mono />
        <DetailFieldRow
          label={t("detail.fields.commissioningDate")}
          value={asset.commissioned_at ? formatDate(asset.commissioned_at) : null}
        />
        {asset.decommissioned_at ? (
          <DetailFieldRow
            label={t("detail.fields.decommissionedAt")}
            value={formatDate(asset.decommissioned_at)}
          />
        ) : null}
      </DetailSectionCard>

      <AssetCharacteristicsCard assetId={asset.id} />

      <DetailSectionCard title={t("detail.sections.location")} icon={Building2}>
        <DetailFieldRow label={t("detail.fields.site")} value={asset.org_node_name} />
        <DetailFieldRow label={t("commercial.costCenter")}>
          {effectiveCostCenter ? (
            <span className="text-right">
              <span className="font-mono text-xs">{effectiveCostCenter}</span>
              <span className="block text-[11px] text-text-muted">
                {ownCostCenter
                  ? t("commercial.costCenterOwn")
                  : t("commercial.costCenterInherited")}
              </span>
            </span>
          ) : (
            <span className="text-text-muted">{t("commercial.costCenterNone")}</span>
          )}
        </DetailFieldRow>
      </DetailSectionCard>

      <DetailSectionCard title={t("commercial.title")} icon={Receipt}>
        <DetailFieldRow
          label={t("commercial.purchaseDate")}
          value={asset.purchase_date ? formatDate(asset.purchase_date) : null}
        />
        <DetailFieldRow label={t("commercial.warrantyExpiry")}>
          {warranty === "none" ? (
            <span>—</span>
          ) : (
            <span className="flex flex-col items-end gap-0.5">
              <span>{formatDate(asset.warranty_expiry_date ?? null)}</span>
              <StatusChip
                tone={WARRANTY_TONE[warranty]}
                label={
                  warranty === "expired"
                    ? t("warranty.expiredShort")
                    : t("warranty.daysLeft", { count: daysLeft ?? 0 })
                }
              />
            </span>
          )}
        </DetailFieldRow>
        <DetailFieldRow
          label={t("commercial.replacementValue")}
          value={asset.replacement_value != null ? formatCurrency(asset.replacement_value) : null}
        />
        {asset.notes ? (
          <p className="whitespace-pre-wrap rounded-tile bg-surface-2 p-2 text-xs">{asset.notes}</p>
        ) : null}
        <PermissionGate permission={P.EQ_MANAGE}>
          <div className="flex justify-end pt-1">
            <Button variant="outline" className="gap-1.5" onClick={onEditCommercial}>
              <Receipt aria-hidden />
              {t("commercial.edit")}
            </Button>
          </div>
        </PermissionGate>
      </DetailSectionCard>

      <DetailSectionCard title={t("rams.title")} icon={Activity}>
        <DetailFieldRow
          label={t("rams.schedule")}
          value={asset.rams_schedule_reference_value_name ?? t("rams.scheduleNone")}
        />
        <DetailFieldRow
          label={t("rams.utilization")}
          value={
            Number.isFinite(asset.rams_utilization_factor)
              ? formatDecimal(asset.rams_utilization_factor, 2)
              : null
          }
        />
        {/* Same calculation and period as the RAMS screen (one source of the failure figures). */}
        {ram.allowed ? (
          <>
            <DetailFieldRow
              label={t("rams.failures", { months: ram.months })}
              value={ram.data ? formatNumber(ram.data.failures) : "—"}
            />
            <DetailFieldRow
              label={t("rams.mtbf")}
              value={
                ram.data?.mtbf_hours != null
                  ? `${formatNumber(Math.round(ram.data.mtbf_hours))} ${t("rams.hoursUnit")}`
                  : (pending ?? "—")
              }
            />
            <DetailFieldRow
              label={t("rams.mttr")}
              value={
                ram.data?.mttr_hours != null
                  ? `${formatNumber(Math.round(ram.data.mttr_hours * 10) / 10)} ${t("rams.hoursUnit")}`
                  : (pending ?? "—")
              }
            />
            {ram.data?.window_too_short ? (
              <p className="text-xs text-text-muted">{t("rams.tooShort")}</p>
            ) : ram.data && ram.data.failures === 0 ? (
              <p className="text-xs text-text-muted">{t("rams.noMtbf")}</p>
            ) : null}
            {ram.data && observed && (observed.since != null || ram.data.failures > 0) ? (
              <p className="text-xs text-text-muted">
                {fleetText
                  .assetNotes(observed, ram.data.failures)
                  .filter((x) => x !== pending)
                  .join(" · ")}
              </p>
            ) : null}
            {observed?.since != null && observed.commissioning_missing ? (
              <div className="flex flex-wrap items-center gap-f5 text-xs text-text-muted">
                <span>{t("rams.commissioningMissing")}</span>
                <PermissionGate permission={P.EQ_MANAGE}>
                  <Button
                    variant="link"
                    size="compact"
                    className="px-0"
                    onClick={() => openEditForm(asset)}
                  >
                    {t("rams.commissioningFill")}
                  </Button>
                </PermissionGate>
              </div>
            ) : null}
            <div className="flex justify-end pt-1">
              <Button
                variant="outline"
                className="gap-1.5"
                onClick={() => void navigate(listLinks.ramsAsset(asset.id))}
              >
                <Activity aria-hidden />
                {t("rams.open")}
              </Button>
            </div>
          </>
        ) : null}
        <p className="text-xs text-text-muted">{t("rams.hint")}</p>
      </DetailSectionCard>

      <div className="lg:col-span-2">
        <AssetBindingSummary assetId={asset.id} />
      </div>
    </div>
  );
}
