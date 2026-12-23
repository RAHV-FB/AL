# Verification

How to verify an Artificial Life build, and the results of each recorded run. Record only results you ran yourself, and note the date, the commit and which modules were complete at the time.

## Commands

```bash
npm ci                                   # clean install (Node 22)
npm run typecheck                        # tsc --noEmit over src/, tests/, scripts/
npm test -- --silent=false               # full vitest suite with printed reports
npm run bench                            # perf benchmark alone (cleanest numbers)
npm run balance                          # per-day balance tables
npm run measure                          # all experiments at the same time, as one table for this file
npm run build                            # → dist/index.html (single self-contained file)
node scripts/browser-smoke.mjs           # headless Chromium on dist/index.html + docs/screenshot.png
npm run audit:ui                         # every control of dist/index.html in headless Chromium
```

Environment knobs, with their defaults: `AL_INVARIANT_TICKS` (3000), `AL_LONGRUN_TICKS` (20000), `AL_LONGRUN_HEAP_MB` (150), `AL_PERF_BUDGET_MS` (25), `AL_TIME_SCALE` (the factor for time budgets: 1, or 2 when `CI` is set), `AL_BALANCE_DAYS` (12), `AL_BALANCE_SCENARIO`, `AL_SEED` (42).

## Release checklist

The recorded results below refer to these checks by number.

| # | Check | Command |
| --- | --- | --- |
| 1 | Typecheck is clean | `npm run typecheck` |
| 2 | All tests pass, including save/load (not skipped) | `npm test -- --silent=false` |
| 3 | Mean ms per tick at about 1000 agents | `npm run bench` |
| 4 | A 20k-tick long run stays bounded, with no heap growth | `npx vitest run tests/longrun.test.ts tests/longrun-2.test.ts --silent=false` |
| 5 | No preset goes extinct unintentionally within 12 days | `npm run measure` (or `npm run balance`, day by day) |
| 6 | The build produces one file that works from file:// | `npm run build` and open `dist/index.html` |
| 7 | The browser smoke test passes (no console errors, non-blank canvas, controls respond) | `node scripts/browser-smoke.mjs` |
| 8 | The GitHub Pages deploy is green and https://rahv-fb.github.io/AL/ loads | Actions tab and browser |
| 9 | Each preset shows its "look for" behavior (manual) | open each preset, about 2 minutes at high speed |
| 10 | Every control does what it says, in a real browser | `npm run audit:ui` |

## Recorded results

The newest section is last. On 2026-12-23 the rules of the simulation changed (version 2, the `rules=2` in links). Populations, causes of death, genes and times per tick in a section that begins with "Measured before the rules of 2026-12-23" cannot be repeated with this version.

### 2026-11-05: mid-integration snapshot (QA engineer)

Measured before the rules of 2026-12-23.

The tree was the base commit `ec3719b` plus uncommitted work in progress. `genetics.ts`, `stats.ts` and `lifecycle.ts` (metabolism) had landed, along with parts of the UI and render code. These modules were still stubs: `brain.ts` (agents only wandered and never ate), `interventions.ts` (only `spawn`), `ecology.ts`, `social.ts`, `disease.ts`, `disasters.ts`, `world.ts` (flat grass), `persistence.ts` (threw "not implemented") and `presets.ts` (only `eden`). These numbers therefore validate the test harness only.

`npx vitest run --silent=false` reported 6 files passed, with 14 tests passed and 1 skipped:

- The skipped test was save, load and continue, because `serializeSim` was still "not implemented".
- Determinism passed. The same seed and the same scripted interventions gave identical hashes at 7 checkpoints, different seeds differed, the intervention-log replay matched, and `Math.random` was never called.
- `eden` held all invariants for 3,000 ticks (0.36 ms/tick). The intervention barrage peaked at 1,000 agents (the cap held) and passed. The wall and deep-water paint checks were not exercised yet, because `interventions.ts` was a stub.
- The long run, 20,000 ticks on `eden` with seeds 777 and 778, took 3.1 s and 2.2 s. The footprint stayed bounded (667 stat samples, 120 lineage records), and the heap went from 13.1 to 17.6 MB and from 18.6 to 16.2 MB.
- Performance with the stub brain, which is not representative:

  | Agents | Ticks | Mean ms/tick | p50 | p95 | Max |
  | --- | --- | --- | --- | --- | --- |
  | 1,000 at start and end | 500 | 0.53 | 0.46 | 1.17 | 10.13 |
  | 120 (default) | 500 | 0.15 | n/a | 0.19 | n/a |

- In the balance report `eden` starved to extinction by day 3 (120, then 55, then 0), all deaths by starvation, while total world food stayed untouched at 175.0k. Lifecycle's metabolism had landed but the brain stub never ate, so this was expected to resolve when `brain.ts` landed.

`node scripts/browser-smoke.mjs` passed against the stub-UI build: a 2880×1800 canvas with 194 distinct colors and a luminance standard deviation of 10.1, and no console errors. The Pause, Play and speed buttons did not exist yet.

### 2026-11-05: integration run (Linux container, Node 22, 4 vCPU)

Measured before the rules of 2026-12-23.

`npx vitest run --exclude tests/balance.report.test.ts --silent=false`: 17 test files, 229 tests passed, 0 failed.

Every preset held all invariant checks over 3000 ticks:

| Preset | Population at tick 3000 | Peak | Births | Deaths | Tribes | ms/tick |
| --- | --- | --- | --- | --- | --- | --- |
| eden | 1000 | 1000 | 850 | 0 | 38 | 3.26 |
| fittest | 175 | 321 | 237 | 242 | 13 | 1.86 |
| two-civs | 856 | 856 | 637 | 1 | 31 | 2.94 |
| evolab | 805 | 805 | 626 | 1 | 30 | 2.18 |
| collapse | 1400 | 1400 | 1240 | 0 | 39 | 4.25 |
| plague-island | 857 | 857 | 758 | 106 | 32 | 2.66 |
| predators | 970 | 970 | 759 | 1 | 37 | 2.44 |

In `tests/perf.bench.test.ts`, 1000 agents took a mean of 4.47 ms per tick (p50 3.77, p95 8.72, max 32.9), about 224 ticks/s. The default eden population (~228) took 1.68 ms per tick.

In `tests/longrun.test.ts`, eden ran 20,000 ticks at 7.29 ms/tick with the heap going from 28.4 to 24.4 MB, and predators ran 20,000 ticks at 2.18 ms/tick with the heap going from 27.4 to 38.3 MB. Both stayed bounded, with all state arrays within `LIMITS`.

Identical seeds and interventions gave identical hashes, replaying the intervention log reproduced the original hash, and save, load and continue matched the uninterrupted run.

`npm run build && node scripts/browser-smoke.mjs` produced a single-file `dist/index.html` (358 kB) that loaded over `file://` with no console errors. The canvas rendered 590 distinct colors, and the screenshot went to `docs/screenshot.png`.

In the 12-day headless balance report (`npm run balance`), populations boomed, then thinned out in winter (days 9 to 11). Most presets survived at reduced numbers, and `collapse` collapsed, as designed.

### 2026-11-18: requirements and documentation audit

Measured before the rules of 2026-12-23.

The requirements and docs auditor ran this audit against baseline `7d0a909`. Four other auditors were editing `src/` in the same working tree at the same time, so measurements on the working tree are marked as such. At the time, [`docs/REQUIREMENTS.md`](REQUIREMENTS.md) traced 74 requirements: 69 Done, 5 Partial, 0 Missing.

| # | Check | What was run | Result |
| --- | --- | --- | --- |
| 6 | The release file matches the committed source | Built `git archive HEAD` in a scratch folder with `npx vite build`, then compared it with `cmp` | Pass. `release/artificial-life.html` is byte-identical to the fresh build of `7d0a909` (357,853 bytes). It was a manual copy; no npm script produced it yet. |
| 6/7 | The release file works from `file://` | `node scripts/browser-smoke.mjs --url file:///…/release/artificial-life.html --no-screenshot --wait 3000` | Pass: 1624×1696 canvas, 606 distinct colors, luminance sd 53.6, no console errors and no failed requests. The script's "speed" click landed on the Eden experiment button, though, because the speed buttons have `role="radio"` and `/fast/` matches the Eden tagline. It also never found the 1× button, so only play/pause and the keys were really exercised. |
| 8 | GitHub Pages deploy is green and the site loads | Read-only GitHub Actions API calls | Fail. CI run #6 on `7d0a909` passed. All five Pages runs (#2 to #6, the last being 42089509958 on `7d0a909`) passed the `build` job but failed the `deploy` job, which never got a runner and stopped after about 2 seconds. No deployment had ever succeeded. The repository had one branch, `claude/artificial-life-simulator-8iuk86`. The site was not fetched. The fix belonged in the repository settings: set the Pages source to GitHub Actions, and allow the branch in the `github-pages` environment. |
| 5 | Balance of `fittest` over 12 days (the speed gene, the crash) | A temporary vitest file, seeds 42 and 7 | See the table below. |
| | Saving during a replay (gap G1) | A temporary vitest file, on the baseline and again on the working tree | Defect confirmed. The replay reproduced the original hash, but a save taken at tick 50 during the replay, loaded and run to tick 300, diverged: its intervention log had 0 entries instead of 1. |
| | Intervention-log cap (gap G2) | A temporary vitest file, on the baseline and again on the working tree | Defect confirmed. A spawn followed by 5,000 Add food stamps left only the last 5,000 entries in the log, so the spawn was lost and the replay diverged. |
| | Requirements and README drift | `npx vitest run tests/spec-requirements.test.ts` | Pass, 16 of 16 (2026-11-19 00:10 UTC, working tree). The file checks the required traits, behaviors, shocks and presets. It also checks that every tool and intervention is explained, applied and logged through `sim.enqueue`; that every parameter has an explained slider that applies live and is clamped; that the release file is self-contained; that the sources make no network calls; that the gene pool shifts under selection; and that the README's presets, tools, overlays, toggles, shortcuts, counts, defaults, caps, files, npm scripts and CI claims match the code. |
| 1 | Typecheck | `npx tsc --noEmit` | Pass, except for other auditors' temporary files. The full run failed only in `tests/core-tmp-dump.test.ts`, another auditor's temporary file that uses `process`. Excluding `tests/*-tmp-*.test.ts` gave exit code 0. |

`fittest` at baseline `7d0a909`, where population is the end-of-day count and speed is the mean speed gene:

| Day | Seed 42 population | Seed 42 speed | Seed 7 population | Seed 7 speed |
| --- | --- | --- | --- | --- |
| 0 | 180 | 0.48 | 180 | 0.46 |
| 3 | 300 | 0.55 | 316 | 0.52 |
| 6 | 50 | 0.63 | 150 | 0.62 |
| 9 | 14 | 0.82 | 21 | 0.76 |
| 12 | 6 | 0.88 | 15 | 0.75 |

The population first grew to about 300. A starvation crash followed on days 4 to 8, killing up to 110 agents a day, and later deaths were mostly from old age. At baseline the loners formed up to 15 tribes in seed 42 and 21 in seed 7. Efficiency did not rise: it moved from 0.49 to 0.33 in seed 42 and stayed at 0.48 in seed 7, which contradicted the preset's in-app "look for" text (`presets.ts:118`).

On the working tree at 2026-11-19 00:10 UTC, with other auditors' fixes in progress, the population was 249/250 on day 1, 169/152 on day 6 and 15/15 on day 12 (seeds 42/7). The speed gene rose from 0.48 to 0.71 and from 0.46 to 0.75, efficiency fell to 0.44, and the loners formed 2 to 4 tribes.

The audit made these README corrections:

- The offline file was corrected to `release/artificial-life.html`, because `dist/` is gitignored.
- The online link said that no deployment had succeeded yet.
- The `Esc` row was changed to match the UI auditor's change: Esc deselects, stops following and switches back to Inspect.
- Missing shortcuts and mouse actions were added.
- The CI and Pages triggers were described correctly, with a note that the Pages workflow does not run tests.
- The architecture file list was completed.
- The limitations gained the replay-log cap, saving mid-replay and the single resource type.

### 2026-11-19: independent re-check of the documentation audit

Measured before the rules of 2026-12-23.

A second verifier re-ran the audit's checks against the working tree: baseline `7d0a909` plus the other auditors' uncommitted changes, which were still landing. Times are UTC.

| # | Check | What was run | Result |
| --- | --- | --- | --- |
| 6 | The release file matches the committed source | Built `git archive HEAD` with `npx vite build` in a scratch folder and compared it with `cmp` | Pass. Byte-identical (357,853 bytes). |
| 6/7 | The release file works from `file://` | `node scripts/browser-smoke.mjs --url file:///…/release/artificial-life.html --no-screenshot --wait 3000` | Pass at 00:13: 1624×1696 canvas, 603 distinct colors, luminance sd 53.6, no errors. The same caveat applied: the "speed" click hit the Eden experiment button, and no 1× button was found. At 00:30, with the UI auditor's updated script, it passed again (596 colors), and the script now set 4× and then 1× through the speed radio group and checked that each took effect. |
| 8 | GitHub Pages deploy | Read-only GitHub Actions API calls | Fail, with a correction: there were six Pages runs (#1 to #6), not five. Run #1 (42085639543 on `cc49c0d`) failed the same way. All six passed `build` and failed `deploy` after about 2 seconds. |
| | Saving during a replay (G1) | A temporary vitest file, run on the working tree (00:18) and on a copy of the baseline | Still reproduced. On the working tree the original and the replay both hashed to `5ec394e2…`, but saving the replay at tick 50, loading it and running to tick 300 gave `ed092790…`, with 0 log entries instead of 1. On the baseline: `a0e6e6a5…` against `1b8a66fe…`. |
| | Intervention-log cap (G2) | The same file | Still reproduced. With `LIMITS.interventionLog` at 5,000, the spawn was dropped and the replay diverged. The working tree now also set `interventionLogDropped` to 1 and logged one "The intervention log is full" event (category You). The baseline did neither. |
| | Save, load and continue | `plague-island`, seeds 1, 2, 3 and 5, saved mid-epidemic (ticks 1,900 to 2,100); both copies continued to tick 4,200 | The trajectory was identical in 4 of 4 runs (`hash({ events: false })`), but the event logs differed in 4 of 4 (1 to 30 messages). In one run, for example, one copy reported that the epidemic had burned out with 34 dead (peak 33 infected) and the other with 17 dead (peak 17 infected), and an alliance announcement was missing. The baseline did the same ("peak 13" against "peak 12" in the determinism-test scenario). The README was changed to say so; the final results below show that this was fixed later. |
| | Load repairs | A damaged save (health set to a string, an unknown tribe id) | The values were repaired, and `deserializeState(text, { warnings })` listed both repairs. `App.loadFile` (`src/ui/app.ts`) called `deserializeState(text)` with no options and showed only the "Loaded" toast, so the user never saw them. The README and REQUIREMENTS E12 were corrected, and `tests/spec-docs-drift.test.ts` guards the README wording. The app has since been changed to show the repairs. |
| 5 | `fittest` over 12 days | A temporary vitest file, working tree at 00:21 | Seed 42: 180 at the start, a peak of 256, 127 on day 6 and 15 on day 12. The speed gene went from 0.48 to 0.82 and efficiency from 0.49 to 0.56. Seed 7: 180, a peak of 232, 117 on day 6 and 8 on day 12; speed went from 0.46 to 0.66 and efficiency from 0.48 to 0.30. There were at most 4 and 2 tribes. The same code run on the baseline copy reproduced the baseline table above exactly. |
| | Requirements and README drift | `npx vitest run tests/spec-requirements.test.ts` | 15 of 16 at 00:14: the core auditor had briefly raised `LIMITS.interventionLog` to 50,000, and the README check caught the stale "5,000". From 00:19 on, with the cap back at 5,000, 16 of 16. |
| | Docs drift, save/load and determinism | `npx vitest run tests/spec-requirements.test.ts tests/spec-docs-drift.test.ts` (00:27, again 00:30); `npx vitest run tests/determinism.test.ts tests/persistence.test.ts` (00:28) | Pass: 18 of 18, and 39 of 39. |
| 1 | Typecheck | `npx tsc --noEmit` (00:27, again 00:30) | Pass (exit code 0). The other auditors' temporary files no longer broke it. |

### 2026-11-19: final results after the audit (Linux container, Node 22, 4 shared vCPU)

Measured before the rules of 2026-12-23.

All numbers in this section come from runs on the final tree. Five parallel audits (core, behavior, ecology, UI, spec and docs), each followed by an independent adversarial verifier, fixed the defects in the gap list of `docs/REQUIREMENTS.md` and added regression tests.

`npx vitest run --exclude tests/balance.report.test.ts` ran 36 files and 365 tests, all passing. One test, the REQUIREMENTS summary check, was re-run on its own after a wording fix, and all 18 spec tests passed. `npx tsc --noEmit` was clean.

`npm run build` produced a single-file `dist/index.html` of about 379 kB. With that build:

- `node scripts/ui-audit.mjs --file dist/index.html` reported 231 passed and 0 failed. It drives every visible control in Chromium and asserts its real effect, checks the layout at 1280×720, 1440×900 and 1920×1080, checks WCAG AA contrast, and fails on console errors.
- `node scripts/browser-smoke.mjs` passed over `file://` (589 distinct colors, speed set to 4× and then 1×, no console errors) and refreshed `docs/screenshot.png`.
- With about 1000 agents the app rendered 60 FPS at 30 TPS on 1×, and 39 FPS at 175 to 181 TPS on Max, with about 1.2 ms of render time per frame.

In `tests/perf.bench.test.ts`, 1000 agents took a mean of 3.86 ms per tick (p50 3.09, p95 8.02), about 259 ticks/s, and eden's starting population took 0.96 ms per tick.

In `tests/longrun.test.ts` (20,000 ticks), eden ran at 3.63 ms/tick with the heap going from 34.8 to 28.3 MB, and predators at 3.26 ms/tick with the heap going from 36.8 to 32.4 MB. Both stayed bounded.

The same seed and interventions give an identical full-state hash, and Replay my interventions reproduces the run, also from a log that went through a save file. Saving, loading and continuing gives the identical full hash, event log included, also when the save is taken mid-epidemic (`plague-island`), mid-war (`two-civs`) or mid-replay (`tests/lead-*.test.ts`).

Population dynamics from `npm run balance` (12 in-game days, seed 42), with the population on day 6 and day 12 and the peak:

| Preset | Day 6 | Day 12 | Peak | Notes |
| --- | --- | --- | --- | --- |
| eden | 1000 | 1000 | 1000 (day 6) | limited by the cap by design; births continue at the cap (80 a day on day 12) |
| fittest | 195 | 68 | 280 (day 4) | harsh but viable; speed 0.48 to 0.67, metabolism 0.50 to 0.41, fertility 0.50 to 0.70, longevity 0.50 to 0.66 |
| two-civs | 540 | 519 | 573 (day 10) | the raiders lose: aggression 0.48 to 0.15, altruism 0.51 to 0.75, efficiency 0.59 to 0.76 |
| evolab | 574 | 716 | 778 (day 11) | fertility 0.50 to 0.61, longevity 0.50 to 0.60 |
| collapse | 1217 | 1148 | 1400 (day 7) | scripted drought and blight (day 8) and cold snap (day 10): 413 deaths on day 12, 328 of them by starvation |
| plague-island | 717 | 982 | 1000 (day 10) | the day-3 epidemic was absorbed; second strain on day 10 |
| predators | 689 | 655 | 768 (day 10) | predation and raids from day 5 |

No preset went extinct within 12 days. In 20-day runs measured by the ecology auditor, the seasonal swing was −6% to −28%, down from winter crashes of −82% to −94% before the fixes, and `fittest` survived on seeds 42, 1, 7 and 99.

In the behavior audit (seed 42, 12 days, integrated tree), the number of fights per day was 0 in eden, collapse and plague-island (gentle genomes), about 22 in predators, 104 in fittest, 181 in two-civs and 196 in evolab. There were about 5 to 15 living tribes per 1000 agents, down from about 40 tiny splinters.

After the final code was pushed to `main`, "Deploy to GitHub Pages" run #12 (44440590726) succeeded, with the build and deploy jobs green. The earlier failures came from the `github-pages` environment rejecting deploys from the feature branch. Loading <https://rahv-fb.github.io/AL/> in headless Chromium returned HTTP 200, and the app booted into Garden of Eden and was simulating (tick 120, 224 agents after about 4 s) with no console or page errors.

### 2026-11-19: route planning across fords

Measured before the rules of 2026-12-23.

Agents plan walking routes (A* over the tile grid with walkable regions, exact line of sight, partial routes through mazes and a per-tick search budget), and hungry agents on spent land migrate to greener land on a committed trek. Four independent adversarial reviews (pathfinding correctness, determinism and save/load, performance, behavior) and one verification round of their fixes were run. Every confirmed finding was fixed and has a regression test in `tests/route-planning.test.ts` or `tests/agent-shape.test.ts`.

All numbers here come from runs on the final tree:

- `npx vitest run --exclude tests/balance.report.test.ts`: 38 files, 389 tests passed. `npx tsc --noEmit` was clean.
- On a synthetic river with a single ford, 12 of 12 starving migrants out of sight of the lush far bank trekked across on each of seeds 3, 11 and 29, and none starved on the way. With routing disabled (pathfinding mocked), 0 of 12 crossed.
- In Plague Island, 50 agents followed planned routes between islands within 3,000 ticks. In Two Civilizations the river blocks most straight crossings, but both banks are one region and camp-to-camp routes plan through the fords.
- These robustness cases pass: thin walls near the goal; diagonal one-tile walls, where the planner, smoothing and stepping agree on the corner rule; a serpentine maze crossed with partial routes; a dead-end cup where the agent gives up instead of freezing, while 20 of 20 bystanders still reach their goals; routes kept through land-to-land repaints; and saves taken mid-route, which continue with an identical full hash.
- In `tests/perf.bench.test.ts`, 1000 agents took a mean of 3.46 ms per tick (p95 5.51), against about 3.9 ms before the feature. `tests/agent-shape.test.ts` enforces one hidden class per agent, for live and loaded agents. In the long runs eden ran 20,000 ticks at 4.02 ms/tick with the heap going from 35.9 to 28.5 MB, and predators ran at 3.59 ms/tick, from 28.3 to 33.3 MB.
- `node scripts/ui-audit.mjs --file dist/index.html` reported 231 passed and 0 failed. With about 1000 agents the app ran at 58 FPS on 1×, and at 38.6 FPS and 178 TPS on Max. `node scripts/browser-smoke.mjs` passed.
- Final populations after 12 days with seed 42: eden 1000, fittest 78, two-civs 519, evolab 770, collapse 1219, plague-island 1000 and predators 689. No preset went extinct, and all were within a few percent of the pre-feature runs.

### 2026-12-17: preset rebalance (populations below the cap, a real collapse, stronger meteors)

Measured before the rules of 2026-12-23.

The 20,000-tick audit found most presets pinned at their hard population cap, so the cap rather than food, disease or winters set the population, and Civilization Collapse never collapsed. The presets were rebalanced in `src/sim/presets.ts` (config only, no rule changes): `collapse` now has 112 founders, plants that regrow at half speed (`foodRegen` 0.5, `foodCapacity` 1.2) and `reproductionRate` 1.2; `evolab` has `foodRegen` 0.75 and `foodCapacity` 0.8; `plague-island` has `foodRegen` 0.75; `predators` has `foodRegen` 0.6 and `foodCapacity` 0.9. Garden of Eden still levels off at its cap on purpose, and its description now says so and explains the scripted day-4 abundance (the "Bloom" circle). Measured with a 30-day headless run per preset (seed 42), before → after:

| Preset | Peak | Low after the peak | Population, days 21 to 30 (mean) | Natural deaths a day, days 16 to 30 | Cap reached |
| --- | --- | --- | --- | --- | --- |
| eden | 1000 (day 6) → unchanged | 1000 → unchanged | 1000 → unchanged | 92 → unchanged | day 6, by design |
| fittest | 285 (day 4) → unchanged | 75 (day 13) → unchanged | 184 → 183 | 15 → 15 | no |
| two-civs | 685 (day 30) → unchanged | still growing | 552 → unchanged | 41 → unchanged | no |
| evolab | 900 (day 15) → 623 (day 20) | 812 → 500 (day 28) | 887 → 526 | 81 → 53 | day 15 → no |
| collapse | 1400 (day 8) → 1065 (day 11) | 890 (day 14) → 108 (day 15) | 1400 → 503 | 124 → 20 | day 8 → no |
| plague-island | 1000 (day 10) → 850 (day 19) | 938 → 526 (day 26) | 991 → 631 | 95 → 76 | day 10 → no |
| predators | 1000 (day 19) → 776 (day 22) | 854 → 584 (day 25) | 970 → 653 | 90 → 58 | day 19 → no |

- Collapse now overshoots and crashes: the tribe lives off its stored-up plants (world food falls from 196k on day 1 to 115k on day 8 while the population grows to 838), the drought and cold snap starve 484 on day 12 alone, and 108 survive on day 15. They then regrow (178 on day 18, 846 on day 30); over 40 days the second boom peaked at 1,084 on day 34 and fell to 610 in the following winter, still below the cap of 1,400. Seed 7: a peak of 1,109 on day 11 and 98 on day 15.
- Garden of Eden has no deaths in the first 4 days because founders start young. Old age kills 5 on day 5, 25 on day 6, and 22 to 204 a day from then on, with no starvation.
- Meteors (`DISASTER_TUNING.meteorCore*`, `meteorBlast*`): everyone inside r·(0.3 + 0.5·intensity) dies and a blast wave wounds agents out to 1.5·r, by up to (0.2 + 0.8·intensity) of their maximum health. Dropped on the Crimson Raiders' camp in Two Civilizations (tick 900, about 315 agents), a 70% meteor of radius 40 now kills 17 and injures 30 (before: 1 killed, as in the focus-group report), a 100% meteor of radius 40 kills 21, and one of radius 120 kills 53 and injures 30.
- `npm run balance` (12 days, seed 42), population on day 6 and day 12 and the peak: eden 1000, 1000, 1000 (day 6); fittest 186, 78, 285 (day 4); two-civs 406, 362, 424 (day 5); evolab 482, 431, 550 (day 9); collapse 585, 478, 1065 (day 11, crashing); plague-island 687, 666, 848 (day 10); predators 591, 417, 619 (day 6). In `tests/longrun.test.ts` predators (seed 778) peaked at 745 instead of reaching the cap.
- `tests/preset-dynamics.test.ts` checks that collapse peaks below 90% of its cap, falls below 35% of its peak with starvation as the cause, and recovers, and that eden reaches its cap with old age, not starvation, as the main cause of death.

### 2026-12-17: CI on commit `b885367`

Measured before the rules of 2026-12-23.

The checks that ran on GitHub for this push, from their logs:

- `npm test`: 58 test files, 518 tests passed.
- The build equals `release/artificial-life.html` byte for byte (524,113 bytes).
- `npm run audit:ui -- --no-perf`: 308 passed, 0 failed in 140 s. The frame rate is not measured there.
- `tests/perf.bench.test.ts`: 1,000 agents took a mean of 6.88 ms per tick (p50 5.86, p95 12.67), about 145 ticks/s, while other tests ran on the same machine.
- `tests/longrun.test.ts` and `tests/longrun-2.test.ts` (20,000 ticks): eden (seed 777) ran at 4.19 ms/tick with the heap going from 34.5 to 42.8 MB, and predators (seed 778) at 2.65 ms/tick with the heap going from 41.0 to 30.8 MB. Both stayed bounded.

### 2026-12-23: final results under version 2 of the rules, commit `955ebf4` (Linux container, Node 22, 4 vCPU)

The rules of the simulation have changed since `b885367`, so the figures about worlds in the sections above cannot be repeated with this version. What changed most:

- Needs: a starving creature eats what is near before it walks to a richer patch, the exhausted rest before they start a fight, and most creatures sleep from dusk to dawn, those of a tribe at their camp when they can be there in time.
- Robbing and hunting: nobody runs after a meal that gets away, and a kill is a meal.
- Disasters: a strong drought, blight or cold snap withers the standing plants, a drought makes bodies need more food, and an abundance shortens the pause between births.
- Illness and blows do not pass a wall or deep water.
- Experiments: Garden of Eden has a drought of five days every twelve days. In the Evolution Laboratory four tribes, each with a build of its own, replace four groups of loners. On Plague Island the plague returns every three days on the next island. In Wolves Among Sheep the raiders are faster and the foragers slower.
- The simulation computes sine, arc tangent, logarithm and powers itself, so a seed gives the same world in every browser, and another one than before.

The speeds were measured on a quiet machine, one step after the other. The numbers of tests and of interface checks come from GitHub's run 51287505916 for the same commit. Checks 3, 4, 5 and 9, the comparison with `b885367`, the table about the way back and the tables of the worlds were measured an hour before, at `b304a37`. The two commits differ only in how a world is stored while the page closes (`src/ui/keep.ts`) and in the interface check for it.

| # | Check | Result |
| --- | --- | --- |
| 1 | Typecheck | Clean (part of `npm run build`). |
| 2 | `npm test` | 122 test files, 1,273 tests passed, 0 failed, in four parts. |
| 3 | `npm run bench`, the middle one of three runs | 1,000 creatures took a mean of 3.58 ms per tick (p50 3.27, p95 6.52), about 279 ticks/s. The means of the three runs were 3.41, 3.65 and 3.58 ms. Garden of Eden as it starts (225 creatures when the count ended) took 0.87 ms. |
| 4 | `tests/longrun.test.ts` and `tests/longrun-2.test.ts`, 20,000 ticks, at the same time | Eden (seed 777) ran at 3.45 ms/tick with the heap going from 37.2 to 40.5 MB, and predators (seed 778) at 2.59 ms/tick with the heap going from 38.4 to 38.5 MB. Both stayed bounded. |
| 5 | `npm run measure` with seeds 42, 7 and 12345 | No experiment died out within 12 days (first table below), and none within 30 days with seed 42 (second table). |
| 6 | `npm run build` | One file of 1,359,523 bytes (468,014 as gzip), byte for byte the same as `release/artificial-life.html`. |
| 7 | `node scripts/browser-smoke.mjs` | Passed over `file://`: 1100×852 canvas, 207 distinct colors, luminance sd 30.1, no console errors. |
| 8 | GitHub Pages | Not checked: the site shows `main`, and this commit was not there yet. |
| 9 | `tests/preset-promises.test.ts` and `tests/preset-dynamics.test.ts` | 8 of 8 passed. They hold every experiment to its description, with loose bounds and two seeds for most. The look by hand is not part of this record. |
| 10 | `npm run audit:ui -- --no-perf` | 507 checks passed, 0 failed, in two parts of 285 and 310 s. The frame rate comes from three runs of `--groups performance` on this machine, in headless Chromium without a graphics card and with 1,000 creatures: 59 to 60 FPS at normal speed (2.01 to 2.28 ms to draw a frame), and 46 to 47 FPS with 186 to 216 ticks/s at Max. |

**Speed against `b885367`.** Per creature and tick this version needs 73.5% of the processor time of `b885367`: eden 68.2%, fittest 75.2%, two-civs 61.8%, evolab 75.5%, collapse 78.9%, plague-island 72.2% and predators 84.9%. A script ran both versions side by side in one Node process, the same experiment and seed: 500 to 900 ticks to let the world grow, then 300 ticks in turns of 10, all of it three times. The mean is the geometric one of the seven experiments. The same script had given 74.1% an hour earlier. It counts per creature because the two versions do not have the same number of them.

**The way back to an earlier moment.** The time from the button "Go to" until the world stands at the chosen moment, in Garden of Eden with seed 42, in headless Chromium on this machine. A touch screen keeps fewer moments, to save memory. A real phone needs longer than this machine did.

| Kept as on a | World | Creatures | Moments kept | To the farthest moment | To half a day ago |
| --- | --- | --- | --- | --- | --- |
| computer | end of day 12 | 858 | 25 | 0.5 s (0.5 days run again) | 0.9 s (0.3 days run again) |
| computer | end of day 30 | 1,000 | 21 | 8.6 s (4.0 days run again) | 1.0 s (0.3 days run again) |
| computer | the same world, opened again after a reload | 1,000 | only day 1 |  | 42.5 s (29.5 days run again) |
| touch screen | end of day 12 | 858 | 9 | 2.6 s (3.7 days run again) | 0.8 s (0.3 days run again) |
| touch screen | end of day 30 | 1,000 | 8 | 15.6 s (12.7 days run again) | 0.8 s (0.3 days run again) |
| touch screen | the same world, opened again after a reload | 1,000 | only day 1 |  | 42.0 s (29.5 days run again) |

Measured again with this commit, after 30 days: the longest way there is took 8.8 s with the moments of a computer and 20.4 s with those of a touch screen, the farthest moment of the last day 1.3 and 1.3 s, and an hour back 0.8 and 0.7 s (the last two are the middle one of three). The long ways vary by up to a third from run to run. The 21 moments of the computer took 86 MB, counted in Node.

**Worlds kept while the page closes.** A world left right after an action could be missing on the start screen, for two reasons that both lie in how Chromium stores data. It fetches a value of more than 64 KB from the page a little later, when a closing page is gone: four headless browsers at once lost 23 of 67 worlds, and 0 of 160 since a world is handed over in pieces of at most 60,000 bytes (`src/ui/pieces.ts`). And it drops a write when the page is gone before it has looked how much room there is: six browsers beside eight busy programs still lost 9 of 398 worlds at `b304a37`, and 0 of 398 since a tiny write makes it look in advance (`keepReady` in `src/ui/keep.ts`; 125 of them with this commit, the others with the version before it). Only Chromium was tested.

**Twelve days, three seeds.** Measured on 2026-12-23 at commit `b304a37` with `npm run measure -- --seeds 42,7,12345 --days 12 --jobs 2`: seeds 42 and 7 and 12345, 12 full days. Days in brackets are the days on the app's clock.

| Experiment | Seed | Start | After 6 days | After 12 days | Peak | Lowest after it | Population cap | Tribes at the end | Deaths | Genes that changed by 0.05 or more |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Garden of Eden (`eden`) | 42 | 150 | 1,000 | 858 | 1,000 (day 6) | 858 (day 13) | 1,000, reached on day 6 | 16 | old age 290 | none |
| Survival of the Fittest (`fittest`) | 42 | 180 | 155 | 72 | 243 (day 4) | 72 (day 13) | 800, not reached | 4 | old age 145, hunger 61, fights 50, disease 10 | speed 0.48 to 0.69, hunger rate 0.50 to 0.39, aggression 0.52 to 0.46, breeding drive 0.50 to 0.67, lifespan 0.50 to 0.60 |
| Two Civilizations (`two-civs`) | 42 | 220 | 454 | 400 | 468 (day 6) | 386 (day 12) | 1,000, not reached | 9 | old age 277, fights 50, hunger 39 | speed 0.60 to 0.51, body size 0.61 to 0.52, aggression 0.48 to 0.27, friendliness 0.73 to 0.79, generosity 0.51 to 0.67, breeding drive 0.55 to 0.60, food per bite 0.59 to 0.71 |
| Evolution Laboratory (`evolab`) | 42 | 180 | 563 | 183 | 729 (day 9) | 183 (day 13) | 900, not reached | 12 | hunger 455, old age 331, fights 1 | breeding drive 0.58 to 0.65 |
| Civilization Collapse (`collapse`) | 42 | 90 | 552 | 302 | 973 (day 11) | 302 (day 13) | 1,400, not reached | 24 | hunger 640, old age 160 | none |
| Plague Island (`plague-island`) | 42 | 200 | 764 | 755 | 921 (day 10) | 755 (day 13) | 1,000, not reached | 14 | old age 320, disease 120 | none |
| Wolves Among Sheep (`predators`) | 42 | 212 | 621 | 510 | 677 (day 7) | 509 (day 13) | 1,000, not reached | 15 | old age 349, fights 67, hunger 10, disasters 4 | none |
| Garden of Eden (`eden`) | 7 | 150 | 1,000 | 874 | 1,000 (day 6) | 874 (day 13) | 1,000, reached on day 6 | 16 | old age 279 | none |
| Survival of the Fittest (`fittest`) | 7 | 180 | 164 | 45 | 247 (day 4) | 45 (day 12) | 800, not reached | 8 | old age 148, hunger 94, fights 34, disease 26, disasters 17 | speed 0.46 to 0.58, body size 0.49 to 0.43, hunger rate 0.49 to 0.43, friendliness 0.48 to 0.54, breeding drive 0.53 to 0.65, lifespan 0.51 to 0.58, food per bite 0.48 to 0.53 |
| Two Civilizations (`two-civs`) | 7 | 220 | 590 | 566 | 646 (day 10) | 557 (day 13) | 1,000, not reached | 11 | old age 324, fights 72, hunger 11 | speed 0.60 to 0.52, body size 0.61 to 0.53, aggression 0.48 to 0.28, friendliness 0.72 to 0.79, generosity 0.50 to 0.65, breeding drive 0.55 to 0.61, food per bite 0.59 to 0.68 |
| Evolution Laboratory (`evolab`) | 7 | 180 | 594 | 166 | 805 (day 9) | 166 (day 13) | 900, not reached | 14 | hunger 567, old age 317, fights 2 | speed 0.52 to 0.58, body size 0.51 to 0.59, breeding drive 0.59 to 0.65 |
| Civilization Collapse (`collapse`) | 7 | 90 | 573 | 225 | 1,091 (day 10) | 225 (day 13) | 1,400, not reached | 20 | hunger 839, old age 155 | none |
| Plague Island (`plague-island`) | 7 | 200 | 754 | 827 | 1,000 (day 10) | 826 (day 13) | 1,000, reached on day 10 | 14 | old age 321, disease 119, hunger 9 | none |
| Wolves Among Sheep (`predators`) | 7 | 212 | 627 | 646 | 768 (day 10) | 645 (day 13) | 1,000, not reached | 20 | old age 367, fights 55, hunger 18 | none |
| Garden of Eden (`eden`) | 12345 | 150 | 1,000 | 846 | 1,000 (day 6) | 846 (day 13) | 1,000, reached on day 6 | 16 | old age 295 | none |
| Survival of the Fittest (`fittest`) | 12345 | 180 | 184 | 53 | 282 (day 4) | 53 (day 13) | 800, not reached | 4 | old age 166, hunger 63, fights 37, disease 10, disasters 5 | speed 0.50 to 0.68, generosity 0.51 to 0.58, breeding drive 0.50 to 0.61, lifespan 0.48 to 0.60, immunity 0.48 to 0.41, food per bite 0.51 to 0.45 |
| Two Civilizations (`two-civs`) | 12345 | 220 | 344 | 332 | 410 (day 5) | 330 (day 13) | 1,000, not reached | 7 | old age 266, fights 42, disasters 42, hunger 5 | speed 0.60 to 0.48, body size 0.62 to 0.49, hunger rate 0.52 to 0.45, aggression 0.48 to 0.17, friendliness 0.73 to 0.81, generosity 0.51 to 0.74, breeding drive 0.55 to 0.61, lifespan 0.52 to 0.59, food per bite 0.59 to 0.73 |
| Evolution Laboratory (`evolab`) | 12345 | 180 | 542 | 185 | 671 (day 9) | 185 (day 13) | 900, not reached | 15 | hunger 378, old age 334, fights 5 | eyesight 0.56 to 0.50, breeding drive 0.57 to 0.65 |
| Civilization Collapse (`collapse`) | 12345 | 90 | 614 | 153 | 1,128 (day 10) | 153 (day 13) | 1,400, not reached | 22 | hunger 926, old age 157 | none |
| Plague Island (`plague-island`) | 12345 | 200 | 757 | 796 | 947 (day 10) | 794 (day 13) | 1,000, not reached | 14 | old age 325, disease 98, hunger 19 | immunity 0.42 to 0.49 |
| Wolves Among Sheep (`predators`) | 12345 | 212 | 632 | 496 | 665 (day 7) | 493 (day 13) | 1,000, not reached | 19 | old age 341, fights 123, hunger 19 | aggression 0.13 to 0.18 |

**Thirty days.** Measured on 2026-12-23 at commit `b304a37` with `npm run measure -- --days 30 --jobs 2`: seed 42, 30 full days. Days in brackets are the days on the app's clock.

| Experiment | Start | After 6 days | After 12 days | After 30 days | Peak | Lowest after it | Population cap | Last 10 days (mean) | Natural deaths a day, last 10 days | Tribes at the end | Deaths | Genes that changed by 0.05 or more |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Garden of Eden (`eden`) | 150 | 1,000 | 858 | 1,000 | 1,000 (day 6) | 653 (day 28) | 1,000, reached on day 6 | 895 | 96 | 17 | old age 2,093 | breeding drive 0.60 to 0.67, lifespan 0.55 to 0.62 |
| Survival of the Fittest (`fittest`) | 180 | 155 | 72 | 273 | 304 (day 30) | 273 (day 31) | 800, not reached | 197 | 14 | 6 | old age 293, hunger 75, fights 61, disease 41 | speed 0.48 to 0.79, eyesight 0.51 to 0.45, hunger rate 0.50 to 0.25, aggression 0.52 to 0.37, breeding drive 0.50 to 0.81, lifespan 0.50 to 0.61 |
| Two Civilizations (`two-civs`) | 220 | 454 | 400 | 874 | 874 (day 31) | none | 1,000, not reached | 679 | 50 | 14 | old age 1,065, fights 92, hunger 40 | speed 0.60 to 0.48, body size 0.61 to 0.50, aggression 0.48 to 0.21, friendliness 0.73 to 0.80, generosity 0.51 to 0.72, breeding drive 0.55 to 0.65, lifespan 0.52 to 0.61, food per bite 0.59 to 0.75 |
| Evolution Laboratory (`evolab`) | 180 | 563 | 183 | 376 | 729 (day 9) | 131 (day 16) | 900, not reached | 373 | 35 | 11 | old age 744, hunger 557, fights 17 | speed 0.53 to 0.64, body size 0.51 to 0.43, eyesight 0.56 to 0.50, hunger rate 0.47 to 0.41, friendliness 0.57 to 0.65, breeding drive 0.58 to 0.77, immunity 0.51 to 0.46 |
| Civilization Collapse (`collapse`) | 90 | 552 | 302 | 1,400 | 1,400 (day 29) | 1,383 (day 31) | 1,400, reached on day 29 | 797 | 15 | 24 | hunger 812, old age 432 | speed 0.50 to 0.59 |
| Plague Island (`plague-island`) | 200 | 764 | 755 | 718 | 952 (day 22) | 593 (day 29) | 1,000, not reached | 742 | 87 | 14 | old age 1,656, disease 267, hunger 114 | breeding drive 0.60 to 0.69, immunity 0.43 to 0.54 |
| Wolves Among Sheep (`predators`) | 212 | 621 | 510 | 683 | 910 (day 22) | 622 (day 27) | 1,000, not reached | 730 | 79 | 24 | old age 1,441, fights 151, hunger 113, disasters 4 | breeding drive 0.66 to 0.72 |

**The figures in the README rows,** counted at the end of each day, the first number at the start:

- Survival of the Fittest, seed 42: 180, 226, 230, 238, 221, 192, 155, 143, 124, 107, 92.
- Civilization Collapse, seed 42: 90, 160, 212, 277, 353, 442, 552, 665, 822, 924, 959, 840, 302, 131, 108, 101, 106, 126, 134, 145, 179.
- Wolves Among Sheep, the raiders of both packs with their young, and the foragers they killed on each day (14 days):

| Seed | Raiders | Foragers killed |
| --- | --- | --- |
| 12345 | 12 18 25 31 36 41 44 60 61 60 59 56 53 44 41 | 0 0 0 5 11 11 11 12 15 15 24 19 22 17 |
| 42 | 12 18 21 23 26 31 28 44 42 39 38 34 30 24 19 | 0 0 0 0 1 0 5 9 9 13 12 12 12 8 |
| 7 | 12 18 21 22 25 25 21 32 28 26 26 22 18 15 10 | 0 0 0 0 3 0 6 9 9 8 12 8 10 5 |
| 1 | 12 18 21 24 27 26 24 31 32 27 27 23 16 11 8 | 0 0 0 0 4 8 8 10 11 9 8 6 3 1 |
| 2 | 12 18 21 25 27 34 39 59 62 68 71 58 53 46 44 | 0 0 0 0 4 8 2 11 11 22 14 12 15 17 |
