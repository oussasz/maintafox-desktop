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
      render(<WoNoTechnicianWarning canEdit wo={wo({ status_code })} />);
      expect(screen.getByRole("status")).toHaveTextContent("detail.noTechnician.message");
      expect(screen.queryByText("detail.noTechnician.teamOnly")).toBeNull();
    },
  );

  it("says that a crew alone is not enough", () => {
    render(<WoNoTechnicianWarning canEdit wo={wo({ assigned_team_id: 4 })} />);
    expect(screen.getByText("detail.noTechnician.teamOnly")).toBeInTheDocument();
  });

  it.each([
    ["draft", "chooseLater"],
    ["planning", "chooseNow"],
    ["ready", "chooseNow"],
    ["in_progress", null],
    ["on_hold", null],
  ])("on a %s order says when the technician can be chosen", (status_code, hint) => {
    render(<WoNoTechnicianWarning canEdit wo={wo({ status_code })} />);
    expect(screen.queryByText(/detail\.noTechnician\.choose/)?.textContent ?? null).toBe(
      hint && `detail.noTechnician.${hint}`,
    );
  });

  it.each(["planning", "ready"])("asks nothing on a frozen %s order", (status_code) => {
    render(<WoNoTechnicianWarning canEdit wo={wo({ status_code, schedule_frozen: true })} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByText(/detail\.noTechnician\.choose/)).toBeNull();
  });

  it("asks nothing of a reader who cannot edit the order", () => {
    render(<WoNoTechnicianWarning canEdit={false} wo={wo({})} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByText(/detail\.noTechnician\.choose/)).toBeNull();
  });

  it("stays quiet when a technician is named", () => {
    render(<WoNoTechnicianWarning canEdit wo={wo({ primary_responsible_id: 7 })} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each(["completed", "closed", "cancelled"])("stays quiet on a %s order", (status_code) => {
    render(<WoNoTechnicianWarning canEdit wo={wo({ status_code })} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
