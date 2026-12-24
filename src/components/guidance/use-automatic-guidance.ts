/**
 * Opens the welcome or offers a tour by itself, once, at a quiet moment; and takes the guidance away
 * when something with priority shows. What may open is `automaticGuidance`'s decision.
 */
import { useEffect, useRef } from "react";

import { getSafetyRuleNotices } from "@/services/notification-service";
import { listMyForcedLockRemovals } from "@/services/permit-service";
import { useGuidanceStore } from "@/stores/guidance-store";

import type { AutomaticGuidance } from "./guidance-rules";
import { isInterrupted, isQuietMoment } from "./quiet-moment";

const LOOK_MS = 250;
/** The page must have been quiet this long: nothing jumps at somebody who starts to click. */
const QUIET_LOOKS = 4;
/** After a "not now" from the engine, before it is asked again. */
const ASK_AGAIN_MS = 60_000;

/**
 * Asked to the engine and not to the page: right after sign-in the safety notice and the forced
 * lock removal screen may still be loading. Unreadable means "not now".
 */
async function nothingToAcknowledge(): Promise<boolean> {
  try {
    const [notices, removals] = await Promise.all([
      getSafetyRuleNotices(),
      listMyForcedLockRemovals(),
    ]);
    return notices.length === 0 && removals.length === 0;
  } catch {
    return false;
  }
}

/**
 * `page`: one thing at most opens by itself per visit of a page (no tour right behind the welcome).
 * `canShowTour`: the open screen has drawn enough of what its tour explains.
 */
export function useAutomaticGuidance(
  wanted: AutomaticGuidance | null,
  page: string,
  canShowTour: () => boolean,
): void {
  const canShow = useRef(canShowTour);
  canShow.current = canShowTour;
  const openedOn = useRef<string | null>(null);
  if (openedOn.current !== null && openedOn.current !== page) openedOn.current = null;
  const shown = useGuidanceStore((s) => s.running !== null || s.offered !== null || s.welcomeOpen);
  const kind = wanted?.kind ?? null;
  const tourId = wanted?.kind === "tour" ? wanted.id : null;

  useEffect(() => {
    if (!shown) return;
    const id = window.setInterval(() => {
      if (isInterrupted()) useGuidanceStore.getState().leave();
    }, LOOK_MS);
    return () => window.clearInterval(id);
  }, [shown]);

  useEffect(() => {
    if (shown || kind === null || openedOn.current === page) return;
    let quiet = 0;
    let asking = false;
    let notBefore = 0;
    let gone = false;
    const look = () => {
      if (asking || Date.now() < notBefore) return;
      const drawn = kind !== "tour" || canShow.current();
      quiet = drawn && isQuietMoment() ? quiet + 1 : 0;
      if (quiet < QUIET_LOOKS) return;
      asking = true;
      void nothingToAcknowledge().then((free) => {
        asking = false;
        quiet = 0;
        if (gone) return;
        if (!free) {
          notBefore = Date.now() + ASK_AGAIN_MS;
          return;
        }
        // The person may have opened something while the engine answered.
        if (!isQuietMoment()) return;
        const store = useGuidanceStore.getState();
        openedOn.current = page;
        if (kind === "welcome") store.openWelcome();
        else if (tourId !== null) store.offerTour(tourId);
      });
    };
    const id = window.setInterval(look, LOOK_MS);
    return () => {
      gone = true;
      window.clearInterval(id);
    };
  }, [shown, kind, tourId, page]);
}
