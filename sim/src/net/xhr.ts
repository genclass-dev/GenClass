// XMLHttpRequest over the virtual network, as axios, jQuery and older code use it. Everything an app reads is a getter of
// the prototype and `on*` handlers are accessors there, as in a browser: the runtime changes the prototype and tells by
// own properties whether a script did. The class is made anew for each run, for that reason.

import type { VirtualLoop } from "../loop.js";
import type { Network } from "./network.js";

const EVENTS = ["readystatechange", "loadstart", "progress", "load", "error", "timeout", "abort", "loadend"] as const;

class ProgressEvent extends Event {
  readonly lengthComputable: boolean;
  readonly loaded: number;
  readonly total: number;
  constructor(type: string, init: { lengthComputable?: boolean; loaded?: number; total?: number } = {}) {
    super(type);
    this.lengthComputable = init.lengthComputable ?? false;
    this.loaded = init.loaded ?? 0;
    this.total = init.total ?? 0;
  }
}

interface State {
  readyState: number;
  method: string;
  url: string;
  headers: Headers;
  type: string;
  res: Response | null;
  text: string;
  /** The request under way; another object after open() or abort(). */
  run: { ctl: AbortController; timer: unknown } | null;
  sent: boolean;
  on: Map<string, unknown>;
}

export function makeXHR(loop: VirtualLoop, net: Network): { XMLHttpRequest: unknown; ProgressEvent: unknown } {
  const S = new WeakMap<object, State>();
  const of = (x: object): State => S.get(x)!;
  class VirtualXHR extends EventTarget {
    timeout = 0;
    withCredentials = false;
    readonly upload = new EventTarget();
    constructor() {
      super();
      S.set(this, { readyState: 0, method: "GET", url: "", headers: new Headers(), type: "", res: null, text: "", run: null, sent: false, on: new Map() });
    }
    get readyState(): number {
      return of(this).readyState;
    }
    get status(): number {
      return of(this).res?.status ?? 0;
    }
    get statusText(): string {
      return of(this).res?.statusText ?? "";
    }
    get responseURL(): string {
      return of(this).res?.url ?? "";
    }
    get responseType(): string {
      return of(this).type;
    }
    set responseType(v: string) {
      if (of(this).readyState > 2) throw new DOMException("The response type cannot be set now.", "InvalidStateError");
      of(this).type = v;
    }
    get responseText(): string {
      const s = of(this);
      if (s.type && s.type !== "text") throw new DOMException("The response is not text.", "InvalidStateError");
      return s.readyState > 2 ? s.text : "";
    }
    get response(): unknown {
      const s = of(this);
      if (!s.type || s.type === "text") return s.readyState > 2 ? s.text : "";
      if (s.readyState !== 4 || !s.res) return null;
      if (s.type !== "json") return new TextEncoder().encode(s.text).buffer;
      try {
        return JSON.parse(s.text);
      } catch {
        return null;
      }
    }
    getResponseHeader(k: string): string | null {
      return of(this).res?.headers.get(k) ?? null;
    }
    getAllResponseHeaders(): string {
      return [...(of(this).res?.headers ?? [])].map(([k, v]) => `${k}: ${v}\r\n`).join("");
    }
    open(method: string, url: string | URL): void {
      const s = of(this);
      this.stop();
      Object.assign(s, { method: String(method).toUpperCase(), url: String(url), headers: new Headers(), res: null, text: "", sent: false, readyState: 1 });
      this.tell("readystatechange");
    }
    setRequestHeader(k: string, v: string): void {
      const s = of(this);
      if (s.readyState !== 1 || s.sent) throw new DOMException("The object's state must be OPENED.", "InvalidStateError");
      s.headers.append(k, String(v));
    }
    overrideMimeType(): void {
      /* text is always UTF-8 here */
    }
    send(body?: unknown): void {
      const s = of(this);
      if (s.readyState !== 1 || s.sent) throw new DOMException("The object's state must be OPENED.", "InvalidStateError");
      s.sent = true;
      const ctl = new AbortController();
      const run = { ctl, timer: null as unknown };
      s.run = run;
      const init: RequestInit = { method: s.method, headers: s.headers, signal: ctl.signal };
      if (body !== undefined && body !== null && s.method !== "GET" && s.method !== "HEAD") init.body = String(body);
      this.tell("loadstart", 0);
      const mine = () => s.run === run;
      if (this.timeout > 0) {
        run.timer = loop.schedule(this.timeout, () => {
          if (!mine()) return;
          this.stop("TimeoutError");
          this.end("timeout");
        }, "net");
      }
      net.fetch(s.url, init).then(
        async (res) => {
          const text = await res.clone().text();
          if (!mine()) return;
          loop.cancel(run.timer);
          s.run = null;
          s.res = res;
          s.readyState = 2;
          this.tell("readystatechange");
          if (s.res !== res) return;
          s.text = text;
          if (text) {
            s.readyState = 3;
            this.tell("readystatechange");
            this.tell("progress", text.length);
            if (s.res !== res) return;
          }
          this.end("load", text.length);
        },
        () => {
          if (!mine()) return;
          loop.cancel(run.timer);
          s.run = null;
          this.end("error");
        },
      );
    }
    abort(): void {
      const s = of(this);
      if (s.run) {
        this.stop();
        this.end("abort");
      }
      s.readyState = 0;
    }
    /** Give up the request under way. */
    private stop(why = "AbortError"): void {
      const s = of(this);
      const run = s.run;
      if (!run) return;
      s.run = null;
      loop.cancel(run.timer);
      run.ctl.abort(new DOMException("The request was given up.", why));
    }
    private end(type: "load" | "error" | "timeout" | "abort", loaded = 0): void {
      const s = of(this);
      if (type !== "load") {
        s.res = null;
        s.text = "";
      }
      s.readyState = 4;
      s.sent = false;
      const { res } = s;
      this.tell("readystatechange");
      // opened again or given up in a listener: the rest of a good answer is not told
      if (type === "load" && (s.res !== res || s.readyState !== 4)) return;
      this.tell(type, loaded);
      this.tell("loadend", loaded);
    }
    private tell(type: string, loaded?: number): void {
      this.dispatchEvent(loaded === undefined ? new Event(type) : new ProgressEvent(type, { lengthComputable: loaded > 0, loaded, total: loaded }));
    }
  }
  for (const [i, name] of ["UNSENT", "OPENED", "HEADERS_RECEIVED", "LOADING", "DONE"].entries()) {
    for (const o of [VirtualXHR, VirtualXHR.prototype]) Object.defineProperty(o, name, { value: i, enumerable: true });
  }
  // an `on*` handler is one listener that stands where it was first set
  for (const type of EVENTS) {
    Object.defineProperty(VirtualXHR.prototype, `on${type}`, {
      configurable: true,
      enumerable: true,
      get(this: VirtualXHR) {
        return of(this).on.get(type) ?? null;
      },
      set(this: VirtualXHR, fn: unknown) {
        const { on } = of(this);
        if (!on.has(type)) {
          EventTarget.prototype.addEventListener.call(this, type, (e) => {
            const f = of(this).on.get(type);
            if (typeof f === "function") (f as (this: unknown, e: Event) => unknown).call(this, e);
          });
        }
        on.set(type, typeof fn === "function" ? fn : null);
      },
    });
  }
  return { XMLHttpRequest: VirtualXHR, ProgressEvent };
}

/** One request over the page's XMLHttpRequest as a promise for a Response, as axios and the fetch polyfill do it. */
export function viaXHR(XHR: new () => XMLHttpRequest, url: string, init: RequestInit | undefined, timeoutMs = 0): Promise<Response> {
  return new Promise((resolve, reject) => {
    const x = new XHR();
    const signal = init?.signal;
    const giveUp = () => x.abort();
    const method = init?.method ?? "GET";
    x.open(method, url);
    new Headers(init?.headers).forEach((v, k) => x.setRequestHeader(k, v));
    if (timeoutMs) x.timeout = timeoutMs;
    x.onloadend = () => signal?.removeEventListener("abort", giveUp);
    x.onload = () => {
      const headers = new Headers();
      for (const line of x.getAllResponseHeaders().split("\r\n")) {
        const i = line.indexOf(":");
        if (i > 0) headers.append(line.slice(0, i), line.slice(i + 1).trim());
      }
      resolve(new Response(x.status === 204 || x.status === 304 ? null : x.responseText, { status: x.status, headers }));
    };
    x.onerror = () => reject(new TypeError("Network Error"));
    x.ontimeout = () => reject(new DOMException(`timeout of ${timeoutMs}ms exceeded`, "TimeoutError"));
    x.onabort = () => reject(signal?.reason ?? new DOMException("canceled", "AbortError"));
    if (signal?.aborted) return reject(signal.reason);
    signal?.addEventListener("abort", giveUp, { once: true });
    x.send((init?.body as string | undefined) ?? null);
  });
}
