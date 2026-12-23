/** A page just good enough for the cards of the interface: elements with children, text, attributes and listeners. */
import { vi } from 'vitest';

export class El {
  children: El[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, ((e: unknown) => void)[]>();
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  className = '';
  selected = false;
  disabled = false;
  open = false;
  private text = '';
  private own: string | undefined;

  constructor(
    readonly tag: string,
    text = '',
  ) {
    this.text = text;
  }

  readonly classList = {
    add: (...c: string[]): void => void (this.className = [...new Set([...this.className.split(' '), ...c])].join(' ').trim()),
    remove: (...c: string[]): void => void (this.className = this.className.split(' ').filter((x) => !c.includes(x)).join(' ')),
    contains: (c: string): boolean => this.className.split(' ').includes(c),
    toggle: (c: string, on = !this.className.split(' ').includes(c)): void => (on ? this.classList.add(c) : this.classList.remove(c)),
  };

  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.children = [];
    this.text = v;
  }
  set innerHTML(_: string) {
    this.children = [new El('svg')];
  }
  get firstElementChild(): El | null {
    return this.children.find((c) => c.tag !== '#text') ?? null;
  }
  /** Of a list: the chosen entry, the first one while nothing was chosen. */
  get value(): string {
    if (this.own !== undefined || this.tag !== 'select') return this.own ?? '';
    return (this.children.find((c) => c.selected) ?? this.children[0])?.value ?? '';
  }
  set value(v: string) {
    this.own = v;
  }
  append(...n: (El | string)[]): void {
    for (const c of n) this.children.push(typeof c === 'string' ? new El('#text', c) : c);
  }
  replaceChildren(...n: (El | string)[]): void {
    this.textContent = '';
    this.append(...n);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(kind: string, f: (e: unknown) => void): void {
    this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), f]);
  }
  querySelector(): null {
    return null;
  }
  focus(): void {}

  /** This element and everything inside it. */
  all(): El[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  /** Press the button with this text. */
  press(text: string): void {
    const b = this.all().find((e) => e.tag === 'button' && e.textContent === text);
    if (!b) throw new Error(`no button "${text}" in: ${this.textContent}`);
    for (const f of b.listeners.get('click') ?? []) f({ target: b, preventDefault() {}, stopPropagation() {} });
  }
}

export function fakePage(): void {
  const media = () => ({ matches: false, addEventListener() {} });
  const document = { createElement: (tag: string) => new El(tag), createTextNode: (t: string) => new El('#text', t), documentElement: new El('html'), activeElement: null, addEventListener() {} };
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { document, matchMedia: media, devicePixelRatio: 1, addEventListener() {} });
  vi.stubGlobal('matchMedia', media);
  vi.stubGlobal('navigator', { hardwareConcurrency: 2 }); // one background thread
}
