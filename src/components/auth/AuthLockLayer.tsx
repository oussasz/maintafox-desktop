import { Lock } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { GlobalStepUpHost } from "@/components/auth/GlobalStepUpHost";
import { OfflineRefusalAlert } from "@/components/auth/OfflineRefusalAlert";
import { ActivationTechnicalDetails } from "@/components/auth/activation/ActivationTechnicalDetails";
import { AuthField } from "@/components/auth/shell/AuthField";
import { AuthAlert, AuthButton } from "@/components/auth/shell/AuthPrimitives";
import { MaintafoxWordmark } from "@/components/branding/MaintafoxWordmark";
import { mfAuth } from "@/design-system/tokens";
import { useModalLock } from "@/hooks/use-modal-lock";
import { useSession } from "@/hooks/use-session";
import { offlineRefusalKey } from "@/lib/offline-refusal";
import { cn } from "@/lib/utils";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { sessionErrorText } from "@/store/session-store";

/**
 * Full-screen lock surface for a lost session (sign in again). A refused permission never opens
 * it: that is one toast with the reason (`ipc-invoke`), the app stays usable.
 *
 * Mount under the main shell so it can cover the workspace without unmounting routes
 * (preserving in-memory form state). The surface is portaled to `<body>` so `useModalLock` can make
 * everything else inert (the app, and every dialog, popover, toast or drawer portal): no click,
 * key or screen reader reaches the app behind it, focus stays in it and returns on close. The
 * global step-up dialog is inert too: it needs a live session, so it never legitimately shows
 * while the session is lost (it closes itself when the session goes, see `GlobalStepUpHost`).
 */
export function AuthLockLayer() {
  return (
    <>
      <AuthLockSurface />
      <GlobalStepUpHost />
    </>
  );
}

function AuthLockSurface() {
  const { t } = useTranslation("auth");
  const navigate = useNavigate();
  const location = useLocation();
  const session = useSession();
  const isOpen = useAuthInterceptorStore((s) => s.isLockOpen);
  const mode = useAuthInterceptorStore((s) => s.mode);
  const lastFailure = useAuthInterceptorStore((s) => s.lastFailure);
  const preInterrupt = useAuthInterceptorStore((s) => s.preInterruptSnapshot);
  const clearLock = useAuthInterceptorStore((s) => s.clear);

  const [password, setPassword] = useState("");
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  useModalLock(surfaceRef, isOpen);

  useEffect(() => {
    if (!isOpen) {
      setPassword("");
    }
  }, [isOpen]);

  // On the full sign-in page or the first-administrator screen, don't keep a global lock on top.
  useEffect(() => {
    if (!isOpen) return;
    if (location.pathname === "/login" || location.pathname === "/admin-setup") {
      clearLock();
    }
  }, [clearLock, isOpen, location.pathname]);

  const title = useMemo(() => {
    if (mode === "session") {
      return t("interceptor.session.title");
    }
    return t("interceptor.generic.title");
  }, [mode, t]);

  const message = useMemo(() => {
    if (mode === "session") {
      return t("interceptor.session.message");
    }
    return t("interceptor.generic.message");
  }, [mode, t]);

  const canTryPasswordResume =
    isOpen && (mode === "session" || mode === "unknown") && !session.info?.is_authenticated;

  useEffect(() => {
    if (!canTryPasswordResume) return;
    const id = window.setTimeout(() => passwordInputRef.current?.focus(), 30);
    return () => window.clearTimeout(id);
  }, [canTryPasswordResume, isOpen]);

  const displayName = preInterrupt?.display_name ?? preInterrupt?.username ?? null;

  const onSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!canTryPasswordResume) return;
      try {
        const username = preInterrupt?.username?.trim();
        if (!username) {
          // We don't have a username to re-auth inline; send the user to the full login flow.
          navigate("/login", { replace: false });
          return;
        }
        await session.login({ username, password });
        clearLock();
      } catch {
        // `useSession` already captures a friendly error string for display.
      }
    },
    [canTryPasswordResume, clearLock, navigate, password, preInterrupt?.username, session],
  );

  if (!isOpen) {
    return null;
  }

  return createPortal(
    <div
      ref={surfaceRef}
      tabIndex={-1}
      data-testid="auth-lock-surface"
      className={cn(
        "pointer-events-auto fixed inset-0 z-[2147483000] outline-none",
        mfAuth.lockShell,
      )}
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-lock-title"
      onPointerDownCapture={(e) => {
        // Keep all pointer interactions trapped inside lock layer while open.
        e.stopPropagation();
      }}
    >
      <div className={mfAuth.card} onPointerDown={(e) => e.stopPropagation()}>
        <div className={mfAuth.cardBrandSeparator}>
          <MaintafoxWordmark size="sm" tone="auth" />
        </div>

        <div className="mb-f13 flex items-start gap-f13">
          <Lock className="mt-f3 size-f21 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0">
            <h1 id="auth-lock-title" className={mfAuth.title}>
              {title}
            </h1>
            <p className={mfAuth.subtitle}>{message}</p>
            {displayName ? (
              <p className="mt-f13 text-sm text-text-primary">
                <span className="text-text-secondary">{t("interceptor.userLabel")}: </span>
                <span className="font-medium">{displayName}</span>
              </p>
            ) : null}
          </div>
        </div>

        {session.error && offlineRefusalKey(session.errorCode) ? (
          <OfflineRefusalAlert code={session.errorCode ?? ""} className="mb-f13" />
        ) : sessionErrorText(session) ? (
          <AuthAlert tone="danger" className="mb-f13">
            <p>{sessionErrorText(session)}</p>
          </AuthAlert>
        ) : null}

        {canTryPasswordResume && preInterrupt?.username ? (
          <form onSubmit={onSubmit} className="space-y-f13">
            <AuthField
              ref={passwordInputRef}
              id="auth-lock-password"
              label={t("login.form.password.label")}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={session.isLoading}
              required
            />
            <AuthButton
              type="submit"
              loading={session.isLoading}
              disabled={session.isLoading || password.trim().length === 0}
            >
              {session.isLoading ? t("login.form.submitting") : t("interceptor.actions.resume")}
            </AuthButton>
          </form>
        ) : null}

        <div className="mt-f13 flex flex-col gap-f8">
          <AuthButton
            variant="secondary"
            onClick={() => {
              // Full login can recover more edge cases; route change is explicit and user-driven.
              clearLock();
              navigate("/login", { replace: false });
            }}
          >
            {t("interceptor.actions.openLogin")}
          </AuthButton>

          <div className="flex items-center justify-between gap-f13 text-xs text-text-muted">
            <Link to="/" className="hover:text-text-secondary" onClick={() => clearLock()}>
              {t("interceptor.actions.backToApp")}
            </Link>
          </div>

          {lastFailure?.command ? (
            <ActivationTechnicalDetails
              summaryLabel={t("interceptor.technicalDetails")}
              rows={[
                { label: t("interceptor.hints.command"), value: lastFailure.command },
                ...(lastFailure.message
                  ? [{ label: t("interceptor.hints.message"), value: lastFailure.message }]
                  : []),
              ]}
            />
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
