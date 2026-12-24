/** The way to the first site: each click, in order, from an empty company to a site in service. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const org = vi.hoisted(() => ({
  types: vi.fn(),
  rules: vi.fn(),
  addType: vi.fn(),
  addRule: vi.fn(),
  fork: vi.fn(),
  snapshot: vi.fn(),
  firstSteps: vi.fn(),
}));
vi.mock("@/services/org-service", () => ({
  listOrgNodeTypes: org.types,
  listOrgRelationshipRules: org.rules,
  createOrgNodeType: org.addType,
  createOrgRelationshipRule: org.addRule,
  forkOrgDraftFromPublished: org.fork,
}));
vi.mock("@/services/org-designer-service", () => ({
  getOrgDesignerSnapshot: org.snapshot,
  previewOrgChange: vi.fn(),
}));
vi.mock("@/services/org-governance-service", () => ({
  validateOrgModelForPublish: vi.fn(),
  publishOrgModel: vi.fn(),
  listOrgChangeEvents: vi.fn(),
  reconcileOrgDraftLineage: vi.fn(),
}));
vi.mock("@/services/home-service", () => ({ getFirstSteps: org.firstSteps }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/PermissionGate", () => ({
  PermissionGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { FirstSiteGuide } from "@/components/org/FirstSiteGuide";
import { type DraftSchema, nextSiteStep, prepareLevels } from "@/components/org/first-site";
import { useGuidanceStore } from "@/stores/guidance-store";
import { useOrgDesignerStore } from "@/stores/org-designer-store";
import type { FirstSteps, OrgDesignerSnapshot } from "@shared/ipc-types";

const company = { node_id: 1, parent_id: null, status: "active", name: "Company" };
const site = { node_id: 2, parent_id: 1, status: "active", name: "Plant" };
const shown = (nodes: object[], draft: number | null = null) =>
  ({
    active_model_id: 1,
    active_model_version: 1,
    draft_model_id: draft,
    draft_model_version: draft,
    display_model_id: draft ?? 1,
    nodes,
  }) as unknown as OrgDesignerSnapshot;
const type = (id: number, code: string, root = false) => ({
  id,
  code,
  is_root_type: root,
  is_active: true,
});
const rule = (parent: number, child: number) => ({ parent_type_id: parent, child_type_id: child });
const schema = (types: object[], rules: object[] = []) =>
  ({ modelId: 2, types, rules }) as unknown as DraftSchema;
const LABELS = { site: "Site", workshop: "Workshop", line: "Line" };

describe("the next click", () => {
  const root = type(10, "ROOT", true);
  it.each([
    ["draft", shown([company]), false, null],
    ["openDraft", shown([company], 2), false, null],
    ["levels", shown([company], 2), true, schema([root])],
    ["levels", shown([company], 2), true, schema([root, type(11, "SITE")])],
    ["site", shown([company], 2), true, schema([root, type(11, "SITE")], [rule(10, 11)])],
    ["publish", shown([company, site], 2), true, null],
    ["done", shown([company, site]), false, null],
  ])("is %s", (step, snapshot, designing, draft) => {
    expect(nextSiteStep(snapshot, designing, draft)).toBe(step);
  });

  it("is not known while the draft is read, nor without a company in service", () => {
    expect(nextSiteStep(shown([company], 2), true, null)).toBeNull();
    expect(nextSiteStep(shown([company], 2), true, { ...schema([root]), modelId: 9 })).toBeNull();
    expect(nextSiteStep({ ...shown([]), active_model_id: null }, false, null)).toBeNull();
  });

  it("does not take a deactivated unit for a site", () => {
    expect(nextSiteStep(shown([company, { ...site, status: "inactive" }]), false, null)).toBe(
      "draft",
    );
  });
});

describe("the starting levels", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    let id = 20;
    org.addType.mockImplementation((p: object) => Promise.resolve({ ...p, id: id++ }));
    org.addRule.mockResolvedValue({});
  });

  it("are three with four rules, and the site alone owns work", async () => {
    await prepareLevels(schema([type(10, "ROOT", true)]), LABELS);
    expect(org.addType.mock.calls.map(([p]) => [p.code, p.label, p.can_own_work])).toEqual([
      ["SITE", "Site", true],
      ["WORKSHOP", "Workshop", false],
      ["LINE", "Line", false],
    ]);
    expect(org.addRule.mock.calls.map(([p]) => [p.parent_type_id, p.child_type_id])).toEqual([
      [20, 21],
      [20, 22],
      [21, 22],
      [10, 20],
    ]);
  });

  it("go on where a failure stopped them, with the button still offered", async () => {
    const half = schema(
      [type(10, "ROOT", true), type(11, "SITE"), type(12, "WORKSHOP")],
      [rule(11, 12)],
    );
    expect(nextSiteStep(shown([company], 2), true, half)).toBe("levels");
    await prepareLevels(half, LABELS);
    expect(org.addType).toHaveBeenCalledTimes(1);
    expect(org.addRule.mock.calls.map(([p]) => [p.parent_type_id, p.child_type_id])).toEqual([
      [11, 20],
      [12, 20],
      [10, 11],
    ]);
  });
});

describe("the guide on the Organisation screen", () => {
  const status = (done: boolean, more: object = {}) =>
    ({
      new_plant: true,
      not_started: true,
      machine_exists: false,
      list: { site: { done, done_with: null } },
      ...more,
    }) as unknown as FirstSteps;
  const onAddSite = vi.fn();
  const onLevelsChanged = vi.fn(() => Promise.resolve());
  const onStepShown = vi.fn();
  const show = (snapshot: OrgDesignerSnapshot, first: FirstSteps, mode = "published") => {
    org.firstSteps.mockResolvedValue(first);
    useGuidanceStore.setState({ status: first, personKey: "p" });
    useOrgDesignerStore.setState({ snapshot, workspaceMode: mode as "draft" });
    return render(
      <MemoryRouter>
        <FirstSiteGuide
          onAddSite={onAddSite}
          onLevelsChanged={onLevelsChanged}
          onStepShown={onStepShown}
        />
      </MemoryRouter>,
    );
  };
  const guide = () => screen.queryByTestId("first-site-guide");

  beforeEach(() => {
    vi.clearAllMocks();
    org.types.mockResolvedValue([type(10, "ROOT", true)]);
    org.rules.mockResolvedValue([]);
    org.fork.mockResolvedValue({});
    useGuidanceStore.getState().forget();
  });

  it("starts the draft, then asks for the levels", async () => {
    show(shown([company]), status(false));
    org.snapshot.mockResolvedValue(shown([company], 2));
    fireEvent.click(screen.getByRole("button", { name: "firstSite.draft.action" }));
    expect(await screen.findByText("firstSite.levels.text")).toBeInTheDocument();
    expect(org.fork).toHaveBeenCalledWith(null);
  });

  it("opens the window of the site under the company", async () => {
    org.types.mockResolvedValue([type(10, "ROOT", true), type(11, "SITE")]);
    org.rules.mockResolvedValue([rule(10, 11)]);
    show(shown([company], 2), status(false), "draft");
    fireEvent.click(await screen.findByRole("button", { name: "firstSite.site.action" }));
    expect(onAddSite).toHaveBeenCalledWith(1);
  });

  it("says why a click failed, and reads the draft again", async () => {
    org.addType.mockRejectedValue(new Error("refused"));
    show(shown([company], 2), status(false), "draft");
    fireEvent.click(await screen.findByRole("button", { name: "firstSite.levels.action" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(onLevelsChanged).toHaveBeenCalled();
  });

  it("ends with the site in service", async () => {
    show(shown([company, site], 2), status(false), "draft");
    expect(screen.getByText("firstSite.publish.text")).toBeInTheDocument();
    org.firstSteps.mockResolvedValue(status(true));
    useOrgDesignerStore.setState({
      snapshot: { ...shown([company, site]), active_model_id: 2, display_model_id: 2 },
      workspaceMode: "published",
    });
    expect(await screen.findByText("firstSite.done.text")).toBeInTheDocument();
    await waitFor(() => expect(useGuidanceStore.getState().status?.list?.site?.done).toBe(true));
    expect(guide()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "firstSite.done.action" }));
    expect(useGuidanceStore.getState().person.steps).toBe("shown");
  });

  it.each([
    ["a site in service", shown([company, site]), status(true)],
    ["somebody who does not set up the plant", shown([company]), status(false, { list: null })],
    ["a plant that existed before", shown([company]), status(false, { new_plant: false })],
  ])("stays away from %s", (_, snapshot, first) => {
    show(snapshot, first);
    expect(guide()).not.toBeInTheDocument();
  });

  it("can be closed", () => {
    show(shown([company]), status(false));
    expect(onStepShown).toHaveBeenLastCalledWith("draft");
    fireEvent.click(screen.getByRole("button", { name: "firstSite.close" }));
    expect(guide()).not.toBeInTheDocument();
    expect(onStepShown).toHaveBeenLastCalledWith(null);
  });
});
