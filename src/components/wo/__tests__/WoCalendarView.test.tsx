/** The order calendar shows a plan order with no hour yet on its due day. Fixed clock. */
import { render, screen } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { WoCalendarView } from "@/components/wo/WoCalendarView";
import { i18n, initI18n } from "@/i18n";
import type { WorkOrder } from "@shared/ipc-types";

const order = (code: string, extra: Partial<WorkOrder>) =>
  ({ id: code.length, code, title: "Graissage", status_code: "planning", ...extra }) as WorkOrder;

beforeAll(async () => {
  await initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces("ot");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 15, 9, 0));
});
afterAll(() => vi.useRealTimers());

describe("WoCalendarView", () => {
  it("marks a plan order with no start as time to be set, and only that one", () => {
    render(
      <WoCalendarView
        items={[
          order("OT-PLAN", { planned_start: null, pm_due_at: "2026-12-27T00:00:00Z" }),
          order("OT-HOURED", {
            planned_start: "2026-12-18T08:00:00Z",
            pm_due_at: "2026-12-27T00:00:00Z",
          }),
        ]}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /OT-PLAN.*Heure à choisir/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /OT-HOURED/ }).getAttribute("aria-label"),
    ).not.toContain("Heure à choisir");
  });

  it("says the due day of a late order sitting on another day", () => {
    render(
      <WoCalendarView
        items={[
          order("OT-SAME", {
            planned_start: "2026-12-10T08:00:00Z",
            overdue: true,
            due_day: "2026-12-10",
          }),
          order("OT-EARLIER", {
            planned_start: "2026-12-18T08:00:00Z",
            overdue: true,
            due_day: "2026-12-12",
          }),
        ]}
        onSelect={vi.fn()}
      />,
    );
    const name = (code: RegExp) =>
      screen.getByRole("button", { name: code }).getAttribute("aria-label");
    expect(name(/OT-SAME/)).toContain("En retard");
    expect(name(/OT-SAME/)).not.toContain("échéance");
    expect(name(/OT-EARLIER/)).toContain("En retard · échéance 12/12");
    // Written in the month cell too, not only when pointed at.
    expect(screen.getByRole("button", { name: /OT-EARLIER/ })).toHaveTextContent("échéance 12/12");
  });

  // A planning board drop saves the instant; the calendar reads its day on this PC.
  it("places a planned start on the day this PC sees, also around midnight", () => {
    // Pinned east of UTC: on a UTC machine the UTC day and the PC's day are the same.
    vi.stubEnv("TZ", "Africa/Algiers");
    render(
      <WoCalendarView
        items={[
          order("OT-NIGHT", { planned_start: new Date(2026, 11, 12, 0, 30).toISOString() }),
          order("OT-EVENING", { planned_start: new Date(2026, 11, 13, 23, 30).toISOString() }),
          order("OT-DAY-ONLY", { planned_start: "2026-12-16" }),
        ]}
        onSelect={vi.fn()}
      />,
    );
    const dayOf = (code: RegExp) =>
      screen.getByRole("button", { name: code }).parentElement?.parentElement?.firstElementChild
        ?.textContent;
    expect(dayOf(/OT-NIGHT/)).toBe("12");
    expect(dayOf(/OT-EVENING/)).toBe("13");
    expect(dayOf(/OT-DAY-ONLY/)).toBe("16");
    vi.unstubAllEnvs();
  });
});
