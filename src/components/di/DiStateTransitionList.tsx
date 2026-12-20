/**
 * Read-only list of rows from `di_state_transition_log` (formal state machine audit).
 */

import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { diStatusToI18nKey } from "@/components/di/status-meta";
import { EmptyState } from "@/components/ui/empty-state";
import { formatPersonLabel } from "@/lib/display";
import { intlLocaleForLanguage } from "@/utils/format-date";
import { formatDateTime as formatLocalDateTime } from "@/utils/formatters";
import type { DiTransitionRow } from "@shared/ipc-types";

interface DiStateTransitionListProps {
  transitions: DiTransitionRow[];
}

export function DiStateTransitionList({ transitions }: DiStateTransitionListProps) {
  const { t, i18n } = useTranslation("di");
  const locale = intlLocaleForLanguage(i18n.language);

  const columns = useMemo<ColumnDef<DiTransitionRow>[]>(
    () => [
      {
        id: "at",
        header: t("stateLog.at"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row: { original: row } }) => (
          <span className="tabular-nums">{formatLocalDateTime(row.acted_at, locale)}</span>
        ),
      },
      {
        id: "from",
        header: t("stateLog.from"),
        enableSorting: false,
        cell: ({ row: { original: row } }) =>
          row.from_status === "none"
            ? t("stateLog.actionLabel.none")
            : t(`status.${diStatusToI18nKey(row.from_status)}` as "status.new"),
      },
      {
        id: "to",
        header: t("stateLog.to"),
        enableSorting: false,
        cell: ({ row: { original: row } }) =>
          t(`status.${diStatusToI18nKey(row.to_status)}` as "status.new"),
      },
      {
        id: "action",
        header: t("stateLog.action"),
        enableSorting: false,
        cell: ({ row: { original: row } }) =>
          t(`stateLog.actionLabel.${row.action}` as "stateLog.actionLabel.convert", {
            defaultValue: t("stateLog.unknownAction", { action: row.action }),
          }),
      },
      {
        id: "actor",
        header: t("stateLog.actor"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[8rem]" },
        cell: ({ row: { original: row } }) => {
          const actor =
            row.actor_id != null
              ? formatPersonLabel(row.actor_display_name)
              : t("auditTimeline.actorSystem");
          return (
            <span className="text-text-secondary" title={actor}>
              {actor}
            </span>
          );
        },
      },
    ],
    [t, locale],
  );

  if (transitions.length === 0) return <EmptyState title={t("stateLog.empty")} />;

  return (
    <DataTable
      columns={columns}
      data={transitions}
      density="compact"
      paginated={false}
      scrollLabel={t("detail.tabs.stateLog")}
      storageKey="di-state-transition-log"
    />
  );
}
