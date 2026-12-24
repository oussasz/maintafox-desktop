/**
 * The way out of a refusal: only a user who may switch the rules on gets the button; anyone else is
 * told to ask an administrator.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WorkingRulesLink } from "@/components/settings/WorkingRulesLink";
import { P } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
let held: string[] = [];
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: (right: string) => held.includes(right) }),
}));

beforeEach(() => vi.clearAllMocks());

describe("WorkingRulesLink", () => {
  it("opens the rules page for an administrator and closes the window over it", () => {
    held = [P.ADM_SETTINGS, P.ADM_ROLES];
    const onOpen = vi.fn();
    render(<WorkingRulesLink onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: "workingRulesLink.open" }));
    expect(navigate).toHaveBeenCalledWith("/settings?tab=rules");
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("workingRulesLink.ask")).toBeNull();
  });

  it.each([[[]], [[P.ADM_SETTINGS]], [[P.ADM_ROLES]]])(
    "tells anyone else to ask an administrator, with no button (%s)",
    (rights) => {
      held = rights;
      render(<WorkingRulesLink />);
      expect(screen.getByText("workingRulesLink.ask")).toBeInTheDocument();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );
});
