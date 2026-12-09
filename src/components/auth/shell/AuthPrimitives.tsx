import { AlertTriangle, CheckCircle2, Info, Loader2, Monitor, XCircle } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Voyant } from "@/components/ui/status-chip";
import { mfAuth, mfAuthAlert } from "@/design-system/tokens";
import type { Tone } from "@/design-system/tone";
import { cn } from "@/lib/utils";
import { FOLLOW_SYSTEM_LOCALE, useLocaleStore } from "@/stores/locale-store";

/* ── Buttons ────────────────────────────────────────────────────────────────── */

export type AuthButtonVariant = "primary" | "secondary" | "ghost";

const BUTTON_CLASS: Record<AuthButtonVariant, string> = {
  primary: mfAuth.buttonPrimary,
  secondary: mfAuth.buttonSecondary,
  ghost: mfAuth.buttonGhost,
};

export interface AuthButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: AuthButtonVariant;
  /** Shows a spinner, keeps the label, and blocks further clicks. */
  loading?: boolean;
}

/**
 * Authentication-screen button. Primary = logo orange (one per screen), secondary = blue outline,
 * ghost = text action. Focus ring comes from `.mf-auth` (styles/auth.css).
 */
export const AuthButton = forwardRef<HTMLButtonElement, AuthButtonProps>(function AuthButton(
  { variant = "primary", loading = false, disabled, className, children, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(BUTTON_CLASS[variant], className)}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
      {children}
    </button>
  );
});

/* ── Alerts ─────────────────────────────────────────────────────────────────── */

export type AuthAlertTone = "info" | "warning" | "danger" | "success";

const ALERT_ICON: Record<AuthAlertTone, { icon: typeof Info; className: string }> = {
  info: { icon: Info, className: "text-[var(--mfa-blue)]" },
  warning: { icon: AlertTriangle, className: "text-[var(--mfa-orange-dark)]" },
  danger: { icon: XCircle, className: "text-[var(--mfa-danger)]" },
  success: { icon: CheckCircle2, className: "text-[var(--mfa-success)]" },
};

export interface AuthAlertProps {
  tone: AuthAlertTone;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** Overrides the default role (`alert` for warning/danger, `status` for info/success). */
  role?: "alert" | "status";
}

/** Icon + text callout. Warnings and errors are announced to assistive technology immediately. */
export function AuthAlert({ tone, title, children, className, role }: AuthAlertProps) {
  const { icon: Icon, className: iconClass } = ALERT_ICON[tone];
  const resolvedRole = role ?? (tone === "danger" || tone === "warning" ? "alert" : "status");
  return (
    <div
      role={resolvedRole}
      className={cn("flex items-start gap-2.5", mfAuthAlert[tone], className)}
    >
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", iconClass)} aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        {title ? <p className="font-semibold leading-snug">{title}</p> : null}
        {children}
      </div>
    </div>
  );
}

/* ── Language switch ────────────────────────────────────────────────────────── */

/**
 * Compact segmented FR | EN | Windows control. The choice is saved for this PC through the locale
 * store (no sign-in needed) and applies from the first screen on the next start.
 */
export function AuthLocaleSwitch({ className }: { className?: string }) {
  const { activeLocale, supportedLocales, followsSystemLanguage, setLocale } = useLocaleStore();
  const { t } = useTranslation("auth");
  return (
    <div
      role="group"
      aria-label={t("login.language.group")}
      className={cn(
        "inline-flex h-f34 items-center rounded-control border border-surface-border bg-white p-f3 text-xs font-semibold",
        className,
      )}
    >
      {supportedLocales.map((loc) => {
        const active = !followsSystemLanguage && loc === activeLocale;
        return (
          <button
            key={loc}
            type="button"
            aria-pressed={active}
            onClick={() => void setLocale(loc)}
            className={cn(
              "h-full min-w-f34 rounded-control px-3 transition-colors",
              active
                ? "bg-[var(--mfa-blue)] text-white"
                : "text-text-secondary hover:bg-[var(--mfa-blue-tint)] hover:text-text-primary",
            )}
          >
            {loc.toUpperCase()}
          </button>
        );
      })}
      <button
        type="button"
        aria-pressed={followsSystemLanguage}
        title={t("login.language.followWindows")}
        aria-label={t("login.language.followWindows")}
        onClick={() => void setLocale(FOLLOW_SYSTEM_LOCALE)}
        className={cn(
          "inline-flex h-full min-w-f34 items-center justify-center rounded-control px-3 py-1.5 transition-colors",
          followsSystemLanguage
            ? "bg-[var(--mfa-blue)] text-white"
            : "text-text-secondary hover:bg-[var(--mfa-blue-tint)] hover:text-text-primary",
        )}
      >
        <Monitor className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
}

/* ── Status chip ────────────────────────────────────────────────────────────── */

export interface AuthStatusChipProps {
  tone: "ok" | "warn" | "neutral";
  children: ReactNode;
  className?: string;
}

const CHIP_TONE: Record<AuthStatusChipProps["tone"], Tone> = {
  ok: "success",
  warn: "warning",
  neutral: "neutral",
};

/** Connectivity / licence state: a voyant (machine light) followed by the label. */
export function AuthStatusChip({ tone, children, className }: AuthStatusChipProps) {
  return (
    <span
      className={cn(
        "inline-flex h-f21 max-w-full items-center gap-f8 whitespace-nowrap text-xs font-normal text-text-primary",
        className,
      )}
    >
      <Voyant tone={CHIP_TONE[tone]} />
      <span className="truncate">{children}</span>
    </span>
  );
}
