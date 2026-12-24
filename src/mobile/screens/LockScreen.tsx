import { Lock } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useModalLock } from "@/hooks/use-modal-lock";
import { login, unlockSession } from "@/services/auth-service";
import { useSessionStore } from "@/store/session-store";
import type { SessionInfo } from "@shared/ipc-types";

import { useConfirmationState } from "../components/PasswordConfirmation";
import { signOut } from "../hooks/use-session-phase";
import { useMobileT } from "../i18n";
import { useBackBlocked } from "../lib/back-steps";
import { isolatedT } from "../lib/bidi";
import { type UserError, toUserError } from "../lib/user-error";
import { getOwnKeyState } from "../services/own-password";
import { OnboardingScreen } from "../ui/OnboardingScreen";
import { ErrorBanner } from "../ui/feedback";
import { Actions, Banner, Button, Hero, Section, TextCell } from "../ui/kit";

/**
 * Covers the app while the session is locked, or once it has ended while it was in use. The screens
 * stay mounted behind it, so the person is back exactly where they were after the password;
 * meanwhile nothing there can be seen, tapped, focused or closed with Android Back.
 */
export function LockScreen({ person, ended }: { person: SessionInfo; ended: boolean }) {
  const { t } = useMobileT();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UserError | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // Once it took too long, signing out and in again is what is asked: no warning against it.
  const unconfirmed = useConfirmationState() !== "sign_in_again" && waiting;
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useModalLock(root, true);
  useBackBlocked();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    // Enter in the only field submits even with no button to do it; an empty try would count.
    if (busy || leaving || password === "") return;
    setBusy(true);
    setError(null);
    try {
      // An ended session is not unlocked: the same person signs in again.
      const info = ended
        ? (await login({ username: person.username ?? "", password })).session_info
        : await unlockSession(password);
      useSessionStore.getState().applySessionInfo(info);
    } catch (err) {
      setPassword("");
      setError(toUserError(err, "unlock", ended ? "signin" : "password"));
    } finally {
      setBusy(false);
    }
  }

  function onLeave() {
    setLeaving(true);
    // An ended session answers nothing: its sign-out costs nothing more either.
    if (ended) return;
    getOwnKeyState()
      .then((key) => setWaiting(key === "waiting"))
      .catch((err: unknown) => toUserError(err, "password.confirmation"));
  }

  async function onSignOut() {
    setBusy(true);
    setError(null);
    try {
      await signOut();
    } catch (err) {
      setError(toUserError(err, "sign_out"));
    } finally {
      setBusy(false);
    }
  }

  const title = ended ? t("errors.sessionExpired.title") : t("lock.title");
  const name = person.display_name ?? person.username ?? "";

  return createPortal(
    <div
      ref={root}
      className="mf-lock"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <OnboardingScreen title={title}>
        <div id={titleId}>
          <Hero
            icon={<Lock size={40} strokeWidth={2.2} aria-hidden />}
            title={title}
            text={isolatedT(t, "lock.text", { name })}
          />
        </div>
        {/* No password manager, as on the sign-in screen. */}
        <form
          className="mf-form-stack"
          autoComplete="off"
          onSubmit={(e) => void onSubmit(e)}
          noValidate
        >
          <Section>
            <TextCell
              label={t("signin.password")}
              type="password"
              value={password}
              placeholder={t("signin.passwordPlaceholder")}
              autoComplete="off"
              dir="ltr"
              onChange={(e) => setPassword(e.target.value)}
            />
          </Section>
          {error ? <ErrorBanner error={error} /> : null}
          {leaving ? (
            <Banner tone="warning" alert>
              {t("lock.signOutText")}
              {unconfirmed ? ` ${t("confirmation.signOutText")}` : null}
            </Banner>
          ) : null}
          {leaving ? (
            <Actions>
              <Button variant="tinted" disabled={busy} onClick={() => void onSignOut()}>
                {t("settings.signOut")}
              </Button>
              <Button variant="plain" disabled={busy} onClick={() => setLeaving(false)}>
                {t("common.cancel")}
              </Button>
            </Actions>
          ) : (
            <Actions>
              <Button type="submit" disabled={busy || password === ""}>
                {ended
                  ? t(busy ? "signin.submitting" : "signin.submit")
                  : t(busy ? "lock.unlocking" : "lock.unlock")}
              </Button>
              <Button variant="plain" disabled={busy} onClick={onLeave}>
                {t("settings.signOut")}
              </Button>
            </Actions>
          )}
        </form>
      </OnboardingScreen>
    </div>,
    document.body,
  );
}
