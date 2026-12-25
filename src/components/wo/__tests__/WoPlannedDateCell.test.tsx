/** The list's date of a plan order with no start yet. */
import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { WoPlannedDateCell } from "@/components/wo/WoPlannedDateCell";
import { i18n, initI18n } from "@/i18n";
import type { WorkOrder } from "@shared/ipc-types";

const text = (extra: Partial<WorkOrder>) => {
  const wo = { status_code: "planning", planned_start: null, planned_end: null, ...extra };
  return render(<WoPlannedDateCell wo={wo as WorkOrder} />).container.textContent;
};

beforeAll(async () => {
  await initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces("ot");
});

describe("WoPlannedDateCell", () => {
  const pm_due_at = "2026-12-27T00:00:00Z";

  it("shows the plan's day, marked until the work begins", () => {
    expect(text({ pm_due_at })).toBe("27/12/2026Heure à choisir");
    expect(text({ pm_due_at, status_code: "in_progress" })).toBe("27/12/2026");
  });

  it("marks a late order, and says the due day only when it is not the day shown", () => {
    // Late against the day shown: the mark alone.
    expect(
      text({ planned_end: "2026-12-25T12:00:00Z", overdue: true, due_day: "2026-12-25" }),
    ).toBe("25/12/2026En retard");
    // A plan date passed while a later day was chosen: the date that makes it late is said.
    const later = { planned_end: "2026-12-26T12:00:00Z", pm_due_at, due_day: "2026-12-20" };
    expect(text({ ...later, overdue: true })).toBe("26/12/2026En retardéchéance 20/12");
    expect(text({ ...later, overdue: false })).toBe("26/12/2026");
    // Within the plan's tolerance the due day is after the plan's day shown.
    expect(text({ pm_due_at, overdue: true, due_day: "2026-12-29" })).toBe(
      "27/12/2026Heure à choisirEn retardéchéance 29/12",
    );
    // No date to show at all: still said.
    expect(text({ overdue: true, due_day: "2026-12-20" })).toBe("—En retardéchéance 20/12");
  });

  it("keeps the planned end, and nothing when there is no date to show", () => {
    expect(text({ pm_due_at, planned_end: "2026-12-30T12:00:00Z" })).toBe("30/12/2026");
    expect(text({ pm_due_at: null })).toBe("—");
  });
});
