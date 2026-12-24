import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PermissionRoute } from "@/components/auth/PermissionRoute";
import { i18n, initI18n } from "@/i18n/config";
import { useLicenceModulesStore } from "@/stores/licence-modules-store";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

const granted = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    isLoading: false,
    can: (p: string) => granted.names.includes(p),
    canAny: (...ps: string[]) => ps.some((p) => granted.names.includes(p)),
    canAll: (...ps: string[]) => ps.every((p) => granted.names.includes(p)),
  }),
}));

const open = (guard: { permission?: PermissionName; anyOf?: PermissionName[] }) =>
  render(
    <MemoryRouter initialEntries={["/x"]}>
      <Routes>
        <Route element={<PermissionRoute {...guard} />}>
          <Route path="/x" element={<p>the screen</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );

beforeEach(async () => {
  if (!i18n.isInitialized) initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["errors", "shell"]);
  useLicenceModulesStore.setState({ map: { permits: false }, loaded: true });
});
afterEach(() => {
  cleanup();
  granted.names = [];
  useLicenceModulesStore.setState({ map: {}, loaded: false });
});

describe("a screen whose module is not in the licence", () => {
  it("says so and names the module, instead of refusing the access", () => {
    open({ permission: P.PTW_VIEW });
    expect(screen.getByRole("alert")).toHaveTextContent("Module non inclus dans votre licence");
    expect(screen.getByRole("alert")).toHaveTextContent(i18n.t("shell:nav.permits"));
  });

  it("still refuses the access when the module is there and the right is missing", () => {
    open({ permission: P.OT_VIEW });
    expect(screen.getByRole("alert")).toHaveTextContent("Accès non autorisé");
  });

  it("opens with another right of an included module, and refuses the access without it", () => {
    granted.names = [P.OT_VIEW];
    open({ anyOf: [P.PTW_VIEW, P.OT_VIEW] });
    expect(screen.getByText("the screen")).toBeInTheDocument();
    cleanup();
    granted.names = [];
    open({ anyOf: [P.PTW_VIEW, P.OT_VIEW] });
    expect(screen.getByRole("alert")).toHaveTextContent("Accès non autorisé");
  });
});
