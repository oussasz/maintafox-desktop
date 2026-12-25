/**
 * Planning > Gantt, a period typed by keyboard: the board keeps the last period it could read and
 * says what is wrong, and never hands the timeline a half-typed one. Real board and timeline.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PermissionContext, type PermissionContextValue } from "@/contexts/PermissionContext";
import { PlanningPage } from "@/pages/PlanningPage";
import { usePlanningStore } from "@/stores/planning-store";

const i18nMock = vi.hoisted(() => ({
  t: (key: string) => key,
  i18n: { language: "fr", resolvedLanguage: "fr" },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => i18nMock }));
vi.mock("@/hooks/use-toast", () => ({ useAppToast: () => ({ toast: vi.fn() }) }));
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
vi.mock("@/components/planning/use-skill-names", () => ({ useSkillNames: () => () => "" }));
vi.mock("@/components/planning/PlanningCalendarView", () => ({ PlanningCalendarView: () => null }));
vi.mock("@/components/planning/CrewsWithoutSiteBanner", () => ({
  CrewsWithoutSiteBanner: () => null,
}));
vi.mock("@/components/planning/PlanningKpiSection", () => ({ PlanningKpiSection: () => null }));
vi.mock("@/components/planning/ProductionWindowDialog", () => ({
  ProductionWindowDialog: () => null,
}));
vi.mock("@/components/planning/PlanningBacklogRail", () => ({ PlanningBacklogRail: () => null }));
vi.mock("@/components/planning/CommitDialog", () => ({ CommitDialog: () => null }));

const everything: PermissionContextValue = {
  permissions: [],
  isLoading: false,
  can: () => true,
  canAny: () => true,
  canAll: () => true,
  refresh: vi.fn(),
};

const loadGantt = vi.fn().mockResolvedValue(undefined);
/** The period of the last board read. */
const shown = () => {
  const asked = loadGantt.mock.lastCall?.[0] as { period_start: string; period_end: string };
  return [asked.period_start, asked.period_end];
};

/** Types `text` over the whole field, one key at a time, as a keyboard does. */
function typeOver(field: HTMLElement, text: string) {
  for (let i = 1; i <= text.length; i += 1) {
    fireEvent.change(field, { target: { value: text.slice(0, i) } });
  }
}

beforeAll(() => {
  vi.stubEnv("TZ", "Africa/Algiers");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2027, 0, 1, 0, 40));
  const noop = vi.fn().mockResolvedValue(undefined);
  usePlanningStore.setState({
    backlog: null,
    loading: false,
    loadBacklog: noop,
    refreshBacklog: noop,
    loadCommitments: noop,
    loadCapacityRules: noop,
    loadPlanningWindows: noop,
    loadCapacityLoad: noop,
    loadGantt,
    loadChangeLog: noop,
    loadBreakIns: noop,
    error: null,
  });
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Planning, the period typed by keyboard", () => {
  it("moves to the date typed in Du, and holds back what is not a period", async () => {
    render(
      <MemoryRouter initialEntries={["/planning?view=gantt"]}>
        <PermissionContext.Provider value={everything}>
          <PlanningPage />
        </PermissionContext.Provider>
      </MemoryRouter>,
    );
    const from = screen.getByLabelText(/filters\.periodStart/);
    const to = screen.getByLabelText(/filters\.periodEnd/);
    // The default period: 14 days from 1 January, on this PC's clock.
    await waitFor(() =>
      expect(shown()).toEqual(["2026-12-31T23:00:00.000Z", "2027-01-14T22:59:59.999Z"]),
    );

    // Walk 6: "Du" selected, 10/01/2027 written. The screen fell at the last digit.
    typeOver(from, "10/01/2027");
    await waitFor(() => expect(shown()[0]).toBe("2027-01-09T23:00:00.000Z"));
    expect(screen.queryByRole("alert")).toBeNull();

    typeOver(from, "1");
    expect(screen.getByRole("alert")).toHaveTextContent("period.incomplete");
    typeOver(from, "20/01/2027");
    expect(screen.getByRole("alert")).toHaveTextContent("period.reversed");
    // Nothing but whole periods ever reached the board.
    expect(shown()[0]).toBe("2027-01-09T23:00:00.000Z");
    for (const [asked] of loadGantt.mock.calls) {
      const { period_start, period_end } = asked as { period_start: string; period_end: string };
      expect(Date.parse(period_end)).toBeGreaterThan(Date.parse(period_start));
    }

    typeOver(to, "31/01/2027");
    await waitFor(() =>
      expect(shown()).toEqual(["2027-01-19T23:00:00.000Z", "2027-01-31T22:59:59.999Z"]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
