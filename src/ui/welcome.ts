// OWNER: welcome. The first five minutes: four small things to try, in the place of the old one-time hint. Each is
// one button. Choosing it moves the map to a good place, takes the right tool and says in one sentence what to do;
// afterwards one sentence says what came of it and what to look at next. firststeps.ts finds the places and the words
// in the world as it is. The box only reads the world: what the user does goes through the same tools, and the same
// Undo, as always, and a step also counts when it is done without the box.
import './welcome.css';
import { agentRadius } from '../render/agents';
import { NONE, TERRAIN, type Agent, type AgentId, type Intervention } from '../sim/types';
import { usingKeyboard, usingPointer } from './a11y';
import type { App } from './app';
import { isFavorite } from './favorites';
import type { MapKey } from './help';
import { COMPACT_QUERY, forPointer, h, icon, isCoarsePointer, mediaMatches, store } from './dom';
import {
  actionText,
  aftermathText,
  childNear,
  doingText,
  fateText,
  helpedText,
  helpVerb,
  laterText,
  metText,
  crowdIn,
  meteorRadius,
  missing,
  needText,
  needsOf,
  newWall,
  pastWallText,
  pausedText,
  pickCrowd,
  pickNeedy,
  pickSomeone,
  pickWallLine,
  rollCall,
  struckText,
  undoneHelpText,
  undoneText,
  wallText,
  wounded,
  type Needs,
  type Needy,
  type Roll,
  type Story,
  type WallLine,
} from './firststeps';
import { myTribe } from './mytribe';
import { takeSize, type ToolId, type ToolSettings } from './tools';

type StepId = 'meet' | 'help' | 'meteor' | 'wall';

/** The meteor of the first try, at its largest: big enough to matter, small enough to leave somebody to watch. */
const METEOR = { disaster: 'meteor', radius: 75, intensity: 0.7 } as const;

const STEPS: readonly { id: StepId; name: string; short: string; icon: string; tool: ToolId }[] = [
  { id: 'meet', name: 'Meet someone', short: 'Meet', icon: 'person', tool: 'inspect' },
  { id: 'help', name: 'Help someone', short: 'Help', icon: 'hand', tool: 'bless' },
  { id: 'meteor', name: 'Drop a meteor', short: 'Meteor', icon: 'meteor', tool: 'disaster' },
  { id: 'wall', name: 'Build a wall', short: 'Wall', icon: 'wall', tool: 'terrain' },
];
const stepOf = (id: StepId) => STEPS.find((s) => s.id === id)!;

/** The step that an action of the user belongs to (with or without the box). */
const stepFor = (iv: Intervention): StepId | null =>
  iv.kind === 'boostAgent' ? 'help' : iv.kind === 'disaster' && iv.disaster === 'meteor' ? 'meteor' : iv.kind === 'paintTerrain' && iv.terrain === TERRAIN.Wall ? 'wall' : null;

/** What the user should find on the map now. */
type Mark = { id: AgentId } | { x: number; y: number; r: number } | WallLine;

/** The one button beside the sentence. */
interface Offer {
  label: string;
  short: string;
  icon: string;
  run: () => void;
}

/** What the box needs from the app beyond its public parts. */
export interface WelcomeHost {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  /** The restore point that Undo goes back to now (-1: none). */
  undoId(): number;
  mapKey: MapKey;
}

export interface Welcome {
  el: HTMLElement;
  /** While it is, nothing else explains itself on the map (the Map key waits). */
  readonly isOpen: boolean;
  /** The user asked for it in Help: no layer and no low map keeps it away. */
  readonly wanted: boolean;
  /** Show the box, unless it was closed for good. `again`: the user asked for it, so it starts afresh. */
  open(again?: boolean): void;
  /** The user is about to change the world with `iv`. */
  acting(iv: Intervention): void;
  /** That is done. True when the box says what came of it (then no notice is needed). */
  acted(): boolean;
  /** The creature a step asks for, when a click at this point of the map is meant for it: anywhere in its ring, whoever else stands there. */
  asked(sx: number, sy: number): Agent | null;
  /** A click on the map hit no creature. True when the box answers it. */
  missed(): boolean;
  /** A finger pressed the map for longer than a tap, with this tool, and nothing happened. True when the box says so. */
  pressedLong(tool: ToolId): boolean;
  /** True while a creature chosen on the map is told about in the box, so that no panel has to open over a small map. */
  meeting(): boolean;
  /** Another world is on screen, or (`sameRun`) another moment of this one. */
  worldChanged(sameRun: boolean): void;
  /** True once after the box has said what an Undo brought back. */
  saidUndone(): boolean;
  frame(now: number): void;
}

const SVG = 'http://www.w3.org/2000/svg';
const nothing = (): string => '';
const NOBODY = 'Nobody is alive in this world any more.';
/** The box has had its time on this day of the world, or this many days after it was last used. Asked for in Help it stays until it is closed, or all four are done. */
const LAST_DAY = 3;
const DAYS_MORE = 2;
/** What happened is news for a day of the world, and long enough (ms) to be read. */
const NEWS_MS = 20000;
const HINT = 'Four things to try, in any order.';
/** What the box says at rest, and how to move the map, for the hand that is in use: keys, mouse or fingers. */
const idleText = (): string => (usingKeyboard() ? `${HINT} Arrow keys move the map, plus and minus zoom.` : forPointer(`${HINT} Scroll to zoom, drag to move.`));

/** Write an attribute only when it changes: the mark is placed at every frame, and a page at rest should stay at rest. */
const write = (e: Element, name: string, value: string): void => void (e.getAttribute(name) === value || e.setAttribute(name, value));

export function buildWelcome(app: App, host: WelcomeHost): Welcome {
  const { stage, canvas } = host;
  let isOpen = false;
  /** The step chosen now and not done yet. */
  let step: StepId | null = null;
  let done = new Set<StepId>((store.get('welcome') ?? '').split(',').filter((s): s is StepId => STEPS.some((x) => x.id === s)));

  // what the box says: the sentence, what to look at next (it follows the world), and one button beside it
  let said: () => string = nothing;
  /** The words at rest were read out: from now on they are only shown when the box goes back to them. */
  let hinted = false;
  let next: () => string = nothing;
  let offer: () => Offer | null = () => null;
  let mark: Mark | null = null;
  /**
   * The sentence tells how things are, not what happened ("all 11 are alive again"): it goes at this time, and at the
   * latest when the user changes the world again. 0: it stays true and may stay.
   */
  let until = 0;
  /** When the step was chosen (the map is still on its way there for a moment). */
  let since = 0;
  /** Clicks beside the creature, in this step. */
  let misses = 0;
  /** The last press in this step was too long for a tap. */
  let long = false;
  /** When (ms, and tick of the world) the sentence on screen told of something that happened: it does not stay for days. */
  let news: { at: number; tick: number } | null = null;
  /** The day of the world on which the box goes for good. */
  let lastDay = LAST_DAY;
  let asked = false; // (it was asked for in Help)
  /** Someone the user followed when a step took the map elsewhere, and whom the box itself followed last. */
  let left: AgentId = NONE;
  let own: AgentId = NONE;

  // whom the user met and helped, so that another try finds somebody else
  const met = new Set<AgentId>();
  const told = new Set<Story>();
  const helped = new Set<AgentId>();
  let friend: AgentId = NONE;
  let aim: { id: AgentId; story?: Story; need?: Needy['need'] } = { id: NONE };

  /** The user's own tool settings while a step uses the tool with other ones. */
  let lent: ToolSettings | null = null;
  /** The world just before the user's action. */
  let before: { step: StepId; id: AgentId; needs: Needs | null; roll: Roll; terrain: Uint8Array | null } | null = null;
  /** The action whose result is told (`at`: its tick): how to see that it was undone, and what to say then. */
  let deed: { actions: number; at: number; undone: () => string } | null = null;
  let undoSaid = false;

  const panel = (): HTMLElement | null => stage.querySelector('.tool-panel');

  // ------------------------------------------------------------------ the box
  const sentence = h('span');
  const follow = h('span', { 'aria-live': 'off' });
  const act = h('button', { type: 'button', class: 'btn wl-act', style: 'display:none', onclick: () => offer()?.run() });
  const buttons = new Map<StepId, HTMLButtonElement>();
  const row = h('div', { class: 'wl-steps' });
  for (const s of STEPS) {
    const b = h('button', { type: 'button', class: 'wl-step', 'aria-pressed': 'false', onclick: () => choose(s.id) }, h('span', { class: 'wl-icon' }), h('span', { class: 'wl-long' }, s.name), h('span', { class: 'wl-short' }, s.short));
    buttons.set(s.id, b);
    row.append(b);
  }
  // the one line that is left of the box while the side panel takes most of a small screen
  const count = h('span', { class: 'wl-count' });
  const line = h('button', { type: 'button', class: 'wl-line', tip: 'Make room and show them', onclick: () => (makeRoom(), buttons.get('meet')!.focus({ preventScroll: true })) }, h('span', null, 'Four things to try'), count, icon('chevronUp', 14));
  const el = h(
    'div',
    { class: 'hint-box', role: 'group', 'aria-label': 'Four things to try' },
    line,
    h('p', { class: 'wl-say', role: 'status' }, sentence, ' ', follow),
    act,
    row,
    h('button', { type: 'button', class: 'btn icon ghost wl-x', 'aria-label': 'Close these four things', tip: 'Close for good (Help brings it back)', onclick: () => close() }, icon('x', 16)),
  );

  // the mark on the map: a ring, a circle or a line, dark under light so that it shows on any ground
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'wl-mark');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.display = 'none'; // (a line of no length still shows its round ends: a dot in the corner of the map)
  const pair = (tag: 'circle' | 'line'): SVGElement[] =>
    ['wl-halo', 'wl-dash'].map((cls) => {
      const e = document.createElementNS(SVG, tag);
      e.setAttribute('class', cls);
      svg.append(e);
      return e;
    });
  const circles = pair('circle');
  const lines = pair('line');
  canvas.after(svg, el);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => app.toolPanelMoved()).observe(el);

  const paintSteps = (): void => {
    for (const s of STEPS) {
      const b = buttons.get(s.id)!;
      const ok = done.has(s.id);
      b.classList.toggle('done', ok);
      b.setAttribute('aria-pressed', String(step === s.id));
      b.setAttribute('aria-label', ok ? `${s.name}, done` : s.name);
      b.firstElementChild!.replaceChildren(icon(ok ? 'check' : s.icon, 16));
    }
    count.textContent = done.size ? `${done.size} done` : '';
  };

  let followedAt = 0;
  /** Put the current words on screen. The second part follows the world, but not faster than it can be read. */
  const paint = (now = performance.now(), all = false): void => {
    const first = said();
    const second = app.running ? next() : pausedText(app.sim, next());
    const fresh = first !== sentence.textContent;
    if (fresh) {
      const hint = first.startsWith(HINT);
      if (hint && hinted) sentence.setAttribute('aria-live', 'off');
      else sentence.removeAttribute('aria-live');
      hinted ||= hint;
      sentence.textContent = first;
    }
    if (second !== follow.textContent && (fresh || all || now - followedAt >= 800)) {
      follow.textContent = second;
      followedAt = now;
    }
    const o = offer();
    if (!o && act.style.display !== 'none' && document.activeElement === act) (buttons.get(step ?? 'meet') ?? canvas).focus({ preventScroll: true });
    act.style.display = o ? '' : 'none';
    if (o && act.getAttribute('aria-label') !== o.label) {
      act.setAttribute('aria-label', o.label);
      act.replaceChildren(icon(o.icon, 16), h('span', { class: 'wl-long' }, o.label), h('span', { class: 'wl-short' }, o.short));
    }
  };

  /** The way back to whom the user followed before a step took the map elsewhere. */
  const back = (): Offer | null => {
    const a = left === NONE ? undefined : app.sim.getAgent(left);
    if (!a) return null;
    const { id, name } = a;
    return { label: `Back to ${name}`, short: 'Back', icon: 'target', run: () => (cancel(), (left = NONE), app.select(id), app.follow(id)) };
  };
  const today = (): number => Math.floor(app.sim.tick / Math.max(1, app.sim.config.dayLength)) + 1;

  const say = (first: () => string, second: () => string = nothing, button: typeof offer = () => null): void => {
    said = first;
    next = second;
    offer = button;
    until = 0;
    news = null;
    paint(performance.now(), true);
  };

  const check = (id: StepId): void => {
    if (done.has(id)) return;
    done.add(id);
    store.set('welcome', [...done].join(','));
    paintSteps();
  };

  // ------------------------------------------------------------------ a step begins and ends
  /** Let go of the step: its mark, the borrowed settings and its tool (`keep`: the user has taken that up, with its options). */
  const letGo = (keep = false): void => {
    if (!step) return;
    const { tool } = stepOf(step);
    step = null;
    mark = null;
    if (lent) {
      Object.assign(app.settings, lent);
      takeSize(app.tool.id, app.settings); // the user may have another tool in hand by now: with its own size
    }
    lent = null;
    if (tool !== 'inspect' && app.tool.id === tool) app.setTool(keep ? tool : 'inspect');
    paintSteps();
  };

  const alive = (): boolean => app.sim.state.agents.some((a) => a.alive);
  const restart: Offer = { label: 'Start again from day 1', short: 'Again', icon: 'restart', run: () => app.restart() };

  const idle = (keep = false): void => {
    letGo(keep);
    deed = null;
    mark = null;
    const words = idleText(); // (it stays as it is when the mouse is touched meanwhile: nothing is said again)
    say(() => (alive() ? words : `${NOBODY} Start again from day 1 to meet someone.`), nothing, () => (alive() ? back() : restart));
  };

  /** Give up the step chosen: the map is the user's again. */
  const cancel = (keep = false): void => {
    if (app.followId !== -1 && app.followId === aim.id) app.stopFollow();
    idle(keep);
  };

  const begin = (id: StepId, words: () => string, where: Mark | null, keys: boolean): void => {
    step = id;
    mark = where;
    deed = null;
    misses = 0;
    long = false;
    since = performance.now();
    // the box says how, so the tool's options stay off the map
    panel()?.classList.remove('show');
    app.toolPanelMoved();
    paintSteps();
    // the keys act on the map: hand them over
    if (keys) canvas.focus({ preventScroll: true });
    if (left === aim.id && (id === 'meet' || id === 'help')) left = NONE;
    const gone = left === NONE ? undefined : app.sim.getAgent(left)?.name;
    say(gone ? () => `${words()} You no longer follow ${gone}.` : words, nothing, back);
  };

  // The click that does the step puts its tool away. When it was the first of a double-click, the second one would
  // land with another tool: pick somebody else, or zoom. It does nothing.
  let doneAt = -Infinity;
  let extra = false;
  window.addEventListener(
    'pointerdown',
    (e) => {
      extra = e.target === canvas && performance.now() - doneAt < 500;
      if (extra) e.stopPropagation();
    },
    true,
  );
  window.addEventListener('dblclick', (e) => extra && e.stopPropagation(), true);

  const finish = (words: string | (() => string), second: () => string, watch: AgentId = NONE, button: typeof offer = () => null): void => {
    if (step) {
      doneAt = performance.now();
      lastDay = Math.max(lastDay, today() + DAYS_MORE); // in use: it stays a little longer
    }
    letGo();
    mark = watch === NONE ? null : { id: watch };
    say(typeof words === 'string' ? () => words : words, second, button);
    news = { at: performance.now(), tick: app.sim.tick };
  };

  // ------------------------------------------------------------------ good places
  /** The part of the map that nothing covers: right of the tools, under the buttons at the top, left of the zoom buttons and the map key, above the box. */
  const free = (): { x0: number; y0: number; x1: number; y1: number } => {
    const at = stage.getBoundingClientRect();
    const box = (sel: string): DOMRect | null => {
      const r = stage.querySelector(sel)?.getBoundingClientRect();
      return r && r.width ? r : null;
    };
    const rail = box('.rail:not(.open)');
    const top = box('.map-tr');
    const zoom = box('.zoom');
    const key = box('.map-key.show');
    const mine = el.getBoundingClientRect();
    return {
      x0: rail ? rail.right - at.left + 8 : 8,
      y0: top ? top.bottom - at.top + 8 : 52,
      x1: Math.min(zoom ? zoom.left - at.left - 8 : app.camera.viewW, key ? key.left - at.left - 8 : Infinity),
      // (the sentence about what came of it can be two lines longer than the one on screen now)
      y1: mine.height ? mine.top - at.top - (el.classList.contains('flat') ? 26 : 52) : app.camera.viewH - 12,
    };
  };

  /** Bring a place `w` by `hh` world units in size to the middle of the free part of the map (`keys`: to the middle of the map, where they act). */
  const lookAt = (x: number, y: number, w: number, hh: number, keys: boolean): void => {
    const cam = app.camera;
    const f = free();
    const cx = keys ? cam.viewW / 2 : (f.x0 + f.x1) / 2;
    const cy = keys ? cam.viewH / 2 : (f.y0 + f.y1) / 2;
    const z = Math.max(0.8, Math.min(5, 0.94 * Math.min((2 * Math.min(cx - f.x0, f.x1 - cx)) / w, (2 * Math.min(cy - f.y0, f.y1 - cy)) / hh)));
    app.flyTo(x - (cx - cam.viewW / 2) / z, y - (cy - cam.viewH / 2) / z, false);
    cam.setZoom(z);
  };

  /** Follow a creature up close, near enough to see its young child too. */
  const closeUp = (id: AgentId): void => {
    const a = app.sim.getAgent(id);
    if (!a) return;
    const cam = app.camera;
    const kid = childNear(app.sim, a);
    const far = kid ? Math.hypot(kid.x - a.x, kid.y - a.y) : 0;
    app.follow(id);
    own = id;
    cam.setZoom(Math.max(2.6, Math.min(5, (Math.min(cam.viewW, cam.viewH) / 2 - 40) / Math.max(20, far))));
  };

  /** Is the marked place on the map now, clear of the box? */
  const inView = (): boolean => {
    if (!mark || 'id' in mark || performance.now() - since < 1200) return true;
    const p = 'r' in mark ? app.camera.worldToScreen(mark.x, mark.y) : app.camera.worldToScreen((mark.x0 + mark.x1) / 2, (mark.y0 + mark.y1) / 2);
    return p.x > 0 && p.y > 0 && p.x < app.camera.viewW && p.y < (el.offsetTop || app.camera.viewH);
  };

  // ------------------------------------------------------------------ the four steps
  const choose = (id: StepId): void => {
    if (step === id) {
      // the same button again lets go of it, but not the second click of a double-click
      if (performance.now() - since > 700) cancel();
      return;
    }
    const keys = !usingPointer();
    const { followId } = app;
    if (followId !== -1 && (followId !== own || isFavorite(app.sim, followId))) left = followId;
    letGo();
    // on a small screen the map needs the room
    if (mediaMatches(COMPACT_QUERY)) {
      app.showSide(false);
      if (host.mapKey.isOpen) host.mapKey.set(false); // there it covers the middle of the map
    }
    const { tool } = stepOf(id);
    const { sim } = app;
    /** Take the tool with settings of the box's own; the user's come back with letGo(). */
    const take = (set: Partial<ToolSettings>): void => {
      lent = { ...app.settings };
      Object.assign(app.settings, set);
      app.setTool(tool);
      Object.assign(app.settings, set); // (taking a tool may have brought its own last size)
    };
    if (id === 'meet') {
      const p = pickSomeone(sim, met, told);
      if (!p) return nobody();
      app.setTool(tool);
      app.select(NONE);
      aim = p;
      closeUp(p.id);
      begin(id, () => (app.keyAim ? 'Press Enter to meet the creature in the middle of the map.' : forPointer(slip() ? `${slip()} Click inside the ring to meet the creature.` : 'Click the creature in the ring to meet it.')), { id: p.id }, keys);
    } else if (id === 'help') {
      const p = pickNeedy(sim, helped);
      if (!p) return nobody('Nobody here can be helped now: everyone still alive is dying of old age.');
      app.setTool(tool);
      app.select(p.id);
      aim = p;
      closeUp(p.id);
      begin(id, () => `${slip() || needText(app.sim, p)} ${app.keyAim ? 'Press Enter' : forPointer(slip() ? 'Click inside the ring' : 'Click it')} to ${helpVerb(app.sim, p)} it.`, { id: p.id }, keys);
    } else if (id === 'meteor') {
      const c = pickCrowd(sim, METEOR.radius, myTribe(sim)?.id) ?? { x: sim.worldW / 2, y: sim.worldH / 2, n: 0 };
      const r = meteorRadius(sim, c.x, c.y, METEOR.intensity, METEOR.radius);
      take({ ...METEOR, radius: r });
      lookAt(c.x, c.y, 2 * r, 2 * r, keys);
      begin(id, () => `${slip(' ')}${app.keyAim ? 'Press Enter to drop a meteor in the circle.' : forPointer(inView() && crowdIn(app.sim, c.x, c.y, r) ? 'Click the crowd to drop a meteor on it.' : 'Click anywhere to drop a meteor there.')}${slip() ? '' : ' You can undo it.'}`, { x: c.x, y: c.y, r }, keys);
    } else {
      const p = pickWallLine(sim, keys);
      take({ terrain: TERRAIN.Wall, radius: 10 });
      if (p) {
        const l = p.line;
        // the keys draw from the middle of the map: the line starts there
        if (keys) lookAt(l.x0, l.y0, 260, 260, true);
        else lookAt((l.x0 + l.x1) / 2, (l.y0 + l.y1) / 2, 190, 190, false);
      }
      const arrow = p && Math.abs(p.line.x1 - p.line.x0) < 1 ? 'down' : 'right';
      begin(id, () => (app.keyAim ? `Press Enter, draw a wall with the ${arrow} arrow key, and press Enter again.` : `${slip(' ')}${p && inView() ? 'Drag along the dashed line to build a wall.' : 'Drag across the map to build a wall.'}`), p ? p.line : null, keys);
    }
  };

  /** What went wrong with the last press in this step, if anything did (`end` follows it). */
  const slip = (end = ''): string => (app.keyAim || !(long || misses) ? '' : (long ? 'That was a long press.' : misses > 1 ? 'You missed again.' : 'You missed.') + end);

  const nobody = (why = ''): void => {
    idle();
    if (!why || !alive()) return;
    say(() => (alive() ? why : NOBODY));
    news = { at: performance.now(), tick: app.sim.tick };
  };

  /** Every press is answered, also the third one with the same words: the ring pulses again. */
  const answer = (): void => {
    for (const s of svg.querySelectorAll<SVGElement>('.wl-dash')) {
      s.style.animation = 'none';
      s.getBoundingClientRect();
      s.style.animation = '';
    }
    paint();
  };

  const doing = (id: AgentId): string => {
    const a = app.sim.getAgent(id);
    return a ? doingText(app.sim, a) : fateText(app.sim, id);
  };

  /** A creature was chosen, on the map or anywhere else. */
  const meet = (id: AgentId): void => {
    const a = app.sim.getAgent(id);
    if (!a) return;
    check('meet');
    if (id === aim.id && aim.story) told.add(aim.story);
    met.add(id);
    friend = id;
    // a click of the user's own, while the box tells about something else: leave that
    if (step !== 'meet' && (step || deed)) return;
    if (step === 'meet' && app.followId !== id) app.follow(id);
    // on a small screen the panel with its story stays closed until it is asked for
    const more: Offer = { label: 'Its story', short: 'Story', icon: 'person', run: () => (app.showSide(true), app.setTab('inspector')) };
    finish(metText(app.sim, a), () => doing(id), NONE, () => (mediaMatches(COMPACT_QUERY) && !app.el.sideBtn.classList.contains('on') && app.view.selectedId === id ? more : null));
  };

  const undoButton = (): typeof offer => {
    const id = host.undoId();
    const b: Offer = { label: 'Undo', short: 'Undo', icon: 'undo', run: () => app.undo() };
    return () => (host.undoId() === id ? b : null);
  };

  // ------------------------------------------------------------------ opening and closing
  /** The box folds or waits where something else has its place: the map key goes, then the side panel. */
  const makeRoom = (): void => {
    const cramped = (): boolean => (app.toolPanelMoved(), el.matches('.fold, .squeezed'));
    if (cramped()) host.mapKey.hide();
    if (cramped()) app.showSide(false);
    app.toolPanelMoved();
  };

  const open = (again = false): void => {
    if (again) {
      store.set('hint', '');
      store.set('welcome', '');
      done = new Set();
      asked = true;
      lastDay = Infinity;
      el.classList.remove('away');
    } else if (isOpen || store.get('hint') === 'done' || done.size === STEPS.length || today() >= LAST_DAY) return;
    else lastDay = LAST_DAY;
    isOpen = true;
    lastSelected = app.view.selectedId;
    el.classList.add('show');
    stage.classList.add('hint-on');
    paintSteps();
    idle();
    app.toolPanelMoved();
    if (again && !app.startOpen) makeRoom();
    // asked for with the keyboard: go there
    if (again && !usingPointer() && !app.startOpen) buttons.get('meet')!.focus({ preventScroll: true });
  };

  const close = (): void => {
    const focused = el.contains(document.activeElement);
    idle();
    isOpen = asked = false;
    svg.style.display = 'none';
    el.classList.remove('show');
    stage.classList.remove('hint-on');
    store.set('hint', 'done');
    if (focused) canvas.focus({ preventScroll: true });
    app.toolPanelMoved();
  };

  // ------------------------------------------------------------------ every frame
  let lastSelected: AgentId = NONE;
  let polled = 0;

  const set = (shapes: SVGElement[], attrs: Record<string, number>): void => {
    for (const s of shapes) for (const k of Object.keys(attrs)) write(s, k, attrs[k].toFixed(1));
  };
  /** Size of the ring round a creature on screen. */
  const ringR = (a: Agent): number => Math.max(16, agentRadius(a) * app.camera.zoom + 11);
  /** Keep the mark on its creature or place while the map moves. */
  const paintMark = (): void => {
    const a = mark && 'id' in mark ? app.sim.getAgent(mark.id) : undefined;
    // a tool's own circle shows where it will act: one circle is enough
    const show = !!mark && ('id' in mark ? !!a : !('r' in mark) || !app.view.brush);
    svg.style.display = show ? '' : 'none';
    if (!show || !mark) return;
    const cam = app.camera;
    const line = 'x0' in mark;
    svg.classList.toggle('place', !a);
    for (const c of circles) c.style.display = line ? 'none' : '';
    for (const l of lines) l.style.display = line ? '' : 'none';
    if ('x0' in mark) {
      const p = cam.worldToScreen(mark.x0, mark.y0);
      const q = cam.worldToScreen(mark.x1, mark.y1);
      set(lines, { x1: p.x, y1: p.y, x2: q.x, y2: q.y });
    } else if (a) {
      const { motion } = app.renderer;
      const p = cam.worldToScreen(motion.x(a), motion.y(a));
      set(circles, { cx: p.x, cy: p.y, r: ringR(a) });
    } else if ('r' in mark) {
      const p = cam.worldToScreen(mark.x, mark.y);
      set(circles, { cx: p.x, cy: p.y, r: mark.r * cam.zoom });
    }
  };

  /** The options of a tool, and the choices when everyone has died, go first where they need the box's place (a phone, a small window). */
  let place = el.getBoundingClientRect();
  const makeWay = (): void => {
    const away = el.classList.contains('away');
    if (!away) place = el.getBoundingClientRect();
    const hit =
      place.width > 0 &&
      [...stage.querySelectorAll('.tool-panel, .extinct')].some((e) => {
        const p = e.getBoundingClientRect();
        return p.width > 0 && place.left < p.right && place.right > p.left && place.top < p.bottom && place.bottom > p.top;
      });
    if (hit === away) return;
    el.classList.toggle('away', hit);
    app.toolPanelMoved();
  };

  return {
    el,
    get isOpen() {
      return isOpen;
    },
    get wanted() {
      return isOpen && asked;
    },
    open,

    acting(iv) {
      if (isOpen && until && iv.kind !== 'setConfig') idle();
      const id = isOpen ? stepFor(iv) : null;
      if (lent && iv.kind === 'disaster') {
        // the Disaster tool goes on with what was dropped last, also with the meteor of this box
        lent.disaster = iv.disaster;
        if (iv.disaster === 'meteor') lent.sizes.meteor = iv.radius;
      }
      before = null;
      if (!id) return;
      const { sim } = app;
      const who = iv.kind === 'boostAgent' ? sim.getAgent(iv.id) : undefined;
      before = { step: id, id: who?.id ?? NONE, needs: who ? needsOf(who) : null, roll: rollCall(sim), terrain: id === 'wall' ? sim.state.world.terrain.slice() : null };
    },

    acted() {
      const b = before;
      before = null;
      if (!b) return false;
      const mine = step === b.step;
      check(b.step);
      if (!mine) return false; // done with the tool itself: the app's own notice tells it
      const { sim } = app;
      const { tick } = sim;
      const actions = sim.state.interventionLog.length;
      const at = sim.state.interventionLog[actions - 1]?.tick ?? tick;
      const undo = undoButton();
      if (b.step === 'help' && b.needs) {
        const { id, needs } = b;
        const a = sim.getAgent(id);
        if (!a) return false;
        helped.add(id);
        const { name, thought } = a;
        const is = needsOf(a);
        const now = helpedText(name, needs, is);
        const read = performance.now() + 8000;
        // half a day later: did it help? That is said once, and again only if it has died since
        let later = '';
        let lives = true;
        const words = (): string => {
          const ticks = app.sim.tick - tick;
          if (performance.now() >= read && 2 * ticks >= app.sim.config.dayLength && (!later || (lives && !app.sim.getAgent(id)))) {
            lives = !!app.sim.getAgent(id);
            later = laterText(app.sim, id, name, ticks);
          }
          return later || now;
        };
        const then = (): string => {
          const c = app.sim.getAgent(id);
          if (!c) return later ? '' : fateText(app.sim, id);
          // until it thinks again, its thought is the one from before (it still speaks of hunger)
          return c.thought === thought ? actionText(app.sim, c) : doingText(app.sim, c);
        };
        finish(words, then, NONE, undo);
        deed = { actions, at, undone: () => undoneHelpText(name, needs, is) };
      } else if (b.step === 'meteor') {
        const d = sim.state.disasters[sim.state.disasters.length - 1];
        const dead = missing(sim, b.roll);
        const hurt = wounded(sim, b.roll);
        finish(struckText(sim, d, b.roll, dead, hurt, friend), () => aftermathText(app.sim, hurt), NONE, undo);
        deed = { actions, at, undone: () => undoneText(app.sim, b.roll, dead) };
      } else if (b.terrain) {
        const tiles = newWall(sim, b.terrain);
        const { text, watch, named } = wallText(sim, tiles, b.roll);
        finish(text, () => pastWallText(app.sim, tiles, watch, named), watch, undo);
        until = Infinity; // (the wall may be painted over)
        deed = { actions, at, undone: () => 'Undone: your wall is gone.' };
      }
      return true;
    },

    asked(sx, sy) {
      const a = step && mark && 'id' in mark ? app.sim.getAgent(mark.id) : undefined;
      if (!a) return null;
      const { motion } = app.renderer;
      const p = app.camera.worldToScreen(motion.x(a), motion.y(a));
      return Math.hypot(sx - p.x, sy - p.y) <= Math.max(ringR(a), isCoarsePointer() ? 26 : 0) ? a : null;
    },

    missed() {
      if (!isOpen || (step !== 'meet' && step !== 'help')) return false;
      misses++;
      long = false;
      answer();
      return true;
    },

    pressedLong(tool) {
      if (!isOpen || !step || stepOf(step).tool !== tool) return false;
      long = true;
      answer();
      return true;
    },

    meeting: () => isOpen && step === 'meet' && mediaMatches(COMPACT_QUERY),

    worldChanged(sameRun) {
      undoSaid = false; // (what an earlier step back said is no answer to the next Undo)
      if (!isOpen) return;
      if (!sameRun) {
        met.clear();
        told.clear();
        helped.clear();
        friend = NONE;
        left = own = NONE;
        lastSelected = NONE;
        lastDay = asked ? Infinity : LAST_DAY;
        return idle();
      }
      if (deed && app.sim.state.interventionLog.length < deed.actions) {
        // back in time by the timeline: it has not happened yet, and it will happen again
        const { at } = deed;
        if (app.sim.state.pendingReplay?.some((r) => r.tick === at)) return idle();
        const words = deed.undone();
        const id = step;
        idle();
        if (!id) {
          say(() => words);
          until = performance.now() + 12000;
        }
        undoSaid = true;
      }
    },

    saidUndone() {
      const v = undoSaid;
      undoSaid = false;
      return v;
    },

    frame(now) {
      if (!isOpen || app.startOpen) return void (svg.style.display === 'none' || (svg.style.display = 'none'));
      if (app.view.selectedId !== lastSelected) {
        lastSelected = app.view.selectedId;
        if (lastSelected !== NONE) meet(lastSelected);
      }
      if (step && app.tool.id !== stepOf(step).tool) cancel();
      else if (step && panel()?.classList.contains('show')) cancel(true);
      if (now - polled >= 250) {
        polled = now;
        if (until && now > until) idle();
        const all = done.size === STEPS.length;
        // old news: "You met Lyel, 2.8 days old" is not true for long
        if (news && now - news.at > NEWS_MS && (all || Math.abs(app.sim.tick - news.tick) >= app.sim.config.dayLength)) idle();
        // it has had its time, and does not come back by itself (nor go while the keyboard is in it)
        if (!step && !news && !until && (all || today() >= lastDay) && (usingPointer() || !el.contains(document.activeElement))) return close();
        if (left !== NONE && app.followId !== -1 && app.followId !== own) left = NONE; // the user has gone on to somebody
        // whom the step is about has died, or needs no help any more: find somebody else
        if ((step === 'meet' && !app.sim.getAgent(aim.id)) || (step === 'help' && !needText(app.sim, aim as Needy))) {
          const id = step;
          // on a small screen that would close the panel or the map key: not one that was opened since, to be read
          if (mediaMatches(COMPACT_QUERY) && (app.el.sideBtn.classList.contains('on') || host.mapKey.isOpen)) cancel();
          else {
            letGo();
            choose(id);
          }
        }
        paint(now);
        makeWay();
      }
      paintMark();
    },
  };
}
