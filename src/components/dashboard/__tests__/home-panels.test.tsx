/**
 * Home role panels: real figures from the one panel call, a failed load shows an error with a
 * retry (never a 0), sections of modules the user may not open are absent, and every figure or
 * record opens the exact screen behind it.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HomeMyWork, HomeSupervision } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { HomeAttentionPanel } from "../home/HomeAttentionPanel";
import { HomeMyWorkPanel } from "../home/HomeMyWorkPanel";
import { HomeSupervisionPanel } from "../home/HomeSupervisionPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "count" in opts ? `${key}:${String(opts["count"])}` : key,
    i18n: { language: "en" },
  }),
}));

const svc = vi.hoisted(() => ({
  getHomeMyWork: vi.fn(),
  getHomeSupervision: vi.fn(),
  getHomePlanning: vi.fn(),
  HOME_PERIODS: [7, 30],
}));
vi.mock("@/services/home-service", () => svc);

const followUp = vi.hoisted(() => ({ listRepeatFailureAssets: vi.fn() }));
vi.mock("@/services/asset-follow-up-service", () => followUp);

const queues = vi.hoisted(() => ({ visible: ["all", "mine"] as string[] }));
vi.mock("@/components/di/DiQueueBar", () => ({ useVisibleDiQueues: () => queues.visible }));
vi.mock("@/components/common/urgency/use-urgency-scale", () => ({
  useUrgencyScale: () => ({ levels: [{ code: "emergency" }], labelOf: (c: string) => `U:${c}` }),
  urgencyTone: () => "neutral",
}));
vi.mock("@/components/wo/use-wo-type-labels", () => ({
  useWoTypeLabels: () => ({ types: [], language: "en" }),
  woNatureLabel: () => null,
}));

// Permissions: everything granted unless a test denies some.
const perms = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !perms.denied.has(p),
    canAny: (...ps: string[]) => ps.some((p) => !perms.denied.has(p)),
    isLoading: false,
  }),
}));

const assetSvc = vi.hoisted(() => ({ getAssetByIdSilent: vi.fn() }));
vi.mock("@/services/asset-service", () => assetSvc);
vi.mock("@/lib/asset-to-search-result", () => ({
  assetToSearchResult: (a: { id: number }) => ({ id: a.id, fromAsset: true }),
}));
const wosvc = vi.hoisted(() => ({ listWos: vi.fn() }));
vi.mock("@/services/wo-service", async (orig) => ({
  ...(await orig<object>()),
  listWos: wosvc.listWos,
}));
const wo = vi.hoisted(() => ({ openCreateForm: vi.fn() }));
vi.mock("@/stores/wo-store", () => ({ useWoStore: { getState: () => wo } }));

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{`${loc.pathname}${loc.search}`}</p>;
}

function renderAt(node: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={node} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const myWork: HomeMyWork = {
  as_of: "2026-10-16T08:00:00Z",
  work_orders: {
    open: 9,
    open_rule: "open_work_to_do",
    overdue: 1,
    today: 1,
    by_urgency: [{ urgency_code: "emergency", count: 1 }],
    items: [
      {
        id: 44,
        code: "OT-44",
        title: "Seal",
        status_code: "in_progress",
        urgency_code: "emergency",
        planned_start: null,
        planned_end: "2026-10-15T12:00:00Z",
        asset_label: "P-101",
        overdue: true,
      },
    ],
    deisolation_pending: 0,
    deisolation_items: [],
  },
  requests: { open: 2, awaiting_my_answer: 1 },
  rounds: { personnel_linked: false, overdue: 0, today: 0, next_7_days: 0, todo: 0, items: [] },
  pm: null,
  notifications: { unread: 5, to_acknowledge: 2 },
};

describe("HomeMyWorkPanel", () => {
  beforeEach(() => {
    svc.getHomeMyWork.mockReset();
    queues.visible = ["all", "mine"];
  });

  it("shows the figures and opens the record behind a row", async () => {
    svc.getHomeMyWork.mockResolvedValueOnce(myWork);
    renderAt(<HomeMyWorkPanel />);
    expect(await screen.findByRole("button", { name: /OT-44 — Seal/ })).toBeTruthy();
    expect(screen.getByText("home.myWork.rounds.notLinked")).toBeTruthy();
    expect(screen.queryByText("home.myWork.pm.title")).toBeNull();
    // 9 open, 1 listed: the rest is announced, never silently cut.
    expect(screen.getByText("home.more:8")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /OT-44 — Seal/ }));
    expect(screen.getByTestId("where").textContent).toBe("/work-orders?openWo=44");
  });

  it("keeps a completed work order with a lock still fitted on the list until de-isolation", async () => {
    const base = myWork.work_orders;
    if (!base) throw new Error("fixture has work orders");
    svc.getHomeMyWork.mockResolvedValueOnce({
      ...myWork,
      work_orders: {
        ...base,
        deisolation_pending: 1,
        deisolation_items: [
          {
            id: 51,
            code: "OT-51",
            title: "Breaker",
            status_code: "completed",
            urgency_code: null,
            planned_start: null,
            planned_end: null,
            asset_label: null,
            overdue: false,
          },
        ],
      },
    });
    renderAt(<HomeMyWorkPanel />);
    const list = await screen.findByRole("list", { name: "home.myWork.wo.deisolationAria" });
    expect(list.textContent).toContain("OT-51 — Breaker");
    expect(list.textContent).toContain("home.myWork.wo.deisolation");
    fireEvent.click(screen.getByRole("button", { name: /OT-51 — Breaker/ }));
    expect(screen.getByTestId("where").textContent).toBe("/work-orders?openWo=51");
  });

  it("never cuts a long number: the badge and the date go below it when the row is short", async () => {
    const wos = myWork.work_orders;
    const item = wos?.items[0];
    if (!wos || !item) throw new Error("fixture");
    svc.getHomeMyWork.mockResolvedValueOnce({
      ...myWork,
      work_orders: { ...wos, items: [{ ...item, code: "OT-CN4X-0001" }] },
    });
    renderAt(<HomeMyWorkPanel />);
    const code = await screen.findByText("OT-CN4X-0001");
    expect(code).toHaveClass("whitespace-nowrap");
    // jsdom has no layout: the column takes at least the number's width, and the row wraps.
    expect(code.parentElement?.parentElement).toHaveClass("min-w-min");
    expect(code.closest("button")).toHaveClass("flex-wrap");
  });

  it("shows no de-isolation list when nothing is fitted", async () => {
    svc.getHomeMyWork.mockResolvedValueOnce(myWork);
    renderAt(<HomeMyWorkPanel />);
    await screen.findByRole("button", { name: /OT-44 — Seal/ });
    expect(screen.queryByRole("list", { name: "home.myWork.wo.deisolationAria" })).toBeNull();
  });

  it("opens my requests queue", async () => {
    svc.getHomeMyWork.mockResolvedValueOnce(myWork);
    renderAt(<HomeMyWorkPanel />);
    const tile = await screen.findByRole("button", { name: /home\.myWork\.di\.awaiting: 1/ });
    fireEvent.click(tile);
    expect(screen.getByTestId("where").textContent).toBe("/requests?queue=mine");
  });

  it("shows a load failure with a retry, never a zero", async () => {
    svc.getHomeMyWork.mockRejectedValueOnce({ code: "DATABASE_ERROR", message: "boom" });
    svc.getHomeMyWork.mockResolvedValueOnce(myWork);
    renderAt(<HomeMyWorkPanel />);
    const retry = await screen.findByRole("button", { name: "ds.state.retry" });
    expect(screen.queryByRole("button", { name: /OT-44 — Seal/ })).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByRole("button", { name: /OT-44 — Seal/ })).toBeTruthy();
    expect(svc.getHomeMyWork).toHaveBeenCalledTimes(2);
  });
});

const supervision: HomeSupervision = {
  as_of: "2026-10-16T08:00:00Z",
  requests: null,
  work_orders: null,
  pm: null,
  stock: {
    lines_to_reorder: 1,
    articles_to_reorder: 1,
    lines_out_of_stock: 1,
    items: [
      {
        article_id: 7,
        article_code: "BRG",
        article_name: "Bearing",
        warehouse_code: "MAIN",
        available_qty: 0,
        reorder_point: 4,
        min_stock: 2,
        trigger_type: "reorder_point",
      },
    ],
  },
  safety: null,
  assets: {
    critical_down: 1,
    criticality_label: "A",
    down_status_labels: ["Out of service"],
    items: [
      {
        id: 9,
        asset_code: "P-101",
        name: "Pump",
        status_label: "Out of service",
        stopped_by_breakdown: false,
        breakdown_wo_id: null,
        breakdown_wo_code: null,
      },
    ],
  },
};

const stoppedByBreakdown: HomeSupervision = {
  ...supervision,
  assets: {
    critical_down: 1,
    criticality_label: "A",
    down_status_labels: ["Out of service"],
    items: [
      {
        id: 9,
        asset_code: "P-101",
        name: "Pump",
        status_label: "In service",
        stopped_by_breakdown: true,
        breakdown_wo_id: 31,
        breakdown_wo_code: "OT-31",
      },
    ],
  },
};

describe("HomeSupervisionPanel", () => {
  beforeEach(() => {
    perms.denied = new Set();
    svc.getHomeSupervision.mockReset();
    followUp.listRepeatFailureAssets.mockReset();
    followUp.listRepeatFailureAssets.mockResolvedValue({
      rule: { min_failures: 3, window_days: 90, since: "2026-08-13T00:00:00Z" },
      assets: [
        {
          asset_id: 12,
          asset_code: "CMP-02",
          asset_name: "Compressor",
          failure_count: 4,
          last_failure_at: null,
        },
      ],
    });
  });

  it("lists the equipment with repeat failures and opens it", async () => {
    svc.getHomeSupervision.mockResolvedValue(supervision);
    renderAt(<HomeSupervisionPanel />);
    fireEvent.click(await screen.findByText("CMP-02 — Compressor"));
    expect(screen.getByTestId("where").textContent).toBe("/equipment/12");
  });

  it("shows the OT backlog by nature and urgency as a table with one column per level", async () => {
    svc.getHomeSupervision.mockResolvedValue({
      ...supervision,
      work_orders: {
        open: 5,
        open_rule: "all_open",
        overdue: 1,
        planned: 2,
        reactive: 3,
        emergency: 5,
        without_nature: 0,
        cells: [{ nature_code: "corrective", urgency_code: "emergency", count: 5 }],
      },
    });
    renderAt(<HomeSupervisionPanel />);
    expect(await screen.findByRole("columnheader", { name: /U:emergency/ })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: /home.supervision.wo.nature/ })).toBeTruthy();
    // No OT type names this nature: its EN 13306 name is looked up, never the raw code shown.
    expect(screen.getByText("home.supervision.wo.natureNames.corrective")).toBeTruthy();
  });

  it("says the repeat failures could not be read, never zero", async () => {
    svc.getHomeSupervision.mockResolvedValue(supervision);
    followUp.listRepeatFailureAssets.mockReset();
    followUp.listRepeatFailureAssets.mockRejectedValue(new Error("boom"));
    renderAt(<HomeSupervisionPanel />);
    expect(await screen.findByText("home.supervision.repeatFailures.error")).toBeTruthy();
  });

  it("loads the default period and reloads on a new one", async () => {
    svc.getHomeSupervision.mockResolvedValue(supervision);
    renderAt(<HomeSupervisionPanel />);
    expect(await screen.findByText("BRG — Bearing")).toBeTruthy();
    expect(svc.getHomeSupervision).toHaveBeenLastCalledWith(30);
    fireEvent.click(screen.getByRole("radio", { name: "home.period.days:7" }));
    await waitFor(() => expect(svc.getHomeSupervision).toHaveBeenLastCalledWith(7));
  });

  it("opens the article and the asset behind the rows", async () => {
    svc.getHomeSupervision.mockResolvedValue(supervision);
    renderAt(<HomeSupervisionPanel />);
    fireEvent.click(await screen.findByText("P-101 — Pump"));
    expect(screen.getByTestId("where").textContent).toBe("/equipment/9");
  });

  it("shows a breakdown stop with a link to its order, for a reader of work orders only", async () => {
    svc.getHomeSupervision.mockResolvedValue(stoppedByBreakdown);
    const { unmount } = renderAt(<HomeSupervisionPanel />);
    expect(await screen.findByText("home.supervision.assets.stoppedByBreakdown")).toBeTruthy();
    fireEvent.click(screen.getByText("OT-31"));
    expect(screen.getByTestId("where").textContent).toBe("/work-orders?openWo=31");
    unmount();

    perms.denied = new Set([P.OT_VIEW]);
    renderAt(<HomeSupervisionPanel />);
    expect(await screen.findByText("home.supervision.assets.stoppedByBreakdown")).toBeTruthy();
    expect(screen.queryByText("OT-31")).toBeNull();
  });

  it("says so when no module of the panel is open to the user", async () => {
    svc.getHomeSupervision.mockResolvedValue({
      ...supervision,
      stock: null,
      assets: null,
    });
    renderAt(<HomeSupervisionPanel />);
    expect(await screen.findByText("home.supervision.noModule")).toBeTruthy();
  });
});

describe("HomeAttentionPanel", () => {
  beforeEach(() => {
    perms.denied = new Set();
    svc.getHomeSupervision.mockReset();
    svc.getHomeMyWork.mockReset();
    svc.getHomeMyWork.mockResolvedValue(myWork);
    wosvc.listWos.mockReset();
    wosvc.listWos.mockResolvedValue({ items: [] });
    queues.visible = ["all", "mine", "to_approve"];
  });

  it("shows what needs action now, in large figures, from the panels' own calls", async () => {
    svc.getHomeSupervision.mockResolvedValue({
      ...supervision,
      requests: {
        sla_open: { on_track: 0, at_risk: 0, breached: 0, paused: 0, no_target: 0 },
        period_days: 30,
        sla_closing: { met: 0, breached: 0, total: 0 },
        queues: {
          to_screen: 0,
          to_review: 0,
          awaiting_info: 0,
          to_approve: 3,
          approved_not_converted: 0,
          deferred_due: 0,
          sla_at_risk: 0,
          mine: 0,
          mine_awaiting_info: 0,
        },
      },
    });
    renderAt(<HomeAttentionPanel />);
    const critical = (await screen.findByText("home.attention.criticalDown")).closest("button");
    // No supervisor backlog in the answer: the user's own overdue count, with no list behind it.
    expect(screen.getByText("home.attention.overdueMine")).toBeTruthy();
    const toApprove = screen.getByText("home.attention.toApprove").closest("button");
    expect(toApprove?.textContent).toContain("3");
    fireEvent.click(toApprove as HTMLButtonElement);
    expect(screen.getByTestId("where").textContent).toBe("/requests?queue=to_approve");
    expect(critical?.textContent).toContain("1");
  });

  it("says a machine is stopped by a breakdown and opens its order, even completed", async () => {
    svc.getHomeSupervision.mockResolvedValue(stoppedByBreakdown);
    renderAt(<HomeAttentionPanel />);
    const figure = (await screen.findByText("home.attention.criticalDown")).closest("button");
    expect(figure?.textContent).toContain(
      "Out of service · home.supervision.assets.stoppedByBreakdown",
    );
    const detail = screen.getByTestId("home-equipment-detail");
    expect(detail.textContent).toContain("home.supervision.assets.stoppedByBreakdown");
    expect(detail.textContent).not.toContain("In service");
    expect(wosvc.listWos).not.toHaveBeenCalled();
    expect(screen.queryByText("home.supervision.assets.noOpenWo")).toBeNull();
    fireEvent.click(screen.getByTestId("home-equipment-breakdown-wo"));
    expect(screen.getByTestId("where").textContent).toBe("/work-orders?openWo=31");
  });

  it("does not link the breakdown order without the right to view work orders", async () => {
    perms.denied = new Set([P.OT_VIEW]);
    svc.getHomeSupervision.mockResolvedValue(stoppedByBreakdown);
    renderAt(<HomeAttentionPanel />);
    const detail = await screen.findByTestId("home-equipment-detail");
    expect(detail.textContent).toContain("home.supervision.assets.stoppedByBreakdown");
    expect(screen.queryByTestId("home-equipment-breakdown-wo")).toBeNull();
  });

  it("says the open work order is unavailable when its read fails, never 'none'", async () => {
    svc.getHomeSupervision.mockResolvedValue(supervision);
    wosvc.listWos.mockRejectedValue(new Error("refused"));
    renderAt(<HomeAttentionPanel />);
    expect(await screen.findByTestId("home-equipment-open-wo-unavailable")).toBeTruthy();
    expect(screen.queryByText("home.supervision.assets.noOpenWo")).toBeNull();
  });

  it("shows the open work order with a link, or says there is none", async () => {
    svc.getHomeSupervision.mockResolvedValue(supervision);
    wosvc.listWos.mockResolvedValueOnce({
      items: [
        { id: 77, code: "OT-77", status_label: "In progress", created_at: "2026-10-15T08:00:00Z" },
      ],
    });
    renderAt(<HomeAttentionPanel />);
    fireEvent.click(await screen.findByTestId("home-equipment-open-wo"));
    expect(screen.getByTestId("where").textContent).toBe("/work-orders?openWo=77");
  });

  it("says there is no open work order when the read answers none", async () => {
    svc.getHomeSupervision.mockResolvedValue(supervision);
    wosvc.listWos.mockResolvedValue({ items: [] });
    renderAt(<HomeAttentionPanel />);
    expect(await screen.findByText("home.supervision.assets.noOpenWo")).toBeTruthy();
  });

  it("does not call the supervision figures without a supervising right", async () => {
    perms.denied = new Set([P.OT_APPROVE, P.DI_SCREEN, P.DI_REVIEW, P.DI_APPROVE, P.PM_APPROVE]);
    renderAt(<HomeAttentionPanel />);
    expect(await screen.findByText("home.attention.overdueMine")).toBeTruthy();
    expect(svc.getHomeSupervision).not.toHaveBeenCalled();
    expect(screen.queryByText("home.attention.criticalDown")).toBeNull();
  });

  it("reads My work only for the work-order figure (work orders module)", async () => {
    perms.denied = new Set([
      P.OT_VIEW,
      P.OT_APPROVE,
      P.DI_SCREEN,
      P.DI_REVIEW,
      P.DI_APPROVE,
      P.PM_APPROVE,
    ]);
    renderAt(<HomeAttentionPanel />);
    expect(await screen.findByText("home.attention.noModule")).toBeTruthy();
    expect(svc.getHomeMyWork).not.toHaveBeenCalled();
    expect(svc.getHomeSupervision).not.toHaveBeenCalled();
  });

  it("shows a critical asset down as a tile and opens its record from the detail card", async () => {
    perms.denied.clear();
    svc.getHomeSupervision.mockResolvedValue(supervision);
    renderAt(<HomeAttentionPanel />);
    const tile = await screen.findByRole("button", { name: /P-101/ });
    fireEvent.click(tile);
    expect(tile.getAttribute("aria-pressed")).toBe("true");
    const detail = screen.getByTestId("home-equipment-detail");
    expect(detail.textContent).toContain("P-101");
    expect(detail.textContent).toContain("Pump");
    expect(detail.textContent).toContain("Out of service");
    fireEvent.click(screen.getByRole("button", { name: "home.supervision.assets.openRecord" }));
    expect(screen.getByTestId("where").textContent).toBe("/equipment/9");
  });

  it("offers Créer un OT on the asset only with the right to create work orders", async () => {
    perms.denied.clear();
    wo.openCreateForm.mockReset();
    assetSvc.getAssetByIdSilent.mockResolvedValue({ id: 9 });
    svc.getHomeSupervision.mockResolvedValue(supervision);
    renderAt(<HomeAttentionPanel />);
    fireEvent.click(
      await screen.findByRole("button", { name: "home.supervision.assets.createWoFor" }),
    );
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/work-orders"));
    expect(assetSvc.getAssetByIdSilent).toHaveBeenCalledWith(9);
    expect(wo.openCreateForm).toHaveBeenCalledWith(undefined, { id: 9, fromAsset: true });
  });

  it("hides Créer un OT without the right to create work orders", async () => {
    perms.denied = new Set([P.OT_CREATE]);
    svc.getHomeSupervision.mockResolvedValue(supervision);
    renderAt(<HomeAttentionPanel />);
    expect(await screen.findByRole("button", { name: /P-101/ })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "home.supervision.assets.createWoFor" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "home.supervision.assets.createWo" })).toBeNull();
    perms.denied = new Set();
  });
});
