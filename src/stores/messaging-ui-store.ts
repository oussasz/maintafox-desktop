import { create } from "zustand";

import {
  type MessageFolder,
  type RecipientOption,
  type RecordCard,
  getUnreadMessageCount,
} from "@/services/messaging-service";

/** The new-message form, kept here so it survives the full-screen toggle and a closed drawer. */
export interface ComposeDraft {
  recipients: RecipientOption[];
  subject: string;
  category: string | null;
  important: boolean;
  body: string;
  links: RecordCard[];
  /** Files still to upload (after a send: only those that failed). */
  files: File[];
  /** Set once the message is sent: a retry only uploads the files again. */
  sent: { threadId: number; messageId: number } | null;
}

export const EMPTY_DRAFT: ComposeDraft = {
  recipients: [],
  subject: "",
  category: null,
  important: false,
  body: "",
  links: [],
  files: [],
  sent: null,
};

/** The Messages button of the top bar: focus returns to it when the drawer closes. */
export const MESSAGES_BUTTON_ID = "messages-button";

/** What the drawer shows in its (single) pane: the list, one conversation, or the composer. */
export type MessagingView = "list" | "thread" | "compose";

export interface MessagingUiState {
  open: boolean;
  fullScreen: boolean;
  view: MessagingView;
  folder: MessageFolder;
  selectedThreadId: number | null;
  /** Bumped after something changed (sent, marked) so the list reloads. */
  listVersion: number;
  unreadCount: number;
  draft: ComposeDraft;
  patchDraft: (patch: Partial<ComposeDraft>) => void;
  clearDraft: () => void;
  /** Back to the initial state (sign-out, another user, lost right). */
  reset: () => void;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  setFullScreen: (v: boolean) => void;
  setFolder: (f: MessageFolder) => void;
  showList: () => void;
  openThread: (id: number) => void;
  openCompose: () => void;
  bumpList: () => void;
  refreshUnread: () => Promise<void>;
  resetUnread: () => void;
}

export const useMessagingUiStore = create<MessagingUiState>((set, get) => ({
  open: false,
  fullScreen: false,
  view: "list",
  folder: "inbox",
  selectedThreadId: null,
  listVersion: 0,
  unreadCount: 0,
  draft: EMPTY_DRAFT,
  patchDraft: (patch) => set((s) => ({ draft: { ...s.draft, ...patch } })),
  clearDraft: () => set({ draft: EMPTY_DRAFT }),
  reset: () =>
    set({
      open: false,
      fullScreen: false,
      view: "list",
      folder: "inbox",
      selectedThreadId: null,
      listVersion: 0,
      unreadCount: 0,
      draft: EMPTY_DRAFT,
    }),
  openDrawer: () => set({ open: true }),
  closeDrawer: () =>
    set((s) => ({
      open: false,
      fullScreen: false,
      view: s.selectedThreadId != null ? "thread" : "list",
    })),
  toggleDrawer: () =>
    set((s) => ({
      open: !s.open,
      fullScreen: s.open ? false : s.fullScreen,
      // A closed drawer never comes back on an unsent composer.
      view:
        s.open && s.view === "compose" ? (s.selectedThreadId != null ? "thread" : "list") : s.view,
    })),
  setFullScreen: (fullScreen) => set({ fullScreen }),
  setFolder: (folder) => set({ folder }),
  showList: () => set({ view: "list", selectedThreadId: null }),
  openThread: (id) => set({ view: "thread", selectedThreadId: id }),
  openCompose: () => set({ view: "compose" }),
  bumpList: () => set((s) => ({ listVersion: s.listVersion + 1 })),
  refreshUnread: async () => {
    try {
      const n = await getUnreadMessageCount();
      const next = typeof n === "number" ? n : 0;
      const { unreadCount, open } = get();
      // New mail while the drawer is open: the list reloads.
      set((s) => ({
        unreadCount: next,
        listVersion: open && next > unreadCount ? s.listVersion + 1 : s.listVersion,
      }));
    } catch {
      /* silent: the badge keeps its last value */
    }
  },
  resetUnread: () => set({ unreadCount: 0 }),
}));
