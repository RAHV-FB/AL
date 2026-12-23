# Requirements traceability

This audit compares the original product requirements with the code. It was made on 2026-11-18 against commit `7d0a909`.

A status is Done (implemented and wired), Partial (works, with the limits noted) or Missing. A location names a file and a function or constant in it, never a line number, so you can still find it after lines move. The evidence is the existing tests plus `tests/spec-requirements.test.ts`, which checks the requirements and the README.

Summary: 75 requirements traced. 73 are Done, 2 are Partial and none are Missing. These counts include the 2026-11-19 audit fixes. Both Partial items come from the single food resource, which is a design choice. The gap list at the end records how each gap was closed.

## Platform and engineering

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| E1 | Offline browser app, no network or telemetry | Done | `release/artificial-life.html`; `src/ui/dom.ts` (`store`) | No `fetch`, XHR, WebSocket or beacon calls in `src/`. The release file has one inline script and no external URLs. `localStorage` holds only UI preferences; the last eight worlds are kept on the device, in the browser's own database (`src/ui/keep.ts`). |
| E2 | TypeScript + Vite + Canvas 2D | Done | `package.json`; `src/render/renderer.ts` (`Renderer`, `getContext('2d')`) | No runtime dependencies. |
| E3 | Single distributable HTML that works without an HTTP server | Done | `vite.config.ts` (`base: './'`, `viteSingleFile`) | CI checks on every push that `release/artificial-life.html` is byte-identical to a fresh build. Over `file://` it passes the browser smoke test (2026-11-18, `docs/VERIFICATION.md`). |
| E4 | Simulation separated from rendering and UI | Done | `src/sim/*` (no DOM); `src/ui/app.ts` (`enqueue`) | The simulation runs headless in Node. Every UI change to the world goes through `sim.enqueue`. |
| E5 | Deterministic seeded randomness | Done | `src/sim/rng.ts` (`Rng`, sfc32); `src/sim/simulation.ts` (`create`) | Separate world and simulation RNGs. Tested in `tests/determinism.test.ts`, including a spy that checks `Math.random` is never called. |
| E6 | Smooth with 300 to 1,000 agents | Done | `src/ui/app.ts` (`SPEEDS`), `src/ui/budget.ts` (`STEP_MS`: 12 ms of a frame for the simulation while the screen keeps up, more where it does not); `tests/perf.bench.test.ts` | 4.47 ms per tick at 1,000 agents in the integration run, 3.46 ms on 2026-11-19, 6.88 ms in CI on 2026-12-17 while other tests ran beside it, and 3.58 ms on 2026-12-23 (`docs/VERIFICATION.md`). When the speed cannot be met, the speed control in the top bar is marked and its tooltip says so. With 1,000 creatures the page drew 59 to 60 frames per second at normal speed and 46 to 47 at Max on 2026-12-23 (`npm run audit:ui -- --groups performance`, headless Chromium). |
| E7 | Save and load via downloadable JSON, with validation | Done | `src/ui/app.ts` (`save`, `loadFile`, drag and drop); `src/sim/persistence.ts` | Untrusted files are size-limited, version-checked and sanitized, and repairs are shown in a toast. Saves include pending interventions, an unfinished replay and the bookkeeping for the epidemic and diplomacy logs, so saving, loading and continuing matches the uninterrupted run exactly (`tests/lead-*.test.ts`). |
| E8 | Tests for invariants | Done | `tests/invariants.test.ts`; `scripts/qa-helpers.ts` (`checkInvariants`) | Every preset runs 3,000 ticks, plus an intervention barrage. |
| E9 | Determinism check with identical seeds and interventions | Done | `tests/determinism.test.ts` | Checkpoint hashes, intervention-log replay, and save, load and continue. |
| E10 | Long-run memory and stability | Done | `tests/longrun.test.ts`; `src/sim/constants.ts` (`LIMITS`) | 20,000 ticks on two presets. Arrays stay within their caps and the heap stays bounded. |
| E11 | No invalid numbers, negative resources or broken references | Done | `scripts/qa-helpers.ts` (`checkInvariants`); NaN guards in `lifecycle.ts` (`updateVitals`) and `ecology.ts` | Checked every 25 ticks in the invariant tests. |
| E12 | Validated imports | Done | `src/sim/persistence.ts` (`deserializeState`, `sanitizeState`) | Fatal problems give a readable error. Recoverable damage is repaired and listed through `options.warnings`. At baseline `App.loadFile` (`src/ui/app.ts`) did not pass that option, so the user was not told what was repaired; it now passes it and shows the repairs in a toast. |
| E13 | Profiling | Done | `tests/perf.bench.test.ts`; `src/ui/app.ts` (`frame`: TPS/FPS); `src/render/renderer.ts` (`RenderStats`) | |
| E14 | Every UI control works | Done | `scripts/ui-audit.mjs`, `scripts/browser-smoke.mjs` | The Playwright audit drives every visible control of the built single-file app and asserts a real effect on the simulation, renderer or DOM. On 2026-12-23, 507 of 507 checks passed in CI (308 on 2026-12-17), covering tools, global events, experiments (including restart and replay hashes), parameters, overlays, save and load (including invalid files), inspector, event log, shortcuts, layout at 1280, 1440 and 1920 pixels wide, and WCAG AA contrast. A run without `--no-perf` measures the frame rate too. |
| E15 | README with controls, rules, architecture and limitations | Done | `README.md` | Checked by `tests/spec-requirements.test.ts`. |

## Agents

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| A1 | Unique identity and visible appearance | Done | `simulation.ts` (`newAgentId`); `names.ts` (`agentName`); `render/agents.ts` (`AgentPainter`) | Id and generated name. The body has the tribe's color, or a pale one from the hue gene without a tribe; the Color marker of the Layers menu shows the hue gene of every creature. Body size and heading are drawn. |
| A2 | Age, health, energy, hunger, reproductive status | Done | `types.ts` (`Agent`); `genetics.ts` (`isFertile`, `canMate`); `ui/inspector.ts` (Condition section) | The inspector shows health, hunger, energy, carried food, infection or immunity, and reproductive status: juvenile, on cooldown, past breeding age, which fertility condition is unmet, or a grazed-down home range. |
| A3 | Inheritable speed, perception, metabolism, aggression, sociability, resource efficiency | Done | `types.ts` (`GENES`); `genetics.ts` (`expressTraits`) | 12 genes in total, including size, altruism, fertility, longevity, immunity and hue. |
| A4 | Decisions from needs, nearby resources, threats and memory | Done | `brain.ts` (`think`; food and danger memory: `rememberFood`, `rememberDanger`, `dangerAt`) | Utility AI over 14 actions. Utilities and a readable "thought" are stored for the inspector. |
| A5 | Life cycle: birth, growth, reproduction, aging, death | Done | `genetics.ts` (`reproduce`); `lifecycle.ts` (`growthFactor`, `senescence`, `updateVitals`) | Juveniles grow from 50% size. Senescence starts at 80% of longevity. Seven death causes (removing and smiting an agent are counted apart). |
| A6 | Relationships | Done | `social.ts` (`adjustRelationship`, `maintainRelationships`, `bond`) | Up to 12 per agent, with an affinity from −1 to 1 and kin flags. |
| A7 | Behaviors: explore, gather, rest, flee, compete, help, reproduce | Done | `brain.ts` (`act`, and `actEat` through `actWander`) | Gathering includes carrying food to the camp stockpile. |
| A8 | Navigation: cross rivers at fords and go around obstacles (added on request, 2026-11-19) | Done | `pathfinding.ts` (regions, weighted A*, exact line of sight, partial routes, per-tick budget); `steering.ts` (`moveToward` route following, stall recovery, wait and fail states); `brain.ts` (detours to food; camps, raids and exploration by route; migration treks) | `tests/route-planning.test.ts`: 12 of 12 starving migrants cross the only ford on each of 3 seeds (0 without routing), and routes survive saves and land-to-land repaints. |

## Environment

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| V1 | Terrain types | Done | `constants.ts` (`TERRAIN_INFO`); `world.ts` (`generateWorld`) | 8 types: deep water, shallows, sand, grass, forest, desert, mountain, wall. |
| V2 | Renewable food and resource deposits | Partial | `ecology.ts` (`updateResources`, `consumeFood`) | Plant food regrows on every tile, and tribe stockpiles store it. Gap G6: food is the only resource, and there are no non-food deposits. |
| V3 | Regions with different availability | Done | `world.ts` (`generateWorld`: moisture, desert, forest, fertility); `TERRAIN_INFO.maxFood/regen` | Optional river or mountain divides. |
| V4 | Carrying capacity | Done | `ecology.ts` (`updateResources`: logistic regrowth); `simulation.ts` (`canSpawn`, cap) | Carrying capacity emerges from regrowth, plus a hard cap. At baseline `ecology.ts` (`estimateCarryingCapacity`) existed but was not shown in the UI (G7, since done). |
| V5 | Day/night | Done | `ecology.ts` (`daylightAt`); `brain.ts` (`think`: vision shrinks at night, sleep); `renderer.ts` (`drawNight`) | |
| V6 | Seasons | Done | `ecology.ts` (`SEASON_TEMPERATURE`, `SEASON_GROWTH`, `computeClock`); `lifecycle.ts` (`updateVitals`: cold cost); `render/terrainLayer.ts` (season palettes) | |
| V7 | Shocks: drought, resource collapse, disease | Done | `disasters.ts` (`DISASTER_INFO`: 6 kinds; `startDisaster`, `updateDisasters`; `maybeRandomDisaster`: random); `disease.ts` (`updateDisease`) | Blight is the resource collapse. Gap G3 (at baseline, a regional cold snap lowered the temperature of the whole world) is fixed. |
| V8 | Consistent regeneration and consumption | Done | `ecology.ts` (`updateResources`, `consumeFood`); `tests/ecology.test.ts` ("conserves food") | Food never goes negative and stays within 1.5× capacity. |

## Evolution

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| G-1 | Inheritance with mutation | Done | `genetics.ts` (`crossover`: crossover with linkage; `mutate`: Gaussian mutation) | Mutation rate and size can be tuned at runtime. |
| G-2 | Traits affect behavior and survival | Done | `genetics.ts` (`basalBurn`: every gene has a cost); `brain.ts` utilities; `lifecycle.ts` (`updateVitals`) | |
| G-3 | Observable change in trait distributions under pressure | Done | `stats.ts` (gene means, standard deviation and histogram per sample); `ui/analytics.ts` (`createAnalyticsPanel`: mean ± std, heatmap, histogram) | At baseline the mean speed gene in `fittest` rose over 12 days from 0.48 to 0.88 (seed 42) and from 0.46 to 0.75 (seed 7). `tests/spec-requirements.test.ts` requires a functional gene mean to shift by at least 0.1 within 10 days, with descendants in the population. |
| G-4 | Emergent, not scripted | Done | genes are written only by `randomGenes` (founders) and `mutate` | Selection works through starvation, combat, disease and mate choice. |

## Social behavior

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| S1 | Cooperation and sharing | Done | `social.ts` (`shareFood`; stockpile: `depositFood`, `withdrawFood`); `brain.ts` (`think`) | |
| S2 | Competition over scarce resources | Done | `brain.ts` (`think`, `SCARCE_PER_HEAD`: hunting is favored when plants are scarce); `social.ts` (`steal`, `attack`) | |
| S3 | Conflict and avoidance | Done | `brain.ts` (`actFlee`; danger memory: `rememberDanger`, `dangerAt`); `social.ts` (`SOCIAL_TUNING`: grudges; `checkDiplomacy`: war and peace) | |
| S4 | Group and tribe formation | Done | `social.ts` (`considerJoinOrFound`, `considerFission`, `markExtinct`) | |
| S5 | Social preferences shaped by traits | Done | `social.ts` (`considerJoinOrFound`: sociability); `brain.ts` (altruism makes agents share, aggression makes them attack) | |
| S6 | Group survival | Done | `social.ts` (`attack`: group defense); `lifecycle.ts` (`updateVitals`: camp shelter); stockpile withdrawals | |
| S7 | Emergent specialization | Done | `social.ts` (`assignRole`: learned skill relative to the population, plus gene bias) | Roles: forager, warrior, caretaker, explorer. |
| S8 | Basic resource exchange, where feasible | Partial | `social.ts` (`shareFood`: gifts; `depositFood`, `withdrawFood`: shared stockpile) | Gifts raise affinity and tribe relations. Gap G6: there is no barter, because only one resource exists. |

## Sandbox (each control traced to its handler)

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| X1 | Pause, resume, accelerate, slow | Done | `app.ts` (`togglePause`, `setSpeed`; `SPEEDS`: ¼× to 64× and Max) | Space, `.`, `<` and `>`, and the top-bar buttons. |
| X2 | Zoom and pan | Done | `app.ts` (`onWheel`: wheel; `applyKeyPan`: WASD and arrows; `onPointerMove`: drag; `fitWorld`: `0` fits the world) | Minimap click or drag. |
| X3 | Inspect agents | Done | `app.ts` (`clickAt`, inspect); `ui/inspector.ts` (`createInspector`) | |
| X4 | Add and remove agents | Done | `tools.ts` (`TOOLS`), applied in `interventions.ts` (`spawn`, `remove`) | "Kill this creature" at the end of its page, plus the Feed and heal tool with Shift (bless and smite: `killAgent` and `boostAgent`). |
| X5 | Create populations with different genetics | Done | `ui/designer.ts` (`PopulationDesigner`: gene sliders, spread, archetypes, tribe choice) | |
| X6 | Add and remove food | Done | `tools.ts` (`TOOLS`), applied in `interventions.ts` (`addFood`, `removeFood`) | |
| X7 | Modify terrain and build obstacles | Done | `tools.ts` (`TOOLS`), applied in `interventions.ts` (`paintTerrain`, walls) | Agents trapped by new terrain are moved to open ground. |
| X8 | Change mutation, reproduction and difficulty | Done | `ui/settings.ts` (12 sliders from `PARAM_SPECS`) and `controls.ts` (`CONFIG_TOGGLES`: 4 toggles), applied by `interventions.ts` (`setConfig`) | Changes are clamped to `PARAM_SPECS` ranges and recorded. |
| X9 | Trigger disasters, epidemics, droughts, abundance | Done | `tools.ts` (`TOOLS`: local); `controls.ts` (`wholeMap`: whole-map events); both applied in `interventions.ts` (`disaster`) | Since the 2026-11-19 redesign the Disaster tool also starts any disaster except a meteor on the whole map (`wholeMap` in `controls.ts`), which replaced the separate global events. |
| X10 | Competing tribes in different map regions | Done | Designer tribe choice, applied in `interventions.ts` (`spawn`); `two-civs` preset | |
| X11 | Observe long-term consequences | Done | speeds up to 64× and Max; `ui/analytics.ts` (`RANGES`: All, 20 d, 5 d and 1 d ranges); stats downsampling | |
| X12 | Restart with the same seed | Done | `ui/settings.ts` calls `app.ts` (`restart`, `replay`) | Gap G2: a replay is incomplete once the intervention log passes 5,000 entries, and the app warns when that happens. |
| X13 | Clear explanation of every intervention | Done | `interventions.ts` (`INTERVENTION_HELP`); `tools.ts` (`toolHelp`); tooltips on every control; the event log's category for your interventions | |

## Presets

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| P1 | Garden of Eden | Done | `presets.ts` (`eden`) | |
| P2 | Survival of the Fittest | Done | `presets.ts` (`fittest`) | Gap G5, now fixed: at baseline its in-app "look for" text predicted the wrong trait shift, and the population fell to between 6 and 15 by day 12. |
| P3 | Two Civilizations | Done | `presets.ts` (`two-civs`) | |
| P4 | Evolution Laboratory | Done | `presets.ts` (`evolab`) | |
| P5 | Civilization Collapse | Done | `presets.ts` (`collapse`) | |
| P6 | Presets meaningfully different | Done | `tests/presets.test.ts` (distinct configs and defining traits) | Two bonus presets: `plague-island` and `predators`. |

## Visualization and analytics

| # | Requirement | Status | Where | Notes |
| --- | --- | --- | --- | --- |
| U1 | Large animated canvas, dark scientific look | Done | `render/renderer.ts` (`render`: frame order); `ui/styles.css` | |
| U2 | Agents, resources and terrain easy to tell apart | Done | `render/terrainLayer.ts` (vegetation follows food); `render/agents.ts` | |
| U3 | Overlays: food, density, territory, environment | Done | `controls.ts` (`OVERLAYS`); `render/overlays.ts` | Also fertility, disease and climate. |
| U4 | Real-time population stats | Done | `app.ts` (`updateTopbar`: top bar); `ui/analytics.ts` (`createAnalyticsPanel`: KPI tiles) | Since the 2026-11-19 redesign these are the key numbers in the Overview tab. |
| U5 | Birth and death rates | Done | `ui/analytics.ts` (`createAnalyticsPanel`) | Plus deaths by cause (`CAUSE_LABELS`). |
| U6 | Average health and energy | Done | `ui/analytics.ts` (`createAnalyticsPanel`) | |
| U7 | Resource availability | Done | `ui/analytics.ts` (`createAnalyticsPanel`: total food, average fertility) | |
| U8 | Trait distributions over time | Done | `ui/analytics.ts` (`createAnalyticsPanel`) | |
| U9 | Population growth chart | Done | `ui/analytics.ts` (`createAnalyticsPanel`) | |
| U10 | Tribe populations | Done | `ui/analytics.ts` (`tribeSummaries`, `createAnalyticsPanel`) | |
| U11 | Event log | Done | `ui/eventlog.ts` (`createEventLog`) | One kind of event at a time, and a search for names. Click an event to jump there. |
| U12 | Agent inspector: characteristics, behavior, relationships, lineage | Done | `ui/inspector.ts` (`createInspector`) | Covers condition, genes, last decision, skills, relationships, family (grandparents, children, descendants), life story and lifetime stats. |
| U13 | Follow agents | Done | `app.ts` (`follow`; `bindCanvas`: double-click), `F` key, inspector button | |

## Prioritized gaps

All of these gaps were outside the documentation files, in source, `package.json`, the workflows or the repository settings, and each was reported in the audit's cross-area list. The README lists the user-visible ones under Limitations. P1 to P4 give the priority.

### G1: Saving during a replay lost interventions (P1, fixed)

The replay queue (`Simulation.replayQueue`) and the queue of interventions not yet applied (`Simulation.queue`) were private fields and not part of `SimState` (`simulation.ts`, `Simulation`; noted in the header comment of `persistence.ts`). A save taken mid-replay therefore loaded without the remaining replayed interventions, and the loaded run diverged from the original.

To reproduce it: Eden, seed 1. Spawn at tick 100 and run to tick 300. A replay of that log matches the original hash. Save the replay at tick 50, load it and run to tick 300: the hash differs and the log has 0 entries instead of 1. The repro was re-checked on the working tree with the other audit fixes in place. The suggested fix was to keep pending replay records in `SimState` (for example an optional `pendingReplay`) and validate them in `sanitizeState`.

Fixed on 2026-11-19. The queues now live in `SimState` (`pendingReplay`, `pendingQueue`) and are validated and restored on load. `tests/lead-replay-save.test.ts` checks that a mid-replay save continues to the original hash.

### G2: Long sessions cannot be replayed exactly (P1, mitigated)

`interventionLog` keeps only the latest `LIMITS.interventionLog` (5,000) records (`simulation.ts`, `applyRecorded`). A drag-painting tool records a stamp about every 40 ms (`tools.ts`, `Painter`), so a few minutes of painting fills the log. At baseline, Replay my interventions then silently skipped the earliest ones.

To reproduce it: enqueue a spawn, then 5,000 small Add food stamps. The log keeps only the last 5,000 entries, so the spawn is lost and the replay hash differs from the original. The repro was re-checked on the working tree with the other audit fixes in place.

During the audit the core auditor added, in the working tree, a counter `state.interventionLogDropped` that is saved with the file, and a one-time "The intervention log is full" entry in the event log (category You, no toast). Replay my interventions still re-applied the truncated log without a warning, and the repro still lost the spawn and diverged (re-checked 2026-11-19 00:19 UTC). The suggested fixes were a warning in `App.replay()` once the cap has been reached, coalescing paint stamps, and raising the cap.

Mitigated on 2026-11-19. Recorded entries are canonical (no-op interventions are not logged), dropped entries are counted in `interventionLogDropped` with a warning in the event log, and Replay my interventions warns that the replay is incomplete. The 5,000-entry cap remains and is listed under Limitations in the README.

### G10: The online build had never deployed (P2, repository settings, fixed)

All six "Deploy to GitHub Pages" runs (#1 to #6), up to commit `7d0a909` (run 42089509958), built successfully but failed in the `deploy` job, which never got a runner and failed after about 2 seconds. CI passed on the same commit. <https://rahv-fb.github.io/AL/> was therefore most likely not live. The repository had a single branch, `claude/artificial-life-simulator-8iuk86`. The suggested fix was to set the Pages source to GitHub Actions in the repository settings and allow that branch in the `github-pages` environment, or to deploy from a `main` branch.

Fixed on 2026-11-19. The `github-pages` environment rejected deploys from that branch, so the finished code was pushed to `main`, and Pages run #12 deployed it. Since then the site deploys only from `main`, which is not the repository's default branch. <https://rahv-fb.github.io/AL/> loads and runs (HTTP 200, no console errors).

### G3: A regional cold snap chilled the whole world (P2, fixed)

At baseline, `coldOffset` (`disasters.ts`) added every active cold snap, whatever its radius, to the global `env.tempOffset`. Cold cost (`lifecycle.ts`, `updateVitals`) read that global temperature, so the "north-east cold snap" in `evolab` raised upkeep everywhere.

During the audit the ecology auditor made local cold snaps chill only their own area, through `temperatureAt` and `localColdOffsetAt` in `disasters.ts`, and made `lifecycle.ts` use `temperatureAt` for the cold cost. The brain's cold perception (`brain.ts`, `const cold = …env.temperature`) still read the global value, so agents inside a local cold snap paid the cost but did not react to it.

Fixed on 2026-11-19. `temperatureAt(sim, x, y)` adds local cold snaps with a falloff at the edge, and both the lifecycle cold stress and the brain's perception use it (`tests/eco-temperature.test.ts`).

### G4: Reproductive status was not shown (P3, fixed)

The inspector should display "Fertile / cooldown N d / past breeding age". The data is in `isFertile` (`genetics.ts`) and `reproCooldown`. Fixed on 2026-11-19 (see A2).

### G5: Survival of the Fittest text and balance (P3, fixed)

At baseline its "look for" text (`presets.ts`, `fittest`) said efficiency rises while speed and longevity get trimmed. In seeds 42 and 7 the speed gene instead rose sharply (by 0.28 to 0.40) and efficiency did not rise. The population fell from 180 to between 6 and 15 by day 12, which put VERIFICATION check 5 ("no unintended extinction within 12 days") at risk.

The working tree kept changing while the other auditors tuned the balance. At 00:10 UTC both seeds ended day 12 with 15 agents; at 00:21 UTC they ended with 15 and 8, after peaks of 256 and 232. In both measurements the speed gene still rose (to between 0.66 and 0.82), efficiency did not rise consistently (between 0.30 and 0.56 on day 12), and the loners formed 2 to 4 tribes.

Fixed on 2026-11-19. The preset text now describes the measured selection (faster, leaner, more fertile survivors), and the rebalanced ecology keeps the preset viable: in the 12-day report for seed 42 the population peaked at 280 and ended at 68, and 20-day runs survived on seeds 42, 1, 7 and 99.

### G6: Single resource type (P3, by design)

Food is the only resource. Exchange is limited to gifts and the shared tribe stockpile, with no barter between different goods.

### G7: Carrying capacity was not displayed (P4, done)

`estimateCarryingCapacity` (`ecology.ts`) could be shown as a reference line in the population chart. Done on 2026-11-19: the Food tile in the Stats panel showed "supports ≤ N", an upper bound from `estimateCarryingCapacity`. Since the redesign the Overview tab says instead how many agents the regrowth could feed at most, from the same estimate.

### G8: The release copy was manual (P4, done)

`release/artificial-life.html` was a hand copy of `dist/index.html`, and no npm script produced it. The suggested fix was to add one, for example `"release": "npm run build && cp dist/index.html release/artificial-life.html"`, and to rebuild after source fixes. Done on 2026-11-19: `npm run release` rebuilds `release/artificial-life.html`.

### G9: The GitHub Pages deploy skipped the tests (P4, fixed)

At baseline the Pages workflow typechecked and built without running the tests; only `ci.yml` ran them. Fixed on 2026-12-17: `pages.yml` runs all of `ci.yml` first and deploys only when every job has passed.
