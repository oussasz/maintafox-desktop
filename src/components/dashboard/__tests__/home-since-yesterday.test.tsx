/**
 * "Depuis hier": only the lists the user may open, only what is recent, the blocked work orders
 * with their reason, the people at work today with free hours; a source that fails says so.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { P } from "@shared/rbac/permissions.generated";

import { HomeSinceYesterdayPanel } from "../home/HomeSinceYesterdayPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "defaultValue" in opts ? `${key}` : key,
    i18n: { language: "en" },
  }),
}));

const perms = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !perms.denied.has(p),
    canAny: (...ps: string[]) => ps.some((p) => !perms.denied.has(p)),
    isLoading: false,
  }),
}));

const svc = vi.hoisted(() => ({
  listDis: vi.fn(),
  listWos: vi.fn(),
  getScheduleBacklogSnapshot: vi.fn(),
  listAvailabilityCalendar: vi.fn(),
}));
vi.mock("@/services/di-service", async (orig) => ({
  ...(await orig<object>()),
  listDis: svc.listDis,
}));
vi.mock("@/services/wo-service", async (orig) => ({
  ...(await orig<object>()),
  listWos: svc.listWos,
}));
vi.mock("@/services/planning-service", async (orig) => ({
  ...(await orig<object>()),
  getScheduleBacklogSnapshot: svc.getScheduleBacklogSnapshot,
}));
vi.mock("@/services/personnel-service", async (orig) => ({
  ...(await orig<object>()),
  listAvailabilityCalendar: svc.listAvailabilityCalendar,
}));

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{`${loc.pathname}${loc.search}`}</p>;
}

function renderPanel() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<HomeSinceYesterdayPanel />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600 * 1000).toISOString();

beforeEach(() => {
  perms.denied.clear();
  for (const f of Object.values(svc)) f.mockReset();
  svc.listDis.mockResolvedValue({
    items: [
      { id: 7, code: "DI-7", title: "Leak", asset_label: "P-101", submitted_at: hoursAgo(3) },
      { id: 6, code: "DI-6", title: "Old", asset_label: null, submitted_at: hoursAgo(80) },
    ],
    total: 2,
    hidden_outside_scope: 0,
  });
  svc.listWos.mockResolvedValue({
    items: [
      {
        id: 51,
        code: "OT-51",
        title: "Seal",
        asset_label: "P-101",
        nature_code: "corrective_immediate",
        created_at: hoursAgo(2),
      },
      {
        id: 50,
        code: "OT-50",
        title: "Grease",
        asset_label: null,
        nature_code: "preventive_predetermined",
        created_at: hoursAgo(2),
      },
    ],
    total: 2,
    hidden_outside_scope: 0,
    hidden_without_site: 0,
  });
  svc.getScheduleBacklogSnapshot.mockResolvedValue({
    candidates: [{ id: 9, source_id: 33, source_code: "OT-33", source_title: "Pump" }],
    conflict_summary: [
      { candidate_id: 9, blocker_codes: ["permit_not_ready", "permit_not_ready"] },
    ],
  });
  svc.listAvailabilityCalendar.mockResolvedValue([
    {
      personnel_id: 1,
      full_name: "Karim B.",
      team_name: "Mech",
      scheduled_minutes: 480,
      available_minutes: 300,
      has_critical_block: false,
    },
    {
      personnel_id: 2,
      full_name: "Away",
      team_name: null,
      scheduled_minutes: 480,
      available_minutes: 0,
      has_critical_block: true,
    },
  ]);
});

describe("HomeSinceYesterdayPanel", () => {
  it("lists recent requests and corrective work orders only, each opening its record", async () => {
    renderPanel();
    expect(await screen.findByText("DI-7 — Leak")).toBeTruthy();
    expect(screen.queryByText("DI-6 — Old")).toBeNull();
    expect(screen.getByText("OT-51 — Seal")).toBeTruthy();
    expect(screen.queryByText("OT-50 — Grease")).toBeNull();
    fireEvent.click(screen.getByText("DI-7 — Leak"));
    expect(screen.getByTestId("where").textContent).toBe("/requests?openDi=7");
  });

  it("shows each blocked work order once with its reason, and who is available today", async () => {
    renderPanel();
    expect(await screen.findByText("OT-33 — Pump")).toBeTruthy();
    expect(screen.getByText("blockers.permit_not_ready")).toBeTruthy();
    expect(screen.getByText("Karim B.")).toBeTruthy();
    expect(screen.queryByText("Away")).toBeNull();
  });

  it("leaves out what the user may not open and says so when a source fails", async () => {
    perms.denied.add(P.PER_VIEW);
    perms.denied.add(P.PLAN_VIEW);
    svc.listDis.mockRejectedValue(new Error("down"));
    renderPanel();
    await waitFor(() => expect(svc.listWos).toHaveBeenCalled());
    expect(await screen.findByText("OT-51 — Seal")).toBeTruthy();
    expect(screen.getByText("home.since.unavailable")).toBeTruthy();
    expect(svc.listAvailabilityCalendar).not.toHaveBeenCalled();
    expect(svc.getScheduleBacklogSnapshot).not.toHaveBeenCalled();
  });

  it("renders nothing without any of the four rights", () => {
    for (const p of [P.DI_VIEW, P.OT_VIEW, P.PLAN_VIEW, P.PER_VIEW]) perms.denied.add(p);
    const { container } = renderPanel();
    expect(container.querySelector("[data-testid='home-since-yesterday']")).toBeNull();
  });
});
