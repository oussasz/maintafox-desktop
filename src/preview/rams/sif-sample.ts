/**
 * Preview answers of the SIL tab (safety instrumented function) — preview harness only, never
 * shipped in the app. The figures are a coarse 1oo1 / MooN approximation, enough to lay out the
 * screen; the real calculation is `src-tauri/src/reliability/sil.rs`.
 */
type Args = Record<string, unknown> | undefined;

interface Sub {
  name: string;
  voting_m: number;
  channels_n: number;
  lambda_d_per_hour: number;
  diagnostic_coverage: number;
  proof_test_interval_hours: number;
  proof_test_coverage: number;
  systematic_capability?: number | null;
}
interface Input {
  demand_mode: "low" | "high";
  mission_time_hours: number;
  route: string;
  route_2h_data_confirmed?: boolean;
  target_sil?: number | null;
  subsystems: Sub[];
}

const silOf = (pfd: number) =>
  pfd < 1e-5 ? 4 : pfd < 1e-4 ? 3 : pfd < 1e-3 ? 2 : pfd < 1e-2 ? 1 : 0;

function resultOf(input: Input) {
  const subs = input.subsystems.map((s) => {
    const du = s.lambda_d_per_hour * (1 - s.diagnostic_coverage);
    const base = (du * s.proof_test_interval_hours) / 2;
    const redundancy = s.channels_n - s.voting_m;
    const pfd = redundancy > 0 ? base ** (redundancy + 1) * 6 : base;
    const hft = s.channels_n - s.voting_m;
    return {
      name: s.name,
      voting_m: s.voting_m,
      channels_n: s.channels_n,
      hardware_fault_tolerance: hft,
      pfd_avg: pfd,
      pfd_max: pfd * 1.8,
      pfh: du,
      contribution: 0,
      safe_failure_fraction: s.diagnostic_coverage,
      architecture_sil: silOf(pfd) > 0 ? Math.min(silOf(pfd) + 1, 4) : 1,
      iec_simplified: { pfd_avg: pfd * 1.02, pfh: du },
      iec_not_applicable: null,
      notes: [] as string[],
    };
  });
  const total = subs.reduce((a, s) => a + s.pfd_avg, 0) || 1e-9;
  subs.forEach((s) => {
    s.contribution = s.pfd_avg / total;
  });
  const probability = silOf(total);
  const caps = input.subsystems
    .map((s) => s.systematic_capability)
    .filter((c): c is number => typeof c === "number");
  const sc = caps.length ? Math.min(...caps) : null;
  const achieved = Math.min(probability, ...subs.map((s) => s.architecture_sil), sc ?? 4);
  const target = input.target_sil ?? null;
  const steps = 24;
  return {
    demand_mode: input.demand_mode,
    mission_time_hours: input.mission_time_hours,
    pfd_avg: total,
    pfd_max: total * 1.8,
    pfh: subs.reduce((a, s) => a + s.pfh, 0),
    risk_reduction_factor: 1 / total,
    iec_simplified: { pfd_avg: total * 1.02, pfh: subs.reduce((a, s) => a + s.pfh, 0) },
    probability_sil: probability,
    architecture_sil: Math.min(...subs.map((s) => s.architecture_sil)),
    systematic_capability: sc,
    achieved_sil: achieved,
    target_sil: target,
    meets_target: target == null ? null : achieved >= target,
    subsystems: subs,
    curve: Array.from({ length: steps + 1 }, (_, i) => {
      const t = (input.mission_time_hours * i) / steps;
      return { t_hours: t, pfd: total * (0.2 + 1.6 * ((t % 8760) / 8760)) };
    }),
    notes: [],
  };
}

const sample = (name: string, m: number, n: number, lambdaD: number, dc: number) => ({
  name,
  voting_m: m,
  channels_n: n,
  lambda_d_per_hour: lambdaD,
  diagnostic_coverage: dc,
  lambda_s_per_hour: lambdaD,
  beta: n > 1 ? 0.05 : 0,
  beta_d: n > 1 ? 0.02 : 0,
  proof_test_interval_hours: 8760,
  first_test_hours: null,
  proof_test_coverage: 0.9,
  test_duration_hours: 2,
  available_during_test: false,
  mrt_hours: 8,
  mttr_hours: 8,
  element_type: "type_a",
  systematic_capability: 2,
});

/** The first study opens with a saved function so the results can be seen straight away. */
const SAMPLE_INPUT: Input = {
  demand_mode: "low",
  mission_time_hours: 87_600,
  route: "route1h",
  route_2h_data_confirmed: false,
  target_sil: 2,
  subsystems: [
    sample("Capteurs", 1, 2, 1e-6, 0.6),
    sample("Unité logique", 1, 1, 2e-7, 0.9),
    sample("Actionneurs", 1, 2, 5e-7, 0.3),
  ],
};

const saved = new Map<number, unknown>([
  [
    1,
    {
      input: SAMPLE_INPUT,
      result: resultOf(SAMPLE_INPUT),
      saved_at: "2026-12-14T09:00:00Z",
      workspace: null,
    },
  ],
]);

export const SIF_ANSWERS: Record<string, (args: Args) => unknown> = {
  compute_reliability_sif: (args) => resultOf(args?.["input"] as Input),
};

export function savedSif(studyId: number): { sif: unknown } {
  return { sif: saved.get(studyId) ?? null };
}

/** Saves (with the layout) or takes off the function, then answers with the system model. */
export function saveSif(args: Args, systemModel: (args: Args) => unknown): unknown {
  const input = (args?.["input"] ?? {}) as {
    study_id: number;
    sif?: Input | null;
    workspace?: unknown;
  };
  if (input.sif) {
    const prev = saved.get(input.study_id) as { workspace?: unknown } | undefined;
    saved.set(input.study_id, {
      input: input.sif,
      result: resultOf(input.sif),
      saved_at: new Date().toISOString(),
      workspace: input.workspace ?? prev?.workspace ?? null,
    });
  } else {
    saved.delete(input.study_id);
  }
  return systemModel({ studyId: input.study_id });
}
