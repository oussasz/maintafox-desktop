/**
 * Asset record page: header (title, actions), section rail driven by `?section=`, back to the
 * registry, invalid id.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const asset = {
  id: 7,
  entity_sync_id: "eq-7",
  asset_code: "PMP-101",
  asset_name: "Pompe d'alimentation",
  class_id: 1,
  class_code: "PUMP",
  class_name: "Pompe",
  family_code: null,
  family_name: null,
  subfamily_code: null,
  subfamily_name: null,
  criticality_value_id: 3,
  criticality_code: "C",
  criticality_to_review: false,
  status_code: "ACTIVE_IN_SERVICE",
  manufacturer: null,
  model: null,
  serial_number: null,
  maintainable_boundary: true,
  rams_schedule_reference_value_id: null,
  rams_schedule_reference_value_name: null,
  rams_utilization_factor: 1,
  org_node_id: 2,
  org_node_name: "Chaufferie",
  commissioned_at: null,
  decommissioned_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  deleted_at: null,
  row_version: 4,
};

const svc = {
  getAssetById: vi.fn(),
  listAssetChildren: vi.fn(),
};
vi.mock("@/services/asset-service", () => svc);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0 ? `${key} ${JSON.stringify(opts)}` : key,
    i18n: { language: "fr" },
  }),
}));

vi.mock("@/components/PermissionGate", () => ({
  PermissionGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// Section bodies, badges and dialogs are tested on their own.
const stub = (name: string) => ({ [name]: () => <div data-testid={name} /> });
vi.mock("@/components/assets/detail/AssetOverviewTab", () => stub("AssetOverviewTab"));
vi.mock("@/components/assets/detail/AssetStructureTab", () => stub("AssetStructureTab"));
vi.mock("@/components/assets/detail/AssetMaintenanceTab", () => stub("AssetMaintenanceTab"));
vi.mock("@/components/assets/detail/AssetMetersTab", () => stub("AssetMetersTab"));
vi.mock("@/components/assets/detail/AssetIsolationPointsTab", () =>
  stub("AssetIsolationPointsTab"),
);
vi.mock("@/components/assets/detail/AssetSparePartsTab", () => stub("AssetSparePartsTab"));
vi.mock("@/components/assets/detail/AssetDocumentsTab", () => stub("AssetDocumentsTab"));
vi.mock("@/components/assets/detail/AssetCriticalityTab", () => stub("AssetCriticalityTab"));
vi.mock("@/components/assets/detail/AssetRepeatFailureTab", () => stub("AssetRepeatFailureTab"));
vi.mock("@/components/assets/history/AssetHistoryView", () => stub("AssetHistoryView"));
vi.mock("@/components/assets/detail/AssetCommercialDialog", () => stub("AssetCommercialDialog"));
vi.mock("@/components/assets/AssetDecommissionModal", () => stub("AssetDecommissionModal"));
vi.mock("@/components/assets/AssetRecommissionDialog", () => stub("AssetRecommissionDialog"));
vi.mock("@/components/assets/AssetTransferDialog", () => stub("AssetTransferDialog"));
vi.mock("@/components/assets/AssetEditForm", () => stub("AssetEditForm"));
vi.mock("@/components/assets/AssetQrCode", () => stub("AssetQrCode"));
vi.mock("@/components/assets/AssetHealthBadge", () => stub("AssetHealthBadge"));
vi.mock("@/components/assets/AssetStatusBadge", () => stub("AssetStatusBadge"));
vi.mock("@/components/assets/CriticalityBadge", () => stub("CriticalityBadge"));
vi.mock("@/components/di/DiFormDialog", () => stub("DiFormDialog"));
vi.mock("@/components/wo/WoFormDialog", () => stub("WoFormDialog"));
vi.mock("@/hooks/use-formatters", () => ({ useFormatters: () => ({ formatDate: () => "—" }) }));
const taxonomy = vi.hoisted(() => ({ catalog: null as unknown }));
vi.mock("@/stores/equipment-taxonomy-store", () => ({
  useEquipmentTaxonomy: () => taxonomy,
}));

// The registry is mounted only for the old `?assetId=` links; its tables, filters and search are
// not under test here.
vi.mock("@/components/assets/AssetCreateForm", () => stub("AssetCreateForm"));
vi.mock("@/components/assets/AssetFilterBar", () => stub("AssetFilterBar"));
vi.mock("@/components/assets/AssetResultTable", () => stub("AssetResultTable"));
vi.mock("@/components/assets/EquipmentRegistryMetricCards", () =>
  stub("EquipmentRegistryMetricCards"),
);
vi.mock("@/components/data/DataTable", () => stub("DataTable"));
vi.mock("@/components/ui/ExportCsvButton", () => stub("ExportCsvButton"));
vi.mock("@/stores/asset-search-store", () => {
  const state = {
    results: [],
    total: 0,
    loading: false,
    loadingMore: false,
    error: null,
    filters: {},
    runSearch: vi.fn().mockResolvedValue(undefined),
    loadMore: vi.fn().mockResolvedValue(undefined),
    updateFilters: vi.fn().mockResolvedValue(undefined),
  };
  return { useAssetSearchStore: (sel: (s: typeof state) => unknown) => sel(state) };
});

const { AssetRecordPage } = await import("@/pages/assets/AssetRecordPage");
const { AssetRegistryPage } = await import("@/pages/assets/AssetRegistryPage");

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{`${loc.pathname}${loc.search}`}</div>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={["/equipment", url]} initialIndex={1}>
      <Where />
      <Routes>
        <Route path="/equipment" element={<AssetRegistryPage />} />
        <Route path="/equipment/:assetId" element={<AssetRecordPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  taxonomy.catalog = null;
  svc.getAssetById.mockReset().mockResolvedValue(asset);
  svc.listAssetChildren.mockReset().mockResolvedValue([{ effective_to: null }]);
});

describe("AssetRecordPage", () => {
  it("shows the title, the actions and the rail with the overview open", async () => {
    renderAt("/equipment/7");
    expect(
      await screen.findByRole("heading", { level: 1, name: /PMP-101.*Pompe d'alimentation/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "record.newDi" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "record.newWo" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "detail.tabs.overview" })).toBeTruthy();
    expect(screen.getByTestId("AssetOverviewTab")).toBeTruthy();
    expect(await screen.findByText(/record.components/)).toBeTruthy();
  });

  it("opens the section named in the address and keeps the choice in the address", async () => {
    renderAt("/equipment/7?section=meters");
    expect(await screen.findByTestId("AssetMetersTab")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "detail.tabs.meters" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "detail.tabs.spares" }));
    expect(await screen.findByTestId("AssetSparePartsTab")).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/equipment/7?section=spares");
    expect(
      screen.getByRole("button", { name: "detail.tabs.spares" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("goes back to the registry", async () => {
    renderAt("/equipment/7");
    fireEvent.click(await screen.findByRole("button", { name: "record.back" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/equipment"));
  });

  it("refuses an invalid id and still offers the way back", async () => {
    renderAt("/equipment/abc");
    expect(screen.getByText("record.invalidId")).toBeTruthy();
    expect(svc.getAssetById).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "record.back" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/equipment"));
  });

  it("sends an old /equipment?assetId= link to the record page", async () => {
    renderAt("/equipment?assetId=42");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/equipment/42"));
    await waitFor(() => expect(svc.getAssetById).toHaveBeenCalledWith(42));
  });

  it("disables the new request and work order actions on a retired asset", async () => {
    taxonomy.catalog = {
      statuses: [{ code: "ACTIVE_IN_SERVICE", semantic_tag: "retired" }],
    };
    renderAt("/equipment/7");
    const newDi = await screen.findByRole("button", { name: "record.newDi" });
    const newWo = screen.getByRole("button", { name: "record.newWo" });
    expect((newDi as HTMLButtonElement).disabled).toBe(true);
    expect((newWo as HTMLButtonElement).disabled).toBe(true);
  });

  it("enables them on an active asset", async () => {
    renderAt("/equipment/7");
    const newDi = await screen.findByRole("button", { name: "record.newDi" });
    expect((newDi as HTMLButtonElement).disabled).toBe(false);
  });
});
