import { defineConfig } from 'vitest/config';

/**
 * Informational reports (tests/*.report.test.ts, e.g. the ~9-minute balance report) assert almost nothing,
 * so the default `npm test` skips them. `npm run balance` runs them with `--mode report`.
 */
const REPORTS = 'tests/**/*.report.test.ts';

export default defineConfig(({ mode }) => ({
  test: {
    include: mode === 'report' ? [REPORTS] : ['tests/**/*.test.ts'],
    exclude: mode === 'report' ? ['**/node_modules/**'] : ['**/node_modules/**', REPORTS],
    environment: 'node',
    testTimeout: 120_000,
    // lets tests/agent-shape.test.ts ask V8 whether agents keep fast, shared object shapes
    execArgv: ['--allow-natives-syntax'],
  },
}));
