/**
 * American spelling in everything users read: no string in src/ holds a British one. Comments and names in the code
 * are free. Names of tribes and people are made up, so they are left out where they contain one ("Harbourfolk").
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const BRITISH =
  /\b(?:\w*colour\w*|favour\w*|behaviour\w*|neighbour\w*|harbour(?!folk)\w*|honour\w*|labour\w*|rumour\w*|vapour\w*|armour\w*|centre\w*|metres?|litres?|grey\w*|travell\w+|levell\w+|labell(?!edby)\w+|cancell(?:ed|ing)|fuell\w+|modell\w+|signall\w+|quarrell\w+|\w+(?:is|ys)(?:e[ds]?|ing|ation)(?<=(?:organ|recogn|real|colon|special|general|stabil|social|minim|maxim|normal|summar|emphas|character|fertil|util|anal|paral|initial|custom|optim|priorit|visual)(?:is|ys)\w+)|programme|defence|offence|licence|judgement|whilst|amongst|towards)\b/i;

/** The string literals and template texts of a source file: no comments, no code. */
function strings(src: string): string[] {
  const out: string[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) out.push(n.text);
    ts.forEachChild(n, walk);
  };
  walk(ts.createSourceFile('x.ts', src, ts.ScriptTarget.Latest));
  return out;
}

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.ts$/.test(f) ? [join(dir, f)] : []));

describe('spelling', () => {
  it('finds a British spelling in a string and leaves comments, code and American ones alone', () => {
    expect(strings("const colour = 'the centre'; // grey\n/* behaviour */ f(`${colour} neighbours`)").filter((s) => BRITISH.test(s))).toEqual(['the centre', ' neighbours']);
    for (const s of ['color', 'center', 'gray', 'traveled', 'leveling', 'organized', 'realize', 'exercise', 'raised', 'promise', 'advertise', 'paradise', 'rise', 'wise', 'noise']) expect(BRITISH.test(s), s).toBe(false);
    for (const s of ['coloured', 'greyish', 'organised', 'levelling off', 'analyse', 'Socialising', 'realises', 'towards']) expect(BRITISH.test(s), s).toBe(true);
  });

  it('everything users read is American', () => {
    const found = files('src').flatMap((f) => strings(readFileSync(f, 'utf8')).filter((s) => BRITISH.test(s)).map((s) => `${f}: ${BRITISH.exec(s)![0]} in "${s.slice(0, 80)}"`));
    expect(found).toEqual([]);
  });
});
