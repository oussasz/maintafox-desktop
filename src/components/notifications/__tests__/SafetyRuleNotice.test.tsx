import { readFileSync } from "node:fs";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SafetyRuleNotice, safetyNoticeRank } from "@/components/notifications/SafetyRuleNotice";
import { MESSAGE_KEYS } from "@/components/notifications/notification-text";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => {
      const vals = Object.entries(o ?? {})
        .filter(([k]) => k !== "defaultValue")
        .map(([k, v]) => `${k}=${String(v)}`);
      return vals.length ? `${key}[${vals.join(",")}]` : key;
    },
    i18n: { language: "en" },
  }),
}));

const svc = vi.hoisted(() => ({
  getSafetyRuleNotices: vi.fn(),
  acknowledgeSafetyRuleNotice: vi.fn(),
}));
vi.mock("@/services/notification-service", () => svc);

const notice = {
  id: 42,
  created_at: "2026-10-20T09:00:00Z",
  title: "Four-eyes lifted",
  body: null,
  message_key: "site_rule_received_on",
  message_params: { site: "Plant A", changed_by: "Admin", changed_at: "2026-10-20T08:00:00Z" },
};

beforeEach(() => {
  vi.clearAllMocks();
  svc.getSafetyRuleNotices.mockResolvedValue([notice]);
  svc.acknowledgeSafetyRuleNotice.mockResolvedValue(undefined);
});

describe("SafetyRuleNotice", () => {
  it("shows the notice after sign-in until it is acknowledged", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    expect(await screen.findByTestId("safety-rule-notice")).toHaveTextContent(
      "messages.site_rule_received_on.title",
    );
    fireEvent.click(screen.getByRole("button", { name: "safetyNotice.acknowledge" }));
    await waitFor(() => expect(svc.acknowledgeSafetyRuleNotice).toHaveBeenCalledWith(42));
    await waitFor(() => expect(screen.queryByTestId("safety-rule-notice")).toBeNull());
  });

  it("shows nothing signed out", () => {
    render(<SafetyRuleNotice sessionUserId={null} />);
    expect(svc.getSafetyRuleNotices).not.toHaveBeenCalled();
    expect(screen.queryByTestId("safety-rule-notices")).toBeNull();
  });

  it("says when the notices cannot be read", async () => {
    svc.getSafetyRuleNotices.mockRejectedValue(new Error("offline"));
    render(<SafetyRuleNotice sessionUserId={1} />);
    expect(await screen.findByTestId("safety-rule-notices-error")).toHaveTextContent(
      "safetyNotice.loadError",
    );
  });

  it("reads the notices again when one is acknowledged from the inbox", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findByTestId("safety-rule-notice");
    svc.getSafetyRuleNotices.mockResolvedValue([]);
    window.dispatchEvent(new Event("maintafox:safety-notice-acknowledged"));
    await waitFor(() => expect(screen.queryByTestId("safety-rule-notice")).toBeNull());
  });

  it("names the notice its button confirms, in one alert region", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    const button = await screen.findByRole("button", { name: "safetyNotice.acknowledge" });
    const described = button.getAttribute("aria-describedby");
    expect(described).toBeTruthy();
    expect(document.getElementById(described ?? "")).toHaveTextContent(
      "messages.site_rule_received_on.title",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("keeps the notice and says why when the acknowledgement is refused", async () => {
    svc.acknowledgeSafetyRuleNotice.mockRejectedValue(new Error("refused"));
    render(<SafetyRuleNotice sessionUserId={1} />);
    fireEvent.click(await screen.findByRole("button", { name: "safetyNotice.acknowledge" }));
    await waitFor(() => expect(svc.acknowledgeSafetyRuleNotice).toHaveBeenCalled());
    expect(screen.getByTestId("safety-rule-notice")).toBeInTheDocument();
  });

  it("shows a single notice whole, with its hint, no count and no list button", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    const box = await screen.findByTestId("safety-rule-notice");
    expect(box).toHaveTextContent("messages.site_rule_received_on.body");
    expect(box).toHaveTextContent("safetyNotice.hint");
    expect(screen.queryByTestId("safety-rule-notices-count")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByTestId("safety-rule-notices")).toHaveAttribute("role", "alert");
  });

  it("after the last acknowledgement the focus goes to the page", async () => {
    render(
      <main>
        <SafetyRuleNotice sessionUserId={1} />
        <p>page text</p>
      </main>,
    );
    const page = screen.getByRole("main");
    expect(page).not.toHaveAttribute("tabindex");
    const button = await screen.findByRole("button", { name: "safetyNotice.acknowledge" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByTestId("safety-rule-notice")).toBeNull());
    expect(page).toHaveFocus();
    // Focusable for that moment only: a click in the page, or leaving it, ends it.
    fireEvent.pointerDown(screen.getByText("page text"));
    expect(page).not.toHaveAttribute("tabindex");
  });

  it("the page is no longer focusable once the focus leaves it", async () => {
    render(
      <main>
        <SafetyRuleNotice sessionUserId={1} />
        <input aria-label="field" />
      </main>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "safetyNotice.acknowledge" }));
    await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
    screen.getByLabelText("field").focus();
    expect(screen.getByRole("main")).not.toHaveAttribute("tabindex");
  });
});

describe("SafetyRuleNotice with many notices", () => {
  const make = (id: number, message_key: string | null, code = `N${id}`) => ({
    id,
    created_at: `2026-12-${String(id).padStart(2, "0")}T09:00:00Z`,
    title: `stored ${code}`,
    body: null,
    message_key,
    message_params: { code, permit_types: "hot_work" },
  });
  // As the backend gives them: oldest first.
  const many = [
    make(1, "pm_concurrent_versions"),
    make(2, "di_safety_alert"),
    make(3, "wo_permit_types_added"),
    make(4, "wo_permit_types_added"),
    make(5, "loto_forced_removal"),
    make(6, "site_rule_received_off"),
    make(7, "key_of_a_later_version"),
  ];
  const ids = () =>
    screen
      .getAllByTestId("safety-rule-notice")
      .map((box) => Number(box.getAttribute("aria-labelledby")?.split("-").at(-1)));
  const ackButton = (id: number) => {
    const box = screen
      .getAllByTestId("safety-rule-notice")
      .find((b) => b.getAttribute("aria-labelledby") === `safety-rule-notice-${id}`);
    if (!box) throw new Error(`notice ${id} not shown`);
    return within(box).getByRole("button", { name: "safetyNotice.acknowledge" });
  };
  const count = () => screen.getByTestId("safety-rule-notices-count").textContent;

  // In braces: vitest would call a returned function (the mock) after each test.
  beforeEach(() => {
    svc.getSafetyRuleNotices.mockResolvedValue(many);
  });

  it("shows the count and the two most serious, danger to people first then the newest", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findAllByTestId("safety-rule-notice");
    // An unknown notice counts as danger: never pushed down.
    expect(ids()).toEqual([7, 5]);
    expect(count()).toBe("safetyNotice.count[count=7]");
    expect(screen.getByTestId("safety-rule-notices")).toHaveAttribute("role", "region");
    // Only the number is announced, not every notice.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("safetyNotice.count[count=7]");
  });

  it("opens every other notice in place, in a list of bounded height, and closes it", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    const toggle = await screen.findByRole("button", { name: "safetyNotice.showOthers[count=5]" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(ids()).toEqual([7, 5, 2, 4, 3, 6, 1]);
    expect(screen.getAllByRole("button", { name: "safetyNotice.acknowledge" })).toHaveLength(7);
    const list = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(list).toHaveClass("max-h-[max(30vh,16rem)]", "overflow-y-auto");
    const close = screen.getByRole("button", { name: "safetyNotice.showLess" });
    expect(close).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(close);
    expect(ids()).toEqual([7, 5]);
    // Closed, the two shown are whole at any window height.
    expect(list).not.toHaveClass("overflow-y-auto");
    expect(list?.className).not.toContain("max-h");
  });

  it("acknowledges one notice only, lowers the count and moves the focus to the next notice", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findAllByTestId("safety-rule-notice");
    const button = ackButton(7);
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(count()).toBe("safetyNotice.count[count=6]"));
    expect(svc.acknowledgeSafetyRuleNotice.mock.calls).toEqual([[7]]);
    // The next one takes its place, focused as a whole: Enter again confirms nothing.
    expect(ids()).toEqual([5, 2]);
    expect(screen.getAllByTestId("safety-rule-notice")[0]).toHaveFocus();
  });

  it("acknowledged one by one down to none, each on its own", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "safetyNotice.showOthers[count=5]" }),
    );
    // The last of the list first: the focus goes to the one before it.
    fireEvent.click(ackButton(1));
    await waitFor(() => expect(count()).toBe("safetyNotice.count[count=6]"));
    expect(screen.getAllByTestId("safety-rule-notice").at(-1)).toHaveFocus();
    for (const id of [6, 3, 4, 2, 5, 7]) {
      fireEvent.click(ackButton(id));
      await waitFor(() => expect(document.getElementById(`safety-rule-notice-${id}`)).toBeNull());
    }
    expect(svc.acknowledgeSafetyRuleNotice.mock.calls.flat()).toEqual([1, 6, 3, 4, 2, 5, 7]);
    expect(screen.queryByTestId("safety-rule-notices")).toBeNull();
  });

  it("ignores the second click of a double click, which would land on the next notice", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findAllByTestId("safety-rule-notice");
    fireEvent.click(ackButton(5), { detail: 2 });
    expect(svc.acknowledgeSafetyRuleNotice).not.toHaveBeenCalled();
  });

  it("ignores a pointer click right after the list moved, and takes it after the delay", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
    try {
      render(<SafetyRuleNotice sessionUserId={1} />);
      await screen.findAllByTestId("safety-rule-notice");
      clock.mockReturnValue(10_000);
      fireEvent.click(ackButton(7), { detail: 1 });
      await waitFor(() => expect(ids()).toEqual([5, 2]));
      // A slow answer: the second click is a new single click, on the notice that moved up.
      clock.mockReturnValue(10_699);
      fireEvent.click(ackButton(5), { detail: 1 });
      expect(svc.acknowledgeSafetyRuleNotice.mock.calls).toEqual([[7]]);
      clock.mockReturnValue(10_700);
      fireEvent.click(ackButton(5), { detail: 1 });
      await waitFor(() => expect(ids()).toEqual([2, 4]));
      // The keyboard (detail 0) has no delay.
      fireEvent.click(ackButton(2), { detail: 0 });
      await waitFor(() => expect(ids()).toEqual([4, 3]));
      expect(svc.acknowledgeSafetyRuleNotice.mock.calls).toEqual([[7], [5], [2]]);
    } finally {
      clock.mockRestore();
    }
  });

  const acknowledgedInInbox = (id: number) =>
    window.dispatchEvent(new CustomEvent("maintafox:safety-notice-acknowledged", { detail: id }));

  it("a failed new read keeps the notices and the count, without the one acknowledged", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findAllByTestId("safety-rule-notice");
    svc.getSafetyRuleNotices.mockRejectedValue(new Error("offline"));
    acknowledgedInInbox(7);
    expect(await screen.findByTestId("safety-rule-notices-error")).toHaveTextContent(
      "safetyNotice.loadError",
    );
    expect(ids()).toEqual([5, 2]);
    expect(count()).toBe("safetyNotice.count[count=6]");
  });

  it("reads again on demand after a failure, and the focus stays in the notices", async () => {
    svc.getSafetyRuleNotices.mockRejectedValue(new Error("offline"));
    render(<SafetyRuleNotice sessionUserId={1} />);
    const retry = await screen.findByRole("button", { name: "safetyNotice.retry" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(svc.getSafetyRuleNotices).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "false"));
    expect(screen.getByTestId("safety-rule-notices-error")).toBeInTheDocument();
    expect(retry).toHaveFocus();
    svc.getSafetyRuleNotices.mockResolvedValue(many);
    fireEvent.click(retry);
    await waitFor(() => expect(count()).toBe("safetyNotice.count[count=7]"));
    expect(screen.queryByTestId("safety-rule-notices-error")).toBeNull();
    expect(screen.getAllByTestId("safety-rule-notice")[0]).toHaveFocus();
  });

  it("a read started before an acknowledgement does not bring the notice back", async () => {
    render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findAllByTestId("safety-rule-notice");
    acknowledgedInInbox(7);
    // The answer still lists it.
    await waitFor(() => expect(svc.getSafetyRuleNotices).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(ids()).toEqual([5, 2]));
  });

  it("keeps nothing of the account before, notices or failure", async () => {
    const { rerender } = render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findAllByTestId("safety-rule-notice");
    svc.getSafetyRuleNotices.mockRejectedValue(new Error("offline"));
    rerender(<SafetyRuleNotice sessionUserId={2} />);
    expect(screen.queryByTestId("safety-rule-notice")).toBeNull();
    await screen.findByTestId("safety-rule-notices-error");
    expect(screen.queryByTestId("safety-rule-notice")).toBeNull();
    rerender(<SafetyRuleNotice sessionUserId={null} />);
    expect(screen.queryByTestId("safety-rule-notices")).toBeNull();
  });

  it("does not take the focus from a field the user went to meanwhile", async () => {
    let done: () => void = () => undefined;
    svc.acknowledgeSafetyRuleNotice.mockReturnValue(
      new Promise<void>((resolve) => {
        done = resolve;
      }),
    );
    render(
      <>
        <SafetyRuleNotice sessionUserId={1} />
        <input aria-label="field" />
      </>,
    );
    await screen.findAllByTestId("safety-rule-notice");
    ackButton(7).focus();
    fireEvent.click(ackButton(7));
    screen.getByLabelText("field").focus();
    done();
    await waitFor(() => expect(count()).toBe("safetyNotice.count[count=6]"));
    expect(screen.getByLabelText("field")).toHaveFocus();
  });

  it("a refused acknowledgement keeps the notice, the count and the focus", async () => {
    svc.acknowledgeSafetyRuleNotice.mockRejectedValue(new Error("refused"));
    render(<SafetyRuleNotice sessionUserId={1} />);
    await screen.findAllByTestId("safety-rule-notice");
    const button = ackButton(7);
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    expect(ids()).toEqual([7, 5]);
    expect(count()).toBe("safetyNotice.count[count=7]");
    expect(button).toHaveFocus();
  });

  it("names the permit type instead of its code", async () => {
    svc.getSafetyRuleNotices.mockResolvedValue([make(3, "wo_permit_types_added")]);
    render(<SafetyRuleNotice sessionUserId={1} />);
    expect(await screen.findByTestId("safety-rule-notice")).toHaveTextContent(
      "permit_types=types.shipped.hot_work",
    );
  });
});

/** Every message key the engine sends in a safety notice category, with its rank here. */
const RANK_BY_KEY: Record<string, 0 | 1 | 2> = {
  di_safety_alert: 0,
  loto_forced_removal: 0,
  wo_permit_rule_missing_on_arrival: 0,
  wo_permit_rule_other_on_arrival: 0,
  permit_suspended_work_held: 0,
  permit_ended_before_start: 0,
  permit_ended_before_start_untimed: 0,
  permit_ended_during_work: 0,
  permit_ended_during_work_untimed: 0,
  permit_suspended_around_start: 0,
  permit_suspended_during_work: 0,
  permit_lock_removal_under_work: 0,
  wo_permit_types_added: 1,
  wo_permit_rule_type_changed: 1,
  site_rule_received_on: 1,
  declarer_rule_received_on: 1,
  self_verification_rule_received_on: 1,
  three_person_received_off: 1,
  admin_grants_to_review: 1,
  grants_from_former_authors: 1,
  password_change_refused: 1,
  password_change_from_older_version: 1,
  account_reenable_refused: 1,
  site_rule_received_off: 2,
  declarer_rule_received_off: 2,
  self_verification_rule_received_off: 2,
  three_person_received_on: 2,
  insp_anomaly_origin_cancelled: 2,
  pm_concurrent_versions: 2,
  pm_duplicate_occurrence: 2,
};

describe("safety notice rank", () => {
  it.each(Object.entries(RANK_BY_KEY))("%s ranks %i", (key, rank) => {
    expect(safetyNoticeRank(key)).toBe(rank);
  });

  it("an unknown or missing key ranks with the danger to people", () => {
    expect(safetyNoticeRank("key_of_a_later_version")).toBe(0);
    expect(safetyNoticeRank(null)).toBe(0);
  });

  it("the list above is what the engine's notice files name", () => {
    const engine = [
      "settings/received_notice.rs",
      "sync/grant_check.rs",
      "sync/credential_check.rs",
      "pm/version_clash.rs",
      "permit/ended_under_work.rs",
    ]
      .map((file) => readFileSync(`src-tauri/src/${file}`, "utf-8"))
      .join("\n");
    // The refused reliability decisions are ordinary notifications, written in the same file.
    const named = MESSAGE_KEYS.filter(
      (key) => engine.includes(`"${key}"`) && !key.startsWith("rel_decision_refused_"),
    );
    expect([...named].sort()).toEqual(Object.keys(RANK_BY_KEY).sort());
  });
});
