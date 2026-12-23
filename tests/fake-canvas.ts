/**
 * A canvas for tests of the renderer in node. It draws nothing: it counts what it is told to draw, remembers
 * the colors of flat fills and keeps the last pixels put on it.
 */
export interface FakeContext {
  /** Calls so far, of any kind. */
  ops: number;
  /** Fill colors of the fillRect calls so far. */
  fills: string[];
  /** Pixels of the last putImageData. */
  image: Uint8ClampedArray | null;
}

export class FakeCanvas {
  width = 300;
  height = 150;
  readonly context: FakeContext;
  constructor(
    readonly cssW = 0,
    readonly cssH = 0,
  ) {
    const state: Record<string, unknown> = {
      canvas: this,
      ops: 0,
      fills: [],
      image: null,
      fillStyle: '#000',
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        (state.ops as number)++;
        state.image = img.data.slice();
      },
      fillRect: () => {
        (state.ops as number)++;
        (state.fills as string[]).push(String(state.fillStyle));
      },
      measureText: (t: string) => ({ width: t.length * 6 }),
      setTransform: (a: number | object, b: number, c: number, d: number, e: number, f: number) => void (state.at = typeof a === 'object' ? a : { a, b, c, d, e, f }),
      getTransform: () => state.at ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    };
    this.context = new Proxy(state, {
      get: (t, k: string) => (k in t ? t[k] : () => void (t.ops as number)++),
    }) as unknown as FakeContext;
  }
  getContext(): FakeContext {
    return this.context;
  }
  getBoundingClientRect(): { x: number; y: number; left: number; top: number; width: number; height: number } {
    return { x: 0, y: 0, left: 0, top: 0, width: this.cssW, height: this.cssH };
  }
}

/** Put `document`, `window` and `Path2D` in place. Returns every canvas made since, for the ones a test wants to look at. */
export function fakeDom(): FakeCanvas[] {
  const made: FakeCanvas[] = [];
  const g = globalThis as Record<string, unknown>;
  g.document = {
    createElement: () => {
      const c = new FakeCanvas();
      made.push(c);
      return c;
    },
  };
  g.window = { devicePixelRatio: 1 };
  g.Path2D = class {
    moveTo(): void {}
    lineTo(): void {}
    arc(): void {}
    rect(): void {}
    closePath(): void {}
    quadraticCurveTo(): void {}
    bezierCurveTo(): void {}
    ellipse(): void {}
    addPath(): void {}
  };
  return made;
}
