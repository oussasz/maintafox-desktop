/** Under a refusal no rule lifts: what to do, and the accounts page only for who may create one. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OtherVerifierHelp } from "@/components/wo/OtherVerifierHelp";
import enOt from "@/i18n/locale-data/en/ot.json";
import frOt from "@/i18n/locale-data/fr/ot.json";
import { P } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
let held: string[] = [];
// Creating an account is a plant-wide right: one held at a single site is not enough.
vi.mock("@/components/wo/WoSiteScope", () => ({
  usePlantWideAccess: () => ({ loading: false, can: (right: string) => held.includes(right) }),
}));

beforeEach(() => vi.clearAllMocks());

describe("OtherVerifierHelp", () => {
  it("opens the accounts for someone who may create one", () => {
    held = [P.ADM_USERS];
    render(<OtherVerifierHelp />);
    expect(screen.getByText("closeout.otherVerifier.accountCreate")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "closeout.otherVerifier.openUsers" }));
    expect(navigate).toHaveBeenCalledWith("/admin?tab=users");
  });

  it.each([[[]], [[P.ADM_ROLES]], [[P.ADM_SETTINGS]]])(
    "tells anyone else whom to ask, with no button (%s)",
    (rights) => {
      held = rights;
      render(<OtherVerifierHelp />);
      expect(screen.getByText("closeout.otherVerifier.accountAsk")).toBeInTheDocument();
      expect(screen.getByText("closeout.otherVerifier.signIn")).toBeInTheDocument();
      expect(screen.getByText("closeout.otherVerifier.close")).toBeInTheDocument();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it("names the page and the role as the app does, in both languages", () => {
    expect(frOt.closeout.otherVerifier.accountCreate).toContain("« Technicien de maintenance »");
    expect(enOt.closeout.otherVerifier.accountCreate).toContain('"Maintenance technician"');
  });
});
