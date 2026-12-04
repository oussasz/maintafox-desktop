/**
 * Critical equipment down, as tiles (home redesign, 2026-12): one tile per asset that
 * `get_home_supervision` returns, and a dark card for the selected one with its actions.
 * Only figures the call returns are shown (code, name, status, the criticality level counted);
 * nothing is computed or made up. "Créer un OT" needs `ot.create`, exactly like the quick action.
 */
import { ArrowUpRight, Cog, Wrench } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { PermissionGate } from "@/components/PermissionGate";
import { Button } from "@/components/ui/button";
import { assetToSearchResult } from "@/lib/asset-to-search-result";
import { cn } from "@/lib/utils";
import { getAssetByIdSilent } from "@/services/asset-service";
import { useWoStore } from "@/stores/wo-store";
import type { HomeAssetItem, HomeSupervisionAssets } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { HomeMoreLink } from "./HomeParts";
import { homeLinks } from "./home-links";

/** Opens the new-OT form on the work-order page with the asset filled in (existing read only). */
function useCreateWoForAsset() {
  const navigate = useNavigate();
  return (assetId: number) => {
    void getAssetByIdSilent(assetId).then((asset) => {
      useWoStore.getState().openCreateForm(undefined, asset ? assetToSearchResult(asset) : null);
      void navigate("/work-orders");
    });
  };
}

export function HomeEquipmentTiles({ assets }: { assets: HomeSupervisionAssets }) {
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  const createWo = useCreateWoForAsset();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = assets.items.find((a) => a.id === selectedId) ?? assets.items[0] ?? null;
  const more = assets.critical_down - assets.items.length;

  if (!selected) {
    return (
      <p className="rounded-2xl border border-dashed border-surface-border px-3 py-4 text-center text-xs text-text-muted">
        {t("home.supervision.assets.empty")}
      </p>
    );
  }

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="space-y-2">
        <ul
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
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
        className="flex flex-col rounded-card bg-frame p-5 text-white shadow-soft"
        aria-label={t("home.supervision.assets.selected")}
        data-testid="home-equipment-detail"
      >
        <p className="text-xs text-white/60">{t("home.supervision.assets.selected")}</p>
        <p className="mt-1 truncate text-2xl font-bold tracking-tight">{selected.asset_code}</p>
        <p className="truncate text-sm text-white/75">{selected.name}</p>
        {selected.status_label ? (
          <p className="mt-4 rounded-2xl bg-status-danger px-4 py-3 text-sm font-semibold">
            {selected.status_label}
          </p>
        ) : null}
        {assets.criticality_label ? (
          <p className="mt-3 text-xs text-white/60">
            {t("home.supervision.assets.criticality", { level: assets.criticality_label })}
          </p>
        ) : null}
        <div className="mt-auto space-y-2 pt-5">
          <PermissionGate permission={P.OT_CREATE}>
            <Button
              type="button"
              className="h-11 w-full gap-2 rounded-2xl bg-accent text-white hover:bg-accent-dark"
              onClick={() => createWo(selected.id)}
            >
              <Wrench className="h-4 w-4" aria-hidden />
              {t("home.supervision.assets.createWo")}
            </Button>
          </PermissionGate>
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full gap-2 rounded-2xl border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white"
            onClick={() => void navigate(homeLinks.asset(selected.id))}
          >
            <ArrowUpRight className="h-4 w-4" aria-hidden />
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
  return (
    <div
      className={cn(
        "relative flex h-full flex-col rounded-[20px] bg-gradient-to-br from-status-danger to-status-danger/85 p-4 text-white shadow-soft transition-shadow",
        selected && "ring-2 ring-frame ring-offset-2 ring-offset-surface-1",
      )}
    >
      <button
        type="button"
        onClick={props.onSelect}
        aria-pressed={selected}
        className="flex flex-1 flex-col text-start after:absolute after:inset-0 after:rounded-[20px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-white"
      >
        <span className="flex items-start justify-between gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/20">
            <Cog className="h-[18px] w-[18px]" aria-hidden />
          </span>
          {asset.status_label ? (
            <span className="rounded-full bg-white/20 px-2.5 py-0.5 text-[11px] font-semibold">
              {asset.status_label}
            </span>
          ) : null}
        </span>
        <span className="mt-4 block truncate pr-12 text-sm font-bold">{asset.asset_code}</span>
        <span className="block truncate pr-12 text-xs text-white/80">{asset.name}</span>
      </button>
      <PermissionGate permission={P.OT_CREATE}>
        <button
          type="button"
          onClick={props.onCreateWo}
          aria-label={t("home.supervision.assets.createWoFor", { code: asset.asset_code })}
          title={t("home.supervision.assets.createWoFor", { code: asset.asset_code })}
          className="absolute bottom-3 right-3 z-10 flex h-11 w-11 items-center justify-center rounded-xl bg-white text-status-danger shadow-soft transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-status-danger"
        >
          <Wrench className="h-4 w-4" aria-hidden />
        </button>
      </PermissionGate>
    </div>
  );
}
