import type { MeanStats } from '@lever/schemas';

// Seeded data generators for the simulation tests (spec 002, 8.6). They only produce data; the
// statistics under test live in src/ and are the author's.

export type Rng = () => number;

/** Small, fast, deterministic PRNG: the same seed always gives the same sequence. */
export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Standard normal draw by Box-Muller. */
export function normal(rng: Rng): number {
  const u = 1 - rng(); // (0, 1], so the log is finite
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function bernoulli(rng: Rng, p: number): number {
  return rng() < p ? 1 : 0;
}

export interface MeanSimulation {
  n: number;
  mean: number;
  sd: number;
  /** Correlation between the covariate x and the outcome y; leave out for no covariate. */
  rho?: number;
  xMean?: number;
  xSd?: number;
}

/** Draws n users and accumulates sum(y), sum(y^2) and, with rho, sum(x), sum(x^2), sum(xy). */
export function simulateMeanStats(spec: MeanSimulation, rng: Rng): MeanStats {
  const { n, mean, sd, rho, xMean = 0, xSd = 1 } = spec;
  let sumY = 0;
  let sumY2 = 0;
  let sumX = 0;
  let sumX2 = 0;
  let sumXY = 0;
  for (let i = 0; i < n; i += 1) {
    const zx = normal(rng);
    const noise = normal(rng);
    const x = xMean + xSd * zx;
    const y = mean + sd * (rho === undefined ? noise : rho * zx + Math.sqrt(1 - rho * rho) * noise);
    sumY += y;
    sumY2 += y * y;
    sumX += x;
    sumX2 += x * x;
    sumXY += x * y;
  }
  return {
    kind: 'mean',
    n,
    sumY,
    sumY2,
    cuped: rho === undefined ? null : { sumX, sumX2, sumXY },
  };
}

/** Conversion outcomes are 0 or 1, so sum(y^2) equals sum(y). */
export function simulateConversionStats(spec: { n: number; p: number }, rng: Rng): MeanStats {
  let converted = 0;
  for (let i = 0; i < spec.n; i += 1) {
    converted += bernoulli(rng, spec.p);
  }
  return { kind: 'mean', n: spec.n, sumY: converted, sumY2: converted, cuped: null };
}
