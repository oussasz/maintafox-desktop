/**
 * Lifecycle status chip for equipment — shared by list, detail and org views.
 * Tone from the status's availability tag in EQUIPMENT.STATUS; label translated for the
 * Maintafox values, else the reference label (`asset-tones`). With `assetId`, a machine a breakdown
 * order keeps stopped reads "Arrêté (panne)" with that order, whatever the status of its record.
 */

import { useTranslation } from "react-i18next";

import { findStatus, statusLabelKey, statusTone } from "@/components/assets/asset-tones";
import { StatusChip } from "@/components/ui/status-chip";
import { useBreakdownStop } from "@/stores/breakdown-stops-store";
import { useEquipmentTaxonomy } from "@/stores/equipment-taxonomy-store";

interface AssetStatusBadgeProps {
  code: string;
  /** The equipment, to say when a breakdown keeps it stopped. */
  assetId?: number;
  /** The breakdown order beside the chip (default); false where it is shown as a link. */
  showOrder?: boolean;
  /** Larger chip for the detail header. */
  size?: "sm" | "md";
  /** Tooltip, e.g. the field name where the chip stands without a label. */
  title?: string;
}

export function AssetStatusBadge({
  code,
  assetId,
  showOrder = true,
  size = "sm",
  title,
}: AssetStatusBadgeProps) {
  const { t } = useTranslation("equipment");
  const { catalog } = useEquipmentTaxonomy();
  const stop = useBreakdownStop(assetId);
  const key = statusLabelKey(code);
  const option = findStatus(catalog, code);
  // Until the list arrives (or if it cannot be read) the code stays readable as entered.
  const label = key ? t(key as never) : (option?.label ?? code);
  if (stop) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-f8" data-testid="breakdown-stop">
        <StatusChip
          label={t("breakdownStop.label")}
          tone="danger"
          kind="equipment"
          size={size}
          title={t("breakdownStop.recordStatus", { status: label })}
        />
        {showOrder && stop.wo_code ? (
          <span className="font-mono text-xs text-text-muted">{stop.wo_code}</span>
        ) : null}
      </span>
    );
  }
  return (
    <StatusChip
      label={label}
      tone={statusTone(catalog, code)}
      kind="equipment"
      size={size}
      title={title}
    />
  );
}
