/**
 * org-governance-supervisor.test.tsx
 *
 * Supervisor verification tests for Sprint S3 — Governance UI.
 *
 * V1 - Validation result with blockers disables the publish button
 * V2 - Successful publish refreshes snapshot/governance state
 * V3 - Audit timeline renders rows from listOrgChangeEvents
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

// ── Service mocks ─────────────────────────────────────────────────────────────

const mockGetOrgDesignerSnapshot = vi.fn();
const mockSearchOrgDesignerNodes = vi.fn();
const mockPreviewOrgChange = vi.fn();

vi.mock("@/services/org-designer-service", () => ({
  getOrgDesignerSnapshot: (...args: unknown[]) => mockGetOrgDesignerSnapshot(...args),
  searchOrgDesignerNodes: (...args: unknown[]) => mockSearchOrgDesignerNodes(...args),
  previewOrgChange: (...args: unknown[]) => mockPreviewOrgChange(...args),
}));

const mockValidateOrgModelForPublish = vi.fn();
const mockPublishOrgModel = vi.fn();
const mockListOrgChangeEvents = vi.fn();

vi.mock("@/services/org-governance-service", () => ({
  validateOrgModelForPublish: (...args: unknown[]) => mockValidateOrgModelForPublish(...args),
  publishOrgModel: (...args: unknown[]) => mockPublishOrgModel(...args),
  listOrgChangeEvents: (...args: unknown[]) => mockListOrgChangeEvents(...args),
  reconcileOrgDraftLineage: vi.fn().mockResolvedValue({ draft_model_id: 2, cloned_count: 1 }),
}));

const mockListOrgTree = vi.fn().mockResolvedValue([]);
const mockGetOrgNode = vi.fn().mockResolvedValue(null);
const mockListOrgNodeResponsibilities = vi.fn().mockResolvedValue([]);
const mockListOrgEntityBindings = vi.fn().mockResolvedValue([]);

vi.mock("@/services/org-node-service", () => ({
  listOrgTree: (...args: unknown[]) => mockListOrgTree(...args),
  getOrgNode: (...args: unknown[]) => mockGetOrgNode(...args),
  listOrgNodeResponsibilities: (...args: unknown[]) => mockListOrgNodeResponsibilities(...args),
  listOrgEntityBindings: (...args: unknown[]) => mockListOrgEntityBindings(...args),
}));

// The levels of the draft, read by the first-site guide.
vi.mock("@/services/org-service", async (original) => ({
  ...(await original<object>()),
  listOrgNodeTypes: () => Promise.resolve([]),
  listOrgRelationshipRules: () => Promise.resolve([]),
}));

// i18n pass-through: returns the key as text
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: string | Record<string, unknown>) => {
      // i18next allows t(key, defaultValue: string) — ignore string defaults in tests
      if (typeof opts !== "object" || opts === null) return key;
      // Empty defaultValue means “key missing → caller should fall back”
      if (opts["defaultValue"] === "") return key;
      if ("count" in opts) return `${key}::count=${opts["count"]}`;
      if ("version" in opts) return `${key}::version=${opts["version"]}`;
      if ("remapCount" in opts) return `${key}::remapCount=${opts["remapCount"]}`;
      return key;
    },
    i18n: { language: "fr", changeLanguage: vi.fn() },
  }),
}));

// Publish requires step-up in production; unit tests call the action directly.
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({
    withStepUp: async <T,>(action: () => Promise<T>) => action(),
    StepUpDialogElement: null,
  }),
}));

vi.mock("@/components/PermissionGate", () => ({
  PermissionGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// The "Records without a site" tool needs plant-wide `org.admin` (its own test:
// records-without-site-panel.test.tsx); not held here, so the page is unchanged.
vi.mock("@/hooks/use-access-at", () => ({
  useAccessAt: () => ({ loading: false, can: () => false }),
}));

// ── Import after mocks ───────────────────────────────────────────────────────

import { AuditTimeline } from "@/components/org/AuditTimeline";
import { OrganizationDesignerPage } from "@/pages/admin/OrganizationDesignerPage";
import { useGuidanceStore } from "@/stores/guidance-store";
import { useOrgDesignerStore } from "@/stores/org-designer-store";
import { useOrgGovernanceStore } from "@/stores/org-governance-store";
import type {
  FirstSteps,
  OrgChangeEvent,
  OrgDesignerSnapshot,
  OrgPublishValidationResult,
} from "@shared/ipc-types";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const activeSnapshot: OrgDesignerSnapshot = {
  active_model_id: 1,
  active_model_version: 3,
  draft_model_id: 2,
  draft_model_version: 1,
  display_model_id: 1,
  nodes: [
    {
      node_id: 1,
      parent_id: null,
      ancestor_path: "/1",
      depth: 0,
      code: "SITE-A",
      name: "Site Alpha",
      status: "active",
      row_version: 1,
      node_type_id: 10,
      node_type_code: "SITE",
      node_type_label: "Site",
      can_host_assets: true,
      can_own_work: true,
      can_carry_cost_center: true,
      can_aggregate_kpis: true,
      can_receive_permits: false,
      child_count: 0,
      active_responsibility_count: 0,
      active_binding_count: 0,
    },
  ],
};

const blockedValidation: OrgPublishValidationResult = {
  model_id: 2,
  can_publish: false,
  issue_count: 2,
  blocking_count: 2,
  issues: [
    {
      code: "MISSING_TYPE_CODE",
      severity: "error",
      message: "Node type WORKSHOP has no mapping",
      related_id: 5,
      params: { nodeName: "Workshop A", typeCode: "WORKSHOP" },
    },
    {
      code: "PARENT_CHILD_DRIFT",
      severity: "error",
      message: "DEPT→TEAM rule removed",
      related_id: 6,
      params: {},
    },
  ],
  remap_count: 0,
};

const unmappedValidation: OrgPublishValidationResult = {
  model_id: 2,
  can_publish: false,
  issue_count: 1,
  blocking_count: 1,
  issues: [
    {
      code: "UNMAPPED_ACTIVE_NODE_WITH_OPS_REFS",
      severity: "error",
      message: "active node 'demo pilot company' has ops refs but no draft clone",
      related_id: 50,
      params: { nodeName: "demo pilot company", opsRefCount: "3" },
    },
  ],
  remap_count: 2,
};

const passValidation: OrgPublishValidationResult = {
  model_id: 2,
  can_publish: true,
  issue_count: 0,
  blocking_count: 0,
  issues: [],
  remap_count: 3,
};

const sampleAuditEvents: OrgChangeEvent[] = [
  {
    id: 3,
    entity_kind: "structure_model",
    entity_id: 2,
    change_type: "publish_model",
    before_json: null,
    after_json: "{}",
    preview_summary_json: null,
    changed_by_id: 1,
    changed_at: "2026-04-06T12:00:00Z",
    requires_step_up: true,
    apply_result: "applied",
  },
  {
    id: 2,
    entity_kind: "org_node",
    entity_id: 42,
    change_type: "move_node",
    before_json: '{"parent_id":1}',
    after_json: '{"parent_id":2}',
    preview_summary_json: null,
    changed_by_id: 1,
    changed_at: "2026-04-06T11:30:00Z",
    requires_step_up: true,
    apply_result: "applied",
  },
  {
    id: 1,
    entity_kind: "org_node",
    entity_id: 10,
    change_type: "update_metadata",
    before_json: '{"name":"Old"}',
    after_json: '{"name":"New"}',
    preview_summary_json: null,
    changed_by_id: 1,
    changed_at: "2026-04-06T11:00:00Z",
    requires_step_up: false,
    apply_result: "applied",
  },
];

// ── Store reset helpers ───────────────────────────────────────────────────────

function resetStores() {
  useOrgDesignerStore.setState({
    snapshot: null,
    workspaceMode: "published",
    filterText: "",
    statusFilter: null,
    typeFilter: null,
    selectedNodeId: null,
    preview: null,
    previewPayload: null,
    previewOpen: false,
    loading: false,
    previewLoading: false,
    error: null,
  });
  useOrgGovernanceStore.setState({
    publishValidation: null,
    validationLoading: false,
    reconcileLoading: false,
    auditEvents: [],
    auditLoading: false,
    error: null,
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Supervisor Verification — Sprint S3 Governance UI", () => {
  beforeEach(() => {
    resetStores();
    vi.clearAllMocks();
  });

  // ── V1 — Validation blockers disable the publish button ───────────────────

  describe("V1 - Publish-readiness banner with blockers", () => {
    it("disables the publish button when validation has blockers", async () => {
      mockGetOrgDesignerSnapshot.mockResolvedValue(activeSnapshot);
      mockValidateOrgModelForPublish.mockResolvedValue(blockedValidation);
      mockListOrgChangeEvents.mockResolvedValue([]);

      render(<OrganizationDesignerPage />);

      await waitFor(() => {
        expect(screen.getByText("designer.title")).toBeInTheDocument();
      });
      await act(async () => {
        useOrgDesignerStore.setState({ workspaceMode: "draft" });
      });

      await waitFor(() => {
        expect(screen.getByTestId("publish-blockers-banner")).toBeInTheDocument();
      });

      // The publish button must be disabled
      const publishBtn = screen.getByTestId("publish-button");
      expect(publishBtn).toBeDisabled();

      // The blocking issues list must be rendered
      const issuesList = screen.getByTestId("blocking-issues-list");
      expect(issuesList).toBeInTheDocument();
      expect(issuesList.querySelectorAll("li").length).toBeGreaterThanOrEqual(2);

      // User-facing messages (technical codes are not shown as badges)
      expect(screen.getByText("Node type WORKSHOP has no mapping")).toBeInTheDocument();
      expect(screen.getByText("DEPT→TEAM rule removed")).toBeInTheDocument();
      expect(issuesList.querySelector('[data-issue-code="MISSING_TYPE_CODE"]')).toBeTruthy();
      expect(issuesList.querySelector('[data-issue-code="PARENT_CHILD_DRIFT"]')).toBeTruthy();
    });

    it("disables publish and shows repair CTA for UNMAPPED_ACTIVE_NODE_WITH_OPS_REFS", async () => {
      mockGetOrgDesignerSnapshot.mockResolvedValue(activeSnapshot);
      mockValidateOrgModelForPublish.mockResolvedValue(unmappedValidation);
      mockListOrgChangeEvents.mockResolvedValue([]);

      render(<OrganizationDesignerPage />);

      await waitFor(() => {
        expect(screen.getByText("designer.title")).toBeInTheDocument();
      });
      await act(async () => {
        useOrgDesignerStore.setState({ workspaceMode: "draft" });
      });

      await waitFor(() => {
        expect(screen.getByTestId("publish-blockers-banner")).toBeInTheDocument();
      });

      expect(screen.getByTestId("publish-button")).toBeDisabled();
      expect(
        screen.getByText("active node 'demo pilot company' has ops refs but no draft clone"),
      ).toBeInTheDocument();
      expect(screen.getByTestId("repair-draft-lineage")).toBeInTheDocument();
    });

    it("enables the publish button when validation passes", async () => {
      mockGetOrgDesignerSnapshot.mockResolvedValue(activeSnapshot);
      mockValidateOrgModelForPublish.mockResolvedValue(passValidation);
      mockListOrgChangeEvents.mockResolvedValue([]);

      render(<OrganizationDesignerPage />);

      await waitFor(() => {
        expect(screen.getByText("designer.title")).toBeInTheDocument();
      });
      await act(async () => {
        useOrgDesignerStore.setState({ workspaceMode: "draft" });
      });

      await waitFor(() => {
        expect(screen.getByTestId("publish-ready-banner")).toBeInTheDocument();
      });

      const publishBtn = screen.getByTestId("publish-button");
      expect(publishBtn).not.toBeDisabled();
    });
  });

  // ── The first-site guide carries its step alone ───────────────────────────

  describe("with the first-site guide shown", () => {
    const company = activeSnapshot.nodes[0] as OrgDesignerSnapshot["nodes"][number];
    const site = { ...company, node_id: 2, parent_id: 1, code: "SITE-1", name: "Plant" };
    const publishStep = { ...activeSnapshot, display_model_id: 2, nodes: [company, site] };

    beforeEach(() => {
      useGuidanceStore.setState({
        personKey: null,
        status: {
          new_plant: true,
          not_started: true,
          machine_exists: false,
          list: { site: { done: false, done_with: null } },
        } as unknown as FirstSteps,
      });
    });
    afterEach(() => useGuidanceStore.getState().forget());

    const open = async (
      snapshot: OrgDesignerSnapshot,
      validation: OrgPublishValidationResult = passValidation,
    ) => {
      mockGetOrgDesignerSnapshot.mockResolvedValue(snapshot);
      mockValidateOrgModelForPublish.mockResolvedValue(validation);
      render(<OrganizationDesignerPage />, { wrapper: MemoryRouter });
      await screen.findByTestId("first-site-guide");
      if (snapshot.draft_model_id !== null) {
        act(() => useOrgDesignerStore.setState({ workspaceMode: "draft" }));
      }
    };
    const close = () => fireEvent.click(screen.getByRole("button", { name: "firstSite.close" }));

    it("does not repeat the start of a draft, until the guide is closed", async () => {
      await open({ ...activeSnapshot, draft_model_id: null, draft_model_version: null });
      expect(screen.queryByText("lifecycle.publishedNoDraft")).not.toBeInTheDocument();
      close();
      expect(screen.getByText("lifecycle.publishedNoDraft")).toBeInTheDocument();
    });

    it("has one publish button and one line, and the way back stays", async () => {
      await open(publishStep);
      const ready = await screen.findByTestId("publish-ready-banner");
      expect(ready).toHaveTextContent(/^governance.readyToPublish::remapCount=3$/);
      expect(screen.getAllByTestId("publish-button")).toHaveLength(1);
      expect(screen.getByText("lifecycle.abandonDraft")).toBeInTheDocument();
      expect(screen.getByRole("radiogroup")).toBeInTheDocument();
      close();
      expect(screen.getByText("lifecycle.draftModeBanner")).toBeInTheDocument();
      expect(screen.getAllByTestId("publish-button")).toHaveLength(1);
    });

    it("keeps a way to start a draft once the site is in service", async () => {
      await open(publishStep);
      const published = { ...activeSnapshot, draft_model_id: null, draft_model_version: null };
      act(() =>
        useOrgDesignerStore.setState({
          snapshot: { ...published, nodes: [company, site] },
          workspaceMode: "published",
        }),
      );
      expect(screen.getByRole("button", { name: "firstSite.done.action" })).toBeInTheDocument();
      expect(screen.queryByText("lifecycle.publishedNoDraft")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "lifecycle.startVersionFromPublished" }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it("keeps a warning in full, before the publication too", async () => {
      await open(
        { ...publishStep, nodes: [company] },
        {
          ...passValidation,
          issue_count: 1,
          issues: [
            { code: "W", severity: "warning", message: "look at this", related_id: 5, params: {} },
          ],
        },
      );
      expect(await screen.findByTestId("draft-status-banner")).toHaveTextContent("look at this");
      expect(screen.getByText("lifecycle.draftModeBanner")).toBeInTheDocument();
    });

    it("keeps what blocks the publication in full", async () => {
      await open(publishStep, blockedValidation);
      const blockers = await screen.findByTestId("publish-blockers-banner");
      expect(blockers).toHaveTextContent("lifecycle.draftModeBanner");
      expect(screen.getByTestId("blocking-issues-list").children).toHaveLength(2);
      expect(screen.getByTestId("publish-button")).toBeDisabled();
    });
  });

  // ── V2 — Successful publish refreshes snapshot and governance ─────────────

  describe("V2 - Publish success refresh", () => {
    it("calls publishOrgModel and refreshes snapshot after success", async () => {
      mockGetOrgDesignerSnapshot.mockResolvedValue(activeSnapshot);
      mockValidateOrgModelForPublish.mockResolvedValue(passValidation);
      mockPublishOrgModel.mockResolvedValue(passValidation);
      mockListOrgChangeEvents.mockResolvedValue([]);

      render(<OrganizationDesignerPage />);

      await waitFor(() => {
        expect(screen.getByText("designer.title")).toBeInTheDocument();
      });
      await act(async () => {
        useOrgDesignerStore.setState({ workspaceMode: "draft" });
      });

      // Wait for ready state
      await waitFor(() => {
        expect(screen.getByTestId("publish-button")).not.toBeDisabled();
      });

      // Click publish
      fireEvent.click(screen.getByTestId("publish-button"));

      // publishOrgModel must have been called
      await waitFor(() => {
        expect(mockPublishOrgModel).toHaveBeenCalledWith(2);
      });

      // Snapshot should be reloaded (getOrgDesignerSnapshot called again)
      // The initial call + the refresh call
      expect(mockGetOrgDesignerSnapshot.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  // ── V3 — Audit timeline renders rows ──────────────────────────────────────

  describe("V3 - Audit timeline", () => {
    it("renders audit event rows from listOrgChangeEvents", async () => {
      mockListOrgChangeEvents.mockResolvedValue(sampleAuditEvents);

      render(<AuditTimeline />);

      // Audit timeline container must be present
      await waitFor(() => {
        expect(screen.getByTestId("audit-timeline")).toBeInTheDocument();
      });

      // Three audit event rows must render
      const rows = screen.getAllByTestId("audit-event-row");
      expect(rows).toHaveLength(3);

      // Events must contain the expected change types (i18n keys in unit tests)
      expect(screen.getByText("audit.changeType.publish_model")).toBeInTheDocument();
      expect(screen.getByText("audit.changeType.move_node")).toBeInTheDocument();
      expect(screen.getByText("audit.changeType.update_metadata")).toBeInTheDocument();
    });
  });
});
