/** Default runs per property for `npm test`; CI (`prop-fuzz`) and the nightly raise it through FC_RUNS. */
export const DEFAULT_RUNS = 200;

/** Runs per property: FC_RUNS from the environment when it is a positive integer, else 200. */
export function fcRuns(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.FC_RUNS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RUNS;
}

/**
 * Seed of every property under StrykerJS (it sets STRYKER_MUTATOR_WORKER in its workers). `@fast-check/vitest`
 * names a `test.prop` "<label> (with seed=<seed>)"; with a random seed the name changes between Stryker's dry run
 * and each mutant run, Stryker's test filter then matches nothing and every property test is silently skipped
 * (the mutants they would kill survive). A fixed seed keeps the names, and the mutation run deterministic.
 */
export const STRYKER_SEED = 20261218;

/**
 * Parameters for every property in the repo. fast-check prints the seed and the shrunk counterexample on
 * failure; replay with FC_SEED=<seed> (or `{ seed, path }`).
 */
export function fcParams(extra: { numRuns?: number } = {}): { numRuns: number; seed?: number } {
  const raw = process.env.FC_SEED ?? (process.env.STRYKER_MUTATOR_WORKER === undefined ? undefined : String(STRYKER_SEED));
  const seed = Number(raw);
  const fixed = raw !== undefined && Number.isInteger(seed) ? { seed } : {};
  return { numRuns: fcRuns(), ...fixed, ...extra };
}
