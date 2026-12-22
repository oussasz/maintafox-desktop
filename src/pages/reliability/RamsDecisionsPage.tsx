/**
 * Reliability (RAMS) — "Décisions": every maintenance decision of the studies (new PM interval,
 * one-off or modification work order), one row each, with its status (proposed → approved →
 * applied). A row opens its study on the Décisions tab, where it is approved, refused or applied
 * (four-eyes rules stay there, in one place).
 */
import type { ColumnDef } from "@tanstack/react-table";
import { ClipboardCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { DataTable } from "@/components/data/DataTable";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import type { SmartFilterDef } from "@/components/filters/smart-filter-types";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { RAMS_PATH } from "@/components/reliability/rams-nav";
import { ErrorState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { RELIABILITY_DECISION_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import {
  type ReliabilityStudy,
  type StudyDecision,
  listReliabilityStudies,
  listReliabilityStudyDecisions,
} from "@/services/reliability-study-service";

const STATUSES = ["proposed", "approved", "applied", "rejected", "withdrawn"] as const;
const KINDS = ["pm_interval", "one_off_wo", "modification_wo"] as const;

interface DecisionRow extends StudyDecision {
  study_title: string;
}

export function RamsDecisionsPage() {
  const { t } = useTranslation("reliability");
  const { formatDate, formatNumber } = useFormatters();
  const navigate = useNavigate();
  const [rows, setRows] = useState<DecisionRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const studies: ReliabilityStudy[] = await listReliabilityStudies(true);
      const lists = await Promise.all(
        studies
          .filter((s) => s.decision_count > 0)
          .map(async (s) =>
            (await listReliabilityStudyDecisions(s.id)).map((d) => ({
              ...d,
              study_title: s.title,
            })),
          ),
      );
      setRows(lists.flat().sort((a, b) => b.proposed_at.localeCompare(a.proposed_at)));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return (rows ?? [])
      .filter((d) => status == null || d.status === status)
      .filter((d) => kind == null || d.action_kind === kind)
      .filter(
        (d) =>
          needle === "" ||
          [d.title, d.study_title, d.asset_code ?? "", d.pm_plan_code ?? "", d.wo_type_code ?? ""]
            .join(" ")
            .toLocaleLowerCase()
            .includes(needle),
      );
  }, [rows, query, status, kind]);

  const pending = (rows ?? []).filter((d) => d.status === "proposed").length;

  const filters: SmartFilterDef[] = [
    {
      id: "status",
      kind: "select",
      label: t("rams.decisionsPage.status"),
      options: STATUSES.map((s) => ({ value: s, label: t(`rams.decisions.status.${s}`) })),
      value: status,
      onChange: setStatus,
    },
    {
      id: "kind",
      kind: "select",
      label: t("rams.decisionsPage.kind"),
      options: KINDS.map((k) => ({ value: k, label: t(`rams.decisionsPage.kinds.${k}`) })),
      value: kind,
      onChange: setKind,
    },
  ];

  // Narrower than a 1536 px window the "who" column goes (the study opens on the same people).
  const wide = useMediaQuery("(min-width: 1536px)");
  const columns: ColumnDef<DecisionRow>[] = useMemo(
    () => [
      {
        accessorKey: "title",
        header: t("rams.decisionsPage.colDecision"),
        meta: { grow: true, growMinClass: "min-w-[12rem]" },
        cell: ({ row }) => (
          <span
            className="line-clamp-2 whitespace-normal break-words font-medium"
            title={row.original.title}
          >
            {row.original.title}
          </span>
        ),
      },
      {
        accessorKey: "study_title",
        header: t("rams.decisionsPage.colStudy"),
        cell: ({ row }) => (
          <span
            className="line-clamp-2 min-w-[8rem] max-w-[14rem] whitespace-normal break-words text-text-secondary"
            title={row.original.study_title}
          >
            {row.original.study_title}
          </span>
        ),
      },
      {
        id: "target",
        accessorFn: (d) => d.pm_plan_code ?? d.wo_type_code ?? d.asset_code ?? "",
        header: t("rams.decisionsPage.colTarget"),
        cell: ({ row }) => {
          const d = row.original;
          return (
            <span className="text-sm">
              <span className="text-text-secondary">
                {t(`rams.decisionsPage.kinds.${d.action_kind}`, { defaultValue: d.action_kind })}
              </span>
              {d.pm_plan_code || d.asset_code ? (
                <span className="ms-1.5 font-mono text-xs">{d.pm_plan_code ?? d.asset_code}</span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: "change",
        accessorFn: (d) => d.proposed_interval_hours ?? 0,
        header: t("rams.decisionsPage.colChange"),
        cell: ({ row }) => {
          const d = row.original;
          if (d.proposed_trigger_interval_value != null && d.proposed_trigger_interval_unit) {
            return `${formatNumber(d.proposed_trigger_interval_value)} ${d.proposed_trigger_interval_unit}`;
          }
          return d.proposed_interval_hours != null
            ? `${formatNumber(Math.round(d.proposed_interval_hours))} h`
            : "—";
        },
      },
      {
        accessorKey: "status",
        header: t("rams.decisionsPage.status"),
        cell: ({ row }) => (
          <StatusChip
            tone={toneOf(RELIABILITY_DECISION_STATUS_TONE, row.original.status)}
            flow="decision"
            code={row.original.status}
            label={t(`rams.decisions.status.${row.original.status}`, {
              defaultValue: row.original.status,
            })}
          />
        ),
      },
      {
        id: "people",
        accessorFn: (d) => d.proposed_by_name ?? "",
        header: t("rams.decisionsPage.colPeople"),
        cell: ({ row }) => {
          const people = `${row.original.proposed_by_name ?? "—"}${
            row.original.decided_by_name ? ` → ${row.original.decided_by_name}` : ""
          }`;
          return (
            <span
              className="line-clamp-2 min-w-[7rem] max-w-[12rem] whitespace-normal break-words text-xs text-text-secondary"
              title={people}
            >
              {people}
            </span>
          );
        },
      },
      {
        accessorKey: "proposed_at",
        header: t("rams.decisionsPage.colDate"),
        cell: ({ row }) => formatDate(row.original.proposed_at),
      },
    ],
    [t, formatDate, formatNumber],
  );
  const shownColumns = useMemo(
    () => (wide ? columns : columns.filter((c) => !("id" in c && c.id === "people"))),
    [columns, wide],
  );

  return (
    <ModulePageShell
      icon={ClipboardCheck}
      title={t("rams.nav.decisions")}
      count={rows == null ? null : shown.length}
      {...(pending > 0 ? { countLabel: t("rams.decisionsPage.pending", { count: pending }) } : {})}
      actions={<RefreshButton onRefresh={() => void load()} loading={loading} />}
      filterBar={
        <SmartFilterBar
          searchPlaceholder={t("rams.decisionsPage.searchPlaceholder")}
          searchValue={searchInput}
          onSearchInputChange={setSearchInput}
          onSearchChange={setQuery}
          filters={filters}
          resultCount={rows == null ? null : shown.length}
          onReset={() => {
            setSearchInput("");
            setQuery("");
            setStatus(null);
            setKind(null);
          }}
        />
      }
    >
      {error != null && rows == null ? (
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      ) : (
        <DataTable
          columns={shownColumns}
          data={shown}
          isLoading={rows == null}
          pageSize={20}
          density="compact"
          onRowClick={(d) => navigate(RAMS_PATH.study(d.study_id, "decisions"))}
          emptyMessage={t("rams.decisionsPage.empty")}
        />
      )}
    </ModulePageShell>
  );
}
