/**
 * The planner card counts the same backlog as the planning page: recalculated first, as the page
 * does on opening, for a person who may recalculate it.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetBacklogRefresh, refreshBacklogBeforeReading } from "@/services/planning-backlog";
import { P } from "@shared/rbac/permissions.generated";

import { HomePlanningPanel } from "../home/HomePlanningPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const perms = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !perms.denied.has(p),
    canAny: (...ps: string[]) => ps.some((p) => !perms.denied.has(p)),
    isLoading: false,
  }),
}));

const svc = vi.hoisted(() => ({ getHomePlanning: vi.fn(), refreshScheduleCandidates: vi.fn() }));
vi.mock("@/services/home-service", () => ({
  getHomePlanning: svc.getHomePlanning,
  HOME_PERIODS: [7, 30],
}));
vi.mock("@/services/planning-service", () => ({
  refreshScheduleCandidates: svc.refreshScheduleCandidates,
}));

const renderPanel = () =>
  render(
    <MemoryRouter>
      <HomePlanningPanel />
    </MemoryRouter>,
  );

beforeEach(() => {
  forgetBacklogRefresh();
  vi.restoreAllMocks();
  perms.denied.clear();
  svc.getHomePlanning.mockReset().mockReturnValue(new Promise(() => {}));
  svc.refreshScheduleCandidates.mockReset().mockResolvedValue({});
});

describe("HomePlanningPanel backlog", () => {
  it("recalculates before it reads", async () => {
    renderPanel();
    await waitFor(() => expect(svc.getHomePlanning).toHaveBeenCalled());
    expect(svc.refreshScheduleCandidates.mock.invocationCallOrder[0]).toBeLessThan(
      svc.getHomePlanning.mock.invocationCallOrder[0] as number,
    );
  });

  it("still reads when the recalculation fails", async () => {
    svc.refreshScheduleCandidates.mockRejectedValue(new Error("busy"));
    renderPanel();
    await waitFor(() => expect(svc.getHomePlanning).toHaveBeenCalled());
  });

  it("reads what is there for a person who may not recalculate", async () => {
    perms.denied.add(P.PLAN_EDIT);
    renderPanel();
    await waitFor(() => expect(svc.getHomePlanning).toHaveBeenCalled());
    expect(svc.refreshScheduleCandidates).not.toHaveBeenCalled();
  });

  it("asks silently: nobody asked for this call", async () => {
    renderPanel();
    await waitFor(() => expect(svc.refreshScheduleCandidates).toHaveBeenCalled());
    expect(svc.refreshScheduleCandidates).toHaveBeenCalledWith(expect.any(Object), {
      notifyOnError: false,
      promptStepUp: false,
    });
  });

  it("shares one recalculation and uses it again for a minute", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await Promise.all([refreshBacklogBeforeReading(), refreshBacklogBeforeReading()]);
    now.mockReturnValue(1_059_000);
    await refreshBacklogBeforeReading();
    expect(svc.refreshScheduleCandidates).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1_061_000);
    await refreshBacklogBeforeReading();
    expect(svc.refreshScheduleCandidates).toHaveBeenCalledTimes(2);
  });

  it("does not recalculate at a change of period, however old the last one", async () => {
    renderPanel();
    await waitFor(() => expect(svc.getHomePlanning).toHaveBeenCalledWith(7));
    forgetBacklogRefresh();
    fireEvent.click(screen.getAllByRole("radio")[1] as HTMLElement);
    await waitFor(() => expect(svc.getHomePlanning).toHaveBeenCalledWith(30));
    expect(svc.refreshScheduleCandidates).toHaveBeenCalledTimes(1);
  });
});
