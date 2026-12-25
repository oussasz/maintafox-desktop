import type { ColumnDef } from "@tanstack/react-table";
import { MoreHorizontal } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useFormatters } from "@/hooks/use-formatters";
import type { PmOccurrenceRow } from "@/services/pm-service";
import { P } from "@shared/rbac/permissions.generated";

import { PmWorkOrderCell } from "./PmWorkOrderCell";
import { PmAssetCell, PmDueLabel, PmOccurrenceStatus } from "./pm-cells";
import { allowedOccurrenceTargets } from "./pm-labels";
import { canLogExecution, pmDueDay } from "./pm-model";

interface PmDueQueueViewProps {
  occurrences: PmOccurrenceRow[];
  loading: boolean;
  onOpenPlan: (planId: number) => void;
  onTransition: (occurrence: PmOccurrenceRow) => void;
  onExecute: (occurrence: PmOccurrenceRow) => void;
  /** "Créer l'ordre de travail": creates it and opens it. */
  onCreateWorkOrder: (occurrence: PmOccurrenceRow) => void;
  saving?: boolean;
}

export function PmDueQueueView({
  occurrences,
  loading,
  onOpenPlan,
  onTransition,
  onExecute,
  onCreateWorkOrder,
  saving = false,
}: PmDueQueueViewProps) {
  const { t } = useTranslation("pm");
  const { formatDate, formatNumber } = useFormatters();

  const columns: ColumnDef<PmOccurrenceRow>[] = useMemo(
    () => [
      {
        id: "due",
        accessorFn: (o) => o.due_at ?? "",
        header: t("table.due"),
        cell: ({ row }) => <PmDueLabel occurrence={row.original} flagOverdue />,
      },
      {
        id: "plan",
        accessorFn: (o) => o.plan_code ?? "",
        header: t("table.plan"),
        meta: { grow: true, growMinClass: "min-w-[11rem]" },
        cell: ({ row }) => (
          <button
            type="button"
            className="block min-h-f34 max-w-full truncate text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            aria-label={t("actions.openPlan")}
            title={row.original.plan_title ?? undefined}
            onClick={(e) => {
              e.stopPropagation();
              onOpenPlan(row.original.pm_plan_id);
            }}
          >
            <span className="font-mono text-xs">{row.original.plan_code}</span>
            <span className="ms-f8 text-xs text-text-muted">{row.original.plan_title}</span>
          </button>
        ),
      },
      {
        id: "asset",
        accessorFn: (o) => o.asset_code ?? "",
        header: t("table.asset"),
        cell: ({ row }) => (
          <PmAssetCell code={row.original.asset_code} name={row.original.asset_name} clip />
        ),
      },
      {
        id: "strategy",
        accessorFn: (o) => o.strategy_type ?? "",
        header: t("table.strategy"),
        // The plan's detail carries it: on a narrow window the row action stays in view instead.
        meta: { className: "max-[1399px]:hidden" },
        cell: ({ row }) =>
          row.original.strategy_type
            ? t(`strategy.${row.original.strategy_type}`, {
                defaultValue: row.original.strategy_type,
              })
            : t("labels.none"),
      },
      {
        accessorKey: "status",
        header: t("table.status"),
        cell: ({ row }) => <PmOccurrenceStatus occurrence={row.original} hideOverdue />,
      },
      {
        id: "wo",
        accessorFn: (o) => o.linked_work_order_code ?? "",
        header: t("table.workOrder"),
        cell: ({ row }) => (
          <PmWorkOrderCell occurrence={row.original} saving={saving} onCreate={onCreateWorkOrder} />
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("table.actions")}</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const occ = row.original;
          const hasTargets = allowedOccurrenceTargets(occ.status).length > 0;
          return (
            <div
              className="flex items-center justify-end gap-f8"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <PermissionGate permission={P.PM_EDIT}>
                {canLogExecution(occ) ? (
                  <Button size="sm" variant="secondary" onClick={() => onExecute(occ)}>
                    {t("actions.logExecution")}
                  </Button>
                ) : null}
                {hasTargets ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("actions.dueMenu", {
                          code: [
                            occ.plan_code,
                            occ.asset_code,
                            occ.due_at
                              ? formatDate(pmDueDay(occ.due_at))
                              : occ.due_meter_value != null
                                ? t("labels.dueAtReading", {
                                    value: formatNumber(occ.due_meter_value),
                                  })
                                : null,
                          ]
                            .filter(Boolean)
                            .join(", "),
                        })}
                      >
                        <MoreHorizontal aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => onTransition(occ)}>
                        {t("actions.transitionOccurrence")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </PermissionGate>
            </div>
          );
        },
      },
    ],
    [t, formatDate, formatNumber, onOpenPlan, onTransition, onExecute, onCreateWorkOrder, saving],
  );

  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      <DataTable
        columns={columns}
        data={occurrences}
        isLoading={loading}
        density="compact"
        emptyMessage={t("empty.noDue")}
        onRowClick={(row) => onOpenPlan(row.pm_plan_id)}
      />
    </div>
  );
}
