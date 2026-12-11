/**
 * Preview answers of the availability models (Markov, Petri) — preview harness only, never
 * shipped in the app. The Markov chain is built and solved here with the same rules as the Rust
 * engine; the "simulation" answer is the chain's figures with a spread, enough to lay out the screen.
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- fixed-size matrices of a preview stand-in */
type Args = Record<string, unknown> | undefined;

interface Arch {
  mode: "active" | "standby";
  units: number;
  required: number;
  crews: number;
  start_failure: number;
  common_cause_beta: number;
}
interface Chain {
  states: { id: string; label: string; up: boolean }[];
  transitions: { from: string; to: string; rate_per_hour: number }[];
}

const HOURS_PER_YEAR = 8766;

const TEMPLATE_ARCH: Record<string, Arch> = {
  single: {
    mode: "active",
    units: 1,
    required: 1,
    crews: 1,
    start_failure: 0,
    common_cause_beta: 0,
  },
  active_1oo2: {
    mode: "active",
    units: 2,
    required: 1,
    crews: 1,
    start_failure: 0,
    common_cause_beta: 0,
  },
  standby: {
    mode: "standby",
    units: 2,
    required: 1,
    crews: 1,
    start_failure: 0,
    common_cause_beta: 0,
  },
  two_of_three: {
    mode: "active",
    units: 3,
    required: 2,
    crews: 1,
    start_failure: 0,
    common_cause_beta: 0,
  },
};

function redundancyChain(a: Arch, up: number, down: number): Chain {
  const lambda = 1 / up;
  const mu = 1 / down;
  const n = a.units;
  const states = Array.from({ length: n + 1 }, (_, j) => ({
    id: `f${j}`,
    label: String(j),
    up: n - j >= a.required,
  }));
  const rates = new Map<string, number>();
  const add = (from: number, to: number, r: number) => {
    if (r <= 0 || from === to) return;
    const key = `${from}>${to}`;
    rates.set(key, (rates.get(key) ?? 0) + r);
  };
  for (let j = 0; j <= n; j++) {
    const alive = n - j;
    if (a.mode === "active") {
      if (alive >= 2) {
        add(j, j + 1, alive * (1 - a.common_cause_beta) * lambda);
        add(j, n, a.common_cause_beta * lambda);
      } else if (alive === 1) {
        add(j, j + 1, lambda);
      }
    } else if (alive > 0) {
      const running = Math.min(a.required, alive);
      const spares = alive - running;
      const p = a.start_failure;
      const rate = running * lambda;
      for (let i = 0; i < spares; i++) add(j, j + 1 + i, rate * p ** i * (1 - p));
      add(j, j + 1 + spares, rate * p ** spares);
    }
    if (j > 0) {
      const repair = Math.min(j, a.crews) * mu;
      const downBefore = alive < a.required;
      add(j, j - 1, a.mode === "standby" && downBefore ? repair * (1 - a.start_failure) : repair);
    }
  }
  const transitions = [...rates].map(([k, r]) => {
    const [f, t] = k.split(">").map(Number) as [number, number];
    return { from: `f${f}`, to: `f${t}`, rate_per_hour: r };
  });
  return { states, transitions };
}

function solve(chain: Chain) {
  const n = chain.states.length;
  const idx = new Map(chain.states.map((s, i) => [s.id, i]));
  const q = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (const t of chain.transitions) {
    const i = idx.get(t.from)!;
    const j = idx.get(t.to)!;
    q[i]![j]! += t.rate_per_hour;
    q[i]![i]! -= t.rate_per_hour;
  }
  // πQ = 0 with Σπ = 1: transpose, replace the last equation by the normalisation.
  const m = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n + 1 }, (_, c) => (c === n ? 0 : q[c]![r]!)),
  );
  m[n - 1] = new Array<number>(n + 1).fill(1);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    [m[c], m[piv]] = [m[piv]!, m[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  const pi = m.map((row, i) => row[n]! / row[i]!);
  const availability = chain.states.reduce((s, st, i) => s + (st.up ? pi[i]! : 0), 0);
  let freq = 0;
  for (const t of chain.transitions) {
    const i = idx.get(t.from)!;
    const j = idx.get(t.to)!;
    if (chain.states[i]!.up && !chain.states[j]!.up) freq += pi[i]! * t.rate_per_hour;
  }
  return {
    states: chain.states.map((s, i) => ({ ...s, probability: pi[i]! })),
    availability,
    failures_per_year: freq * HOURS_PER_YEAR,
    mean_up_time_hours: freq > 0 ? availability / freq : null,
    mean_down_time_hours: freq > 0 ? (1 - availability) / freq : null,
  };
}

interface MarkovSpec {
  template: string;
  architecture?: Arch | null;
  times?: { mean_up_hours: number; mean_down_hours: number } | null;
  custom?: Chain | null;
}

function markovOf(spec: MarkovSpec) {
  const chain =
    spec.template === "custom"
      ? spec.custom!
      : redundancyChain(
          spec.architecture ?? TEMPLATE_ARCH[spec.template]!,
          spec.times!.mean_up_hours,
          spec.times!.mean_down_hours,
        );
  const solution = solve(chain);
  return {
    chain,
    solution,
    unavailability_hours_per_year: (1 - solution.availability) * HOURS_PER_YEAR,
  };
}

interface PetriSpec {
  architecture: Arch;
  life:
    | { kind: "exponential"; mean_up_hours: number }
    | { kind: "weibull"; beta: number; eta: number };
  mean_down_hours: number;
  mission_hours: number;
  trials: number;
  seed: number;
  life_from_study_fit?: boolean;
  source_equipment_id?: number | null;
}

/** Γ(1 + 1/β) by Stirling–Lanczos, for the Weibull mean life. */
function gamma1p(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  const z = x;
  let s = c[0]!;
  for (let i = 1; i < g + 2; i++) s += c[i]! / (z + i);
  const t = z + g + 0.5;
  return Math.sqrt(2 * Math.PI) * t ** (z + 0.5) * Math.exp(-t) * s;
}

function petriOf(spec: PetriSpec) {
  const up =
    spec.life.kind === "exponential"
      ? spec.life.mean_up_hours
      : spec.life.eta * gamma1p(1 / spec.life.beta);
  const ref = solve(redundancyChain(spec.architecture, up, spec.mean_down_hours));
  const years = spec.mission_hours / HOURS_PER_YEAR;
  const outages = ref.failures_per_year * years;
  const down = (1 - ref.availability) * spec.mission_hours;
  const spread = (mean: number, rel: number) => ({
    mean,
    p05: Math.max(0, mean * (1 - rel)),
    p50: mean,
    p95: mean * (1 + rel),
  });
  const busy = Math.min(
    1,
    (spec.architecture.units * spec.mean_down_hours) / up / spec.architecture.crews,
  );
  return {
    trials: spec.trials,
    seed: spec.seed,
    mission_hours: spec.mission_hours,
    availability: {
      mean: ref.availability,
      p05: Math.max(0, 1 - (1 - ref.availability) * 2.4),
      p50: ref.availability,
      p95: 1,
    },
    system_failures: spread(outages, 0.9),
    downtime_hours: spread(down, 1.2),
    failures_per_year: ref.failures_per_year,
    mean_down_time_hours: ref.mean_down_time_hours,
    mission_reliability: Math.exp(-outages),
    crew_occupancy: busy,
    waiting_share: spec.architecture.crews >= spec.architecture.units ? 0 : busy * 0.08,
    unit_failures: (spec.architecture.units * spec.mission_hours) / up,
    failed_starts:
      spec.architecture.mode === "standby"
        ? (spec.mission_hours / up) * spec.architecture.start_failure
        : 0,
    markov_reference:
      spec.life.kind === "exponential"
        ? { availability: ref.availability, failures_per_year: ref.failures_per_year }
        : null,
  };
}

const saved = new Map<number, { markov: unknown; petri: unknown }>();

function source(equipmentId: number | null | undefined, fit: boolean) {
  return {
    captured_at: new Date().toISOString(),
    period_start: "2024-01-01",
    period_end: "2026-11-30",
    equipment_id: equipmentId ?? null,
    asset_code: equipmentId === 1 ? "P-101" : equipmentId === 4 ? "P-102" : null,
    asset_name:
      equipmentId === 1
        ? "Pompe alimentation chaudière"
        : equipmentId === 4
          ? "Pompe alimentation chaudière (secours)"
          : null,
    failures: equipmentId === 1 ? 9 : equipmentId === 4 ? 5 : null,
    hours: equipmentId === 1 ? 29600 : equipmentId === 4 ? 29000 : null,
    mtbf_hours: equipmentId === 1 ? 3289 : equipmentId === 4 ? 5800 : null,
    mean_down_time_hours: equipmentId === 1 ? 31 : equipmentId === 4 ? 24 : null,
    calendar_basis: true,
    fit: fit ? ([2.1, 4200] as [number, number]) : null,
  };
}

/** The saved availability models of a study, for the system model answer. */
export function savedAvailability(studyId: number): { markov: unknown; petri: unknown } {
  if (!saved.has(studyId) && studyId === 1) {
    const spec = {
      template: "active_1oo2",
      architecture: { ...TEMPLATE_ARCH["active_1oo2"]!, common_cause_beta: 0.05 },
      times: { mean_up_hours: 3258, mean_down_hours: 31 },
      custom: null,
      source_equipment_id: 1,
    };
    saved.set(1, {
      markov: {
        model_id: 501,
        row_version: 1,
        title: "Markov",
        spec,
        result: markovOf(spec),
        source: source(1, false),
        saved_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      },
      petri: null,
    });
  }
  return saved.get(studyId) ?? { markov: null, petri: null };
}

export const AVAILABILITY_ANSWERS: Record<string, (args: Args) => unknown> = {
  evaluate_reliability_availability_markov: (args) => markovOf(args?.["input"] as MarkovSpec),
  simulate_reliability_redundancy: (args) => petriOf(args?.["input"] as PetriSpec),
};

/** Saves or clears the models, then answers with the study's system model. */
export function saveAvailability(args: Args, systemModel: (args: Args) => unknown): unknown {
  const input = (args?.["input"] ?? {}) as {
    study_id: number;
    markov?: MarkovSpec & { source_equipment_id?: number | null };
    petri?: PetriSpec;
    clear_markov?: boolean;
    clear_petri?: boolean;
  };
  const cur = savedAvailability(input.study_id);
  const now = new Date().toISOString();
  const next = { ...cur };
  if (input.clear_markov) next.markov = null;
  if (input.clear_petri) next.petri = null;
  if (input.markov) {
    next.markov = {
      model_id: 501,
      row_version: 2,
      title: "Markov",
      spec: input.markov,
      result: markovOf(input.markov),
      source: source(input.markov.source_equipment_id, false),
      saved_at: now,
    };
  }
  if (input.petri) {
    next.petri = {
      model_id: 601,
      row_version: 1,
      title: "Petri",
      spec: input.petri,
      result: petriOf(input.petri),
      source: source(input.petri.source_equipment_id, Boolean(input.petri.life_from_study_fit)),
      saved_at: now,
    };
  }
  saved.set(input.study_id, next);
  return systemModel({ studyId: input.study_id });
}
