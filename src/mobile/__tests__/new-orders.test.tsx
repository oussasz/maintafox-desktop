// What the technician sees of a new work order: the mark in the list, the number on the tab, the
// banner, the question about notifications and the phone's notification while the app is hidden.

import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSessionStore } from "@/store/session-store";
import { mockInvoke } from "@/test/mocks/tauri";
import type { WorkOrder } from "@shared/ipc-types";

import { NOTIFICATION_ASKED_KEY } from "../components/NotificationQuestion";
import { markSeen, recordList, resetNewOrders } from "../lib/new-orders";
import { notifyIfHidden } from "../lib/phone-notify";
import { SAMPLE_WORK_ORDERS } from "../preview/sample-data";
import { FieldApp } from "../screens/FieldApp";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";

import { type IpcHandlers, ipcAnswering, renderMobile, sessionOf } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const ME = 12;
const ORDER = {
  ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
  primary_responsible_id: ME,
};

const NOTIFY = "plugin:notification|notify";
const ALLOWED = "plugin:notification|is_permission_granted";
const ASK = "plugin:notification|request_permission";

function engine(extra: IpcHandlers = {}): IpcHandlers {
  return {
    get_sync_worker_status: () => null,
    list_refused_wo_changes: () => [],
    list_wo: (args) => {
      const late = (args?.["filter"] as { overdue_only?: boolean }).overdue_only;
      return {
        items: late ? [] : [ORDER],
        total: 1,
        hidden_outside_scope: 0,
        hidden_without_site: 0,
      };
    },
    [ALLOWED]: () => true,
    [NOTIFY]: () => null,
    ...extra,
  };
}

function answer(handlers: IpcHandlers) {
  mockInvoke.mockImplementation(ipcAnswering(handlers));
}

const calls = (command: string) => mockInvoke.mock.calls.filter(([cmd]) => cmd === command);

function visibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

/** This phone has already read the list once, without the order. */
function alreadyRead() {
  recordList(ME, []);
}

beforeEach(() => {
  mockInvoke.mockReset();
  localStorage.clear();
  resetNewOrders();
  useSessionStore.setState({ info: null });
  visibility("visible");
});

afterEach(() => {
  visibility("visible");
});

describe("which orders are new", () => {
  it("marks nothing on the first read, then announces an arrival once", () => {
    expect(recordList(ME, ["OT-1"])).toEqual([]);
    expect(recordList(ME, ["OT-1", "OT-2"])).toEqual(["OT-2"]);
    expect(recordList(ME, ["OT-1", "OT-2"])).toEqual([]);
    // Opened, then read again: neither announced nor new.
    markSeen(ME, "OT-2");
    resetNewOrders();
    expect(recordList(ME, ["OT-1", "OT-2"])).toEqual([]);
  });

  it("keeps each person's list apart", () => {
    recordList(ME, []);
    expect(recordList(ME + 1, ["OT-1"])).toEqual([]);
    expect(recordList(ME, ["OT-1"])).toEqual(["OT-1"]);
  });

  it("follows the person, not the row id, when the phone joins the plant again", () => {
    const signedIn = (userId: number, username: string) =>
      useSessionStore.setState({ info: { ...sessionOf(userId), username } });

    signedIn(ME, "karim");
    recordList(ME, ["OT-1"]);
    resetNewOrders();
    // Same person under a new row id: what arrived meanwhile is still announced.
    signedIn(ME + 7, "karim");
    expect(recordList(ME + 7, ["OT-1", "OT-2"])).toEqual(["OT-2"]);
    // Someone else who now has the old row id starts clean.
    resetNewOrders();
    signedIn(ME, "samira");
    expect(recordList(ME, ["OT-3"])).toEqual([]);
  });
});

describe("my work orders", () => {
  it("shows no mark for orders already there on the first read", async () => {
    answer(engine());
    renderMobile(<WorkOrdersScreen userId={ME} name={null} />);
    await screen.findByText(ORDER.title);
    expect(screen.queryByText("Nouveau")).toBeNull();
    expect(screen.queryByText(/Nouveaux ordres de travail/)).toBeNull();
  });

  it("marks an arrived order until it is opened", async () => {
    alreadyRead();
    answer(engine());
    renderMobile(<WorkOrdersScreen userId={ME} name={null} />);
    expect(await screen.findByText("Nouveau")).toBeTruthy();
    expect(screen.getByText("Nouveaux ordres de travail : 1")).toBeTruthy();
    // On screen: the list says it, the phone does not.
    expect(calls(NOTIFY)).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: new RegExp(ORDER.title) }));
    await waitFor(() => {
      expect(recordList(ME, [ORDER.code])).toEqual([]);
    });
    const stored = JSON.parse(localStorage.getItem(`maintafox-mobile:new-orders:#${ME}`) ?? "{}");
    expect(stored.seen).toContain(ORDER.code);
  });

  it("notifies once while the app is hidden, with the code only", async () => {
    visibility("hidden");
    alreadyRead();
    answer(engine());
    renderMobile(<WorkOrdersScreen userId={ME} name={null} />);
    await waitFor(() => expect(calls(NOTIFY)).toHaveLength(1));
    const body = `\u{2068}${ORDER.code}\u{2069}`;
    expect(calls(NOTIFY)[0]?.[1]).toEqual({
      options: { title: "Nouvel ordre de travail", body, largeBody: body },
    });
  });

  it("puts the number on the tab", async () => {
    alreadyRead();
    answer(engine());
    renderMobile(<FieldApp session={{ ...sessionOf(ME) }} />);
    const tab = await screen.findByRole("button", { name: /Mes OT/ });
    await waitFor(() => expect(tab.textContent).toBe("Mes OT1"));
  });
});

describe("the phone notification", () => {
  it("is not sent without the permission", async () => {
    visibility("hidden");
    answer({ [ALLOWED]: () => false });
    await notifyIfHidden("title", "body");
    expect(calls(NOTIFY)).toHaveLength(0);
  });

  it("asks once, says what it cannot do, then asks Android", async () => {
    answer(engine({ [ALLOWED]: () => null, [ASK]: () => "granted" }));
    const first = renderMobile(<WorkOrdersScreen userId={ME} name={null} />);
    expect(await screen.findByText(/application fermée ou verrouillée, rien/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Autoriser" }));
    await waitFor(() => expect(calls(ASK)).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Autoriser" })).toBeNull();
    expect(localStorage.getItem(NOTIFICATION_ASKED_KEY)).toBe("1");

    first.unmount();
    renderMobile(<WorkOrdersScreen userId={ME} name={null} />);
    await screen.findByText(ORDER.title);
    expect(screen.queryByRole("button", { name: "Autoriser" })).toBeNull();
  });

  it("does not ask when Android already allows it", async () => {
    answer(engine());
    renderMobile(<WorkOrdersScreen userId={ME} name={null} />);
    await screen.findByText(ORDER.title);
    expect(screen.queryByRole("button", { name: "Autoriser" })).toBeNull();
  });
});
