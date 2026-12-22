import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SafetyRuleNotice } from "@/components/notifications/SafetyRuleNotice";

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
      <main tabIndex={-1}>
        <SafetyRuleNotice sessionUserId={1} />
      </main>,
    );
    const button = await screen.findByRole("button", { name: "safetyNotice.acknowledge" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByTestId("safety-rule-notice")).toBeNull());
    expect(screen.getByRole("main")).toHaveFocus();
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

  beforeEach(() => svc.getSafetyRuleNotices.mockResolvedValue(many));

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
    expect(list).toHaveClass("max-h-[30vh]", "overflow-y-auto");
    const close = screen.getByRole("button", { name: "safetyNotice.showLess" });
    expect(close).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(close);
    expect(ids()).toEqual([7, 5]);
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
