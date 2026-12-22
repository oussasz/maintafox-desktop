import { Lock } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useModalLock } from "@/hooks/use-modal-lock";
import { unlockSession } from "@/services/auth-service";
import { useSessionStore } from "@/store/session-store";

import { signOut } from "../hooks/use-session-phase";
import { useMobileT } from "../i18n";
import { useBackBlocked } from "../lib/back-steps";
import { isolatedT } from "../lib/bidi";
import { type UserError, toUserError } from "../lib/user-error";
import { OnboardingScreen } from "../ui/OnboardingScreen";
import { ErrorBanner } from "../ui/feedback";
import { Actions, Button, Hero, Section, TextCell } from "../ui/kit";

/**
 * Covers the app while the session is locked. The screens stay mounted behind it, so the person is
 * back exactly where they were after the unlock; meanwhile nothing there can be seen, tapped,
 * focused or closed with Android Back.
 */
export function LockScreen({ name }: { name: string }) {
  const { t } = useMobileT();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UserError | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useModalLock(root, true);
  useBackBlocked();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const info = await unlockSession(password);
      useSessionStore.getState().applySessionInfo(info);
    } catch (err) {
      setPassword("");
      setError(toUserError(err, "unlock", "signin"));
    } finally {
      setBusy(false);
    }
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

  return createPortal(
    <div
      ref={root}
      className="mf-lock"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <OnboardingScreen title={t("lock.title")}>
        <div id={titleId}>
          <Hero
            icon={<Lock size={40} strokeWidth={2.2} aria-hidden />}
            title={t("lock.title")}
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
          <Actions>
            <Button type="submit" disabled={busy || password === ""}>
              {busy ? t("lock.unlocking") : t("lock.unlock")}
            </Button>
            <Button variant="plain" disabled={busy} onClick={() => void onSignOut()}>
              {t("settings.signOut")}
            </Button>
          </Actions>
        </form>
      </OnboardingScreen>
    </div>,
    document.body,
  );
}
