import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ActivityFeedPanel } from "@/components/activity/ActivityFeedPanel";
import { PermissionProvider } from "@/contexts/PermissionContext";
import { P } from "@shared/rbac/permissions.generated";

const mockGetMyPermissions = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@/services/rbac-service", () => ({
  getMyPermissions: (...args: unknown[]) => mockGetMyPermissions(...args),
}));

vi.mock("@/hooks/use-session", () => ({
  useSession: () => ({
    info: {
      is_authenticated: true,
      user_id: 1,
      username: "admin",
    },
    isLoading: false,
  }),
}));

const activityMocks = vi.hoisted(() => ({
  listActivityEvents: vi.fn((_filter?: unknown) => Promise.resolve([])),
  listSavedActivityFilters: vi.fn(() =>
    Promise.resolve([
      {
        id: 11,
        user_id: 1,
        view_name: "Critical by module",
        filter_json: { event_class: "ops", source_module: "archive", severity: "critical" },
        is_default: false,
      },
    ]),
  ),
  saveActivityFilter: vi.fn((_payload?: unknown) => Promise.resolve()),
  getEventChain: vi.fn((_eventId?: number, _rootTable?: string) => Promise.resolve({ events: [] })),
}));

vi.mock("@/services/activity-service", () => ({
  listActivityEvents: (filter: unknown) => activityMocks.listActivityEvents(filter),
  listSavedActivityFilters: () => activityMocks.listSavedActivityFilters(),
  saveActivityFilter: (payload: unknown) => activityMocks.saveActivityFilter(payload),
  getEventChain: (eventId: number, rootTable: string) =>
    activityMocks.getEventChain(eventId, rootTable),
}));

const org = vi.hoisted(() => ({ listOrgTree: vi.fn() }));
vi.mock("@/services/org-node-service", () => org);

function renderPanel() {
  return render(
    <PermissionProvider>
      <ActivityFeedPanel />
    </PermissionProvider>,
  );
}

/** The select of the filter bar whose caption matches (the bar captions its selects with a span). */
function filterSelect(caption: RegExp) {
  // The caption comes before any chip of an active filter.
  const label = screen.getAllByText(caption)[0] as HTMLElement;
  return within(label.parentElement as HTMLElement).getByRole("combobox");
}

function permission(name: string) {
  return {
    name,
    description: "",
    category: "activity",
    is_dangerous: false,
    requires_step_up: false,
  };
}

describe("ActivityFeedPanel accessibility and saved views", () => {
  beforeEach(() => {
    mockGetMyPermissions.mockReset();
    mockGetMyPermissions.mockResolvedValue([permission(P.LOG_VIEW)]);
    activityMocks.listActivityEvents.mockClear();
    activityMocks.listSavedActivityFilters.mockClear();
    org.listOrgTree.mockReset();
    org.listOrgTree.mockResolvedValue([
      { node: { id: 4, code: "PL1", name: "Plant 1", depth: 0 } },
      { node: { id: 7, code: "UT", name: "Utilities", depth: 1 } },
    ]);
  });

  it("offers the organisation units from the tree, not a number field", async () => {
    mockGetMyPermissions.mockResolvedValue([permission(P.LOG_VIEW), permission(P.ORG_VIEW)]);
    renderPanel();
    await waitFor(() => expect(org.listOrgTree).toHaveBeenCalled());
    await screen.findByText(/filters\.orgUnit$|^Organisation unit$/);
    fireEvent.keyDown(filterSelect(/filters\.orgUnit$|^Organisation unit$/), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /UT — Utilities/ }));
    await waitFor(() =>
      expect(activityMocks.listActivityEvents).toHaveBeenLastCalledWith(
        expect.objectContaining({ entity_scope_id: 7 }),
      ),
    );
  });

  it("names the missing right instead of a unit list without the organisation view", async () => {
    renderPanel();
    expect(await screen.findByTestId("list-access-orgNodes")).toBeInTheDocument();
    expect(org.listOrgTree).not.toHaveBeenCalled();
  });

  it("exposes readable filter labels (no column names) and applies a saved view", async () => {
    renderPanel();

    await waitFor(() => {
      expect(screen.getByText(/filters\.module|^Module$/)).toBeInTheDocument();
    });
    expect(screen.queryByPlaceholderText("event_class")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("source_module")).not.toBeInTheDocument();
    expect(screen.getByText(/filters\.severity|Severity/)).toBeInTheDocument();
    expect(screen.getByText(/filters\.eventClass|Event type/)).toBeInTheDocument();
    expect(screen.getByLabelText(/filters\.dateFrom|From/)).toBeInTheDocument();
    expect(screen.getByLabelText(/filters\.dateTo|To/)).toBeInTheDocument();
    expect(screen.getByLabelText(/feed\.autoRefresh|Refresh every/)).toBeInTheDocument();

    await waitFor(() => expect(activityMocks.listSavedActivityFilters).toHaveBeenCalled());
    const savedViews = screen.getByLabelText(/feed\.savedViews|Saved views/);
    fireEvent.keyDown(savedViews, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Critical by module" }));

    // The saved filter fills the module filter with its translated label.
    await waitFor(() =>
      expect(filterSelect(/filters\.module|^Module$/)).toHaveTextContent(/archive/i),
    );
  });

  it("shows a load failure with retry instead of 'no event'", async () => {
    activityMocks.listActivityEvents.mockRejectedValueOnce({
      code: "DATABASE_ERROR",
      message: "down",
    });
    renderPanel();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(/feed\.empty|No event for these filters/)).not.toBeInTheDocument();
  });

  it("ignores an older, slower reply that arrives after a newer one", async () => {
    const row = (id: number, actor: string) => ({
      id,
      event_class: "ops",
      event_code: "wo.closed",
      source_module: "wo",
      source_record_type: null,
      source_record_id: null,
      entity_scope_id: null,
      actor_id: 1,
      actor_username: actor,
      happened_at: "2026-10-28T18:26:00Z",
      severity: "info",
      summary_json: null,
      correlation_id: null,
      visibility_scope: "entity",
      from_other_device: false,
    });
    const pending = new Map<string, (rows: unknown[]) => void>();
    activityMocks.listActivityEvents.mockImplementation((filter?: unknown) => {
      const from = (filter as { date_from?: string }).date_from;
      if (!from) return Promise.resolve([]);
      return new Promise((resolve) => pending.set(from, resolve as (rows: unknown[]) => void));
    });
    renderPanel();
    const dateFrom = await screen.findByLabelText(/filters\.dateFrom|From/);

    fireEvent.change(dateFrom, { target: { value: "2026-01-01" } });
    await waitFor(() => expect(pending.has("2026-01-01T00:00:00Z")).toBe(true));
    fireEvent.change(dateFrom, { target: { value: "2026-02-01" } });
    await waitFor(() => expect(pending.has("2026-02-01T00:00:00Z")).toBe(true));

    // The newer request answers first, then the older (slower) one.
    pending.get("2026-02-01T00:00:00Z")?.([row(2, "newer-user")]);
    expect(await screen.findByText("newer-user")).toBeInTheDocument();
    pending.get("2026-01-01T00:00:00Z")?.([row(1, "older-user")]);
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText("older-user")).not.toBeInTheDocument();
    expect(screen.getByText("newer-user")).toBeInTheDocument();
  });
});
