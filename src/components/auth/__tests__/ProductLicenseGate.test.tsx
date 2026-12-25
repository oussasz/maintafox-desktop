import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProductLicenseGate } from "@/components/auth/ProductLicenseGate";
import { getAppInfo } from "@/services/app.service";
import { forceChangePassword, getSessionInfo, login, unlockSession } from "@/services/auth-service";
import { getEntitlementSummary, notifyEntitlementsUpdated } from "@/services/entitlement-service";
import {
  applyProductLicenseReconciliation,
  checkProductLicenseKeyEntry,
  claimProductActivation,
  getActivationBootstrapState,
  getProductLicenseDiagnostics,
  getProductLicenseOnboardingState,
  markActivationTenantInitialized,
  previewProductActivation,
  type ProductLicenseOnboardingState,
  reclaimProductActivation,
  refreshProductActivationPolicy,
  removeLegacyProductLicenseKeyCache,
  resetLocalTenantRuntimeData,
  submitProductLicenseKey,
} from "@/services/product-license-service";
import { verifyStepUp } from "@/services/rbac-service";
import { checkForUpdate } from "@/services/updater-service";
import { useAppStore } from "@/store/app-store";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { useUpdaterStore } from "@/stores/updater-store";
import { formatDateTime } from "@/utils/format-date";
import type { SessionInfo } from "@shared/ipc-types";

// One `t` for every render, as react-i18next gives: a new function per render would re-run the
// gate's licence check effect on every render.
vi.mock("react-i18next", () => {
  const t = (key: string, opts?: Record<string, unknown>) => {
    const map: Record<string, string> = {
      "activation.title": "Product activation",
      "activation.subtitle": "Enter the license key",
      "activation.steps.validate": "Validate license",
      "activation.steps.activate": "Activate device",
      "activation.steps.finish": "Finish",
      "activation.validate": "Validate license",
      "activation.validating": "Validating…",
      "activation.keyLabel": "License key",
      "activation.keyPlaceholder": "••••-••••-••••",
      "activation.backToLogin": "← Back to Login",
      "activation.technicalDetails": "Technical details",
      "activation.loading": "Loading activation state…",
      "activation.denied.expiredTitle": "License expired",
      "activation.denied.expiredBody": "License validity window has ended.",
      "activation.denied.revalidate": "Revalidate now",
      "activation.denied.revalidating": "Revalidating…",
      "activation.diag.status": "Status",
      "activation.diag.online": "Online",
      "activation.diag.retryAttempt": "Retry attempt",
      "activation.diag.nextRetry": "Next retry",
      "activation.diag.lastReconciled": "Last reconciled",
      "activation.diag.lastError": "Last error",
      "activation.fields.notSpecified": "—",
      "activation.activateCta": "Activate this device",
      "stepUp.submit": "Confirm identity",
      "stepUp.passwordLabel": "Password",
      "activation.identityNeeded": "Confirm your identity to update this PC's license.",
    };
    return map[key] ?? (typeof opts?.["date"] === "string" ? `${key} ${opts["date"]}` : key);
  };
  const i18n = { language: "en" };
  return { useTranslation: () => ({ t, i18n }) };
});

vi.mock("@/services/updater-service", () => ({
  checkForUpdate: vi.fn(),
  installPendingUpdate: vi.fn(),
  reinstallPreviousVersion: vi.fn(),
  getUpdateJournal: vi.fn().mockResolvedValue(null),
  acknowledgeUpdateNotice: vi.fn(),
}));

vi.mock("@/services/rbac-service", () => ({
  verifyStepUp: vi.fn(),
}));

vi.mock("@/services/auth-service", () => ({
  getSessionInfo: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  unlockSession: vi.fn(),
  unlockSessionWithPin: vi.fn(),
  forceChangePassword: vi.fn(),
  getPasswordRequirements: vi.fn().mockResolvedValue({
    min_length: 8,
    require_uppercase: false,
    require_lowercase: false,
    require_digit: false,
    require_special: false,
  }),
}));

vi.mock("@/services/app.service", () => ({
  getAppInfo: vi.fn(),
}));

vi.mock("@/services/entitlement-service", () => ({
  ENTITLEMENTS_UPDATED_EVENT: "maintafox:entitlements-updated",
  getEntitlementSummary: vi.fn(),
  notifyEntitlementsUpdated: vi.fn(),
}));

vi.mock("@/services/product-license-service", async () => ({
  CLAIM_FALLBACK_TOKEN_ERRORS: new Set(["missing_token", "invalid_token", "token_superseded"]),
  // The real list: which codes are a denial is the logic under test.
  LICENCE_DENIAL_CODES: (
    await vi.importActual<{ LICENCE_DENIAL_CODES: ReadonlySet<string> }>(
      "@/services/product-license-service",
    )
  ).LICENCE_DENIAL_CODES,
  activationRequiresLocalDataReset: (bound: string | null | undefined, claim: string) =>
    !bound?.trim() || bound.trim() !== claim.trim(),
  LICENSE_RECHECK_REQUESTED_EVENT: "maintafox:license-recheck-requested",
  POST_ACTIVATION_LOGIN_HINT_KEY: "maintafox:post-activation-login-hint:v1",
  PRODUCT_LICENSE_DEVICE_FINGERPRINT_STORAGE_KEY: "maintafox:product-license:device-fingerprint:v1",
  applyProductLicenseReconciliation: vi.fn(),
  checkProductLicenseKeyEntry: vi.fn(),
  claimProductActivation: vi.fn(),
  previewProductActivation: vi.fn(),
  markActivationTenantInitialized: vi.fn(),
  reclaimProductActivation: vi.fn(),
  removeLegacyProductLicenseKeyCache: vi.fn(),
  resetLocalTenantRuntimeData: vi.fn(),
  refreshProductActivationPolicy: vi.fn(),
  toUserFacingActivationError: (err: unknown) => ({
    title: "Activation failed",
    message: err instanceof Error ? err.message : String(err),
    referenceCode: "test",
    technicalDetails: err instanceof Error ? err.message : String(err),
  }),
  getActivationBootstrapState: vi.fn(),
  getProductLicenseDiagnostics: vi.fn(),
  getProductLicenseOnboardingState: vi.fn(),
  submitProductLicenseKey: vi.fn(),
}));

const mockedGetAppInfo = vi.mocked(getAppInfo);
const mockedGetProductLicenseOnboardingState = vi.mocked(getProductLicenseOnboardingState);
const mockedGetProductLicenseDiagnostics = vi.mocked(getProductLicenseDiagnostics);
const mockedGetActivationBootstrapState = vi.mocked(getActivationBootstrapState);
const mockedGetEntitlementSummary = vi.mocked(getEntitlementSummary);
const mockedNotifyEntitlementsUpdated = vi.mocked(notifyEntitlementsUpdated);
const mockedRefreshProductActivationPolicy = vi.mocked(refreshProductActivationPolicy);
const mockedApplyProductLicenseReconciliation = vi.mocked(applyProductLicenseReconciliation);
const mockedClaimProductActivation = vi.mocked(claimProductActivation);
const mockedMarkActivationTenantInitialized = vi.mocked(markActivationTenantInitialized);
const mockedReclaimProductActivation = vi.mocked(reclaimProductActivation);
const mockedRemoveLegacyProductLicenseKeyCache = vi.mocked(removeLegacyProductLicenseKeyCache);
const mockedCheckProductLicenseKeyEntry = vi.mocked(checkProductLicenseKeyEntry);
const mockedPreviewProductActivation = vi.mocked(previewProductActivation);
const mockedResetLocalTenantRuntimeData = vi.mocked(resetLocalTenantRuntimeData);
const mockedSubmitProductLicenseKey = vi.mocked(submitProductLicenseKey);
const mockedVerifyStepUp = vi.mocked(verifyStepUp);
const mockedGetSessionInfo = vi.mocked(getSessionInfo);
const mockedLogin = vi.mocked(login);
const mockedForceChangePassword = vi.mocked(forceChangePassword);
const mockedUnlockSession = vi.mocked(unlockSession);

const signedOutSession: SessionInfo = {
  is_authenticated: false,
  is_locked: false,
  user_id: null,
  username: null,
  display_name: null,
  is_admin: null,
  force_password_change: null,
  expires_at: null,
  last_activity_at: null,
  password_expires_in_days: null,
  pin_configured: null,
};
/** An administrator signed in on this PC. */
const adminSession: SessionInfo = {
  is_authenticated: true,
  is_locked: false,
  user_id: 7,
  username: "chef",
  display_name: "Chef",
  is_admin: true,
  force_password_change: false,
  expires_at: null,
  last_activity_at: null,
  password_expires_in_days: null,
  pin_configured: false,
};
const appInfo = {
  version: "1.2.3",
  build_mode: "debug" as const,
  os: "windows",
  arch: "x64",
  app_name: "Maintafox Desktop",
  default_locale: "en-US",
};

function renderWithRouter(ui: ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe("ProductLicenseGate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetActivationBootstrapState.mockResolvedValue({
      has_tenant_admin: true,
      tenant_id: "ten_test",
      plant_join: "sign_in",
      company_display_name: null,
    });
    mockedGetEntitlementSummary.mockResolvedValue({
      envelope_id: "env_test",
      state: "active",
      effective_state: "active",
      tier: "core",
      channel: "stable",
      lineage_version: 1,
      valid_until: null,
      offline_grace_until: null,
      last_verified_at: null,
      capability_map_json: "{}",
      feature_flag_map_json: "{}",
    });
    // No activation token, and no licence key stored in Rust, unless a test says otherwise.
    mockedRefreshProductActivationPolicy.mockResolvedValue({ kind: "no_token" });
    mockedReclaimProductActivation.mockResolvedValue({ kind: "not_activated" });
    useSessionStore.getState().resetForTests();
    useAuthInterceptorStore.getState().forgetSession();
    mockedGetSessionInfo.mockResolvedValue(signedOutSession);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("blocks when onboarding is incomplete (e.g. missing tenant claim)", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: false,
      status: "pending_online_validation",
      pending_online_validation: true,
      tenant_id: null,
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "pending_online_validation",
      pending_online_validation: true,
      reconciliation: { retry_attempt: 0 },
      diagnostics: [],
      has_activation_claim: false,
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByText("Product activation")).toBeInTheDocument();
    expect(screen.queryByText("app content")).not.toBeInTheDocument();
  });

  it("blocks first boot until activation exists", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: false,
      status: "uninitialized",
      pending_online_validation: false,
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "uninitialized",
      pending_online_validation: false,
      reconciliation: {
        retry_attempt: 0,
      },
      diagnostics: [],
      has_activation_claim: false,
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByText("Product activation")).toBeInTheDocument();
    expect(screen.queryByText("app content")).not.toBeInTheDocument();
  });

  it("lets activated devices continue to normal flow", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "active",
      pending_online_validation: false,
      tenant_id: "ten_test",
      last_reconciled_at: new Date().toISOString(),
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "active",
      pending_online_validation: false,
      reconciliation: {
        retry_attempt: 0,
      },
      diagnostics: [],
      has_activation_claim: true,
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByText("app content")).toBeInTheDocument();
    expect(screen.queryByText("Product activation")).not.toBeInTheDocument();
  });

  it("shows the sign-in-again overlay over the app when a session of this run is lost", async () => {
    // Phone walk 2026-12-04: the overlay was mounted only in a branch no state reaches, so a lost
    // session left the shell on screen with no way back but signing out.
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "active",
      pending_online_validation: false,
      tenant_id: "ten_test",
      last_reconciled_at: new Date().toISOString(),
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "active",
      pending_online_validation: false,
      reconciliation: { retry_attempt: 0 },
      diagnostics: [],
      has_activation_claim: true,
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );
    expect(await screen.findByText("app content")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "interceptor.session.title" })).toBeNull();

    act(() => {
      useAuthInterceptorStore.getState().rememberPreInterrupt(adminSession);
      useAuthInterceptorStore.getState().openFromAuthFailure({
        mode: "session",
        failure: { atMs: 1, command: "get_dashboard_layout", code: "AUTH_ERROR", message: "x" },
      });
    });
    expect(
      await screen.findByRole("dialog", { name: "interceptor.session.title" }),
    ).toBeInTheDocument();
  });

  it("keeps degraded offline mode available for activated devices", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "degraded_api_unavailable",
      pending_online_validation: true,
      degraded_reason: "api_down",
      retry_attempt: 2,
      tenant_id: "ten_test",
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "degraded_api_unavailable",
      pending_online_validation: true,
      reconciliation: {
        retry_attempt: 2,
      },
      diagnostics: [],
      has_activation_claim: true,
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByText("app content")).toBeInTheDocument();
  });

  it("shows deny state instead of app when reconciliation denies activation", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "denied_expired",
      pending_online_validation: false,
      deny_message: "License window ended.",
      tenant_id: "ten_test",
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "denied_expired",
      pending_online_validation: false,
      reconciliation: {
        retry_attempt: 1,
      },
      diagnostics: [],
      has_activation_claim: true,
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByText("License expired")).toBeInTheDocument();
    expect(screen.getByText("License window ended.")).toBeInTheDocument();
    expect(screen.queryByText("app content")).not.toBeInTheDocument();
  });

  it("offers the required update on the denied screen while the licence requires one, and only then", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    useAppStore.setState({ appStatus: "ready" });
    vi.mocked(checkForUpdate).mockResolvedValue({
      status: "available",
      available: true,
      current_version: "1.2.3",
      version: "1.3.0",
      notes: null,
      pub_date: null,
      kind: "upgrade",
      mandatory: true,
      mandatory_reason: "forced_update_floor",
      mandatory_message: null,
      notes_en: "EN",
      notes_fr: "FR",
      message: null,
    } as never);
    const forced = {
      complete: true,
      status: "denied_force_update_required",
      pending_online_validation: false,
      deny_message: "Update required.",
      tenant_id: "ten_test",
    };
    mockedGetProductLicenseOnboardingState.mockResolvedValue(forced as never);
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "denied_force_update_required",
      pending_online_validation: false,
      reconciliation: { retry_attempt: 0 },
      diagnostics: [],
      has_activation_claim: true,
    } as never);

    const { unmount } = renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByTestId("forced-update-panel")).toBeInTheDocument();
    // The mandatory offer can be installed from the licence screen; it cannot be postponed.
    expect(
      await screen.findByRole("button", { name: "updates.banner.installNow" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "updates.banner.dismiss" }),
    ).not.toBeInTheDocument();
    // The licence still blocks the app.
    expect(screen.queryByText("app content")).not.toBeInTheDocument();
    expect(screen.getByText("Update required.")).toBeInTheDocument();
    unmount();

    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      ...forced,
      status: "denied_expired",
    } as never);
    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );
    expect(await screen.findByText("License expired")).toBeInTheDocument();
    expect(screen.queryByTestId("forced-update-panel")).not.toBeInTheDocument();
    useUpdaterStore.setState({ lastCheckResult: null, forceRequired: false });
    useAppStore.setState({ appStatus: "loading" });
    vi.mocked(checkForUpdate).mockReset();
  });

  it("does not force-reconcile when entitlement summary fails for missing session", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "active",
      pending_online_validation: false,
      tenant_id: "ten_test",
      // No last_reconciled_at → schedule would be due if we incorrectly force reconcile.
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "active",
      pending_online_validation: false,
      reconciliation: { retry_attempt: 0 },
      diagnostics: [],
      has_activation_claim: true,
    });
    mockedGetEntitlementSummary.mockRejectedValue({
      code: "AUTH_ERROR",
      message: "Not authenticated",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByText("app content")).toBeInTheDocument();

    await waitFor(() => {
      expect(mockedGetEntitlementSummary).toHaveBeenCalled();
    });
    // Allow microtasks / effect settle; must stay quiet (no loop).
    await new Promise((r) => setTimeout(r, 150));

    expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
    expect(mockedGetEntitlementSummary.mock.calls.length).toBeLessThan(5);
  });

  /** Active device due for its scheduled re-validation (never reconciled); the refresh is per test. */
  function setUpDueActiveDevice() {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "active",
      pending_online_validation: false,
      tenant_id: "ten_test",
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "active",
      pending_online_validation: false,
      reconciliation: { retry_attempt: 0 },
      diagnostics: [],
      has_activation_claim: true,
    });
  }

  describe("scheduled licence check without a usable session", () => {
    const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

    async function renderThenWaitForTheSchedule() {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      renderWithRouter(
        <ProductLicenseGate>
          <div>app content</div>
        </ProductLicenseGate>,
      );
      await waitFor(() => {
        expect(mockedGetEntitlementSummary).toHaveBeenCalled();
      });
      // At startup the check still waits for the sign-in.
      expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FIFTEEN_MINUTES_MS);
      });
    }

    it.each([
      { label: "signed out", code: "AUTH_ERROR", message: "Not authenticated" },
      { label: "idle-locked", code: "SESSION_LOCKED", message: "Session locked" },
      {
        label: "on the forced password change",
        code: "PASSWORD_CHANGE_REQUIRED",
        message: "PASSWORD_CHANGE_REQUIRED: change it first",
      },
    ])("runs when due on a PC left $label", async ({ code, message }) => {
      setUpDueActiveDevice();
      mockedGetEntitlementSummary.mockRejectedValue({ code, message });

      await renderThenWaitForTheSchedule();

      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalledTimes(1);
    });

    it("runs when due as soon as a locked PC is back online, without waiting for the interval", async () => {
      setUpDueActiveDevice();
      mockedGetEntitlementSummary.mockRejectedValue({
        code: "SESSION_LOCKED",
        message: "Session locked",
      });
      renderWithRouter(
        <ProductLicenseGate>
          <div>app content</div>
        </ProductLicenseGate>,
      );
      await waitFor(() => {
        expect(mockedGetEntitlementSummary).toHaveBeenCalled();
      });
      await act(async () => {
        window.dispatchEvent(new Event("offline"));
      });
      expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();

      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      await waitFor(() => {
        expect(mockedRefreshProductActivationPolicy).toHaveBeenCalledTimes(1);
      });
    });

    it("retries after a failed check on a locked PC, not before its retry time", async () => {
      setUpDueActiveDevice();
      mockedGetProductLicenseOnboardingState.mockResolvedValue({
        complete: true,
        status: "degraded_api_unavailable",
        pending_online_validation: true,
        next_retry_at: new Date(Date.now() + FIFTEEN_MINUTES_MS + 60_000).toISOString(),
        tenant_id: "ten_test",
      });
      mockedGetEntitlementSummary.mockRejectedValue({
        code: "AUTH_ERROR",
        message: "Not authenticated",
      });

      await renderThenWaitForTheSchedule();
      expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(FIFTEEN_MINUTES_MS);
      });
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalledTimes(1);
    });

    it("stays skipped when the entitlement cannot be read for another reason", async () => {
      setUpDueActiveDevice();
      mockedGetEntitlementSummary.mockRejectedValue({
        code: "DATABASE_ERROR",
        message: "database is locked",
      });

      await renderThenWaitForTheSchedule();

      expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();
    });

    it("never checks again a licence the server denied", async () => {
      setUpDueActiveDevice();
      mockedGetProductLicenseOnboardingState.mockResolvedValue({
        complete: true,
        status: "denied_revoked",
        // A retry would be due: only the denial keeps the check from running.
        pending_online_validation: true,
        deny_message: "Licence withdrawn.",
        tenant_id: "ten_test",
      });
      mockedGetEntitlementSummary.mockRejectedValue({
        code: "SESSION_LOCKED",
        message: "Session locked",
      });
      vi.useFakeTimers({ shouldAdvanceTime: true });
      renderWithRouter(
        <ProductLicenseGate>
          <div>app content</div>
        </ProductLicenseGate>,
      );
      // The state is loaded, so the 15-minute interval runs.
      expect(await screen.findByText("Licence withdrawn.")).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FIFTEEN_MINUTES_MS);
      });
      expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();
    });
  });

  it("shows the licence Rust renewed without recording it again", async () => {
    setUpDueActiveDevice();
    mockedRefreshProductActivationPolicy.mockResolvedValue({
      kind: "refreshed",
      state: {
        complete: true,
        status: "active",
        pending_online_validation: false,
        tenant_id: "ten_test",
        last_reconciled_at: new Date().toISOString(),
      },
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedNotifyEntitlementsUpdated).toHaveBeenCalled();
    });
    expect(mockedRefreshProductActivationPolicy).toHaveBeenCalledWith(appInfo.version);
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
    expect(mockedClaimProductActivation).not.toHaveBeenCalled();
    expect(await screen.findByText("app content")).toBeInTheDocument();
  });

  it("removes the licence key an earlier version cached in the webview", async () => {
    setUpDueActiveDevice();
    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );
    await waitFor(() => {
      expect(mockedRemoveLegacyProductLicenseKeyCache).toHaveBeenCalledTimes(1);
    });
  });

  it("claims again through Rust, with the key stored there, when this PC holds no activation token", async () => {
    setUpDueActiveDevice();
    mockedReclaimProductActivation.mockResolvedValue({
      kind: "reclaimed",
      state: {
        complete: true,
        status: "active",
        pending_online_validation: false,
        tenant_id: "ten_test",
      },
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedReclaimProductActivation).toHaveBeenCalledWith({
        machine_label: expect.any(String),
        app_version: appInfo.version,
      });
    });
    await waitFor(() => {
      expect(mockedNotifyEntitlementsUpdated).toHaveBeenCalled();
    });
    // Rust recorded the claim: nothing is recorded from here, and no key leaves the webview.
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
    expect(mockedClaimProductActivation).not.toHaveBeenCalled();
  });

  it("records a refresh that got no answer as a network error", async () => {
    setUpDueActiveDevice();
    mockedRefreshProductActivationPolicy.mockRejectedValue(
      new Error("Cannot reach the control API"),
    );
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "degraded_api_unavailable",
      pending_online_validation: true,
      tenant_id: "ten_test",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedApplyProductLicenseReconciliation).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "network_error",
          error_code: "network_unreachable",
          error_message: "Cannot reach the control API",
        }),
      );
    });
    expect(mockedClaimProductActivation).not.toHaveBeenCalled();
  });

  it("records a vendor revocation as a denial and never re-claims with the cached key", async () => {
    setUpDueActiveDevice();
    mockedRefreshProductActivationPolicy.mockRejectedValue(
      Object.assign(new Error("Device revoked"), { code: "activation_revoked", status: 403 }),
    );
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "denied_revoked",
      pending_online_validation: false,
      tenant_id: "ten_test",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedApplyProductLicenseReconciliation).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "denied", error_code: "activation_revoked" }),
      );
    });
    expect(mockedClaimProductActivation).not.toHaveBeenCalled();
  });

  it.each([
    { label: "a proxy's 429", status: 429, code: undefined, expected: "http_error" },
    {
      label: "a 400 with an unknown code",
      status: 400,
      code: "invalid_body",
      expected: "http_error",
    },
    {
      label: "a 404 licence not found",
      status: 404,
      code: "license_not_found",
      expected: "http_error",
    },
    { label: "a known denial code", status: 403, code: "license_revoked", expected: "denied" },
  ])(
    "records only the licence server's denial codes as a denial: $label → $expected",
    async ({ status, code, expected }) => {
      setUpDueActiveDevice();
      mockedRefreshProductActivationPolicy.mockRejectedValue(
        Object.assign(new Error("refused"), { status, ...(code ? { code } : {}) }),
      );
      mockedApplyProductLicenseReconciliation.mockResolvedValue({
        complete: true,
        status: expected === "denied" ? "denied_revoked" : "active",
        pending_online_validation: false,
        tenant_id: "ten_test",
      });

      renderWithRouter(
        <ProductLicenseGate>
          <div>app content</div>
        </ProductLicenseGate>,
      );

      await waitFor(() => {
        expect(mockedApplyProductLicenseReconciliation).toHaveBeenCalled();
      });
      const kinds = mockedApplyProductLicenseReconciliation.mock.calls.map((c) => c[0].kind);
      expect(kinds).toEqual([expected]);
      expect(mockedApplyProductLicenseReconciliation).toHaveBeenCalledWith(
        expect.objectContaining({ error_code: code ?? `http_${status}` }),
      );
    },
  );

  it("never records a licence change this PC refused as a network failure", async () => {
    setUpDueActiveDevice();
    // Rust refused to apply the renewed claim (another organisation, signed out).
    mockedRefreshProductActivationPolicy.mockRejectedValue({
      code: "ORG_VALIDATION_FAILED",
      message: "Validation failed",
      details: [
        {
          code: "LICENSE_RECONCILE_ADMIN_REQUIRED",
          message:
            "This licence change needs an administrator: sign in as an administrator, then retry.",
        },
      ],
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalled();
    });
    await new Promise((r) => setTimeout(r, 150));
    // Nothing is recorded: never a "network_error", "http_error" or "denial" because of the
    // refusal, and no fresh claim.
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
    expect(mockedClaimProductActivation).not.toHaveBeenCalled();
  });

  it("tells the licence server the version this PC runs when it refreshes the policy", async () => {
    setUpDueActiveDevice();
    mockedRefreshProductActivationPolicy.mockRejectedValue(
      Object.assign(new Error("Update required"), { code: "force_update_required", status: 403 }),
    );
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "denied_force_update_required",
      pending_online_validation: false,
      tenant_id: "ten_test",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalledWith(appInfo.version);
    });
  });

  it("sends no version, never the placeholder, when the running version cannot be read", async () => {
    setUpDueActiveDevice();
    mockedGetAppInfo.mockRejectedValue(new Error("app info unavailable"));
    mockedRefreshProductActivationPolicy.mockRejectedValue(
      Object.assign(new Error("Update required"), { code: "force_update_required", status: 403 }),
    );
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "denied_force_update_required",
      pending_online_validation: false,
      tenant_id: "ten_test",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalled();
    });
    for (const call of mockedRefreshProductActivationPolicy.mock.calls) {
      expect(call[0]).toBeUndefined();
    }
  });

  it("claims again through Rust when the device token was superseded, and records its failure", async () => {
    setUpDueActiveDevice();
    mockedRefreshProductActivationPolicy.mockRejectedValue(
      Object.assign(new Error("Token superseded"), { code: "token_superseded", status: 401 }),
    );
    mockedReclaimProductActivation.mockRejectedValue(new Error("offline"));
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "degraded_api_unavailable",
      pending_online_validation: true,
      tenant_id: "ten_test",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedApplyProductLicenseReconciliation).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "network_error", error_message: "offline" }),
      );
    });
    expect(mockedReclaimProductActivation).toHaveBeenCalledTimes(1);
    expect(mockedClaimProductActivation).not.toHaveBeenCalled();
  });

  it("records the token failure itself when no licence key is stored to claim again with", async () => {
    setUpDueActiveDevice();
    mockedRefreshProductActivationPolicy.mockRejectedValue(
      Object.assign(new Error("Invalid token"), { code: "invalid_token", status: 401 }),
    );
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "active",
      pending_online_validation: true,
      tenant_id: "ten_test",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedApplyProductLicenseReconciliation).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "http_error", error_code: "invalid_token" }),
      );
    });
    expect(mockedReclaimProductActivation).toHaveBeenCalledTimes(1);
  });

  it("activates through Rust: the claim's token never reaches the webview, and initialisation is retried without it", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: false,
      status: "uninitialized",
      pending_online_validation: false,
      tenant_id: null,
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue(null);
    const terms = { tenant_id: "ten_new", license_id: "lic_new", machine_fingerprint: "fp" };
    mockedPreviewProductActivation.mockResolvedValue(terms);
    mockedCheckProductLicenseKeyEntry.mockResolvedValue(undefined);
    mockedClaimProductActivation.mockResolvedValue({ ...terms, is_initialized: false });
    mockedResetLocalTenantRuntimeData.mockResolvedValue(0);
    mockedSubmitProductLicenseKey.mockResolvedValue(undefined);
    mockedMarkActivationTenantInitialized
      .mockRejectedValueOnce(new Error("initialise later"))
      .mockResolvedValueOnce({ tenant_id: "ten_new", is_initialized: true });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.change(await screen.findByLabelText("License key"), {
      target: { value: "MFX-TEST-KEY-0003" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate license" }));
    fireEvent.click(await screen.findByRole("button", { name: "Activate this device" }));

    fireEvent.click(await screen.findByRole("button", { name: "activation.retryFinalize" }));
    await waitFor(() => {
      expect(mockedMarkActivationTenantInitialized).toHaveBeenCalledTimes(2);
    });
    expect(mockedResetLocalTenantRuntimeData).toHaveBeenCalledTimes(1);
    expect(mockedSubmitProductLicenseKey).toHaveBeenCalledWith({
      key: "MFX-TEST-KEY-0003",
      tenant_id: "ten_new",
      app_version: appInfo.version,
    });
    for (const call of mockedMarkActivationTenantInitialized.mock.calls) {
      expect(call).toEqual([]);
    }
  });

  it("wipes local data for another organisation before the key entry records its claim", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: false,
      status: "uninitialized",
      pending_online_validation: false,
      tenant_id: null,
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue(null);
    const terms = { tenant_id: "ten_new", license_id: "lic_new", machine_fingerprint: "fp" };
    mockedPreviewProductActivation.mockResolvedValue(terms);
    mockedCheckProductLicenseKeyEntry.mockResolvedValue(undefined);
    mockedClaimProductActivation.mockResolvedValue({ ...terms, is_initialized: true });
    mockedResetLocalTenantRuntimeData.mockResolvedValue(0);
    mockedSubmitProductLicenseKey.mockResolvedValue(undefined);

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.change(await screen.findByLabelText("License key"), {
      target: { value: "MFX-TEST-KEY-0004" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate license" }));
    fireEvent.click(await screen.findByRole("button", { name: "Activate this device" }));

    await waitFor(() => {
      expect(mockedSubmitProductLicenseKey).toHaveBeenCalledTimes(1);
    });
    expect(mockedResetLocalTenantRuntimeData).toHaveBeenCalledTimes(1);
    const resetOrder =
      mockedResetLocalTenantRuntimeData.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY;
    const submitOrder =
      mockedSubmitProductLicenseKey.mock.invocationCallOrder[0] ?? Number.NEGATIVE_INFINITY;
    expect(resetOrder).toBeLessThan(submitOrder);
    // Stored as initialised by the claim: nothing to initialise.
    expect(mockedMarkActivationTenantInitialized).not.toHaveBeenCalled();
  });

  it("keeps local data when the key entry is for the organisation already bound here", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: false,
      status: "pending_online_validation",
      pending_online_validation: true,
      tenant_id: "ten_test",
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue(null);
    const terms = { tenant_id: "ten_test", license_id: "lic_test", machine_fingerprint: "fp" };
    mockedPreviewProductActivation.mockResolvedValue(terms);
    mockedCheckProductLicenseKeyEntry.mockResolvedValue(undefined);
    mockedClaimProductActivation.mockResolvedValue({ ...terms, is_initialized: true });
    mockedSubmitProductLicenseKey.mockResolvedValue(undefined);

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.change(await screen.findByLabelText("License key"), {
      target: { value: "MFX-TEST-KEY-0005" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate license" }));
    fireEvent.click(await screen.findByRole("button", { name: "Activate this device" }));

    await waitFor(() => {
      expect(mockedSubmitProductLicenseKey).toHaveBeenCalledWith({
        key: "MFX-TEST-KEY-0005",
        tenant_id: "ten_test",
        app_version: appInfo.version,
      });
    });
    expect(mockedResetLocalTenantRuntimeData).not.toHaveBeenCalled();
  });

  it("forgets the typed key when the user goes back from the licence shown for it", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: false,
      status: "uninitialized",
      pending_online_validation: false,
      tenant_id: null,
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue(null);
    mockedPreviewProductActivation.mockResolvedValue({
      tenant_id: "ten_new",
      license_id: "lic_new",
      machine_fingerprint: "fp",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.change(await screen.findByLabelText("License key"), {
      target: { value: "MFX-TEST-KEY-0006" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate license" }));
    fireEvent.click(await screen.findByRole("button", { name: "activation.changeKey" }));

    expect(await screen.findByLabelText("License key")).toHaveValue("");
  });

  it("stops before taking a device slot or wiping local data when this PC would refuse the licence", async () => {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: false,
      status: "pending_online_validation",
      pending_online_validation: true,
      tenant_id: "ten_test",
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "pending_online_validation",
      pending_online_validation: true,
      reconciliation: { retry_attempt: 0 },
      diagnostics: [],
      has_activation_claim: false,
    });
    mockedPreviewProductActivation.mockResolvedValue({
      tenant_id: "ten_other",
      license_id: "lic_other",
      machine_fingerprint: "fp",
    });
    mockedCheckProductLicenseKeyEntry.mockRejectedValue({
      code: "ORG_VALIDATION_FAILED",
      message: "Validation failed",
      details: [
        {
          code: "LICENSE_RECONCILE_ADMIN_REQUIRED",
          message:
            "This licence change needs an administrator: sign in as an administrator, then retry.",
        },
      ],
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.change(await screen.findByLabelText("License key"), {
      target: { value: "MFX-TEST-KEY-0002" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate license" }));
    fireEvent.click(await screen.findByRole("button", { name: "Activate this device" }));

    // The refusal is shown as a warning (the coded "needs an administrator"), never as a failure.
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Activation failed")).not.toBeInTheDocument();
    expect(mockedCheckProductLicenseKeyEntry).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_id: "ten_other", license_id: "lic_other" }),
    );
    expect(mockedClaimProductActivation).not.toHaveBeenCalled();
    expect(mockedResetLocalTenantRuntimeData).not.toHaveBeenCalled();
    expect(mockedSubmitProductLicenseKey).not.toHaveBeenCalled();
  });
  /** A denied licence (expired), signed in, with a renewal waiting on the control plane. */
  function setUpDeniedDeviceWithRenewal() {
    mockedGetAppInfo.mockResolvedValue(appInfo);
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "denied_expired",
      pending_online_validation: false,
      deny_message: "License window ended.",
      tenant_id: "ten_test",
    });
    mockedGetProductLicenseDiagnostics.mockResolvedValue({
      status: "denied_expired",
      pending_online_validation: false,
      reconciliation: { retry_attempt: 1 },
      diagnostics: [],
      has_activation_claim: true,
    });
  }

  it("lets a signed-in administrator confirm their identity on the denied screen, then applies the renewal", async () => {
    setUpDeniedDeviceWithRenewal();
    const stepUpRequired = { code: "STEP_UP_REQUIRED", message: "Step-up required" };
    let verified = false;
    mockedVerifyStepUp.mockImplementation(async () => {
      verified = true;
      return { success: true, expires_at: new Date(Date.now() + 5 * 60_000).toISOString() };
    });
    let applied = false;
    const activeState = {
      complete: true,
      status: "active" as const,
      pending_online_validation: false,
      tenant_id: "ten_test",
      last_reconciled_at: new Date().toISOString(),
    };
    // Rust refuses to apply the renewal until the identity is confirmed, then records it.
    mockedRefreshProductActivationPolicy.mockImplementation(async () => {
      if (!verified) throw stepUpRequired;
      applied = true;
      return { kind: "refreshed", state: activeState };
    });
    // What this PC reports once the renewal is stored.
    mockedGetProductLicenseOnboardingState.mockImplementation(async () =>
      applied
        ? activeState
        : {
            complete: true,
            status: "denied_expired",
            pending_online_validation: false,
            deny_message: "License window ended.",
            tenant_id: "ten_test",
          },
    );

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Revalidate now" }));
    // The refusal is shown on the denied screen, with the identity check it asks for.
    fireEvent.click(await screen.findByRole("button", { name: "Confirm identity" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Password"), {
      target: { value: "not-a-real-password" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm identity" }));

    // The dialog verifies and closes, then the gate runs the refresh again, which Rust applies.
    expect(await screen.findByText("app content")).toBeInTheDocument();
    expect(mockedVerifyStepUp).toHaveBeenCalledWith("not-a-real-password");
    // Once refused, then again from the identity check (`withStepUp` tries before asking).
    expect(mockedRefreshProductActivationPolicy.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const call of mockedRefreshProductActivationPolicy.mock.calls) {
      expect(call[0]).toBe(appInfo.version);
    }
    // Rust recorded the renewal: the webview records nothing itself.
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
    expect(screen.queryByText("License expired")).not.toBeInTheDocument();
  });

  it("shows the coded refusal on the denied screen without an identity check when nobody may administer", async () => {
    setUpDeniedDeviceWithRenewal();
    mockedRefreshProductActivationPolicy.mockRejectedValue({
      code: "ORG_VALIDATION_FAILED",
      message: "Validation failed",
      details: [
        {
          code: "LICENSE_EXTENSION_ADMIN_REQUIRED",
          message:
            "This licence update extends the licence terms or lifts a denial: sign in as an administrator.",
        },
      ],
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Revalidate now" }));
    await waitFor(() => {
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalled();
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("License expired")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm identity" })).not.toBeInTheDocument();
    // A refusal is never recorded as a failure or a denial.
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
  });

  /**
   * What this PC answers to the renewal: a session that must change its password, or that is
   * idle-locked, counts as signed out (coded refusal, no identity check); a signed-in administrator
   * must confirm their identity; then it is applied.
   */
  function renewalAnsweredAsThisPc(sessionUsable: () => boolean) {
    const activeState = {
      complete: true,
      status: "active" as const,
      pending_online_validation: false,
      tenant_id: "ten_test",
      last_reconciled_at: new Date().toISOString(),
    };
    let verified = false;
    let applied = false;
    mockedVerifyStepUp.mockImplementation(async () => {
      verified = true;
      return { success: true, expires_at: new Date(Date.now() + 5 * 60_000).toISOString() };
    });
    // Rust answers the refresh as this PC would: refused, then applied.
    mockedRefreshProductActivationPolicy.mockImplementation(async () => {
      if (!sessionUsable()) {
        throw {
          code: "ORG_VALIDATION_FAILED",
          message: "Validation failed",
          details: [
            {
              code: "LICENSE_EXTENSION_ADMIN_REQUIRED",
              message:
                "This licence update extends the licence terms: sign in as an administrator.",
            },
          ],
        };
      }
      if (!verified) throw { code: "STEP_UP_REQUIRED", message: "Step-up required" };
      applied = true;
      return { kind: "refreshed" as const, state: activeState };
    });
    mockedGetProductLicenseOnboardingState.mockImplementation(async () =>
      applied
        ? activeState
        : {
            complete: true,
            status: "denied_expired",
            pending_online_validation: false,
            deny_message: "License window ended.",
            tenant_id: "ten_test",
          },
    );
  }

  async function confirmIdentityAndExpectTheRenewal() {
    fireEvent.click(await screen.findByRole("button", { name: "Confirm identity" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Password"), {
      target: { value: "not-a-real-password" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm identity" }));
    expect(await screen.findByText("app content")).toBeInTheDocument();
    // The renewal was applied by the refresh run again after the identity check, in Rust.
    expect(mockedRefreshProductActivationPolicy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
  }

  it("lets an administrator whose password must change sign in, change it, confirm identity and apply the renewal while denied", async () => {
    setUpDeniedDeviceWithRenewal();
    let passwordChanged = false;
    renewalAnsweredAsThisPc(() => passwordChanged);
    mockedLogin.mockResolvedValue({
      session_info: { ...adminSession, force_password_change: true },
    });
    mockedForceChangePassword.mockImplementation(async () => {
      passwordChanged = true;
      return adminSession;
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );
    expect(await screen.findByText("License expired")).toBeInTheDocument();

    // Sign-in (the login screen's call): the password has expired, so it must be changed first.
    await act(async () => {
      await useSessionStore.getState().login({ username: "chef", password: "not-a-real-password" });
    });
    fireEvent.change(await screen.findByLabelText("session.forcePasswordChange.newPassword"), {
      target: { value: "not-a-real-new-password" },
    });
    fireEvent.change(screen.getByLabelText("session.forcePasswordChange.confirmPassword"), {
      target: { value: "not-a-real-new-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "session.forcePasswordChange.submit" }));

    // Back on the denied screen, the licence check ran again and asks for the identity check.
    expect(await screen.findByText("License expired")).toBeInTheDocument();
    expect(mockedForceChangePassword).toHaveBeenCalledWith("not-a-real-new-password");
    await confirmIdentityAndExpectTheRenewal();
  });

  it("lets an administrator whose session was idle-locked unlock it, confirm identity and apply the renewal while denied", async () => {
    setUpDeniedDeviceWithRenewal();
    let locked = true;
    renewalAnsweredAsThisPc(() => !locked);
    // Signed in earlier; the session has since been idle-locked on this PC.
    mockedGetSessionInfo.mockResolvedValueOnce(adminSession);
    mockedGetSessionInfo.mockResolvedValue({
      ...adminSession,
      is_authenticated: false,
      is_locked: true,
    });
    mockedUnlockSession.mockImplementation(async () => {
      locked = false;
      mockedGetSessionInfo.mockResolvedValue(adminSession);
      return adminSession;
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );
    await waitFor(() => {
      expect(useSessionStore.getState().info?.is_authenticated).toBe(true);
    });

    // Refused as signed out: the gate reads the session again and offers the unlock screen.
    fireEvent.click(await screen.findByRole("button", { name: "Revalidate now" }));
    fireEvent.change(await screen.findByLabelText("session.idleLocked.unlockPrompt"), {
      target: { value: "not-a-real-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "session.idleLocked.unlockAction" }));

    expect(await screen.findByText("License expired")).toBeInTheDocument();
    expect(mockedUnlockSession).toHaveBeenCalledWith("not-a-real-password");
    await confirmIdentityAndExpectTheRenewal();
  });

  function refusedUpdateLastAppliedHoursAgo(code: string, hours: number) {
    setUpDueActiveDevice();
    mockedGetProductLicenseOnboardingState.mockResolvedValue({
      complete: true,
      status: "active",
      pending_online_validation: false,
      tenant_id: "ten_test",
      last_reconciled_at: new Date(Date.now() - hours * 3_600_000).toISOString(),
    });
    mockedGetSessionInfo.mockResolvedValue(adminSession);
    mockedRefreshProductActivationPolicy.mockRejectedValue({
      code: "ORG_VALIDATION_FAILED",
      message: "Validation failed",
      details: [{ code, message: "This licence update was refused on this PC." }],
    });
    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );
  }

  it("stays quiet about a refused licence update while the licence was applied recently", async () => {
    refusedUpdateLastAppliedHoursAgo("LICENSE_EXTENSION_ADMIN_REQUIRED", 2);

    await waitFor(() => {
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalled();
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.getByText("app content")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    "LICENSE_EXTENSION_ADMIN_REQUIRED",
    "LICENSE_RECONCILE_ADMIN_REQUIRED",
    "LICENSE_CLAIM_INVALID",
  ])(
    "tells whoever is signed in when a refused licence update has waited over a day (%s)",
    async (code) => {
      refusedUpdateLastAppliedHoursAgo(code, 25);

      expect(await screen.findByRole("alert")).toBeInTheDocument();
      expect(screen.getByText("app content")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Confirm identity" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "session.singleAdministrator.dismiss" }));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
    },
  );

  it("tells the next person again after someone hid the waiting licence update", async () => {
    refusedUpdateLastAppliedHoursAgo("LICENSE_EXTENSION_ADMIN_REQUIRED", 25);
    await screen.findByRole("alert");
    await waitFor(() => {
      expect(useSessionStore.getState().info?.user_id).toBe(adminSession.user_id);
    });
    fireEvent.click(screen.getByRole("button", { name: "session.singleAdministrator.dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    act(() => {
      useSessionStore.setState({
        info: { ...adminSession, user_id: (adminSession.user_id ?? 0) + 1 },
      });
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  // A background check needing the administrator's identity: offered in the app, never recorded as
  // an unreachable server (that stops sync), and still offered after the password dialog is closed.
  it("offers the identity check in the open app, and keeps offering it when it is closed", async () => {
    setUpDueActiveDevice();
    mockedGetSessionInfo.mockResolvedValue(adminSession);
    mockedRefreshProductActivationPolicy.mockRejectedValue({
      code: "STEP_UP_REQUIRED",
      message: "Step-up required",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    const confirm = await screen.findByRole("button", { name: "Confirm identity" });
    // The notice says what it is about, in the app's language, never the engine's own sentence.
    expect(screen.getByText("Confirm your identity to update this PC's license.")).toBeVisible();
    expect(screen.queryByText("Step-up required")).not.toBeInTheDocument();
    fireEvent.click(confirm);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "stepUp.cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByText("app content")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm identity" })).toBeInTheDocument();
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
  });

  const lockedSession: SessionInfo = { ...adminSession, is_authenticated: false, is_locked: true };

  // Seen on 23 Dec: the offer stayed clickable over the lock screen, beside the unlock.
  it("takes the identity check off a locked session, and offers it again after the unlock", async () => {
    setUpDueActiveDevice();
    mockedGetSessionInfo.mockResolvedValue(adminSession);
    mockedRefreshProductActivationPolicy.mockRejectedValue({
      code: "STEP_UP_REQUIRED",
      message: "Step-up required",
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Confirm identity" }));
    await screen.findByRole("dialog");

    act(() => {
      useSessionStore.setState({ info: lockedSession });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Confirm identity" })).not.toBeInTheDocument();
    expect(
      screen.queryByText("Confirm your identity to update this PC's license."),
    ).not.toBeInTheDocument();

    act(() => {
      useSessionStore.setState({ info: adminSession });
    });
    expect(await screen.findByRole("button", { name: "Confirm identity" })).toBeEnabled();
    expect(mockedVerifyStepUp).not.toHaveBeenCalled();
  });

  it("opens no password window for a refusal that arrives after the lock", async () => {
    setUpDueActiveDevice();
    mockedGetSessionInfo.mockResolvedValue(adminSession);
    const stepUp = { code: "STEP_UP_REQUIRED", message: "Step-up required" };
    mockedRefreshProductActivationPolicy.mockRejectedValue(stepUp);

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    const confirm = await screen.findByRole("button", { name: "Confirm identity" });
    const before = mockedRefreshProductActivationPolicy.mock.calls.length;
    let refuse: (reason: unknown) => void = () => {};
    mockedRefreshProductActivationPolicy.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalledTimes(before + 1);
    });

    act(() => {
      useSessionStore.setState({ info: lockedSession });
    });
    await act(async () => {
      refuse(stepUp);
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    act(() => {
      useSessionStore.setState({ info: adminSession });
    });
    expect(await screen.findByRole("button", { name: "Confirm identity" })).toBeEnabled();
  });

  it("takes the waiting licence update off a locked session", async () => {
    refusedUpdateLastAppliedHoursAgo("LICENSE_EXTENSION_ADMIN_REQUIRED", 25);
    await screen.findByRole("alert");
    await waitFor(() => {
      expect(useSessionStore.getState().info?.user_id).toBe(adminSession.user_id);
    });

    act(() => {
      useSessionStore.setState({ info: lockedSession });
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    act(() => {
      useSessionStore.setState({ info: adminSession });
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  /** A background check refused until the administrator confirms; `after` answers it then. */
  async function confirmIdentityThenTheRefreshFails(failure: unknown) {
    setUpDueActiveDevice();
    mockedGetSessionInfo.mockResolvedValue(adminSession);
    let verified = false;
    mockedVerifyStepUp.mockImplementation(async () => {
      verified = true;
      return { success: true, expires_at: new Date(Date.now() + 5 * 60_000).toISOString() };
    });
    mockedRefreshProductActivationPolicy.mockImplementation(async () => {
      if (!verified) throw { code: "STEP_UP_REQUIRED", message: "Step-up required" };
      throw failure;
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Confirm identity" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Password"), {
      target: { value: "not-a-real-password" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm identity" }));
  }

  it("records a denial that follows the identity confirmation, as on any check", async () => {
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "denied_revoked",
      pending_online_validation: false,
      tenant_id: "ten_test",
    });

    await confirmIdentityThenTheRefreshFails(
      Object.assign(new Error("Device revoked"), { code: "activation_revoked", status: 403 }),
    );

    await waitFor(() => {
      expect(mockedApplyProductLicenseReconciliation).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "denied", error_code: "activation_revoked" }),
      );
    });
    expect(await screen.findByText("activation.denied.revokedTitle")).toBeInTheDocument();
  });

  it("says so in the open app when the check fails after the identity confirmation", async () => {
    mockedApplyProductLicenseReconciliation.mockResolvedValue({
      complete: true,
      status: "degraded_api_unavailable",
      pending_online_validation: true,
      tenant_id: "ten_test",
    });

    await confirmIdentityThenTheRefreshFails(
      Object.assign(new Error("Service unavailable"), { code: "vps_unavailable", status: 503 }),
    );

    // The offer stays, with the reason the confirmed check failed beside it.
    await waitFor(() => {
      expect(screen.getAllByRole("alert")).toHaveLength(2);
    });
    expect(screen.getByText("app content")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm identity" })).toBeInTheDocument();
  });

  it("claims again when the token is found unusable after the identity confirmation", async () => {
    await confirmIdentityThenTheRefreshFails(
      Object.assign(new Error("Token superseded"), { code: "token_superseded", status: 401 }),
    );

    await waitFor(() => {
      expect(mockedReclaimProductActivation).toHaveBeenCalled();
    });
  });

  it("locks when the offline grace ended while the identity check stays unanswered", async () => {
    setUpDueActiveDevice();
    mockedGetSessionInfo.mockResolvedValue(adminSession);
    mockedRefreshProductActivationPolicy.mockRejectedValue({
      code: "STEP_UP_REQUIRED",
      message: "Step-up required",
    });
    // Rust works the grace out when the state is read: it ended by the time of the refusal.
    mockedGetProductLicenseOnboardingState.mockImplementation(async () => ({
      complete: true,
      status: mockedRefreshProductActivationPolicy.mock.calls.length
        ? "denied_offline_grace_expired"
        : "active",
      pending_online_validation: false,
      tenant_id: "ten_test",
    }));

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    expect(await screen.findByText("activation.denied.offlineGraceTitle")).toBeInTheDocument();
    expect(screen.queryByText("app content")).not.toBeInTheDocument();
  });

  describe("past the offline grace", () => {
    const EXPIRED = {
      complete: true,
      status: "denied_offline_grace_expired" as const,
      pending_online_validation: true,
      deny_reason_code: "offline_grace_expired",
      deny_message: null,
      last_licence_contact_at: "2026-12-25T00:34:22.730027775+00:00",
      tenant_id: "ten_test",
    };
    async function renderExpired(state: ProductLicenseOnboardingState = EXPIRED) {
      setUpDueActiveDevice();
      mockedGetProductLicenseOnboardingState.mockResolvedValue(state);
      mockedApplyProductLicenseReconciliation.mockResolvedValue(state);
      renderWithRouter(
        <ProductLicenseGate>
          <div>app content</div>
        </ProductLicenseGate>,
      );
      expect(await screen.findByText("activation.denied.offlineGraceTitle")).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Revalidate now" })).toBeEnabled();
      });
    }
    /** What the service throws when the licence server was not reached. */
    const notReached = () => Object.assign(new Error("connect failed"), { noAnswer: true });
    const recheck = () => fireEvent.click(screen.getByRole("button", { name: "Revalidate now" }));

    it("says since when in the user's language, never as a raw instant", async () => {
      mockedRefreshProductActivationPolicy.mockRejectedValue(notReached());
      await renderExpired();
      const body = screen.getByText(/^activation\.denied\.offlineGraceSince /);
      expect(body.textContent).toContain(formatDateTime(EXPIRED.last_licence_contact_at, "en"));
      expect(body.textContent).not.toMatch(/T\d\d:|\+00:00/);
      // The checks that run by themselves say nothing.
      expect(screen.queryByText("activation.denied.stillOfflineTitle")).toBeNull();
    });

    it("says there is still no network when a recheck gets no answer, and stays blocked", async () => {
      mockedRefreshProductActivationPolicy.mockRejectedValue(notReached());
      await renderExpired();
      recheck();
      expect(await screen.findByText("activation.denied.stillOfflineTitle")).toBeInTheDocument();
      expect(screen.getByText("activation.offline")).toBeInTheDocument();
      expect(screen.queryByText("activation.online")).toBeNull();
      expect(screen.queryByText("app content")).toBeNull();
    });

    it("says it too when the PC itself knows it is offline", async () => {
      const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
      try {
        await renderExpired();
        recheck();
        expect(await screen.findByText("activation.denied.stillOfflineTitle")).toBeInTheDocument();
        expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();
        expect(screen.queryByText("app content")).toBeNull();
      } finally {
        onLine.mockRestore();
      }
    });

    it("stops saying it once the network is back, even before the next check", async () => {
      const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
      try {
        // The next check waits for its turn: only the network event changes the screen.
        await renderExpired({ ...EXPIRED, next_retry_at: "2999-01-01T00:00:00Z" });
        recheck();
        expect(await screen.findByText("activation.denied.stillOfflineTitle")).toBeInTheDocument();
        onLine.mockReturnValue(true);
        fireEvent(window, new Event("online"));
        await waitFor(() => {
          expect(screen.queryByText("activation.denied.stillOfflineTitle")).toBeNull();
        });
        expect(screen.getByText("activation.online")).toBeInTheDocument();
        expect(mockedRefreshProductActivationPolicy).not.toHaveBeenCalled();
      } finally {
        onLine.mockRestore();
      }
    });

    it.each([
      ["an error", Object.assign(new Error("Service unavailable"), { status: 503 })],
      ["an unreadable answer", new Error("unexpected body")],
    ])("does not blame the network when the server gave %s", async (_answer, failure) => {
      mockedRefreshProductActivationPolicy.mockRejectedValue(failure);
      await renderExpired();
      recheck();
      expect(await screen.findByText("activation.denied.recheckFailedTitle")).toBeInTheDocument();
      expect(screen.queryByText("activation.denied.stillOfflineTitle")).toBeNull();
      expect(screen.getByText("activation.online")).toBeInTheDocument();
    });
  });

  it("never records licence data this PC refused as malformed as a network failure", async () => {
    setUpDueActiveDevice();
    // Signed in, the session still usable: it is read again once after the refusal, not in a loop.
    mockedGetSessionInfo.mockResolvedValue(adminSession);
    mockedRefreshProductActivationPolicy.mockRejectedValue({
      code: "ORG_VALIDATION_FAILED",
      message: "Validation failed",
      details: [
        {
          code: "LICENSE_CLAIM_INVALID",
          message: "The licence data received is incomplete or malformed: nothing was changed.",
        },
      ],
    });

    renderWithRouter(
      <ProductLicenseGate>
        <div>app content</div>
      </ProductLicenseGate>,
    );

    await waitFor(() => {
      expect(mockedRefreshProductActivationPolicy).toHaveBeenCalled();
    });
    expect(await screen.findByText("app content")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 150));
    expect(mockedApplyProductLicenseReconciliation).not.toHaveBeenCalled();
    expect(mockedGetSessionInfo.mock.calls.length).toBeLessThan(5);
  });
});
