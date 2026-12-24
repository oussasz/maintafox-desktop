// The Start and Resume of the order's detail: the paper permit is confirmed for the order on screen
// only, never for one that was left with its question open.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useWoLifecycleActions } from "@/hooks/use-wo-lifecycle-actions";
import { i18n, initI18n } from "@/i18n/config";
import type { WorkOrder } from "@shared/ipc-types";

vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 5 } }) }));
const service = vi.hoisted(() => ({ startWo: vi.fn(), resumeWo: vi.fn() }));
vi.mock("@/services/wo-service", async (original) => ({
  ...(await original<object>()),
  ...service,
}));

const refreshActiveWo = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/stores/wo-store", () => ({
  useWoStore: (sel: (s: { refreshActiveWo: () => Promise<void> }) => unknown) =>
    sel({ refreshActiveWo }),
}));

const ASKED = {
  details: [{ code: "PAPER_PERMIT_TO_CONFIRM", params: null, message: "x" }],
};
const order = (id: number) => ({ id, code: `OT-${id}`, row_version: 3 }) as unknown as WorkOrder;

function Detail({ wo }: { wo: WorkOrder | null }) {
  const lifecycle = useWoLifecycleActions(wo);
  return (
    <>
      <button type="button" onClick={() => void lifecycle.start()}>
        start
      </button>
      <button type="button" onClick={() => void lifecycle.resume()}>
        resume
      </button>
      {lifecycle.error ? <p role="alert">{lifecycle.error}</p> : null}
      {lifecycle.paperPermitDialog}
    </>
  );
}

beforeEach(async () => {
  if (!i18n.isInitialized) initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["ot", "permits"]);
  refreshActiveWo.mockClear();
  for (const call of Object.values(service)) {
    call.mockReset();
    call.mockImplementation(async (input: { paper_permit_confirmed: boolean }) => {
      if (!input.paper_permit_confirmed) throw ASKED;
    });
  }
});

describe("the paper permit of the order on screen", () => {
  it.each([
    ["start", service.startWo],
    ["resume", service.resumeWo],
  ])("%s: sent as confirmed only after the yes, for that order", async (label, call) => {
    render(<Detail wo={order(1)} />);
    fireEvent.click(screen.getByText(label));
    expect(await screen.findByTestId("paper-permit-question")).toHaveTextContent("OT-1");
    expect(call).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Oui, permis en place" }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    expect(call.mock.calls.map(([i]) => [i.wo_id, i.paper_permit_confirmed])).toEqual([
      [1, false],
      [1, true],
    ]);
  });

  it.each([
    ["start", service.startWo],
    ["resume", service.resumeWo],
  ])(
    "%s refused after the yes: says why and reads the order again for the next try",
    async (label, call) => {
      call.mockReset();
      call.mockRejectedValueOnce(ASKED).mockRejectedValueOnce({
        code: "VALIDATION_FAILED",
        message: "x",
        details: [{ message: "Conflit de version" }],
      });
      render(<Detail wo={order(1)} />);
      fireEvent.click(screen.getByText(label));
      fireEvent.click(await screen.findByRole("button", { name: "Oui, permis en place" }));
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await waitFor(() => expect(refreshActiveWo).toHaveBeenCalledTimes(1));
      expect(call).toHaveBeenCalledTimes(2);
    },
  );

  it("another order opened with the question open is not asked for, nor the first one started", async () => {
    const { rerender } = render(<Detail wo={order(1)} />);
    fireEvent.click(screen.getByText("start"));
    await screen.findByTestId("paper-permit-question");
    rerender(<Detail wo={null} />);
    rerender(<Detail wo={order(2)} />);
    await waitFor(() => expect(screen.queryByTestId("paper-permit-question")).toBeNull());
    expect(service.startWo).toHaveBeenCalledTimes(1);
  });
});
