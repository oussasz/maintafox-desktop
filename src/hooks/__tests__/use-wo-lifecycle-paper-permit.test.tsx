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

const store = vi.hoisted(() => ({
  refreshActiveWo: vi.fn(async () => {}),
  activeWo: null as { wo: { id: number; row_version: number } } | null,
}));
const { refreshActiveWo } = store;
vi.mock("@/stores/wo-store", () => ({
  useWoStore: Object.assign((sel: (s: typeof store) => unknown) => sel(store), {
    getState: () => store,
  }),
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
  refreshActiveWo.mockReset();
  refreshActiveWo.mockImplementation(async () => {});
  store.activeWo = null;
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

  it("a resume whose check changed the order is confirmed on its new version", async () => {
    store.activeWo = { wo: { id: 1, row_version: 3 } };
    refreshActiveWo.mockImplementation(async () => {
      store.activeWo = { wo: { id: 1, row_version: 4 } };
    });
    render(<Detail wo={order(1)} />);
    fireEvent.click(screen.getByText("resume"));
    fireEvent.click(await screen.findByRole("button", { name: "Oui, permis en place" }));
    await waitFor(() => expect(service.resumeWo).toHaveBeenCalledTimes(2));
    expect(
      service.resumeWo.mock.calls.map(([i]) => [i.expected_row_version, i.paper_permit_confirmed]),
    ).toEqual([
      [3, false],
      [4, true],
    ]);
  });

  it("the yes goes with the version the question was asked on, not one read since", async () => {
    refreshActiveWo.mockImplementation(async () => {
      store.activeWo = { wo: { id: 1, row_version: 4 } };
    });
    render(<Detail wo={order(1)} />);
    fireEvent.click(screen.getByText("resume"));
    const yes = await screen.findByRole("button", { name: "Oui, permis en place" });
    // Read again with the question open: not what the person was asked about.
    store.activeWo = { wo: { id: 1, row_version: 5 } };
    fireEvent.click(yes);
    await waitFor(() => expect(service.resumeWo).toHaveBeenCalledTimes(2));
    expect(
      service.resumeWo.mock.calls.map(([i]) => [i.expected_row_version, i.paper_permit_confirmed]),
    ).toEqual([
      [3, false],
      [4, true],
    ]);
  });

  it.each([
    ["start", service.startWo, 1],
    ["resume", service.resumeWo, 2],
  ])(
    "%s refused after the yes: says why and reads the order again for the next try",
    async (label, call, reads) => {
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
      await waitFor(() => expect(refreshActiveWo).toHaveBeenCalledTimes(reads));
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
