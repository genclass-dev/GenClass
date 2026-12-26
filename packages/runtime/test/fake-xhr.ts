// A stand-in for XMLHttpRequest that keeps the browser's rules where they matter to src/observe/xhr.ts, as recorded from
// Chrome: state behind prototype getters, on* accessors, the upload object, the order of events, which of them still come
// when a listener calls abort() or open(), and that a listener added during a dispatch does not run in it.
import type { FakeClock } from "./helpers.js";
interface Reply {
  status?: number;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
  /** Until the headers, and from them to the end (0: all in one task). */
  latency?: number;
  tail?: number;
  /** A network error, before the headers or after them (a stream that breaks off); "stop": the browser gave it up. */
  error?: "before" | "after" | "stop";
}
interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  /** open()'s user, and withCredentials. */
  user?: string | null;
  cookies: boolean;
  t: number;
  x: XMLHttpRequest;
}
export interface Net {
  clock: FakeClock;
  sent: Sent[];
  /** Promise callbacks run between the events of one ending, as in a browser. */
  micro?: boolean;
  on: (r: Sent, n: number) => Reply;
}

export class Progress extends Event {
  loaded: number;
  total: number;
  lengthComputable: boolean;
  constructor(type: string, o: { loaded?: number; total?: number; lengthComputable?: boolean } = {}) {
    super(type);
    this.loaded = o.loaded ?? 0;
    this.total = o.total ?? 0;
    this.lengthComputable = o.lengthComputable ?? false;
  }
}

export const EVENTS = ["readystatechange", "loadstart", "progress", "load", "error", "timeout", "abort", "loadend"];

/**
 * EventTarget by the DOM's rules (Node's runs listeners that were added during the dispatch), with on* attributes as
 * the browser has them: accessors, called at the place they were first set.
 */
export class Target {
  #list: { type: string; fn: unknown; capture: boolean; once: boolean; gone?: boolean }[] = [];
  #on = new Map<string, unknown>();
  addEventListener(type: string, fn: unknown, o?: boolean | AddEventListenerOptions): void {
    const { capture = false, once = false, signal } = typeof o === "object" ? o : { capture: !!o };
    if (!fn || signal?.aborted || this.#list.some((l) => l.type === type && l.fn === fn && l.capture === capture)) return;
    this.#list.push({ type, fn, capture, once });
    signal?.addEventListener("abort", () => this.removeEventListener(type, fn, capture));
  }
  removeEventListener(type: string, fn: unknown, o?: boolean | EventListenerOptions): void {
    const capture = typeof o === "object" ? !!o.capture : !!o;
    const i = this.#list.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
    if (i >= 0) this.#list.splice(i, 1)[0].gone = true;
  }
  dispatchEvent(ev: Event): boolean {
    let stopped = false;
    const put = (k: string, value: unknown) => Object.defineProperty(ev, k, { configurable: true, value });
    put("target", this);
    put("stopImmediatePropagation", () => (stopped = true));
    const list = this.#list.filter((l) => l.type === ev.type);
    for (const l of [...list.filter((x) => x.capture), ...list.filter((x) => !x.capture)]) {
      if (stopped) break;
      if (l.gone) continue;
      if (l.once) this.removeEventListener(l.type, l.fn, l.capture);
      put("currentTarget", this);
      if (typeof l.fn === "function") l.fn.call(this, ev);
      else (l.fn as EventListenerObject).handleEvent(ev);
    }
    put("currentTarget", null);
    return true;
  }
  static handlers(C: { prototype: object }, types: string[]): void {
    const add = Target.prototype.addEventListener; // not one a script puts there later
    for (const t of types)
      Object.defineProperty(C.prototype, `on${t}`, {
        configurable: true,
        enumerable: true,
        get(this: Target) {
          return this.#on.get(t) ?? null;
        },
        set(this: Target, fn: unknown) {
          if (!this.#on.has(t)) add.call(this, t, (e: Event) => (this.#on.get(t) as ((e: Event) => void) | null)?.call(this, e));
          this.#on.set(t, typeof fn === "function" ? fn : null);
        },
      });
  }
}

export function makeXHR(net: Net): typeof XMLHttpRequest {
  class Upload extends Target {
    listened = false;
    override addEventListener(...a: Parameters<Target["addEventListener"]>): void {
      this.listened = true;
      super.addEventListener(...a);
    }
  }
  Target.handlers(Upload, EVENTS.slice(1));
  class FakeXHR extends Target {
    static UNSENT = 0;
    readonly upload = new Upload();
    #rs = 0;
    #sent = false;
    #async = true;
    #reply: Reply | null = null;
    #bytes = 0;
    #req!: Sent;
    #type = "";
    #mime = "";
    #timers: unknown[] = [];
    timeout = 0;
    withCredentials = false;
    get readyState() {
      return this.#rs;
    }
    get status() {
      return this.#reply ? (this.#reply.status ?? 200) : 0;
    }
    get statusText() {
      return this.#reply ? (this.status < 300 ? "OK" : "Nope") : "";
    }
    get responseURL() {
      return this.#reply ? this.#req.url : "";
    }
    get responseType() {
      return this.#type;
    }
    set responseType(v: string) {
      if (this.#rs > 2) throw new Error("InvalidStateError");
      this.#type = v;
    }
    #raw() {
      const b = this.#reply?.body ?? "";
      return (typeof b === "string" ? new TextEncoder().encode(b) : b).slice(0, this.#rs > 2 ? this.#bytes : 0);
    }
    #text(charset = /charset=([\w-]+)/.exec(this.#headers()["content-type"] ?? "")?.[1]) {
      return new TextDecoder(charset).decode(this.#raw());
    }
    get responseText() {
      if (this.#type !== "" && this.#type !== "text") throw new Error("InvalidStateError");
      return this.#text() + this.#mime;
    }
    get responseXML() {
      return null;
    }
    get response() {
      if (this.#type === "" || this.#type === "text") return this.responseText;
      if (this.#rs !== 4 || !this.#reply) return null;
      if (this.#type === "arraybuffer") return this.#raw().buffer;
      if (this.#type === "blob") return new Blob([this.#raw()]);
      try {
        return JSON.parse(this.#text("utf-8")) as unknown;
      } catch {
        return null;
      }
    }
    getResponseHeader(k: string) {
      return (this.#rs > 1 && this.#headers()[k.toLowerCase()]) || null;
    }
    getAllResponseHeaders() {
      return this.#rs > 1 ? Object.entries(this.#headers()).map(([k, v]) => `${k}: ${v}\r\n`).join("") : "";
    }
    #headers(): Record<string, string> {
      return this.#reply ? { "content-type": "application/json", ...this.#reply.headers } : {};
    }
    #stop() {
      for (const t of this.#timers) net.clock.clearTimeout(t);
      this.#timers = [];
      this.#sent = false;
    }
    #fire(type: string, n?: number, to: Target = this, total = n) {
      to.dispatchEvent(type === "readystatechange" ? new Event(type) : new Progress(type, { loaded: n, total, lengthComputable: !!total }));
    }
    open(...args: [method: string, url: string, async?: boolean, user?: string | null, password?: string | null]) {
      const [method, url, async, user] = args;
      const { href } = new URL(url, "http://app.test/"); // throws first
      this.#stop();
      this.#req = { method: method.toUpperCase(), url: href, headers: {}, body: null, user, cookies: false, t: 0, x: this as never };
      this.#async = args.length < 3 || !!async; // an explicit undefined is false
      this.#reply = null;
      this.#bytes = 0;
      const was = this.#rs;
      this.#rs = 1;
      if (was !== 1) this.#fire("readystatechange");
    }
    setRequestHeader(k: string, v: string) {
      if (this.#rs !== 1 || this.#sent) throw new Error("InvalidStateError");
      const h = this.#req.headers;
      h[k.toLowerCase()] = k.toLowerCase() in h ? `${h[k.toLowerCase()]}, ${v}` : v;
    }
    overrideMimeType() {
      this.#mime = " (mime)";
    }
    send(body: unknown = null) {
      if (this.#rs !== 1 || this.#sent) throw new Error("InvalidStateError");
      const me = this.#req;
      me.body = body;
      me.cookies = this.withCredentials;
      me.t = net.clock.now();
      net.sent.push(me);
      const r = net.on(me, net.sent.length);
      const size = typeof r.body === "string" ? new TextEncoder().encode(r.body).length : (r.body?.length ?? 0);
      if (!this.#async) {
        this.#reply = r;
        this.#bytes = size;
        this.#rs = 4;
        for (const t of ["readystatechange", "load", "loadend"]) this.#fire(t, size);
        return;
      }
      this.#sent = true;
      const up = this.upload.listened && body ? String(body).length : 0;
      /** Steps of one task; the app may abort() or open() again in any of them. */
      const steps = (...fs: (() => void)[]) => {
        for (const f of fs) {
          if (this.#req !== me || !this.#sent) return;
          f();
        }
      };
      const later = (ms: number, ...fs: (() => void)[]) => this.#timers.push(net.clock.setTimeout(() => steps(...fs), ms));
      /** The events of an ending; `net.micro`: each after the promise callbacks of the one before. */
      const last = (types: string[], n?: number) => {
        for (const t of types) {
          if (net.micro) net.clock.setTimeout(() => this.#req === me && this.#fire(t, n), 0);
          else this.#fire(t, this.#reply ? n : 0);
        }
      };
      const lost = (type: string) => () => {
        this.#stop();
        this.#reply = null;
        this.#rs = 4;
        this.#fire("readystatechange");
        last([type, "loadend"]);
      };
      steps(() => this.#fire("loadstart"), () => up && this.#fire("loadstart", 0, this.upload, up));
      if (this.#req !== me || !this.#sent) return;
      if (this.timeout) later(this.timeout, lost("timeout"));
      const uploaded = ["progress", "load", "loadend"].map((t) => () => up && this.#fire(t, up, this.upload));
      const headers = () => {
        this.#reply = r;
        this.#rs = 2;
        this.#fire("readystatechange");
      };
      const part = (n: number) => () => {
        this.#bytes = n;
        this.#rs = 3;
        this.#fire("readystatechange");
        steps(() => this.#fire("progress", n));
      };
      const end = () => {
        this.#stop();
        this.#rs = 4;
        this.#fire("readystatechange");
        if (this.#req !== me || this.#rs !== 4) return;
        last(["load", "loadend"], size);
      };
      const at = r.latency ?? 50;
      if (r.error === "before" || r.error === "stop") return later(at, ...uploaded, lost(r.error === "stop" ? "abort" : "error"));
      if (!r.tail && !r.error) return later(at, ...uploaded, headers, ...(size ? [part(size)] : []), end);
      later(at, ...uploaded, headers, part(size >> 1));
      if (r.error) later(at + (r.tail ?? 20), lost("error"));
      else later(at + r.tail!, part(size), end);
    }
    abort() {
      const sent = this.#sent;
      const me = this.#req;
      this.#stop();
      if (sent) {
        this.#reply = null;
        this.#rs = 4;
        for (const t of ["readystatechange", "abort", "loadend"]) this.#fire(t);
      }
      if (this.#req === me && this.#rs === 4) {
        this.#reply = null;
        this.#rs = 0;
      }
    }
  }
  Target.handlers(FakeXHR, EVENTS);
  return FakeXHR as unknown as typeof XMLHttpRequest;
}

