/** The guidance in the running app: what opens by itself, once, and what never does. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSessionStore } from "@/store/session-store";
import { useGuidanceStore } from "@/stores/guidance-store";
import type { FirstSteps } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { Guidance } from "../Guidance";
import { HomeFirstSteps } from "../HomeFirstSteps";
import { tourRequest } from "../tour-request";

const world = vi.hoisted(() => ({
  rights: new Set<string>(),
  licence: {} as Record<string, boolean>,
  status: null as unknown,
  notices: [] as unknown[],
  removals: [] as unknown[],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, ready: true }),
}));
vi.mock("@/hooks/use-permissions", () => {
  const can = (p: string) => world.rights.has(p);
  return { usePermissions: () => ({ can, isLoading: false }) };
});
vi.mock("@/hooks/use-module-capabilities", () => ({
  useModuleCapabilities: () => ({ capabilityMap: world.licence, loading: false }),
}));
vi.mock("@/services/home-service", () => ({
  getFirstSteps: () =>
    world.status === null ? Promise.reject(new Error("offline")) : Promise.resolve(world.status),
}));
vi.mock("@/services/notification-service", () => ({
  getSafetyRuleNotices: () => Promise.resolve(world.notices),
}));
vi.mock("@/services/permit-service", () => ({
  listMyForcedLockRemovals: () => Promise.resolve(world.removals),
}));

const TO_DO = { done: false, done_with: null };
const NEW_PLANT: FirstSteps = {
  new_plant: true,
  not_started: true,
  machine_exists: false,
  list: {
    site: TO_DO,
    machine: TO_DO,
    team: TO_DO,
    technician: TO_DO,
    only_administrator_person: null,
    order: TO_DO,
    close_order: TO_DO,
    order_to_close_id: null,
  },
};

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function open(path = "/", state: unknown = null) {
  const [pathname = "/", search = ""] = path.split("?");
  return render(
    <MemoryRouter initialEntries={[{ pathname, search, state }]}>
      <Guidance />
      <Where />
      <Routes>
        <Route
          path="/"
          element={
            <main>
              <HomeFirstSteps />
              <button data-guide="home-menu">menu</button>
              <button data-guide="home-search">search</button>
              <input aria-label="field" />
            </main>
          }
        />
        <Route
          path="/equipment"
          element={
            <main>
              <button data-guide="equipment-create">add</button>
              <button data-guide="equipment-views">views</button>
            </main>
          }
        />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>,
  );
}

/** In steps: `act` draws only at its end, a real window draws in between. */
async function wait(ms = 3000) {
  for (let t = 0; t < ms; t += 250) await act(() => vi.advanceTimersByTimeAsync(250));
}
const welcome = () => screen.queryByText("welcome.title");
const offer = () => screen.queryByTestId("tour-offer");
const list = () => screen.queryByTestId("first-steps");
const menu = () => fireEvent.click(screen.getByRole("button", { name: "guide.open" }));

function signIn(userId: number | null, more: object = {}) {
  useSessionStore.setState({
    info: {
      is_authenticated: userId !== null,
      is_locked: false,
      user_id: userId,
      tenant_id: "plant",
      force_password_change: false,
      ...more,
    } as never,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 80, 34),
  );
  localStorage.clear();
  useGuidanceStore.getState().forget();
  world.rights = new Set([P.ORG_MANAGE, P.EQ_VIEW, P.ADM_SETTINGS]);
  world.licence = {};
  world.status = NEW_PLANT;
  world.notices = [];
  world.removals = [];
  signIn(1);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the welcome", () => {
  it("opens by itself once, and never again for this person", async () => {
    const first = open();
    await wait();
    expect(welcome()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "welcome.later" }));
    expect(welcome()).not.toBeInTheDocument();
    first.unmount();

    open();
    await wait(10_000);
    expect(welcome()).not.toBeInTheDocument();
    expect(list()).toBeInTheDocument();
  });

  it("is not lost for the next person of the same PC", async () => {
    const first = open();
    await wait();
    first.unmount();
    act(() => signIn(2));
    open();
    await wait();
    expect(welcome()).toBeInTheDocument();
  });

  it("never opens in a plant that existed before, but the ? still leads to it", async () => {
    world.status = { ...NEW_PLANT, new_plant: false };
    open();
    await wait(10_000);
    expect(welcome()).not.toBeInTheDocument();
    expect(offer()).not.toBeInTheDocument();
    expect(list()).not.toBeInTheDocument();
    menu();
    fireEvent.click(screen.getByText("menu.steps"));
    await wait();
    expect(list()).toBeInTheDocument();
  });

  it("waits while a safety notice or a forced lock removal is to be read", async () => {
    world.removals = [{}];
    open();
    await wait(5000);
    expect(welcome()).not.toBeInTheDocument();
    world.removals = [];
    await wait(70_000);
    expect(welcome()).toBeInTheDocument();
  });

  it("waits while something is typed", async () => {
    open();
    fireEvent.input(screen.getByLabelText("field"), { target: { value: "x" } });
    await wait(5000);
    expect(welcome()).not.toBeInTheDocument();
  });

  it("waits while another window is open", async () => {
    const other = document.createElement("div");
    other.setAttribute("role", "dialog");
    document.body.append(other);
    open();
    await wait(5000);
    expect(welcome()).not.toBeInTheDocument();
    other.remove();
    await wait();
    expect(welcome()).toBeInTheDocument();
  });

  it("leaves when another window opens over the page", async () => {
    open();
    await wait();
    expect(welcome()).toBeInTheDocument();
    const other = document.createElement("div");
    other.setAttribute("role", "alertdialog");
    document.body.append(other);
    await wait(1000);
    expect(welcome()).not.toBeInTheDocument();
    other.remove();
  });

  it.each([
    ["locked", { is_locked: true }],
    ["must change the password", { force_password_change: true }],
  ])("stays away from someone who is %s", async (_, more) => {
    signIn(1, more);
    open();
    await wait(5000);
    expect(welcome()).not.toBeInTheDocument();
  });

  it("says something else to who does not set up the plant", async () => {
    world.status = { ...NEW_PLANT, list: null };
    world.rights = new Set([P.OT_VIEW]);
    open();
    await wait();
    expect(screen.getByText("welcome.person.title")).toBeInTheDocument();
    expect(screen.getByText("welcome.person.noMachine")).toBeInTheDocument();
    expect(screen.getByText("welcome.person.work")).toBeInTheDocument();
    expect(screen.queryByText("welcome.person.report")).not.toBeInTheDocument();
    expect(list()).not.toBeInTheDocument();
  });

  it("opens nothing when the engine does not answer; the help stays", async () => {
    world.status = null;
    open();
    await wait(5000);
    expect(welcome()).not.toBeInTheDocument();
    menu();
    fireEvent.click(screen.getByText("menu.help"));
    expect(screen.getByTestId("where")).toHaveTextContent("/help");
  });
});

describe("the tour of a screen", () => {
  beforeEach(() => {
    world.status = { ...NEW_PLANT, not_started: false };
  });

  it("is offered at the first visit only, and stays in the ?", async () => {
    const first = open("/equipment");
    await wait();
    expect(offer()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "offer.no" }));
    expect(offer()).not.toBeInTheDocument();
    first.unmount();

    open("/equipment");
    await wait(5000);
    expect(offer()).not.toBeInTheDocument();
    menu();
    fireEvent.click(screen.getByText("menu.tour"));
    await wait(300);
    expect(screen.getByText("tours.equipment.equipment-create.title")).toBeInTheDocument();
  });

  it("goes on from the stop where it was left", async () => {
    open("/equipment");
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "offer.start" }));
    await wait(300);
    // The card has the focus: Enter goes on.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Enter" });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByText("tours.equipment.equipment-views.title")).not.toBeInTheDocument();
    menu();
    expect(screen.getByText("menu.resume")).toBeInTheDocument();
    fireEvent.click(screen.getByText("menu.tour"));
    await wait(300);
    expect(screen.getByText("tours.equipment.equipment-views.title")).toBeInTheDocument();
  });

  it.each([
    ["the right", () => world.rights.delete(P.EQ_VIEW)],
    ["the licence", () => (world.licence = { equipment: false })],
  ])("does not exist without %s", async (_, take) => {
    take();
    open("/equipment");
    await wait(5000);
    expect(offer()).not.toBeInTheDocument();
    menu();
    expect(screen.queryByText("menu.tour")).not.toBeInTheDocument();
  });

  it("is not started over a safety notice", async () => {
    open("/equipment");
    const notice = document.createElement("div");
    notice.dataset["testid"] = "safety-rule-notices";
    document.body.append(notice);
    await wait(5000);
    expect(offer()).not.toBeInTheDocument();
    menu();
    expect(screen.getByText("menu.safetyFirst").closest("button")).toBeDisabled();
    notice.remove();
  });

  it("starts by itself when the help page asked for it, and only then", async () => {
    open("/equipment", tourRequest("equipment"));
    await wait(1000);
    expect(screen.getByText("tours.equipment.equipment-create.title")).toBeInTheDocument();
  });

  it("asked from the help page, waits for the safety notice to be read", async () => {
    const notice = document.createElement("div");
    notice.dataset["testid"] = "safety-rule-notices";
    document.body.append(notice);
    open("/equipment", tourRequest("equipment"));
    await wait(5000);
    const title = "tours.equipment.equipment-create.title";
    expect(screen.queryByText(title)).not.toBeInTheDocument();
    notice.remove();
    await wait(1000);
    expect(screen.getByText(title)).toBeInTheDocument();
  });

  it("gives the keyboard back to the ? when Escape takes the offer away", async () => {
    open("/equipment");
    await wait();
    screen.getByRole("button", { name: "offer.start" }).focus();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(offer()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "guide.open" })).toHaveFocus();
  });

  it("waits for the screen to be drawn before it is offered", async () => {
    open("/personnel");
    await wait(5000);
    expect(offer()).not.toBeInTheDocument();
    expect(useGuidanceStore.getState().person.tours).toEqual({});
  });
});

describe("one thing at a time", () => {
  it("offers no tour right behind the welcome, only at a later visit", async () => {
    const first = open();
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "welcome.later" }));
    await wait(5000);
    expect(offer()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "guide.open" })).toHaveFocus();
    first.unmount();
    open();
    await wait();
    expect(offer()).toBeInTheDocument();
  });

  it("takes the offer away at the first click elsewhere", async () => {
    world.status = { ...NEW_PLANT, not_started: false };
    open("/equipment");
    await wait();
    fireEvent.pointerDown(screen.getByText("views"));
    expect(offer()).not.toBeInTheDocument();
  });
});

describe("the ? menu", () => {
  it("is used with the keyboard alone", async () => {
    world.status = { ...NEW_PLANT, not_started: false };
    useGuidanceStore.getState().identify("plant", 1);
    open();
    menu();
    await wait(250);
    const at = () => document.activeElement?.textContent;
    expect(at()).toContain("menu.tour");
    const press = (key: string, more = {}) =>
      fireEvent.keyDown(document.activeElement as Element, { key, ...more });
    press("Tab");
    expect(at()).toContain("menu.steps");
    press("ArrowDown");
    expect(at()).toContain("menu.help");
    press("Tab");
    expect(at()).toContain("menu.tour");
    press("Tab", { shiftKey: true });
    expect(at()).toContain("menu.help");
    press("Escape");
    expect(screen.queryByText("menu.help")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "guide.open" })).toHaveFocus();
  });

  it("opens no welcome over a safety notice", async () => {
    world.status = { ...NEW_PLANT, new_plant: false, list: null };
    const notice = document.createElement("div");
    notice.dataset["testid"] = "safety-rule-notices";
    document.body.append(notice);
    open();
    await wait(500);
    menu();
    expect(screen.getByText("menu.welcome").closest("button")).toBeDisabled();
    notice.remove();
  });
});

describe("the first steps on the home page", () => {
  it("put the keyboard on the step itself, and working alone can be taken back", async () => {
    const done = { done: true, done_with: "x" };
    world.status = {
      ...NEW_PLANT,
      list: {
        ...NEW_PLANT.list,
        site: done,
        machine: done,
        team: done,
        only_administrator_person: "Admin",
      },
    };
    open();
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "welcome.start" }));
    await wait(1000);
    expect(screen.getByRole("button", { name: /steps\.technician\.action/ })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "steps.alone" }));
    expect(screen.queryByRole("button", { name: "steps.alone" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "steps.notAlone" }));
    expect(screen.getByRole("button", { name: "steps.alone" })).toBeInTheDocument();
  });

  it("open the real screens, hide, and come back from the ?", async () => {
    open();
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "welcome.start" }));
    await wait(1000);
    expect(screen.getByRole("button", { name: /steps\.site\.action/ })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "steps.hide" }));
    expect(list()).not.toBeInTheDocument();
    menu();
    fireEvent.click(screen.getByText("menu.steps"));
    await wait(500);
    expect(list()).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole("button", { name: /steps\.site\.action/ })[0] as HTMLElement,
    );
    expect(screen.getByTestId("where")).toHaveTextContent("/org");
  });
});
