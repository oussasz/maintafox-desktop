/**
 * "Engager au planning" is refused at its start for work that was started, closed or cancelled
 * after the backlog was read, before anything is typed in the dialog.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { PlanningPage } from "@/pages/PlanningPage";
import { usePlanningStore } from "@/stores/planning-store";

const i18nMock = vi.hoisted(() => ({
  t: (key: string) => key,
  i18n: { language: "en", resolvedLanguage: "en" },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nMock }));

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useAppToast: () => ({ toast }) }));

vi.mock("@/services/personnel-service", () => ({
  listActiveTeams: vi.fn().mockResolvedValue([]),
  listPersonnel: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  listTeamMembers: vi.fn().mockResolvedValue([]),
  getActiveRateCard: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/services/org-node-service", () => ({ listOrgTree: vi.fn().mockResolvedValue([]) }));
vi.mock("@/services/reference-service", () => ({
  listPublishedReferenceValuesByDomainCode: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/components/planning/PlanningBoard", () => ({ PlanningBoard: () => null }));
vi.mock("@/components/planning/PlanningCalendarView", () => ({ PlanningCalendarView: () => null }));
vi.mock("@/components/planning/CrewsWithoutSiteBanner", () => ({
  CrewsWithoutSiteBanner: () => null,
}));
vi.mock("@/components/planning/PlanningKpiSection", () => ({ PlanningKpiSection: () => null }));
vi.mock("@/components/planning/ProductionWindowDialog", () => ({
  ProductionWindowDialog: () => null,
}));
vi.mock("@/components/planning/PlanningBacklogRail", () => ({
  PlanningBacklogRail: ({
    ready,
    onSelectReady,
  }: {
    ready: { id: number }[];
    onSelectReady: (candidate: unknown) => void;
  }) => (
    <>
      {ready.map((c) => (
        <button key={c.id} type="button" onClick={() => onSelectReady(c)}>
          card-{c.id}
        </button>
      ))}
    </>
  ),
}));
vi.mock("@/components/planning/CommitDialog", () => ({
  CommitDialog: ({ open }: { open: boolean }) => (open ? <p>commit-dialog</p> : null),
}));

const card = { id: 9, source_type: "work_order", source_id: 33, readiness_status: "ready" };
const backlog = (candidates: (typeof card)[]) => ({ candidates, conflict_summary: [] }) as never;

const everything: PermissionContextValue = {
  permissions: [],
  isLoading: false,
  can: () => true,
  canAny: () => true,
  canAll: () => true,
  refresh: vi.fn(),
};

/** The page reads `[card]`; the next read, asked by the click, gives `next`. */
function renderPage(next: (typeof card)[]) {
  const noop = vi.fn().mockResolvedValue(undefined);
  usePlanningStore.setState({
    backlog: backlog([card]),
    loading: false,
    loadBacklog: vi.fn(async () => {
      usePlanningStore.setState({ backlog: backlog(next) });
    }),
    refreshBacklog: noop,
    loadCommitments: noop,
    loadCapacityRules: noop,
    loadPlanningWindows: noop,
    loadCapacityLoad: noop,
    loadGantt: noop,
    loadChangeLog: noop,
    loadBreakIns: noop,
    error: null,
  });
  render(
    <MemoryRouter>
      <PermissionContext.Provider value={everything}>
        <PlanningPage />
      </PermissionContext.Provider>
    </MemoryRouter>,
  );
}

describe("Engager au planning, at its start", () => {
  beforeEach(() => toast.mockClear());

  it("does not open the dialog for work no longer to be scheduled, and says so", async () => {
    renderPage([]);
    fireEvent.click(screen.getByRole("button", { name: "card-9" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "commitment.notToSchedule" }));
    expect(screen.queryByText("commit-dialog")).toBeNull();
  });

  it("opens it for work still to be scheduled", async () => {
    renderPage([card]);
    fireEvent.click(screen.getByRole("button", { name: "card-9" }));
    expect(await screen.findByText("commit-dialog")).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });
});
