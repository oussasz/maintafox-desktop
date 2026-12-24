/**
 * First steps of the preview: `?plant=new` is a plant that starts (the welcome opens, the home page
 * is at `/`), `&steps=3` with its first three steps done, `&person=worker` for somebody who does not
 * set it up. Without it the plant already existed.
 */
import type { FirstSteps } from "@shared/ipc-types";

import { NEW_COMPANY_ANSWERS, siteInService } from "./new-company-data";

const query = new URLSearchParams(window.location.search);
export const NEW_PLANT = query.get("plant") === "new";
const done = Number(query.get("steps") ?? 0);

const NAMES = ["Usine de Rouiba", "CV-101", "Équipe mécanique", "Karim B.", "OT-0001", null];
const step = (n: number) => ({
  done: n <= done,
  done_with: n <= done ? (NAMES[n - 1] ?? null) : null,
});

const FIRST_STEPS_ANSWER: FirstSteps = {
  new_plant: NEW_PLANT,
  not_started: done < 5,
  machine_exists: done >= 2,
  list:
    query.get("person") === "worker"
      ? null
      : {
          site: step(1),
          machine: step(2),
          team: step(3),
          technician: step(4),
          only_administrator_person: done === 3 ? "Oussama B." : null,
          order: step(5),
          close_order: step(6),
          order_to_close_id: done === 5 ? 1 : null,
        },
};

export const GUIDANCE_ANSWERS = {
  get_first_steps: () => {
    const site = siteInService();
    const { list } = FIRST_STEPS_ANSWER;
    if (!list || site === null) return FIRST_STEPS_ANSWER;
    return { ...FIRST_STEPS_ANSWER, list: { ...list, site: { done: true, done_with: site } } };
  },
  // A plant that starts has nothing to acknowledge; the samples of the other plant do.
  ...(NEW_PLANT
    ? {
        get_safety_rule_notices: () => [],
        list_my_forced_lock_removals: () => [],
        ...(done === 0 ? NEW_COMPANY_ANSWERS : {}),
      }
    : {}),
};
