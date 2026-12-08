/**
 * Point availability of one repairable block over time, for the U(t) curve of Σ Calculer.
 *
 * The block follows the process the engine's simulation plays: it works for a Weibull time
 * (β, η), is repaired for an exponential time of mean MTTR, then is as good as new, and so on
 * (alternating renewal process). U(t) = D(t) + ∫ D(t − u) dM(u), D(x) the probability of being
 * down x hours after a renewal and M the renewal function of the work-then-repair cycle, solved on a
 * fine grid. For an exponential block it settles near
 * 1 / (1 + λ·MTTR), i.e. U = 1 − A ≈ λ·MTTR / (1 + λ·MTTR).
 *
 * The system's availability is then read by the engine itself: each block's A(t) is given as its
 * "reliability" and the engine combines them through the diagram (series, parallel, k out of n).
 */

/** Most grid steps (the work is quadratic in it). */
const MAX_STEPS = 4000;

const weibullCdf = (x: number, beta: number, eta: number) => 1 - Math.exp(-((x / eta) ** beta));
const expCdf = (x: number, mean: number) => 1 - Math.exp(-x / mean);

/**
 * A(t) at `points` equally spaced times t = mission · i / points, i = 1…points.
 * Throws nothing: a value outside the model (β, η or MTTR not positive) gives `null`.
 */
export function blockAvailability(
  beta: number,
  eta: number,
  mttr: number,
  mission: number,
  points: number,
): number[] | null {
  if (![beta, eta, mttr, mission].every((v) => Number.isFinite(v) && v > 0) || points < 1) {
    return null;
  }
  // Grid fine enough for the repair time, whole steps per point.
  const perPoint = Math.max(
    4,
    Math.min(Math.ceil((4 * mission) / (points * mttr)), Math.floor(MAX_STEPS / points)),
  );
  const n = perPoint * points;
  const dt = mission / n;
  const f = new Float64Array(n + 1); // probability the work ends in step k
  const g = new Float64Array(n + 1); // probability the repair ends in step k
  let fPrev = 0;
  let gPrev = 0;
  for (let k = 1; k <= n; k++) {
    const fk = weibullCdf(k * dt, beta, eta);
    const gk = expCdf(k * dt, mttr);
    f[k] = fk - fPrev;
    g[k] = gk - gPrev;
    fPrev = fk;
    gPrev = gk;
  }
  // Probability a work-then-repair cycle ends in step k (each ends mid-step: k = i + j − 1).
  const c = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) {
    const fi = f[i] as number;
    if (fi === 0) continue;
    for (let j = 1; i + j - 1 <= n; j++)
      c[i + j - 1] = (c[i + j - 1] as number) + fi * (g[j] as number);
  }
  // Renewals (the block back to as good as new) in step k.
  const m = new Float64Array(n + 1);
  for (let k = 1; k <= n; k++) {
    let s = c[k] as number;
    for (let l = 1; l < k; l++) s += (c[l] as number) * (m[k - l] as number);
    m[k] = s;
  }
  // Probability of being down at step x after a renewal at time 0: failed in some step i (at a
  // uniform instant of it) and not yet repaired. Computed as unavailability, not as 1 − R − …: U is
  // small and a difference of two numbers near 1 would lose it to the grid. The mean of the repair
  // survival over a step is (1 − q) / h with q = e^−h, h = step / MTTR, so a coarse step stays exact.
  const h = dt / mttr;
  const q = Math.exp(-h);
  const w = h > 1e-12 ? (1 - q) / h : 1;
  const d = new Float64Array(n + 1);
  for (let x = 1; x <= n; x++) d[x] = q * (d[x - 1] as number) + (f[x] as number) * w;
  const out: number[] = [];
  for (let p = 1; p <= points; p++) {
    const j = p * perPoint;
    let u = d[j] as number;
    for (let k = 1; k < j; k++) u += (m[k] as number) * (d[j - k] as number);
    out.push(1 - Math.min(1, Math.max(0, u)));
  }
  return out;
}
