import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enPermits from "@/i18n/locale-data/en/permits.json";
import { PermitsPage } from "@/pages/PermitsPage";
import type {
  PermitIsolationRecord,
  PermitTypeRecord,
  WorkPermitRecord,
} from "@/services/permit-service";
import { P } from "@shared/rbac/permissions.generated";

// Resolve keys against the real English catalogues so a missing key fails the test.
function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}

function interpolate(value: string, opts?: Record<string, unknown>): string {
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(opts?.[name] ?? ""));
}

function translate(key: string, opts?: Record<string, unknown>): string {
  const plural =
    typeof opts?.["count"] === "number" ? `${key}_${opts["count"] === 1 ? "one" : "other"}` : null;
  const value = lookup(enPermits, key) ?? (plural ? lookup(enPermits, plural) : undefined);
  if (value == null) throw new Error(`missing permits i18n key: ${key}`);
  return interpolate(value, opts);
}

/** Shared chrome (DataTable, header controls, filter bar) reads the common namespace. */
function translateCommon(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enCommon, key);
  if (value != null) return interpolate(value, opts);
  return typeof opts?.["defaultValue"] === "string" ? opts["defaultValue"] : key;
}

vi.mock("react-i18next", () => ({
  useTranslation: (ns?: string | string[]) => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      (Array.isArray(ns) ? ns[0] : ns) === "permits" && opts?.["ns"] !== "common"
        ? translate(key, opts)
        : translateCommon(key, opts),
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

const print = vi.hoisted(() => ({ printLotoCard: vi.fn() }));
vi.mock("@/components/permits/loto-card-print", () => print);

const svc = vi.hoisted(() => ({
  checkWorkPermitApproval: vi.fn().mockResolvedValue(undefined),
  listPermitTypes: vi.fn(),
  listWorkPermits: vi.fn(),
  permitComplianceKpi30d: vi.fn(),
  listOpenPermitsReport: vi.fn(),
  listOverduePermitsReport: vi.fn(),
  listPermitIsolations: vi.fn(),
  listPermitIsolationOptions: vi.fn(),
  getWorkPermit: vi.fn(),
  listPermitSuspensions: vi.fn(),
  listPermitHandoverLogs: vi.fn(),
  listPermitHandoverRoles: vi.fn(),
  listPermitHandoverReceivers: vi.fn(),
  getLotoCardView: vi.fn(),
  recordLotoCardPrint: vi.fn(),
  setWorkPermitStatus: vi.fn(),
  suspendWorkPermit: vi.fn(),
  updateWorkPermit: vi.fn(),
  upsertPermitIsolation: vi.fn(),
  applyPermitIsolation: vi.fn(),
  verifyPermitIsolation: vi.fn(),
  verifyPermitIsolationRemoval: vi.fn(),
  recordPermitIsolationRemoved: vi.fn(),
  forcePermitIsolationRemoval: vi.fn(),
  recordPermitWorkerInformed: vi.fn(),
  listPermitContactMethods: vi.fn(),
  listPermitLockRemovers: vi.fn(),
  // The review list of forced lock removals (permit close-right holders): none here.
  listOpenForcedLockRemovals: vi.fn(async () => []),
  appendPermitHandoverLog: vi.fn(),
  createWorkPermit: vi.fn(),
  upsertPermitType: vi.fn(),
}));
vi.mock("@/services/permit-service", () => svc);

const getWo = vi.hoisted(() => vi.fn());
vi.mock("@/services/wo-service", () => ({ getWo }));
vi.mock("@/services/asset-search-service", () => ({
  searchAssets: vi.fn().mockResolvedValue([]),
}));

const session = vi.hoisted(() => ({ userId: 7 }));
vi.mock("@/hooks/use-session", () => ({
  useSession: () => ({ info: { user_id: session.userId } }),
}));
const perms = vi.hoisted(() => ({ denied: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !perms.denied.has(p),
    canAny: (...p: string[]) => p.some((x) => !perms.denied.has(x)),
    isLoading: false,
  }),
}));

// Rights at a permit's site (and at no node): the same grants as the "held anywhere" set here.
vi.mock("@/hooks/use-access-at", () => ({
  useAccessAt: (node: number | null | undefined) => ({
    loading: false,
    can: (p: string) => node != null && !perms.denied.has(p),
  }),
}));

const LOTO_TYPE: PermitTypeRecord = {
  id: 1,
  entity_sync_id: "t1",
  code: "loto",
  name: "LOTO",
  description: "Lockout/Tagout",
  requires_hse_approval: true,
  requires_operations_approval: true,
  requires_atmospheric_test: false,
  max_duration_hours: 24,
  mandatory_ppe_ids_json: "[]",
  mandatory_control_rules_json: "{}",
  requires_energy_isolation: true,
  requires_three_person_removal: false,
  row_version: 1,
};

const OPTIONS = {
  energy_types: [
    {
      id: 11,
      code: "ELECTRICAL",
      label: "Électrique",
      label_en: "Electrical",
      review_required: false,
    },
    {
      id: 12,
      code: "HYDRAULIC",
      label: "Hydraulique",
      label_en: "Hydraulic",
      review_required: false,
    },
  ],
  isolation_methods: [
    {
      id: 21,
      code: "BREAKER_LOCKOUT",
      label: "Disjoncteur / sectionneur consigné",
      label_en: "Breaker / disconnect locked out",
      review_required: false,
    },
  ],
};

function permit(overrides: Partial<WorkPermitRecord> = {}): WorkPermitRecord {
  return {
    id: 41,
    entity_sync_id: "p41",
    code: "PTW-2026-000041",
    linked_work_order_id: 5,
    permit_type_id: 1,
    asset_id: 900,
    entity_id: 3,
    status: "issued",
    requested_at: "2026-10-10T08:00:00Z",
    issued_at: "2026-10-10T08:30:00Z",
    activated_at: null,
    expires_at: "2099-01-01T00:00:00Z",
    closed_at: null,
    handed_back_at: null,
    row_version: 4,
    permit_type_code: "loto",
    permit_type_name: "LOTO",
    asset_code: "PMP-101",
    asset_label: "Feed pump",
    linked_work_order_code: "OT-0042",
    permit_type_requires_energy_isolation: true,
    permit_type_requires_three_person_removal: false,
    created_by_id: null,
    created_by_name: null,
    submitted_by_id: null,
    submitted_by_name: null,
    submitted_at: null,
    approved_by_id: null,
    approved_by_name: null,
    approved_at: null,
    self_approved: false,
    cancel_reason: null,
    cancelled_by_id: null,
    cancelled_by_name: null,
    cancelled_at: null,
    ...overrides,
  };
}

/** A permit list of the user's sites, nothing left out. */
function page(items: WorkPermitRecord[]) {
  return { items, hidden_outside_scope: 0, hidden_without_site: 0 };
}

/** Applied by user 7, not yet verified. */
function isolation(overrides: Partial<PermitIsolationRecord> = {}): PermitIsolationRecord {
  return {
    id: 300,
    entity_sync_id: "i300",
    permit_id: 41,
    isolation_point: "MCC-1 breaker",
    energy_type: "",
    isolation_method: "",
    energy_type_id: 11,
    energy_type_code: "ELECTRICAL",
    energy_type_label: "Électrique",
    isolation_method_id: 21,
    isolation_method_label: "Disjoncteur / sectionneur consigné",
    mapping_review_required: false,
    lock_number: "L-12",
    applied_by_id: 7,
    verified_by_id: null,
    applied_at: "2026-10-10T09:00:00Z",
    verified_at: null,
    zero_energy_note: null,
    removal_verified_at: null,
    removal_verified_by_id: null,
    row_version: 2,
    applied_by_name: "Amine Tech",
    verified_by_name: null,
    removal_verified_by_name: null,
    cancelled_at: null,
    cancelled_by_id: null,
    cancelled_by_name: null,
    removed_by_id: null,
    removed_by_name: null,
    removed_at: null,
    forced_removal: false,
    forced_authorized_by_id: null,
    forced_authorized_by_name: null,
    forced_reason: null,
    forced_worker_absent: false,
    forced_contact_attempts: [],
    informed_by_id: null,
    informed_by_name: null,
    informed_at: null,
    informed_method: null,
    informed_in_app: false,
    removal_unsettled: false,
    ...overrides,
  };
}

/** Taken off by its applier ("I removed my lock"), removal not verified yet. */
const TAKEN_OFF = {
  removed_by_id: 7,
  removed_by_name: "Amine Tech",
  removed_at: "2026-10-10T14:00:00Z",
};

const VERIFIED = {
  verified_by_id: 8,
  verified_at: "2026-10-10T09:10:00Z",
  verified_by_name: "Sara Sup",
  zero_energy_note: "Start attempt refused, 0 V between phases",
};

function renderPage(path = "/permits") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PermitsPage />
    </MemoryRouter>,
  );
}

async function openPermit(code = "PTW-2026-000041") {
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: `Select ${code}` }));
  return screen.findByRole("region", { name: `Permit ${code}` });
}

describe("PermitsPage", () => {
  beforeEach(() => {
    perms.denied = new Set();
    vi.clearAllMocks();
    session.userId = 7;
    svc.listPermitTypes.mockResolvedValue([LOTO_TYPE]);
    svc.listWorkPermits.mockResolvedValue(page([permit()]));
    svc.permitComplianceKpi30d.mockResolvedValue({
      activated_count: 0,
      handed_back_on_time_count: 0,
      rate: null,
    });
    svc.listOpenPermitsReport.mockResolvedValue(page([]));
    svc.listOverduePermitsReport.mockResolvedValue(page([]));
    svc.listPermitSuspensions.mockResolvedValue([]);
    svc.listPermitHandoverLogs.mockResolvedValue([]);
    svc.listPermitIsolations.mockResolvedValue([isolation()]);
    svc.listPermitIsolationOptions.mockResolvedValue(OPTIONS);
  });

  it("lists permits with business labels instead of internal ids", async () => {
    renderPage();
    const button = await screen.findByRole("button", { name: "Select PTW-2026-000041" });
    const row = within(button.closest("tr") as HTMLElement);
    expect(row.getByText("PMP-101 — Feed pump")).toBeInTheDocument();
    expect(row.getByText("OT-0042")).toBeInTheDocument();
    expect(row.getByText("LOTO")).toBeInTheDocument();
    expect(row.queryByText("900")).toBeNull();
  });

  it("does not let the applier verify their own isolation, and blocks activation", async () => {
    const panel = await openPermit();
    expect(await within(panel).findByRole("button", { name: "Verify" })).toBeDisabled();
    expect(within(panel).getAllByText(enPermits.isolation.selfBlocked).length).toBeGreaterThan(0);
    expect(
      within(panel).getByRole("button", { name: enPermits.transition.activate }),
    ).toBeDisabled();
    expect(within(panel).getByText(enPermits.gate.unverified)).toBeInTheDocument();
  });

  it("lets a second person verify with the zero-energy test, then activates the permit", async () => {
    session.userId = 8;
    svc.verifyPermitIsolation.mockImplementation(async () => {
      // The panel reloads isolations after the write.
      svc.listPermitIsolations.mockResolvedValue([isolation({ ...VERIFIED, row_version: 3 })]);
      return isolation({ ...VERIFIED, row_version: 3 });
    });
    svc.setWorkPermitStatus.mockResolvedValue(permit({ status: "active", row_version: 5 }));

    const panel = await openPermit();
    fireEvent.click(await within(panel).findByRole("button", { name: "Verify" }));
    // "Verify" opens the zero-energy test: confirmed and commented before anything is written.
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: enPermits.isolation.verify });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("checkbox"));
    expect(confirm).toBeDisabled();
    fireEvent.change(
      within(dialog).getByLabelText(enPermits.isolation.zeroEnergyNote, { exact: false }),
      {
        target: { value: "  Start attempt refused, 0 V between phases " },
      },
    );
    expect(confirm).toBeEnabled();
    expect(svc.verifyPermitIsolation).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(svc.verifyPermitIsolation).toHaveBeenCalledWith({
        isolation_id: 300,
        expected_row_version: 2,
        lock_number: null,
        zero_energy_confirmed: true,
        zero_energy_note: "Start attempt refused, 0 V between phases",
      }),
    );
    expect(
      await within(panel).findByText("Zero-energy test: Start attempt refused, 0 V between phases"),
    ).toBeInTheDocument();

    await waitFor(() =>
      expect(
        within(panel).getByRole("button", { name: enPermits.transition.activate }),
      ).toBeEnabled(),
    );
    fireEvent.click(within(panel).getByRole("button", { name: enPermits.transition.activate }));
    await waitFor(() =>
      expect(svc.setWorkPermitStatus).toHaveBeenCalledWith({
        id: 41,
        status: "active",
        expected_row_version: 4,
      }),
    );
  });

  it("blocks closing until every lock removal is verified", async () => {
    session.userId = 8;
    svc.listWorkPermits.mockResolvedValue(page([permit({ status: "active", row_version: 5 })]));
    svc.listPermitIsolations.mockResolvedValue([
      isolation({ ...VERIFIED, ...TAKEN_OFF, verified_by_id: 9 }),
    ]);
    svc.verifyPermitIsolationRemoval.mockImplementation(async () => {
      const removed = isolation({
        ...VERIFIED,
        ...TAKEN_OFF,
        verified_by_id: 9,
        removal_verified_at: "2026-10-10T15:00:00Z",
        removal_verified_by_id: 8,
      });
      svc.listPermitIsolations.mockResolvedValue([removed]);
      return removed;
    });

    const panel = await openPermit();
    expect(await within(panel).findByRole("button", { name: "Close permit" })).toBeDisabled();
    expect(within(panel).getByText(enPermits.gate.pendingRemoval)).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: "Verify removal" }));
    // The removal is recorded only after the confirmation dialog.
    expect(svc.verifyPermitIsolationRemoval).not.toHaveBeenCalled();
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Verify removal" }),
    );
    await waitFor(() => expect(svc.verifyPermitIsolationRemoval).toHaveBeenCalled());
    await waitFor(() =>
      expect(within(panel).getByRole("button", { name: "Close permit" })).toBeEnabled(),
    );
  });

  it("opens the create dialog pre-linked to the work order from the WO launch point", async () => {
    svc.listWorkPermits.mockResolvedValue(page([]));
    getWo.mockResolvedValue({
      wo: { id: 5, code: "OT-0042", asset_code: "PMP-101", asset_label: "Feed pump" },
      transitions: [],
    });
    renderPage("/permits?createForWo=5");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(enPermits.create.title)).toBeInTheDocument();
    expect(getWo).toHaveBeenCalledWith(5);
    expect(within(dialog).getByText(/OT-0042/)).toBeInTheDocument();
    expect(within(dialog).getByText("PMP-101 — Feed pump")).toBeInTheDocument();

    // Submitting without a permit type is rejected client-side and never reaches IPC.
    fireEvent.click(within(dialog).getByRole("button", { name: enPermits.create.submit }));
    // Type and expiry (the type has not proposed one yet) are both required.
    expect((await within(dialog).findAllByText(enPermits.errors.required)).length).toBe(2);
    expect(svc.createWorkPermit).not.toHaveBeenCalled();
  });

  it("shows translated status chips and links the permit to its work order", async () => {
    renderPage();
    const button = await screen.findByRole("button", { name: "Select PTW-2026-000041" });
    const row = within(button.closest("tr") as HTMLElement);
    expect(row.getByText(enPermits.status.issued)).toBeInTheDocument();
    expect(row.queryByText("issued")).toBeNull();
    expect(row.getByRole("link", { name: "Open work order OT-0042" })).toBeInTheDocument();
  });

  it("searches on the server over every permit, not only the loaded page", async () => {
    const compressor = permit({
      id: 42,
      code: "PTW-2026-000042",
      asset_code: "CMP-7",
      asset_label: "Compressor",
    });
    svc.listWorkPermits.mockImplementation(async (filter: { search?: string }) =>
      page(filter.search ? [compressor] : [permit(), compressor]),
    );
    renderPage();
    await screen.findByRole("button", { name: "Select PTW-2026-000042" });
    expect(svc.listWorkPermits).toHaveBeenCalledWith({ limit: 201 });
    fireEvent.change(screen.getByPlaceholderText(enPermits.filters.searchPlaceholder), {
      target: { value: "compressor" },
    });
    await waitFor(() =>
      expect(svc.listWorkPermits).toHaveBeenCalledWith({ limit: 201, search: "compressor" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Select PTW-2026-000041" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Select PTW-2026-000042" })).toBeInTheDocument();
  });

  it("opens a deep-linked permit by id even when it is beyond the loaded page", async () => {
    svc.getWorkPermit.mockResolvedValue(permit({ id: 977, code: "PTW-2025-000977" }));
    renderPage("/permits?permit=977");
    expect(
      await screen.findByRole("region", { name: "Permit PTW-2025-000977" }),
    ).toBeInTheDocument();
    expect(svc.getWorkPermit).toHaveBeenCalledWith(977);
  });

  it("says so when a deep-linked permit cannot be read", async () => {
    svc.getWorkPermit.mockRejectedValue({ code: "NOT_FOUND", message: "WorkPermit 977" });
    renderPage("/permits?permit=977");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(enPermits.detail.linkError)).toBeInTheDocument();
  });

  describe("Retour to the previous screen (L6-03)", () => {
    function Where() {
      const loc = useLocation();
      return <p data-testid="where">{`${loc.pathname}${loc.search}`}</p>;
    }
    function renderFromOtherScreen() {
      return render(
        <MemoryRouter
          initialEntries={[
            "/work-orders?status=in_progress&type=corrective",
            "/permits?permit=977",
          ]}
          initialIndex={1}
        >
          <Routes>
            <Route path="/permits" element={<PermitsPage />} />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </MemoryRouter>,
      );
    }
    afterEach(() => window.history.replaceState(null, ""));

    it("shows Retour on a permit opened from another screen and goes back to it, filters intact", async () => {
      window.history.replaceState({ idx: 1 }, "");
      svc.getWorkPermit.mockResolvedValue(permit({ id: 977, code: "PTW-2025-000977" }));
      renderFromOtherScreen();
      await screen.findByRole("region", { name: "Permit PTW-2025-000977" });
      fireEvent.click(screen.getByRole("button", { name: enCommon.action.back }));
      await waitFor(() =>
        expect(screen.getByTestId("where").textContent).toBe(
          "/work-orders?status=in_progress&type=corrective",
        ),
      );
    });

    it("shows no Retour when the permit page is the first screen", async () => {
      window.history.replaceState(null, "");
      svc.getWorkPermit.mockResolvedValue(permit({ id: 977, code: "PTW-2025-000977" }));
      renderPage("/permits?permit=977");
      await screen.findByRole("region", { name: "Permit PTW-2025-000977" });
      expect(screen.queryByRole("button", { name: enCommon.action.back })).toBeNull();
    });
  });

  it("keeps the list when the KPIs fail, and shows the KPI failure instead of zeros", async () => {
    svc.permitComplianceKpi30d.mockRejectedValue({ code: "DATABASE_ERROR", message: "kpi" });
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Select PTW-2026-000041" }),
    ).toBeInTheDocument();
    expect(await screen.findByText(enPermits.kpi.loadError)).toBeInTheDocument();
    expect(screen.queryByTestId("permits-kpis")).toBeNull();
  });

  it("shows the KPIs as tiles with their period", async () => {
    svc.permitComplianceKpi30d.mockResolvedValue({
      activated_count: 4,
      handed_back_on_time_count: 3,
      rate: 0.75,
    });
    svc.listOpenPermitsReport.mockResolvedValue(page([permit(), permit({ id: 2 })]));
    renderPage();
    const tiles = await screen.findByTestId("permits-kpis");
    expect(within(tiles).getByText(enPermits.kpi.open)).toBeInTheDocument();
    expect(within(tiles).getByText(enPermits.kpi.onTimeRate)).toBeInTheDocument();
    expect(within(tiles).getByText(enPermits.kpi.overdue)).toBeInTheDocument();
    // L4-09: a share of 0.75 is 75 %, not 0.8 %.
    expect(within(tiles).getByText(/^75\s?%$/)).toBeInTheDocument();
    expect(within(tiles).getAllByText(enPermits.kpi.period30d).length).toBeGreaterThan(0);
  });

  it("never shows 'no isolation' when the isolations could not be read", async () => {
    svc.listPermitIsolations.mockRejectedValue({ code: "DATABASE_ERROR", message: "iso" });
    const panel = await openPermit();
    expect(await within(panel).findByText(enPermits.isolation.loadError)).toBeInTheDocument();
    expect(within(panel).queryByText(enPermits.isolation.empty)).toBeNull();
    expect(
      within(panel).getByRole("button", { name: enPermits.transition.activate }),
    ).toBeDisabled();
    expect(within(panel).getByText(enPermits.gate.isolationsUnavailable)).toBeInTheDocument();
  });

  it("shows list labels, the original entry of a migrated row and its review flag", async () => {
    svc.listPermitIsolations.mockResolvedValue([
      isolation({
        energy_type: "plasma",
        isolation_method: "clé captive",
        energy_type_id: 19,
        energy_type_code: "OTHER",
        energy_type_label: "Autre (préciser)",
        mapping_review_required: true,
      }),
    ]);
    const panel = await openPermit();
    expect(await within(panel).findByText(/Autre \(préciser\)/)).toBeInTheDocument();
    expect(within(panel).getByTestId("isolation-original-entry")).toHaveTextContent(
      "plasma · clé captive",
    );
    expect(within(panel).getByText(enPermits.isolation.toReview)).toBeInTheDocument();
  });

  it("labels an isolation from the lists in the UI language", async () => {
    const panel = await openPermit();
    expect(
      await within(panel).findByText("Electrical · Breaker / disconnect locked out"),
    ).toBeInTheDocument();
    expect(within(panel).queryByTestId("isolation-original-entry")).toBeNull();
  });

  it("shows an error state with retry when the list cannot load", async () => {
    svc.listWorkPermits.mockRejectedValueOnce({ code: "DATABASE_ERROR", message: "boom" });
    renderPage();
    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button"));
    await waitFor(() => expect(svc.listWorkPermits).toHaveBeenCalledTimes(2));
  });

  it("really prints the LOTO tag, then records the print", async () => {
    session.userId = 8;
    const verified = isolation({ ...VERIFIED });
    svc.listPermitIsolations.mockResolvedValue([verified]);
    const card = {
      permit_code: "PTW-2026-000041",
      equipment_label: "PMP-101 — Feed pump",
      energy_type: "Électrique",
      isolation_id: 300,
      isolation_point: "MCC-1 breaker",
      lock_number: "L-12",
      verifier_signature: "Sara Sup",
      zero_energy_note: "Start attempt refused, 0 V between phases",
      expires_at: "2099-01-01T00:00:00Z",
    };
    svc.getLotoCardView.mockResolvedValue(card);
    print.printLotoCard.mockResolvedValue(undefined);
    svc.recordLotoCardPrint.mockResolvedValue({ id: 1, permit_id: 41, isolation_id: 300 });

    const panel = await openPermit();
    fireEvent.click(await within(panel).findByRole("button", { name: enPermits.card.show }));
    fireEvent.click(await within(panel).findByRole("button", { name: enPermits.card.print }));
    await waitFor(() => expect(svc.recordLotoCardPrint).toHaveBeenCalled());
    expect(print.printLotoCard).toHaveBeenCalledWith(card, expect.any(Function), "en");
    expect(print.printLotoCard.mock.invocationCallOrder[0]).toBeLessThan(
      svc.recordLotoCardPrint.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("lets a permit issuer without Données de référence edit the types here", async () => {
    perms.denied = new Set<string>([P.REF_VIEW]);
    svc.listPermitTypes.mockResolvedValue([LOTO_TYPE]);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: enPermits.actions.manageTypes }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(enPermits.types.title)).toBeInTheDocument();
    expect(
      await within(dialog).findByRole("button", { name: enPermits.actions.edit }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: enPermits.actions.manageTypes })).toBeNull();
  });

  it("opens the permit types in Données de référence (one place to manage them)", async () => {
    svc.listPermitTypes.mockResolvedValue([LOTO_TYPE]);
    renderPage();
    const link = await screen.findByRole("link", { name: enPermits.actions.manageTypes });
    expect(link).toHaveAttribute("href", "/lookups?catalog=PERMIT.TYPES");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("says how many permits the list and the open report leave out, and why", async () => {
    svc.listWorkPermits.mockResolvedValue({
      items: [permit()],
      hidden_outside_scope: 3,
      hidden_without_site: 1,
    });
    svc.listOpenPermitsReport.mockResolvedValue({
      items: [permit()],
      hidden_outside_scope: 2,
      hidden_without_site: 0,
    });
    renderPage();
    const outside = await screen.findByText("3 permits are not shown: outside your sites.");
    expect(outside.parentElement).toHaveTextContent("1 permit is not shown: it has no site.");
    expect(await screen.findByText(/2 more open permits are outside your sites/)).toBeTruthy();
  });

  it("shows no notice when nothing is hidden", async () => {
    renderPage();
    await screen.findByText("PTW-2026-000041");
    expect(screen.queryByText(/not shown: /)).toBeNull();
  });
});
