// The Start button of the order's detail, with its question: without it on screen the start would
// wait for an answer nobody can give.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
vi.mock("@/components/wo/WoCloseOutPanel", () => ({ WoCloseOutPanel: () => null }));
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
const service = vi.hoisted(() => ({ startWo: vi.fn(), getWo: vi.fn() }));
vi.mock("@/services/wo-service", async (original) => ({
  ...(await original<object>()),
  ...service,
}));

const WO = {
  id: 7,
  code: "OT-0007",
  title: "Remplacer le joint",
  status_code: "ready",
  row_version: 3,
  requires_permit: true,
} as unknown as WorkOrder;

beforeEach(async () => {
  if (!i18n.isInitialized) initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["ot", "permits", "common"]);
  service.startWo.mockReset();
  service.startWo.mockImplementation(async (input: { paper_permit_confirmed: boolean }) => {
    if (!input.paper_permit_confirmed) {
      throw { details: [{ code: "PAPER_PERMIT_TO_CONFIRM", params: null, message: "x" }] };
    }
    return WO;
  });
});

it("asks on screen, then starts the order once the permit is said in place", async () => {
  render(
    <MemoryRouter>
      <WoDetailDialog wo={WO} open onClose={vi.fn()} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: i18n.t("ot:action.start") }));
  expect(await screen.findByTestId("paper-permit-question")).toHaveTextContent("OT-0007");
  expect(service.startWo).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Oui, permis en place" }));
  await waitFor(() => expect(service.startWo).toHaveBeenCalledTimes(2));
  expect(service.startWo).toHaveBeenLastCalledWith(
    expect.objectContaining({ wo_id: 7, paper_permit_confirmed: true }),
  );
});
