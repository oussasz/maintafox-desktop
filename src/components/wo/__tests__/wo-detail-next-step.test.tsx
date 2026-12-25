// The footer of a finished order says what comes next, also after a check that did not verify it.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import { i18n, initI18n } from "@/i18n/config";
import type { WorkOrder } from "@shared/ipc-types";

import { WoDetailDialog } from "../WoDetailDialog";

vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 5 } }) }));
vi.mock("@/hooks/use-permissions", () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock("@/components/wo/WoSiteScope", () => ({
  useWoAccess: () => ({ loading: false, can: () => true }),
  WoNoSiteBadge: () => null,
}));
vi.mock("@/components/wo/use-wo-execution-standing", () => ({
  useWoExecutionStanding: () => ({ blocker: null, cancelBlocker: null, canExecute: true }),
}));
vi.mock("@/components/wo/WoExecutionControls", () => ({ WoExecutionControls: () => null }));
vi.mock("@/components/wo/WoPlanningPanel", () => ({ WoPlanningPanel: () => null }));

vi.mock("@/components/wo/WoCloseOutPanel", () => ({
  WO_CLOSURE_ANCHOR: "wo-closure",
  WO_VERIFICATION_ANCHOR: "wo-verification",
  WoCloseOutPanel: ({ openVerification }: { openVerification?: boolean }) => (
    <p>{openVerification ? "new check asked" : "no check asked"}</p>
  ),
}));
vi.mock("@/components/wo/WoCompletionDialog", () => ({ WoCompletionDialog: () => null }));
vi.mock("@/components/wo/WoCancelDialog", () => ({ WoCancelDialog: () => null }));
vi.mock("@/components/wo/WoAuditTimeline", () => ({ WoAuditTimeline: () => null }));
vi.mock("@/components/wo/WoAttachmentPanel", () => ({ WoAttachmentPanel: () => null }));
vi.mock("@/components/wo/WoAssetDocumentsCard", () => ({ WoAssetDocumentsCard: () => null }));
vi.mock("@/components/wo/WoReportSection", () => ({ WoReportSection: () => null }));
vi.mock("@/components/wo/WoSubcontractingCard", () => ({ WoSubcontractingCard: () => null }));
vi.mock("@/components/wo/WoPartsRequisitionEntry", () => ({ WoPartsRequisitionEntry: () => null }));
vi.mock("@/components/wo/WoDepannageFacts", () => ({ WoDepannageFacts: () => null }));
vi.mock("@/components/wo/WoDeisolationBadge", () => ({ WoDeisolationBadge: () => null }));
vi.mock("@/components/finance/WoCostPanel", () => ({ WoCostPanel: () => null }));
vi.mock("@/components/common/LinkedEntityBadge", () => ({
  LinkedEntityBadge: () => null,
  roundTitle: () => "",
}));
vi.mock("@/components/wo/use-wo-type-labels", () => ({
  useWoTypeLabels: () => ({ typeLabel: () => "", natureLabel: () => "" }),
}));
const audit = vi.hoisted(() => ({ listWoChangeEvents: vi.fn() }));
vi.mock("@/services/wo-audit-service", () => audit);

const WO = {
  id: 7,
  code: "OT-0007",
  title: "Remplacer le joint",
  status_code: "completed",
  row_version: 3,
  technically_verified_at: null,
  lifecycle_state: "mechanically_complete",
} as unknown as WorkOrder;

beforeEach(async () => {
  if (!i18n.isInitialized) initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["ot", "permits", "common"]);
  audit.listWoChangeEvents.mockReset();
});

const show = () =>
  render(
    <MemoryRouter>
      <WoDetailDialog wo={WO} open onClose={vi.fn()} />
    </MemoryRouter>,
  );

const done = (action: string, apply_result = "applied") => ({ action, apply_result });

it("asks for a new check after one that left the order unverified", async () => {
  audit.listWoChangeEvents.mockResolvedValue([done("verification_saved")]);
  show();
  expect(
    await screen.findByRole("button", { name: i18n.t("ot:footer.verifyAgain") }),
  ).toBeInTheDocument();
});

it("keeps asking for a new check after a reopening that was refused", async () => {
  audit.listWoChangeEvents.mockResolvedValue([
    done("verification_saved"),
    done("reopened", "blocked"),
  ]);
  show();
  expect(
    await screen.findByRole("button", { name: i18n.t("ot:footer.verifyAgain") }),
  ).toBeInTheDocument();
});

it("asks for a first check once the order was reopened", async () => {
  const history = Promise.resolve([done("verification_saved"), done("reopened")]);
  audit.listWoChangeEvents.mockReturnValue(history);
  show();
  await waitFor(() => expect(audit.listWoChangeEvents).toHaveBeenCalled());
  await act(async () => {
    await history;
  });
  expect(screen.getByRole("button", { name: i18n.t("ot:footer.verify") })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: i18n.t("ot:footer.verifyAgain") })).toBeNull();
});

it("opens the new check, not only the place where it is", async () => {
  audit.listWoChangeEvents.mockResolvedValue([done("verification_saved")]);
  show();
  fireEvent.click(await screen.findByRole("button", { name: i18n.t("ot:footer.verifyAgain") }));
  expect(await screen.findByText("new check asked")).toBeInTheDocument();
});

it("says the state once in the header", async () => {
  audit.listWoChangeEvents.mockResolvedValue([]);
  show();
  expect(await screen.findByText(i18n.t("ot:status.completed"))).toBeInTheDocument();
  expect(screen.queryByText(i18n.t("ot:lifecycle.mechanically_complete"))).toBeNull();
});
