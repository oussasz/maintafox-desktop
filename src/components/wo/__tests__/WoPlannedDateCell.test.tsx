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

  it("marks a late order, with the plan's date on hover when it has one", () => {
    expect(text({ pm_due_at, overdue: true })).toBe("27/12/2026Heure à choisirEn retard");
    const planned = { pm_due_at, planned_end: "2026-12-30T12:00:00Z", overdue: true };
    const { container } = render(<WoPlannedDateCell wo={planned as WorkOrder} />);
    expect(container.textContent).toBe("30/12/2026En retard");
    expect(container.querySelector("[title]")?.getAttribute("title")).toBe(
      "Échéance du plan : 27/12/2026",
    );
  });

  it("keeps the planned end, and nothing when there is no date to show", () => {
    expect(text({ pm_due_at, planned_end: "2026-12-30T12:00:00Z" })).toBe("30/12/2026");
    expect(text({ pm_due_at: null })).toBe("—");
  });
});
