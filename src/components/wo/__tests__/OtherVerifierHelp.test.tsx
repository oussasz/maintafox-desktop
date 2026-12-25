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
/** Rights by org node: node 0 holds the plant-wide ones only. */
let heldAt: Record<number, string[]> = {};
vi.mock("@/hooks/use-access-at", () => ({
  useAccessAt: (node: number) => ({
    loading: false,
    failed: false,
    can: (right: string) => heldAt[node]?.includes(right) ?? false,
  }),
}));

beforeEach(() => vi.clearAllMocks());

function expectTheSteps() {
  for (const step of ["account", "signIn", "close"]) {
    expect(screen.getByText(`closeout.otherVerifier.${step}`)).toBeInTheDocument();
  }
}

describe("OtherVerifierHelp", () => {
  it("opens the accounts for someone who may create one", () => {
    heldAt = { 0: [P.ADM_USERS] };
    render(<OtherVerifierHelp />);
    expectTheSteps();
    fireEvent.click(screen.getByRole("button", { name: "closeout.otherVerifier.openUsers" }));
    expect(navigate).toHaveBeenCalledWith("/admin?tab=users");
  });

  it.each([
    ["no right (or rights not read yet)", {}],
    ["other administration rights", { 0: [P.ADM_ROLES, P.ADM_SETTINGS] }],
    ["the users right at one site only", { 7: [P.ADM_USERS] }],
  ])("gives the same steps without the button with %s", (_case, rights) => {
    heldAt = rights;
    render(<OtherVerifierHelp />);
    expectTheSteps();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the role as the app does and leaves out the person responsible", () => {
    const fr = frOt.closeout.otherVerifier.account;
    const en = enOt.closeout.otherVerifier.account;
    expect(fr).toContain("« Technicien de maintenance »");
    expect(fr).toContain("n'en était pas responsable");
    expect(en).toContain('"Maintenance technician"');
    expect(en).toContain("nor was responsible for it");
  });
});
