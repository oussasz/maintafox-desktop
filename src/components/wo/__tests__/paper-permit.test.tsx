// Permits module not in the licence: the paper permit is asked before the work, shown on the order
// and printed (owner decision 2026-12-24).

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PaperPermitLine } from "@/components/wo/PaperPermitLine";
import { usePaperPermitQuestion } from "@/components/wo/PaperPermitQuestion";
import { WoPermitRequirementField } from "@/components/wo/WoPermitRequirementField";
import { permitLockedReasonKey } from "@/components/wo/WoPermitRuleNote";
import { printWoFiche } from "@/components/wo/WoPrintFiche";
import { i18n, initI18n } from "@/i18n/config";
import { invoke } from "@/lib/ipc-invoke";
import { paperPermitQuestion } from "@/lib/paper-permit";
import { useAppToastStore } from "@/store/app-toast-store";
import { useLicenceModulesStore } from "@/stores/licence-modules-store";
import { mockInvoke } from "@/test/mocks/tauri";
import type { WorkOrder } from "@shared/ipc-types";

const getWo = vi.hoisted(() => vi.fn());
vi.mock("@/services/wo-service", async (original) => ({ ...(await original<object>()), getWo }));

const ASKED = {
  code: "VALIDATION_FAILED",
  message: "Validation failed",
  details: [
    {
      code: "PAPER_PERMIT_TO_CONFIRM",
      params: { permit_types: "loto, feu", permit_type_names: "LOTO, Permis de feu atelier" },
      message: "x",
    },
  ],
};
const REFUSED = { code: "VALIDATION_FAILED", message: "no", details: [] };

const order = (overrides: Partial<WorkOrder> = {}) =>
  ({
    id: 9,
    code: "OT-1",
    title: "Ventilateur",
    status_code: "ready",
    created_at: "2026-12-22T14:00:00Z",
    requires_permit: true,
    required_permits: [
      {
        permit_type_code: "loto",
        permit_type_name: "LOTO",
        permit_type_name_ar: null,
        rule_code: "R1",
        primary: true,
        cleared_at: null,
        cleared_by_name: null,
        clear_reason: null,
        live_permit_code: null,
        live_permit_status: null,
        state: "missing",
      },
    ],
    paper_permit: { on_paper: true, confirmed_at: null, confirmed_by_name: null },
    ...overrides,
  }) as unknown as WorkOrder;

/** As a row of the list, which does not carry the permits. */
const listed = () => {
  const row = order();
  delete row.paper_permit;
  return row;
};

const CONFIRMED = {
  on_paper: true,
  confirmed_at: "2026-12-24T09:00:00Z",
  confirmed_by_name: "Nadia",
};

beforeEach(async () => {
  if (!i18n.isInitialized) initI18n();
  await i18n.changeLanguage("fr");
  await i18n.loadNamespaces(["ot", "permits"]);
});
afterEach(() => {
  cleanup();
  document.querySelectorAll("iframe").forEach((frame) => frame.remove());
  mockInvoke.mockReset();
  useLicenceModulesStore.setState({ map: {}, loaded: false });
});

const ORDER_A = { id: 1, code: "OT-A" };
const ORDER_B = { id: 2, code: "OT-B" };

/** A start button whose engine asks for the paper permit until it is confirmed. */
function Start({
  attempt,
  wo = ORDER_A,
}: {
  attempt: (confirmed: boolean) => Promise<string>;
  wo?: { id: number; code: string } | null;
}) {
  const { withPaperPermit, dialog } = usePaperPermitQuestion(wo);
  const [result, setResult] = useState("");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void withPaperPermit(attempt).then(
            (done) => setResult(done ?? "nothing done"),
            () => setResult("refused"),
          )
        }
      >
        start
      </button>
      <output>{result}</output>
      {dialog}
    </>
  );
}

describe("the paper permit question", () => {
  const engine = () =>
    vi.fn(async (confirmed: boolean) => {
      if (!confirmed) throw ASKED;
      return "started";
    });

  it("names the permits, and starts only once the person confirms", async () => {
    const attempt = engine();
    render(<Start attempt={attempt} />);
    fireEvent.click(screen.getByText("start"));
    const question = await screen.findByTestId("paper-permit-question");
    expect(question).toHaveTextContent("Permis de feu atelier");
    expect(question).toHaveTextContent("OT-A");
    expect(question).toHaveTextContent(/signé et valable maintenant/);
    expect(attempt).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Oui, permis en place" }));
    expect(await screen.findByText("started")).toBeInTheDocument();
    expect(attempt.mock.calls).toEqual([[false], [true]]);
  });

  it.each(["Pas encore", "Escape"])("does nothing on %s", async (way) => {
    const attempt = engine();
    render(<Start attempt={attempt} />);
    fireEvent.click(screen.getByText("start"));
    const question = await screen.findByTestId("paper-permit-question");
    if (way === "Escape") fireEvent.keyDown(question, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: way }));
    expect(await screen.findByText("nothing done")).toBeInTheDocument();
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("goes away unconfirmed when another order comes on screen", async () => {
    const attempt = engine();
    const { rerender } = render(<Start attempt={attempt} />);
    fireEvent.click(screen.getByText("start"));
    await screen.findByTestId("paper-permit-question");
    rerender(<Start attempt={attempt} wo={null} />);
    expect(await screen.findByText("nothing done")).toBeInTheDocument();
    rerender(<Start attempt={attempt} wo={ORDER_B} />);
    expect(screen.queryByTestId("paper-permit-question")).toBeNull();
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("asks nothing over another order when the refusal comes back late", async () => {
    let refuse: () => void = () => undefined;
    const attempt = vi.fn(
      () => new Promise<string>((_, reject) => (refuse = () => reject(ASKED as unknown as Error))),
    );
    const { rerender } = render(<Start attempt={attempt} />);
    fireEvent.click(screen.getByText("start"));
    rerender(<Start attempt={attempt} wo={ORDER_B} />);
    act(() => refuse());
    expect(await screen.findByText("nothing done")).toBeInTheDocument();
    expect(screen.queryByTestId("paper-permit-question")).toBeNull();
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("never shows the code of a permit type whose names cannot be told apart", () => {
    const err = {
      details: [
        {
          code: "PAPER_PERMIT_TO_CONFIRM",
          params: { permit_types: "loto", permit_type_names: "Feu, soudage" },
        },
      ],
    };
    expect(paperPermitQuestion(err)).toEqual({ types: [] });
  });

  it("asks nothing for another refusal, nor when the permits module answers", async () => {
    const attempt = vi.fn(async (_confirmed: boolean): Promise<string> => {
      throw REFUSED;
    });
    render(<Start attempt={attempt} />);
    fireEvent.click(screen.getByText("start"));
    expect(await screen.findByText("refused")).toBeInTheDocument();
    expect(screen.queryByTestId("paper-permit-question")).toBeNull();
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("is not announced as an error, where a refusal is", async () => {
    useAppToastStore.setState({ items: [] });
    mockInvoke.mockRejectedValueOnce(ASKED);
    await expect(invoke("start_wo")).rejects.toBe(ASKED);
    expect(useAppToastStore.getState().items).toHaveLength(0);
    mockInvoke.mockRejectedValueOnce(REFUSED);
    await expect(invoke("start_wo")).rejects.toBe(REFUSED);
    expect(useAppToastStore.getState().items).toHaveLength(1);
  });
});

describe("the paper permit on the order", () => {
  it("says what is expected and that nobody confirmed it yet", () => {
    render(<PaperPermitLine wo={order()} />);
    const line = screen.getByTestId("wo-paper-permit");
    expect(line).toHaveTextContent(/Permis papier requis : .*LOTO/);
    expect(line).toHaveTextContent("Pas encore confirmé.");
  });

  it("says who confirmed it, also once the module was bought", () => {
    const { rerender } = render(<PaperPermitLine wo={order({ paper_permit: CONFIRMED })} />);
    expect(screen.getByTestId("wo-paper-permit")).toHaveTextContent(/Confirmé par Nadia le .*2026/);
    rerender(<PaperPermitLine wo={order({ paper_permit: { ...CONFIRMED, on_paper: false } })} />);
    const line = screen.getByTestId("wo-paper-permit");
    expect(line).toHaveTextContent(/Confirmé par Nadia/);
    expect(line).not.toHaveTextContent("Permis papier requis");
  });

  it("shows nothing for a customer who has the permits module", () => {
    const { container } = render(<PaperPermitLine wo={order({ paper_permit: null })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("does not send to a permit issuer nobody can be", () => {
    const ruled = { permit_rule_code: "R1" };
    expect(permitLockedReasonKey(order(ruled))?.key).toBe("permitRule.lockedOnPaper");
    expect(permitLockedReasonKey(order({ ...ruled, paper_permit: null }))?.key).toBe(
      "permitRule.checkboxLocked",
    );
  });

  it("names the box a paper permit only without the module", async () => {
    useLicenceModulesStore.setState({ map: { permits: true }, loaded: true });
    render(<WoPermitRequirementField checked={false} onCheckedChange={vi.fn()} />);
    expect(screen.getByRole("checkbox", { name: /consignation \(LOTO\) requis/ })).toBeVisible();
    act(() => useLicenceModulesStore.setState({ map: { permits: false }, loaded: true }));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Permis papier requis" })).toBeVisible(),
    );
  });
});

describe("the paper permit on the printed sheet", () => {
  const print = async (wo: WorkOrder, stored: WorkOrder = wo) => {
    getWo.mockResolvedValue({ wo: stored, transitions: [] });
    mockInvoke.mockImplementation(async (cmd: string) => (cmd.startsWith("list_") ? [] : null));
    for (const sheet of document.querySelectorAll("iframe")) sheet.remove();
    await printWoFiche(wo, i18n.getFixedT("fr", "ot") as never);
    return document.querySelector("iframe")?.contentDocument?.body.textContent ?? "";
  };

  it("has the line, the confirmation and a space for the number and the signature", async () => {
    const sheet = await print(order({ paper_permit: CONFIRMED }));
    expect(sheet).toMatch(/Permis papier requis : .*LOTO/);
    expect(sheet).toMatch(/Confirmé par Nadia le/);
    expect(sheet).toMatch(/N° du permis : _+\s+Signature : _+/);
  });

  it("reads the order again when it is printed from the list", async () => {
    const sheet = await print(listed(), order({ paper_permit: CONFIRMED }));
    expect(sheet).toMatch(/Confirmé par Nadia le/);
    expect(getWo).toHaveBeenCalledWith(9);
  });

  it("has none of it for a customer who has the permits module", async () => {
    expect(await print(order({ paper_permit: null }))).not.toContain("N° du permis");
    expect(await print(listed(), order({ paper_permit: null }))).not.toContain("N° du permis");
  });
});
