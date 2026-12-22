// What the equipment card reads after a scan. Every part comes from the engine command the desktop
// uses, with its rights; a part it refuses says so on its own without hiding the others.

import { criticalityLabelKey, findStatus, statusLabelKey } from "@/components/assets/asset-tones";
import { listAssetHistoryEvents } from "@/services/asset-history-service";
import { searchAssets } from "@/services/asset-search-service";
import { getAssetById, getEquipmentTaxonomyCatalog } from "@/services/asset-service";
import { listDis } from "@/services/di-service";
import { listWos } from "@/services/wo-service";
import type {
  Asset,
  AssetHistoryEvent,
  AssetSearchResult,
  EquipmentTaxonomyCatalog,
  InterventionRequest,
  WorkOrder,
} from "@shared/ipc-types";

import type { MobileT } from "../i18n";

/** Open work orders and requests listed on the card; the card says when there are more. */
export const CARD_LIST_LIMIT = 10;
/** Last history entries shown (approved scope: the last 5). */
export const CARD_HISTORY_LIMIT = 5;
/** Matches read to find the exact code of a scanned label. */
const EXACT_MATCH_LIMIT = 20;

export interface CardPage<T> {
  items: T[];
  total: number;
  /** The engine left records out of this person's sites (anywhere, not only on this machine). */
  someHidden: boolean;
}

function cardPage<T>(page: {
  items: T[];
  total: number;
  hidden_outside_scope: number;
  hidden_without_site: number;
}): CardPage<T> {
  return {
    items: page.items,
    total: page.total,
    someHidden: page.hidden_outside_scope + page.hidden_without_site > 0,
  };
}

/** The equipment carrying exactly this code, or null when the phone has none. */
export async function findByCode(code: string): Promise<AssetSearchResult | null> {
  const rows = await searchAssets({
    query: code,
    limit: EXACT_MATCH_LIMIT,
    // A label stays on a retired machine: its card still opens and shows the status.
    include_decommissioned: true,
  });
  const wanted = code.toLowerCase();
  return rows.find((row) => row.asset_code.toLowerCase() === wanted) ?? null;
}

export function readAsset(id: number): Promise<Asset> {
  return getAssetById(id);
}

export function readCatalog(): Promise<EquipmentTaxonomyCatalog> {
  return getEquipmentTaxonomyCatalog();
}

export async function readOpenWorkOrders(equipmentId: number): Promise<CardPage<WorkOrder>> {
  const page = await listWos({
    equipment_id: equipmentId,
    open_only: true,
    limit: CARD_LIST_LIMIT,
    offset: 0,
  });
  return cardPage(page);
}

export async function readOpenRequests(
  equipmentId: number,
): Promise<CardPage<InterventionRequest>> {
  const page = await listDis({
    equipment_id: equipmentId,
    open_only: true,
    limit: CARD_LIST_LIMIT,
    offset: 0,
  });
  return cardPage(page);
}

export function readHistory(assetId: number): Promise<AssetHistoryEvent[]> {
  return listAssetHistoryEvents({ asset_id: assetId, limit: CARD_HISTORY_LIMIT });
}

/**
 * The status in the screen's language: a status Maintafox ships is translated by code (as the
 * desktop), any other shows the label of the published list. Never the code.
 */
export function statusText(
  code: string,
  catalog: EquipmentTaxonomyCatalog | null,
  t: MobileT,
): string | null {
  const key = statusLabelKey(code);
  if (key) return t(`asset.${key}`);
  return findStatus(catalog, code)?.label ?? null;
}

export function criticalityText(
  code: string | null,
  catalog: EquipmentTaxonomyCatalog | null,
  t: MobileT,
): string | null {
  if (!code) return null;
  const key = criticalityLabelKey(code);
  if (key) return t(`asset.${key}`);
  return catalog?.criticalities.find((c) => c.code === code)?.label ?? null;
}

/** History entries the engine titles in English: the phone words them from their type. */
const WORDED_TYPES = new Set([
  "asset_created",
  "asset_updated",
  "decommissioned",
  "assignment_changed",
  "location_changed",
  "org_changed",
  "parent_changed",
  "child_changed",
  "wo_created",
  "wo_started",
  "wo_closed",
  "di_created",
  "di_closed",
  "pm_scheduled",
  "pm_executed",
  "failure_recorded",
  "meter_reading",
  "document_linked",
  "photo_added",
  "history_imported",
  "inspection_recorded",
]);

export function historyTitle(event: AssetHistoryEvent, t: MobileT): string {
  if (!WORDED_TYPES.has(event.event_type)) return event.title;
  return t(`asset.historyTitle.${event.event_type}`, { code: event.ref?.entity_code ?? "" }).trim();
}
