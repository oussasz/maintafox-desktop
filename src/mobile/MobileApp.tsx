import { useEffect, useRef, useState } from "react";

import { useIdleLock } from "@/hooks/use-idle-lock";
import { useSessionStore } from "@/store/session-store";

import {
  PasswordConfirmationProvider,
  usePasswordConfirmation,
} from "./components/PasswordConfirmation";
import { useSessionPhase } from "./hooks/use-session-phase";
import { useMobileStartup } from "./hooks/use-startup";
import { useMobileT } from "./i18n";
import { ActivationGate } from "./screens/ActivationGate";
import { DeviceSecurityGate } from "./screens/DeviceSecurityScreen";
import { FieldApp } from "./screens/FieldApp";
import { LockScreen } from "./screens/LockScreen";
import { PhoneRemovalGate } from "./screens/PhoneRemovalScreen";
import { SignInScreen } from "./screens/SignInScreen";
import { StartupScreen } from "./screens/StartupScreen";
import { OnboardingScreen } from "./ui/OnboardingScreen";
import { Progress } from "./ui/kit";

/**
 * Reads the session once the plant is joined (one still open goes straight in, a locked one asks
 * for the password), then follows it: real input keeps it open, and a session that locks or ends is
 * covered by the lock screen without closing what the person was doing.
 */
function SessionRoute() {
  const { t } = useMobileT();
  const [checked, setChecked] = useState(false);
  const phase = useSessionPhase();
  useIdleLock();
  // Kept here, not in the app behind the lock: the lock screen warns with it too.
  const session = checked && (phase.kind === "open" || phase.kind === "locked") ? phase.info : null;
  const confirmation = usePasswordConfirmation(
    session === null || session.force_password_change === true ? null : String(session.expires_at),
  );
  // Screens open before the lock stay mounted behind it; a session found locked has none yet.
  const opened = useRef(false);
  if (phase.kind === "open") opened.current = checked;
  if (phase.kind === "signed_out") opened.current = false;

  useEffect(() => {
    let cancelled = false;
    void useSessionStore
      .getState()
      .refresh()
      .then(() => {
        if (!cancelled) setChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!checked) {
    return (
      <OnboardingScreen title={t("signin.title")}>
        <Progress text={t("common.loading")} />
      </OnboardingScreen>
    );
  }
  if (phase.kind === "signed_out") {
    return (
      <SignInScreen
        error={phase.error}
        onSignedIn={(info) => useSessionStore.getState().applySessionInfo(info)}
      />
    );
  }
  return (
    <PasswordConfirmationProvider value={confirmation}>
      {opened.current ? <FieldApp key={phase.info.user_id} session={phase.info} /> : null}
      {phase.kind === "open" ? null : (
        <LockScreen key={phase.kind} person={phase.info} ended={phase.kind === "ended"} />
      )}
    </PasswordConfirmationProvider>
  );
}

/** Engine startup, then a phone removal in progress, then joining the plant, then the session. */
function StartupRoute() {
  const { state, retryProbe } = useMobileStartup();

  if (state.status !== "ready") return <StartupScreen state={state} onRetry={retryProbe} />;
  return (
    <PhoneRemovalGate>
      <ActivationGate>
        <SessionRoute />
      </ActivationGate>
    </PhoneRemovalGate>
  );
}

/**
 * The mobile shell: one screen at a time, in a fixed order. The phone's screen-lock check first
 * (it needs no database, and without a lock the engine cannot open its database at all), then
 * engine startup, then joining the plant, then sign-in, then the field app.
 */
export function MobileApp() {
  return (
    <DeviceSecurityGate>
      <StartupRoute />
    </DeviceSecurityGate>
  );
}
