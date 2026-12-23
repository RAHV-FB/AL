// OWNER: saving and replay. The one notice about a world that was just opened: first that it worked, then in plain
// words what was damaged in the file and has been put right. No DOM in here, so it is tested in Node.
import { SAVE_VERSION } from '../sim/constants';

/** The loader names damaged values by field ("agent.food: repaired 3 invalid values"); these are the parts they belong to, in the order they are named. */
const PARTS: readonly (readonly [RegExp, string])[] = [
  [/^(agent|relationship|nextAgentId)\b/, 'creatures'],
  [/^(tribe|diplomacy|nextTribeId)\b/, 'tribes'],
  [/^(lineage|favorites)\b/, 'family records'],
  [/^world\b/, 'the land'],
  [/^(env|tick)\b/, 'the clock and the weather'],
  [/^stats\b/, 'the charts'],
  [/^(events|nextEventId|told)\b/, 'the event list'],
  [/^(disasters|scheduled|epidemic|nextDisasterId)\b/, 'disasters'],
  [/^(intervention|interventionLog|pendingReplay|pendingQueue|openStroke|startConfig|startVersion)\b/, 'the record of what you did'],
  [/^config\b/, 'the settings'],
];
const OTHER = 'other details';
const FIELD_NOTE = /^([\w.]+)[^:]*: repaired \d+ invalid values?$/;

const list = (words: string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/** What the loader had to repair (its warnings), in at most a few plain sentences; empty when nothing was damaged. */
export function repairWords(warnings: readonly string[]): string {
  if (!warnings.length) return '';
  const parts = new Set<string>();
  const sentences: string[] = [];
  for (const w of warnings) {
    const field = FIELD_NOTE.exec(w)?.[1];
    if (field === undefined) sentences.push(w);
    else parts.add(PARTS.find(([re]) => re.test(field))?.[1] ?? OTHER);
  }
  const named = [...PARTS.map(([, name]) => name), OTHER].filter((name) => parts.has(name));
  const first = named.length ? `Some of it was damaged and has been repaired: ${list(named)}.` : 'Some of it was damaged and has been repaired.';
  const more = sentences.length - 2;
  return [first, ...sentences.slice(0, 2), ...(more > 0 ? [`${more} more ${more === 1 ? 'repair was' : 'repairs were'} needed.`] : [])].join(' ');
}

/**
 * What to say after "Loaded ..." or "Welcome back ...", which stand first; empty when all is as it was. `version` is
 * the one the file was written with.
 */
export function openedWords(warnings: readonly string[], version: number | undefined): string {
  const older = version !== undefined && version < SAVE_VERSION ? 'It was made with an older version of the app, so from here on it follows the newer rules.' : '';
  return [repairWords(warnings), older].filter(Boolean).join(' ');
}
