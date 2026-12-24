import { AlertTriangle, Check, Circle, KeyRound } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import {
  type PasswordRequirements,
  forceChangePassword,
  getPasswordRequirements,
  getSessionInfo,
} from "@/services/auth-service";
import { useSessionStore } from "@/store/session-store";
import { extractIpcValidationDetails } from "@/utils/errors";

import { KNOWN_BLOCKERS } from "../components/SyncStatus";
import { useMobileT } from "../i18n";
import { type UserError, toUserError } from "../lib/user-error";
import { type ServerReach, checkPasswordChangeConnection } from "../services/own-password";
import { OnboardingScreen } from "../ui/OnboardingScreen";
import { ErrorBanner } from "../ui/feedback";
import { Actions, Banner, Button, Hero, Section, TextCell } from "../ui/kit";

type Rule = { key: string; min?: number; met: (password: string) => boolean };

/**
 * The plant's rules, shown while typing. The engine decides (`validate_password_strength`): it counts
 * the length in bytes, so an accented letter counts for more there than here.
 */
function rulesOf(r: PasswordRequirements): Rule[] {
  return [
    { key: "length", min: r.min_length, met: (p) => p.length >= r.min_length },
    ...(r.require_uppercase
      ? [{ key: "uppercase", met: (p: string) => /\p{Uppercase}/u.test(p) }]
      : []),
    ...(r.require_lowercase
      ? [{ key: "lowercase", met: (p: string) => /\p{Lowercase}/u.test(p) }]
      : []),
    ...(r.require_digit ? [{ key: "digit", met: (p: string) => /[0-9]/.test(p) }] : []),
    ...(r.require_special
      ? [{ key: "special", met: (p: string) => /[^\p{Alphabetic}\p{N}]/u.test(p) }]
      : []),
  ];
}

/** The engine's refusals with a sentence of their own here (`setPassword.refused.*`). */
const REFUSALS: Record<string, string> = {
  GATE_AUTH_PASSWORD_UNCHANGED: "unchanged",
  GATE_AUTH_PASSWORD_CHANGE_SIGN_IN_AGAIN: "signInAgain",
};

type Problem =
  | { kind: "text"; key: string }
  | { kind: "error"; error: UserError }
  | { kind: "connection"; reach: Exclude<ServerReach, { state: "reachable" }> };

type Step = "idle" | "connection" | "saving";

/**
 * The technician chooses their own password: at the first sign-in with the temporary one, and after
 * an administrator gave them another. The connection is checked first: until the server has the new
 * password, nothing they do can leave the phone.
 */
export function SetPasswordScreen({
  onSignOut,
  signOutError,
  onNotRequired,
}: {
  onSignOut: () => Promise<void>;
  signOutError: UserError | null;
  /** The change was not made and is no longer asked for: `ChangeNotRequired` says so. */
  onNotRequired: () => void;
}) {
  const { t } = useMobileT();
  const [password, setPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [step, setStep] = useState<Step>("idle");
  const [problem, setProblem] = useState<Problem | null>(null);
  // Until they are read the screen checks nothing itself (no guessed minimum): the engine decides.
  const [requirements, setRequirements] = useState<PasswordRequirements | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPasswordRequirements()
      .then((r) => {
        if (!cancelled) setRequirements(r);
      })
      .catch((err: unknown) => toUserError(err, "password.requirements"));
    return () => {
      cancelled = true;
    };
  }, []);

  // The engine keeps the password without the spaces around it.
  const typed = password.trim();
  const rules = requirements ? rulesOf(requirements) : [];
  const busy = step !== "idle";

  function refused(err: unknown) {
    const codes = extractIpcValidationDetails(err).map((d) => d.code ?? "");
    if (codes.includes("GATE_AUTH_PASSWORD_CHANGE_NOT_REQUIRED")) {
      // Said before the app opens: what was typed is not the password.
      onNotRequired();
      return;
    }
    const known = codes.map((code) => REFUSALS[code]).find(Boolean);
    if (known) setProblem({ kind: "text", key: `setPassword.refused.${known}` });
    else if (codes.some((code) => code.startsWith("GATE_PASSWORD_"))) {
      setProblem({ kind: "text", key: "setPassword.refused.weak" });
    } else setProblem({ kind: "error", error: toUserError(err, "password.change") });
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || typed === "") return;
    setProblem(null);
    if (rules.some((rule) => !rule.met(typed))) {
      setProblem({ kind: "text", key: "setPassword.refused.weak" });
      return;
    }
    if (typed !== repeated.trim()) {
      setProblem({ kind: "text", key: "setPassword.refused.mismatch" });
      return;
    }
    try {
      setStep("connection");
      const reach = await checkPasswordChangeConnection();
      if (reach.state !== "reachable") {
        setProblem({ kind: "connection", reach });
        return;
      }
      setStep("saving");
      useSessionStore.getState().applySessionInfo(await forceChangePassword(typed));
    } catch (err) {
      refused(err);
    } finally {
      setStep("idle");
    }
  }

  return (
    <OnboardingScreen title={t("setPassword.title")} language>
      <Hero
        icon={<KeyRound size={40} strokeWidth={2.2} aria-hidden />}
        title={t("setPassword.title")}
        text={t("setPassword.text")}
      />
      {/* No password manager, as on the sign-in screen. */}
      <form
        className="mf-form-stack"
        autoComplete="off"
        onSubmit={(e) => void onSubmit(e)}
        noValidate
      >
        <div>
          <Section>
            <TextCell
              label={t("setPassword.new")}
              type="password"
              value={password}
              autoComplete="off"
              dir="ltr"
              disabled={busy}
              onChange={(e) => setPassword(e.target.value)}
            />
            <TextCell
              label={t("setPassword.repeat")}
              type="password"
              value={repeated}
              autoComplete="off"
              dir="ltr"
              disabled={busy}
              onChange={(e) => setRepeated(e.target.value)}
            />
          </Section>
          {rules.length > 0 ? (
            <ul className="mf-rules" aria-label={t("setPassword.rulesLabel")}>
              {rules.map((rule) => {
                const met = rule.met(typed);
                const Icon = met ? Check : Circle;
                return (
                  <li key={rule.key} data-met={met}>
                    <Icon size={14} strokeWidth={met ? 3 : 2} aria-hidden />
                    {t(`setPassword.rule.${rule.key}`, { min: rule.min ?? 0 })}
                    <span className="mf-sr-only">
                      {t(met ? "setPassword.ruleMet" : "setPassword.ruleMissing")}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
        {problem ? <ProblemBanner problem={problem} /> : null}
        {signOutError ? <ErrorBanner error={signOutError} /> : null}
        <Actions>
          <Button type="submit" disabled={busy || password === "" || repeated === ""}>
            {step === "idle" ? t("setPassword.submit") : t(`setPassword.step.${step}`)}
          </Button>
          <Button variant="plain" disabled={busy} onClick={() => void onSignOut()}>
            {t("settings.signOut")}
          </Button>
        </Actions>
      </form>
    </OnboardingScreen>
  );
}

/**
 * The change is no longer asked for and was not made: said before the app opens, until the person
 * goes on (`onDone`).
 */
export function ChangeNotRequired({ onDone }: { onDone: () => void }) {
  const { t } = useMobileT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UserError | null>(null);

  async function onContinue() {
    setBusy(true);
    setError(null);
    try {
      useSessionStore.getState().applySessionInfo(await getSessionInfo());
      onDone();
    } catch (err) {
      setError(toUserError(err, "password.session"));
      setBusy(false);
    }
  }

  return (
    <OnboardingScreen title={t("setPassword.title")} language>
      <Hero
        icon={<KeyRound size={40} strokeWidth={2.2} aria-hidden />}
        title={t("setPassword.notChanged")}
        text={t("setPassword.refused.notRequired")}
      />
      {error ? <ErrorBanner error={error} /> : null}
      <Actions>
        <Button disabled={busy} onClick={() => void onContinue()}>
          {t("setPassword.continue")}
        </Button>
      </Actions>
    </OnboardingScreen>
  );
}

function ProblemBanner({ problem }: { problem: Problem }) {
  const { t } = useMobileT();
  if (problem.kind === "error") return <ErrorBanner error={problem.error} />;
  const icon = <AlertTriangle size={22} aria-hidden />;
  if (problem.kind === "text") {
    return (
      <Banner tone="danger" alert icon={icon}>
        {t(problem.key)}
      </Banner>
    );
  }
  const { reach } = problem;
  let why = t(
    reach.state === "offline" ? "errors.serverUnreachable.text" : "errors.serverError.text",
  );
  if (reach.state === "blocked") {
    why = t(`sync.blockers.${KNOWN_BLOCKERS.includes(reach.reason) ? reach.reason : "other"}`);
  }
  return (
    <Banner tone="danger" alert icon={icon} title={t("setPassword.notChanged")}>
      {why}
    </Banner>
  );
}
