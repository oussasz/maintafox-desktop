/**
 * Critical equipment down, as tiles (home redesign, 2026-12): one tile per asset that
 * `get_home_supervision` returns, and a dark card for the selected one with its actions.
 * Only figures the call returns are shown (code, name, status, the criticality level counted);
 * nothing is computed or made up. A machine stopped by a breakdown says so and names its breakdown
 * order (only for a reader of work orders), whatever its status. "Créer un OT" needs `ot.create`, exactly like the quick action.
 */
import { ArrowUpRight, Cog, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { PermissionGate } from "@/components/PermissionGate";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { assetToSearchResult } from "@/lib/asset-to-search-result";
import { cn } from "@/lib/utils";
import { getAssetByIdSilent } from "@/services/asset-service";
import { listWos } from "@/services/wo-service";
import { useWoStore } from "@/stores/wo-store";
import type { HomeAssetItem, HomeSupervisionAssets, WorkOrder } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { HomeMoreLink } from "./HomeParts";
import { homeLinks } from "./home-links";

/** Opens the new-OT form on the work-order page with the asset filled in (existing read only). */
function useCreateWoForAsset() {
  const navigate = useNavigate();
  const busy = useRef(false);
  return (assetId: number) => {
    if (busy.current) return; // a double click opens the form once
    busy.current = true;
    void getAssetByIdSilent(assetId)
      .then((asset) => {
        useWoStore.getState().openCreateForm(undefined, asset ? assetToSearchResult(asset) : null);
        void navigate("/work-orders");
      })
      .finally(() => {
        busy.current = false;
      });
  };
}

/**
 * The open work order of the selected equipment (the most recent one still ahead, existing
 * `list_wo`, only for a reader of work orders): its code, status and since when it is open.
 * `undefined` while loading or not allowed, `null` when none, `"error"` when the read failed or
 * was refused (never shown as "none").
 */
function useOpenWorkOrder(assetId: number | null): WorkOrder | null | "error" | undefined {
  const { can } = usePermissions();
  const allowed = can(P.OT_VIEW);
  const [state, setState] = useState<{ id: number; wo: WorkOrder | null | "error" } | null>(null);
  useEffect(() => {
    if (!allowed || assetId == null) return;
    let live = true;
    listWos({ equipment_id: assetId, open_only: true, limit: 1, offset: 0 })
      .then((page) => {
        if (live) setState({ id: assetId, wo: page.items[0] ?? null });
      })
      .catch(() => {
        if (live) setState({ id: assetId, wo: "error" });
      });
    return () => {
      live = false;
    };
  }, [allowed, assetId]);
  if (!allowed || assetId == null) return undefined;
  return state?.id === assetId ? state.wo : undefined;
}

/** Why the equipment is down: stopped by a breakdown, else its status. */
export function useDownLabel() {
  const { t } = useTranslation("dashboard");
  return (asset: HomeAssetItem) =>
    asset.stopped_by_breakdown
      ? t("home.supervision.assets.stoppedByBreakdown")
      : asset.status_label;
}

/** The breakdown order that keeps the equipment stopped, for a reader of work orders only. */
export function useBreakdownOrder() {
  const { can } = usePermissions();
  const allowed = can(P.OT_VIEW);
  return (asset: HomeAssetItem | null) =>
    allowed && asset?.breakdown_wo_id != null
      ? { id: asset.breakdown_wo_id, code: asset.breakdown_wo_code ?? "" }
      : null;
}

export function HomeEquipmentTiles({ assets }: { assets: HomeSupervisionAssets }) {
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  const createWo = useCreateWoForAsset();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = assets.items.find((a) => a.id === selectedId) ?? assets.items[0] ?? null;
  const more = assets.critical_down - assets.items.length;
  const downLabel = useDownLabel();
  const breakdown = useBreakdownOrder()(selected);
  // The breakdown order may be completed and not yet verified: the open-order list has no such one.
  const openWo = useOpenWorkOrder(breakdown ? null : (selected?.id ?? null));
  const { formatDate } = useFormatters();

  if (!selected) {
    return (
      <p className="rounded-tile border border-dashed border-surface-border px-f13 py-f13 text-center text-xs text-text-muted">
        {t("home.supervision.assets.empty")}
      </p>
    );
  }

  const selectedLabel = downLabel(selected);

  return (
    <div className="flex flex-wrap gap-f13">
      <div className="min-w-0 flex-[999_1_22rem] space-y-f8">
        <ul
          className="grid gap-f13 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))]"
          aria-label={t("home.supervision.assets.listAria")}
        >
          {assets.items.map((a) => (
            <li key={a.id}>
              <EquipmentTile
                asset={a}
                selected={a.id === selected.id}
                onSelect={() => setSelectedId(a.id)}
                onCreateWo={() => createWo(a.id)}
              />
            </li>
          ))}
        </ul>
        {more > 0 ? <HomeMoreLink count={more} to={homeLinks.equipment} /> : null}
      </div>

      <aside
        className="flex min-w-0 flex-[1_0_20rem] flex-col rounded-tile bg-frame p-f13 text-white shadow-soft"
        aria-label={t("home.supervision.assets.selected")}
        data-testid="home-equipment-detail"
      >
        <p className="text-xs text-white/60">{t("home.supervision.assets.selected")}</p>
        <p className="mt-f5 flex items-center gap-f8">
          <span className="truncate text-title font-bold tracking-tight">
            {selected.asset_code}
          </span>
          {selectedLabel ? (
            <StatusChip
              tone="danger"
              kind="equipment"
              label={selectedLabel}
              className="shrink-0 text-white"
            />
          ) : null}
        </p>
        <p className="line-clamp-2 break-words text-sm text-white/75">{selected.name}</p>
        {assets.criticality_label ? (
          <p className="mt-f5 text-xs text-white/60">
            {t("home.supervision.assets.criticality", { level: assets.criticality_label })}
          </p>
        ) : null}
        {breakdown ? (
          <button
            type="button"
            onClick={() => void navigate(homeLinks.workOrder(breakdown.id))}
            className="mt-f8 flex min-w-0 items-center gap-f5 text-start text-xs text-white/85 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            data-testid="home-equipment-breakdown-wo"
          >
            <span className="min-w-0 break-words">
              {t("home.supervision.assets.breakdownWo", { code: breakdown.code })}
            </span>
            <ArrowUpRight className="h-f13 w-f13 shrink-0" aria-hidden />
          </button>
        ) : openWo === "error" ? (
          <p
            className="mt-f8 text-xs text-white/60"
            data-testid="home-equipment-open-wo-unavailable"
          >
            {t("home.supervision.assets.openWoUnavailable")}
          </p>
        ) : openWo ? (
          <button
            type="button"
            onClick={() => void navigate(homeLinks.workOrder(openWo.id))}
            className="mt-f8 flex min-w-0 items-center gap-f5 text-start text-xs text-white/85 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            data-testid="home-equipment-open-wo"
          >
            <span className="min-w-0 break-words">
              {t("home.supervision.assets.openWo", {
                code: openWo.code,
                status: openWo.status_label ?? openWo.status_code ?? "",
                since: formatDate(openWo.actual_start ?? openWo.created_at),
              })}
            </span>
            <ArrowUpRight className="h-f13 w-f13 shrink-0" aria-hidden />
          </button>
        ) : openWo === null ? (
          <p className="mt-f8 text-xs text-white/60">{t("home.supervision.assets.noOpenWo")}</p>
        ) : null}
        <div className="mt-auto grid grid-cols-2 gap-f8 pt-f13">
          <PermissionGate permission={P.OT_CREATE}>
            <Button
              type="button"
              className="h-f34 w-full gap-f8 rounded-control bg-accent px-f13 text-sm font-semibold text-accent-foreground hover:bg-accent-dark"
              onClick={() => createWo(selected.id)}
            >
              <Wrench className="h-f13 w-f13" aria-hidden />
              {t("home.supervision.assets.createWo")}
            </Button>
          </PermissionGate>
          <Button
            type="button"
            variant="outline"
            className="h-f34 w-full gap-f8 rounded-control px-f13 text-sm border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white"
            onClick={() => void navigate(homeLinks.asset(selected.id))}
          >
            <ArrowUpRight className="h-f13 w-f13" aria-hidden />
            {t("home.supervision.assets.openRecord")}
          </Button>
        </div>
      </aside>
    </div>
  );
}

function EquipmentTile(props: {
  asset: HomeAssetItem;
  selected: boolean;
  onSelect: () => void;
  onCreateWo: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const { asset, selected } = props;
  const label = useDownLabel()(asset);
  return (
    <div
      className={cn(
        "relative flex h-full flex-col rounded-tile bg-gradient-to-br from-status-danger to-status-danger/85 p-f13 text-white shadow-soft transition-shadow",
        selected && "ring-2 ring-frame ring-offset-2 ring-offset-surface-1 dark:ring-white/80",
      )}
    >
      <button
        type="button"
        onClick={props.onSelect}
        aria-pressed={selected}
        className="flex flex-1 flex-col text-start after:absolute after:inset-0 after:rounded-tile focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-white"
      >
        <span className="flex items-start justify-between gap-f8">
          <span className="flex h-f34 w-f34 items-center justify-center rounded-control bg-white/20">
            <Cog className="size-f21" aria-hidden />
          </span>
          {label ? (
            <StatusChip tone="danger" kind="equipment" label={label} className="text-white" />
          ) : null}
        </span>
        <span className="mt-f13 block truncate pr-f55 text-sm font-bold">{asset.asset_code}</span>
        <span className="block line-clamp-2 break-words pr-f55 text-xs text-white/80">
          {asset.name}
        </span>
      </button>
      <PermissionGate permission={P.OT_CREATE}>
        <button
          type="button"
          onClick={props.onCreateWo}
          aria-label={t("home.supervision.assets.createWoFor", { code: asset.asset_code })}
          title={t("home.supervision.assets.createWoFor", { code: asset.asset_code })}
          className="absolute bottom-f13 right-f13 z-10 flex h-f34 w-f34 items-center justify-center rounded-control bg-white text-status-danger shadow-soft transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-status-danger"
        >
          <Wrench className="size-f21" aria-hidden />
        </button>
      </PermissionGate>
    </div>
  );
}
