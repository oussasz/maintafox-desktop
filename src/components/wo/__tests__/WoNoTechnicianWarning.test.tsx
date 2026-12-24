/** An open work order without a responsible shows on no phone: the sheet says so. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { WorkOrder } from "@shared/ipc-types";

import { WoNoTechnicianWarning } from "../WoNoTechnicianWarning";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function wo(overrides: Partial<WorkOrder>): WorkOrder {
  return {
    status_code: "planning",
    primary_responsible_id: null,
    assigned_team_id: null,
    ...overrides,
  } as WorkOrder;
}

describe("WoNoTechnicianWarning", () => {
  it.each(["draft", "planning", "ready", "in_progress", "on_hold"])(
    "warns on a %s order that names no technician",
    (status_code) => {
      render(<WoNoTechnicianWarning wo={wo({ status_code })} />);
      expect(screen.getByRole("status")).toHaveTextContent("detail.noTechnician.message");
      expect(screen.queryByText("detail.noTechnician.teamOnly")).toBeNull();
    },
  );

  it("says that a crew alone is not enough", () => {
    render(<WoNoTechnicianWarning wo={wo({ assigned_team_id: 4 })} />);
    expect(screen.getByText("detail.noTechnician.teamOnly")).toBeInTheDocument();
  });

  it("stays quiet when a technician is named", () => {
    render(<WoNoTechnicianWarning wo={wo({ primary_responsible_id: 7 })} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each(["completed", "closed", "cancelled"])("stays quiet on a %s order", (status_code) => {
    render(<WoNoTechnicianWarning wo={wo({ status_code })} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
