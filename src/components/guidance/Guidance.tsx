/**
 * The guidance in the running app: the "?" of the top bar, and what it opens (welcome, tours). The
 * first steps themselves are on the home page (`HomeFirstSteps`). Nothing here blocks the app: when
 * its texts or the engine's answer are missing, only the "?" with the help page is left.
 */
import { BookOpen, Hand, ListChecks, Megaphone, Route, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { useModuleCapabilities } from "@/hooks/use-module-capabilities";
import { usePermissions } from "@/hooks/use-permissions";
import { defaultNavItems } from "@/navigation/nav-registry";
import { useSessionStore } from "@/store/session-store";
import { useGuidanceStore } from "@/stores/guidance-store";
import { P } from "@shared/rbac/permissions.generated";

import { GuideMenu, type GuideMenuItem } from "./GuideMenu";
import { GuidedTour } from "./GuidedTour";
import { TourOffer } from "./TourOffer";
import { WelcomeDialog } from "./WelcomeDialog";
import { firstStepsView } from "./first-steps";
import { automaticGuidance } from "./guidance-rules";
import {
  forgetTyping,
  isInterrupted,
  isSafetyNoticeShown,
  OWN_WINDOW,
  watchTyping,
} from "./quiet-moment";
import { STEP_ICONS } from "./step-icons";
import { GUIDED_TOURS } from "./tour-list";
import { isTourRequest } from "./tour-request";
import { canSeeTour, findStopTarget, tourForPath } from "./tours";
import { useAutomaticGuidance } from "./use-automatic-guidance";

const GUIDE_BUTTON_ID = "mf-guide-button";
/** A tour of one stop is not worth interrupting for; it stays in the "?" menu. */
const MIN_STOPS_OFFERED = 2;
const LOOK_MS = 250;
/** How long a screen may take to draw before a requested tour is given up (10 s). */
const MAX_LOOKS = 40;
/** Looks in a row with the same stops: the screen has finished drawing. */
const STEADY_LOOKS = 3;

function focusGuideButton(): void {
  document.getElementById(GUIDE_BUTTON_ID)?.focus();
}

/**
 * The person stands on the step to do, once the list is drawn and the welcome gone; not when they
 * went on to something else meanwhile.
 */
function focusFirstStep(): void {
  let looks = 0;
  const id = window.setInterval(() => {
    looks += 1;
    const at = document.activeElement;
    const free = !at || at === document.body || at.id === GUIDE_BUTTON_ID;
    const list = document.querySelector<HTMLElement>('[data-testid="first-steps"]');
    const windowOpen = document.querySelector(`[${OWN_WINDOW}]`) !== null;
    if ((!list || windowOpen) && looks < MAX_LOOKS) return;
    window.clearInterval(id);
    if (!list || windowOpen || !free) return;
    list.scrollIntoView?.({ block: "nearest" });
    // The step itself, never the second way beside it ("Je travaille seul" is an answer).
    list.querySelector<HTMLElement>('[aria-current="step"] [data-step-action]')?.focus();
  }, LOOK_MS);
}

export function Guidance() {
  const { t, ready } = useTranslation("guidance");
  const { t: tShell } = useTranslation("shell");
  const navigate = useNavigate();
  const { pathname, search, state: arrival } = useLocation();
  const { can, isLoading: rightsLoading } = usePermissions();
  const { capabilityMap, loading: licenceLoading } = useModuleCapabilities();
  const [menuOpen, setMenuOpen] = useState(false);

  // Who is signed in, once they can work: not at the lock screen, not before a password change.
  const userId = useSessionStore((s) =>
    s.info?.is_authenticated === true && !s.info.is_locked && s.info.force_password_change !== true
      ? s.info.user_id
      : null,
  );
  const tenantId = useSessionStore((s) => s.info?.tenant_id ?? null);
  const sessionGeneration = useSessionStore((s) => s.sessionGeneration);

  const personKey = useGuidanceStore((s) => s.personKey);
  const person = useGuidanceStore((s) => s.person);
  const status = useGuidanceStore((s) => s.status);
  const running = useGuidanceStore((s) => s.running);
  const offered = useGuidanceStore((s) => s.offered);
  const welcomeOpen = useGuidanceStore((s) => s.welcomeOpen);
  const store = useGuidanceStore;

  useEffect(() => {
    if (userId === null) store.getState().forget();
    else store.getState().identify(tenantId, userId);
  }, [store, tenantId, userId]);
  // Another page, another sign-in: the ticks are read again.
  useEffect(() => {
    if (personKey !== null) void store.getState().refreshStatus();
  }, [store, personKey, pathname, sessionGeneration]);
  useEffect(() => watchTyping(), []);
  useEffect(() => {
    forgetTyping();
    setMenuOpen(false);
    return () => store.getState().leave();
  }, [store, pathname]);

  const tour = useMemo(() => {
    if (!ready || rightsLoading || licenceLoading) return null;
    const found = tourForPath(GUIDED_TOURS, defaultNavItems, pathname);
    return found && canSeeTour(found, defaultNavItems, can, capabilityMap) ? found : null;
  }, [ready, rightsLoading, licenceLoading, pathname, can, capabilityMap]);

  const stopsOnScreen = () => tour?.stops.filter((s) => findStopTarget(s) !== null).length ?? 0;
  const wanted =
    ready && !rightsLoading && !menuOpen
      ? automaticGuidance(status, person, tour?.id ?? null)
      : null;
  // The organisation of a company without a site shows its next click (`FirstSiteGuide`): one help
  // at a time, its tour waits for a later visit.
  const firstSite = tour?.id === "org" && status?.list?.site?.done === false;
  useAutomaticGuidance(wanted, pathname, () => !firstSite && stopsOnScreen() >= MIN_STOPS_OFFERED);

  // Asked for from the help page: starts once the screen has drawn what it explains.
  const asked = tour !== null && isTourRequest(arrival, tour.id) ? tour : null;
  useEffect(() => {
    if (asked === null) return;
    let looks = 0;
    let before = 0;
    let steady = 0;
    const id = window.setInterval(() => {
      // Read first; the tour that was asked for comes right after.
      if (isSafetyNoticeShown()) return;
      looks += 1;
      const now = asked.stops.filter((s) => findStopTarget(s) !== null).length;
      steady = now > 0 && now === before ? steady + 1 : 1;
      before = now;
      const drawn = now > 0;
      if ((!drawn || steady < STEADY_LOOKS) && looks < MAX_LOOKS) return;
      window.clearInterval(id);
      // Going back to this page later does not start it again.
      void navigate({ pathname, search }, { replace: true, state: null });
      if (drawn && !isInterrupted()) store.getState().startTour(asked.id);
    }, LOOK_MS);
    return () => window.clearInterval(id);
  }, [asked, navigate, pathname, search, store]);

  const steps = firstStepsView(status, person.alone);

  const close = useCallback(() => {
    store.getState().closeWelcome();
  }, [store]);
  const showSteps = useCallback(() => {
    store.getState().setSteps("shown");
    store.getState().closeWelcome();
    void navigate("/");
    focusFirstStep();
  }, [navigate, store]);

  /** The keyboard was on the offer that goes away: back to the "?" it hung from. */
  const ignoreOffer = useCallback(() => {
    if (document.activeElement?.closest('[data-testid="tour-offer"]')) focusGuideButton();
    store.getState().closeOffer();
  }, [store]);

  const items: GuideMenuItem[] = [];
  const safety = menuOpen && isSafetyNoticeShown();
  if (ready && menuOpen && tour) {
    const stops = stopsOnScreen();
    if (stops > 0) {
      items.push({
        id: "tour",
        icon: Route,
        title: t("menu.tour"),
        detail: safety
          ? t("menu.safetyFirst")
          : person.tours[tour.id]?.status === "paused"
            ? t("menu.resume")
            : t("menu.stops", { count: stops }),
        disabled: safety,
        onSelect: () => store.getState().startTour(tour.id),
      });
    }
  }
  if (ready && steps) {
    items.push({
      id: "steps",
      icon: ListChecks,
      title: t("menu.steps"),
      detail: t("menu.stepsDone", { done: steps.doneCount, total: steps.steps.length }),
      onSelect: showSteps,
    });
  } else if (ready && personKey !== null) {
    items.push({
      id: "welcome",
      icon: Hand,
      title: t("menu.welcome"),
      detail: safety ? t("menu.safetyFirst") : t("menu.welcomeDetail"),
      disabled: safety,
      onSelect: () => store.getState().openWelcome(),
    });
  }
  items.push({
    id: "help",
    icon: BookOpen,
    title: ready ? t("menu.help") : tShell("guide.help"),
    detail: ready ? t("menu.helpDetail") : "",
    onSelect: () => void navigate("/help"),
  });

  const personRows = [
    { id: "work", icon: Wrench, label: t("welcome.person.work"), show: can(P.OT_VIEW) },
    {
      id: "report",
      icon: Megaphone,
      label: t("welcome.person.report"),
      show: can(P.DI_CREATE) || can(P.DI_CREATE_OWN),
    },
    { id: "help", icon: BookOpen, label: t("welcome.person.help"), show: true },
  ].filter((row) => row.show);

  const runningTour = running ? GUIDED_TOURS.find((x) => x.id === running.id) : undefined;

  return (
    <div className="relative">
      <GuideMenu
        label={tShell("guide.open")}
        open={menuOpen}
        onOpenChange={(open) => {
          if (open) store.getState().closeOffer();
          else if (document.activeElement?.closest("[data-mf-popover-content]")) focusGuideButton();
          setMenuOpen(open);
        }}
        items={items.map((item) => ({
          ...item,
          onSelect: () => {
            setMenuOpen(false);
            // What opens next gives the focus back to the "?" when it closes.
            focusGuideButton();
            item.onSelect();
          },
        }))}
      />
      {ready && offered !== null && offered === tour?.id && stopsOnScreen() > 0 ? (
        <TourOffer
          title={t("offer.title")}
          body={t("offer.body", { count: stopsOnScreen() })}
          startLabel={t("offer.start")}
          noLabel={t("offer.no")}
          onStart={() => {
            focusGuideButton();
            store.getState().startTour(offered);
          }}
          onNo={() => {
            focusGuideButton();
            store.getState().closeOffer();
          }}
          onIgnore={ignoreOffer}
        />
      ) : null}
      {ready && steps ? (
        <WelcomeDialog
          open={welcomeOpen}
          title={t("welcome.title")}
          body={t("welcome.body")}
          linked
          chain={steps.steps.map(({ id }) => ({
            id,
            icon: STEP_ICONS[id],
            label: t(`welcome.chain.${id}`),
          }))}
          again={t("welcome.again")}
          laterLabel={t("welcome.later")}
          startLabel={t("welcome.start")}
          onLater={close}
          onStart={showSteps}
          onClosed={focusGuideButton}
        />
      ) : null}
      {ready && !steps ? (
        <WelcomeDialog
          open={welcomeOpen}
          title={t("welcome.person.title")}
          body={
            status !== null && !status.machine_exists
              ? t("welcome.person.noMachine")
              : t("welcome.person.body")
          }
          chain={personRows}
          again={t("welcome.again")}
          startLabel={t("welcome.person.ok")}
          onLater={close}
          onStart={close}
          onClosed={focusGuideButton}
        />
      ) : null}
      {ready && running && runningTour ? (
        <GuidedTour
          key={running.id}
          tour={runningTour}
          from={running.from}
          onStop={store.getState().reachStop}
          onLeave={store.getState().leave}
          onDone={store.getState().finishTour}
        />
      ) : null}
    </div>
  );
}
