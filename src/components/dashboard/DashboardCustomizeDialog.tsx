import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { EntityFormDialog, EntityFormFooter, EntityFormSection } from "@/components/entity-form";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { mfVisualMetric } from "@/design-system/tokens";
import { usePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import { saveDashboardLayout, saveOverviewKpiLayout } from "@/services/dashboard-service";
import {
  DASHBOARD_ROLE_PRESETS,
  DASHBOARD_WIDGET_IDS,
  DASHBOARD_WIDGET_PERMISSIONS,
  type DashboardLayoutV1,
  type DashboardRolePreset,
  DEFAULT_DASHBOARD_LAYOUT,
  isDashboardWidgetId,
  mergeWithDefaultLayout,
  widgetsForRolePreset,
} from "@shared/dashboard-layout";
import {
  OVERVIEW_KPI_ACCENT_OPTIONS,
  OVERVIEW_KPI_ACCENTS,
  OVERVIEW_KPI_REGISTRY,
  type OverviewKpiAccent,
  type OverviewKpiLayoutEntry,
} from "@shared/overview-kpi-registry";

function cloneDashboardLayout(layout: DashboardLayoutV1): DashboardLayoutV1 {
  const merged = mergeWithDefaultLayout(layout);
  return {
    version: 1,
    widgets: merged.widgets.map((w) => ({ ...w })),
  };
}

function reorderOrders<T extends { order: number }>(items: T[]): T[] {
  return items.map((w, i) => ({ ...w, order: i }));
}

function moveAtIndex<T>(items: T[], index: number, dir: -1 | 1): T[] {
  const j = index + dir;
  if (index < 0 || j < 0 || j >= items.length) return items;
  const next = [...items];
  const a = next[index];
  const b = next[j];
  if (a === undefined || b === undefined) return items;
  next[index] = b;
  next[j] = a;
  return next;
}

function buildFullKpiDraft(
  saved: OverviewKpiLayoutEntry[],
  allowedIds: string[],
): OverviewKpiLayoutEntry[] {
  const byId = new Map(saved.map((k) => [k.id, k]));
  const orderedSaved = [...saved].sort((a, b) => a.order - b.order);
  const result: OverviewKpiLayoutEntry[] = [];
  const seen = new Set<string>();

  for (const entry of orderedSaved) {
    if (!allowedIds.includes(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    result.push({
      id: entry.id,
      order: result.length,
      visible: entry.visible,
      ...(entry.accent ? { accent: entry.accent } : {}),
    });
  }
  for (const id of allowedIds) {
    if (seen.has(id)) continue;
    const cur = byId.get(id);
    result.push({
      id,
      order: result.length,
      visible: cur?.visible ?? false,
      ...(cur?.accent ? { accent: cur.accent } : {}),
    });
  }
  return result;
}

export interface DashboardCustomizeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  layout: DashboardLayoutV1;
  overviewKpiLayout: OverviewKpiLayoutEntry[];
  onSaved: (layout: DashboardLayoutV1) => void;
  onOverviewKpiSaved: (layout: OverviewKpiLayoutEntry[]) => void;
}

export function DashboardCustomizeDialog({
  open,
  onOpenChange,
  layout,
  overviewKpiLayout,
  onSaved,
  onOverviewKpiSaved,
}: DashboardCustomizeDialogProps) {
  const { t } = useTranslation("dashboard");
  const { can, canAny } = usePermissions();
  const [draft, setDraft] = useState<DashboardLayoutV1>(() => cloneDashboardLayout(layout));
  const [kpiDraft, setKpiDraft] = useState<OverviewKpiLayoutEntry[]>([]);
  const [saving, setSaving] = useState(false);

  const allowedKpiIds = useMemo(
    () => OVERVIEW_KPI_REGISTRY.filter((e) => can(e.permission)).map((e) => e.semanticKey),
    [can],
  );

  useEffect(() => {
    if (open) {
      setDraft(cloneDashboardLayout(layout));
      setKpiDraft(buildFullKpiDraft(overviewKpiLayout, allowedKpiIds));
    }
  }, [open, layout, overviewKpiLayout, allowedKpiIds]);

  // Only the widgets the user may see are offered; the others keep their place.
  const allowedWidget = useMemo(
    () => (id: string) => isDashboardWidgetId(id) && canAny(...DASHBOARD_WIDGET_PERMISSIONS[id]),
    [canAny],
  );

  const orderedWidgets = useMemo(
    () => [...draft.widgets].filter((w) => allowedWidget(w.id)).sort((a, b) => a.order - b.order),
    [draft.widgets, allowedWidget],
  );

  const orderedKpis = useMemo(() => [...kpiDraft].sort((a, b) => a.order - b.order), [kpiDraft]);

  const onToggleWidget = (id: string, visible: boolean) => {
    setDraft((d) => ({
      ...d,
      widgets: d.widgets.map((w) => (w.id === id ? { ...w, visible } : w)),
    }));
  };

  const onMoveWidget = (index: number, dir: -1 | 1) => {
    setDraft((d) => {
      const sorted = [...d.widgets].sort((a, b) => a.order - b.order);
      const shown = sorted.filter((w) => allowedWidget(w.id));
      const others = sorted.filter((w) => !allowedWidget(w.id));
      return { ...d, widgets: reorderOrders([...moveAtIndex(shown, index, dir), ...others]) };
    });
  };

  const onToggleKpi = (id: string, visible: boolean) => {
    setKpiDraft((prev) => prev.map((k) => (k.id === id ? { ...k, visible } : k)));
  };

  const onMoveKpi = (index: number, dir: -1 | 1) => {
    setKpiDraft((prev) => {
      const sorted = [...prev].sort((a, b) => a.order - b.order);
      return reorderOrders(moveAtIndex(sorted, index, dir));
    });
  };

  const onAccentKpi = (id: string, accent: OverviewKpiAccent) => {
    setKpiDraft((prev) =>
      prev.map((k) => {
        if (k.id !== id) return k;
        if (accent === OVERVIEW_KPI_ACCENTS.DEFAULT) {
          const withoutAccent = { ...k };
          delete withoutAccent.accent;
          return withoutAccent;
        }
        return { ...k, accent };
      }),
    );
  };

  const onSave = async () => {
    setSaving(true);
    try {
      const widgetsOrdered = reorderOrders([...draft.widgets].sort((a, b) => a.order - b.order));
      const pageLayout: DashboardLayoutV1 = {
        version: 1,
        widgets: widgetsOrdered,
      };
      await saveDashboardLayout(JSON.stringify(pageLayout));
      onSaved(pageLayout);

      const kpiToSave = reorderOrders([...kpiDraft].sort((a, b) => a.order - b.order));
      await saveOverviewKpiLayout({ overview_kpis_json: JSON.stringify(kpiToSave) });
      onOverviewKpiSaved(kpiToSave);

      onOpenChange(false);
    } catch {
      /* keep dialog open */
    } finally {
      setSaving(false);
    }
  };

  const labelForWidget = (id: string) => {
    switch (id) {
      case DASHBOARD_WIDGET_IDS.ATTENTION:
        return t("layout.labels.attention");
      case DASHBOARD_WIDGET_IDS.MY_WORK:
        return t("layout.labels.myWork");
      case DASHBOARD_WIDGET_IDS.SUPERVISION:
        return t("layout.labels.supervision");
      case DASHBOARD_WIDGET_IDS.PLANNING:
        return t("layout.labels.planning");
      case DASHBOARD_WIDGET_IDS.KPIS:
        return t("layout.labels.kpis");
      case DASHBOARD_WIDGET_IDS.WORKLOAD:
        return t("layout.labels.workload");
      case DASHBOARD_WIDGET_IDS.DI_STATUS:
        return t("layout.labels.diStatus");
      default:
        return id;
    }
  };

  return (
    <EntityFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("layout.customizeTitle")}
      footer={
        <EntityFormFooter
          leading={
            <Button
              type="button"
              variant="ghost"
              className="sm:me-auto"
              onClick={() => {
                setDraft(cloneDashboardLayout(DEFAULT_DASHBOARD_LAYOUT));
                setKpiDraft(buildFullKpiDraft([], allowedKpiIds));
              }}
            >
              {t("layout.reset")}
            </Button>
          }
          cancelLabel={t("layout.cancel")}
          primaryLabel={t("layout.save")}
          onCancel={() => onOpenChange(false)}
          primaryType="button"
          onPrimary={() => void onSave()}
          primaryLoading={saving}
        />
      }
    >
      <EntityFormSection title={t("layout.presets.heading")}>
        <p className="text-xs text-text-muted">{t("layout.presets.hint")}</p>
        <div className="flex flex-wrap gap-f8" data-testid="dashboard-role-presets">
          {(Object.keys(DASHBOARD_ROLE_PRESETS) as DashboardRolePreset[]).map((preset) => (
            <Button
              key={preset}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDraft((d) => ({ ...d, widgets: widgetsForRolePreset(preset) }))}
            >
              {t(`layout.presets.${preset}`)}
            </Button>
          ))}
        </div>
      </EntityFormSection>
      <EntityFormSection title={t("layout.pageSectionsHeading")}>
        {orderedWidgets.map((w, index) => (
          <div key={w.id} className="flex items-center gap-f8">
            <Checkbox
              checked={w.visible}
              onCheckedChange={(c) => onToggleWidget(w.id, Boolean(c))}
              aria-label={labelForWidget(w.id)}
            />
            <span className="flex-1 text-sm">{labelForWidget(w.id)}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index === 0}
              onClick={() => onMoveWidget(index, -1)}
              aria-label={t("layout.moveUp")}
            >
              ↑
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index === orderedWidgets.length - 1}
              onClick={() => onMoveWidget(index, 1)}
              aria-label={t("layout.moveDown")}
            >
              ↓
            </Button>
          </div>
        ))}
      </EntityFormSection>
      <EntityFormSection title={t("layout.metricCardsHeading")}>
        {orderedKpis.map((w, index) => {
          const reg = OVERVIEW_KPI_REGISTRY.find((r) => r.semanticKey === w.id);
          if (!reg) return null;
          const accent = w.accent ?? OVERVIEW_KPI_ACCENTS.DEFAULT;
          return (
            <div key={w.id} className="flex flex-col gap-f5 sm:flex-row sm:items-center sm:gap-f8">
              <div className="flex min-w-0 flex-1 items-center gap-f8">
                <Checkbox
                  checked={w.visible}
                  onCheckedChange={(c) => onToggleKpi(w.id, Boolean(c))}
                  aria-label={t(reg.labelKey as never)}
                />
                <span className="min-w-0 flex-1 truncate text-sm">{t(reg.labelKey as never)}</span>
              </div>
              <div
                className="flex items-center gap-f5 ps-f34 sm:ps-0"
                role="group"
                aria-label={t("layout.accentPicker")}
              >
                {OVERVIEW_KPI_ACCENT_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    title={t(`layout.accent.${opt}` as never)}
                    aria-label={t(`layout.accent.${opt}` as never)}
                    aria-pressed={accent === opt}
                    className={cn(
                      "h-f13 w-f13 rounded-chip border border-surface-border transition-transform",
                      mfVisualMetric.accentDot[opt],
                      accent === opt
                        ? "ring-2 ring-ring ring-offset-1 ring-offset-background scale-110"
                        : "opacity-70 hover:opacity-100",
                    )}
                    onClick={() => onAccentKpi(w.id, opt)}
                  />
                ))}
              </div>
              <div className="flex items-center gap-f5 ps-f34 sm:ps-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={index === 0}
                  onClick={() => onMoveKpi(index, -1)}
                  aria-label={t("layout.moveUp")}
                >
                  ↑
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={index === orderedKpis.length - 1}
                  onClick={() => onMoveKpi(index, 1)}
                  aria-label={t("layout.moveDown")}
                >
                  ↓
                </Button>
              </div>
            </div>
          );
        })}
      </EntityFormSection>
    </EntityFormDialog>
  );
}
