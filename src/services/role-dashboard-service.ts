import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";
import type { RoleDashboardFilter, RoleDashboardKpis } from "@shared/ipc-types";

/**
 * Figures of the "Tableaux de bord" role tabs (KPI-068 to KPI-080), computed in Rust
 * (`analytics::role_dashboard`); each figure is null when the reader lacks its permission on the
 * chosen sites. No formula is recomputed here.
 */

const CountPairSchema = z.object({ current: z.number(), previous: z.number() });
const AmountPairSchema = z.object({ current: z.number(), previous: z.number() });
const RatioSchema = z.object({
  numerator: z.number(),
  denominator: z.number(),
  value_pct: z.number().nullable(),
});
const RatioPairSchema = z.object({ current: RatioSchema, previous: RatioSchema });

const NatureSplitSchema = z.object({
  preventive: z.number(),
  condition_based: z.number(),
  improvement: z.number(),
  corrective: z.number(),
  emergency: z.number(),
  unclassified: z.number(),
});
const WorkMixAmountsSchema = z.object({
  hours: NatureSplitSchema,
  work_orders: NatureSplitSchema,
});

const CostSplitSchema = z.object({
  labor: z.number(),
  parts: z.number(),
  services: z.number(),
  other: z.number(),
  total: z.number(),
});

const RoleDashboardKpisSchema: z.ZodType<RoleDashboardKpis> = z.object({
  period_days: z.number(),
  org_node_id: z.number().nullable(),
  period_start: z.string(),
  period_end: z.string(),
  previous_start: z.string(),
  reliability_window_days: z.number(),
  work_mix_monthly: z
    .object({
      basis: z.enum(["hours", "count"]),
      months: z.array(
        WorkMixAmountsSchema.extend({
          month: z.string(),
          from: z.string(),
          to: z.string(),
        }),
      ),
      current: WorkMixAmountsSchema,
      previous: WorkMixAmountsSchema,
    })
    .nullable(),
  bad_actors: z
    .array(
      z.object({
        equipment_id: z.number(),
        asset_code: z.string(),
        asset_label: z.string(),
        downtime_hours: AmountPairSchema,
        failure_count: CountPairSchema,
        cost: AmountPairSchema.nullable(),
      }),
    )
    .nullable(),
  cost_split_monthly: z
    .object({
      months: z.array(
        z.object({
          month: z.string(),
          from: z.string(),
          to: z.string(),
          cost: CostSplitSchema,
        }),
      ),
      current: CostSplitSchema,
      previous: CostSplitSchema,
    })
    .nullable(),
  wo_ageing: z
    .object({
      at: z.string(),
      buckets: z.array(
        z.object({
          min_days: z.number(),
          max_days: z.number().nullable(),
          work_orders: z.number(),
        }),
      ),
    })
    .nullable(),
  hse: z.object({
    permits: z
      .object({
        issued: CountPairSchema,
        suspensions: CountPairSchema,
        overdue_handback: CountPairSchema,
        forced_removals: CountPairSchema,
        self_approvals: CountPairSchema,
      })
      .nullable(),
    safety_pm_overdue: z
      .object({
        current: z.number(),
        previous: z.number(),
        safety_critical_min_score: z.number(),
        equipment_without_assessment: z.number(),
      })
      .nullable(),
  }),
  repeat_failures: z
    .object({
      share: RatioPairSchema,
      flagged: CountPairSchema,
      min_failures: z.number(),
      window_days: z.number(),
    })
    .nullable(),
  inventory: z
    .object({
      accuracy: RatioPairSchema,
      self_approved: CountPairSchema,
    })
    .nullable(),
});

export async function getRoleDashboardKpis(
  filter: RoleDashboardFilter,
): Promise<RoleDashboardKpis> {
  const raw = await invoke<unknown>("get_role_dashboard_kpis", { filter });
  return RoleDashboardKpisSchema.parse(raw);
}
