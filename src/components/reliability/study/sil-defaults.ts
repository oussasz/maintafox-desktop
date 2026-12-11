/**
 * Pure helpers of the SIL screen: the engine bounds (`src-tauri/src/reliability/sil.rs`), the
 * starting values of a new function and the conversion between the form (FIT, %, hours) and the
 * engine input (per hour, fractions). Failure data (λD, DC, λS, β) start empty: they come from
 * the element's safety manual or field data and are never assumed. The test and repair values a
 * new subsystem starts with are shown in their fields and follow the IEC 61508-6 Annex B worked
 * examples (decision register, 2026-12-11).
 */
import type {
  SifDemandMode,
  SifElementType,
  SifInput,
  SifRoute,
  SifSubsystemInput,
} from "@/services/reliability-model-service";

/** Engine bounds (`sil.rs`). */
export const SIL_MAX_SUBSYSTEMS = 16;
export const SIL_MAX_CHANNELS = 8;
export const SIL_MAX_MISSION_HOURS = 1_000_000;
export const SIL_MIN_TEST_INTERVAL_HOURS = 1;
export const SIL_MIN_DURATION_HOURS = 0.001;
export const SIL_MAX_NAME_CHARS = 120;

/** One FIT is one failure per 10⁹ hours (the unit of safety manuals). */
export const FIT = 1e-9;
export const HOURS_PER_YEAR = 8760;
/** Mission offered by the "10 years" button: a common useful life for SIF elements. */
export const SIL_TYPICAL_MISSION_HOURS = 10 * HOURS_PER_YEAR;
/** Starting proof test interval of a new subsystem: one year (IEC 61508-6 Annex B examples). */
export const SIL_START_TEST_INTERVAL_HOURS = HOURS_PER_YEAR;
/** Starting MRT and MTTR of a new subsystem: 8 h (IEC 61508-6 Annex B examples). */
export const SIL_START_REPAIR_HOURS = 8;

/** A subsystem as typed in the form. */
export interface SubsystemForm {
  key: string;
  name: string;
  m: number;
  n: number;
  /** Dangerous failure rate of one channel, FIT. */
  lambdaDFit: number | null;
  /** Diagnostic coverage, %. */
  dcPct: number | null;
  /** Safe failure rate of one channel, FIT (Route 1H only). */
  lambdaSFit: number | null;
  /** Common-cause factors, % (used only with redundancy, M < N). */
  betaPct: number | null;
  betaDPct: number | null;
  testIntervalHours: number | null;
  staggered: boolean;
  /** First proof test of each channel, hours (staggered tests). */
  firstTests: (number | null)[];
  /** Proof test coverage, %. */
  ptcPct: number | null;
  testDurationHours: number | null;
  availableDuringTest: boolean;
  mrtHours: number | null;
  mttrHours: number | null;
  elementType: SifElementType | null;
  systematicCapability: number | null;
}

/** The function as typed in the form. */
export interface SifForm {
  demandMode: SifDemandMode;
  missionHours: number | null;
  route: SifRoute;
  route2hConfirmed: boolean;
  targetSil: number | null;
  subsystems: SubsystemForm[];
}

let keySeq = 0;
export function newSubsystemKey(): string {
  keySeq += 1;
  return `sif-${Date.now().toString(36)}-${keySeq}`;
}

/** A new subsystem: its name, 1oo1, failure data empty, test and repair values of Annex B. */
export function newSubsystem(name: string): SubsystemForm {
  return {
    key: newSubsystemKey(),
    name,
    m: 1,
    n: 1,
    lambdaDFit: null,
    dcPct: null,
    lambdaSFit: null,
    betaPct: null,
    betaDPct: null,
    testIntervalHours: SIL_START_TEST_INTERVAL_HOURS,
    staggered: false,
    firstTests: [],
    ptcPct: 100,
    testDurationHours: 0,
    availableDuringTest: true,
    mrtHours: SIL_START_REPAIR_HOURS,
    mttrHours: SIL_START_REPAIR_HOURS,
    elementType: null,
    systematicCapability: null,
  };
}

/** A new function: sensors, logic solver and final elements in series (IEC 61511). */
export function newSifForm(names: { sensors: string; logic: string; finals: string }): SifForm {
  return {
    demandMode: "low",
    missionHours: null,
    route: "route1h",
    route2hConfirmed: false,
    targetSil: null,
    subsystems: [
      newSubsystem(names.sensors),
      newSubsystem(names.logic),
      newSubsystem(names.finals),
    ],
  };
}

const finite = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
const pct = (v: number | null): v is number => finite(v) && v >= 0 && v <= 100;
const duration = (v: number | null): v is number =>
  finite(v) && (v === 0 || v >= SIL_MIN_DURATION_HOURS);

/** Common-cause factors are asked only with redundancy. */
export function isRedundant(s: Pick<SubsystemForm, "m" | "n">): boolean {
  return s.m < s.n;
}

/** First-test list resized to N channels (new channels empty). */
export function resizeFirstTests(list: (number | null)[], n: number): (number | null)[] {
  return Array.from({ length: n }, (_, i) => list[i] ?? null);
}

/** Field problems of a subsystem the screen marks before asking the engine. */
export function subsystemProblems(s: SubsystemForm, mission: number | null): string[] {
  const out: string[] = [];
  const name = s.name.trim();
  if (!name || name.length > SIL_MAX_NAME_CHARS) out.push("name");
  if (!(s.n >= 1 && s.n <= SIL_MAX_CHANNELS && s.m >= 1 && s.m <= s.n)) out.push("voting");
  if (!finite(s.lambdaDFit) || s.lambdaDFit < 0) out.push("lambdaD");
  if (!pct(s.dcPct)) out.push("dc");
  if (s.lambdaSFit != null && !(finite(s.lambdaSFit) && s.lambdaSFit >= 0)) out.push("lambdaS");
  if (isRedundant(s) && (!pct(s.betaPct) || !pct(s.betaDPct))) out.push("beta");
  const t1 = s.testIntervalHours;
  if (!finite(t1) || t1 < SIL_MIN_TEST_INTERVAL_HOURS) out.push("testInterval");
  if (!pct(s.ptcPct)) out.push("ptc");
  if (!duration(s.testDurationHours) || !duration(s.mrtHours) || !duration(s.mttrHours)) {
    out.push("times");
  } else if (finite(t1) && (s.testDurationHours ?? 0) + (s.mrtHours ?? 0) >= t1) {
    out.push("times");
  }
  if (finite(mission) && finite(t1) && mission < t1) out.push("missionShorter");
  if (s.staggered) {
    const ok =
      s.firstTests.length === s.n &&
      s.firstTests.every((f) => finite(f) && f > 0 && (!finite(mission) || f <= mission));
    if (!ok) out.push("firstTests");
  }
  return out;
}

export function missionOk(v: number | null): v is number {
  return finite(v) && v > 0 && v <= SIL_MAX_MISSION_HOURS;
}

function toSubsystemInput(s: SubsystemForm, route: SifRoute): SifSubsystemInput {
  const redundant = isRedundant(s);
  return {
    name: s.name.trim(),
    voting_m: s.m,
    channels_n: s.n,
    lambda_d_per_hour: (s.lambdaDFit ?? 0) * FIT,
    diagnostic_coverage: (s.dcPct ?? 0) / 100,
    lambda_s_per_hour: route === "route1h" && s.lambdaSFit != null ? s.lambdaSFit * FIT : null,
    beta: redundant ? (s.betaPct ?? 0) / 100 : 0,
    beta_d: redundant ? (s.betaDPct ?? 0) / 100 : 0,
    proof_test_interval_hours: s.testIntervalHours ?? 0,
    first_test_hours: s.staggered ? s.firstTests.map((f) => f ?? 0) : null,
    proof_test_coverage: (s.ptcPct ?? 0) / 100,
    test_duration_hours: s.testDurationHours ?? 0,
    available_during_test: s.availableDuringTest,
    mrt_hours: s.mrtHours ?? 0,
    mttr_hours: s.mttrHours ?? 0,
    element_type: route === "route1h" ? s.elementType : null,
    systematic_capability: s.systematicCapability,
  };
}

/** The engine input, or `null` while a field is missing or out of range. */
export function buildSifInput(form: SifForm): SifInput | null {
  if (!missionOk(form.missionHours)) return null;
  if (form.subsystems.length === 0 || form.subsystems.length > SIL_MAX_SUBSYSTEMS) return null;
  if (form.subsystems.some((s) => subsystemProblems(s, form.missionHours).length > 0)) return null;
  return {
    demand_mode: form.demandMode,
    mission_time_hours: form.missionHours,
    route: form.route,
    route_2h_data_confirmed: form.route === "route2h" && form.route2hConfirmed,
    target_sil: form.targetSil,
    subsystems: form.subsystems.map((s) => toSubsystemInput(s, form.route)),
  };
}

/** Rounds a value converted back from the engine unit (1e-9 × FIT is not exact in binary). */
const back = (v: number) => Number(v.toPrecision(9));

/** The form of a saved function. */
export function formFromInput(input: SifInput): SifForm {
  return {
    demandMode: input.demand_mode,
    missionHours: input.mission_time_hours,
    route: input.route,
    route2hConfirmed: input.route_2h_data_confirmed,
    targetSil: input.target_sil ?? null,
    subsystems: input.subsystems.map((s) => {
      const redundant = s.voting_m < s.channels_n;
      return {
        key: newSubsystemKey(),
        name: s.name,
        m: s.voting_m,
        n: s.channels_n,
        lambdaDFit: back(s.lambda_d_per_hour / FIT),
        dcPct: back(s.diagnostic_coverage * 100),
        lambdaSFit: s.lambda_s_per_hour == null ? null : back(s.lambda_s_per_hour / FIT),
        betaPct: redundant ? back(s.beta * 100) : null,
        betaDPct: redundant ? back(s.beta_d * 100) : null,
        testIntervalHours: s.proof_test_interval_hours,
        staggered: s.first_test_hours != null,
        firstTests: s.first_test_hours ?? [],
        ptcPct: back(s.proof_test_coverage * 100),
        testDurationHours: s.test_duration_hours,
        availableDuringTest: s.available_during_test,
        mrtHours: s.mrt_hours,
        mttrHours: s.mttr_hours,
        elementType: s.element_type ?? null,
        systematicCapability: s.systematic_capability ?? null,
      };
    }),
  };
}

/** SIL band limits of IEC 61508-1 (Table 2: PFDavg, Table 3: PFH), SIL 4 first. */
export function silBands(mode: SifDemandMode): number[] {
  return mode === "low" ? [1e-5, 1e-4, 1e-3, 1e-2, 1e-1] : [1e-9, 1e-8, 1e-7, 1e-6, 1e-5];
}
