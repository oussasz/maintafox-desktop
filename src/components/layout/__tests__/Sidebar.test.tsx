import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { Sidebar } from "@/components/layout/Sidebar";
import { defaultNavItems, appRoutes } from "@/navigation/nav-registry";
import type { AiStatus } from "@/services/ai-service";
import { useAiStore } from "@/store/ai-store";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

const webviewWindowCtor = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/webviewWindow", () => ({ WebviewWindow: webviewWindowCtor }));

const mockCan = vi.fn((_permission: PermissionName) => true);

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (permission: PermissionName) => mockCan(permission),
    canAny: (...permissions: PermissionName[]) => permissions.some((p) => mockCan(p)),
    canAll: (...permissions: PermissionName[]) => permissions.every((p) => mockCan(p)),
    permissions: [],
    isLoading: false,
    refresh: async () => undefined,
  }),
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

const ALL_PERMISSIONS = [
  ...new Set(
    defaultNavItems
      .filter((i): i is typeof i & { requiredPermission: PermissionName } => !!i.requiredPermission)
      .map((i) => i.requiredPermission),
  ),
];

function renderSidebar() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Sidebar items={defaultNavItems} />
    </MemoryRouter>,
  );
}

describe("Sidebar ΓÇö permission-based filtering", () => {
  beforeEach(() => {
    mockCan.mockReset();
    mockCan.mockImplementation(() => true);
  });

  it("V1 - Admin sees every nav item", async () => {
    mockCan.mockImplementation((permission: PermissionName) =>
      ALL_PERMISSIONS.includes(permission),
    );
    renderSidebar();

    // The AI assistant stays hidden until a model is installed on the PC (ADR-006).
    const withoutAi = appRoutes.filter((r) => !r.aiAssistant).length;
    await waitFor(() => {
      const links = screen.getAllByRole("link");
      expect(links).toHaveLength(withoutAi);
    });

    expect(screen.getAllByRole("link")).toHaveLength(withoutAi);
  });

  it("V2 ΓÇö Non-admin sees only permitted modules (unauthorized hidden, not greyed)", async () => {
    const allowed = new Set<PermissionName>([P.EQ_VIEW, P.DI_VIEW]);
    mockCan.mockImplementation((permission: PermissionName) => allowed.has(permission));
    renderSidebar();

    await waitFor(() => {
      expect(screen.getAllByRole("link")).toHaveLength(5);
    });

    expect(screen.getByText("nav.dashboard")).toBeInTheDocument();
    expect(screen.getByText("nav.equipment")).toBeInTheDocument();
    expect(screen.getByText("nav.requests")).toBeInTheDocument();
    expect(screen.getByText("nav.settings")).toBeInTheDocument();

    expect(screen.queryByText("nav.workOrders")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.users")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.notifications")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.profile")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.planning")).not.toBeInTheDocument();
  });

  it("Dashboard, Settings and Help are always visible regardless of role", async () => {
    mockCan.mockImplementation(() => false);
    renderSidebar();

    await waitFor(() => {
      expect(screen.getAllByRole("link")).toHaveLength(3);
    });

    expect(screen.getByText("nav.dashboard")).toBeInTheDocument();
    expect(screen.getByText("nav.settings")).toBeInTheDocument();
    expect(screen.queryByText("nav.notifications")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.profile")).not.toBeInTheDocument();
  });

  it("empty groups are hidden when all children are filtered out", async () => {
    mockCan.mockImplementation((permission: PermissionName) => permission === P.EQ_VIEW);
    renderSidebar();

    await waitFor(() => {
      expect(screen.getAllByRole("link")).toHaveLength(4);
    });

    expect(screen.queryByText("nav.groups.planning")).not.toBeInTheDocument();
    expect(screen.queryByText("nav.groups.compliance")).not.toBeInTheDocument();
    expect(screen.getByText("nav.groups.core")).toBeInTheDocument();
  });
  it("a role administrator without user management still reaches Administration", async () => {
    // The /admin route opens with adm.users OR adm.roles; the menu entry follows the same rule.
    mockCan.mockImplementation((permission: PermissionName) => permission === P.ADM_ROLES);
    renderSidebar();

    expect(await screen.findByText("nav.users")).toBeInTheDocument();
  });
});

describe("Sidebar - same-window navigation", () => {
  it("never opens another window and changes the route in place", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const { useLocation } = await import("react-router-dom");
    mockCan.mockImplementation(() => true);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    const probe = { path: "" };
    function Probe() {
      probe.path = useLocation().pathname;
      return null;
    }
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Sidebar items={defaultNavItems} />
        <Probe />
      </MemoryRouter>,
    );
    const links = screen.getAllByRole("link");
    const link = links.find((l) => l.getAttribute("href") !== "/") as HTMLElement;
    const href = link.getAttribute("href") as string;
    expect(href.startsWith("/")).toBe(true);
    expect(link.getAttribute("target")).toBe("_self");

    fireEvent.click(link);
    expect(probe.path).toBe(href.split("?")[0]);

    // modifier and middle clicks are suppressed and still route in place
    const other = links.find((l) => l !== link && l.getAttribute("href") !== "/") as HTMLElement;
    const otherPath = (other.getAttribute("href") as string).split("?")[0];
    expect(fireEvent.click(other, { ctrlKey: true })).toBe(false);
    expect(probe.path).toBe(otherPath);
    expect(
      fireEvent(link, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 })),
    ).toBe(false);
    expect(probe.path).toBe(href.split("?")[0]);
    // a right click with a modifier is left to the context menu: no navigation, not prevented
    expect(
      fireEvent(
        other,
        new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2, ctrlKey: true }),
      ),
    ).toBe(true);
    expect(probe.path).toBe(href.split("?")[0]);
    expect(openSpy).not.toHaveBeenCalled();
    expect(webviewWindowCtor).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });
});

describe("Sidebar - menu rail (2026-12 redesign)", () => {
  beforeEach(() => {
    mockCan.mockReset();
    mockCan.mockImplementation(() => true);
    window.localStorage.clear();
  });

  function renderAt(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Sidebar items={defaultNavItems} />
      </MemoryRouter>,
    );
  }

  it("keeps every group title, in the registry order", () => {
    renderAt("/");
    const titles = screen
      .getAllByRole("button", { expanded: false })
      .concat(screen.getAllByRole("button", { expanded: true }))
      .map((b) => b.textContent);
    const expected = defaultNavItems.filter((i) => i.isGroupHeader).map((i) => i.labelKey);
    for (const key of expected) expect(titles).toContain(key);
    const order = screen
      .getAllByRole("button")
      .map((b) => b.textContent ?? "")
      .filter((text) => text.startsWith("nav.groups."));
    expect(order).toEqual(expected);
  });

  it("opens Operations and the active page's group; other groups start closed and inert", () => {
    renderAt("/inventory");
    const core = screen.getByRole("button", { name: /nav\.groups\.core/ });
    const inventory = screen.getByRole("button", { name: /nav\.groups\.inventory/ });
    const planning = screen.getByRole("button", { name: /nav\.groups\.planning/ });
    expect(core).toHaveAttribute("aria-expanded", "true");
    expect(inventory).toHaveAttribute("aria-expanded", "true");
    expect(planning).toHaveAttribute("aria-expanded", "false");
    const planningBody = document.getElementById(planning.getAttribute("aria-controls") as string);
    expect(planningBody).toHaveAttribute("inert");
    // Still in the menu, one click away.
    expect(planningBody?.querySelector('a[href="/planning"]')).not.toBeNull();
  });

  it("a group title opens and closes its group, and the choice is kept", async () => {
    const { fireEvent } = await import("@testing-library/react");
    renderAt("/");
    const planning = screen.getByRole("button", { name: /nav\.groups\.planning/ });
    fireEvent.click(planning);
    expect(planning).toHaveAttribute("aria-expanded", "true");
    const body = document.getElementById(planning.getAttribute("aria-controls") as string);
    expect(body).not.toHaveAttribute("inert");
    expect(
      JSON.parse(window.localStorage.getItem("maintafox.menu.openGroups") ?? "{}"),
    ).toMatchObject({ "g-planning": true });
    fireEvent.click(planning);
    expect(planning).toHaveAttribute("aria-expanded", "false");
  });

  it("marks the active page for the cut-out tab and for assistive technology", () => {
    renderAt("/work-orders/12");
    const link = screen.getByRole("link", { name: /nav\.workOrders/ });
    expect(link).toHaveAttribute("aria-current", "page");
    expect(link).toHaveAttribute("data-notch-host", "true");
    expect(document.querySelectorAll('[data-notch-host="true"]')).toHaveLength(1);
  });

  it("puts the tab on the group title while the active page's group is closed", async () => {
    const { fireEvent } = await import("@testing-library/react");
    renderAt("/pm");
    const planning = screen.getByRole("button", { name: /nav\.groups\.planning/ });
    expect(planning).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(planning);
    expect(planning).toHaveAttribute("data-notch-host", "true");
    expect(screen.getByRole("link", { name: /nav\.pm/ })).not.toHaveAttribute("data-notch-host");
  });

  it("an entry hidden by permissions stays hidden when its group is opened", async () => {
    const { fireEvent } = await import("@testing-library/react");
    mockCan.mockImplementation((permission: PermissionName) => permission !== P.PM_VIEW);
    renderAt("/");
    const planning = screen.getByRole("button", { name: /nav\.groups\.planning/ });
    fireEvent.click(planning);
    expect(planning).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: /nav\.planning/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /nav\.pm/ })).not.toBeInTheDocument();
  });

  it("folds and unfolds the menu from its own button", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const { useAppStore } = await import("@/store/app-store");
    useAppStore.setState({ sidebarCollapsed: false });
    renderAt("/");
    fireEvent.click(screen.getByRole("button", { name: "sidebar.collapse" }));
    expect(useAppStore.getState().sidebarCollapsed).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "sidebar.expand" }));
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });
});

describe("Sidebar — local AI assistant (ADR-006)", () => {
  const status: AiStatus = {
    supported: true,
    totalRamGb: 16,
    availableRamGb: 8,
    engineBundled: true,
    recommendedModelId: "standard",
    installedModelId: null,
    enabled: true,
    ready: false,
    engine: "off",
    transferRunning: false,
    models: [],
  };

  beforeEach(() => {
    mockCan.mockReset();
    mockCan.mockImplementation(() => true);
    useAiStore.setState({ status: null, engine: "off" });
  });

  it("is hidden while no model is installed, for a user", async () => {
    mockCan.mockImplementation((p: PermissionName) => p !== P.IA_MANAGE);
    useAiStore.setState({ status });
    renderSidebar();
    await waitFor(() => expect(screen.getAllByRole("link").length).toBeGreaterThan(0));
    expect(screen.queryByText("nav.assistant")).not.toBeInTheDocument();
  });

  it("is greyed and leads to Settings for a person who may install it", async () => {
    useAiStore.setState({ status });
    renderSidebar();
    const link = (await screen.findByText("nav.assistant")).closest("a");
    expect(link).toHaveAttribute("href", "/settings?tab=assistant");
    expect(link?.className).toContain("opacity-50");
  });

  it("opens the assistant once installed, with no light (the voyant is for equipment)", async () => {
    useAiStore.setState({
      status: { ...status, installedModelId: "standard", ready: true },
      engine: "ready",
    });
    renderSidebar();
    const link = (await screen.findByText("nav.assistant")).closest("a");
    expect(link).toHaveAttribute("href", "/assistant");
    expect(screen.queryByTestId("ai-rail-working")).not.toBeInTheDocument();
  });

  it("marks the assistant while it works", async () => {
    useAiStore.setState({
      status: { ...status, installedModelId: "standard", ready: true },
      engine: "busy",
    });
    renderSidebar();
    expect(await screen.findByTestId("ai-rail-working")).toBeInTheDocument();
  });

  it("keeps the working mark on the icon when the menu is folded", async () => {
    const { useAppStore } = await import("@/store/app-store");
    useAiStore.setState({
      status: { ...status, installedModelId: "standard", ready: true },
      engine: "busy",
    });
    useAppStore.setState({ sidebarCollapsed: true });
    try {
      renderSidebar();
      expect(await screen.findByTestId("ai-rail-working-folded")).toBeInTheDocument();
    } finally {
      useAppStore.setState({ sidebarCollapsed: false });
    }
  });
});
