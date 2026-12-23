#!/usr/bin/env node
/**
 * UI audit (OWNER: UI). Drives the built app in headless Chromium like a user and asserts a real
 * effect for every control through `window.app` (the App instance: sim, renderer, view, settings,
 * designer, ...). The app opens on the start screen and nothing runs until Start, so the audit
 * starts there and then works through the main screen: top bar, tool rail and every tool's
 * options, Layers menu, zoom, hover card, the Overview, Creature and Events tabs, the Settings
 * drawer, notices, keyboard, layout at three window sizes, contrast, the design rules and a
 * performance run.
 *
 *   npm run build && node scripts/ui-audit.mjs
 *   node scripts/ui-audit.mjs --url http://localhost:5196/     # e.g. against `npx vite --port 5196`
 *   node scripts/ui-audit.mjs --file path/to/index.html        # another single-file build
 *   node scripts/ui-audit.mjs --only "tool|layout"             # subset (regex on check names)
 *   node scripts/ui-audit.mjs --groups "layout|performance"    # run only these groups (regex on group names)
 *   node scripts/ui-audit.mjs --part 1/2                       # half of the groups; the other half is --part 2/2 (CI)
 *   node scripts/ui-audit.mjs --shots out/dir                  # save layout screenshots
 *   node scripts/ui-audit.mjs --no-perf                        # skip the ~1000-agent FPS run
 *
 * Prints one PASS/FAIL line per check (plus INFO lines with measurements) and exits 1 when any
 * check fails, 2 on setup problems and when no check ran (a filter that matches nothing proves
 * nothing). Also `npm run audit:ui -- <options>`. Needs Playwright (a
 * devDependency) and its Chromium: run `npx playwright install chromium` once (a global install
 * reachable through NODE_PATH also works).
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);
const file = resolve(opt('file', join(root, 'dist/index.html')));
const url = opt('url', pathToFileURL(file).href);
const only = opt('only', '') ? new RegExp(opt('only', ''), 'i') : null;
const groupsRe = opt('groups', '') ? new RegExp(opt('groups', ''), 'i') : null;
const shotsDir = opt('shots', '') ? resolve(opt('shots', '')) : '';
const [part, parts] = opt('part', '1/1').split('/').map(Number);
if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) {
  console.error(`--part ${opt('part', '')} is not a part like 1/2`);
  process.exit(2);
}
const runPerf = !flag('no-perf');

async function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright'); // honours NODE_PATH (global installs)
  } catch {
    try {
      return await import('playwright');
    } catch {
      console.error('Playwright not found. Run npm install, then npx playwright install chromium');
      process.exit(2);
    }
  }
}

if (url.startsWith('file:') && !existsSync(fileURLToPath(url))) {
  console.error(`${fileURLToPath(url)} not found. Run "npm run build" first (or pass --url or --file).`);
  process.exit(2);
}

// ------------------------------------------------------------------ check framework
const results = [];
const infos = [];
const pageErrors = [];
let group = '';
const t0 = Date.now();

class Skip extends Error {}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function approx(a, b, tol, what) {
  assert(Number.isFinite(a) && Math.abs(a - b) <= tol, `${what}: expected about ${b} (tolerance ${tol}), got ${a}`);
}
function info(msg) {
  infos.push(msg);
  console.log(`  INFO  ${msg}`);
}
async function check(name, fn) {
  const full = group ? `${group} > ${name}` : name;
  if (only && !only.test(full)) return;
  const errBefore = pageErrors.length;
  const ts = Date.now();
  try {
    const detail = await fn();
    const newErrs = pageErrors.slice(errBefore);
    if (newErrs.length) throw new Error(`console or page error during the check: ${newErrs.join(' | ')}`);
    results.push({ name: full, ok: true });
    console.log(`  PASS  ${full}${detail ? `: ${detail}` : ''}  (${Date.now() - ts} ms)`);
  } catch (err) {
    if (err instanceof Skip) {
      results.push({ name: full, ok: true, skipped: true });
      console.log(`  SKIP  ${full}: ${err.message}`);
      return;
    }
    results.push({ name: full, ok: false, error: err.message });
    console.log(`  FAIL  ${full}: ${String(err.message).split('\n')[0]}`);
  }
}

/**
 * --part: each group goes, in the order of this file, to the part with the least to do so far, so every group is in
 * exactly one part. Seconds that a group took in CI where that is far from 5.
 */
const GROUP_SECONDS = { topbar: 20, notices: 15, tools: 15, 'save and load': 30, 'time machine': 25, layers: 8, settings: 8, 'small links': 20 };
const partSeconds = new Array(parts).fill(0);
function inMyPart(name) {
  const k = partSeconds.indexOf(Math.min(...partSeconds));
  partSeconds[k] += GROUP_SECONDS[name] ?? 5;
  return k === part - 1;
}

/** Run one group of checks; a failure in its setup code is reported and the next group still runs. */
async function section(name, fn) {
  if (!inMyPart(name)) return;
  if (groupsRe && !groupsRe.test(name)) return;
  group = name;
  try {
    await fn();
  } catch (err) {
    const msg = String(err && err.message ? err.message : err).split('\n')[0];
    results.push({ name: `${name} > (setup aborted)`, ok: false, error: msg });
    console.log(`  FAIL  ${name} > (setup aborted): ${msg}`);
  }
}

// ------------------------------------------------------------------ instrumentation (runs before the app)
/** Counts canvas gradients, shadows (glows) and filters (blur) the app creates, and the most notices on screen at once. */
function instrumentPage() {
  const rec = { gradients: 0, shadows: 0, filters: 0, where: [] };
  window.__canvasStyle = rec;
  const note = (what) => {
    if (rec.where.length < 8) rec.where.push(`${what} ${(new Error().stack || '').split('\n')[3]?.trim() ?? ''}`);
  };
  const protos = [window.CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D].filter(Boolean).map((c) => c.prototype);
  for (const P of protos) {
    for (const k of ['createLinearGradient', 'createRadialGradient', 'createConicGradient']) {
      const f = P[k];
      if (typeof f !== 'function') continue;
      P[k] = function (...a) {
        rec.gradients++;
        note(k);
        return f.apply(this, a);
      };
    }
    const wrap = (prop, bad, key) => {
      const d = Object.getOwnPropertyDescriptor(P, prop);
      if (!d || !d.set) return;
      Object.defineProperty(P, prop, {
        configurable: true,
        enumerable: d.enumerable,
        get: d.get,
        set(v) {
          if (bad(v)) {
            rec[key]++;
            note(`${prop}=${v}`);
          }
          d.set.call(this, v);
        },
      });
    };
    wrap('shadowBlur', (v) => Number(v) > 0, 'shadows');
    wrap('filter', (v) => typeof v === 'string' && v !== 'none' && v !== '', 'filters');
  }
  // the most notices on screen at the same time, over the whole session
  window.__toastMax = 0;
  window.__toastLog = [];
  const watchToasts = () => {
    const box = document.querySelector('.toasts');
    if (!box) return void requestAnimationFrame(watchToasts);
    new MutationObserver(() => {
      const n = box.querySelectorAll('.toast').length;
      if (n > window.__toastMax) window.__toastMax = n;
      for (const t of box.querySelectorAll('.toast')) {
        if (t.__seen) continue;
        t.__seen = true;
        window.__toastLog.push({ at: performance.now(), cls: t.className, text: t.textContent });
      }
    }).observe(box, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchToasts);
  else watchToasts();
}

// ------------------------------------------------------------------ page helpers (installed into window.__ui)
function installPageHelpers() {
  const app = window.app;
  const TERRAIN = { DeepWater: 0, Water: 1, Sand: 2, Grass: 3, Forest: 4, Desert: 5, Rock: 6, Wall: 7 };
  const ui = {
    TERRAIN,
    frames(n = 1) {
      return new Promise((r) => {
        let k = 0;
        const f = () => (++k >= n ? r() : requestAnimationFrame(f));
        requestAnimationFrame(f);
      });
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    /** Centre of a tile index. */
    tileCentre(i) {
      const w = app.sim.state.world;
      return { x: ((i % w.width) + 0.5) * w.tileSize, y: (Math.floor(i / w.width) + 0.5) * w.tileSize };
    },
    /** A tile of terrain `t` whose whole (2r+1)^2 neighbourhood is that terrain, nearest to (cx,cy). */
    findTerrain(t, r = 3, cx, cy, avoidAgents = 0) {
      const w = app.sim.state.world;
      const W = w.width;
      const H = w.height;
      cx ??= app.sim.worldW / 2;
      cy ??= app.sim.worldH / 2;
      let best = null;
      let bestD = Infinity;
      for (let ty = r; ty < H - r; ty++) {
        for (let tx = r; tx < W - r; tx++) {
          if (w.terrain[ty * W + tx] !== t) continue;
          let ok = true;
          for (let dy = -r; dy <= r && ok; dy++) for (let dx = -r; dx <= r && ok; dx++) if (w.terrain[(ty + dy) * W + tx + dx] !== t) ok = false;
          if (!ok) continue;
          const x = (tx + 0.5) * w.tileSize;
          const y = (ty + 0.5) * w.tileSize;
          if (avoidAgents > 0 && app.sim.state.agents.some((a) => Math.hypot(a.x - x, a.y - y) < avoidAgents)) continue;
          const d = Math.hypot(x - cx, y - cy);
          if (d < bestD) {
            bestD = d;
            best = { x, y, i: ty * W + tx };
          }
        }
      }
      return best;
    },
    /** Tiles whose centre lies within r of (x,y) (same rule as interventions.forTilesInRadius). */
    tilesIn(x, y, r) {
      const w = app.sim.state.world;
      const ts = w.tileSize;
      const out = [];
      for (let ty = Math.max(0, Math.floor((y - r) / ts)); ty <= Math.min(w.height - 1, Math.floor((y + r) / ts)); ty++)
        for (let tx = Math.max(0, Math.floor((x - r) / ts)); tx <= Math.min(w.width - 1, Math.floor((x + r) / ts)); tx++) {
          const dx = (tx + 0.5) * ts - x;
          const dy = (ty + 0.5) * ts - y;
          if (dx * dx + dy * dy <= r * r) out.push(ty * w.width + tx);
        }
      return out;
    },
    sumIn(field, x, y, r) {
      const arr = app.sim.state.world[field];
      let s = 0;
      for (const i of ui.tilesIn(x, y, r)) s += arr[i];
      return s;
    },
    agentsIn(x, y, r) {
      return app.sim.state.agents.filter((a) => a.alive && Math.hypot(a.x - x, a.y - y) <= r);
    },
    /** Living agent with no other agent within `gap` world units, nearest to (cx,cy). */
    isolatedAgent(gap = 7, cx, cy, filter) {
      const ag = app.sim.state.agents;
      cx ??= app.camera.x;
      cy ??= app.camera.y;
      let best = null;
      let bestD = Infinity;
      for (const a of ag) {
        if (!a.alive || (filter && !filter(a))) continue;
        let alone = true;
        for (const b of ag)
          if (b !== a && b.alive && Math.abs(b.x - a.x) < gap && Math.abs(b.y - a.y) < gap && Math.hypot(b.x - a.x, b.y - a.y) < gap) {
            alone = false;
            break;
          }
        if (!alone || !app.sim.passableAt(a.x, a.y)) continue;
        const d = Math.hypot(a.x - cx, a.y - cy);
        if (d < bestD) {
          bestD = d;
          best = a;
        }
      }
      return best;
    },
    /** Put world point (x,y) at the canvas centre with the given zoom; cancels flights and follow. */
    centre(x, y, zoom) {
      app.flight = null;
      app.stopFollow();
      if (zoom) {
        app.camera.zoom = zoom; // external write: the camera adopts it and cancels any zoom animation
        app.camera.targetZoom = zoom;
      }
      app.camera.x = x;
      app.camera.y = y;
    },
    /** Page (client) coordinates of a world point. */
    screenOf(x, y) {
      const r = app.renderer.canvas.getBoundingClientRect();
      const p = app.camera.worldToScreen(x, y);
      return { x: r.left + p.x, y: r.top + p.y };
    },
    canvasRect() {
      const r = app.renderer.canvas.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    },
    /** Pixel statistics of a canvas region (CSS px, relative to the canvas). */
    canvasStats(canvas, x = 0, y = 0, w, h) {
      const c = canvas || app.renderer.canvas;
      const k = c.width / Math.max(1, c.getBoundingClientRect().width);
      w ??= c.width / k;
      h ??= c.height / k;
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(Math.round(x * k), Math.round(y * k), Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))).data;
      const colors = new Set();
      let n = 0;
      let opaque = 0;
      let sum = 0;
      let hash = 0;
      for (let i = 0; i < d.length; i += 4 * 3) {
        colors.add(((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3));
        if (d[i + 3] > 8) opaque++;
        sum += d[i] + d[i + 1] + d[i + 2];
        hash = (Math.imul(hash, 31) + d[i] * 7 + d[i + 1] * 13 + d[i + 2] * 17) | 0;
        n++;
      }
      return { colors: colors.size, opaque: opaque / Math.max(1, n), mean: sum / Math.max(1, n * 3), hash };
    },
    /** Share of neighbouring pixel pairs that differ a lot (hard edges) or only slightly (soft smears) in a canvas region. */
    sharpness(x, y, w, h) {
      const c = app.renderer.canvas;
      const k = c.width / Math.max(1, c.getBoundingClientRect().width);
      const d = c.getContext('2d').getImageData(Math.round(x * k), Math.round(y * k), Math.max(2, Math.round(w * k)), Math.max(1, Math.round(h * k)));
      const W = d.width;
      const px = d.data;
      let edges = 0;
      let soft = 0;
      let n = 0;
      for (let yy = 0; yy < d.height; yy += 2)
        for (let xx = 0; xx < W - 1; xx++) {
          const i = (yy * W + xx) * 4;
          const dd = Math.abs(px[i] - px[i + 4]) + Math.abs(px[i + 1] - px[i + 5]) + Math.abs(px[i + 2] - px[i + 6]);
          if (dd > 30) edges++;
          else if (dd > 0 && dd <= 6) soft++;
          n++;
        }
      return { edges: edges / Math.max(1, n), soft: soft / Math.max(1, n) };
    },
    visible(el) {
      if (!el || !el.isConnected) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
        // inside a closed fold only its own summary shows
        if (e.tagName === 'DETAILS' && !e.open && e !== el) {
          const sum = el.closest('summary');
          if (!sum || sum.parentElement !== e) return false;
        }
      }
      return true;
    },
    /** Words the map writes while `draw` runs: the text, its left edge, its baseline or top, and its width (CSS px). */
    written(draw) {
      const c = CanvasRenderingContext2D.prototype;
      const fill = c.fillText;
      const out = [];
      c.fillText = function (s, x, y) {
        const w = this.measureText(s).width;
        out.push({ s, x: this.textAlign === 'center' ? x - w / 2 : x, y, w, top: this.textBaseline === 'top' });
        return fill.apply(this, arguments);
      };
      try {
        draw();
      } finally {
        c.fillText = fill;
      }
      return out;
    },
    text: (sel) => document.querySelector(sel)?.textContent ?? '',
    /** Labels of the visible sliders inside `scope`. */
    sliderLabels(scope) {
      return [...document.querySelectorAll(`${scope} .ctl-slider`)].filter((e) => ui.visible(e)).map((e) => e.querySelector('.ctl-label').textContent);
    },
  };
  window.__ui = ui;
  return true;
}

// ------------------------------------------------------------------ run
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const tmp = mkdtempSync(join(tmpdir(), 'al-ui-audit-'));
let page;
let context;

const ev = (fn, arg) => page.evaluate(fn, arg);
const frames = (n = 2) => ev((n) => window.__ui.frames(n), n);
const sleep = (ms) => page.waitForTimeout(ms);
const waitFor = (fn, arg, timeout = 15_000) => page.waitForFunction(fn, arg, { timeout, polling: 'raf' });

function watch(p, label) {
  p.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`[${label}] console.error: ${msg.text()}`);
  });
  p.on('pageerror', (err) => pageErrors.push(`[${label}] pageerror: ${err.message}`));
  p.on('requestfailed', (req) => pageErrors.push(`[${label}] request failed: ${req.url()} (${req.failure()?.errorText ?? '?'})`));
}

/** Open the app; `hash` such as '#run=eden&seed=12345' skips the start screen, `device` adds context options (a touch screen). */
async function openPage(width, height, label, hash = '', device = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, acceptDownloads: true, ...device });
  await ctx.addInitScript(instrumentPage);
  const p = await ctx.newPage();
  watch(p, label);
  // keep file-chooser interception on for the whole session: enabling it lazily per waitForEvent
  // races with the keypress or click that opens the chooser
  p.on('filechooser', () => {});
  await p.goto(url + hash, { waitUntil: 'load', timeout: 30_000 });
  await p.waitForFunction(() => window.app && window.app.sim && window.app.renderer && document.querySelector('canvas.world'), null, { timeout: 15_000 });
  await p.evaluate(installPageHelpers);
  await p.waitForTimeout(150);
  return { ctx, p };
}

/** Pause and (re)start an experiment with a seed, run `ticks` headless ticks, select Inspect, close popovers. */
async function fresh(id = 'eden', seed = 12345, ticks = 0) {
  await ev(
    ({ id, seed, ticks }) => {
      const app = window.app;
      app.setPaused(true);
      app.showHelp(false);
      app.showSettings(false);
      app.closeMenus();
      const sc = app.scenarios.find((s) => s.id === id);
      if (!sc) throw new Error(`no experiment ${id}`);
      app.startScenario(sc, { seed, quiet: true });
      app.setPaused(true);
      app.setTool('inspect');
      app.toaster.clear();
      for (let i = 0; i < ticks; i++) app.sim.step();
      return app.sim.tick;
    },
    { id, seed, ticks },
  );
  await frames(2);
}

/** Click a world point: centres the camera there (zoom z), then clicks the canvas centre. */
async function clickWorld(x, y, { zoom = 2, shift = false, settle = 2 } = {}) {
  await ev(({ x, y, zoom }) => window.__ui.centre(x, y, zoom), { x, y, zoom });
  await frames(settle);
  const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), { x, y });
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.click(p.x, p.y);
  if (shift) await page.keyboard.up('Shift');
  return p;
}

/**
 * Wait until the app applied queued interventions. A running world applies them on its next tick (t); a
 * paused one applies them at once without advancing the clock, so there the queue being empty is the sign.
 */
async function waitTick(t, timeout = 15_000) {
  await frames(2);
  await waitFor((t) => window.app.sim.tick >= t || !window.app.sim.state.pendingQueue?.length, t, timeout);
}

/** Step n ticks through the app (the Step button path) and return the hash. */
const stepN = (n) =>
  ev((n) => {
    for (let i = 0; i < n; i++) window.app.stepOnce();
    return window.app.sim.hash();
  }, n);
const tick = () => ev(() => window.app.sim.tick);
const pop = () => ev(() => window.app.sim.state.agents.length);

async function setRange(locator, value) {
  // the options of a tool may fold away in between: the value is set either way
  if (await locator.isVisible()) await locator.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {});
  await locator.evaluate((el, v) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}
/** The next notice with this button waits for its answer: on a busy machine its time could be over before a check gets there. */
const holdNotice = (button) =>
  ev((button) => {
    const t = window.app.toaster;
    const { show } = Object.getPrototypeOf(t);
    t.show = (message, opts) => {
      const it = (opts?.ways?.() ?? [opts?.action]).some((w) => w?.label.startsWith(button));
      if (it) delete t.show;
      return show.call(t, message, it ? { ...opts, timeout: 600_000 } : opts);
    };
  }, button);
/** Click the button of a notice at once: on a busy machine the notice may be gone before the usual click has waited for it to stand still. */
const clickNotice = (text) =>
  page.locator('.toasts .toast-act', { hasText: text }).evaluate((b) => {
    if (!b.isConnected) throw new Error(`the notice with "${b.textContent}" went away before it was answered`);
    const r = b.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!b.contains(top)) throw new Error(`"${b.textContent}" in the notice is covered by ${top?.className || top?.tagName}`);
    b.click();
  });
const exact = (label) => new RegExp(`^${label.replace(/[()[\]/.+?*]/g, '\\$&')}$`);
const slider = (scope, label) =>
  page
    .locator(`${scope} .ctl-slider`)
    .filter({ has: page.locator('.ctl-label', { hasText: exact(label) }) })
    .locator('input[type=range]');
const sliderVal = (scope, label) =>
  page
    .locator(`${scope} .ctl-slider`)
    .filter({ has: page.locator('.ctl-label', { hasText: exact(label) }) })
    .locator('.ctl-val');
const toggleCtl = (scope, label) => page.locator(`${scope} label.ctl-toggle`).filter({ has: page.locator('.ctl-label', { hasText: exact(label) }) });
const chip = (scope, label) => page.locator(`${scope} .chip`).filter({ has: page.locator('.chip-label', { hasText: exact(label) }) });
/** The options of a tool fold to one line while the mouse is on the map: open them to reach a setting. */
const openTool = () => ev(() => window.app.toolPanel.fold(false));
const toolBtn = (scope, label) => page.locator(`${scope} button`, { hasText: exact(label) });

async function openDrawer() {
  if (!(await ev(() => document.querySelector('.drawer').classList.contains('show')))) await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('.drawer.show').waitFor({ timeout: 10_000 });
}
async function openMore() {
  await openDrawer();
  const open = await ev(() => document.querySelector('.drawer details.fold').open);
  if (!open) await page.locator('.drawer details.fold > summary').click();
}
async function openLayers() {
  if (!(await ev(() => document.querySelector('.layers-menu').classList.contains('show')))) await page.locator('.layers-btn').click();
  await page.locator('.layers-menu.show').waitFor({ timeout: 10_000 });
}
async function closeLayers() {
  if (await ev(() => document.querySelector('.layers-menu').classList.contains('show'))) await page.locator('.layers-btn').click();
}
const tribePage = () => ev(() => ({ tab: document.querySelector('.tab[aria-selected="true"]').textContent, name: document.querySelector('.tri-page:not([hidden]) .tri-name')?.textContent }));
async function setTab(label) {
  await page.locator('.tab', { hasText: exact(label) }).click();
  await frames(2);
}
async function pickSpeed(i) {
  await page.locator('.speed-label').click();
  await page.locator(`.speed-menu .menu-item[data-i="${i}"]`).click();
}

const SPEED_LABELS = ['1/4x', '1/2x', '1x', '2x', '4x', '8x', '16x', '32x', '64x', 'Max'];
const TOOL_IDS = ['inspect', 'spawn', 'remove', 'addFood', 'removeFood', 'fertilize', 'terrain', 'disaster', 'bless'];
const TOOL_NAMES = ['Inspect', 'Add creatures', 'Remove creatures', 'Add food', 'Remove food', 'Fertilize', 'Paint terrain', 'Disaster', 'Feed and heal'];
const TOOL_SLIDERS = {
  inspect: null,
  spawn: ['Group size', 'Brush size'],
  remove: ['Brush size'],
  addFood: ['Food per tile', 'Brush size'],
  removeFood: ['Brush size'],
  fertilize: ['Fertility added', 'Brush size'],
  terrain: ['Brush size'],
  disaster: ['Intensity', 'Brush size'], // it starts with the meteor, which has no duration
  bless: [],
};

try {
  ({ ctx: context, p: page } = await openPage(1440, 900, 'main'));
  const scenarios = await ev(() => window.app.scenarios.map((s) => ({ id: s.id, name: s.name, look: (s.lookFor ?? []).length })));

  // =================================================================== start screen
  await section('start screen', async () => {
    await ev(() => {
      window.__bootSim = window.app.sim;
    });
    await check('opens on the start screen: nothing runs and no notice covers the map', async () => {
      const a = await ev(() => ({
        open: window.app.startOpen,
        running: window.app.running,
        tick: window.app.sim.tick,
        hasSim: !!(window.app.sim && window.app.sim.state && window.app.sim.state.agents),
        toasts: document.querySelectorAll('.toasts .toast').length,
        start: window.__ui.visible(document.querySelector('.start')),
        top: window.__ui.visible(document.querySelector('.topbar')),
        side: window.__ui.visible(document.querySelector('.side')),
        rail: window.__ui.visible(document.querySelector('.rail')),
      }));
      await sleep(700);
      const t = await tick();
      assert(a.open && a.start && !a.running && a.hasSim, JSON.stringify(a));
      assert(a.tick === 0 && t === 0, `tick ${a.tick} then ${t}: the world runs behind the start screen`);
      assert(a.toasts === 0, `${a.toasts} notices on the start screen`);
      assert(!a.top && !a.side && !a.rail, `main screen controls shown behind the start screen: ${JSON.stringify(a)}`);
      return 'paused at tick 0, window.app.sim exists';
    });
    await check('the selected world is drawn right of the column and above the details, fitted to the room', async () => {
      const r = await ev(() => {
        const col = document.querySelector('.st-foot').getBoundingClientRect().right;
        const c = window.__ui.canvasRect();
        const room = document.querySelector('.st-detail').getBoundingClientRect().top;
        const s = window.app.shownSim;
        const a = window.app.camera.worldToScreen(0, 0);
        const b = window.app.camera.worldToScreen(s.worldW, s.worldH);
        return { ...window.__ui.canvasStats(null, col + 20, 20, c.w - col - 40, room - 40), col, cw: c.w, ch: room, x0: a.x, y0: a.y, x1: b.x, y1: b.y, scen: s.state.scenarioId, sel: document.querySelector('.st-item.on .st-item-name')?.textContent };
      });
      assert(r.colors > 40, `the preview looks blank (${r.colors} colours)`);
      assert(r.x0 >= r.col - 1 && r.x1 <= r.cw + 1 && r.y0 >= -1 && r.y1 <= r.ch + 1, `world drawn at ${r.x0.toFixed(0)}..${r.x1.toFixed(0)} x ${r.y0.toFixed(0)}..${r.y1.toFixed(0)}, column ${r.col}px`);
      assert(r.x1 - r.x0 > (r.cw - r.col) * 0.6 || r.y1 - r.y0 > r.ch * 0.6, 'the preview is not fitted to the free space');
      return `${r.sel}: ${r.colors} colours, world at x ${r.x0.toFixed(0)} to ${r.x1.toFixed(0)}`;
    });
    await check('the island behind the start screen lives, while the world itself waits at its first moment', async () => {
      await waitFor(() => window.app.living.sim?.tick > 0);
      const r = await ev(async () => {
        const a = window.app;
        const map = document.querySelector('canvas.world');
        const look = () => {
          const c = document.createElement('canvas');
          c.width = 720;
          c.height = Math.round((720 * map.height) / map.width);
          const g = c.getContext('2d');
          g.drawImage(map, 0, 0, c.width, c.height);
          return g.getImageData(0, 0, c.width, c.height).data;
        };
        const first = look();
        const from = a.living.sim.tick;
        while (a.living.sim.tick < from + 30) await window.__ui.frames(1);
        const then = look();
        let moved = 0;
        for (let i = 0; i < first.length; i += 4) if (Math.abs(first[i] - then[i]) + Math.abs(first[i + 1] - then[i + 1]) + Math.abs(first[i + 2] - then[i + 2]) > 40) moved++;
        return { moved, shown: a.shownSim.tick, mine: a.sim.tick, own: a.living.sim !== a.shownSim && a.living.sim !== a.sim, running: a.running, notices: document.querySelectorAll('.toasts .toast').length, rings: ['birth', 'death', 'fight'].reduce((n, k) => n + a.renderer.marks.count(k), 0) };
      });
      assert(r.moved > 30, `only ${r.moved} points of the map changed within 30 ticks`);
      assert(r.own && r.shown === 0 && r.mine === 0 && !r.running && r.notices === 0 && r.rings === 0, JSON.stringify(r));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await frames(3);
      const t = await ev(() => window.app.living.sim?.tick);
      await sleep(500);
      const later = await ev(() => window.app.living.sim?.tick);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      assert(t === later, `with reduced motion it went on from tick ${t} to ${later}`);
      return `${r.moved} points changed within a second, tick 0 for the world itself`;
    });
    await check('lists every experiment with its name and one short line that is never cut off', async () => {
      const items = await ev(() => [...document.querySelectorAll('.st-item')].map((b) => {
        const t = b.querySelector('.st-item-tag');
        // the goal of an experiment, where it has one, stands on a line of its own under it
        const goal = t.querySelector('.st-item-goal');
        const line = (n) => { const r = document.createRange(); r.selectNodeContents(n); return new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size; };
        const cut = t.scrollWidth > t.clientWidth + 1 || line(t.firstChild) > 1 || (goal ? goal.scrollWidth > goal.clientWidth + 1 || line(goal.firstChild) > 1 || goal.offsetTop <= t.offsetTop : false);
        return { name: b.querySelector('.st-item-name')?.textContent, tag: t.firstChild?.textContent ?? '', cut };
      }));
      assert(items.length === scenarios.length && scenarios.length >= 7, `${items.length} items for ${scenarios.length} experiments`);
      for (let i = 0; i < items.length; i++) {
        assert(items[i].name === scenarios[i].name, `item ${i} "${items[i].name}" vs "${scenarios[i].name}"`);
        assert(items[i].tag.length > 8 && !items[i].cut, `line of ${items[i].name}: "${items[i].tag}", cut or wrapped: ${items[i].cut}`);
      }
      return items.map((i) => i.name).join(', ');
    });
    for (const sc of [...scenarios.slice(1), scenarios[0]]) {
      await check(`pick ${sc.name}: description, what to watch for and a fresh preview`, async () => {
        await page.locator('.st-item', { has: page.locator('.st-item-name', { hasText: exact(sc.name) }) }).click();
        await waitFor((id) => window.app.shownSim.state.scenarioId === id && window.app.shownSim.tick === 0, sc.id);
        await frames(3);
        const st = await ev(() => {
          const item = document.querySelector('.st-item.on');
          const d = document.querySelector('.st-detail');
          const look = [...(d?.querySelectorAll('.st-look li') ?? [])].map((l) => l.textContent);
          return {
            selected: item?.getAttribute('aria-checked'),
            focus: document.activeElement === item,
            start: document.querySelector('.st-start').textContent,
            // everything about the experiment is in view, without scrolling
            inView: ['.st-name', '.st-desc', '.st-look li:last-child', '.st-disasters', '.st-dis-note'].filter((q) => {
              const r = d.querySelector(q).getBoundingClientRect();
              const b = d.getBoundingClientRect();
              return r.top < b.top || r.bottom > b.bottom || r.bottom > innerHeight;
            }),
            dis: d?.querySelector('.st-dis-note')?.textContent ?? '',
            name: item?.querySelector('.st-item-name')?.textContent,
            detailName: d?.querySelector('.st-name')?.textContent,
            desc: d?.querySelector('.st-desc')?.textContent ?? '',
            watch: d?.querySelector('h3')?.textContent ?? '',
            look,
            placeholder: document.querySelector('#st-seed').placeholder,
            seed: window.app.shownSim.config.seed,
            agents: window.app.shownSim.state.agents.length,
            same: window.app.sim === window.__bootSim,
            simTick: window.app.sim.tick,
            running: window.app.running,
            shownIsBoot: window.app.shownSim === window.__bootSim,
            boot: window.__bootSim.state.scenarioId,
          };
        });
        assert(st.selected === 'true' && st.name === sc.name && st.detailName === sc.name, `selected ${st.name} (${st.selected}), details of ${st.detailName}`);
        assert(st.focus && st.start === `Start ${sc.name}`, `the keyboard's frame is on the choice: ${st.focus}, button "${st.start}"`);
        assert(st.desc.length > 40, `description "${st.desc}"`);
        assert(!st.inView.length, `not in view without scrolling: ${st.inView.join(', ')}`);
        assert(/Planned in any case: /.test(st.dis), `beside the disasters switch: "${st.dis}"`);
        assert(st.watch === 'What to watch for', `heading "${st.watch}"`);
        assert(st.look.length >= Math.min(2, sc.look) && st.look.length <= 4 && st.look.length === Math.min(4, sc.look), `${st.look.length} points to watch for (lookFor has ${sc.look})`);
        const def = Number(/^(\d+)/.exec(st.placeholder)?.[1]);
        assert(st.seed === def, `preview seed ${st.seed}, the box says the default is "${st.placeholder}"`);
        assert(st.same && st.simTick === 0 && !st.running, `picking changed the current run: ${JSON.stringify(st)}`);
        if (sc.id !== st.boot) assert(!st.shownIsBoot, 'the preview was not regenerated');
        return `${st.agents} agents, seed ${st.seed}, ${st.look.length} points`;
      });
    }
    await check('picking experiments never scrolls the page', async () => {
      const st = await ev(() => ({ y: window.scrollY, body: document.body.scrollTop, app: document.querySelector('#app').scrollTop, al: document.querySelector('.al').scrollTop, top: document.querySelector('.al').getBoundingClientRect().top }));
      assert(!st.y && !st.body && !st.app && !st.al && st.top === 0, JSON.stringify(st));
    });
    await check('arrow keys move through the list', async () => {
      const i0 = await ev(() => [...document.querySelectorAll('.st-item')].findIndex((b) => b.classList.contains('on')));
      await page.locator('.st-item.on').focus();
      await page.keyboard.press('ArrowDown');
      const i1 = await ev(() => [...document.querySelectorAll('.st-item')].findIndex((b) => b.classList.contains('on')));
      await page.keyboard.press('ArrowUp');
      const i2 = await ev(() => [...document.querySelectorAll('.st-item')].findIndex((b) => b.classList.contains('on')));
      const n = scenarios.length;
      assert(i1 === (i0 + 1) % n && i2 === i0, `${i0} then ${i1} then ${i2}`);
      await waitFor((id) => window.app.shownSim.state.scenarioId === id, scenarios[i0].id);
    });
    await check('More options opens the seed and the numbers, and names a seed of one\'s own when closed', async () => {
      const head = page.locator('.st-detail .fold-head');
      assert(!(await page.locator('#st-seed').isVisible()) && (await head.textContent()) === 'More options', `closed at first: "${await head.textContent()}"`);
      await head.click();
      await page.locator('#st-seed').fill('5');
      const text = await head.textContent();
      const numbers = await page.locator('.st-detail .fold-body').innerText();
      assert(text === 'More options (seed 5)' && /In numbers: \d+ creatures at the start/.test(numbers), JSON.stringify({ text, numbers }));
    });
    await check('a typed seed regenerates the preview', async () => {
      await page.locator('#st-seed').fill('777');
      await waitFor(() => window.app.shownSim.config.seed === 777, null, 3000);
      const note = await page.locator('.seed-row + .st-note').textContent();
      assert(note === "The world's recipe number: same seed, same world.", `note "${note}"`);
      assert((await tick()) === 0 && !(await ev(() => window.app.running)), 'the run moved');
    });
    await check('an invalid seed is marked and leaves the preview alone', async () => {
      await page.locator('#st-seed').fill('12ab');
      await sleep(500);
      const st = await ev(() => ({ bad: document.querySelector('#st-seed').classList.contains('bad'), note: document.querySelector('.seed-row + .st-note').textContent, seed: window.app.shownSim.config.seed }));
      await page.locator('#st-seed').fill('777');
      assert(st.bad && /whole number from 0 to 4294967295/.test(st.note) && st.seed === 777, JSON.stringify(st));
    });
    await check('a seed that is too long is refused, not cut to another one', async () => {
      await page.locator('#st-seed').fill('');
      await page.locator('#st-seed').pressSequentially('123456789012');
      const st = await ev(() => ({ v: document.querySelector('#st-seed').value, bad: document.querySelector('#st-seed').classList.contains('bad') }));
      await page.locator('#st-seed').fill('777');
      assert(st.v === '123456789012' && st.bad, JSON.stringify(st));
    });
    await check('New seed puts a random seed in the box and regenerates the preview', async () => {
      await page.locator('.st-detail .seed-row .btn', { hasText: 'New seed' }).click();
      const v = Number(await page.locator('#st-seed').inputValue());
      assert(Number.isInteger(v) && v > 0 && v !== 777, `box "${v}"`);
      await waitFor((v) => window.app.shownSim.config.seed === v, v, 3000);
      return `seed ${v}`;
    });
    await check('Keyboard shortcuts opens Help at the shortcuts, Help at its top; Esc closes it and keeps the start screen', async () => {
      const seen = async (what) => {
        await page.locator('.st-links .link', { hasText: what }).click();
        assert(await page.locator('.modal-back.show').isVisible(), 'help not shown');
        return ev(() => {
          const box = document.querySelector('.modal').getBoundingClientRect();
          const r = document.querySelector('.help-controls').getBoundingClientRect();
          return r.top >= box.top - 1 && r.bottom <= box.bottom;
        });
      };
      assert(await seen('Keyboard shortcuts'), 'the shortcuts are not in view');
      await page.keyboard.press('Escape');
      assert(!(await seen('Help')), 'Help did not open at its top');
      await page.keyboard.press('Escape');
      const st = await ev(() => ({ help: document.querySelector('.modal-back').classList.contains('show'), start: window.app.startOpen }));
      assert(!st.help && st.start, JSON.stringify(st));
    });
    await check('Load a saved world opens the file chooser', async () => {
      const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 30_000 }), page.locator('.st-links .link', { hasText: 'Load a saved world' }).click()]);
      assert(fc && !fc.isMultiple(), 'no single-file chooser');
      assert(await ev(() => window.app.startOpen), 'the start screen closed');
    });
    await check('Space and the tool keys do nothing on the start screen', async () => {
      await ev(() => document.activeElement && document.activeElement.blur());
      await page.keyboard.press('Space');
      await page.keyboard.press('3');
      await page.keyboard.press('.');
      await sleep(300);
      const st = await ev(() => ({ running: window.app.running, tool: window.app.tool.id, tick: window.app.sim.tick, open: window.app.startOpen }));
      assert(!st.running && st.tool === 'inspect' && st.tick === 0 && st.open, JSON.stringify(st));
    });
    await check('Start runs the selected experiment with the seed in the box, and the preview becomes the run', async () => {
      await page.locator('.st-item', { has: page.locator('.st-item-name', { hasText: exact('Two Civilizations') }) }).click();
      await page.locator('#st-seed').fill('4242');
      await waitFor(() => window.app.shownSim.config.seed === 4242 && window.app.shownSim.state.scenarioId === 'two-civs', null, 3000);
      await ev(() => {
        window.__preview = window.app.shownSim;
      });
      await page.locator('.st-start').click();
      await frames(3);
      const st = await ev(() => ({
        open: window.app.startOpen,
        id: window.app.sim.state.scenarioId,
        seed: window.app.sim.config.seed,
        running: window.app.running,
        speed: window.app.speedIdx,
        reused: window.app.sim === window.__preview,
        top: window.__ui.visible(document.querySelector('.topbar')),
        side: window.__ui.visible(document.querySelector('.side')),
        name: document.querySelector('.exp-name').textContent,
        t: window.app.sim.tick,
      }));
      assert(!st.open && st.id === 'two-civs' && st.seed === 4242 && st.running && st.speed === 2, JSON.stringify(st));
      assert(st.top && st.side && st.name === 'Two Civilizations', JSON.stringify(st));
      assert(st.reused, 'Start built a different world from the one shown');
      await sleep(500);
      assert((await tick()) > st.t, 'the run does not advance');
      return 'Two Civilizations, seed 4242, 1x';
    });
    await check('a new world offers four first things to try and says how to zoom and move', async () => {
      const st = await ev(() => ({ shown: window.__ui.visible(document.querySelector('.hint-box')), text: document.querySelector('.wl-say')?.textContent.trim(), steps: document.querySelectorAll('.wl-step').length }));
      assert(st.shown && st.steps === 4 && st.text === 'Four things to try, in any order. Scroll to zoom, drag to move.', JSON.stringify(st));
    });
    await check('the experiment name in the top bar reopens the start screen and pauses', async () => {
      await ev(() => {
        const a = window.app;
        a.camera.zoom = 1.7;
        a.camera.x = 700;
        a.camera.y = 500;
        window.__before = { sim: a.sim, x: a.camera.x, y: a.camera.y, z: a.camera.zoom };
      });
      await frames(2);
      await ev(() => {
        const a = window.app;
        window.__before = { sim: a.sim, x: a.camera.x, y: a.camera.y, z: a.camera.zoom };
      });
      await page.locator('.exp-btn').click();
      const t1 = await tick();
      await sleep(400);
      const st = await ev(() => ({ open: window.app.startOpen, running: window.app.running, back: window.__ui.visible(document.querySelector('.st-back')), sel: document.querySelector('.st-item.on .st-item-name')?.textContent, seed: document.querySelector('#st-seed').value }));
      assert(st.open && !st.running && st.back, JSON.stringify(st));
      assert((await tick()) === t1, 'the run kept going behind the start screen');
      assert(st.sel === 'Two Civilizations' && st.seed === '4242', `selected ${st.sel}, seed box "${st.seed}"`);
    });
    await check('opened from a running world, "Back to my world" is the one filled button, and the page says that the world is kept', async () => {
      // a world of a few seconds is not kept yet, and then the page does not say so
      const young = await ev(() => document.querySelectorAll('.st-kept .st-note').length);
      await ev(() => {
        const a = window.app;
        a.closeStart();
        for (let i = 0; i < 200; i++) a.sim.step();
        a.openStart();
      });
      await page.locator('.st-kept .st-note').waitFor({ timeout: 5000 });
      assert(!young, 'said to be kept before it was');
      const st = await ev(() => ({ filled: [...document.querySelectorAll('.start .btn.primary')].map((b) => b.innerText.replace(/\s+/g, ' ')), note: document.querySelector('.st-kept .st-note').textContent }));
      assert(st.filled.length === 1 && /^Back to my world Two Civilizations, day \d+, \d+ creatures$/.test(st.filled[0]) && st.note === 'Your world is kept, whatever you start here.', JSON.stringify(st));
    });
    await check('a small window says how many experiments are below the edge of the list, until they are in view', async () => {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 664 });
      await sleep(300);
      const says = () => ev(() => (window.__ui.visible(document.querySelector('.st-below')) ? document.querySelector('.st-below').textContent : ''));
      const top = await says();
      await ev(() => (document.querySelector('.st-scroll').scrollTop = 1e6));
      await sleep(300);
      const end = await says();
      await page.setViewportSize(size);
      await sleep(300);
      assert(/^(\d more|7 experiments) below$/.test(top) && end === '', `at the top "${top}", at the end "${end}"`);
      return top;
    });
    await check('Back to my world closes it without changes', async () => {
      const back = page.locator('.st-back');
      await back.click({ trial: true }); // a person could click it: it is in view and nothing covers it
      const st = await back.evaluate((el) => {
        const a = window.app;
        const b = window.__before;
        const t1 = a.sim.tick;
        el.click(); // read before and after within one call: no frame in between, however busy the machine is
        return { open: a.startOpen, same: a.sim === b.sim, running: a.running, dx: a.camera.x - b.x, dy: a.camera.y - b.y, dz: a.camera.zoom - b.z, t1, t2: a.sim.tick };
      });
      assert(!st.open && st.same && st.running, JSON.stringify(st));
      assert(st.t1 === st.t2, `tick ${st.t1} before the click and ${st.t2} after it`);
      assert(Math.abs(st.dx) < 1e-6 && Math.abs(st.dy) < 1e-6 && Math.abs(st.dz) < 1e-9, `camera moved by ${st.dx}, ${st.dy}, zoom ${st.dz}`);
    });
    await check('Esc on the start screen goes back to the run', async () => {
      await page.locator('.exp-btn').click();
      await page.keyboard.press('Escape');
      const st = await ev(() => ({ open: window.app.startOpen, same: window.app.sim === window.__before.sim, running: window.app.running }));
      assert(!st.open && st.same && st.running, JSON.stringify(st));
    });
    await check('Enter in the seed box starts', async () => {
      await page.locator('.exp-btn').click();
      await page.locator('#st-seed').fill('31337');
      await page.locator('#st-seed').press('Enter');
      await frames(2);
      const st = await ev(() => ({ open: window.app.startOpen, seed: window.app.sim.config.seed, id: window.app.sim.state.scenarioId, running: window.app.running }));
      assert(!st.open && st.seed === 31337 && st.id === 'two-civs' && st.running, JSON.stringify(st));
    });
    await check('"Start paused": the world waits at its first moment and the map says so; the choice is remembered', async () => {
      const paused = page.getByRole('checkbox', { name: 'Start paused' });
      await page.locator('.exp-btn').click();
      assert(!(await paused.isChecked()), 'on although nobody chose it');
      await paused.focus();
      await page.keyboard.press('Space');
      await page.locator('.st-start').click();
      await frames(3);
      const st = await ev(() => ({ open: window.app.startOpen, running: window.app.running, tick: window.app.sim.tick, label: document.querySelector('.stop-box').textContent, kept: localStorage.getItem('al:startPaused') }));
      assert(!st.open && !st.running && st.tick === 0 && /^Paused\. It is day 1, \d\d:\d\d, and nothing has happened yet\.$/.test(st.label) && st.kept === '1', JSON.stringify(st));
      await page.keyboard.press('Space');
      await waitFor(() => window.app.running && window.app.sim.tick > 0, null, 5000);
      await page.locator('.exp-btn').click();
      assert(await paused.isChecked(), 'the choice was forgotten');
      await paused.focus();
      await page.keyboard.press('Space');
      await page.keyboard.press('Escape');
      return st.label;
    });
    await check('closing the four things keeps them away', async () => {
      const shown = await ev(() => window.__ui.visible(document.querySelector('.hint-box')));
      await page.locator('.hint-box .wl-x').click();
      const st = await ev(() => ({ shown: window.__ui.visible(document.querySelector('.hint-box')), stored: localStorage.getItem('al:hint') }));
      await page.locator('.exp-btn').click();
      await page.locator('.st-start').click();
      await frames(2);
      const again = await ev(() => window.__ui.visible(document.querySelector('.hint-box')));
      assert(shown && !st.shown && st.stored === 'done' && !again, JSON.stringify({ shown, ...st, again }));
    });
    await check('Start gives the experiment as it begins, not the world somebody changed at its first moment', async () => {
      await fresh('eden', 12345, 0);
      const was = await ev(() => {
        const a = window.app;
        const max = a.sim.config.maxAgents;
        a.enqueue({ kind: 'killAgent', id: a.sim.state.agents[0].id });
        a.enqueue({ kind: 'setConfig', patch: { maxAgents: 50 } });
        return max;
      });
      await waitFor(() => window.app.sim.config.maxAgents === 50);
      await ev(() => window.app.openStart());
      const items = page.locator('.st-item');
      const on = await items.evaluateAll((l) => l.findIndex((x) => x.classList.contains('on')));
      for (const i of [on + 1, on]) {
        await items.nth(i).click();
        await frames(2);
      }
      await page.locator('.st-start').click();
      const st = await ev(() => ({ max: window.app.sim.config.maxAgents, log: window.app.sim.state.interventionLog.length, undo: !document.querySelector('.undo-btn').disabled }));
      assert(st.max === was && st.log === 0 && !st.undo, JSON.stringify(st));
    });
  });

  // =================================================================== start every experiment
  await section('experiments', async () => {
    for (const sc of scenarios) {
      await check(`start ${sc.name} from the start screen`, async () => {
        await ev(() => window.app.startOpen || window.app.openStart());
        await page.locator('.st-item', { has: page.locator('.st-item-name', { hasText: exact(sc.name) }) }).click();
        await ev(() => (document.querySelector('.st-detail .fold').open = true));
        await page.locator('#st-seed').fill('');
        const def = Number(/^(\d+)/.exec(await page.locator('#st-seed').getAttribute('placeholder'))?.[1]);
        await waitFor(({ id, def }) => window.app.shownSim.state.scenarioId === id && window.app.shownSim.config.seed === def, { id: sc.id, def }, 3000);
        await page.locator('.st-start').click();
        await frames(2);
        const st = await ev(() => ({
          id: window.app.sim.state.scenarioId,
          seed: window.app.sim.config.seed,
          tick: window.app.sim.tick,
          top: document.querySelector('.exp-name').textContent,
          title: document.title,
          n: window.app.sim.state.agents.length,
          running: window.app.running,
        }));
        await ev(() => window.app.setPaused(true));
        assert(st.id === sc.id && st.top === sc.name && st.seed === def && st.running, JSON.stringify(st));
        assert(st.tick <= 30 && st.n > 0, `tick ${st.tick}, ${st.n} agents`); // a new world, a second old at most
        assert(st.title === `Artificial Life: ${sc.name}`, `title "${st.title}"`);
        return `${st.n} agents, seed ${st.seed}`;
      });
    }
  });

  // =================================================================== top bar
  await section('topbar', async () => {
    await fresh('eden', 12345, 0);
    await ev(() => window.app.setPaused(false));
    const pausedPill = page.locator('.pills .pill').first();
    await check('play/pause button', async () => {
      const btn = page.locator('.play-btn');
      await btn.click();
      assert((await ev(() => window.app.running)) === false, 'click did not pause');
      assert(await pausedPill.isVisible(), 'Paused pill not shown');
      assert((await pausedPill.textContent()) === 'Paused', `pill "${await pausedPill.textContent()}"`);
      const t1 = await tick();
      await sleep(250);
      assert((await tick()) === t1, 'ticks advance while paused');
      await btn.click();
      assert((await ev(() => window.app.running)) === true, 'click did not resume');
      await sleep(300);
      assert((await tick()) > t1, 'ticks do not advance after resume');
      assert(!(await pausedPill.isVisible()), 'Paused pill still shown');
    });
    await check('the Paused pill resumes', async () => {
      await page.locator('.play-btn').click();
      await pausedPill.click();
      assert(await ev(() => window.app.running), 'pill click did not resume');
    });
    await check('step button advances exactly one tick', async () => {
      await page.locator('.play-btn').click(); // pause
      await frames(2);
      const t1 = await tick();
      const step = page.getByRole('button', { name: 'Step one tick' });
      await step.click();
      await frames(3);
      const t2 = await tick();
      assert(t2 === t1 + 1, `tick ${t1} then ${t2}`);
      await step.click();
      await step.click();
      await frames(3);
      assert((await tick()) === t1 + 3, 'three clicks did not make three ticks');
      assert((await ev(() => window.app.running)) === false, 'step resumed the run');
    });
    await check('step while running pauses and steps', async () => {
      await ev(() => window.app.setPaused(false));
      await page.getByRole('button', { name: 'Step one tick' }).click();
      assert((await ev(() => window.app.running)) === false, 'not paused after step');
    });
    await check('slower and faster step through the speeds and stop at the ends', async () => {
      await ev(() => window.app.setSpeed(2));
      const faster = page.getByRole('button', { name: 'Faster' });
      const slower = page.getByRole('button', { name: 'Slower' });
      await faster.click();
      const a = await ev(() => ({ i: window.app.speedIdx, l: document.querySelector('.speed-label').textContent }));
      await slower.click();
      await slower.click();
      const b = await ev(() => ({ i: window.app.speedIdx, l: document.querySelector('.speed-label').textContent }));
      await slower.click();
      await slower.click();
      const c = await ev(() => window.app.speedIdx);
      await ev(() => window.app.setSpeed(9));
      await faster.click();
      const d = await ev(() => ({ i: window.app.speedIdx, l: document.querySelector('.speed-label').textContent }));
      await ev(() => window.app.setSpeed(2));
      assert(a.i === 3 && a.l === '2x' && b.i === 1 && b.l === '1/2x' && c === 0 && d.i === 9 && d.l === 'Max', JSON.stringify({ a, b, c, d }));
      return `${a.l}, ${b.l}, ${SPEED_LABELS[c]}, ${d.l}`;
    });
    const labels = await ev(() => [...document.querySelectorAll('.speed-menu .menu-item[data-i]')].map((b) => b.firstElementChild.textContent));
    await check('the speed menu lists 1/4x to 64x and Max with their tick rates', async () => {
      await page.locator('.speed-label').click();
      const st = await ev(() => ({ shown: window.__ui.visible(document.querySelector('.speed-menu')), subs: [...document.querySelectorAll('.speed-menu .menu-sub')].map((s) => s.textContent) }));
      await page.keyboard.press('Escape');
      assert(labels.join(' ') === SPEED_LABELS.join(' '), `labels ${labels.join(' ')}`);
      assert(st.shown && st.subs[2] === 'a day every 20 s' && st.subs[9] === 'as fast as possible', JSON.stringify(st));
      assert(!(await page.locator('.speed-menu').isVisible()), 'Esc did not close the speed menu');
      return labels.join(' ');
    });
    await ev(() => window.app.setPaused(false));
    const rates = [];
    for (let i = 0; i < SPEED_LABELS.length; i++) {
      await check(`speed ${SPEED_LABELS[i]}`, async () => {
        await pickSpeed(i);
        const st = await ev((i) => {
          const b = document.querySelector(`.speed-menu .menu-item[data-i="${i}"]`);
          return { idx: window.app.speedIdx, on: b.classList.contains('on'), aria: b.getAttribute('aria-checked'), label: document.querySelector('.speed-label').textContent, menu: document.querySelector('.speed-menu').classList.contains('show') };
        }, i);
        assert(st.idx === i && st.on && st.aria === 'true' && st.label === SPEED_LABELS[i] && !st.menu, JSON.stringify(st));
        await sleep(250);
        const r = await ev(async () => {
          const a = window.app;
          const k0 = a.sim.tick;
          const t0 = performance.now();
          await new Promise((res) => setTimeout(res, 1100));
          const num = document.querySelectorAll('.drawer .kv .num');
          return { tps: ((a.sim.tick - k0) * 1000) / (performance.now() - t0), shown: Number(num[0].textContent.replace(/,/g, '')), limited: document.querySelector('.speed-label').classList.contains('limited') };
        });
        rates.push(r.tps);
        const mult = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 0][i];
        const want = 30 * mult;
        if (mult > 0 && mult <= 2) assert(Math.abs(r.tps - want) <= Math.max(2, want * 0.3) || (r.tps < want && r.limited), `measured ${r.tps.toFixed(1)} TPS, want about ${want}`);
        else if (mult > 2) assert(r.tps >= want * 0.7 || r.limited || r.tps > 90, `measured ${r.tps.toFixed(1)} TPS for ${want} requested and the speed label is not marked`);
        else assert(r.tps > 60, `Max ran only ${r.tps.toFixed(1)} TPS`);
        assert(Number.isFinite(r.shown), 'the Settings performance readout is not a number');
        return `${r.tps.toFixed(1)} TPS measured, Settings shows ${r.shown}${r.limited ? ' (speed label marked: the computer cannot keep up)' : ''}`;
      });
    }
    await check('speed changes TPS monotonically (1/4x < 1x < 4x <= Max)', async () => {
      assert(rates.length === 10, 'missing rates');
      assert(rates[0] < rates[2] && rates[2] < rates[4] && rates[4] <= rates[9] * 1.15, `rates ${rates.map((r) => r.toFixed(0)).join(', ')}`);
      return rates.map((r, i) => `${SPEED_LABELS[i]}=${r.toFixed(0)}`).join(' ');
    });
    await pickSpeed(2);
    await check('night darkens the map up to 8x; above, and with reduced motion, the light stays even', async () => {
      const was = await ev(() => {
        const app = window.app;
        const was = { paused: !app.running, overlay: app.view.overlay };
        app.setPaused(true);
        app.setOverlay('none');
        app.fitWorld();
        for (let i = 0; i < 1300 && app.sim.state.env.daylight > 0.02; i++) app.sim.step();
        return was;
      });
      /** Mean light (0 to 255) of the middle of the map at speed `i`, once it no longer changes. */
      const light = async (i) => {
        await ev((i) => window.app.setSpeed(i), i);
        await sleep(900);
        return ev(() => {
          const c = window.app.renderer.canvas;
          const d = c.getContext('2d').getImageData(Math.round(c.width * 0.35), Math.round(c.height * 0.3), Math.round(c.width * 0.3), Math.round(c.height * 0.4)).data;
          let s = 0;
          for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3;
          return s / (d.length / 4);
        });
      };
      const l = { '1x': await light(2), '8x': await light(5), '16x': await light(6), '64x': await light(8), Max: await light(9), 'back at 1x': await light(2) };
      const moon = await ev(() => window.app.el.dayIcon.classList.contains('night'));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      l['1x, reduced motion'] = await light(2);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await ev((was) => {
        window.app.setOverlay(was.overlay);
        window.app.setPaused(was.paused);
      }, was);
      const text = Object.entries(l)
        .map(([k, v]) => `${k} ${v.toFixed(0)}`)
        .join(', ');
      for (const k of ['1x', '8x', 'back at 1x']) assert(l[k] < l['64x'] * 0.75, `not darker at ${k}: ${text}`);
      for (const k of ['16x', 'Max', '1x, reduced motion']) assert(Math.abs(l[k] - l['64x']) < 3, `the light differs at ${k}: ${text}`);
      assert(moon, 'the clock does not show the moon at night');
      return text;
    });
    await check('the speed menu closes on a click elsewhere', async () => {
      await page.locator('.speed-label').click();
      const open = await page.locator('.speed-menu').isVisible();
      await page.locator('.clock').click();
      assert(open && !(await page.locator('.speed-menu').isVisible()), `open ${open}, still open after a click elsewhere`);
    });
    await check('help button opens the controls list; the close button closes it', async () => {
      await page.locator('.topbar').getByRole('button', { name: 'Help' }).click();
      await page.locator('.modal-back.show').waitFor({ state: 'visible', timeout: 10_000 });
      const st = await ev(() => ({ rows: document.querySelectorAll('.modal .key-row').length, heads: [...document.querySelectorAll('.modal .key-grid h3')].map((x) => x.textContent), guide: [...document.querySelectorAll('.modal .help-h')].map((x) => x.textContent), title: document.querySelector('.modal h2').textContent }));
      assert(st.rows >= 25 && st.title === 'Help' && st.heads.join(',') === 'Mouse,Tools,Keyboard' && st.guide.join(',') === 'What am I looking at?,Map key,Things to try,A few words,Mouse and keyboard', JSON.stringify(st));
      assert(/^Letters too small\? .*press plus/.test(await page.locator('.modal .help-guide > p').first().textContent()), 'Help does not begin with how to make the letters larger');
      await page.locator('.modal').getByRole('button', { name: 'Close' }).click();
      assert(!(await page.locator('.modal-back').isVisible()), 'overlay still visible after close');
      return `${st.rows} rows: ${st.heads.join(', ')}`;
    });
    await check('the map key says what every sign means, without hovering, and names the close-up signs when you zoom in', async () => {
      const key = () =>
        ev(() => {
          const seen = (e) => window.__ui.visible(e);
          const p = document.querySelector('.map-key');
          return { rows: [...p.querySelectorAll('.mk-label')].filter(seen).map((e) => e.textContent), text: p.textContent, tips: p.querySelectorAll('li[data-tip], li [data-tip]').length, open: seen(p), far: seen(p.querySelector('.mk-far')), cut: p.scrollWidth > p.clientWidth };
        });
      const z = await ev(() => window.app.camera.zoom);
      await ev(() => window.app.mapKey.set(true));
      await sleep(300);
      const far = await key();
      assert(far.open && far.far && far.tips === 0 && !far.cut, JSON.stringify(far));
      for (const w of ['Selected creature', 'How far it can see', 'Born', 'Died', 'Fighting', 'Sick creature', 'Tribe camp', 'Plenty of food', 'Eaten bare', 'Night']) assert(far.rows.includes(w), `"${w}" is missing: ${far.rows.join(', ')}`);
      assert(!/ring|dashed|dotted|stepped|hover/i.test(far.text), `it names the picture instead of the meaning: ${far.text}`);
      await ev(() => (window.app.camera.zoom = 4));
      await sleep(400);
      const near = await key();
      await ev((zoom) => (window.app.camera.zoom = zoom), z);
      for (const w of ["Edge of a tribe's land", 'Friend', 'Enemy', 'Eating', 'Resting', 'Fleeing', 'Courting', 'Hurt', 'Carrying food']) assert(near.rows.includes(w), `"${w}" is missing close up: ${near.rows.join(', ')}`);
      assert(!near.far && !near.cut, JSON.stringify(near));
      // with a layer on it says what the colors mean now
      const under = async (layer) => {
        await ev((k) => window.app.setOverlay(k), layer);
        await sleep(400);
        return key();
      };
      const sick = await under('disease');
      const gene = await under('gene');
      const plain = await under('none');
      assert(sick.rows.includes('Disease: healthy to many sick') && !sick.rows.includes('Plenty of food') && !sick.cut, `disease layer: ${JSON.stringify(sick)}`);
      assert(gene.rows.some((r) => /^Creature, colored by (?!tribe)/.test(r)) && !gene.rows.includes('Creature, colored by tribe') && !gene.cut, `gene layer: ${JSON.stringify(gene)}`);
      assert(plain.rows.join() === far.rows.join(), `after the layers: ${plain.rows.join(', ')}`);
      return `${far.rows.length} signs, ${near.rows.length} close up`;
    });
    await check('help overlay closes on a backdrop click', async () => {
      await page.locator('.topbar').getByRole('button', { name: 'Help' }).click();
      await page.mouse.click(8, 450); // backdrop, outside the modal card
      assert(!(await page.locator('.modal-back').isVisible()), 'overlay still visible');
    });
    await check('side panel button hides and shows the side panel', async () => {
      const btn = page.getByRole('button', { name: 'Side panel' });
      const w0 = await ev(() => window.app.camera.viewW);
      await btn.click();
      await frames(3);
      const hidden = await ev(() => getComputedStyle(document.querySelector('.side')).display === 'none');
      const w1 = await ev(() => window.app.camera.viewW);
      assert(hidden, 'side panel still displayed');
      assert(w1 > w0 + 200, `map did not grow (${w0} to ${w1})`);
      assert((await ev(() => localStorage.getItem('al:hideSide'))) === '1', 'not remembered');
      await btn.click();
      await frames(3);
      const shown = await ev(() => getComputedStyle(document.querySelector('.side')).display !== 'none');
      assert(shown && (await ev(() => window.app.camera.viewW)) === w0, 'not restored');
      return `map ${w0} to ${w1} px wide`;
    });
    await check('Settings opens and closes the settings drawer', async () => {
      const btn = page.getByRole('button', { name: 'Settings', exact: true });
      await btn.click();
      const a = await page.locator('.drawer').isVisible();
      await btn.click();
      const b = await page.locator('.drawer').isVisible();
      await btn.click();
      await page.getByRole('button', { name: 'Close settings' }).click();
      const c = await page.locator('.drawer').isVisible();
      assert(a && !b && !c, `open ${a}, after second click ${b}, after close ${c}`);
      // each way of closing it gives the page behind it back (the x once left the side panel dead)
      const left = await ev(() => ({ off: document.querySelectorAll('[inert]').length, on: document.querySelector('.settings-open, .topbar .btn[aria-label="Settings"].on') !== null }));
      assert(!left.off && !left.on, `after the x: ${JSON.stringify(left)}`);
    });
    await check('top bar: clock in words with a sun or moon, agent count, no TPS or FPS', async () => {
      await frames(4);
      const r = await ev(() => {
        const a = window.app;
        const day = Math.floor((a.sim.tick + 180) / 600); // the day of now, not that of the tick before (env)
        // the population is written with the panels (4 times a second), from the living agents: refresh, then compare
        a.updatePanels(false);
        return {
          clock: document.querySelector('.clock-text').textContent,
          tip: document.querySelector('.clock').dataset.tip ?? '',
          icon: !!document.querySelector('.day-ic svg'),
          pop: document.querySelector('.pop-text').textContent,
          n: a.sim.state.agents.filter((g) => g.alive).length,
          day: day + 1,
          year: Math.floor(day / (4 * a.sim.config.daysPerSeason)) + 1,
          simTick: a.sim.tick,
          top: document.querySelector('.topbar').textContent,
        };
      });
      assert(/^Day [\d,]+(, (spring|summer|autumn|winter))?, year \d+$/.test(r.clock), `clock "${r.clock}"`);
      assert(r.clock.startsWith(`Day ${r.day.toLocaleString('en-US')},`) && r.clock.endsWith(`year ${r.year}`), `clock "${r.clock}" vs day ${r.day}, year ${r.year}`);
      assert(r.icon, 'no sun or moon icon');
      assert(r.pop === `${r.n.toLocaleString('en-US')} ${r.n === 1 ? 'creature' : 'creatures'}`, `"${r.pop}" vs ${r.n}`);
      assert(/Tick [\d,]+/.test(r.tip), `clock tooltip "${r.tip}"`);
      assert(!/\b(TPS|FPS)\b/.test(r.top), 'TPS or FPS still in the top bar');
      return `${r.clock}, ${r.pop}`;
    });
    await check('Settings, Performance shows ticks and frames per second', async () => {
      await ev(() => window.app.setPaused(false));
      await sleep(1200);
      await openDrawer();
      const st = await ev(() => [...document.querySelectorAll('.drawer .kv dd')].map((d) => d.textContent));
      await ev(() => window.app.showSettings(false));
      assert(/^[\d,]+ ticks per second$/.test(st[0]) && /^[\d,]+ frames per second$/.test(st[1]) && Number(st[1].replace(/\D/g, '')) > 0, JSON.stringify(st));
      return st.join(', ');
    });
  });

  // =================================================================== tools (rail and options)
  await section('tools', async () => {
    await fresh('eden', 12345, 240);
    await check('Inspect is the default; the rail shows every tool with its name, and the key in the tooltip', async () => {
      const st = await ev(() => ({
        tool: window.app.tool.id,
        btns: [...document.querySelectorAll('.rail .rail-btn')].map((b) => ({ text: getComputedStyle(b, '::after').content, short: b.dataset.short, cut: b.scrollWidth > b.clientWidth || b.scrollHeight > b.clientHeight, svg: !!b.querySelector('svg path, svg circle, svg rect'), tip: b.dataset.tip })),
        panel: window.__ui.visible(document.querySelector('.tool-panel')),
      }));
      assert(st.tool === 'inspect' && !st.panel, JSON.stringify({ tool: st.tool, panel: st.panel }));
      assert(st.btns.length === 9, `${st.btns.length} rail buttons`);
      st.btns.forEach((b, k) => {
        assert(b.short && b.text === `"${b.short}"` && b.svg && !b.cut, `rail button ${k + 1} shows "${b.text}" (cut off: ${b.cut}) or has no icon`);
        assert(b.tip === `${TOOL_NAMES[k]}, key ${k + 1}`, `rail button ${k + 1} tooltip "${b.tip}"`);
      });
      return st.btns.map((b) => b.tip).join(', ');
    });
    for (let k = 0; k < 9; k++) {
      await check(`key ${k + 1} selects ${TOOL_NAMES[k]}`, async () => {
        await page.locator('canvas.world').focus();
        await page.keyboard.press(String(k + 1));
        const st = await ev(() => ({
          tool: window.app.tool.id,
          rail: [...document.querySelectorAll('.rail-btn')].findIndex((b) => b.classList.contains('on')),
          pressed: document.querySelector('.rail-btn.on')?.getAttribute('aria-pressed'),
          title: document.querySelector('.tool-panel .tp-title > span')?.textContent ?? '',
          shown: window.__ui.visible(document.querySelector('.tool-panel')),
        }));
        assert(st.tool === TOOL_IDS[k] && st.rail === k && st.pressed === 'true', `tool ${st.tool}, rail ${st.rail}`);
        if (k === 0) assert(!st.shown, 'options panel shown for Inspect');
        else assert(st.shown && st.title === TOOL_NAMES[k], `panel ${st.shown}, title "${st.title}"`);
        return k === 0 ? 'no options panel' : st.title;
      });
    }
    await page.keyboard.press('1'); // clicking the active tool's button would go back to Inspect
    for (let k = 8; k >= 0; k--) {
      await check(`rail button ${k + 1} opens only the ${TOOL_NAMES[k]} options`, async () => {
        await page.locator('.rail-btn').nth(k).click();
        const st = await ev(() => ({
          tool: window.app.tool.id,
          shown: window.__ui.visible(document.querySelector('.tool-panel')),
          how: document.querySelector('.tool-panel .tp-how')?.textContent ?? '',
          sliders: window.__ui.sliderLabels('.tool-panel'),
          choices: [...document.querySelectorAll('.tool-panel .rows.two .chip')].filter((c) => window.__ui.visible(c)).map((c) => c.textContent),
          whole: [...document.querySelectorAll('.tool-panel .tp-whole .btn')].filter((c) => window.__ui.visible(c)).map((c) => c.textContent),
          designer: window.__ui.visible(document.querySelector('.tool-panel .designer')),
        }));
        const id = TOOL_IDS[k];
        assert(st.tool === id, `tool ${st.tool}`);
        if (id === 'inspect') {
          assert(!st.shown, 'options panel shown for Inspect');
          return;
        }
        assert(st.shown && st.how.length > 10, `panel ${st.shown}, how "${st.how}"`);
        assert([...st.sliders].sort().join('|') === [...TOOL_SLIDERS[id]].sort().join('|'), `sliders ${st.sliders.join(', ')} (want ${TOOL_SLIDERS[id].join(', ')})`);
        assert(st.designer === (id === 'spawn'), `population designer shown: ${st.designer}`);
        if (id === 'terrain') assert(st.choices.length === 8, `${st.choices.length} terrains`);
        else if (id === 'disaster') assert(st.choices.length === 6 && !st.whole.length, `${st.choices.length} types, whole map ${st.whole}`); // a meteor strikes one spot
        else assert(!st.choices.length && !st.whole.length, `other choices shown: ${st.choices} ${st.whole}`);
        return [...st.sliders, ...(st.choices.length ? [`${st.choices.length} choices`] : []), ...st.whole].join(', ') || 'no settings';
      });
    }
    await check('clicking the active tool again returns to Inspect', async () => {
      await page.locator('.rail-btn').nth(3).click();
      const a = await ev(() => window.app.tool.id);
      await page.locator('.rail-btn').nth(3).click();
      const b = await ev(() => window.app.tool.id);
      assert(a === 'addFood' && b === 'inspect', `${a} then ${b}`);
    });
    const optionsNow = () =>
      ev(() => {
        const p = document.querySelector('.tool-panel');
        const r = p.getBoundingClientRect();
        const line = p.querySelector('.tp-head').innerText.replace(/\s+/g, ' ').trim();
        return { tool: window.app.tool.id, shown: window.__ui.visible(p), body: window.__ui.visible(p.querySelector('.tp-body')), h: r.height, line, brush: !!window.app.view.brush };
      });
    await check('Done folds the options to one line and keeps the tool; the cross on that line goes back to Inspect', async () => {
      await page.keyboard.press('6');
      await page.locator('.tool-panel .tp-fold', { hasText: 'Done' }).click();
      const a = await optionsNow();
      assert(a.tool === 'fertilize' && a.shown && !a.body && a.h < 60, `after Done ${JSON.stringify(a)}`);
      await page.locator('.tool-panel .tp-x').click();
      const b = await optionsNow();
      assert(b.tool === 'inspect' && !b.shown, `after the cross ${JSON.stringify(b)}`);
      return a.line;
    });
    await check('the options fold while the mouse is on the map, so that they never hide the target, and open again under it', async () => {
      await page.locator('.rail-btn').nth(7).click();
      await chip('.tool-panel .rows.two', 'Drought').click();
      const full = await optionsNow();
      const c = await ev(() => window.__ui.canvasRect());
      await page.mouse.move(c.x + c.w * 0.6, c.y + c.h * 0.6, { steps: 4 });
      await sleep(500);
      const map = await optionsNow();
      const covered = await ev(({ w, h }) => {
        const p = document.querySelector('.tool-panel').getBoundingClientRect();
        return (p.width * p.height) / (w * h);
      }, c);
      const line = page.locator('.tool-panel .tp-title');
      await line.hover();
      await sleep(400);
      const back = await optionsNow();
      assert(full.body && !map.body && map.tool === 'disaster' && map.brush && back.body, `full ${JSON.stringify(full)}, on the map ${JSON.stringify(map)}, back ${JSON.stringify(back)}`);
      assert(covered < 0.03, `the folded options cover ${(covered * 100).toFixed(1)}% of the map`);
      assert(/^Disaster Drought, \d+ tiles? Options$/i.test(map.line), `the line says "${map.line}"`);
      await page.keyboard.press('Escape');
      return `${map.line}; ${(covered * 100).toFixed(1)}% of the map`;
    });
    await check('from the keyboard, Tab opens folded options and they stay open', async () => {
      await page.locator('canvas.world').hover({ position: { x: 700, y: 500 } });
      await page.keyboard.press('7');
      const a = await optionsNow(); // picked by key with the mouse on the map: the aim comes first
      await page.locator('.rail-btn').nth(8).focus();
      await page.keyboard.press('Tab');
      await page.mouse.move(900, 560); // a nudge of the mouse must not close what a keyboard user is in
      await sleep(450);
      const b = await optionsNow();
      const focus = await ev(() => document.activeElement?.closest('.tool-panel') !== null);
      await page.keyboard.press('Escape');
      assert(!a.body && b.body && focus, `picked by key ${JSON.stringify(a)}, after Tab ${JSON.stringify(b)}, focus inside ${focus}`);
    });
    await check('changing the brush size shows its circle on the free part of the map', async () => {
      await page.locator('.rail-btn').nth(3).click();
      const s = slider('.tool-panel', 'Brush size');
      const box = await s.boundingBox();
      await page.mouse.click(box.x + box.width * 0.4, box.y + box.height / 2);
      await frames(3);
      const r = await ev(() => {
        const b = window.app.view.brush;
        const p = document.querySelector('.tool-panel').getBoundingClientRect();
        const q = b && window.__ui.screenOf(b.x, b.y);
        return { r: b?.radius, want: window.app.settings.radius, free: !!q && (q.x > p.right || q.y > p.bottom) };
      });
      await sleep(1700);
      const later = await ev(() => !!window.app.view.brush);
      await page.keyboard.press('Escape');
      assert(r.r === r.want && r.free && !later, `${JSON.stringify(r)}, still shown later: ${later}`);
      return `radius ${r.r}`;
    });

    await check('inspect: a click selects the agent under the cursor and opens the Creature tab', async () => {
      await page.keyboard.press('1');
      await setTab('Overview');
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(9);
        return ag && { id: ag.id, x: ag.x, y: ag.y, name: ag.name };
      });
      assert(a, 'no isolated agent');
      await clickWorld(a.x, a.y, { zoom: 3 });
      await frames(2);
      const st = await ev(() => ({ sel: window.app.view.selectedId, tab: document.querySelector('.tab.on')?.textContent, name: document.querySelector('.pane-inspector .insp-name')?.textContent ?? '' }));
      assert(st.sel === a.id, `selected ${st.sel}, wanted ${a.id}`);
      assert(st.tab === 'Creature', `tab ${st.tab}`);
      assert(st.name === a.name, `Creature tab shows "${st.name}"`);
      return a.name;
    });
    await check('inspect: clicking an agent opens a hidden side panel', async () => {
      await page.getByRole('button', { name: 'Side panel' }).click();
      await frames(3);
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(9, undefined, undefined, (x) => x.id !== window.app.view.selectedId);
        return ag && { id: ag.id, x: ag.x, y: ag.y };
      });
      await clickWorld(a.x, a.y, { zoom: 3 });
      await frames(3);
      const st = await ev(() => ({ side: getComputedStyle(document.querySelector('.side')).display !== 'none', sel: window.app.view.selectedId, tab: document.querySelector('.tab.on')?.textContent }));
      assert(st.side && st.sel === a.id && st.tab === 'Creature', JSON.stringify(st));
    });
    await check('inspect: a click on empty ground deselects', async () => {
      const g = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 2, undefined, undefined, 30));
      assert(g, 'no empty grass');
      await clickWorld(g.x, g.y, { zoom: 3 });
      assert((await ev(() => window.app.view.selectedId)) === -1, 'still selected');
    });
    await check('inspect: drag moves the map', async () => {
      const c = await ev(() => ({ ...window.__ui.canvasRect(), cx: window.app.camera.x, z: window.app.camera.zoom }));
      await page.mouse.move(c.x + c.w / 2, c.y + c.h / 2);
      await page.mouse.down();
      await page.mouse.move(c.x + c.w / 2 - 120, c.y + c.h / 2, { steps: 6 });
      await page.mouse.up();
      const cx = await ev(() => window.app.camera.x);
      approx(cx - c.cx, 120 / c.z, 2, 'camera x after a 120 px drag');
    });

    // ---------------- Add agents and the population designer
    const grass = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 4, undefined, undefined, 60));
    async function spawnAt(x, y) {
      const before = await ev(() => ({ next: window.app.sim.state.nextAgentId, t: window.app.sim.tick, nextTribe: window.app.sim.state.nextTribeId }));
      await clickWorld(x, y, { zoom: 2 });
      await waitTick(before.t + 1);
      return ev((b) => {
        const s = window.app.sim.state;
        const made = s.agents.filter((a) => a.id >= b.next && a.parents[0] === -1);
        const G = ['speed', 'size', 'perception', 'metabolism', 'aggression', 'sociability', 'altruism', 'fertility', 'longevity', 'immunity', 'efficiency', 'hue'];
        const mean = {};
        const sd = {};
        G.forEach((g, i) => {
          const v = made.map((a) => a.genes[i]);
          const m = v.reduce((p, q) => p + q, 0) / Math.max(1, v.length);
          mean[g] = m;
          sd[g] = Math.sqrt(v.reduce((p, q) => p + (q - m) ** 2, 0) / Math.max(1, v.length));
        });
        const tribeIds = [...new Set(made.map((a) => a.tribeId))];
        const newTribes = s.tribes.filter((t) => t.id >= b.nextTribe).map((t) => ({ id: t.id, name: t.name }));
        return { n: made.length, mean, sd, tribeIds, newTribes, passable: made.every((a) => window.app.sim.passableAt(a.x, a.y)) };
      }, before);
    }
    const designer = '.tool-panel .designer';
    /** The color that the designer's dot shows, or '' while it is hidden: with every tribe color in use nobody can say. */
    const dot = () => ev(() => ((s) => (getComputedStyle(s).visibility === 'hidden' ? '' : s.style.backgroundColor))(document.querySelector('.designer-swatch')));
    /** The color of a living tribe, as the dot shows it for a group that joins it. */
    async function dotOf(tribe) {
      await openTool();
      await ev(() => window.app.designer.refreshTribes());
      await page.locator(`${designer} select`).selectOption(String(tribe));
      const color = await dot();
      await page.locator(`${designer} select`).selectOption('new');
      return color;
    }
    await check('add agents: a click adds the group size (default 20) as a new tribe, in the color that the dot showed', async () => {
      await page.keyboard.press('2');
      await openTool();
      assert(grass, 'no grass');
      const n0 = await pop();
      assert((await dot()) === '' && (await page.locator(`${designer} select`).inputValue()) === 'fit', 'a color promised while the place decides which tribe they join');
      await page.locator(`${designer} select`).selectOption('new');
      const promised = await dot();
      const r = await spawnAt(grass.x, grass.y);
      assert(r.n === 20, `spawned ${r.n}`);
      assert((await pop()) >= n0 + 18, 'population did not increase');
      assert(r.newTribes.length === 1 && r.tribeIds.length === 1 && r.tribeIds[0] === r.newTribes[0].id, `tribes ${JSON.stringify(r.newTribes)} / ${r.tribeIds}`);
      assert(r.passable, 'spawned on impassable ground');
      const got = await dotOf(r.newTribes[0].id);
      assert(promised.startsWith('rgb') && got === promised, `the dot showed ${promised || 'nothing'}, the new tribe is ${got}`);
      return `+${r.n} agents, new tribe ${r.newTribes[0].name}`;
    });
    await check('add agents: group size slider', async () => {
      await setRange(slider(designer, 'Group size'), 7);
      const r = await spawnAt(grass.x + 40, grass.y);
      assert(r.n === 7, `spawned ${r.n}`);
    });
    const PRESETS = {
      'Gentle foragers': { aggression: 0.04, altruism: 0.88 },
      'Warlike raiders': { aggression: 0.96, size: 0.75 },
      'Swift scouts': { speed: 0.95, size: 0.28 },
      'Hardy giants': { size: 0.95, longevity: 0.88 },
      Balanced: { aggression: 0.4, sociability: 0.55 },
    };
    await setRange(slider(designer, 'Group size'), 24);
    for (const [name, genes] of Object.entries(PRESETS)) {
      await check(`add agents: preset "${name}" sets the spawned genes`, async () => {
        await openTool();
        await chip(`${designer} .presets`, name).click();
        assert((await chip(`${designer} .presets`, name).getAttribute('aria-checked')) === 'true', 'preset not marked');
        const r = await spawnAt(grass.x, grass.y + 30);
        assert(r.n === 24, `spawned ${r.n}`);
        for (const [g, v] of Object.entries(genes)) approx(r.mean[g], v, 0.06, `mean ${g}`);
        return Object.keys(genes)
          .map((g) => `${g} ${r.mean[g].toFixed(2)}`)
          .join(', ');
      });
    }
    await check('add agents: the Random preset rolls new gene means', async () => {
      const g0 = await ev(() => ({ ...window.app.designer.genes }));
      await openTool();
      await chip(`${designer} .presets`, 'Random').click();
      const g1 = await ev(() => ({ ...window.app.designer.genes }));
      const changed = Object.keys(g0).filter((k) => Math.abs(g0[k] - g1[k]) > 1e-6).length;
      assert(changed >= 8, `only ${changed} genes changed`);
      const r = await spawnAt(grass.x - 30, grass.y);
      approx(r.mean.speed, g1.speed, 0.08, 'mean speed');
    });
    await check('add agents: Customize genes opens the gene sliders', async () => {
      await openTool();
      const before = await ev(() => window.__ui.sliderLabels('.tool-panel .designer'));
      const fold = page.locator(`${designer} details.fold`);
      if (!(await fold.evaluate((d) => d.open))) await page.locator(`${designer} details.fold > summary`).click();
      const after = await ev(() => window.__ui.sliderLabels('.tool-panel .designer'));
      const title = await page.locator(`${designer} details.fold > summary`).textContent();
      assert(title === 'Customize genes', `fold "${title}"`);
      assert(before.length === 1 && after.length === 14 && after.includes('Variation') && after.includes('Color marker'), `before ${before.join(', ')} / after ${after.join(', ')}`);
      return after.slice(1).join(', ');
    });
    await check('add agents: gene sliders change the spawned genes', async () => {
      await openTool();
      await chip(`${designer} .presets`, 'Balanced').click();
      await setRange(slider(designer, 'Speed'), 0.12);
      await setRange(slider(designer, 'Immunity'), 0.9);
      await setRange(slider(designer, 'Color marker'), 0.6);
      const presetOn = await page.locator(`${designer} .presets .chip.on`).count();
      assert(presetOn === 0, 'preset still marked after a manual edit');
      const r = await spawnAt(grass.x, grass.y - 30);
      approx(r.mean.speed, 0.12, 0.06, 'mean speed');
      approx(r.mean.immunity, 0.9, 0.06, 'mean immunity');
      approx(r.mean.hue, 0.6, 0.06, 'mean hue');
      return `speed ${r.mean.speed.toFixed(2)}, immunity ${r.mean.immunity.toFixed(2)}, hue ${r.mean.hue.toFixed(2)}`;
    });
    await check('add agents: variation 0 makes clones', async () => {
      await setRange(slider(designer, 'Variation'), 0);
      const r = await spawnAt(grass.x + 30, grass.y + 30);
      const maxSd = Math.max(...Object.values(r.sd));
      assert(maxSd < 1e-6, `gene sd ${maxSd}`);
      await setRange(slider(designer, 'Variation'), 0.08);
    });
    await check('add agents: all 12 gene sliders set the spawned genome', async () => {
      const LABELS = ['Speed', 'Body size', 'Eyesight', 'Hunger rate', 'Aggression', 'Friendliness', 'Generosity', 'Breeding drive', 'Lifespan', 'Immunity', 'Food per bite', 'Color marker'];
      const G = ['speed', 'size', 'perception', 'metabolism', 'aggression', 'sociability', 'altruism', 'fertility', 'longevity', 'immunity', 'efficiency', 'hue'];
      const want = LABELS.map((_, i) => Number((0.13 + i * 0.07).toFixed(2)));
      for (let i = 0; i < LABELS.length; i++) await setRange(slider(designer, LABELS[i]), want[i]);
      await setRange(slider(designer, 'Variation'), 0);
      const r = await spawnAt(grass.x - 30, grass.y + 30);
      const bad = G.filter((g, i) => Math.abs(r.mean[g] - want[i]) > 1e-6).map((g) => `${g} ${r.mean[g]}`);
      assert(r.n > 0 && !bad.length, `genes off: ${bad.join(', ')}`);
      await setRange(slider(designer, 'Variation'), 0.08);
      return G.map((g) => `${g} ${r.mean[g].toFixed(2)}`).join(' ');
    });
    await check('add agents: the trait preview and colour swatch follow the genes', async () => {
      await openTool();
      await page.locator(`${designer} select`).selectOption('none'); // a tribe has one color for all, creatures without a tribe show their own
      const a = await ev(() => ({ t: document.querySelector('.designer-preview').textContent, c: document.querySelector('.designer-swatch').style.backgroundColor }));
      await setRange(slider(designer, 'Speed'), 0.95);
      await setRange(slider(designer, 'Color marker'), 0.33);
      const b = await ev(() => ({ t: document.querySelector('.designer-preview').textContent, c: document.querySelector('.designer-swatch').style.backgroundColor, keys: [...document.querySelectorAll('.designer-preview .pv-k')].map((k) => k.textContent) }));
      assert(a.t !== b.t && b.keys.join(',') === 'Speed,Eyesight,Health,Lifespan' && /Lifespan\d+(\.\d)? days$/.test(b.t), `preview "${a.t}" then "${b.t}"`);
      assert(a.c !== b.c && b.c.startsWith('rgb'), `swatch ${a.c} then ${b.c}`);
    });
    await check('add agents: "No tribe" spawns loners', async () => {
      await openTool();
      await page.locator(`${designer} select`).selectOption('none');
      const r = await spawnAt(grass.x - 30, grass.y - 30);
      assert(r.n > 0 && r.tribeIds.length === 1 && r.tribeIds[0] === -1 && r.newTribes.length === 0, `tribes ${r.tribeIds} new ${JSON.stringify(r.newTribes)}`);
      const nameShown = await page.locator(`${designer} input[type=text]`).isVisible();
      assert(!nameShown, 'tribe name box shown for loners');
    });
    await check('add agents: "Start a new tribe" with a custom name', async () => {
      await openTool();
      await page.locator(`${designer} select`).selectOption('new');
      await page.locator(`${designer} input[type=text]`).fill('Audit Clan');
      const promised = await dot();
      const r = await spawnAt(grass.x + 40, grass.y - 30);
      assert(r.newTribes.length === 1 && r.newTribes[0].name === 'Audit Clan', `new tribes ${JSON.stringify(r.newTribes)}`);
      assert(r.tribeIds.length === 1 && r.tribeIds[0] === r.newTribes[0].id, 'members not in the new tribe');
      const got = await dotOf(r.newTribes[0].id);
      const colors = await ev((id) => new Set(window.app.sim.state.tribes.filter((t) => t.extinctTick === -1 && t.id !== id).map((t) => t.hue)).size, r.newTribes[0].id);
      assert(promised ? got === promised : colors >= 12, `the dot showed ${promised || 'nothing'}, the new tribe is ${got}, with ${colors} colors in use before it`);
      await page.locator(`${designer} input[type=text]`).fill('');
    });
    await check('add agents: "Join <tribe>" reinforces a living tribe', async () => {
      await ev(() => window.app.designer.refreshTribes());
      const o = page.locator(`${designer} select option`).nth(3);
      const val = await o.getAttribute('value');
      const label = await o.textContent();
      assert(val && /^\d+$/.test(val) && /^Join .+ \(\d+\)$/.test(label), `no tribe option (${val}, "${label}")`);
      await openTool();
      await page.locator(`${designer} select`).selectOption(val);
      const r = await spawnAt(grass.x - 40, grass.y + 30);
      assert(r.n > 0 && r.tribeIds.length === 1 && r.tribeIds[0] === Number(val) && r.newTribes.length === 0, `tribes ${r.tribeIds} (want ${val})`);
      await openTool();
      await page.locator(`${designer} select`).selectOption('new');
      return label;
    });
    await check('add agents: refused on deep water with a notice, nothing spawned', async () => {
      const deep = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.DeepWater, 2));
      assert(deep, 'no deep water');
      const n0 = await ev(() => window.app.sim.state.nextAgentId);
      await clickWorld(deep.x, deep.y, { zoom: 2 });
      await frames(3);
      assert((await ev(() => window.app.sim.state.nextAgentId)) === n0, 'agents were spawned in deep water');
      const t = await page.locator('.toasts .toast-bad').textContent();
      assert(/deep water or walls/.test(t), `notice "${t}"`);
      return t;
    });
    await check('add agents: refused at the population cap with a notice', async () => {
      const cap0 = await ev(() => window.app.sim.config.maxAgents);
      await ev(() => window.app.enqueue({ kind: 'setConfig', patch: { maxAgents: 50 } }));
      await frames(3);
      const n0 = await ev(() => window.app.sim.state.nextAgentId);
      await clickWorld(grass.x, grass.y, { zoom: 2 });
      await frames(3);
      const st = await ev(() => ({ next: window.app.sim.state.nextAgentId, t: document.querySelector('.toasts .toast')?.textContent ?? '' }));
      await ev((c) => window.app.enqueue({ kind: 'setConfig', patch: { maxAgents: c } }), cap0);
      await frames(3);
      assert(st.next === n0 && /population limit of 50 is reached/.test(st.t), JSON.stringify(st));
      return st.t;
    });

    // ---------------- remove
    await check('remove agents: a click removes the agents inside the brush', async () => {
      await page.keyboard.press('3');
      await setRange(slider('.tool-panel', 'Brush size'), 40);
      const t = await ev(() => {
        const s = window.app.sim.state;
        let best = null;
        let bn = -1;
        for (const a of s.agents) {
          const n = window.__ui.agentsIn(a.x, a.y, 40).length;
          if (n > bn) {
            bn = n;
            best = a;
          }
        }
        return { x: best.x, y: best.y, n: bn, next: s.nextAgentId, t: window.app.sim.tick, pop: s.agents.length };
      });
      const inside = await ev((t) => window.__ui.agentsIn(t.x, t.y, 38).map((a) => a.id), t);
      await clickWorld(t.x, t.y, { zoom: 2 });
      await waitTick(t.t + 1);
      const r = await ev(
        (q) => ({ left: q.inside.filter((id) => window.app.sim.getAgent(id)).length, pre: window.app.sim.state.agents.filter((a) => a.id < q.next).length }),
        { inside, next: t.next },
      );
      assert(r.left === 0, `${r.left} of ${inside.length} agents inside the brush survived`);
      assert(r.pre <= t.pop - t.n && r.pre >= t.pop - t.n - 10, `pre-existing agents ${t.pop} to ${r.pre} (expected minus ${t.n})`);
      return `removed ${t.n} agents`;
    });
    await check('remove agents: a drag sweeps a path', async () => {
      const g = await ev(() => {
        const s = window.app.sim.state;
        const a = s.agents[Math.floor(s.agents.length / 2)];
        return { x: a.x, y: a.y, t: window.app.sim.tick, log: s.interventionLog.length };
      });
      await ev(({ x, y }) => window.__ui.centre(x, y, 2), g);
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), g);
      await page.mouse.move(p.x - 100, p.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(p.x - 100 + i * 25, p.y);
        await sleep(50);
      }
      await page.mouse.up();
      await frames(4);
      const n = await ev((g) => window.app.sim.state.interventionLog.slice(g.log).filter((r) => r.intervention.kind === 'remove').length, g);
      assert(n >= 3, `only ${n} remove stamps along a 200 px drag`);
      return `${n} stamps`;
    });

    // ---------------- food and fertility
    await check('remove food: the brush strips the food', async () => {
      await page.keyboard.press('5');
      await setRange(slider('.tool-panel', 'Brush size'), 40);
      const g = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 5, window.app.sim.worldW * 0.3, window.app.sim.worldH * 0.3));
      const before = await ev((g) => ({ f: window.__ui.sumIn('food', g.x, g.y, 40), t: window.app.sim.tick }), g);
      await clickWorld(g.x, g.y);
      await waitTick(before.t + 1);
      const after = await ev((g) => window.__ui.sumIn('food', g.x, g.y, 40), g);
      assert(before.f > 10 && after < before.f * 0.05, `food ${before.f.toFixed(1)} to ${after.toFixed(1)}`);
      return `${before.f.toFixed(0)} to ${after.toFixed(1)}`;
    });
    await check('add food: the brush adds the food per tile', async () => {
      await page.keyboard.press('4');
      await setRange(slider('.tool-panel', 'Brush size'), 40);
      await setRange(slider('.tool-panel', 'Food per tile'), 5);
      const g = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 5, window.app.sim.worldW * 0.3, window.app.sim.worldH * 0.3));
      const before = await ev((g) => ({ f: window.__ui.sumIn('food', g.x, g.y, 40), n: window.__ui.tilesIn(g.x, g.y, 40).length, t: window.app.sim.tick }), g);
      await clickWorld(g.x, g.y);
      await waitTick(before.t + 1);
      const after = await ev((g) => window.__ui.sumIn('food', g.x, g.y, 40), g);
      const added = after - before.f;
      assert(added > before.n * 5 * 0.8, `added ${added.toFixed(1)} over ${before.n} tiles (want about ${before.n * 5})`);
      const amt = await ev(() => window.app.sim.state.interventionLog.at(-1).intervention.amount);
      assert(amt === 5, `intervention amount ${amt}`);
      const said = await page.locator('.toasts .toast-msg').textContent();
      assert(/^(You brought food to .+\. .+ (starving|hungry)\.|Added food to \d+ tiles?\. Nobody is close to it yet\.)$/.test(said), `notice "${said}"`);
      return `+${added.toFixed(0)} food on ${before.n} tiles. ${said}`;
    });
    await check('fertilize: the brush adds the fertility shown on the slider', async () => {
      await page.keyboard.press('6');
      await setRange(slider('.tool-panel', 'Fertility added'), 0.2);
      const shown = await sliderVal('.tool-panel', 'Fertility added').textContent();
      const g = await ev(() => {
        const w = window.app.sim.state.world;
        for (let i = 0; i < w.fertility.length; i++) if (w.terrain[i] === 3 && w.fertility[i] < 0.7) return window.__ui.tileCentre(i);
        return window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 3);
      });
      const before = await ev((g) => ({ f: window.app.sim.state.world.fertility[window.app.sim.tileIndex(g.x, g.y)], t: window.app.sim.tick }), g);
      await clickWorld(g.x, g.y);
      await waitTick(before.t + 1);
      const after = await ev((g) => window.app.sim.state.world.fertility[window.app.sim.tileIndex(g.x, g.y)], g);
      assert(shown === '20%', `slider shows "${shown}"`);
      assert(after > before.f + 0.15, `fertility ${before.f.toFixed(2)} to ${after.toFixed(2)}`);
      return `${before.f.toFixed(2)} to ${after.toFixed(2)} (${shown})`;
    });
    await check('air-brush tools keep stamping while held still', async () => {
      const g = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 3, window.app.sim.worldW * 0.7, window.app.sim.worldH * 0.6));
      await ev(({ x, y }) => window.__ui.centre(x, y, 2), g);
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), g);
      const log0 = await ev(() => window.app.sim.state.interventionLog.length);
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      await sleep(1000);
      await page.mouse.up();
      await frames(3);
      const n = await ev((l) => window.app.sim.state.interventionLog.slice(l).filter((r) => r.intervention.kind === 'fertilize').length, log0);
      assert(n >= 3, `${n} stamps in a 1 s hold`);
      return `${n} stamps in 1 s`;
    });

    // ---------------- terrain
    const TERRAINS = ['Grassland', 'Forest', 'Sand', 'Desert', 'Mountain', 'Shallows', 'Deep water', 'Wall'];
    const TCODE = { Grassland: 3, Forest: 4, Sand: 2, Desert: 5, Mountain: 6, Shallows: 1, 'Deep water': 0, Wall: 7 };
    await page.keyboard.press('7');
    for (const tname of TERRAINS) {
      await check(`paint terrain: ${tname}`, async () => {
        await openTool();
        await chip('.tool-panel .rows.two', tname).click();
        assert((await ev(() => window.app.settings.terrain)) === TCODE[tname], 'settings.terrain not updated');
        const note = await page.locator('.tool-panel .tp-note').first().textContent();
        assert(note.startsWith(`${tname}:`), `the note does not describe ${tname}: "${note}"`);
        await setRange(slider('.tool-panel', 'Brush size'), 24);
        const target = await ev((code) => {
          const s = window.app.sim.state;
          const a = s.agents.find((ag) => ag.alive && window.app.sim.terrainAt(ag.x, ag.y) !== code && window.__ui.agentsIn(ag.x, ag.y, 24).length >= 2);
          return a ? { x: a.x, y: a.y } : window.__ui.findTerrain(3, 3);
        }, TCODE[tname]);
        const t0 = await tick();
        await clickWorld(target.x, target.y);
        await waitTick(t0 + 1);
        const r = await ev(({ x, y }) => {
          const sim = window.app.sim;
          const bad = sim.state.agents.filter((a) => a.alive && !sim.passableAt(a.x, a.y)).length;
          const camps = sim.state.tribes.filter((t) => t.extinctTick === -1 && !sim.passableAt(t.homeX, t.homeY)).length;
          return { t: sim.terrainAt(x, y), tiles: window.__ui.tilesIn(x, y, 24).filter((i) => sim.state.world.terrain[i] === window.app.settings.terrain).length, bad, camps };
        }, target);
        assert(r.t === TCODE[tname], `tile is ${r.t}, wanted ${TCODE[tname]}`);
        assert(r.bad === 0, `${r.bad} agents left on impassable tiles`);
        assert(r.camps === 0, `${r.camps} camps left on impassable tiles`);
        return `${r.tiles} tiles`;
      });
    }
    await check('paint terrain: dragging a wall leaves a continuous line', async () => {
      await openTool();
      await chip('.tool-panel .rows.two', 'Wall').click();
      await setRange(slider('.tool-panel', 'Brush size'), 10);
      const g = await ev(() => window.__ui.findTerrain(3, 6, window.app.sim.worldW * 0.5, window.app.sim.worldH * 0.5));
      await ev(({ x, y }) => window.__ui.centre(x, y, 2), g);
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), g);
      await page.mouse.move(p.x - 60, p.y);
      await page.mouse.down();
      await page.mouse.move(p.x + 60, p.y, { steps: 3 }); // fast stroke: the painter must interpolate
      await sleep(60);
      await page.mouse.move(p.x + 61, p.y);
      await page.mouse.up();
      await frames(4);
      const holes = await ev(({ x, y }) => {
        const sim = window.app.sim;
        let holes = 0;
        for (let dx = -25; dx <= 25; dx += 2) if (sim.terrainAt(x + dx, y) !== 7) holes++;
        return holes;
      }, g);
      assert(holes === 0, `${holes} gaps along a 50-unit wall stroke`);
    });

    // ---------------- disasters
    await page.keyboard.press('8');
    await openTool();
    await chip('.tool-panel .rows.two', 'Drought').click(); // it starts with the meteor, which has a size of its own
    await setRange(slider('.tool-panel', 'Brush size'), 60);
    const KINDS = [
      ['Drought', 'drought'],
      ['Blight', 'blight'],
      ['Abundance', 'bloom'],
      ['Plague', 'plague'],
      ['Meteor', 'meteor'],
      ['Cold snap', 'coldsnap'],
    ];
    for (const [label, kind] of KINDS) {
      await check(`disaster tool: ${label}`, async () => {
        await page.keyboard.press('8'); // a few seconds after a strike the tool goes back to Inspect
        await openTool();
        await chip('.tool-panel .rows.two', label).click();
        assert((await ev(() => window.app.settings.disaster)) === kind, 'settings.disaster not updated');
        const note = await page.locator('.tool-panel .tp-note').first().textContent();
        assert(note.startsWith(`${label}:`), `note "${note}"`);
        const g = await ev(() => window.__ui.findTerrain(3, 3, window.app.sim.worldW * 0.6, window.app.sim.worldH * 0.4));
        const before = await ev(() => ({ t: window.app.sim.tick, next: window.app.sim.state.nextDisasterId }));
        await clickWorld(g.x, g.y);
        await waitTick(before.t + 1);
        const d = await ev((b) => window.app.sim.state.disasters.filter((d) => d.id >= b.next), before);
        assert(d.length === 1 && d[0].kind === kind, `new disasters: ${JSON.stringify(d.map((x) => x.kind))}`);
        approx(d[0].x, g.x, 1, 'disaster x');
        if (kind !== 'meteor') approx(d[0].radius, 60, 0.01, 'radius');
        return `r=${d[0].radius}, I=${d[0].intensity}, ${d[0].duration} ticks`;
      });
    }
    await check('disaster tool: intensity and duration sliders', async () => {
      await page.keyboard.press('8');
      await openTool();
      await chip('.tool-panel .rows.two', 'Drought').click();
      await setRange(slider('.tool-panel', 'Intensity'), 0.4);
      await setRange(slider('.tool-panel', 'Duration'), 1.5);
      const shown = [await sliderVal('.tool-panel', 'Intensity').textContent(), await sliderVal('.tool-panel', 'Duration').textContent()];
      const g = await ev(() => window.__ui.findTerrain(3, 3, window.app.sim.worldW * 0.4, window.app.sim.worldH * 0.6));
      const before = await ev(() => ({ t: window.app.sim.tick, next: window.app.sim.state.nextDisasterId, dl: window.app.sim.config.dayLength }));
      await clickWorld(g.x, g.y);
      await waitTick(before.t + 1);
      const d = await ev((b) => window.app.sim.state.disasters.find((d) => d.id >= b.next), before);
      approx(d.intensity, 0.4, 1e-9, 'intensity');
      approx(d.duration, 1.5 * before.dl, 0, 'duration (ticks)');
      assert(shown[0] === '40%' && shown[1] === '1.5 days', `sliders show ${shown.join(', ')}`);
      return shown.join(', ');
    });
    await check('disaster tool: the note says what to expect at the chosen strength', async () => {
      await page.keyboard.press('8');
      await openTool();
      await chip('.tool-panel .rows.two', 'Drought').click();
      const note = () => page.locator('.tool-panel .tp-note').first().textContent();
      await setRange(slider('.tool-panel', 'Intensity'), 0.3);
      const mild = await note();
      await setRange(slider('.tool-panel', 'Intensity'), 0.7);
      const usual = await note();
      assert(/grow 25% slower\. That is mild/.test(mild), `at 30%: "${mild}"`);
      assert(/grow 90% slower and 85% of them wither each day/.test(usual), `at 70%: "${usual}"`);
      const whole = await ev(() => [...document.querySelectorAll('.tool-panel .tp-whole .tp-note')].filter((n) => window.__ui.visible(n)).map((n) => n.textContent).join(''));
      assert(/^Milder than in a circle/.test(whole), `whole map: "${whole}"`);
      return usual;
    });
    await check('every tool keeps a size of its own', async () => {
      await page.keyboard.press('8');
      await openTool();
      await setRange(slider('.tool-panel', 'Brush size'), 200);
      const size = () => ev(() => ({ r: window.app.settings.radius, text: [...document.querySelectorAll('.tool-panel .tp-size .ctl-val')].map((v) => v.textContent).join('') }));
      await page.keyboard.press('3');
      const eraser = await size();
      await page.keyboard.press('8');
      const drought = await size();
      await chip('.tool-panel .rows.two', 'Meteor').click();
      const meteor = await size();
      await chip('.tool-panel .rows.two', 'Drought').click();
      await setRange(slider('.tool-panel', 'Brush size'), 60);
      assert(eraser.r <= 60, `Remove creatures took over the size of the disaster: ${JSON.stringify(eraser)}`);
      assert(drought.r === 200 && drought.text === '50 tiles wide', `back at the disaster: ${JSON.stringify(drought)}`);
      assert(meteor.r <= 120 && meteor.text === `${Math.round(meteor.r / 4)} tiles wide`, `meteor: ${JSON.stringify(meteor)}`);
      return `eraser ${eraser.text}, drought ${drought.text}, meteor ${meteor.text}`;
    });
    await check('disaster tool: a meteor has its own largest size and hides Duration and the whole-map button', async () => {
      await page.keyboard.press('8');
      await openTool();
      await chip('.tool-panel .rows.two', 'Meteor').click();
      await setRange(slider('.tool-panel', 'Brush size'), 250);
      const st0 = await ev(() => ({
        dur: window.__ui.sliderLabels('.tool-panel').includes('Duration'),
        whole: [...document.querySelectorAll('.tool-panel .tp-whole .btn')].some((b) => window.__ui.visible(b)),
        note: [...document.querySelectorAll('.tool-panel .tp-whole .tp-note')].filter((n) => window.__ui.visible(n)).map((n) => n.textContent).join(''),
        size: [...document.querySelectorAll('.tool-panel .tp-size .ctl-val')].map((v) => v.textContent).join(''),
      }));
      const g = await ev(() => window.__ui.findTerrain(3, 3, window.app.sim.worldW * 0.5, window.app.sim.worldH * 0.5));
      await ev(({ x, y }) => window.__ui.centre(x, y, 1), g);
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), g);
      await page.mouse.move(p.x, p.y);
      await frames(3);
      const preview = await ev(() => window.app.view.brush?.radius);
      const t0 = await tick();
      await page.mouse.click(p.x, p.y);
      await waitTick(t0 + 1);
      const iv = await ev(() => window.app.sim.state.interventionLog.at(-1).intervention);
      await page.keyboard.press('8');
      await openTool();
      await chip('.tool-panel .rows.two', 'Drought').click();
      await frames(2);
      // the options first: they fold as soon as the mouse is on the map
      const after = await ev(() => ({ dur: window.__ui.sliderLabels('.tool-panel').includes('Duration'), whole: [...document.querySelectorAll('.tool-panel .tp-whole .btn')].some((b) => window.__ui.visible(b)) }));
      await page.mouse.move(p.x, p.y);
      await frames(3);
      after.preview = await ev(() => window.app.view.brush?.radius);
      assert(iv.kind === 'disaster' && iv.disaster === 'meteor', JSON.stringify(iv));
      assert(preview === iv.radius, `brush preview radius ${preview} but the meteor hits radius ${iv.radius}`);
      assert(st0.size === `${Math.max(1, Math.round((2 * iv.radius) / 8))} tiles wide` && iv.radius === 120, `brush size shows "${st0.size}" for an impact radius of ${iv.radius}`);
      assert(!st0.dur && !st0.whole && st0.note === 'A meteor always strikes one spot.', `meteor options ${JSON.stringify(st0)}`);
      assert(after.preview === 60 && after.dur && after.whole, `after switching to Drought: ${JSON.stringify(after)}`);
      return `preview ${preview} = impact ${iv.radius}`;
    });
    await check('disaster tool: quick clicks all strike; a few seconds later a click on a creature only shows it', async () => {
      const strikes = () => ev(() => window.app.sim.state.interventionLog.filter((q) => q.intervention.kind === 'disaster').length);
      await page.keyboard.press('8');
      const how = await page.locator('.tool-panel .tp-how').textContent();
      const g = await ev(() => window.__ui.findTerrain(3, 3, window.app.sim.worldW * 0.5, window.app.sim.worldH * 0.5));
      await ev(({ x, y }) => window.__ui.centre(x, y, 1), g);
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), g);
      const n0 = await strikes();
      for (let i = 0; i < 5; i++) await page.mouse.click(p.x + i * 14, p.y);
      const n5 = await strikes();
      assert(n5 === n0 + 5, `${n5 - n0} strikes from 5 quick clicks`);
      await waitFor(() => window.app.tool.id === 'inspect', null, 9000);
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(9);
        return ag && { id: ag.id, x: ag.x, y: ag.y };
      });
      assert(a, 'no target');
      await clickWorld(a.x, a.y, { zoom: 3 });
      const sel = await ev(() => window.app.view.selectedId);
      assert(sel === a.id && (await strikes()) === n5, `selected ${sel} instead of ${a.id}, ${(await strikes()) - n5} more strikes`);
      assert(how.includes('goes back to Inspect'), `the tool says "${how}"`);
    });

    // ---------------- bless or smite
    await check('bless: a click fully heals and feeds the agent', async () => {
      await page.keyboard.press('9');
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(9, undefined, undefined, (x) => x.food < x.traits.maxFood * 0.9) || window.__ui.isolatedAgent(9);
        return ag && { id: ag.id, x: ag.x, y: ag.y, food: ag.food, max: ag.traits.maxFood, t: window.app.sim.tick };
      });
      assert(a, 'no target');
      await clickWorld(a.x, a.y, { zoom: 3 });
      await waitTick(a.t + 1);
      const r = await ev((id) => {
        const x = window.app.sim.getAgent(id);
        return x && { food: x.food, max: x.traits.maxFood, hp: x.health, maxHp: x.traits.maxHealth };
      }, a.id);
      assert(r, 'agent died');
      assert(r.food >= r.max * 0.97 && r.hp >= r.maxHp * 0.97, `food ${r.food.toFixed(1)}/${r.max.toFixed(1)}, hp ${r.hp.toFixed(1)}/${r.maxHp.toFixed(1)}`);
      return `food ${a.food.toFixed(0)} to ${r.food.toFixed(0)} of ${r.max.toFixed(0)}`;
    });
    await check('smite: Shift-click kills the agent', async () => {
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(9);
        return ag && { id: ag.id, x: ag.x, y: ag.y, t: window.app.sim.tick };
      });
      await clickWorld(a.x, a.y, { zoom: 3, shift: true });
      await waitTick(a.t + 1);
      const r = await ev((id) => ({ alive: !!window.app.sim.getAgent(id), cause: window.app.sim.lineageById.get(id)?.deathCause }), a.id);
      assert(!r.alive && r.cause === 'smitten', JSON.stringify(r));
    });
    await check('bless: a click on empty ground only shows a hint', async () => {
      const g = await ev(() => window.__ui.findTerrain(3, 2, undefined, undefined, 30));
      const l0 = await ev(() => window.app.sim.state.interventionLog.length);
      await clickWorld(g.x, g.y, { zoom: 3 });
      await frames(3);
      assert((await ev(() => window.app.sim.state.interventionLog.length)) === l0, 'an intervention was recorded');
      const t = await page.locator('.toasts .toast').textContent();
      assert(/Click a creature to feed and heal it/.test(t), `hint "${t}"`);
    });

    // ---------------- brush size controls
    await check('brush size slider sets the intervention radius', async () => {
      await page.keyboard.press('5');
      await openTool();
      const s = slider('.tool-panel', 'Brush size');
      await s.scrollIntoViewIfNeeded();
      const box = await s.boundingBox();
      await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
      const r1 = await ev(() => window.app.settings.radius);
      assert(r1 > 200 && r1 < 260, `radius after clicking 75% along the track: ${r1}`);
      await setRange(s, 33);
      const g = await ev(() => window.__ui.findTerrain(3, 3));
      const t0 = await tick();
      await clickWorld(g.x, g.y);
      await waitTick(t0 + 1);
      const iv = await ev(() => window.app.sim.state.interventionLog.at(-1).intervention);
      assert(iv.kind === 'removeFood' && iv.radius === 33, JSON.stringify(iv));
      const shown = await sliderVal('.tool-panel', 'Brush size').textContent();
      assert(shown === '8 tiles wide', `brush size shows "${shown}"`);
    });
    await check('[ and ] keys resize the brush', async () => {
      await page.locator('canvas.world').focus();
      const r0 = await ev(() => window.app.settings.radius);
      await page.keyboard.press(']');
      const r1 = await ev(() => window.app.settings.radius);
      await page.keyboard.press('[');
      await page.keyboard.press('[');
      const r2 = await ev(() => window.app.settings.radius);
      assert(r1 > r0 && r2 < r1, `${r0} to ${r1} to ${r2}`);
      await sleep(100);
      assert(Math.abs(Number(await slider('.tool-panel', 'Brush size').inputValue()) - r2) < 1, 'the slider does not follow the keys');
    });
    await check('Alt and the wheel resize the brush', async () => {
      const c = await ev(() => window.__ui.canvasRect());
      await page.mouse.move(c.x + c.w / 2, c.y + c.h / 2);
      const r0 = await ev(() => ({ r: window.app.settings.radius, z: window.app.camera.targetZoom }));
      await page.keyboard.down('Alt');
      await page.mouse.wheel(0, -200);
      await page.keyboard.up('Alt');
      await frames(2);
      const r1 = await ev(() => ({ r: window.app.settings.radius, z: window.app.camera.targetZoom }));
      assert(r1.r > r0.r && r1.z === r0.z, `${JSON.stringify(r0)} to ${JSON.stringify(r1)}`);
    });
    await check('an edit while paused shows at once, on the ground, the minimap and the Food layer', async () => {
      const was = await ev(() => {
        const app = window.app;
        const was = { paused: !app.running, overlay: app.view.overlay };
        app.setPaused(true);
        app.setOverlay('none');
        app.settings.radius = 40;
        return was;
      });
      const g = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 5, undefined, undefined, 50));
      assert(g, 'no empty grass');
      const t0 = await tick();
      const look = () =>
        ev(({ x, y }) => {
          const app = window.app;
          const mean = (c, cx, cy, r) => {
            const d = c.getContext('2d').getImageData(Math.round(cx - r), Math.round(cy - r), 2 * r, 2 * r).data;
            const m = [0, 0, 0];
            for (let i = 0; i < d.length; i++) if (i % 4 < 3) m[i % 4] += (d[i] * 4) / d.length;
            return m;
          };
          const at = app.camera.worldToScreen(x, y);
          const k = app.renderer.dpr;
          const mm = app.renderer.minimap;
          return { map: mean(app.renderer.canvas, at.x * k, at.y * k, 6), mini: mean(mm.c, (x / app.sim.worldW) * mm.pw, (y / app.sim.worldH) * mm.ph, 1) };
        }, g);
      const far = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
      /** Use tool `key` on the spot, then wait (at most 3 s) until the map there looks different. */
      const edit = async (key, from) => {
        await page.keyboard.press(key);
        await clickWorld(g.x, g.y, { zoom: 2 });
        await page.mouse.move(700, 20); // the brush circle is not what is measured
        let now = await look();
        for (let i = 0; i < 30 && (far(now.map, from.map) < 15 || (from.mini && far(now.mini, from.mini) < 6)); i++) {
          await sleep(100);
          now = await look();
        }
        return now;
      };
      await ev(({ x, y }) => window.__ui.centre(x, y, 2), g);
      await page.mouse.move(700, 20);
      await sleep(300);
      const grass = await look();
      const bare = await edit('5', grass);
      await ev(() => window.app.setOverlay('food'));
      await sleep(300);
      const layerBare = await look();
      const layerFed = await edit('4', { map: layerBare.map });
      const t1 = await tick();
      await ev((was) => {
        const app = window.app;
        app.setOverlay(was.overlay);
        app.setTool('inspect');
        app.setPaused(was.paused);
      }, was);
      const d = { ground: far(grass.map, bare.map), minimap: far(grass.mini, bare.mini), layer: far(layerBare.map, layerFed.map) };
      assert(t1 === t0, `the clock moved from ${t0} to ${t1}`);
      assert(d.ground >= 15 && d.minimap >= 6 && d.layer >= 15, `color change after the edit: ${JSON.stringify(d)}`);
      return Object.entries(d)
        .map(([k, v]) => `${k} ${v.toFixed(0)}`)
        .join(', ');
    });
  });

  // =================================================================== disasters on the whole map
  await section('whole map', async () => {
    await fresh('eden', 12345, 60);
    await page.keyboard.press('8');
    await openTool();
    await chip('.tool-panel .rows.two', 'Drought').click(); // a meteor has no duration
    await setRange(slider('.tool-panel', 'Intensity'), 0.55);
    await setRange(slider('.tool-panel', 'Duration'), 1.25);
    for (const [label, kind] of [
      ['Drought', 'drought'],
      ['Plague', 'plague'],
      ['Abundance', 'bloom'],
      ['Cold snap', 'coldsnap'],
      ['Blight', 'blight'],
    ]) {
      await check(`${label} on the whole map`, async () => {
        await page.keyboard.press('8');
        await openTool();
        await chip('.tool-panel .rows.two', label).click();
        const b = await ev(() => ({ t: window.app.sim.tick, next: window.app.sim.state.nextDisasterId, dl: window.app.sim.config.dayLength }));
        const btn = page.locator('.tool-panel .tp-whole .btn');
        assert((await btn.textContent()) === `${label} on the whole map`, `button "${await btn.textContent()}"`);
        // the notice stays for three seconds: a busy machine that looks only afterwards comes too late
        const notice = page.locator('.toasts .toast', { hasText: `${label} started` }).textContent({ timeout: 15000 }).catch(() => '');
        await btn.click();
        await waitTick(b.t + 1);
        const d = await ev((b) => window.app.sim.state.disasters.filter((d) => d.id >= b.next), b);
        assert(d.length === 1 && d[0].kind === kind && d[0].radius === 0, JSON.stringify(d));
        approx(d[0].intensity, 0.55, 1e-9, 'intensity');
        approx(d[0].duration, Math.round(1.25 * b.dl), 0, 'duration');
        const t = await notice;
        assert(t.startsWith(`${label} started on the whole map for 1.25 days.`), `confirmation "${t}"`);
        return `${kind} r=0 I=${d[0].intensity} ${d[0].duration} ticks`;
      });
    }
    await page.keyboard.press('Escape');
  });

  // =================================================================== layers menu
  await section('layers', async () => {
    // Frames are compared after rendering twice at the same fixed animation time, so only the
    // control under test can change pixels (paused sim, no hover, no brush). The minimap caches a
    // thumbnail on its own frame counter, so it is left out of these comparisons except its own.
    const renderSnap = (keepMinimap = false) =>
      ev((keep) => {
        const a = window.app;
        a.view.hoverId = -1;
        a.renderer.render(a.sim, keep ? a.view : { ...a.view, showMinimap: false }, 987654);
        const c = a.renderer.canvas;
        window.__snap = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        return true;
      }, keepMinimap);
    const renderDiff = (keepMinimap = false) =>
      ev((keep) => {
        const a = window.app;
        a.view.hoverId = -1;
        a.renderer.render(a.sim, keep ? a.view : { ...a.view, showMinimap: false }, 987654);
        const c = a.renderer.canvas;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const p = window.__snap;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - p[i]) + Math.abs(d[i + 1] - p[i + 1]) + Math.abs(d[i + 2] - p[i + 2]) > 24) n++;
        return n;
      }, keepMinimap);
    await fresh('eden', 12345, 620); // the second morning: at dusk everybody goes to bed and leaves no trail
    await page.mouse.move(700, 20); // park the pointer on the top bar: no hover, no brush
    // a selected agent with visible relationships that walks for a while, so it leaves a trail
    let selA = -1;
    for (let attempt = 0; attempt < 4; attempt++) {
      selA = await ev((attempt) => {
        const sim = window.app.sim;
        const moving = new Set(['forage', 'wander', 'explore', 'gohome', 'flee', 'socialize', 'mate']);
        const rel = (a) => a.relationships.filter((r) => sim.getAgent(r.id) && (r.kin > 0 || Math.abs(r.affinity) >= 0.12)).length >= 2;
        const pool = sim.state.agents.filter((a) => rel(a) && moving.has(a.action) && a.energy > 0.4);
        const a = pool[attempt % Math.max(1, pool.length)] || sim.state.agents.find(rel) || sim.state.agents[0];
        window.app.select(a.id);
        return a.id;
      }, attempt);
      await ev(() => {
        window.app.setSpeed(4);
        window.app.setPaused(false);
      });
      // a walk of up to 240 ticks: counted in ticks, because on a busy machine the same walk takes longer
      let extent = 0;
      const from = await ev(() => window.app.sim.tick);
      for (let i = 0; i < 120 && extent < 32 && (await ev(() => window.app.sim.tick)) < from + 240; i++) {
        await sleep(250);
        extent = await ev(() => {
          const r = window.app.renderer;
          let x0 = Infinity,
            y0 = Infinity,
            x1 = -Infinity,
            y1 = -Infinity;
          for (let i = 0; i < r.trailLen; i++) {
            const k = ((r.trailHead - 1 - i + r.trail.length / 2) % (r.trail.length / 2)) * 2;
            x0 = Math.min(x0, r.trail[k]);
            x1 = Math.max(x1, r.trail[k]);
            y0 = Math.min(y0, r.trail[k + 1]);
            y1 = Math.max(y1, r.trail[k + 1]);
          }
          return r.trailLen > 1 ? Math.hypot(x1 - x0, y1 - y0) : 0;
        });
      }
      await ev(() => {
        window.app.setPaused(true);
        window.app.setSpeed(2);
      });
      if (extent >= 32) break;
    }
    // so the disease and climate layers have content
    await ev(() => {
      const s = window.app.sim;
      window.app.enqueue({ kind: 'disaster', disaster: 'plague', x: s.worldW / 2, y: s.worldH / 2, radius: 0, intensity: 1, duration: 900 });
      window.app.enqueue({ kind: 'disaster', disaster: 'drought', x: s.worldW / 2, y: s.worldH / 2, radius: 0, intensity: 0.6, duration: 900 });
    });
    await frames(4);
    await ev(() => window.app.toaster.clear());
    await check('the Layers button opens the menu; a click elsewhere and Esc close it', async () => {
      await page.locator('.layers-btn').click();
      const a = await ev(() => ({ shown: window.__ui.visible(document.querySelector('.layers-menu')), exp: document.querySelector('.layers-btn').getAttribute('aria-expanded'), titles: [...document.querySelectorAll('.layers-menu .menu-title')].map((t) => t.childNodes[0].textContent) }));
      await page.locator('.clock').click();
      const b = await page.locator('.layers-menu').isVisible();
      await page.locator('.layers-btn').click();
      await page.keyboard.press('Escape');
      const c = await page.locator('.layers-menu').isVisible();
      assert(a.shown && a.exp === 'true' && !b && !c, JSON.stringify({ a, b, c }));
      assert(a.titles.join(',') === 'Data on the map,Show', `sections ${a.titles}`);
    });
    await check('fixed-time re-render is pixel-identical (method check)', async () => {
      await ev(() => window.app.fitWorld());
      await renderSnap();
      const n = await renderDiff();
      assert(n === 0, `${n} pixels differ between identical renders`);
    });
    const OVERLAYS = ['None', 'Food', 'Fertility', 'Density', 'Territory', 'Disease', 'Climate', 'Color by gene'];
    const OVAL = { None: 'none', Food: 'food', Fertility: 'fertility', Density: 'density', Territory: 'territory', Disease: 'disease', Climate: 'climate', 'Color by gene': 'gene' };
    await openLayers();
    await chip('.layers-menu .rows.radio', 'None').click();
    await renderSnap();
    for (const name of OVERLAYS) {
      await check(`data layer ${name}, with its legend shown automatically`, async () => {
        await openLayers();
        await chip('.layers-menu .rows.radio', name).click();
        const st = await ev(() => ({ ov: window.app.view.overlay, stored: localStorage.getItem('al:overlay'), on: document.querySelector('.layers-menu .rows.radio .chip.on')?.textContent, n: document.querySelectorAll('.layers-menu .rows.radio .chip.on').length }));
        assert(st.ov === OVAL[name] && st.stored === OVAL[name] && st.on === name && st.n === 1, JSON.stringify(st));
        const n = await renderDiff();
        const lg = await ev(() => ({ ...window.app.renderer.legendRect }));
        if (name === 'None') {
          assert(n === 0 && !lg.visible, `${n} pixels changed, legend ${lg.visible}`);
          return;
        }
        const total = await ev(() => window.app.renderer.canvas.width * window.app.renderer.canvas.height);
        assert(n > total * 0.02, `the ${name} layer changed only ${n} pixels`);
        assert(lg.visible && lg.w > 100 && lg.h > 30, `legend ${JSON.stringify(lg)}`);
        return `${((n / total) * 100).toFixed(1)}% of pixels changed, legend ${lg.w}x${lg.h}`;
      });
    }
    await check('Color by gene, Color marker: two of one tribe show the colors they were born with, with a legend', async () => {
      await openLayers();
      await chip('.layers-menu .rows.radio', 'Color by gene').click();
      await chip('.layers-gene', 'Color marker').click();
      await closeLayers();
      /** The body colors of two members of one tribe who stand apart from the others, born red and blue. */
      const pair = () =>
        ev(async () => {
          const app = window.app;
          const cv = app.renderer.canvas;
          const k = cv.width / cv.clientWidth;
          const all = app.sim.state.agents.filter((g) => g.alive);
          // (healthy ones: the sick wear a cross over their middle)
          const apart = all.filter((g) => g.tribeId >= 0 && !(g.infection > 0) && !all.some((o) => o !== g && Math.hypot(o.x - g.x, o.y - g.y) < 8));
          const a = apart.find((g) => apart.some((o) => o !== g && o.tribeId === g.tribeId));
          const b = apart.find((g) => g !== a && g.tribeId === a.tribeId);
          const at = app.renderer.motion; // where they are drawn, which is on the way from their last place
          const born = [a.traits.hue, b.traits.hue];
          [a.traits.hue, b.traits.hue] = [15, 215];
          const out = [];
          for (const c of [a, b]) {
            window.__ui.centre(at.x(c), at.y(c), 8);
            await window.__ui.frames(3);
            const p = window.__ui.screenOf(at.x(c), at.y(c));
            const box = cv.getBoundingClientRect();
            const d = cv.getContext('2d').getImageData(Math.round((p.x - box.left) * k) - 7, Math.round((p.y - box.top) * k) - 7, 15, 15).data;
            // the color most of its middle has: eyes and what it is doing are drawn over the body
            const n = new Map();
            for (let i = 0; i < d.length; i += 4) n.set(d.slice(i, i + 3).join(), (n.get(d.slice(i, i + 3).join()) ?? 0) + 1);
            out.push([...n].sort((x, y) => y[1] - x[1])[0][0].split(',').map(Number));
          }
          [a.traits.hue, b.traits.hue] = born;
          return { out, gene: app.view.geneLayer, stored: localStorage.getItem('al:geneLayer'), legend: { ...app.renderer.legendRect } };
        });
      const on = await pair();
      assert(on.stored === 'hue' && on.legend.visible, JSON.stringify(on));
      const [red, blue] = on.out;
      assert(red[0] > red[2] + 40 && blue[2] > blue[0] + 40, `colors ${red.join()} and ${blue.join()}`);
      await openLayers();
      await chip('.layers-menu .rows.radio', 'None').click();
      const off = await pair();
      assert(off.out[0].join() === off.out[1].join(), `without the layer one tribe has two colors: ${off.out.map((c) => c.join()).join(' and ')}`);
      return `rgb(${red.join()}) and rgb(${blue.join()}), both rgb(${off.out[0].join()}) by tribe`;
    });
    await check('O key cycles the data layers (Shift+O backwards) and the menu follows', async () => {
      await page.keyboard.press('Escape');
      await page.locator('canvas.world').focus();
      const a = await ev(() => window.app.view.overlay);
      await page.keyboard.press('o');
      const b = await ev(() => window.app.view.overlay);
      await page.keyboard.press('Shift+O');
      const c = await ev(() => window.app.view.overlay);
      const on = await page.locator('.layers-menu .rows.radio .chip.on').textContent();
      assert(a !== b && c === a, `${a} then ${b} then ${c}`);
      assert(OVAL[on] === c, `menu shows "${on}", layer ${c}`);
    });
    await openLayers();
    await chip('.layers-menu .rows.radio', 'Food').click();
    const TOGGLES = [
      ['How far it can see', 'showVision'],
      ['Trails and routes', 'showTrails'],
      ['Connections', 'showConnections'],
      ['Tribe camps', 'showCamps'],
      ['Names', 'showLabels'],
      ['Minimap', 'showMinimap'],
    ];
    await check('the Show list has the six map toggles', async () => {
      const labels = await ev(() => [...document.querySelectorAll('.layers-menu label.ctl-toggle .ctl-label')].map((l) => l.textContent));
      assert(labels.sort().join(',') === TOGGLES.map((t) => t[0]).sort().join(','), labels.join(', '));
      return labels.join(', ');
    });
    for (const [label, key] of TOGGLES) {
      await check(`toggle ${label} changes the map`, async () => {
        await ev(
          ({ key, id }) => {
            const sim = window.app.sim;
            const a = sim.getAgent(id);
            if (key === 'showCamps') {
              const t = sim.state.tribes.find((t) => t.extinctTick === -1);
              window.__ui.centre(t.homeX, t.homeY, 2);
            } else if (key === 'showMinimap') window.app.fitWorld();
            else window.__ui.centre(a.x, a.y, key === 'showLabels' || key === 'showConnections' ? 4 : 3);
          },
          { key, id: selA },
        );
        await frames(2);
        await openLayers();
        const ctl = toggleCtl('.layers-menu', label);
        const v0 = await ev((k) => window.app.view[k] !== false, key);
        const keep = key === 'showMinimap';
        await renderSnap(keep);
        await ctl.click();
        const n = await renderDiff(keep);
        const v1 = await ev((k) => window.app.view[k] !== false, key);
        const stored = await ev((k) => JSON.parse(localStorage.getItem('al:view') || '{}')[k], key);
        const extra = await ev((k) => (k === 'showMinimap' ? window.app.renderer.minimapRect.visible : k === 'showConnections' ? window.app.view.showRelations !== false : null), key);
        const box = await ctl.locator('input').isChecked();
        await ctl.click();
        await frames(2);
        const v2 = await ev((k) => window.app.view[k] !== false, key);
        assert(v1 === !v0 && v2 === v0, `${key}: ${v0} then ${v1} then ${v2}`);
        assert(stored === v1 && box === v1, `not remembered or the box disagrees (${stored}, ${box})`);
        if (extra !== null) assert(extra === v1, `${key === 'showMinimap' ? 'minimap visibility' : 'selected agent lines'} ${extra} does not follow ${key}=${v1}`);
        // (a trail is a thin line that may lie under a crowd; nothing else can change, so a few pixels prove it)
        assert(n >= (key === 'showTrails' ? 8 : 40), `turning ${label} ${v1 ? 'on' : 'off'} changed only ${n} pixels`);
        return `${n} pixels`;
      });
    }
    await check('connections: lines between agents with strong ties up close, with a legend', async () => {
      await closeLayers();
      const t = await ev(() => {
        const sim = window.app.sim;
        window.app.select(-1);
        // the densest camp: families and friends close together
        const tr = [...sim.state.tribes].filter((x) => x.extinctTick === -1).sort((a, b) => b.members - a.members)[0];
        window.__ui.centre(tr.homeX, tr.homeY, 4);
        return tr.name;
      });
      await frames(3);
      const on = await ev(() => {
        const a = window.app;
        a.renderer.render(a.sim, a.view, 987654);
        return { lines: a.renderer.stats.connections, legend: a.renderer.connectionsLegendRect.visible, h: a.renderer.connectionsLegendRect.h, z: a.camera.zoom };
      });
      await ev(() => {
        window.app.view.showConnections = false;
        window.app.view.showRelations = false;
      });
      const off = await ev(() => {
        const a = window.app;
        a.renderer.render(a.sim, a.view, 987654);
        return { lines: a.renderer.stats.connections, legend: a.renderer.connectionsLegendRect.visible, h: a.renderer.connectionsLegendRect.h };
      });
      const far = await ev(() => {
        const a = window.app;
        a.view.showConnections = true;
        a.view.showRelations = true;
        a.fitWorld();
        a.renderer.render(a.sim, a.view, 987654);
        return { lines: a.renderer.stats.connections, z: a.camera.zoom };
      });
      assert(on.lines > 0 && on.legend, `at zoom ${on.z}: ${on.lines} lines, legend ${on.legend} (near ${t})`);
      // the same legend also explains territory edges up close, so it may stay, without the connection rows
      assert(off.lines === 0 && (!off.legend || off.h < on.h - 30), `with Connections off: ${off.lines} lines, legend ${off.legend} (${off.h} px tall, ${on.h} px with connections)`);
      assert(far.z >= 2.5 || far.lines === 0, `${far.lines} lines drawn with nobody selected at zoom ${far.z.toFixed(2)}`);
      return `${on.lines} lines at ${t}`;
    });
    await check('tribe names and marker shapes show on the whole map', async () => {
      const r = await ev(() => {
        const a = window.app;
        a.view.showCamps = true;
        a.fitWorld();
        a.renderer.render(a.sim, a.view, 987654);
        const R = a.renderer;
        const living = a.sim.state.tribes.filter((t) => t.extinctTick === -1);
        const named = new Set();
        const seen = new Set();
        for (const s of R.campLabels.spots) (seen.has(s.id) ? named : seen).add(s.id);
        const at = living.map((t) => { const p = R.camera.worldToScreen(t.homeX, t.homeY); return R.tribeAt(p.x, p.y) >= 0; });
        return { z: R.camera.zoom, living: living.length, camps: seen.size, named: named.size, found: at.filter(Boolean).length };
      });
      assert(r.camps === r.living && r.found === r.living, `${r.camps} camps drawn, ${r.found} found under the pointer, of ${r.living} tribes`);
      assert(r.named >= Math.min(r.living, 6), `only ${r.named} of ${r.living} tribes have their name on the map at zoom ${r.z.toFixed(2)}`);
      return `${r.named} of ${r.living} named at zoom ${r.z.toFixed(2)}`;
    });
    await check('the territory legend keeps names and tile counts apart, and each row belongs to its tribe', async () => {
      const rows = await ev(() => {
        const a = window.app;
        const R = a.renderer;
        const before = a.view.overlay;
        a.view.overlay = 'territory';
        const words = window.__ui.written(() => R.render(a.sim, a.view, 987654));
        const out = R.overlays.rows.map((q) => {
          const own = words.filter((w) => !w.top && w.y > q.y0 && w.y < q.y1 && w.x >= q.x0 && w.x < q.x1);
          return { tribe: a.sim.state.tribes.find((t) => t.id === q.id).name, words: own.map((w) => w.s), room: own.length === 2 ? own[1].x - own[0].x - own[0].w : -1, own: R.tribeAt((q.x0 + q.x1) / 2, (q.y0 + q.y1) / 2) === q.id };
        });
        a.view.overlay = before;
        return out;
      });
      assert(rows.length >= 2, `${rows.length} rows`);
      for (const q of rows) {
        assert(q.room >= 4 && (q.words[0] === q.tribe || q.words[0].endsWith('…')), `row of ${q.tribe}: "${q.words.join('" "')}", ${q.room.toFixed(1)} px between them`);
        assert(Number(q.words[1].replaceAll(',', '')).toLocaleString('en-US') === q.words[1], `tiles written "${q.words[1]}"`);
        assert(q.own, `a point on the row of ${q.tribe} is not taken for that tribe`);
      }
      return rows.map((q) => q.words.join(' ')).join(', ');
    });
    await check('on an upright phone the legend of every layer is one line, and it makes way for the side panel and for a tool', async () => {
      const main = page;
      const bad = [];
      for (const [w, hgt] of [[390, 664], [360, 740]]) {
        const { ctx, p } = await openPage(w, hgt, `legend-${w}`, '#run=eden&seed=12345', { isMobile: true, hasTouch: true });
        page = p;
        try {
          await ev(() => window.app.setPaused(true));
          for (const layer of ['food', 'fertility', 'density', 'territory', 'disease', 'climate', 'gene'])
            for (const open of ['nothing', 'the side panel', 'a tool']) {
              await ev(({ layer, open }) => {
                const { app } = window;
                app.setOverlay(layer);
                app.showSide(false);
                app.setTool(open === 'a tool' ? 'disaster' : 'inspect');
                if (open === 'the side panel') app.showSide(true);
              }, { layer, open });
              await frames(3);
              const l = await ev(() => ({ ...window.app.renderer.legendRect, right: window.app.camera.viewW }));
              const right = open === 'nothing' ? l.visible && l.h <= 30 && l.x >= 0 && l.x + l.w <= l.right : !l.visible;
              if (!right) bad.push(`${w}x${hgt}, ${layer}, ${open} open: ${JSON.stringify(l)}`);
            }
        } finally {
          page = main;
          await ctx.close();
        }
      }
      assert(!bad.length, bad.join(' | '));
    });
    await check('tribe names keep clear of the controls, open lists and legends', async () => {
      const out = [];
      await openLayers();
      for (const edge of ['.layers-menu', '.rail']) {
        await ev((edge) => {
          const a = window.app;
          const c = window.__ui.canvasRect();
          const e = document.querySelector(edge).getBoundingClientRect();
          const t = a.sim.state.tribes.filter((t) => t.extinctTick === -1).sort((p, q) => q.members - p.members)[0];
          // its camp stands 14 px beside the panel, so a name centred on the camp would run under it
          const px = e.left - c.x > c.w / 2 ? e.left - c.x - 14 : e.right - c.x + 14;
          const py = Math.max(e.top - c.y + 60, c.h / 2);
          window.__ui.centre(t.homeX + (c.w / 2 - px) / 1.4, t.homeY + (c.h / 2 - py) / 1.4, 1.4);
        }, edge);
        await sleep(600);
        const r = await ev((edge) => {
          const a = window.app;
          const R = a.renderer;
          const c = window.__ui.canvasRect();
          const names = new Set(a.sim.state.tribes.map((t) => t.name));
          const words = window.__ui.written(() => R.render(a.sim, a.view, 987654)).filter((w) => w.top && names.has(w.s));
          const over = [...document.querySelectorAll('.rail, .tool-panel, .pill, .mk-btn, .layers-btn, .layers-menu, .map-key, .zoom')].filter((e) => window.__ui.visible(e)).map((e) => {
            const b = e.getBoundingClientRect();
            return { what: e.className, x: b.x - c.x, y: b.y - c.y, w: b.width, h: b.height };
          });
          for (const [what, b] of [['legend', R.legendRect], ['connections legend', R.connectionsLegendRect], ['minimap', R.minimapRect]]) if (b.visible) over.push({ what, x: b.x, y: b.y, w: b.w, h: b.h });
          const e = document.querySelector(edge).getBoundingClientRect();
          return {
            hits: words.flatMap((w) => over.filter((o) => w.x < o.x + o.w && w.x + w.w > o.x && w.y < o.y + o.h && w.y + 12 > o.y).map((o) => `${w.s} under ${o.what}`)),
            near: words.filter((w) => w.x < e.right - c.x + 90 && w.x + w.w > e.left - c.x - 90).map((w) => w.s),
          };
        }, edge);
        assert(!r.hits.length, r.hits.join(', '));
        assert(r.near.length, `no name near ${edge}`);
        out.push(`${r.near.join(', ')} beside ${edge}`);
      }
      await closeLayers();
      return out.join('; ');
    });
    await check('in a crowd a click selects the creature drawn on top', async () => {
      const p = await ev(() => {
        const a = window.app;
        const R = a.renderer;
        const t = a.sim.state.tribes.filter((t) => t.extinctTick === -1).sort((p, q) => q.members - p.members)[0];
        window.__ui.centre(t.homeX, t.homeY, 1.6);
        R.render(a.sim, a.view, 987654);
        const P = R.painter;
        const dots = [];
        for (let j = 0; j < P.visN; j++) {
          const k = P.order[j];
          const s = R.camera.worldToScreen(P.xs[k], P.ys[k]);
          dots.push({ id: a.sim.state.agents[P.vis[k]].id, x: s.x, y: s.y, r: P.rad[k] * R.camera.zoom });
        }
        const c = window.__ui.canvasRect();
        for (const d of dots) {
          // the middle of a creature that another one stands on, with nobody's edge right under the pointer
          const far = (o) => Math.hypot(o.x - d.x, o.y - d.y) - o.r;
          if (dots.some((o) => Math.abs(far(o)) < 1)) continue;
          const here = dots.filter((o) => far(o) < 0);
          const top = here[here.length - 1];
          if (top && top.id !== d.id && d.x > 200 && d.x < c.w - 200 && d.y > 120 && d.y < c.h - 200) return { x: c.x + d.x, y: c.y + d.y, top: top.id, under: d.id, here: here.length };
        }
        return null;
      });
      assert(p, 'nobody stands on anybody');
      await page.mouse.click(p.x, p.y);
      await frames(2);
      const id = await ev(() => window.app.view.selectedId);
      assert(id === p.top, `selected ${id}, on top is ${p.top} (over ${p.under})`);
      return `${p.here} creatures under the pointer, the top one selected`;
    });
    await check('minimap click moves the camera there', async () => {
      const mm = await ev(() => ({ ...window.app.renderer.minimapRect, c: window.__ui.canvasRect(), W: window.app.sim.worldW, H: window.app.sim.worldH }));
      assert(mm.visible, 'minimap hidden');
      await ev(() => window.__ui.centre(window.app.sim.worldW / 2, window.app.sim.worldH / 2, 3));
      await frames(2);
      await page.mouse.click(mm.c.x + mm.x + mm.w * 0.8, mm.c.y + mm.y + mm.h * 0.25);
      await sleep(600);
      const cam = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y }));
      approx(cam.x, mm.W * 0.8, mm.W * 0.03, 'camera x');
      approx(cam.y, mm.H * 0.25, mm.H * 0.04, 'camera y');
      return `camera at (${cam.x.toFixed(0)}, ${cam.y.toFixed(0)})`;
    });
    await check('on its way to a place the camera never sets off backwards', async () => {
      const first = await ev(() => {
        const app = window.app;
        window.__ui.centre(app.sim.worldW / 2, app.sim.worldH / 2, 3);
        const from = app.camera.x;
        app.flyTo(from + 300, app.camera.y, false);
        app.updateCamera(performance.now() - 60); // the next frame began before the click, as on a busy machine
        const first = app.camera.x - from;
        app.flight = null;
        return first;
      });
      assert(first >= 0 && first < 300, `the first frame moved the map by ${first.toFixed(0)} of 300`);
    });
    await check('minimap drag scrubs the camera', async () => {
      const mm = await ev(() => ({ ...window.app.renderer.minimapRect, c: window.__ui.canvasRect(), W: window.app.sim.worldW, H: window.app.sim.worldH }));
      await page.mouse.move(mm.c.x + mm.x + mm.w * 0.2, mm.c.y + mm.y + mm.h * 0.5);
      await page.mouse.down();
      await page.mouse.move(mm.c.x + mm.x + mm.w * 0.6, mm.c.y + mm.y + mm.h * 0.7, { steps: 5 });
      await page.mouse.up();
      await frames(2);
      const cam = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y }));
      approx(cam.x, mm.W * 0.6, mm.W * 0.03, 'camera x');
      approx(cam.y, mm.H * 0.7, mm.H * 0.04, 'camera y');
    });
    await check('a map at rest is drawn about once a second, and every change on it shows at once', async () => {
      await closeLayers();
      await page.mouse.move(700, 20); // on the top bar: no hover, no brush
      const at = await ev(() => {
        const app = window.app;
        app.setPaused(true);
        app.select(-1);
        app.setOverlay('none');
        app.toaster.clear();
        // whoever has the most room around, so that the pointer finds this creature and no other
        const all = app.sim.state.agents;
        const room = (a) => Math.min(...all.map((b) => (b === a ? Infinity : Math.hypot(b.x - a.x, b.y - a.y))));
        const inside = all.filter((a) => a.x > 200 && a.y > 150 && a.x < app.sim.worldW - 200 && a.y < app.sim.worldH - 150);
        const a = (inside.length ? inside : all).reduce((p, q) => (room(q) > room(p) ? q : p));
        window.__ui.centre(a.x, a.y, 3);
        return { id: a.id, x: a.x, y: a.y };
      });
      /** Count the frames of the next `ms`, and those in which the map was drawn. */
      const rest = (ms) =>
        ev(async (ms) => {
          const st = window.app.renderer.stats;
          const from = st.drawn;
          const t0 = performance.now();
          let frames = 0;
          for (; performance.now() - t0 < ms; frames++) await new Promise((done) => requestAnimationFrame(done));
          return { frames, drawn: st.drawn - from };
        }, ms);
      // the ground here is being painted, and then come 64 more frames, which take long on a busy machine
      for (let i = 0; i < 120; i++) {
        const q = await rest(500);
        if (q.drawn < q.frames && q.drawn <= 1) break;
      }
      const r = await rest(3000);
      assert(r.drawn >= 1 && r.drawn <= 4 && r.drawn < r.frames, `drawn in ${r.drawn} of ${r.frames} frames in 3 s`);
      const c = await ev(() => window.__ui.canvasRect());
      const mid = await ev(({ x, y }) => window.app.camera.worldToScreen(x, y), at);
      /** The pixels around the place on the screen where the creature is now. */
      const look = () =>
        ev(({ x, y }) => {
          const { canvas, dpr } = window.app.renderer;
          return canvas.getContext('2d').getImageData(Math.round((x - 40) * dpr), Math.round((y - 40) * dpr), 80, 80).data.join();
        }, mid);
      const acts = {
        'pointing at a creature': () => page.mouse.move(c.x + mid.x, c.y + mid.y),
        'pointing elsewhere': () => page.mouse.move(700, 20),
        'selecting it': () => ev((id) => window.app.select(id), at.id),
        'a data layer': () => ev(() => window.app.setOverlay('climate')),
        'leaving the layer': () => ev(() => window.app.setOverlay('none')),
        'a move of the map': () => ev(() => void (window.app.camera.x += 10)),
      };
      for (const [what, act] of Object.entries(acts)) {
        const before = await look();
        await act();
        await frames(2);
        assert((await look()) !== before, `${what} does not show on the paused map`);
      }
      await ev(() => window.app.select(-1));
      return `drawn in ${r.drawn} of ${r.frames} frames in 3 s`;
    });
    await openLayers();
    await chip('.layers-menu .rows.radio', 'None').click();
    await closeLayers();
  });

  // =================================================================== zoom
  await section('zoom', async () => {
    await fresh('two-civs', 12345, 300);
    const settle = () => waitFor(() => !window.app.camera.animating, null, 3000);
    await check('the + and - buttons zoom 1.5x, toward the selected creature', async () => {
      const c0 = await ev(() => {
        const app = window.app;
        window.__zoomWasRunning = app.running;
        app.setPaused(true);
        const a = app.sim.state.agents.find((x) => x.alive);
        app.select(a.id);
        window.__ui.centre(a.x, a.y, 2);
        return { x: app.camera.x, y: app.camera.y };
      });
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await settle();
      const z1 = await ev(() => ({ z: window.app.camera.zoom, x: window.app.camera.x, y: window.app.camera.y }));
      await page.getByRole('button', { name: 'Zoom out' }).click();
      await page.getByRole('button', { name: 'Zoom out' }).click();
      await settle();
      const z2 = await ev(() => window.app.camera.zoom);
      approx(z1.z, 3, 0.01, 'zoom after +');
      approx(z2, 2 / 1.5, 0.01, 'zoom after - -');
      approx(z1.x, c0.x, 0.5, 'centre x');
      approx(z1.y, c0.y, 0.5, 'centre y');
      return `2 to ${z1.z.toFixed(2)} to ${z2.toFixed(2)}`;
    });
    await check('with no creature in view, + heads for the nearest creature instead of empty ground', async () => {
      await ev(() => {
        window.app.select(-1);
        window.__ui.centre(4, 4, 4); // the island's corner: open sea
      });
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await sleep(600);
      await settle();
      const n = await ev(() => {
        const app = window.app;
        const cam = app.camera;
        const seen = app.sim.state.agents.filter((a) => {
          if (!a.alive) return false;
          const s = cam.worldToScreen(a.x, a.y);
          return s.x >= 0 && s.y >= 0 && s.x <= cam.viewW && s.y <= cam.viewH;
        }).length;
        app.setPaused(!window.__zoomWasRunning);
        return seen;
      });
      assert(n > 0, 'no creature on screen after zooming in');
      return `${n} creatures in view`;
    });
    await check('creatures glide between two ticks, and stand where they are once paused', async () => {
      const r = await ev(async () => {
        const app = window.app;
        const at = app.renderer.motion;
        const was = { paused: !app.running, speed: app.speedIdx };
        app.setSpeed(0);
        app.setPaused(false);
        const t0 = performance.now();
        let last = null;
        let glided = 0;
        let ticks = 0;
        while ((glided < 60 || ticks < 2) && performance.now() - t0 < 6000) {
          await new Promise((done) => requestAnimationFrame(done));
          const tick = app.sim.tick;
          const now = new Map(app.sim.state.agents.map((a) => [a.id, [at.x(a), at.y(a)]]));
          // moved on the map although no tick passed since the last frame
          if (last && last.tick === tick) for (const [id, p] of now) glided += last.now.has(id) && Math.hypot(p[0] - last.now.get(id)[0], p[1] - last.now.get(id)[1]) > 0.001 ? 1 : 0;
          else ticks++;
          last = { tick, now };
        }
        app.setPaused(true);
        const t1 = performance.now();
        const off = () => app.sim.state.agents.filter((a) => at.x(a) !== a.x || at.y(a) !== a.y).length;
        while (off() && performance.now() - t1 < 1500) await new Promise((done) => requestAnimationFrame(done));
        const left = off();
        app.setSpeed(was.speed);
        app.setPaused(was.paused);
        return { glided, left };
      });
      assert(r.glided >= 60, `only ${r.glided} moves seen between ticks`);
      assert(r.left === 0, `${r.left} creatures are drawn away from their place while paused`);
      return `${r.glided} moves between ticks`;
    });
    await check('zooming out stops when the whole world fits, with a small margin', async () => {
      await ev(() => window.__ui.centre(40, 40, 2)); // from a corner, where most of the world is out of view
      await page.mouse.move(640, 400);
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 400);
      await waitFor(() => window.app.camera.zoom < 1 && !window.app.camera.animating, null, 5000);
      const r = await ev(() => {
        const { sim, camera: c } = window.app;
        const a = c.worldToScreen(0, 0);
        const b = c.worldToScreen(sim.worldW, sim.worldH);
        return { part: Math.max((b.x - a.x) / c.viewW, (b.y - a.y) / c.viewH), margin: Math.round(Math.min(a.x, a.y, c.viewW - b.x, c.viewH - b.y)) };
      });
      assert(r.part > 0.85 && r.part < 0.95 && r.margin >= 0, `the world takes ${Math.round(r.part * 100)}% of the map, its nearest edge is ${r.margin} px inside`);
      return `${Math.round(r.part * 100)}% of the map`;
    });
    await check('going to a place at the edge of the world leaves no wide empty strip beside the world', async () => {
      const r = await ev(async () => {
        const { app } = window;
        const { sim, camera: c } = app;
        const out = [];
        for (const [x, y] of [[6, 6], [sim.worldW - 6, sim.worldH - 6]]) {
          app.showPlace(x, y);
          c.setZoom(2, false);
          for (let t = performance.now(); app.flight && performance.now() - t < 5000; ) await window.__ui.frames(1);
          await window.__ui.frames(2);
          const a = c.worldToScreen(0, 0);
          const b = c.worldToScreen(sim.worldW, sim.worldH);
          const p = c.worldToScreen(x, y);
          out.push({ empty: Math.round(Math.max(a.x, a.y, c.viewW - b.x, c.viewH - b.y)), inside: Math.round(Math.min(p.x, p.y, c.viewW - p.x, c.viewH - p.y)) });
        }
        app.fitWorld();
        return out;
      });
      assert(r.every((q) => q.empty <= 60 && q.inside >= 40), JSON.stringify(r));
      return r.map((q) => `${q.empty} px`).join(', ');
    });
    await check('the Fit button shows the whole map', async () => {
      await ev(() => window.__ui.centre(50, 50, 5));
      await page.getByRole('button', { name: 'Show the whole map' }).click();
      await frames(2);
      const c = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y, z: window.app.camera.zoom, W: window.app.sim.worldW, H: window.app.sim.worldH, vw: window.app.camera.viewW, vh: window.app.camera.viewH }));
      approx(c.x, c.W / 2, 1, 'camera x');
      approx(c.y, c.H / 2, 1, 'camera y');
      approx(c.z, Math.min(c.vw / c.W, c.vh / c.H) * 0.98, 0.01, 'zoom');
    });
    await check('one wheel notch zooms about 1.35x at the cursor', async () => {
      const c = await ev(() => window.__ui.canvasRect());
      await ev(() => window.__ui.centre(window.app.sim.worldW / 2, window.app.sim.worldH / 2, 1.5));
      await frames(2);
      const w0 = await ev(({ x, y }) => window.app.camera.screenToWorld(x, y), { x: c.w * 0.3, y: c.h * 0.4 });
      await page.mouse.move(c.x + c.w * 0.3, c.y + c.h * 0.4);
      await page.mouse.wheel(0, -100);
      await settle();
      const r = await ev(({ x, y }) => ({ z: window.app.camera.zoom, w: window.app.camera.screenToWorld(x, y) }), { x: c.w * 0.3, y: c.h * 0.4 });
      approx(r.z / 1.5, 1.35, 0.02, 'zoom factor of one notch');
      approx(r.w.x, w0.x, 1, 'world x under the cursor');
      approx(r.w.y, w0.y, 1, 'world y under the cursor');
      return `factor ${(r.z / 1.5).toFixed(3)}`;
    });
    await check('the closest zoom is 24 px per world unit', async () => {
      await ev(() => window.__ui.centre(window.app.sim.worldW / 2, window.app.sim.worldH / 2, 16));
      for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
      await settle();
      const z = await ev(() => ({ z: window.app.camera.zoom, max: window.app.camera.maxZoom }));
      assert(z.max === 24 && Math.abs(z.z - 24) < 1e-6, JSON.stringify(z));
    });
    await check('up close the map is crisp: hard edges, no smeared texture', async () => {
      // an upscaled low-resolution texture shows almost no hard edges and many tiny steps between neighbours
      const rows = [];
      for (const [label, t] of [
        ['grass', 3],
        ['forest', 4],
      ]) {
        const g = await ev((t) => window.__ui.findTerrain(t, 4), t);
        if (!g) continue;
        for (const z of [6, 12, 24]) {
          await ev(({ x, y, z }) => window.__ui.centre(x, y, z), { ...g, z });
          await frames(3);
          const c = await ev(() => window.__ui.canvasRect());
          const s = await ev(({ w, h }) => window.__ui.sharpness(w / 2 - 150, h / 2 - 150, 300, 300), { w: c.w, h: c.h });
          rows.push({ label: `${label} at ${z}`, ...s });
        }
      }
      assert(rows.length >= 3, 'no grass or forest to look at');
      // the old 4 px per tile texture: no hard edges at all and 15 to 75% soft steps
      const bad = rows.filter((r) => r.edges < 0.001 || r.soft > 0.12);
      const fmt = (r) => `${r.label}: ${(r.edges * 100).toFixed(1)}% edges, ${(r.soft * 100).toFixed(1)}% soft`;
      assert(!bad.length, bad.map(fmt).join('; '));
      return rows.map(fmt).join('; ');
    });
    await check('a double-click on the ground zooms in 2x there', async () => {
      const g = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 3, undefined, undefined, 40));
      await ev(({ x, y }) => window.__ui.centre(x, y, 1.5), g);
      await frames(2);
      const c = await ev(() => window.__ui.canvasRect());
      const sx = c.w / 2 + 60;
      const sy = c.h / 2 - 40;
      const w0 = await ev(({ x, y }) => window.app.camera.screenToWorld(x, y), { x: sx, y: sy });
      await page.mouse.dblclick(c.x + sx, c.y + sy);
      await settle();
      const r = await ev(({ x, y }) => ({ z: window.app.camera.zoom, w: window.app.camera.screenToWorld(x, y), f: window.app.followId }), { x: sx, y: sy });
      approx(r.z, 3, 0.01, 'zoom');
      approx(r.w.x, w0.x, 1, 'world x under the cursor');
      approx(r.w.y, w0.y, 1, 'world y under the cursor');
      assert(r.f === -1, 'started following');
    });
    await check('a double-click on an agent follows it at a close view', async () => {
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(9);
        return ag && { id: ag.id, x: ag.x, y: ag.y };
      });
      await ev(({ x, y }) => window.__ui.centre(x, y, 2), a);
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), a);
      await page.mouse.dblclick(p.x, p.y);
      await settle();
      const st = await ev(() => ({ f: window.app.followId, s: window.app.view.selectedId, z: window.app.camera.zoom, pill: window.__ui.visible(document.querySelectorAll('.pills .pill')[1]), pillText: document.querySelectorAll('.pills .pill')[1].textContent, tab: document.querySelector('.tab.on')?.textContent }));
      assert(st.f === a.id && st.s === a.id && st.tab === 'Creature', JSON.stringify(st));
      approx(st.z, 5, 0.01, 'zoom');
      assert(st.pill && /^Following \S+: [a-z ]+$/.test(st.pillText), `follow pill "${st.pillText}"`); // whom, and what it is doing
      await page.locator('.pills .pill').nth(1).click();
      assert((await ev(() => window.app.followId)) === -1, 'the Following pill did not stop following');
      return st.pillText;
    });
  });

  // =================================================================== hover card
  await section('hover card', async () => {
    await fresh('two-civs', 12345, 600);
    const target = await ev(() => {
      const ag = window.__ui.isolatedAgent(12);
      return ag && { id: ag.id, x: ag.x, y: ag.y, name: ag.name };
    });
    const hoverAgent = async () => {
      await ev(({ x, y }) => window.__ui.centre(x, y, 3), target);
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), target);
      await page.mouse.move(p.x - 30, p.y - 30);
      await page.mouse.move(p.x, p.y, { steps: 3 });
      await frames(4);
      return p;
    };
    await check('hovering an agent shows its name, tribe, age and what it is doing', async () => {
      await page.keyboard.press('1');
      await hoverAgent();
      const st = await ev((id) => {
        const card = document.querySelector('.hover-card');
        const a = window.app.sim.getAgent(id);
        const tribe = a && window.app.sim.getTribe(a.tribeId);
        return {
          shown: window.__ui.visible(card),
          name: card.querySelector('.hc-name')?.textContent,
          sub: card.querySelector('.hc-sub')?.textContent ?? '',
          doing: card.querySelector('.hc-doing')?.textContent ?? '',
          agentDoing: document.querySelector('.pane-inspector .insp-doing')?.textContent ?? '',
          tribe: tribe ? tribe.name : 'No tribe',
          gen: a.generation,
          hover: window.app.view.hoverId,
        };
      }, target.id);
      assert(st.shown && st.name === target.name && st.hover === target.id, JSON.stringify(st));
      assert(st.sub.startsWith(`${st.tribe}, `) && /old, generation \d+$/.test(st.sub), `"${st.sub}"`);
      assert(/^[A-Z].+\.$/.test(st.doing), `doing "${st.doing}"`);
      return `${st.name}: ${st.sub}; ${st.doing}`;
    });
    await check('the hover card says the same as the Agent tab', async () => {
      await ev((id) => window.app.select(id), target.id);
      await frames(3);
      await sleep(150);
      await page.mouse.move(5, 300);
      await hoverAgent();
      const st = await ev(() => ({ card: document.querySelector('.hover-card .hc-doing')?.textContent, tab: document.querySelector('.pane-inspector .insp-doing')?.textContent }));
      assert(st.card === st.tab, JSON.stringify(st));
      await ev(() => window.app.select(-1));
    });
    await check('the hover card stays inside the map', async () => {
      const r = await ev(() => {
        const c = document.querySelector('.hover-card').getBoundingClientRect();
        const s = document.querySelector('.stage').getBoundingClientRect();
        return { c: [c.left, c.top, c.right, c.bottom], s: [s.left, s.top, s.right, s.bottom] };
      });
      assert(r.c[0] >= r.s[0] && r.c[1] >= r.s[1] && r.c[2] <= r.s[2] && r.c[3] <= r.s[3], JSON.stringify(r));
    });
    await check('the hover card hides with other tools', async () => {
      await page.keyboard.press('3');
      await hoverAgent();
      const shown = await ev(() => window.__ui.visible(document.querySelector('.hover-card')));
      await page.keyboard.press('1');
      assert(!shown, 'card shown with the Remove agents tool');
    });
    await check('the hover card hides while dragging', async () => {
      const p = await hoverAgent();
      await page.mouse.down();
      await page.mouse.move(p.x + 40, p.y + 10, { steps: 4 });
      await frames(2);
      const shown = await ev(() => window.__ui.visible(document.querySelector('.hover-card')));
      await page.mouse.up();
      assert(!shown, 'card shown during a drag');
    });
    await check('the hover card hides over the minimap', async () => {
      await hoverAgent();
      const mm = await ev(() => ({ ...window.app.renderer.minimapRect, c: window.__ui.canvasRect() }));
      await page.mouse.move(mm.c.x + mm.x + mm.w / 2, mm.c.y + mm.y + mm.h / 2, { steps: 4 });
      await frames(3);
      assert(!(await ev(() => window.__ui.visible(document.querySelector('.hover-card')))), 'card shown over the minimap');
    });
    await check('with a data layer, the card describes the ground', async () => {
      await ev(() => window.app.setOverlay('food'));
      const g = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 3, undefined, undefined, 40));
      await ev(({ x, y }) => window.__ui.centre(x, y, 3), g);
      // let a smooth zoom settle before reading the tile's screen position
      await page.waitForFunction(() => !window.app.camera.animating, null, { timeout: 3000 }).catch(() => {});
      await frames(4);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), g);
      await page.mouse.move(p.x + 3, p.y + 3, { steps: 3 });
      await waitFor(() => document.querySelector('.hover-card .hc-name')?.textContent === 'Grassland', null, 3000).catch(() => {}); // (first it tells of the ground on the way there)
      const st = await ev(() => ({ shown: window.__ui.visible(document.querySelector('.hover-card')), name: document.querySelector('.hover-card .hc-name')?.textContent, sub: document.querySelector('.hover-card .hc-sub')?.textContent }));
      await ev(() => window.app.setOverlay('none'));
      await page.mouse.move(700, 20);
      assert(st.shown && st.name === 'Grassland' && /^Food [\d.]+, fertility \d+%$/.test(st.sub ?? ''), JSON.stringify(st));
      return `${st.name}: ${st.sub}`;
    });
  });

  // =================================================================== keyboard
  await section('keyboard', async () => {
    await fresh('eden', 12345, 200);
    await page.locator('canvas.world').focus();
    await check('Space toggles pause', async () => {
      await page.keyboard.press('Space');
      assert((await ev(() => window.app.running)) === true, 'not running');
      await page.keyboard.press('Space');
      assert((await ev(() => window.app.running)) === false, 'not paused');
    });
    await check('"." advances one tick', async () => {
      const t1 = await tick();
      await page.keyboard.press('.');
      await frames(3);
      assert((await tick()) === t1 + 1, `tick ${t1} then ${await tick()}`);
    });
    await check('">" and "<" change the speed', async () => {
      const i0 = await ev(() => window.app.speedIdx);
      await page.keyboard.press('>');
      const i1 = await ev(() => ({ i: window.app.speedIdx, l: document.querySelector('.speed-label').textContent }));
      await page.keyboard.press('<');
      await page.keyboard.press('<');
      const i2 = await ev(() => window.app.speedIdx);
      assert(i1.i === i0 + 1 && i1.l === SPEED_LABELS[i0 + 1] && i2 === i0 - 1, `${i0} then ${i1.i} then ${i2}`);
      await ev(() => window.app.setSpeed(2));
    });
    for (const [keys, dx, dy] of [
      [['KeyD', 'ArrowRight'], 1, 0],
      [['KeyA', 'ArrowLeft'], -1, 0],
      [['KeyS', 'ArrowDown'], 0, 1],
      [['KeyW', 'ArrowUp'], 0, -1],
    ]) {
      for (const key of keys) {
        await check(`${key} moves the map`, async () => {
          await ev(() => window.__ui.centre(window.app.sim.worldW / 2, window.app.sim.worldH / 2, 2));
          const c0 = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y }));
          await page.keyboard.down(key);
          await sleep(300);
          await page.keyboard.up(key);
          const c1 = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y }));
          const mx = c1.x - c0.x;
          const my = c1.y - c0.y;
          assert(
            (dx ? Math.sign(mx) === dx && Math.abs(mx) > 20 : Math.abs(mx) < 1) && (dy ? Math.sign(my) === dy && Math.abs(my) > 20 : Math.abs(my) < 1),
            `moved (${mx.toFixed(1)}, ${my.toFixed(1)})`,
          );
        });
      }
    }
    await check('+ and - zoom in and out by 1.5x', async () => {
      await ev(() => window.__ui.centre(window.app.sim.worldW / 2, window.app.sim.worldH / 2, 2));
      await page.keyboard.press('+');
      await sleep(450);
      const z1 = await ev(() => window.app.camera.zoom);
      await page.keyboard.press('-');
      await page.keyboard.press('-');
      await sleep(450);
      const z2 = await ev(() => window.app.camera.zoom);
      approx(z1, 3, 0.05, 'zoom after +');
      approx(z2, 2 / 1.5, 0.05, 'zoom after - -');
    });
    await check('0 shows the whole map', async () => {
      await ev(() => window.__ui.centre(40, 40, 4));
      await page.keyboard.press('0');
      const c = await ev(() => ({ x: window.app.camera.x, W: window.app.sim.worldW, z: window.app.camera.zoom, vw: window.app.camera.viewW, vh: window.app.camera.viewH, H: window.app.sim.worldH }));
      approx(c.x, c.W / 2, 1, 'camera x');
      approx(c.z, Math.min(c.vw / c.W, c.vh / c.H) * 0.98, 0.01, 'zoom');
    });
    await check('F follows the selected agent (the camera tracks it), F again stops', async () => {
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(6);
        window.app.select(ag.id);
        return ag.id;
      });
      await ev(() => window.__ui.centre(20, 20, 2));
      await page.locator('canvas.world').focus();
      await page.keyboard.press('f');
      assert((await ev(() => window.app.followId)) === a, 'followId not set');
      await page.keyboard.press('Space'); // run so the agent moves
      await sleep(1500);
      const d = await ev((id) => {
        const ag = window.app.sim.getAgent(id);
        return ag ? Math.hypot(ag.x - window.app.camera.x, ag.y - window.app.camera.y) : -1;
      }, a);
      await page.keyboard.press('Space');
      assert(d >= 0 && d < 12, `camera ${d.toFixed(1)} units from the followed agent`);
      await page.keyboard.press('f');
      assert((await ev(() => window.app.followId)) === -1, 'F did not stop following');
      return `camera within ${d.toFixed(1)} units`;
    });
    await check('F without a selection says what to do', async () => {
      await ev(() => window.app.select(-1));
      await page.keyboard.press('f');
      const t = await page.locator('.toasts .toast').textContent();
      assert(/Select a creature first/.test(t), `notice "${t}"`);
    });
    await check('moving the map stops following', async () => {
      await ev(() => {
        const ag = window.__ui.isolatedAgent(6);
        window.app.select(ag.id);
        window.app.follow(ag.id);
      });
      await page.locator('canvas.world').focus();
      await page.keyboard.down('KeyD');
      await sleep(120);
      await page.keyboard.up('KeyD');
      assert((await ev(() => window.app.followId)) === -1, 'still following');
    });
    await check('Esc closes the Layers menu first, the Settings drawer next, then deselects', async () => {
      await ev(() => window.app.follow(window.app.view.selectedId));
      await page.locator('.layers-btn').click();
      await page.keyboard.press('Escape');
      const a = await ev(() => ({ menu: document.querySelector('.layers-menu').classList.contains('show'), s: window.app.view.selectedId, f: window.app.followId }));
      await openDrawer();
      await page.keyboard.press('Escape');
      const b = await ev(() => ({ drawer: document.querySelector('.drawer').classList.contains('show'), s: window.app.view.selectedId, f: window.app.followId }));
      await page.keyboard.press('Escape');
      const c = await ev(() => ({ s: window.app.view.selectedId, f: window.app.followId }));
      assert(!a.menu && a.s !== -1 && a.f !== -1, `Esc with the Layers menu open: ${JSON.stringify(a)}`);
      assert(!b.drawer && b.s !== -1 && b.f !== -1, `Esc with the drawer open: ${JSON.stringify(b)}`);
      assert(c.s === -1 && c.f === -1, `Esc with nothing open: ${JSON.stringify(c)}`);
    });
    await check('Esc cancels the current tool (back to Inspect)', async () => {
      await page.keyboard.press('4');
      await page.keyboard.press('Escape');
      const t = await ev(() => window.app.tool.id);
      assert(t === 'inspect', `tool still ${t}`);
    });
    await check('H opens the help list, H closes it; ? opens it too', async () => {
      await page.keyboard.press('h');
      assert(await page.locator('.modal-back').isVisible(), 'H did not open help');
      await page.keyboard.press('h');
      assert(!(await page.locator('.modal-back').isVisible()), 'H did not close help');
      await page.keyboard.press('?');
      assert(await page.locator('.modal-back').isVisible(), '? did not open help');
      await page.keyboard.press('Escape');
    });
    await check('shortcuts are ignored while typing in a text box', async () => {
      await page.keyboard.press('2');
      await openTool();
      await page.locator('.tool-panel .designer select').selectOption('new'); // only a new tribe has a name to type
      const box = page.locator('.tool-panel .designer input[type=text]');
      await box.click();
      await page.keyboard.type('h 1 x');
      const st = await ev(() => ({ help: window.app.helpOpen, tool: window.app.tool.id, running: window.app.running }));
      assert(!st.help && st.tool === 'spawn' && !st.running, JSON.stringify(st));
      assert((await box.inputValue()) === 'h 1 x', 'typed text lost');
      await box.fill('');
      await page.keyboard.press('Escape'); // leaves the box
      await page.keyboard.press('1');
      assert((await ev(() => window.app.tool.id)) === 'inspect', 'shortcuts dead after leaving the text box');
    });
    await check('shortcuts keep working after clicking a button', async () => {
      await page.getByRole('button', { name: 'Show the whole map' }).click();
      await page.keyboard.press('3');
      assert((await ev(() => window.app.tool.id)) === 'remove', 'key ignored after a button click');
      await page.keyboard.press('1');
    });
    await check('shortcuts work after typing a seed and clicking Restart', async () => {
      await openDrawer();
      await page.locator('.drawer .seed-input:not(.link-day)').fill('31337');
      await toolBtn('.drawer', 'Restart').click();
      await page.keyboard.press('2');
      const st = await ev(() => ({ tool: window.app.tool.id, box: document.querySelector('.drawer .seed-input').value, seed: window.app.sim.config.seed }));
      assert(st.seed === 31337, `restart used seed ${st.seed}`);
      assert(st.tool === 'spawn' && st.box === '31337', `key "2" went to the seed box (tool ${st.tool}, box "${st.box}")`);
      await page.keyboard.press('Escape');
      await ev(() => window.app.showSettings(false));
    });
    await check('Add agents: a drag moves the map instead of adding', async () => {
      await page.keyboard.press('2');
      const c = await ev(() => ({ ...window.__ui.canvasRect(), cx: window.app.camera.x, next: window.app.sim.state.nextAgentId, t: window.app.sim.tick }));
      await page.mouse.move(c.x + c.w / 2, c.y + c.h / 2);
      await page.mouse.down();
      await page.mouse.move(c.x + c.w / 2 + 90, c.y + c.h / 2, { steps: 5 });
      await page.mouse.up();
      await frames(3);
      const r = await ev(() => ({ cx: window.app.camera.x, next: window.app.sim.state.nextAgentId, t: window.app.sim.tick }));
      assert(r.cx < c.cx - 10, `camera did not move (${c.cx} to ${r.cx})`);
      assert(r.next === c.next && r.t === c.t, 'a drag added agents');
    });
    await check('right-drag moves the map with a paint tool (no paint)', async () => {
      await page.keyboard.press('7');
      const c = await ev(() => ({ ...window.__ui.canvasRect(), cy: window.app.camera.y, log: window.app.sim.state.interventionLog.length, terrainV: window.app.sim.state.world.terrainVersion }));
      await page.mouse.move(c.x + c.w / 2, c.y + c.h / 2);
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(c.x + c.w / 2, c.y + c.h / 2 + 80, { steps: 5 });
      await page.mouse.up({ button: 'right' });
      await frames(3);
      const r = await ev(() => ({ cy: window.app.camera.y, log: window.app.sim.state.interventionLog.length, terrainV: window.app.sim.state.world.terrainVersion }));
      assert(r.cy < c.cy - 10, `camera did not move (${c.cy} to ${r.cy})`);
      assert(r.log === c.log && r.terrainV === c.terrainV, 'right-drag painted');
      await page.keyboard.press('Escape');
    });
  });

  // =================================================================== everything without a mouse
  await section('keyboard only', async () => {
    /** The map with keyboard focus, as after Tab or the start screen (no mouse in the way). */
    const mapFocus = async () => {
      await page.mouse.move(700, 4);
      await ev(() => document.activeElement?.blur());
      await page.keyboard.press('Shift'); // the keyboard is in use, nothing else happens
      await page.locator('canvas.world').focus();
      await frames(2);
    };
    const onMap = () => ev(() => document.activeElement === document.querySelector('canvas.world'));
    const campInMiddle = () =>
      ev(() => {
        const t = window.app.sim.state.tribes[0];
        window.__ui.centre(t.homeX, t.homeY, 1.5);
      });

    await check('a tool from the keyboard: 8, choose Meteor, aim with the arrow keys, Enter drops it in the circle in the middle of the map', async () => {
      await fresh('eden', 12345, 300);
      await mapFocus();
      await page.keyboard.press('8');
      assert(await onMap(), 'choosing a tool took the focus off the map');
      await openTool(); // folded when the mouse rests on the map
      await chip('.tool-panel .rows.two', 'Drought').focus();
      for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
      await mapFocus();
      const how = await page.locator('.tool-panel .tp-how').textContent();
      const read = await ev(() => document.getElementById(document.querySelector('canvas.world').getAttribute('aria-describedby')).textContent);
      assert(how === 'Meteor ready. Arrow keys aim, Enter drops it.' && read === how, `the panel says "${how}", the map says "${read}"`);
      await campInMiddle();
      const x0 = await ev(() => window.app.camera.x);
      await page.keyboard.press('ArrowRight');
      await frames(3);
      const aim = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y, b: window.app.view.brush, z: window.app.camera.zoom }));
      assert(aim.x > x0 && (aim.x - x0) * aim.z < 60, `a tap on an arrow key moved the map ${((aim.x - x0) * aim.z).toFixed(1)} px`);
      assert(aim.b && Math.hypot(aim.b.x - aim.x, aim.b.y - aim.y) < 1, `the circle is not in the middle: ${JSON.stringify(aim)}`);
      const pop = await ev(() => window.app.sim.population);
      await page.keyboard.press('Enter');
      await frames(3);
      const r = await ev(() => {
        const a = window.app;
        const d = a.sim.state.disasters.at(-1);
        return { iv: a.sim.state.interventionLog.at(-1)?.intervention, killed: d?.killed, injured: d?.injured, pop: a.sim.population, sel: a.view.selectedId, folded: a.toolPanel.folded };
      });
      assert(r.iv?.disaster === 'meteor' && Math.hypot(r.iv.x - aim.x, r.iv.y - aim.y) < 1, `last intervention ${JSON.stringify(r.iv)}, aimed at ${aim.x}, ${aim.y}`);
      assert(r.killed > 0 && r.pop === pop - r.killed && r.sel === -1, `${pop} creatures, then ${JSON.stringify(r)}`);
      // the map itself says it at the crater, so no notice repeats it: it is said to screen readers, and Undo lights up
      // (a tribe that dies out under the meteor is news of its own: that has a notice, and is said in the same breath)
      const said = `Meteor: ${r.killed} killed, ${r.injured} injured.`; // between them stands whom it hit: "(41 Sherkin and 9 Broumbumari)"
      await waitFor((t) => [...document.querySelectorAll('.stage > .sr-only[aria-live]')].some((e) => e.textContent.replace(/ \([^)]*\)/g, '').includes(t)), said, 3000);
      const notices = (await page.locator('.toast .toast-msg').allTextContents()).join(' ');
      assert(!notices.includes('Meteor') && r.folded && (await page.locator('.undo-btn.fresh').count()) === 1, `notice "${notices}" over the map, options folded ${r.folded}`);
      return said;
    });

    await check('N puts the circle on a creature: Enter strikes there, even while the map is still gliding to it', async () => {
      await fresh('eden', 12345, 40);
      await mapFocus();
      await page.keyboard.press('8');
      // where the chosen creature stands, noted as soon as it is chosen (the strike may kill it)
      await ev(() => window.addEventListener('keyup', (e) => {
        const a = e.key === 'n' && window.app.sim.getAgent(window.app.view.selectedId);
        if (a) window.__aimed = { x: a.x, y: a.y };
      }));
      await page.keyboard.press('n');
      await page.keyboard.press('Enter');
      const r = await ev(() => {
        const a = window.__aimed;
        const iv = window.app.sim.state.interventionLog.at(-1)?.intervention;
        return { far: iv && a ? Math.hypot(iv.x - a.x, iv.y - a.y) : -1, r: iv?.radius };
      });
      assert(r.far >= 0 && r.far < 5, `struck ${r.far.toFixed(1)} units from the creature (circle ${r.r})`);
      await page.keyboard.press('Escape');
    });

    await check('a tap of an arrow key moves the map only a little, also when a frame takes long', async () => {
      await fresh('eden', 12345, 40);
      await mapFocus();
      const r = await ev(async () => {
        const c = window.app.camera;
        const key = (type) => document.activeElement.dispatchEvent(new KeyboardEvent(type, { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        await frame();
        const x = c.x;
        for (const t = performance.now(); performance.now() - t < 200; ); // a slow frame
        const down = performance.now();
        key('keydown');
        await frame();
        key('keyup');
        return { px: Math.abs(c.x - x) * c.zoom, ms: performance.now() - down };
      });
      // the first step, and then the speed of a held key for the time that it was down
      const most = 8 + ((200 + 520 * Math.min(1, r.ms / 350)) * r.ms) / 1000 + 2;
      assert(r.px >= 7 && r.px <= most, `a tap of ${r.ms.toFixed(0)} ms moved the map ${r.px.toFixed(0)} px, at most ${most.toFixed(0)} expected`);
      return `${r.px.toFixed(0)} px in ${r.ms.toFixed(0)} ms`;
    });

    await check('holding Enter with a brush paints on while the arrow keys move the map; one Undo takes it all back', async () => {
      await fresh('eden', 12345, 40);
      await mapFocus();
      await page.keyboard.press('5');
      await campInMiddle();
      await frames(2);
      const before = await ev(() => window.app.sim.hash());
      await page.keyboard.down('Enter');
      await sleep(350);
      await page.keyboard.down('Enter'); // the keyboard repeats a held key
      await page.keyboard.down('ArrowRight');
      await sleep(450);
      await page.keyboard.up('ArrowRight');
      await page.keyboard.up('Enter');
      await frames(3);
      const r = await ev(() => {
        const a = window.app;
        const l = a.sim.state.interventionLog.map((x) => x.intervention);
        return { n: l.length, kinds: [...new Set(l.map((i) => i.kind))], strokes: new Set(l.map((i) => i.stroke)).size, w: Math.max(...l.map((i) => i.x)) - Math.min(...l.map((i) => i.x)), points: a.history.points.filter((p) => p.kind === 'action').length, notice: document.querySelector('.toast .toast-msg')?.textContent ?? '' };
      });
      assert(r.n >= 3 && r.kinds.join() === 'removeFood' && r.strokes === 1 && r.w > 20 && r.points === 1, JSON.stringify(r));
      assert(/^Removed the food from \d[\d,]* tiles\.$/.test(r.notice), `notice "${r.notice}"`);
      await page.keyboard.press('Control+z');
      await frames(3);
      assert((await ev(() => window.app.sim.hash())) === before, 'one Undo did not take back the whole stroke');
      await page.keyboard.press('Enter'); // it can go on, and a circle without food says so
      await page.keyboard.press('Enter');
      await frames(2);
      const again = await page.locator('.toast .toast-msg').textContent();
      assert(again === 'There was no food inside the circle.' && (await ev(() => window.app.history.points.filter((p) => p.kind === 'action').length)) === 1, `notice "${again}"`);
      return `${r.n} stamps, ${r.notice}`;
    });

    await check('a wall with one key at a time: Enter starts the line, the arrow keys draw it, Enter ends it, Escape takes it back; half a second later the aim says who is in the circle', async () => {
      await fresh('eden', 12345, 40);
      await mapFocus();
      await campInMiddle();
      await page.keyboard.press('7');
      const now = () => ev(() => ({ hash: window.app.sim.hash(), stamps: window.app.sim.state.interventionLog.length, tool: window.app.tool.id, points: window.app.history.points.filter((p) => p.kind === 'action').length }));
      const draw = async (end) => {
        await page.keyboard.press('Enter');
        await page.keyboard.down('ArrowRight');
        await sleep(400);
        await page.keyboard.up('ArrowRight');
        await frames(2);
        const drawn = (await now()).stamps;
        await page.keyboard.press(end);
        await frames(3);
        return { drawn, ...(await now()) };
      };
      const before = await now();
      const gone = await draw('Escape');
      assert(gone.drawn > 1 && gone.hash === before.hash && gone.points === 0 && gone.tool === 'terrain', `Escape: ${JSON.stringify({ before, gone })}`);
      const wall = await draw('Enter');
      await page.keyboard.press('ArrowDown'); // the line has ended: this only aims
      await waitFor(() => [...document.querySelectorAll('.stage > .sr-only[aria-live]')].some((e) => /creatures? in the circle|No creatures in the circle/.test(e.textContent)), null, 5000);
      const after = await now();
      assert(wall.drawn > 1 && wall.points === 1 && after.stamps === wall.stamps && after.hash === wall.hash, `Enter: ${JSON.stringify({ wall, after })}`);
      // Undo in the middle of a line takes the line back: Escape then finds nothing to take back, and the wall stays
      await page.keyboard.press('Enter');
      await page.keyboard.down('ArrowDown');
      await sleep(400);
      await page.keyboard.up('ArrowDown');
      await frames(2);
      const second = (await now()).stamps;
      await page.keyboard.press('Control+z');
      await frames(3);
      await page.keyboard.press('Escape');
      await frames(3);
      const kept = await now();
      assert(second > wall.stamps && kept.stamps === wall.stamps && kept.hash === wall.hash, `Undo, then Escape: ${JSON.stringify({ wall, second, kept })}`);
      await page.keyboard.press('7');
      await page.keyboard.press('Escape');
      await ev(() => window.app.mapKey.set(true));
      await page.keyboard.press('Escape');
      assert(!(await ev(() => window.app.mapKey.isOpen)), 'Escape on the map does not close the map key');
      return `${wall.drawn} stamps`;
    });

    await check('Feed and heal from the keyboard: N chooses, Enter feeds and heals, Shift and Enter kills', async () => {
      await fresh('eden', 12345, 40);
      await mapFocus();
      await page.keyboard.press('9');
      await page.keyboard.press('n');
      const id = await ev(() => window.app.view.selectedId);
      const name = await ev((id) => window.app.sim.getAgent(id).name, id);
      await page.keyboard.press('Enter');
      const healed = await page.locator('.toast .toast-msg').textContent();
      await page.keyboard.press('Shift+Enter');
      await frames(2);
      const killed = await page.locator('.toast .toast-msg').textContent();
      const alive = await ev((id) => Boolean(window.app.sim.getAgent(id)), id);
      assert(new RegExp(`^${name} (is (healed|fed|rested)|was well, full and rested already)`).test(healed) && killed === `Killed ${name}.` && !alive, `"${healed}", then "${killed}", alive ${alive}`);
      await page.keyboard.press('Escape');
      return `${healed} ${killed}`;
    });

    await check('killing the creature that is followed leaves the notice with Undo on screen, and Undo brings it back', async () => {
      await fresh('eden', 12345, 40);
      const id = await ev(() => {
        const a = window.app.sim.state.agents.find((x) => x.alive);
        window.app.select(a.id, true);
        window.app.follow(a.id);
        return a.id;
      });
      await page.locator('.pane-inspector .insp-end .insp-btn').click();
      await frames(4); // the camera notices that nobody is left to follow
      const st = await ev((id) => ({ text: document.querySelector('.toast .toast-msg')?.textContent, act: document.querySelector('.toast .toast-act')?.textContent, alive: Boolean(window.app.sim.getAgent(id)), follow: window.app.followId }), id);
      assert(/^Killed \S+\.$/.test(st.text) && st.act === 'Undo' && !st.alive && st.follow === -1, JSON.stringify(st));
      await page.locator('.toast .toast-act').click();
      assert(await ev((id) => Boolean(window.app.sim.getAgent(id)), id), 'Undo did not bring it back');
      return st.text;
    });

    /** What has the keyboard focus, in a few words, and whether its ring shows. */
    const focusNow = () =>
      ev(() => {
        const a = document.activeElement;
        const ring = a.matches(':focus-visible') && getComputedStyle(a.matches('.ctl-toggle input') ? a.nextElementSibling : a).outlineStyle !== 'none';
        return { name: a === document.body ? 'nothing' : a.matches('canvas.world') ? 'map' : (a.getAttribute('aria-label') ?? a.textContent).trim().replace(/\s+/g, ' '), ring };
      });
    const press = async (...keys) => {
      for (const k of keys) await page.keyboard.press(k);
      await frames(2);
    };
    /** Put the keyboard on a control, as Tab would. */
    const go = async (sel) => {
      await page.keyboard.press('Shift');
      await page.locator(sel).first().focus();
    };

    await check('Escape goes back one step: a menu or panel closes, then the map, then the tool goes, then the selection; the focus is never lost', async () => {
      await fresh('eden', 12345, 40);
      await page.mouse.move(700, 4); // a mouse on the map keeps the tool options folded
      const steps = [];
      const expect = async (what, focus, more = () => true) => {
        await frames(2);
        const f = await focusNow();
        const s = await ev(() => ({ tool: window.app.tool.id, sel: window.app.view.selectedId !== -1, tab: window.app.tab }));
        assert(f.name === focus && f.ring, `${what}: the focus is on "${f.name}" (ring ${f.ring}), expected "${focus}"`);
        assert(more(s), `${what}: ${JSON.stringify(s)}`);
        steps.push(what);
      };
      await go('.layers-btn');
      await press('Enter');
      await expect('Layers opened', 'None');
      await press('ArrowDown', 'Escape');
      await expect('Layers closed', 'Layers');
      await go('.speed-label');
      await press('Enter', 'ArrowDown');
      const speed = await focusNow();
      assert(/^2x/.test(speed.name), `the arrow keys in the speed menu went to "${speed.name}"`);
      await press('Escape');
      const back = await ev(() => document.activeElement === document.querySelector('.speed-label') && !document.querySelector('.speed-menu').classList.contains('show'));
      assert(back, 'closing the speed menu did not give the focus back to its button');
      await go('.mk-btn');
      if (!(await ev(() => window.app.mapKey.isOpen))) await press('Enter');
      await go('.mk-x');
      await press('Escape');
      await expect('map key hidden', 'Map key');
      await press('Enter');
      await go('button[aria-label="Settings"]');
      await press('Enter', 'Tab', 'Escape');
      await expect('Settings closed', 'Settings');
      await press('m', 'n', '4', 'Tab');
      await go('.tool-panel input[type=range]');
      await press('Escape');
      await expect('from the tool panel to the map', 'map', (s) => s.tool === 'addFood' && s.sel);
      await press('Escape');
      await expect('tool put away', 'map', (s) => s.tool === 'inspect' && s.sel);
      await press('Enter', 'Tab', 'Tab', 'Escape');
      await expect('from the creature panel to the map', 'map', (s) => s.sel && s.tab === 'inspector');
      await press('Escape');
      await expect('deselected', 'map', (s) => !s.sel);
      return steps.length + ' steps';
    });

    await check('once a menu or a page has closed, Space is for time again, whether a click or Enter had opened it; Enter opens it once more, and Space does when Space had opened it', async () => {
      await fresh('eden', 12345, 40);
      const view = page.viewportSize();
      const now = (box) => ev((box) => ({ open: (document.querySelector(box)?.getClientRects().length ?? 0) > 0, runs: window.app.running }), box);
      const places = [
        ['button[aria-label="Go back in time"]', '.back-menu'],
        ['.speed-label', '.speed-menu'],
        ['.layers-btn', '.layers-menu'],
        ['.mk-btn', '.map-key'],
        ['.exp-btn', '.start'],
        ['button[aria-label="Settings"]', '.drawer.show'],
        ['button[aria-label="Help"]', '.modal[aria-label="Help"]'],
        ['.rail-open', '.rail.open'], // the list of tools, on a narrow map
      ];
      try {
        for (const [button, box] of places) {
          if (button === '.rail-open') await page.setViewportSize({ width: 560, height: 700 });
          if ((await now(box)).open) await press('Escape'); // the map key opens by itself
          for (const how of button === '.speed-label' ? ['a click', 'Enter', 'Space'] : ['a click', 'Enter']) {
            if (how === 'a click') await page.locator(button).click();
            else {
              await go('.play-btn');
              await go(button);
              await press(how);
            }
            assert((await now(box)).open, `${button}: ${how} did not open it`);
            await press('Escape');
            assert(!(await now(box)).open, `${button}: Escape did not close it after ${how}`);
            const held = await ev((button) => document.activeElement === document.querySelector(button), button);
            assert(held === (how !== 'a click'), `${button}: after ${how} and Escape the focus is on "${(await focusNow()).name}"`);
            await press('Space');
            const then = await now(box);
            assert(how === 'Space' ? then.open && !then.runs : !then.open && then.runs, `${button}: ${how}, Escape, Space: ${JSON.stringify(then)}`);
            if (how !== 'Space') await press('Space');
            if (how === 'Enter') {
              await press('Enter');
              assert((await now(box)).open, `${button}: Enter did not open it once more`);
            }
            if (how !== 'a click') await press('Escape');
            assert(!(await now(box)).open && !(await now(box)).runs, `${button}: left open, or time runs`);
          }
        }
      } finally {
        await page.setViewportSize(view);
        await ev(() => window.app.setPaused(true));
      }
      return `${places.length} places`;
    });

    await check('after Feed and heal, Show on map, Kill, a stopped comparison, Undo and a notice the focus has a place', async () => {
      await fresh('eden', 12345, 40);
      await go('canvas.world');
      const act = (n) => `.pane-inspector .insp-btns .insp-btn >> nth=${n}`;
      const kill = '.pane-inspector .insp-end .insp-btn';
      const out = [];
      for (const [what, sel] of [['Feed and heal', act(1)], ['Show on map', act(2)], ['Kill this creature', kill]]) {
        await press('n', 'Enter');
        const name = (await focusNow()).name;
        assert(name === (await page.locator('.pane-inspector .insp-name').textContent()), `Enter on the map put the focus on "${name}", not on the creature's name`);
        await go(sel);
        await press('Enter');
        await ev(() => window.clearTimeout(window.app.toaster.timer)); // the notice stays, however slow the machine is
        const f = await focusNow();
        assert(f.name === 'map' && f.ring, `after ${what} the focus is on "${f.name}"`);
        out.push(what);
      }
      await go('.toast-act');
      await press('Enter'); // Undo in the notice about the kill
      assert((await focusNow()).name === 'map', `after Undo in the notice: "${(await focusNow()).name}"`);
      await go('.undo-btn');
      await press('Enter'); // the last thing to undo: the button switches off
      const last = await focusNow();
      assert(last.name === 'Go back in time' && last.ring, `after the last Undo: "${last.name}"`);
      await go('canvas.world');
      await ev(() => window.app.confirm('A notice.'));
      await go('.toast-x');
      await press('Enter');
      assert((await focusNow()).name === 'map', `after a notice was dismissed: "${(await focusNow()).name}"`);
      // names under "Knows" and "Family" lead on to the next creature
      await fresh('eden', 12345, 1800);
      await go('canvas.world');
      const id = await ev(() => window.app.sim.state.agents.filter((a) => a.alive && a.offspring > 0)[0]?.id);
      await ev((id) => window.app.select(id), id);
      await go('.pane-inspector .insp-person');
      const next = (await focusNow()).name;
      await press('Enter');
      const f = await focusNow();
      assert(f.name === next && (await page.locator('.pane-inspector .insp-name').textContent()) === next, `the name "${next}" led to "${f.name}"`);
      return out.join(', ');
    });

    await check('V, C, E and M go to the tabs of the side panel and to the map; there the arrow keys scroll and Space still pauses', async () => {
      await fresh('eden', 12345, 40);
      await ev(() => window.app.showSide(false));
      await go('canvas.world');
      const r = [];
      for (const [k, tab] of [['v', 'stats'], ['c', 'inspector'], ['e', 'events']]) {
        await press(k);
        const s = await ev(() => ({ tab: window.app.tab, at: document.activeElement.id, side: window.__ui.visible(document.querySelector('.side')) }));
        assert(s.tab === tab && s.at === `pane-${tab}` && s.side, `${k}: ${JSON.stringify(s)}`);
        r.push(k.toUpperCase());
      }
      await press('v');
      const y = await ev(() => window.app.camera.y);
      const paused = await ev(() => window.app.running);
      await press('ArrowDown', 'ArrowDown', ' ');
      const s = await ev(() => ({ y: window.app.camera.y, top: document.querySelector('.pane-stats').scrollTop, run: window.app.running }));
      assert(s.top === 80 && s.y === y && s.run !== paused, `scrolled ${s.top} of 80 px, map ${y} to ${s.y}, running ${paused} to ${s.run}`);
      await press('m');
      assert((await focusNow()).name === 'map', 'M did not go to the map');
      return r.join(', ');
    });

    await check('with Settings open, Tab reaches nothing that lies behind it', async () => {
      const bad = [];
      for (const side of [true, false]) {
        await fresh('eden', 12345, 0);
        await ev((side) => window.app.showSide(side), side);
        await go('button[aria-label="Settings"]');
        await press('Enter');
        const seen = [];
        for (let i = 0; i < 60; i++) {
          await page.keyboard.press('Tab');
          const f = await ev(() => {
            const a = document.activeElement;
            if (a === document.body) return null;
            const r = a.getBoundingClientRect();
            const d = document.querySelector('.drawer').getBoundingClientRect();
            const under = r.left < d.right && r.right > d.left && r.top < d.bottom && r.bottom > d.top && !a.closest('.drawer') && !a.matches('canvas');
            return { name: a.getAttribute('aria-label') ?? a.textContent.trim().slice(0, 30), under };
          });
          if (!f) break;
          seen.push(f.name);
          if (f.under) bad.push(f.name);
        }
        assert(seen.length > 6, `only ${seen.length} stops`);
        await press('Escape');
        assert(!(await ev(() => document.querySelector('[inert]'))), 'something stayed switched off after Settings closed');
      }
      assert(!bad.length, `behind Settings: ${bad.join(', ')}`);
    });

    await check('nothing stays switched off: after every way of closing Settings, a page, a menu or a question, the tabs answer the mouse', async () => {
      const { ctx, p } = await openPage(1366, 768, 'let-go', '#run=eden&seed=12345');
      const main = page;
      page = p;
      const button = (name) => page.getByRole('button', { name, exact: true });
      const esc = () => page.keyboard.press('Escape');
      const settings = () => button('Settings').click();
      const x = () => button('Close settings').click();
      const story = () => ev(() => window.app.openStory());
      const away = () => page.locator('.story-x').click();
      const size = async (width, height) => {
        await page.setViewportSize({ width, height });
        await frames(3);
      };
      const print = () => ev(() => ['beforeprint', 'afterprint'].forEach((t) => window.dispatchEvent(new Event(t))));
      const drought = () => ev(() => window.app.enqueue({ kind: 'disaster', disaster: 'drought', x: 300, y: 300, radius: 60, intensity: 0.5, duration: 60 }));
      const ways = [
        ['Settings, closed with its own button', settings, settings],
        ['Settings, closed with the x', settings, x],
        ['Settings, closed with Escape', settings, esc],
        ['Settings, closed by the key of a tab', settings, () => page.keyboard.press('v')],
        ['Settings, closed by the start screen', settings, () => ev(() => window.app.openStart()), esc],
        ['Settings, closed after a step back in time', drought, settings, () => page.keyboard.press('Control+z'), x],
        ['Settings, closed after a new world came', settings, () => ev(() => window.app.startScenario(window.app.scenarios[1], { seed: 5, quiet: true })), x],
        ['Settings, closed in a smaller window', settings, () => size(820, 700), x, () => size(1366, 768)],
        ['Settings, closed in a larger window', () => size(820, 700), settings, () => size(1366, 768), esc],
        ['Settings, closed after printing', settings, print, x],
        ['a page opened from Settings', settings, story, esc, x],
        ['the story, closed with the x', story, away],
        ['the story, closed with Escape after printing', story, print, esc],
        ['the story, closed in a smaller window', story, () => size(820, 700), away, () => size(1366, 768)],
        ['the story, closed after a new world came', story, () => ev(() => window.app.startScenario(window.app.scenarios[0], { seed: 6, quiet: true })), away],
        ['the picture of this moment', () => button('Take a picture of this moment').click(), away],
        ['the life of a creature', () => ev(() => (window.app.select(window.app.sim.state.agents[0].id), window.app.setTab('inspector'))), () => page.locator('.insp-more', { hasText: 'Its life on one page' }).click(), esc],
        ['a chart, enlarged', () => ev(() => window.app.setTab('stats')), () => button('Enlarge: Population').click(), esc],
        ['Help, closed with the x', () => page.keyboard.press('h'), () => page.getByRole('dialog', { name: 'Help' }).getByRole('button', { name: 'Close', exact: true }).click()],
        ['Help, closed with Escape', () => page.keyboard.press('h'), esc],
        ['the start screen', () => ev(() => window.app.openStart()), esc],
        ['Layers', () => page.locator('.layers-btn').click(), esc],
        ['the speeds', () => page.locator('.speed-label').click(), esc],
        ['the way back in time', () => button('Go back in time').click(), esc],
        ['Settings, closed after the button of a notice went back to the world before', drought, () => ev(async () => {
          for (let i = 0; i < 60; i++) window.app.sim.step();
          await window.app.keepNow();
          window.app.startScenario(window.app.scenarios[1], { seed: 5 });
        }), settings, () => page.locator('.toasts .toast-act').first().click(), x],
        ['a question', () => ev(() => {
          window.app.sim.step();
          window.app.keepNow = () => Promise.resolve(false); // as in a private window: then it asks first
          void window.app.confirmReplace('Load this world?', 'Load it');
        }), () => page.locator('.modal.confirm button').first().click()],
      ];
      const bad = [];
      let n = 0;
      try {
        for (const [what, ...steps] of ways) {
          try {
            for (const step of steps) {
              await step();
              await frames(2);
            }
            const off = await ev(() => [...document.querySelectorAll('[inert]')].map((e) => e.id || e.className));
            const tab = page.locator('.side [role=tab][aria-selected=false]').nth(n++ % 3);
            const id = await tab.getAttribute('id');
            const b = await tab.boundingBox();
            await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
            const on = await ev((id) => document.getElementById(id).getAttribute('aria-selected') === 'true', id);
            if (off.length || !on) bad.push(`${what}: switched off "${off.join('", "')}", ${id} ${on ? 'answers' : 'is dead'}`);
          } catch (e) {
            bad.push(`${what}: ${String(e.message).split('\n')[0]}`);
          }
        }
      } finally {
        page = main;
        await ctx.close();
      }
      assert(!bad.length, bad.join(' | '));
      return `${ways.length} ways`;
    });

    await check('the focus ring belongs to the keyboard: none at load, none for a mouse user who presses Space, and Enter then presses no hidden control', async () => {
      const { ctx, p } = await openPage(1280, 800, 'ring');
      const ring = (sel) => p.evaluate((sel) => document.activeElement.matches(sel) && getComputedStyle(document.activeElement).outlineStyle !== 'none', sel);
      const load = await ring('.st-item');
      await p.keyboard.press('ArrowDown');
      const key = await ring('.st-item');
      // a question keeps its keys from the rest of the page, but not its ring
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => !window.app.startOpen);
      await p.mouse.click(500, 400);
      await p.evaluate(() => {
        window.app.sim.step();
        window.app.keepNow = async () => false; // a browser that cannot keep the run: then a link or a file asks first
        void window.app.confirmReplace('Load this world?', 'Load it');
      });
      await p.waitForSelector('.modal.confirm');
      const before = await ring('.confirm .btn');
      await p.keyboard.press('Tab');
      const after = await ring('.confirm .btn');
      await ctx.close();
      assert(!load && key, `ring at load ${load}, after an arrow key ${key}`);
      assert(!before && after, `in a question: ring before a key ${before}, after Tab ${after}`);
      await fresh('eden', 12345, 0);
      const c = await ev(() => window.__ui.canvasRect());
      await page.mouse.click(c.x + c.w * 0.5, c.y + c.h * 0.5);
      await press(' ', 'w', ' ');
      const mouse = await focusNow();
      assert(mouse.name === 'map' && !mouse.ring, `after a click and Space: "${mouse.name}", ring ${mouse.ring}`);
      await go('button[aria-label="Faster"]');
      await page.locator('.layers-btn').click();
      const idx = await ev(() => window.app.speedIdx);
      await press('Enter');
      assert((await ev(() => window.app.speedIdx)) === idx, 'Enter pressed a button that had lost its ring');
      await press('Escape');
    });

    /** Everything the hidden live regions say while `run` goes on (and shortly after). */
    const heard = async (run, wait = 600) => {
      await ev(() => {
        window.__heard = [];
        window.__ear?.disconnect();
        window.__ear = new MutationObserver((list) => {
          for (const el of new Set(list.map((m) => (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('[aria-live], [role=status], [role=alert]')))) {
            const t = el?.textContent.trim();
            if (t && el.getAttribute('aria-live') !== 'off') window.__heard.push(t); // (a region that is off says nothing)
          }
        });
        window.__ear.observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await run();
      await sleep(wait);
      return ev(() => (window.__ear.disconnect(), window.__heard));
    };

    await check('pause, play, speed, a kill, Undo and going back are each said once, briefly; the speed button says its value and the map says what it is', async () => {
      await fresh('eden', 12345, 40);
      await go('canvas.world');
      const said = [];
      const once = async (keys, want) => {
        const h = await heard(() => press(...keys));
        assert(h.length === 1 && want.test(h[0]), `${keys.join(', ')}: heard ${JSON.stringify(h)}, expected ${want} once`);
        said.push(h[0]);
      };
      await once([' '], /^Playing\.$/);
      await once([' '], /^Paused\.$/);
      await once(['.'], /^Paused, day 1, \d\d:\d\d\.$/);
      await once(['>', '>', '>'], /^Speed 8x\.$/);
      const name = await page.locator('.speed-label').getAttribute('aria-label');
      assert(name === 'Speed: 8x', `the speed button is called "${name}"`);
      await press('9', 'n');
      await sleep(200);
      await once(['Shift+Enter'], /^Killed \S+\.$/);
      await once(['Control+z'], /^Undone: [A-Z]\S+ is alive again\. It is day 1, \d\d:\d\d again\.$/);
      await press('Escape', 'Escape', 'n');
      await sleep(200);
      await once(['f'], /^Following [A-Z]\S+\.$/);
      await once(['f'], /^No longer following\.$/);
      await ev(() => window.app.toggleBackMenu(true));
      await frames(2);
      await go('.tl-range');
      await once(['Home', 'Enter'], /^You are on day 1 again, \d\d:\d\d\. What you do now starts a new branch; Back to my world returns to day 1, \d\d:\d\d\.$/);
      const map = await ev(() => {
        const c = document.querySelector('canvas.world');
        return [c.getAttribute('role'), c.getAttribute('aria-roledescription'), c.getAttribute('aria-label'), document.getElementById(c.getAttribute('aria-describedby')).textContent.length > 40].join();
      });
      assert(map === 'application,map,The world,true', `the map: ${map}`);
      return said.join(' ');
    });

    await check('a search among the events says once what it leaves, and an event says that its place is shown on the map', async () => {
      await fresh('two-civs', 12345, 400);
      await go('canvas.world');
      await press('e');
      await go('.ev-search');
      const found = await heard(() => page.keyboard.type('war'), 1500);
      assert(found.length === 1 && /^(Showing \d+ of \d+ events\.|Nothing )/.test(found[0]), `after typing: ${JSON.stringify(found)}`);
      await press('Escape');
      await sleep(900);
      await go('button.ev-where');
      const shown = await heard(() => press('Enter'));
      assert(shown.length === 1 && shown[0] === 'Shown on the map.', `after Enter on the button of an event's place: ${JSON.stringify(shown)}`);
      return found[0];
    });

    await check('a held key toggles once; Alt combinations are left to the browser; a digit between press and release of the mouse waits', async () => {
      await fresh('eden', 12345, 40);
      await go('canvas.world');
      const now = () => ev(() => JSON.stringify([window.app.running, window.app.followId !== -1, window.app.view.overlay, window.app.helpOpen, window.app.tool.id, window.app.tab, window.app.view.selectedId]));
      const hold = async (key) => {
        for (let i = 0; i < 12; i++) await page.keyboard.down(key);
        await page.keyboard.up(key);
        await frames(2);
      };
      await hold(' ');
      assert(await ev(() => window.app.running), 'Space held down did not end in playing');
      await hold(' ');
      await press('n');
      await hold('f');
      assert(await ev(() => window.app.followId !== -1), 'F held down did not end in following');
      const layer = await ev(() => window.app.view.overlay);
      await press('o');
      const one = await ev(() => window.app.view.overlay);
      await press('Shift+O');
      await hold('o');
      const held = await ev(() => window.app.view.overlay);
      assert(one !== layer && held === one, `O held down went from "${layer}" to "${held}", one press to "${one}"`);
      const before = await now();
      for (const k of ['f', 'h', 'n', 'o', 'v', 'c', 'e', 'm', '8']) await press(`Alt+${k}`);
      assert((await now()) === before, `Alt combinations changed ${before} to ${await now()}`);
      await press('1');
      const c = await ev(() => window.__ui.canvasRect());
      await page.mouse.move(c.x + c.w * 0.5, c.y + c.h * 0.5);
      await page.mouse.down();
      await press('8');
      await page.mouse.up();
      const r = await ev(() => ({ tool: window.app.tool.id, log: window.app.sim.state.interventionLog.length }));
      assert(r.tool === 'inspect' && r.log === 0, `a click with a digit in the middle: ${JSON.stringify(r)}`);
    });

    await check('Settings stays open beside the map: a click on the map uses the tool, and closing a notice closes only the notice; an open menu takes the click', async () => {
      await fresh('eden', 12345, 40);
      await page.keyboard.press('2');
      await page.locator('button[aria-label="Settings"]').click();
      const c = await ev(() => window.__ui.canvasRect());
      const at = [c.x + c.w * 0.55, c.y + c.h * 0.5];
      const state = () => ev(() => ({ open: window.app.drawer.isOpen, pop: window.app.sim.population, notice: Boolean(document.querySelector('.toast')) }));
      const a = await state();
      await page.mouse.click(...at);
      await frames(3);
      const b = await state();
      assert(b.open && b.pop > a.pop, `after a click on the map: ${JSON.stringify(b)}, before ${JSON.stringify(a)}`);
      await ev(() => window.app.confirm('A notice.', { timeout: 20000 }));
      await page.locator('.toast-x').click();
      await frames(2);
      const d = await state();
      assert(d.open && !d.notice, `after closing the notice: ${JSON.stringify(d)}`);
      await page.locator('.drawer-head button').click();
      await page.locator('.layers-btn').click();
      await page.mouse.click(...at);
      await frames(3);
      const e = await state();
      assert(e.pop === d.pop && !(await ev(() => window.app.layers.isOpen)), `a click beside the open Layers menu: ${JSON.stringify(e)}`);
      await page.keyboard.press('Escape');
    });

    await check('the Follow button says Stop following; Kill is the last button of the page, in red; small targets are at least 24 px; control outlines reach 3:1', async () => {
      await fresh('eden', 12345, 1800);
      const id = await ev(() => window.app.sim.state.agents.filter((a) => a.alive && a.offspring > 0)[0]?.id);
      await ev((id) => window.app.showAgent(id, false), id);
      await frames(3);
      const row = () => ev(() => [...document.querySelectorAll('.pane-inspector .insp-btns .insp-btn')].filter((b) => window.__ui.visible(b)).map((b) => ({ t: b.textContent, on: b.getAttribute('aria-pressed'), x: b.getBoundingClientRect().left, r: b.getBoundingClientRect().right, y: b.getBoundingClientRect().top, h: b.getBoundingClientRect().height })));
      const off = await row();
      await go('.pane-inspector .insp-btns .insp-btn');
      await press('Enter');
      const on = await row();
      assert(off[0].t === 'Follow' && off[0].on === 'false' && on[0].t === 'Stop following' && on[0].on === 'true', `${off[0].t} (${off[0].on}), then ${on[0].t} (${on[0].on})`);
      assert(on.every((b, i) => b.x === off[i].x && b.y === off[i].y), `the buttons moved: ${JSON.stringify(on)}`);
      await press('Enter');
      assert(await ev(() => window.app.followId === -1), 'Stop following went on following');
      const kill = await ev(() => {
        const all = [...document.querySelectorAll('.pane-inspector button, .pane-inspector summary')].filter((b) => window.__ui.visible(b));
        const k = all.at(-1);
        const near = all.at(-2).getBoundingClientRect(); // what stands before it: the name of the last fold
        const [r, g, b] = getComputedStyle(k).color.match(/[\d.]+/g).map(Number);
        return { t: k.textContent, gap: k.getBoundingClientRect().top - near.bottom, h: k.getBoundingClientRect().height, red: r > g + 40 && r > b + 40 };
      });
      assert(off.map((b) => b.t).join() === 'Follow,Feed and heal,Show on map' && off[1].h === off[0].h, `buttons ${JSON.stringify(off)}`);
      assert(kill.t === 'Kill this creature' && kill.gap >= 24 && kill.h >= 24 && kill.red, JSON.stringify(kill));
      // (a name in a sentence of the life story is as high as its line)
      const small = await ev(() => [...document.querySelectorAll('.pane-inspector button:not(.insp-story .insp-person)')].filter((b) => window.__ui.visible(b) && b.getBoundingClientRect().height < 24).map((b) => b.textContent));
      assert(!small.length, `lower than 24 px: ${small.join(', ')}`);
      await page.locator('button[aria-label="Settings"]').click();
      await frames(2);
      const faint = await ev(() => {
        const lum = (c) => {
          const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ground = (e) => {
          for (let p = e.parentElement; p; p = p.parentElement) {
            const c = getComputedStyle(p).backgroundColor;
            if (!/, 0\)$|transparent/.test(c)) return c;
          }
          return 'rgb(0, 0, 0)';
        };
        const out = [];
        for (const e of document.querySelectorAll('.drawer .box, .drawer .text, .drawer .select, .tool-panel .select, .st-list + * .box')) {
          const [a, b] = [lum(getComputedStyle(e).borderTopColor), lum(ground(e))];
          const k = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          if (k < 3) out.push(`${e.className} ${k.toFixed(2)}`);
        }
        return out;
      });
      assert(!faint.length, `outlines under 3:1: ${[...new Set(faint)].join(', ')}`);
      await page.keyboard.press('Escape');
    });

    await check('the mouse takes the circle back as soon as it moves over the map', async () => {
      await page.keyboard.press('4');
      const c = await ev(() => window.__ui.canvasRect());
      await page.mouse.move(c.x + c.w * 0.7, c.y + c.h * 0.6);
      await page.mouse.move(c.x + c.w * 0.7 + 5, c.y + c.h * 0.6);
      await frames(3);
      const r = await ev(() => ({ b: window.app.view.brush && window.app.camera.worldToScreen(window.app.view.brush.x, window.app.view.brush.y), how: document.querySelector('.tool-panel .tp-how').textContent }));
      assert(r.b && Math.abs(r.b.x - (c.w * 0.7 + 5)) < 2 && Math.abs(r.b.y - c.h * 0.6) < 2, `circle at ${JSON.stringify(r.b)}`);
      assert(/^Click or drag/.test(r.how), `the panel still says "${r.how}"`);
      await page.keyboard.press('Escape');
    });
  });

  // =================================================================== Agent tab
  await section('agent tab', async () => {
    await fresh('eden', 12345, 1500);
    await check('with nothing selected it lists all creatures: records first, then the oldest; a name, a state and an order are answered', async () => {
      await ev(() => window.app.select(-1));
      await setTab('Creature');
      await sleep(200);
      const want = await ev(() => {
        const s = window.app.sim;
        const by = (f) => s.state.agents.reduce((p, a) => (f(a) > f(p) ? a : p)).name;
        return { n: s.state.agents.length, oldest: by((a) => a.age), hungry: s.state.agents.filter((a) => a.food <= 0.65 * a.traits.maxFood).length, name: s.state.agents[7].name };
      });
      const list = () => ev(() => ({ hint: document.querySelector('.find .find-note')?.textContent, count: document.querySelector('.find .find-count span').textContent, first: document.querySelector('.find ul[aria-label="Creatures"] .find-name')?.textContent, rows: document.querySelectorAll('.find ul[aria-label="Creatures"] li').length, records: [...document.querySelectorAll('.find-records .find-label')].filter((e) => window.__ui.visible(e)).map((e) => e.textContent) }));
      // (the list is written with the panels, a few times a second)
      await page.waitForFunction((n) => document.querySelector('.find .find-count span')?.textContent === `${n} creatures.`, want.n, { timeout: 3000 }).catch(() => {});
      const all = await list();
      assert(all.hint === 'Click one on the map, press N, or look for one here.' && all.count === `${want.n} creatures.` && all.first === want.oldest && all.rows === Math.min(50, want.n) && all.records[0] === 'Longest life', JSON.stringify(all));
      await page.locator('.find select[aria-label="Which creatures"]').selectOption('hungry');
      const hungry = await list();
      assert(new RegExp(`^(${want.hungry}|No) hungry creatures?\\.$`).test(hungry.count) && !hungry.records.length, JSON.stringify(hungry));
      await page.locator('.find-link', { hasText: 'Show everyone' }).click();
      await page.locator('.find-text').fill(want.name.slice(0, 3).toLowerCase());
      const named = await list();
      assert(named.first?.toLowerCase().startsWith(want.name.slice(0, 3).toLowerCase()) && named.rows < all.rows, JSON.stringify(named));
      return `${all.count} ${hungry.count} ${named.count}`;
    });
    await check('the list by keyboard: down into it, Enter opens a creature, "Find another" comes back to its row, and "Back to" leaves it', async () => {
      await page.locator('.find-text').fill('');
      await page.locator('.find-text').press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      const at = () => ev(() => ({ text: document.activeElement.querySelector('.find-name')?.textContent ?? document.activeElement.textContent, cls: document.activeElement.className, sel: window.app.view.selectedId }));
      const row = await at();
      await page.keyboard.press('Enter');
      await sleep(200);
      const met = await at();
      await page.locator('.insp-find').press('Enter');
      await sleep(200);
      const again = await at();
      await page.locator('.find-back').press('Enter');
      await sleep(200);
      const back = await at();
      assert(/find-item/.test(row.cls) && met.text === row.text && met.cls === 'insp-name' && met.sel !== -1, JSON.stringify([row, met]));
      assert(again.text === row.text && /find-item/.test(again.cls) && back.text === row.text && back.cls === 'insp-name', JSON.stringify([again, back]));
      return row.text;
    });
    const fam = await ev(() => {
      const sim = window.app.sim;
      const a = sim.state.agents.find((x) => x.children.some((c) => sim.getAgent(c))) || sim.state.agents.find((x) => x.relationships.some((r) => sim.getAgent(r.id)));
      return a && { id: a.id, name: a.name, x: a.x, y: a.y };
    });
    await check('a selected agent: name, tribe, age, what it is doing, needs, life story and family; why and genes are folded', async () => {
      assert(fam, 'no agent with living relatives');
      await page.keyboard.press('1');
      await ev((id) => window.app.select(id), fam.id);
      await frames(3);
      await sleep(150);
      const st = await ev(() => {
        const q = (s) => document.querySelector(`.pane-inspector ${s}`);
        const vis = (s) => [...document.querySelectorAll(`.pane-inspector ${s}`)].filter((e) => window.__ui.visible(e));
        return {
          name: q('.insp-name')?.textContent,
          badge: q('.insp-badge')?.hidden,
          tribe: q('.insp-tribe')?.textContent,
          meta: q('.insp-meta-2')?.textContent ?? '',
          doing: q('.insp-doing')?.textContent ?? '',
          needs: vis('.insp-needs .insp-meter').map((m) => m.querySelector('.insp-meter-label').textContent),
          utils: document.querySelectorAll('.pane-inspector .insp-util').length,
          story: vis('.insp-story li').map((x) => [x.firstChild.textContent, x.lastChild.textContent]),
          star: q('.insp-fav')?.getAttribute('aria-pressed'),
          genes: document.querySelectorAll('.pane-inspector .insp-trait').length,
          heads: vis('.insp-h').map((x) => x.textContent),
          folds: [...document.querySelectorAll('.pane-inspector summary.insp-sec-title')].map((x) => x.textContent),
          btns: vis('.insp-btn').map((b) => b.textContent),
        };
      });
      assert(st.name === fam.name && st.badge === true, `name ${st.name}, dead badge hidden ${st.badge}`);
      assert(st.tribe && /(\d+ days?|less than a day) old/.test(st.meta) && /generation \d+/.test(st.meta), `tribe "${st.tribe}", "${st.meta}"`);
      assert(/^[A-Z].*\.$/.test(st.doing), `doing "${st.doing}"`);
      assert(['Health', 'Hunger', 'Energy', 'Carrying'].every((n) => st.needs.includes(n)), `needs ${st.needs}`);
      assert(st.utils >= 2 && st.genes === 12, `${st.utils} options, ${st.genes} genes`);
      assert(st.heads.join(',') === 'Now,Life story,Family', `sections ${st.heads}`);
      assert(st.folds.join(',') === 'Why it does this,Friends and enemies,Genes,Skills and lifetime', `folds ${st.folds}`);
      assert(st.btns.join(',') === 'Follow,Feed and heal,Show on map,Kill this creature' && st.star === 'false', `buttons ${st.btns}, star ${st.star}`);
      // from birth on: the first line has its day, and every line is a sentence without raw ticks
      assert(/^Day \d+$/.test(st.story[0]?.[0]) && /^(Born to|Here when|Came into|Arrived)/.test(st.story[0][1]), `first line ${st.story[0]}`);
      for (const [, line] of st.story) assert(/^[A-Z].*\.$/.test(line) && !/generation|virulence|experimenter/.test(line), `line "${line}"`);
      return `${st.name}, ${st.tribe}: ${st.doing} ${st.story[0].join(': ')}`;
    });
    await check('clicking a relative selects it and shows it on the map', async () => {
      const target = await ev(() => {
        const btns = [...document.querySelectorAll('.pane-inspector button.insp-person')].filter((b) => window.__ui.visible(b) && !b.classList.contains('insp-dead'));
        return btns.length ? btns[0].textContent : null;
      });
      assert(target, 'no visible living relative link');
      await ev(() => window.__ui.centre(10, 10, 1));
      await page.locator('.pane-inspector button.insp-person:not(.insp-dead)').filter({ hasText: exact(target) }).first().click();
      await sleep(600);
      await frames(2);
      const st = await ev(() => {
        const a = window.app.sim.getAgent(window.app.view.selectedId);
        return { sel: window.app.view.selectedId, name: document.querySelector('.pane-inspector .insp-name')?.textContent, d: a ? Math.hypot(a.x - window.app.camera.x, a.y - window.app.camera.y) : -1, z: window.app.camera.targetZoom };
      });
      assert(st.sel !== fam.id && st.sel !== -1, `selection ${st.sel}`);
      assert(st.name === target, `Creature tab shows ${st.name}, clicked ${target}`);
      assert(st.d >= 0 && st.d < 6 && st.z >= 3 - 1e-9, `camera ${st.d.toFixed(1)} units away at zoom ${st.z}`);
      return `${target}`;
    });
    await check('Follow keeps the camera on the agent', async () => {
      await page.locator('.pane-inspector .insp-btn', { hasText: exact('Follow') }).click();
      const st = await ev(() => ({ f: window.app.followId, s: window.app.view.selectedId }));
      assert(st.f === st.s && st.f !== -1, JSON.stringify(st));
      await ev(() => window.app.stopFollow());
    });
    await check('Show on map moves the camera to the agent without following', async () => {
      await ev(() => window.__ui.centre(10, 10, 1));
      await page.locator('.pane-inspector .insp-btn', { hasText: exact('Show on map') }).click();
      await sleep(600);
      const st = await ev(() => {
        const a = window.app.sim.getAgent(window.app.view.selectedId);
        return { d: Math.hypot(a.x - window.app.camera.x, a.y - window.app.camera.y), z: window.app.camera.targetZoom, f: window.app.followId };
      });
      assert(st.d < 6 && st.z >= 3 - 1e-9 && st.f === -1, JSON.stringify(st));
    });
    await check('Feed and heal (bless) feeds and heals it', async () => {
      const before = await ev(() => {
        const a = window.app.sim.getAgent(window.app.view.selectedId);
        a.food = a.traits.maxFood * 0.3; // make the effect observable
        a.health = a.traits.maxHealth * 0.5;
        return { food: a.food, hp: a.health, t: window.app.sim.tick };
      });
      await page.locator('.pane-inspector .insp-btn', { hasText: exact('Feed and heal') }).click();
      const said = await ev(() => document.querySelector('.toasts .toast-msg')?.textContent); // it goes by itself after some seconds
      await waitTick(before.t + 1);
      const r = await ev(() => {
        const a = window.app.sim.getAgent(window.app.view.selectedId);
        return { food: a.food, max: a.traits.maxFood, hp: a.health, maxHp: a.traits.maxHealth };
      });
      assert(r.food > before.food && r.food >= r.max * 0.97 && r.hp >= r.maxHp * 0.97, JSON.stringify(r));
      await sleep(300);
      const meter = await page.locator('.pane-inspector .insp-m-health .insp-meter-val').textContent();
      assert(meter === `${Math.round(r.hp)} of ${Math.round(r.maxHp)}`, `health meter "${meter}"`);
      const last = await ev(() => [...document.querySelectorAll('.pane-inspector .insp-story .insp-by-you')].at(-1)?.textContent);
      assert(/^\S+ is healed(, fed and (rested|cured)|, fed, rested and cured| and fed)\. Before: health 50%, hunger 70%/.test(said) && /Healed(,| and) fed.* by you/.test(last), `"${said}", life story "${last}"`);
      return said;
    });
    await check('Kill (smite) kills it; the tab tells the death and its whole story, and goes on with a living child, who takes over the star', async () => {
      const t0 = await tick();
      const id = await ev((id) => {
        window.app.select(id);
        return id;
      }, fam.id);
      await frames(3);
      await page.locator('.pane-inspector .insp-fav').click();
      const lines = await page.locator('.pane-inspector .insp-story li').allTextContents();
      await page.locator('.pane-inspector .insp-btn', { hasText: exact('Kill this creature') }).focus();
      await page.keyboard.press('Enter');
      await waitTick(t0 + 1);
      await sleep(400);
      const st = await ev(
        (id) => ({
          alive: !!window.app.sim.getAgent(id),
          badge: document.querySelector('.pane-inspector .insp-badge')?.hidden === false ? document.querySelector('.pane-inspector .insp-badge').textContent : '',
          banner: document.querySelector('.pane-inspector .insp-death')?.textContent,
          btns: [...document.querySelectorAll('.pane-inspector .insp-btn')].filter((b) => window.__ui.visible(b)).map((b) => b.textContent),
          now: window.__ui.visible(document.querySelector('.pane-inspector .insp-doing')),
          lines: [...document.querySelectorAll('.pane-inspector .insp-story li')].map((l) => l.textContent),
          fav: window.app.sim.state.favorites,
        }),
        id,
      );
      assert(!st.alive && st.badge === 'Dead' && /^Killed by you on day \d+, .* old\.$/.test(st.banner ?? '') && !st.now, JSON.stringify(st));
      assert(st.lines.length === lines.length + 1 && st.lines[0] === lines[0] && /Killed by you, .* old\.$/.test(st.lines.at(-1)), `story before ${JSON.stringify(lines)}, after ${JSON.stringify(st.lines)}`);
      assert(st.btns.length === 1 && /^Go on with /.test(st.btns[0]) && st.fav?.join() === String(id), `buttons ${st.btns}, favorites ${st.fav}`);
      await page.locator('.pane-inspector .insp-btn', { hasText: 'Go on with' }).press('Enter');
      await sleep(300);
      const next = await ev(() => ({ name: document.querySelector('.pane-inspector .insp-name').textContent, sel: window.app.view.selectedId, follow: window.app.followId, star: document.querySelector('.pane-inspector .insp-fav').getAttribute('aria-pressed'), parents: window.app.sim.getAgent(window.app.view.selectedId)?.parents }));
      assert(st.btns[0] === `Go on with ${next.name}` && next.parents?.includes(id) && next.follow === next.sel && next.star === 'true', JSON.stringify(next));
      await ev(() => window.app.stopFollow());
      return `${st.banner} ${st.btns[0]}`;
    });
    await check('why, friends, genes and skills fold and unfold', async () => {
      const n = await page.locator('.pane-inspector summary.insp-sec-title').count();
      for (let i = 0; i < n; i++) {
        const sum = page.locator('.pane-inspector summary.insp-sec-title').nth(i);
        const open0 = await sum.evaluate((s) => s.parentElement.open);
        await sum.click();
        const open1 = await sum.evaluate((s) => s.parentElement.open);
        await sum.click();
        assert(open1 === !open0, `section ${i} did not toggle`);
      }
      return `${n} folds`;
    });
  });

  // =================================================================== Overview tab
  await section('overview tab', async () => {
    await fresh('two-civs', 12345, 2400);
    await setTab('Overview');
    await sleep(1100); // the sentences refresh about once a second
    await check('a few plain sentences say what is happening now', async () => {
      const st = await ev(() => ({ lines: [...document.querySelectorAll('.pane-stats .an-now-text p')].map((p) => p.textContent), n: window.app.sim.state.agents.length, head: document.querySelector('.pane-stats .an-now .an-h')?.textContent }));
      assert(st.head === 'Now' && st.lines.length >= 3 && st.lines.length <= 6, `${st.lines.length} sentences under "${st.head}"`);
      assert(st.lines[0].includes(st.n.toLocaleString('en-US')), `first sentence "${st.lines[0]}" vs ${st.n} agents`);
      for (const l of st.lines) assert(/^[A-Z0-9].*[.!?]$/.test(l) && !/[\u2012-\u2015]/.test(l), `sentence "${l}"`);
      return st.lines.join(' ');
    });
    await check('who needs help: the last line of Now counts them, and a click goes to the one worst off', async () => {
      const numbers = async () => {
        const line = await page.locator('.pane-stats .an-now .needs').textContent();
        const of = (need) => Number(new RegExp(`([\\d,]+) (?:creatures? )?(?:is|are) ${need}`).exec(line)?.[1].replace(/,/g, '') ?? 0);
        return { line, starving: of('starving'), hurt: of('badly hurt') };
      };
      const was = await numbers();
      const want = await ev(() => {
        const s = window.app.sim;
        const a = s.state.agents.find((x) => x.age > x.traits.maturityAge && x.age < 0.7 * x.traits.longevity && x.food > 0.4 * x.traits.maxFood);
        a.food = 0;
        a.health = 0.02 * a.traits.maxHealth;
        return { id: a.id, name: a.name, n: s.state.agents.filter((x) => x.food <= 0.2 * x.traits.maxFood).length };
      });
      // the line follows after a second, plus up to a quarter of a second between two looks at the panels
      let now = was;
      for (let i = 0; i < 50 && now.starving !== want.n; i++) {
        await sleep(100);
        now = await numbers();
      }
      const { line } = now;
      // each number stands for itself: whoever is starving and badly hurt counts in both, so the second one never shrinks
      assert(/^Who needs help: \d.*\.$/.test(line) && now.starving === want.n && now.starving === was.starving + 1 && now.hurt >= was.hurt, `"${line}" for ${want.n} starving, before "${was.line}"`);
      await page.locator('.pane-stats .needs-go').first().click();
      await sleep(600);
      const st = await ev(() => ({ sel: window.app.view.selectedId, name: document.querySelector('.pane-inspector .insp-name')?.textContent, tab: document.querySelector('.tab.on')?.textContent }));
      assert(st.sel === want.id && st.name === want.name, `${JSON.stringify(st)}, not ${want.name}`);
      await ev(() => window.app.select(-1));
      await setTab('Overview');
      return line;
    });
    await check('the Overview is short: now, its story, the population, the tribes; the rest folded, and the folds remember', async () => {
      const parts = () =>
        ev(() => [...document.querySelector('.pane-stats').children].filter((e) => window.__ui.visible(e)).map((e) => ({ name: (e.querySelector('.an-h, summary, button').firstChild.textContent ?? '').trim() || e.querySelector('button').textContent, open: e.open ?? null })));
      const st = (await parts()).filter((p) => p.name !== 'Did it matter?');
      const names = st.map((p) => p.name).join(', ');
      assert(names === "Now, Population, Tribes, How they're changing, Would it happen again?, Key numbers, More charts, Download", names);
      assert(st.slice(4, 7).every((p) => p.open === false), JSON.stringify(st)); // the evolution opens by itself when a change is clear
      const now = await ev(() => [...document.querySelectorAll('.pane-stats .an-now .an-block-body > *')].filter((e) => window.__ui.visible(e)).map((e) => e.className));
      assert(now[now.length - 1].includes('story-open-btn'), `the button for the story does not stand under "Now": ${now.join(', ')}`);
      // the keyboard opens a fold, and it is still open in the next world and after the page was loaded again
      const key = page.locator('.pane-stats .an-key-fold > summary');
      await key.focus();
      await page.keyboard.press('Enter');
      assert((await ev(() => localStorage['al:fold:key-numbers'])) === '1' && (await parts()).find((p) => p.name === 'Key numbers').open, 'the fold does not remember that it was opened');
      const dl = page.locator('.pane-stats').getByRole('button', { name: 'Download', exact: true });
      assert((await dl.getAttribute('aria-expanded')) === 'false' && !(await page.locator('#an-files').isVisible()), 'the files are open at first');
      await dl.click();
      const files = await page.locator('#an-files button').allTextContents();
      assert((await dl.getAttribute('aria-expanded')) === 'true' && files.join() === 'Time series CSV,Creatures CSV,Settings and actions CSV,Charts PNG', files.join());
      return names;
    });
    await check('key numbers: a label, a value and a trend line each', async () => {
      const st = await ev(() => [...document.querySelectorAll('.pane-stats .an-key')].map((k) => ({ l: k.querySelector('.an-key-label').textContent, v: k.querySelector('.an-key-value').textContent, spark: window.__ui.canvasStats(k.querySelector('canvas.an-spark')).opaque })));
      const rows = await ev(() => [...document.querySelectorAll('.pane-stats .an-key')].filter((k) => window.__ui.visible(k)).map((k) => k.querySelector('.an-key-label').textContent));
      const want = ['Population', 'Births, last day', 'Deaths, last day', 'Tribes', 'Highest generation', 'Infected', 'Food'];
      assert(st.map((k) => k.l).join('|') === want.join('|'), `labels ${st.map((k) => k.l).join(', ')}`);
      // "Infected" is there while someone is ill or was in the days the trend line covers
      const ill = await ev(() => window.app.sim.state.agents.some((a) => a.alive && a.infection) || window.app.sim.state.stats.samples.slice(-300).some((x) => x.infected > 0));
      assert(rows.join('|') === want.filter((l) => ill || l !== 'Infected').join('|'), `shown ${rows.join(', ')}, illness ${ill}`);
      const n = await pop();
      const popRow = st[0];
      assert(Number(popRow.v.replace(/,/g, '')) === n, `population ${popRow.v} vs ${n}`);
      const tribes = await ev(() => window.app.sim.state.tribes.filter((t) => t.extinctTick === -1 && t.members > 0).length);
      assert(Number(st[3].v) === tribes, `tribes ${st[3].v} vs ${tribes}`);
      assert(/^(\d{1,2}%|100%|over 100%)$/.test(st[6].v), `food "${st[6].v}"`);
      const drawn = st.filter((k) => k.spark > 0.003).length;
      assert(drawn >= 5, `${drawn} of ${rows.length} trend lines drawn`);
      return st.map((k) => `${k.l} ${k.v}`).join(', ');
    });
    await check('one population chart', async () => {
      const r = await ev(() => {
        const blocks = [...document.querySelectorAll('.pane-stats > .an-block')];
        const b = blocks.find((x) => x.querySelector('.an-h')?.textContent === 'Population');
        const c = b?.querySelector('canvas.an-chart-base');
        return { found: !!c, opaque: c ? window.__ui.canvasStats(c).opaque : 0, outside: [...document.querySelectorAll('.pane-stats canvas.an-chart-base')].filter((x) => !x.closest('.an-more')).length };
      });
      assert(r.found && r.opaque > 0.02 && r.outside === 1, JSON.stringify(r));
    });
    await check('tribes list: colour, name, members, food and relations in words', async () => {
      const st = await ev(() => ({
        rows: [...document.querySelectorAll('.pane-stats .an-tribe')].map((r) => ({ name: r.querySelector('.an-tribe-name').textContent, n: r.querySelector('.an-tribe-n').textContent, rel: r.querySelector('.an-tribe-rel').innerText, sw: r.querySelector('.an-sw').style.backgroundColor })),
        living: window.app.sim.state.tribes.filter((t) => t.extinctTick === -1 && t.members > 0).length,
      }));
      assert(st.rows.length === Math.min(8, st.living) && st.rows.length >= 2, `${st.rows.length} rows for ${st.living} tribes`);
      for (const r of st.rows) {
        assert(/^[\d,]+ members?, [\d,]+ food$/.test(r.n), `"${r.n}"`);
        assert(/^(My tribe\. )?Holds (\d+%|under 1%|none) of the land\. (At war with|On bad terms with|Allied with|At peace|The only tribe)/.test(r.rel), `land and relations "${r.rel}"`);
        assert(r.sw.startsWith('rgb'), `swatch ${r.sw}`);
      }
      assert(st.rows.some((r) => /At war with/.test(r.rel)), 'no tribe is at war in Two Civilizations');
      return st.rows.map((r) => `${r.name}: ${r.rel}`).join('; ');
    });
    await check('clicking a tribe opens its page and moves the camera to its camp', async () => {
      const name = await page.locator('.pane-stats .an-tribe .an-tribe-name').nth(1).textContent();
      await ev(() => window.__ui.centre(10, 10, 1));
      await page.locator('.pane-stats .an-tribe').nth(1).click();
      await sleep(600);
      const st = await ev((name) => {
        const t = window.app.sim.state.tribes.find((x) => x.name === name);
        const at = window.__ui.screenOf(t.homeX, t.homeY);
        const m = document.querySelector('canvas.world').getBoundingClientRect();
        // near the edge of the world the camera stops early, or half the map would be empty: the camp is well in view then
        const well = at.x > m.left + m.width * 0.2 && at.x < m.right - m.width * 0.2 && at.y > m.top + m.height * 0.2 && at.y < m.bottom - m.height * 0.2;
        return { d: Math.hypot(t.homeX - window.app.camera.x, t.homeY - window.app.camera.y), z: window.app.camera.zoom, well };
      }, name);
      assert(st.d < 3 || (st.well && st.d < 90), `camera ${st.d.toFixed(1)} units from the camp of ${name}`);
      const page1 = await tribePage();
      assert(page1.tab === 'Tribe' && page1.name === name, `page of ${page1.name} under ${page1.tab}`);
      await setTab('Overview');
      return name;
    });
    await check('More charts unfolds the detailed charts, all drawn', async () => {
      const more = page.locator('.pane-stats details.an-more');
      assert(!(await more.evaluate((d) => d.open)), 'More charts is open by default');
      await page.locator('.pane-stats summary.an-more-title').click();
      const n = await page.locator('.pane-stats details.an-sec').count();
      for (let i = 0; i < n; i++) {
        const d = page.locator('.pane-stats details.an-sec').nth(i);
        if (!(await d.evaluate((x) => x.open))) await d.locator('summary').click();
      }
      await frames(4);
      await sleep(200);
      const r = await ev(() => [...document.querySelectorAll('.pane-stats .an-more canvas.an-chart-base')].filter((c) => window.__ui.visible(c)).map((c) => window.__ui.canvasStats(c).opaque));
      const drawn = r.filter((o) => o > 0.02).length;
      assert(r.length >= 10 && drawn >= r.length - 1, `${drawn} of ${r.length} visible charts have content`);
      return `${drawn} of ${r.length} charts drawn in ${n} sections`;
    });
    for (const label of ['20 days', '5 days', '1 day', 'All']) {
      await check(`time range ${label}`, async () => {
        const b = page.locator('.pane-stats .an-toolbar .an-seg', { hasText: exact(label) });
        await b.click();
        await frames(2);
        // the choice stands above the population chart, too, and every copy shows the same one
        const st = await ev(() => [...document.querySelectorAll('.pane-stats .an-segs')].map((g) => [...g.querySelectorAll('.an-seg[aria-pressed=true]')].map((x) => x.textContent).join('+')));
        assert(st.length === 2 && st.every((x) => x === label), JSON.stringify(st));
      });
    }
    await check('every chart over time names its first and last day and at least three moments', async () => {
      const charts = await ev(async () => {
        // the labels are drawn on a canvas: note what is written there while the charts draw anew
        const P = CanvasRenderingContext2D.prototype;
        const { fillText } = P;
        const got = new Map();
        P.fillText = function (t, ...at) {
          got.set(this.canvas, [...(got.get(this.canvas) ?? []), String(t)]);
          return fillText.call(this, t, ...at);
        };
        const pane = document.querySelector('.pane-stats');
        try {
          for (const w of ['99.5%', '']) {
            got.clear();
            pane.style.width = w;
            await new Promise((r) => setTimeout(r, 150));
          }
        } finally {
          P.fillText = fillText;
        }
        return [...got].filter(([c]) => c.isConnected && c.classList.contains('an-chart-base')).map(([c, t]) => ({ name: c.parentElement.getAttribute('aria-label').split('.')[0], t: t.filter((x) => /^(Day [\d,]+|\d\d:\d\d)$/.test(x)) }));
      });
      const last = (await page.locator('.clock-text').textContent()).match(/^Day \d+(,\d{3})*/)[0];
      const timed = charts.filter((c) => c.t.length);
      assert(timed.length >= 8, `labels found on ${timed.length} of ${charts.length} charts`);
      for (const c of timed) assert(c.t.length >= 3 && c.t.includes('Day 1') && c.t.some((x) => x === last), `${c.name}: ${c.t.join(', ')} (now ${last})`);
      return `${timed.length} charts: ${timed[0].t.join(', ')}`;
    });
    await check('Enlarge: one chart large over the map with its marks, readout and time range; Escape leads back', async () => {
      const fig = page.locator('.pane-stats .an-fig').first();
      const small = await fig.locator('.an-chart').boundingBox();
      const btn = fig.getByRole('button', { name: 'Enlarge: Population' });
      await btn.focus();
      await page.keyboard.press('Enter');
      await sleep(250);
      const dialog = page.getByRole('dialog', { name: 'Population' });
      const chart = dialog.locator('.an-chart');
      let tip = '';
      let large;
      try {
        large = await chart.boundingBox();
        assert(large.width > small.width * 3 && large.height > small.height * 3, `${small.width}x${small.height} became ${large.width}x${large.height}`);
        assert(await ev(() => document.activeElement.classList.contains('an-chart')), 'the chart does not have the focus');
        await page.keyboard.press('ArrowLeft');
        tip = await dialog.locator('.an-tip').innerText();
        assert(/^Day \d+, \d\d:\d\d\s+Population\s+\d+/.test(tip), `readout "${tip}"`);
        assert(await dialog.locator('.an-mkey').isVisible(), 'the key to the marks is missing');
        const label = await chart.getAttribute('aria-label');
        await dialog.getByRole('button', { name: '1 day' }).click();
        await sleep(150);
        assert((await chart.getAttribute('aria-label')) !== label, 'the time range changes nothing');
        // the focus stays inside, and no shortcut of the map acts behind the view
        for (let i = 0; i < 9; i++) {
          await page.keyboard.press('Tab');
          assert(await ev(() => !!document.activeElement.closest('.an-big')), `Tab ${i + 1} leaves the view`);
        }
        const tool = await ev(() => window.app.tool.id);
        await page.keyboard.press('5');
        assert((await ev(() => window.app.tool.id)) === tool, 'a number key picked a tool behind the view');
        await dialog.getByRole('button', { name: 'All' }).click();
      } finally {
        await page.keyboard.press('Escape');
      }
      await sleep(150);
      const back = await fig.locator('.an-chart').boundingBox();
      assert((await dialog.count()) === 0 && Math.round(back.width) === Math.round(small.width) && Math.round(back.height) === Math.round(small.height), `back at ${back.width}x${back.height}`);
      assert(await btn.evaluate((b) => document.activeElement === b), 'the focus does not go back to Enlarge');
      return `${Math.round(small.width)}x${Math.round(small.height)} to ${Math.round(large.width)}x${Math.round(large.height)}, "${tip.replace(/\s+/g, ' ')}"`;
    });
    await check('the files: a picture of one chart and of all, large and on white, and the settings and actions', async () => {
      const save = async (b) => {
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), b.click()]);
        return { name: dl.suggestedFilename(), data: readFileSync(await dl.path()) };
      };
      /** Width, height, and whether the corner is white. */
      const png = (buf) =>
        ev(async (b64) => {
          const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
          const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
          c.drawImage(img, 0, 0);
          return { w: img.width, h: img.height, corner: [...c.getImageData(3, 3, 1, 1).data].join() };
        }, buf.toString('base64'));
      const pane = page.locator('.pane-stats');
      const one = await save(pane.getByRole('button', { name: 'Save as a picture: Births and deaths' }));
      if (!(await page.locator('#an-files').isVisible())) await pane.getByRole('button', { name: 'Download', exact: true }).click();
      const all = await save(pane.getByRole('button', { name: 'Charts PNG' }));
      const [a, b] = [await png(one.data), await png(all.data)];
      assert(/_births-and-deaths\.png$/.test(one.name) && a.w >= 1200 && a.h > 700 && a.corner === '255,255,255,255', `${one.name}: ${JSON.stringify(a)}`);
      assert(/_charts\.png$/.test(all.name) && b.w >= 1200 && b.h > a.h * 2 && b.corner === '255,255,255,255', `${all.name}: ${JSON.stringify(b)}`);
      const run = await save(pane.getByRole('button', { name: 'Settings and actions CSV' }));
      const text = run.data.toString('utf8');
      assert(/^row,tick,day,/.test(text) && text.includes('Two Civilizations') && text.includes('link that starts it') && text.includes('"{""foodRegen"":'), `${run.name}: ${text.slice(0, 200)}`);
      return `${one.name} ${a.w}x${a.h}, ${all.name} ${b.w}x${b.h}, ${run.name}`;
    });
    await check('every gene chip and gene cell selects its gene', async () => {
      const names = await page.locator('.pane-stats .an-chips .an-chip').allTextContents();
      assert(names.length === 12, `${names.length} gene chips`);
      for (let i = 0; i < names.length; i++) {
        await page.locator('.pane-stats .an-chips .an-chip').nth(i).click();
        const st = await ev(
          (i) => ({
            desc: document.querySelector('.pane-stats .an-gene-desc').textContent,
            pressed: document.querySelectorAll('.pane-stats .an-chips .an-chip')[i].getAttribute('aria-pressed'),
            cell: document.querySelectorAll('.pane-stats .an-multi-cell')[i].classList.contains('an-on'),
          }),
          i,
        );
        assert(st.desc.startsWith(names[i]) && st.pressed === 'true' && st.cell, `${names[i]}: ${JSON.stringify(st)}`);
      }
      await page.locator('.pane-stats .an-multi-cell').nth(4).click();
      const d = await page.locator('.pane-stats .an-gene-desc').textContent();
      assert(d.startsWith(names[4]), `gene cell selects ${d}`);
      return names.join(', ');
    });
    await check('every chart section folds and unfolds', async () => {
      const n = await page.locator('.pane-stats summary.an-sec-title').count();
      for (let i = 0; i < n; i++) {
        const sum = page.locator('.pane-stats summary.an-sec-title').nth(i);
        await sum.click();
        const closed = await sum.evaluate((s) => !s.parentElement.open);
        await sum.click();
        const open = await sum.evaluate((s) => s.parentElement.open);
        assert(closed && open, `section ${i} did not toggle`);
      }
      await frames(3);
      const blank = await ev(() => [...document.querySelectorAll('.pane-stats .an-more canvas.an-chart-base')].filter((c) => window.__ui.visible(c) && window.__ui.canvasStats(c).opaque < 0.02).length);
      assert(blank <= 1, `${blank} charts blank after re-opening their sections`);
      return `${n} sections`;
    });
    await check('hovering a chart shows a tooltip', async () => {
      const chart = page.locator('.pane-stats .an-chart').first();
      await chart.scrollIntoViewIfNeeded();
      const box = await chart.boundingBox();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
      await frames(2);
      const tip = page.locator('.pane-stats .an-tip').first();
      assert(await tip.isVisible(), 'no tooltip');
      const text = await tip.textContent();
      await page.mouse.move(700, 20);
      return text.slice(0, 60);
    });
    await check('marks on the time axis: named in the readout, a click lists the events and shows the place', async () => {
      const chart = page.locator('.pane-stats .an-chart').first();
      const list = page.locator('.pane-stats .an-ml');
      await chart.scrollIntoViewIfNeeded();
      const box = await chart.boundingBox();
      const y = box.y + box.height - 26; // the lane between the plot and the day labels
      let x = 0;
      for (let i = 34; i < box.width - 4 && !x; i += 8) {
        await page.mouse.move(box.x + i, y);
        await frames(1);
        if (await chart.locator('canvas.an-on-mark').count()) x = box.x + i;
      }
      assert(x > 0, 'no mark on the axis after four days of Two Civilizations');
      const tip = await page.locator('.pane-stats .an-tip').first().textContent();
      assert(/[a-z]{3}.*Click to see where\.$/.test(tip), `readout "${tip}"`);
      await ev(() => window.__ui.centre(10, 10, 1));
      await page.mouse.click(x, y);
      await sleep(600);
      const st = await ev(() => ({ rows: [...document.querySelectorAll('.pane-stats .an-ml-r')].map((r) => r.textContent), on: document.querySelectorAll('.an-ml-r[aria-current]').length, cam: [window.app.camera.x, window.app.camera.y], live: [...document.querySelectorAll('.pane-stats .sr-only')].map((e) => e.textContent).join(' ') }));
      assert(st.rows.length >= 1 && st.on === 1 && Math.hypot(st.cam[0] - 10, st.cam[1] - 10) > 20 && st.live.includes('Shown on the map.'), JSON.stringify(st));
      // the same without a mouse, and back
      await list.getByRole('button', { name: 'Close' }).click();
      await chart.focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      assert((await list.count()) === 1 && (await ev(() => !!document.activeElement.closest('.an-ml'))), 'Enter on a mark does not lead to the list');
      await page.keyboard.press('Escape');
      assert((await list.count()) === 0 && (await ev(() => document.activeElement.classList.contains('an-chart'))), 'Escape does not lead back to the chart');
      await page.keyboard.press('Escape');
      return tip.slice(0, 90);
    });
    await page.locator('.pane-stats summary.an-more-title').click(); // fold "More charts" again
    await check('in the first hours births and deaths show as counts so far', async () => {
      await fresh('eden', 12345, 40);
      await setTab('Overview');
      await sleep(400);
      const st = await ev(() => [...document.querySelectorAll('.pane-stats .an-key')].slice(1, 3).map((k) => k.querySelector('.an-key-value').textContent));
      const births = await ev(() => window.app.sim.state.stats.totals.births);
      assert(/^[\d,]+ so far$/.test(st[0]) && /^[\d,]+ so far$/.test(st[1]) && Number(st[0].replace(/\D/g, '')) === births, `${st.join(', ')} (births ${births})`);
      return st.join(', ');
    });
    const evolution = () =>
      ev(() => ({
        text: document.querySelector('.pane-stats .an-evo-text').textContent,
        named: document.querySelectorAll('.pane-stats .an-evo-text .an-evo-link').length,
        rows: [...document.querySelectorAll('.pane-stats .an-evo-table tbody tr')].map((r) => [...r.children].map((c) => c.textContent)),
        button: document.querySelector('.pane-stats .an-evo-actions button').textContent,
        layer: window.app.view.overlay,
      }));
    await check("How they're changing: the numbers behind the sentence, and a button that colors the map and stops again", async () => {
      await fresh('eden', 12345, 700);
      await ev(() => {
        for (const a of window.app.sim.state.agents) a.genes[0] = Math.min(1, a.genes[0] + 0.3);
        window.app.sim.run(31);
      });
      await sleep(1100);
      assert(await ev(() => document.querySelector('.pane-stats .an-evo').open), 'the fold does not open by itself when a change is clear');
      await page.locator('.pane-stats .an-evo-numbers summary').click();
      const st = await evolution();
      assert(/^Since day 1, creatures are \d+% faster/.test(st.text), `headline "${st.text}"`);
      assert(st.rows.length === 12 && st.rows[0][0] === 'Speed' && st.rows[11][0] === 'Color marker', JSON.stringify(st.rows));
      assert(/^\+\d+ \(\d\.\d SD\)$/.test(st.rows[0][3]) && st.rows.every((r) => /^up to \d+$/.test(r[4])), JSON.stringify(st.rows));
      // the sentence names (or counts) exactly the rows that moved by more than chance could move them
      const clear = st.rows.filter((r) => r[0] !== 'Color marker' && Math.abs(parseInt(r[3], 10)) > Number(r[4].slice(6))).length;
      const others = st.text.match(/ (One|\d+) other traits? ha/)?.[1].replace('One', '1') ?? 0;
      assert(clear === st.named + Number(others), `${clear} rows are larger than chance, the sentence has ${st.named} and ${others} more: ${st.text}`);
      await page.locator('.pane-stats .an-evo-actions button').first().focus();
      await page.keyboard.press('Enter');
      const on = await evolution();
      assert(on.layer === 'gene' && on.button === 'Stop coloring the map by speed', JSON.stringify(on));
      await page.keyboard.press('Enter'); // the button keeps the focus
      const off = await evolution();
      assert(off.layer === 'none' && off.button === 'Color the map by speed', JSON.stringify(off));
      return `${st.text} ${st.rows[0].join(', ')}`;
    });
    await check('when everyone has died the Overview says so in every part', async () => {
      await ev(() => {
        for (const a of [...window.app.sim.state.agents]) window.app.sim.killAgent(a, 'removed');
        window.app.sim.run(31);
      });
      await sleep(1100);
      const st = await ev(() => ({ now: [...document.querySelectorAll('.pane-stats .an-now-text p')].map((p) => p.textContent), evo: document.querySelector('.pane-stats .an-evo-text').textContent, page: document.querySelector('.pane-stats').innerText }));
      assert(st.now[0] === 'No creatures are alive.' && /^The last [\d,]+ were removed by you on day \d+\.$/.test(st.now[1]), st.now.join(' '));
      assert(/^Everyone has died/.test(st.evo) && st.page.includes('No tribes are left.') && !/NaN|undefined/.test(st.page), st.evo);
      return st.now.join(' ');
    });
  });

  // =================================================================== tribe page
  await section('tribe page', async () => {
    await fresh('two-civs', 12345, 1300);
    await check('names in the event log open the page of a tribe or a creature, and the row still shows the place', async () => {
      await setTab('Events');
      await sleep(320);
      const name = await page.locator('.ev-msg .name-link[data-who^="t"]').first().textContent();
      await page.locator('.ev-msg .name-link[data-who^="t"]').first().click();
      const a = await tribePage();
      assert(a.tab === 'Tribe' && a.name === name, `clicked ${name}, page of ${a.name} under ${a.tab}`);
      await setTab('Events');
      const who = await ev(() => {
        const b = document.querySelector('.ev-msg .name-link[data-who^="a"]');
        b?.click();
        return b ? { id: Number(b.dataset.who.slice(1)), name: b.textContent } : null;
      });
      assert(who && (await ev(() => window.app.view.selectedId)) === who.id, `no creature opened (${JSON.stringify(who)})`);
      assert((await page.locator('.pane-inspector .insp-name').textContent()) === who.name, 'the Creature tab shows somebody else');
      await setTab('Events');
      await ev(() => window.__ui.centre(5, 5, 2));
      await page.locator('.ev-jump .ev-time').first().click();
      await sleep(600);
      assert(await ev(() => Math.hypot(window.app.camera.x - 5, window.app.camera.y - 5) > 20), 'a click on the row does not move the map');
      return `${name}, ${who.name}`;
    });
    await check('by keyboard: Enter on a name opens the page and goes to its heading', async () => {
      await page.locator('.ev-msg .name-link[data-who^="t"]').first().focus();
      await page.keyboard.press('Enter');
      await sleep(150);
      const st = await ev(() => ({ on: document.activeElement.classList.contains('tri-name'), name: document.activeElement.textContent }));
      assert(st.on, `focus on "${st.name}"`);
      return st.name;
    });
    await check('the page: whole sentences, numbers that match the world, and every part has its heading', async () => {
      const st = await ev(() => {
        const s = window.app.sim;
        const root = document.querySelector('.tri-page');
        const t = s.state.tribes.find((x) => x.name === root.querySelector('.tri-name').textContent);
        return { n: s.state.agents.filter((a) => a.alive && a.tribeId === t.id).length, text: [...root.querySelectorAll('.tri-text p')].map((p) => p.textContent), heads: [...root.querySelectorAll('.insp-h')].filter((h) => window.__ui.visible(h)).map((h) => h.textContent) };
      });
      for (const l of st.text) assert(/^[A-Z0-9].*\.$/.test(l) && !/[\u2012-\u2015!]|NaN|undefined/.test(l), `sentence "${l}"`);
      assert(st.text[0].startsWith(`A tribe of ${st.n}`), `"${st.text[0]}" but ${st.n} members`);
      assert(st.heads[0] === 'How they are doing' && st.heads.includes('What they die of') && st.heads.includes('Friends and enemies') && st.heads.includes('Notable members'), st.heads.join(', '));
      return st.text[0];
    });
    await check('a click on a tribe\'s name on the map opens its page', async () => {
      const spot = await ev(() => {
        window.app.fitWorld();
        return new Promise((r) => setTimeout(() => {
          const s = window.app.renderer.campLabels.spots.filter((x) => x.over).pop();
          const box = window.app.canvas.getBoundingClientRect();
          r(s && { id: s.id, x: box.left + (s.x0 + s.x1) / 2, y: box.top + (s.y0 + s.y1) / 2 });
        }, 700));
      });
      assert(spot, 'no name on the map');
      await page.mouse.click(spot.x, spot.y);
      await sleep(200);
      const a = await tribePage();
      const want = await ev((id) => window.app.sim.getTribe(id).name, spot.id);
      assert(a.name === want, `clicked ${want}, page of ${a.name}`);
      return want;
    });
    await check('All tribes lists every tribe on record, and a tribe that is gone keeps its page', async () => {
      await ev(() => {
        const s = window.app.sim;
        const t = s.state.tribes[1];
        for (const a of s.state.agents.filter((x) => x.alive && x.tribeId === t.id)) s.killAgent(a, 'disease');
        for (let i = 0; i < 60; i++) s.step();
      });
      await page.locator('.tri-back').click();
      await sleep(320);
      const st = await ev(() => ({ rows: document.querySelectorAll('.tri-index button.tri-row').length, all: window.app.sim.state.tribes.length, name: window.app.sim.state.tribes[1].name }));
      assert(st.rows === st.all, `${st.rows} rows for ${st.all} tribes`);
      await page.locator('.tri-index button.tri-row', { hasText: st.name }).click();
      await sleep(150);
      const text = await page.locator('.tri-lead').textContent();
      assert(/died out on day \d+\./.test(text) && /disease/.test(text), `"${text}"`);
      return text;
    });
  });

  // =================================================================== my tribe
  await section('my tribe', async () => {
    const LINE = '.mt-line:not(.gl-line)'; // the line about a goal looks the same and stands above it
    const mine = () =>
      ev((line) => {
        const s = window.app.sim.state;
        const n = s.agents.filter((a) => a.alive && a.tribeId === s.myTribe).length;
        const vis = (q) => window.__ui.visible(document.querySelector(q));
        return { id: s.myTribe, n, line: vis(line) ? window.__ui.text(`${line} .mt-text`).replace(/\u00a0/g, ' ') : '', chip: vis('.mt-chip') ? window.__ui.text('.mt-chip-n') : '', label: document.querySelector('.mt-chip').getAttribute('aria-label') };
      }, LINE);
    /** Kill members through the simulation, as anything in the world would, and let `ticks` pass in the app. */
    const lose = async (keep, ticks = 35) => {
      await ev((keep) => {
        const { sim } = window.app;
        const list = sim.state.agents.filter((a) => a.alive && a.tribeId === sim.state.myTribe);
        for (const a of list.slice(keep)) sim.enqueue({ kind: 'killAgent', id: a.id });
      }, keep);
      await stepN(ticks);
    };
    const notices = () => ev(() => window.__toastLog.filter((t) => t.text.startsWith('My tribe')).map((t) => t.text));
    await fresh('two-civs', 12345, 40);
    await setTab('Overview');
    let name = '';
    const button = page.locator('.tri-page .mt-flag'); // there is one, on the tribe's page
    await check('the button on a tribe\'s page makes it the user\'s, with the keyboard, and the list says so in words', async () => {
      const row = page.locator('.pane-stats .an-tribe-row').nth(1);
      name = await row.locator('.an-tribe-name').textContent();
      const before = await mine();
      assert(before.id === undefined && !before.line && !before.chip, JSON.stringify(before));
      const bar = () => ev(() => ['.exp-btn', '.play-btn', '.pop-text', '.topbar [aria-label="Settings"]'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().left)).join(' ') + (window.__ui.visible(document.querySelector('.exp-kicker')) ? ' Experiments' : ''));
      const stood = await bar();
      await row.locator('.an-tribe').click();
      assert((await button.textContent()) === 'Make this my tribe' && (await page.locator('.mt-flag').count()) === 1, `${await page.locator('.mt-flag').count()} buttons`);
      await button.focus();
      await page.keyboard.press('Enter');
      await frames(3);
      assert((await button.textContent()) === 'My tribe' && (await button.getAttribute('aria-pressed')) === 'true' && (await button.evaluate((b) => b === document.activeElement)), 'the button is not pressed or lost the focus');
      await setTab('Overview');
      const st = await mine();
      assert(new RegExp(`^My tribe: ${name}, ${st.n} members, (1st|2nd) of 2`).test(st.line), `"${st.line}" for ${st.n} members`);
      assert(new RegExp(`^${st.n}, (1st|2nd) of 2$`).test(st.chip) && st.label.startsWith(`My tribe: ${name}, ${st.n} members`), `"${st.chip}", "${st.label}"`);
      assert(/^\s*My tribe\. /.test(await row.locator('.an-tribe-rel').innerText()), 'the row does not say it in words');
      const stands = await bar();
      assert(stood === stands, `the top bar moved: ${stood}, then ${stands}`);
      return st.line;
    });
    await check('with the panel closed the top bar still shows it, and a click leads to its camp', async () => {
      await ev(() => { window.app.showSide(false); window.__ui.centre(10, 10, 1); });
      await page.locator('.mt-chip').click();
      await sleep(700);
      const d = await ev(() => {
        const t = window.app.sim.getTribe(window.app.sim.state.myTribe);
        return Math.hypot(t.homeX - window.app.camera.x, t.homeY - window.app.camera.y);
      });
      await ev(() => window.app.showSide(true));
      assert(d < 3, `camera ${d.toFixed(1)} units from its camp`);
    });
    await check('undo keeps it', async () => {
      const id = (await mine()).id;
      const r = await ev(async () => {
        const a = window.app;
        a.enqueue({ kind: 'addFood', x: 400, y: 400, radius: 40, amount: 20 });
        await window.__ui.frames(3);
        a.undo();
        await window.__ui.frames(3);
        return a.sim.state.myTribe;
      });
      assert(r === id, `tribe ${r} after undo, ${id} before`);
      return `tribe ${id}`;
    });
    await check('a loss, its last members and its end are told once each, with the cause', async () => {
      await ev(() => { window.app.toaster.clear(); window.app.lastEventToast = -Infinity; window.app.stepOnce(); });
      const n0 = (await notices()).length;
      const { n } = await mine();
      await lose(Math.floor(n / 2));
      await waitFor((k) => window.__toastLog.filter((t) => t.text.startsWith('My tribe')).length > k, n0, 4000);
      await lose(3);
      await waitFor((k) => window.__toastLog.filter((t) => t.text.startsWith('My tribe')).length > k + 1, n0, 14_000);
      await page.locator('.toasts .toast-x').first().click();
      await lose(0, 65);
      await waitFor((k) => window.__toastLog.filter((t) => t.text.startsWith('My tribe')).length > k + 2, n0, 14_000);
      const told = (await notices()).slice(n0);
      assert(new RegExp(`^My tribeThe ${name} fell from \\d+ to \\d+ members within a day: \\d+ were killed by you`).test(told[0]), told[0]);
      assert(/^My tribeOnly 3 of the .+ are left\. The last 24 they lost were all killed by you\./.test(told[1]), told[1]);
      assert(new RegExp(`^My tribeThe ${name} are gone: .*killed by you\\.`).test(told[2]), told[2]);
      assert(told.every((t) => /Take me there$/.test(t)), told.join(' | '));
      await stepN(65);
      await sleep(9000);
      const all = await ev(() => window.__toastLog.slice(-6).map((t) => t.text));
      assert((await notices()).length === n0 + 3 && all.filter((t) => t.includes('are gone') || t.includes('died out')).length === 1, `told again: ${all.join(' | ')}`);
      return told[2];
    });
    await check('gone, it stays on top with the cause until the user lets go of it', async () => {
      await setTab('Overview');
      const st = await mine();
      assert(/, gone since day 1: .*killed by you\.$/.test(st.line) && st.chip === 'gone', JSON.stringify(st));
      await page.locator(`${LINE} .mt-x`).click();
      await frames(2);
      const after = await mine();
      assert(after.id === undefined && !after.line && !after.chip, JSON.stringify(after));
      return st.line;
    });
    await check('a tribe the user places is theirs, in one line, and one click takes that back', async () => {
      await fresh('eden', 12345, 20);
      await ev(() => { window.app.setTool('spawn'); window.app.toaster.clear(); });
      const spot = await ev(() => window.__ui.findTerrain(window.__ui.TERRAIN.Grass, 6, undefined, undefined, 90));
      await clickWorld(spot.x, spot.y, { zoom: 1.2 });
      await waitFor(() => /are your tribe now\./.test(window.__ui.text('.toasts .toast')), null, 4000);
      const st = await mine();
      const size = await ev(() => window.app.designer.count); // as the checks of the tools left it
      assert(st.id !== undefined && st.n === size && st.line.startsWith('My tribe: '), `${size} placed: ${JSON.stringify(st)}`);
      await page.locator('.toasts .toast button', { hasText: 'Not mine' }).click();
      await frames(2);
      assert((await mine()).id === undefined, 'still the user\'s after "Not mine"');
      await ev(() => window.app.setTool('inspect'));
      return st.line;
    });
    await check('another world starts without one', async () => {
      await setTab('Overview');
      await page.locator('.pane-stats .an-tribe').first().click();
      await button.click();
      await setTab('Overview');
      assert((await mine()).id !== undefined, 'no tribe chosen');
      await fresh('eden', 12346, 5);
      await ev(() => window.app.updatePanels(true));
      const st = await mine();
      assert(st.id === undefined && !st.line && !st.chip, JSON.stringify(st));
    });
    await check('the list of tribes gives the place that the top bar gives, shows it also beyond its end, and holds still while somebody is in it', async () => {
      const list = () => ev(() => [...document.querySelectorAll('.pane-stats .an-tribe')].map((b) => `${b.querySelector('.an-place').textContent} ${b.querySelector('.an-tribe-name').textContent}${b.querySelector('.an-mine').hidden ? '' : ', mine'}`));
      await fresh('eden', 12345, 5);
      await setTab('Overview');
      // eleven tribes, the user's the smallest of them
      await ev(() => {
        const { sim } = window.app;
        const { homeX: x, homeY: y } = sim.state.tribes[0];
        for (let k = 0; k < 8; k++) sim.enqueue({ kind: 'spawn', x, y, count: 14 - k, radius: 40, tribe: 'new', tribeName: `Audit ${k}` });
        sim.step();
        sim.state.myTribe = sim.state.tribes.find((t) => t.name === 'Audit 7').id;
        window.app.updatePanels(true);
      });
      await page.mouse.move(5, 5);
      const rows = await list();
      const top = await ev(() => window.__ui.text('.mt-chip-n'));
      assert(rows.length === 9 && /, mine$/.test(rows[8]) && rows.filter((r) => /mine/.test(r)).length === 1, rows.join(' | '));
      assert(top.endsWith(`, ${rows[8].split(' ')[0]}th of 11`), `"${rows[8]}" in the list, "${top}" at the top`);
      // the first tribe loses nearly everybody: with the keyboard in the list the numbers change, not the order
      await page.keyboard.press('Shift');
      await page.locator('.pane-stats .an-tribe').first().focus();
      await ev(() => {
        const { sim } = window.app;
        const id = sim.state.tribes.find((t) => t.name === document.querySelector('.pane-stats .an-tribe-name').textContent).id;
        sim.state.agents.filter((a) => a.alive && a.tribeId === id).slice(2).forEach((a) => (a.tribeId = -1));
        window.app.updatePanels(true);
      });
      const held = await list();
      const names = (l) => l.map((r) => r.replace(/^\d+ /, '')).join();
      assert(names(held).startsWith(names(rows)) && !held[0].startsWith('1 '), `before ${rows.join(' | ')}, then ${held.join(' | ')}`);
      await page.locator('.tab.on').focus();
      await frames(4);
      const after = await list();
      assert(after[0].startsWith('1 ') && names(after) !== names(rows), after.join(' | '));
      return `${rows[8]}; ${top}`;
    });
  });

  await section('goals', async () => {
    const goal = () =>
      ev(() => {
        const line = document.querySelector('.gl-line');
        const vis = window.__ui.visible;
        return {
          id: window.app.sim.state.goal?.id,
          won: window.app.sim.state.goal?.end?.won,
          line: vis(line) ? window.__ui.text('.gl-line .mt-text') : '',
          map: vis(document.querySelector('.gl-map')) ? window.__ui.text('.gl-map') : '',
          retry: vis(line.querySelector('.gl-again')),
          leave: line.querySelector('.mt-x').getAttribute('aria-label'),
          running: window.app.running,
          tick: window.app.sim.tick,
          seed: window.app.sim.config.seed,
        };
      });
    const ended = (how) => waitFor((how) => window.__ui.text('.gl-map.end').startsWith(`Goal ${how}`), how, 15_000);
    /** Start the experiment from the start screen: for its goal, or as free play. */
    const start = async (on) => {
      await ev(() => window.app.openStart());
      await frames(3);
      await page.locator('.st-item', { hasText: 'Survival of the Fittest' }).first().click();
      await ev(() => document.querySelector('.start').classList.add('st-more'));
      await page.locator(on ? '.st-goal-go' : '.st-start').click();
      await waitFor(() => !window.app.startOpen, null, 15_000);
      await ev(() => { window.app.setPaused(true); window.app.updatePanels(true); });
      await sleep(320); // (the label finds its place on the map when the panels are refreshed, 4 times a second)
      return goal();
    };
    /** Move the clock to the last tick before a day begins, then let time run in the app. */
    const eve = (day) =>
      ev((day) => {
        window.app.sim.state.tick = (day - 1) * 600 - 182;
        window.app.setPaused(false);
      }, day);
    await check('the list says which experiments have one, and their description offers a second button to start for it', async () => {
      await ev(() => window.app.openStart());
      await frames(3);
      const box = page.locator('.st-goal');
      const seen = {};
      for (const sc of scenarios) {
        await page.locator('.st-item', { hasText: sc.name }).first().click();
        await ev(() => document.querySelector('.start').classList.add('st-more'));
        await frames(2);
        const shown = await box.isVisible();
        const said = await ev(() => window.__ui.text('.st-item.on .st-item-goal'));
        assert(shown === /^Goal: .*\d+ /.test(said), `${sc.name}: the list says "${said}", the description ${shown ? 'offers a goal' : 'offers none'}`);
        seen[sc.name] = shown;
      }
      const n = Object.values(seen).filter(Boolean).length;
      assert(n >= 2 && n < scenarios.length && (await page.locator('.st-item').count()) === scenarios.length, JSON.stringify(seen));
      await page.locator('.st-item', { hasText: 'Survival of the Fittest' }).first().click();
      const text = await box.innerText();
      assert(/bring them through the first winter\. At least \d+ creatures/.test(text) && /do not count/.test(text) && /Start with the goal/.test(text), text);
      return text.replace(/\s+/g, ' ');
    });
    await check('started for it, a line on the map says how it stands, and one above Now says what to reach', async () => {
      await start(true);
      await setTab('Events');
      await page.locator('.gl-short').click();
      await frames(3);
      const st = await goal();
      assert(/^Goal: \d+ of 120 alive, 12 days left$/.test(st.map), JSON.stringify(st));
      assert(await ev(() => window.app.tab === 'stats'), 'the line on the map does not open the Overview');
      assert(st.id === 'winter' && /^Goal: \d+ creatures alive when spring comes on day 13\. Now there are \d+, 12 days to go\.$/.test(st.line), JSON.stringify(st));
      const above = await ev(() => document.querySelector('.gl-line').getBoundingClientRect().bottom <= document.querySelector('.an-now').getBoundingClientRect().top + 1);
      assert(above, 'the line is not above Now');
      return `${st.map} / ${st.line}`;
    });
    await check('a new world begins with an empty hand, on the Overview, and says its goal', async () => {
      await setTab('Creature');
      await page.keyboard.press('3'); // Remove creatures
      assert((await ev(() => window.app.tool.id)) === 'remove', 'the tool was not taken up');
      const said = page.waitForFunction(() => [...document.querySelectorAll('[aria-live]')].some((e) => /^Goal: At least \d+ creatures/.test(e.textContent)), null, { timeout: 8000, polling: 50 }).then(() => true, () => false);
      await start(true);
      const st = await ev(() => ({ tool: window.app.tool.id, tab: document.querySelector('.tab.on').textContent.trim() }));
      assert(st.tool === 'inspect' && st.tab === 'Overview', JSON.stringify(st));
      assert(await said, 'the goal was not said');
      await page.keyboard.press('3');
      const size = () => ev(() => window.app.settings.radius);
      const small = await size();
      for (let i = 0; i < 8; i++) await page.keyboard.press(']');
      assert((await size()) > small, 'the eraser did not grow');
      await openDrawer();
      await page.getByRole('button', { name: 'Restart', exact: true }).click();
      await frames(3);
      assert((await ev(() => window.app.tool.id)) === 'inspect', 'after Restart the tool is still in the hand');
      await page.keyboard.press('3');
      assert((await size()) === small, `the eraser is as large as in the world before: ${await size()}`);
      await page.keyboard.press('Escape');
    });
    await check('one press leaves it, one press takes it back', async () => {
      const x = page.locator('.gl-line .mt-x');
      assert((await x.getAttribute('aria-label')).startsWith('Leave the goal'), await x.getAttribute('aria-label'));
      await x.focus();
      await page.keyboard.press('Enter');
      await frames(3);
      const left = await goal();
      assert(left.id === undefined && left.line === '' && left.map === '', JSON.stringify(left));
      await page.locator('.toasts .toast button', { hasText: 'Take it back' }).click();
      await frames(3);
      const back = await goal();
      assert(back.id === 'winter' && back.line.startsWith('Goal: ') && back.map.startsWith('Goal: '), JSON.stringify(back));
    });
    await check('missed: time stops on that tick, and the map says why and offers both ways on, whatever is said after it', async () => {
      await ev(() => window.app.toaster.clear());
      const { seed } = await goal();
      await ev(() => {
        for (const a of window.app.sim.state.agents.slice(30)) window.app.sim.enqueue({ kind: 'killAgent', id: a.id });
      });
      await eve(13);
      await ended('missed');
      const st = await goal();
      assert(st.won === false && !st.running && st.tick === 12 * 600 - 179, JSON.stringify(st)); // the first tick of day 13
      assert(/^Goal missed: Spring has come/.test(st.line) && st.retry, JSON.stringify(st));
      await ev(() => window.app.enqueue({ kind: 'remove', x: 5, y: 5, radius: 10 })); // one more swipe, over empty water: its notice does not push the reason away
      await waitFor(() => /no creature/.test(window.__ui.text('.toasts .toast')), null, 5000);
      await frames(3);
      const text = (await goal()).map;
      assert(/Spring has come, but only \d+ of the \d+ it takes are alive: .*you killed \d+ creatures yourself/.test(text) && /Try again/.test(text) && /Go on without it/.test(text), text);
      await ev(() => window.app.toaster.clear());
      await page.locator('.gl-map button', { hasText: 'Go on without it' }).click();
      await waitFor((t) => window.app.sim.tick > t, st.tick, 8000);
      await ev(() => window.app.setPaused(true));
      assert((await goal()).map === '', `time went on and the map still says ${(await goal()).map}`);
      await page.locator('.gl-again').click();
      await frames(3);
      const again = await goal();
      assert(again.id === 'winter' && again.won === undefined && again.tick < 30 && again.seed === seed, `after "Try again": ${JSON.stringify(again)}`);
      return text;
    });
    await check('reached: the same, with what was reached', async () => {
      await ev(() => { window.app.restart(); window.app.setPaused(true); window.app.toaster.clear(); }); // for the same goal, whatever became of the check before
      await eve(13);
      await ended('reached');
      const st = await goal();
      assert(st.won === true && !st.running, JSON.stringify(st));
      await page.locator('.gl-line .mt-x').click();
      await frames(3);
      const after = await goal();
      assert(after.id === undefined && after.line === '' && after.map === '', JSON.stringify(after));
      return st.line;
    });
    await check('free play shows nothing about goals, also for a user who had one a moment ago', async () => {
      const had = await start(true);
      const st = await start(false);
      assert(had.id === 'winter' && had.line !== '' && had.map !== '' && st.id === undefined && st.line === '' && st.map === '', JSON.stringify({ had, st }));
      await fresh('fittest', 12345, 5);
      assert((await goal()).id === undefined, 'a world started again has a goal that nobody chose');
    });
  });

  // =================================================================== Events tab
  await section('events tab', async () => {
    await fresh('two-civs', 12345, 60);
    await check('lists events newest first', async () => {
      await setTab('Events');
      await sleep(320); // the panels refresh 4 times a second
      const st = await ev(() => ({ rows: document.querySelectorAll('.ev-row').length, events: window.app.sim.state.events.length, ids: [...document.querySelectorAll('.ev-row')].slice(0, 20).map((r) => Number(r.dataset.id)) }));
      assert(st.rows > 0 && st.rows === st.events, JSON.stringify({ rows: st.rows, events: st.events }));
      assert(st.ids.every((v, i) => i === 0 || st.ids[i - 1] > v), `not newest first: ${st.ids.join(',')}`);
      return `${st.rows} rows`;
    });
    await check('the oldest entry tells which experiment began, with how many creatures of which tribes', async () => {
      const first = await ev(() => [...document.querySelectorAll('.ev-row')].pop().querySelector('.ev-msg').textContent);
      assert(/^Experiment "Two Civilizations" started with 220 creatures in two tribes: the Verdant Foragers \(110\) and the Crimson Raiders \(110\)\.$/.test(first), first);
      return first;
    });
    const eventsShown = () => ev(() => [...document.querySelectorAll('.ev-row')].filter((r) => window.__ui.visible(r)).map((r) => Number(r.dataset.id)));
    const kind = (name) => page.locator('.ev-kinds .chip', { hasText: name });
    await check('the filter: All plus eight kinds, each with an icon, a word and its number of rows', async () => {
      const st = await ev(() => [...document.querySelectorAll('.ev-kinds .chip')].map((c) => ({ word: c.querySelector('.chip-label').textContent, n: Number(c.querySelector('.ev-n').textContent.replace(/,/g, '')), svg: !!c.querySelector('svg path, svg circle, svg rect'), tip: c.dataset.tip, name: c.textContent })));
      assert(st.map((c) => c.word).join('|') === 'All|Fights|Tribes|Births and deaths|Disasters|Disease|Evolution|World|You', st.map((c) => c.word).join('|'));
      for (const c of st) assert((c.svg || c.word === 'All') && c.tip && c.name === `${c.word} ${c.n}`, JSON.stringify(c));
      assert(st[0].n === (await ev(() => window.app.sim.state.events.length)), `All says ${st[0].n}`);
      return st.map((c) => c.name).join(', ');
    });
    await check('event rows are dated like the top-bar clock', async () => {
      await page.keyboard.press('8');
      await openTool();
      await chip('.tool-panel .rows.two', 'Abundance').click();
      const t0 = await tick();
      await page.locator('.tool-panel .tp-whole .btn').click();
      await waitTick(t0 + 1);
      await page.keyboard.press('Escape');
      await sleep(350);
      const st = await ev(() => ({ clock: document.querySelector('.clock-text').textContent, row: document.querySelector('.ev-row .ev-time')?.textContent ?? '', msg: document.querySelector('.ev-row .ev-msg')?.textContent ?? '' }));
      const clockDay = /^Day (\d+(?:,\d{3})*)\b/.exec(st.clock)?.[1];
      const rowDay = /^Day (\d+(?:,\d{3})*), \d\d:\d\d$/.exec(st.row)?.[1];
      assert(clockDay && clockDay === rowDay, `clock "${st.clock}" but the event just logged is dated "${st.row}" (${st.msg.slice(0, 40)})`);
      return `${st.row}: ${st.msg.slice(0, 50)}`;
    });
    await check('a click on a kind shows only that kind, a second click shows all again', async () => {
      const words = await ev(() => [...document.querySelectorAll('.ev-kinds .chip-label')].slice(1).map((e) => e.textContent));
      const all = await eventsShown();
      for (const w of words) {
        await kind(w).click();
        const n = Number((await kind(w).locator('.ev-n').textContent()).replace(/,/g, ''));
        const shown = await eventsShown();
        const note = await page.locator('.ev-note').textContent();
        assert(shown.length === n && (await kind(w).getAttribute('aria-checked')) === 'true' && note.startsWith(`Showing ${n} of ${all.length} event`), `${w}: ${shown.length} rows, number ${n}, "${note}"`);
        assert(n > 0 || (await page.locator('.ev-empty').isVisible()), `${w}: nothing shown and nothing said`);
        await kind(w).click();
        assert((await eventsShown()).length === all.length && !(await page.locator('.ev-note').isVisible()), `${w}: a second click does not show all`);
      }
      return `${words.length} kinds, ${all.length} events`;
    });
    await check('what you did is under You as well as under its own kind', async () => {
      // the whole-map Abundance above is a disaster and yours
      const id = await ev(() => window.app.sim.state.events.filter((e) => e.message.startsWith('You started')).pop()?.id);
      for (const w of ['You', 'Disasters']) {
        await kind(w).click();
        assert(id !== undefined && (await eventsShown()).includes(id), `not under ${w}`);
        await kind(w).click();
      }
    });
    await check('an empty kind says so in a sentence', async () => {
      const w = await ev(() => [...document.querySelectorAll('.ev-kinds .chip')].find((c) => c.querySelector('.ev-n').textContent === '0')?.querySelector('.chip-label').textContent);
      if (!w) return 'every kind has events here';
      await kind(w).click();
      const text = await page.locator('.ev-empty').textContent();
      await kind(w).click();
      assert(/^[A-Z][^.]+ (so far|since day \d+)\.$/.test(text), `"${text}"`);
      return text;
    });
    await check('the search finds a word, and Escape empties it', async () => {
      const word = await ev(() => window.app.sim.state.tribes[0].name.split(' ').pop());
      const all = (await eventsShown()).length;
      await page.locator('.ev-search').fill(word.toLowerCase());
      const st = await ev(() => [...document.querySelectorAll('.ev-row')].filter((r) => window.__ui.visible(r)).map((r) => r.querySelector('.ev-msg').textContent));
      assert(st.length > 0 && st.length < all && st.every((t) => t.toLowerCase().includes(word.toLowerCase())), `${st.length} of ${all} rows for "${word}"`);
      await page.locator('.ev-search').press('Escape');
      assert((await eventsShown()).length === all && (await page.locator('.ev-search').inputValue()) === '', 'not emptied');
      return `"${word}": ${st.length} of ${all}`;
    });
    await check('the search offers creatures and tribes above the events, dead ones too, and opens them by keyboard', async () => {
      const [dead, tribe] = await ev(() => {
        const s = window.app.sim.state;
        const l = s.lineage.find((x) => x.deathTick !== -1 && !s.lineage.some((y) => y !== x && y.name === x.name));
        const t = s.tribes.find((x) => x.extinctTick === -1);
        return [l && { id: l.id, name: l.name }, { id: t.id, name: t.name }];
      });
      const first = () => ev(() => document.querySelector('.ev-names .find-item')?.textContent);
      await page.locator('.ev-search').fill(tribe.name);
      const t = await first();
      assert(t.startsWith(`${tribe.name}, a tribe of `), `for "${tribe.name}": "${t}"`);
      if (!dead) {
        await page.locator('.ev-search').press('Escape');
        return `${t}; nobody has died`;
      }
      await page.locator('.ev-search').fill(dead.name);
      const d = await first();
      assert(d.startsWith(`${dead.name}, died `), `for "${dead.name}": "${d}"`);
      await page.locator('.ev-names .find-item').first().press('Enter');
      const st = await ev(() => ({ sel: window.app.view.selectedId, tab: window.app.tab }));
      assert(st.sel === dead.id && st.tab === 'inspector', JSON.stringify(st));
      await setTab('Events');
      await page.locator('.ev-search').press('Escape');
      assert(!(await page.locator('.ev-names').isVisible()), 'names are offered although nothing is searched for');
      return `${t}; ${d}`;
    });
    await check('the filter works by keyboard, as one stop', async () => {
      await page.locator('.ev-search').focus();
      await page.keyboard.press('Tab');
      assert(await ev(() => document.activeElement.matches('.ev-kinds .chip.on')), 'Tab from the search box does not reach the chosen kind');
      await page.keyboard.press('ArrowRight');
      assert(await ev(() => document.activeElement.textContent.startsWith('Fights') && document.activeElement.getAttribute('aria-checked') === 'true'), 'the right arrow does not choose Fights');
      await page.keyboard.press('Enter');
      assert(await ev(() => document.querySelector('.ev-kinds .chip').getAttribute('aria-checked') === 'true'), 'Enter on the chosen kind does not show all');
      await ev(() => document.activeElement.blur());
    });
    await check('the list ends by saying that earlier events are gone, only when they are', async () => {
      const before = await page.locator('.ev-end').isVisible();
      await ev(() => { for (let i = 0; i < 401; i++) window.app.sim.log('tribe', 'info', `Entry ${i} of a test.`); });
      await sleep(400);
      const rows = (await eventsShown()).length;
      assert(!before && (await page.locator('.ev-end').isVisible()) && rows === 400, `before ${before}, ${rows} rows`);
      await fresh('two-civs', 12345, 30);
      await setTab('Events');
      await sleep(320);
      assert(!(await page.locator('.ev-end').isVisible()), 'still said in a new world');
    });
    await check('clicking an event moves the camera to its place and marks it with a gold ring for about two seconds', async () => {
      const e = await ev(() => {
        const ids = new Set([...document.querySelectorAll('.ev-jump')].map((r) => Number(r.dataset.id)));
        return [...window.app.sim.state.events].reverse().find((x) => ids.has(x.id) && Number.isFinite(x.x) && Number.isFinite(x.y) && x.x > 30 && x.y > 30);
      });
      assert(e, 'no event with a place');
      await ev(() => window.__ui.centre(5, 5, 2));
      await page.locator(`.ev-row[data-id="${e.id}"] .ev-where`).click();
      await sleep(600);
      const cam = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y }));
      approx(cam.x, e.x, 3, 'camera x');
      approx(cam.y, e.y, 3, 'camera y');
      const gold = () =>
        ev(([x, y]) => {
          const { ctx, camera } = window.app.renderer;
          const k = ctx.canvas.width / ctx.canvas.clientWidth;
          const p = camera.worldToScreen(x, y);
          const at = Array.from({ length: 48 }, (_, i) => ctx.getImageData(Math.round((p.x + 12 * Math.cos((i * Math.PI) / 24)) * k), Math.round((p.y + 12 * Math.sin((i * Math.PI) / 24)) * k), 1, 1).data);
          return at.filter((d) => Math.abs(d[0] - 240) + Math.abs(d[1] - 195) + Math.abs(d[2] - 100) < 90).length;
        }, [e.x, e.y]);
      const ring = await gold();
      await sleep(2400);
      const after = await gold();
      assert(ring >= 30 && after < 10, `${ring} of 48 points of the ring are gold after the click, ${after} three seconds later`);
      return `${e.message.slice(0, 70)} (ring ${ring}/48, then ${after}/48)`;
    });
  });

  // =================================================================== settings drawer
  await section('settings', async () => {
    await fresh('eden', 12345, 30);
    await openMore();
    const specs = await ev(() =>
      [...document.querySelectorAll('.drawer .fold-body .ctl-slider')].map((el) => {
        const i = el.querySelector('input');
        return { label: el.querySelector('.ctl-label').textContent, min: Number(i.min), max: Number(i.max), step: Number(i.step), value: Number(i.value) };
      }),
    );
    const KEYS = {
      'Chance of mutation': 'mutationRate',
      'Size of mutations': 'mutationSize',
      'Urge to have children': 'reproductionRate',
      'Plant regrowth': 'foodRegen',
      'Food the land can hold': 'foodCapacity',
      Hardship: 'difficulty',
      'Random disasters': 'disasterRate',
      'Disease strength': 'diseaseVirulence',
      Aggression: 'aggressionBias',
      Generosity: 'cooperationBias',
      'Difference between mates': 'mateCompatibility',
      'Population limit': 'maxAgents',
    };
    await check('the drawer: world rules, this world, save and load, notices, performance', async () => {
      const st = await ev(() => ({ heads: [...document.querySelectorAll('.drawer .dsec h3')].map((x) => x.textContent), title: document.querySelector('.drawer h2').textContent, fold: document.querySelector('.drawer details.fold summary').textContent, letters: document.querySelector('.drawer .letters').textContent }));
      assert(/^Letters too small\? .*press plus/.test(st.letters), 'no word on how to make the letters larger');
      assert(st.title === 'Settings' && st.heads.join('|') === 'World rules|This world|Save and load|Notices|Performance' && st.fold === 'More settings', JSON.stringify(st));
    });
    await check('"Stop time at big moments" offers never, your own and everybody, says what each means, and is remembered', async () => {
      const pick = (name) => page.locator('.drawer').getByRole('radio', { name, exact: true });
      const seen = () => ev(() => ({ scope: window.app.stopScope, note: document.querySelector('#stops-note').textContent }));
      const first = await seen();
      assert(first.scope === 'mine' && (await pick('For my tribe and favorites').getAttribute('aria-checked')) === 'true', JSON.stringify(first));
      await pick('For everybody').click();
      const all = await seen();
      assert(all.scope === 'all' && /when a plague spreads/.test(all.note) && (await ev(() => Object.values(localStorage).includes('all'))), JSON.stringify(all));
      await pick('For everybody').press('ArrowUp');
      assert((await seen()).scope === 'mine', 'the arrow keys do not move the choice');
    });
    await check('More settings holds a slider for every parameter', async () => {
      const missing = Object.keys(KEYS).filter((l) => !specs.some((s) => s.label === l));
      assert(!missing.length && specs.length === 12, `missing ${missing}`);
    });
    for (const s of specs) {
      await check(`slider ${s.label}`, async () => {
        await openMore();
        const key = KEYS[s.label];
        const cur = await ev((k) => window.app.sim.config[k], key);
        approx(s.value, cur, 1e-9, 'slider shows the config value');
        const steps = Math.round((s.max - s.min) / s.step);
        const v = Number((s.min + s.step * Math.round(steps * (cur > (s.min + s.max) / 2 ? 0.2 : 0.8))).toFixed(6));
        const t0 = await tick();
        await setRange(slider('.drawer', s.label), v);
        await waitTick(t0 + 1);
        await sleep(300); // sync() must not snap the slider back
        const r = await ev((k) => window.app.sim.config[k], key);
        approx(r, v, 1e-9, `sim.config.${key}`);
        approx(Number(await slider('.drawer', s.label).inputValue()), v, 1e-9, 'slider position after sync');
        const logged = await ev(() => window.app.sim.state.interventionLog.at(-1).intervention);
        assert(logged.kind === 'setConfig' && Math.abs(logged.patch[key] - v) < 1e-9, `logged ${JSON.stringify(logged)}`);
        return `${key} ${cur} to ${r}`;
      });
    }
    await check('mouse-dragging a parameter slider applies the released value', async () => {
      await openMore();
      const s = slider('.drawer', 'Plant regrowth');
      await s.scrollIntoViewIfNeeded();
      const box = await s.boundingBox();
      const t0 = await tick();
      await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();
      await waitTick(t0 + 1);
      await sleep(300);
      const v = await ev(() => window.app.sim.config.foodRegen);
      approx(v, 1.5, 0.08, 'foodRegen after dragging to the middle');
    });
    for (const [label, key] of [
      ['Overgrazing', 'overgrazing'],
      ['Seasons', 'seasons'],
      ['Day / night', 'dayNight'],
      ['Tribes', 'tribesEnabled'],
    ]) {
      await check(`world rule ${label}`, async () => {
        await openDrawer();
        const v0 = await ev((k) => window.app.sim.config[k], key);
        const t0 = await tick();
        await toggleCtl('.drawer', label).click();
        await waitTick(t0 + 1);
        await sleep(300);
        const v1 = await ev((k) => window.app.sim.config[k], key);
        assert(v1 === !v0, `${key} ${v0} to ${v1}`);
        const checked = await toggleCtl('.drawer', label).locator('input').isChecked();
        assert(checked === v1, `the box shows ${checked}`);
      });
    }
    await check('"Reset to experiment defaults" restores every rule and parameter', async () => {
      await openMore();
      const t0 = await tick();
      await toolBtn('.drawer', 'Reset to experiment defaults').click();
      await waitTick(t0 + 1);
      await sleep(300);
      const r = await ev(() => {
        const app = window.app;
        const base = app.scenarioConfig();
        const diff = [];
        for (const k of Object.keys(base)) if (base[k] !== app.sim.config[k]) diff.push(`${k}: ${app.sim.config[k]} vs ${base[k]}`);
        const boxes = [...document.querySelectorAll('.drawer .toggles')][0].querySelectorAll('input');
        return { diff, boxes: [...boxes].map((b) => b.checked), want: [base.overgrazing, base.seasons, base.dayNight, base.tribesEnabled] };
      });
      assert(!r.diff.length, r.diff.join('; '));
      assert(r.boxes.join() === r.want.join(), `boxes ${r.boxes} vs ${r.want}`);
      const t = await page.locator('.toasts .toast').textContent();
      assert(/back to the experiment defaults/.test(t), `confirmation "${t}"`);
    });
    await check('pop-up notices can be turned off and on', async () => {
      await openDrawer();
      await toggleCtl('.drawer', 'Pop-up notices').click();
      const a = await ev(() => ({ on: window.app.notices, stored: localStorage.getItem('al:notices') }));
      await toggleCtl('.drawer', 'Pop-up notices').click();
      const b = await ev(() => ({ on: window.app.notices, stored: localStorage.getItem('al:notices') }));
      assert(!a.on && a.stored === '0' && b.on && b.stored === '1', JSON.stringify({ a, b }));
    });
    await ev(() => window.app.showSettings(false));
  });

  // =================================================================== this run: restart, new seed, replay
  await section('this run', async () => {
    await fresh('eden', 12345, 0);
    let hashA = '';
    await check('Restart with the seed in the box reproduces the same hash', async () => {
      await openDrawer();
      await page.locator('.drawer .seed-input:not(.link-day)').fill('4242');
      await toolBtn('.drawer', 'Restart').click();
      assert((await ev(() => window.app.sim.config.seed)) === 4242, 'seed not applied');
      const t = await page.locator('.toasts .toast').textContent();
      assert(t === 'Restarted Garden of Eden with seed 4242.', `confirmation "${t}"`);
      hashA = await stepN(90);
      await toolBtn('.drawer', 'Restart').click();
      assert((await tick()) === 0, 'restart did not reset the tick');
      const hashB = await stepN(90);
      assert(hashA === hashB, `${hashA} vs ${hashB}`);
      return hashA;
    });
    await check('New seed changes the world and the hash', async () => {
      await openDrawer();
      await toolBtn('.drawer', 'New seed').click();
      const seed = await ev(() => window.app.sim.config.seed);
      assert(seed !== 4242, 'seed unchanged');
      await waitFor((s) => document.querySelector('.drawer .seed-input').value === String(s), seed, 2000);
      const h = await stepN(90);
      assert(h !== hashA, 'hash unchanged');
      return `seed ${seed}`;
    });
    await check('Enter in the seed box restarts with that seed', async () => {
      await openDrawer();
      await page.locator('.drawer .seed-input:not(.link-day)').fill('5150');
      await page.locator('.drawer .seed-input:not(.link-day)').press('Enter');
      const st = await ev(() => ({ seed: window.app.sim.config.seed, tick: window.app.sim.tick }));
      assert(st.seed === 5150 && st.tick === 0, JSON.stringify(st));
    });
    await check('Replay my actions reproduces the run', async () => {
      await openDrawer();
      await page.locator('.drawer .seed-input:not(.link-day)').fill('777');
      await toolBtn('.drawer', 'Restart').click();
      const step = page.getByRole('button', { name: 'Step one tick' });
      for (let i = 0; i < 5; i++) await step.click();
      await page.keyboard.press('2');
      const g = await ev(() => window.__ui.findTerrain(3, 4, undefined, undefined, 50));
      let t = await tick();
      await clickWorld(g.x, g.y);
      await waitTick(t + 1);
      for (let i = 0; i < 3; i++) await step.click();
      await page.keyboard.press('7');
      await openTool();
      await chip('.tool-panel .rows.two', 'Wall').click();
      t = await tick();
      await clickWorld(g.x + 60, g.y);
      await waitTick(t + 1);
      await openMore();
      t = await tick();
      await setRange(slider('.drawer', 'Plant regrowth'), 2);
      await waitTick(t + 1);
      await page.keyboard.press('8');
      await openTool();
      await chip('.tool-panel .rows.two', 'Drought').click();
      t = await tick();
      await page.locator('.tool-panel .tp-whole .btn').click();
      await waitTick(t + 1);
      await page.keyboard.press('4');
      t = await tick();
      await clickWorld(g.x - 50, g.y + 20);
      await waitTick(t + 1);
      await page.keyboard.press('1');
      const log = await ev(() => window.app.sim.state.interventionLog.length);
      const cur = await tick();
      const hRun = await stepN(120 - cur);
      await openDrawer();
      await sleep(300);
      const replayBtn = toolBtn('.drawer', `Replay my ${log} actions`);
      assert((await replayBtn.count()) === 1, `button label "${await page.locator('.drawer button', { hasText: 'Replay my' }).textContent()}" (log ${log})`);
      await replayBtn.click();
      assert((await tick()) === 0, 'replay did not restart');
      const hReplay = await stepN(120);
      assert(hRun === hReplay, `run ${hRun} vs replay ${hReplay} (${log} interventions)`);
      return `${log} interventions, hash ${hRun}`;
    });
    await check('Replay warns when the intervention log was cut short', async () => {
      const st = await ev(() => {
        const app = window.app;
        for (let k = 0; k <= 5000; k++) app.sim.enqueue({ kind: 'fertilize', x: 100, y: 100, radius: 4, amount: 0.0001 }); // fills the capped log
        app.stepOnce();
        return { dropped: app.sim.state.interventionLogDropped ?? null, log: app.sim.state.interventionLog.length };
      });
      if (st.dropped === null) throw new Skip('this build does not track dropped log entries');
      assert(st.dropped > 0, `nothing dropped (${JSON.stringify(st)})`);
      await openDrawer();
      await sleep(300);
      await page.locator('.drawer button', { hasText: 'Replay my' }).click();
      const t = page.locator('.toasts .toast-bad', { hasText: 'Replay is incomplete' });
      await t.first().waitFor({ timeout: 10_000 });
      return `${st.dropped} dropped, warning shown`;
    });
    await check('Replay is disabled without interventions', async () => {
      await openDrawer();
      await toolBtn('.drawer', 'Restart').click();
      await sleep(300);
      const b = page.locator('.drawer button', { hasText: 'Replay my' });
      assert((await b.textContent()) === 'Replay my actions' && (await b.isDisabled()), `"${await b.textContent()}", disabled ${await b.isDisabled()}`);
      await ev(() => window.app.showSettings(false));
    });
  });

  // ================================================================ time machine: undo, go back, continue
  await section('time machine', async () => {
    const look = () =>
      ev(() => {
        const a = window.app;
        const b = document.querySelector('.undo-btn');
        return { hash: a.sim.hash(), tick: a.sim.tick, pop: a.sim.population, off: b.disabled, label: b.getAttribute('aria-label'), notice: document.querySelector('.toast')?.textContent ?? '', acts: a.sim.state.interventionLog.length };
      });
    const meteor = async () => {
      await ev(() => {
        const a = window.app;
        const t = a.sim.state.tribes[0];
        a.enqueue({ kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius: 120, intensity: 1, duration: 60 });
      });
      await frames(3);
    };

    await check('Undo brings back everyone a meteor killed, in the exact same world; no notice covers the crater', async () => {
      await fresh('eden', 12345, 40);
      const before = await look();
      assert(before.off, 'Undo is enabled although nothing was done');
      await meteor();
      const hit = await look();
      assert(hit.pop < before.pop, `the meteor killed nobody (${before.pop} -> ${hit.pop})`);
      assert(!hit.off && hit.label === 'Undo: meteor', `button "${hit.label}", disabled ${hit.off}`);
      // (that a whole tribe has died out by it is news of its own, and may be said)
      assert(!/^(Your? |Meteor)/.test(hit.notice) && (await page.locator('.undo-btn.fresh').count()) === 1, `notice "${hit.notice}" over the map, or the Undo button is not lit`);
      await page.locator('.undo-btn').click();
      await frames(3);
      const back = await look();
      assert(back.hash === before.hash && back.pop === before.pop && back.acts === 0, `after Undo: ${back.pop} creatures, tick ${back.tick}, ${back.acts} interventions; before: ${before.pop}, tick ${before.tick}`);
      assert(back.off && back.notice.startsWith(`Undone: all ${before.pop - hit.pop} are alive again. It is day 1, `) && !/once more/.test(back.notice), `button disabled ${back.off}, notice "${back.notice}"`);
      return `${before.pop} -> ${hit.pop} -> ${back.pop} creatures`;
    });

    await check('a change the map does not show at a glance is named in a notice with its own Undo', async () => {
      await fresh('eden', 12345, 40);
      const before = await look();
      await holdNotice('Undo');
      await ev(() => {
        const a = window.app;
        const t = a.sim.state.tribes[0];
        a.enqueue({ kind: 'fertilize', x: t.homeX, y: t.homeY, radius: 60, amount: 0.2 });
      });
      await frames(3);
      const done = await look();
      assert(/^Enriched the soil of \d+ tiles\./.test(done.notice), `notice "${done.notice}"`);
      await clickNotice('Undo');
      await frames(3);
      const back = await look();
      assert(back.hash === before.hash, 'the world is not the one from before');
      return done.notice;
    });

    await check('Ctrl+Z takes back a whole brush stroke at once; the view, tool and selection stay', async () => {
      await fresh('eden', 12345, 40);
      const t = await ev(() => {
        const a = window.app;
        a.view.selectedId = a.sim.state.agents[0].id;
        const g = a.sim.state.tribes[0];
        return { x: g.homeX, y: g.homeY };
      });
      const before = await look();
      await page.keyboard.press('4');
      await ev((t) => window.__ui.centre(t.x, t.y, 1.5), t);
      await frames(2);
      const p = await ev((t) => window.__ui.screenOf(t.x, t.y), t);
      await page.mouse.move(p.x - 60, p.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(p.x - 60 + i * 15, p.y + (i % 3) * 8);
        await frames(1);
      }
      await page.mouse.up();
      await frames(3);
      const fed = await look();
      assert(fed.acts > 1 && fed.hash !== before.hash, `the stroke made ${fed.acts} stamps`);
      const cam = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y, z: window.app.camera.zoom, tool: window.app.tool.id, sel: window.app.view.selectedId }));
      await page.keyboard.press('Control+z');
      await frames(3);
      const back = await look();
      const cam2 = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y, z: window.app.camera.zoom, tool: window.app.tool.id, sel: window.app.view.selectedId }));
      assert(back.hash === before.hash && back.off, `after one Ctrl+Z ${back.acts} stamps are left, Undo disabled ${back.off}`);
      assert(JSON.stringify(cam) === JSON.stringify(cam2), `view ${JSON.stringify(cam)} became ${JSON.stringify(cam2)}`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      return `${fed.acts} stamps, one Undo`;
    });

    /** A run of 1,000 ticks with a meteor in the middle of it, through the hook the app calls after every tick; its fingerprints at tick 520 and at the end. */
    const meteorRun = async () => {
      await fresh('eden', 12345, 0);
      return ev(() => {
        const a = window.app;
        const until = (t) => {
          while (a.sim.tick < t) {
            a.sim.step();
            a.afterStep();
          }
          return a.sim.hash();
        };
        const early = until(520);
        until(700);
        const t = a.sim.state.tribes[0];
        a.enqueue({ kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius: 120, intensity: 1, duration: 60 });
        return { early, end: until(1000) };
      });
    };
    const clockBtn = page.getByRole('button', { name: 'Go back in time', exact: true });
    const arrived = () => waitFor(() => !window.app.trip && window.app.history.end !== null, null, 90_000);
    /** Move the slider to a tick with the keyboard alone and go there. */
    const goByKeys = async (tick) => {
      await clockBtn.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Home');
      for (let i = 0; i < Math.floor(tick / 25); i++) await page.keyboard.press('ArrowRight');
      for (let i = 0; i < tick % 25; i++) await page.keyboard.press('Shift+ArrowRight');
      const says = await page.locator('.tl-range').getAttribute('aria-valuetext');
      await page.keyboard.press('Enter');
      await arrived();
      return says;
    };

    await check('the timeline goes to exactly the chosen moment by keyboard, and the run goes on there as it did', async () => {
      const want = await meteorRun();
      const says = await goByKeys(520);
      assert(/^Day 2, \d\d:\d\d\. \d+ creatures/.test(says), `the slider says "${says}"`);
      const back = await look();
      assert(back.tick === 520 && back.hash === want.early && !(await ev(() => window.app.running)), `arrived at tick ${back.tick}, another world or not paused`);
      const line = await page.locator('.tl-again p').first().textContent();
      assert(/^You are on day 2 again, \d\d:\d\d\. What you do now starts a new branch; Back to my world returns to day 2, \d\d:\d\d\.$/.test(line), `line "${line}"`);
      const on = await ev(() => {
        const a = window.app;
        while (a.sim.tick < 1000) {
          a.sim.step();
          a.afterStep();
        }
        return a.sim.hash();
      });
      assert(on === want.end, 'the run went another way, or the meteor did not strike again');
      return says;
    });

    await check('what is done at an earlier moment is a new branch; Back to my world brings the old one back to the tick', async () => {
      const want = await meteorRun();
      await goByKeys(520);
      await page.keyboard.press('Escape'); // closes the panel: the label on the map says the same
      const label = page.locator('.stop-box');
      assert(/^You are on day 2 again, \d\d:\d\d\. What you do now starts a new branch\.Back to my world$/.test(await label.textContent()), `label "${await label.textContent()}"`);
      await ev(() => window.app.enqueue({ kind: 'addFood', x: 600, y: 450, radius: 60, amount: 8 }));
      await frames(3);
      assert((await label.textContent()) === 'Paused', `after the change: "${await label.textContent()}"`);
      await setTab('Overview');
      await page.locator('.twin-go', { hasText: 'Compare with my world as it was' }).waitFor({ timeout: 15_000 });
      await clockBtn.click();
      await page.locator('.back-menu.show .menu-item', { hasText: /^Back to Garden of Eden, day 2, \d\d:\d\d/ }).click();
      await frames(3);
      const end = await look();
      assert(end.tick === 1000 && end.hash === want.end, `returned to tick ${end.tick}`);
    });

    await check('the small steps of the timeline have words and are said; a step to an event says "just before", also in the label on the map', async () => {
      await meteorRun();
      await clockBtn.click();
      const words = await ev(() => [...document.querySelectorAll('.tl-step')].map((b) => b.innerText.trim()));
      assert(words.join() === 'Event before,Hour before,Hour after,Event after', `the buttons say "${words.join()}"`);
      const said = async (name) => {
        await ev(() => {
          window.__steps = [];
          window.__stepEar?.disconnect();
          window.__stepEar = new MutationObserver((list) => {
            // (what is taken away is not read out: old notices that go must not count)
            for (const m of list) {
              const at = m.target.nodeType === 1 ? m.target : m.target.parentElement;
              if ((m.type === 'characterData' || m.addedNodes.length) && !at?.closest('.toasts')) window.__steps.push(at?.closest('[aria-live="polite"], [role=status]')?.textContent.trim()); // (nor news that happens to come now)
            }
          });
          window.__stepEar.observe(document.body, { subtree: true, childList: true, characterData: true });
        });
        await page.getByRole('button', { name, exact: true }).click();
        await sleep(600);
        return ev(() => {
          window.__stepEar.disconnect();
          const all = window.__steps.filter(Boolean);
          return all.filter((t) => /^Day /.test(t)).at(-1) ?? all.at(-1) ?? ''; // (news of the run itself may be said right after it)
        });
      };
      const hour = await said('Hour before');
      assert(/^Day 2, \d\d:\d\d\. \d+ creatures/.test(hour), `an hour before says "${hour}"`);
      const event = await said('Event before');
      assert(/^Day 2, \d\d:\d\d, just before you dropped a meteor/.test(event), `the event before says "${event}"`);
      const touching = await ev(() => {
        const b = [...document.querySelectorAll('.tl-axis span')].map((s) => s.getBoundingClientRect()).sort((p, q) => p.left - q.left);
        return b.some((r, i) => i && r.left < b[i - 1].right + 4);
      });
      assert(!touching, 'two labels of the axis touch');
      return event;
    });

    await check('a way to another moment goes on when the panel is closed or Space is pressed; stopped, it says so and can be gone on with', async () => {
      const want = await meteorRun();
      await ev(() => {
        const a = window.app;
        a.jumpTo(520, null);
        const { trip } = a;
        trip.run = () => false; // a slow machine: it stays on the way until told otherwise
        a.toggleBackMenu(true);
      });
      await page.keyboard.press('Escape');
      await frames(3);
      const label = page.locator('.stop-box');
      const way = await label.textContent();
      assert(/^On the way to day 2, \d\d:\d\d: \d+%Cancel$/.test(way), `label "${way}"`);
      await page.keyboard.press(' ');
      await frames(2);
      assert(await ev(() => Boolean(window.app.trip)), 'Space cut it short');
      await page.locator('.pill-go', { hasText: 'Cancel' }).click();
      await frames(2);
      const toast = page.locator('.toast', { hasText: 'Stopped on the way to day 2' });
      const words = await toast.textContent();
      assert(/You are still on day 2, \d\d:\d\d\./.test(words) && (await tick()) === 1000, `notice "${words}"`);
      // the same in the panel, where a button goes on
      await toast.getByRole('button', { name: 'Go on' }).click();
      await clockBtn.click();
      await page.locator('.tl-trip').getByRole('button', { name: 'Cancel' }).click();
      const inPanel = await page.locator('.tl-halt').textContent();
      assert(/^Stopped on the way to day 2, \d\d:\d\d\. You are still on day 2, \d\d:\d\d\.Go on$/.test(inPanel), `panel "${inPanel}"`);
      await ev(() => delete window.app.halted.trip.run);
      await page.locator('.tl-halt').getByRole('button', { name: 'Go on' }).click();
      await arrived();
      const there = await look();
      assert(there.tick === 520 && there.hash === want.early, `arrived at tick ${there.tick}, or in another world`);
      return words;
    });

    await check('Undo after more than an hour says that what came after is gone too, and leads back there', async () => {
      const want = await meteorRun();
      await page.locator('.undo-btn').click();
      const toast = page.locator('.toast', { hasText: 'Undone: ' });
      const all = await toast.textContent();
      assert(/^Undone: all \d+ are alive again\. It is day 2, \d\d:\d\d once more: what came after is gone too\./.test(all), `notice "${all}"`);
      assert((await tick()) === 700, `tick ${await tick()}`);
      await toast.getByRole('button', { name: /^Back to / }).click();
      await frames(3);
      const end = await look();
      assert(end.tick === 1000 && end.hash === want.end, `back at tick ${end.tick}, or in another world`);
      return all;
    });

    await check('Undo at an earlier moment that is only watched leads back to the end of the world that is left, too', async () => {
      const want = await meteorRun();
      await ev(() => window.app.jumpTo(800));
      await arrived();
      await page.locator('.undo-btn').click();
      assert((await tick()) === 700, `tick ${await tick()}`);
      await page.locator('.toast', { hasText: 'what came after is gone too' }).getByRole('button', { name: /^Back to / }).click();
      await frames(3);
      const end = await look();
      assert(end.tick === 1000 && end.hash === want.end, `back at tick ${end.tick}, or in another world`);
    });

    await check('a change on the way to a later moment stops the way for good: that moment is not in the new branch', async () => {
      await meteorRun();
      await ev(() => window.app.jumpTo(300));
      await arrived();
      const r = await ev(() => {
        const a = window.app;
        a.toggleBackMenu(false);
        a.jumpTo(990);
        a.enqueue({ kind: 'paintTerrain', x: 400, y: 300, radius: 20, terrain: 4, stroke: 1 });
        return { trip: Boolean(a.trip), text: document.querySelector('.toast')?.innerText ?? '', undo: a.history.undoPoint?.label };
      });
      await clockBtn.click();
      await ev(() => { window.app.jumpTo(100); window.app.enqueue({ kind: 'paintTerrain', x: 500, y: 300, radius: 20, terrain: 4, stroke: 2 }); });
      const back = await page.locator('.tl-halt').innerText();
      assert(!r.trip && /^Stopped on the way to day 2, .* because you changed this world\./.test(r.text) && !/Go on/.test(r.text) && r.undo, JSON.stringify(r));
      assert(/Go on/.test(back), `the way back to an earlier moment can go on: "${back}"`);
    });

    await check('a mark on the timeline leads to just before what happened; an action can be taken back from the panel', async () => {
      await meteorRun();
      await clockBtn.click();
      const mark = page.locator('.tl-mark[aria-label*="You dropped a meteor"]');
      const name = await mark.getAttribute('aria-label');
      await mark.click();
      await arrived();
      const at = await look();
      const label = await page.locator('.stop-box').textContent();
      assert(at.tick === 625 && /just before you dropped a meteor/.test(label), `tick ${at.tick}, label "${label}"`);
      assert(!(await page.locator('.back-menu').isVisible()), 'the panel hides the place');
      await page.locator('.pill-go', { hasText: 'Back to my world' }).click();
      await frames(3);
      assert((await tick()) === 1000, 'Back to my world in the label did not return');
      await clockBtn.click();
      await page.locator('.back-menu.show summary', { hasText: 'Take back what you did' }).click();
      await page.locator('.back-menu.show .menu-item', { hasText: /^Before: Meteor/ }).click();
      await frames(3);
      const undone = await look();
      assert(undone.tick === 700 && undone.acts === 0, `tick ${undone.tick}, ${undone.acts} actions`);
      return name;
    });

    await check('a day to pause on is set, then Escape, then Space: time runs, the panel stays closed and the day stays set', async () => {
      const out = [];
      for (const how of ['a click', 'Enter']) {
        await fresh('eden', 12345, 0);
        await clockBtn.click();
        await page.getByRole('spinbutton', { name: 'Pause on day' }).click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('3');
        if (how === 'Enter') await page.keyboard.press('Enter');
        else await page.locator('.back-menu.show').getByRole('button', { name: 'Set', exact: true }).click();
        await page.keyboard.press('Escape');
        await frames(3);
        await page.keyboard.press('Space');
        const st = await ev(() => ({ runs: window.app.running, open: !!document.querySelector('.back-menu.show'), day: window.app.stopDay }));
        await ev(() => window.app.setPaused(true));
        assert(st.runs && !st.open && st.day === 3, `set with ${how}: ${JSON.stringify(st)}`);
        out.push(how);
      }
      return out.join(', ');
    });

    await check('what you do now has the clock of now: in the panel, in the log and after Undo; "Event before" leads to it and nothing lies ahead', async () => {
      await fresh('eden', 12345, 0);
      await ev(() => {
        const a = window.app;
        const ten = (tick) => Math.floor((tick + 180) / (600 / 144) + 1e-9); // the tens of minutes that have begun
        a.safeStep(640);
        while (ten(a.sim.tick) === ten(a.sim.tick - 1)) a.safeStep(1); // the tick before still has an earlier clock
        const t = a.sim.state.tribes[0];
        a.enqueue({ kind: 'addFood', x: t.homeX, y: t.homeY, radius: 60, amount: 4 });
      });
      await setTab('Events');
      const log = await page.locator('.ev-list li', { hasText: /Added \d+ food/ }).first().locator('.ev-time').textContent();
      await clockBtn.click();
      const panel = page.locator('.back-menu.show');
      const read = await panel.locator('.tl-read').textContent();
      const clock = /^Now: (day 2, \d\d:\d\d)/.exec(read)?.[1];
      assert(clock && log.toLowerCase() === clock && read.toLowerCase().includes(`${clock}: added`), `the panel "${read}", the log "${log}"`);
      const step = (name) => panel.getByRole('button', { name });
      assert(await step('Event after').isDisabled(), 'something lies ahead of now');
      await step('Event before').click();
      assert(/just before you added \d+ food/i.test(await panel.locator('.tl-read').textContent()), `"Event before" leads to "${await panel.locator('.tl-read').textContent()}"`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+z');
      await frames(3);
      const { notice } = await look();
      assert(notice.includes(`It is ${clock} again.`), `now ${clock}, but "${notice}"`);
      return clock;
    });

    await check('every world that was left is offered by its experiment, day, clock, creatures and the last action in it', async () => {
      await fresh('eden', 12345, 0);
      const many = await ev(() => {
        const a = window.app;
        const { homeX: x, homeY: y } = a.sim.state.tribes[0];
        const out = [];
        a.safeStep(520);
        for (const iv of [{ kind: 'disaster', disaster: 'meteor', x, y, radius: 120, intensity: 1, duration: 60 }, { kind: 'addFood', x, y, radius: 60, amount: 4 }]) {
          a.enqueue(iv);
          a.safeStep(120);
          out.unshift(a.sim.population.toLocaleString('en-US'));
          a.undo();
        }
        return out;
      });
      await clockBtn.click();
      const rows = await page.locator('.back-menu.show .back-left').allTextContents();
      const [food, meteor] = many.map((n, i) => new RegExp(`^Back to Garden of Eden, day 2, \\d\\d:\\d\\d${n} creatures, last action: ${i ? 'meteor' : 'added food'}$`));
      assert(rows.length === 2 && food.test(rows[0]) && meteor.test(rows[1]), rows.join(' | '));
      return rows.join(' | ');
    });

    await check('"Pause on day" stops at the first tick of that day at the highest speed, says so, and can be cancelled', async () => {
      await fresh('eden', 12345, 0);
      await clockBtn.click();
      const day = page.getByRole('spinbutton', { name: 'Pause on day' });
      await page.keyboard.press('Escape');
      await page.locator('.speed-label').click();
      await page.getByRole('menuitem', { name: /^Pause on a day/ }).click();
      assert(await day.evaluate((d) => d === document.activeElement), 'the speed menu does not lead to the day');
      const set = page.locator('.back-menu.show').getByRole('button', { name: 'Set', exact: true });
      await day.fill('1');
      await set.click();
      assert(/^Day 1 has already begun/.test(await page.locator('.tl-stop-note').textContent()), 'no word about a day that has begun');
      await day.fill('3');
      await day.press('Enter');
      const says = page.locator('.tl-stop', { hasText: 'Time stops at the start of day 3.' });
      await says.getByRole('button', { name: 'Cancel' }).click();
      assert((await ev(() => window.app.stopDay)) === 0, 'Cancel did not cancel');
      await day.fill('2');
      await day.press('Enter');
      await page.keyboard.press('Escape');
      await ev(() => {
        const a = window.app;
        a.safeStep(380); // most of the first day at once, the rest at the highest speed
        a.setSpeed(9);
        a.setPaused(false);
      });
      await waitFor(() => !window.app.running, null, 90_000);
      const st = await ev(() => ({ tick: window.app.sim.tick, day: window.app.sim.state.env.day, label: document.querySelector('.stop-box').textContent }));
      await ev(() => window.app.setSpeed(2));
      assert(st.day >= 1 && st.day < 1 + 1 / 600 && st.label === 'Paused. Day 2 begins.Go on', `tick ${st.tick}, ${st.day.toFixed(4)} days, label "${st.label}"`);
      return `stopped at tick ${st.tick}`;
    });

    await check('time stops when a favorite is close to death: in the same tick at the highest speed, with the reason and "Take me there", and the world stays the same', async () => {
      /** A favorite falls close to death in tick 62. */
      const danger = async (scope) => {
        await fresh('eden', 12345, 60);
        return ev((scope) => {
          const a = window.app;
          a.setStopScope(scope);
          const c = a.sim.state.agents.find((x) => x.alive && x.health > x.traits.maxHealth * 0.9);
          a.sim.state.favorites = [c.id];
          a.safeStep(1);
          c.health = c.traits.maxHealth * 0.2;
          return c.name;
        }, scope);
      };
      const run = (to) =>
        ev((to) => {
          const a = window.app;
          a.setPaused(true);
          while (a.sim.tick < to) a.safeStep(1);
          return a.sim.hash();
        }, to);
      const name = await danger('never');
      const plain = await run(90);
      assert(await ev(() => document.querySelector('.stop-box').textContent === 'Paused'), 'a reason although time never stops');
      await danger('mine');
      await page.locator('.play-btn').focus();
      await ev(() => {
        window.app.setSpeed(9);
        window.app.setPaused(false);
      });
      await waitFor(() => !window.app.running, null, 30_000);
      await ev(() => window.app.setSpeed(2));
      const st = await ev(() => ({ tick: window.app.sim.tick, why: document.querySelector('.pill-name').textContent, go: document.querySelector('.pill-go').textContent, focus: document.activeElement.className }));
      assert(st.tick === 62 && st.why === `Paused. ${name}, your favorite, is badly hurt and close to death.` && st.go === 'Take me there', JSON.stringify(st));
      assert(/play-btn/.test(st.focus), `the focus moved to "${st.focus}"`);
      await page.locator('.pill-go').click();
      await frames(3);
      assert(await ev(() => window.app.view.selectedId === window.app.sim.state.favorites[0] && !window.app.running), '"Take me there" did not lead to the favorite, or time went on');
      assert((await run(90)) === plain, 'the world is another one after time stopped');
      return st.why;
    });

    await check('"Go on" beside "Take me there" lets time run, by keyboard too; a favorite healed meanwhile is no longer called close to death', async () => {
      await fresh('eden', 12345, 60);
      const st = await ev(() => {
        const a = window.app;
        const text = () => document.querySelector('.stop-box').textContent;
        a.setStopScope('mine');
        const c = a.sim.state.agents.find((x) => x.alive && x.health > x.traits.maxHealth * 0.9);
        a.sim.state.favorites = [c.id];
        a.safeStep(1);
        c.health = c.traits.maxHealth * 0.2;
        a.safeStep(1);
        const was = text();
        a.enqueue({ kind: 'boostAgent', id: c.id });
        return { was, now: text(), thought: c.thought };
      });
      assert(/ and close to death\.Take me thereGo on$/.test(st.was) && st.now === 'PausedGo on' && !/% health/.test(st.thought), JSON.stringify(st));
      await page.locator('.pill-on').press('Enter');
      await waitFor(() => window.app.running && window.app.sim.tick > 62, null, 10_000);
      assert(await ev(() => document.querySelector('.stop-box').textContent === 'Paused' && !window.__ui.visible(document.querySelector('.pill-on'))), 'the label stays although time runs');
      await ev(() => window.app.setPaused(true));
      return st.was;
    });

    await check('the death of a favorite stops time also right after it stopped for "close to death", and only once', async () => {
      await fresh('eden', 12345, 60);
      const name = await ev(() => {
        const a = window.app;
        a.setStopScope('mine');
        a.setSpeed(9);
        const c = a.sim.state.agents.find((x) => x.alive && x.health > x.traits.maxHealth * 0.9);
        a.sim.state.favorites = [c.id];
        a.safeStep(1);
        c.health = c.traits.maxHealth * 0.2;
        return c.name;
      });
      const next = async () => {
        await ev(() => window.app.setPaused(false));
        await waitFor(() => !window.app.running, null, 30_000);
        return ev(() => ({ tick: window.app.sim.tick, text: document.querySelector('.stop-box').textContent }));
      };
      const near = await next();
      await ev(() => (window.app.sim.getAgent(window.app.sim.state.favorites[0]).health = 0));
      const end = await next();
      assert(near.text.startsWith(`Paused. ${name}, your favorite, is `) && / close to death\./.test(near.text), JSON.stringify(near));
      assert(end.tick === near.tick + 1 && end.text.startsWith(`Paused. ${name}, your favorite, `) && / (died|killed) /.test(end.text), JSON.stringify([near, end]));
      await page.locator('.pill-on').click();
      await waitFor((t) => window.app.sim.tick > t + 40, end.tick, 30_000);
      const st = await ev(() => {
        const { running } = window.app;
        window.app.setPaused(true);
        window.app.setSpeed(2);
        return running;
      });
      assert(st, 'time stopped for the same death again');
      return end.text;
    });

    await check('the timeline on a phone, upright and on its side: the line and every button are at least 44 px high, and nothing is cut off', async () => {
      const main = page;
      const out = [];
      for (const [w, h] of [[390, 664], [750, 342]]) {
        const { ctx, p } = await openPage(w, h, 'timeline', '#run=eden&seed=12345', { hasTouch: true, isMobile: true });
        try {
          page = p;
          await fresh('eden', 12345, 40);
          await ev(() => window.app.toggleBackMenu(true));
          await frames(3);
          const r = await ev(() => {
            const m = document.querySelector('.back-menu.show');
            const box = (el) => el.getBoundingClientRect();
            const low = [...m.querySelectorAll('button, input')].filter((b) => b.offsetWidth && box(b).height < 43.5).map((b) => `${b.getAttribute('aria-label') ?? b.textContent} ${box(b).height}`);
            return { line: box(m.querySelector('.tl-range')).height, low, left: box(m).left, right: box(m).right, bottom: box(m).bottom, wide: m.scrollWidth - m.clientWidth };
          });
          assert(r.line >= 44 && !r.low.length && r.left >= 0 && r.right <= w && r.bottom <= h && r.wide <= 0, `${w}x${h}: ${JSON.stringify(r)}`);
          out.push(`${w}x${h}: ${r.line} px`);
        } finally {
          page = main;
          await ctx.close();
        }
      }
      return out.join(', ');
    });

    await check('"Compare with a world without it" shows what a meteor changed, against a copy that never had it', async () => {
      await fresh('eden', 12345, 100);
      await setTab('Overview');
      await meteor();
      const go = page.locator('.twin-go');
      await go.waitFor({ timeout: 15_000 });
      await go.click();
      await ev(() => {
        const a = window.app;
        for (let i = 0; i < 200; i++) a.sim.step();
        a.updatePanels(false);
      });
      // the copy runs in a background thread: wait until it has caught up
      await waitFor(
        () => {
          window.app.updatePanels(false);
          return document.querySelectorAll('.twin-table tbody tr').length > 0 && !document.querySelector('.twin [role=status]').textContent;
        },
        null,
        40_000,
      );
      const r = await ev(() => {
        const row = [...document.querySelectorAll('.twin-table tbody tr')].find((t) => t.cells[0].textContent === 'Creatures');
        return { says: document.querySelector('.twin-verdict').textContent, here: Number(row.cells[1].textContent), there: Number(row.cells[2].textContent), title: document.querySelector('.twin .an-h').textContent };
      });
      assert(r.title === 'Without your meteor' && r.here < r.there && r.says.startsWith(`${r.there - r.here} fewer creatures live here`), JSON.stringify(r));
      await page.locator('.twin').getByRole('button', { name: 'Stop comparing' }).click();
      await go.waitFor({ timeout: 15_000 });
      return r.says;
    });

    await check('comparison: two clicks while paused are one change, and a removal while time stands still shows at once', async () => {
      await fresh('eden', 12345, 100);
      await setTab('Overview');
      const group = (x) => ev((x) => window.app.enqueue({ kind: 'spawn', x, y: 400, radius: 60, count: 20, tribe: 'new' }), x);
      await group(400);
      await waitFor(() => window.app.sim.state.interventionLog.length === 1);
      await group(700);
      await waitFor(() => window.app.sim.state.interventionLog.length === 2);
      const go = page.locator('.twin-go');
      await waitFor(() => /without the 40 creatures you added on day 1,/.test(document.querySelector('.twin').textContent), null, 15_000);
      await go.click();
      await ev(() => {
        const a = window.app;
        for (let i = 0; i < 100; i++) a.sim.step();
        a.updatePanels(false);
      });
      const row = (name) => ev((name) => [...(document.querySelectorAll('.twin-table tbody tr') ?? [])].filter((t) => t.cells[0].textContent === name).map((t) => [t.cells[1].textContent, t.cells[2].textContent])[0], name);
      const same = () =>
        waitFor(
          () => {
            window.app.updatePanels(false);
            const r = [...document.querySelectorAll('.twin-table tbody tr')].find((t) => t.cells[0].textContent === 'Creatures');
            return r && Number(r.cells[1].textContent) === window.app.sim.population;
          },
          null,
          40_000,
        );
      await same();
      const says = await page.locator('.twin .twin-verdict').first().textContent();
      assert(/^\d+ more creatures live here than would without the 40 creatures you added on day 1\.$/.test(says), says);
      const tribe = await ev(() => window.app.sim.state.tribes.filter((t) => t.foundedTick >= 100 && t.members > 0)[0].name);
      assert((await row(tribe))[1] === 'not there', `${tribe}: ${await row(tribe)}`);
      // everybody goes while time stands still
      await ev(() => {
        const a = window.app;
        const ids = a.sim.state.agents.map((g) => [g.x, g.y]);
        for (const [x, y] of ids) a.sim.enqueue({ kind: 'remove', x, y, radius: 40, stroke: 99 });
        a.needsApply = true;
      });
      await waitFor(() => window.app.sim.population === 0);
      await same();
      const last = await page.locator('.twin .twin-verdict').first().textContent();
      assert((await row('Creatures'))[0] === '0' && /^Nobody is left here\./.test(last), last);
      await page.locator('.twin').getByRole('button', { name: 'Stop comparing' }).click();
      return says;
    });

    await check('"Would it happen again?" repeats the experiment in other worlds, with and without the meteor, and leaves this world alone', async () => {
      await fresh('two-civs', 12345, 60);
      await setTab('Overview');
      await meteor();
      await ev(() => {
        const a = window.app;
        for (let i = 0; i < 260; i++) a.sim.step();
        a.updatePanels(true);
      });
      const before = await look();
      const lab = page.locator('details.lab');
      if (!(await lab.evaluate((e) => e.open))) await lab.locator('summary').click();
      await lab.getByLabel('Other worlds').selectOption('6');
      await lab.getByRole('button', { name: 'Repeat it in other worlds' }).click();
      await waitFor(() => /Sign test/.test(document.querySelector('.lab').textContent), null, 60_000);
      const says = await lab.locator('.twin-verdict').first().textContent();
      assert(/^(With your meteor on day 1 there were fewer|No clear difference|Your meteor on day 1 made no difference)/.test(says) && /6 other worlds/.test(says), says);
      const [file] = await Promise.all([page.waitForEvent('download'), lab.getByRole('button', { name: 'Numbers (CSV)' }).click()]);
      const rows = readFileSync(await file.path(), 'utf8').trim().split('\r\n');
      // 6 worlds, each with and without the changes: the start and the last moment
      assert(rows.length === 1 + 6 * 2 * 2 && rows[1].split(',').length === rows[0].split(',').length, `${rows.length} rows, first: ${rows[0]}`);
      const after = await look();
      assert(after.hash === before.hash && after.tick === before.tick, 'the world on screen changed');
      await lab.getByRole('button', { name: 'New test' }).click();
      await lab.getByRole('button', { name: 'Repeat it in other worlds' }).waitFor({ timeout: 15_000 });
      return says;
    });

    await check('Restart keeps the run: "Back to my world" in the notice brings it back, and from there "Back to the other world" leads to the new one', async () => {
      await fresh('two-civs', 12345, 200);
      const mine = await look();
      await holdNotice('Back to my world');
      await ev(() => window.app.restart());
      await frames(3);
      assert((await tick()) === 0, 'the world did not restart');
      const { notice } = await look();
      assert(notice.includes(`You left Two Civilizations on day 1 with ${mine.pop} creatures.`), `the notice does not say which world: "${notice}"`);
      await ev(() => window.app.sim.run(170)); // (long enough to be kept as well)
      const other = await look();
      await clickNotice('Back to my world');
      await waitFor((t) => window.app.sim.tick === t, mine.tick, 10_000);
      assert((await look()).hash === mine.hash, 'another world came back');
      await clickNotice('Back to the other world');
      await waitFor((t) => window.app.sim.tick >= t && window.app.sim.tick < 200, other.tick, 10_000);
    });

    await check('after Restart the panel behind the clock names the world that was left, and one press leads back to it', async () => {
      await fresh('two-civs', 12345, 700);
      const mine = await look();
      await ev(() => {
        window.app.restart();
        window.app.setPaused(true);
      });
      await clockBtn.click();
      const line = page.locator('.back-menu.show .tl-before');
      const says = (await line.innerText()).replace(/\s+/g, ' ');
      assert(says === `You left Two Civilizations on day 2 with ${mine.pop} creatures. Back to it`, says);
      await page.keyboard.press('Escape');
      await ev(() => window.app.safeStep(80)); // the same with a time to go back in
      await clockBtn.press('Enter');
      await line.getByRole('button', { name: 'Back to it' }).press('Enter');
      await waitFor((t) => window.app.sim.tick === t, mine.tick, 10_000);
      assert((await look()).hash === mine.hash, 'another world came back');
      assert(!(await ev(() => document.querySelector('.back-menu').classList.contains('show'))), 'the panel stayed over it');
      return says;
    });

    await check('Restart from an earlier moment keeps the whole run: "Back to my world" leads to its end', async () => {
      await fresh('two-civs', 12345, 0);
      await ev(() => window.app.safeStep(200));
      const mine = await look();
      await ev(() => window.app.jumpTo(60));
      await waitFor(() => !window.app.trip && window.app.sim.tick === 60, null, 30_000);
      await holdNotice('Back to my world');
      await ev(() => {
        window.app.restart();
        window.app.setPaused(true);
      });
      await clickNotice('Back to my world');
      await waitFor((t) => window.app.sim.tick === t, mine.tick, 10_000);
      assert((await look()).hash === mine.hash, 'another world came back');
    });

    await check('"Continue" pressed twice opens the world once: "Back to my world" leads to the one that was left', async () => {
      await fresh('eden', 12345, 0);
      const first = await ev(() => {
        window.app.safeStep(200);
        return window.app.runId;
      });
      await ev(() => {
        window.app.restart(77);
        window.app.setPaused(true);
        window.app.safeStep(170);
      });
      const left = await look();
      await waitFor(async (id) => (await window.app.keeping) && window.app.runId !== id, first);
      await holdNotice('Back to my world');
      await ev((id) => Promise.all([window.app.continueKept(id), window.app.continueKept(id)]).then(() => window.app.setPaused(true)), first);
      assert((await ev(() => window.app.runId)) === first, 'the kept world did not open');
      await clickNotice('Back to my world');
      await waitFor((id) => window.app.runId !== id, first, 10_000);
      const back = await look();
      assert(back.tick === left.tick && back.hash === left.hash, `came back to tick ${back.tick}, left at ${left.tick}`);
    });

    await check('"Start again" after everyone has died: the new world runs, and a pause of the user stays one', async () => {
      await fresh('eden', 12345, 20);
      const scope = await ev(() => {
        const a = window.app;
        const was = a.stopScope;
        a.setStopScope('all');
        a.safeStep(2); // (what stops time is noticed from one tick to the next)
        a.setPaused(false);
        a.enqueue({ kind: 'remove', x: a.sim.worldW / 2, y: a.sim.worldH / 2, radius: 5000 });
        return was;
      });
      await waitFor(() => !window.app.running && window.app.sim.population === 0, null, 20_000);
      await page.locator('.extinct button', { hasText: 'Start again' }).click();
      await waitFor(() => window.app.sim.population > 0 && window.app.sim.tick > 0, null, 10_000);
      const paused = await ev((scope) => {
        const a = window.app;
        a.setStopScope(scope);
        a.setPaused(true);
        a.restart();
        return !a.running;
      }, scope);
      assert(paused, 'Restart set a world going that the user had paused');
    });

    await check('where the browser keeps nothing (storage full, or blocked) "Back to my world" and "Read its story" still work', async () => {
      const { ctx, p } = await openPage(1280, 800, 'keeps nothing', '#run=eden&seed=12345');
      try {
        for (const how of ['full', 'blocked']) {
          await p.addInitScript((how) => {
            window.__full = true;
            Storage.prototype.setItem = () => {
              throw new DOMException('full', 'QuotaExceededError');
            };
            const { put } = IDBObjectStore.prototype;
            if (how === 'full') {
              // the write is accepted and fails when the browser commits it
              IDBObjectStore.prototype.put = function (...a) {
                const r = put.apply(this, a);
                if (window.__full) this.transaction.abort();
                return r;
              };
            } else {
              IDBFactory.prototype.open = () => {
                throw new DOMException('blocked', 'SecurityError');
              };
            }
          }, how);
          await p.goto('about:blank');
          await p.goto(`${url}#run=eden&seed=12345`);
          await p.waitForFunction(() => window.app?.sim && !window.app.startOpen);
          const left = await p.evaluate(async () => {
            const a = window.app;
            a.setPaused(true);
            a.safeStep(200);
            return { kept: await a.keepNow(), tick: a.sim.tick, hash: a.sim.hash() };
          });
          assert(!left.kept, `${how}: the world was kept after all`);
          const leaveAndPress = (label) =>
            p.evaluate((label) => {
              const a = window.app;
              a.restart();
              a.setPaused(true);
              const b = [...document.querySelectorAll('.toasts button')].find((x) => x.textContent === label);
              if (!b) throw new Error(`no "${label}" in "${document.querySelector('.toasts').textContent}"`);
              b.click();
            }, label);
          await leaveAndPress('Back to my world');
          await p.waitForFunction((t) => window.app.sim.tick >= t, left.tick, { timeout: 10_000 });
          const back = await p.evaluate(() => {
            window.app.setPaused(true);
            return { tick: window.app.sim.tick, hash: window.app.sim.hash() };
          });
          assert(back.tick === left.tick && back.hash === left.hash, `${how}: came back to tick ${back.tick}, left at ${left.tick}`);
          await leaveAndPress('Read its story');
          await p.waitForFunction(() => document.querySelector('.story')?.innerText.length > 200, null, { timeout: 10_000 });

          // leaving the page would lose it: the browser asks first (once there is something to lose), and whoever stays is told what to do
          const asks = (n) =>
            p.evaluate(async (n) => {
              const a = window.app;
              a.setPaused(true);
              if (n) a.enqueue({ kind: 'addFood', x: 400, y: 300, radius: 40, amount: 5, stroke: n });
              const kept = await a.keepNow();
              const e = new Event('beforeunload', { cancelable: true });
              window.dispatchEvent(e);
              await new Promise((r) => setTimeout(r, 60));
              return { kept, asked: e.defaultPrevented, notice: document.querySelector('.toasts').innerText.replace(/\s+/g, ' ') };
            }, n);
          await p.evaluate(() => (window.app.restart(), window.app.setPaused(true)));
          const nothing = await asks(0);
          const something = await asks(1);
          assert(!nothing.asked && something.asked && /cannot keep your world.*Save this world/.test(something.notice), `${how}: leaving asks ${nothing.asked} for a new world, ${something.asked} for one with an action in it; notice "${something.notice}"`);
          if (how === 'blocked') continue;
          await p.evaluate(() => (window.__full = false));
          const later = await asks(0);
          assert(later.kept && !later.asked, `with room again the world is ${later.kept ? '' : 'not '}kept, and leaving asks ${later.asked}`);
        }
      } finally {
        await ctx.close();
      }
    });

    /**
     * Leave the page as a user does, without asking the app to keep the world first, then press "Continue" and compare:
     * the moment that was on screen has to come back, to the tick, and the button has to name its day.
     */
    const leaveAndContinue = async (p, how, leave = (page) => page.reload().then(() => page)) => {
      await p.evaluate(() => {
        const a = window.app;
        // before the app makes its copy, and nothing after it: any work there would give the browser the time that a real page has not
        let noted = -1;
        const note = () => {
          if (noted === a.sim.tick) return;
          noted = a.sim.tick;
          localStorage.setItem('left', JSON.stringify({ tick: noted, day: Math.floor(a.sim.state.env.day + 1e-9) + 1, hash: a.sim.hash() })); // (at midnight the day is 1.9999999)
        };
        for (const e of ['beforeunload', 'pagehide']) window.addEventListener(e, note, true);
      });
      p = await leave(p);
      const go = p.locator('.st-kept .st-kept-go').first();
      const there = await go.waitFor({ timeout: 10_000 }).then(() => true, () => false);
      const left = await p.evaluate(() => JSON.parse(localStorage.getItem('left')));
      assert(there, `${how}: left on day ${left.day}, and nothing is offered to go on with`);
      const text = (await go.innerText()).replace(/\s+/g, ' ');
      await p.evaluate(() => {
        const a = window.app;
        const set = a.setPaused;
        a.setPaused = () => set.call(a, true); // hold it still to compare
      });
      await go.click();
      await p.waitForFunction(() => !window.app.startOpen, null, { timeout: 15_000 });
      const back = await p.evaluate(() => (delete window.app.setPaused, { tick: window.app.sim.tick, hash: window.app.sim.hash() }));
      assert(text.includes(`, day ${left.day} `) && back.tick === left.tick && back.hash === left.hash, `${how}: left on day ${left.day}, tick ${left.tick}; the button says "${text}" and leads to tick ${back.tick}`);
      return left;
    };
    /** Run the world on `p` by `n` ticks, without the clock. */
    const stepOn = (p, n) => p.evaluate((n) => (window.app.setPaused(true), window.app.safeStep(n), { tick: window.app.sim.tick, hash: window.app.sim.hash() }), n);
    /** Go to an earlier moment as the time panel does, and wait until it is on screen. */
    const goBackTo = (p, tick) =>
      p.evaluate(async (tick) => {
        const a = window.app;
        a.jumpTo(tick);
        for (let i = 0; i < 400 && (a.trip || !a.history.end); i++) await new Promise((r) => setTimeout(r, 25));
        return a.sim.tick;
      }, tick);
    const wallAt = (p, dx) => p.evaluate((dx) => window.app.enqueue({ kind: 'paintTerrain', x: 300 + dx, y: 300, radius: 14, terrain: 7, stroke: 50 + dx }), dx);

    await check('what is on screen when the page is left comes back, to the tick: after a reload, a closed tab, and at an earlier moment', async () => {
      let { ctx, p } = await openPage(1280, 800, 'leave', '#run=predators&seed=7');
      try {
        const running = async (n) => {
          await stepOn(p, n);
          await p.evaluate(() => (window.app.setSpeed(6), window.app.setPaused(false))); // it runs while the page is left
          await p.waitForTimeout(300);
        };
        await running(700);
        await p.evaluate(() => history.replaceState(null, '', location.pathname));
        await leaveAndContinue(p, 'reload');

        await running(100);
        await leaveAndContinue(p, 'closed tab', async (old) => {
          p = await ctx.newPage();
          const gone = old.waitForEvent('close');
          await old.close({ runBeforeUnload: true });
          await gone;
          await p.goto(url);
          return p;
        });

        // back to just before something the user did, and away without pressing Play
        const at = (await stepOn(p, 0)).tick;
        await p.evaluate(() => {
          const c = window.app.sim.state.agents[0];
          window.app.enqueue({ kind: 'disaster', disaster: 'plague', x: c.x, y: c.y, radius: 150, intensity: 0.8, duration: 300 });
        });
        const end = await stepOn(p, 250);
        await goBackTo(p, at - 40);
        const left = await leaveAndContinue(p, 'earlier moment');
        const label = (await p.locator('.stop-box').innerText()).replace(/\s+/g, ' ');
        assert(left.tick < end.tick && /^You are on day \d+ again, /.test(label), `label "${label}"`);
        await p.locator('.stop-box button', { hasText: 'Back to my world' }).click();
        const forth = await stepOn(p, 0);
        assert(forth.tick === end.tick && forth.hash === end.hash, `the way forth leads to tick ${forth.tick}, the world had got to ${end.tick}`);
        return `left on day ${left.day}, came back there, and on to its end`;
      } finally {
        await ctx.close();
      }
    });

    await check('a world that was left for an earlier moment stays on this device, and after "Continue" everything before can still be gone to and taken back', async () => {
      const { ctx, p } = await openPage(1280, 800, 'way back', '#run=eden&seed=12345');
      try {
        const rows = async (cls) => {
          await p.evaluate(() => window.app.toggleBackMenu(true));
          return p.locator(`.back-menu .${cls}`);
        };
        // Undo at an earlier moment: what came later was in memory only, and the copy of it was written over
        const at = (await stepOn(p, 200)).tick;
        await wallAt(p, 0);
        const first = await stepOn(p, 500);
        await goBackTo(p, at + 250);
        await p.evaluate(() => (history.replaceState(null, '', location.pathname), window.app.undo()));
        let left = await leaveAndContinue(p, 'after Undo at an earlier moment');
        assert(left.tick === at, `Undo led to tick ${left.tick}, the wall was built at ${at}`);
        await (await rows('back-left')).first().click();
        let there = await stepOn(p, 0);
        assert(there.hash === first.hash, `the way back leads to tick ${there.tick}, that world had got to ${first.tick}`);

        // the same with a branch of a branch, which has the slot of the first one
        await goBackTo(p, at + 200);
        await wallAt(p, 60);
        const second = await stepOn(p, 250);
        await goBackTo(p, at + 320);
        await wallAt(p, 120);
        await stepOn(p, 20);
        left = await leaveAndContinue(p, 'branch of a branch');
        const kept = await p.evaluate(() => new Promise((done) => {
          const open = indexedDB.open('artificial-life');
          open.onsuccess = () => {
            const all = open.result.transaction('meta').objectStore('meta').getAll();
            all.onsuccess = () => (open.result.close(), done(all.result.map((m) => m.tick).sort((a, b) => a - b)));
          };
        }));
        assert(JSON.stringify(kept) === JSON.stringify([left.tick, first.tick]), `worlds kept at the ticks ${kept}, expected ${left.tick} and ${first.tick}`);
        await (await rows('back-left')).first().click();
        there = await stepOn(p, 0);
        assert(there.hash === second.hash, `the way back leads to tick ${there.tick}, that branch had got to ${second.tick}`);

        // nothing earlier was kept, but it can be made anew: the panel says so, and the wall can be taken back
        await leaveAndContinue(p, 'again');
        const walls = await rows('back-action');
        const note = await p.locator('.back-menu .tl-opened').innerText();
        assert(/^Earlier moments are kept only while a world is on screen\. You opened this one on day 2, \d\d:\d\d: any moment before that is worked out again from day 1/.test(note), `note "${note}"`);
        const range = p.locator('.back-menu input[type=range]');
        assert((await range.getAttribute('min')) === '0', `the line begins at ${await range.getAttribute('min')}`);
        await p.locator('.back-menu details summary', { hasText: 'Take back what you did' }).click();
        const said = await walls.allInnerTexts();
        assert(said.length === 2 && said.every((t) => t.startsWith('Before: Built a wall')), `"Take back what you did" lists ${JSON.stringify(said)}`);
        await walls.last().click();
        await p.waitForFunction((at) => !window.app.trip && window.app.sim.tick === at, at, { timeout: 15_000 });
        assert(await p.evaluate(() => window.app.sim.state.interventionLog.length === 0 && !window.app.history.end), 'the first wall is still there');
        return `${said.length} walls to take back, 2 worlds kept`;
      } finally {
        await ctx.close();
      }
    });

    await check('a reload loses nothing: the start screen offers to continue the world', async () => {
      const { ctx, p } = await openPage(1280, 800, 'keep', '#run=eden&seed=12345');
      try {
        await p.evaluate(async () => {
          const a = window.app;
          a.setPaused(true);
          for (let i = 0; i < 700; i++) a.sim.step();
          await a.keepNow();
          // what the user does while the clock stands still is kept too
          const c = a.sim.state.agents[0];
          const n = a.sim.population;
          a.enqueue({ kind: 'remove', x: c.x, y: c.y, radius: 60 });
          if (a.sim.population >= n) throw new Error('nobody was removed');
          await a.keepNow();
        });
        const left = await p.evaluate(() => ({ hash: window.app.sim.hash(), tick: window.app.sim.tick }));
        await p.goto(`${url}#`);
        await p.reload();
        const go = p.locator('.st-kept .st-kept-go').first();
        await go.waitFor({ timeout: 15_000 });
        const text = (await go.innerText()).replace(/\s+/g, ' ');
        const filled = await p.locator('.start .btn.primary').count();
        assert(/^Continue: Garden of Eden, day 2 \d+ creatures, /.test(text) && filled === 1 && (await go.getAttribute('class')).includes('primary'), `button "${text}", ${filled} filled buttons`);
        // removed by a small link away from it, and put back as it was
        await p.locator('.st-kept .link', { hasText: 'Remove' }).click();
        await p.locator('.st-undo').waitFor({ timeout: 5000 });
        const without = { shown: await go.count(), start: await p.locator('.st-start.primary').count(), says: await p.locator('.st-kept').innerText() };
        assert(!without.shown && without.start === 1 && /^Removed: Garden of Eden, day 2\. Undo$/.test(without.says.trim()), JSON.stringify(without));
        await p.locator('.st-undo').click();
        await go.waitFor({ timeout: 5000 });
        await p.evaluate(() => {
          const run = window.app.setPaused.bind(window.app);
          window.app.setPaused = () => run(true); // hold it still to compare
        });
        await go.click();
        await p.waitForFunction(() => !window.app.startOpen, null, { timeout: 15_000 });
        const back = await p.evaluate(() => ({ hash: window.app.sim.hash(), tick: window.app.sim.tick }));
        assert(back.hash === left.hash && back.tick === left.tick, `continued at tick ${back.tick}, left at ${left.tick}`);
        // the same world opened in a second tab gets a slot of its own: neither tab overwrites the other's
        const q = await ctx.newPage();
        await q.goto(url);
        await q.locator('.st-kept .st-kept-go').first().click({ timeout: 15_000 });
        await q.waitForFunction(() => window.app && !window.app.startOpen, null, { timeout: 15_000 });
        const ids = [await p.evaluate(() => window.app.runId), await q.evaluate(() => window.app.runId)];
        const said = await q.locator('.toasts .toast').textContent();
        assert(ids[0] !== ids[1] && /open in another tab too/.test(said), `slots ${ids.join(' and ')}, notice "${said}"`);
        // the second tab goes on and keeps its world later: a reload of the first one still offers what was on screen there
        await q.evaluate(async () => {
          const a = window.app;
          a.setPaused(true);
          for (let i = 0; i < 700; i++) a.sim.step();
          await a.keepNow();
        });
        await p.goto(url);
        await go.waitFor({ timeout: 15_000 });
        const own = await go.innerText();
        assert(/, day 2\b/.test(own), `after a reload with a second tab open: ${own}`);
        return text.replace(/\s+/g, ' ');
      } finally {
        await ctx.close();
      }
    });

    await check('a world that is open in another tab is not lost: not by many new worlds, by "Remove" or by a branch of the same name there, nor by a copy that breaks off', async () => {
      const { ctx, p } = await openPage(1280, 800, 'two tabs', '#run=two-civs&seed=5');
      try {
        /** What stands in the storage: the slots, and whether the world in each is whole. */
        const inStore = () =>
          p.evaluate(
            () =>
              new Promise((ok) => {
                const open = indexedDB.open('artificial-life');
                open.onsuccess = () => {
                  const w = open.result.transaction('worlds').objectStore('worlds');
                  const keys = w.getAllKeys();
                  const all = w.getAll();
                  all.onsuccess = () => {
                    open.result.close();
                    ok(Object.fromEntries(keys.result.flatMap((k, i) => (k.includes('#') ? [] : [[k, keys.result.filter((x) => x.startsWith(`${k}#`)).length === all.result[i].pieces]]))));
                  };
                };
              }),
          );
        /** Run on by `n` ticks after one more action, and keep the world; then stand still. */
        const goOn = (page, n, x = 300) =>
          page.evaluate(
            async ([n, x]) => {
              const a = window.app;
              a.setPaused(true);
              a.enqueue({ kind: 'paintTerrain', x, y: 300, radius: 14, terrain: 7, stroke: x });
              a.safeStep(n);
              const kept = await a.keepNow();
              return { id: a.runId, kept, tick: a.sim.tick, hash: a.sim.hash() };
            },
            [n, x],
          );
        const goBack = (page, tick) =>
          page.evaluate(async (tick) => {
            const a = window.app;
            a.jumpTo(tick);
            for (let i = 0; i < 400 && (a.trip || !a.history.end); i++) await new Promise((r) => setTimeout(r, 25));
          }, tick);
        const cont = async (page, id) => {
          await page.evaluate((id) => window.app.continueKept(id), id);
          return page.evaluate(() => (window.app.setPaused(true), { id: window.app.runId, tick: window.app.sim.tick, hash: window.app.sim.hash() }));
        };

        const mine = await goOn(p, 200);
        const q = await ctx.newPage();
        await q.goto(`${url}#run=eden&seed=1`);
        await q.waitForFunction(() => window.app?.sim && !window.app.startOpen);
        for (let i = 0; i < 9; i++) {
          await q.evaluate(() => window.app.restart());
          await goOn(q, 5);
          await q.waitForTimeout(80); // (the clean-up comes after the copy)
        }
        const slots = await inStore();
        assert(slots[mine.id] && Object.keys(slots).length <= 9, `after nine new worlds in another tab: ${JSON.stringify(slots)}, this tab has ${mine.id}`);

        // a branch, left for the first world again and opened in the other tab: the next branch here gets another name
        await goBack(p, 60);
        const branch = await goOn(p, 50, 340);
        assert(branch.kept && branch.id !== mine.id, `the branch is kept in ${branch.id}`);
        await cont(p, mine.id);
        const there = await cont(q, branch.id);
        assert(there.id === branch.id && there.hash === branch.hash, `the other tab opened ${JSON.stringify(there)}, not ${JSON.stringify(branch)}`);
        await goBack(p, 60);
        await goOn(p, 0, 380);
        await p.waitForTimeout(150);
        const second = await goOn(p, 30, 420);
        assert(second.kept && second.id !== branch.id && second.id !== mine.id, `both tabs keep their world in ${second.id}`);

        // the first world was taken off this device in the other tab, while an earlier moment of it is on screen here
        await cont(p, mine.id);
        await goBack(p, 90);
        await p.evaluate(() => window.app.keepNow());
        await q.evaluate(
          (id) =>
            new Promise((ok) => {
              const open = indexedDB.open('artificial-life');
              open.onsuccess = () => {
                const tx = open.result.transaction(['worlds', 'meta'], 'readwrite');
                tx.objectStore('meta').delete(id);
                tx.objectStore('worlds').delete(IDBKeyRange.bound(id, `${id}@\uffff`));
                tx.oncomplete = () => (open.result.close(), ok());
              };
            }),
          mine.id,
        );
        const moment = await p.evaluate(async () => {
          const a = window.app;
          a.markChanged();
          return { kept: await a.keepNow(), id: a.runId, tick: a.sim.tick, hash: a.sim.hash() };
        });
        const opened = await q.evaluate(async (id) => (await window.app.continueKept(id), window.app.setPaused(true), { tick: window.app.sim.tick, hash: window.app.sim.hash() }), moment.id);
        assert(moment.kept && opened.tick === moment.tick && opened.hash === moment.hash, `the moment on screen (tick ${moment.tick}) opened as tick ${opened.tick}`);

        // a copy that breaks off in the middle leaves the one before as it was
        const last = await goOn(p, 20, 460);
        const broken = await p.evaluate(async () => {
          const { put } = IDBObjectStore.prototype;
          let n = 0;
          IDBObjectStore.prototype.put = function (...a) {
            if (++n > 3) throw new RangeError('out of memory');
            return put.apply(this, a);
          };
          const a = window.app;
          a.safeStep(20);
          const kept = await a.keepNow();
          IDBObjectStore.prototype.put = put;
          return kept;
        });
        const after = await inStore();
        assert(last.kept && !broken && Object.values(after).every(Boolean) && last.id in after, `after a copy that broke off (kept: ${broken}): ${JSON.stringify(after)}`);
        return `${Object.keys(after).length} worlds, all whole`;
      } finally {
        await ctx.close();
      }
    });

    await check('the browser looks in advance how much room there is: a tiny write when the page opens and every half a minute while the world runs, which ends by itself and leaves nothing behind', async () => {
      const { ctx, p } = await openPage(1280, 800, 'room');
      try {
        await p.addInitScript(() => {
          const writes = (window.__writes = []);
          const { transaction } = IDBDatabase.prototype;
          IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
            const tx = transaction.call(this, stores, mode, ...rest);
            if (mode !== 'readwrite') return tx;
            const w = { tiny: stores === 'meta', ended: false };
            writes.push(w);
            const { commit } = tx;
            tx.commit = () => ((w.ended = true), commit.call(tx));
            return tx;
          };
        });
        await p.goto('about:blank');
        await p.goto(`${url}#run=eden&seed=1`);
        await p.waitForFunction(() => window.app?.sim && !window.app.startOpen && window.__writes.length > 0, null, { timeout: 15_000 });
        const seen = await p.evaluate(async () => {
          const a = window.app;
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const first = window.__writes[0];
          await wait(400);
          const soon = window.__writes.filter((w) => w.tiny).length;
          a.setPaused(true);
          await a.keepNow();
          const { now } = performance;
          performance.now = () => now.call(performance) + 31_000; // half a minute later
          await wait(300);
          const still = window.__writes.filter((w) => w.tiny).length;
          a.setPaused(false);
          await wait(300);
          performance.now = now;
          const left = await new Promise((ok) => {
            const open = indexedDB.open('artificial-life');
            open.onsuccess = () => {
              const keys = open.result.transaction('meta').objectStore('meta').getAllKeys();
              keys.onsuccess = () => (open.result.close(), ok(keys.result.filter((k) => k !== a.runId)));
            };
          });
          return { first, soon, still, later: window.__writes.filter((w) => w.tiny).length, ended: window.__writes.every((w) => w.ended), left };
        });
        assert(seen.first.tiny && seen.soon === 1 && seen.still === 1 && seen.later === 2 && seen.ended && !seen.left.length, `writes: ${JSON.stringify(seen)}`);
      } finally {
        await ctx.close();
      }
    });
  });

  // =================================================================== save / load
  await section('save and load', async () => {
    await fresh('eden', 12345, 0);
    // a run with a few interventions, so the save carries an intervention log
    {
      await stepN(20);
      await page.keyboard.press('4');
      const g = await ev(() => window.__ui.findTerrain(3, 3));
      let t = await tick();
      await clickWorld(g.x, g.y);
      await waitTick(t + 1);
      await stepN(30);
      await page.keyboard.press('8');
      await openTool();
      await chip('.tool-panel .rows.two', 'Blight').click();
      t = await tick();
      await page.locator('.tool-panel .tp-whole .btn').click();
      await waitTick(t + 1);
      await page.keyboard.press('Escape');
      await stepN(300 - (await tick()));
    }
    let savedPath = '';
    let saved = null;
    /** Answer "Load it" when the app asks before a load replaces the run; true when it asked. */
    const acceptLoad = async (timeout = 3000) => {
      const btn = page.locator('.modal.confirm button', { hasText: 'Load it' });
      try {
        await btn.waitFor({ state: 'visible', timeout });
      } catch {
        return false;
      }
      await btn.click();
      return true;
    };
    let asked = false;
    const loadThroughChooser = async (trigger, path, { replaces = true } = {}) => {
      const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 30_000 }), trigger()]);
      await fc.setFiles(path);
      if (replaces) asked = await acceptLoad();
    };
    await check('Save this world downloads valid JSON', async () => {
      await openDrawer();
      const st = await ev(() => ({ tick: window.app.sim.tick, hash: window.app.sim.hash(), n: window.app.sim.state.agents.length }));
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), toolBtn('.drawer', 'Save this world').click()]);
      savedPath = join(tmp, dl.suggestedFilename());
      await dl.saveAs(savedPath);
      const json = JSON.parse(readFileSync(savedPath, 'utf8'));
      assert(json && typeof json === 'object' && JSON.stringify(json).length > 1000, 'not a save');
      saved = { ...st, name: dl.suggestedFilename() };
      const day = await ev(() => Math.floor(window.app.sim.state.env.day) + 1);
      assert(dl.suggestedFilename() === `artificial-life_eden_seed${json.state.config.seed}_day${day}_t${st.tick}.json`, dl.suggestedFilename());
      // where the file goes and how to open it again, without claiming what the browser does not tell
      const t = await page.locator('.toasts .toast').textContent();
      assert(t.includes(`goes to your Downloads folder as ${dl.suggestedFilename()} (`) && t.includes('To open it again, choose "Load a saved world"'), `notice "${t}"`);
      return `${dl.suggestedFilename()} (${(readFileSync(savedPath).length / 1024).toFixed(0)} kB)`;
    });
    await check('Load a saved world restores the saved state (tick and hash)', async () => {
      assert(savedPath, 'no save file');
      const contHash = await stepN(40);
      await stepN(25);
      await openDrawer();
      await loadThroughChooser(() => toolBtn('.drawer', 'Load a saved world').click(), savedPath);
      // the run that was on screen is kept on the device, so there is nothing to ask
      assert(!asked, 'a question before the load, although the replaced run is kept');
      await waitFor((t) => window.app.sim.tick === t, saved.tick);
      assert((await page.locator('.toasts .toast-act').first().textContent()) === 'Back to my world', 'the notice offers no way back to the run that was replaced');
      const st = await ev(() => ({ tick: window.app.sim.tick, hash: window.app.sim.hash() }));
      assert(st.tick === saved.tick && st.hash === saved.hash, `loaded tick ${st.tick} hash ${st.hash}, saved ${saved.tick} ${saved.hash}`);
      const after = await stepN(40);
      assert(after === contHash, 'continuing after the load diverges from the original run');
      const t = await page.locator('.toasts .toast').textContent();
      assert(t.startsWith(`Loaded ${saved.name}: day `) && t.includes('Back to my world'), `confirmation "${t}"`);
      return `tick ${st.tick}, hash ${st.hash}`;
    });
    await check('Replay after loading reproduces the saved state', async () => {
      const log = await ev(() => window.app.sim.state.interventionLog.length);
      assert(log >= 2, `the save has ${log} interventions`);
      await openDrawer();
      await sleep(300);
      await page.locator('.drawer button', { hasText: 'Replay my' }).click();
      assert((await tick()) === 0, 'replay did not restart');
      const h = await stepN(saved.tick);
      assert(h === saved.hash, `replayed hash ${h} vs saved ${saved.hash}`);
      return `${log} interventions replayed to tick ${saved.tick}`;
    });
    await check('an invalid file shows an error and the run goes on', async () => {
      const bad = join(tmp, 'broken.json');
      writeFileSync(bad, '{"version": 999, "nope": true');
      const t0 = await tick();
      await openDrawer();
      await loadThroughChooser(() => toolBtn('.drawer', 'Load a saved world').click(), bad);
      await page.locator('.toasts .toast-error').waitFor({ timeout: 15_000 });
      const msg = await page.locator('.toasts .toast-error').textContent();
      assert(/^broken\.json is damaged and cannot be loaded\..*not valid JSON.*Your current world was not changed\./.test(msg), `error "${msg}"`);
      await ev(() => window.app.setPaused(false));
      await waitFor((t) => window.app.sim.tick > t + 3, t0); // the run goes on
      await ev(() => window.app.setPaused(true));
      const bad2 = join(tmp, 'wrong-version.json');
      writeFileSync(bad2, JSON.stringify({ version: 999, state: {} }));
      await openDrawer();
      await loadThroughChooser(() => toolBtn('.drawer', 'Load a saved world').click(), bad2);
      await page.locator('.toasts .toast-error', { hasText: 'wrong-version.json' }).waitFor({ timeout: 15_000 });
      return msg.slice(0, 90);
    });
    await check('dropping a save file on the window loads it', async () => {
      const text = readFileSync(savedPath, 'utf8');
      await ev((text) => {
        const dt = new DataTransfer();
        dt.items.add(new File([text], 'dropped.json', { type: 'application/json' }));
        window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
        const shown = document.querySelector('.drop').classList.contains('show');
        const label = document.querySelector('.drop').textContent;
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        if (!shown) throw new Error('drop overlay not shown on dragenter');
        if (label !== 'Drop a saved world (.json) to load it') throw new Error(`drop overlay says "${label}"`);
      }, text);
      await acceptLoad();
      await waitFor((t) => window.app.sim.tick === t, saved.tick);
      assert(!(await ev(() => document.querySelector('.drop').classList.contains('show'))), 'drop overlay stuck');
    });
    await check('Ctrl+S saves, Ctrl+O opens the file chooser', async () => {
      await page.locator('canvas.world').focus();
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.keyboard.press('Control+s')]);
      assert(dl.suggestedFilename().endsWith('.json'), dl.suggestedFilename());
      await stepN(5);
      await loadThroughChooser(() => page.keyboard.press('Control+o'), savedPath);
      await waitFor((t) => window.app.sim.tick === t, saved.tick);
    });
    await check('Load a saved world on the start screen loads it and starts', async () => {
      await stepN(7);
      await page.locator('.exp-btn').click();
      await loadThroughChooser(() => page.locator('.st-links .link', { hasText: 'Load a saved world' }).click(), savedPath);
      await waitFor((t) => window.app.sim.tick >= t && !window.app.startOpen, saved.tick);
      const st = await ev(() => ({ open: window.app.startOpen, running: window.app.running, id: window.app.sim.state.scenarioId, top: document.querySelector('.exp-name').textContent }));
      await ev(() => window.app.setPaused(true));
      assert(!st.open && st.running && st.id === 'eden' && st.top === 'Garden of Eden', JSON.stringify(st));
    });

    // ---- what a file can hold: a replay under way, damage, an older or a newer version, an unknown experiment
    const loadBtn = () => toolBtn('.drawer', 'Load a saved world').click();
    const replayBtn = () => page.locator('.drawer button', { hasText: 'Replay my' });
    const notice = () => page.locator('.toasts .toast').textContent();
    /** Write a changed copy of the save, load it through Settings and return the notice. */
    const loadChanged = async (name, change) => {
      const f = JSON.parse(readFileSync(savedPath, 'utf8'));
      change(f);
      const path = join(tmp, name);
      writeFileSync(path, JSON.stringify(f));
      await openDrawer();
      await loadThroughChooser(loadBtn, path);
      await page.locator('.toasts .toast', { hasText: name }).waitFor({ timeout: 5000 });
      return notice();
    };
    await check('Replay in the middle of a replay keeps what has still to happen again', async () => {
      await openDrawer();
      await loadThroughChooser(loadBtn, savedPath);
      await waitFor((t) => window.app.sim.tick === t, saved.tick);
      await sleep(300);
      const label = await replayBtn().textContent();
      assert(label === 'Replay my 2 actions', `button "${label}"`);
      await replayBtn().click();
      await stepN(5); // nothing has happened again yet
      await sleep(300);
      assert((await replayBtn().textContent()) === label && !(await replayBtn().isDisabled()), `during the replay: "${await replayBtn().textContent()}", disabled ${await replayBtn().isDisabled()}`);
      await replayBtn().click();
      assert((await tick()) === 0 && /Your 2 actions will happen again/.test(await notice()), `tick ${await tick()}, notice "${await notice()}"`);
      const h = await stepN(saved.tick);
      assert(h === saved.hash, `hash ${h} after the second replay, saved ${saved.hash}`);
    });
    await check('a damaged save gives one notice: first that it was loaded, then what was repaired', async () => {
      const t = await loadChanged('damaged.json', ({ state: s }) => {
        s.agents[0].food = 'lots';
        s.stats.samples[0].population = 'many';
        s.stats.chronicle.doubled = -1e9; // used to freeze the app at the next sample
        s.disasters.push({ id: 9, kind: 'drought', x: 9, y: 9, radius: 9, startTick: s.tick, duration: 900, intensity: 0.5, active: true, killed: '<b>9</b>' });
      });
      assert(t.startsWith('Loaded damaged.json: day 1, ') && /Some of it was damaged and has been repaired: creatures, the charts and disasters\./.test(t), `notice "${t}"`);
      await sleep(600);
      assert((await page.locator('.toasts .toast').count()) === 1 && (await notice()) === t, `replaced by "${await notice()}"`);
      await stepN(120);
      assert((await tick()) === saved.tick + 120, 'the damaged world does not run');
      return t.slice(0, 160);
    });
    await check('a save of an older version loads, and a replay tells that the rules have changed', async () => {
      const t = await loadChanged('older.json', (f) => (f.version = f.state.version = 1));
      assert(t.startsWith('Loaded older.json: day 1, ') && /made with an older version/.test(t), `notice "${t}"`);
      await openDrawer();
      await sleep(300);
      await replayBtn().click();
      const r = await notice();
      assert(/Your 2 actions will happen again/.test(r) && /its rules have changed since/.test(r), `notice "${r}"`);
      return r;
    });
    await check('a save of a newer version is refused with a clear message', async () => {
      const before = await ev(() => window.app.sim.hash());
      const t = await loadChanged('newer.json', (f) => (f.version = 99));
      assert(/^newer\.json was made by a newer version\..*Your current world was not changed\.$/.test(t), `notice "${t}"`);
      assert((await ev(() => window.app.sim.hash())) === before, 'the run changed');
      return t;
    });
    await check('a save of an experiment this version does not have goes on, but is not restarted as another one', async () => {
      const t = await loadChanged('unknown.json', (f) => (f.state.scenarioId = 'moon-base'));
      assert(t.startsWith('Loaded unknown.json'), `notice "${t}"`);
      const at = await tick();
      await openDrawer();
      await sleep(300);
      for (const [btn, what] of [[replayBtn(), 'replay'], [toolBtn('.drawer', 'Restart'), 'restart']]) {
        await btn.click();
        assert(new RegExp(`^Cannot ${what}\\..*does not have \\("moon-base"\\)`).test(await notice()), `${what}: "${await notice()}"`);
        assert((await tick()) === at, `${what} replaced the world`);
      }
      await stepN(20);
      assert((await tick()) === at + 20, 'the world does not go on');
    });
    await check('where the browser cannot keep a run, loading asks: Keep my world, and Save mine first', async () => {
      await fresh('two-civs', 777, 200);
      await ev(() => {
        window.app.keepNowReal = window.app.keepNow;
        window.app.keepNow = () => Promise.resolve(false); // as in a private window
      });
      try {
        const mine = await ev(() => window.app.sim.hash());
        const ask = async () => {
          await openDrawer();
          const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 30_000 }), loadBtn()]);
          await fc.setFiles(savedPath);
          await page.locator('.modal.confirm').waitFor({ state: 'visible', timeout: 5000 });
        };
        await ask();
        await page.locator('.modal.confirm button', { hasText: 'Keep my world' }).click();
        await sleep(300);
        assert((await ev(() => window.app.sim.hash())) === mine && /Nothing was loaded/.test(await notice()), `notice "${await notice()}"`);
        await ask();
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.locator('.modal.confirm button', { hasText: 'Save mine first' }).click()]);
        await waitFor((t) => window.app.sim.tick === t, saved.tick);
        const file = JSON.parse(readFileSync(await dl.path(), 'utf8'));
        assert(file.state.scenarioId === 'two-civs' && file.tick === 200, `saved ${file.state.scenarioId} at tick ${file.tick}`);
        const t = await notice();
        assert(/^Loaded .*The world you had before is in your Downloads folder\.$/.test(t), `notice "${t}"`);
        return dl.suggestedFilename();
      } finally {
        await ev(() => (window.app.keepNow = window.app.keepNowReal));
      }
    });
    await check('the choice about random disasters on the start screen survives a save and a replay', async () => {
      await page.locator('.exp-btn').click();
      await page.locator('.st-item', { has: page.locator('.st-item-name', { hasText: exact('Survival of the Fittest') }) }).click();
      await ev(() => (document.querySelector('.st-detail .fold').open = true));
      await page.locator('#st-seed').fill('5');
      const sw = page.locator('.st-disasters input').first(); // the second one is "Start paused"
      assert(await sw.isChecked(), 'this experiment starts with random disasters');
      await page.locator('.st-disasters label').first().click();
      await page.locator('.st-start').click();
      await waitFor(() => !window.app.startOpen && window.app.sim.state.scenarioId === 'fittest');
      await ev(() => window.app.setPaused(true));
      await ev(() => window.app.enqueue({ kind: 'addFood', x: 500, y: 400, radius: 30, amount: 2 }));
      await stepN(10);
      const rate = () => ev(() => window.app.sim.config.disasterRate);
      assert((await rate()) === 0, `random disasters ${await rate()} after Start`);
      await openDrawer();
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), toolBtn('.drawer', 'Save this world').click()]);
      const path = join(tmp, 'quiet.json');
      await dl.saveAs(path);
      await fresh('eden', 1, 5);
      await openDrawer();
      await loadThroughChooser(loadBtn, path);
      await waitFor(() => window.app.sim.state.scenarioId === 'fittest');
      await sleep(300);
      await replayBtn().click();
      assert((await tick()) === 0 && (await rate()) === 0, `tick ${await tick()}, random disasters ${await rate()} after the replay`);
      await toolBtn('.drawer', 'Restart').click();
      assert((await rate()) === 0, `random disasters ${await rate()} after Restart`);
      await ev(() => window.app.showSettings(false));
    });
  });

  // =================================================================== notices
  await section('notices', async () => {
    // Evolution Laboratory schedules a climate shift on day 3 (tick 1200): a major event, so a notice
    const toBefore = async (t) => {
      await fresh('evolab', 12345, t);
      await ev(() => {
        const a = window.app;
        const evs = a.sim.state.events;
        a.lastEventId = evs.length ? evs[evs.length - 1].id : 0; // only what happens from now on
        a.pendingEvent = null;
        a.lastEventToast = -Infinity;
        a.toaster.clear();
      });
    };
    let first = null;
    await check('a scheduled disaster raises one short notice at the bottom centre of the map', async () => {
      await toBefore(1195);
      await stepN(8);
      await page.locator('.toasts .toast-major, .toasts .toast-good').first().waitFor({ timeout: 15_000 });
      first = await ev(() => {
        const t = document.querySelector('.toasts .toast');
        const r = t.getBoundingClientRect();
        const s = document.querySelector('.stage').getBoundingClientRect();
        return { text: t.textContent, n: document.querySelectorAll('.toasts .toast').length, cx: (r.left + r.right) / 2, scx: (s.left + s.right) / 2, bottom: s.bottom - r.bottom, w: r.width, at: performance.now() };
      });
      assert(first.n === 1 && /Climate shift/.test(first.text), JSON.stringify(first));
      assert(Math.abs(first.cx - first.scx) < 2 && first.bottom >= 8 && first.bottom < 120 && first.w <= 560, `placed at ${JSON.stringify(first)}`);
      assert(first.text.length < 160, `notice is ${first.text.length} characters long`);
      return first.text;
    });
    await check('the next notice waits at least 8 s', async () => {
      if (!first) throw new Error('no first notice');
      // day 5 (tick 2400) brings the next climate shift
      await ev(() => {
        const a = window.app;
        for (let i = a.sim.tick; i < 2405; i++) a.sim.step();
      });
      await sleep(800);
      const soon = await ev(() => [...document.querySelectorAll('.toasts .toast')].map((t) => t.textContent));
      await page.waitForFunction((t) => [...document.querySelectorAll('.toasts .toast')].some((x) => x.textContent !== t && /Climate shift|cold/i.test(x.textContent)), first.text, { timeout: 12_000, polling: 200 });
      const at = await ev(() => performance.now());
      const gap = (at - first.at) / 1000;
      assert(!soon.some((t) => t !== first.text && /cold/i.test(t)), `second notice right away: ${soon}`);
      // first.at is read after the first notice was already on screen, so the measured gap runs a little short
      assert(gap >= 7.5, `second notice after ${gap.toFixed(1)} s`);
      return `${gap.toFixed(1)} s apart`;
    });
    await check('the dismiss button closes a notice', async () => {
      await page.locator('.toasts .toast .toast-x').first().click();
      assert((await page.locator('.toasts .toast').count()) === 0, 'notice still shown');
    });
    await check('with notices off, the same event raises none', async () => {
      await openDrawer();
      await toggleCtl('.drawer', 'Pop-up notices').click();
      await ev(() => window.app.showSettings(false));
      await toBefore(1195);
      await stepN(8);
      await sleep(1200);
      const n = await ev(() => document.querySelectorAll('.toasts .toast-major, .toasts .toast-good').length);
      await openDrawer();
      await toggleCtl('.drawer', 'Pop-up notices').click();
      await ev(() => window.app.showSettings(false));
      assert(n === 0, `${n} notices with notices turned off`);
    });
    await check('never more than one notice at a time (whole session so far)', async () => {
      const st = await ev(() => ({ max: window.__toastMax, n: window.__toastLog.length, kinds: [...new Set(window.__toastLog.map((t) => t.cls.replace(/^toast /, '')))] }));
      assert(st.max <= 1, `${st.max} notices at once`);
      return `${st.n} notices shown, kinds ${st.kinds.join(', ')}`;
    });
    // time stops for the death of a favorite, and the "Paused" label tells it; with "Never" in Settings a notice does
    for (const stops of ['mine', 'never']) {
      await check(`the star makes a favorite: its death is told ${stops === 'mine' ? 'by the "Paused" label' : 'by a notice when time never stops'}, once, with the way on to a living child, who takes over the star`, async () => {
        await fresh('eden', 12345, 1500);
        const who = await ev((stops) => {
          const s = window.app.sim;
          window.app.setStopScope(stops);
          const a = s.state.agents.find((x) => x.children.some((c) => s.getAgent(c)));
          window.app.select(a.id);
          window.app.setTab('inspector');
          return { id: a.id, name: a.name };
        }, stops);
        await sleep(200);
        await page.locator('.pane-inspector .insp-fav').click();
        const star = await ev(() => ({ pressed: document.querySelector('.pane-inspector .insp-fav').getAttribute('aria-pressed'), kept: window.app.sim.state.favorites }));
        assert(star.pressed === 'true' && star.kept?.join() === String(who.id), JSON.stringify(star));
        if (stops === 'never') await holdNotice('Go on with');
        await ev((id) => {
          const a = window.app;
          a.select(-1);
          a.toaster.clear();
          a.lastEventToast = -Infinity;
          a.sim.getAgent(id).health = 0;
          a.stepOnce();
        }, who.id);
        if (stops === 'never') await page.locator('.toasts .toast', { hasText: who.name }).waitFor({ timeout: 15_000 });
        else await sleep(1800); // a notice would have come by now
        const told = await ev(() => ({ label: document.querySelector('.stop-box').textContent, notice: document.querySelector('.toasts .toast')?.textContent ?? '' }));
        const [here, there] = stops === 'mine' ? [told.label, told.notice] : [told.notice, told.label];
        assert(here.includes(who.name) && /died of .*\..*Go on with \S+/i.test(here) && !there.includes(who.name), JSON.stringify(told));
        if (stops === 'mine') await page.locator('.pill-go', { hasText: 'Go on with' }).click();
        else await clickNotice('Go on with');
        const next = await ev(() => ({ sel: window.app.view.selectedId, follow: window.app.followId, parents: window.app.sim.getAgent(window.app.view.selectedId)?.parents, kept: window.app.sim.state.favorites }));
        assert(next.parents?.includes(who.id) && next.follow === next.sel && next.kept.includes(next.sel), JSON.stringify(next));
        await ev(() => window.app.stopFollow());
        return here;
      });
    }
    await check('a notice does not outlive the creature it is about: "is healed" goes, or says what is true while it is read; a button names a child that is alive', async () => {
      await fresh('eden', 12345, 1500);
      const notice = () => ev(() => ({ text: document.querySelector('.toasts .toast-body')?.textContent ?? '', acts: [...document.querySelectorAll('.toasts .toast-act')].map((b) => b.textContent) }));
      const die = (id) =>
        ev((id) => {
          window.app.sim.getAgent(id).health = 0;
          window.app.stepOnce();
        }, id);
      const heal = async () => {
        await holdNotice('Undo');
        const who = await ev(() => {
          const a = window.app;
          const s = a.sim;
          a.setStopScope('never');
          a.toaster.clear();
          a.favNews.clear();
          a.favNews.toldAt = a.lastEventToast = -Infinity; // (news of somebody without a star keeps 25 s from other news)
          const c = s.state.agents.find((x) => x.alive && x.health > 0.6 * x.traits.maxHealth && x.children.filter((k) => s.getAgent(k)).length > 1);
          c.health *= 0.5;
          a.enqueue({ kind: 'boostAgent', id: c.id });
          return { id: c.id, name: c.name };
        });
        await frames(2); // (a paused world takes note of it with the next frame)
        return who;
      };
      await page.mouse.move(700, 20);
      const a = await heal();
      const was = await notice();
      await die(a.id);
      await waitFor(() => !/ is healed/.test(document.querySelector('.toasts .toast')?.textContent ?? ''), null, 5000);
      // then the news of its death, with the way on; that child dies as well
      await holdNotice('Go on with');
      await page.locator('.toasts .toast', { hasText: `${a.name}, whom you helped` }).waitFor({ timeout: 15_000 });
      const told = await notice();
      const child = await ev((name) => window.app.sim.state.agents.find((x) => x.alive && x.name === name)?.id, told.acts[0]?.replace('Go on with ', ''));
      assert(was.text.startsWith(`${a.name} is healed`) && child !== undefined, JSON.stringify([was, told]));
      await die(child);
      await waitFor((t) => document.querySelector('.toasts .toast-act')?.textContent !== t, told.acts[0], 5000);
      const after = await notice();
      const alive = await ev((name) => window.app.sim.state.agents.some((x) => x.alive && x.name === name), after.acts[0]?.replace('Go on with ', ''));
      assert(after.text === told.text && (alive || after.acts[0] === 'Read its story'), `${JSON.stringify(after)} after ${JSON.stringify(told)}`);
      // the pointer over it: it stays, and says what is true
      const b = await heal();
      await page.locator('.toasts .toast-body').hover();
      await die(b.id);
      await waitFor(() => !/ is healed/.test(document.querySelector('.toasts .toast')?.textContent ?? ''), null, 5000);
      const read = await notice();
      await page.mouse.move(700, 20);
      assert(new RegExp(`^${b.name} (died|was) .*\\. Undo goes back to before you helped it\\.$`).test(read.text) && read.acts.join() === 'Undo', JSON.stringify(read));
      return read.text;
    });
    await check('a meteor of your own that hits somebody you met, or a favorite: Undo comes first, then the way on, and it brings them back', async () => {
      await fresh('eden', 12345, 1500);
      const who = await ev(() => {
        const a = window.app;
        const c = a.sim.state.agents.find((x) => x.alive && x.children.some((k) => a.sim.getAgent(k)));
        a.setStopScope('mine');
        a.setSpeed(2);
        a.select(c.id);
        a.settings.disaster = 'meteor';
        a.lastEventToast = -Infinity;
        return { id: c.id, name: c.name };
      });
      const strike = async () => {
        const at = await ev((id) => {
          window.app.setTool('disaster'); // (it is put away by itself some seconds after a strike)
          const { x, y } = window.app.sim.getAgent(id);
          return { x, y };
        }, who.id);
        await clickWorld(at.x, at.y);
        await waitFor((id) => !window.app.sim.getAgent(id), who.id, 10_000).catch(async () => {
          throw new Error(`the meteor missed: ${await ev((id) => JSON.stringify({ last: window.app.sim.state.interventionLog.at(-1), it: (({ x, y }) => ({ x, y }))(window.app.sim.getAgent(id)), tool: window.app.tool.id }), who.id)}`);
        });
      };
      const back = () => waitFor((id) => Boolean(window.app.sim.getAgent(id)), who.id, 10_000);
      await holdNotice('Undo');
      await strike();
      const notice = page.locator('.toasts .toast', { hasText: who.name });
      await notice.waitFor({ timeout: 15_000 });
      const met = { text: await notice.locator('.toast-body').textContent(), acts: await notice.locator('.toast-act').allTextContents() };
      await clickNotice('Undo');
      await back();
      await ev((id) => {
        window.app.markFavorite(id, true);
        window.app.toaster.clear();
        window.app.setPaused(false);
      }, who.id);
      await strike();
      await waitFor(() => !window.app.running, null, 10_000);
      const star = { text: await page.locator('.stop-box .pill-name').textContent(), acts: await ev(() => [...document.querySelectorAll('.stop-ways button')].filter(window.__ui.visible).map((b) => b.textContent)) };
      await page.locator('.pill-undo').click();
      await back();
      await ev(() => {
        window.app.setPaused(true);
        window.app.setTool('inspect');
      });
      assert(/, whom you met on day \d+, ?was killed by your meteor, /.test(met.text) && met.acts[0] === 'Undo' && /^(Go on with \S+|Read its story)$/.test(met.acts[1]) && met.acts.length === 2, JSON.stringify(met));
      assert(star.text === `Paused. ${who.name}, your favorite, was killed by your meteor.` && star.acts[0] === 'Undo' && /^(Go on with \S+|Read its story)$/.test(star.acts[1]) && star.acts[2] === 'Go on' && star.acts.length === 3, JSON.stringify(star));
      assert(await ev(() => document.querySelector('.stop-box').textContent === 'Paused'), 'the label still tells of a death that did not happen');
      return `${met.text} ${met.acts.join(', ')}`;
    });
    await check('at 150% zoom the label with Undo is whole and clear of the options of the tool, in one line or open', async () => {
      const main = page;
      const { ctx, p } = await openPage(911, 512, 'label at 150%', '#run=eden&seed=12345');
      try {
        page = p;
        await ev(() => {
          const a = window.app;
          const c = a.sim.state.agents.find((x) => x.alive);
          document.querySelector('.wl-x')?.click();
          a.setPaused(true);
          a.safeStep(1);
          a.markFavorite(c.id, true);
          a.setTool('disaster');
          a.toolPanel.fold(true);
          a.enqueue({ kind: 'disaster', disaster: 'meteor', x: c.x, y: c.y, radius: 40, intensity: 1, duration: 1 });
          a.setPaused(false);
        });
        await waitFor(() => !window.app.running, null, 10_000);
        const out = [];
        for (const folded of [true, false]) {
          await ev((f) => window.app.toolPanel.fold(f), folded);
          await sleep(700);
          const st = await ev(() => {
            const box = (q) => document.querySelector(q).getBoundingClientRect();
            const b = box('.stop-box');
            const parts = [...document.querySelectorAll('.stop-box .pill, .stop-ways button')].filter(window.__ui.visible);
            const cut = parts.filter((e) => ((r) => r.left < b.left - 1 || r.right > b.right + 1 || r.bottom > b.bottom + 1)(e.getBoundingClientRect())).map((e) => e.textContent);
            const over = ['.tool-panel', '.rail', '.map-tr', '.zoom'].filter((q) => ((r) => r.width && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top)(box(q)));
            return { parts: parts.length, cut, over, inside: b.right <= box('.stage').right && b.bottom <= box('.stage').bottom, width: Math.round(b.width) };
          });
          assert(st.parts === 4 && !st.cut.length && !st.over.length && st.inside, `options ${folded ? 'in one line' : 'open'}: ${JSON.stringify(st)}`);
          out.push(st.width);
        }
        return `${out.join(' and ')} px wide`;
      } finally {
        page = main;
        await ctx.close();
      }
    });
    await check('why time stopped is not told behind the open options of a tool: on a phone they fold once, and can be opened again', async () => {
      const main = page;
      const said = [];
      for (const [w, h] of [[390, 664], [844, 390]]) {
        const { ctx, p } = await openPage(w, h, `options at a stop, ${w}`, '#run=eden&seed=12345', { hasTouch: true, isMobile: true });
        try {
          page = p;
          const look = () => ev(() => {
            const label = document.querySelector('.stop-box');
            return { folded: window.app.toolPanel.folded, seen: window.__ui.visible(label) && getComputedStyle(label).visibility === 'visible', text: label.querySelector('.pill-name').textContent };
          });
          await ev(([w, h]) => {
            const a = window.app;
            document.querySelector('.wl-x')?.click();
            a.setPaused(true);
            a.showSide(w > h);
            a.markFavorite(a.sim.state.agents.find((x) => x.alive).id, true);
            a.setTool('disaster');
            a.toolPanel.fold(false);
          }, [w, h]);
          await sleep(500);
          const before = await look();
          await ev(() => {
            const a = window.app;
            a.sim.getAgent(a.sim.state.favorites[0]).health = 0;
            a.setPaused(false);
          });
          await waitFor(() => !window.app.running, null, 10_000);
          await sleep(500);
          const told = await look();
          assert(!before.folded && told.folded && told.seen && /^Paused\. .+your favorite, (died|starved|was)/.test(told.text), `${w} x ${h}: ${JSON.stringify({ before, told })}`);
          await ev(() => window.app.toolPanel.fold(false));
          await sleep(500);
          assert(!(await look()).folded, `${w} x ${h}: the options do not stay open`);
          said.push(told.text);
        } finally {
          page = main;
          await ctx.close();
        }
      }
      return said.join(' ');
    });
    await ev(() => window.app.setStopScope('mine'));
    await check('tooltips appear on hover', async () => {
      await fresh('eden', 12345, 30);
      const tipOf = async (loc) => {
        await page.mouse.move(700, 20);
        await sleep(100);
        await loc.hover();
        await sleep(550);
        return ev(() => ({ show: document.querySelector('.tip').classList.contains('show'), text: document.querySelector('.tip').textContent }));
      };
      const a = await tipOf(page.locator('.play-btn'));
      const b = await tipOf(page.locator('.rail-btn').first());
      await setTab('Overview');
      await ev(() => (document.querySelector('.pane-stats .an-key-fold').open = true));
      const c = await tipOf(page.locator('.pane-stats .an-key').first());
      await page.mouse.move(700, 20);
      assert(a.show && a.text === 'Play or pause (Space)', `play: ${JSON.stringify(a)}`);
      assert(b.show && b.text === 'Inspect, key 1', `rail: ${JSON.stringify(b)}`);
      assert(c.show && c.text.startsWith('Creatures alive now'), `key number: ${JSON.stringify(c)}`);
    });
  });

  // =================================================================== design rules (styles and words)
  await section('design rules', async () => {
    await fresh('two-civs', 12345, 1800);
    const all = { style: [], text: [] };
    const take = async (label) => {
      await frames(2);
      await sleep(120);
      const s = await ev(styleAudit);
      const t = await ev(textAudit);
      for (const x of s) all.style.push(`${x} [${label}]`);
      for (const x of t) all.text.push(`${x} [${label}]`);
    };
    // every view of the app, one after the other
    await setTab('Overview');
    const folds = (open) => ev((open) => document.querySelectorAll('.pane-stats > details, .pane-stats details.an-sec').forEach((d) => (d.open = open)), open);
    await folds(true);
    await ev(() => (document.querySelector('#an-files').hidden = false));
    await take('Overview');
    await folds(false);
    await ev(() => {
      const a = window.app.sim.state.agents.find((x) => x.relationships.length > 2 && x.history.length > 1) || window.app.sim.state.agents[0];
      window.app.select(a.id);
    });
    await setTab('Creature');
    for (const s of await page.locator('.pane-inspector summary.insp-sec-title').all()) await s.click();
    await take('Creature');
    await setTab('Events');
    await take('Events');
    await openMore();
    await take('Settings');
    await ev(() => window.app.showSettings(false));
    await openLayers();
    await take('Layers');
    await closeLayers();
    await page.locator('.speed-label').click();
    await take('Speed menu');
    await page.keyboard.press('Escape');
    for (const k of ['2', '7', '8']) {
      await page.keyboard.press(k);
      await openTool();
      if (k === '2' && !(await page.locator('.tool-panel .designer details.fold').evaluate((d) => d.open))) await page.locator('.tool-panel .designer details.fold > summary').click();
      await take(`tool ${k}`);
    }
    await page.keyboard.press('1');
    await page.keyboard.press('h');
    await take('Help');
    await page.keyboard.press('Escape');
    {
      // hover card and a notice
      const a = await ev(() => {
        const ag = window.__ui.isolatedAgent(10);
        window.__ui.centre(ag.x, ag.y, 3);
        return { x: ag.x, y: ag.y };
      });
      await frames(2);
      const p = await ev(({ x, y }) => window.__ui.screenOf(x, y), a);
      await page.mouse.move(p.x, p.y, { steps: 3 });
      await ev(() => window.app.confirm('Saved a test notice.'));
      await take('hover card and notice');
      await page.mouse.move(700, 20);
    }
    await page.locator('.exp-btn').click();
    await take('start screen');
    await page.keyboard.press('Escape');
    const by = (re) => [...new Set(all.style.filter((s) => re.test(s)))];
    const report = (list) => list.slice(0, 8).join('; ') + (list.length > 8 ? ` (and ${list.length - 8} more)` : '');
    await check('no gradients, glass, blur or text shadows', async () => {
      const bad = by(/^(gradient|backdrop|filter|text-shadow)/);
      assert(!bad.length, report(bad));
    });
    await check('one subtle shadow, on floating menus and popovers only', async () => {
      const bad = by(/^box-shadow/);
      assert(!bad.length, report(bad));
    });
    await check('sentence case: no uppercase, letter-spacing, italic or monospace text', async () => {
      const bad = by(/^(uppercase|letter-spacing|monospace|italic)/);
      assert(!bad.length, report(bad));
    });
    await check('no coloured left stripes', async () => {
      const bad = by(/^left stripe/);
      assert(!bad.length, report(bad));
    });
    await check('2 px radius on controls, square panels', async () => {
      const bad = by(/^(radius|panel radius)/);
      assert(!bad.length, report(bad));
    });
    await check('no purple, indigo, violet, magenta, cyan or teal', async () => {
      const bad = by(/^(color|background|border) /);
      assert(!bad.length, report(bad));
    });
    await check('words: no dashes, symbol icons or all-caps labels anywhere in the text', async () => {
      const bad = [...new Set(all.text)];
      assert(!bad.length, report(bad));
    });
    await check('the map is drawn without gradients, glows or blur', async () => {
      const st = await ev(() => window.__canvasStyle);
      assert(!st.gradients && !st.shadows && !st.filters, `${st.gradients} gradients, ${st.shadows} shadows, ${st.filters} filters: ${st.where.join(' | ')}`);
    });
    await check('no console errors in the main session', async () => {
      const errs = pageErrors.filter((e) => e.startsWith('[main]'));
      assert(!errs.length, errs.join(' | '));
    });
  });
  await context.close();

  // =================================================================== fingers (real touches through the browser's own input path)
  await section('touch', async () => {
    const { ctx, p } = await openPage(390, 664, 'touch', '#run=eden&seed=12345', { hasTouch: true, isMobile: true });
    page = p;
    const cdp = await ctx.newCDPSession(p);
    /** Fingers as [x, y, id]; a touchEnd lifts all of them. `at` (seconds) makes the time between two events exact on a busy machine. */
    const touch = (type, pts, at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id = 1]) => ({ x, y, id, radiusX: 12, radiusY: 12, force: 0.5 })), ...(at ? { timestamp: at } : {}) });
    const tap = async (x, y, at = Date.now() / 1000) => {
      await touch('touchStart', [[x, y]], at);
      await touch('touchEnd', [], at + 0.05);
    };
    /** Two fingers that land `gap` ms apart and spread. */
    const pinch = async (a, b, gap) => {
      if (gap) await touch('touchStart', [[...a, 1]]);
      if (gap) await sleep(gap);
      await touch('touchStart', [[...a, 1], [...b, 2]]);
      const n = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [ux, uy] = [(b[0] - a[0]) / n, (b[1] - a[1]) / n];
      for (let i = 1; i <= 6; i++) await touch('touchMove', [[a[0] - ux * i * 7, a[1] - uy * i * 7, 1], [b[0] + ux * i * 7, b[1] + uy * i * 7, 2]]);
      await touch('touchEnd', []);
      await sleep(60);
    };
    /** Paused, panel closed, Inspect: put a creature with nobody near it at a point of the page and give its id (-1: that point is not on the map). */
    const bring = (x, y) =>
      ev(async ({ x, y }) => {
        const a = window.app;
        a.setPaused(true);
        a.stopFollow();
        a.select(-1);
        a.showSide(false);
        a.setTool('inspect');
        a.toaster.clear();
        a.camera.setZoom(4, false);
        await window.__ui.frames(2);
        const all = a.sim.state.agents.filter((q) => q.alive);
        const room = (q) => Math.min(...all.map((o) => (o === q ? Infinity : Math.hypot(o.x - q.x, o.y - q.y))));
        const g = all.filter((q) => q.x > 130 && q.y > 130 && q.x < a.sim.worldW - 130 && q.y < a.sim.worldH - 130).sort((u, v) => room(v) - room(u))[0];
        const r = a.canvas.getBoundingClientRect();
        a.flight = null; // the map may still be on its way to the creature tapped before, and would carry this one off
        a.camera.x = g.x - (x - r.left - r.width / 2) / 4;
        a.camera.y = g.y - (y - r.top - r.height / 2) / 4;
        await window.__ui.frames(2);
        window.__edits.length = window.__pressed.length = 0;
        return document.elementFromPoint(x, y) === a.canvas ? g.id : -1;
      }, { x, y });
    const seen = () => ev(() => ({ edits: window.__edits.map((iv) => iv.kind), pressed: window.__pressed.slice(), selected: window.app.view.selectedId, follows: window.app.followId, zoom: window.app.camera.targetZoom, panel: !window.app.root.classList.contains('no-side'), running: window.app.running, tool: window.app.tool.id }));
    await ev(async () => {
      const a = window.app;
      window.__edits = [];
      window.__pressed = [];
      const enqueue = a.enqueue.bind(a);
      a.enqueue = (iv) => {
        window.__edits.push(iv);
        enqueue(iv);
      };
      document.addEventListener('click', (e) => {
        const c = e.isTrusted && e.target.closest('button, summary, [role=tab], a, label, input');
        if (c) window.__pressed.push((c.getAttribute('aria-label') || c.textContent).trim().slice(0, 30));
      });
      a.setPaused(true);
      for (let i = 0; i < 200; i++) a.sim.step();
      document.querySelector('.map-key.show .mk-x')?.click();
      document.querySelector('.hint-box.show .wl-x')?.click();
    });
    /** The buttons that appear when a tap on a creature opens the side panel, and where. */
    const comingUp = async () => {
      await bring(195, 300);
      return ev(async () => {
        const a = window.app;
        a.select(a.sim.state.agents.find((q) => q.alive).id, true);
        await window.__ui.frames(3);
        const list = [...document.querySelectorAll('.side button, .side [role=tab], .side summary')].map((b) => ({ r: b.getBoundingClientRect(), name: (b.getAttribute('aria-label') || b.textContent).trim() }));
        return list.filter((q) => q.r.width && q.r.top + q.r.height / 2 < innerHeight - 4).map((q) => ({ name: q.name.slice(0, 24), x: Math.round(q.r.left + q.r.width / 2), y: Math.round(q.r.top + q.r.height / 2) }));
      });
    };
    /** Tap a creature drawn exactly where the button `q` is about to appear; false when that place is not on the map. */
    const tapUnder = async (q) => {
      const id = await bring(q.x, q.y);
      if (id === -1) return false;
      await tap(q.x, q.y);
      const picked = await waitFor((id) => window.app.view.selectedId === id, id, 3000).then(() => true, () => false);
      await sleep(420); // the browser's late click, and no double-tap with the next one
      const st = await seen();
      assert(picked, `a tap where ${q.name} appears (${q.x},${q.y}) did not pick creature ${id}: ${JSON.stringify(st)}`);
      assert(st.panel && !st.edits.length && !st.pressed.length && !st.running, `a tap where ${q.name} appears: ${JSON.stringify(st)}`);
      return true;
    };
    const spots = await comingUp();

    await check('a tap on a creature never presses the button of the panel that comes up under the finger', async () => {
      let n = 0;
      for (const q of spots.slice(0, 10)) if (await tapUnder(q)) n++;
      assert(n >= 4, `only ${n} of ${spots.length} buttons come up over the map`);
      return `${n} taps`;
    });

    await check('a tap on a creature where Feed and heal is about to appear only selects it', async () => {
      // upright the zoom buttons may stand there: a phone held sideways, then a tablet
      try {
        for (const [width, height] of [[390, 664], [844, 390], [1024, 768]]) {
          await page.setViewportSize({ width, height });
          await sleep(250);
          const heal = (await comingUp()).find((q) => q.name === 'Feed and heal');
          if (heal && (await tapUnder(heal)) && (await tapUnder({ ...heal, x: heal.x - 6, y: heal.y + 5 }))) return `${width}x${height}`;
        }
      } finally {
        await page.setViewportSize({ width: 390, height: 664 });
        await sleep(250);
      }
      throw new Skip('Feed and heal does not come up over the map on any of these screens');
    });

    await check('a double-tap follows the creature up close, although the first tap opened the panel', async () => {
      for (const { x, y } of [{ x: 195, y: 300 }, ...spots.slice(-4)]) {
        const id = await bring(x, y);
        if (id === -1) continue;
        const at = Date.now() / 1000;
        await tap(x, y, at);
        await tap(x + 5, y - 4, at + 0.25);
        await waitFor((id) => window.app.followId === id, id, 3000);
        await sleep(200);
        const st = await seen();
        assert(st.selected === id && st.zoom > 4.5 && st.panel && !st.edits.length && !st.pressed.length, `at ${x},${y}: ${JSON.stringify(st)}`);
      }
    });

    await check('a finger that only rests on the map lifts without doing anything, with every tool, and hears what a tap does; a slow tap counts', async () => {
      const wrong = [];
      for (const id of TOOL_IDS) {
        const holds = id === 'addFood' || id === 'fertilize'; // they say: hold your finger still to keep adding
        // a thumb at the edge of the screen for 0.7 s, a finger in the middle for 2.5 s, and a slow tap there
        for (const [x, held, acts] of [[12, 0.7, false], [195, 2.5, holds], [195, 0.9, true]]) {
          const who = await bring(x, 300);
          assert(who !== -1, `${x},300 is not on the map`);
          await ev((id) => {
            window.app.setTool(id);
            window.app.toolPanel.fold(true);
          }, id);
          const at = Date.now() / 1000;
          await touch('touchStart', [[x, 300]], at);
          await sleep(260); // (a brush that starts under a still finger has started by now)
          await touch('touchEnd', [], at + held);
          await sleep(220);
          const st = await seen();
          const note = await ev(() => document.querySelector('.toast')?.textContent ?? '');
          const did = id === 'inspect' ? st.selected === who : st.edits.length > 0;
          if (did !== acts || st.pressed.length || /^That was a long press\. Tap /.test(note) === acts) wrong.push(`${id} at ${x} for ${held} s: ${did ? 'acted' : 'nothing'}, "${note}" ${st.pressed}`);
          if (st.edits.length) await ev(() => window.app.undo());
        }
      }
      await ev(() => window.app.setTool('inspect'));
      assert(!wrong.length, wrong.join(' | '));
      return `${TOOL_IDS.length} tools`;
    });

    await check('a button works once under a second finger while a thumb rests on the map, and that thumb lifts without a tap', async () => {
      const who = await bring(12, 300);
      const b = await page.locator('.zoom [aria-label="Zoom in"]').boundingBox();
      const plus = [b.x + b.width / 2, b.y + b.height / 2];
      const zoom = async () => (await seen()).zoom;
      const z = [await zoom()];
      await touch('touchStart', [[12, 300, 9]]);
      await sleep(600);
      for (let i = 0; i < 2; i++) {
        await touch('touchStart', [[12, 300, 9], [...plus, 1]]);
        await touch('touchEnd', [[...plus, 1]]); // (the point named here lifts)
        await sleep(200);
        z.push(await zoom());
      }
      await touch('touchEnd', []);
      await sleep(300);
      const st = await seen();
      assert(Math.abs(z[1] / z[0] - 1.5) < 0.01 && Math.abs(z[2] / z[1] - 1.5) < 0.01 && st.zoom === z[2], `zoom ${z.map((v) => v.toFixed(2)).join(', ')}, then ${st.zoom.toFixed(2)}`);
      assert(st.selected !== who && !st.edits.length, `the thumb lifted: ${JSON.stringify(st)}`);
    });

    await check('two fingers zoom the map and never paint, with every brush', async () => {
      await ev(() => {
        window.__down = [];
        document.addEventListener('pointerdown', () => window.__down.push(performance.now()), true);
      });
      const n = {};
      for (const id of ['terrain', 'addFood', 'removeFood', 'fertilize', 'remove'])
        for (const gap of [0, 80, 0, 40, 0]) {
          if (n[id] === 2) break;
          await bring(195, 300);
          await ev((id) => window.app.setTool(id), id);
          await frames(2);
          const free = await ev(() => {
            const out = [];
            for (let y = 100; y < innerHeight - 60; y += 10) for (let x = 60; x < innerWidth - 60; x += 10) if (document.elementFromPoint(x, y) === window.app.canvas) out.push([x, y]);
            return out;
          });
          const a = free[Math.floor(free.length / 2)];
          const b = free.find((q) => Math.hypot(q[0] - a[0], q[1] - a[1]) > 60 && Math.hypot(q[0] - a[0], q[1] - a[1]) < 90);
          assert(a && b, `no room on the map for two fingers with ${id}`);
          const z = (await seen()).zoom;
          await ev(() => (window.__down.length = 0));
          await pinch(a, b, gap);
          const late = await ev(() => window.__down[1] - window.__down[0]);
          if (late > 170) continue; // a busy machine: the second finger came too late to be one half of a pinch
          n[id] = (n[id] ?? 0) + 1;
          const st = await seen();
          assert(!st.edits.length, `${id}, ${Math.round(late)} ms apart: ${st.edits}`);
          assert(st.zoom > z * 1.2, `${id}: zoom ${z} to ${st.zoom}`);
        }
      const tried = Object.entries(n).map(([id, k]) => `${id} ${k}`).join(', ');
      if (Object.keys(n).length < 5) throw new Skip(`the machine is too busy to put two fingers down together with every brush (${tried || 'none'})`);
      return tried;
    });

    await check('a finger paints a line that starts where it landed and is one step for Undo', async () => {
      await bring(195, 300);
      await ev(() => {
        const a = window.app;
        a.setTool('addFood');
        a.setRadius(20);
        window.__food = Float32Array.from(a.sim.state.world.food);
      });
      await frames(2);
      const y = await ev(() => {
        for (let y = 110; y < innerHeight; y += 6) if ([100, 150, 200, 250].every((x) => document.elementFromPoint(x, y) === window.app.canvas)) return y;
        return -1;
      });
      assert(y > 0, 'no free line on the map');
      const from = await ev((y) => window.app.camera.screenToWorld(100, y - window.app.canvas.getBoundingClientRect().top), y);
      await touch('touchStart', [[100, y]]);
      for (let x = 115; x <= 250; x += 15) await touch('touchMove', [[x, y]]);
      await touch('touchEnd', []);
      await sleep(80);
      const st = await ev((f) => {
        const [first] = window.__edits;
        return { stamps: window.__edits.length, off: first ? Math.hypot(first.x - f.x, first.y - f.y) : -1, changed: window.app.sim.state.world.food.reduce((n, v, i) => n + (v !== window.__food[i] ? 1 : 0), 0) };
      }, from);
      await ev(() => window.app.undo());
      await frames(2);
      const left = await ev(() => window.app.sim.state.world.food.reduce((n, v, i) => n + (v !== window.__food[i] ? 1 : 0), 0));
      assert(st.stamps > 2 && st.changed > 0 && st.off >= 0 && st.off < 3 && left === 0, `${JSON.stringify(st)}, ${left} tiles still changed after one Undo`);
      return `${st.stamps} stamps, ${st.changed} tiles, 0 left after Undo`;
    });

    await check('a pinch that starts on a button zooms the map, not the page, and presses nothing', async () => {
      await bring(195, 300);
      const b = await ev(() => {
        const r = document.querySelector('.rail-open').getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      });
      const z = (await seen()).zoom;
      await pinch(b, [230, 330], 30);
      await sleep(150);
      const st = { ...(await seen()), page: await ev(() => window.visualViewport.scale) };
      assert(st.page === 1 && st.zoom > z * 1.15 && !st.pressed.length && st.tool === 'inspect', JSON.stringify(st));
    });

    await check('the Disaster tool goes away by itself after a strike, and its button brings it back ready to strike', async () => {
      await bring(195, 300);
      const press = async (sel) => {
        const [x, y] = await ev((q) => {
          const r = document.querySelector(q).getBoundingClientRect();
          return [r.left + r.width / 2, r.top + r.height / 2];
        }, sel);
        await tap(x, y);
        await sleep(200);
      };
      await press('.rail-open');
      await press('.rail-btn[aria-label^="Disaster"]');
      const first = await ev(() => window.app.toolPanel.folded);
      await tap(230, 220);
      await waitFor(() => window.app.tool.id === 'inspect', null, 9000);
      await press('.rail-fold [aria-label="Disaster again"]');
      const back = await ev(() => ({ tool: window.app.tool.id, folded: window.app.toolPanel.folded }));
      await tap(260, 380);
      await sleep(200);
      const st = await seen();
      assert(!first && back.tool === 'disaster' && back.folded && st.edits.join() === 'disaster,disaster', `options folded at first ${first}, then ${JSON.stringify(back)}, ${st.edits.length} strikes`);
    });

    await check('a slider that a finger scrolls past keeps its value; a drag along it and a tap on it change it', async () => {
      await openMore();
      await sleep(350);
      await ev(() => (document.querySelector('.drawer details.fold input[type=range]').dataset.probe = '1'));
      const box = async () => {
        await ev(() => document.querySelector('.drawer input[data-probe]').scrollIntoView({ block: 'center' }));
        await frames(2);
        return ev(() => {
          const d = document.querySelector('.drawer input[data-probe]');
          const r = d.getBoundingClientRect();
          return { x: r.left, y: r.top + r.height / 2, w: r.width, v: d.value };
        });
      };
      const val = () => ev(() => document.querySelector('.drawer input[data-probe]').value);
      const b = await box();
      const x = b.x + b.w * (Number(b.v) > 0.5 ? 0.15 : 0.85);
      await touch('touchStart', [[x, b.y]]);
      for (let i = 1; i <= 8; i++) await touch('touchMove', [[x + i / 4, b.y - i * 14]]);
      await touch('touchEnd', []);
      await sleep(250);
      const after = await val();
      assert(after === b.v, `scrolling past it moved it from ${b.v} to ${after}`);
      const c = await box();
      await tap(c.x + c.w * 0.3, c.y);
      await sleep(120);
      const tapped = await val();
      await touch('touchStart', [[c.x + c.w * 0.3, c.y]]);
      for (let i = 1; i <= 8; i++) await touch('touchMove', [[c.x + c.w * (0.3 + i * 0.05), c.y + 1]]);
      await touch('touchEnd', []);
      await sleep(120);
      const dragged = await val();
      await ev(() => window.app.showSettings(false));
      assert(tapped !== after && dragged !== tapped, `tap: ${after} to ${tapped}, drag: to ${dragged}`);
      return `${b.v} stays ${after}, a tap gives ${tapped}, a drag ${dragged}`;
    });
    await ctx.close();

    await check('a phone on its side and a tablet: nothing lies on the label that says why time stopped, nor on the one of the creature followed, and the end of a goal stands beside the tools', async () => {
      for (const [w, h] of [[844, 390], [768, 1024], [1024, 768]]) {
        const { ctx: c, p: q } = await openPage(w, h, `labels ${w}`, '#run=fittest&seed=12345', { hasTouch: true, isMobile: true });
        const bad = await q.evaluate(async () => {
          const app = window.app;
          const covered = [];
          const look = async (when) => {
            await new Promise((r) => setTimeout(r, 450));
            for (const sel of ['.pill-go', '.pill-on', '.follow-pill', '.gl-ways .btn', '.tool-panel .chip', '.rail-btn', '.zoom .btn'])
              for (const e of document.querySelectorAll(sel)) {
                const r = e.getBoundingClientRect();
                const at = r.width && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                if (at && at !== e && !e.contains(at) && !at.closest('.tool-panel')?.contains(e)) covered.push(`${when}: ${e.textContent || e.ariaLabel} under ${at.className}`);
              }
          };
          document.querySelector('.wl-x')?.click();
          app.setPaused(true);
          const { id } = app.sim.state.agents.find((a) => a.alive);
          for (const side of [false, true]) {
            app.select(id);
            app.showSide(side);
            app.follow(id);
            app.stopped = { text: 'Paused: the Meadowkin go to war with the Dawnfolk.', at: 1, go: { label: 'Take me there', run() {} } };
            app.updateTransport();
            await look(side ? 'stopped, panel' : 'stopped');
          }
          app.showSide(false);
          app.setTool('disaster');
          await look('stopped, tool');
          app.stopped = null;
          app.stopFollow();
          app.sim.state.goal = { id: 'winter', first: 1, end: { won: false, why: 'Only 97 of the 120 creatures were alive when spring came. You removed 227 creatures yourself.', tick: app.sim.tick } };
          app.goals.refresh(app.sim);
          app.toolPanelMoved();
          await look('goal, tool');
          if (!document.querySelector('.gl-ways')?.offsetParent) covered.push('the end of the goal does not show');
          return covered;
        });
        await c.close();
        assert(!bad.length, `${w} x ${h}: ${bad.slice(0, 4).join('; ')}`);
      }
      return 'at 844 x 390, 768 x 1024 and 1024 x 768';
    });
  });

  // =================================================================== small links
  // Names in sentences, Save, Enlarge, Find another and the like are only as high as their words. An area around them takes
  // a press as well (styles.css, "What a press can hit"): 24 px for a mouse (WCAG 2.5.8), 44 px for a finger.
  await section('small links', async () => {
    const openWorld = async (w, h, device) => {
      const { ctx, p } = await openPage(w, h, 'small links', '#run=two-civs&seed=12345', device);
      page = p;
      await ev(() => {
        const a = window.app;
        a.setPaused(true);
        while (a.sim.tick < 2000) a.sim.step();
        a.toaster.clear();
        a.showSide(true);
        // which control gets a press at (x, y), asked through the app's own handlers; while `spy` is on, nothing opens
        window.__links = { spy: false, got: null };
        document.addEventListener('click', (e) => {
          window.__links.got = e.target.closest?.('button, a[href], summary, input') ?? null;
          if (!window.__links.spy) return;
          e.preventDefault();
          e.stopImmediatePropagation();
        }, true);
        const press = (x, y) => {
          window.__links.got = null;
          document.elementFromPoint(x, y)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y }));
          return window.__links.got;
        };
        /** The controls in `root` that take a press on less than `need` px, and those whose words open another one. */
        window.__links.look = (root, need) => {
          const bad = [];
          let n = 0;
          window.__links.spy = true;
          for (const el of document.querySelector(root).querySelectorAll('button:enabled, a[href], summary')) {
            if (!window.__ui.visible(el)) continue;
            n++;
            el.scrollIntoView({ block: 'center', inline: 'nearest' });
            const name = (el.getAttribute('aria-label') || el.textContent).trim().slice(0, 24);
            const r = [...el.getClientRects()].sort((a, b) => b.width - a.width)[0]; // (of a link that goes on in the next line, the longer part)
            for (const [dx, dy] of [[0, 1], [1, 0]]) {
              // how many px from its middle one way still press it, up to `most`, and whether another control takes the next one
              const reach = (way, most) => {
                let k = 0;
                while (k < most && press(r.left + r.width / 2 + dx * way * (k + 1), r.top + r.height / 2 + dy * way * (k + 1)) === el) k++;
                return { k, other: !!window.__links.got };
              };
              if ([-1, 1].every((way) => ((e) => e.k >= need / 2 - 1 || e.other)(reach(way, need / 2)))) continue;
              const size = reach(-1, need).k + reach(1, need).k + 1; // (its area may lie to one side)
              if (size < need - 1) bad.push(`"${name}" is ${size} px ${dx ? 'wide' : 'high'}`);
            }
            const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            while (words.nextNode()) {
              range.selectNodeContents(words.currentNode);
              for (const t of range.getClientRects()) for (const x of [t.left + 1, t.right - 1]) for (const y of [t.top + 1, t.bottom - 1]) if (t.width > 2 && press(x, y) !== el) bad.push(`"${name}" opens "${window.__links.got?.textContent.trim().slice(0, 24) ?? 'nothing'}"`);
            }
          }
          window.__links.spy = false;
          return { n, bad };
        };
      });
      return ctx;
    };
    const lookAtAll = async (need) => {
      const seen = [];
      const look = async (name, root, open) => {
        await ev(open);
        await ev(async (root) => {
          await window.__ui.frames(3);
          for (const d of document.querySelectorAll(`${root} details`)) d.open = true;
          await window.__ui.frames(3);
        }, root);
        const { n, bad } = await ev(({ root, need }) => window.__links.look(root, need), { root, need });
        assert(!bad.length, `${name}: ${bad.slice(0, 5).join(', ')}`);
        seen.push(`${name} ${n}`);
      };
      await look('Overview', '.pane.on', () => window.app.setTab('stats'));
      await look('Creature', '.pane.on', () => window.app.showAgent(window.app.sim.state.agents.filter((a) => a.alive).sort((a, b) => b.offspring - a.offspring)[0].id, false));
      await look('Tribe', '.pane.on', () => window.app.openTribe(window.app.sim.state.tribes[0].id));
      await look('Events', '.pane.on', () => window.app.setTab('events'));
      await look('Story', '.story', async () => {
        window.app.openStory();
        await window.__ui.frames(10);
      });
      await page.keyboard.press('Escape');
      await look('Life', '.story', async () => {
        window.app.showAgent(window.app.view.selectedId, false);
        await window.__ui.frames(3);
        [...document.querySelectorAll('.pane.on button')].find((b) => b.textContent === 'Its life on one page').click();
        await window.__ui.frames(10);
      });
      await page.keyboard.press('Escape');
      await look('Help', '.modal', () => window.app.showHelp(true));
      await look('Start', '.start', () => {
        window.app.showHelp(false);
        document.querySelector('.exp-btn').click();
      });
      return seen.join(', ');
    };
    await check('with a mouse each takes a press on 24 px, less only where another is nearer, and none lies on the words of another', async () => {
      const ctx = await openWorld(1366, 768, {});
      const seen = await lookAtAll(24);
      await ctx.close();
      return seen;
    });
    await check('with a finger each takes a press on 44 px, and between the names of two lines the nearer one opens', async () => {
      const ctx = await openWorld(390, 664, { hasTouch: true, isMobile: true });
      await ev(() => window.app.setTab('events'));
      await frames(4);
      // two names, one below the other
      const two = await ev(() => {
        const names = [...document.querySelectorAll('.pane.on .ev-msg .name-link')].filter((b) => window.__ui.visible(b));
        for (const a of names) {
          for (const b of names) {
            a.scrollIntoView({ block: 'center' });
            const [q, r] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
            const [left, right] = [Math.max(q.left, r.left), Math.min(q.right, r.right)];
            if (Math.abs(r.top - q.bottom) < 2 && right - left > 20 && a.textContent !== b.textContent) return { x: (left + right) / 2, y: (q.bottom + r.top) / 2, top: q.top, upper: a.textContent, lower: b.textContent };
          }
        }
        return null;
      });
      assert(two, 'no names in neighboring lines of the log');
      const tapped = async (y, spy) => {
        await ev((spy) => Object.assign(window.__links, { spy, got: null }), spy);
        await page.touchscreen.tap(two.x, y);
        await waitFor(() => window.__links.got);
        return ev(() => window.__links.got.textContent);
      };
      const got = [await tapped(two.y - 4, true), await tapped(two.y + 4, true)];
      assert(got[0] === two.upper && got[1] === two.lower, `4 px above and below the line between ${two.upper} and ${two.lower}: ${got}`);
      await tapped(two.top - 10, false); // above its words
      await waitFor((name) => !document.querySelector('.pane-events.on') && document.querySelector('.pane.on').innerText.includes(name), two.upper);
      const seen = await lookAtAll(44);
      await ctx.close();
      return seen;
    });
  });

  // =================================================================== URL options
  await section('url', async () => {
    await check('#run=<id>&seed=<n> skips the start screen and runs that experiment', async () => {
      const { ctx, p } = await openPage(1280, 720, 'url', '#run=plague-island&seed=9');
      page = p;
      await sleep(400);
      const st = await ev(() => ({ open: window.app.startOpen, running: window.app.running, id: window.app.sim.state.scenarioId, seed: window.app.sim.config.seed, t: window.app.sim.tick }));
      await ctx.close();
      assert(!st.open && st.running && st.id === 'plague-island' && st.seed === 9 && st.t > 0, JSON.stringify(st));
    });
    await check('#run runs the default experiment at once', async () => {
      const { ctx, p } = await openPage(1280, 720, 'url', '#run');
      page = p;
      await sleep(400);
      const st = await ev(() => ({ open: window.app.startOpen, running: window.app.running, id: window.app.sim.state.scenarioId, t: window.app.sim.tick }));
      await ctx.close();
      assert(!st.open && st.running && st.id === 'eden' && st.t > 0, JSON.stringify(st));
    });
    await check('a copied link holds the whole run: it says what it will change, then gives the same world', async () => {
      const { ctx, p } = await openPage(1280, 720, 'url', '#run=two-civs&seed=77');
      page = p;
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
      const made = await ev(() => {
        const { app } = window;
        const s = app.sim;
        app.setPaused(true);
        while (s.tick < 60) s.step();
        app.enqueue({ kind: 'spawn', x: 700.123, y: 400.777, count: 9, radius: 40, tribe: 'new', tribeName: 'Newcomers' });
        for (let i = 0; i < 5; i++) app.enqueue({ kind: 'addFood', x: 300 + i * 11.37, y: 420.5, radius: 40, amount: 4, stroke: 21 });
        app.enqueue({ kind: 'setConfig', patch: { foodRegen: 0.6 } });
        while (s.tick < 120) s.step();
        app.showSettings(true);
        return { tick: s.tick, hash: s.hash() };
      });
      await p.locator('.drawer button', { hasText: 'Copy a link to this world' }).click();
      await waitFor(() => /Link copied/.test(document.querySelector('.toast')?.textContent ?? ''));
      const link = await ev(() => navigator.clipboard.readText());
      await ctx.close();
      const again = await openPage(1280, 720, 'url', link.slice(link.indexOf('#')));
      page = again.p;
      await waitFor(() => document.querySelector('.modal.confirm'));
      const said = await ev(() => ({ text: document.querySelector('.modal.confirm').innerText, tick: window.app.sim.tick, running: window.app.running }));
      await page.keyboard.press('Enter');
      await waitFor(() => window.app.running);
      const got = await ev((tick) => {
        const { app } = window;
        app.setPaused(true);
        while (app.sim.tick < tick) app.sim.step();
        return { tick: app.sim.tick, hash: app.sim.hash() };
      }, made.tick);
      await again.ctx.close();
      assert(/Somebody sent you this island/.test(said.text) && /They did 3 things to it\. First they added 9 creatures as a new tribe called Newcomers on day 1\./.test(said.text) && said.tick === 0 && !said.running, JSON.stringify(said));
      assert(got.tick === made.tick && got.hash === made.hash, `${JSON.stringify(got)} instead of ${JSON.stringify(made)}`);
    });
    await check('a link with a meteor in it: the map is there when it falls, and a notice says what the sender did; after a reload that world goes on, and the log and the story still say who it was', async () => {
      const { ctx, p } = await openPage(390, 664, 'url', '#run=eden&seed=12345', { hasTouch: true, isMobile: true });
      page = p;
      const hint = await ev(() => document.querySelector('.wl-say')?.textContent.trim());
      assert(hint && !/keys/.test(hint), `on a phone that nobody has touched yet: "${hint}"`);
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
      const at = await ev(() => {
        const { app } = window;
        const s = app.sim;
        app.setPaused(true);
        while (s.tick < 200) s.step();
        const a = s.state.agents.filter((x) => x.alive).sort((x, y) => y.y - x.y)[0]; // the southernmost: not where the world opens
        app.enqueue({ kind: 'disaster', disaster: 'meteor', x: a.x, y: a.y, radius: 90, intensity: 1, duration: 60 });
        s.step();
        app.copyLink();
        return [a.x, a.y];
      });
      await waitFor(() => /Link copied/.test(document.querySelector('.toast')?.textContent ?? ''));
      const link = await ev(() => navigator.clipboard.readText());
      await ctx.close();
      const friend = await openPage(390, 664, 'url', link.slice(link.indexOf('#')), { hasTouch: true, isMobile: true });
      page = friend.p;
      await waitFor(() => document.querySelector('.modal.confirm'));
      const box = await ev(() => document.querySelector('.modal.confirm').innerText);
      await page.locator('.modal.confirm .btn.primary').click();
      await ev(() => { while (window.app.sim.tick < 105) window.app.sim.step(); }); // the start again, without waiting for it
      await waitFor(() => /The sender/.test(document.querySelector('.toast')?.textContent ?? ''), null, 30_000);
      const got = await ev(([x, y]) => {
        const { app } = window;
        const q = app.camera.worldToScreen(x, y);
        return { text: document.querySelector('.toast').innerText, x: q.x / app.camera.viewW, y: q.y / app.camera.viewH, tick: app.sim.tick };
      }, at);
      await page.reload();
      await waitFor(() => document.querySelector('.modal.confirm'));
      const back = await ev(() => document.querySelector('.modal.confirm').innerText);
      await page.locator('.modal.confirm .btn.primary').click();
      await waitFor((tick) => window.app.sim.tick >= tick && window.app.running, got.tick);
      const later = await ev(() => {
        window.app.setTab('events');
        window.app.openStory();
        return { log: [...document.querySelectorAll('.ev-msg')].map((e) => e.textContent).filter((t) => /dropped a meteor/.test(t)), story: document.querySelector('.paper').innerText };
      });
      await friend.ctx.close();
      assert(/You have been here before, until day 1\./.test(back) && /Go on from day 1/.test(back) && /Watch from day 1/.test(back), back);
      assert(later.log.length === 1 && /^The sender dropped/.test(later.log[0]) && /What the sender did\s+On day 1 the sender dropped a meteor/.test(later.story) && !/What you did/.test(later.story), JSON.stringify(later));
      assert(/They dropped a meteor on it on day 1\. Watch what happens\./.test(box) && !/12345/.test(box), box);
      assert(/The sender dropped a meteor here(: \d+ killed|\. Nobody was killed)\./.test(got.text) && got.x > 0.2 && got.x < 0.8 && got.y > 0.2 && got.y < 0.8, JSON.stringify(got));
    });
    await check('a world from a link that is opened again still knows what its sender did: the log says so, and it is nothing to take back', async () => {
      const { ctx, p } = await openPage(1280, 800, 'url', '#run=eden&seed=7&rules=2&log=zq1YqU7Iy1FHKUbKKjlZKUdIxNzDQMdExsTDQMTEw0DEz0DHUMYyNrQUA');
      page = p;
      try {
        await waitFor(() => document.querySelector('.modal.confirm'));
        await page.locator('.modal.confirm .btn.primary').click();
        await ev(() => {
          const a = window.app;
          a.setPaused(true);
          for (let i = 0; i < 3000 && a.sim.state.pendingReplay?.length; i++) a.sim.step();
          a.safeStep(20);
        });
        const look = () =>
          ev(() => {
            const a = window.app;
            a.setPaused(true);
            a.setTab('events');
            a.toggleBackMenu(true);
            const log = [...document.querySelectorAll('.ev-msg')].map((e) => e.textContent).join(' '); // (the Overview may name the latest of it too)
            const got = { done: a.sim.state.interventionLog.length, sender: (log.match(/The sender (?!of)/g) ?? []).length, you: (log.match(/\bYou (?:added|dropped|built|started|placed)/g) ?? []).length, back: document.querySelectorAll('.back-menu .back-action').length };
            a.toggleBackMenu(false);
            return got;
          });
        const before = await look();
        assert(before.done > 0 && before.sender > 0 && before.you === 0 && before.back === 0, `before: ${JSON.stringify(before)}`);
        // (nothing can be kept before the browser has opened its storage: this waits behind the page's own request)
        const wait = await ev(() => new Promise((ok) => { const t = performance.now(); const q = indexedDB.open('artificial-life', 1); q.onsuccess = () => (q.result.close(), ok(Math.round(performance.now() - t))); }));
        await page.goto(url); // (without the link in the address)
        await waitFor(() => document.querySelector('.st-kept .st-kept-go')).catch(() => { throw new Error(`the world was not kept, although the storage was open (answered after ${wait} ms)`); });
        await page.locator('.st-kept .st-kept-go').first().click();
        await waitFor(() => !window.app.startOpen);
        const after = await look();
        // (how often it is said depends on what the tabs have painted by then)
        assert(after.done === before.done && after.sender > 0 && after.you === 0 && after.back === 0, `opened again: ${JSON.stringify(after)}, before: ${JSON.stringify(before)}`);
        return JSON.stringify(after);
      } finally {
        await ctx.close();
      }
    });
    await check('on a phone, Back closes the question of a link as Esc does: with its changes; a single step on the quick way ends it', async () => {
      const { ctx, p } = await openPage(390, 664, 'url', '#run=eden&seed=7&rules=2&log=zq1YqU7Iy1FHKUbKKjlZKUdIxNzDQMdExsTDQMTEw0DEz0DHUMYyNrQUA', { hasTouch: true, isMobile: true });
      page = p;
      try {
        await waitFor(() => document.querySelector('.modal.confirm') && history.state === 'over the map');
        await ev(() => history.back());
        // (the step comes as soon as it is on its way: a quick computer would be there before a second look)
        const way = await (await page.waitForFunction(() => {
          const a = window.app;
          const label = document.querySelector('.next-box').textContent;
          if (document.querySelector('.modal.confirm') || !a.running || !(a.rushTo > 0) || !/Stop here$/.test(label)) return null;
          const at = { waiting: a.sim.state.pendingReplay?.length, rush: true, label };
          a.stepOnce();
          return at;
        })).jsonValue();
        await sleep(400);
        const step = await ev(() => ({ running: window.app.running, rush: window.app.rushTo > 0, label: document.querySelector('.next-box').textContent }));
        assert(way.waiting === 1 && way.rush && /Stop here$/.test(way.label), JSON.stringify(way));
        assert(!step.running && !step.rush && /Go there$/.test(step.label), JSON.stringify(step));
      } finally {
        await ctx.close();
      }
    });
    await check('until the next change of a link a label names its day and leads there, and after the last one the world is yours', async () => {
      const { ctx, p } = await openPage(390, 664, 'url', '#run=eden&seed=12345', { hasTouch: true, isMobile: true });
      page = p;
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
      const at = await ev(() => {
        const { app } = window;
        const s = app.sim;
        app.setPaused(true);
        while (s.tick < 60) s.step();
        app.enqueue({ kind: 'spawn', x: 420, y: 380, count: 9, radius: 40, tribe: 'new' });
        while (s.tick < 1100) s.step();
        const a = s.state.agents.filter((x) => x.alive).sort((x, y) => y.y - x.y)[0];
        app.enqueue({ kind: 'disaster', disaster: 'meteor', x: a.x, y: a.y, radius: 90, intensity: 1, duration: 60 });
        s.step();
        app.copyLink();
        return [a.x, a.y];
      });
      await waitFor(() => /Link copied/.test(document.querySelector('.toast')?.textContent ?? ''));
      const link = await ev(() => navigator.clipboard.readText());
      await ctx.close();
      const friend = await openPage(390, 664, 'url', link.slice(link.indexOf('#')), { hasTouch: true, isMobile: true });
      page = friend.p;
      await page.locator('.modal.confirm .btn.primary').click();
      await waitFor(() => window.app.sim.tick > 0);
      await ev(() => { while (window.app.sim.tick < 58) window.app.sim.step(); });
      const label = page.locator('.next-box');
      await label.waitFor({ timeout: 30_000 });
      const st = await ev(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const [n, go, z, map] = [box('.next-box'), box('.next-go'), box('.zoom'), box('canvas.world')];
        return { text: document.querySelector('.next-box').textContent, told: document.querySelector('.toast')?.textContent ?? '', high: go.height, wide: go.width, apart: n.right <= z.left || n.top >= z.bottom, low: n.top > map.top + map.height * 0.75 && n.bottom <= map.bottom };
      });
      await label.locator('button').click();
      await waitFor(() => window.app.sim.tick >= 1100 - 90, null, 60_000);
      await sleep(300);
      const near = await ev(() => ({ shown: window.__ui.visible(document.querySelector('.next-box')), running: window.app.running, speed: window.app.el.speedLabel.textContent }));
      await waitFor(() => /The sender dropped/.test(document.querySelector('.toast')?.textContent ?? ''), null, 30_000);
      const got = await ev(([x, y]) => {
        const { app } = window;
        const q = app.camera.worldToScreen(x, y);
        return { text: document.querySelector('.toast').innerText, x: q.x / app.camera.viewW, y: q.y / app.camera.viewH, tick: app.sim.tick };
      }, at);
      await page.locator('.toast .toast-x').click();
      await waitFor(() => /The world is yours now/.test(document.querySelector('.toast')?.textContent ?? ''), null, 15_000);
      await friend.ctx.close();
      assert(st.text === 'Next change: day 3Go there' && /The sender added 9 creatures/.test(st.told) && st.high >= 44 && st.wide >= 44 && st.apart && st.low, JSON.stringify(st));
      assert(!near.shown && near.running && near.speed === '1x', `shortly before it ${JSON.stringify(near)}`);
      assert(/The sender dropped a meteor here/.test(got.text) && got.x > 0.2 && got.x < 0.8 && got.y > 0.2 && got.y < 0.8 && got.tick < 1300, JSON.stringify(got));
    });
    await check('"Start paused" and "Stop on day" come with a link', async () => {
      const { ctx, p } = await openPage(1280, 720, 'url', '#run=eden&seed=9&rules=2&paused=1&stop=3');
      page = p;
      await sleep(400);
      const st = await ev(() => ({ running: window.app.running, t: window.app.sim.tick, stop: window.app.stopDay, label: window.app.el.pausedWhy.textContent }));
      await ctx.close();
      assert(!st.running && st.t === 0 && st.stop === 3 && /nothing has happened yet/.test(st.label), JSON.stringify(st));
    });
    await check('a damaged link is refused with a sentence, and the experiment starts without it', async () => {
      const { ctx, p } = await openPage(1280, 720, 'url', '#run=eden&seed=9&log=zThisIsNotALog');
      page = p;
      await waitFor(() => document.querySelector('.toast'));
      await sleep(300);
      const st = await ev(() => ({ toast: document.querySelector('.toast').innerText, running: window.app.running, seed: window.app.sim.config.seed, t: window.app.sim.tick }));
      await ctx.close();
      assert(/The link was not understood/.test(st.toast) && st.running && st.seed === 9 && st.t > 0, JSON.stringify(st));
    });
    await check('two links in a row: only the newer one is asked about', async () => {
      const { ctx, p } = await openPage(1280, 720, 'url', '#run=eden&seed=9');
      page = p;
      try {
        await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
        const links = [];
        for (const seed of [31, 32]) {
          await ev((seed) => {
            const a = window.app;
            a.restart(seed);
            a.setPaused(true);
            a.enqueue({ kind: 'setConfig', patch: { maxAgents: 300 } });
            a.toaster.clear();
            a.copyLink();
          }, seed);
          await waitFor(() => /Link copied/.test(document.querySelector('.toast')?.textContent ?? ''));
          links.push(await ev(() => navigator.clipboard.readText()));
        }
        const asked = () => page.locator('.modal.confirm').count();
        for (const l of links) {
          await ev((h) => void (location.hash = h), l.slice(l.indexOf('#')));
          await waitFor(() => document.querySelector('.modal.confirm'));
          await sleep(500);
        }
        const n = await asked();
        await page.locator('.modal.confirm .btn.primary').last().click();
        await waitFor(() => window.app.sim.config.seed === 32);
        const left = await asked();
        assert(n === 1 && left === 0, `${n} questions on screen, ${left} left after the answer`);
      } finally {
        await ctx.close();
      }
    });
  });

  // =================================================================== the story of this world (a page to read, print, save and send)
  await section('story page', async () => {
    const opened = async () => {
      const { ctx, p } = await openPage(1366, 768, 'story', '#run=two-civs&seed=77');
      page = p;
      await ev(() => {
        const { app } = window;
        app.setPaused(true);
        while (app.sim.tick < 700) app.sim.step();
        const a = app.sim.state.agents[3];
        app.enqueue({ kind: 'boostAgent', id: a.id });
        window.healed = a.name;
        for (let i = 0; i < 40; i++) app.sim.step();
        app.setPaused(false);
        app.setTab('stats');
      });
      return ctx;
    };
    await check('it opens from the Overview, tells what happened and what you did, and changes nothing', async () => {
      const ctx = await opened();
      // with the keyboard: a click leaves the focus, and with it the keys, to the world (see app.ts, mousedown)
      await page.locator('.story-open-btn').focus();
      await page.keyboard.press('Enter');
      await waitFor(() => document.querySelector('.story .paper-map'));
      const was = await ev(() => ({ tick: window.app.sim.tick, hash: window.app.sim.hash(), running: window.app.running, text: document.querySelector('.paper').innerText, events: document.querySelectorAll('.paper-events li').length, marks: document.querySelectorAll('.paper-event').length, healed: window.healed }));
      await sleep(300);
      await page.keyboard.press('Escape');
      const now = await ev(() => ({ open: !!document.querySelector('.story'), running: window.app.running, focus: document.activeElement?.className ?? '' }));
      const tick = await ev(() => window.app.sim.tick);
      await page.locator('.story-open-btn').click();
      await waitFor(() => document.querySelector('.story .paper-map'));
      await page.keyboard.press('Escape');
      await page.keyboard.press('Space');
      const clicked = await ev(() => ({ open: !!document.querySelector('.story'), running: window.app.running }));
      await ctx.close();
      assert(!clicked.open && !clicked.running, `Space did not pause the world after a click and Escape: ${JSON.stringify(clicked)}`);
      assert(!was.running && was.events >= 2 && was.marks === was.events, JSON.stringify({ ...was, text: undefined }));
      assert(was.text.includes('What happened') && new RegExp(`you (?:(?:fed|healed|cured|gave|and),? )+${was.healed}`).test(was.text) && was.text.includes('#run=two-civs&seed=77'), was.text.slice(0, 1500));
      assert(!now.open && now.running && now.focus.includes('story-open-btn') && tick - was.tick < 60, JSON.stringify({ now, tick, before: was.tick }));
    });
    await check('it prints on one or two pages, saves as a large picture and copies as text', async () => {
      const ctx = await opened();
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
      await ev(() => window.app.openStory());
      const pages = [];
      for (const format of ['A4', 'Letter']) pages.push(((await page.pdf({ format })).toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length);
      const bar = page.getByRole('toolbar', { name: 'What to do with this page' });
      const [file] = await Promise.all([page.waitForEvent('download'), bar.getByRole('button', { name: 'Save as picture' }).click()]);
      const png = readFileSync(await file.path());
      await bar.getByRole('button', { name: 'Copy as text' }).click();
      await waitFor(() => /Copied as text/.test(document.querySelector('.story .toast')?.textContent ?? ''));
      const text = await ev(() => navigator.clipboard.readText());
      const title = await ev(() => document.querySelector('.paper h2').textContent);
      await ctx.close();
      assert(pages.every((n) => n >= 1 && n <= 2), `pages: ${pages}`);
      const [wide, high] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      assert(wide >= 1200 && high > 1200 && high <= 2.55 * wide, `${wide} x ${high}: a chat shows a picture that is much taller as a stripe`);
      assert(text.startsWith(title) && text.includes('What happened') && text.includes('#run=two-civs&seed=77'), text.slice(0, 600));
    });
    await check('a name on it opens that creature or tribe, and the browser\'s own print prints it from the main screen', async () => {
      const ctx = await opened();
      await ev(() => window.app.openStory());
      const person = page.locator('.paper-people .name-link[data-who^=a]').first();
      const who = Number((await person.getAttribute('data-who')).slice(1));
      await person.click();
      await waitFor(() => !document.querySelector('.story'));
      const agent = await ev(() => ({ id: window.app.view.selectedId, tab: window.app.tab }));
      await ev(() => window.app.openStory());
      const tribe = page.locator('.paper-tribes .name-link[data-who^=t]').first();
      const name = await tribe.textContent();
      await tribe.click();
      const seen = await ev(() => ({ open: !!document.querySelector('.story'), tab: window.app.tab, text: document.querySelector('.tri-root, .tribe-page, [data-pane=tribe], .pane.on')?.innerText ?? '' }));
      await ev(() => window.addEventListener('beforeprint', () => (window.__printed = { story: !!document.querySelector('.story .paper-map.on-paper'), title: document.querySelector('.paper h2')?.textContent })));
      await page.pdf({ format: 'A4' });
      const print = await ev(() => ({ ...window.__printed, after: !!document.querySelector('.story'), running: window.app.running }));
      await ctx.close();
      assert(agent.id === who && agent.tab === 'inspector', JSON.stringify({ who, agent }));
      assert(!seen.open && seen.tab === 'tribe' && seen.text.includes(name), JSON.stringify({ name, ...seen, text: seen.text.slice(0, 200) }));
      assert(print.story && !print.after && print.running, JSON.stringify(print));
    });
    const wayNow = () => ev(() => {
      const { app } = window;
      const row = document.querySelector('.way-back');
      const r = row.getBoundingClientRect();
      const [side, pane] = ['.side', '.pane.on'].map((s) => document.querySelector(s).getBoundingClientRect());
      const seen = !row.hidden && r.height > 30 && r.top >= side.top && r.bottom <= Math.min(window.innerHeight, pane.top + 1);
      return { page: document.querySelector('.story-name')?.textContent ?? '', way: seen ? row.querySelector('.way-to').textContent : '', running: app.running, tab: app.tab, id: app.view.selectedId };
    });
    /** Follow the name that `sel` finds as number `n`, far down on the page. Returns whom it named and how high it stood. */
    const followName = async (sel, n, tap = false) => {
      const link = page.locator(sel).nth(n);
      await link.scrollIntoViewIfNeeded();
      await sleep(100);
      const at = { who: Number((await link.getAttribute('data-who')).slice(1)), y: (await link.boundingBox()).y, down: await ev(() => document.querySelector('.story-scroll').scrollTop) };
      await (tap ? link.tap() : link.click());
      await waitFor(() => !document.querySelector('.story'));
      return { ...at, link };
    };
    /** Far down, and at the same height as when it was followed. */
    const samePlace = async ({ link, y, down }) => down > 300 && Math.abs((await link.boundingBox()).y - y) <= 2;
    const PEOPLE = '.paper-people .name-link[data-who^=a]';
    await check('from where a name led, "Back to the story" returns to the same place in it, from a relative to the life page, and goes away with the next thing done in the world', async () => {
      const ctx = await opened();
      await ev(() => window.app.openStory());
      const first = await followName(PEOPLE, 1);
      const a = await wayNow();
      await page.getByRole('button', { name: 'Its life on one page' }).click();
      await waitFor(() => document.querySelector('.story .paper-map'));
      const life = await wayNow();
      const second = await followName(PEOPLE, 0);
      const b = await wayNow();
      await page.locator('.way-back').click();
      await waitFor(() => document.querySelector('.story'));
      const c = { ...(await wayNow()), y: Math.abs((await second.link.boundingBox()).y - second.y) };
      await page.keyboard.press('Escape');
      const d = await wayNow();
      await page.locator('.way-back').click();
      await waitFor(() => document.querySelector('.story'));
      const e = { ...(await wayNow()), same: await samePlace(first) };
      await page.keyboard.press('Escape');
      const f = await wayNow();
      // the next thing done in the world
      const ends = {};
      for (const [what, act] of Object.entries({
        'a click on the map': () => page.mouse.click(500, 400),
        'feeding': () => page.locator('.insp-btn-care').click(),
        'the space bar': () => page.keyboard.press('Space'),
        'following it': () => page.keyboard.press('f'),
      })) {
        await ev(() => { window.app.setPaused(false); window.app.openStory(); });
        const alive = await ev((sel) => [...document.querySelectorAll(sel)].findIndex((x) => window.app.sim.getAgent(Number(x.dataset.who.slice(1)))), PEOPLE);
        await followName(PEOPLE, alive);
        const was = await wayNow();
        await act();
        await sleep(500);
        const is = await wayNow();
        ends[what] = was.way === 'Back to the story' && !was.running && !is.way && is.running;
      }
      await ctx.close();
      assert(a.way === 'Back to the story' && a.id === first.who && a.tab === 'inspector' && !a.running, JSON.stringify(a));
      assert(b.way === `Back to ${life.page.replace('The', 'the')}` && b.id === second.who && !b.running, JSON.stringify({ life, b }));
      assert(c.page === life.page && c.y <= 2 && c.id === first.who, JSON.stringify(c));
      assert(!d.page && d.way === 'Back to the story' && !d.running, JSON.stringify(d));
      assert(e.page && !e.way && e.same && !e.running, JSON.stringify(e));
      assert(!f.page && !f.way && f.running && f.tab === 'stats', JSON.stringify(f));
      assert(Object.values(ends).every(Boolean), JSON.stringify(ends));
    });
    await check('on a phone its Back button goes back to the story, to the same place in it', async () => {
      const { ctx, p } = await openPage(390, 664, 'story-phone', '#run=two-civs&seed=77', { hasTouch: true, isMobile: true });
      page = p;
      await ev(() => { const { app } = window; app.setPaused(true); while (app.sim.tick < 700) app.sim.step(); app.setPaused(false); app.showSide(false); app.openStory(); });
      await sleep(400); // the back button learns of the page
      const name = await followName(PEOPLE, 1, true);
      await sleep(400);
      const a = await wayNow();
      await page.goBack().catch(() => {}); // (nothing is loaded)
      await waitFor(() => document.querySelector('.story'));
      const b = { ...(await wayNow()), same: await samePlace(name) };
      await sleep(400);
      await page.goBack().catch(() => {});
      await waitFor(() => !document.querySelector('.story'));
      const c = { ...(await wayNow()), shut: await ev(() => document.querySelector('.al').classList.contains('no-side')) };
      await ctx.close();
      assert(a.way === 'Back to the story' && a.id === name.who && !a.running, JSON.stringify(a));
      assert(b.page && b.same && !b.running, JSON.stringify(b));
      assert(!c.way && c.running && c.shut, JSON.stringify(c));
    });
    await check('the dead keep their portrait: beside their name, on their page, which prints on one sheet, and in the saved picture; without their genes in the color of their tribe', async () => {
      const ctx = await opened();
      /** How much of a picture's middle has the color of the creature's tribe. */
      const looks = async (id) => {
        await ev((i) => { window.app.setPaused(true); window.app.openAgent(i); }, id);
        await waitFor(() => document.querySelector('.insp-face:not([hidden]) canvas'));
        await page.getByRole('button', { name: 'Its life on one page' }).click();
        await waitFor(() => document.querySelector('.story .paper-map'));
        const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as picture' }).click()]);
        const png = readFileSync(await file.path());
        const sheets = [];
        for (const format of ['A4', 'Letter']) sheets.push(((await page.pdf({ format })).toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length);
        const seen = await ev(() => {
          const middle = (c) => [...c.getContext('2d').getImageData(Math.round(c.width / 2), Math.round(c.height / 2), 1, 1).data].slice(0, 3).join();
          return { face: middle(document.querySelector('.insp-face canvas')), page: middle(document.querySelector('.paper-map')), says: document.querySelector('.paper figcaption').textContent };
        });
        await page.keyboard.press('Escape');
        return { ...seen, png: png.readUInt32BE(16) >= 1200 && sheets.join() === '1,1', sheets };
      };
      const { id, name } = await ev(() => { const { app } = window; const a = app.sim.state.agents.find((x) => x.tribeId !== -1 && x.age > x.traits.maturityAge); app.enqueue({ kind: 'killAgent', id: a.id }); app.sim.step(); return { id: a.id, name: a.name }; });
      const kept = await looks(id);
      await ev((i) => { delete window.app.sim.state.lineage.find((l) => l.id === i).story; window.app.select(-1); }, id); // as in an old save
      const gone = await looks(id);
      await ctx.close();
      assert(kept.says === `${name} as it was in life, at the place where it died.` && kept.png, JSON.stringify(kept));
      assert(gone.says.startsWith(`${name} in the color of the `) && gone.png, JSON.stringify(gone));
      assert(kept.face === kept.page && gone.face === kept.face && gone.page === kept.page, JSON.stringify({ kept, gone }));
    });
    await check('a picture of this moment: the map on screen with the latest news, saved as a large PNG, with the map left as it was', async () => {
      const ctx = await opened();
      const before = await ev(() => { const { app } = window; const c = document.querySelector('canvas.world'); return { hash: app.sim.hash(), w: c.width, h: c.height, z: app.camera.zoom }; });
      await page.getByRole('button', { name: 'Take a picture of this moment' }).click();
      await waitFor(() => document.querySelector('.paper-moment canvas'));
      const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as picture' }).click()]);
      const png = readFileSync(await file.path());
      const seen = await ev(() => ({ news: document.querySelector('.paper-moment h2').textContent, when: document.querySelector('.paper-moment .paper-top').textContent }));
      await page.keyboard.press('Escape');
      const after = await ev(() => { const { app } = window; const c = document.querySelector('canvas.world'); return { w: c.width, h: c.height, z: app.camera.zoom, open: !!document.querySelector('.story') }; });
      await ctx.close();
      assert(png.readUInt32BE(16) >= 1200, `${png.readUInt32BE(16)} px wide`);
      assert(seen.news.length > 10 && /^Day \d+, \d\d:\d\d\. Two Civilizations, \d+ creatures alive\./.test(seen.when), JSON.stringify(seen));
      assert(!after.open && after.w === before.w && after.h === before.h && after.z === before.z, JSON.stringify({ before, after }));
    });
    await check('a picture of this moment with a layer on: the map fills it to all four edges, on a phone too, and a line says what the colors mean', async () => {
      const main = page;
      const bad = [];
      for (const [w, hgt, device] of [[1366, 768, {}], [390, 664, { deviceScaleFactor: 3, isMobile: true, hasTouch: true }]]) {
        const { ctx, p } = await openPage(w, hgt, `moment-${w}`, '#run=two-civs&seed=77', device);
        page = p;
        try {
          await ev(() => window.app.setPaused(true));
          for (const whole of [false, true])
            for (const layer of whole ? ['territory'] : ['none', 'food', 'territory', 'disease', 'gene']) {
              await ev(({ whole, layer }) => (window.app.setOverlay(layer), whole && window.app.fitWorld()), { whole, layer });
              await frames(3);
              await page.getByRole('button', { name: 'Take a picture of this moment' }).click();
              await waitFor(() => document.querySelector('.paper-moment canvas'));
              const m = await ev(() => {
                const c = document.querySelector('.paper-moment canvas');
                const key = document.querySelector('.paper-moment figcaption');
                // the part of a strip along an edge that has the near black of the controls, and not of land, water or a layer
                const dark = (x, y, w, h) => {
                  const d = c.getContext('2d').getImageData(x, y, w, h).data;
                  let n = 0;
                  for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) < 34) n++;
                  return n / (w * h);
                };
                return { dark: Math.max(dark(0, 0, c.width, 6), dark(0, c.height - 6, c.width, 6), dark(0, 0, 6, c.height), dark(c.width - 6, 0, 6, c.height)), key: key?.textContent ?? '', steps: key?.querySelectorAll('rect').length ?? 0 };
              });
              await page.keyboard.press('Escape');
              await waitFor(() => !document.querySelector('.story'));
              const said = layer === 'none' ? !m.key : m.key.length > 12 && (layer === 'territory') === (m.steps === 0);
              if (m.dark > 0.05 || !said) bad.push(`${w}x${hgt}, ${whole ? 'the whole island' : 'close'}, ${layer}: ${JSON.stringify(m)}`);
            }
        } finally {
          page = main;
          await ctx.close();
        }
      }
      assert(!bad.length, bad.join(' | '));
    });
  });

  // =================================================================== layout and contrast
  for (const [w, hgt] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ]) {
    await section(`layout ${w}x${hgt}`, async () => {
      const { ctx, p } = await openPage(w, hgt, `layout-${w}`);
      page = p;
      const states = [
        ['start screen', async () => {}],
        [
          'main screen',
          async () => {
            await page.locator('.st-start').click();
            await ev(() => window.app.setPaused(true));
          },
        ],
        [
          'Add agents tool, genes open, Agent tab',
          async () => {
            await page.keyboard.press('2');
            await openTool();
            if (!(await page.locator('.tool-panel .designer details.fold').evaluate((d) => d.open))) await page.locator('.tool-panel .designer details.fold > summary').click();
            await ev(() => {
              const a = window.app.sim.state.agents[0];
              window.app.select(a.id);
              window.app.follow(a.id);
            });
          },
        ],
        [
          'Paint terrain tool, Events tab, data layer',
          async () => {
            await page.keyboard.press('7');
            await openTool();
            await setTab('Events');
            await ev(() => window.app.setOverlay('territory'));
          },
        ],
        [
          'Disaster tool, More charts and help',
          async () => {
            await page.keyboard.press('8');
            await ev(() => window.app.setOverlay('disease'));
            await setTab('Overview');
            await ev(() => (document.querySelector('.pane-stats .an-more').open = true));
            await page.keyboard.press('h');
          },
        ],
        [
          'Settings drawer with More settings',
          async () => {
            await page.keyboard.press('Escape');
            await page.keyboard.press('1');
            await openMore();
          },
        ],
        [
          'Layers menu and the speed menu',
          async () => {
            await ev(() => window.app.showSettings(false));
            await openLayers();
          },
        ],
      ];
      for (const [label, setup] of states) {
        await check(label, async () => {
          await setup();
          await sleep(350);
          await frames(3);
          const issues = await ev(layoutAudit);
          if (shotsDir) {
            mkdirSync(shotsDir, { recursive: true });
            await page.screenshot({ path: join(shotsDir, `layout-${w}x${hgt}-${label.replace(/[^a-z0-9]+/gi, '-')}.png`) });
          }
          assert(!issues.length, issues.slice(0, 12).join('; ') + (issues.length > 12 ? ` (and ${issues.length - 12} more)` : ''));
        });
      }
      await check('every experiment is in view on the start screen', async () => {
        await closeLayers();
        await page.locator('.exp-btn').click();
        await page.locator('.st-item').first().click();
        await sleep(200);
        const st = await ev(() => {
          const box = document.querySelector('.st-scroll').getBoundingClientRect();
          return [...document.querySelectorAll('.st-item')].map((b) => {
            const r = b.getBoundingClientRect();
            return { name: b.querySelector('.st-item-name').textContent, ok: r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5 };
          });
        });
        await page.keyboard.press('Escape');
        const hidden = st.filter((x) => !x.ok).map((x) => x.name);
        assert(st.length === 7 && !hidden.length, `scrolled out of view: ${hidden.join(', ')}`);
      });
      await check('the map gets most of the window', async () => {
        await closeLayers();
        const st = await ev(() => {
          const c = window.__ui.canvasRect();
          return { share: (c.w * c.h) / (window.innerWidth * window.innerHeight), w: c.w, h: c.h };
        });
        assert(st.share >= 0.62, `the map covers ${(st.share * 100).toFixed(0)}% of the window`);
        return `${st.w}x${st.h} px, ${(st.share * 100).toFixed(0)}% of the window`;
      });
      await check('opening menus, folds, the drawer and the start screen never scrolls the page', async () => {
        const bad = [];
        const probe = async (what) => {
          await sleep(250);
          const st = await ev(() => ({ y: window.scrollY, body: document.body.scrollTop, app: document.querySelector('#app').scrollTop, al: document.querySelector('.al').scrollTop, stage: document.querySelector('.stage').scrollTop, top: document.querySelector('.al').getBoundingClientRect().top }));
          if (st.y || st.body || st.app || st.al || st.stage || st.top !== 0) bad.push(`${what}: ${JSON.stringify(st)}`);
        };
        await openLayers();
        await probe('layers');
        await closeLayers();
        await page.locator('.speed-label').click();
        await probe('speed menu');
        await page.keyboard.press('Escape');
        await openMore();
        await probe('drawer');
        await ev(() => window.app.showSettings(false));
        await page.keyboard.press('2');
        await probe('tool panel');
        await page.keyboard.press('1');
        await page.locator('.exp-btn').click();
        for (const n of ['Plague Island', 'Wolves Among Sheep', 'Garden of Eden']) {
          const item = page.locator('.st-item', { has: page.locator('.st-item-name', { hasText: exact(n) }) });
          if (await item.count()) await item.click();
        }
        await probe('start screen');
        await page.keyboard.press('Escape');
        assert(!bad.length, bad.join('; '));
      });
      await check('a window resize keeps the canvas sharp and the view centred', async () => {
        await ev(() => window.app.stopFollow());
        await frames(2);
        const before = await ev(() => ({ x: window.app.camera.x, y: window.app.camera.y }));
        await page.setViewportSize({ width: w + 160, height: hgt + 90 });
        await sleep(300);
        await frames(3);
        const st = await ev(() => {
          const c = window.app.renderer.canvas;
          const r = c.getBoundingClientRect();
          const cam = window.app.camera;
          return { cw: c.width, ch: c.height, rw: r.width, rh: r.height, vw: cam.viewW, vh: cam.viewH, x: cam.x, y: cam.y, dpr: window.app.renderer.dpr };
        });
        await page.setViewportSize({ width: w, height: hgt });
        await sleep(300);
        assert(Math.abs(st.cw - Math.floor(st.rw * st.dpr)) <= 1 && Math.abs(st.ch - Math.floor(st.rh * st.dpr)) <= 1, `backing store ${st.cw}x${st.ch} for ${st.rw}x${st.rh} CSS px`);
        assert(Math.abs(st.vw - st.rw) < 1 && Math.abs(st.vh - st.rh) < 1, `camera view ${st.vw}x${st.vh} vs canvas ${st.rw}x${st.rh}`);
        approx(st.x, before.x, 1, 'camera x after resize');
        approx(st.y, before.y, 1, 'camera y after resize');
        return `${st.rw}x${st.rh} to ${st.cw}x${st.ch} px`;
      });
      if (w === 1440) {
        await check('text contrast (WCAG AA) of all visible text', async () => {
          const fails = [];
          await page.locator('.exp-btn').click();
          await sleep(250);
          fails.push(...(await ev(contrastAudit)));
          await page.keyboard.press('Escape');
          await ev(() => window.app.select(window.app.sim.state.agents[0].id));
          await sleep(300);
          for (const tab of ['Creature', 'Overview', 'Events']) {
            await setTab(tab);
            await sleep(250);
            fails.push(...(await ev(contrastAudit)));
          }
          await page.keyboard.press('2');
          await sleep(200);
          fails.push(...(await ev(contrastAudit)));
          await page.keyboard.press('8');
          await sleep(200);
          fails.push(...(await ev(contrastAudit)));
          await page.keyboard.press('1');
          await openMore();
          await sleep(200);
          fails.push(...(await ev(contrastAudit)));
          await ev(() => window.app.showSettings(false));
          await openLayers();
          fails.push(...(await ev(contrastAudit)));
          await closeLayers();
          await ev(() => window.app.confirm('Restarted the test notice.'));
          await sleep(300);
          fails.push(...(await ev(contrastAudit)));
          await page.keyboard.press('h');
          await sleep(250);
          fails.push(...(await ev(contrastAudit)));
          await page.keyboard.press('Escape');
          const uniq = [...new Map(fails.map((f) => [f.key, f])).values()];
          for (const f of uniq.slice(0, 40)) info(`low contrast ${f.ratio.toFixed(2)}:1 (below ${f.need}) ${f.sel} "${f.text}" ${f.fg} on ${f.bg}`);
          assert(!uniq.length, `${uniq.length} text styles below WCAG AA`);
          return 'all at least AA';
        });
      }
      await ctx.close();
    });
  }

  // =================================================================== phones
  await section('phone', async () => {
    const { ctx, p } = await openPage(390, 664, 'phone', '#run=eden&seed=12345', { hasTouch: true, isMobile: true });
    page = p;
    await fresh('eden', 12345, 60);
    const strip = () =>
      ev(() => {
        const r = document.querySelector('.tool-panel').getBoundingClientRect();
        const c = window.__ui.canvasRect();
        const b = window.app.view.brush;
        const q = b && window.__ui.screenOf(b.x, b.y);
        return { tool: window.app.tool.id, folded: window.app.toolPanel.folded, top: (r.top - c.y) / c.h, bottom: c.y + c.h - r.bottom, h: r.height, circle: !!q && q.y < r.top && q.x > 8 };
      });
    /** Share of the largest tribe on screen, the zoom, and the bright part of the tiny map on the whole-map button. */
    const sight = () =>
      ev(() => {
        const { sim, camera: c } = window.app;
        const by = new Map();
        for (const a of sim.state.agents) by.set(a.tribeId, [...(by.get(a.tribeId) ?? []), a]);
        const big = [...by.values()].sort((p, q) => q.length - p.length)[0];
        const on = (a) => Math.abs(a.x - c.x) * c.zoom < c.viewW / 2 && Math.abs(a.y - c.y) * c.zoom < c.viewH / 2;
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const [w, b] = [box('.where-world'), box('.where-here')];
        return { x: Math.round(c.x), y: Math.round(c.y), zoom: +c.targetZoom.toFixed(2), tribe: big.filter(on).length / big.length, all: sim.state.agents.filter(on).length / sim.state.agents.length, tall: (sim.worldH * c.zoom) / c.viewH, bright: +((b.width * b.height) / (w.width * w.height)).toFixed(2) };
      });
    await check('phone: a world opens close to its largest camp; the whole-map button shows all of it and where you are', async () => {
      await ev(() => window.app.setPaused(true));
      await page.setViewportSize({ width: 390, height: 664 });
      await ev(() => window.app.startScenario(window.app.scenario, { seed: 12345 }));
      await sleep(400);
      const open = await sight();
      await page.setViewportSize({ width: 844, height: 390 });
      await sleep(400);
      const turned = await sight();
      await page.setViewportSize({ width: 390, height: 664 });
      await sleep(400);
      const back = await sight();
      await page.locator('.zoom [aria-label="Show the whole map"]').tap();
      await sleep(400);
      const whole = await sight();
      assert(open.tall >= 1 && open.zoom >= 1 && open.tribe > 0.6 && open.bright < 0.3, `opened ${JSON.stringify(open)}`);
      assert([turned, back].every((v) => v.x === open.x && v.y === open.y && v.zoom === open.zoom), `turned ${JSON.stringify(turned)}, back ${JSON.stringify(back)}`);
      assert(whole.all === 1 && whole.bright > 0.8, `whole map ${JSON.stringify(whole)}`);
      return `${open.zoom} px per unit with ${Math.round(open.tribe * 100)}% of the largest tribe on screen, ${whole.zoom} for the whole map`;
    });
    await check('phone: one button opens the tools with their names, and a tap beside them only closes them', async () => {
      await page.locator('.rail-open').tap();
      const list = await ev(() => {
        const r = document.querySelector('.rail').getBoundingClientRect();
        return { names: [...document.querySelectorAll('.rail-btn')].filter((b) => b.offsetHeight >= 44).map((b) => getComputedStyle(b, '::after').content.replace(/"/g, '')), inside: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
      });
      assert(list.names.join() === TOOL_NAMES.join() && list.inside, JSON.stringify(list));
      await page.locator('.rail-btn').nth(3).tap();
      await page.locator('.rail-open').tap();
      const log = () => ev(() => window.app.sim.state.interventionLog.length);
      const n = await log();
      await page.touchscreen.tap(330, 330);
      await sleep(300);
      const st = await ev(() => ({ tool: window.app.tool.id, open: window.__ui.visible(document.querySelector('.rail')) }));
      assert(st.tool === 'addFood' && !st.open && (await log()) === n, `after the tap ${JSON.stringify(st)}, ${(await log()) - n} changes to the world`);
      await page.locator('.tp-fold', { hasText: 'Done' }).tap(); // the cross that puts the tool away is on the folded line
      await page.locator('.tp-x').tap();
      await page.locator('[aria-label="Add food again"]').tap();
      const again = await ev(() => ({ tool: window.app.tool.id, folded: window.app.toolPanel.folded }));
      await page.locator('.tp-x').tap();
      assert(again.tool === 'addFood' && again.folded, `the last tool again: ${JSON.stringify(again)}`);
    });
    await check('phone: a finger that rests on a button sees its name, and lifting it does nothing', async () => {
      const cdp = await ctx.newCDPSession(p);
      const b = await page.locator('.zoom [aria-label="Zoom in"]').boundingBox();
      const at = [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }];
      const zoom = () => ev(() => window.app.camera.targetZoom);
      const z = await zoom();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
      await waitFor(() => document.querySelector('.tip.show'), null, 3000);
      const tip = await ev(() => document.querySelector('.tip').textContent);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(200);
      const held = await zoom();
      await page.locator('.zoom [aria-label="Zoom in"]').tap();
      await sleep(200);
      const tapped = await zoom();
      assert(tip === 'Zoom in' && held === z && tapped > z, `tip "${tip}", zoom ${z}, ${held} after the hold, ${tapped} after a tap`);
      return tip;
    });
    await check('phone: the options of a tool are a strip at the bottom that folds on the first touch of the map', async () => {
      await page.locator('.rail-open').tap();
      await page.locator('.rail-btn').nth(7).tap();
      await sleep(150);
      const open = await strip();
      await ev(() => (document.querySelector('.tp-more').scrollTop = 150));
      const at = await ev(() => {
        const t = window.app.sim.state.tribes[0];
        return window.__ui.screenOf(t.homeX, t.homeY);
      });
      const c = await ev(() => window.__ui.canvasRect());
      await page.touchscreen.tap(Math.max(at.x, c.x + 90), Math.min(at.y, c.y + c.h * 0.3));
      await sleep(300);
      await ev(() => window.clearTimeout(window.app.awayTimer)); // after a strike the tool goes away by itself (a check of the touch group); a slow machine would meet that here
      const used = await strip();
      const n = await ev(() => window.app.sim.state.interventionLog.length);
      await page.locator('.tp-fold', { hasText: 'Options' }).tap();
      await sleep(100);
      const again = await strip();
      const scrolled = await ev(() => document.querySelector('.tp-more').scrollTop);
      await page.locator('.tp-fold', { hasText: 'Done' }).tap();
      await page.locator('.tp-x').tap();
      const put = await strip();
      assert(!open.folded && open.top > 0.35 && open.bottom < 20 && open.circle, `opened ${JSON.stringify(open)}`);
      assert(used.folded && used.tool === 'disaster' && used.h < 60 && n === 1, `after a tap on the map ${JSON.stringify(used)}, ${n} interventions`);
      assert(!again.folded && scrolled === 0, `opened again ${JSON.stringify(again)}, scrolled to ${scrolled}`);
      assert(put.tool === 'inspect' && put.h === 0, `put away ${JSON.stringify(put)}`);
      return `free above the options: ${Math.round(open.top * 100)}% of the map, folded ${used.h} px`;
    });
    await check('phone: the top bar never breaks, and the day and the number of creatures always show', async () => {
      await ev(() => window.app.setPaused(true));
      const seen = [];
      for (const [w, h, rows] of [[320, 568, 2], [390, 664, 2], [430, 740, 2], [667, 331, 1], [844, 390, 1]]) {
        await page.setViewportSize({ width: w, height: h });
        await sleep(350);
        const r = await ev(() => {
          const bar = document.querySelector('.topbar');
          const b = bar.getBoundingClientRect();
          document.querySelector('.exp-name').textContent = 'Survival of the Fittest';
          const parts = [...bar.querySelectorAll('button, .clock-text > span:first-child, .pop-text')].filter((e) => e.offsetWidth && !e.closest('.menu'));
          const at = parts.map((e) => ({ what: (e.getAttribute('aria-label') || e.textContent).trim(), r: e.getBoundingClientRect(), button: e.matches('button') }));
          const cut = at.filter(({ r: q }) => q.left < b.left - 0.5 || q.right > b.right + 0.5 || q.top < b.top - 0.5 || q.bottom > b.bottom + 0.5).map((q) => q.what);
          const over = at.flatMap((p, i) => at.slice(i + 1).filter((q) => Math.min(p.r.right, q.r.right) - Math.max(p.r.left, q.r.left) > 1 && Math.min(p.r.bottom, q.r.bottom) - Math.max(p.r.top, q.r.top) > 1).map((q) => `${p.what} over ${q.what}`));
          return { rows: new Set(at.filter((q) => q.button).map((q) => Math.round((q.r.top + q.r.bottom) / 40))).size, cut, over, says: at.filter((q) => !q.button).map((q) => q.what).join(' '), wide: document.documentElement.scrollWidth - innerWidth };
        });
        const pop = await ev(() => window.app.sim.state.agents.length);
        assert(r.rows === rows && !r.cut.length && !r.over.length && r.wide <= 0 && new RegExp(`^Day \\d+ ${pop} creatures$`).test(r.says), `${w}x${h}: ${JSON.stringify(r)}, ${pop} alive`);
        seen.push(`${w}x${h} ${r.rows}`);
      }
      return `rows: ${seen.join(', ')}`;
    });
    await check('phone: Help fits the width, keeps its close button in view and tells gestures, not keys', async () => {
      await page.locator('.topbar').getByRole('button', { name: 'Help' }).tap();
      await sleep(200);
      const st = await ev(() => {
        const m = document.querySelector('.modal-back.show .modal');
        m.scrollTop = 900;
        const x = m.querySelector('.modal-head button').getBoundingClientRect();
        const top = m.getBoundingClientRect().top;
        return { wide: m.scrollWidth - m.clientWidth, text: m.innerText, close: x.top - top, size: Math.min(x.width, x.height) };
      });
      await page.locator('.modal').getByRole('button', { name: 'Close' }).tap();
      assert(st.wide <= 0, `${st.wide} px wider than the screen`);
      assert(st.close >= 0 && st.close < 30 && st.size >= 44, `close button ${st.close} px from the top, ${st.size} px`);
      assert(/two fingers/.test(st.text) && !/Ctrl|, key \d|Hover|right-click/i.test(st.text), `keys or a mouse on a touch screen: ${st.text.match(/.{0,30}(Ctrl|, key \d|Hover|right-click).{0,20}/i)?.[0] ?? 'no gestures'}`);
    });
    await check('phone: a tapped creature moves to the middle of the map above the sheet, and the sheet can be pulled up and down', async () => {
      await page.setViewportSize({ width: 390, height: 664 });
      await waitFor(() => window.app.camera.viewW === 390, null, 3000); // the world opens with a view for the size the app knows
      await ev(() => window.app.startScenario(window.app.scenario, { seed: 12345 }));
      await sleep(400);
      const low = await ev(() => {
        const { camera: c, sim } = window.app;
        const at = (a) => ({ id: a.id, ...window.__ui.screenOf(a.x, a.y) });
        return sim.state.agents.map(at).filter((a) => a.x > 60 && a.x < 320 && a.y > 400 && a.y < 600).sort((p, q) => q.y - p.y)[0];
      });
      const over = await ev(({ x, y }) => document.elementFromPoint(x, y)?.className, low);
      assert(over === 'world', `the creature at ${Math.round(low.x)}, ${Math.round(low.y)} lies under "${over}"`);
      await page.touchscreen.tap(low.x, low.y);
      await sleep(900);
      const st = () =>
        ev(() => {
          const side = document.querySelector('.side').getBoundingClientRect();
          const stage = document.querySelector('.stage').getBoundingClientRect();
          return { open: !document.querySelector('.al').classList.contains('no-side'), top: Math.round(side.top), gap: Math.round(innerHeight - side.bottom), free: [Math.round(stage.top), Math.round(stage.bottom)] };
        });
      const half = await st();
      const mid = await ev(() => {
        const a = window.app.sim.getAgent(window.app.view.selectedId);
        return a ? window.__ui.screenOf(a.x, a.y) : { tab: window.app.tab, zoom: window.app.camera.zoom };
      });
      const cdp = await ctx.newCDPSession(p);
      const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 130, y }] });
      const pull = async (from, to) => {
        await touch('touchStart', from);
        for (let i = 1; i <= 6; i++) {
          await sleep(30);
          await touch('touchMove', from + ((to - from) * i) / 6);
        }
        await sleep(150); // held still: no swipe
        await touch('touchEnd');
        await sleep(450);
        return st();
      };
      const up = await pull(half.top + 24, half.free[0] + 40);
      const tab = await ev(() => window.app.tab);
      const down = await pull(up.top + 24, half.top + 10);
      const shut = await pull(down.top + 24, 650);
      assert(Math.abs(mid.x - 195) < 24 && Math.abs(mid.y - (half.free[0] + half.free[1]) / 2) < 24, `the creature stands at ${JSON.stringify(mid)}, the map is free from ${half.free}`);
      assert(half.open && up.open && up.top === half.free[0] && up.gap === 0 && tab === 'inspector' && down.open && down.top === half.top && !shut.open, `half ${JSON.stringify(half)}, up ${JSON.stringify(up)} (${tab}), down ${JSON.stringify(down)}, shut ${JSON.stringify(shut)}`);
    });
    await check('phone: a panel left full comes up over half of the map again after the window was wide in between', async () => {
      const at = () => ev(() => ({ panel: Math.round(document.querySelector('.side').getBoundingClientRect().top), map: Math.round(document.querySelector('.stage').getBoundingClientRect().top) }));
      const size = async (width, height) => {
        await page.setViewportSize({ width, height });
        await sleep(400);
      };
      await size(390, 664);
      await ev(() => {
        window.app.showSide(true);
        window.app.sheet.setFull(true);
      });
      await sleep(400);
      const full = await at();
      await size(1280, 800);
      await size(390, 664);
      await ev(() => window.app.showSide(true));
      await sleep(400);
      const again = await at();
      await ev(() => window.app.showSide(false));
      assert(full.panel === full.map && again.panel > again.map + 100, JSON.stringify({ full, again }));
    });
    await check('phone: "Show on map" and "Show their camp" make a tall panel small, and the first time it is closed its button says "Panel"', async () => {
      await page.setViewportSize({ width: 390, height: 664 });
      await waitFor(() => window.app.camera.viewW === 390, null, 3000);
      await fresh('eden', 12345, 0);
      const st = () => ev(() => ({ tall: window.app.sheet.full, open: !window.app.root.classList.contains('no-side'), cover: document.elementFromPoint(195, 221)?.className }));
      const id = await ev(() => {
        localStorage.removeItem('al:sideNamed');
        const c = window.app.sim.state.agents[5];
        window.app.select(c.id, true);
        window.app.follow(c.id);
        return c.id;
      });
      await page.locator('.side-grow').tap();
      const tall = await st();
      await page.locator('.insp-btn', { hasText: 'Show on map' }).tap();
      await sleep(900);
      const shown = await st();
      const at = await ev((i) => window.__ui.screenOf(window.app.sim.getAgent(i).x, window.app.sim.getAgent(i).y), id);
      const followed = await ev(() => window.app.followId);
      await ev(() => window.app.openTribe(window.app.sim.state.tribes[1].id));
      await page.locator('.side-grow').tap();
      await page.locator('.insp-btn', { hasText: 'Show their camp' }).tap();
      await sleep(900);
      const camp = await st();
      const word = () => ev(() => document.querySelector('.topbar [aria-label="Side panel"]').innerText.trim());
      const before = await word();
      await page.locator('.side-x').tap();
      const after = await word();
      assert(tall.tall && tall.cover !== 'world' && !shown.tall && shown.open && Math.abs(at.x - 195) < 24 && Math.abs(at.y - 221) < 24, `tall ${JSON.stringify(tall)}, then ${JSON.stringify(shown)}, the creature at ${JSON.stringify(at)}`);
      assert(followed === id, `"Show on map" of ${id}, who was followed: now following ${followed}`);
      assert(!camp.tall && camp.open, `their camp: ${JSON.stringify(camp)}`);
      assert(before === '' && after === 'Panel', `the button said "${before}", then "${after}"`);
    });
    await check('phone: Add creatures starts with one line, joins the tribe that fits, and a tool never stands open with the panel', async () => {
      await fresh('eden', 12345, 0);
      const zoomAt = () => ev(() => Math.round(document.querySelector('.zoom').getBoundingClientRect().top));
      const z0 = await zoomAt();
      await page.locator('.rail-open').tap();
      await page.locator('.rail-btn').nth(1).tap();
      await sleep(300);
      const line = () => ev(() => ({ folded: window.app.toolPanel.folded, says: document.querySelector('.tp-title').innerText.replace(/\s*\n\s*/g, ', ') }));
      const first = await line();
      const z1 = await zoomAt();
      const home = (k) => ev((i) => ({ id: window.app.sim.state.tribes[i].id, ...window.__ui.screenOf(window.app.sim.state.tribes[i].homeX, window.app.sim.state.tribes[i].homeY) }), k);
      const last = () => ev(() => window.app.sim.state.interventionLog.at(-1)?.intervention.tribe);
      const k = await ev(() => window.app.sim.state.tribes.findIndex((t) => ((q) => q.x > 60 && q.x < 300 && q.y > 200 && q.y < 560)(window.__ui.screenOf(t.homeX, t.homeY))));
      const there = await home(k);
      await page.touchscreen.tap(there.x, there.y);
      await sleep(400);
      await ev(() => window.app.sim.step());
      const joined = await last();
      const mine = await ev((not) => {
        const s = window.app.sim.state;
        const t = s.tribes.find((q) => q.id !== not);
        s.myTribe = t.id;
        window.app.setTool('spawn');
        return { id: t.id, name: t.name };
      }, there.id);
      const second = await line();
      await page.touchscreen.tap(there.x, there.y);
      await sleep(400);
      await ev(() => window.app.sim.step());
      const own = await last();
      await page.locator('.topbar [aria-label="Side panel"]').tap();
      await sleep(300);
      const both = await ev(() => ({ tool: window.app.tool.id, open: !window.app.root.classList.contains('no-side') }));
      await ev(() => window.app.showSide(false));
      assert(first.folded && first.says === 'Add creatures, 20 creatures, Two fingers move the map' && z1 === z0, `${JSON.stringify(first)}, the buttons for zooming from ${z0} to ${z1}`);
      assert(joined === there.id && own === mine.id && second.says.includes(`20 for the ${mine.name}`), `placed at the camp of ${there.id}: joined ${joined}; with a tribe of mine, ${mine.id}: joined ${own}, "${second.says}"`);
      assert(both.open && both.tool === 'inspect', JSON.stringify(both));
      return second.says;
    });
    await check('tablet and phone: no button, label or notice on the map lies on another, whatever is open; the map key says when there is more of it', async () => {
      const { ctx: c, p: q } = await openPage(540, 720, 'on the map', '#run=fittest&seed=12345', { hasTouch: true, isMobile: true });
      await q.evaluate(() => {
        const { app } = window;
        document.querySelector('.wl-x')?.click();
        app.setPaused(true);
        app.sim.state.goal = { id: 'winter', first: app.sim.state.nextAgentId };
        app.goals.refresh(app.sim);
      });
      const bad = [];
      for (const [w, h] of [[540, 720], [390, 664], [360, 740], [844, 390], [1024, 768], [768, 1024]]) {
        await q.setViewportSize({ width: w, height: h });
        for (const panel of [false, true])
          for (const open of ['nothing', 'a tool', 'its options', 'its options and a notice', 'the map key', 'how the goal ended']) {
            await q.evaluate(([side, what]) => {
              const { app } = window;
              app.toaster.clear();
              app.mapKey.set(false);
              app.setTool('inspect');
              const tool = what === 'a tool' || what.startsWith('its options');
              if (tool) app.pickTool('disaster');
              if (tool) app.toolPanel.fold(what === 'a tool');
              app.showSide(side);
              app.sim.state.goal.end = what === 'how the goal ended' ? { won: false, why: 'Only 97 of the 120 creatures were alive when spring came. You removed 227 creatures yourself.', tick: app.sim.tick } : undefined;
              app.goals.refresh(app.sim);
              if (what === 'the map key') app.mapKey.set(true);
              if (what.endsWith('a notice')) app.confirm('Three tribes have died out: the Edenites, the Dawnfolk and the Meadowkin.', { timeout: 60000 });
            }, [panel, open]);
            const found = await q.evaluate(async (settle) => {
              for (let i = 0; i < 2; i++) {
                await window.__ui.frames(2);
                window.app.toolPanelMoved(); // (the app does this four times a second)
              }
              await window.__ui.frames(settle);
              const box = '.tool-panel, .map-key, .gl-map, .toast';
              const name = (e) => e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30);
              const list = [...document.querySelectorAll('.stage button, .stage .pill, .tool-panel, .map-key, .gl-map, .toast')]
                .filter((e) => window.__ui.visible(e) && !e.closest('.menu') && (e.matches(box) || !e.closest(box)))
                .map((e) => ({ name: name(e), r: e.getBoundingClientRect(), e }));
              const out = [];
              list.forEach((a, i) => {
                for (const b of list.slice(i + 1)) {
                  const wide = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
                  const high = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
                  if (wide > 1 && high > 1 && !a.e.contains(b.e) && !b.e.contains(a.e)) out.push(`${a.name} / ${b.name} (${Math.round(wide)}x${Math.round(high)})`);
                }
              });
              const key = document.querySelector('.mk-body');
              const more = getComputedStyle(document.querySelector('.mk-below')).visibility === 'visible';
              if (key.offsetHeight && more !== key.scrollHeight - key.clientHeight > 6) out.push(`the map key shows ${key.clientHeight} of ${key.scrollHeight} px and ${more ? 'says' : 'does not say'} that there is more`);
              return out;
            }, open.endsWith('a notice') ? 20 : 2); // (a notice comes in with a small movement)
            if (found.length) bad.push(`${w}x${h}${panel ? ' with the panel' : ''}, ${open}: ${found.join(', ')}`);
          }
      }
      await c.close();
      assert(!bad.length, bad.join('; '));
      return '72 states at six sizes';
    });
    await check('phone: a world where everyone has died says so and offers three ways on', async () => {
      await ev(() => {
        const a = window.app;
        a.setPaused(true);
        a.setTool('inspect');
        a.showSide(false); // where the panel leaves half of a small map, the card waits
        a.sim.enqueue({ kind: 'remove', x: a.sim.worldW / 2, y: a.sim.worldH / 2, radius: 4000 });
        a.sim.step();
      });
      const card = () =>
        ev(() => {
          const e = document.querySelector('.extinct');
          const r = e.getBoundingClientRect();
          const b = document.querySelector('.stage').getBoundingClientRect();
          return { shown: window.__ui.visible(e), inside: r.top >= b.top && r.left >= b.left && r.right <= b.right && r.bottom <= b.bottom, ways: [...e.querySelectorAll('.ex-ways button')].filter((q) => q.offsetHeight >= 44).map((q) => q.textContent), cut: e.scrollHeight - e.clientHeight };
        });
      const seen = [];
      for (const [w, h] of [[320, 568], [844, 390], [667, 331], [390, 664]]) {
        await page.setViewportSize({ width: w, height: h });
        await sleep(400);
        const c = await card();
        assert(c.shown && c.inside && c.cut <= 0 && c.ways.join() === 'Go back in time,Add creatures,Start again from day 1', `${w}x${h}: ${JSON.stringify(c)}`);
        seen.push(`${w}x${h}`);
      }
      await page.locator('.extinct button', { hasText: 'Go back in time' }).tap();
      const back = await ev(() => window.__ui.visible(document.querySelector('.back-menu')));
      await page.keyboard.press('Escape');
      await page.locator('.extinct button', { hasText: 'Add creatures' }).tap();
      await sleep(300);
      const tool = await ev(() => window.app.tool.id);
      const aside = await card();
      await page.touchscreen.tap(195, 220);
      await ev(() => {
        window.app.sim.step();
        window.app.setTool('inspect');
      });
      await sleep(400);
      const lives = await ev(() => window.app.sim.state.agents.length);
      const after = await card();
      assert(back && tool === 'spawn' && !aside.shown && lives > 0 && !after.shown, `earlier days ${back}, tool ${tool}, card while placing ${aside.shown}, ${lives} alive, card after that ${after.shown}`);
      return seen.join(', ');
    });
    await ctx.close();
  });

  // =================================================================== the four first things to try
  await section('first minutes', async () => {
    const state = () =>
      ev(() => {
        const { app, __ui } = window;
        const b = document.querySelector('.hint-box').getBoundingClientRect();
        const hits = (sel) =>
          [...document.querySelectorAll(sel)].filter((e) => {
            const r = e.getBoundingClientRect();
            return __ui.visible(e) && r.left < b.right - 0.5 && r.right > b.left + 0.5 && r.top < b.bottom - 0.5 && r.bottom > b.top + 0.5;
          });
        const act = document.querySelector('.wl-act');
        return {
          shown: __ui.visible(document.querySelector('.hint-box')),
          text: document.querySelector('.wl-say').textContent.trim(),
          act: __ui.visible(act) ? act.getAttribute('aria-label') : '',
          done: [...document.querySelectorAll('.wl-step')].filter((s) => s.getAttribute('aria-label')?.endsWith(', done')).length,
          over: hits('.rail, .zoom, .map-tr > *, .tool-panel, .pill, .toast, .side, .topbar').map((e) => e.className),
          small: [...document.querySelectorAll('.hint-box button')].filter((e) => __ui.visible(e) && Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height) < 44).length,
          key: __ui.visible(document.querySelector('.map-key')),
          tool: app.tool.id,
          sel: app.sim.getAgent(app.view.selectedId)?.name ?? '',
          pop: app.sim.state.agents.filter((a) => a.alive).length,
        };
      });
    /** The page point of the mark on the map: the ring's middle, or both ends of the dashed line. */
    const mark = () =>
      ev(() => {
        const c = window.__ui.canvasRect();
        const line = document.querySelector('.wl-mark line.wl-dash');
        const ring = document.querySelector('.wl-mark circle.wl-dash');
        const at = (e, x, y) => ({ x: c.x + Number(e.getAttribute(x)), y: c.y + Number(e.getAttribute(y)) });
        return line.style.display === 'none' ? [at(ring, 'cx', 'cy')] : [at(line, 'x1', 'y1'), at(line, 'x2', 'y2')];
      });
    /** Walk through the four steps the way the page asks for, checking every sentence against the world. */
    const walk = async (where, w, hgt, device, touch) => {
      const { ctx, p } = await openPage(w, hgt, `first minutes ${where}`, '#run=eden&seed=12345', device);
      page = p;
      const press = (q) => (touch ? page.touchscreen.tap(q.x, q.y) : page.mouse.click(q.x, q.y));
      const cdp = touch ? await ctx.newCDPSession(p) : null;
      const pick = async (n) => {
        const b = page.locator('.wl-step').nth(n);
        await (touch ? b.tap() : b.click());
        await waitFor(() => !window.app.camera.animating, null, 8000);
        await sleep(1300); // (it asks for the marked place only once the map is there)
        await frames(3);
      };
      /** After every step: nothing under the box, and on a touch screen no button too small for a finger. */
      const tidy = (s, step) => assert(s.shown && !s.over.length && !(touch && s.small), `${step}: ${JSON.stringify(s)}`);
      const verb = touch ? 'Tap' : 'Click';
      await ev(() => {
        window.app.setPaused(true);
        for (let i = 0; i < 260; i++) window.app.sim.step();
        window.app.toaster.clear();
      });
      await frames(3);
      await check(`${where}: the box is the only thing that explains itself on a first visit`, async () => {
        const s = await state();
        tidy(s, 'idle');
        assert(s.done === 0 && !s.key && /^Four things to try, in any order\./.test(s.text), JSON.stringify(s));
      });
      await check(`${where}: Meet someone`, async () => {
        await pick(0);
        const a = await state();
        tidy(a, 'asked');
        assert(a.text === `${verb} the creature in the ring to meet it.`, a.text);
        await press((await mark())[0]);
        await sleep(400);
        const b = await state();
        tidy(b, 'met');
        assert(b.done === 1 && b.sel && b.text.startsWith(`You met ${b.sel}, `), JSON.stringify(b));
        return b.text;
      });
      await sleep(600);
      await check(`${where}: Help someone, and it did help`, async () => {
        await pick(1);
        const a = await state();
        tidy(a, 'asked');
        const need = await ev(() => ({ food: window.app.sim.getAgent(window.app.view.selectedId).food, id: window.app.view.selectedId }));
        // a click beside it is answered each time
        const beside = await ev(() => {
          const c = window.__ui.canvasRect();
          for (let y = 70; y < c.height - 60; y += 14)
            for (let x = 90; x < c.width - 90; x += 14)
              if (document.elementFromPoint(c.x + x, c.y + y) === window.app.canvas && !window.app.renderer.pickAgents(window.app.sim, x, y, 34).length) return { x: c.x + x, y: c.y + y };
          return null;
        });
        if (beside) {
          await press(beside);
          await sleep(400);
          const one = (await state()).text;
          await sleep(500); // (not a double-click)
          await press(beside);
          await sleep(400);
          const two = (await state()).text;
          assert(one.startsWith(`You missed. ${verb} inside the ring to `) && two.startsWith('You missed again. '), `after a miss: "${one}", after the next: "${two}"`);
        }
        assert(a.sel && a.text.includes(a.sel) && new RegExp(`${verb} it to (feed|heal|help) it\\.$`).test(a.text), a.text);
        await press((await mark())[0]);
        await sleep(400);
        const b = await state();
        tidy(b, 'helped');
        const now = await ev((id) => window.app.sim.getAgent(id).food, need.id);
        assert(b.done === a.done + 1 && b.text.startsWith(a.sel) && b.act === 'Undo' && b.tool === 'inspect' && now > need.food, `food ${need.food} then ${now}, ${JSON.stringify(b)}`);
        return b.text;
      });
      await sleep(600);
      await check(`${where}: Drop a meteor, and Undo brings everybody back`, async () => {
        // what every tool does when it is taken next (`radius` is only the size of the one in hand, and here that is none)
        const tools = () => ev(() => JSON.stringify({ ...window.app.settings, radius: 0 }));
        const own = JSON.parse(await tools());
        await pick(2);
        const a = await state();
        tidy(a, 'asked');
        assert(a.tool === 'disaster' && a.text === `${verb} the crowd to drop a meteor on it. You can undo it.`, JSON.stringify(a));
        await press((await mark())[0]);
        await sleep(400);
        const b = await state();
        tidy(b, 'struck');
        const dead = Number(/^The meteor killed (\d+) /.exec(b.text)?.[1] ?? 0);
        assert(b.done === a.done + 1 && dead > 0 && a.pop - b.pop === dead && b.act === 'Undo' && b.tool === 'inspect', `${a.pop} then ${b.pop}: ${JSON.stringify(b)}`);
        // the Disaster tool goes on with this meteor, so that its button drops another one; nothing else may change
        const size = await ev(() => window.app.sim.state.interventionLog.filter((q) => q.intervention.disaster === 'meteor').at(-1).intervention.radius);
        const want = JSON.stringify({ ...own, disaster: 'meteor', sizes: { ...own.sizes, meteor: size } });
        assert((await tools()) === want, `the user's own tool settings: ${await tools()}, expected ${want}`);
        await page.locator('.wl-act').click();
        await frames(3);
        const c = await state();
        tidy(c, 'undone');
        assert(c.pop === a.pop && c.text.startsWith('Undone: ') && !c.act, JSON.stringify(c));
        return `${b.text} ${c.text}`;
      });
      await check(`${where}: the box and the legend of a data layer make room for each other`, async () => {
        const seen = [];
        for (const layer of ['territory', 'disease', 'none']) {
          await ev((k) => window.app.setOverlay(k), layer);
          await sleep(400);
          await frames(4);
          const m = await ev(() => {
            const c = window.__ui.canvasRect();
            const l = window.app.renderer.legendRect;
            const b = document.querySelector('.hint-box').getBoundingClientRect();
            const box = b.width > 0;
            return { box, legend: l.visible, apart: !box || !l.visible || c.x + l.x >= b.right || c.y + l.y + l.h <= b.top, top: Math.round(l.y) };
          });
          seen.push(`${layer}: ${m.box ? 'box' : 'no box'}`);
          assert(m.legend === (layer !== 'none') && m.apart && (m.box || touch) && (!m.legend || m.top >= 52), `${layer}: ${JSON.stringify(m)}`);
        }
        assert((await state()).shown, 'the box does not come back when the layer is off');
        return seen.join(', ');
      });
      await check(`${where}: Build a wall`, async () => {
        const walls = () => ev(() => window.app.sim.state.world.terrain.reduce((n, t) => n + (t === 7 ? 1 : 0), 0));
        await pick(3);
        const a = await state();
        tidy(a, 'asked');
        assert(a.tool === 'terrain' && a.text === 'Drag along the dashed line to build a wall.', JSON.stringify(a));
        const n0 = await walls();
        const [u, v] = await mark();
        const at = (k) => ({ x: u.x + ((v.x - u.x) * k) / 10, y: u.y + ((v.y - u.y) * k) / 10 });
        if (touch) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(0)] });
          for (let k = 1; k <= 10; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(k)] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await page.mouse.move(u.x, u.y);
          await page.mouse.down();
          for (let k = 1; k <= 10; k++) await page.mouse.move(at(k).x, at(k).y);
          await page.mouse.up();
        }
        await sleep(400);
        const b = await state();
        tidy(b, 'built');
        const n1 = await walls();
        assert(b.done === a.done + 1 && /^Your wall (went up between|shut|is \d+ tiles long)/.test(b.text) && b.act === 'Undo' && b.tool === 'inspect' && n1 > n0, JSON.stringify(b));
        return b.text;
      });
      return ctx;
    };

    await check('with nothing to point at there is no mark on the map (it left a dot in the top left corner)', async () => {
      const { ctx, p } = await openPage(1366, 768, 'first minutes mark', '#run=eden&seed=12345');
      page = p;
      const shown = () => ev(() => getComputedStyle(document.querySelector('.wl-mark')).display !== 'none');
      const idle = await shown();
      await ev(() => localStorage.setItem('al:hint', 'done'));
      await page.reload();
      await waitFor(() => window.app?.renderer && document.querySelector('.hint-box'), null, 15_000);
      await sleep(400);
      const never = await shown();
      await ctx.close();
      assert(!idle && !never, `with the four things and none chosen: ${idle}, without them: ${never}`);
    });
    const ctx = await walk('1366x768', 1366, 768, {}, false);
    await check('closing it is one click and for good, the map key comes then, and Help brings it back', async () => {
      await page.locator('.wl-x').click();
      await frames(2);
      const a = await state();
      const kept = await ev(() => [localStorage.getItem('al:hint'), localStorage.getItem('al:mapkey')].join());
      await page.reload();
      await waitFor(() => window.app?.renderer && document.querySelector('.hint-box'), null, 15_000);
      await ev(installPageHelpers);
      await sleep(300);
      const b = await state();
      await page.locator('.topbar [aria-label="Help"]').click();
      await page.locator('.help-four').click();
      await frames(2);
      const c = await state();
      // (the map key opens by itself only where it hides nobody: not here, close up at the wall, but after the reload)
      assert(!a.shown && kept === 'done,', `closed: ${JSON.stringify(a)}, stored "${kept}"`);
      assert(!b.shown && b.key, `after a reload: ${JSON.stringify(b)}`);
      assert(c.shown && c.done === 0 && !(await ev(() => window.app.helpOpen)), `from Help: ${JSON.stringify(c)}`);
    });
    await check('with the keyboard alone: every step, its words and where the focus goes', async () => {
      await ev(() => {
        window.app.setPaused(true);
        window.app.canvas.focus();
      });
      const seen = [];
      const go = async (name, keys) => {
        for (let i = 0; i < 9 && !(await ev((n) => document.activeElement?.getAttribute('aria-label')?.startsWith(n), name)); i++) await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        await waitFor(() => !window.app.camera.animating, null, 8000);
        await sleep(300);
        const asked = await state();
        const onMap = await ev(() => document.activeElement === window.app.canvas);
        await keys();
        await sleep(400);
        const s = await state();
        seen.push(`${asked.text} ${s.text}`);
        assert(onMap && /Enter/.test(asked.text), `${name}: focus on the map ${onMap}, "${asked.text}"`);
        return s;
      };
      const enter = () => page.keyboard.press('Enter');
      const a = await go('Meet someone', enter);
      const b = await go('Help someone', enter);
      const c = await go('Drop a meteor', enter);
      const d = await go('Build a wall', async () => {
        const right = await ev(() => document.querySelector('.wl-say').textContent.includes('right arrow'));
        await page.keyboard.down('Enter');
        await page.keyboard.down(right ? 'ArrowRight' : 'ArrowDown');
        await sleep(900);
        await page.keyboard.up(right ? 'ArrowRight' : 'ArrowDown');
        await page.keyboard.up('Enter');
      });
      assert(a.done === 1 && b.done === 2 && c.done === 3 && d.done === 4, `${JSON.stringify([a, b, c, d])}`);
      return seen.join(' / ');
    });
    await ctx.close();
    await (await walk('1366x768 at 150% zoom', 911, 512, {}, false)).close();
    const phone = await walk('phone', 390, 664, { hasTouch: true, isMobile: true }, true);
    await check('phone: while the panel is open one line is left of the box, and it brings it back', async () => {
      const line = () => ev(() => ({ line: window.__ui.visible(document.querySelector('.wl-line')), steps: window.__ui.visible(document.querySelector('.wl-steps')), high: Math.round(document.querySelector('.hint-box').getBoundingClientRect().height), panel: !document.querySelector('.al').classList.contains('no-side') }));
      await ev(() => window.app.showSide(true));
      await sleep(400);
      const a = await line();
      await page.locator('.wl-line').tap();
      await sleep(400);
      const b = await line();
      assert(a.line && !a.steps && a.high <= 50 && a.panel && !b.line && b.steps && !b.panel, JSON.stringify([a, b]));
    });
    await phone.close();
    await check('phone: a short tap counts while another finger rests on the map, and on day 3 the box goes for good', async () => {
      const { ctx, p } = await openPage(390, 664, 'first minutes thumb', '#run=eden&seed=12345', { hasTouch: true, isMobile: true });
      page = p;
      const cdp = await ctx.newCDPSession(p);
      await ev(() => window.app.setPaused(true));
      await page.locator('.wl-step').nth(1).tap();
      await waitFor(() => !window.app.camera.animating, null, 8000);
      await sleep(1300);
      const [ring] = await mark();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 12, y: ring.y + 60, id: 1 }] });
      await sleep(700);
      await page.touchscreen.tap(ring.x, ring.y);
      await sleep(400);
      const fed = await state();
      await ev(() => {
        const { app } = window;
        app.stopFollow();
        while (app.sim.tick < 4.2 * app.sim.config.dayLength) app.sim.step();
      });
      const gone = await waitFor(() => !document.querySelector('.hint-box').classList.contains('show'), null, 30_000).then(() => true, () => false);
      const kept = await ev(() => localStorage.getItem('al:hint'));
      await ctx.close();
      assert(fed.act === 'Undo' && fed.done >= 1, `the tap: ${JSON.stringify(fed)}`);
      assert(gone && kept === 'done', `gone ${gone}, stored "${kept}"`);
    });
    await (await walk('phone on its side', 750, 342, { hasTouch: true, isMobile: true }, true)).close();

    await check('"Show the four things to try" in Help brings them from every state of the map, and an empty world offers to start again', async () => {
      const states = {
        'a second visit': () => document.querySelector('.wl-x').click(),
        'a layer': (app) => app.setGeneLayer(3),
        'a tool with its options': (app) => (app.pickTool('disaster'), app.toolPanel.fold(false)),
        'the panel': (app) => app.showSide(true),
        'the map key': (app) => app.mapKey.set(true),
        'Settings': (app) => app.showSettings(true),
        'nobody alive': (app) => {
          app.showSettings(false);
          app.sim.enqueue({ kind: 'remove', x: app.sim.worldW / 2, y: app.sim.worldH / 2, radius: 4000 });
          app.sim.step();
        },
        'the panel and a layer, with nobody alive': (app) => (app.setOverlay('disease'), app.showSide(true)),
      };
      for (const [w, h, touch] of [[540, 720, true], [667, 331, true], [911, 512, false]]) {
        const { ctx, p } = await openPage(w, h, `first minutes help ${w}`, '#run=eden&seed=12345', touch ? { hasTouch: true, isMobile: true } : {});
        page = p;
        await ev(() => window.app.setPaused(true));
        const bad = [];
        for (const [name, set] of Object.entries(states)) {
          await ev(`(${set})(window.app)`);
          if (name === 'a second visit') {
            await page.reload();
            await waitFor(() => window.app?.renderer && document.querySelector('.hint-box'));
            await ev(installPageHelpers);
            await ev(() => window.app.setPaused(true));
            await frames(20);
            if (await ev(() => window.__ui.visible(document.querySelector('.wl-steps')))) bad.push('closed for good, and yet it opens by itself');
          }
          await frames(4);
          await ev(() => document.querySelector('.topbar [aria-label="Help"]').click());
          await frames(2);
          await ev(() => (window.app.toaster.clear(), document.querySelector('.help-four').click()));
          await frames(5);
          const seen = await ev(() => {
            const on = [...document.querySelectorAll('.wl-step')].filter((b) => {
              const r = b.getBoundingClientRect();
              return r.width && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.wl-step') === b;
            });
            return { steps: on.length, text: document.querySelector('.wl-say').textContent.trim(), act: document.querySelector('.wl-act').offsetParent ? document.querySelector('.wl-act').getAttribute('aria-label') : '' };
          });
          const dead = name.includes('nobody');
          if (seen.steps !== 4 || seen.text.startsWith('Nobody is alive') !== dead || dead !== (seen.act === 'Start again from day 1')) bad.push(`${name}: ${JSON.stringify(seen)}`);
        }
        await ev(() => document.querySelector('.wl-act').click());
        await frames(5);
        await ev(() => (window.app.sim.state.tick += 4 * window.app.sim.config.dayLength)); // (by itself it goes on day 3: not when somebody asked for it)
        await frames(5);
        const again = await ev(() => ({ alive: window.app.sim.state.agents.length, text: document.querySelector('.wl-say').textContent.trim(), shown: window.__ui.visible(document.querySelector('.wl-steps')) }));
        await ctx.close();
        assert(!bad.length, `${w}x${h}: ${bad.join('; ')}`);
        assert(again.alive > 0 && again.shown && again.text.startsWith('Four things to try'), `${w}x${h}, started again: ${JSON.stringify(again)}`);
      }
    });

    await check('the start screen has one line for newcomers, until a world has been started here', async () => {
      const { ctx, p } = await openPage(1366, 768, 'first minutes start');
      page = p;
      const line = page.locator('.st-hello');
      await line.waitFor({ state: 'visible', timeout: 5000 });
      const words = await line.textContent();
      await line.click();
      await frames(3);
      const s = await state();
      const id = await ev(() => (window.app.startOpen ? 'start screen' : window.app.sim.state.scenarioId));
      await page.locator('.exp-btn').click();
      await sleep(300);
      const again = await line.isVisible();
      await ctx.close();
      assert(words === 'New here? Start with Eden and try four things' && id === 'eden' && s.shown && !again, JSON.stringify({ words, id, again, s }));
    });
  });

  // =================================================================== performance
  if (runPerf) {
    await section('performance', async () => {
      const { ctx, p } = await openPage(1440, 900, 'perf', '#run=eden&seed=12345');
      page = p;
      await check('about 1000 agents: FPS at 1x and Max', async () => {
        await ev(() => window.app.setPaused(true));
        await page.keyboard.press('2');
        await setRange(slider('.tool-panel .designer', 'Group size'), 100);
        const cap = await ev(() => window.app.sim.config.maxAgents);
        const pts = await ev(() => {
          const out = [];
          const W = window.app.sim.worldW;
          const H = window.app.sim.worldH;
          for (const [fx, fy] of [
            [0.3, 0.3],
            [0.5, 0.3],
            [0.7, 0.3],
            [0.3, 0.5],
            [0.5, 0.5],
            [0.7, 0.5],
            [0.3, 0.7],
            [0.5, 0.7],
            [0.7, 0.7],
            [0.4, 0.4],
            [0.6, 0.6],
          ]) {
            const g = window.__ui.findTerrain(3, 2, W * fx, H * fy);
            if (g) out.push(g);
          }
          return out;
        });
        for (const g of pts) {
          const t = await tick();
          await clickWorld(g.x, g.y, { zoom: 1 });
          await waitTick(t + 1);
          if ((await pop()) >= Math.min(990, cap - 5)) break;
        }
        const n = await pop();
        assert(n >= Math.min(900, cap * 0.9), `only ${n} agents (cap ${cap})`);
        await ev(() => window.app.fitWorld());
        await page.keyboard.press('1');
        const measure = () =>
          ev(async () => {
            let frames = 0;
            const k0 = window.app.sim.tick;
            const t0 = performance.now();
            await new Promise((res) => {
              const f = () => {
                frames++;
                if (performance.now() - t0 < 3000) requestAnimationFrame(f);
                else res();
              };
              requestAnimationFrame(f);
            });
            const dt = performance.now() - t0;
            return { fps: (frames * 1000) / dt, tps: ((window.app.sim.tick - k0) * 1000) / dt, draw: window.app.renderer.stats.drawMs, n: window.app.sim.state.agents.length };
          });
        await pickSpeed(2);
        await ev(() => window.app.setPaused(false));
        await sleep(800);
        const one = await measure();
        await pickSpeed(9);
        await sleep(800);
        const max = await measure();
        await ev(() => window.app.setPaused(true));
        info(`perf @${one.n} agents, 1x: ${one.fps.toFixed(1)} FPS, ${one.tps.toFixed(1)} TPS, render ${one.draw.toFixed(2)} ms per frame`);
        info(`perf @${max.n} agents, Max: ${max.fps.toFixed(1)} FPS, ${max.tps.toFixed(1)} TPS, render ${max.draw.toFixed(2)} ms per frame`);
        assert(one.fps >= 20, `1x runs at ${one.fps.toFixed(1)} FPS`);
        assert(max.fps >= 10 && max.tps > one.tps, `Max: ${max.fps.toFixed(1)} FPS, ${max.tps.toFixed(1)} TPS`);
        return `1x: ${one.fps.toFixed(0)} FPS, Max: ${max.fps.toFixed(0)} FPS and ${max.tps.toFixed(0)} TPS`;
      });
      await check('close zoom with about 1000 agents still draws fast', async () => {
        const r = await ev(async () => {
          const a = window.app;
          const t = [...a.sim.state.tribes].filter((x) => x.extinctTick === -1).sort((x, y) => y.members - x.members)[0];
          window.__ui.centre(t ? t.homeX : a.sim.worldW / 2, t ? t.homeY : a.sim.worldH / 2, 5);
          a.setPaused(false);
          await new Promise((res) => setTimeout(res, 2500));
          a.setPaused(true);
          return { draw: a.renderer.stats.drawMs, fps: a.renderer.stats.fps, lines: a.renderer.stats.connections, drawn: a.renderer.stats.agentsDrawn };
        });
        info(`perf close zoom (5 px per unit): render ${r.draw.toFixed(2)} ms per frame, ${r.drawn} agents and ${r.lines} connections drawn, ${r.fps.toFixed(0)} FPS`);
        assert(r.draw < 30, `render ${r.draw.toFixed(1)} ms per frame`);
        return `${r.draw.toFixed(1)} ms per frame`;
      });
      await ctx.close();
    });
  }
} catch (err) {
  console.error(`audit aborted: ${err.stack || err.message}`);
  results.push({ name: `${group} > (aborted)`, ok: false, error: err.message });
} finally {
  await browser.close().catch(() => {});
  rmSync(tmp, { recursive: true, force: true });
}

// ------------------------------------------------------------------ layout audit (runs in the page)
function layoutAudit() {
  const out = [];
  const de = document.documentElement;
  if (de.scrollWidth > window.innerWidth + 1 || document.body.scrollWidth > window.innerWidth + 1) out.push(`horizontal page overflow ${de.scrollWidth}px > ${window.innerWidth}px`);
  if (de.scrollHeight > window.innerHeight + 1) out.push(`vertical page overflow ${de.scrollHeight}px`);
  const vis = window.__ui.visible;
  for (const sc of document.querySelectorAll('.pane.on, .modal, .drawer-body, .tp-more, .st-scroll, .start, .menu')) {
    if (vis(sc) && sc.scrollWidth > sc.clientWidth + 1) out.push(`${sc.className} scrolls sideways (${sc.scrollWidth} > ${sc.clientWidth})`);
  }
  const name = (el) =>
    `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className)
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join('.')}${el.textContent?.trim() ? ` "${el.textContent.trim().slice(0, 24)}"` : ''}`;
  const clipper = (el) => {
    for (let e = el.parentElement; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') return e;
    }
    return null;
  };
  const modalOpen = !!document.querySelector('.modal-back.show');
  const drawerOpen = !!document.querySelector('.drawer.show');
  // popovers float above the map controls; overlaps are only judged inside one layer
  const layer = (e) => e.closest('.modal-back, .menu.show, .tool-panel, .drawer, .start, .hover-card') || document.body;
  const covered = (e) => (modalOpen && !e.closest('.modal')) || (drawerOpen && !!e.closest('.side'));
  const sel = 'button, input:not([type=file]):not([type=checkbox]), select, label.ctl-toggle, summary, .pill, .hint-box, .clock, .pop-text, .exp-btn, .st-item';
  const els = [...document.querySelectorAll(sel)].filter((e) => vis(e) && !e.closest('.toasts') && !e.closest('.tip') && !covered(e));
  for (const e of els) {
    const r = e.getBoundingClientRect();
    const c = clipper(e);
    // content scrolled away inside a pane is not outside the window
    const scrolls = c && getComputedStyle(c).overflowY !== 'visible';
    if (r.left < -0.5 || r.right > window.innerWidth + 0.5 || (!scrolls && (r.top < -0.5 || r.bottom > window.innerHeight + 0.5)))
      out.push(`${name(e)} outside the window (${Math.round(r.left)} to ${Math.round(r.right)}, ${Math.round(r.top)} to ${Math.round(r.bottom)})`);
    if (c) {
      const cr = c.getBoundingClientRect();
      const cs = getComputedStyle(c);
      // horizontal clipping only (vertical clipping inside scroll panes is scrolling)
      if (cs.overflowX !== 'visible' && (r.left < cr.left - 0.5 || r.right > cr.right + 0.5)) out.push(`${name(e)} clipped by ${name(c).slice(0, 40)} (${Math.round(r.left)} to ${Math.round(r.right)} vs ${Math.round(cr.left)} to ${Math.round(cr.right)})`);
    }
  }
  // the part of an element that is on screen: its box cut by every scrolling or clipping ancestor
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    let { left, top, right, bottom } = r;
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const q = p.getBoundingClientRect();
      left = Math.max(left, q.left);
      top = Math.max(top, q.top);
      right = Math.min(right, q.right);
      bottom = Math.min(bottom, q.bottom);
    }
    return { left, top, right, bottom };
  };
  const boxes = els.map((e) => ({ e, r: shown(e), l: layer(e) })).filter((b) => b.r.right - b.r.left > 1 && b.r.bottom - b.r.top > 1);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.l !== b.l || a.e.contains(b.e) || b.e.contains(a.e)) continue;
      const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (ix > 1 && iy > 1) out.push(`${name(a.e)} overlaps ${name(b.e)} (${Math.round(ix)}x${Math.round(iy)} px)`);
    }
  }
  // truncated labels (ellipsis): experiment taglines may wrap, never truncate
  for (const e of document.querySelectorAll(
    '.ctl-label, .chip-label, .btn, .tab, .st-item-name, .an-chip, .ev-chip, .insp-btn, .an-seg, .rail-btn, .exp-name, .menu-item, .pill, .tp-title > span, .an-key-label, .an-tribe-name, .insp-util-name, .insp-meter-label, .insp-trait-name, .insp-row-label',
  )) {
    if (!vis(e) || covered(e)) continue;
    const cs = getComputedStyle(e);
    if ((cs.textOverflow === 'ellipsis' || cs.overflow === 'hidden') && e.scrollWidth > e.clientWidth + 1) out.push(`truncated text ${name(e)} (${e.scrollWidth} > ${e.clientWidth})`);
  }
  // canvas-drawn parts of the map (minimap, legends) against the controls over the map
  const c = window.__ui.canvasRect();
  const canvasBoxes = [];
  const add = (nm, rr, pad = 0) => {
    if (rr && rr.visible) canvasBoxes.push([nm, { left: c.x + rr.x - pad, top: c.y + rr.y - pad, right: c.x + rr.x + rr.w + pad, bottom: c.y + rr.y + rr.h + pad }]);
  };
  if (!document.querySelector('.al.start-open')) {
    add('minimap', window.app.renderer.minimapRect, 4);
    add('data legend', window.app.renderer.legendRect);
    add('connections legend', window.app.renderer.connectionsLegendRect);
  }
  const hud = [...document.querySelectorAll('.rail, .tool-panel, .pills .pill, .next-box, .map-tr > .layers-btn, .zoom, .hint-box')].filter(vis);
  // the options panel of a tool stays open while it is used: it must not cover the map's own controls
  for (const tp of document.querySelectorAll('.tool-panel')) {
    if (!vis(tp)) continue;
    const a = tp.getBoundingClientRect();
    for (const e of document.querySelectorAll('.pills .pill, .next-box, .map-tr > .layers-btn, .zoom, .hint-box, .rail')) {
      if (!vis(e)) continue;
      const b = e.getBoundingClientRect();
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0) out.push(`the tool options panel covers ${name(e)}`);
    }
  }
  for (const [nm, r] of canvasBoxes) {
    for (const e of hud) {
      const b = e.getBoundingClientRect();
      const ix = Math.min(r.right, b.right) - Math.max(r.left, b.left);
      const iy = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
      if (ix > 0 && iy > 0) out.push(`${nm} (canvas) sits under ${name(e)}`);
    }
    if (r.left < c.x - 0.5 || r.right > c.x + c.w + 0.5 || r.top < c.y - 0.5 || r.bottom > c.y + c.h + 0.5) out.push(`${nm} outside the canvas`);
  }
  for (let i = 0; i < canvasBoxes.length; i++)
    for (let j = i + 1; j < canvasBoxes.length; j++) {
      const [na, a] = canvasBoxes[i];
      const [nb, b] = canvasBoxes[j];
      if (Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)) out.push(`${na} overlaps the ${nb}`);
    }
  return [...new Set(out)];
}

// ------------------------------------------------------------------ design rules (run in the page)
/** Computed styles of every visible element against the design direction. */
function styleAudit() {
  const out = [];
  const ui = window.__ui;
  const probe = document.createElement('div');
  probe.style.boxShadow = getComputedStyle(document.documentElement).getPropertyValue('--pop-shadow');
  document.body.append(probe);
  const pop = getComputedStyle(probe).boxShadow;
  probe.remove();
  const name = (el) => `${el.tagName.toLowerCase()}${el.classList && el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : ''}`;
  const rgb = (s) => {
    const m = s && s.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1]
      .split(/[ ,/]+/)
      .filter(Boolean)
      .map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const hsl = ({ r, g, b }) => {
    r /= 255;
    g /= 255;
    b /= 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const l = (mx + mn) / 2;
    const d = mx - mn;
    if (!d) return { h: 0, s: 0, l };
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    return { h, s, l };
  };
  // teal and cyan (160 to 196 degrees), indigo, violet, purple and magenta (228 to 335 degrees)
  const banned = (c) => {
    if (!c || c.a < 0.2) return false;
    const { h, s, l } = hsl(c);
    return s > 0.3 && l > 0.15 && l < 0.85 && ((h >= 160 && h <= 196) || (h >= 228 && h <= 335));
  };
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') || el.tagName === 'CANVAS' || !ui.visible(el)) continue;
    const cs = getComputedStyle(el);
    const n = name(el);
    if (cs.backgroundImage && cs.backgroundImage.includes('gradient')) out.push(`gradient: ${n}`);
    if (cs.backdropFilter && cs.backdropFilter !== 'none') out.push(`backdrop-filter: ${n}`);
    if (cs.filter && cs.filter !== 'none') out.push(`filter ${cs.filter}: ${n}`);
    if (cs.textShadow && cs.textShadow !== 'none') out.push(`text-shadow: ${n}`);
    if (cs.boxShadow && cs.boxShadow !== 'none' && cs.boxShadow !== pop) out.push(`box-shadow "${cs.boxShadow}": ${n}`);
    const hasText = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    if (hasText) {
      if (cs.textTransform === 'uppercase' || cs.fontVariantCaps === 'all-small-caps' || cs.fontVariantCaps === 'small-caps') out.push(`uppercase: ${n}`);
      const ls = parseFloat(cs.letterSpacing);
      if (Number.isFinite(ls) && ls > parseFloat(cs.fontSize) * 0.02 + 0.01) out.push(`letter-spacing ${cs.letterSpacing}: ${n}`);
      if (/mono|courier|consolas|menlo/i.test(cs.fontFamily)) out.push(`monospace ${cs.fontFamily}: ${n}`);
      if (cs.fontStyle === 'italic') out.push(`italic: ${n}`);
    }
    const bl = parseFloat(cs.borderLeftWidth);
    if (bl >= 2 && cs.borderLeftStyle !== 'none' && bl > parseFloat(cs.borderRightWidth) + 0.5 && bl > parseFloat(cs.borderTopWidth) + 0.5) out.push(`left stripe ${bl}px: ${n}`);
    if (el.matches('button, input, select, .chip, .toast, .pill, kbd, .menu-item')) {
      const r = cs.borderTopLeftRadius;
      if (!r.endsWith('%') && parseFloat(r) > 2.01) out.push(`radius ${r}: ${n}`);
    }
    if (el.matches('.tool-panel, .menu, .drawer, .side, .start, .modal, .hover-card, .hint-box, .st-entry, .dsec, .an-block, .insp-block')) {
      if (parseFloat(cs.borderTopLeftRadius) > 0) out.push(`panel radius ${cs.borderTopLeftRadius}: ${n}`);
    }
    // data colours (tribe swatches, legend keys) are set inline from the simulation; everything else is the palette
    const inline = el.getAttribute('style') || '';
    if (!/background|color/.test(inline)) {
      if (hasText && banned(rgb(cs.color))) out.push(`color ${cs.color}: ${n}`);
      if (banned(rgb(cs.backgroundColor))) out.push(`background ${cs.backgroundColor}: ${n}`);
      if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && banned(rgb(cs.borderTopColor))) out.push(`border ${cs.borderTopColor}: ${n}`);
    }
  }
  return [...new Set(out)];
}

/** Visible text, tooltips, labels and placeholders against the writing rules. */
function textAudit() {
  const out = [];
  // dashes, minus, multiplication sign, ellipsis, curly quotes, arrows, bullets, middle dot, degree,
  // approximately, dagger, check marks, symbol and emoji ranges
  const bad = /[\u2012-\u2015\u2212\u00d7\u2026\u2018\u2019\u201c\u201d\u2190-\u21ff\u2022\u00b7\u00b0\u2248\u2020\u2021\u2600-\u27bf\u2b00-\u2bff\u{1f000}-\u{1faff}]/u;
  // file-format acronyms (CSV, PNG, JSON) are names, not all-caps styling
  const caps = /\b(?!(?:CSV|PNG|JSON)\b)[A-Z]{3,}\b/;
  const show = (s) => s.replace(/\s+/g, ' ').trim().slice(0, 60);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent;
    if (!t.trim() || !n.parentElement || !window.__ui.visible(n.parentElement) || n.parentElement.closest('script, style, noscript')) continue;
    const m = bad.exec(t);
    if (m) out.push(`character U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} in "${show(t)}"`);
    if (caps.test(t)) out.push(`all caps in "${show(t)}"`);
  }
  for (const el of document.querySelectorAll('[data-tip], [aria-label], [placeholder], [title]')) {
    for (const a of ['data-tip', 'aria-label', 'placeholder', 'title']) {
      const v = el.getAttribute(a);
      if (!v) continue;
      const m = bad.exec(v);
      if (m) out.push(`character U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} in ${a} "${show(v)}"`);
      if (caps.test(v)) out.push(`all caps in ${a} "${show(v)}"`);
    }
  }
  return [...new Set(out)];
}

// ------------------------------------------------------------------ contrast audit (runs in the page)
function contrastAudit() {
  const parse = (s) => {
    const m = s.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1]
      .split(/[ ,/]+/)
      .filter(Boolean)
      .map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const over = (top, under) => {
    const a = top[3];
    return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
  };
  const lum = (c) => {
    const f = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const canvas = window.app.renderer.canvas;
  const cRect = canvas.getBoundingClientRect();
  const k = canvas.width / cRect.width;
  const cctx = canvas.getContext('2d');
  const canvasAvg = (r) => {
    const x = Math.max(0, Math.round((r.left - cRect.left) * k));
    const y = Math.max(0, Math.round((r.top - cRect.top) * k));
    const w = Math.max(1, Math.min(canvas.width - x, Math.round(r.width * k)));
    const h = Math.max(1, Math.min(canvas.height - y, Math.round(r.height * k)));
    const d = cctx.getImageData(x, y, w, h).data;
    let R = 0,
      G = 0,
      B = 0,
      n = 0;
    for (let i = 0; i < d.length; i += 4) {
      R += d[i];
      G += d[i + 1];
      B += d[i + 2];
      n++;
    }
    return [R / n, G / n, B / n, 1];
  };
  const layerOf = (e) => {
    const cs = getComputedStyle(e);
    const c = parse(cs.backgroundColor);
    return c && c[3] > 0 ? c : null;
  };
  const bgOf = (el, rect) => {
    const layers = [];
    let base = null;
    for (let e = el; e; e = e.parentElement) {
      const l = layerOf(e);
      if (l) {
        if (l[3] >= 0.999) {
          base = l;
          break;
        }
        layers.push(l);
      }
      if (e.classList && e.classList.contains('stage')) {
        base = canvasAvg(rect);
        break;
      }
    }
    if (!base) base = [19, 18, 16, 1];
    let c = base;
    for (let i = layers.length - 1; i >= 0; i--) c = over(layers[i], c);
    return c;
  };
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !n.textContent.trim()) continue;
    seen.add(el);
    if (!window.__ui.visible(el) || el.closest('.tip, [disabled], .insp-dead, noscript') || el.closest('button:disabled')) continue;
    const cs = getComputedStyle(el);
    if (cs.color === 'rgba(0, 0, 0, 0)' || cs.webkitTextFillColor === 'rgba(0, 0, 0, 0)' || cs.backgroundClip === 'text') continue;
    const r = el.getBoundingClientRect();
    let fg = parse(cs.color);
    let op = 1;
    for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
    fg = [fg[0], fg[1], fg[2], fg[3] * op];
    const bg = bgOf(el, r);
    const fgc = over(fg, bg);
    const L1 = lum(fgc);
    const L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize);
    const bold = Number(cs.fontWeight) >= 700;
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    if (ratio < need) {
      const sel = `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}`;
      const hex = (c) =>
        '#' +
        c
          .slice(0, 3)
          .map((v) => Math.round(v).toString(16).padStart(2, '0'))
          .join('');
      out.push({ key: `${sel}|${hex(fgc)}|${hex(bg)}`, sel, text: n.textContent.trim().slice(0, 30), ratio, need, fg: hex(fgc), bg: hex(bg) });
    }
  }
  return out;
}

// ------------------------------------------------------------------ summary
const failed = results.filter((r) => !r.ok);
const passed = results.filter((r) => r.ok && !r.skipped).length;
const skipped = results.filter((r) => r.skipped).length;
const strayErrors = pageErrors.filter((e) => !results.some((r) => r.error && r.error.includes(e)));
console.log('');
if (strayErrors.length) {
  console.log(`  console or page errors (${strayErrors.length}):`);
  for (const e of strayErrors.slice(0, 20)) console.log(`    - ${e}`);
}
console.log(`ui-audit: ${passed} passed, ${failed.length} failed${skipped ? `, ${skipped} skipped` : ''} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (failed.length) {
  for (const f of failed) console.log(`  FAILED ${f.name}: ${f.error}`);
  process.exit(1);
}
if (strayErrors.length) process.exit(1);
if (!passed) {
  console.error(`No check ran${only || groupsRe ? ': none has a name that matches --only or --groups' : ''}.`);
  process.exit(2);
}
console.log(only || groupsRe || parts > 1 ? 'Every control that was audited works.' : 'Every audited control works.');
