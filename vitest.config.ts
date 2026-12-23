import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { partOf, slowestFirst } from './tests/parts.ts';

/**
 * Informational reports (tests/*.report.test.ts, e.g. the ~9-minute balance report) assert almost nothing,
 * so the default `npm test` skips them. `npm run balance` runs them with `--mode report`.
 */
const REPORTS = 'tests/**/*.report.test.ts';

/** The slowest files first, and parts of the same length for `--shard` (CI runs four of them at the same time). */
class SlowestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return slowestFirst(await super.sort(files), (f) => f.moduleId);
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    return partOf(files, index, count, (f) => f.moduleId);
  }
}

export default defineConfig(({ mode }) => ({
  test: {
    sequence: { sequencer: SlowestFirst },
    include: mode === 'report' ? [REPORTS] : ['tests/**/*.test.ts'],
    exclude: mode === 'report' ? ['**/node_modules/**'] : ['**/node_modules/**', REPORTS],
    environment: 'node',
    testTimeout: 120_000,
    // lets tests/agent-shape.test.ts ask V8 whether agents keep fast, shared object shapes
    execArgv: ['--allow-natives-syntax'],
  },
}));
