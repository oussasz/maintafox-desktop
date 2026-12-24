import type { ColumnDef } from "@tanstack/react-table";
import { Truck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import { DataTable } from "@/components/data/DataTable";
import { DetailSectionCard } from "@/components/detail";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LoadingState } from "@/components/ui/data-state";
import { DecimalField } from "@/components/ui/decimal-field";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { appErrorReason } from "@/lib/app-error";
import { formatAssetLabel, formatOrDash } from "@/lib/display";
import {
  listSupplierArticleSources,
  upsertSupplierArticleSource,
} from "@/services/inventory-service";
import type { SupplierArticleSource, SupplierArticleSourceInput } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { riskLevelBars, riskTone } from "./supplier-sourcing";

/** Minimal article shape needed to pick a sourcing counterpart. */
export interface SourceArticleOption {
  id: number;
  article_code: string;
  article_name: string;
}

/** Minimal supplier shape needed to pick a sourcing counterpart. */
export interface SourceSupplierOption {
  id: number;
  code: string;
  name: string;
}

export interface SupplierArticleSourcesSectionProps {
  /** Supplier-side view: lists every article this supplier can provide. */
  supplierId?: number | null;
  /** Article-side view: lists every supplier that can provide this article. */
  articleId?: number | null;
  /** Selectable articles for the article-side of the add form (supplier view). */
  articles?: SourceArticleOption[];
  /** Selectable suppliers for the supplier-side of the add form (article view). */
  suppliers?: SourceSupplierOption[];
  onChanged?: () => void;
  /** Bump to reload after a sibling view mutated the same sources. */
  refreshToken?: number;
}

interface SourceFormState {
  /** Existing row being edited, or `null` when adding. */
  editing: SupplierArticleSource | null;
  counterpartId: number;
  priority: string;
  leadTimeDays: string;
  unitPriceHint: string;
  minOrderQty: string;
  supplierArticleCode: string;
  isPreferred: boolean;
  isActive: boolean;
}

const EMPTY_FORM: SourceFormState = {
  editing: null,
  counterpartId: 0,
  priority: "",
  leadTimeDays: "",
  unitPriceHint: "",
  minOrderQty: "",
  supplierArticleCode: "",
  isPreferred: false,
  isActive: true,
};

function parseOptionalNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Full input payload for a row, so partial mutations never drop stored values. */
function toInput(source: SupplierArticleSource): SupplierArticleSourceInput {
  return {
    supplier_id: source.supplier_id,
    article_id: source.article_id,
    is_preferred: source.is_preferred === 1,
    priority: source.priority,
    lead_time_days: source.lead_time_days,
    unit_price_hint: source.unit_price_hint,
    min_order_qty: source.min_order_qty,
    supplier_article_code: source.supplier_article_code,
    is_active: source.is_active === 1,
  };
}

export function SupplierArticleSourcesSection({
  supplierId,
  articleId,
  articles,
  suppliers,
  onChanged,
  refreshToken,
}: SupplierArticleSourcesSectionProps) {
  const { t } = useTranslation("inventory");
  const { t: tc } = useTranslation("common");
  const { formatDate, formatDecimal, formatNumber } = useFormatters();

  const mode: "article" | "supplier" = articleId != null ? "article" : "supplier";

  const [sources, setSources] = useState<SupplierArticleSource[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<SourceFormState>(EMPTY_FORM);

  const load = useCallback(async () => {
    if (supplierId == null && articleId == null) {
      setSources([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setSources(await listSupplierArticleSources(supplierId ?? null, articleId ?? null));
    } catch (err) {
      setError(appErrorReason(err));
    } finally {
      setLoading(false);
    }
  }, [articleId, supplierId]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  /**
   * Counterparts available to add. Already-linked pairs are excluded because the
   * backend upsert would silently overwrite the existing row — those are edited
   * (including reactivation) through the row actions instead.
   */
  const counterpartOptions = useMemo(() => {
    const linked = new Set(sources.map((s) => (mode === "article" ? s.supplier_id : s.article_id)));
    if (mode === "article") {
      return (suppliers ?? [])
        .filter((s) => !linked.has(s.id))
        .map((s) => ({ id: s.id, label: formatAssetLabel(s.code, s.name) }));
    }
    return (articles ?? [])
      .filter((a) => !linked.has(a.id))
      .map((a) => ({ id: a.id, label: formatAssetLabel(a.article_code, a.article_name) }));
  }, [articles, mode, sources, suppliers]);

  const openAddForm = () => {
    setForm(EMPTY_FORM);
    setFormOpen(true);
  };

  const openEditForm = useCallback(
    (source: SupplierArticleSource) => {
      setForm({
        editing: source,
        counterpartId: mode === "article" ? source.supplier_id : source.article_id,
        priority: String(source.priority),
        leadTimeDays: source.lead_time_days != null ? String(source.lead_time_days) : "",
        unitPriceHint: source.unit_price_hint != null ? String(source.unit_price_hint) : "",
        minOrderQty: source.min_order_qty != null ? String(source.min_order_qty) : "",
        supplierArticleCode: source.supplier_article_code ?? "",
        isPreferred: source.is_preferred === 1,
        isActive: source.is_active === 1,
      });
      setFormOpen(true);
    },
    [mode],
  );

  const runMutation = useCallback(
    async (mutate: () => Promise<unknown>) => {
      setSaving(true);
      setError(null);
      try {
        await mutate();
        await load();
        onChanged?.();
        return true;
      } catch (err) {
        setError(appErrorReason(err));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [load, onChanged],
  );

  const saveForm = async () => {
    const resolvedSupplierId = mode === "article" ? form.counterpartId : (supplierId ?? 0);
    const resolvedArticleId = mode === "article" ? (articleId ?? 0) : form.counterpartId;
    if (resolvedSupplierId <= 0 || resolvedArticleId <= 0) return;

    const ok = await runMutation(() =>
      upsertSupplierArticleSource({
        supplier_id: resolvedSupplierId,
        article_id: resolvedArticleId,
        // An inactive source must never stay flagged as preferred.
        is_preferred: form.isActive && form.isPreferred,
        priority: parseOptionalNumber(form.priority),
        lead_time_days: parseOptionalNumber(form.leadTimeDays),
        unit_price_hint: parseOptionalNumber(form.unitPriceHint),
        min_order_qty: parseOptionalNumber(form.minOrderQty),
        supplier_article_code: form.supplierArticleCode.trim() || null,
        is_active: form.isActive,
      }),
    );
    if (ok) setFormOpen(false);
  };

  const setPreferred = useCallback(
    (source: SupplierArticleSource) =>
      void runMutation(() =>
        upsertSupplierArticleSource({ ...toInput(source), is_preferred: true }),
      ),
    [runMutation],
  );

  const deactivate = useCallback(
    (source: SupplierArticleSource) =>
      void runMutation(() =>
        upsertSupplierArticleSource({ ...toInput(source), is_active: false, is_preferred: false }),
      ),
    [runMutation],
  );

  const counterpartHeader =
    mode === "article"
      ? t("procurement.suppliers.sources.columns.supplier")
      : t("procurement.suppliers.sources.columns.article");

  const columns = useMemo<ColumnDef<SupplierArticleSource>[]>(() => {
    const dash = <span className="text-text-muted">—</span>;
    const priceCol = (
      id: string,
      header: string,
      value: (s: SupplierArticleSource) => number | null,
    ): ColumnDef<SupplierArticleSource> => ({
      id,
      header,
      enableSorting: false,
      meta: { className: "text-end" },
      cell: ({ row }) => {
        const v = value(row.original);
        return v != null ? <span className="tabular-nums">{formatDecimal(v, 2)}</span> : dash;
      },
    });
    const countCol = (
      id: string,
      header: string,
      value: (s: SupplierArticleSource) => number | null,
    ): ColumnDef<SupplierArticleSource> => ({
      id,
      header,
      enableSorting: false,
      meta: { className: "text-end" },
      cell: ({ row }) => {
        const v = value(row.original);
        return v != null ? <span className="tabular-nums">{formatNumber(v)}</span> : dash;
      },
    });
    return [
      {
        id: "counterpart",
        header: counterpartHeader,
        enableSorting: false,
        meta: { frozen: true },
        cell: ({ row }) => {
          const source = row.original;
          return (
            <div className="flex items-center gap-f8">
              <span className="font-medium">
                {mode === "article"
                  ? formatAssetLabel(source.supplier_code, source.supplier_name)
                  : formatAssetLabel(source.article_code, source.article_name)}
              </span>
              {source.supplier_article_code ? (
                <span className="text-xs text-text-muted">{source.supplier_article_code}</span>
              ) : null}
              {source.is_preferred === 1 ? (
                <StatusChip tone="success" label={t("procurement.suppliers.sources.preferred")} />
              ) : null}
              {source.risk_level ? (
                <StatusChip
                  kind="level"
                  level={riskLevelBars(source.risk_level)}
                  tone={riskTone(source.risk_level)}
                  label={t(`procurement.suppliers.risk.${source.risk_level}`, {
                    defaultValue: source.risk_level,
                  })}
                />
              ) : null}
              {source.is_active === 0 ? (
                <StatusChip kind="plain" muted tone="neutral" label={tc("status.inactive")} />
              ) : null}
            </div>
          );
        },
      },
      priceCol(
        "priceHint",
        t("procurement.suppliers.sources.columns.priceHint"),
        (s) => s.unit_price_hint,
      ),
      priceCol(
        "lastPrice",
        t("procurement.suppliers.sources.columns.lastPrice"),
        (s) => s.last_price,
      ),
      priceCol("avgPrice", t("procurement.suppliers.sources.columns.avgPrice"), (s) => s.avg_price),
      {
        id: "currency",
        header: t("procurement.suppliers.sources.columns.currency"),
        enableSorting: false,
        cell: ({ row }) => formatOrDash(row.original.currency_label),
      },
      {
        id: "lastPurchase",
        header: t("procurement.suppliers.sources.columns.lastPurchase"),
        enableSorting: false,
        cell: ({ row }) => formatDate(row.original.last_purchase_at),
      },
      countCol("moq", t("procurement.suppliers.sources.columns.moq"), (s) => s.min_order_qty),
      countCol(
        "leadTime",
        t("procurement.suppliers.sources.columns.leadTime"),
        (s) => s.lead_time_days,
      ),
      {
        id: "actions",
        header: () => (
          <span className="sr-only">{t("procurement.suppliers.sources.columns.actions")}</span>
        ),
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row }) => {
          const source = row.original;
          return (
            <PermissionGate permission={P.INV_MANAGE}>
              <div className="flex justify-end gap-f5">
                {source.is_active === 1 && source.is_preferred === 0 ? (
                  <Button
                    size="compact"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setPreferred(source)}
                  >
                    {t("procurement.suppliers.sources.setPreferred")}
                  </Button>
                ) : null}
                <Button
                  size="compact"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => openEditForm(source)}
                >
                  {tc("action.edit")}
                </Button>
                {source.is_active === 1 ? (
                  <Button
                    size="compact"
                    variant="ghost"
                    className="text-tone-danger-fg hover:text-tone-danger-fg"
                    disabled={saving}
                    onClick={() => deactivate(source)}
                  >
                    {t("procurement.suppliers.sources.deactivate")}
                  </Button>
                ) : null}
              </div>
            </PermissionGate>
          );
        },
      },
    ];
  }, [
    counterpartHeader,
    deactivate,
    formatDate,
    formatDecimal,
    formatNumber,
    mode,
    openEditForm,
    saving,
    setPreferred,
    t,
    tc,
  ]);

  const canAdd = counterpartOptions.length > 0;

  return (
    <DetailSectionCard title={t("procurement.suppliers.sources.title")} icon={Truck}>
      <div className="flex items-center justify-between">
        <p className="text-xs text-text-muted">
          {t("procurement.suppliers.sources.resultCount", { count: sources.length })}
        </p>
        <PermissionGate permission={P.INV_MANAGE}>
          <Button size="sm" variant="outline" disabled={!canAdd} onClick={openAddForm}>
            {t("procurement.suppliers.sources.add")}
          </Button>
        </PermissionGate>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-tone-danger-fg">
          {error}
        </p>
      ) : null}

      {loading ? (
        <LoadingState label={tc("app.loading")} />
      ) : sources.length === 0 ? (
        <EmptyState title={t("procurement.suppliers.sources.empty")} />
      ) : (
        <DataTable
          columns={columns}
          data={sources}
          density="compact"
          paginated={false}
          scrollLabel={t("procurement.suppliers.sources.title")}
          storageKey={`supplier-sources-${mode}`}
        />
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-md" onPointerDownOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>
              {form.editing
                ? t("procurement.suppliers.sources.edit")
                : t("procurement.suppliers.sources.add")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="source-counterpart">{counterpartHeader}</Label>
              {form.editing ? (
                <p id="source-counterpart" className="mt-1 text-sm font-medium">
                  {mode === "article"
                    ? formatAssetLabel(form.editing.supplier_code, form.editing.supplier_name)
                    : formatAssetLabel(form.editing.article_code, form.editing.article_name)}
                </p>
              ) : (
                <Select
                  value={String(form.counterpartId)}
                  onValueChange={(v) => setForm((prev) => ({ ...prev, counterpartId: Number(v) }))}
                >
                  <SelectTrigger id="source-counterpart" className="text-sm">
                    <SelectValue placeholder={counterpartHeader} />
                  </SelectTrigger>
                  <SelectContent>
                    {counterpartOptions.map((option) => (
                      <SelectItem key={option.id} value={String(option.id)}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="field-row grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="source-priority">
                  {t("procurement.suppliers.sources.fields.priority")}
                </Label>
                <Input
                  id="source-priority"
                  type="number"
                  min={0}
                  value={form.priority}
                  onChange={(e) => setForm((prev) => ({ ...prev, priority: e.target.value }))}
                />
              </div>
              <div>
                <Label htmlFor="source-lead-time">
                  {t("procurement.suppliers.sources.fields.leadTime")}
                </Label>
                <Input
                  id="source-lead-time"
                  type="number"
                  min={0}
                  value={form.leadTimeDays}
                  onChange={(e) => setForm((prev) => ({ ...prev, leadTimeDays: e.target.value }))}
                />
              </div>
              <div>
                <Label htmlFor="source-price-hint">
                  {t("procurement.suppliers.sources.fields.priceHint")}
                </Label>
                <DecimalField
                  id="source-price-hint"
                  decimals={2}
                  fixed
                  min={0}
                  value={form.unitPriceHint.trim() === "" ? null : Number(form.unitPriceHint)}
                  onValueChange={(v) =>
                    setForm((prev) => ({ ...prev, unitPriceHint: v == null ? "" : String(v) }))
                  }
                />
              </div>
              <div>
                <Label htmlFor="source-moq">{t("procurement.suppliers.sources.fields.moq")}</Label>
                <DecimalField
                  id="source-moq"
                  decimals={3}
                  min={0}
                  value={form.minOrderQty.trim() === "" ? null : Number(form.minOrderQty)}
                  onValueChange={(v) =>
                    setForm((prev) => ({ ...prev, minOrderQty: v == null ? "" : String(v) }))
                  }
                />
              </div>
            </div>
            <div>
              <Label htmlFor="source-supplier-article-code">
                {t("procurement.suppliers.sources.fields.supplierArticleCode")}
              </Label>
              <Input
                id="source-supplier-article-code"
                value={form.supplierArticleCode}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, supplierArticleCode: e.target.value }))
                }
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="source-preferred"
                checked={form.isPreferred}
                disabled={!form.isActive}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, isPreferred: checked }))
                }
              />
              <Label htmlFor="source-preferred">
                {t("procurement.suppliers.sources.fields.preferred")}
              </Label>
            </div>
            {form.editing ? (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="source-active"
                  checked={form.isActive}
                  onCheckedChange={(checked) => setForm((prev) => ({ ...prev, isActive: checked }))}
                />
                <Label htmlFor="source-active">{tc("status.active")}</Label>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)}>
              {tc("action.cancel")}
            </Button>
            <Button
              disabled={saving || (!form.editing && form.counterpartId <= 0)}
              onClick={() => void saveForm()}
            >
              {tc("action.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DetailSectionCard>
  );
}
