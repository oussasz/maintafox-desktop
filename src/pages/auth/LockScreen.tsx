import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AuthField } from "@/components/auth/shell/AuthField";
import { AuthAlert, AuthButton } from "@/components/auth/shell/AuthPrimitives";
import { MaintafoxWordmark } from "@/components/branding/MaintafoxWordmark";
import { MaintafoxLoader } from "@/components/ui/maintafox-loader";
import { mfAuth } from "@/design-system/tokens";
import { describeAppError } from "@/lib/app-error";
import { AUTH_UPDATE_IN_PROGRESS, extractIpcErrorCode } from "@/utils/errors";

/**
 * Text shown for a failed unlock: the translated error when the failure carries a code (or is an
 * Error), otherwise the screen's own fallback. Display only — the unlock flow is unchanged. An
 * unlock refused while an update installs says so (AU-109).
 */
function unlockErrorText(err: unknown, fallback: string, updateInProgress: string): string {
  if (extractIpcErrorCode(err) === AUTH_UPDATE_IN_PROGRESS) return updateInProgress;
  const described = describeAppError(err);
  return described.code || err instanceof Error ? described.title : fallback;
}

interface LockScreenProps {
  displayName: string | null;
  onUnlock: (password: string) => Promise<void>;
  onUnlockWithPin?: (pin: string) => Promise<void>;
  onLogout: () => void;
  pinConfigured?: boolean;
}

const MAX_PIN_FAILURES = 3;
const MIN_PIN_LENGTH = 4;
const MAX_PIN_LENGTH = 6;

export function LockScreen({
  displayName,
  onUnlock,
  onUnlockWithPin,
  onLogout,
  pinConfigured = false,
}: LockScreenProps) {
  const { t } = useTranslation("auth");
  const [mode, setMode] = useState<"pin" | "password">(
    pinConfigured && onUnlockWithPin ? "pin" : "password",
  );
  const [password, setPassword] = useState("");
  const [pinValue, setPinValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pinFailures, setPinFailures] = useState(0);
  const pinInputRef = useRef<HTMLInputElement | null>(null);
  const pinSubmitTimerRef = useRef<number | null>(null);

  // Force password mode after too many PIN failures
  const pinDisabled = pinFailures >= MAX_PIN_FAILURES;

  useEffect(() => {
    if (pinDisabled && mode === "pin") {
      setMode("password");
      setError(t("session.pin.tooManyAttempts"));
    }
  }, [pinDisabled, mode, t]);

  // Auto-focus PIN input on mode change
  useEffect(() => {
    if (mode === "pin") {
      setPinValue("");
      setTimeout(() => pinInputRef.current?.focus(), 50);
    }
  }, [mode]);

  useEffect(() => {
    return () => {
      if (pinSubmitTimerRef.current !== null) {
        window.clearTimeout(pinSubmitTimerRef.current);
      }
    };
  }, []);

  // ── PIN submit ───────────────────────────────────────────────────────

  const submitPin = useCallback(
    async (pin: string) => {
      if (!onUnlockWithPin || loading) return;
      if (pin.length < MIN_PIN_LENGTH || pin.length > MAX_PIN_LENGTH) return;

      if (pinSubmitTimerRef.current !== null) {
        window.clearTimeout(pinSubmitTimerRef.current);
        pinSubmitTimerRef.current = null;
      }

      setLoading(true);
      setError(null);
      try {
        await onUnlockWithPin(pin);
      } catch (err) {
        const message = err instanceof Error ? err.message : t("session.pin.invalid");

        // A disabled PIN (server code PIN_DISABLED, plain IPC object or Error) goes straight to
        // password unlock instead of using up the remaining PIN attempts. A refusal while an
        // update installs checked no PIN and uses up none.
        const code = extractIpcErrorCode(err);
        if (code === "PIN_DISABLED") {
          setPinFailures(MAX_PIN_FAILURES);
        } else if (code !== AUTH_UPDATE_IN_PROGRESS) {
          setPinFailures((f) => f + 1);
        }

        setPinValue("");
        pinInputRef.current?.focus();
        setError(unlockErrorText(err, message, t("login.updateInProgress")));
      } finally {
        setLoading(false);
      }
    },
    [onUnlockWithPin, loading, t],
  );

  // ── PIN input handling ──────────────────────────────────────────────────

  useEffect(() => {
    if (mode !== "pin" || !onUnlockWithPin || loading || pinDisabled) return;
    if (pinValue.length < MIN_PIN_LENGTH || pinValue.length > MAX_PIN_LENGTH) return;

    if (pinSubmitTimerRef.current !== null) {
      window.clearTimeout(pinSubmitTimerRef.current);
      pinSubmitTimerRef.current = null;
    }

    if (pinValue.length === MAX_PIN_LENGTH) {
      void submitPin(pinValue);
      return;
    }

    // Debounce auto-submit so users can enter 5-6 digit PINs without
    // prematurely submitting at 4 digits.
    pinSubmitTimerRef.current = window.setTimeout(() => {
      void submitPin(pinValue);
    }, 450);

    return () => {
      if (pinSubmitTimerRef.current !== null) {
        window.clearTimeout(pinSubmitTimerRef.current);
        pinSubmitTimerRef.current = null;
      }
    };
  }, [mode, onUnlockWithPin, loading, pinDisabled, pinValue, submitPin]);

  const handlePinInput = useCallback((value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, MAX_PIN_LENGTH);
    setPinValue(digits);
    setError(null);
  }, []);

  // ── Password submit ─────────────────────────────────────────────────────

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await onUnlock(password);
    } catch (err) {
      setError(
        unlockErrorText(err, t("session.idleLocked.unlockAction"), t("login.updateInProgress")),
      );
      setPassword("");
    } finally {
      setLoading(false);
    }
  };

  // ── Toggle mode ─────────────────────────────────────────────────────────

  const canToggle = pinConfigured && onUnlockWithPin && !pinDisabled;

  return (
    <div className={mfAuth.lockShell}>
      <div className="w-full max-w-sm text-center">
        <div className="mb-f34 flex justify-center">
          <MaintafoxWordmark size="sm" align="center" />
        </div>
        {/* User avatar */}
        <div className="mx-auto mb-f13 flex size-f55 items-center justify-center rounded-full bg-primary text-title font-bold text-white">
          {displayName ? displayName.charAt(0).toUpperCase() : "?"}
        </div>

        <h2 className={mfAuth.title}>{t("session.idleLocked.title")}</h2>
        <p className="mt-f5 text-sm text-text-secondary">{t("session.idleLocked.message")}</p>

        {displayName && (
          <p className="mt-f8 text-sm font-medium text-text-primary">{displayName}</p>
        )}

        {/* PIN mode */}
        {mode === "pin" && (
          <div className="mt-f21 space-y-f13">
            <p className="text-sm text-text-secondary">{t("session.pin.enterPin")}</p>
            <input
              ref={pinInputRef}
              type="text"
              inputMode="numeric"
              pattern="\d*"
              autoComplete="one-time-code"
              maxLength={MAX_PIN_LENGTH}
              value={pinValue}
              onChange={(e) => handlePinInput(e.target.value)}
              disabled={loading || pinDisabled}
              className="sr-only"
              aria-label={t("session.pin.enterPin")}
            />
            <div
              role="button"
              tabIndex={0}
              onClick={() => pinInputRef.current?.focus()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pinInputRef.current?.focus();
                }
              }}
              className="flex justify-center gap-f8"
              aria-label={t("session.pin.enterPin")}
            >
              {Array.from({ length: MAX_PIN_LENGTH }).map((_, i) => (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length visual PIN cells
                  key={`pin-cell-${i}`}
                  className="flex size-f34 items-center justify-center rounded-control border border-[var(--mfa-border-strong)] bg-white text-title font-semibold text-text-primary"
                >
                  {pinValue[i] ? "•" : ""}
                </div>
              ))}
            </div>
            <p className="text-xs text-text-muted">{t("session.pin.hint")}</p>
            {loading && (
              <div className="flex justify-center">
                <MaintafoxLoader size={34} label={t("session.idleLocked.unlocking")} />
              </div>
            )}
          </div>
        )}

        {/* Password mode */}
        {mode === "password" && (
          <form onSubmit={handleSubmit} className="mt-f21 space-y-f13 text-left">
            <AuthField
              id="lock-password"
              label={t("session.idleLocked.unlockPrompt")}
              type="password"
              autoComplete="current-password"
              // biome-ignore lint/a11y/noAutofocus: lock screen must focus password input
              autoFocus
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={loading}
            />

            <AuthButton type="submit" loading={loading} disabled={loading}>
              {loading ? t("session.idleLocked.unlocking") : t("session.idleLocked.unlockAction")}
            </AuthButton>
          </form>
        )}

        {/* Error display */}
        {error && (
          <AuthAlert tone="danger" role="alert" className="mt-f13 text-left">
            {error}
          </AuthAlert>
        )}

        {/* Mode toggle */}
        {canToggle && (
          <AuthButton
            variant="ghost"
            onClick={() => {
              setMode((m) => (m === "pin" ? "password" : "pin"));
              setError(null);
            }}
            className="mt-f13"
          >
            {mode === "pin" ? t("session.pin.usePassword") : t("session.pin.usePin")}
          </AuthButton>
        )}

        {/* Sign out link */}
        <AuthButton
          variant="ghost"
          onClick={onLogout}
          className="mt-f5 text-text-muted hover:text-text-secondary"
        >
          {t("logout.label")}
        </AuthButton>
      </div>
    </div>
  );
}
