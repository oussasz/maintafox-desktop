import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { I18nextProvider } from "react-i18next";

import { useSessionStore } from "@/store/session-store";
import type { SessionInfo } from "@shared/ipc-types";

import { type MobileLanguage, createMobileI18n } from "../i18n";

/** Renders a mobile screen inside its own i18n instance (never the desktop one). */
export function renderMobile(ui: ReactElement, language: MobileLanguage = "fr") {
  const i18n = createMobileI18n(language);
  return { i18n, ...render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>) };
}

/** What the shared session store holds once `userId` has signed in, or signed out (null). */
export function sessionOf(userId: number | null): SessionInfo {
  return {
    is_authenticated: userId !== null,
    is_locked: false,
    user_id: userId,
    display_name: null,
    force_password_change: false,
  } as unknown as SessionInfo;
}

export function signInAs(userId: number | null): void {
  useSessionStore.setState({ info: sessionOf(userId) });
}

/** A dispatch table for the IPC boundary: command name to its answer (or a thrown refusal). */
export type IpcHandlers = Record<string, (args?: Record<string, unknown>) => unknown>;

export function ipcAnswering(handlers: IpcHandlers) {
  return async (cmd: string, args?: unknown): Promise<unknown> => {
    const handler = handlers[cmd];
    if (!handler) throw new Error(`unexpected IPC command in test: ${cmd}`);
    return handler(args as Record<string, unknown> | undefined);
  };
}

/**
 * Finds the element whose whole text is `sentence`, even when parts of it sit in child elements
 * (names isolated in `<bdi>`, `lib/bidi`): the innermost such element only.
 */
export function sentence(text: string) {
  return (_content: string, element: Element | null): boolean =>
    element !== null &&
    element.textContent === text &&
    Array.from(element.children).every((child) => child.textContent !== text);
}

/** The texts of the `<bdi>` isolates inside an element. */
export function isolates(element: Element): string[] {
  return Array.from(element.querySelectorAll("bdi")).map((b) => b.textContent ?? "");
}
