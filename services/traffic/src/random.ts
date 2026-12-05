// Seeded random sources for synthetic traffic (plan-traffic, D4). This is sampling to generate
// data with a known truth, not experiment statistics: no estimator, interval or test lives here,
// and nothing here assigns variants (that is `getVariant`).

/** A source of uniform numbers in [0, 1). */
export type Rng = () => number;

/** mulberry32: small, fast and good enough for simulation; deterministic for a seed. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Seed of the n-th user's own stream (splitmix32 finalizer), so a user's behaviour does not depend
 * on the order or concurrency in which users run.
 */
export function deriveSeed(seed: number, index: number): number {
  let z = (Math.imul(seed >>> 0, 0x9e3779b1) + Math.imul(index + 1, 0x85ebca6b)) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
  return (z ^ (z >>> 15)) >>> 0;
}

export function bernoulli(rng: Rng, probability: number): boolean {
  return rng() < probability;
}

/** Standard normal draw (Box-Muller). */
export function standardNormal(rng: Rng): number {
  const u1 = 1 - rng(); // (0, 1], so the log is finite
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Log-normal value with arithmetic mean `mean` and log-scale sd `sigma`, from a normal draw `z`. */
export function lognormal(z: number, mean: number, sigma: number): number {
  return Math.exp(Math.log(mean) - (sigma * sigma) / 2 + sigma * z);
}

/** Uniform integer in [min, max]. */
export function uniformInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

/** Gamma(shape, 1) draw (Marsaglia-Tsang; boosted for shape < 1), for Dirichlet sampling. */
export function gamma(rng: Rng, shape: number): number {
  if (shape < 1) {
    const u = 1 - rng(); // (0, 1]
    return gamma(rng, shape + 1) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = standardNormal(rng);
    const v = Math.pow(1 + c * x, 3);
    if (v <= 0) continue;
    const u = 1 - rng();
    if (Math.log(u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}
