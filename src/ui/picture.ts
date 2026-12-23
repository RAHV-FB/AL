/**
 * Charts as a picture for a report or a slide (OWNER: Charts): drawn anew at 1,200 units wide and more pixels, dark
 * on white so that it prints, each chart under its whole title with its legend and the key to its marks, and the
 * run it comes from on top. The colors are the screen's, moved to steps that hold on white paper and stay apart
 * for color-blind readers (checked in pairs as they stand next to each other).
 */
import { fontOf, markPath, type AxisMark, type ChartTheme } from './charts';
import { MARK_KINDS, markWord } from './marks';

export interface LegendItem {
  name: string;
  color: string;
  value?: string;
  /** The line is drawn with these dashes. */
  dash?: readonly number[];
  /** It stands for a line, not for an area. */
  line?: boolean;
}

export interface PictureChart {
  chart: { drawInto(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, th: ChartTheme): boolean; marksShown(): readonly AxisMark[] };
  title: string;
  /** How to read it: what is counted, and what the numbers in the legend are. */
  note?: string;
  legend?: readonly LegendItem[];
}

const WIDTH = 1200;
const PAD = 44;
const SCALE = 1.9;
/** Phones refuse larger images. */
const MAX_PIXELS = 16e6;

/** A chart's own color on white paper. */
const INK: Record<string, string> = {
  '#8fb573': '#2f6b22',
  '#5e8c4a': '#2f6b22',
  '#d6a648': '#c98a10',
  '#cf5b45': '#dd6a4e',
  '#6f9fc2': '#4f93cf',
  '#c8b48a': '#d8c391',
  '#a5694f': '#7a4632',
  '#8b98a3': '#6b7885',
  '#6b675d': '#8d887c',
  '#b9d79f': '#5f9e3f',
  '#d4604a': '#8c2410',
  '#bcd8a3': '#a9cf8f',
};

function rgbOf(color: string): [number, number, number] {
  const m = /^rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)/.exec(color);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const h = color.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const luminance = (c: readonly number[]): number => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The color for white paper: the palette's by table, a tribe's own darkened until it stands out. */
export function inkOf(color: string): string {
  const known = INK[color.toLowerCase()];
  if (known) return known;
  let c: number[] = rgbOf(color);
  while (luminance(c) > 0.45) c = c.map((v) => v * 0.94);
  return `rgb(${c.map(Math.round).join(',')})`;
}

const PAPER: ChartTheme = {
  panel: '#ffffff',
  text: '#1d1c19',
  muted: '#4f4c45',
  grid: '#e3e0d7',
  axis: '#8f8a7f',
  accent: INK['#8fb573'],
  mark: '#5f5b52',
  mine: '#a86f00',
  font: fontOf(SCALE),
  scale: SCALE,
  ink: inkOf,
  ramp: ['#ffffff', '#e2ecd6', '#b5cf9d', '#7bab5a', '#3b7827', '#1b4512'],
};
const font = (px: number, weight = 400): string => `${weight} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, sans-serif`;

/** Words into lines that fit; a title is never cut. */
export function wrapText(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * One picture of these charts. `title`: the large line on top; `about`: the run, in sentences. Null without charts;
 * a chart that has nothing to show says so.
 */
export function chartsPicture(title: string, about: string, charts: readonly PictureChart[]): Promise<Blob | null> {
  const out = document.createElement('canvas');
  const ctx = out.getContext('2d');
  if (!ctx || !charts.length) return Promise.resolve(null);
  const inner = WIDTH - 2 * PAD;
  const single = charts.length === 1;
  const plotH = single ? 560 : 400;

  /** Put everything in its place from the top; without `draw` only to learn the height. */
  const layout = (draw: boolean): number => {
    let y = PAD;
    const text = (s: string, px: number, weight: number, color: string, gap: number): void => {
      ctx.font = font(px, weight);
      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (const l of wrapText(s, inner, (t) => ctx.measureText(t).width)) {
        if (draw) ctx.fillText(l, PAD, y);
        y += Math.round(px * 1.35);
      }
      y += gap;
    };
    /** Things in a row that goes on in the next line when it is full. */
    const row = (items: { w: number; draw(x: number): void }[]): void => {
      let x = PAD;
      for (const it of items) {
        if (x > PAD && x + it.w > PAD + inner) {
          x = PAD;
          y += 30;
        }
        if (draw) it.draw(x);
        x += it.w + 26;
      }
      if (items.length) y += 34;
    };
    text(title, 32, 600, PAPER.text, 2);
    text(about, 20, 400, PAPER.muted, single ? 4 : 22);
    for (const c of charts) {
      if (!single) text(c.title, 25, 600, PAPER.text, 2);
      if (c.note) text(c.note, 20, 400, PAPER.muted, 0);
      y += single ? 18 : 6;
      ctx.font = font(20);
      row(
        (c.legend ?? []).map((l) => {
          const words = l.value === undefined ? l.name : `${l.name} ${l.value}`;
          const sw = l.line ? 44 : 18;
          return {
            w: sw + 9 + ctx.measureText(words).width,
            draw(x: number) {
              ctx.fillStyle = ctx.strokeStyle = inkOf(l.color);
              if (l.line) {
                ctx.lineWidth = 4;
                ctx.setLineDash((l.dash ?? []).map((v) => v * SCALE));
                ctx.beginPath();
                ctx.moveTo(x, y + 12);
                ctx.lineTo(x + sw, y + 12);
                ctx.stroke();
                ctx.setLineDash([]);
              } else ctx.fillRect(x, y + 3, sw, 18);
              ctx.fillStyle = PAPER.text;
              ctx.fillText(words, x + sw + 9, y);
            },
          };
        }),
      );
      if (draw) c.chart.drawInto(ctx, PAD, y, inner, plotH, PAPER);
      y += plotH + 14;
      ctx.font = font(18);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const marks = c.chart.marksShown();
      row(
        MARK_KINDS.filter((k) => marks.some((m) => m.kind === k)).map((k) => ({
          w: 26 + ctx.measureText(markWord(k, marks)).width,
          draw(x: number) {
            ctx.save();
            ctx.translate(x, y + 2);
            ctx.scale(1.7, 1.7);
            ctx.fillStyle = k === 'you' ? PAPER.mine : PAPER.mark;
            ctx.fill(markPath(k), 'evenodd');
            ctx.restore();
            ctx.fillStyle = PAPER.muted;
            ctx.fillText(markWord(k, marks), x + 26, y);
          },
        })),
      );
      y += single ? 0 : 26;
    }
    return y + PAD - (single ? 14 : 30);
  };

  const height = layout(false);
  const ratio = Math.min(2, Math.max(1, Math.sqrt(MAX_PIXELS / (WIDTH * height))));
  out.width = Math.round(WIDTH * ratio);
  out.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = PAPER.panel;
  ctx.fillRect(0, 0, WIDTH, height);
  layout(true);
  return new Promise((resolve) => out.toBlob((b) => resolve(b), 'image/png'));
}
