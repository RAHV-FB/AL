import type { Rng } from './rng';

const ONSETS = ['b', 'd', 'f', 'g', 'h', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'z', 'th', 'sh', 'kr', 'br', 'tr', 'dr', 'vy', 'ly', 'qu'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ae', 'ia', 'ou', 'ei', 'y'];
const CODAS = ['', '', '', 'n', 'r', 'l', 's', 'th', 'k', 'm', 'x'];

function syllable(rng: Rng): string {
  return rng.pick(ONSETS) + rng.pick(VOWELS) + rng.pick(CODAS);
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Generated names that read as ordinary English words in a sentence ("She is resting", "The founded a
 * tribe", "Mother of Baby"): pronouns, articles, family words and a few other common words, plus slurs and
 * crude words. Lower case; matched against the whole name.
 */
const BLOCKED_NAMES = new Set([
  // pronouns, articles and other function words
  'he', 'she', 'her', 'him', 'his', 'me', 'my', 'mine', 'thee', 'thou', 'thy', 'thine', 'the', 'them', 'then', 'their', 'they', 'this', 'thus', 'than', 'that', 'there', 'these', 'those',
  'be', 'by', 'so', 'no', 'nor', 'not', 'to', 'do', 'go', 'lo', 'some', 'same', 'none', 'more', 'less', 'here', 'now', 'for', 'from', 'with', 'one', 'nobody',
  // family and role words the UI also uses
  'ma', 'pa', 'mom', 'mum', 'mama', 'papa', 'dada', 'nana', 'baby', 'lady', 'man', 'men', 'son', 'sir', 'kin', 'mother', 'father', 'brother', 'sister', 'home',
  // crude words and slurs
  'sex', 'sexy', 'fuk', 'fux', 'dik', 'dyk', 'dyke', 'kok', 'pis', 'pus', 'rape', 'raper', 'kike', 'paki', 'homo', 'nazi', 'niga', 'nigar', 'nigaer',
]);
/** Blocked word starts (slurs that can be the first syllables of a longer name). */
const BLOCKED_PREFIXES = ['nig', 'retard', 'rape'];

function blocked(lower: string): boolean {
  if (BLOCKED_NAMES.has(lower)) return true;
  for (const p of BLOCKED_PREFIXES) if (lower.startsWith(p)) return true;
  return false;
}

/**
 * Deterministic repair of a blocked name, with no extra random draws (so filtering never shifts the
 * simulation's random sequence): a blocked prefix loses its first letter to a "v" ("Niga" → "Viga"), a
 * blocked word gets an "a" ending, or "ra" after an "a" ("She" → "Shea", "The" → "Thea", "Ma" → "Mara").
 */
export function cleanName(name: string, maxLen = 9): string {
  let s = name.toLowerCase();
  for (let i = 0; i < 4 && blocked(s); i++) {
    if (BLOCKED_PREFIXES.some((p) => s.startsWith(p))) s = 'v' + s.slice(1);
    else if (!s.endsWith('a') && !BLOCKED_NAMES.has(s + 'a') && s.length < maxLen) s += 'a';
    else s = (s + 'ra').slice(0, Math.max(maxLen, 3));
  }
  return cap(s);
}

/** Short pronounceable agent name, e.g. "Kora", "Thesul". Never a common English word (see BLOCKED_NAMES). */
export function agentName(rng: Rng): string {
  const n = rng.chance(0.6) ? 2 : rng.chance(0.7) ? 1 : 3;
  let s = '';
  for (let i = 0; i < n; i++) s += syllable(rng);
  if (s.length > 9) s = s.slice(0, 9);
  return cleanName(s);
}

const TRIBE_SUFFIX = ['folk', 'clan', 'kin', 'ari', 'oth', 'ites', 'een', 'ura', 'ani'];

/** Tribe name, e.g. "Varn-kin", "Thesari". */
export function tribeName(rng: Rng): string {
  const root = cleanName(syllable(rng) + (rng.chance(0.5) ? syllable(rng) : ''), 12);
  const suf = rng.pick(TRIBE_SUFFIX);
  return cleanName(root + (rng.chance(0.5) ? '-' + suf : suf), 20);
}
