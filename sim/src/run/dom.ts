// A tiny DOM: just what the runtime's senses ask a page for (packages/runtime/src/reflex): elements, text nodes,
// attributes, parents, order, isConnected, simple selectors, events that are captured and bubble up to the window, and
// MutationObserver with its records delivered in a microtask. No layout, no styles, no HTML parser.
//
// The page is drawn by run/page.ts, as a framework draws it: a moment after the state changed. While somebody observes,
// that is when it happens; otherwise nobody would notice, and drawing waits until somebody reads (`fresh`). That keeps
// a visit in which nobody looks at the page as fast as one without a page.

type Listener = ((e: Event) => void) | { handleEvent(e: Event): void } | null;
interface Heard {
  type: string;
  fn: Exclude<Listener, null>;
  capture: boolean;
  once: boolean;
  gone?: boolean;
}

export class Listeners {
  private list: Heard[] = [];
  add(type: string, fn: Listener, o?: boolean | AddEventListenerOptions): void {
    if (!fn) return;
    const capture = typeof o === "boolean" ? o : !!o?.capture;
    if (this.list.some((l) => l.type === type && l.fn === fn && l.capture === capture)) return;
    const signal = typeof o === "object" ? o.signal : undefined;
    if (signal?.aborted) return;
    this.list = [...this.list, { type, fn, capture, once: typeof o === "object" && !!o.once }];
    signal?.addEventListener("abort", () => this.remove(type, fn, capture), { once: true });
  }
  remove(type: string, fn: Listener, o?: boolean | EventListenerOptions): void {
    const capture = typeof o === "boolean" ? o : !!o?.capture;
    this.list = this.list.filter((l) => {
      const hit = l.type === type && l.fn === fn && l.capture === capture;
      if (hit) l.gone = true;
      return !hit;
    });
  }
  has(type: string): boolean {
    return this.list.some((l) => l.type === type);
  }
  run(e: Event, on: object, capture: boolean, s: Going, fail: (err: unknown) => void): void {
    for (const l of this.list) {
      if (s.now) return;
      if (l.gone || l.type !== e.type || l.capture !== capture) continue;
      if (l.once) this.remove(l.type, l.fn, l.capture);
      try {
        if (typeof l.fn === "function") l.fn.call(on, e);
        else l.fn.handleEvent(e);
      } catch (err) {
        fail(err);
      }
    }
  }
}

interface Going {
  stop: boolean;
  now: boolean;
}

/** An event of the visitor: trusted, which an event made by code in the page never is. */
export class UserEvent {
  readonly isTrusted = true;
  defaultPrevented = false;
  readonly cancelable = true;
  readonly composed = true;
  [k: string]: unknown;
  constructor(
    readonly type: string,
    readonly bubbles: boolean,
    readonly timeStamp: number,
    more: Record<string, unknown> = {},
  ) {
    Object.assign(this, more);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  /** (until it is on its way: `dispatch` has its own) */
  stopPropagation(): void {}
  stopImmediatePropagation(): void {}
}

/** Something events pass: a node, the document, or the window (whose object is the simulator's global). */
interface Stop {
  on: object;
  heard: Listeners | null;
}

/** Capture down, then bubble up; `at` runs as the target's own listener (the app's handler), and its error comes out. */
export function dispatch(e: Event, path: Stop[], fail: (err: unknown) => void, at?: () => void): boolean {
  const s: Going = { stop: false, now: false };
  const own = (k: string, value: unknown) => Object.defineProperty(e, k, { value, configurable: true, writable: true, enumerable: false });
  own("target", path[0]!.on);
  own("srcElement", path[0]!.on);
  own("composedPath", () => path.map((p) => p.on));
  own("stopPropagation", () => void (s.stop = true));
  own("stopImmediatePropagation", () => void (s.stop = s.now = true));
  const step = (p: Stop, capture: boolean, phase: number) => {
    if (!p.heard) return;
    own("currentTarget", p.on);
    own("eventPhase", phase);
    p.heard.run(e, p.on, capture, s, fail);
  };
  let threw = false;
  let err: unknown;
  for (let i = path.length - 1; i >= 0 && !s.stop; i--) step(path[i]!, true, i ? 1 : 2);
  if (at && !s.stop) {
    own("currentTarget", path[0]!.on);
    try {
      at();
    } catch (x) {
      threw = true;
      err = x;
    }
  }
  if (!s.stop) step(path[0]!, false, 2);
  if (e.bubbles) for (let i = 1; i < path.length && !s.stop; i++) step(path[i]!, false, 3);
  own("currentTarget", null);
  own("eventPhase", 0);
  if (threw) throw err;
  return !e.defaultPrevented;
}

// ------------------------------------------------------------------------------------------------ observers

interface Watch {
  mo: Observer;
  o: MutationObserverInit;
}

export interface Rec {
  type: "childList" | "characterData" | "attributes";
  target: VNode;
  addedNodes: VNode[];
  removedNodes: VNode[];
  previousSibling: VNode | null;
  nextSibling: VNode | null;
  attributeName: string | null;
  attributeNamespace: null;
  oldValue: string | null;
}

interface Observer {
  recs: Rec[];
  nodes: Set<VNode>;
  fn(recs: Rec[], mo: unknown): void;
}

/** The page's MutationObserver class. */
export function observerClass(doc: VDocument): unknown {
  return class MutationObserver implements Observer {
    recs: Rec[] = [];
    nodes = new Set<VNode>();
    constructor(readonly fn: (recs: Rec[], mo: unknown) => void) {}
    observe(node: VNode, o: MutationObserverInit = {}): void {
      doc.fresh();
      const attributes = o.attributes ?? (o.attributeOldValue !== undefined || o.attributeFilter !== undefined);
      const characterData = o.characterData ?? o.characterDataOldValue !== undefined;
      if (!o.childList && !attributes && !characterData) throw new TypeError("Failed to execute 'observe' on 'MutationObserver': nothing to observe");
      const w: Watch = { mo: this, o: { ...o, attributes, characterData } };
      node.watched = [...(node.watched ?? []).filter((x) => x.mo !== this), w];
      this.nodes.add(node);
      doc.observers.add(this);
      if (doc.stale) doc.onWatched?.();
    }
    disconnect(): void {
      for (const n of this.nodes) {
        const rest = (n.watched ?? []).filter((x) => x.mo !== this);
        n.watched = rest.length ? rest : null;
      }
      this.nodes.clear();
      this.recs = [];
      doc.observers.delete(this);
    }
    takeRecords(): Rec[] {
      const r = this.recs;
      this.recs = [];
      return r;
    }
  };
}

// ------------------------------------------------------------------------------------------------ nodes

export abstract class VNode {
  abstract readonly nodeType: number;
  abstract readonly nodeName: string;
  up: VElement | VDocument | null = null;
  heard: Listeners | null = null;
  watched: Watch[] | null = null;
  constructor(readonly ownerDocument: VDocument) {}

  get parentNode(): VElement | VDocument | null {
    this.ownerDocument.fresh();
    return this.up;
  }
  get parentElement(): VElement | null {
    const p = this.parentNode;
    return p instanceof VElement ? p : null;
  }
  get isConnected(): boolean {
    this.ownerDocument.fresh();
    let n: VNode | null = this; // eslint-disable-line @typescript-eslint/no-this-alias
    while (n.up) n = n.up;
    return n === this.ownerDocument;
  }
  private beside(d: number): VNode | null {
    const k = this.parentNode?.kids;
    return k?.[k.indexOf(this) + d] ?? null;
  }
  get nextSibling(): VNode | null {
    return this.beside(1);
  }
  get previousSibling(): VNode | null {
    return this.beside(-1);
  }
  get childNodes(): VNode[] {
    return [];
  }
  get firstChild(): VNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): VNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  hasChildNodes(): boolean {
    return this.childNodes.length > 0;
  }
  abstract get textContent(): string | null;
  getRootNode(): VNode {
    this.ownerDocument.fresh();
    let n: VNode = this; // eslint-disable-line @typescript-eslint/no-this-alias
    while (n.up) n = n.up;
    return n;
  }
  contains(n: VNode | null): boolean {
    for (let x: VNode | null = n; x; x = x.parentNode) if (x === this) return true;
    return false;
  }
  /** 4: `n` comes after this node, 2: before it (16 and 8: inside, around). */
  /** The same tag, attributes and texts, all the way down. */
  isEqualNode(n: VNode | null): boolean {
    if (n === this) return true;
    if (!n || n.nodeType !== this.nodeType || n.nodeName !== this.nodeName) return false;
    if (this instanceof VText) return this.data === (n as VText).data;
    const [a, b] = [this as unknown as VElement, n as VElement];
    const names = a.getAttributeNames();
    if (names.length !== b.getAttributeNames().length || names.some((k) => a.getAttribute(k) !== b.getAttribute(k))) return false;
    const [x, y] = [this.childNodes, n.childNodes];
    return x.length === y.length && x.every((c, i) => c.isEqualNode(y[i]!));
  }
  compareDocumentPosition(n: VNode): number {
    if (n === this) return 0;
    const path = (x: VNode): VNode[] => {
      const p = [x];
      while (p[0]!.parentNode) p.unshift(p[0]!.parentNode);
      return p;
    };
    const a = path(this);
    const b = path(n);
    if (a[0] !== b[0]) return 1;
    let i = 0;
    while (a[i] && a[i] === b[i]) i++;
    if (!a[i]) return 20;
    if (!b[i]) return 10;
    const k = a[i - 1]!.childNodes;
    return k.indexOf(a[i]!) < k.indexOf(b[i]!) ? 4 : 2;
  }
  addEventListener(type: string, fn: Listener, o?: boolean | AddEventListenerOptions): void {
    (this.heard ??= new Listeners()).add(type, fn, o);
  }
  removeEventListener(type: string, fn: Listener, o?: boolean | EventListenerOptions): void {
    this.heard?.remove(type, fn, o);
  }
  dispatchEvent(e: Event): boolean {
    return this.ownerDocument.send(this, e);
  }

  /** Tell the observers of this node and of those around it. */
  protected tell(r: Omit<Rec, "target" | "attributeNamespace">): void {
    const doc = this.ownerDocument;
    if (!doc.observers.size) return;
    let told: Map<Observer, Rec> | null = null;
    for (let n: VNode | null = this; n; n = n.up) { // eslint-disable-line @typescript-eslint/no-this-alias
      for (const { mo, o } of n.watched ?? []) {
        if ((n !== this && !o.subtree) || !o[r.type]) continue;
        if (r.type === "attributes" && o.attributeFilter && !o.attributeFilter.includes(r.attributeName!)) continue;
        const old = r.type === "attributes" ? o.attributeOldValue : r.type === "characterData" ? o.characterDataOldValue : false;
        const seen = (told ??= new Map()).get(mo);
        if (seen) {
          if (old) seen.oldValue = r.oldValue;
          continue;
        }
        const rec: Rec = { ...r, target: this, attributeNamespace: null, oldValue: old ? r.oldValue : null };
        told.set(mo, rec);
        mo.recs.push(rec);
      }
    }
    if (told) doc.tellSoon();
  }
}

export class VText extends VNode {
  readonly nodeType = 3;
  readonly nodeName = "#text";
  constructor(doc: VDocument, public s: string) {
    super(doc);
  }
  get data(): string {
    this.ownerDocument.fresh();
    return this.s;
  }
  set data(v: string) {
    const oldValue = this.s;
    this.s = String(v);
    this.tell({ type: "characterData", addedNodes: [], removedNodes: [], previousSibling: null, nextSibling: null, attributeName: null, oldValue });
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  get length(): number {
    return this.data.length;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
  remove(): void {
    (this.up as VElement | null)?.removeChild(this);
  }
}

class ClassList {
  constructor(private readonly el: VElement) {}
  private get names(): string[] {
    return (this.el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  }
  get length(): number {
    return this.names.length;
  }
  get value(): string {
    return this.el.className;
  }
  contains(c: string): boolean {
    return this.names.includes(c);
  }
  add(...cs: string[]): void {
    this.el.className = [...new Set([...this.names, ...cs])].join(" ");
  }
  remove(...cs: string[]): void {
    this.el.className = this.names.filter((x) => !cs.includes(x)).join(" ");
  }
  toggle(c: string, on = !this.contains(c)): boolean {
    if (on) this.add(c);
    else this.remove(c);
    return on;
  }
  [Symbol.iterator](): IterableIterator<string> {
    return this.names[Symbol.iterator]();
  }
}

const FIELDS = new Set(["input", "textarea", "select"]);

export class VElement extends VNode {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly shadowRoot = null;
  /** Of a video or a sound. */
  paused?: boolean;
  readonly isContentEditable = false;
  kids: VNode[] = [];
  /** What a field holds now; the attribute of the same name is only what it held at first. */
  private held: string | null = null;
  private ticked: boolean | null = null;
  constructor(doc: VDocument, readonly localName: string) {
    super(doc);
    this.tagName = localName.toUpperCase();
    doc.made.add(localName);
  }
  get nodeName(): string {
    return this.tagName;
  }

  // attributes
  getAttribute(k: string): string | null {
    this.ownerDocument.fresh();
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.getAttribute(k) !== null;
  }
  hasAttributes(): boolean {
    this.ownerDocument.fresh();
    return this.attrs.size > 0;
  }
  getAttributeNames(): string[] {
    this.ownerDocument.fresh();
    return [...this.attrs.keys()];
  }
  get attributes(): { name: string; value: string }[] {
    this.ownerDocument.fresh();
    return [...this.attrs].map(([name, value]) => ({ name, value }));
  }
  setAttribute(k: string, v: string): void {
    const oldValue = this.attrs.get(k) ?? null;
    this.attrs.set(k, String(v));
    this.changed(k, oldValue);
  }
  removeAttribute(k: string): void {
    const oldValue = this.attrs.get(k) ?? null;
    if (this.attrs.delete(k)) this.changed(k, oldValue);
  }
  private changed(k: string, oldValue: string | null): void {
    this.tell({ type: "attributes", addedNodes: [], removedNodes: [], previousSibling: null, nextSibling: null, attributeName: k, oldValue });
  }
  get id(): string {
    return this.getAttribute("id") ?? "";
  }
  get className(): string {
    return this.getAttribute("class") ?? "";
  }
  set className(v: string) {
    this.setAttribute("class", v);
  }
  get classList(): ClassList {
    return new ClassList(this);
  }
  get type(): string | undefined {
    return this.getAttribute("type") ?? (this.localName === "input" ? "text" : this.localName === "button" ? "submit" : this.localName === "textarea" ? "textarea" : this.localName === "select" ? "select-one" : undefined);
  }
  get name(): string {
    return this.getAttribute("name") ?? "";
  }
  get disabled(): boolean {
    return this.hasAttribute("disabled");
  }
  get hidden(): boolean {
    return this.hasAttribute("hidden");
  }
  get open(): boolean {
    return this.hasAttribute("open");
  }
  get value(): string | undefined {
    if (!FIELDS.has(this.localName) && this.localName !== "button") return undefined;
    this.ownerDocument.fresh();
    return this.held ?? this.attrs.get("value") ?? "";
  }
  set value(v: string | undefined) {
    this.held = String(v ?? "");
  }
  get checked(): boolean | undefined {
    if (this.localName !== "input") return undefined;
    return this.ticked ?? this.hasAttribute("checked");
  }
  set checked(v: boolean | undefined) {
    this.ticked = !!v;
  }
  get form(): VElement | null {
    return this.closest("form");
  }

  /** Where a control is (run/page.ts); nothing else has a place. */
  spot: { x: number; y: number } | null = null;
  getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; width: number; height: number } {
    const { x, y } = this.spot ?? { x: 0, y: 0 };
    const [w, h] = this.spot ? [60, 20] : [0, 0];
    return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2, width: w, height: h };
  }

  // the tree
  override get childNodes(): VNode[] {
    this.ownerDocument.fresh();
    return this.kids;
  }
  get children(): VElement[] {
    return this.childNodes.filter((n): n is VElement => n instanceof VElement);
  }
  get childElementCount(): number {
    return this.children.length;
  }
  get firstElementChild(): VElement | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): VElement | null {
    return this.children.at(-1) ?? null;
  }
  get nextElementSibling(): VElement | null {
    let n = this.nextSibling;
    while (n && !(n instanceof VElement)) n = n.nextSibling;
    return n as VElement | null;
  }
  get previousElementSibling(): VElement | null {
    let n = this.previousSibling;
    while (n && !(n instanceof VElement)) n = n.previousSibling;
    return n as VElement | null;
  }
  override get textContent(): string {
    this.ownerDocument.fresh();
    let s = "";
    for (const k of this.kids) s += k instanceof VText ? k.s : (k as VElement).textContent;
    return s;
  }
  override set textContent(v: string) {
    this.replaceChildren(...(v === "" ? [] : [new VText(this.ownerDocument, v)]));
  }
  get innerText(): string {
    return this.textContent;
  }
  /** Put `add` where `cut` nodes from `at` on are, in one record, as the DOM does. */
  splice(at: number, cut: number, ...add: VNode[]): void {
    const gone = this.kids.splice(at, cut, ...add);
    for (const n of gone) n.up = null;
    for (const n of add) n.up = this;
    if (gone.length || add.length)
      this.tell({ type: "childList", addedNodes: add, removedNodes: gone, previousSibling: this.kids[at - 1] ?? null, nextSibling: this.kids[at + add.length] ?? null, attributeName: null, oldValue: null });
    if (gone.length) this.ownerDocument.left(gone);
  }
  insertBefore<T extends VNode>(n: T, before: VNode | null): T {
    if (n.up) (n.up as VElement).removeChild(n);
    this.splice(before ? this.kids.indexOf(before) : this.kids.length, 0, n);
    return n;
  }
  appendChild<T extends VNode>(n: T): T {
    return this.insertBefore(n, null);
  }
  append(...ns: (VNode | string)[]): void {
    for (const n of ns) this.appendChild(typeof n === "string" ? new VText(this.ownerDocument, n) : n);
  }
  removeChild<T extends VNode>(n: T): T {
    const i = this.kids.indexOf(n);
    if (i < 0) throw new Error("NotFoundError: not a child of this node");
    this.splice(i, 1);
    return n;
  }
  replaceChildren(...ns: VNode[]): void {
    this.splice(0, this.kids.length, ...ns);
  }
  replaceWith(n: VNode): void {
    const p = this.up as VElement | null;
    if (p) p.splice(p.kids.indexOf(this), 1, n);
  }
  remove(): void {
    (this.up as VElement | null)?.removeChild(this);
  }

  // selectors
  matches(sel: string): boolean {
    return parse(sel).some((s) => fits(this, s, s.length - 1));
  }
  closest(sel: string): VElement | null {
    for (let e: VElement | null = this; e; e = e.parentElement) if (e.matches(sel)) return e; // eslint-disable-line @typescript-eslint/no-this-alias
    return null;
  }
  querySelectorAll(sel: string): VElement[] {
    this.ownerDocument.fresh();
    return find(this, sel, false);
  }
  querySelector(sel: string): VElement | null {
    this.ownerDocument.fresh();
    return find(this, sel, true)[0] ?? null;
  }
  getElementsByTagName(tag: string): VElement[] {
    return this.querySelectorAll(tag);
  }

  focus(): void {
    this.ownerDocument.focused = this;
  }
  blur(): void {
    if (this.ownerDocument.focused === this) this.ownerDocument.focused = null;
  }
}

/** The document: the root of the tree, the end of every event's way but for the window. */
export class VDocument extends VNode {
  readonly nodeType = 9;
  readonly nodeName = "#document";
  readonly readyState = "complete";
  visibilityState = "visible";
  hidden = false;
  readonly documentElement: VElement;
  readonly head: VElement;
  readonly body: VElement;
  readonly kids: VNode[] = [];
  readonly window = new Listeners();
  /** The simulator's global: what a window listener sees as `this` and as the last thing on an event's way. */
  global: object = {};
  readonly made = new Set<string>();
  readonly observers = new Set<Observer>();
  focused: VElement | null = null;
  /** The app's state changed since the page was drawn. */
  stale = false;
  /** Draws it when its time has come (run/page.ts); `watched`: somebody began to observe, so it must not wait for a reader. */
  draw: (() => void) | null = null;
  onWatched: (() => void) | null = null;
  onError: (e: unknown) => void = () => undefined;
  private telling = false;

  constructor(public title: string) {
    super(null as unknown as VDocument);
    (this as { ownerDocument: VDocument }).ownerDocument = this;
    this.documentElement = new VElement(this, "html");
    this.head = new VElement(this, "head");
    this.body = new VElement(this, "body");
    this.kids.push(this.documentElement);
    this.documentElement.up = this;
    this.documentElement.append(this.head, this.body);
  }

  /** Draw what is due, before anything of the page is read. */
  fresh(): void {
    if (this.stale) this.draw?.();
  }
  tellSoon(): void {
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => {
      this.telling = false;
      for (const mo of [...this.observers]) {
        const recs = mo.recs;
        if (!recs.length) continue;
        mo.recs = [];
        try {
          mo.fn.call(mo, recs, mo);
        } catch (e) {
          this.onError(e);
        }
      }
    });
  }
  /** Nodes that left the page: what had the focus loses it. */
  left(gone: VNode[]): void {
    for (let n: VNode | null = this.focused; n; n = n.up) if (gone.includes(n)) this.focused = null;
  }
  /** Send an event down to `node` and back up; `at`: the app's own handler there. */
  send(node: VNode, e: Event, at?: () => void): boolean {
    const path: Stop[] = [];
    for (let n: VNode | null = node; n; n = n.up) path.push({ on: n, heard: n.heard });
    if (path.at(-1)!.on === this && e.type !== "load") path.push({ on: this.global, heard: this.window });
    return dispatch(e, path, this.onError, at);
  }
  /** Does anything on the page listen to this kind of event, but for elements themselves? */
  hears(type: string): boolean {
    return this.window.has(type) || !!this.heard?.has(type);
  }

  override get childNodes(): VNode[] {
    return this.kids;
  }
  override get textContent(): null {
    return null;
  }
  get defaultView(): object {
    return this.global;
  }
  get activeElement(): VElement {
    this.fresh();
    return this.focused ?? this.body;
  }
  hasFocus(): boolean {
    return !this.hidden;
  }
  createElement(tag: string): VElement {
    return new VElement(this, tag.toLowerCase());
  }
  createTextNode(s: string): VText {
    return new VText(this, s);
  }
  getElementById(id: string): VElement | null {
    return this.querySelectorAll("*").find((e) => e.attrs.get("id") === id) ?? null;
  }
  querySelectorAll(sel: string): VElement[] {
    this.fresh();
    return [...(this.documentElement.matches(sel) ? [this.documentElement] : []), ...find(this.documentElement, sel, false)];
  }
  querySelector(sel: string): VElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getElementsByTagName(tag: string): VElement[] {
    return this.querySelectorAll(tag);
  }
  createTreeWalker(root: VNode, show = 0xffffffff, filter?: ((n: VNode) => number) | { acceptNode(n: VNode): number } | null): Walker {
    this.fresh();
    return new Walker(root, show, filter ? (typeof filter === "function" ? filter : (n) => filter.acceptNode(n)) : null);
  }
}

class Walker {
  currentNode: VNode;
  /** Where the walk is: every parent on the way down, and the place in it. */
  private at: { kids: VNode[]; i: number }[] = [];
  constructor(
    readonly root: VNode,
    readonly whatToShow: number,
    private readonly ok: ((n: VNode) => number) | null,
  ) {
    this.currentNode = root;
    this.at.push({ kids: root.childNodes, i: -1 });
  }
  nextNode(): VNode | null {
    while (this.at.length) {
      const top = this.at[this.at.length - 1]!;
      const n = top.kids[++top.i];
      if (!n) {
        this.at.pop();
        continue;
      }
      const shown = this.whatToShow & (1 << (n.nodeType - 1));
      const say = shown && this.ok ? this.ok(n) : 1; // 1 accept, 2 leave out with all in it, 3 leave out
      if (say !== 2 && n instanceof VElement && n.kids.length) this.at.push({ kids: n.kids, i: -1 });
      if (shown && say === 1) return (this.currentNode = n);
    }
    return null;
  }
}

// ------------------------------------------------------------------------------------------------ selectors

type Test = (e: VElement) => boolean;
interface Part {
  tests: Test[];
  tag?: string;
  /** A direct child of the part before (">"), not just somewhere in it. */
  child: boolean;
}
const parsed = new Map<string, Part[][]>();
const TOKEN = /^(?:\s*(>)\s*|(\s+)|(\*)|([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*)?\]|:(not|is|where)\(([^)]*)\)|:(checked|disabled|enabled))/;

/** Lists of tag, #id, .class, [attribute] and :not() with " " and ">" between them. Anything else throws. */
function parse(sel: string): Part[][] {
  let out = parsed.get(sel);
  if (out) return out;
  out = [];
  for (const one of sel.trim().split(/\s*,\s*(?![^([]*[)\]])/)) {
    const parts: Part[] = [{ tests: [], child: false }];
    let s = one;
    while (s) {
      const m = TOKEN.exec(s);
      if (!m) throw new SyntaxError(`selector not modelled: ${sel}`);
      s = s.slice(m[0].length);
      const p = parts[parts.length - 1]!;
      const [, child, space, any, tag, id, cls, name, op, v1, v2, v3, fn, arg, state] = m;
      if (child || space) parts.push({ tests: [], child: !!child });
      else if (tag) (p.tag = tag.toLowerCase()), p.tests.push((e) => e.localName === p.tag);
      else if (id) p.tests.push((e) => e.attrs.get("id") === id);
      else if (cls) p.tests.push((e) => (e.attrs.get("class") ?? "").split(/\s+/).includes(cls));
      else if (fn) {
        const inner = parse(arg!);
        const hit = (e: VElement) => inner.some((x) => fits(e, x, x.length - 1));
        p.tests.push(fn === "not" ? (e) => !hit(e) : hit);
      } else if (state) p.tests.push((e) => (state === "checked" ? !!e.checked : e.attrs.has("disabled") === (state === "disabled")));
      else if (name) {
        const v = v1 ?? v2 ?? v3 ?? "";
        p.tests.push((e) => {
          const a = e.attrs.get(name);
          if (a === undefined || !op) return a !== undefined;
          return op === "=" ? a === v : op === "~=" ? a.split(/\s+/).includes(v) : op === "^=" ? a.startsWith(v) : op === "$=" ? a.endsWith(v) : op === "*=" ? a.includes(v) : a === v || a.startsWith(`${v}-`);
        });
      } else if (!any) throw new SyntaxError(`selector not modelled: ${sel}`);
    }
    out.push(parts);
  }
  parsed.set(sel, out);
  return out;
}

function fits(e: VElement, s: Part[], i: number): boolean {
  if (!s[i]!.tests.every((t) => t(e))) return false;
  if (i === 0) return true;
  for (let p = e.up; p instanceof VElement; p = p.up) {
    if (fits(p, s, i - 1)) return true;
    if (s[i]!.child) return false;
  }
  return false;
}

function find(root: VElement, sel: string, first: boolean): VElement[] {
  const made = root.ownerDocument.made;
  // (no element of such a name was ever made: nothing to look through)
  const list = parse(sel).filter((s) => s.every((p) => !p.tag || made.has(p.tag)));
  const out: VElement[] = [];
  if (!list.length) return out;
  const all = sel === "*";
  const walk = (e: VElement): boolean => {
    for (const k of e.kids) {
      if (!(k instanceof VElement)) continue;
      if (all || list.some((s) => fits(k, s, s.length - 1))) {
        out.push(k);
        if (first) return true;
      }
      if (k.kids.length && walk(k)) return true;
    }
    return false;
  };
  walk(root);
  return out;
}
