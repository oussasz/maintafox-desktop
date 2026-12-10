/** Address of an asset's record page (the equipment registry's `?assetId=` links redirect here). */
export function assetRecordPath(assetId: number): string {
  return `/equipment/${assetId}`;
}

/** Router state set when the record is opened from the registry or another record (not a deep link). */
export interface AssetRecordNavState {
  fromList?: boolean;
}
