/**
 * Long-run stability, second scenario (the last preset): see tests/longrun.test.ts and tests/longrun-run.ts.
 * A separate file so vitest runs it in parallel with the first one.
 */
import { describe } from 'vitest';
import { LONGRUN_PICKS, longRun } from './longrun-run';

describe('long run', () => {
  longRun(LONGRUN_PICKS[1]);
});
