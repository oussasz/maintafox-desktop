/**
 * Maintenance cost history per asset against its replacement asset value (RAV): lifetime and
 * 12-month cost, split by category, corrective vs preventive, the mean cost of a corrective OT
 * (failure cost used by RAMS cost-based intervals) and the SMRP cost/RAV ratio. An asset whose
 * lifetime maintenance cost has reached its replacement value is flagged for a repair-or-replace
 * review. Figures are the settled costs of closed OTs (`finance::asset_costs`).
 */
import type { ColumnDef } from "@tanstack/react-table";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { DataTable } from "@/components/data/DataTable";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { useFinanceCatalogs } from "@/components/finance/use-finance-catalogs";
import { KpiTile } from "@/components/metrics/KpiTile";
import { ExportCsvButton } from "@/components/ui/ExportCsvButton";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { mfEntityForm, mfLayout } from "@/design-system/tokens";
import { mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import {
  type AssetCostHistory,
  type AssetCostRow,
  listAssetCostHistory,
} from "@/services/finance-cost-service";
import { P } from "@shared/rbac/permissions.generated";

/** One line of the per-line table: a cost centre, or the closing total. */
interface BreakdownRow {
  key: string;
  total: boolean;
  line: string;
  life: number;
  m12: number;
  corr: number;
  prev: number;
}

export interface AssetCostPanelProps {
  reloadToken?: number;
}

export function AssetCostPanel({ reloadToken = 0 }: AssetCostPanelProps) {
  const { t } = useTranslation("budget");
  const { formatCurrency, formatPercent: percent, formatDate } = useFormatters();
  // A ratio rounded to one decimal would read "0 %" for a real cost: say it is under 0,1 %.
  const formatPercent = useCallback(
    (v: number) => (v > 0 && v < 0.05 ? `< ${percent(0.1)}` : percent(v)),
    [percent],
  );
  const { categoryLabel } = useFinanceCatalogs();
  // The settled search text (the filter bar waits for typing to pause before it reports).
  const [search, setSearch] = useState("");
  const [centre, setCentre] = useState("");
  const [data, setData] = useState<AssetCostHistory | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await listAssetCostHistory({ search: search.trim() || null, limit: 500 }));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [search]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken forces a refresh
  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  const currency = data?.currency_code ?? undefined;
  const money = useCallback(
    (v: number | null) => (v == null ? "—" : formatCurrency(v, currency)),
    [formatCurrency, currency],
  );

  const centres = useMemo(
    () =>
      [
        ...new Set(
          (data?.rows ?? []).map((r) => r.cost_center_code).filter((c): c is string => !!c),
        ),
      ].sort(),
    [data],
  );
  // A centre that a new search no longer returns must not leave an empty, unexplained table.
  const activeCentre = centres.includes(centre) ? centre : "";
  const rows = useMemo(
    () => (data?.rows ?? []).filter((r) => !activeCentre || r.cost_center_code === activeCentre),
    [data, activeCentre],
  );
  // Cost per production line (cost centre of the equipment) and per work type, from the same rows.
  const byCentre = useMemo(() => {
    const acc = new Map<string, { life: number; m12: number; corr: number; prev: number }>();
    for (const r of rows) {
      const key = r.cost_center_code ?? "";
      const e = acc.get(key) ?? { life: 0, m12: 0, corr: 0, prev: 0 };
      e.life += r.lifetime_cost;
      e.m12 += r.cost_12m;
      e.corr += r.corrective_cost;
      e.prev += r.preventive_cost;
      acc.set(key, e);
    }
    return [...acc.entries()].sort((a, b) => b[1].life - a[1].life);
  }, [rows]);
  const totals = useMemo(
    () =>
      rows.reduce(
        (a, r) => ({
          life: a.life + r.lifetime_cost,
          m12: a.m12 + r.cost_12m,
          corr: a.corr + r.corrective_cost,
          prev: a.prev + r.preventive_cost,
        }),
        { life: 0, m12: 0, corr: 0, prev: 0 },
      ),
    [rows],
  );
  const exportHeader = useMemo(
    () => [
      t("assets.col.asset"),
      t("assets.export.name"),
      t("assets.export.line"),
      t("assets.col.rav"),
      t("assets.col.lifetime"),
      t("assets.col.cost12m"),
      t("assets.col.corrective"),
      t("assets.export.preventive"),
      t("assets.export.other"),
      t("assets.col.lastClosed"),
    ],
    [t],
  );
  const getExportRows = useCallback(
    () =>
      rows.map((r) => [
        r.equipment_code,
        r.equipment_name,
        r.cost_center_code ?? "",
        r.replacement_value,
        r.lifetime_cost,
        r.cost_12m,
        r.corrective_cost,
        r.preventive_cost,
        Math.max(0, r.lifetime_cost - r.corrective_cost - r.preventive_cost),
        r.last_closed_at ? formatDate(r.last_closed_at) : "",
      ]),
    [rows, formatDate],
  );

  const breakdownRows = useMemo<BreakdownRow[]>(
    () => [
      ...byCentre.map(([code, v]) => ({
        key: code || "none",
        total: false,
        line: code || t("assets.breakdown.noLine"),
        life: v.life,
        m12: v.m12,
        corr: v.corr,
        prev: v.prev,
      })),
      {
        key: "total",
        total: true,
        line: t("assets.breakdown.total"),
        life: totals.life,
        m12: totals.m12,
        corr: totals.corr,
        prev: totals.prev,
      },
    ],
    [byCentre, totals, t],
  );
  const breakdownColumns = useMemo<ColumnDef<BreakdownRow>[]>(() => {
    const amount = (get: (r: BreakdownRow) => number) => ({
      enableSorting: false,
      meta: { className: "text-end" },
      cell: ({ row }: { row: { original: BreakdownRow } }) => (
        <span className={cn("font-mono tabular-nums", row.original.total && "font-semibold")}>
          {money(get(row.original))}
        </span>
      ),
    });
    return [
      {
        id: "line",
        header: t("assets.breakdown.line"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[9rem]" },
        cell: ({ row }) => (
          <span className={cn(row.original.total && "font-semibold")} title={row.original.line}>
            {row.original.line}
          </span>
        ),
      },
      { id: "life", header: t("assets.col.lifetime"), ...amount((r) => r.life) },
      { id: "m12", header: t("assets.col.cost12m"), ...amount((r) => r.m12) },
      { id: "corr", header: t("assets.col.corrective"), ...amount((r) => r.corr) },
      { id: "prev", header: t("assets.export.preventive"), ...amount((r) => r.prev) },
      {
        id: "other",
        header: t("assets.export.other"),
        ...amount((r) => Math.max(0, r.life - r.corr - r.prev)),
      },
    ];
  }, [t, money]);

  const columns = useMemo<ColumnDef<AssetCostRow>[]>(
    () => [
      {
        id: "asset",
        header: t("assets.col.asset"),
        meta: { frozen: true },
        accessorFn: (r) => `${r.equipment_code} ${r.equipment_name}`,
        cell: ({ row }) => (
          <div className="min-w-0">
            <LinkedEntityBadge
              entity="asset"
              code={row.original.equipment_code}
              entityId={row.original.equipment_id}
              title={row.original.equipment_name}
            />
            <div className="truncate text-xs text-text-muted">{row.original.equipment_name}</div>
          </div>
        ),
      },
      {
        id: "rav",
        header: t("assets.col.rav"),
        meta: { className: "text-end" },
        accessorFn: (r) => r.replacement_value ?? -1,
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{money(row.original.replacement_value)}</span>
        ),
      },
      {
        id: "lifetime",
        header: t("assets.col.lifetime"),
        meta: { className: "text-end" },
        accessorFn: (r) => r.lifetime_cost,
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div>
              <div className="font-mono tabular-nums">{money(r.lifetime_cost)}</div>
              {/* The three parts wrap between each other, never inside one, so the column does not
                  push the table sideways. */}
              <div className="ms-auto min-w-[12rem] max-w-[20rem] whitespace-normal text-xs text-text-muted">
                {(
                  [
                    ["labor", r.lifetime_labor],
                    ["parts", r.lifetime_parts],
                    ["services", r.lifetime_services],
                  ] as const
                ).map(([code, amount], i) => (
                  <Fragment key={code}>
                    {i > 0 ? " · " : null}
                    <span className="whitespace-nowrap">{`${categoryLabel(code)} ${money(amount)}`}</span>
                  </Fragment>
                ))}
              </div>
            </div>
          );
        },
      },
      {
        id: "lifetimeRav",
        header: t("assets.col.lifetimeRav"),
        meta: { className: "text-end" },
        accessorFn: (r) => r.lifetime_to_rav_pct ?? -1,
        cell: ({ row }) => {
          const v = row.original.lifetime_to_rav_pct;
          if (v == null) return <span className="text-text-muted">—</span>;
          return (
            <div className="flex items-center justify-end gap-f8">
              {v >= 100 ? <StatusChip tone="danger" label={t("assets.replaceReview")} /> : null}
              <span className={cn("font-mono tabular-nums", v >= 100 && mfTone.danger.text)}>
                {formatPercent(v)}
              </span>
            </div>
          );
        },
      },
      {
        id: "cost12m",
        header: t("assets.col.cost12m"),
        meta: { className: "text-end" },
        accessorFn: (r) => r.cost_12m,
        cell: ({ row }) => (
          <div>
            <div className="font-mono tabular-nums">{money(row.original.cost_12m)}</div>
            <div className="text-xs text-text-muted">
              {row.original.cost_12m_to_rav_pct == null
                ? t("assets.noRav")
                : t("assets.ofRav", { pct: formatPercent(row.original.cost_12m_to_rav_pct) })}
            </div>
          </div>
        ),
      },
      {
        id: "corrective",
        header: t("assets.col.corrective"),
        meta: { className: "text-end" },
        accessorFn: (r) => r.corrective_cost,
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div>
              <div className="font-mono tabular-nums">{money(r.corrective_cost)}</div>
              <div className="text-xs text-text-muted">
                {t("assets.correctiveCount", {
                  count: r.corrective_work_orders,
                  avg: money(r.avg_corrective_cost),
                })}
              </div>
            </div>
          );
        },
      },
      {
        id: "years",
        header: t("assets.col.years"),
        enableSorting: false,
        cell: ({ row }) => <YearBars years={row.original.by_year} money={money} />,
      },
      {
        id: "last",
        header: t("assets.col.lastClosed"),
        accessorFn: (r) => r.last_closed_at ?? "",
        cell: ({ row }) => formatDate(row.original.last_closed_at),
      },
    ],
    [t, money, formatPercent, formatDate, categoryLabel],
  );

  return (
    <div className="space-y-f13">
      {data ? (
        <div className={mfLayout.tileRow}>
          <KpiTile label={t("assets.kpi.rav")} value={money(data.fleet_replacement_value)} />
          <KpiTile
            label={t("assets.kpi.cost12m")}
            value={money(data.fleet_cost_12m)}
            hint={t("assets.kpi.cost12mHint")}
          />
          <KpiTile
            label={t("assets.kpi.costRav")}
            value={
              data.fleet_cost_to_rav_pct == null ? "—" : formatPercent(data.fleet_cost_to_rav_pct)
            }
            hint={t("assets.kpi.costRavHint")}
          />
          <KpiTile
            label={t("assets.kpi.withoutRav")}
            value={String(data.assets_without_rav)}
            hint={t("assets.kpi.withoutRavHint")}
            {...(data.assets_without_rav > 0 ? { tone: "attention" as const } : {})}
          />
        </div>
      ) : null}
      <SmartFilterBar
        className="border-0 px-0 py-0"
        searchPlaceholder={t("assets.search")}
        searchValue={search}
        onSearchChange={setSearch}
        filters={
          centres.length > 0
            ? [
                {
                  id: "line",
                  kind: "select",
                  label: t("assets.lineFilter"),
                  options: centres.map((c) => ({ value: c, label: c })),
                  value: activeCentre || null,
                  onChange: (v) => setCentre(v ?? ""),
                  allLabel: t("assets.allLines"),
                },
              ]
            : []
        }
        onReset={() => {
          setSearch("");
          setCentre("");
        }}
        actions={
          <>
            <HelpHint label={t("tabs.assets")} align="end">
              <p>{t("assets.intro")}</p>
            </HelpHint>
            {data && data.rows.length > 0 ? (
              <ExportCsvButton
                fileName="cout-par-equipement.csv"
                header={exportHeader}
                getRows={getExportRows}
                permission={P.FIN_VIEW}
              />
            ) : null}
          </>
        }
      />
      {data && rows.length > 0 ? (
        <section className="space-y-f8" aria-labelledby="asset-cost-breakdown">
          <div className="flex items-center gap-f5">
            <h3 id="asset-cost-breakdown" className={mfEntityForm.sectionTitle}>
              {t("assets.breakdown.title")}
            </h3>
            <HelpHint label={t("assets.breakdown.title")}>
              <p>{t("assets.breakdown.hint")}</p>
            </HelpHint>
          </div>
          <DataTable
            columns={breakdownColumns}
            data={breakdownRows}
            density="compact"
            paginated={false}
            storageKey="asset-cost-breakdown"
          />
        </section>
      ) : null}
      {loading && !data ? <LoadingState /> : null}
      {error ? (
        <ErrorState error={error} title={t("assets.loadError")} onRetry={() => void load()} />
      ) : null}
      {data && data.rows.length === 0 ? (
        <EmptyState title={t("assets.emptyTitle")} description={t("assets.emptyBody")} />
      ) : null}
      {data && rows.length > 0 ? (
        <DataTable
          columns={columns}
          data={rows}
          density="compact"
          pageSize={50}
          scrollLabel={t("tabs.assets")}
          storageKey="asset-cost-history"
        />
      ) : null}
    </div>
  );
}

function YearBars({
  years,
  money,
}: {
  years: { year: number; amount: number }[];
  money: (v: number) => string;
}) {
  const max = Math.max(1, ...years.map((y) => y.amount));
  return (
    <ol className="flex h-f34 items-end gap-f3">
      {years.map((y) => (
        <li
          key={y.year}
          className="flex h-full w-f13 items-end"
          title={`${y.year} : ${money(y.amount)}`}
          aria-label={`${y.year} : ${money(y.amount)}`}
        >
          <span
            className={cn("block w-full rounded-t-chip", mfTone.progress.bar)}
            style={{ height: `${Math.max((y.amount / max) * 100, y.amount > 0 ? 6 : 0)}%` }}
          />
        </li>
      ))}
    </ol>
  );
}
