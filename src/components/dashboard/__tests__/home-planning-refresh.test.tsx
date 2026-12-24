/**
 * The planner card counts the same backlog as the planning page: recalculated first, as the page
 * does on opening, for a person who may recalculate it.
 */
import { render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
});
