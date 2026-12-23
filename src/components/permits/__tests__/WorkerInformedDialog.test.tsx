import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PermitIsolationRecord } from "@/services/permit-service";

import { WorkerInformedDialog } from "../WorkerInformedDialog";

const svc = vi.hoisted(() => ({
  listPermitContactMethods: vi.fn(),
  recordPermitWorkerInformed: vi.fn(),
}));
vi.mock("@/services/permit-service", () => svc);
const notice = vi.hoisted(() => ({ noticeClockBehind: vi.fn() }));
vi.mock("../clock-behind", () => notice);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
// Plain fields: what is sent is tested here, not how the time or the method is picked.
vi.mock("@/components/ui/date-time-field", () => ({
  DateTimeField: (p: { id: string; value: string; onChange: (v: string) => void }) => (
    <input data-testid={p.id} value={p.value} onChange={(e) => p.onChange(e.target.value)} />
  ),
}));
vi.mock("@/components/ui", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  Select: (p: { onValueChange: (v: string) => void }) => (
    <button type="button" onClick={() => p.onValueChange("TEL")}>
      pick
    </button>
  ),
}));

const REMOVED_AT = "2026-12-23T10:03:00Z";
const ISOLATION = {
  id: 300,
  row_version: 4,
  isolation_point: "Breaker",
  applied_by_name: "Omar",
  removed_at: REMOVED_AT,
} as unknown as PermitIsolationRecord;

async function openDialog() {
  render(
    <WorkerInformedDialog isolation={ISOLATION} onOpenChange={vi.fn()} onRecorded={vi.fn()} />,
  );
  fireEvent.click(await screen.findByText("pick"));
}

describe("WorkerInformedDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.listPermitContactMethods.mockResolvedValue([]);
    svc.recordPermitWorkerInformed.mockResolvedValue({ ...ISOLATION, informed_at: REMOVED_AT });
  });
  afterEach(cleanup);

  it("tells the worker now, by the server's clock, when the time is left as shown", async () => {
    await openDialog();
    fireEvent.click(screen.getByRole("button", { name: "informed.submit" }));
    await waitFor(() =>
      expect(svc.recordPermitWorkerInformed).toHaveBeenCalledWith({
        isolation_id: 300,
        expected_row_version: 4,
        method: "TEL",
        informed_at: null,
      }),
    );
    await waitFor(() =>
      expect(notice.noticeClockBehind).toHaveBeenCalledWith(REMOVED_AT, REMOVED_AT, "removal"),
    );
  });

  it("sends the time the person entered", async () => {
    await openDialog();
    fireEvent.change(screen.getByTestId("informed-at"), { target: { value: "2026-12-23T09:15" } });
    fireEvent.click(screen.getByRole("button", { name: "informed.submit" }));
    await waitFor(() =>
      expect(svc.recordPermitWorkerInformed).toHaveBeenCalledWith(
        expect.objectContaining({ informed_at: new Date("2026-12-23T09:15").toISOString() }),
      ),
    );
  });
});
