/** Default runs per property for `npm test`; CI (`prop-fuzz`) and the nightly raise it through FC_RUNS. */
export const DEFAULT_RUNS = 200;

/** Runs per property: FC_RUNS from the environment when it is a positive integer, else 200. */
export function fcRuns(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.FC_RUNS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RUNS;
}

/**
 * Parameters for every property in the repo. fast-check prints the seed and the shrunk counterexample on
 * failure; replay with FC_SEED=<seed> (or `{ seed, path }`).
 */
export function fcParams(extra: { numRuns?: number } = {}): { numRuns: number; seed?: number } {
  const seed = Number(process.env.FC_SEED);
  const fixed = process.env.FC_SEED !== undefined && Number.isInteger(seed) ? { seed } : {};
  return { numRuns: fcRuns(), ...fixed, ...extra };
}
