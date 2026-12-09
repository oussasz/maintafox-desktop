import { create } from "zustand";

import { type MessageFolder, getUnreadMessageCount } from "@/services/messaging-service";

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

export const useMessagingUiStore = create<MessagingUiState>((set) => ({
  open: false,
  fullScreen: false,
  view: "list",
  folder: "inbox",
  selectedThreadId: null,
  listVersion: 0,
  unreadCount: 0,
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
      set({ unreadCount: typeof n === "number" ? n : 0 });
    } catch {
      /* silent: the badge keeps its last value */
    }
  },
  resetUnread: () => set({ unreadCount: 0 }),
}));
