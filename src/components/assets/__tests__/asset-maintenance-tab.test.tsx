/**
 * The maintenance section shows the cost / replacement value as a percentage: the profile gives
 * a fraction (0.15 = 15 %), so a 15 % ratio must never read "0,2 %".
 */

import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const svc = vi.hoisted(() => ({ getAssetMaintenanceProfile: vi.fn() }));
vi.mock("@/services/asset-registry-service", () => svc);
vi.mock("@/services/di-service", () => ({ listDis: vi.fn() }));
vi.mock("@/services/wo-service", () => ({ listWos: vi.fn() }));
vi.mock("@/lib/list-access", () => ({ useCanReadList: () => false }));
vi.mock("@/lib/wo-open-rule", () => ({ useWoOpenRuleText: () => () => "rule" }));
vi.mock("@/components/assets/detail/use-asset-ram-figures", () => ({
  useAssetRamFigures: () => ({ data: null, loading: false, error: null }),
}));
vi.mock("@/components/PermissionGate", () => ({ PermissionGate: () => null }));
vi.mock("@/components/ui/list-access-note", () => ({ ListAccessNote: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));

const { AssetMaintenanceTab } = await import("@/components/assets/detail/AssetMaintenanceTab");

const cost = (total: number) => ({ labor: total, parts: 0, services: 0, total });

describe("AssetMaintenanceTab cost / replacement value", () => {
  it("shows a 0.15 ratio as 15 %", async () => {
    svc.getAssetMaintenanceProfile.mockResolvedValue({
      asset_id: 7,
      include_descendants: false,
      asset_count: 1,
      work_order_count: 3,
      open_work_order_count: 0,
      open_work_order_rule: "open_work_to_do",
      failure_work_order_count: 1,
      planned_work_order_count: 2,
      downtime_hours: 4,
      last_failure_at: null,
      cost_lifetime: cost(15000),
      cost_since: null,
      cost_recent: cost(15000),
      recent_window_months: 12,
      cost_by_year: [],
      replacement_value: 100000,
      cost_to_replacement_ratio: 0.15,
      pm_plans: [],
    });
    const asset = { id: 7, row_version: 1 } as unknown as Parameters<
      typeof AssetMaintenanceTab
    >[0]["asset"];
    render(
      <MemoryRouter>
        <AssetMaintenanceTab asset={asset} />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/^15\s?%$/)).toBeInTheDocument();
  });
});
