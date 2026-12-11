import type { ColumnDef } from "@tanstack/react-table";
import { Scale, Star } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { DetailSectionCard } from "@/components/detail";
import { Button } from "@/components/ui/button";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { appErrorReason } from "@/lib/app-error";
import { formatAssetLabel } from "@/lib/display";
import { cn } from "@/lib/utils";
import {
  listSupplierArticleSources,
  upsertSupplierArticleSource,
} from "@/services/inventory-service";
import type { SupplierArticleSource } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import {
  computeCompositeRatings,
  effectiveUnitPrice,
  riskLevelBars,
  riskTone,
} from "./supplier-sourcing";

const MAX_STARS = 5;

export interface SupplierComparisonCardProps {
  articleId: number;
  onPreferredChanged?: () => void;
  /** Bump to reload after a sibling view mutated the same sources. */
  refreshToken?: number;
}

/**
 * Side-by-side sourcing comparison for an article. Only meaningful when the
 * article has at least two active sources, so it renders nothing otherwise.
 */
export function SupplierComparisonCard({
  articleId,
  onPreferredChanged,
  refreshToken,
}: SupplierComparisonCardProps) {
  const { t } = useTranslation("inventory");
  const { formatDecimal, formatNumber } = useFormatters();

  const [sources, setSources] = useState<SupplierArticleSource[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const rows = await listSupplierArticleSources(null, articleId);
      setSources(rows.filter((row) => row.is_active === 1));
    } catch (err) {
      setError(appErrorReason(err));
    }
  }, [articleId]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const ratings = useMemo(() => {
    const byId = new Map(computeCompositeRatings(sources).map((r) => [r.sourceId, r]));
    return byId;
  }, [sources]);

  const setPreferred = useCallback(
    async (source: SupplierArticleSource) => {
      setSaving(true);
      setError(null);
      try {
        await upsertSupplierArticleSource({
          supplier_id: source.supplier_id,
          article_id: source.article_id,
          is_preferred: true,
          priority: source.priority,
          lead_time_days: source.lead_time_days,
          unit_price_hint: source.unit_price_hint,
          min_order_qty: source.min_order_qty,
          supplier_article_code: source.supplier_article_code,
          is_active: true,
        });
        await load();
        onPreferredChanged?.();
      } catch (err) {
        setError(appErrorReason(err));
      } finally {
        setSaving(false);
      }
    },
    [load, onPreferredChanged],
  );

  const columns = useMemo<ColumnDef<SupplierArticleSource>[]>(() => {
    const dash = <span className="text-text-muted">—</span>;
    const rank = (n: number | null | undefined) =>
      n == null ? t("procurement.suppliers.comparison.unknown") : `${n}/${sources.length}`;
    return [
      {
        id: "supplier",
        header: t("procurement.suppliers.comparison.columns.supplier"),
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row }) => (
          <div className="flex items-center gap-f8">
            <span className="font-medium">
              {formatAssetLabel(row.original.supplier_code, row.original.supplier_name)}
            </span>
            {row.original.is_preferred === 1 ? (
              <StatusChip tone="success" label={t("procurement.suppliers.sources.preferred")} />
            ) : null}
          </div>
        ),
      },
      {
        id: "leadTime",
        header: t("procurement.suppliers.comparison.columns.leadTime"),
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) =>
          row.original.lead_time_days != null ? (
            <span className="tabular-nums">{formatNumber(row.original.lead_time_days)}</span>
          ) : (
            dash
          ),
      },
      {
        id: "lastPrice",
        header: t("procurement.suppliers.comparison.columns.lastPrice"),
        enableSorting: false,
        meta: { className: "text-end" },
        cell: ({ row }) => {
          const price = effectiveUnitPrice(row.original);
          return price != null ? (
            <span className="tabular-nums">{formatDecimal(price, 2)}</span>
          ) : (
            dash
          );
        },
      },
      {
        id: "risk",
        header: t("procurement.suppliers.comparison.columns.risk"),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.risk_level ? (
            <StatusChip
              kind="level"
              level={riskLevelBars(row.original.risk_level)}
              tone={riskTone(row.original.risk_level)}
              label={t(`procurement.suppliers.risk.${row.original.risk_level}`, {
                defaultValue: row.original.risk_level,
              })}
            />
          ) : (
            dash
          ),
      },
      {
        id: "rating",
        header: t("procurement.suppliers.comparison.columns.rating"),
        enableSorting: false,
        cell: ({ row }) => {
          const rating = ratings.get(row.original.id);
          const stars = rating?.stars ?? 0;
          const basis = t("procurement.suppliers.comparison.basis", {
            price: rank(rating?.priceRank),
            lead: rank(rating?.leadRank),
            risk: rank(rating?.riskRank),
          });
          return (
            <span
              className="flex items-center gap-f3"
              title={basis}
              aria-label={`${t("procurement.suppliers.comparison.ratingValue", {
                stars,
                max: MAX_STARS,
              })} — ${basis}`}
            >
              {Array.from({ length: MAX_STARS }, (_, index) => (
                <Star
                  key={index}
                  aria-hidden
                  className={cn(
                    "size-f13",
                    index < stars ? "fill-tone-warning-fg text-tone-warning-fg" : "text-text-muted",
                  )}
                />
              ))}
            </span>
          );
        },
      },
      {
        id: "actions",
        header: () => (
          <span className="sr-only">{t("procurement.suppliers.comparison.columns.actions")}</span>
        ),
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row }) => (
          <PermissionGate permission={P.INV_MANAGE}>
            {row.original.is_preferred === 0 ? (
              <Button
                size="compact"
                variant="outline"
                disabled={saving}
                onClick={() => void setPreferred(row.original)}
              >
                {t("procurement.suppliers.sources.setPreferred")}
              </Button>
            ) : null}
          </PermissionGate>
        ),
      },
    ];
  }, [formatDecimal, formatNumber, ratings, saving, setPreferred, sources.length, t]);

  if (sources.length < 2) return null;

  return (
    <DetailSectionCard title={t("procurement.suppliers.comparison.title")} icon={Scale}>
      <div className="flex justify-end">
        <HelpHint align="end" label={t("procurement.suppliers.comparison.title")}>
          <p>{t("procurement.suppliers.comparison.hint")}</p>
        </HelpHint>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-tone-danger-fg">
          {error}
        </p>
      ) : null}

      <DataTable
        columns={columns}
        data={sources}
        density="compact"
        paginated={false}
        scrollLabel={t("procurement.suppliers.comparison.title")}
        storageKey="supplier-comparison"
      />
    </DetailSectionCard>
  );
}
