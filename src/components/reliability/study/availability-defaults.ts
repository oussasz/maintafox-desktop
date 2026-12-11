/**
 * Pure helpers of the availability models (Markov, Petri): unit times from a study equipment,
 * the architecture of each Markov template, the default mission and the constant-rate warning.
 * The rules are the CMMS Advisor's (decision register, 2026-12-10).
 */
import type {
  Architecture,
  EquipmentLife,
  MarkovTemplate,
} from "@/services/reliability-model-service";

/** Default trials of the redundancy simulation, and its range. */
export const PETRI_DEFAULT_TRIALS = 2000;
export const PETRI_MIN_TRIALS = 500;
export const PETRI_MAX_TRIALS = 10000;
/** Longest simulated time the engine accepts, hours. */
export const PETRI_MAX_MISSION_HOURS = 1_000_000;
/** Mean time bounds the engine accepts (up, down, Weibull η, chain transition), hours. */
export const MIN_TIME_HOURS = 0.1;
export const MAX_TIME_HOURS = 10_000_000;
/** Longest state name of a typed chain the engine accepts. */
export const MAX_STATE_LABEL_CHARS = 80;
/** Weibull shape bounds the engine accepts. */
export const MIN_WEIBULL_SHAPE = 0.1;
export const MAX_WEIBULL_SHAPE = 20;

/** A mean time the engine accepts. */
export function timeOk(v: number | null | undefined): v is number {
  return v != null && Number.isFinite(v) && v >= MIN_TIME_HOURS && v <= MAX_TIME_HOURS;
}

/** A study Weibull fit the simulation accepts as a unit life, else `null`. */
export function usableFit(fit: [number, number] | null | undefined): [number, number] | null {
  if (!fit) return null;
  const [beta, eta] = fit;
  return Number.isFinite(beta) &&
    beta >= MIN_WEIBULL_SHAPE &&
    beta <= MAX_WEIBULL_SHAPE &&
    timeOk(eta)
    ? fit
    : null;
}

/** Fixed default seed: the same inputs give the same result (saved with the model). */
export const PETRI_DEFAULT_SEED = 20261210;
export const HOURS_PER_YEAR = 8760;

/**
 * Mean up and down times of one unit from an equipment's recorded figures (IEC 61703):
 * down = failure → return to service (waiting included); up = MTBF on operating hours, or
 * MTBF − down time when the MTBF is counted on calendar hours. `null` when not recorded.
 */
export function unitTimesFrom(eq: EquipmentLife): { up: number | null; down: number | null } {
  const down = eq.mean_down_time_hours ?? null;
  const mtbf = eq.mtbf_hours;
  if (mtbf == null) return { up: null, down };
  if (eq.calendar_basis && down != null) {
    const up = mtbf - down;
    return { up: up > 0 ? up : null, down };
  }
  return { up: mtbf, down };
}

/** Units, needed units and mode of a Markov template (`custom` has none). */
export function templateArchitecture(
  template: MarkovTemplate,
  crews: number,
  startFailure: number,
  commonCause: number,
): Architecture | null {
  switch (template) {
    case "single":
      return arch("active", 1, 1, 1, 0, 0);
    case "active_1oo2":
      return arch("active", 2, 1, Math.min(crews, 2), 0, commonCause);
    case "standby":
      return arch("standby", 2, 1, Math.min(crews, 2), startFailure, 0);
    case "two_of_three":
      return arch("active", 3, 2, Math.min(crews, 3), 0, commonCause);
    default:
      return null;
  }
}

function arch(
  mode: Architecture["mode"],
  units: number,
  required: number,
  crews: number,
  startFailure: number,
  commonCause: number,
): Architecture {
  return {
    mode,
    units,
    required,
    crews,
    start_failure: mode === "standby" ? startFailure : 0,
    common_cause_beta: mode === "active" && units >= 2 ? commonCause : 0,
  };
}

/** The template whose architecture this is, `custom` when none. */
export function templateOf(a: Architecture | null | undefined): MarkovTemplate {
  if (!a) return "custom";
  if (a.mode === "standby") return a.units === 2 && a.required === 1 ? "standby" : "custom";
  if (a.units === 1) return "single";
  if (a.units === 2 && a.required === 1) return "active_1oo2";
  if (a.units === 3 && a.required === 2) return "two_of_three";
  return "custom";
}

/** Hours of the study period, the default mission of the simulation; 8,760 h when unknown. */
export function studyPeriodHours(start: string | null | undefined, end: string | null | undefined) {
  const a = start ? Date.parse(start) : Number.NaN;
  const b = end ? Date.parse(end) : Number.NaN;
  const h = (b - a) / 3_600_000;
  return Number.isFinite(h) && h > 0 ? Math.round(h) : HOURS_PER_YEAR;
}

/**
 * The constant-rate warning: only for a redundancy (a single unit's long-run availability does
 * not depend on the life law), and only when β = 1 lies outside the fitted β's bounds.
 */
export function constantRateWarning(
  template: MarkovTemplate,
  betaCi: [number, number] | null | undefined,
): boolean {
  if (template === "single" || template === "custom" || !betaCi) return false;
  return betaCi[0] > 1 || betaCi[1] < 1;
}

/** Number of failed units of a generated state (`f{j}`); `null` for a typed state. */
export function failedCount(stateId: string): number | null {
  const m = /^f(\d+)$/.exec(stateId);
  return m ? Number(m[1]) : null;
}

/**
 * Comparable text of a model's inputs: numbers rounded to 9 significant digits (a percentage
 * typed back from a stored fraction is not bit-identical), missing values as `null`.
 */
export function inputsKey(value: unknown): string {
  return JSON.stringify(value ?? null, (_k, v: unknown) =>
    typeof v === "number" ? Number(v.toPrecision(9)) : v === undefined ? null : v,
  );
}
