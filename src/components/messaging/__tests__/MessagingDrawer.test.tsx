import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_DRAFT, MESSAGES_BUTTON_ID, useMessagingUiStore } from "@/stores/messaging-ui-store";
import { P } from "@shared/rbac/permissions.generated";

import { MessagingDrawer } from "../MessagingDrawer";

const perms = vi.hoisted(() => ({ allowed: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: (p: string) => perms.allowed.has(p), isLoading: false }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => (o?.["name"] ? `${key}:${o["name"]}` : key),
    i18n: { language: "fr", resolvedLanguage: "fr" },
  }),
}));
vi.mock("@/services/documentation-service", () => ({
  fileToNumberArray: async () => [1, 2, 3],
}));
vi.mock("@/components/sync/MediaFileStatus", () => ({
  useMediaFileStates: () => ({ states: new Map(), refresh: async () => undefined }),
  MediaFileStateBadge: () => null,
}));

const svc = vi.hoisted(() => ({
  listThreads: vi.fn(),
  getThread: vi.fn(),
  markThread: vi.fn(),
  createThread: vi.fn(),
  sendMessage: vi.fn(),
  addParticipants: vi.fn(),
  getUnreadMessageCount: vi.fn(),
  searchRecipients: vi.fn(),
  searchLinkTargets: vi.fn(),
  listMessageCategories: vi.fn(),
  addMessageAttachment: vi.fn(),
  readMessageAttachment: vi.fn(),
}));
vi.mock("@/services/messaging-service", () => ({
  MESSAGE_FOLDERS: ["inbox", "starred", "archived", "sent"],
  ...svc,
}));

const summary = {
  thread_id: 11,
  subject: "Filtre compresseur 2",
  category_code: null,
  category_label: "Demande d'action",
  category_label_en: null,
  is_important: true,
  created_by_name: "Meriem Saidi",
  last_message_at: "2026-12-09T16:05:00Z",
  last_author_name: "Samir Ouali",
  last_author_is_me: false,
  snippet: "Filtre arrivé",
  unread_count: 2,
  is_starred: false,
  is_archived: false,
  is_muted: false,
  has_links: true,
  has_attachments: false,
  participants: [],
};
const detail = {
  thread_id: 11,
  subject: "Filtre compresseur 2",
  category_code: null,
  category_label: null,
  category_label_en: null,
  is_important: true,
  created_by_name: "Meriem Saidi",
  created_at: "2026-12-09T09:00:00Z",
  participants: [{ kind: "user", ref_id: 1, label: "Meriem Saidi", code: null }],
  messages: [
    {
      message_id: 5,
      author_name: "Samir Ouali",
      is_mine: false,
      body: "Ligne 1\nLigne 2",
      sent_at: "2026-12-09T16:05:00Z",
      reply_to: null,
      links: [
        {
          record_kind: "work_orders",
          record_id: 9,
          available: true,
          code: "OT-2026-0398",
          title: "Remplacement filtre",
          status_code: "in_progress",
          status_label: "En exécution",
        },
        {
          record_kind: "equipment",
          record_id: null,
          available: false,
          code: null,
          title: null,
          status_code: null,
          status_label: null,
        },
      ],
      attachments: [],
    },
  ],
  first_unread_message_id: 5,
  is_starred: false,
  is_archived: false,
  is_muted: false,
};

function mount() {
  return render(
    <MemoryRouter>
      <MessagingDrawer />
    </MemoryRouter>,
  );
}

describe("MessagingDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    perms.allowed = new Set([P.MSG_USE]);
    svc.listThreads.mockResolvedValue([summary]);
    svc.getThread.mockResolvedValue(detail);
    svc.markThread.mockResolvedValue(undefined);
    svc.getUnreadMessageCount.mockResolvedValue(0);
    svc.searchRecipients.mockResolvedValue([]);
    svc.searchLinkTargets.mockResolvedValue([]);
    svc.listMessageCategories.mockResolvedValue([]);
    useMessagingUiStore.setState({
      open: true,
      fullScreen: false,
      view: "list",
      folder: "inbox",
      selectedThreadId: null,
      unreadCount: 0,
      draft: EMPTY_DRAFT,
    });
  });

  it("renders nothing while closed", () => {
    useMessagingUiStore.setState({ open: false });
    mount();
    expect(screen.queryByTestId("messaging-drawer")).not.toBeInTheDocument();
  });

  it("lists the conversations of the folder", async () => {
    mount();
    expect(await screen.findByText("Filtre compresseur 2")).toBeInTheDocument();
    expect(svc.listThreads).toHaveBeenCalledWith("inbox", undefined);
    expect(screen.getByText("list.important")).toBeInTheDocument();
  });

  it("opens a conversation and marks it read", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("thread-row"));
    expect(await screen.findByTestId("message-card")).toBeInTheDocument();
    expect(screen.getByText(/Ligne 1/)).toBeInTheDocument();
    expect(screen.getByText("OT-2026-0398")).toBeInTheDocument();
    expect(screen.getByText(/record\.protected/)).toBeInTheDocument();
    await waitFor(() => expect(svc.markThread).toHaveBeenCalledWith(11, "read"));
  });

  it("refuses to send an empty new message and says why", async () => {
    mount();
    fireEvent.click(await screen.findByLabelText("newMessage"));
    fireEvent.click(await screen.findByRole("button", { name: "compose.send" }));
    expect(await screen.findByText("compose.validation.recipients")).toBeInTheDocument();
    expect(screen.getByText("compose.validation.subject")).toBeInTheDocument();
    expect(screen.getByText("compose.validation.body")).toBeInTheDocument();
    expect(svc.createThread).not.toHaveBeenCalled();
  });

  it("closes on Escape unless an open list inside handled it, and gives the focus back", async () => {
    const button = document.createElement("button");
    button.id = MESSAGES_BUTTON_ID;
    document.body.appendChild(button);
    const { rerender } = mount();
    const drawer = await screen.findByTestId("messaging-drawer");
    // Escape already handled by an open list inside (a select, a menu): the drawer stays.
    const handled = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    handled.preventDefault();
    drawer.dispatchEvent(handled);
    expect(useMessagingUiStore.getState().open).toBe(true);

    fireEvent.keyDown(drawer, { key: "Escape" });
    expect(useMessagingUiStore.getState().open).toBe(false);
    rerender(
      <MemoryRouter>
        <MessagingDrawer />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("messaging-drawer")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(button);
    button.remove();
  });

  it("shows nothing without the messaging right", () => {
    perms.allowed = new Set();
    mount();
    expect(screen.queryByTestId("messaging-drawer")).not.toBeInTheDocument();
  });

  it("keeps the draft across the full-screen toggle", async () => {
    mount();
    fireEvent.click(await screen.findByLabelText("newMessage"));
    fireEvent.change(await screen.findByLabelText("compose.subject"), {
      target: { value: "Arrêt four" },
    });
    fireEvent.click(screen.getByLabelText("fullScreen"));
    expect(await screen.findByLabelText("compose.subject")).toHaveValue("Arrêt four");
  });

  it("offers a retry of the attachments that failed after the message was sent", async () => {
    svc.createThread.mockResolvedValue({ thread_id: 11, message_id: 5 });
    svc.searchRecipients.mockResolvedValue([
      { kind: "user", id: 3, label: "Samir Ouali", detail: null, member_count: null },
    ]);
    svc.addMessageAttachment.mockRejectedValueOnce(new Error("boom"));
    svc.addMessageAttachment.mockResolvedValue({});
    useMessagingUiStore.setState({
      view: "compose",
      draft: {
        recipients: [
          { kind: "user", id: 3, label: "Samir Ouali", detail: null, member_count: null },
        ],
        subject: "Objet",
        category: null,
        important: false,
        body: "Corps",
        links: [],
        files: [new File(["abc"], "plan.pdf", { type: "application/pdf" })],
        sent: null,
      },
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "compose.send" }));
    const retry = await screen.findByRole("button", { name: "compose.retryAttachments" });
    expect(svc.createThread).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    await waitFor(() => expect(svc.addMessageAttachment).toHaveBeenCalledTimes(2));
    // No second message is created by the retry.
    expect(svc.createThread).toHaveBeenCalledTimes(1);
  });
});
