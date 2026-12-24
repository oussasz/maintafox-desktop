/**
 * What may open by itself (CMMS Advisor 2026-12-24, D5). Never in a plant that existed before the
 * guidance, never twice for the same person. Whether the moment is right (no safety notice, no open
 * window, nothing being typed) is `quiet-moment`'s question.
 */
import type { FirstSteps } from "@shared/ipc-types";

import type { PersonGuidance } from "./guidance-memory";

export type AutomaticGuidance = { kind: "welcome" } | { kind: "tour"; id: string };

/** `tourId`: the tour of the open screen, when this person can see that screen. */
export function automaticGuidance(
  status: FirstSteps | null,
  person: PersonGuidance,
  tourId: string | null,
): AutomaticGuidance | null {
  if (!status?.new_plant) return null;
  if (status.not_started && !person.welcomed) return { kind: "welcome" };
  if (tourId !== null && !(tourId in person.tours)) return { kind: "tour", id: tourId };
  return null;
}

/** Whether the first steps are on the home page. */
export function firstStepsOnHome(status: FirstSteps | null, person: PersonGuidance): boolean {
  if (!status?.list || person.steps === "hidden") return false;
  return person.steps === "shown" || (status.new_plant && status.not_started);
}
