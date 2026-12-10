import { StatusChip } from "@/components/ui/status-chip";
import {
  DI_STATUS_TONE,
  PERMIT_STATUS_TONE,
  PM_PLAN_LIFECYCLE_TONE,
  type Tone,
  WO_STATUS_TONE,
  toneOf,
} from "@/design-system/tone";

const TONE_MAPS: Record<string, Record<string, Tone>> = {
  work_orders: WO_STATUS_TONE,
  intervention_requests: DI_STATUS_TONE,
  work_permits: PERMIT_STATUS_TONE,
  pm_plans: PM_PLAN_LIFECYCLE_TONE,
};

/**
 * The status of a linked record. One place, so the status kinds of PR #401 (cycle segments for
 * OT/DI/permits, voyant for equipment) can replace the chip here without touching the cards.
 */
export function MessageRecordStatus({
  recordKind,
  statusCode,
  statusLabel,
}: {
  recordKind: string;
  statusCode: string | null;
  statusLabel: string | null;
}) {
  if (!statusLabel) return null;
  const map = TONE_MAPS[recordKind];
  const tone: Tone = map ? toneOf(map, statusCode) : "neutral";
  return <StatusChip label={statusLabel} tone={tone} />;
}
