import {
  Format,
  cancel,
  checkPermissions,
  requestPermissions,
  scan,
} from "@tauri-apps/plugin-barcode-scanner";
import {
  CircleCheck,
  CloudDownload,
  Keyboard,
  QrCode,
  ScanLine,
  UserX,
  WifiOff,
} from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import {
  type PlantJoinState,
  getActivationBootstrapState,
  getProductLicenseOnboardingState,
  requestPlantJoin,
} from "@/services/product-license-service";
import { reportNetworkOnline } from "@/services/sync-service";
import { toErrorMessage as toErrorText } from "@/utils/errors";

import { useRemovalNotice } from "../hooks/removal-notice";
import { useMobileT } from "../i18n";
import { useBackStep } from "../lib/back-steps";
import { isolatedT } from "../lib/bidi";
import { formatEnrolmentCode, isCompleteEnrolmentCode } from "../lib/enrolment-code";
import { SLOW_HINT_MS, withUiDeadline } from "../lib/ui-deadline";
import { type UserError, licenceDenial, toUserError } from "../lib/user-error";
import {
  type MobileEnrolmentRedeemed,
  type RedeemMobileEnrolmentInput,
  redeemMobileEnrolment,
} from "../services/enrolment";
import { EnrolAgainMessage } from "../ui/EnrolAgainMessage";
import { OnboardingScreen } from "../ui/OnboardingScreen";
import { ErrorBanner } from "../ui/feedback";
import { Actions, Banner, Button, Hero, Progress, Section, Steps, TextCell } from "../ui/kit";

type Phase =
  | { kind: "loading" }
  | { kind: "error"; error: UserError }
  | { kind: "enrol"; denied: UserError | null }
  | { kind: "enrolled"; result: MobileEnrolmentRedeemed }
  | { kind: "licenceCheck"; enrolmentNeeded: boolean }
  | { kind: "plant"; join: PlantJoinState; actionError: UserError | null }
  | { kind: "ready" };

/** How often the "joining the plant" and "check the licence" screens ask the engine again. */
const JOIN_POLL_MS = 3000;

/**
 * The phone is activated, but its licence was not checked for longer than the offline grace. Not a
 * refusal: the engine's sync worker asks the licence server by itself, and the status is active
 * again as soon as the server answers.
 */
const LICENCE_CHECK_NEEDED = "denied_offline_grace_expired";

/**
 * `deny_reason_code` of that status when no check can end it: the licence server no longer knows this
 * phone's activation, which must be enrolled again (`BLOCKER_ENROLMENT_NEEDED`, `worker.rs`).
 */
const ENROLMENT_NEEDED = "enrolment_needed";

/** How long "Try again" shows that a check is running (the engine spaces its checks by 5 s). */
export const LICENCE_RECHECK_MS = 8000;

/** Onboarding steps shown as progress dots: enrolment, plant, sign-in. */
export const ONBOARDING_STEPS = 3;

/** What the enrolment screen shows: the two ways in, the camera explanation, the typed code. */
type EnrolMode = "choose" | "camera" | "code";

/** A scan the person cancelled (the plugin rejects it): nothing to report. */
const SCAN_CANCELLED = /cancel/i;

/**
 * Activation of the phone on an existing plant, with the QR code or the code its administrator
 * issued (never a licence key). The phone always JOINS: it never bootstraps a
 * tenant (an organisation not initialised is refused, not initialised here) and never creates
 * the first administrator (the engine's `create_first_admin` state is a refusal screen).
 * `children` render once the plant allows signing in.
 */
export function ActivationGate({ children }: { children: ReactNode }) {
  const { t } = useMobileT();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [codeInput, setCodeInput] = useState("");
  const [mode, setMode] = useState<EnrolMode>("choose");
  const [notice, setNotice] = useState<"cameraRefused" | "scanFailed" | null>(null);
  const lastInput = useRef<RedeemMobileEnrolmentInput | null>(null);
  const removalNotice = useRemovalNotice();
  const [busy, setBusy] = useState(false);
  // The permission request and the scan are one-at-a-time (a double tap must not start a second).
  const scanning = useRef(false);
  const [scanPending, setScanPending] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  // Where closing the camera leads: the typed code, or (Back, app left) the choice screen.
  const afterCancel = useRef<EnrolMode>("choose");
  const [formError, setFormError] = useState<UserError | null>(null);
  const requestedJoin = useRef(false);
  const [slow, setSlow] = useState(false);
  const [recheckAt, setRecheckAt] = useState<number | null>(null);
  // Only the latest state check may change the screen: a late answer to an earlier one must not
  // replace the open app. `refreshing`: the latest is still waiting (the polls then ask nothing).
  const latestRefresh = useRef(0);
  const refreshing = useRef(false);
  const loggedDenial = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    latestRefresh.current += 1;
    const mine = latestRefresh.current;
    const superseded = () => mine !== latestRefresh.current;
    refreshing.current = true;
    try {
      const onboarding = await withUiDeadline(
        getProductLicenseOnboardingState(),
        "activation.state",
      );
      if (superseded()) return;
      if (onboarding.complete && onboarding.status === LICENCE_CHECK_NEEDED) {
        const enrolmentNeeded = onboarding.deny_reason_code === ENROLMENT_NEEDED;
        setPhase((current) =>
          current.kind === "licenceCheck" && current.enrolmentNeeded === enrolmentNeeded
            ? current
            : { kind: "licenceCheck", enrolmentNeeded },
        );
        return;
      }
      if (!onboarding.complete || onboarding.status.startsWith("denied")) {
        let denied: UserError | null = null;
        if (onboarding.status.startsWith("denied")) {
          const reason = onboarding.deny_reason_code ?? onboarding.status;
          if (loggedDenial.current !== reason) {
            loggedDenial.current = reason;
            console.error(
              "[maintafox-mobile] licence denied",
              reason,
              onboarding.deny_message ?? onboarding.last_licence_contact_at ?? "",
            );
          }
          denied = licenceDenial(onboarding.deny_reason_code);
        }
        setPhase((current) =>
          current.kind === "enrol" && current.denied?.kind === denied?.kind
            ? current
            : { kind: "enrol", denied },
        );
        return;
      }
      const bootstrap = await withUiDeadline(getActivationBootstrapState(), "activation.state");
      if (superseded()) return;
      switch (bootstrap.plant_join) {
        case null:
          setPhase({ kind: "enrol", denied: null });
          return;
        case "sign_in":
          setPhase({ kind: "ready" });
          return;
        default:
          setPhase((current) =>
            current.kind === "plant" && current.join === bootstrap.plant_join
              ? current
              : { kind: "plant", join: bootstrap.plant_join as PlantJoinState, actionError: null },
          );
      }
    } catch (err) {
      if (superseded()) return;
      const error = toUserError(err, "activation.state", "activation");
      // While the plant is downloading, a failed check keeps the download screen with a banner; the
      // licence check screen stays as it is and asks again.
      setPhase((current) => {
        if (current.kind === "plant") return { ...current, actionError: error };
        return current.kind === "licenceCheck" ? current : { kind: "error", error };
      });
    } finally {
      if (!superseded()) refreshing.current = false;
    }
  }, []);

  /** A periodic check: skipped while the previous one still waits for its answer. */
  const poll = useCallback(() => {
    if (!refreshing.current) void refresh();
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The first-start screen asks the engine to join the plant (the pull), once, and again on retry.
  const join = useCallback(async () => {
    try {
      await requestPlantJoin();
      setPhase((current) =>
        current.kind === "plant" ? { ...current, actionError: null } : current,
      );
    } catch (err) {
      const error = toUserError(err, "activation.plant_join");
      setPhase((current) =>
        current.kind === "plant" ? { ...current, actionError: error } : current,
      );
    }
    await refresh();
  }, [refresh]);

  const plantJoin = phase.kind === "plant" ? phase.join : null;
  useEffect(() => {
    if ((plantJoin === "joining" || plantJoin === "connection_needed") && !requestedJoin.current) {
      requestedJoin.current = true;
      void join();
    }
  }, [plantJoin, join]);

  // Also while it says a connection is needed: the engine retries by itself, and the screen then
  // moves on without a tap.
  useEffect(() => {
    if (plantJoin !== "joining" && plantJoin !== "connection_needed") return;
    const timer = setInterval(poll, JOIN_POLL_MS);
    return () => clearInterval(timer);
  }, [plantJoin, poll]);

  // The engine asks the licence server; this screen follows its answer, and tells it at once when the
  // network is back or the person asks for a check.
  const checkingLicence = phase.kind === "licenceCheck";
  const recheckLicence = useCallback(() => {
    setRecheckAt(Date.now());
    void reportNetworkOnline().catch((err: unknown) =>
      console.error("[maintafox-mobile] licence check not requested", err),
    );
  }, []);
  useEffect(() => {
    if (!checkingLicence) return;
    const timer = setInterval(poll, JOIN_POLL_MS);
    window.addEventListener("online", recheckLicence);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", recheckLicence);
    };
  }, [checkingLicence, poll, recheckLicence]);
  // A forced update: once it is installed, the engine's licence refresh ends the denial by itself.
  const updateRequired = phase.kind === "enrol" && phase.denied?.kind === "updateRequired";
  useEffect(() => {
    if (!updateRequired) return;
    const timer = setInterval(poll, JOIN_POLL_MS);
    return () => clearInterval(timer);
  }, [updateRequired, poll]);
  useEffect(() => {
    if (recheckAt === null) return;
    const timer = setTimeout(() => setRecheckAt(null), LICENCE_RECHECK_MS);
    return () => clearTimeout(timer);
  }, [recheckAt]);

  // A slow answer: after a few seconds the screen says so.
  const waiting = busy || phase.kind === "loading";
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_HINT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  /** Sends the scanned text or typed code to the engine, which validates it and enrols. */
  async function redeem(input: RedeemMobileEnrolmentInput) {
    lastInput.current = input;
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      // The engine's own request limit (20 s) comes first; this deadline covers a lost answer.
      const result = await withUiDeadline(redeemMobileEnrolment(input), "activation.enrol");
      setCodeInput("");
      setPhase({ kind: "enrolled", result });
    } catch (err) {
      const error = toUserError(err, "activation.enrol", "activation");
      setFormError(error);
      // An earlier attempt whose answer was lost did activate the phone: go on from its state.
      if (error.kind === "enrolAlreadyActivated") void refresh();
    } finally {
      setBusy(false);
    }
  }

  /** Runs `job` unless a permission request or scan is already in flight. */
  async function exclusive(job: () => Promise<void>) {
    if (scanning.current) return;
    scanning.current = true;
    setScanPending(true);
    try {
      await job();
    } finally {
      scanning.current = false;
      setScanPending(false);
    }
  }

  async function scanNow() {
    let content: string | undefined;
    afterCancel.current = "choose";
    setCameraOpen(true);
    try {
      // `windowed`: the camera is drawn behind the page, so the page can put a way out over it.
      const scanned = await scan({ formats: [Format.QRCode], windowed: true });
      content = scanned.content;
    } catch (err) {
      const cancelled = SCAN_CANCELLED.test(toErrorText(err));
      if (!cancelled) setNotice("scanFailed");
      setMode(cancelled ? afterCancel.current : "choose");
      return;
    } finally {
      setCameraOpen(false);
    }
    if (!content) {
      setNotice("scanFailed");
      setMode("choose");
      return;
    }
    // Back on the choice screen first: its banners show the progress, the refusal and the timeout.
    setMode("choose");
    // The raw text goes to the engine untouched: it alone decides whether it is a valid code.
    await redeem({ qr_payload: content });
  }

  /** The pending scan is then rejected as cancelled, which leads to `next`. */
  function closeCamera(next: EnrolMode) {
    afterCancel.current = next;
    void cancel().catch(() => setNotice("scanFailed"));
  }
  const closeCameraRef = useRef(closeCamera);
  closeCameraRef.current = closeCamera;

  // Android Back closes the camera instead of leaving the app with it open.
  useBackStep(cameraOpen, () => closeCameraRef.current("choose"));

  useEffect(() => {
    if (!cameraOpen) return undefined;
    // The page must be see-through while the camera is behind it.
    const root = document.documentElement;
    root.classList.add("mf-camera-open");
    // Leaving the app closes the camera: coming back never finds it open.
    const onHidden = () => {
      if (document.visibilityState === "hidden") closeCameraRef.current("choose");
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      root.classList.remove("mf-camera-open");
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [cameraOpen]);

  function cameraRefused() {
    setNotice("cameraRefused");
    setMode("code");
  }

  function onScan() {
    return exclusive(scanFlow);
  }

  async function scanFlow() {
    setNotice(null);
    setFormError(null);
    let permission: string;
    try {
      permission = await checkPermissions();
    } catch {
      cameraRefused();
      return;
    }
    if (permission === "granted") await scanNow();
    else if (permission === "denied") cameraRefused();
    else setMode("camera");
  }

  function onAllowCamera() {
    return exclusive(allowCameraFlow);
  }

  async function allowCameraFlow() {
    let permission: string;
    try {
      permission = await requestPermissions();
    } catch {
      permission = "denied";
    }
    if (permission === "granted") await scanNow();
    else cameraRefused();
  }

  function onSubmitCode(event: FormEvent) {
    event.preventDefault();
    if (!isCompleteEnrolmentCode(codeInput) || busy) return;
    void redeem({ code: codeInput });
  }

  if (phase.kind === "ready") return <>{children}</>;

  const steps = (current: number) => (
    <Steps count={ONBOARDING_STEPS} current={current} label={t("onboarding.steps")} />
  );

  if (phase.kind === "loading") {
    return (
      <OnboardingScreen title={t("activation.title")}>
        <Progress text={t("activation.checking")} />
        {slow ? <Banner tone="info">{t("activation.slow")}</Banner> : null}
      </OnboardingScreen>
    );
  }

  if (phase.kind === "error") {
    return (
      <OnboardingScreen title={t("activation.title")} language>
        <Hero title={t("activation.title")} />
        <ErrorBanner
          error={phase.error}
          onRetry={() => {
            setPhase({ kind: "loading" });
            void refresh();
          }}
        />
      </OnboardingScreen>
    );
  }

  if (phase.kind === "licenceCheck" && phase.enrolmentNeeded) {
    return (
      <OnboardingScreen title={t("activation.enrolAgainTitle")} language>
        <EnrolAgainMessage />
      </OnboardingScreen>
    );
  }

  if (phase.kind === "licenceCheck") {
    return (
      <OnboardingScreen title={t("activation.licenceCheckTitle")} language>
        <Hero
          icon={<WifiOff size={40} strokeWidth={2.2} aria-hidden />}
          title={t("activation.licenceCheckTitle")}
          text={t("activation.licenceCheckText")}
        />
        <Banner tone="info">{t("activation.licenceCheckKept")}</Banner>
        {recheckAt !== null ? <Progress text={t("activation.licenceChecking")} /> : null}
        <Actions>
          <Button disabled={recheckAt !== null} onClick={recheckLicence}>
            {t("common.retry")}
          </Button>
        </Actions>
      </OnboardingScreen>
    );
  }

  if (phase.kind === "plant") {
    if (phase.join === "create_first_admin") {
      return (
        <OnboardingScreen title={t("activation.noAdminTitle")}>
          <div role="alert">
            <Hero
              icon={<UserX size={40} strokeWidth={2.2} aria-hidden />}
              tone="red"
              title={t("activation.noAdminTitle")}
              text={t("activation.noAdminBody")}
            />
          </div>
          <Actions>
            <Button variant="tinted" onClick={() => void refresh()}>
              {t("activation.recheck")}
            </Button>
          </Actions>
        </OnboardingScreen>
      );
    }
    if (phase.join === "connection_needed") {
      return (
        <OnboardingScreen title={t("activation.connectionNeededTitle")}>
          <Hero
            icon={<WifiOff size={40} strokeWidth={2.2} aria-hidden />}
            title={t("activation.connectionNeededTitle")}
            text={t("activation.connectionNeeded")}
          />
          {steps(1)}
          {phase.actionError ? <ErrorBanner error={phase.actionError} /> : null}
          <Actions>
            <Button onClick={() => void join()}>{t("common.retry")}</Button>
          </Actions>
        </OnboardingScreen>
      );
    }
    return (
      <OnboardingScreen title={t("activation.plantJoiningTitle")}>
        <Hero
          icon={<CloudDownload size={40} strokeWidth={2.2} aria-hidden />}
          title={t("activation.plantJoiningTitle")}
          text={t("activation.plantJoiningHint")}
        />
        {steps(1)}
        <Progress bar text={t("activation.plantJoining")} />
        {phase.actionError ? <ErrorBanner error={phase.actionError} /> : null}
      </OnboardingScreen>
    );
  }

  if (phase.kind === "enrolled") {
    const { result } = phase;
    return (
      <OnboardingScreen title={t("activation.enrol.successTitle")}>
        <Hero
          icon={<CircleCheck size={40} strokeWidth={2.2} aria-hidden />}
          title={t("activation.enrol.successTitle")}
          text={isolatedT(t, "activation.enrol.assigned", {
            person: result.person_label,
            site: result.site_label,
          })}
        />
        {steps(1)}
        <Actions>
          <Button
            onClick={() => {
              requestedJoin.current = false;
              setPhase({ kind: "loading" });
              void refresh();
            }}
          >
            {t("activation.enrol.continue")}
          </Button>
        </Actions>
      </OnboardingScreen>
    );
  }

  const retryable =
    formError !== null &&
    lastInput.current !== null &&
    (formError.kind === "serverUnreachable" || formError.kind === "serverError");
  const banners = (
    <>
      {removalNotice.oldSlotToRemove ? (
        <Banner tone="info">{t("activation.enrol.unboundNotice")}</Banner>
      ) : null}
      {phase.denied ? <ErrorBanner error={phase.denied} /> : null}
      {notice ? <Banner tone="info">{t(`activation.enrol.${notice}`)}</Banner> : null}
      {formError ? (
        <ErrorBanner
          error={formError}
          {...(retryable && !busy
            ? {
                onRetry: () => {
                  if (lastInput.current) void redeem(lastInput.current);
                },
              }
            : {})}
        />
      ) : null}
      {busy ? <Progress text={t("activation.enrol.enrolling")} /> : null}
      {busy && slow ? <Banner tone="info">{t("activation.slow")}</Banner> : null}
    </>
  );

  // Nothing else is drawn while the camera reads: the page is see-through, the camera behind it.
  if (cameraOpen) {
    return (
      <div className="mf-camera">
        <div className="mf-camera__panel">
          <p className="mf-camera__hint">{t("activation.enrol.cameraAim")}</p>
          <Actions>
            <Button onClick={() => closeCamera("code")}>{t("activation.enrol.cameraClose")}</Button>
          </Actions>
        </div>
      </div>
    );
  }

  if (mode === "camera") {
    return (
      <OnboardingScreen title={t("activation.enrol.cameraTitle")} language>
        <Hero
          icon={<ScanLine size={40} strokeWidth={2.2} aria-hidden />}
          title={t("activation.enrol.cameraTitle")}
          text={t("activation.enrol.cameraText")}
        />
        {steps(0)}
        <Actions>
          <Button disabled={scanPending} onClick={() => void onAllowCamera()}>
            {t("activation.enrol.cameraAllow")}
          </Button>
          <Button variant="plain" disabled={scanPending} onClick={() => setMode("code")}>
            {t("activation.enrol.typeCode")}
          </Button>
        </Actions>
      </OnboardingScreen>
    );
  }

  if (mode === "code") {
    return (
      <OnboardingScreen title={t("activation.title")} language>
        <Hero title={t("activation.title")} text={t("activation.joinOnly")} />
        {steps(0)}
        {banners}
        <form className="mf-form-stack" onSubmit={onSubmitCode}>
          <Section footer={t("activation.enrol.codeHint")}>
            <TextCell
              label={t("activation.enrol.codeLabel")}
              value={codeInput}
              placeholder={t("activation.enrol.codePlaceholder")}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              onChange={(e) => setCodeInput(formatEnrolmentCode(e.target.value))}
            />
          </Section>
          <Actions>
            <Button type="submit" disabled={busy || !isCompleteEnrolmentCode(codeInput)}>
              {busy ? t("activation.enrol.enrolling") : t("activation.enrol.codeSubmit")}
            </Button>
            <Button
              variant="plain"
              disabled={busy}
              onClick={() => {
                setFormError(null);
                setNotice(null);
                setMode("choose");
              }}
            >
              <QrCode size={20} aria-hidden />
              {t("activation.enrol.backToScan")}
            </Button>
          </Actions>
        </form>
      </OnboardingScreen>
    );
  }

  return (
    <OnboardingScreen title={t("activation.title")} language>
      <Hero
        title={t("activation.title")}
        text={`${t("activation.joinOnly")} ${t("activation.enrolHint")}`}
      />
      {steps(0)}
      {banners}
      <Actions>
        <Button disabled={busy || scanPending} onClick={() => void onScan()}>
          <QrCode size={20} aria-hidden />
          {t("activation.enrol.scan")}
        </Button>
        <Button
          variant="gray"
          disabled={busy || scanPending}
          onClick={() => {
            setFormError(null);
            setNotice(null);
            setMode("code");
          }}
        >
          <Keyboard size={20} aria-hidden />
          {t("activation.enrol.typeCode")}
        </Button>
      </Actions>
    </OnboardingScreen>
  );
}
