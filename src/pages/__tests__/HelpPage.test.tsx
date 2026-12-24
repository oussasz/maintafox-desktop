/**
 * In-app help: every signed-in user opens it; a module guide is listed and linked only when the
 * sidebar would show that module to the user (same right).
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { P, type PermissionName } from "@shared/rbac/permissions.generated";

const mockCan = vi.fn<(p: PermissionName) => boolean>();

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: mockCan }),
}));

vi.mock("@/hooks/use-module-capabilities", () => ({
  useModuleCapabilities: () => ({ capabilityMap: {}, loading: false }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "fr" },
  }),
}));

import { HelpPage } from "../HelpPage";

function renderPage() {
  return render(
    <MemoryRouter>
      <HelpPage />
    </MemoryRouter>,
  );
}

describe("HelpPage", () => {
  beforeEach(() => {
    mockCan.mockReset();
  });

  it("renders the intro, the good-to-know section and a linked guide for a permitted module", () => {
    mockCan.mockImplementation((p) => p === P.DI_VIEW);
    renderPage();

    expect(screen.getByText("intro.title")).toBeInTheDocument();
    expect(screen.getByText("good.title")).toBeInTheDocument();

    const card = screen.getByTestId("help-guide-requests");
    expect(card).toHaveTextContent("modules.requests.title");
    expect(card).toHaveTextContent("modules.requests.step4");
    expect(card.querySelector("a")?.getAttribute("href")).toBe("/requests");
  });

  it("starts the tour of a module from its guide, and offers none where there is no tour", () => {
    function Arrival() {
      const { pathname, state } = useLocation();
      return <p data-testid="arrival">{`${pathname} ${JSON.stringify(state)}`}</p>;
    }
    mockCan.mockImplementation(() => true);
    render(
      <MemoryRouter>
        <HelpPage />
        <Arrival />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("help-guide-sync")).not.toHaveTextContent("page.tour");
    const card = screen.getByTestId("help-guide-requests");
    fireEvent.click(within(card).getByRole("link", { name: "page.tour" }));
    expect(screen.getByTestId("arrival")).toHaveTextContent('/requests {"guidedTour":"requests"}');
  });

  it("neither lists nor links a module the user cannot open", () => {
    mockCan.mockImplementation((p) => p === P.DI_VIEW);
    renderPage();

    expect(screen.queryByTestId("help-guide-workOrders")).not.toBeInTheDocument();
    expect(screen.queryByTestId("help-guide-admin")).not.toBeInTheDocument();
    expect(screen.queryByTestId("help-guide-documentation")).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/work-orders"]')).toBeNull();
    expect(screen.queryByTestId("help-guide-sync")).not.toBeInTheDocument();
    // Always-open guides stay.
    expect(screen.getByTestId("help-guide-dashboard")).toBeInTheDocument();
  });

  it("lists the sync guide only with the settings right", () => {
    mockCan.mockImplementation((p) => p === P.ADM_SETTINGS);
    renderPage();
    expect(screen.getByTestId("help-guide-sync")).toBeInTheDocument();
  });

  it("follows the alternative rights of the Administration entry", () => {
    mockCan.mockImplementation((p) => p === P.ADM_ROLES);
    renderPage();
    expect(screen.getByTestId("help-guide-admin")).toBeInTheDocument();
  });

  it("filters the guides with the search box", () => {
    mockCan.mockImplementation(() => true);
    renderPage();
    expect(screen.getByTestId("help-guide-workOrders")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("page.searchPlaceholder"), {
      target: { value: "modules.requests.title" },
    });
    expect(screen.getByTestId("help-guide-requests")).toBeInTheDocument();
    expect(screen.queryByTestId("help-guide-workOrders")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("page.searchPlaceholder"), { target: { value: "zzz" } });
    expect(screen.getByText("page.noResults")).toBeInTheDocument();
  });
});
