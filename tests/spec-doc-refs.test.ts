/**
 * Code references in docs/REQUIREMENTS.md stay valid. The document cites code as a file plus the names of
 * the symbols in it, never as line numbers (those drift with every edit):
 *
 *   `brain.ts` (`think`; food and danger memory: `rememberFood`, `dangerAt`)
 *   (`simulation.ts`, `applyRecorded`)
 *
 * Every cited source file must exist, and every identifier in backticks inside the parentheses that
 * follow a file (or that share the parentheses with it) must be declared in that file: a function,
 * class, const, type, method, property, import, or a quoted id such as a preset's `'two-civs'`.
 * Other backticked text (`getContext('2d')`, `base: './'`) is not checked.
 */
import { describe, expect, it } from 'vitest';

interface FsLike {
  readFileSync(path: URL, encoding: 'utf8'): string;
  existsSync(path: URL): boolean;
  readdirSync(path: URL, options: { recursive: true }): string[];
}
const FS_MODULE = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS_MODULE)) as FsLike;
const ROOT = new URL('../', import.meta.url);
const read = (rel: string): string => fs.readFileSync(new URL(rel, ROOT), 'utf8');
const exists = (rel: string): boolean => fs.existsSync(new URL(rel, ROOT));

const DOC = 'docs/REQUIREMENTS.md';
const SOURCE_FILE = /^[\w./-]+\.(?:ts|mjs|css|html)$/;
const IDENT = /^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|[a-z]+(?:-[a-z]+)+)$/;
const SRC_FILES = fs
  .readdirSync(new URL('src/', ROOT), { recursive: true })
  .map((f) => `src/${String(f).replace(/\\/g, '/')}`);

/** Repository path of a cited file: as written, under src/, or by a unique path suffix inside src/. */
function resolveFile(cited: string): string | null {
  if (exists(cited)) return cited;
  if (exists(`src/${cited}`)) return `src/${cited}`;
  const hits = SRC_FILES.filter((f) => f.endsWith(`/${cited}`));
  return hits.length === 1 ? hits[0] : null;
}

const esc = (s: string) => s.replace(/[$]/g, '\\$');

/** Whether `name` is declared in `src` (see the header for what counts). */
function declares(src: string, name: string): boolean {
  if (/^[a-z]+(?:-[a-z]+)+$/.test(name)) return src.includes(`'${name}'`);
  const n = esc(name.split('.').pop()!);
  return [
    new RegExp(`\\b(?:function\\*?|class|interface|type|enum|const|let|var)\\s+${n}\\b`),
    new RegExp(`^\\s*(?:(?:export|static|private|public|protected|readonly|async|override|get|set)\\s+)*${n}\\s*(?:<[^>]*>)?\\s*[(=:]`, 'm'),
    new RegExp(`^import\\b[^;]*\\b${n}\\b`, 'm'),
    new RegExp(`'${n}'`),
  ].some((re) => re.test(src));
}

interface Ref {
  line: number;
  file: string;
  symbol: string;
}

/**
 * Walks one line: backticked code and plain text alternate. A file followed by "(" owns that parenthesised
 * group; a file inside a group owns the rest of the group. Identifiers are attributed to the innermost owner.
 */
function refsOfLine(text: string, line: number): { refs: Ref[]; files: string[]; lineRefs: string[] } {
  const refs: Ref[] = [];
  const files: string[] = [];
  const lineRefs: string[] = [];
  const stack: (string | null)[] = [];
  let pending: string | null = null;
  text.split('`').forEach((part, i) => {
    if (i % 2 === 0) {
      for (const ch of part) {
        if (ch === '(') {
          stack.push(pending);
          pending = null;
        } else if (ch === ')') stack.pop();
        else if (ch !== ' ') pending = null;
      }
      return;
    }
    if (/^[\w./-]*\.(?:ts|mjs|css|html|json):\d/.test(part) || /^:\d/.test(part)) {
      lineRefs.push(part);
      return;
    }
    if (SOURCE_FILE.test(part)) {
      files.push(part);
      pending = part;
      if (stack.length) stack[stack.length - 1] = part;
      return;
    }
    pending = null;
    if (!IDENT.test(part)) return;
    for (let k = stack.length - 1; k >= 0; k--) {
      const owner = stack[k];
      if (owner) {
        refs.push({ line, file: owner, symbol: part });
        break;
      }
    }
  });
  return { refs, files, lineRefs };
}

describe('docs/REQUIREMENTS.md code references', () => {
  const lines = read(DOC).split('\n');
  const all = lines.map((t, i) => refsOfLine(t, i + 1));

  it('cite files and symbols, not line numbers', () => {
    const bad = all.flatMap((r, i) => r.lineRefs.map((x) => `line ${i + 1}: \`${x}\``));
    expect(bad, 'cite `file.ts` (`symbol`) instead of a line number').toEqual([]);
  });

  it('cite source files that exist', () => {
    const files = all.flatMap((r, i) => r.files.map((f) => ({ f, line: i + 1 })));
    expect(files.length).toBeGreaterThan(50);
    // build output (dist/) exists only after a build, and CI runs the tests on a fresh checkout
    const missing = files.filter(({ f }) => !f.startsWith('dist/') && resolveFile(f) === null).map(({ f, line }) => `line ${line}: ${f}`);
    expect(missing).toEqual([]);
  });

  it('cite symbols that are declared in the cited file', () => {
    const refs = all.flatMap((r) => r.refs);
    expect(refs.length).toBeGreaterThan(80);
    const cache = new Map<string, string>();
    const missing: string[] = [];
    for (const r of refs) {
      const path = resolveFile(r.file);
      if (!path) continue; // reported by the previous test
      if (!cache.has(path)) cache.set(path, read(path));
      if (!declares(cache.get(path)!, r.symbol)) missing.push(`line ${r.line}: \`${r.symbol}\` is not declared in ${path}`);
    }
    expect(missing, 'rename the reference in docs/REQUIREMENTS.md to match the code').toEqual([]);
  });

  it('the checker itself: attribution and declaration rules', () => {
    const { refs } = refsOfLine("`a.ts` (`foo`, `getContext('2d')`: x; `bar`); `b.ts` (`baz`) and `qux` (`c.ts`, `quux`)", 1);
    expect(refs.map((r) => `${r.file}:${r.symbol}`)).toEqual(['a.ts:foo', 'a.ts:bar', 'b.ts:baz', 'c.ts:quux']);
    const src = "import { viteSingleFile } from 'x';\nexport function think() {}\n  private frame = (now: number) => {};\n  static create(o) {}\n  id: 'two-civs',\n";
    for (const s of ['viteSingleFile', 'think', 'frame', 'Simulation.create', 'two-civs']) expect(declares(src, s), s).toBe(true);
    for (const s of ['thinkHard', 'missing', 'three-civs']) expect(declares(src, s), s).toBe(false);
  });
});
