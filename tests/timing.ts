/**
 * Timing helpers for the few tests that assert a time budget (tests/perf.bench, tests/ecology).
 *
 * Wall-clock time depends on how busy the machine is: vitest runs test files in parallel and CI runners
 * are shared, so a wall-clock budget fails at random. These helpers measure the CPU time of this process
 * instead (process.cpuUsage, user + system), which barely changes with load, and scale every budget by
 * 2 when the CI environment variable is set (slower runner hardware). AL_TIME_SCALE overrides the factor.
 * No Node types here (tsconfig `"types": []`), so process is reached through globalThis.
 */
type CpuProcess = {
  env?: Record<string, string | undefined>;
  cpuUsage?: () => { user: number; system: number };
};

const proc = (globalThis as unknown as { process?: CpuProcess }).process;

/** CPU time used by this process so far, in ms (wall clock where process.cpuUsage is missing). */
export function cpuMs(): number {
  if (proc?.cpuUsage) {
    const u = proc.cpuUsage();
    return (u.user + u.system) / 1000;
  }
  return performance.now();
}

/** Factor applied to time budgets: AL_TIME_SCALE if set, else 2 on CI, else 1. */
export function timeScale(): number {
  const raw = Number(proc?.env?.['AL_TIME_SCALE']);
  if (Number.isFinite(raw) && raw > 0) return raw;
  const ci = proc?.env?.CI;
  return ci && ci !== 'false' && ci !== '0' ? 2 : 1;
}

/** A time budget in ms, scaled for the machine the tests run on. */
export function timeBudget(ms: number): number {
  return ms * timeScale();
}
