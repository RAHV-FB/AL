/**
 * Long-run stability (QA-owned): 20k ticks (≈ 33 in-game days at the default dayLength) on the first preset.
 * The checks are in tests/longrun-run.ts; tests/longrun-2.test.ts runs the last preset in a parallel worker.
 * Override the length with AL_LONGRUN_TICKS=5000 (and the heap allowance with AL_LONGRUN_HEAP_MB) for a quicker local run.
 */
import { describe } from 'vitest';
import { LONGRUN_PICKS, longRun } from './longrun-run';

describe('long run', () => {
  longRun(LONGRUN_PICKS[0]);
});
