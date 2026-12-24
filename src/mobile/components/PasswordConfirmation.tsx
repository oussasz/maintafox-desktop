// After a password change (or a first sign-in) the server must accept the person on this phone
// before anything they do can leave it. It takes a minute at most when connected; this says so
// until it is done, and what to do when it does not come.

import { CloudUpload, KeyRound } from "lucide-react";
import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";

import { useSessionLocked } from "../hooks/use-session-phase";
import { useMobileT } from "../i18n";
import { toUserError } from "../lib/user-error";
import { getOwnKeyState } from "../services/own-password";
import { Banner } from "../ui/kit";

export const CONFIRMATION_POLL_MS = 5_000;
/** The engine stops trying 30 minutes after the password was typed (`ENROL_RETRY_WINDOW`). */
export const CONFIRMATION_WINDOW_MS = 30 * 60_000;

/** `none`: confirmed, or not known. */
export type PasswordConfirmation = "none" | "finishing" | "sign_in_again";

/**
 * Looks until the server accepted the person; does not ask while the session is locked. `session`
 * names the sign-in the engine is trying for (null while the password must be changed): another one
 * starts afresh, an unlock goes on.
 */
export function usePasswordConfirmation(session: string | null): PasswordConfirmation {
  const locked = useSessionLocked();
  const [state, setState] = useState<PasswordConfirmation>("none");
  const watched = useRef<{ session: string; since: number; confirmed: boolean } | null>(null);

  useEffect(() => {
    if (session === null) {
      watched.current = null;
      setState("none");
      return undefined;
    }
    if (locked) {
      // Not asked meanwhile, but the engine's own time runs on.
      const held = watched.current;
      if (held === null || held.session !== session || held.confirmed) return undefined;
      // Looked at again when the phone wakes: timers sleep with it.
      const ends = held.since + CONFIRMATION_WINDOW_MS;
      const check = () => {
        if (Date.now() >= ends) setState("sign_in_again");
      };
      const late = window.setTimeout(check, Math.max(0, ends - Date.now()));
      document.addEventListener("visibilitychange", check);
      return () => {
        window.clearTimeout(late);
        document.removeEventListener("visibilitychange", check);
      };
    }
    if (watched.current?.session !== session) {
      watched.current = { session, since: Date.now(), confirmed: false };
    }
    const watch = watched.current;
    if (watch.confirmed) return undefined;
    let stopped = false;
    let timer: number | undefined;
    async function look() {
      try {
        const key = await getOwnKeyState();
        if (stopped) return;
        if (key === "accepted") {
          watch.confirmed = true;
          setState("none");
          return;
        }
        const late = key === "missing" || Date.now() - watch.since >= CONFIRMATION_WINDOW_MS;
        setState(late ? "sign_in_again" : "finishing");
      } catch (err) {
        // What the last answer said stays shown; the next look may tell more.
        toUserError(err, "password.confirmation");
      }
      if (!stopped) timer = window.setTimeout(() => void look(), CONFIRMATION_POLL_MS);
    }
    void look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [session, locked]);

  return state;
}

const PasswordConfirmationContext = createContext<PasswordConfirmation>("none");

export function PasswordConfirmationProvider({
  value,
  children,
}: {
  value: PasswordConfirmation;
  children: ReactNode;
}) {
  return (
    <PasswordConfirmationContext.Provider value={value}>
      {children}
    </PasswordConfirmationContext.Provider>
  );
}

/** At the top of "my work orders": stay connected, or sign in again when it took too long. */
export function PasswordConfirmationBanner() {
  const { t } = useMobileT();
  const state = useContext(PasswordConfirmationContext);
  if (state === "none") return null;
  const again = state === "sign_in_again";
  const Icon = again ? KeyRound : CloudUpload;
  return (
    <div role="status">
      <Banner
        tone={again ? "warning" : "info"}
        icon={<Icon size={22} aria-hidden />}
        title={t(again ? "confirmation.againTitle" : "confirmation.finishingTitle")}
      >
        {t(again ? "confirmation.againText" : "confirmation.finishingText")}
      </Banner>
    </div>
  );
}

/** What is known of the confirmation, for the screens under the provider. */
export function useConfirmationState(): PasswordConfirmation {
  return useContext(PasswordConfirmationContext);
}

/** Before a sign-out: what waiting costs. Null when nothing is being confirmed. */
export function useSignOutWarning(): string | null {
  const { t } = useMobileT();
  return useContext(PasswordConfirmationContext) === "finishing"
    ? t("confirmation.signOutText")
    : null;
}
