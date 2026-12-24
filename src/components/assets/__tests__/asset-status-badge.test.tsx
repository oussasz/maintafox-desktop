import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AssetStatusBadge } from "@/components/assets/AssetStatusBadge";
import { useSessionStore } from "@/store/session-store";
import { useBreakdownStopsStore } from "@/stores/breakdown-stops-store";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "fr" } }),
}));
vi.mock("@/stores/equipment-taxonomy-store", () => ({
  useEquipmentTaxonomy: () => ({ catalog: null }),
}));
const svc = vi.hoisted(() => ({ listBreakdownStops: vi.fn() }));
vi.mock("@/services/asset-search-service", () => svc);

describe("AssetStatusBadge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBreakdownStopsStore.setState({ byAsset: new Map(), userId: null, readAt: 0 });
    useSessionStore.setState({ info: null });
  });

  it("reads one list for every mark and shows the stopped machine with its order (B3)", async () => {
    svc.listBreakdownStops.mockResolvedValue([{ asset_id: 1, wo_id: 7, wo_code: "OT-0007" }]);
    render(
      <>
        <AssetStatusBadge code="MY_STATUS" assetId={1} />
        <AssetStatusBadge code="MY_STATUS" assetId={2} />
      </>,
    );
    expect(await screen.findByText("breakdownStop.label")).toBeInTheDocument();
    expect(screen.getByText("OT-0007")).toBeInTheDocument();
    expect(screen.getAllByText("MY_STATUS")).toHaveLength(1);
    expect(svc.listBreakdownStops).toHaveBeenCalledTimes(1);
  });

  it("goes back to the status of the record once the machine is returned to service", async () => {
    svc.listBreakdownStops.mockResolvedValueOnce([{ asset_id: 1, wo_id: null, wo_code: null }]);
    render(<AssetStatusBadge code="MY_STATUS" assetId={1} />);
    expect(await screen.findByText("breakdownStop.label")).toBeInTheDocument();
    svc.listBreakdownStops.mockResolvedValueOnce([]);
    useBreakdownStopsStore.setState({ readAt: 0 });
    useBreakdownStopsStore.getState().refresh(null);
    await waitFor(() => expect(screen.getByText("MY_STATUS")).toBeInTheDocument());
  });

  it("never shows one person the list another person read", async () => {
    svc.listBreakdownStops.mockResolvedValueOnce([{ asset_id: 1, wo_id: 7, wo_code: "OT-0007" }]);
    render(<AssetStatusBadge code="MY_STATUS" assetId={1} />);
    expect(await screen.findByText("OT-0007")).toBeInTheDocument();
    svc.listBreakdownStops.mockReturnValueOnce(new Promise(() => {}));
    act(() => useSessionStore.setState({ info: { user_id: 2 } as never }));
    expect(screen.queryByText("OT-0007")).toBeNull();
    expect(svc.listBreakdownStops).toHaveBeenCalledTimes(2);
  });

  it("asks nothing where no equipment is given", () => {
    render(<AssetStatusBadge code="MY_STATUS" />);
    expect(screen.getByText("MY_STATUS")).toBeInTheDocument();
    expect(svc.listBreakdownStops).not.toHaveBeenCalled();
  });
});
