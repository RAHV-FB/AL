// OWNER: UI shell. Application shell: start screen, layout, game loop, camera and tool
// input, experiment lifecycle (start, restart, replay, save, load), panels and notices.
import { Simulation } from '../sim/simulation';
import { SCENARIOS } from '../sim/presets';
import { DEFAULT_CONFIG } from '../sim/config';
import { LIMITS, SEASON_NAMES, TERRAIN_INFO } from '../sim/constants';
import { deserializeState, loadFailure, MAX_SAVE_CHARS, saveFileName, serializeSim, simFromClone, tooLarge, type LoadOptions } from '../sim/persistence';
import type { Agent, Intervention, InterventionRecord, ScenarioDef, SimConfig, SimEvent, SimState, TerrainType, Tribe } from '../sim/types';
import { Renderer, type OverlayKind, type ViewOptions } from '../render/renderer';
import type { Camera } from '../render/camera';
import { DETAIL_ZOOM, actionText } from '../render/agents';
import { geneLayerIndex, isColorMarker } from '../render/geneLayer';
import { DISEASE } from '../sim/disease';
import { ageDays } from '../sim/logtext';
import { GENE_WORDS } from '../sim/words';
import { GENES, NONE, type GeneName, type TribeId } from '../sim/types';
import { PICK_PX, screenGapPx, zoomAnchor } from '../render/pick';
import { clockOfTick, createAnalyticsPanel, dayOfTick, plainText, seasonOfDay, tribeColor, type AnalyticsPanel } from './analytics';
import { lonerColor, tribeSwatchStyle } from '../render/colors';
import { createInspector, describeAction, nowLines, type Inspector, type InspectorHandlers } from './inspector';
import type { NameOpener } from './namelinks';
import { createTribePage, type TribePage } from './tribepage';
import { createEventLog, type EventLogPanel } from './eventlog';
import { COMPACT_QUERY, SHEET_QUERY, UPRIGHT_QUERY, fill, fmtInt, forPointer, h, icon, installTooltips, isCoarsePointer, mediaMatches, nearestPress, plural, store, Toaster, touchWording, type ToastAction, type ToastOpts } from './dom';
import { pinchStep, type Pt } from './pinch';
import { atEdge, BRUSH_WAIT_MS, BUTTON_BIT, CLICK_WAIT_MS, clipToMap, Glide, isPressBeside, isSecondTap, MOUSE_SLOP, onlyRested, PINCH_GAP_MS, STRIKE_REST_MS, TapGuard, TOUCH_REACH, TOUCH_SLOP, wheelZoom, type FingerAt, type TapAt } from './gesture';
import { DEFAULT_SETTINGS, Painter, TOOLS, brushColor, brushIntervention, effectiveRadius, reachesWorld, readyText, setSize, takeSize, tapText, toolById, type ToolDef, type ToolId, type ToolSettings } from './tools';
import { Outcome, insideText } from './outcome';
import { PopulationDesigner } from './designer';
import { OVERLAYS, VIEW_TOGGLES, applyConnections, brushText, buildLayersMenu, buildToolPanel, viewPrefs, type LayersMenu, type ToolPanel } from './controls';
import { buildSettings, type SettingsDrawer } from './settings';
import { buildStartScreen, defaultDisasterRateOf, defaultSeedOf, parseSeed, SEED_RULE, type StartScreen } from './start';
import { BackButton } from './backbutton';
import { askConfirm, cancelConfirm, confirmOpen } from './confirm';
import { closeOnLeave, DialogFocus, FocusKeeper, keyboardIn, menuKeys, ownsActivationKeys, ownsArrowKeys, pageSpeaker, reducedMotion, restFocus, rovingIndex, scrollByKey, setRoving, trapTab, usingPointer, type Speaker } from './a11y';
import { buildMapKey, helpGestures, helpGuide } from './help';
import { History, HISTORY_LIMITS, HISTORY_LIMITS_TOUCH, Trip, actionLabel, inSentence, undoneWords, type RestorePoint } from './history';
import type { ChartMark } from './marks';
import { MomentWatch, STOP_SCOPES, stopsFor, type Moment, type StopScope, nearDeath } from './moments';
import { againText, createTimePanel, momentWords, type TimePanel } from './timeline';
import { forgetKept, holdSlot, keepReady, keepWorld, keptWorlds, newRunId, openElsewhere, openKept, type KeptMeta, type WorldNumbers } from './keep';
import { LivingPreview } from './preview';
import { markSent, ownDeeds, sameSender, sentOf, whoDid } from './sender';
import { OLDER_RULES, countActions, firstMoment, highestStroke, olderRules, replayLog, touched, userKey } from './replay';
import { openedWords } from './loadnote';
import { StepBudget } from './budget';
import { carryFavorites, isFavorite, setFavorite } from './favorites';
import { FavoriteDesk, afterName } from './favnews';
import type { Query } from './find';
import { creatureStory } from './story';
import { casesIn } from './story-events';
import { createNeedsCard, type NeedsCard } from './needs';
import { carryGoal } from './goals';
import { Goals } from './goalview';
import { carryMyTribe, myTribe, ownCount, withOwnLoss } from './mytribe';
import { MyTribe, tribeMarkEl } from './mytribeview';
import { createTwinCard, type TwinCard } from './twin';
import { buildWelcome, type Welcome } from './welcome';
import { createLabCard, type LabCard } from './lab';
import { changesMade, linkRules, NO_WISHES, onGrid, OTHER_RULES, otherRules, readRecipe, readWishes, type LinkWishes, type RunRecipe } from './link';
import { leadOf, LinkShow, nextText, type Scene, type Stage } from './linkshow';
import { askAboutLink, copyRunLink, keptFromLink } from './share';
import { openingView, type View } from './openview';
import { ToolRail } from './toolrail';
import { WhereMap } from './where';
import { closeStory, openWorldStory, printStory, storyButton, storyOpen } from './story-page';
import { WayBack } from './wayback';
import { openMoment } from './moment';
import { Sheet } from './sheet';
import { sideEdge } from './sideedge';
import './phone.css';
import { ExtinctCard } from './extinct';
import { chartEnlarged, closeChart } from './figures';
import { openLife } from './life';

/** Speed multipliers; 0 = "Max" (as many ticks as fit the frame budget). */
export const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 0];
const SPEED_LABELS = ['1/4x', '1/2x', '1x', '2x', '4x', '8x', '16x', '32x', '64x', 'Max'];
/** Ticks per second at 1x. */
const BASE_TPS = 30;
/** Above this speed nights would pass as flashes (three a second at 64x), so the map keeps an even daylight. */
const NIGHT_MAX_SPEED = 8;
/** Ticks in a default day (for the plain speed descriptions). */
const DAY_TICKS = DEFAULT_CONFIG.dayLength;
/** A speed in everyday words: "a day every 20 s", "2 days a second". */
export function dayPace(secondsPerDay: number): string {
  if (secondsPerDay >= 1.5) return `a day every ${Math.round(secondsPerDay)} s`;
  const perSec = 1 / secondsPerDay;
  return `${perSec < 1.5 ? 'about a day' : `${Math.round(perSec)} days`} a second`;
}
/** Time for the simulation in one frame (ms) on the way to another moment: nothing moves on screen but the progress bar. (Else: budget.ts) */
const TRIP_BUDGET_MS = 40;
const PAN_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
/** Keys that act once however long they are held: repeated, they would flip back and forth or run through every step. */
const ONCE_KEYS = /^( |Escape|\?|[0-9cefhmov])$/i;
/** Moving the map with the keys: a tap moves it this far (CSS px), a held key speeds up from slow to full speed (px/s) over PAN_RAMP_MS. */
const PAN_TAP = 8;
const PAN_SLOW = 200;
const PAN_FULL = 720;
const PAN_RAMP_MS = 350;
/** What the keys do on the map with the Inspect tool (its description for screen readers; the other tools have readyText). */
const MAP_KEYS = 'Seen from above. Arrow keys move the map, plus and minus zoom. N chooses the creature nearest the middle, Enter opens it. V goes to the Overview, which tells in words what is happening. The number keys 2 to 9 choose a tool.';
/** Zoom step of the +, - buttons and keys. */
const ZOOM_STEP = 1.5;
/** Close view used when double-clicking an agent (CSS px per world unit). */
const CLOSE_ZOOM = 5;
/** The running world is kept on this device this often (ms), and whenever the page is hidden or left. */
const KEEP_EVERY_MS = 20_000;
/** Sooner when a day has passed since (at 16x that is a second), or nothing of this world is kept yet. */
const KEEP_SOON_MS = 5_000;
/** But a copy holds the picture for a moment, longer in a crowded world: this many times as long goes by before the next. */
const KEEP_REST = 200;
/** Soonest after the user did something, which no other run of the world would bring back; and while time stands still there is nothing to hold up. */
const KEEP_PAUSED_MS = 1_000;
const KEEP_PAUSED_REST = 20;
/** Runs shorter than this (ticks) that nobody touched are not worth keeping. */
const KEEP_MIN_TICKS = 150;
/** Least time between two notices about simulation events (ms). */
const EVENT_TOAST_GAP = 8000;
/** How long the button of the side panel keeps its word after the panel was closed for the first time. */
const SIDE_NAME_MS = 30_000;
/** Width (px) the options of a tool may have, in full or as one line. */
const OPTIONS_W = 330;
/** Space on the right of the map kept for the zoom buttons (renderer legend stays clear). */
const ZOOM_COL = 56;
/** Room kept above the minimap for the renderer's map legend (connections and territory edges, 115 px with its gap). */
const LEGEND_ZONE = 120;

type Tab = 'stats' | 'inspector' | 'tribe' | 'events';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** An error message as one sentence (exactly one final period). */
const sentence = (msg: string): string => `${msg.trim().replace(/[.\s]+$/, '')}.`;

interface DragState {
  kind: 'pan' | 'paint' | 'click' | 'minimap';
  id: number;
  button: number;
  sx: number;
  sy: number;
  lx: number;
  ly: number;
  moved: boolean;
  /** The tool when the button or finger went down: it is the one that acts, whatever is chosen meanwhile. */
  tool: ToolId;
  /** A finger (not a mouse or pen). */
  finger: boolean;
  /** The second press of a double-tap or double-click on the map. */
  second: boolean;
  /** Event clock (ms) of the press. */
  t: number;
  /** Another finger came down while this one rested: it lifts without a tap. */
  idle?: boolean;
}

/** A tap or click on the map that is about to act: where (map px and page px), with which tool. */
interface Tap extends Pt {
  px: number;
  py: number;
  /** Event clock (ms) of the lift. */
  t: number;
  shift: boolean;
  tool: ToolId;
  finger: boolean;
  mouse: boolean;
  second: boolean;
}

/** A finger on the map, its buttons or the side panel: where (map px), since when, and whether it landed on the map itself. */
interface Finger extends FingerAt {
  onMap: boolean;
  side: boolean;
}

/** URL hash options: #run starts the default experiment at once; #run=<id>&seed=<n> picks one, &log= adds what was done in it (link.ts). */
function readHash(): { run: string | null; seed: number | undefined; seedText: string | null; log: string | null; other: boolean; wishes: LinkWishes } {
  try {
    const p = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const seedText = p.get('seed');
    const seed = parseSeed(seedText ?? '');
    // `other`: the link promises a certain world (it has a seed), but was made under other rules
    return { run: p.has('run') ? (p.get('run') ?? '') : null, seed, seedText, log: p.get('log'), other: seed !== undefined && otherRules(linkRules(p.get('rules'))), wishes: readWishes(p) };
  } catch {
    return { run: null, seed: undefined, seedText: null, log: null, other: false, wishes: NO_WISHES };
  }
}

/** Text from a link or a file, cut short for a notice. */
const quoteShort = (t: string): string => `"${t.length > 40 ? `${t.slice(0, 40)}…` : t}"`;

/** A link's seed that was given but is not a seed (empty counts as not given). */
const badHashSeed = (hash: { seed: number | undefined; seedText: string | null }): boolean => hash.seed === undefined && (hash.seedText ?? '').trim() !== '';

/** The world that is kept beside the one on screen, because there is a way back to it: the end of the same run (`own`), or a run that was left for this one. */
interface Beside {
  world: Simulation | RestorePoint;
  own: boolean;
}

/** A world that another one replaced: its slot, a sentence about it, the world itself at its end, and the run that had been left for it and is kept beside it. */
interface LeftRun {
  /** It was left on the way back to an earlier one: "my world" would be either of them. */
  other?: boolean;
  id: string;
  about: string;
  world: () => Simulation;
  beside: RestorePoint | null;
}

const numbersOf = (s: SimState): WorldNumbers => ({
  tick: s.tick,
  day: dayOfTick(s, s.tick),
  creatures: s.agents.filter((a) => a.alive).length,
  tribes: s.tribes.filter((t) => t.extinctTick === -1).length,
});

/** A world as its experiment begins: nothing has happened in it and nobody has changed it. */
const untouched = (s: Simulation): boolean => s.tick === 0 && !touched(s.state);

export class App {
  sim!: Simulation;
  scenario!: ScenarioDef;
  readonly renderer: Renderer;
  readonly view: ViewOptions;
  readonly settings: ToolSettings = { ...DEFAULT_SETTINGS, sizes: { ...DEFAULT_SETTINGS.sizes } };
  readonly designer: PopulationDesigner;
  readonly toaster: Toaster;
  readonly supportsMinimap: boolean;
  /** Every experiment, in start screen order (for scripts). */
  readonly scenarios: readonly ScenarioDef[] = SCENARIOS;
  tool: ToolDef = TOOLS[0];
  running = false;
  speedIdx = 2;
  followId = -1;
  /** True while the start screen is shown (nothing runs). */
  startOpen = false;
  /** True once a run was started from the start screen or a save was loaded. */
  hasRun = false;
  /** Pop-up notices about simulation events (Settings). */
  notices = store.get('notices') !== '0';
  helpOpen = false;
  /** Focus bookkeeping for the Help dialog and the start screen (focus in on open, back on close). */
  private readonly helpFocus = new DialogFocus();
  private readonly startFocus = new DialogFocus();
  private readonly speedFocus = new DialogFocus();
  private readonly backFocus = new DialogFocus();
  private readonly mapKey = buildMapKey(() => this.showHelp(true));
  /** Short messages for screen readers. */
  private readonly speaker: Speaker;
  /** Description of the map for screen readers: what the keys do there now. */
  private readonly mapKeys = h('p', { id: 'map-keys', class: 'sr-only' }, MAP_KEYS);
  /** Who aims the tool: the keyboard, at the middle of the map (true), or the mouse, at its pointer. */
  keyAim = false;
  /** Enter is held down with a brush tool: it paints under the circle until it is released. */
  private keyStroke = false;
  /** How long the keys that move the map have been held (ms). */
  private panHeld = 0;
  /** When the first of the held map keys went down. */
  private panFrom = 0;
  /** Last place of the mouse on the page (a page that moves under a resting mouse also sends move events). */
  private mouseAt = { x: -1, y: -1 };
  /** What the user's latest action did (for the notice about it). */
  private outcome: Outcome | null = null;
  /** How many of the user's own tribe it cost. */
  private ownLost = 0;
  /** Keyboard agent selection (N, Shift+N): agents visited outward from an anchor point, and where we are. */
  private cycle: { ax: number; ay: number; seen: number[]; pos: number } | null = null;
  /** prefers-reduced-motion: camera moves jump instead of gliding (kept current by a media query listener). */
  private reduceMotion = reducedMotion();
  readonly el: Record<string, HTMLElement> = {};

  private readonly root: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly start: StartScreen;
  private readonly toolPanel: ToolPanel;
  private readonly layers: LayersMenu;
  private readonly drawer: SettingsDrawer;
  private readonly analytics: AnalyticsPanel;
  private twin: TwinCard | null = null;
  private lab: LabCard | null = null;
  private needs: NeedsCard | null = null;
  /** What happens to the user's favorites. */
  readonly favNews = new FavoriteDesk();
  /** The user's own tribe: how it stands, the news about it, and the buttons that choose it. */
  readonly mine: MyTribe;
  /** The goal this run is played for, if any. */
  readonly goals: Goals;
  private readonly inspector: Inspector;
  /** The four first things to try, at the bottom of the map. */
  private welcome!: Welcome;
  private readonly tribePage: TribePage;
  /** The tribe whose page is open under the Tribe tab; NONE shows the list of all tribes. */
  private tribeId: TribeId = NONE;
  private readonly eventlog: EventLogPanel;
  private readonly painter: Painter;
  private readonly rail = new ToolRail((id, ready) => this.pressTool(id, ready), () => this.beforeTools());
  private readonly where = new WhereMap();
  private sheet!: Sheet;
  private readonly extinct = new ExtinctCard({ back: () => this.toggleBackMenu(true), add: () => this.pickTool('spawn'), again: () => this.restart(), say: (text) => this.speaker.say(text) });
  /** From the creature or tribe that a name on a page led to, back to that page. */
  readonly way = new WayBack(this);
  private readonly backButton = new BackButton(() => this.overMap());
  private readonly tabBtns = new Map<Tab, HTMLButtonElement>();
  private readonly panes = new Map<Tab, HTMLElement>();
  private tab: Tab = 'stats';

  /** World shown behind the start screen (null = the current run). */
  private preview: { sim: Simulation; sc: ScenarioDef } | null = null;
  /** It lives on the map: a twin of it runs there, which nothing but the map is given. The world itself waits at its first moment. */
  private readonly living = new LivingPreview(
    (shown) => Simulation.create({ scenario: this.start.selected, seed: shown.config.seed, config: { disasterRate: this.start.disasterRate } }),
    (twin) => this.renderer.motion.capture(twin),
  );
  /** Settings chosen on the start screen for this run (the random-disasters switch); Restart and Replay keep them. */
  private runConfig: Partial<SimConfig> = {};
  /** The Map key is open or closed as the screen and the user want it (decided once, when the first world is shown). */
  private keySettled = false;
  /** View used while the start screen is open (no selection, brush or minimap). */
  private startView: ViewOptions;
  /** Camera and run state to restore with "Back to my world". */
  private resumeState: { x: number; y: number; zoom: number; running: boolean; followId: number } | null = null;

  private drag: DragState | null = null;
  private pointer = { x: 0, y: 0, inside: false };
  /** Fingers on the map and its buttons (touch pointers by id) and whether they are pinching. */
  private touches = new Map<number, Finger>();
  private pinching = false;
  /** Starts the stroke of a finger that stays down, once it is clear that it is not a pinch. */
  private brushTimer = 0;
  /** The stroke in progress changed something (a pinch or a drag beside the world changes nothing). */
  private painted = false;
  /** A lifted finger's tap, waiting for the click that follows it. */
  private tap: Tap | null = null;
  private tapTimer = 0;
  /** The last tap or click with Inspect (page px) and the creature it picked: a second one there follows it. */
  private firstTap: (TapAt & { id: number }) | null = null;
  private readonly guard = new TapGuard();
  /** The latest press: is it the second of a double-tap, was it meant for the map, is it a mouse, has its tap acted already? */
  private press = { second: false, guarded: false, mouse: true, acted: false };
  /** When the first finger came down (event clock, ms), and the control that another one pressed beside it. */
  private firstDown = 0;
  private beside: { id: number; t: number; on: HTMLElement } | null = null;
  /** The map gliding on after a flick, and the view it left (anything else moving the view ends it). */
  private readonly glide = new Glide();
  private glideView = { x: 0, y: 0, zoom: 0 };
  /** Lifting before this time (event clock, ms) is the end of a pinch, not a flick. */
  private noFlickUntil = 0;
  /** Map size (CSS px) at the last layout, to keep a whole-map view whole when it changes. */
  private viewSize = { w: 0, h: 0 };
  private keys = new Set<string>();
  private flight: { fx: number; fy: number; tx: number; ty: number; t0: number; exact: boolean } | null = null;
  /** On the way from the whole island to the view a world opens with: `zoom` is what it was set to last. */
  private arrival: { from: View; to: View; t0: number; zoom: number } | null = null;

  /** How far the picture is into the latest tick (0 to 1): creatures are drawn that far between their last two places. */
  private tickAcc = 0;
  private lastFrame = 0;
  private lastPanel = 0;
  private lastPerf = 0;
  private frames = 0;
  private ticksCounted = 0;
  private limitedUntil = 0;
  private needsApply = false;
  /** An edit was applied while paused, so the panels (which refresh on tick changes) need a forced refresh. */
  private panelsStale = false;
  /** Set when speed or pause changes, or after a time without frames: measuring the speed starts over. */
  private perfDirty = true;
  private simError = false;
  private renderErrLogged = false;
  private panelErrLogged = false;
  /** Smoothed cost of one simulation tick in ms (see simulate()). */
  private tickCost = 1;
  /** What the simulation may use of each frame, what it took of the last one, and what that took besides (ms). */
  private readonly budget = new StepBudget();
  private stepMs = 0;
  private restMs = 0;
  private lastEventId = 0;
  /** Restore points: before each of the user's actions (Undo) and at each new day (go back in time). */
  readonly history = new History(isCoarsePointer() ? HISTORY_LIMITS_TOUCH : HISTORY_LIMITS);
  private timePanel!: TimePanel;
  /** On the way to another moment of this run (the world on screen stands still meanwhile). */
  trip: Trip | null = null;
  private tripMark: ChartMark | null = null;
  /** When to tell screen readers that it takes a while. */
  private tripSaid = Infinity;
  /** The part of the way last shown by the label on the map (percent). */
  private tripShown = -1;
  /** A trip that was stopped on the way, and the world it set out from: to choose the same moment again goes on from there. */
  private halted: { trip: Trip; mark: ChartMark | null; undo: string; from: Simulation; done: string } | null = null;
  /** What the user is on the way to take back (empty: only to look). */
  private tripUndo = '';
  /** Puts away the notice that says how far a trip is. */
  private tripNote: (() => void) | null = null;
  /** The event the user went back to watch, until it has happened. */
  private toWatch: ChartMark | null = null;
  /** Time stops at the start of this day (0: on none). */
  stopDay = 0;
  /** The day of the last tick, as the clock counts it. */
  private today = 1;
  /** What the "Paused" label on the map says when it was not the user who paused (null), and its buttons: `undo`, then `go`. `at`: the events of this tick are told by it. */
  private stopped: { text: string; undo?: ToastAction; go?: ToastAction; at?: number; why?: readonly Moment[]; untouched?: boolean } | null = null;
  /** Whose big moments stop time (Settings, Notices). */
  stopScope: StopScope = STOP_SCOPES.find((s) => s === store.get('stops')) ?? 'mine';
  private readonly moments = new MomentWatch();
  /** Big moments of the tick that is just running. */
  private readonly due: Moment[] = [];
  /** Where the world stood after the last full tick. */
  private stepped = -1;
  /** This run's slot among the worlds kept on this device, the tick and the user's doings it was last kept with, and when. */
  private runId = newRunId();
  private keptTick = -1;
  private keptKey = '';
  private lastKept = 0;
  /** The world that was kept beside it (a restore point's id, 0: none), and the one that is known to lie in the slot (-1: not known); what the last copy cost (ms). */
  private keptBeside = 0;
  private besideThere = 0;
  private keepCost = 0;
  private keeping: Promise<boolean> = Promise.resolve(true);
  /** The run that the current one replaced (null: nothing was left behind): its slot, and the world itself, since not every browser keeps worlds. The panel behind the clock leads there too. */
  leftRun: LeftRun | null = null;
  /** One waiting notice about a simulation event (newest wins). */
  private pendingEvent: { ev: SimEvent; at: number } | null = null;
  private lastEventToast = -Infinity;
  private panelTicks = 0;
  private text: Record<string, string> = {};
  private hoverKey = '';
  private hudKey = '';
  /** Pointer position when the hovered agent was chosen: it stays chosen while the pointer holds still. */
  private hoverAt = { x: -1e9, y: -1e9 };
  /** Agent ringed when the button went down (the ring hides during the press). */
  private pressHoverId = -1;
  /** Last Inspect click: a second click on the same spot (not a double-click) picks the next agent there. */
  private lastPick = { x: -1e9, y: -1e9, t: -1e9, id: -1 };
  /** The "no creature here" hint is shown once per session. */
  private missHinted = false;

  constructor(mount: HTMLElement) {
    installTooltips();
    this.root = h('div', { class: 'al' });
    mount.replaceChildren(this.root);

    // ---------------------------------------------------------- stage (canvas + map controls)
    // "application": a screen reader hands the keys to the map, which has its own uses for them
    this.canvas = h('canvas', { class: 'world', tabindex: '0', role: 'application', 'aria-roledescription': 'map', 'aria-label': 'The world', 'aria-describedby': 'map-keys' });
    this.stage = h('main', { class: 'stage' }, this.canvas, this.mapKeys);
    this.speaker = pageSpeaker(this.stage);
    this.renderer = new Renderer(this.canvas);
    this.renderer.camera.smoothZoom = !this.reduceMotion;
    this.toaster = new Toaster(this.stage, (text, error) => (error ? this.speaker.alert(text) : this.speaker.say(text)));

    const storedView = (() => {
      try {
        return JSON.parse(store.get('view') ?? '{}') as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    const view = {
      overlay: 'none',
      selectedId: -1,
      hoverId: -1,
      showVision: true,
      showTrails: true,
      showRelations: true,
      showConnections: true,
      showCamps: true,
      showLabels: true,
      showMinimap: true,
      showLegend: true,
      brush: null,
    } as Record<string, unknown>;
    const allowed = new Set(VIEW_TOGGLES.map((t) => t.key));
    for (const [k, v] of Object.entries(storedView)) if (allowed.has(k) && typeof v === 'boolean') view[k] = v;
    const ov = store.get('overlay');
    if (ov && OVERLAYS.some((o) => o.value === ov)) view.overlay = ov;
    view.geneLayer = geneLayerIndex(GENES.indexOf(store.get('geneLayer') as GeneName));
    view.insets = { top: 0, right: ZOOM_COL, bottom: 0, left: 0 };
    this.view = view as unknown as ViewOptions;
    applyConnections(this.view, view.showConnections !== false);
    this.startView = { ...this.view, overlay: 'none', selectedId: -1, hoverId: -1, brush: null, showMinimap: false, showLegend: false, quiet: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } };
    this.supportsMinimap = detectMinimap(this.renderer);

    this.painter = new Painter((x, y, stroke) => {
      if (!reachesWorld(x, y, this.settings.radius, this.sim.worldW, this.sim.worldH)) return;
      const iv = brushIntervention(this.tool.id, this.settings, x, y, this.sim.config.dayLength);
      this.painted = true;
      // the stroke id groups one drag's stamps into one event-log entry (kinds without strokes drop it)
      if (iv) this.enqueue({ ...iv, stroke } as Intervention);
    });

    // ---------------------------------------------------------- simulation (always exists)
    const hash = readHash();
    const byId = (id: string | null) => (id ? SCENARIOS.find((s) => s.id === id) : undefined);
    const first = byId(hash.run) ?? byId(store.get('lastScenario')) ?? SCENARIOS.find((s) => s.id === 'eden') ?? SCENARIOS[0];
    this.scenario = first;
    this.sim = Simulation.create({ scenario: first, seed: hash.seed });
    this.designer = new PopulationDesigner(() => this.sim, (text) => this.confirm(text, { timeout: 6000 }));
    this.mine = new MyTribe({
      sim: () => this.sim,
      show: (t) => this.showTribe(t),
      changed: () => this.markChanged(),
      say: (m, o) => this.confirm(m, o),
      notices: () => this.notices,
    });
    this.mine.onNews = (n) => {
      // (an edit while paused can be news too: then a notice says it, time stands still already)
      if (this.sim.tick === this.stepped || !stopsFor(this.sim, n, this.stopScope)) return false;
      this.due.push(n);
      return true;
    };
    this.favNews.onNews = (n) => {
      const m = n.kind === 'death' && this.sim.tick !== this.stepped ? this.moments.died(this.sim, n.id, this.stopScope) : null;
      if (m) this.due.push(m);
      return m !== null;
    };
    this.goals = new Goals({
      sim: () => this.sim,
      stop: (said) => {
        this.running = false;
        this.stopped = null; // (the line on the map says why)
        this.updateTransport();
        this.speaker.say(said);
        for (let i = this.due.length - 1; i >= 0; i--) if ('kind' in this.due[i]) this.due.splice(i, 1); // the same end of the tribe
        this.mine.news.clear();
      },
      goOn: () => this.setPaused(false),
      again: () => {
        this.restart();
        this.setSpeed(2); // as after Start: at Max the first days would be over before anything can be done
        this.setPaused(this.start.startPaused);
      },
      changed: () => this.markChanged(),
      open: () => {
        this.revealSide();
        this.setTab('stats');
      },
      say: (m, o) => this.toaster.show(m, o),
    });

    // ---------------------------------------------------------- layout
    this.toolPanel = buildToolPanel(this, this.canvas);
    this.layers = buildLayersMenu(this);
    this.drawer = buildSettings(this);
    this.start = buildStartScreen({
      onPick: (sc, seed) => this.previewPick(sc, seed),
      onStart: () => this.begin(),
      onBack: () => this.closeStart(),
      onLoad: () => this.openLoadDialog(),
      onStory: () => this.openStory(),
      onHelp: (part) => this.showHelp(true, part),
      onContinue: (id) => void this.continueKept(id),
      onForget: async (id) => {
        const back = await forgetKept(id);
        const left = back && this.leftRun?.id === id ? this.leftRun : null;
        if (left) this.leftRun = null; // the clock no longer leads there either
        await this.refreshKept();
        return back && (() => back().then(() => {
          this.leftRun ??= left;
          return this.refreshKept();
        }));
      },
      onResize: () => this.startOpen && this.fitStart(this.shownSim),
    });
    const top = this.buildTopbar();
    const side = this.buildSide();
    this.buildMapControls();
    this.root.append(top, this.stage, side, this.drawer.el, this.start.el, this.buildHelp(), this.buildDrop());
    if (store.get('hideSide') === '1') this.root.classList.add('no-side');
    this.markSide();
    this.watchCompact();

    // ---------------------------------------------------------- panels
    const handlers: InspectorHandlers = {
      onSelect: (id: number) => this.showAgent(id, false),
      onFollow: (id: number) => {
        this.way.end();
        if (this.followId === id) return this.stopFollow();
        this.select(id);
        this.follow(id);
      },
      onKill: (id: number) => this.enqueue({ kind: 'killAgent', id }),
      onBoost: (id: number) => this.enqueue({ kind: 'boostAgent', id }),
      onShowOnMap: (id: number) => {
        this.bareMap();
        this.showAgent(id, true);
        const a = this.sim.getAgent(id);
        if (a) this.renderer.marks.ping(a.x, a.y); // (it may have been in the middle all along)
      },
      onTribe: (id: number) => this.openTribe(id),
      onFavorite: (id: number, on: boolean) => this.markFavorite(id, on),
      onGoOn: (from: number, to: number) => this.goOnWith(from, to),
      onLife: (id: number) => openLife(this, id),
      onActed: () => this.toMap(),
    };
    this.analytics = createAnalyticsPanel(this.panes.get('stats')!, {
      onJump: (x, y) => {
        this.bareMap();
        this.showPlace(x, y);
      },
      onTribe: (id) => this.openTribe(id),
      onAgent: (id) => this.openAgent(id),
      onShowGene: (g) => (g < 0 ? this.setOverlay('none') : this.setGeneLayer(g)),
      geneShown: () => (this.view.overlay === 'gene' ? geneLayerIndex(this.view.geneLayer) : -1),
      onNotify: (m) => this.confirm(m),
    });
    this.panes.get('stats')!.querySelector('.an-now .an-block-body')?.prepend(this.mine.line);
    this.panes.get('stats')!.querySelector('.an-now')?.before(this.goals.line);
    this.panes.get('stats')!.querySelector('.an-tribes')?.parentElement?.append(this.mine.hint);
    // "Did it matter?": this world next to one where the user's latest action never happened
    this.twin = createTwinCard((m) => this.toaster.show(sentence(m), { kind: 'error', title: 'The comparison stopped.', timeout: 8000 }));
    this.lab = createLabCard((m) => this.toaster.show(sentence(m), { kind: 'error', title: 'The other worlds stopped.', timeout: 8000 }));
    // the answer to what the user just did comes right after "Now"; the other worlds after what evolution did in this one
    const stats = this.panes.get('stats')!;
    stats.firstElementChild?.after(this.twin.el);
    stats.querySelector('.an-evo')?.after(this.lab.el);
    // who needs help is part of how things stand now
    this.needs = createNeedsCard((id) => this.showAgent(id, true));
    stats.querySelector('.an-now .an-block-body')?.append(this.needs.el, storyButton(this));
    this.inspector = createInspector(this.panes.get('inspector')!, handlers);
    const show = (x: number, y: number): void => {
      this.bareMap();
      this.showPlace(x, y);
      this.speaker.say('Shown on the map.', 'place');
    };
    const names: NameOpener = { onTribe: (id) => this.openTribe(id), onAgent: (id) => this.openAgent(id) };
    this.tribePage = createTribePage(this.panes.get('tribe')!, { ...names, onCamp: (t) => show(t.homeX, t.homeY), onAll: () => this.openTribe(NONE), extra: () => this.mine.button() });
    this.eventlog = createEventLog(this.panes.get('events')!, show, names, (text) => this.findCreatures({ text, who: 'all' }));

    // ---------------------------------------------------------- input
    this.bindCanvas(top);
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    for (const t of ['pointerdown', 'pointermove', 'keydown', 'wheel']) window.addEventListener(t, () => this.living.touch(performance.now()), { capture: true, passive: true });
    window.addEventListener('keyup', (e) => {
      if (this.keys.delete(e.code) && !this.keys.size) this.tellAimSoon();
      if (e.key === 'Enter') this.releaseEnter(e.timeStamp);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.endKeyStroke();
      // the button may be released in the other window: a drag ends here (fingers report their own end)
      if (!this.drag?.finger) this.dropDrag();
    });
    this.bindKeyAim();
    new FocusKeeper(() => this.focusHome());
    // leaving the page (or a phone switching apps): keep the world as it is now
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.keepNow();
      else keepReady();
    });
    for (const t of ['pointerdown', 'keydown'] as const) window.addEventListener(t, keepReady, { capture: true, passive: true }); // (what is done next may be worth keeping)
    window.addEventListener('beforeunload', (e) => this.leaving(e));
    window.addEventListener('pagehide', () => this.keepNow());
    window.addEventListener('beforeprint', () => !this.startOpen && printStory(() => this.openStory()));
    try {
      window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => {
        this.reduceMotion = e.matches;
        this.camera.smoothZoom = !e.matches;
      });
    } catch {
      /* no matchMedia: keep the value read at start */
    }
    new ResizeObserver(() => this.onResize()).observe(this.stage);
    document.addEventListener('mousedown', (e) => {
      // keep keyboard shortcuts working after clicking buttons: buttons never take focus, and a control
      // that had it gives it up (typing a seed then clicking Restart must not leave every shortcut typing
      // into the seed box, nor Enter pressing a button that no longer shows the focus ring)
      const t = e.target as Element | null;
      if (t && t.closest && t.closest('button, .chip, summary, [role=button], [role=tab], [role=option]')) {
        e.preventDefault();
        const a = document.activeElement;
        if (a instanceof HTMLElement && a !== this.canvas) a.blur();
      }
    });
    document.addEventListener('pointerdown', (e) => this.closeMenusOutside(e), true);

    // ---------------------------------------------------------- boot
    this.renderer.resize();
    this.setSim(this.sim, first);
    this.setTool('inspect');
    this.setSpeed(2);
    this.updateTransport();
    if (hash.run !== null && hash.log !== null && first.id === hash.run && !badHashSeed(hash)) {
      this.hasRun = true;
      void this.followLink(hash.log, first, this.sim.config.seed, true, hash.other, hash.wishes);
    } else if (hash.run !== null) {
      this.hasRun = true;
      this.beginLinked(hash.wishes);
      this.welcome.open();
      void this.offerSameRun(hash.other);
    } else {
      this.openStart();
    }
    this.noteHashFallbacks(hash, first);
    window.addEventListener('hashchange', () => void this.onHashChange());
    requestAnimationFrame(this.frame);
  }

  get camera(): Camera {
    return this.renderer.camera;
  }

  /** The page opened on a link to a run that is also kept on this device (a reload, or an old bookmark): offer to go on with it. */
  private async offerSameRun(other: boolean): Promise<void> {
    const { scenarioId, config } = this.sim.state;
    const mine = (await keptWorlds()).find((m) => m.scenarioId === scenarioId && m.seed === config.seed && m.id !== this.runId);
    if (other && !mine && !this.toaster.visible) this.confirm(OTHER_RULES, { title: `Started ${this.scenario.name} with seed ${config.seed}.`, timeout: 12000 });
    if (mine && !this.startOpen) this.confirm(`${other ? `${OTHER_RULES} ` : ''}You have been in this world before: day ${fmtInt(mine.day)}, ${plural(mine.creatures, 'creature')}.`, { timeout: 12000, action: { label: 'Continue it', run: () => void this.continueKept(mine.id) } });
  }

  /** Say what was used instead when the link at load named an unknown experiment or an invalid seed. */
  private noteHashFallbacks(hash: ReturnType<typeof readHash>, sc: ScenarioDef): void {
    const said: string[] = [];
    if (hash.run && !SCENARIOS.some((s) => s.id === hash.run)) said.push(`This version has no experiment ${quoteShort(hash.run)}, so ${sc.name} was opened instead.`);
    if (badHashSeed(hash)) said.push(`${quoteShort(hash.seedText ?? '')} is not a seed (${SEED_RULE.replace(/^A seed is /, 'it must be ').replace(/\.$/, '')}), so the experiment's own seed ${this.sim.config.seed} was used.`);
    if (said.length && hash.log !== null) said.push('The changes in the link belong to that world, so they were left out.');
    if (said.length) this.toaster.show(said.join(' '), { kind: 'bad', title: 'Part of the link was not understood.', timeout: 12000 });
  }

  /** The address's #run=<id>&seed=<n> changed while the app is open: start that run (after asking, if one is going). */
  private async onHashChange(): Promise<void> {
    const hash = readHash();
    if (!hash.run) return; // no experiment named (#run alone only matters when the page opens)
    const sc = SCENARIOS.find((s) => s.id === hash.run);
    if (!sc) {
      this.toaster.show(`This version has no experiment ${quoteShort(hash.run)}. Your current world goes on.`, { kind: 'bad', title: 'The link was not understood.', timeout: 9000 });
      return;
    }
    if (badHashSeed(hash)) {
      this.toaster.show(`${quoteShort(hash.seedText ?? '')} is not a seed. ${SEED_RULE} Your current world goes on.`, { kind: 'bad', title: 'The link was not understood.', timeout: 9000 });
      return;
    }
    const seed = hash.seed ?? defaultSeedOf(sc);
    if (hash.log !== null) return this.followLink(hash.log, sc, seed, false, hash.other, hash.wishes);
    if (!(await this.confirmReplace(`Start ${sc.name} with seed ${seed}?`, 'Start it'))) return;
    if (!this.startScenario(sc, { seed, config: {}, quiet: hash.other })) return;
    this.beginLinked(hash.wishes);
    if (hash.other) this.confirm(OTHER_RULES, { title: `Started ${sc.name} with seed ${seed}.`, action: this.backToLeftRun(), also: this.storyOfLeftRun(), timeout: 12000 });
  }

  /**
   * Start the run a link holds: its settings, and everything its maker did, at the same moments. What it will do is
   * said before it starts. `opening`: the page was opened on the link, so the world it begins with is on screen.
   * `other`: it was made under other rules.
   */
  private async followLink(packed: string, sc: ScenarioDef, seed: number, opening: boolean, other: boolean, wishes: LinkWishes): Promise<void> {
    let recipe: RunRecipe;
    try {
      recipe = await readRecipe(packed, sc);
    } catch (err) {
      this.toaster.show(`${errMsg(err)} ${opening ? `${sc.name} starts without them.` : 'Your current world goes on.'}`, { kind: 'bad', title: 'The link was not understood.', timeout: 12000 });
      if (opening) this.beginLinked(wishes);
      return;
    }
    const n = changesMade(recipe.replay).length;
    const sim = Simulation.create({ scenario: sc, seed, config: recipe.config });
    const mine = opening && n ? await keptFromLink(recipe, sim) : undefined;
    const choice = n ? await askAboutLink(recipe, sc, sim, opening, other, wishes, mine) : 'ok';
    if (choice === 'mine') {
      const was = this.sim;
      await this.continueKept(mine!.id);
      if (this.sim !== was) {
        if (!this.history.end) this.setPaused(false);
        return;
      }
    }
    if (choice === 'cancel' || (!opening && !(await this.confirmReplace(`Start ${sc.name} with seed ${seed}?`, 'Start it')))) return;
    const all = choice !== 'without' && n > 0;
    if (!this.startScenario(sc, { seed, config: recipe.config, replay: all ? recipe.replay : [], sent: all ? recipe.replay : undefined, quiet: true, keepLink: opening })) return;
    this.beginLinked(wishes);
    if (all) this.showChanges(choice === 'alt');
    if (opening && n) return; // the box has said it all
    this.confirm(`Started ${sc.name} with seed ${seed}.${other && !n ? ` ${OTHER_RULES}` : ''}`, { action: this.backToLeftRun(), also: this.storyOfLeftRun(), timeout: 7000 });
  }

  /** A world that came as a link begins: time runs or waits, and stops on a day, as the link asks. */
  private beginLinked(wishes: LinkWishes): void {
    if (wishes.stopDay > this.today) this.stopDay = wishes.stopDay;
    this.setPaused(wishes.paused);
    if (wishes.paused) {
      this.stopped = { text: `Paused. It is ${this.clockWords(this.sim.tick)}, and nothing has happened yet.`, untouched: true };
      this.updateTransport();
    }
  }

  /** What the maker of a link did is shown as it happens. `quick`: the days before the first of it go by quickly. */
  private showChanges(quick: boolean): void {
    if (quick) return this.goToNextChange();
    this.setWatchSpeed();
    if (this.running) this.waitUntil = performance.now() + Math.max(0, 2000 - (this.show!.scenes[0].tick * 1000) / BASE_TPS); // time to look where it happens
  }

  /** The days until the next change of the link go by quickly. Shortly before it time slows down, and the map goes there. */
  private goToNextChange(): void {
    const { show, sim } = this;
    const s = show?.upcoming(sim);
    if (!s || this.tripFirst()) return;
    this.stopFollow();
    show!.takeMap();
    this.setWatchSpeed();
    this.setPaused(false);
    this.rushTo = Math.max(0, s.tick - leadOf(this.linkStage.pace));
    this.speaker.say(`${nextText(s, sim, true)}.`, 'next');
  }

  /** Slow enough to see what happens. */
  private setWatchSpeed(): void {
    const sp = SPEEDS[this.speedIdx];
    if (sp > 2 || sp === 0) this.setSpeed(2);
  }

  /** The label about the change of the link that comes next (null: none): on which day, and a button that leads there; on the way, one that stops. */
  private paintNext(s: Scene | null): void {
    const { next, nextSay, nextGo } = this.el;
    const way = this.rushTo > 0;
    const text = s ? nextText(s, this.sim, way) : '';
    if (this.text.nextSay === text) return;
    this.setText('nextSay', text);
    next.style.display = s ? '' : 'none';
    if (!s) return;
    nextGo.textContent = way ? 'Stop here' : 'Go there';
    nextGo.dataset.tip = way ? 'Time goes on from here at its normal speed' : 'The days until then go by quickly. Shortly before it time slows down, and the map goes there.';
    if (way || s === this.nextHeard) return;
    this.nextHeard = s; // said once, however often the label comes back
    this.speaker.say(`${text}. Button: Go there.`, 'next');
  }
  private nextHeard: Scene | null = null;

  /** Shows the changes of the link this world came from (null: it came from no link, or without its changes). */
  private show: LinkShow | null = null;
  /** The tick up to which the world runs as fast as it can (0: at its own speed), and the time (ms) before which it stands still. */
  private rushTo = 0;
  private waitUntil = 0;

  private readonly linkStage: Stage = ((app: App): Stage => ({
    get sim() { return app.sim; },
    get cam() { return app.camera; },
    get pace() { return BASE_TPS * (SPEEDS[app.speedIdx] || 16); },
    get moving() { return app.flight !== null || app.arrival !== null; },
    get inUse() { return app.followId !== -1 || app.drag?.moved === true || app.keys.size > 0; },
    get telling() { return app.toaster.visible; },
    lookAt(p, zoom, first) {
      app.flyTo(p.x, p.y, false);
      app.camera.setZoom(zoom);
      app.renderer.marks.ping(first.x, first.y);
    },
    tell(text, place) {
      app.toaster.show(text, { kind: 'major', timeout: 9000, action: place ? { label: 'Take me there', run: () => app.goTo(place.x, place.y) } : undefined });
    },
    end(text) {
      app.toaster.show(text, { timeout: 9000 });
    },
  }))(this);

  /** "The story of this world": a page to read, print, save or send. Where everyone is dead it ends with what to do next. */
  openStory(sim: Simulation = this.sim): void {
    const then = (label: string, run: () => void) => ({ label, run: () => (this.closeStart(), run()) });
    const next = [then('Start again', () => this.restart()), then('Add creatures', () => this.setTool('spawn'))];
    if (this.history.points.length) next.unshift(then('Go back in time', () => this.toggleBackMenu(true)));
    openWorldStory(this, sim, sim === this.sim && sim.population === 0 ? next : []);
  }

  /** "This moment": the map as it is on screen with the latest news, as a picture to save or send. */
  shareMoment(): void {
    openMoment(this, this.canvas);
  }

  /** Put a link to this world on the clipboard. */
  copyLink(wishes: LinkWishes = NO_WISHES): void {
    void copyRunLink(this, wishes);
  }

  /**
   * Before something replaces a run in progress (loading a save, following a link). Resolves true at once when
   * nothing is lost: the run is kept on this device and can be continued. Where the browser cannot keep it, ask;
   * with "Save mine first" the current world is downloaded before.
   */
  private async confirmReplace(question: string, okLabel: string): Promise<boolean> {
    if (!this.hasRun || (this.sim.tick === 0 && !touched(this.sim.state)) || (await this.keepNow())) return true;
    const choice = await askConfirm({
      title: question,
      message: `This replaces your current world (${this.scenario.name}, day ${fmtInt(dayOfTick(this.sim, this.sim.tick))}). Anything you have not saved is lost.`,
      ok: okLabel,
      alt: 'Save mine first',
      cancel: 'Keep my world',
    });
    if (choice === 'cancel') return false;
    if (choice !== 'alt') return true;
    this.savedFirst = this.save(); // never drop a run whose save failed
    return this.savedFirst;
  }

  /** The run that was just replaced went to a file ("Save mine first"): the notice about the new world says where. */
  private savedFirst = false;

  /** `words`, and where to find the run that was saved first. */
  private withSaved(words: string): string {
    const also = this.savedFirst ? 'The world you had before is in your Downloads folder.' : '';
    this.savedFirst = false;
    return [words, also].filter(Boolean).join(' ');
  }

  /** The world on screen: the start screen preview while it is open, else the current run. */
  get shownSim(): Simulation {
    return this.startOpen && this.preview ? this.preview.sim : this.sim;
  }

  /** What the map draws: the same world, or behind the start screen its living twin. */
  private get drawnSim(): Simulation {
    return (this.startOpen && this.living.sim) || this.shownSim;
  }

  // ============================================================== layout builders
  private buildTopbar(): HTMLElement {
    const el = this.el;
    el.expName = h('span', { class: 'exp-name' });
    el.play = h('button', { type: 'button', class: 'btn icon play-btn', tip: 'Play or pause (Space)', 'aria-label': 'Play or pause', onclick: () => this.playPause() });
    el.speedLabel = h('button', { type: 'button', class: 'btn speed-label', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Speed', tip: 'Speed. Click to pick one.', onclick: () => this.toggleSpeedMenu() });
    el.speedMenu = h('div', { class: 'menu speed-menu', role: 'menu', 'aria-label': 'Speed' });
    menuKeys(el.speedMenu, () => this.toggleSpeedMenu(false));
    SPEEDS.forEach((s, i) => {
      el.speedMenu.append(
        h(
          'button',
          { type: 'button', class: 'menu-item', role: 'menuitemradio', 'data-i': String(i), onclick: () => { this.pickSpeed(i); this.toggleSpeedMenu(false); } },
          h('span', null, SPEED_LABELS[i]),
          h('span', { class: 'menu-sub', tip: s === 0 ? '' : `${fmtInt(BASE_TPS * s)} ticks per second (a day is ${fmtInt(DAY_TICKS)} ticks)` }, s === 0 ? 'as fast as possible' : dayPace(DAY_TICKS / (BASE_TPS * s))),
        ),
      );
    });
    el.speedMenu.append(
      h('button', { type: 'button', class: 'menu-item to-day', role: 'menuitem', onclick: () => { this.toggleSpeedMenu(false); this.toggleBackMenu(true); this.timePanel.toDay(); } }, h('span', null, 'Pause on a day'), (el.toDaySub = h('span', { class: 'menu-sub' }))),
    );
    el.dayIcon = h('span', { class: 'day-ic' });
    el.clock = h('span', { class: 'clock-text' });
    el.pop = h('span', { class: 'pop-text' });
    const speed = h(
      'div',
      { class: 'speed' },
      h('button', { type: 'button', class: 'btn icon ghost', tip: 'Slower (<)', 'aria-label': 'Slower', onclick: () => this.pickSpeed(this.speedIdx - 1) }, icon('slower', 16)),
      el.speedLabel,
      h('button', { type: 'button', class: 'btn icon ghost', tip: 'Faster (>)', 'aria-label': 'Faster', onclick: () => this.pickSpeed(this.speedIdx + 1) }, icon('faster', 16)),
      el.speedMenu,
    );
    el.undo = h('button', { type: 'button', class: 'btn icon ghost undo-btn', 'aria-label': 'Undo', tip: 'Undo what you did last (Ctrl+Z)', disabled: true, onclick: () => this.undo() }, icon('undo', 17));
    el.backBtn = h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': 'Go back in time', 'aria-expanded': 'false', tip: 'Go back in time: to any moment of this world, or to before something you did', onclick: () => this.toggleBackMenu() }, icon('history', 17));
    this.timePanel = createTimePanel(this);
    el.backMenu = this.timePanel.el;
    closeOnLeave(el.backMenu, () => this.toggleBackMenu(false));
    el.sideBtn = h('button', { type: 'button', class: 'btn icon ghost', tip: 'Show or hide the side panel', 'aria-label': 'Side panel', onclick: () => this.showSide(this.root.classList.contains('no-side')) }, icon('panelRight', 18), h('span', { class: 'side-word' }, 'Panel'));
    el.settingsBtn = h('button', { type: 'button', class: 'btn ghost', 'aria-label': 'Settings', onclick: () => this.showSettings(!this.drawer.isOpen) }, icon('gear', 17), h('span', null, 'Settings'));
    return h(
      'header',
      { class: 'topbar', 'data-tip-side': 'bottom' },
      h('div', { class: 'brand' }, icon('logo', 20, 'brand-ic'), h('span', { class: 'brand-name' }, 'Artificial Life')),
      h('button', { type: 'button', class: 'exp-btn', tip: 'Back to the experiments: pick another one or start again', onclick: () => this.openStart() }, icon('flask', 15, 'exp-ic'), h('span', { class: 'exp-kicker' }, 'Experiments'), el.expName, icon('chevronDown', 14)),
      h('div', { class: 'tb-gap' }),
      h(
        'div',
        { class: 'transport' },
        el.play,
        h('button', { type: 'button', class: 'btn icon ghost step-btn', tip: 'Step forward one moment: one tick, the smallest step of time (.)', 'aria-label': 'Step one tick', onclick: () => this.stepOnce() }, icon('step', 16)),
        speed,
        h('div', { class: 'time-travel' }, el.undo, el.backBtn, el.backMenu),
      ),
      h('div', { class: 'status' }, h('div', { class: 'clock', tip: '' }, el.dayIcon, el.clock), el.pop, this.mine.chip),
      h('div', { class: 'tb-gap' }),
      el.settingsBtn,
      h('button', { type: 'button', class: 'btn ghost', 'aria-label': 'Help', tip: 'What you are looking at, things to try, and the controls (H)', onclick: () => this.showHelp(true) }, icon('help', 17), h('span', null, 'Help')),
      el.sideBtn,
    );
  }

  private buildSide(): HTMLElement {
    const tabs: { id: Tab; label: string; icon: string }[] = [
      { id: 'stats', label: 'Overview', icon: 'chart' },
      { id: 'inspector', label: 'Creature', icon: 'person' },
      { id: 'tribe', label: 'Tribe', icon: 'camp' },
      { id: 'events', label: 'Events', icon: 'list' },
    ];
    const bar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Side panel' });
    const panesEl = h('div', { class: 'panes' });
    // arrow keys, Home and End move between the tabs (roving focus); the focused tab opens at once
    bar.addEventListener('keydown', (e) => {
      const i = tabs.findIndex((t) => t.id === this.tab);
      const j = rovingIndex(e.key, i, tabs.length, 'horizontal');
      if (j < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      this.setTab(tabs[j].id);
      this.tabBtns.get(tabs[j].id)?.focus();
    });
    for (const t of tabs) {
      const b = h('button', { type: 'button', class: 'tab', role: 'tab', id: `tab-${t.id}`, 'aria-controls': `pane-${t.id}`, onclick: () => this.setTab(t.id) }, icon(t.icon, 16), h('span', null, t.label));
      this.tabBtns.set(t.id, b);
      bar.append(b);
      const pane = h('div', { class: `pane pane-${t.id}`, role: 'tabpanel', id: `pane-${t.id}`, 'aria-labelledby': `tab-${t.id}`, tabindex: '-1' });
      this.panes.set(t.id, pane);
      panesEl.append(pane);
    }
    // on narrow screens the panel is a sheet under the map with its own close button
    const close = h('button', { type: 'button', class: 'btn icon ghost side-x', 'aria-label': 'Close the panel', onclick: () => this.closeSide() }, icon('x', 16));
    this.el.side = h('aside', { class: 'side', 'data-tip-side': 'left', 'aria-label': 'What is happening' }, bar, close, this.way.el, panesEl);
    this.sheet = new Sheet(this.root, this.el.side, bar, () => this.closeSide());
    close.before(this.sheet.button);
    this.el.side.append(sideEdge(this.root, this.el.side));
    this.applyTab();
    return this.el.side;
  }

  private buildMapControls(): void {
    const el = this.el;
    // tool rail on the left edge, the options of the active tool next to it
    // status pills at the top centre
    el.pausedWhy = h('span', { class: 'pill-name' }, 'Paused');
    el.paused = h('button', { type: 'button', class: 'pill', onclick: () => { this.playPause(); this.toMap(); }, tip: 'Click or press Space to continue' }, icon('pause', 13), el.pausedWhy);
    el.follow = h('button', { type: 'button', class: 'pill follow-pill', onclick: () => { this.stopFollow(); this.toMap(); }, tip: 'Stop following (F, or move the map)' });
    el.pausedUndo = h('button', { type: 'button', class: 'pill-undo', onclick: () => { this.stopped?.undo?.run(); this.toMap(); } });
    el.pausedGo = h('button', { type: 'button', class: 'pill-go', onclick: () => (this.trip ? this.cancelTrip() : this.stopped?.go?.run()) });
    el.pausedOn = h('button', { type: 'button', class: 'pill-on', onclick: () => { this.setPaused(false); this.toMap(); } });
    el.stopAct = h('div', { class: 'stop-act' }, el.pausedUndo, el.pausedGo);
    el.stopWays = h('div', { class: 'stop-ways' }, el.stopAct, el.pausedOn);
    el.stop = h('div', { class: 'stop-box' }, el.paused, el.stopWays);
    el.nextSay = h('span', { class: 'next-say' });
    el.nextGo = h('button', { type: 'button', class: 'next-go', onclick: () => { if (this.rushTo) this.endRush(); else this.goToNextChange(); this.toMap(); } });
    el.next = h('div', { class: 'next-box', role: 'group', 'aria-label': 'What the sender of this world did next', style: 'display:none' }, el.nextSay, el.nextGo);
    el.pills = h('div', { class: 'pills' }, el.stop, el.next, el.follow);
    // layers (top right)
    el.mapTr = h('div', { class: 'map-tr' }, this.mapKey.button, this.layers.button, this.layers.menu);
    // zoom (bottom right)
    el.zoom = h(
      'div',
      { class: 'zoom', role: 'group', 'aria-label': 'Picture and zoom', 'data-tip-side': 'left' },
      h('button', { type: 'button', class: 'btn icon map-btn', tip: 'Take a picture of this moment: the map as it is now with the latest news, to save or send', 'aria-label': 'Take a picture of this moment', onclick: () => this.shareMoment() }, icon('camera', 18)),
      h('button', { type: 'button', class: 'btn icon map-btn', tip: 'Zoom in (+)', 'aria-label': 'Zoom in', onclick: () => this.zoomBy(ZOOM_STEP) }, icon('plus', 18)),
      h('button', { type: 'button', class: 'btn icon map-btn', tip: 'Zoom out (-)', 'aria-label': 'Zoom out', onclick: () => this.zoomBy(1 / ZOOM_STEP) }, icon('minus', 18)),
      h('button', { type: 'button', class: 'btn icon map-btn', tip: 'Show the whole map (0)', 'aria-label': 'Show the whole map', onclick: () => this.fitWorld() }, icon('fit', 17, 'fit-ic'), this.where.el),
    );
    // four first things to try (bottom left); it puts itself right after the map, where Tab reaches it first
    this.welcome = buildWelcome(this, { stage: this.stage, canvas: this.canvas, undoId: () => this.history.undoPoint?.id ?? -1, mapKey: this.mapKey });
    el.hint = this.welcome.el;
    // hover card near the cursor
    el.hover = h('div', { class: 'hover-card', 'aria-hidden': 'true' });
    el.rail = this.rail.el;
    this.stage.append(this.rail.fold, this.rail.el, this.toolPanel.el, this.goals.map, el.pills, el.mapTr, this.mapKey.panel, el.zoom, this.extinct.el, el.hover);
  }

  private buildHelp(): HTMLElement {
    const row = (keys: string[], what: string) => h('div', { class: 'key-row' }, h('span', { class: 'keys' }, ...keys.map((k) => (k === 'or' || k === 'and' || k === 'to' ? h('span', { class: 'key-sep' }, k) : h('kbd', null, k)))), h('span', null, what));
    const modal = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Help' },
      h('div', { class: 'modal-head' }, h('h2', null, 'Help'), h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': 'Close', onclick: () => this.showHelp(false) }, icon('x', 18))),
      helpGuide(() => this.showFour()),
      h('h3', { class: 'help-h help-controls' }, isCoarsePointer() ? 'Fingers on the map' : 'Mouse and keyboard'),
      isCoarsePointer() ? helpGestures() : h(
        'div',
        { class: 'key-grid' },
        h(
          'div',
          null,
          h('h3', null, 'Mouse'),
          row(['Scroll'], 'Zoom in and out'),
          row(['Drag'], 'Move the map'),
          row(['Right-drag'], 'Move the map with any tool'),
          row(['Click'], 'Select a creature (Inspect tool)'),
          row(['Double-click'], 'On a creature: follow it up close. On the ground: zoom in there.'),
          row(['Alt', 'and', 'Scroll'], 'Brush size'),
          row(['Shift', 'and', 'Click'], 'Kill a creature (Feed and heal tool)'),
          h('h3', null, 'Tools'),
          ...TOOLS.map((t) => row([t.key], t.name)),
        ),
        h(
          'div',
          null,
          h('h3', null, 'Keyboard'),
          row(['Space'], 'Play or pause'),
          row(['.'], 'One small step of time'),
          row(['<', 'and', '>'], 'Slower and faster'),
          row(['1', 'to', '9'], 'Choose a tool'),
          row(['[', 'and', ']'], 'Smaller and larger brush'),
          row(['+', 'and', '-'], 'Zoom in and out'),
          row(['0'], 'Show the whole map'),
          row(['W', 'A', 'S', 'D'], 'Move the map (or the arrow keys)'),
          row(['N'], 'Select the creature nearest the center, then the next one out (Shift+N goes back)'),
          row(['Enter'], 'Open the selected creature in the side panel'),
          row(['Enter'], 'With a tool: use it in the middle of the map. Arrow keys or N aim, and holding Enter keeps a brush painting. For a wall or other ground, Enter starts a line, the arrow keys draw it, and Enter ends it.'),
          row(['Shift', 'and', 'Enter'], 'Kill the selected creature (Feed and heal tool)'),
          row(['F'], 'Follow the selected creature'),
          row(['O'], 'Next data layer (Shift+O for the previous one)'),
          row(['Ctrl', 'and', 'Z'], 'Undo what you did last'),
          row(['V'], 'Go to the Overview'),
          row(['C'], 'Go to the Creature tab'),
          row(['T'], 'Go to the Tribe tab'),
          row(['E'], 'Go to the Events'),
          row(['M'], 'Go to the map'),
          row(['Esc'], 'One step back: close what is open, go back to the map, put the tool away, deselect'),
          row(['H', 'or', '?'], 'This help'),
          row(['Ctrl', 'and', 'S'], 'Save the world'),
          row(['Ctrl', 'and', 'O'], 'Load a saved world'),
        ),
      ),
      h('p', { class: 'modal-note' }, 'The app remembers what you do to the world and when, so the same seed and the same actions always give the same history.'),
    );
    const back = h('div', { class: 'modal-back', onclick: (e: Event) => { if (e.target === back) this.showHelp(false); } }, modal);
    this.el.help = back;
    return back;
  }

  private buildDrop(): HTMLElement {
    const drop = h('div', { class: 'drop' }, h('div', { class: 'drop-card' }, icon('load', 28), h('div', null, 'Drop a saved world (.json) to load it')));
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
      depth++;
      drop.classList.add('show');
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) drop.classList.remove('show');
    });
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      drop.classList.remove('show');
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.loadFile(f);
    });
    return drop;
  }

  // ============================================================== start screen
  /** Show the start screen: the current run pauses until Start or "Back to my world". */
  openStart(): void {
    if (this.startOpen) return;
    this.way.end();
    const cam = this.camera;
    this.resumeState = { x: cam.x, y: cam.y, zoom: cam.zoom, running: this.running, followId: this.followId };
    if (this.running) this.togglePause();
    this.painter.end();
    this.drag = null;
    this.flight = null;
    this.closeMenus();
    this.showSettings(false);
    this.toaster.clear();
    this.startOpen = true;
    this.preview = null;
    this.view.hoverId = -1;
    this.el.hover.classList.remove('show');
    this.root.classList.add('start-open');
    const seed = this.sim.config.seed;
    // a loaded world from an experiment this version does not have: nothing in the list matches it
    this.start.show(this.unknownScenario ? SCENARIOS[0] : this.scenario, seed === defaultSeedOf(this.scenario) ? null : seed, this.hasRun ? `${this.scenario.name}, day ${fmtInt(dayOfTick(this.sim, this.sim.tick))}, ${this.sim.population ? plural(this.sim.population, 'creature') : 'nobody left'}` : '', this.hasRun ? this.sim.config.disasterRate : undefined);
    this.keepNow();
    void this.refreshKept();
    this.canvas.tabIndex = -1; // the map behind the start screen is not part of the dialog
    this.relayout();
    this.fitStart(this.shownSim);
    this.startFocus.opened(this.startFocusTarget());
  }

  /** The control that takes focus when the start screen opens: on with the user's own world, else the selected experiment. */
  private startFocusTarget(): HTMLElement | null {
    return this.start.own ?? this.start.el.querySelector<HTMLElement>('.st-item.on') ?? this.start.el.querySelector<HTMLElement>('.st-item');
  }

  /** Focus after the start screen closes: a new world puts it on the map, `back` to the current run where it was before. */
  private afterStartClosed(back = false): void {
    this.canvas.tabIndex = 0;
    if (back || usingPointer()) this.startFocus.closed(this.start.el, this.canvas);
    else this.canvas.focus({ preventScroll: true });
  }

  /** The start screen makes way for another world than the one it was opened from. */
  private leaveStart(): void {
    this.afterStartClosed();
    this.startOpen = false;
    this.preview = null;
    this.resumeState = null;
    this.root.classList.remove('start-open');
    this.relayout();
  }

  /** Close the start screen without changes ("Back to my world"); before the first run it starts the selection. */
  closeStart(): void {
    if (!this.startOpen) return;
    if (!this.hasRun) {
      this.begin();
      return;
    }
    this.startOpen = false;
    this.preview = null;
    this.root.classList.remove('start-open');
    this.afterStartClosed(true);
    this.relayout();
    const r = this.resumeState;
    this.resumeState = null;
    if (r) {
      const cam = this.camera;
      cam.zoom = r.zoom;
      cam.x = r.x;
      cam.y = r.y;
      this.setPaused(!r.running);
      if (r.followId !== -1 && this.sim.getAgent(r.followId)) this.follow(r.followId);
    }
  }

  /** Start the experiment chosen on the start screen (same as pressing Start). */
  begin(): void {
    if (this.startOpen && this.start.seedInvalid) {
      // never start with a different seed than the one typed: say why and let it be fixed
      this.toaster.show(SEED_RULE, { kind: 'bad', title: 'Fix the seed first.', timeout: 6000 });
      this.start.focusSeed();
      return;
    }
    const sc = this.startOpen ? this.start.selected : this.scenario;
    const goal = this.startOpen ? this.start.goal : undefined;
    const want = this.startOpen ? (this.start.seed ?? defaultSeedOf(sc)) : this.sim.config.seed;
    // the random-disasters switch: a config override only when it differs from the experiment's own rate
    const rate = this.startOpen ? this.start.disasterRate : (this.runConfig.disasterRate ?? defaultDisasterRateOf(sc));
    const cfg: Partial<SimConfig> = rate === defaultDisasterRateOf(sc) ? {} : { disasterRate: rate };
    const fits = (s: Simulation) => untouched(s) && s.config.disasterRate === rate;
    let sim: Simulation | null = null;
    const p = this.preview;
    if (p && p.sc.id === sc.id && p.sim.config.seed === want && fits(p.sim)) sim = p.sim;
    else if (!this.hasRun && this.scenario.id === sc.id && this.sim.config.seed === want && fits(this.sim)) sim = this.sim;
    if (!sim) {
      try {
        sim = Simulation.create({ scenario: sc, seed: want, config: cfg });
      } catch (err) {
        console.error(err);
        this.toaster.show(errMsg(err), { kind: 'error', title: `Could not start ${sc.name}.` });
        return;
      }
    }
    this.goals.begin(sim, goal);
    const chosen = this.startOpen;
    if (chosen) this.leaveStart();
    if (sim !== this.sim) this.setSim(sim, sc);
    if (chosen) this.setTab('stats'); // what this world is about, and its goal, not the list left open in the last one
    this.openView(chosen);
    this.runConfig = cfg;
    this.hasRun = true;
    this.forgetLink();
    store.set('lastScenario', sc.id);
    this.setSpeed(2);
    this.setPaused(this.start.startPaused);
    if (!this.running) {
      this.stopped = { text: `Paused. It is ${this.clockWords(this.sim.tick)}, and nothing has happened yet.`, untouched: true };
      this.updateTransport();
    }
    const ask = this.goals.ask(this.sim);
    if (ask) this.speaker.say(ask);
    this.welcome.open();
  }

  private previewPick(sc: ScenarioDef, seed: number | undefined): void {
    if (!this.startOpen) return;
    const want = seed ?? defaultSeedOf(sc);
    const p = this.preview;
    if (p && p.sc.id === sc.id && p.sim.config.seed === want && p.sim.tick === 0) return;
    if (untouched(this.sim) && this.scenario.id === sc.id && this.sim.config.seed === want) this.preview = { sim: this.sim, sc };
    else {
      try {
        this.preview = { sim: Simulation.create({ scenario: sc, seed: want }), sc };
      } catch (err) {
        console.error(err);
        this.toaster.show(errMsg(err), { kind: 'error', title: `Could not build ${sc.name}.` });
        return;
      }
    }
    this.fitStart(this.preview.sim);
  }

  /** Fit a world into the part of the map the start screen leaves free. */
  private fitStart(sim: Simulation): void {
    const cam = this.camera;
    const room = this.start.room();
    const ins = this.startView.insets!;
    ins.left = room.left;
    ins.top = room.top;
    ins.right = Math.max(0, cam.viewW - room.right);
    ins.bottom = Math.max(0, cam.viewH - room.bottom);
    const pad = Math.min(24, (room.right - room.left) * 0.03);
    const w = Math.max(80, room.right - room.left - pad * 2);
    const hh = Math.max(50, room.bottom - room.top - pad * 2);
    const z = Math.min(w / sim.worldW, hh / sim.worldH);
    this.flight = null;
    this.followId = -1;
    cam.zoom = z > 0 && Number.isFinite(z) ? z : 1;
    cam.x = sim.worldW / 2 + (cam.viewW - room.left - room.right) / 2 / cam.zoom;
    cam.y = sim.worldH / 2 + (cam.viewH - room.top - room.bottom) / 2 / cam.zoom;
  }

  /** Something that is kept with the world has changed, though the clock may stand still: keep it, and draw it. */
  private markChanged(): void {
    this.keptTick = -1;
    this.updatePanels(true);
  }

  // ============================================================== experiment lifecycle
  /** Start a scenario from tick 0 (optionally with a seed and interventions to replay). `sent`: those that the maker of a link made. */
  startScenario(sc: ScenarioDef, opts: { seed?: number; replay?: InterventionRecord[]; sent?: readonly InterventionRecord[]; quiet?: boolean; config?: Partial<SimConfig>; keepLink?: boolean } = {}): boolean {
    let sim: Simulation;
    // the same experiment keeps the start screen's choices (random disasters on or off); a link brings its own
    const cfg = opts.config ?? (sc.id === this.scenario.id ? this.runConfig : {});
    try {
      sim = Simulation.create({ scenario: sc, seed: opts.seed, replay: opts.replay, config: cfg });
    } catch (err) {
      console.error(err);
      this.toaster.show(errMsg(err), { kind: 'error', title: `Could not start ${sc.name}.` });
      return false;
    }
    if (opts.sent) markSent(sim, opts.sent);
    const fromStart = this.startOpen;
    const still = this.simError || (this.stopped !== null && !this.stopped.untouched);
    if (fromStart) this.leaveStart();
    this.goals.begin(sim, opts.config ? undefined : this.sim.state.goal?.id); // started again: for the same goal
    this.setSim(sim, sc);
    this.runConfig = cfg;
    this.hasRun = true;
    if (!opts.keepLink) this.forgetLink();
    store.set('lastScenario', sc.id);
    if (fromStart) this.setPaused(false);
    else if (still) this.setPaused(this.start.startPaused); // time had stopped by itself: that was about the old world
    if (!opts.quiet) this.confirm(this.withSaved(`Started ${sc.name} with seed ${sim.config.seed}.`), { action: this.backToLeftRun(), also: this.storyOfLeftRun(), timeout: 5000 });
    return true;
  }

  /** Another world than the one in the address is on screen: drop #run=… so that a reload does not bring that one back. */
  private forgetLink(): void {
    if (/[#&]run=/.test(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
  }

  /** True when the loaded save names an experiment this app does not know (restart and replay cannot rebuild it). */
  private unknownScenario = false;

  private refuseUnknownScenario(action: string): boolean {
    if (!this.unknownScenario) return false;
    this.toaster.show(`This save comes from an experiment this version does not have ("${this.sim.state.scenarioId}"), so its first day cannot be rebuilt. Choose an experiment instead.`, { kind: 'bad', title: `Cannot ${action}.`, timeout: 9000 });
    return true;
  }

  /** "Reset to experiment defaults" needs the experiment's starting rules, which this app lacks for an unknown save. */
  refuseUnknownDefaults(): boolean {
    if (!this.unknownScenario) return false;
    this.toaster.show(`This save comes from an experiment this version does not have ("${this.sim.state.scenarioId}"), so its starting rules are unknown. Change the rules one by one instead.`, { kind: 'bad', title: 'Cannot reset the rules.', timeout: 9000 });
    return true;
  }

  restart(seed: number = this.sim.config.seed): void {
    if (this.refuseUnknownScenario('restart')) return;
    const other = seed === this.sim.config.seed && olderRules(this.sim.state);
    if (!this.startScenario(this.scenario, { seed, quiet: true })) return;
    const done = `Restarted ${this.scenario.name} with seed ${seed}.`;
    this.confirm(other ? `${done} ${OLDER_RULES}` : done, { action: this.backToLeftRun(), also: this.storyOfLeftRun(), timeout: other ? 9000 : 5000 });
  }

  replay(seed: number = this.sim.config.seed): void {
    if (this.refuseUnknownScenario('replay')) return;
    const s = this.sim.state;
    const log = replayLog(s);
    if (!log.length) {
      this.confirm('There is nothing to replay yet. Use a tool or change a setting first.');
      return;
    }
    // the log keeps only the newest entries: once any were dropped the replay cannot match the run
    const incomplete = (s.interventionLogDropped ?? 0) > 0;
    const other = seed === s.config.seed && olderRules(s);
    if (!this.startScenario(this.scenario, { seed, replay: log, sent: sentOf(this.sim), quiet: true })) return;
    const action = this.backToLeftRun();
    if (incomplete) {
      this.toaster.show('You did more than the app can remember, so your first actions are missing and this replay will differ from your world.', { kind: 'bad', title: 'Replay is incomplete.', timeout: 9000, action, also: this.storyOfLeftRun() });
      return;
    }
    const n = countActions(log);
    const done = `Restarted with seed ${seed}. Your ${n === 1 ? 'action will happen again at the same moment' : `${fmtInt(n)} actions will happen again at the same moments`}.`;
    this.confirm(other ? `${done} ${OLDER_RULES}` : done, { action, also: this.storyOfLeftRun(), timeout: other ? 10000 : 6000 });
  }

  /**
   * Put a world on screen. `sameRun`: another moment of the current run (undo, go back), not a new one. `slot`: where
   * a new one is kept on this device (default: a slot of its own).
   */
  private setSim(sim: Simulation, sc: ScenarioDef, sameRun = false, slot = newRunId()): void {
    if (!sameRun) {
      // the run being left stays on this device, under "Continue" on the start screen
      this.leftRun = null;
      this.twin?.stop();
      this.lab?.reset();
      if (sim !== this.sim) {
        void this.keepNow();
        const was = this.sim;
        const { end, beside } = this.history; // an earlier moment is on screen: the run goes on to its end
        const left = end ?? was;
        const many = left.population ? ` with ${plural(left.population, 'creature')}` : ', when nobody was left';
        if (end || this.keptTick !== -1) this.leftRun = { id: this.runId, about: `You left ${this.scenario.name} on day ${fmtInt(dayOfTick(was, left.tick))}${many}.`, world: () => (end ? this.copyOf(was, end.state) : was), beside };
      }
      this.history.start(sim);
      this.speaker.clear();
      const theirs = sentOf(sim);
      this.show = theirs ? new LinkShow(theirs) : null;
      this.useSlot(slot);
    }
    // the page stays open when time goes back in the same run and the tribe was there already
    const open = this.sim?.getTribe(this.tribeId);
    const same = open && sameRun ? sim.getTribe(open.id) : undefined;
    if (!open || same?.foundedTick !== open.foundedTick) this.tribeId = NONE;
    this.trip = this.halted = this.outcome = null;
    this.toaster.clear(); // it is about the world or the moment that is left
    this.rushTo = this.waitUntil = 0;
    this.show?.goTo(sim);
    this.toWatch = null;
    this.stopped = null;
    this.today = Math.floor(sim.state.env.day) + 1;
    this.stepped = sim.tick;
    if (!sameRun || this.stopDay <= this.today) this.stopDay = 0;
    this.sim = sim;
    this.scenario = sc;
    this.unknownScenario = false;
    this.simError = false;
    this.view.selectedId = -1;
    this.view.hoverId = -1;
    this.followId = -1;
    this.flight = null;
    this.tickAcc = 0;
    this.drag = null;
    this.painter.end();
    this.keyStroke = this.painted = false; // (Escape would take back an older change instead of the line)
    if (!sameRun) {
      // the first tap in a new world must not remove or strike anybody, nor the next one half of them: these tools start small again
      if (this.tool.id !== 'inspect') this.setTool('inspect');
      for (const t of ['remove', 'disaster', 'meteor'] as const) this.settings.sizes[t] = DEFAULT_SETTINGS.sizes[t];
    }
    this.painter.startAfter(highestStroke(sim.state));
    const evs = sim.state.events;
    this.lastEventId = evs.length ? evs[evs.length - 1].id : 0;
    this.pendingEvent = null;
    this.mine.otherWorld();
    this.favNews.clear(sameRun); // what waited to be told happened in the world that is left
    this.favNews.tick(sim, false, 0); // the favorites are watched from this very moment, not only from the next tick on
    this.moments.step(sim, this.stopScope);
    this.el.expName.textContent = sc.name;
    document.title = `Artificial Life: ${sc.name}`;
    this.openView();
    this.drawer.onSimChanged();
    if (sameRun) this.designer.refreshTribes();
    else this.designer.newWorld();
    this.updateFollowChip();
    this.updatePanels(true);
    this.updateUndo();
    this.updateTransport();
    this.welcome.worldChanged(sameRun);
  }

  /** Another moment of the run of `sim`, as a world of its own. */
  private copyOf(sim: Simulation, state: SimState): Simulation {
    const copy = simFromClone(state);
    sameSender(sim, copy);
    return copy;
  }

  /** The current experiment's starting configuration (for "reset to experiment defaults"). */
  scenarioConfig(): SimConfig {
    return { ...DEFAULT_CONFIG, ...this.scenario.config, ...this.runConfig, seed: this.sim.config.seed };
  }

  /**
   * Download the current world as a file. False when that failed (a notice says why). A browser that asks first or
   * blocks downloads does not tell, so the notice says where the file goes, not that it is there.
   */
  save(): boolean {
    let json: string;
    try {
      json = serializeSim(this.sim, { sent: sentOf(this.sim) });
    } catch (err) {
      console.error(err);
      this.toaster.show(errMsg(err), { kind: 'error', title: 'Could not save the world.' });
      return false;
    }
    const name = saveFileName(this.sim);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = h('a', { href: url, download: name, style: 'display:none' });
    document.body.append(a);
    a.click();
    a.remove();
    // some browsers ask first where to put the file, and read it only after the answer
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.confirm(`It goes to your Downloads folder as ${name} (${(json.length / 1048576).toFixed(json.length > 1048576 ? 1 : 2)} MB). To open it again, choose "Load a saved world" in Settings or on the first page.`, { title: 'Saving this world as a file.', timeout: 15000 });
    return true;
  }

  openLoadDialog(): void {
    const input = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
    input.addEventListener('change', () => {
      const f = input.files?.[0];
      if (f) void this.loadFile(f);
      input.remove();
    });
    input.addEventListener('cancel', () => input.remove());
    document.body.append(input);
    input.click();
  }

  /** True while a file or a kept world is being read, checked or confirmed (a second load waits its turn by being ignored). */
  private loading = false;

  async loadFile(file: File): Promise<void> {
    if (this.loading || confirmOpen()) return;
    this.loading = true;
    try {
      await this.loadFileNow(file);
    } finally {
      this.loading = false;
    }
  }

  /** A file was refused: say why, in words that match the reason, and that the current run is untouched. */
  private loadRefused(file: File, err: unknown): void {
    const why = loadFailure(err);
    const title =
      why === 'newer-version' ? `${file.name} was made by a newer version.`
      : why === 'too-large' ? `${file.name} is too large to load.`
      : why === 'not-a-save' ? `${file.name} is not an Artificial Life save.`
      : `${file.name} is damaged and cannot be loaded.`;
    // the title already says the first half of what the loader says about a newer version
    let msg = why === 'newer-version' ? 'Open it with the version that made it, or get the newest version of the app first.' : errMsg(err).replace(/^Cannot load: /, '');
    msg = msg.charAt(0).toUpperCase() + msg.slice(1);
    console.info('Rejected save file:', errMsg(err));
    this.toaster.show(this.hasRun ? `${msg} Your current world was not changed.` : msg, { kind: 'error', title, timeout: 10000 });
  }

  private async loadFileNow(file: File): Promise<void> {
    // check the size before reading: a huge file would be read whole into memory first
    if (file.size > MAX_SAVE_CHARS) {
      this.loadRefused(file, tooLarge(file.size));
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch (err) {
      this.toaster.show(errMsg(err), { kind: 'error', title: `Could not read ${file.name}.` });
      return;
    }
    let sim: Simulation;
    const read: LoadOptions = { warnings: [] };
    try {
      sim = Simulation.fromState(deserializeState(text, read));
      if (read.sent) markSent(sim, read.sent);
    } catch (err) {
      this.loadRefused(file, err);
      return;
    }
    const savedDay = dayOfTick(sim, sim.tick);
    if (!(await this.confirmReplace(`Load ${file.name} (day ${fmtInt(savedDay)}, ${plural(sim.state.agents.length, 'creature')})?`, 'Load it'))) {
      this.confirm('Nothing was loaded. Your world goes on.');
      return;
    }
    this.showLoaded(sim);
    this.sayOpened(`Loaded ${file.name}: day ${fmtInt(savedDay)}, ${plural(sim.state.agents.length, 'creature')}.`, read, 5000);
  }

  /** One notice about a world that was just opened: first that it worked, then what had to be repaired in it. */
  private sayOpened(done: string, read: LoadOptions, timeout: number, also = ''): void {
    if (read.warnings?.length) console.info('Repairs while loading:', read.warnings);
    const more = this.withSaved([openedWords(read.warnings ?? [], read.version), also].filter(Boolean).join(' '));
    const opts = { action: this.backToLeftRun(), also: this.storyOfLeftRun(), timeout: more ? 15000 : timeout };
    if (more) this.confirm(more, { ...opts, title: done });
    else this.confirm(done, opts);
  }

  /** Put a world that was read from a file or from this device on screen (a run of its own, or in its old `slot`). */
  private showLoaded(sim: Simulation, slot?: string): void {
    const id = sim.state.scenarioId;
    const known = SCENARIOS.find((s) => s.id === id);
    const sc: ScenarioDef = known ?? { ...SCENARIOS[0], id, name: id ? `Loaded: ${id}` : 'Loaded world', tagline: 'Loaded from a save file', description: 'A world restored from a save file.', lookFor: [] };
    const fromStart = this.startOpen;
    if (fromStart) this.leaveStart();
    this.setSim(sim, sc, false, slot);
    const first = firstMoment(sim.state, known);
    if (first) this.history.startsWith(first);
    this.runConfig = { ...sim.state.startConfig };
    this.hasRun = true;
    this.forgetLink();
    // restart and replay rebuild the world from the scenario definition, which this app does not have
    this.unknownScenario = !known;
    if (fromStart) this.setPaused(false);
  }

  // ============================================================== time machine: undo, go back, worlds kept on this device
  /** Take back the user's latest action: the world returns to the moment just before it. */
  undo(): void {
    const p = this.history.undoPoint;
    if (this.startOpen) return;
    if (!p) {
      const { from, now } = this.history.span(this.sim);
      if (!ownDeeds(this.sim)) this.confirm('Nothing to undo: you have not changed this world yet.', { timeout: 4000 });
      else if (from < now) this.confirm(`Undo goes no further back. The clock beside it does, as far as ${this.clockWords(from)}.`, { timeout: 9000, action: { label: 'Go back in time', run: () => this.toggleBackMenu(true) } });
      else this.confirm('Nothing left to undo: no earlier moment of this world is kept.', { timeout: 6000 });
      return;
    }
    const left = this.sim;
    const from = (this.history.end ?? left).tick; // of an earlier moment watched again: the run that is left goes on to its end
    const back = this.history.goTo(p, left);
    const words = undoneWords(left, back, p.label);
    this.travel(p, back);
    const said = this.welcome.saidUndone();
    // everything since the action goes with it: after more than about an hour that is news of its own, with the way back
    const far = from - p.tick > (left.config.dayLength / 24) * 1.5;
    if (said && !far) return;
    const way = far ? this.history.left.find((x) => x.tick === from) : undefined;
    const [day, clock] = this.clockWords(from).split(', ');
    this.confirm(`${said ? '' : `Undone: ${words}. `}It is ${this.clockWords(p.tick)} ${far ? 'once more: what came after is gone too' : 'again'}.`, {
      timeout: far ? 20000 : 4500,
      action: way && { label: `Back to ${this.clockWords(p.tick).startsWith(`${day},`) ? clock : day}`, run: () => this.goBackTo(way.id) },
    });
  }

  /** Go back to just before an action, or to the end of a run that was left. */
  goBackTo(id: number): void {
    const p = this.history.point(id);
    if (!p || this.startOpen) return;
    this.trip = null;
    if (p.kind === 'left' && p !== this.history.end) void this.keepNow(); // the run that is left for that one stays on this device as it is now
    this.travel(p, this.history.goTo(p, this.sim));
    this.toggleBackMenu(false);
    this.confirm(p.kind === 'left' ? `Back where you were, ${this.clockWords(p.tick)}.` : `It is ${this.clockWords(p.tick)} again. What happened after it is gone, unless you choose to return.`, { timeout: 5500 });
  }

  /**
   * Go to exactly a moment of this run: from the nearest restore point before it the world runs forward, with
   * what the user did, a slice in every frame (rideOn). `mark`: the user wants to watch that event.
   */
  jumpTo(tick: number, mark: ChartMark | null = null, undo = ''): void {
    const { end } = this.history;
    if (this.startOpen || this.trip || (tick === this.sim.tick && !undo)) return;
    if (end && tick >= end.tick) {
      this.goBackTo(end.id);
      return;
    }
    const { halted } = this;
    this.halted = null;
    this.tripShown = -1;
    void this.keepNow(); // the run as it is now also stays on this device
    const known = halted && halted.from === this.sim && halted.done === userKey(this.sim.state) && halted.trip.route.tick === tick;
    const route = known ? halted.trip.route : this.history.route(tick, this.sim);
    if (!route) return;
    try {
      this.trip = known ? halted.trip : new Trip(route);
      this.tripMark = mark;
      this.tripUndo = undo;
      this.tripSaid = performance.now() + 1000;
    } catch (err) {
      this.onSimError(err);
    }
    this.timePanel.update();
  }

  /** Take back something for which no point is kept (TimeHost). */
  takeBack(tick: number, label: string): void {
    this.jumpTo(tick, null, label);
  }

  /** Close the panel (TimeHost). */
  close(): void {
    this.toggleBackMenu(false);
  }

  /** Stay here, or until the user goes on: a trip never ends without a word. `why`: ", because ..." */
  cancelTrip(why = ''): void {
    const { trip } = this;
    if (!trip) return;
    this.trip = null;
    // a change at an earlier moment begins a new branch: a later one lies in the world that is left, so nothing to go on to
    const gone = why !== '' && trip.route.tick > this.sim.tick;
    this.halted = gone ? null : { trip, mark: this.tripMark, undo: this.tripUndo, from: this.sim, done: userKey(this.sim.state) };
    this.tripNote?.();
    this.updateTransport();
    this.timePanel.update();
    const text = `Stopped on the way to ${this.clockWords(trip.route.tick)}${why}. You are still on ${this.clockWords(this.sim.tick)}.`;
    if (this.el.backMenu.classList.contains('show')) {
      this.timePanel.halt(text, !gone);
      this.speaker.say(text);
    } else this.confirm(text, { timeout: 20000, action: gone ? undefined : { label: 'Go on', run: () => this.goOnTrip() } });
  }

  goOnTrip(): void {
    if (this.halted) this.jumpTo(this.halted.trip.route.tick, this.halted.mark, this.halted.undo);
  }

  sayMoment(text: string): void {
    this.speaker.say(text, 'moment', 250); // of several steps in a row the last one
  }

  /** "On the way to day 3, 06:30: 43%" (null: not traveling). */
  private tripWords(): string | null {
    return this.trip && `On the way to ${this.clockWords(this.trip.route.tick)}: ${Math.round(this.trip.part * 100)}%`;
  }

  /** The user wants the world to run or to step while another moment is on its way here: that goes on, and says so. */
  private tripFirst(): boolean {
    const way = this.tripWords();
    if (!way) return false;
    const text = `${way}. Press Play when you are there.`;
    if (this.el.backMenu.classList.contains('show')) this.speaker.say(text, 'play');
    else this.tripNote = this.toaster.show(text, { timeout: 3200, action: { label: 'Cancel', run: () => this.cancelTrip() } });
    return true;
  }

  get watching(): ChartMark | null {
    const m = this.toWatch;
    return m && this.history.end && this.sim.tick <= m.tick ? m : null;
  }

  /** One frame on the way to another moment. */
  private rideOn(trip: Trip): void {
    try {
      if (!trip.run(TRIP_BUDGET_MS)) {
        this.timePanel.update();
        const n = Math.round(trip.part * 100);
        if (n !== this.tripShown) {
          this.tripShown = n;
          this.updateTransport();
        }
        if (performance.now() > this.tripSaid) {
          this.tripSaid = Infinity;
          this.speaker.say(`On the way to ${this.clockWords(trip.route.tick)}.`);
        }
        return;
      }
    } catch (err) {
      this.trip = null;
      this.onSimError(err);
      return;
    }
    if (this.tripUndo) {
      this.goBackTo(this.history.beforeDeed(trip, this.tripUndo, this.sim).id);
      return;
    }
    const mark = this.tripMark;
    const there = this.history.arrive(trip, this.sim);
    const { end } = this.history;
    if (end) carryGoal(end, there, true); // nobody judged a goal on the way: the run it was decided in knows
    this.travel({ tick: trip.route.tick, kind: 'moment' }, there);
    this.setPaused(true); // the moment chosen, not one a little later
    if (mark) {
      this.toWatch = mark;
      if (SPEEDS[this.speedIdx] > 2 || SPEEDS[this.speedIdx] === 0) this.setSpeed(2);
      if (mark.x !== undefined && mark.y !== undefined) this.flyTo(mark.x, mark.y, true);
    }
    if (!end) return;
    this.sayAgain(end, mark); // to look for a moment, the panel stays, unless it hides the map
    if (mark || mediaMatches(COMPACT_QUERY)) this.toggleBackMenu(false);
    else this.timePanel.open();
    this.speaker.say(againText(this.sim, end, mark));
  }

  /** An earlier moment of a run is on screen (again): the "Paused" label says so, and what is possible now. */
  private sayAgain(end: RestorePoint, mark: ChartMark | null = null): void {
    this.stopped = { text: againText(this.sim, end, mark, true), go: { label: 'Back to my world', run: () => this.goBackTo(end.id) } };
    this.updateTransport();
  }

  /** "day 6, 14:20" */
  private clockWords(tick: number): string {
    return momentWords(this.sim, tick);
  }

  /** Put another moment of this run on screen; the view, the tool and the open panels stay as they are. */
  private travel(p: Pick<RestorePoint, 'tick' | 'kind'>, back: Simulation): void {
    const cam = this.camera;
    const { x, y, targetZoom } = cam;
    // back to before the compared action, or to another run, in which it was never done: nothing to compare any more
    const compared = this.twin?.point;
    if (compared && !this.history.points.some((q) => q.id === compared.id)) this.twin!.stop();
    const selected = this.view.selectedId;
    const followed = this.followId;
    const unknown = this.unknownScenario;
    carryFavorites(this.sim, back, p.kind === 'left');
    carryMyTribe(this.sim, back, p.kind === 'left');
    carryGoal(this.sim, back, p.kind === 'left');
    this.setSim(back, this.scenario, true);
    this.unknownScenario = unknown;
    cam.setZoom(targetZoom, false);
    cam.x = x;
    cam.y = y;
    if (this.sim.getAgent(selected)) {
      this.view.selectedId = selected;
      this.updatePanel('inspector', true);
    }
    if (followed !== -1) this.follow(followed);
    this.useSlot(this.history.slot ?? this.runId);
    if (this.history.end) this.sayAgain(this.history.end); // also after Undo of what had begun another run
    this.updateUndo();
  }

  /** The user did something new at an earlier moment: from here on it is a run of its own, kept in its own slot. */
  private branched(): void {
    this.toWatch = this.stopped = null;
    this.updateTransport();
    const end = this.history.left[0]; // the world left behind stays in its slot, to its end
    void keepWorld(null, this.keptAs(end.state), end.id !== this.besideThere ? end.state : undefined);
    const id = `${this.runId.replace(/\+$/, '')}+`;
    const taken = openElsewhere(id); // (asked before this tab has it)
    this.useSlot(id);
    void taken.then((yes) => yes && this.runId === id && this.useSlot(newRunId()));
  }

  /** From now on the world on screen is kept in this slot. */
  private useSlot(id: string): void {
    if (id !== this.runId) this.besideThere = 0;
    this.keepFailed = false;
    this.runId = this.history.slot = id;
    this.keptTick = -1;
    holdSlot(id);
  }

  /** Short notice of what the user just did and what came of it, with an Undo button. */
  private sayDone(): void {
    const o = this.outcome;
    if (!o || !this.history.undoPoint) return;
    const text = withOwnLoss(o.text(this.sim), myTribe(this.sim), this.ownLost);
    if (!o.changed) {
      // nothing happened, so there is nothing to undo either, and an earlier moment is still only watched again
      const back = this.history.dropAction();
      if (back) this.travel({ tick: back.tick, kind: 'moment' }, back);
      this.updateUndo();
    } else if (this.welcome.acted()) {
      // one of the first things to try: its box says what came of it, with Undo
      if (this.doneToast?.isConnected) this.toaster.clear();
      return;
    }
    if (o.plain && !this.ownLost) {
      // the map shows it: no notice over the place the user is busy with, only the Undo button lights up
      if (this.doneToast?.isConnected) this.toaster.clear(); // its Undo would take back this action, not the one it names
      this.speaker.say(text);
      const b = this.el.undo;
      b.classList.add('fresh');
      window.clearTimeout(this.freshTimer);
      this.freshTimer = window.setTimeout(() => b.classList.remove('fresh'), 4000);
      return;
    }
    // long enough to be read. Undo must still be there when somebody reaches for it: a finger needs longer, a life taken by mistake longest
    const touch = isCoarsePointer();
    const stay = !o.changed ? 0 : o.killed ? (touch ? 30000 : 15000) : touch ? 12000 : 0;
    const { about } = o;
    const over = () => {
      const end = about === null ? '' : this.fate(about);
      return end ? `${end}${o.changed ? ' Undo goes back to before you helped it.' : ''}` : null;
    };
    this.toaster.show(text, { kind: o.short ? 'bad' : 'info', timeout: Math.max(3600, text.length * 85, stay), action: o.changed ? { label: 'Undo', run: () => this.undo() } : undefined, over });
    this.doneToast = this.toaster.el.lastElementChild;
  }
  /** The restore points (their ids) before actions that touched creatures or what they live on: only those are worth comparing. */
  private readonly touchedLife = new Set<number>();
  /** The notice about the user's latest action (with its Undo), and the timer that ends the Undo button's highlight. */
  private doneToast: Element | null = null;
  private freshTimer = 0;

  /** Asked again on each refresh: an action is in the log only once it has happened. */
  private offerTwin(): void {
    // the latest change that touched life (a small wall painted later does not hide it), with all that was done at the same moment
    const p = this.history.lastAction((q) => this.touchedLife.has(q.id));
    this.twin?.offer(p && this.history.momentOf(p, this.sim), this.history.branchPoint, this.sim);
  }

  private updateUndo(): void {
    const p = this.history.undoPoint;
    this.offerTwin();
    const label = p ? `Undo: ${inSentence(p.label)} (Ctrl+Z)` : ownDeeds(this.sim) ? 'Nothing left to undo' : 'Nothing to undo yet';
    if (this.text.undo === label) return;
    this.text.undo = label;
    const b = this.el.undo as HTMLButtonElement;
    if (!p && document.activeElement === b) restFocus(this.el.backBtn); // its neighbor, before it switches off
    b.disabled = !p;
    b.dataset.tip = label;
    b.setAttribute('aria-label', p ? `Undo: ${inSentence(p.label)}` : 'Undo');
  }

  private toggleBackMenu(v?: boolean): void {
    const m = this.el.backMenu;
    const show = v ?? !m.classList.contains('show');
    if (show === m.classList.contains('show')) return;
    m.classList.toggle('show', show);
    this.root.classList.toggle('time-open', show);
    if (show) this.timePanel.open();
    if (this.trip) this.updateTransport(); // the way goes on: with the panel closed the label on the map shows it
    this.el.backBtn.setAttribute('aria-expanded', String(show));
    this.el.backBtn.classList.toggle('on', show);
    if (show) {
      this.backFocus.opened(this.timePanel.first, this.el.backBtn);
      if (!usingPointer() && m.classList.contains('no-line')) this.speaker.say(['.back-note', '.tl-before'].map((q) => m.querySelector(q)?.textContent ?? '').join(' '), 'back'); // nothing to go back to yet, except in the world before this one
    } else this.backFocus.menuClosed(m);
  }

  /**
   * The page is about to go. It has a moment left now, and hardly any once it is hidden: the world is kept already here,
   * and stands still until then, or there would be a last bit that is not kept. (When the page stays after all, a
   * question of the browser was answered with no, time goes on.)
   */
  private leaving(e: Event): void {
    this.waitUntil = Math.max(this.waitUntil, performance.now() + 1500);
    const lost = this.keepFailed && (touched(this.sim.state) || this.sim.tick >= this.sim.config.dayLength);
    void this.keepNow();
    if (!lost) return;
    e.preventDefault(); // the browser asks whether to leave. Whoever stays is told why:
    setTimeout(() => this.confirm('There is no room for it, or the browser does not allow it. Save it as a file, and you can open it again later.', { title: 'This browser cannot keep your world.', action: { label: 'Save this world', run: () => void this.save() }, timeout: 15000 }));
  }
  /** The last copy of this world could not be kept (the storage is full, or there is none). */
  private keepFailed = false;

  /**
   * Keep the current run on this device, when it has something worth keeping that is not kept yet. Resolves
   * true when nothing would be lost by leaving it now, false when this browser could not keep it.
   */
  private keepNow(): Promise<boolean> {
    const sim = this.sim;
    // What is on screen must come back, also when it is an earlier moment or a world in which something was undone. Beside
    // it stays the world that there is a way back to: the end of this run, or the run that was left for it.
    const beside = this.history.end ?? this.history.beside;
    if (!this.hasRun || (sim.tick < KEEP_MIN_TICKS && !touched(sim.state) && !beside)) return Promise.resolve(true);
    const done = userKey(sim.state);
    const second = beside?.id ?? 0;
    if (sim.tick === this.keptTick && done === this.keptKey && second === this.keptBeside) return this.keeping;
    this.lastKept = performance.now();
    this.keptTick = sim.tick;
    this.keptKey = done;
    this.keptBeside = second;
    const slot = this.runId;
    const meta = this.keptAs(sim.state);
    if (beside) meta.beside = { ...numbersOf(beside.state), left: beside !== this.history.end };
    const there = this.besideThere === second;
    if (!there) this.besideThere = -1; // until this copy has arrived, if no other one has begun by then
    this.keeping = keepWorld(sim, meta, there ? undefined : beside?.state).then((kept) => {
      if (kept && slot === this.runId && second === this.keptBeside) this.besideThere = second;
      if (slot === this.runId) {
        this.keepFailed = !kept;
        if (!kept) this.keptTick = -1; // there may be room later
      }
      return kept;
    });
    this.keepCost = performance.now() - this.lastKept;
    return this.keeping;
  }

  /** What the start screen will show about a world of this run in its slot. */
  private keptAs(s: SimState): Omit<KeptMeta, 'at'> {
    const cam = this.camera;
    return {
      id: this.runId,
      scenarioId: s.scenarioId,
      name: this.scenario.name,
      seed: s.config.seed,
      ...numbersOf(s),
      // behind the start screen the camera shows the preview: the run's own view waits in resumeState
      view: this.startOpen ? (this.resumeState ?? undefined) : { x: cam.x, y: cam.y, zoom: cam.targetZoom },
      sent: sentOf(this.sim),
    };
  }

  /**
   * Is it time for the next copy? Leaving the page makes one of its own: these are for a browser that ends without a
   * word, or closes the page while it is busy (Chrome waits for half a second, then the page never hears of it).
   */
  private keepDue(now: number): boolean {
    const since = now - this.lastKept;
    if (since >= KEEP_EVERY_MS) return true;
    if (this.keepFailed) return false;
    const { sim, running } = this;
    if (since < Math.max(KEEP_PAUSED_MS, this.keepCost * KEEP_PAUSED_REST)) return false;
    if (!running || userKey(sim.state) !== this.keptKey) return sim.tick !== this.keptTick || userKey(sim.state) !== this.keptKey;
    return since >= Math.max(KEEP_SOON_MS, this.keepCost * KEEP_REST) && (this.keptTick === -1 || Math.abs(sim.tick - this.keptTick) >= sim.config.dayLength);
  }

  /** A "Back to my world" button for the notice about a world that just replaced it (none: there was no run worth keeping). */
  private backToLeftRun(): ToastOpts['action'] {
    const left = this.leftRun;
    return left ? { label: left.other ? 'Back to the other world' : 'Back to my world', about: left.about, run: () => void this.continueKept(left.id, left) } : undefined;
  }

  /** The same from the panel behind the clock (TimeHost). */
  backToLeft(): void {
    this.toggleBackMenu(false);
    this.backToLeftRun()?.run();
  }

  /** The other button of that notice: read what happened in the run that was left. */
  private storyOfLeftRun(): ToastOpts['also'] {
    const left = this.leftRun;
    return left ? { label: 'Read its story', run: () => this.openStory(left.world()) } : undefined;
  }

  /** Offered when everyone is dead: their story, and the days before. */
  private afterTheEnd(): Pick<ToastOpts, 'action' | 'also'> {
    return { action: { label: 'Read their story', run: () => this.openStory() }, also: this.history.points.length ? { label: 'Go back in time', run: () => this.toggleBackMenu(true) } : undefined };
  }

  /** Show the worlds kept on this device on the start screen, and whether the run it was opened from is one of them. */
  private async refreshKept(): Promise<void> {
    const ok = await this.keepNow();
    const all = await keptWorlds();
    const others = all.filter((m) => !(this.hasRun && m.id === this.runId));
    this.start.setKept(others, ok ? others.length < all.length || undefined : false);
  }

  /** Continue a world kept on this device, in its own slot (or in a new one while another tab goes on with it). `left`: it was left just now and is still in memory. */
  async continueKept(id: string, left?: LeftRun): Promise<void> {
    if (this.loading) return; // pressed twice
    this.loading = true;
    try {
      await this.continueNow(id, left);
    } finally {
      this.loading = false;
    }
  }

  private async continueNow(id: string, left?: LeftRun): Promise<void> {
    const meta = (await keptWorlds()).find((m) => m.id === id);
    let sim: Simulation;
    let beside: Beside | null | undefined;
    const read: LoadOptions = { warnings: [], sent: meta?.sent };
    try {
      if (left) [sim, beside] = [left.world(), left.beside && { world: left.beside, own: false }];
      else {
        const kept = await openKept(id, read);
        sim = kept.sim;
        beside = kept.beside && { world: kept.beside, own: !meta?.beside?.left };
        if (read.sent) markSent(sim, read.sent);
        if (kept.beside) sameSender(sim, kept.beside);
      }
    } catch (err) {
      console.info('Kept world refused:', errMsg(err));
      this.toaster.show(sentence(errMsg(err).replace(/^Cannot load: /, '')), { kind: 'error', title: 'This world cannot be opened.', timeout: 9000 });
      void this.refreshKept();
      return;
    }
    const twice = await openElsewhere(id);
    this.showLoaded(sim, twice ? undefined : id);
    if (left && this.leftRun) this.leftRun.other = true;
    if (beside) this.history.resume(beside.world, beside.own);
    if (this.history.end) {
      // it was left at an earlier moment of its run: there it is again, with the way forth
      this.setPaused(true);
      this.sayAgain(this.history.end);
    }
    if (!twice && !left) {
      this.keptTick = sim.tick;
      this.keptKey = userKey(sim.state);
      this.keptBeside = this.besideThere = (this.history.end ?? this.history.beside)?.id ?? 0;
    }
    if (meta?.view) {
      this.camera.setZoom(meta.view.zoom, false);
      this.camera.x = meta.view.x;
      this.camera.y = meta.view.y;
    }
    this.sayOpened(`Welcome back: ${this.scenario.name}, day ${fmtInt(dayOfTick(sim, sim.tick))}, ${plural(sim.state.agents.length, 'creature')}.`, read, 3200, twice ? 'It is open in another tab too: both go on, and each is kept.' : '');
  }

  // ============================================================== notices
  /** Short confirmation of something the user just did (replaces any notice on screen). */
  confirm(message: string, opts: ToastOpts = {}): void {
    this.toaster.show(message, { kind: 'info', timeout: 3200, ...opts });
  }

  setNotices(on: boolean): void {
    this.notices = on;
    store.set('notices', on ? '1' : '0');
    if (!on) this.pendingEvent = null;
  }

  /** Simulation events worth a pop-up: wars, tribes dying out, plagues, scheduled or big disasters, crashes. */
  private isMajor(ev: SimEvent): boolean {
    if (this.mine.tells(ev)) return false; // the user's own tribe: its news says it, with the cause
    switch (ev.category) {
      case 'conflict':
        return ev.severity === 'major' && ev.agentId === undefined; // war declared (kill counts carry an agent)
      case 'tribe': {
        if (ev.severity !== 'major' || ev.tribeId === undefined) return false;
        const t = this.sim.state.tribes.find((x) => x.id === ev.tribeId);
        return Boolean(t && t.extinctTick !== -1); // died out
      }
      case 'disease':
        // also one that spreads, and the end of one that had spread (the user's own begins with "Your")
        return ev.severity === 'major' || /^The plague spreads\b/.test(ev.message) || (/^The plague\b/.test(ev.message) && (casesIn(ev.message)?.worst ?? 0) > DISEASE.epidemicThreshold);
      case 'environment':
      case 'disaster':
        return ev.severity === 'major';
      case 'population':
        return ev.severity === 'major' || ev.severity === 'bad';
      default:
        return false;
    }
  }

  /** The start of a disaster the user just made. They know, and the map shows what it did: a notice would only cover it. */
  private ownDisaster(ev: SimEvent): boolean {
    if (ev.category !== 'disaster' && ev.category !== 'environment') return false;
    const log = this.sim.state.interventionLog;
    for (let i = log.length - 1; i >= 0 && log[i].tick >= ev.tick - 2; i--) {
      const iv = log[i].intervention;
      if (iv.kind === 'disaster' && (iv.radius === 0 || (iv.x === ev.x && iv.y === ev.y))) return true;
    }
    return false;
  }

  private showEvent(ev: SimEvent): void {
    this.lastEventToast = performance.now();
    const end = !this.sim.population && /^Extinction\b/.test(ev.message);
    const quiet = end && this.extinct.told; // (the card was there first)
    if (end) this.extinct.told = true;
    this.toaster.show(whoDid(this.sim, ev, plainText(ev.message)), {
      kind: ev.severity === 'good' ? 'good' : 'major',
      quiet,
      ...(this.sim.population === 0 ? { timeout: 20000, ...this.afterTheEnd() } : { timeout: 5500 }),
      onClick: () => {
        if (ev.agentId !== undefined && this.sim.getAgent(ev.agentId)) this.showAgent(ev.agentId, true);
        else if (ev.x !== undefined && ev.y !== undefined) this.showPlace(ev.x, ev.y);
        else {
          this.revealSide();
          this.setTab('events');
        }
      },
    });
  }

  /** Queue major new events as notices (one at a time, spaced out). */
  private checkEvents(): void {
    const evs = this.sim.state.events;
    if (evs.length) {
      const newest = evs[evs.length - 1].id;
      if (newest > this.lastEventId) {
        for (let i = evs.length - 1; i >= 0 && evs[i].id > this.lastEventId; i--) {
          if (this.notices && !this.startOpen && this.isMajor(evs[i]) && !this.ownDisaster(evs[i]) && evs[i].tick !== this.stopped?.at) {
            if (!this.pendingEvent || this.pendingEvent.ev.id < evs[i].id) this.pendingEvent = { ev: evs[i], at: performance.now() };
            break;
          }
        }
        this.lastEventId = newest;
      }
    }
    const now = performance.now();
    if (this.tellFavoriteNews(now) || this.tellTribeNews(now)) return;
    const p = this.pendingEvent;
    if (!p) return;
    if (now - p.at > 20000) {
      this.pendingEvent = null;
      return;
    }
    if (!this.toaster.visible && now - this.lastEventToast >= EVENT_TOAST_GAP && now - this.toaster.lastShown >= 1500) {
      this.pendingEvent = null;
      this.showEvent(p.ev);
    }
  }

  /** News about a favorite, one piece at a time. True while some waits or was just told. */
  private tellFavoriteNews(now: number): boolean {
    const n = this.startOpen ? null : this.favNews.peek(this.sim, now);
    if (!n) return false;
    const dead = n.kind === 'death';
    // a death does not wait until the last notice is long enough ago
    if (this.toaster.visible || now - this.toaster.lastShown < 1500 || (!dead && now - this.lastEventToast < EVENT_TOAST_GAP)) return true;
    this.favNews.take(n, now);
    this.lastEventToast = now;
    this.toaster.show(afterName(n.text), {
      kind: n.good ? 'good' : 'major',
      title: n.bond ? `${n.name}, ${n.bond},` : n.name, // "Tho, whom you met on day 1, died of old age"
      mark: n.bond ? undefined : h('i', { class: 'fav-mark', 'aria-hidden': 'true' }, icon('star', 15)),
      timeout: n.bond ? 12000 : dead ? 20000 : 9000,
      ways: () => (this.sim.getAgent(n.id) ? [{ label: `Go to ${n.name}`, run: () => this.showAgent(n.id, true) }] : this.afterDeath(n.id)),
      over: dead ? undefined : () => (this.favNews.holds(this.sim, n) ? null : this.fate(n.id)),
      onClick: n.heir ? () => this.readStory(n.id) : undefined,
    });
    return true;
  }

  /** News about the user's own tribe goes before all other events, one piece at a time. True while some waits or was just told. */
  private tellTribeNews(now: number): boolean {
    const n = this.startOpen ? null : this.mine.news.peek(this.sim, now);
    if (!n) return false;
    // the end of the tribe does not wait until the last notice is long enough ago
    if (this.toaster.visible || now - this.toaster.lastShown < 1500 || (n.kind !== 'gone' && now - this.lastEventToast < EVENT_TOAST_GAP)) return true;
    this.mine.news.take(n);
    this.lastEventToast = now;
    const t = this.sim.getTribe(n.tribeId);
    this.toaster.show(n.text, {
      kind: n.good ? 'good' : 'major',
      title: 'My tribe',
      mark: t && tribeMarkEl(t),
      timeout: n.kind === 'gone' ? 20000 : 9000,
      ...(this.sim.population === 0 ? this.afterTheEnd() : { ways: () => [this.mine.offer(n) ?? { label: 'Take me there', run: () => this.goTo(n.x, n.y) }] }),
      over: () => (this.mine.news.holds(this.sim, n) ? null : ''),
    });
    return true;
  }

  /** Move the map to a place and mark it for a moment. */
  private goTo(x: number, y: number): void {
    this.bareMap();
    this.flyTo(x, y, true);
    this.ripple(x, y, 30, 'rgba(214,166,72,0.9)');
  }

  /** Show a tribe: its page, and its camp on the map. */
  showTribe(t: Tribe): void {
    this.openTribe(t.id);
  }

  /**
   * Open the page of a tribe, living or gone, or the list of all tribes (NONE). A living tribe's camp is shown on
   * the map too, unless `show` is false (its name on the map was clicked: the reader is looking at it).
   */
  openTribe(id: TribeId, show = true): void {
    const t = this.sim.getTribe(id);
    this.tribeId = t ? id : NONE;
    this.revealSide();
    if (this.tab !== 'tribe') this.setTab('tribe');
    else this.updatePanel('tribe', true);
    this.panes.get('tribe')!.scrollTop = 0;
    if (!usingPointer()) this.tribePage.title.focus({ preventScroll: true });
    if (show && t && t.extinctTick === -1) this.showPlace(t.homeX, t.homeY);
  }

  /** Open the page of a creature named in a sentence, living or dead. */
  openAgent(id: number): void {
    this.revealSide();
    this.showAgent(id, false);
    if (!usingPointer()) this.focusCreature();
  }

  /** The tribe under a point of the map: its name or its row in the legend, which are drawn over the creatures, or its camp. */
  private tribeUnder(sx: number, sy: number, camp: boolean, reach = 0): Tribe | undefined {
    return this.sim.getTribe(this.renderer.tribeAt(sx, sy, reach, !camp));
  }

  // ============================================================== interventions
  /** The single path for world changes: queue on the simulation (deterministic, recorded, replayable). */
  enqueue(iv: Intervention): void {
    iv = onGrid(iv); // short numbers, so that a link to this run stays short
    if (iv.kind !== 'setConfig') this.aimed = true;
    // the world as it is now is what Undo goes back to (one point per brush stroke or slider drag)
    const label = actionLabel(iv, this.sim);
    if (this.trip) this.cancelTrip(', because you changed this world'); // it is for the world on screen
    if (this.stopped?.untouched && iv.kind !== 'setConfig') {
      this.stopped = null; // "nothing has happened yet" is no longer true
      this.updateTransport();
    }
    const left = this.history.end;
    const fresh = this.history.before(this.sim, iv, performance.now());
    if (left && !this.history.end) this.branched();
    if (fresh || !this.outcome) {
      this.outcome = new Outcome(iv, label);
      this.ownLost = 0;
    }
    if (fresh) this.welcome.acting(iv);
    this.keptTick = -1; // the world changes even if the clock stands still
    const own = ownCount(this.sim);
    // it takes effect now, just as it would at the start of the next tick, so what it did can be said at once
    try {
      this.outcome.measure(this.sim, iv, () => {
        this.sim.enqueue(iv);
        this.sim.applyPending();
      });
    } catch (err) {
      this.onSimError(err);
    }
    if (iv.kind !== 'killAgent') this.ownLost += Math.max(0, own - ownCount(this.sim)); // (of one creature its name says it)
    const before = this.history.undoPoint;
    const grown = !!before && this.outcome.touchedLife && !this.touchedLife.has(before.id);
    if (grown) this.touchedLife.add(before.id);
    // a kindness shows on the map, wherever it was asked for (outcome.ts says it in words)
    if (iv.kind === 'boostAgent') this.renderer.care.heal(iv.id, performance.now());
    else if (iv.kind === 'addFood' && this.outcome.changed) this.renderer.care.food(iv.x, iv.y, iv.radius, performance.now());
    if (fresh) {
      this.updateUndo();
      // say what was done, with Undo at hand: a brush stroke says it when it ends, a setting shows its own value
      if (iv.kind !== 'setConfig' && !this.painter.painting) this.sayDone();
    } else if (grown) this.updateUndo(); // a stroke that has become large enough to compare
    this.recheckStop();
    if (iv.kind === 'disaster' && this.tool.id === 'disaster') this.putAwayLater();
    // while paused no tick comes to refresh the panels: the frame loop does it for the edit
    if (!this.running) this.needsApply = true;
  }

  /** The star of a creature. It is part of the world, so the world is kept again even while the clock stands still. */
  private markFavorite(id: number, on: boolean): void {
    if (setFavorite(this.sim, id, on)) {
      this.keptTick = -1;
      this.favNews.tick(this.sim, false, 0); // from here on it is watched
      const a = this.sim.getAgent(id);
      if (on && a && !store.get('favorite')) {
        // said once on this device: what a favorite is good for
        store.set('favorite', '1');
        this.confirm(`${a.name} is one of your favorites now. It has a star on the map${this.notices ? ', and you are told what happens to it' : ''}.`, { timeout: 7000, over: () => (isFavorite(this.sim, id) ? this.fate(id) || null : '') });
      }
    } else if (on) this.confirm(`You can have ${LIMITS.favorites} favorites at most. Take the star off another creature first.`, { timeout: 5000 });
    this.updatePanel('inspector', true);
  }

  /** After a death: follow its child (or a later descendant) instead. A favorite hands its star on. */
  private goOnWith(from: number, to: number): void {
    this.way.end();
    // the notice may have waited: whoever it named can be gone as well by now
    if (!this.sim.getAgent(to)) to = creatureStory(this.sim, from)?.heir?.id ?? to;
    if (isFavorite(this.sim, from) && !isFavorite(this.sim, to)) this.markFavorite(to, true);
    this.select(to);
    this.follow(to);
  }

  private clickAt(sx: number, sy: number, shift: boolean, tool: ToolId = this.tool.id, reach = PICK_PX): void {
    this.way.end();
    const w = this.camera.screenToWorld(sx, sy);
    const sim = this.sim;
    switch (tool) {
      case 'inspect': {
        // the first steps wait for a creature: the one in the ring is meant even under a tribe's name, and a click
        // beside it is no question about the tribe
        const named = this.welcome.asked(sx, sy) ? undefined : this.tribeUnder(sx, sy, false);
        const a = named ? null : this.agentAtClick(sx, sy, true, reach);
        if (!a && this.welcome.missed()) break;
        const tribe = named ?? (a ? undefined : this.tribeUnder(sx, sy, true, reach > PICK_PX ? reach / 2 : 0));
        if (tribe) {
          this.openTribe(tribe.id, false);
          break;
        }
        if (!a && !this.missHinted) {
          this.missHinted = true;
          this.confirm(this.camera.zoom < 2 ? `No creature here. Try zooming in (${isCoarsePointer() ? 'pinch' : 'scroll'} or +) to make them bigger.` : forPointer('No creature here. Click right on a dot.'), { timeout: 3200 });
        }
        this.select(a ? a.id : -1, true);
        break;
      }
      case 'spawn': {
        if (!sim.passableAt(w.x, w.y)) {
          this.confirm('Creatures cannot stand on deep water or walls.', { kind: 'bad' });
          return;
        }
        if (sim.population >= sim.config.maxAgents) {
          this.confirm(`The population limit of ${fmtInt(sim.config.maxAgents)} is reached. Raise it under Settings, More settings.`, { kind: 'bad', timeout: 4500 });
          return;
        }
        const spec = this.designer.spec(w.x, w.y, this.settings.radius);
        this.mine.placing(spec);
        this.enqueue({ kind: 'spawn', ...spec });
        this.ripple(w.x, w.y, this.settings.radius, 'rgba(143,181,115,0.95)');
        break;
      }
      case 'disaster': {
        const iv = brushIntervention('disaster', this.settings, w.x, w.y, sim.config.dayLength);
        if (iv) {
          this.enqueue(iv);
          this.ripple(w.x, w.y, iv.kind === 'disaster' ? iv.radius : this.settings.radius, 'rgba(207,91,69,0.95)');
        }
        break;
      }
      case 'bless': {
        const a = this.agentAtClick(sx, sy, false, reach);
        if (!a) {
          if (!this.welcome.missed()) this.confirm(isCoarsePointer() ? 'Tap a creature to feed and heal it.' : 'Click a creature to feed and heal it, or Shift-click it to kill it.', { timeout: 2500 });
          return;
        }
        const at = this.renderer.motion.sync(sim);
        if (shift) {
          this.enqueue({ kind: 'killAgent', id: a.id });
          this.ripple(at.x(a), at.y(a), 14, 'rgba(207,91,69,0.95)');
        } else {
          this.enqueue({ kind: 'boostAgent', id: a.id });
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * Agent a click at (sx,sy) picks: the hovered (ringed) agent while the pointer has held still since it was
   * ringed, so a creature that walks a little between aiming and clicking is still the one you get; else the
   * nearest within `reach` px. With `cycle`, a second click on the same spot (slower than a double-click) moves
   * to the next agent there, so overlapping dots can all be reached.
   */
  private agentAtClick(sx: number, sy: number, cycle: boolean, reach = PICK_PX): Agent | null {
    const list = this.renderer.pickAgents(this.sim, sx, sy, reach);
    const now = performance.now();
    const last = this.lastPick;
    const again = cycle && Math.hypot(sx - last.x, sy - last.y) <= (reach > PICK_PX ? 14 : 4) && now - last.t > 500;
    this.lastPick = { x: sx, y: sy, t: now, id: -1 };
    if (again && list.length > 1) {
      const i = list.findIndex((a) => a.id === this.view.selectedId);
      if (i >= 0) {
        // a double-click on the selected creature still means that one
        this.lastPick.id = list[i].id;
        return list[(i + 1) % list.length];
      }
    }
    const a = this.heldHover(sx, sy) ?? list[0] ?? null;
    this.lastPick.id = a ? a.id : -1;
    return a;
  }

  /** The hovered agent if the pointer at (sx,sy) has not moved since it was ringed and it is still in reach. */
  private heldHover(sx: number, sy: number): Agent | null {
    const asked = this.welcome.asked(sx, sy);
    if (asked) return asked;
    const id = this.view.hoverId !== -1 ? this.view.hoverId : this.pressHoverId;
    if (id === -1 || Math.hypot(sx - this.hoverAt.x, sy - this.hoverAt.y) > 3) return null;
    const a = this.sim.getAgent(id);
    return a && a.alive && screenGapPx(this.camera, a, sx, sy, this.renderer.motion.sync(this.sim)) <= PICK_PX + 6 ? a : null;
  }

  /** Expanding ring at a world position (visual confirmation of a click). */
  ripple(wx: number, wy: number, worldRadius: number, color: string): void {
    const p = this.camera.worldToScreen(wx, wy);
    const r = Math.max(10, Math.min(600, worldRadius * this.camera.zoom));
    const el = h('div', { class: 'ripple', style: `left:${p.x - r}px;top:${p.y - r}px;width:${r * 2}px;height:${r * 2}px;border-color:${color}` });
    this.stage.append(el);
    window.setTimeout(() => el.remove(), 700);
  }

  // ============================================================== transport
  togglePause(): void {
    if (this.startOpen && !this.running) return; // nothing runs behind the start screen
    this.endRush();
    this.running = !this.running;
    this.stopped = null;
    if (this.running) this.simError = false;
    // an edit made just before the pause has not been applied yet: show it now, not at the next play
    else if (this.sim.state.pendingQueue?.length) this.needsApply = true;
    if (!this.running) this.twin?.update(this.sim); // the other world comes to this very moment, too
    this.perfDirty = true;
    this.limitedUntil = 0;
    this.updateTransport();
  }

  /** The quick way to the next change of a link ends: there, or because time or the speed was touched. */
  private endRush(): void {
    this.waitUntil = 0;
    if (!this.rushTo) return;
    this.rushTo = 0;
    this.tickAcc = 0;
  }

  setPaused(paused: boolean): void {
    if (this.running === !paused) return;
    this.togglePause();
  }

  /** The user pauses or resumes: also said to screen readers. */
  private playPause(): void {
    if (!this.startOpen && this.tripFirst()) return;
    this.togglePause();
    if (!this.startOpen) this.speaker.say(this.running ? 'Playing.' : 'Paused.', 'play');
  }

  /** The user changes the speed. A held key says only where it ends. */
  private pickSpeed(i: number): void {
    this.endRush();
    this.setSpeed(i);
    this.speaker.say(`Speed ${SPEED_LABELS[this.speedIdx]}.`, 'speed', 350);
  }

  stepOnce(): void {
    if (this.startOpen || this.tripFirst()) return;
    this.endRush();
    this.stopped = null;
    if (this.running) this.running = false;
    this.simError = false;
    this.safeStep(1);
    this.tickAcc = 0;
    this.updateTransport();
    this.updatePanels(false);
  }

  /** Time stops at the start of `day` (0: it no longer does). */
  setStopDay(day: number): void {
    this.stopDay = day;
    this.speaker.say(day ? `Time stops at the start of day ${fmtInt(day)}.` : 'Time no longer stops on a day.');
  }

  /** After every single tick, at any speed: a new day is kept as a restore point, and time may stop right here. */
  private afterStep(): void {
    const { sim, due } = this;
    this.stepped = sim.tick;
    this.history.tick(sim);
    for (const m of this.moments.step(sim, this.stopScope)) due.push(m);
    const day = Math.floor(sim.state.env.day) + 1;
    if (day !== this.today) {
      this.today = day;
      if (this.stopDay && day >= this.stopDay) {
        this.stopDay = 0;
        due.unshift({ text: `Day ${fmtInt(day)} begins.` });
      }
    }
    if (due.length) this.halt(due.splice(0));
  }

  /** Time stops by itself: only a pause, the world is not touched. */
  private halt(why: Moment[]): void {
    this.running = false;
    this.perfDirty = true;
    this.toaster.refresh(); // a notice that this makes untrue does not stand beside the label
    this.stopFor(why);
    this.stopNews = true;
    this.speaker.say(`${this.stopped!.text}${isCoarsePointer() ? '' : ' Space goes on.'}`);
    if (!this.sim.population) this.extinct.told = true;
  }

  /** What the label says and offers while time stands still for these moments. */
  private stopFor(why: readonly Moment[], at = this.sim.tick - 1): void {
    const where = why.find((m) => m.agentId !== undefined || m.x !== undefined);
    const ways = this.sim.population === 0 ? [{ label: 'Go back in time', run: () => this.toggleBackMenu(true) }] : where ? this.waysOn(where) : [];
    this.stopped = { text: why.length ? `Paused. ${why.slice(0, 2).map((m) => m.text).join(' ')}` : 'Paused', undo: ways.length > 1 ? ways[0] : undefined, go: ways.at(-1), at, why };
    this.updateTransport();
  }

  /**
   * After something was done while time stood still: somebody the label calls close to death may be well now, or gone,
   * and so may the child that its button names.
   */
  private recheckStop(): void {
    const { why, at } = this.stopped ?? {};
    if (!why) return;
    const near = (m: Moment): boolean => m.agentId !== undefined && / close to death\.$/.test(m.text);
    this.stopFor(why.filter((m) => !near(m) || nearDeath(this.sim.getAgent(m.agentId!))), at);
  }

  /** What that label offers besides "Go on": to the place or the creature, or after a death what its notice offers. */
  private waysOn(m: Moment): ToastAction[] {
    const id = m.agentId;
    if (id === undefined || this.sim.getAgent(id)) return [{ label: 'Take me there', run: () => this.showMoment(m) }];
    return this.afterDeath(id, m);
  }

  /**
   * After a death: to take it back when the user's latest action killed it, then the way on with a living child (or
   * a later descendant), or else its story. `m`: offered by the "Paused" label, where the way on lets time run too.
   */
  private afterDeath(id: number, m?: Moment): ToastAction[] {
    const heir = creatureStory(this.sim, id)?.heir;
    return [
      ...(this.outcome?.victims.has(id) && this.history.undoPoint ? [{ label: 'Undo', run: () => this.undo() }] : []),
      heir
        ? { label: `Go on with ${heir.name}`, run: () => { this.goOnWith(id, heir.id); if (m) this.setPaused(false); } }
        : { label: 'Read its story', run: () => { this.readStory(id); if (m) this.showMoment(m); } },
    ];
  }

  private readStory(id: number): void {
    this.revealSide();
    this.select(id);
  }

  /** What is true of a creature that has died: "Thel was killed in a fight, 3.6 days old." ('' while it lives) */
  private fate(id: number): string {
    const s = this.sim.getAgent(id) ? null : creatureStory(this.sim, id);
    return s ? `${s.name} ${s.how}, ${s.age}.` : '';
  }

  private showMoment(m: Moment): void {
    if (m.agentId !== undefined && this.sim.getAgent(m.agentId)) {
      this.bareMap();
      return this.showAgent(m.agentId, true);
    }
    if (m.agentId !== undefined) this.select(m.agentId); // dead: its story
    if (m.x !== undefined && m.y !== undefined) this.goTo(m.x, m.y);
  }

  setStopScope(scope: StopScope): void {
    this.stopScope = scope;
    store.set('stops', scope);
  }

  setSpeed(i: number): void {
    this.speedIdx = Math.max(0, Math.min(SPEEDS.length - 1, i));
    const label = SPEED_LABELS[this.speedIdx];
    this.el.speedLabel.textContent = label;
    this.el.speedLabel.setAttribute('aria-label', `Speed: ${label}`);
    for (const b of this.el.speedMenu.querySelectorAll<HTMLElement>('[data-i]')) {
      const on = Number(b.dataset.i) === this.speedIdx;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
    this.limitedUntil = 0;
    this.perfDirty = true;
    this.text.limited = '';
  }

  private toggleSpeedMenu(v?: boolean): void {
    const m = this.el.speedMenu;
    const show = v ?? !m.classList.contains('show');
    if (show === m.classList.contains('show')) return;
    m.classList.toggle('show', show);
    this.el.toDaySub.textContent = this.stopDay ? `set: day ${fmtInt(this.stopDay)}` : 'choose it';
    this.el.speedLabel.setAttribute('aria-expanded', String(show));
    if (show) this.speedFocus.opened(m.querySelector<HTMLElement>('.menu-item.on'), this.el.speedLabel);
    else this.speedFocus.menuClosed(m);
  }

  private updateTransport(): void {
    this.el.play.replaceChildren(icon(this.running ? 'pause' : 'play', 17));
    this.el.play.setAttribute('aria-label', this.running ? 'Pause' : 'Play');
    this.el.play.classList.toggle('is-paused', !this.running);
    const way = this.el.backMenu.classList.contains('show') ? null : this.tripWords();
    const s = way ? { text: way, go: { label: 'Cancel' }, undo: undefined } : this.stopped;
    this.el.stop.style.display = (this.running && !way) || this.startOpen ? 'none' : '';
    this.el.stop.classList.toggle('why', Boolean(s));
    this.el.pausedWhy.textContent = s?.text ?? 'Paused';
    this.el.pausedUndo.textContent = s?.undo?.label ?? '';
    this.el.pausedUndo.style.display = s?.undo ? '' : 'none';
    this.el.pausedGo.textContent = s?.go?.label ?? '';
    this.el.stopAct.style.display = s?.go ? '' : 'none';
    const itself = !way && this.stopped?.at !== undefined; // time stopped by itself: the way on is right there
    this.el.pausedOn.textContent = itself ? 'Go on' : '';
    this.el.pausedOn.style.display = itself ? '' : 'none';
    this.el.stopWays.style.display = s?.go || itself ? '' : 'none';
  }

  private safeStep(n: number): number {
    let done = 0;
    try {
      for (; done < n; done++) this.stepTimed();
    } catch (err) {
      this.onSimError(err);
    }
    return done;
  }

  private onSimError(err: unknown): void {
    console.error(err);
    this.simError = true;
    this.running = false;
    this.updateTransport();
    this.toaster.show(`${sentence(errMsg(err))} The world is paused: press play to try again, or restart.`, { kind: 'error', title: 'Something went wrong in this world.', timeout: 12000 });
  }

  // ============================================================== selection & camera
  /** Select an agent (-1 clears). `fromMap`: a click on the map, which also opens the side panel. */
  select(id: number, fromMap = false): void {
    this.view.selectedId = id;
    if (id !== -1) this.favNews.meet(this.sim, id);
    this.inspector.showSelected();
    if (this.followId !== -1 && this.followId !== id) this.stopFollow();
    // not over the place a tool is being aimed at: on a phone the panel takes half of the map
    const closed = this.root.classList.contains('no-side');
    if (id !== -1 && fromMap && (this.tool.id === 'inspect' || !mediaMatches(SHEET_QUERY)) && !this.welcome.meeting()) this.revealSide();
    if (id !== -1 && this.tab !== 'inspector') this.setTab('inspector');
    else this.updatePanel('inspector', true);
    // a sheet that has just come up covers half of a phone's map: the creature moves to the middle of the other half
    const a = closed && !this.root.classList.contains('no-side') && mediaMatches(SHEET_QUERY) ? this.sim.getAgent(id) : undefined;
    if (a) this.flyTo(a.x, a.y);
  }

  /** Open the list of creatures in the Creature tab, with this asked for: `{ tribe: 3 }`, `{ who: 'ill' }` (find.ts). */
  findCreatures(q: Partial<Query> = {}): void {
    this.revealSide();
    this.inspector.openList(q);
    this.setTab('inspector');
  }

  /** Select an agent and move the camera to it (zooming in when far out), without following. */
  private showAgent(id: number, close: boolean): void {
    this.select(id);
    const a = this.sim.getAgent(id);
    if (!a) return;
    if (this.followId !== id) this.flyTo(a.x, a.y, !close); // (whom the map follows is on it already, and stays followed)
    if (close && this.camera.zoom < 3) this.camera.setZoom(3);
  }

  follow(id: number): void {
    if (!this.sim.getAgent(id)) return;
    this.followId = id;
    this.flight = null;
    this.updateFollowChip();
  }

  stopFollow(): void {
    if (this.followId === -1) return;
    this.followId = -1;
    this.updateFollowChip();
  }

  /** The F key. */
  toggleFollow(): void {
    this.way.end();
    const a = this.sim.getAgent(this.followId !== -1 ? this.followId : this.view.selectedId);
    if (this.followId !== -1) {
      this.stopFollow();
      this.speaker.say('No longer following.', 'follow');
    } else if (a) {
      this.follow(a.id);
      this.speaker.say(`Following ${a.name}.`, 'follow');
    } else this.confirm('Select a creature first (Inspect tool), then press F.', { timeout: 2600 });
  }

  /** The box "Following …": whom, what it says it is doing, and since when. */
  private chip = { who: '', doing: '', at: 0 };

  private updateFollowChip(): void {
    const a = this.followId !== -1 ? this.sim.getAgent(this.followId) : undefined;
    this.inspector?.setFollowed(a ? a.id : -1);
    this.el.follow.style.display = a ? '' : 'none';
    if (!a) {
      this.chip.who = '';
      return;
    }
    // while time runs a word stays long enough to be read; standing still, it says what the panel says
    const now = performance.now();
    const doing = actionText(a).toLowerCase(); // the words of the label under its name
    const who = `${a.id} ${a.name}`;
    if (who === this.chip.who && (doing === this.chip.doing || (this.running && now - this.chip.at < 1500))) return;
    this.chip = { who, doing, at: now };
    this.el.follow.replaceChildren(icon('target', 14), h('span', { class: 'pill-name' }, `Following ${a.name}: `, h('span', { class: 'follow-doing' }, doing)), icon('x', 13, 'pill-x'));
  }

  fitWorld(): void {
    this.flight = null;
    this.arrival = null;
    this.stopFollow();
    if (this.startOpen) {
      this.fitStart(this.shownSim);
      return;
    }
    this.camera.fit(this.sim.worldW, this.sim.worldH);
  }

  /**
   * The view a world opens with: all of it, or on a phone held upright, where that is a strip of dots, a close one
   * of the place where most is going on. `arrive`: on the way there the whole island shows for a moment.
   */
  private openView(arrive = false): void {
    this.fitWorld();
    const cam = this.camera;
    const to = this.startOpen ? null : openingView(this.sim, cam.viewW, cam.viewH);
    if (!to) return;
    const from = { x: cam.x, y: cam.y, zoom: cam.targetZoom };
    this.arrival = { from, to, t0: arrive && !this.reduceMotion ? performance.now() : -Infinity, zoom: from.zoom };
    if (!arrive || this.reduceMotion) this.moveIn(performance.now());
  }

  /** One frame of the way to the opening view. Whatever else moves the map ends it. */
  private moveIn(now: number): void {
    const a = this.arrival;
    const cam = this.camera;
    if (!a) return;
    if (this.flight || this.followId !== -1 || this.drag?.moved || this.keys.size || cam.targetZoom !== a.zoom) {
      this.arrival = null;
      return;
    }
    const t = Math.max(0, Math.min(1, (now - a.t0 - 250) / 1100));
    const e = t * t * (3 - 2 * t);
    cam.setZoom(a.from.zoom * Math.pow(a.to.zoom / a.from.zoom, e), false);
    a.zoom = cam.targetZoom;
    // the place comes to the middle in a straight line on the screen
    const off = ((1 - e) * a.from.zoom) / a.zoom;
    cam.x = a.to.x - (a.to.x - a.from.x) * off;
    cam.y = a.to.y - (a.to.y - a.from.y) * off;
    if (t >= 1) this.arrival = null;
  }

  /**
   * Zoom buttons and +/- keys: zoom by `factor` toward the creatures, never into empty ground. The anchor is
   * the selected or followed agent when on screen, else the view centre when creatures are near it, else the
   * densest group on screen. Zooming in glides that point to the middle; with no creature on screen it
   * first flies to the nearest one.
   * (The mouse wheel zooms around the cursor instead.)
   */
  zoomBy(factor: number): void {
    const cam = this.camera;
    const sim = this.shownSim;
    if (this.startOpen) {
      cam.zoomAt(cam.viewW / 2, cam.viewH / 2, factor);
      return;
    }
    const focusId = this.followId !== -1 ? this.followId : this.view.selectedId;
    const focus = focusId !== -1 ? sim.getAgent(focusId) : undefined;
    const rect = { x0: this.rail.el.offsetWidth ? 56 : 8, y0: 8, x1: Math.max(64, cam.viewW - ZOOM_COL), y1: Math.max(16, cam.viewH - 8) };
    const p = zoomAnchor(cam, sim.state.agents, focus, rect, this.renderer.motion.sync(sim));
    if (p) {
      if (factor > 1 && this.followId === -1 && Math.hypot(p.sx - cam.viewW / 2, p.sy - cam.viewH / 2) > 40) {
        // glide the creatures to the middle while zooming in, so they stay in view press after press
        const w = cam.screenToWorld(p.sx, p.sy);
        this.flyTo(w.x, w.y, false);
        cam.zoomAt(cam.viewW / 2, cam.viewH / 2, factor);
      } else cam.zoomAt(p.sx, p.sy, factor);
      return;
    }
    if (factor > 1) {
      // nothing on screen: go to the creature nearest the view centre, then zoom there
      let best: Agent | null = null;
      let bestD = Infinity;
      for (const a of sim.state.agents) {
        if (!a.alive) continue;
        const d = (a.x - cam.x) ** 2 + (a.y - cam.y) ** 2;
        if (d < bestD) {
          bestD = d;
          best = a;
        }
      }
      if (best) this.flyTo(best.x, best.y, false);
    }
    cam.zoomAt(cam.viewW / 2, cam.viewH / 2, factor);
  }

  /** Smoothly bring a world point into the middle of the map; near the edge of the world only as far as the map goes, unless `exact`. */
  flyTo(x: number, y: number, zoomIn = true, exact = false): void {
    this.stopFollow();
    this.flight = { fx: this.camera.x, fy: this.camera.y, tx: x, ty: y, t0: this.reduceMotion ? -Infinity : performance.now(), exact };
    if (zoomIn && this.camera.zoom < 1.2) this.camera.setZoom(1.6);
  }

  /** Somebody asks to see something on the map: a panel that lies over all of it makes itself small, or closes where it has no smaller size. */
  private bareMap(): void {
    this.sheet.setFull(false);
    const p = this.el.side.getBoundingClientRect();
    const m = this.stage.getBoundingClientRect();
    if (!p.height || p.top > m.top + 1 || p.left > m.left + 1 || p.right < m.right - 1 || p.bottom < m.bottom - 1) return;
    this.showSide(false);
    this.toMap();
  }

  /** Move the camera to a place somebody asked to see and mark it there for about two seconds. */
  private showPlace(x: number, y: number): void {
    this.flyTo(x, y, true);
    this.renderer.marks.ping(x, y);
  }

  /** World point under a screen point when it lies on the renderer's minimap (if the renderer has one). */
  private minimapWorld(sx: number, sy: number): { x: number; y: number } | null {
    if (this.startOpen || (this.view as { showMinimap?: boolean }).showMinimap === false) return null;
    const r = this.renderer as unknown as { minimapToWorld?: (x: number, y: number) => { x: number; y: number } | null };
    try {
      return typeof r.minimapToWorld === 'function' ? r.minimapToWorld(sx, sy) : null;
    } catch {
      return null;
    }
  }

  setOverlay(k: OverlayKind): void {
    this.view.overlay = k;
    this.layers.setOverlay(k);
    store.set('overlay', k);
  }

  /** Color the creatures by gene g (index into GENES) and turn that layer on. */
  setGeneLayer(g: number): void {
    const gi = geneLayerIndex(g);
    this.view.geneLayer = gi;
    this.layers.setGene(gi);
    store.set('geneLayer', GENES[gi]);
    if (this.view.overlay !== 'gene') this.setOverlay('gene');
  }

  saveView(): void {
    store.set('view', JSON.stringify(viewPrefs(this.view)));
  }

  setTool(id: ToolId): void {
    this.endKeyStroke();
    this.keepTool();
    this.putAway = false;
    this.tool = toolById(id);
    takeSize(id, this.settings);
    this.rail.set(id);
    this.painter.end();
    this.stage.classList.toggle('tool-open', id !== 'inspect');
    this.toolPanel.onToolChanged();
    this.aimed = false;
    this.canvas.dataset.tool = id;
    this.updateCursor();
    if (id !== 'inspect') this.el.hover?.classList.remove('show');
    if (id !== 'inspect' && this.mapKey.isOpen) this.keyOffOptions();
    // a tool needs the map: on a narrow screen the panel sheet makes way for it
    if (id !== 'inspect' && mediaMatches(SHEET_QUERY) && !this.root.classList.contains('no-side')) this.showSide(false);
    this.describeMap();
  }

  /**
   * A disaster is seldom meant twice. A few seconds after the last one the tool goes back to Inspect, so that a
   * click on a creature that was hit shows it and does not strike again; quick clicks go on striking.
   */
  private putAwayLater(ms = STRIKE_REST_MS): void {
    this.keepTool();
    this.awayTimer = window.setTimeout(() => {
      const panel = this.toolPanel.el;
      const inUse = usingPointer() ? this.press.mouse && panel.matches(':hover') : panel.contains(document.activeElement);
      if (inUse || this.drag) return this.putAwayLater(300);
      this.setTool('inspect');
      this.putAway = true;
      if (!usingPointer()) this.speaker.say(readyText(this.tool, this.settings));
    }, ms);
  }
  private awayTimer = 0;
  /** The disaster tool went away by itself: on a touch screen its button brings it back ready to strike, its options folded. */
  private putAway = false;

  private keepTool(): void {
    window.clearTimeout(this.awayTimer);
    this.awayTimer = 0;
  }

  /** A tool's button in the rail. The active one again: with a finger its options open and close, else it goes back to Inspect. `ready`: with its options folded. */
  private pressTool(id: ToolId, ready = this.putAway && id === 'disaster' && isCoarsePointer()): void {
    // (one of the first things to try holds its tool without the options: a press then takes the tool up, with them)
    const again = this.tool.id === id && id !== 'inspect' && this.toolPanel.el.offsetWidth > 0;
    if (again && isCoarsePointer() && usingPointer()) this.toolPanel.fold(!this.toolPanel.folded);
    else this.pickTool(again ? 'inspect' : id);
    if (ready) this.toolPanel.fold(true);
  }

  /** The list of a folded rail is about to open: other menus close, and the sheet of a phone makes way. */
  private beforeTools(): void {
    this.closeMenus();
    if (mediaMatches(SHEET_QUERY) && !this.root.classList.contains('no-side')) this.showSide(false);
  }

  private keyOpen = false;

  /** The tool options opened, folded or went away: lay the other controls of the map out around them. */
  toolPanelMoved(): void {
    this.hudKey = '';
    this.layoutHud();
  }

  showSide(show: boolean): void {
    this.root.classList.toggle('no-side', !show);
    if (!show) {
      this.sheet.setFull(false);
      this.way.end(); // it stood in the panel
    } else this.nameSideButton(false);
    if (show && mediaMatches(SHEET_QUERY)) {
      this.mapKey.hide(); // it would cover what the sheet leaves of the map
      if (this.tool.id !== 'inspect') this.setTool('inspect'); // so would its options, and it needs the map: one tap brings it back
    }
    // a phone or small window always starts with the panel closed: keep the desktop choice
    if (!mediaMatches(COMPACT_QUERY)) store.set('hideSide', show ? '0' : '1');
    this.markSide();
    this.relayout();
  }

  /** The cross or a swipe closed the panel. The first time, its button in the top bar has a word for a while: the way back. */
  private closeSide(): void {
    this.showSide(false);
    if (store.get('sideNamed')) return;
    store.set('sideNamed', '1');
    this.nameSideButton(true);
  }

  private nameSideButton(v: boolean): void {
    window.clearTimeout(this.sideNameTimer);
    this.el.sideBtn.classList.toggle('named', v);
    if (v) this.sideNameTimer = window.setTimeout(() => this.nameSideButton(false), SIDE_NAME_MS);
  }
  private sideNameTimer = 0;

  /** The button of the side panel says whether the panel is open. */
  private markSide(): void {
    const show = !this.root.classList.contains('no-side');
    this.el.sideBtn.classList.toggle('on', show);
    this.el.sideBtn.setAttribute('aria-expanded', String(show));
  }

  showSettings(show: boolean): void {
    if (show) this.closeMenus();
    this.drawer.open(show);
    this.root.classList.toggle('settings-open', show);
    this.el.settingsBtn.classList.toggle('on', show);
    this.el.settingsBtn.setAttribute('aria-expanded', String(show));
    this.shutBehindSettings();
  }

  /** What the open Settings panel covers cannot be reached with Tab or a screen reader until it closes. */
  private shutBehindSettings(): void {
    const d = this.drawer.isOpen ? this.drawer.el.getBoundingClientRect() : null;
    for (const el of [this.el.side, this.el.rail, this.rail.fold, this.el.mapTr, this.mapKey.panel, this.el.zoom, this.el.pills, this.el.hint, this.toolPanel.el]) {
      const r = d ? el.getBoundingClientRect() : null;
      el.inert = d !== null && r !== null && r.left < d.right && r.right > d.left && r.top < d.bottom && r.bottom > d.top;
    }
  }

  /** Open Help (at its top, or at the keyboard shortcuts) or close it. */
  showHelp(show: boolean, part?: 'keys'): void {
    if (show === this.helpOpen) return;
    const modal = this.el.help.firstElementChild as HTMLElement;
    if (!show) this.helpFocus.closed(modal, this.startOpen ? this.startFocusTarget() : null);
    this.helpOpen = show;
    this.el.help.classList.toggle('show', show);
    if (!show) return;
    modal.scrollTop = 0; // it opens at its title, where the focus goes, however far down it was read last time
    modal.querySelector('.help-wait')!.textContent = ''; // (said last time)
    this.helpFocus.opened(modal.querySelector<HTMLElement>('.modal-head button'));
    if (part === 'keys') modal.querySelector('.help-controls')?.scrollIntoView();
  }

  /** From Help: the four first things to try, again. On the start screen they wait for a world, and Help says so. */
  private showFour(): string {
    if (!this.startOpen) {
      this.showHelp(false);
      this.showSettings(false);
      this.setTool('inspect'); // its options may have the place at the bottom of the map
      this.extinct.close(); // so may the card on an empty world
      if (mediaMatches(COMPACT_QUERY)) this.showSide(false); // the map needs the room
    }
    this.welcome.open(true);
    return this.startOpen ? 'They open on the map once you start an experiment.' : '';
  }

  // ============================================================== where keyboard focus goes
  /** After an action on the world or on a creature: to the map, where its effect can be seen. */
  private toMap(): void {
    if (!usingPointer()) this.canvas.focus({ preventScroll: true });
  }

  /** When the place it was at is gone and nothing before it is left. */
  private focusHome(): HTMLElement | null {
    if (this.helpOpen) return this.el.help.querySelector<HTMLElement>('.modal-head button');
    return this.startOpen ? this.startFocusTarget() : this.canvas;
  }

  /** Bring the side panel into view: open, and not behind Settings. */
  private revealSide(): void {
    if (this.drawer.isOpen) this.showSettings(false);
    if (this.root.classList.contains('no-side')) this.showSide(true);
  }

  /** V, C, T and E: open a tab of the side panel and go there. Escape comes back to the map. */
  private goToTab(t: Tab): void {
    this.closeMenus();
    this.revealSide();
    this.setTab(t);
    this.panes.get(t)!.focus({ preventScroll: true });
  }

  /**
   * Escape goes back one step: it closes the open menu or panel, goes from a panel beside the map back to the
   * map, puts the tool away, and at last lets go of the selected creature.
   */
  private stepBack(): void {
    if (this.keyStroke && this.tool.id === 'terrain') this.cancelLine();
    else if (this.menuOpen) this.closeMenus();
    else if (keyboardIn(this.mapKey.panel) || (this.mapKey.isOpen && document.activeElement === this.mapKey.button)) this.mapKey.set(false);
    else if (this.drawer.isOpen) this.showSettings(false);
    else if (keyboardIn(this.extinct.el)) {
      this.extinct.close();
      this.toMap();
    } else if (keyboardIn(this.toolPanel.el)) this.toMap();
    else if (keyboardIn(this.el.side)) {
      this.toMap();
      if (mediaMatches(SHEET_QUERY)) this.showSide(false); // there it covers half the map
    } else if (this.tool.id !== 'inspect') this.setTool('inspect');
    else if (this.mapKey.isOpen && this.view.selectedId === -1 && this.followId === -1) this.mapKey.set(false);
    else {
      this.stopFollow();
      this.select(-1);
    }
  }

  private get menuOpen(): boolean {
    return this.rail.isOpen || this.layers.isOpen || this.el.speedMenu.classList.contains('show') || this.el.backMenu.classList.contains('show');
  }

  /** What lies over the map of a touch screen now, the topmost first: how the phone's back button closes it (null: nothing does). */
  private overMap(): (() => void) | null {
    if (!isCoarsePointer()) return null;
    if (confirmOpen()) return cancelConfirm;
    if (storyOpen()) return closeStory;
    if (chartEnlarged()) return closeChart;
    if (this.helpOpen) return () => this.showHelp(false);
    if (this.startOpen) return this.hasRun ? () => this.closeStart() : null;
    if (this.menuOpen) return () => this.closeMenus();
    if (this.drawer.isOpen) return () => this.showSettings(false);
    if (this.way.isOpen) return () => this.way.go();
    if (!mediaMatches(COMPACT_QUERY)) return null;
    if (this.mapKey.isOpen) return () => this.mapKey.set(false);
    return this.root.classList.contains('no-side') ? null : () => this.showSide(false);
  }

  /** What the side panel shows now, as a way to show it again (wayback.ts). */
  sideNow(): () => void {
    const { tab, tribeId, followId } = this;
    const { selectedId } = this.view;
    const pane = this.panes.get(tab)!;
    const { scrollTop } = pane;
    const shut = this.root.classList.contains('no-side');
    return () => {
      this.tribeId = tribeId;
      this.select(selectedId);
      if (followId !== -1) this.follow(followId);
      this.setTab(tab);
      this.updatePanel(tab, true);
      pane.scrollTop = scrollTop;
      if (shut) this.showSide(false);
    };
  }

  setTab(t: Tab): void {
    if (this.tab === t) return;
    this.tab = t;
    this.applyTab();
    this.updatePanel(t, true);
  }

  private applyTab(): void {
    for (const [id, b] of this.tabBtns) {
      b.classList.toggle('on', id === this.tab);
      b.setAttribute('aria-selected', String(id === this.tab));
      b.tabIndex = id === this.tab ? 0 : -1;
    }
    for (const [id, p] of this.panes) p.classList.toggle('on', id === this.tab);
  }

  private closeMenus(): void {
    this.rail.open(false);
    this.layers.open(false);
    this.toggleSpeedMenu(false);
    this.toggleBackMenu(false);
  }

  /**
   * A press outside an open menu closes it, and on the map it does only that: nothing is dropped on the world by
   * someone who wants a menu gone. Settings stays open beside the map; only where it lies over the map does a
   * press next to it close it.
   */
  private closeMenusOutside(e: Event): void {
    const t = e.target as Element | null;
    if (!t || !t.closest) return;
    let spent = false;
    if (this.rail.isOpen && !t.closest('.rail, .rail-fold')) {
      this.rail.open(false);
      spent = this.tool.id !== 'inspect';
    }
    if (this.layers.isOpen && !t.closest('.map-tr')) {
      this.layers.open(false);
      spent = this.tool.id !== 'inspect';
    }
    if (this.el.speedMenu.classList.contains('show') && !t.closest('.speed')) {
      this.toggleSpeedMenu(false);
      spent = this.tool.id !== 'inspect';
    }
    if (this.el.backMenu.classList.contains('show') && !t.closest('.time-travel')) {
      this.toggleBackMenu(false);
      spent = this.tool.id !== 'inspect';
    }
    if (this.drawer.isOpen && t === this.canvas && mediaMatches(COMPACT_QUERY)) {
      this.showSettings(false);
      spent = true;
    }
    if (spent && t === this.canvas) e.stopPropagation();
  }

  /** Sizes changed (start screen, side panel): resize the canvas now and keep the view centre. */
  private relayout(): void {
    this.resizeView();
    this.hudKey = '';
  }

  /**
   * Match the canvas to its box and keep the view centre. A view that showed the whole map
   * (hiding the side panel, turning a phone) is scaled to show the whole map again instead of
   * leaving it at its old size in an empty field.
   */
  private resizeView(): void {
    if (this.drawer.isOpen) this.shutBehindSettings();
    const cam = this.camera;
    const cx = cam.x;
    const cy = cam.y;
    // no room for a rail beside a narrow map, or one that the side panel makes small: its tools are behind one button
    const fold = mediaMatches(SHEET_QUERY) || (mediaMatches(COMPACT_QUERY) && !this.root.classList.contains('no-side'));
    this.stage.classList.toggle('tools-folded', fold);
    if (!fold) this.rail.open(false);
    const ow = this.viewSize.w || cam.viewW;
    const oh = this.viewSize.h || cam.viewH;
    const sim = this.shownSim;
    const oldFit = Math.min(ow / sim.worldW, oh / sim.worldH);
    const whole = ow > 1 && oh > 1 && cam.targetZoom <= oldFit * 1.05;
    this.renderer.resize();
    cam.setWorld(sim.worldW, sim.worldH); // how far out one can zoom belongs to the size of the window
    cam.x = cx;
    cam.y = cy;
    const nw = cam.viewW;
    const nh = cam.viewH;
    this.viewSize = { w: nw, h: nh };
    if (whole && !this.startOpen && (nw !== ow || nh !== oh)) {
      const newFit = Math.min(nw / sim.worldW, nh / sim.worldH);
      cam.setZoom((cam.targetZoom * newFit) / oldFit, false);
    } else if (!this.startOpen && cam.targetZoom < cam.minZoom) cam.setZoom(cam.minZoom, false); // the window has grown past the view
    this.placeToolPanel();
  }

  /** The map key goes where the options of the tool just taken need its place (a narrow map). */
  private keyOffOptions(): void {
    const o = this.toolPanel.el;
    const k = this.mapKey.panel;
    if (o.offsetWidth && o.offsetLeft + o.offsetWidth > k.offsetLeft - 4 && o.offsetTop + o.offsetHeight > k.offsetTop - 4) this.mapKey.hide();
  }

  /** Tool options sit just right of the tool rail, which wraps into two columns on short maps, or at the edge where it is folded. */
  private placeToolPanel(): void {
    const rail = this.rail.el;
    if (!this.toolsFolded && !rail.offsetWidth) return;
    const x = this.toolsFolded ? 8 : Math.round(rail.offsetLeft + rail.offsetWidth + 8);
    this.stage.style.setProperty('--rail-r', `${x}px`);
    // a tablet held upright with the panel open: no room beside the buttons at the top right, so the options stand below them
    const { mapTr: tr, zoom } = this.el;
    const sheet = mediaMatches(SHEET_QUERY);
    this.optionsLow = !sheet && x + OPTIONS_W > tr.offsetLeft - 6;
    // where they take the place of the button that opens the tools, it comes back when the tool is put away
    this.rail.fold.style.visibility = this.toolsFolded && !sheet && !this.optionsLow && this.toolPanel.el.offsetWidth ? 'hidden' : '';
    const y = tr.offsetTop + tr.offsetHeight + 8;
    this.stage.style.setProperty('--tool-y', this.optionsLow ? `${y}px` : '10px');
    // on a very low map the buttons for zooming reach up to them
    const reach = this.optionsLow && zoom.offsetHeight > 0 && zoom.offsetTop < y + tr.offsetHeight + 8;
    this.stage.style.setProperty('--tool-r', `${reach ? this.stage.clientWidth - zoom.offsetLeft + 8 : 10}px`);
  }
  private optionsLow = false;

  /** Phones and small windows start with the side panel closed, and close it on turning small. */
  private watchCompact(): void {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(COMPACT_QUERY);
    const apply = (): void => {
      const show = mq.matches ? false : store.get('hideSide') !== '1';
      this.root.classList.toggle('no-side', !show);
      if (!show) this.sheet.setFull(false); // (as closing it does: it comes up over half of the map next time)
      this.markSide();
      this.relayout();
    };
    if (mq.matches) apply();
    mq.addEventListener?.('change', apply);
  }

  // ============================================================== canvas input
  private local(e: MouseEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private bindCanvas(top: HTMLElement): void {
    const c = this.canvas;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    // fingers are seen before the control under them: a pinch may start on a button
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) this.root.addEventListener(t, (e) => this.onFinger(e), true);
    document.addEventListener('pointerdown', (e) => this.notePress(e), true);
    for (const t of ['pointerdown', 'pointermove', 'wheel', 'keydown'] as const) window.addEventListener(t, () => this.budget.touched(performance.now()), { capture: true, passive: true });
    for (const t of ['pointerup', 'pointercancel'] as const) document.addEventListener(t, (e) => this.clickBeside(e), true);
    document.addEventListener('click', (e) => this.guardClick(e), true);
    nearestPress();
    document.addEventListener('dblclick', (e) => this.onDoubleClick(e), true);
    // a finger's tap acts on its click, when what it lands on is settled: acting on the lift opened the
    // side panel first, and the click then pressed whatever had come up under the finger
    c.addEventListener('click', () => this.runTap());
    c.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    c.addEventListener('pointermove', (e) => this.onPointerMove(e));
    c.addEventListener('pointerup', (e) => this.onPointerUp(e));
    c.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    c.addEventListener('pointerenter', () => (this.pointer.inside = !this.pinching));
    c.addEventListener('pointerleave', () => {
      this.pointer.inside = false;
      this.view.hoverId = -1;
      this.updateHoverCard();
    });
    // someone who changes the options of a disaster means to use it again: it stays in hand
    for (const t of ['click', 'input'] as const) this.toolPanel.el.addEventListener(t, () => this.keepTool(), true);
    for (const el of [this.stage, top]) {
      el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
      // two fingers here belong to the map: the browser must neither scroll nor zoom the page with them
      el.addEventListener('touchstart', (e) => { if (e.touches.length > 1 && e.cancelable && !this.pageZoomed) e.preventDefault(); }, { passive: false });
      // Safari reports a trackpad pinch as gesture events of its own (and would zoom the page)
      let scale = 1;
      el.addEventListener('gesturestart', (e) => { e.preventDefault(); scale = 1; });
      el.addEventListener('gesturechange', (e) => {
        e.preventDefault();
        const g = e as MouseEvent & { scale: number };
        if (!this.touches.size && g.scale > 0) this.zoomUnder(g, g.scale / scale, false);
        scale = g.scale || 1;
      });
    }
    // a page zoomed for reading (in a panel, Settings or Help) can be zoomed back out from the map as well
    window.visualViewport?.addEventListener('resize', () => this.root.classList.toggle('page-zoomed', this.pageZoomed));
  }

  private get pageZoomed(): boolean {
    return (window.visualViewport?.scale ?? 1) > 1.02;
  }

  private capture(id: number, on = true): void {
    try {
      if (on) this.canvas.setPointerCapture(id);
      else this.canvas.releasePointerCapture(id);
    } catch {
      /* the pointer is already gone */
    }
  }

  // ---- taps and clicks
  /** Every press, before anything else sees it: is it the second of a double-tap, and was it meant for the map? */
  private notePress(e: PointerEvent): void {
    this.runTap(); // a tap whose click has not come yet
    const el = e.target as Element | null;
    const mouse = e.pointerType === 'mouse';
    const second = e.button === 0 && isSecondTap(this.firstTap, e.clientX, e.clientY, e.timeStamp, !mouse);
    this.press = { second, mouse, acted: false, guarded: el !== this.canvas && (second || this.guard.blocks(e.clientX, e.clientY, e.timeStamp, Boolean(el?.closest?.('.side')))) };
    if (e.pointerType !== 'touch') return;
    if (e.isPrimary) this.firstDown = e.timeStamp;
    const on = e.isPrimary || e.timeStamp - this.firstDown <= PINCH_GAP_MS || el?.matches?.('input, select, textarea') ? null : el?.closest?.<HTMLElement>('button, summary, a[href], label');
    this.beside = on ? { id: e.pointerId, t: e.timeStamp, on } : null;
  }

  /**
   * A control pressed while another finger rests on the glass (a thumb that holds the device): browsers make a click only
   * from the first finger, so this one's is made here. Should one come from the browser as well, guardClick drops it.
   */
  private clickBeside(e: PointerEvent): void {
    const b = this.beside;
    if (b?.id !== e.pointerId) return;
    this.beside = null;
    if (e.type !== 'pointerup' || this.pinching || this.rested(e, b.t) || b.on.matches(':disabled') || !b.on.contains(document.elementFromPoint(e.clientX, e.clientY))) return;
    b.on.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: 1, clientX: e.clientX, clientY: e.clientY }));
    this.press.acted = true;
  }

  /** A finger that came down at time `t` and has not moved lifts: has it only rested there? */
  private rested(e: PointerEvent, t: number): boolean {
    return onlyRested(e.timeStamp - t, atEdge(e.clientX, e.clientY, window.innerWidth, window.innerHeight));
  }

  /** A finger pressed the map for longer than a tap and nothing happened: say what a tap does, so that the map does not seem dead. */
  private sayTap(id: ToolId, p: Pt): void {
    if (this.startOpen) return;
    // with a tool for a single creature only where one was meant: a thumb that rests beside them all is no question
    if ((id === 'inspect' || id === 'bless') && !this.welcome.asked(p.x, p.y) && !this.renderer.pickAgents(this.sim, p.x, p.y, TOUCH_REACH).length && !(id === 'inspect' && this.tribeUnder(p.x, p.y, false))) return;
    if (!this.welcome.pressedLong(id)) this.confirm(`That was a long press. ${touchWording(tapText(toolById(id), this.settings))}`);
  }

  /** Act on a finger's tap: on its click, or a moment after the lift when none comes (a long press). */
  private runTap(): void {
    window.clearTimeout(this.tapTimer);
    const t = this.tap;
    this.tap = null;
    if (!t) return;
    this.press.acted = true;
    this.actTap(t);
  }

  private actTap(t: Tap): void {
    const select = this.startOpen || t.tool === 'inspect';
    const closed = this.root.classList.contains('no-side');
    if (t.second && select) {
      // the double-click of a mouse has an event of its own, at the speed chosen in the system settings
      if (!t.mouse) this.doubleTap(t.x, t.y);
    } else {
      this.lastPick.id = -1; // a tap on a tribe's name picks nobody: a second one must not follow whoever was picked before
      if (!this.startOpen) this.clickAt(t.x, t.y, t.shift, t.tool, t.finger ? TOUCH_REACH : PICK_PX);
      this.firstTap = select ? { x: t.px, y: t.py, t: t.t, id: this.startOpen ? -1 : this.lastPick.id } : null;
    }
    this.guard.arm(t.px, t.py, performance.now(), closed && !this.root.classList.contains('no-side'));
  }

  /**
   * The second tap or click on a spot: follow the creature the first one picked, up close (the map may have
   * moved under the finger since, when the side panel opened), or zoom in on the ground there.
   */
  private doubleTap(x: number, y: number): void {
    const id = this.firstTap?.id ?? -1;
    this.firstTap = null;
    if (id === -1) {
      this.stopFollow();
      this.flight = null;
      this.camera.zoomAt(x, y, 2);
    } else if (this.sim.getAgent(id)) {
      this.select(id, true);
      this.follow(id);
      if (this.camera.targetZoom < CLOSE_ZOOM) this.camera.setZoom(CLOSE_ZOOM);
    }
  }

  private onDoubleClick(e: MouseEvent): void {
    const onMap = e.target === this.canvas;
    if (!this.press.mouse || (!onMap && !this.press.guarded)) return; // fingers: actTap
    const p = this.local(e);
    if (onMap && this.minimapWorld(p.x, p.y)) return;
    if (this.startOpen || this.tool.mode === 'select') this.doubleTap(p.x, p.y);
  }

  /** A click on something that a tap on the map has just brought up under the finger was meant for the map. */
  private guardClick(e: MouseEvent): void {
    const el = e.target as Element;
    if (el === this.canvas || !e.detail) return; // detail 0: a key pressed the control
    const { guarded, second, mouse, acted } = this.press;
    // a finger put down on the map keeps its tap there: browsers move the click to a button close by
    if (!guarded && !acted && !this.tap) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!guarded) return this.runTap(); // (does nothing when the tap has acted already)
    const p = this.local(e);
    if (second) {
      if (!mouse) this.doubleTap(p.x, p.y);
    } else if (!el.closest?.('.side') && this.tool.mode === 'click' && !this.startOpen) {
      // quick taps with a tool go on although a notice came up under the finger
      this.actTap({ ...p, px: e.clientX, py: e.clientY, t: e.timeStamp, shift: e.shiftKey, tool: this.tool.id, finger: !mouse, mouse, second: false });
    }
  }

  // ---- one pointer
  private onPointerDown(e: PointerEvent): void {
    if (this.pinching) return;
    const p = this.local(e);
    this.pointer = { x: p.x, y: p.y, inside: true };
    this.pressHoverId = this.view.hoverId;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== this.canvas) document.activeElement.blur();
    if (this.drag) return;
    this.capture(e.pointerId);
    const finger = e.pointerType === 'touch';
    // a finger put on a map that is still gliding stops it, and does nothing else
    const caught = this.glide.fast;
    this.glide.stop();
    const base = { id: e.pointerId, button: e.button, sx: p.x, sy: p.y, lx: p.x, ly: p.y, moved: false, tool: this.tool.id, finger, second: this.press.second, t: e.timeStamp };
    const mm = e.button === 0 ? this.minimapWorld(p.x, p.y) : null;
    if (this.startOpen) {
      this.drag = { kind: 'pan', ...base };
    } else if (mm) {
      this.drag = { kind: 'minimap', ...base };
      this.stopFollow();
      this.flyTo(mm.x, mm.y, false);
    } else if (e.button === 1 || e.button === 2) {
      e.preventDefault();
      this.drag = { kind: 'pan', ...base };
    } else if (e.button === 0) {
      if (this.tool.mode === 'paint') {
        this.drag = { kind: 'paint', ...base };
        this.painted = false;
        const w = this.camera.screenToWorld(p.x, p.y);
        this.painter.press(w.x, w.y);
        // a finger may be the first of a pinch, or a thumb that only rests there: it paints once it moves or has tapped.
        // A tool that keeps adding while it is held still starts after a moment, but not where the hand holds the device
        if (!finger) this.painter.go(performance.now());
        else if (this.tool.fingerHold && !atEdge(e.clientX, e.clientY, window.innerWidth, window.innerHeight)) this.brushTimer = window.setTimeout(() => this.painter.go(performance.now()), BRUSH_WAIT_MS);
      } else if (caught) {
        this.drag = { kind: 'pan', ...base, moved: true };
      } else {
        this.drag = { kind: 'click', ...base };
      }
    }
    this.updateCursor();
  }

  private onPointerMove(e: PointerEvent): void {
    if (this.pinching) return;
    const p = this.local(e);
    this.pointer.x = p.x;
    this.pointer.y = p.y;
    this.pointer.inside = true;
    // the button was released where this page could not see it
    if (this.drag && this.drag.id === e.pointerId && !(e.buttons & BUTTON_BIT[this.drag.button])) this.dropDrag();
    const d = this.drag;
    if (d && d.id === e.pointerId) {
      // a fingertip wobbles more than a mouse: a tap stays a tap within a few more pixels
      if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) > (d.finger ? TOUCH_SLOP : MOUSE_SLOP)) {
        d.moved = true;
        if (d.kind === 'click') {
          d.kind = 'pan';
          this.updateCursor();
        }
      }
      if (d.kind === 'pan') {
        const dx = p.x - d.lx;
        const dy = p.y - d.ly;
        if (dx || dy) {
          this.camera.panBy(dx, dy);
          this.stopFollow();
          this.flight = null;
        }
        if (d.finger) this.glide.track(p.x, p.y, e.timeStamp);
        d.lx = p.x;
        d.ly = p.y;
      } else if (d.kind === 'paint') {
        if (d.moved) this.painter.go(performance.now());
        this.paintTo(d, p);
        d.lx = p.x;
        d.ly = p.y;
      } else if (d.kind === 'minimap') {
        const mm = this.minimapWorld(p.x, p.y);
        if (mm) {
          this.flight = null;
          this.camera.x = mm.x;
          this.camera.y = mm.y;
        }
      }
    }
  }

  private onPointerUp(e: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    this.drag = null;
    this.capture(e.pointerId, false);
    const p = this.local(e);
    const lifted = e.type === 'pointerup'; // not taken over by the browser
    if (d.finger && !d.moved && !this.painter.painting && (d.idle || this.rested(e, d.t))) {
      if (!d.idle) this.press.acted = true; // no click either, for a button close by (`press` is that of the latest finger)
      if (d.kind === 'paint') this.endStroke();
      if (lifted && !d.idle && d.kind !== 'minimap') this.sayTap(d.tool, p);
    } else if (d.kind === 'paint') {
      if (lifted) {
        this.painter.go(performance.now());
        this.paintTo(d, p, true);
      }
      this.endStroke();
      this.guard.arm(e.clientX, e.clientY, performance.now(), false);
    } else if (d.moved) {
      if (d.kind === 'pan' && d.finger && lifted && !this.reduceMotion && e.timeStamp > this.noFlickUntil) {
        this.glide.release(e.timeStamp);
        this.glideView = { x: this.camera.x, y: this.camera.y, zoom: this.camera.targetZoom };
      } else this.glide.stop();
    } else if (lifted && (d.kind === 'click' || (this.startOpen && d.button === 0))) {
      this.tap = { ...p, px: e.clientX, py: e.clientY, t: e.timeStamp, shift: e.shiftKey, tool: d.tool, finger: d.finger, mouse: e.pointerType === 'mouse', second: d.second };
      if (this.tap.mouse) this.runTap();
      else this.tapTimer = window.setTimeout(() => this.runTap(), CLICK_WAIT_MS);
    }
    this.pressHoverId = -1;
    this.updateCursor();
  }

  /** Give up the press, drag or stroke in progress (a second finger landed, the release was lost). */
  private dropDrag(): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.capture(d.id, false);
    this.glide.stop();
    if (d.kind === 'paint') this.endStroke();
    this.pressHoverId = -1;
    this.updateCursor();
  }

  /** Carry the stroke on to p (map px). It stops at the edge of the map and goes on where the pointer comes back. */
  private paintTo(d: DragState, p: Pt, last = false): void {
    const { viewW: w, viewH: h } = this.camera;
    const on = (q: Pt) => q.x >= 0 && q.y >= 0 && q.x <= w && q.y <= h;
    const from = { x: d.lx, y: d.ly };
    const now = performance.now();
    const move = (q: Pt, force: boolean) => {
      const at = this.camera.screenToWorld(q.x, q.y);
      this.painter.move(at.x, at.y, this.settings.radius, now, this.tool.airbrush && !last, force);
    };
    if (on(p)) {
      if (!on(from)) {
        const edge = clipToMap(p, from, w, h);
        const at = this.camera.screenToWorld(edge.x, edge.y);
        this.painter.enter(at.x, at.y, now);
      }
      move(p, last);
    } else if (on(from)) {
      move(clipToMap(from, p, w, h), true);
      this.painter.leave();
    }
  }

  /** The stroke is over: what it changed is said, with Undo at hand. A press that painted nothing leaves no trace. */
  private endStroke(): void {
    window.clearTimeout(this.brushTimer);
    this.painter.end();
    if (this.painted) this.sayDone();
    this.painted = false;
  }

  /** After a flick the map glides on and slows down. Anything else that moves the view ends it. */
  private applyGlide(dt: number): void {
    if (!this.glide.moving) return;
    const cam = this.camera;
    const v = this.glideView;
    if (cam.x !== v.x || cam.y !== v.y || cam.targetZoom !== v.zoom) this.glide.stop();
    const d = this.glide.step(dt);
    if (!d) return;
    cam.panBy(d.x, d.y);
    if (cam.x === v.x && cam.y === v.y) this.glide.stop(); // the edge of the world
    this.glideView = { x: cam.x, y: cam.y, zoom: cam.targetZoom };
  }

  // ---- fingers
  /**
   * Fingers on the map, its buttons and the top bar. A second one turns the gesture into a pinch, wherever they
   * landed: the first finger's tap, pan or brush stroke is dropped and the two zoom and pan the map (only zoom
   * it while the camera follows a creature). When one lifts, the other moves the map on.
   */
  private onFinger(e: PointerEvent): void {
    if (e.pointerType !== 'touch') return;
    const p = this.local(e);
    if (e.type === 'pointerdown') return this.fingerDown(e, p);
    const f = this.touches.get(e.pointerId);
    if (!f) return;
    if (e.type === 'pointermove') {
      if (this.pinching) {
        const [a, b] = this.touches.keys();
        if (e.pointerId === a || e.pointerId === b) {
          const other = this.touches.get(e.pointerId === a ? b : a)!;
          const st = pinchStep(f, other, p, other);
          const cam = this.camera;
          if (this.followId !== -1) cam.zoomAt(cam.viewW / 2, cam.viewH / 2, st.factor, false); // the camera stays with the creature it follows
          else {
            cam.panBy(st.dx, st.dy);
            cam.zoomAt(st.cx, st.cy, st.factor, false);
          }
        }
      }
      f.x = p.x;
      f.y = p.y;
      return;
    }
    this.touches.delete(e.pointerId);
    if (!this.pinching || this.touches.size > 1) return;
    this.pinching = false;
    this.noFlickUntil = e.timeStamp + 150;
    const rest = [...this.touches.values()][0];
    if (e.type === 'pointerup' && f.onMap && rest?.onMap && isPressBeside(f, rest)) {
      // (the browser sends no click for it)
      this.press.acted = true;
      if (this.rested(e, f.t)) this.sayTap(this.tool.id, p);
      else this.actTap({ ...p, px: e.clientX, py: e.clientY, t: e.timeStamp, shift: false, tool: this.tool.id, finger: true, mouse: false, second: this.press.second });
    }
    if (this.followId !== -1) return;
    for (const [id, q] of this.touches) this.drag = { kind: 'pan', id, button: 0, sx: q.x, sy: q.y, lx: q.x, ly: q.y, moved: true, tool: this.tool.id, finger: true, second: false, t: q.t };
    this.updateCursor();
  }

  private fingerDown(e: PointerEvent, p: Pt): void {
    // the first finger of a new gesture: one whose lift was never reported is gone
    if (e.isPrimary) {
      this.touches.clear();
      this.pinching = false;
      if (this.drag?.finger) this.dropDrag();
    } else if (this.drag?.finger) this.drag.idle = true;
    const part = (e.target as Element).closest('.stage, .topbar, .side');
    if (!part) return;
    const onMap = e.target === this.canvas;
    // a thumb resting on a button while it holds the tablet takes no part, nor does a button pressed during a long drag
    const long = (f: Finger) => e.timeStamp - f.t > PINCH_GAP_MS;
    if (onMap) {
      for (const [id, f] of this.touches) if (!f.onMap && long(f)) this.touches.delete(id);
    } else if (!this.pinching && [...this.touches.values()].some(long)) return;
    this.touches.set(e.pointerId, { ...p, sx: p.x, sy: p.y, t: e.timeStamp, onMap, side: part.matches('.side') });
    if (this.touches.size < 2 || [...this.touches.values()].every((f) => f.side)) return;
    // a page zoomed for reading: the browser's own pinch brings it back
    if (this.pageZoomed) return this.dropDrag();
    if (!this.pinching) {
      this.pinching = true;
      this.dropDrag();
      this.flight = null;
      this.glide.stop();
      this.pointer.inside = false;
    }
    for (const id of this.touches.keys()) this.capture(id);
  }

  /** Zoom around the pointer; from the top bar, around the nearest point of the map. */
  private zoomUnder(e: MouseEvent, factor: number, smooth?: boolean): void {
    const p = this.local(e);
    this.camera.zoomAt(p.x, Math.max(0, p.y), factor, smooth);
  }

  private onWheel(e: WheelEvent): void {
    // over a button only a trackpad pinch (a wheel with Ctrl) is for the map: it would zoom the page
    if (e.target !== this.canvas && !e.ctrlKey) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (e.altKey && !this.startOpen) {
      this.setRadius(this.settings.radius * Math.exp(-dy * 0.002));
      return;
    }
    const z = wheelZoom(dy, e.ctrlKey);
    this.zoomUnder(e, z.factor, z.smooth ? undefined : false);
  }

  setRadius(r: number): void {
    setSize(this.tool.id, this.settings, r);
    this.sizedAt = performance.now();
    this.toolPanel.sync();
  }

  private cursorStyle = 'default';

  private updateCursor(): void {
    const d = this.drag;
    let c = 'default';
    if (d && (d.kind === 'pan' || d.kind === 'minimap')) c = 'grabbing';
    else if (this.tool.brush && !this.startOpen) c = 'crosshair';
    this.cursorStyle = c;
    this.canvas.style.cursor = c;
  }

  private onKeyDown(e: KeyboardEvent): void {
    // a control that handled the key itself (event rows, radio chips, tabs, the experiment list) wins
    if (e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    // Tab stays inside a modal dialog: Help over everything, else the start screen
    const modal = this.helpOpen ? (this.el.help.firstElementChild as HTMLElement) : this.startOpen ? this.start.el : null;
    if (modal && trapTab(e, modal)) return;
    // Space and Enter on a control with keyboard focus activate that control, not a global shortcut
    if ((e.key === ' ' || e.key === 'Enter') && !e.ctrlKey && !e.metaKey && ownsActivationKeys(t, e.key)) {
      if (e.repeat) e.preventDefault(); // one press, one click, however long the key is held
      return;
    }
    // arrow keys in a widget that uses them (radio chips, lists, tabs, sliders) must not move the map
    if (/^(Arrow|Page|Home$|End$)/.test(e.key) && ownsArrowKeys(t)) return scrollByKey(e);
    const tag = t?.tagName ?? '';
    const type = tag === 'INPUT' ? (t as HTMLInputElement).type : '';
    const typing = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && type !== 'range' && type !== 'checkbox') || Boolean(t?.isContentEditable);
    // some keyboards type [ and ] with AltGr, which counts as Ctrl and Alt together, or with Alt
    const typed = e.getModifierState('AltGraph') || (e.altKey && !e.ctrlKey && (e.key === '[' || e.key === ']'));
    if ((e.ctrlKey || e.metaKey) && !typed) {
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        if (e.repeat) return;
        if (!this.startOpen) this.save();
        else this.confirm(this.hasRun ? 'Go back to your world first. Then Ctrl+S saves it.' : 'There is no world to save yet. Start an experiment first.');
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault();
        if (!e.repeat) this.openLoadDialog();
      } else if ((e.key === 'z' || e.key === 'Z') && !e.shiftKey && !typing && !this.helpOpen && !this.startOpen) {
        e.preventDefault();
        this.undo();
      }
      return;
    }
    // Escape in a text box reached with the keyboard is a step back like anywhere else; in one that was clicked
    // it only ends the typing, so that the keys are short cuts again
    if (typing && (e.key !== 'Escape' || !keyboardIn(document.body))) {
      if (e.key === 'Escape') t?.blur();
      return;
    }
    if (type === 'range' && e.key.startsWith('Arrow')) return;
    // other combinations with Alt are the browser's: its menus, back and forward
    if (e.altKey && !typed) return;
    if (e.repeat && ONCE_KEYS.test(e.key)) {
      e.preventDefault();
      return;
    }
    if (this.helpOpen) {
      if (e.key === 'Escape' || e.key === 'h' || e.key === 'H' || e.key === '?') {
        this.showHelp(false);
        e.preventDefault();
      } else scrollByKey(e);
      return;
    }
    const k = e.key;
    if (this.startOpen) {
      // only a few keys work on the start screen
      if (k === 'Escape') {
        if (this.hasRun) this.closeStart();
      } else if (k === 'Enter' && !(tag === 'BUTTON') && !ownsActivationKeys(t)) {
        if (this.start.own) this.start.own.click();
        else this.begin();
      }
      else if (k === 'h' || k === 'H' || k === '?') this.showHelp(true);
      else if (k === '+' || k === '=') this.zoomBy(ZOOM_STEP);
      else if (k === '-' || k === '_') this.zoomBy(1 / ZOOM_STEP);
      else if (k === '0') this.fitWorld();
      else return;
      e.preventDefault();
      return;
    }
    let handled = true;
    switch (k) {
      case ' ':
        this.playPause();
        break;
      case '.':
        this.stepOnce();
        this.speaker.say(`Paused, ${this.clockWords(this.sim.tick)}.`, 'play', 350);
        break;
      case '>':
        this.pickSpeed(this.speedIdx + 1);
        break;
      case '<':
        this.pickSpeed(this.speedIdx - 1);
        break;
      case 'f':
      case 'F':
        this.toggleFollow();
        break;
      case 'n':
      case 'N':
        this.endKeyStroke(); // (the map goes somewhere else: a line does not follow it there)
        this.cycleAgent(e.shiftKey ? -1 : 1);
        break;
      case 'Enter':
        // only from the map (or nothing focused): Enter on any other element is that element's business
        if (t && t !== this.canvas && t !== document.body) handled = false;
        else if (e.repeat) break; // held down: a brush paints on by itself, and nothing else repeats
        else if (this.tool.id === 'inspect') this.openSelectedAgent();
        else {
          this.enterAt = e.timeStamp;
          this.useTool(e.shiftKey);
        }
        break;
      case 'Escape':
        if (this.trip && !this.el.backMenu.classList.contains('show')) this.cancelTrip();
        else this.stepBack();
        break;
      case 'v':
      case 'V':
        this.goToTab('stats');
        break;
      case 'c':
      case 'C':
        this.goToTab('inspector');
        break;
      case 't':
      case 'T':
        this.goToTab('tribe');
        break;
      case 'e':
      case 'E':
        this.goToTab('events');
        break;
      case 'm':
      case 'M':
        this.canvas.focus({ preventScroll: true });
        break;
      case 'h':
      case 'H':
      case '?':
        this.showHelp(true);
        break;
      case 'o':
      case 'O': {
        const i = OVERLAYS.findIndex((o) => o.value === this.view.overlay);
        const n = OVERLAYS.length;
        const next = OVERLAYS[(i + (e.shiftKey ? n - 1 : 1)) % n];
        this.setOverlay(next.value);
        this.speaker.say(`Layer: ${next.label}.`, 'layer', 350);
        break;
      }
      case '[':
      case ']':
        this.setRadius(k === '[' ? this.settings.radius / 1.2 : this.settings.radius * 1.2);
        this.speaker.say(`Brush size: ${brushText(this.settings.radius, this.sim.state.world.tileSize)}.`, 'size', 350);
        break;
      case '+':
      case '=':
        this.zoomBy(ZOOM_STEP);
        break;
      case '-':
      case '_':
        this.zoomBy(1 / ZOOM_STEP);
        break;
      case '0':
        this.endKeyStroke();
        this.fitWorld();
        break;
      default:
        // (not between press and release of the mouse: the click belongs to the tool it began with)
        if (k.length === 1 && k >= '1' && k <= '9' && !e.altKey) {
          if (this.drag?.kind !== 'click' && this.drag?.kind !== 'paint') this.pickTool(TOOLS[Number(k) - 1].id);
        }
        else if (PAN_CODES.has(e.code) && !e.altKey) this.panKey(e.code);
        else handled = false;
    }
    // (a control keeps keyboard focus after a shortcut: blurring it would throw a keyboard user back to the start)
    if (handled) e.preventDefault();
  }

  /**
   * Keyboard selection (N, Shift+N): select the living agent nearest the centre of the view, then the next
   * nearest one out from that same point, and so on; Shift+N walks back through the ones already visited.
   * The walk starts again from the current centre when the selection was changed some other way.
   */
  cycleAgent(dir: 1 | -1): void {
    this.way.end();
    if (this.startOpen) return;
    const sim = this.sim;
    let c = this.cycle;
    if (!c || c.pos < 0 || c.seen[c.pos] !== this.view.selectedId) c = this.cycle = { ax: this.camera.x, ay: this.camera.y, seen: [], pos: -1 };
    let p = c.pos + dir;
    while (p >= 0 && p < c.seen.length && !sim.getAgent(c.seen[p])) p += dir;
    if (dir < 0 && p < 0) {
      this.confirm('That was the first creature. Press N for the next one out.', { timeout: 2600 });
      return;
    }
    if (p >= c.seen.length) {
      const seen = new Set(c.seen);
      const pick = (skip: Set<number>) => {
        let best = -1;
        let bestD = Infinity;
        for (const a of sim.state.agents) {
          if (!a.alive || skip.has(a.id)) continue;
          const d = (a.x - c!.ax) ** 2 + (a.y - c!.ay) ** 2;
          if (d < bestD) {
            bestD = d;
            best = a.id;
          }
        }
        return best;
      };
      let id = pick(seen);
      if (id === -1 && seen.size) {
        // every agent visited: start the round again from the nearest
        c.seen = [];
        id = pick(new Set());
      }
      if (id === -1) {
        this.confirm('No creatures are alive.', { timeout: 2600 });
        return;
      }
      c.seen.push(id);
      p = c.seen.length - 1;
    }
    c.pos = p;
    const id = c.seen[p];
    this.select(id, true);
    const a = sim.getAgent(id);
    if (!a) return;
    // bring it into view when it is off screen or under a panel
    const cam = this.camera;
    const s = cam.worldToScreen(a.x, a.y);
    const ins = this.view.insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const m = 48;
    // with a brush in hand, N aims it: the creature comes to the middle of the map, under the circle
    const aims = this.keyAim && this.tool.brush;
    if (aims) this.toolPanel.fold(true); // as with the arrow keys: nothing may cover the circle
    if (aims || s.x < ins.left + m || s.y < ins.top + m || s.x > cam.viewW - ins.right - m || s.y > cam.viewH - ins.bottom - m) this.flyTo(a.x, a.y, false, true);
    // what the keys do with it is said once: whoever goes on from creature to creature knows it
    const keys = this.tool.id === 'bless' ? 'Enter feeds and heals it, Shift and Enter kills it.' : 'Press Enter to open it, F to follow, N for the next creature.';
    const next = aims ? 'The circle is on it.' : this.hinted.has(keys) ? '' : keys;
    if (!aims) this.hinted.add(keys);
    this.speaker.say(`${a.name} selected. ${describeAction(sim, a)} ${next}`.trim(), 'selected');
  }

  /** Enter on the map: show the selected agent in the side panel and move focus there (selects one first if none). */
  private openSelectedAgent(): void {
    if (this.view.selectedId === -1 || !this.sim.getAgent(this.view.selectedId)) {
      this.cycleAgent(1);
      return;
    }
    this.revealSide();
    this.inspector.showSelected(); // the list of creatures may be open
    this.setTab('inspector');
    this.updatePanel('inspector', true);
    this.focusCreature();
  }

  private focusCreature(): void {
    const pane = this.panes.get('inspector')!;
    (pane.querySelector<HTMLElement>('.insp-name') ?? pane).focus({ preventScroll: true });
  }

  // ============================================================== tools with the keyboard
  /** The keyboard aims the tool while the map has keyboard focus or an arrow key moves the map, the mouse as soon as it moves over the map. */
  private bindKeyAim(): void {
    const c = this.canvas;
    c.addEventListener('focus', () => {
      if (!usingPointer()) this.setKeyAim(true);
    });
    c.addEventListener('blur', () => {
      this.endKeyStroke();
      this.describeMap();
    });
    c.addEventListener('pointermove', (e) => {
      const m = this.mouseAt;
      if (m.x === e.clientX && m.y === e.clientY) return;
      this.mouseAt = { x: e.clientX, y: e.clientY };
      this.setKeyAim(false);
    });
    document.addEventListener(
      'pointerdown',
      (e) => {
        this.endKeyStroke();
        // not for a press in the tool's options: the line above them would change its length, and the button
        // would slip away from under the mouse before the click
        if (!this.toolPanel.el.contains(e.target as Node)) this.setKeyAim(false);
      },
      true,
    );
  }

  private setKeyAim(on: boolean): void {
    if (this.keyAim === on) return;
    if (!on) this.endKeyStroke(); // the circle goes to the mouse: a line does not follow it there
    this.keyAim = on;
    this.toolPanel.sync(); // it says how to use the tool with the keys, or with the mouse
  }

  /**
   * A tool chosen with its number key or its button. After a key, the map takes the focus from any other
   * control, so that the arrow keys and Enter use the tool at once; what they do is read out.
   */
  pickTool(id: ToolId): void {
    const a = document.activeElement;
    const inPanel = this.toolPanel.el.contains(a);
    this.setTool(id);
    if (usingPointer()) return;
    if (id !== 'inspect' && !this.pointer.inside) this.setKeyAim(true);
    if (a && a !== document.body && a !== this.canvas && (id !== 'inspect' || inPanel)) this.canvas.focus({ preventScroll: true });
    else this.speaker.say(readyText(this.tool, this.settings), 'tool');
  }

  /** Tell screen readers what the keys do on the map. Not while it has the focus: then a change is spoken, once. */
  describeMap(): void {
    if (document.activeElement !== this.canvas) this.mapKeys.textContent = this.tool.id === 'inspect' ? MAP_KEYS : readyText(this.tool, this.settings);
  }

  /** Where the keyboard aims the tool: the middle of the map. Null while the mouse aims, or the keys are busy elsewhere. */
  private aimPoint(): Pt | null {
    if (!this.keyAim || this.tool.id === 'inspect' || this.startOpen || this.helpOpen || this.drag) return null;
    const a = document.activeElement;
    // in the tool's own settings the circle stays, so that a change of its size can be seen
    if (a && a !== document.body && a !== this.canvas && !this.toolPanel.el.contains(a)) return null;
    return { x: this.camera.viewW / 2, y: this.camera.viewH / 2 };
  }

  /** The creature that Feed and heal acts on from the keyboard: the selected one, else the one nearest the middle of the map. */
  private aimedCreature(): Agent | null {
    if (this.tool.id !== 'bless' || !this.aimPoint()) return null;
    const cam = this.camera;
    const chosen = this.sim.getAgent(this.view.selectedId);
    if (chosen?.alive) return chosen;
    let best: Agent | null = null;
    let bestD = Infinity;
    for (const a of this.sim.state.agents) {
      const dx = Math.abs(a.x - cam.x);
      const dy = Math.abs(a.y - cam.y);
      if (!a.alive || dx * cam.zoom > cam.viewW / 2 || dy * cam.zoom > cam.viewH / 2 || dx * dx + dy * dy >= bestD) continue;
      bestD = dx * dx + dy * dy;
      best = a;
    }
    return best;
  }

  /** Enter on the map: use the tool where its circle shows. A brush paints on until Enter is released. */
  private useTool(shift: boolean): void {
    window.clearTimeout(this.aimTimer);
    if (this.keyStroke && this.painter.painting) return this.endKeyStroke(); // the second Enter ends the line
    this.toolPanel.fold(true);
    this.arrive();
    const p = this.aimPoint() ?? (this.view.brush && this.pointer.inside ? this.pointer : null);
    if (!p) {
      // nobody is aiming (the mouse rests elsewhere): show the circle first, never act in a place nobody saw
      this.setKeyAim(true);
      this.speaker.say(readyText(this.tool, this.settings), 'tool');
    } else if (this.tool.id === 'bless') {
      const a = this.aimedCreature();
      if (!a) {
        this.confirm('No creature is on the map here. Press N to choose one.', { timeout: 3000 });
        return;
      }
      this.enqueue({ kind: shift ? 'killAgent' : 'boostAgent', id: a.id });
      if (shift) this.ripple(a.x, a.y, 14, 'rgba(207,91,69,0.95)');
    } else if (this.tool.mode === 'paint') {
      const w = this.camera.screenToWorld(p.x, p.y);
      this.keyStroke = true;
      this.painted = false;
      this.painter.begin(w.x, w.y, performance.now());
    } else this.clickAt(p.x, p.y, false);
  }

  /** When Enter went down (its time stamp), and which hints of the keys were said already. */
  private enterAt = 0;
  private readonly hinted = new Set<string>();
  private aimTimer = 0;

  /**
   * Enter is released: the brush stops. After a short press a line of ground goes on, so that nobody has to hold two
   * keys at once: the arrow keys draw it, the next Enter ends it and Escape takes it back.
   */
  private releaseEnter(t: number): void {
    if (this.keyStroke && this.tool.id === 'terrain' && this.painter.painting && t - this.enterAt < 400) this.speaker.say('Drawing. The arrow keys draw, Enter ends the line, Escape cancels it.', 'tool');
    else this.endKeyStroke();
  }

  /** Escape while a line is drawn: as if it had not begun. */
  private cancelLine(): void {
    const drawn = this.painted;
    this.keyStroke = this.painted = false;
    this.painter.end();
    if (drawn) this.undo();
  }

  /** The arrow keys rest: half a second later, say who stands in the circle now. */
  private tellAimSoon(): void {
    window.clearTimeout(this.aimTimer);
    if (!this.keyAim || !this.tool.brush) return;
    this.aimTimer = window.setTimeout(() => {
      const b = this.view.brush;
      if (b && b.radius > 0 && !this.keys.size && !this.keyStroke && this.aimPoint() && document.activeElement === this.canvas) this.speaker.say(insideText(this.sim, b.x, b.y, b.radius), 'inside');
    }, 500);
  }

  /** While Enter is held or a line goes on: the brush paints under the circle (the arrow keys move the map under it). */
  private paintByKey(): void {
    const b = this.view.brush;
    if (b) this.painter.move(b.x, b.y, this.settings.radius, performance.now(), this.tool.airbrush);
  }

  private endKeyStroke(): void {
    if (!this.keyStroke) return;
    this.keyStroke = false;
    if (!this.painter.painting) return; // another world or another tool came in between
    this.endStroke();
  }

  /** A key that moves the map goes down: the map moves a little at once, so that taps aim finely. */
  private panKey(code: string): void {
    if (code.startsWith('Arrow') && this.tool.id !== 'inspect') {
      this.setKeyAim(true);
      this.toolPanel.fold(true); // aiming starts: nothing may cover the circle
      if (this.awayTimer) this.putAwayLater(); // the next strike is being aimed
    }
    if (this.keys.has(code)) return;
    window.clearTimeout(this.aimTimer);
    if (!this.keys.size) this.panFrom = performance.now();
    this.keys.add(code);
    this.panByKeys(PAN_TAP, new Set([code]));
  }

  private applyKeyPan(dt: number): void {
    if (!this.keys.size || this.startOpen) {
      this.panHeld = 0;
      return;
    }
    // only the time the key is down: a tap within a slow frame stays a tap, so that it aims finely on any computer
    dt = Math.min(dt, performance.now() - this.panFrom);
    this.panHeld += dt;
    this.panByKeys(((PAN_SLOW + (PAN_FULL - PAN_SLOW) * Math.min(1, this.panHeld / PAN_RAMP_MS)) * dt) / 1000, this.keys);
  }

  /** The map is gliding to a creature that N chose: be there at once, so that the keys aim from it and not from somewhere on the way. */
  private arrive(): void {
    if (!this.flight || !this.keyAim || this.tool.id === 'inspect') return;
    this.camera.x = this.flight.tx;
    this.camera.y = this.flight.ty;
    this.flight = null;
  }

  /** Move the map by `s` CSS px in the direction of the keys `k`. */
  private panByKeys(s: number, k: ReadonlySet<string>): void {
    let x = 0;
    let y = 0;
    if (k.has('KeyA') || k.has('ArrowLeft')) x += 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x -= 1;
    if (k.has('KeyW') || k.has('ArrowUp')) y += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y -= 1;
    if (!x && !y) return;
    this.arrive();
    this.camera.panBy(x * s, y * s);
    this.stopFollow();
    this.flight = null;
  }

  private onResize(): void {
    this.resizeView();
    this.hudKey = '';
    if (this.startOpen) this.fitStart(this.shownSim);
    this.renderSafe(performance.now());
  }

  // ============================================================== frame loop
  private frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    const began = performance.now();
    const passed = this.lastFrame ? Math.max(0, now - this.lastFrame) : 16;
    const dt = Math.min(250, passed);
    this.budget.frame(now, dt, this.restMs, this.stepMs);
    // no frames for a second: the page was hidden, not slow
    if (now - this.lastFrame > 1000) this.perfDirty = true;
    this.lastFrame = now;
    this.applyKeyPan(dt);
    this.applyGlide(dt);
    if (this.drag?.kind === 'paint') this.painter.hold(this.settings.radius, performance.now(), this.tool.airbrush);
    else if (this.keyStroke) this.paintByKey();
    const t = performance.now();
    this.simulate(Math.min(1000, passed)); // (all of a slow frame counts, or the chosen speed is not kept; a page that was hidden does not catch up)
    this.stepMs = performance.now() - t;
    if (this.running) keepReady();
    if (this.startOpen) this.living.frame(this.shownSim, this.start.disasterRate, now, this.reduceMotion || document.hidden);
    else this.living.end();
    this.renderer.motion.pose(this.drawnSim, this.living.sim ? this.living.part : this.tickAcc);
    this.updateCamera(now, dt);
    this.paintNext((!this.startOpen && !this.trip && this.show?.frame(now, this.linkStage)) || null);
    this.updateHover();
    this.updateBrush();
    this.renderSafe(now);
    this.welcome.frame(now);
    this.updateTopbar(now);
    if (this.keyOpen !== this.mapKey.isOpen) {
      this.keyOpen = this.mapKey.isOpen;
      this.toolPanelMoved(); // (at once: what the key would cover moves or waits)
    }
    if (this.panelsStale && now - this.lastPanel >= 120) {
      // an edit applied while paused: redraw the panels at once (forced, as no tick passed), at most ~8 times a second
      this.panelsStale = false;
      this.lastPanel = now;
      this.updatePanels(true);
      this.layoutHud();
    } else if (now - this.lastPanel >= 250) {
      this.lastPanel = now;
      this.updatePanels(false);
      this.layoutHud();
      this.paintMapKey();
    }
    this.frames++;
    if (this.perfDirty) {
      this.perfDirty = false;
      this.frames = 0;
      this.ticksCounted = 0;
      this.lastPerf = now;
    } else if (now - this.lastPerf >= 1000) {
      const span = now - this.lastPerf;
      const tps = (this.ticksCounted * 1000) / span;
      const fps = (this.frames * 1000) / span;
      // CPU-limited = the requested speed is not being met over the last second
      const sp = SPEEDS[this.speedIdx];
      if (this.running && sp > 0 && tps < BASE_TPS * sp * 0.85) this.limitedUntil = now + 1100;
      this.drawer.setPerf(tps, fps, this.running && sp > 0 && now < this.limitedUntil);
      this.frames = 0;
      this.ticksCounted = 0;
      this.lastPerf = now;
      if (this.keepDue(now) && !this.startOpen && !this.drag) this.keepNow();
    }
    this.restMs = performance.now() - began - this.stepMs;
  };

  private simulate(dt: number): void {
    if (this.simError || this.startOpen) {
      this.needsApply = false;
      return;
    }
    if (this.trip) {
      this.rideOn(this.trip);
      return;
    }
    let ticks = 0;
    const t0 = performance.now();
    if (this.running && t0 < this.waitUntil) return;
    // Another tick is run only if it is expected to finish inside the budget. Checking only
    // "budget not yet exceeded" overshoots by up to one tick (several ms at ~1000 agents), which
    // pushes busy frames past the display refresh.
    const fits = () => this.running && performance.now() - t0 + this.tickCost <= this.budget.ms; // (afterStep may stop time)
    try {
      if (this.running) {
        const sp = SPEEDS[this.speedIdx];
        if (this.rushTo) {
          while (this.running && this.sim.tick < this.rushTo && performance.now() - t0 < TRIP_BUDGET_MS) {
            this.stepTimed();
            ticks++;
          }
          if (this.sim.tick >= this.rushTo) this.show?.takeMap(); // he asked to be there, whatever he has looked at on the way
          if (!this.running || this.sim.tick >= this.rushTo) this.endRush();
        } else if (sp === 0) {
          do {
            this.stepTimed();
            ticks++;
          } while (fits());
          this.tickAcc = 1;
        } else {
          const perSec = BASE_TPS * sp;
          this.tickAcc = Math.min(this.tickAcc + (dt / 1000) * perSec, perSec * Math.max(0.25, dt / 1000) + 1);
          let n = Math.floor(this.tickAcc);
          this.tickAcc -= n;
          while (n > 0) {
            this.stepTimed();
            ticks++;
            n--;
            if (n > 0 && !fits()) break; // the ticks that did not fit are dropped, not owed
          }
        }
      } else {
        // paused: whoever was between two places walks on to where they are, and play goes on from there
        this.tickAcc = Math.min(1, this.tickAcc + (dt / 1000) * BASE_TPS * Math.max(1, SPEEDS[this.speedIdx]));
        if (this.needsApply) {
          // the edit takes effect now, and the clock stays where it is
          this.sim.applyPending();
          this.mine.tick(this.sim);
          this.favNews.tick(this.sim, this.notices, performance.now());
          this.goals.tick(this.sim);
          this.renderer.invalidate();
          // the panels refresh on tick changes, and the tick did not change: refresh them for the edit
          this.panelsStale = true;
        }
      }
    } catch (err) {
      this.onSimError(err);
    }
    this.needsApply = false;
    this.ticksCounted += ticks;
  }

  /** One simulation tick and everything that watches it, timed into the smoothed per-tick cost used for frame budgeting. */
  private stepTimed(): void {
    this.renderer.motion.capture(this.sim);
    const t = performance.now();
    this.sim.step();
    this.mine.tick(this.sim);
    this.favNews.tick(this.sim, this.notices, performance.now());
    this.goals.tick(this.sim);
    const ms = performance.now() - t;
    this.tickCost += (Math.min(ms, 50) - this.tickCost) * 0.1;
    this.afterStep();
  }

  private updateCamera(now: number, dt = 1000 / 60): void {
    const cam = this.camera;
    this.moveIn(now);
    if (this.flight) {
      const f = this.flight;
      // (a frame's own time can lie before the click that started the flight: it must not set off backwards)
      const t = Math.max(0, Math.min(1, (now - f.t0) / 420));
      const e = 1 - Math.pow(1 - t, 3);
      const to = f.exact ? { x: f.tx, y: f.ty } : cam.near(f.tx, f.ty);
      cam.x = f.fx + (to.x - f.fx) * e;
      cam.y = f.fy + (to.y - f.fy) * e;
      if (t >= 1) this.flight = null;
    }
    if (this.followId !== -1 && !this.startOpen) {
      const a = this.sim.getAgent(this.followId);
      if (a) {
        // 16% of the gap per 60 Hz frame, at any frame rate (exponential smoothing over dt); instant with reduced motion
        const k = this.reduceMotion ? 1 : 1 - Math.pow(0.84, dt / (1000 / 60));
        const at = this.renderer.motion;
        cam.x += (at.x(a) - cam.x) * k;
        cam.y += (at.y(a) - cam.y) * k;
      } else {
        const id = this.followId;
        const story = creatureStory(this.sim, id);
        // the user did it: the notice about that is on screen, and its Undo must not be pushed away
        const own = Boolean(this.doneToast?.isConnected && story?.how.endsWith(' by you'));
        // (of a favorite its own notice says it, or the label when time stopped for it)
        if (story && !own && !(this.notices && isFavorite(this.sim, id)) && !this.stopped?.text.includes(story.name)) {
          this.confirm(`${this.fate(id)} The camera stopped following.`, { timeout: 9000, ways: () => this.afterDeath(id) });
          this.favNews.said(id);
        }
        this.followId = -1;
        this.updateFollowChip();
      }
    }
  }

  private renderSafe(now: number): void {
    const sp = SPEEDS[this.speedIdx];
    const fast = sp === 0 || sp > NIGHT_MAX_SPEED;
    this.view.steadyLight = this.reduceMotion || fast;
    this.view.daysFlyBy = fast && this.running;
    if (this.view.overlay !== 'none') {
      // on an upright phone the legend is one line, and it makes way for the side panel and for a tool: the map key explains the colors too
      const upright = mediaMatches(UPRIGHT_QUERY);
      this.view.legendLine = upright;
      this.view.showLegend = !upright || (this.tool.id === 'inspect' && this.root.classList.contains('no-side'));
    }
    this.camera.free = this.startOpen;
    try {
      if (this.startOpen) {
        const sv = this.startView as unknown as Record<string, unknown>;
        const v = this.view as unknown as Record<string, unknown>;
        for (const t of VIEW_TOGGLES) if (t.key !== 'showMinimap') sv[t.key] = v[t.key];
        sv.showRelations = v.showRelations;
        sv.steadyLight = true; // its nights pass quickly (preview.ts): they would only flicker
        this.renderer.render(this.drawnSim, this.startView, now);
      } else this.renderer.render(this.sim, this.view, now);
    } catch (err) {
      if (!this.renderErrLogged) {
        this.renderErrLogged = true;
        console.error(err);
        this.toaster.show(errMsg(err), { kind: 'error', title: 'The map could not be drawn.' });
      }
    }
  }

  private updateBrush(): void {
    const t = this.tool;
    const d = this.drag;
    const keys = t.brush ? this.aimPoint() : null;
    const mouse = !this.keyAim && this.pointer.inside; // else nobody points at the map: brushSample
    const onMap = mouse && !(d && (d.kind === 'pan' || d.kind === 'minimap')) && !(!d && this.minimapWorld(this.pointer.x, this.pointer.y));
    const at = keys ?? (this.startOpen || !t.brush || this.helpOpen ? null : onMap ? this.pointer : mouse ? null : this.brushSample());
    if (at) {
      const w = this.camera.screenToWorld(at.x, at.y);
      const b = this.view.brush;
      const color = brushColor(t, this.settings);
      const radius = effectiveRadius(t.id, this.settings); // e.g. meteors are capped: preview what really happens
      if (b) {
        b.x = w.x;
        b.y = w.y;
        b.radius = radius;
        b.color = color;
      } else this.view.brush = { x: w.x, y: w.y, radius, color };
    } else this.view.brush = null;
  }

  /** The brush was used since the tool was picked, and when its size last changed (for brushSample). */
  private aimed = false;
  private sizedAt = -Infinity;

  /**
   * Where to show the circle of a brush while no pointer is on the map: in the middle of the part nothing covers.
   * A finger has nothing to hover with, so it shows from picking the tool to the first touch and while the options
   * are open; with a mouse, while the size is being changed.
   */
  private brushSample(): Pt | null {
    const show = performance.now() - this.sizedAt < 1500 || (isCoarsePointer() && (!this.aimed || !this.toolPanel.folded));
    // (without options on screen one of the four things to try is being done, and marks its place itself)
    if (!show || !this.toolPanel.el.offsetWidth) return null;
    const f = this.freeMap();
    // over the island rather than the empty space around it, where the free part shows enough of both
    const a = this.camera.worldToScreen(0, 0);
    const b = this.camera.worldToScreen(this.sim.worldW, this.sim.worldH);
    const mid = (from: number, to: number, lo: number, hi: number) => (Math.min(to, hi) - Math.max(from, lo) > 24 ? Math.min(to, hi) + Math.max(from, lo) : from + to) / 2;
    return { x: mid(f.x, f.x + f.w, a.x, b.x), y: mid(f.y, f.y + f.h, a.y, b.y) };
  }

  /** The part of the map (px) that is not under the tools, their options or the buttons on its edges. */
  private freeMap(): { x: number; y: number; w: number; h: number } {
    const vw = this.camera.viewW;
    const vh = this.camera.viewH;
    const part = (sel: string) => this.stage.querySelector<HTMLElement>(sel);
    const rail = part('.rail');
    const zoom = part('.zoom');
    const top = part('.map-tr');
    const panel = this.toolPanel.el;
    let x0 = rail?.offsetWidth ? rail.offsetLeft + rail.offsetWidth : 0;
    let y0 = top?.offsetHeight ? top.offsetTop + top.offsetHeight : 0;
    const x1 = vw - (zoom?.offsetWidth ? ZOOM_COL : 0);
    let y1 = vh;
    if (panel.offsetWidth && !this.toolPanel.folded) {
      if (panel.offsetTop > vh / 4) y1 = panel.offsetTop; // a strip along the bottom of a phone
      else x0 = Math.max(x0, panel.offsetLeft + panel.offsetWidth);
    }
    if (x1 - x0 < 80) x0 = 0;
    if (y1 - y0 < 60) y0 = 0;
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  }

  /** Hovered agent: view.hoverId (the renderer rings it) and the hover card. */
  private updateHover(): void {
    const allow = !this.startOpen && this.pointer.inside && !this.drag && (this.tool.mode !== 'paint' || this.tool.id === 'remove') && !this.helpOpen && !this.minimapWorld(this.pointer.x, this.pointer.y);
    const named = allow && this.tool.id === 'inspect' && this.tribeUnder(this.pointer.x, this.pointer.y, false);
    let a = allow && !named ? this.heldHover(this.pointer.x, this.pointer.y) : null;
    if (allow && !named && !a) {
      a = this.renderer.pickAgent(this.sim, this.pointer.x, this.pointer.y);
      this.hoverAt = { x: this.pointer.x, y: this.pointer.y };
    }
    if (!a) a = this.aimedCreature(); // Feed and heal from the keyboard: the creature Enter would heal
    const id = a ? a.id : -1;
    if (id !== this.view.hoverId) {
      this.view.hoverId = id;
      this.updateHoverCard();
    } else if (this.frames % 6 === 0) this.updateHoverCard();
    else this.placeHoverCard();
    const tribe = named || (allow && !a && this.tool.id === 'inspect' && this.tribeUnder(this.pointer.x, this.pointer.y, true));
    this.hoverTribe = tribe ? tribe.id : NONE;
    this.canvas.style.cursor = (a || tribe) && !this.drag && this.tool.mode !== 'paint' ? 'pointer' : this.cursorStyle;
  }

  /** The tribe whose name, camp or legend row is under the pointer. */
  private hoverTribe: TribeId = NONE;

  /** Card near the cursor: the hovered agent (Inspect tool), or the ground under it while a data layer is on. */
  private updateHoverCard(): void {
    const card = this.el.hover;
    const show = !this.startOpen && this.pointer.inside && !this.drag && this.tool.id === 'inspect' && !this.helpOpen && !this.minimapWorld(this.pointer.x, this.pointer.y);
    if (!show) {
      card.classList.remove('show');
      this.hoverKey = '';
      return;
    }
    const sim = this.sim;
    const a = this.view.hoverId !== -1 ? sim.getAgent(this.view.hoverId) : undefined;
    let key = '';
    let build: (() => void) | null = null;
    if (a) {
      const tribe = sim.getTribe(a.tribeId);
      const age = `${ageDays(a.age, sim.config.dayLength)} old`; // as in the Creature tab
      // the same two lines as in the Creature tab
      const { doing, why: said } = nowLines(sim, a);
      const thought = said.length > 80 ? `${said.slice(0, 78).trimEnd()}...` : said;
      // while the creatures are colored by a gene, the hovered one's value of it
      const gi = this.view.overlay === 'gene' ? geneLayerIndex(this.view.geneLayer) : -1;
      const geneLine = gi >= 0 && !isColorMarker(gi) && a.genes ? `${GENE_WORDS[GENES[gi]].name}: ${Math.round((a.genes[gi] ?? 0) * 100)} out of 100` : '';
      key = `a|${a.id}|${doing}|${thought}|${age}|${tribe?.id ?? -1}|${geneLine}`;
      build = () =>
        fill(
          card,
          h('div', { class: 'hc-name' }, h('span', { class: 'hc-dot', style: tribe ? tribeSwatchStyle(tribe.hue) : `background:${lonerColor(a.traits.hue)}` }), a.name),
          h('div', { class: 'hc-sub' }, `${tribe ? tribe.name : 'No tribe'}, ${age}, generation ${a.generation}`),
          h('div', { class: 'hc-doing' }, doing),
          geneLine ? h('div', { class: 'hc-sub' }, geneLine) : null,
          thought ? h('div', { class: 'hc-thought' }, thought) : null,
        );
    } else if (this.hoverTribe !== NONE && sim.getTribe(this.hoverTribe)) {
      const t = sim.getTribe(this.hoverTribe)!;
      let n = 0;
      for (const m of sim.state.agents) if (m.alive && m.tribeId === t.id) n++;
      key = `n|${t.id}|${n}`;
      build = () => fill(card, h('div', { class: 'hc-name' }, h('span', { class: 'hc-dot', style: tribeSwatchStyle(t.hue) }), t.name), h('div', { class: 'hc-sub' }, `${plural(n, 'member')}. Click to read about them.`));
    } else if (this.view.overlay !== 'none') {
      const w = this.camera.screenToWorld(this.pointer.x, this.pointer.y);
      const i = sim.tileIndex(w.x, w.y);
      if (i >= 0) {
        const world = sim.state.world;
        const terr = TERRAIN_INFO[world.terrain[i] as TerrainType];
        const owner = world.territory ? world.territory[i] : -1;
        const tribe = owner >= 0 ? sim.getTribe(owner) : undefined;
        const food = world.food[i];
        const fert = Math.round(world.fertility[i] * 100);
        key = `t|${i}|${food.toFixed(1)}|${fert}|${tribe?.id ?? -1}`;
        build = () =>
          fill(
            card,
            h('div', { class: 'hc-name' }, terr ? terr.name : 'Land'),
            h('div', { class: 'hc-sub' }, `Food ${food.toFixed(1)}, fertility ${fert}%`),
            tribe ? h('div', { class: 'hc-sub' }, `${tribe.name} land`) : null,
          );
      }
    }
    if (!build) {
      card.classList.remove('show');
      this.hoverKey = '';
      return;
    }
    const fresh = key !== this.hoverKey || !card.classList.contains('show');
    if (key !== this.hoverKey) {
      this.hoverKey = key;
      build();
    }
    card.classList.add('show');
    if (fresh) this.hoverSize = { w: card.offsetWidth, h: card.offsetHeight };
    this.placeHoverCard();
  }

  /** Where the four first things to try stand on the map (`y`: their upper edge; none: the lower edge of the map). */
  private hintArea = { x0: 0, x1: 0, y: 0 };
  /** Height (px) of the four buttons at the right, from the bottom of an upright phone's map. */
  private columnH = 0;
  /** Size of the hover card, measured when its content changes (not every frame). */
  private hoverSize = { w: 0, h: 0 };

  private placeHoverCard(): void {
    const card = this.el.hover;
    if (!card.classList.contains('show')) return;
    const vw = this.camera.viewW;
    const vh = this.camera.viewH;
    const w = this.hoverSize.w;
    const hh = this.hoverSize.h;
    let x = this.pointer.x + 16;
    let y = this.pointer.y + 18;
    if (x + w > vw - 8) x = this.pointer.x - w - 12;
    // above the pointer when it would cover the lower edge, or what the four first things to try say
    const box = this.hintArea;
    if (y + hh > (x < box.x1 && x + w > box.x0 ? box.y : vh) - 8) y = this.pointer.y - hh - 12;
    card.style.transform = `translate(${Math.round(Math.max(4, x))}px, ${Math.round(Math.max(4, y))}px)`;
  }

  /** The Map key explains what is on the map now. When the first world is shown it opens by itself, unless it would hide something, and not before the four first things to try are closed. */
  private paintMapKey(): void {
    this.mapKey.closeUp(this.camera.zoom >= DETAIL_ZOOM);
    this.mapKey.follow(this.view.overlay, geneLayerIndex(this.view.geneLayer));
    if (this.keySettled || this.startOpen || this.welcome.isOpen) return;
    this.keySettled = true;
    this.mapKey.settle(() => {
      const { worldW: w, worldH: hh, state } = this.sim;
      this.placeMapKey(this.camera.viewW);
      const r = this.mapKey.panel.getBoundingClientRect();
      const c = this.canvas.getBoundingClientRect();
      const a = this.camera.screenToWorld(r.left - c.left, r.top - c.top);
      const b = this.camera.screenToWorld(r.right - c.left, r.bottom - c.top);
      // the middle half of the island and every creature stay in view
      const middle = a.x < w * 0.75 && b.x > w * 0.25 && a.y < hh * 0.75 && b.y > hh * 0.25;
      return middle || state.agents.some((g) => g.x > a.x && g.x < b.x && g.y > a.y && g.y < b.y);
    });
  }

  /** Room kept at the right of the map: the zoom buttons, or an open list or key that would hide the legend of the layer on the map. */
  private rightInset(): number {
    const leg = this.renderer.legendRect;
    const o = this.canvas.getBoundingClientRect();
    for (const e of leg.visible ? this.stage.querySelectorAll('.layers-menu, .map-key') : []) {
      const r = e.getBoundingClientRect();
      if (r.width > 1 && r.bottom - o.top > leg.y - 6 && r.left - o.left - leg.w - 12 >= 8) return this.camera.viewW - (r.left - o.left);
    }
    return ZOOM_COL;
  }

  /** Boxes (x0, y0, x1, y1 from the map's corner, one after the other) of what lies over the map: controls, open panels, messages. */
  private mapCovers(): number[] {
    const out: number[] = [];
    const o = this.canvas.getBoundingClientRect();
    for (const e of this.stage.querySelectorAll(':scope > :not(canvas, .sr-only, .hover-card, .ripple, .pills, .map-tr, .toasts), .pills > *, .map-tr > *, .toasts > *')) {
      const r = e.getBoundingClientRect();
      // a frame or a drawing laid over all of the map hides nothing
      if (r.width > o.width - 4 && r.height > o.height - 4) continue;
      if (r.width > 1 && r.height > 1) out.push(r.left - o.left - 2, r.top - o.top - 2, r.right - o.left + 2, r.bottom - o.top + 2);
    }
    return out;
  }

  /** Keep the hint box, zoom buttons and tool options clear of the minimap wherever the renderer puts it. */
  private layoutHud(): void {
    const r = this.renderer as unknown as {
      minimapRect?: { x: number; y: number; w: number; h: number; visible: boolean };
      connectionsLegendRect?: { y: number; visible: boolean };
    };
    const rect = r.minimapRect;
    const vw = this.camera.viewW;
    const vh = this.camera.viewH;
    const ties = (this.view as { showConnections?: boolean; showCamps?: boolean }).showConnections !== false || this.view.showCamps;
    const leg = r.connectionsLegendRect;
    // on a phone the legends drawn on the map stay above the folded options of a tool and the status pills
    const upright = mediaMatches(UPRIGHT_QUERY);
    this.sizeMenus();
    // without a minimap the button that shows the whole map tells where on it the view is
    const lost = !rect?.visible && !this.startOpen;
    this.el.zoom.classList.toggle('locate', lost);
    if (lost) this.where.update(this.camera, this.sim.worldW, this.sim.worldH);
    // beside an open panel on a small screen there is no room for the card, and the Overview says the same
    const cramped = mediaMatches(COMPACT_QUERY) && !this.root.classList.contains('no-side');
    this.extinct.update(this.sim, this.tool.id === 'inspect' && !this.startOpen && !cramped && !this.goals.ended);
    // no room for four buttons under those at the top: the one for pictures waits (phone.css)
    const { mapTr: tr, zoom } = this.el;
    const stageH = this.stage.clientHeight;
    if (zoom.offsetHeight && !this.stage.classList.contains('shallow')) this.columnH = stageH - zoom.offsetTop;
    this.stage.classList.toggle('shallow', upright && stageH < tr.offsetTop + tr.offsetHeight + 8 + this.columnH);
    const strip = upright ? this.bottomStack() : 0;
    this.view.insets!.bottom = strip;
    this.view.insets!.right = this.rightInset();
    const keyX = this.placeMapKey(vw);
    this.placeGoal(upright);
    this.placePills(upright);
    this.placeToasts(upright);
    this.view.covers = this.mapCovers();
    // a legend taller than the room kept for it (a future renderer change) lays the panel out again
    const tall = !!rect && !!leg && leg.visible && leg.y < rect.y - LEGEND_ZONE ? Math.round(leg.y) : 0;
    const data = this.renderer.legendRect; // of the data layer
    const keyBox = this.mapKey.panel;
    const layer = `${data.visible ? `${Math.round(data.x)},${data.h}` : ''}|${keyBox.offsetWidth ? `${keyBox.offsetLeft},${keyBox.offsetHeight}` : ''}`;
    const key = rect ? `${rect.visible}|${Math.round(rect.x)}|${Math.round(rect.y)}|${Math.round(rect.w)}|${Math.round(rect.h)}|${vw}|${vh}|${ties}|${tall}|${strip}|${layer}` : `none|${vw}|${vh}|${strip}|${layer}`;
    if (key === this.hudKey) return;
    this.hudKey = key;
    const onLeft = !!rect && rect.visible && rect.x < vw / 2;
    const onRight = rect && rect.visible && rect.x >= vw / 2;
    this.el.zoom.style.right = onRight ? `${Math.round(vw - rect.x + 10)}px` : '';
    // the hint sits right of a minimap on the left, or above it when that leaves too little room
    // for a readable line (a phone, a small window); it never runs under the zoom buttons
    // the tool rail stops above a minimap on the left, wrapping into more columns instead (set
    // in px every time: a percentage max-height left a stale one-column width after a resize)
    const rail = this.rail.el;
    const folded = this.toolsFolded;
    const room = onLeft ? Math.round(rect!.y - rail.offsetTop - 12) : 0;
    rail.style.maxHeight = folded ? '' : `${room >= 140 ? room : Math.max(48, Math.round(vh - rail.offsetTop - 10))}px`;
    this.placeToolPanel();
    // the legend of the connection lines stands at the left edge too: only where the tools leave room for it
    this.view.tiesLegend = !upright && !folded && rail.offsetTop + rail.offsetHeight <= (onLeft ? rect!.y : vh) - LEGEND_ZONE + 8;
    const zoomW = onRight ? 0 : this.el.zoom.offsetWidth + 22;
    let left = onLeft ? Math.round(rect!.x + rect!.w + 12) : 14;
    const above = onLeft && vw - left - zoomW < 260;
    if (above) left = 14;
    const bottom = above ? Math.round(vh - rect!.y + 12) : 14;
    // ... and right of a tool rail that reaches down to it (or would to a longer sentence: its buttons keep their place)
    const hintH = this.el.hint.offsetHeight;
    if (!folded && rail.offsetTop + rail.offsetHeight > vh - bottom - Math.max(hintH, 190)) left = Math.max(left, rail.offsetLeft + rail.offsetWidth + 8);
    this.el.hint.style.left = `${left}px`;
    this.el.hint.style.bottom = above ? `${bottom}px` : '';
    const all = Math.round(vw - left - zoomW - 4);
    // the legend of a data layer stands in the corner at the right, and the hint ends before it. Where that leaves too
    // little for one row of its buttons (a small window), the legend stands above the hint instead; and where it would
    // then stand in the middle of the map or under the buttons at the top (a phone), the hint waits
    const beside = data.visible ? Math.round(data.x) - 12 - left : all;
    const lift = beside < Math.min(all, 380);
    const waits = lift && data.h > (vh < 360 ? vh - 174 : data.x < vw / 2 + 30 ? vh / 2 - 250 : Infinity);
    // an open Map key that reaches down to the hint: the hint ends before it, too, or folds into one line
    const aside = keyBox.offsetTop + keyBox.offsetHeight > vh - bottom - 190 ? Math.min(all, keyX - 12 - left) : all;
    const tight = aside < Math.min(all, vh < 360 ? 420 : 380);
    const hintW = Math.min(lift ? all : Math.min(all, beside), tight ? all : aside);
    this.el.hint.style.maxWidth = `${Math.max(160, Math.min(580, hintW))}px`;
    // short words on its buttons where the full ones do not fit; on a low map with some width (a phone on its side)
    // the buttons stand beside the sentence, not under it
    const flat = vh < 360 && hintW >= 420;
    // with the side panel open on a phone or a tablet one line is left of it; a map too small for it goes without: it
    // would cover whom it talks about (but not when the user asked for it in Help)
    const fold = tight || (mediaMatches(COMPACT_QUERY) && !this.root.classList.contains('no-side'));
    this.el.hint.classList.toggle('fold', fold);
    // (nor is there room for that line between a legend and the status pills on the map above a phone's sheet)
    const crowded = upright && fold && data.visible && vh < tr.offsetTop + tr.offsetHeight + data.h + 84 + 2 * tr.offsetHeight;
    this.el.hint.classList.toggle('squeezed', hintW < 220 || crowded || (!fold && !this.welcome.wanted && ((vh < 360 && !flat) || waits)));
    this.el.hint.classList.toggle('flat', !fold && flat);
    this.el.hint.classList.toggle('narrow', !fold && (flat || hintW < 500));
    this.el.hint.classList.toggle('stack', !fold && (flat || (hintW < 500 && (hintW < 370 || isCoarsePointer()))));
    this.el.hint.classList.toggle('slim', tight && aside < 260);
    // where that line has no room beside the key it stands under it, and on a low map the key has all the room; on an
    // upright phone the key also ends above the status pills
    const under = tight && left + this.el.hint.offsetWidth > keyX - 6 ? bottom + this.el.hint.offsetHeight : 0;
    const roomy = (foot: number) => vh - foot - keyBox.offsetTop > 260;
    if (under && !roomy(under)) this.el.hint.classList.add('squeezed');
    const pillsTop = upright ? strip : 0;
    const foot = [Math.max(under, pillsTop), under].find(roomy) ?? 0;
    this.stage.style.setProperty('--key-foot', `${foot}px`);
    this.stage.style.setProperty('--pills-r', foot < pillsTop && keyX >= 190 && keyX < vw ? `${vw - keyX + 8}px` : '60px');
    const high = this.el.hint.offsetHeight; // in the form it has now
    this.hintArea = { x0: left, x1: high > 0 ? left + this.el.hint.offsetWidth : 0, y: vh - bottom - high };
    // (it does not come down again with a shorter sentence: that would be a constant up and down)
    this.view.insets!.legend = lift && high > 0 ? Math.max(this.view.insets!.legend ?? 0, bottom + high) : 0;
    // notices sit above it
    this.stage.style.setProperty('--hint-top', `${high > 0 ? bottom + high + 10 : 18}px`);
    // the options panel stops above the minimap and the connections legend drawn just above it
    // (read from the style sheet: the panel is often hidden here, with no layout of its own)
    const panel = this.toolPanel.el;
    const ps = getComputedStyle(panel);
    const pLeft = parseFloat(ps.left) || 0;
    const pTop = parseFloat(ps.top) || 0;
    if (onLeft && rect!.x < pLeft + (parseFloat(ps.width) || 0)) {
      const legendTop = !ties ? rect!.y : tall ? Math.min(tall, rect!.y - LEGEND_ZONE) : rect!.y - LEGEND_ZONE;
      // on a short map (a phone on its side) the options matter more than the minimap: they may cover it
      const room = Math.round(legendTop - pTop - 10);
      panel.style.maxHeight = room >= 300 ? `${room}px` : '';
    } else panel.style.maxHeight = '';
  }

  /** The open Map key stands beside the zoom buttons where it reaches down to them and the map has the room. Its left edge (px; closed: none). */
  private placeMapKey(vw: number): number {
    const k = this.mapKey.panel;
    const { zoom } = this.el;
    if (!k.offsetWidth) return Infinity;
    const beside = vw - zoom.offsetLeft + 8;
    const right = zoom.offsetHeight > 0 && k.offsetTop + k.offsetHeight > zoom.offsetTop - 4 && vw - beside - k.offsetWidth >= 8 ? beside : 10;
    this.stage.style.setProperty('--key-r', `${right}px`);
    return vw - right - k.offsetWidth;
  }

  /** The menus end above the bottom edge of what they lie on (the window, the map) and scroll inside when they are longer. */
  private sizeMenus(): void {
    const top = this.stage.offsetTop;
    const tr = this.stage.querySelector<HTMLElement>('.map-tr');
    const menu = Math.max(120, this.root.clientHeight - top - 12);
    const map = Math.max(120, this.stage.clientHeight - (tr ? tr.offsetTop + tr.offsetHeight : 0) - 14);
    const key = `${menu}|${map}`;
    if (key === this.menusKey) return;
    this.menusKey = key;
    this.root.style.setProperty('--menu-h', `${menu}px`);
    this.root.style.setProperty('--map-menu-h', `${map}px`);
  }
  private menusKey = '';

  /** The line about a goal stands at the top of the map like the status pills, which come under it, as notices there do; on an upright phone it has its own row under the buttons. */
  private placeGoal(upright: boolean): void {
    const el = this.goals.map;
    const { mapTr: tr } = this.el;
    const x0 = this.toolsRight() + 8;
    const vw = this.camera.viewW;
    const { ended } = this.goals;
    const keyX = this.keyLeft();
    const x1 = Math.min(tr.offsetLeft - 8, ended ? keyX : Infinity); // (how it ended is taller than the buttons)
    const fits = !upright && x1 - x0 >= 270;
    // under the options of a tool where a narrow map has no room beside them. Open on a low map they leave none under
    // them either, nor does the open map key beside it on a phone: the line waits, for the Overview has it; how the
    // goal ended is told at once, and folds or closes them
    const options = this.toolPanel;
    const low = !fits && options.el.offsetWidth > 0 && !upright && (this.optionsLow || this.pillsRight(tr) - x0 < 200);
    const above = low ? options.el : tr;
    const y = fits ? 10 : above.offsetTop + above.offsetHeight + 6;
    if (el.offsetHeight) this.goalH = el.offsetHeight;
    // (one row lower the tools and their options are still on the left, and on a low map the zoom buttons on the right)
    const { zoom } = this.el;
    const beside = upright && zoom.offsetHeight > 0 && y + this.goalH > zoom.offsetTop - 4;
    const edge = fits ? x1 : upright ? (beside ? zoom.offsetLeft : vw) - 8 : this.pillsRight(tr);
    const left = upright || edge - x0 < 200 ? 8 : x0;
    const right = fits ? edge : Math.min(edge, keyX);
    const over = low && y + this.goalH > this.stage.clientHeight - 8;
    const narrow = right - left < 200;
    if (ended && !this.endTold) { // (once: they can be opened again)
      this.endTold = true;
      if (narrow) this.mapKey.set(false);
      if (over) options.fold(true);
      if (narrow || over) return;
    }
    if (!ended) this.endTold = false;
    el.classList.toggle('waits', over || narrow);
    const st = this.stage.style;
    st.setProperty('--goal-y', `${y}px`);
    st.setProperty('--goal-w', `${right - left}px`);
    const w = el.offsetWidth;
    st.setProperty('--goal-x', `${Math.round(Math.max(left + w / 2, Math.min(right - w / 2, vw / 2)))}px`);
    this.goalFoot = w ? el.offsetTop + el.offsetHeight + 6 : 0;
    st.setProperty('--goal-foot', `${this.goalFoot}px`);
  }
  private goalFoot = 0;
  private goalH = 44;
  private endTold = false;

  /**
   * The status pills stand at the top in the middle of the map, or as near to it as the tools on the left (with
   * their options) and the buttons on the right allow; where they do not fit between those, one row lower. On an
   * upright phone they are at the bottom (style sheet).
   */
  private placePills(upright: boolean): void {
    const shown = ([...this.el.pills.children] as HTMLElement[]).filter((p) => p.offsetWidth);
    const tr = this.stage.querySelector<HTMLElement>('.map-tr');
    const { pills } = this.el;
    const k = this.mapKey.panel;
    const keyX = this.keyLeft();
    const why = this.el.stop.classList.contains('why') && this.el.stop.offsetWidth > 0;
    // why time has just stopped is told at once: options of a tool that leave its label no room fold (once: they can be opened again)
    const options = this.toolPanel.el;
    const open = options.offsetWidth > 0;
    const news = this.stopNews && open && !this.toolPanel.folded;
    this.stopNews = false;
    if (upright && news) return this.toolPanel.fold(true);
    // where the open options or the open map key leave no room for them they wait, and on a low map while it is told
    // how a goal ended (that says why time stands still, and has the button to go on)
    const told = this.goals.ended && this.camera.viewH < 360 && (upright || !why);
    const hide = (on: boolean) => (pills.style.visibility = on ? 'hidden' : '');
    if (!shown.length || !tr) return;
    if (upright) return void hide(told || (k.offsetTop + k.offsetHeight > pills.offsetTop && shown.some((p) => pills.offsetLeft + p.offsetLeft + p.offsetWidth > keyX)));
    const w = shown.reduce((sum, p) => sum + p.offsetWidth + 8, -8);
    let x0 = this.toolsRight() + 8;
    // a label that says why time stopped is taller than the buttons: it stays clear of the map key too, and
    // wraps rather than moving down a row
    const x1 = Math.min(tr.offsetLeft - 8, why ? keyX : Infinity);
    // (the options of a tool in a row of their own under the buttons would lie over such a label)
    const fits = !(why && open && this.optionsLow) && x1 - x0 >= (why ? Math.min(w, 250) : w);
    // a second row has no room beside a tool's options on a narrow map: it stands under them, best while they are one line
    const low = !fits && open && (this.optionsLow || this.pillsRight(tr) - x0 < (this.toolPanel.folded ? 200 : 150));
    if (low) x0 = options.offsetLeft;
    // it ends before the open map key, or comes under it where that leaves too little
    const under = !fits && keyX - x0 < 200 && k.offsetTop + k.offsetHeight + 50 < (this.hintArea.x1 ? this.hintArea.y : this.stage.clientHeight);
    const above = under ? k : low ? options : tr;
    const y = Math.max(this.goalFoot, fits ? 10 : above.offsetTop + above.offsetHeight + 6);
    const right = Math.min(this.pillsRight(tr), fits || under ? Infinity : keyX);
    const waits = low && y + pills.offsetHeight > this.stage.clientHeight; // (until the options fold)
    if (waits && news) return this.toolPanel.fold(true);
    hide(told || waits);
    const room = fits && why ? x1 - x0 : Math.max(100, right - x0);
    // too narrow for words and buttons side by side (Undo takes room as well): the buttons go under the words, as on a phone
    const stacked = why && room < (this.stopped?.undo ? 360 : 290);
    const key = `${w}|${x0}|${x1}|${right}|${this.camera.viewW}|${y}|${stacked}`;
    if (key === this.pillsKey) return;
    this.pillsKey = key;
    this.el.stop.classList.toggle('stacked', stacked);
    const st = this.stage.style;
    const half = Math.min(w, (fits ? x1 : right) - x0) / 2; // (two labels too wide for one row stand below each other)
    st.setProperty('--pills-x', `${Math.round(fits ? Math.max(x0 + half, Math.min(x1 - half, this.camera.viewW / 2)) : right - half)}px`);
    st.setProperty('--pills-y', `${y}px`);
    st.setProperty('--pills-w', `${room}px`);
  }
  private pillsKey = '';
  private stopNews = false;

  /** Left edge (px, with a gap) of the open Map key; closed: none. */
  private keyLeft(): number {
    const k = this.mapKey.panel;
    return k.offsetWidth ? k.offsetLeft - 8 : Infinity;
  }

  /** How far right labels below the buttons on the right may reach: on a low map the column of zoom buttons is beside them. */
  private pillsRight(tr: HTMLElement): number {
    return this.camera.viewH < 360 && this.el.zoom.offsetWidth ? this.el.zoom.offsetLeft - 8 : tr.offsetLeft + tr.offsetWidth;
  }

  /** Right edge (px) of the tools and, while a tool other than Inspect is active, of its options. */
  private toolsRight(): number {
    const panel = this.toolPanel.el;
    const e = panel.offsetWidth && !this.optionsLow ? panel : this.toolsFolded ? this.rail.fold : this.rail.el;
    return e.offsetLeft + e.offsetWidth;
  }

  /** The tools are behind one button: the map is too narrow for a rail beside it. */
  private get toolsFolded(): boolean {
    return this.stage.classList.contains('tools-folded');
  }

  /**
   * Notices stand at the bottom between what is drawn in the corners (minimap, legend, zoom buttons), in the middle
   * where that leaves a readable line. A map too narrow for that, or a phone held upright, has them at the top.
   */
  private placeToasts(upright: boolean): void {
    const { minimapRect: mini, legendRect: legend } = this.renderer;
    const vw = this.camera.viewW;
    const vh = this.camera.viewH;
    const rail = this.rail.el;
    const railR = this.toolsFolded ? 8 : rail.offsetLeft + rail.offsetWidth + 8;
    let l = mini.visible && mini.x < vw / 2 ? mini.x + mini.w + 12 : 14;
    if (rail.offsetTop + rail.offsetHeight > vh - 90) l = Math.max(l, railR);
    const options = this.toolPanel.el; // (they may reach down to the bottom of a low map)
    if (!upright && options.offsetWidth && options.offsetTop + options.offsetHeight > vh - 90) l = Math.max(l, options.offsetLeft + options.offsetWidth + 8);
    let r = legend.visible ? vw - legend.x + 12 : ZOOM_COL + 8;
    const low = !upright && vw - l - r >= 300;
    if (low && vw - 2 * Math.max(l, r) >= 480) l = r = Math.max(l, r);
    if (!low) {
      const beside = upright ? railR : this.toolsRight() + 8;
      l = vw - beside >= 210 ? beside : railR;
      r = vh < 360 ? ZOOM_COL + 8 : 10; // (on a low map the zoom buttons reach up to it)
    }
    const key = `${low}|${Math.round(l)}|${Math.round(r)}`;
    if (key === this.toastsKey) return;
    this.toastsKey = key;
    const e = this.toaster.el;
    e.classList.toggle('high', !low);
    e.style.left = `${Math.round(l)}px`;
    e.style.right = `${Math.round(r)}px`;
  }
  private toastsKey = '';

  /** Height (px) of what stands along the bottom of an upright phone's map: a tool's folded options and the status pills. */
  private bottomStack(): number {
    const panel = this.toolPanel.el;
    const pills = this.el.pills;
    const over = (el: HTMLElement) => (el.offsetHeight ? this.stage.clientHeight - el.offsetTop : 0);
    const shown = [...pills.children].some((p) => (p as HTMLElement).offsetHeight);
    return Math.max(this.toolPanel.folded ? over(panel) : 0, shown ? over(pills) : 0);
  }

  private setText(key: string, value: string): void {
    if (this.text[key] === value) return;
    this.text[key] = value;
    const node = this.el[key];
    if (node) node.textContent = value;
  }

  private updateTopbar(now: number): void {
    const sim = this.sim;
    const env = sim.state.env;
    // the date of the moment the world stands at, as the log dates what is done now (env is that of the tick before)
    const day = dayOfTick(sim, sim.tick);
    const { season, year } = seasonOfDay(sim, day);
    // in parts: where the bar is short of room the year makes way first, then the season
    const clock = [`Day ${fmtInt(day)}`, sim.config.seasons ? `, ${(SEASON_NAMES[season] ?? '').toLowerCase()}` : '', `, year ${year}`];
    if (this.text.clock !== clock.join('')) {
      this.text.clock = clock.join('');
      this.el.clock.replaceChildren(...clock.filter(Boolean).map((t) => h('span', null, t)));
    }
    const night = sim.config.dayNight && env.daylight < 0.4;
    const dayKey = night ? 'moon' : 'sun';
    if (this.text.dayIcon !== dayKey) {
      this.text.dayIcon = dayKey;
      this.el.dayIcon.replaceChildren(icon(dayKey, 17));
      this.el.dayIcon.classList.toggle('night', night);
    }
    if (this.frames % 15 === 0) {
      const clock = this.el.clock.parentElement;
      if (clock) clock.dataset.tip = `Tick ${fmtInt(sim.tick)}. A day is ${fmtInt(sim.config.dayLength)} ticks.`;
    }
    const limited = this.running && SPEEDS[this.speedIdx] !== 0 && now < this.limitedUntil;
    const lk = String(limited);
    if (this.text.limited !== lk) {
      this.text.limited = lk;
      const b = this.el.speedLabel;
      b.classList.toggle('limited', limited);
      b.dataset.tip = limited ? `Your computer cannot keep up with ${SPEED_LABELS[this.speedIdx]}, so the simulation runs as fast as it can.` : 'Speed. Click to pick one.';
    }
  }

  private logPanelErr(err: unknown): void {
    if (this.panelErrLogged) return;
    this.panelErrLogged = true;
    console.error(err);
    this.toaster.show('Part of the side panel cannot be shown. The world itself goes on, and you can save it under Settings.', { kind: 'error', title: 'Something went wrong.', timeout: 12000 });
  }

  private updatePanel(t: Tab, force: boolean): void {
    const sim = this.sim;
    try {
      if (t === 'stats') {
        this.analytics?.update(sim, force);
        this.needs?.update(sim, this.view.selectedId, force);
        this.offerTwin();
        this.twin?.update(sim);
        this.lab?.update(sim, this.unknownScenario ? null : this.scenario);
      }
      else if (t === 'inspector') this.inspector?.update(sim, this.view.selectedId, force);
      else if (t === 'tribe') this.tribePage?.update(sim, this.tribeId);
      else this.eventlog?.update(sim);
    } catch (err) {
      this.logPanelErr(err);
    }
  }

  private updatePanels(force: boolean): void {
    // the top bar's population is written with the panels, at the same tick, so it always matches the
    // Overview ("Now", Key numbers, tribe list), which counts living agents the same way
    let alive = 0;
    for (const a of this.sim.state.agents) if (a.alive) alive++;
    this.setText('pop', plural(alive, 'creature'));
    this.mine.refresh(this.sim);
    this.goals.refresh(this.sim);
    if (force) for (const t of this.panes.keys()) this.updatePanel(t, true);
    else if (!this.startOpen && !this.root.classList.contains('no-side')) this.updatePanel(this.tab, false);
    this.toaster.refresh();
    this.checkEvents();
    this.way.sync();
    this.backButton.sync();
    if (this.drawer.isOpen) this.drawer.sync();
    if (this.history.end) this.updateUndo(); // what is done again can be undone again
    if (this.el.backMenu.classList.contains('show')) this.timePanel.update();
    this.updateHoverCard();
    this.updateFollowChip();
    if (this.tool.id === 'spawn' && ++this.panelTicks % 8 === 0) this.designer.refreshTribes();
  }
}

/** True when the renderer can draw a minimap (detected from its public surface). */
function detectMinimap(r: Renderer): boolean {
  const rec = r as unknown as Record<string, unknown>;
  for (const k of ['minimap', 'drawMinimap', 'renderMinimap', 'minimapHit', 'minimapRect']) if (k in rec && rec[k] !== undefined) return true;
  return false;
}
