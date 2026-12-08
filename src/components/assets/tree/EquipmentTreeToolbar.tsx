/**
 * Expand All / Collapse All controls for the equipment list tree.
 */

import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";

type EquipmentTreeToolbarProps = {
  onExpandAll: () => void;
  onCollapseAll: () => void;
  disabled?: boolean;
};

export function EquipmentTreeToolbar({
  onExpandAll,
  onCollapseAll,
  disabled = false,
}: EquipmentTreeToolbarProps) {
  const { t } = useTranslation("equipment");

  return (
    <div className="flex items-center gap-f8 px-f13 py-f8 border-b border-surface-border bg-surface-0">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5 text-xs"
        disabled={disabled}
        onClick={onExpandAll}
      >
        <ChevronsUpDown aria-hidden />
        {t("tree.expandAll")}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5 text-xs"
        disabled={disabled}
        onClick={onCollapseAll}
      >
        <ChevronsDownUp aria-hidden />
        {t("tree.collapseAll")}
      </Button>
    </div>
  );
}
