/**
 * Dashboard links open the work-order and request lists on the same rule as the figure they
 * came from: the link's filter reaches the list query (backend rule), not a frontend look-alike.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canAny: () => true,
    canAll: () => true,
    permissions: [],
    isLoading: false,
  }),
}));
// Rights at a request's site (the detail dialog's decisions); not under test here.
vi.mock("@/hooks/use-access-at", () => ({
  useAccessAt: () => ({ can: () => true, loading: false }),
  useAccessAtNodes: () => ({ canAllAny: () => true, loading: false }),
}));

// The integrity view reports the reload signal it was given (its own load is not under test).
const integrity = vi.hoisted(() => ({ signals: [] as number[] }));
vi.mock("@/components/wo/WoIntegrityWorkbench", () => ({
  WoIntegrityWorkbench: ({ reloadSignal = 0 }: { reloadSignal?: number }) => {
    integrity.signals.push(reloadSignal);
    return <p data-testid="integrity-view">{reloadSignal}</p>;
  },
}));

import { PersonnelPage } from "@/pages/PersonnelPage";
import { RequestsPage } from "@/pages/RequestsPage";
import { WorkOrdersPage } from "@/pages/WorkOrdersPage";
import { useDiStore } from "@/stores/di-store";
import { usePersonnelStore } from "@/stores/personnel-store";
import { useWoStore } from "@/stores/wo-store";

function renderAt(path: string, page: JSX.Element) {
  return render(<MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>);
}

describe("work-order list links", () => {
  beforeEach(() => {
    useWoStore.getState().setFilter({ open_only: null, not_closed_only: null, overdue_only: null });
  });

  it("scope=overdue asks the list for overdue work only", async () => {
    renderAt("/work-orders?scope=overdue", <WorkOrdersPage />);
    await waitFor(() => expect(useWoStore.getState().filter.overdue_only).toBe(true));
    expect(useWoStore.getState().filter.open_only ?? null).toBeNull();
  });

  it("scope=not_closed asks the list for work orders not yet closed", async () => {
    renderAt("/work-orders?scope=not_closed", <WorkOrdersPage />);
    await waitFor(() => expect(useWoStore.getState().filter.not_closed_only).toBe(true));
    expect(useWoStore.getState().filter.open_only ?? null).toBeNull();
    expect(useWoStore.getState().filter.overdue_only ?? null).toBeNull();
  });

  it("scope=open asks the list for open work by the count's rule", async () => {
    renderAt("/work-orders?scope=open", <WorkOrdersPage />);
    await waitFor(() => expect(useWoStore.getState().filter.open_only).toBe(true));
    expect(useWoStore.getState().filter.lifecycle_states ?? null).toBeNull();
  });
});

describe("work-order Refresh in the integrity view", () => {
  it("reloads the integrity workbench, not the hidden list", async () => {
    localStorage.setItem("wo-view-mode", "integrity");
    const loadWos = vi.fn(() => Promise.resolve());
    useWoStore.setState({ loadWos } as never);
    try {
      renderAt("/work-orders", <WorkOrdersPage />);
      expect(await screen.findByTestId("integrity-view")).toHaveTextContent("0");
      loadWos.mockClear();
      fireEvent.click(screen.getByRole("button", { name: /refresh|actualiser/i }));
      await waitFor(() => expect(screen.getByTestId("integrity-view")).toHaveTextContent("1"));
      expect(loadWos).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem("wo-view-mode");
    }
  });
});

describe("request list links", () => {
  beforeEach(() => {
    useDiStore.getState().setFilter({ open_only: null, waiting_days: null });
  });

  it("waiting=7 asks the list for requests waiting at least 7 days", async () => {
    renderAt("/requests?waiting=7", <RequestsPage />);
    await waitFor(() => expect(useDiStore.getState().filter.waiting_days).toBe(7));
  });

  it("scope=open asks the list for open requests by the count's rule", async () => {
    renderAt("/requests?scope=open", <RequestsPage />);
    await waitFor(() => expect(useDiStore.getState().filter.open_only).toBe(true));
    expect(useDiStore.getState().filter.status ?? null).toBeNull();
  });
});

// Leaving a list and coming back: the store kept the filter, so the page has to show it.
describe("a list that is still narrowed after coming back", () => {
  const resetButton = () =>
    screen.getByRole("button", { name: /smartFilter\.reset|reset filters|réinitialiser/i });

  it("work orders: shows the searched text and lets it be reset", async () => {
    useWoStore.getState().setFilter({ search: "OT-0042" });
    renderAt("/work-orders", <WorkOrdersPage />);
    expect(screen.getByDisplayValue("OT-0042")).toBeInTheDocument();
    expect(resetButton()).toBeEnabled();
    fireEvent.click(resetButton());
    await waitFor(() => expect(useWoStore.getState().filter.search).toBeNull());
    expect(screen.queryByDisplayValue("OT-0042")).toBeNull();
  });

  it("work orders: a chosen filter without any search text can be reset too", () => {
    useWoStore.getState().setFilter({ search: null, overdue_only: true });
    renderAt("/work-orders", <WorkOrdersPage />);
    expect(resetButton()).toBeEnabled();
    fireEvent.click(resetButton());
    expect(useWoStore.getState().filter.overdue_only).toBeNull();
  });

  it("work orders: a filter that lives only as long as its link leaves no chip behind", async () => {
    useWoStore.getState().setFilter({
      equipment_id: 12,
      completed_from: "2026-01-01T00:00:00Z",
      completed_to: "2026-02-01T00:00:00Z",
    });
    renderAt("/work-orders", <WorkOrdersPage />);
    await waitFor(() => expect(useWoStore.getState().filter.equipment_id).toBeNull());
    expect(useWoStore.getState().filter.completed_from).toBeNull();
    expect(screen.queryByText("#12")).toBeNull();
    expect(resetButton()).toBeDisabled();
  });

  it("requests: shows the searched text and lets it be reset", async () => {
    useDiStore.getState().setFilter({ search: "DI-0007" });
    renderAt("/requests", <RequestsPage />);
    expect(await screen.findByDisplayValue("DI-0007")).toBeInTheDocument();
    expect(resetButton()).toBeEnabled();
    fireEvent.click(resetButton());
    await waitFor(() => expect(useDiStore.getState().filter.search).toBeNull());
  });

  it("personnel: ?new=team opens the team form over its tab, once", async () => {
    let address = "";
    function Address() {
      address = useLocation().search;
      return null;
    }
    render(
      <MemoryRouter initialEntries={["/personnel?tab=teams&new=team"]}>
        <PersonnelPage />
        <Address />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    // Gone from the address: closing the form or coming back does not open it again.
    expect(address).toBe("?tab=teams");
  });

  it("personnel: shows the searched text and lets it be reset", async () => {
    usePersonnelStore.getState().setFilter({ search: "Karim" });
    renderAt("/personnel", <PersonnelPage />);
    expect(await screen.findByDisplayValue("Karim")).toBeInTheDocument();
    expect(resetButton()).toBeEnabled();
    fireEvent.click(resetButton());
    await waitFor(() => expect(usePersonnelStore.getState().filter.search).toBeNull());
  });
});
