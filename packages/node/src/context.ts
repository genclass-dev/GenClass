// The context that follows a request through the app's async work, and the registry every copy of this package
// shares.
//
// Invariants:
// - One AsyncLocalStorage holds the active trace, the active span and the inbound request they belong to. The
//   server hook enters it with `enterWith` from the request's start channel, which runs synchronously before the
//   app's handler, so the handler's awaits, timers and promises carry it. Where Node does not also give it to the
//   request's own later events (Node 24: a body's "data" and "end"), `emit` of that one request and response runs the
//   listeners in it (keepContext); nothing else of the app's is wrapped for this.
// - The registry lives on globalThis under a key that names this version, so the ES module build and the CommonJS
//   build loaded in one process share the active client and the context.

import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import type { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CheckedRequest } from "./checks.js";
import type { OpenSpan, Trace } from "./trace.js";
import { VERSION } from "./version.js";

/** One inbound request while it is open. */
export interface RequestState extends CheckedRequest {
  /** null once it has ended. */
  req: IncomingMessage | null;
  res: ServerResponse | null;
  span: OpenSpan;
  trace: Trace;
  /** The route template set with `setRoute`. */
  template?: string;
  /** An error was captured in its context. */
  errored: boolean;
  /** Kinds of errors seen in it (type and place), for the `first` flag. */
  kinds: Set<string>;
  done: boolean;
}

export interface Ctx {
  trace?: Trace;
  span?: OpenSpan;
  req?: RequestState;
  /** The SDK's own work: its requests are not traced. */
  quiet?: true;
}

/** What the module's functions call; the client class implements it. */
export interface Registry {
  als: AsyncLocalStorage<Ctx>;
  client: unknown;
}

const KEY = Symbol.for(`@genclass/node@${VERSION}`);
const g = globalThis as unknown as Record<symbol, Registry | undefined>;

export const registry: Registry = g[KEY] ?? (g[KEY] = { als: new AsyncLocalStorage<Ctx>(), client: null });

/** The context active now, if any. */
export const activeCtx = (): Ctx | undefined => registry.als.getStore();

let carried: boolean | undefined;
/**
 * Whether a context entered in one callback of an async resource is still there in its next callback, which is how a
 * request's later events get it. Measured once: true with async_hooks (Node 20, 22), false with AsyncContextFrame (24).
 */
function contextCarries(): boolean {
  if (carried === undefined) {
    const probe = new AsyncLocalStorage<number>();
    const r = new AsyncResource("GenClassProbe");
    r.runInAsyncScope(() => probe.enterWith(1));
    carried = r.runInAsyncScope(() => probe.getStore()) === 1;
    probe.disable();
  }
  return carried;
}

/** Runs one emitter's listeners in `ctx`, unless they are called in its request's context already, where Node does not keep it. */
export function keepContext(emitter: EventEmitter, ctx: Ctx): void {
  if (contextCarries()) return;
  const theirs = Object.hasOwn(emitter, "emit") ? emitter.emit : null;
  const emit = function (this: EventEmitter, ...args: unknown[]): unknown {
    // read now: Express changes the request's prototype after this runs
    const fn = theirs ?? (Object.getPrototypeOf(emitter) as EventEmitter).emit;
    return registry.als.getStore()?.req === ctx.req ? Reflect.apply(fn, this, args) : registry.als.run(ctx, Reflect.apply, fn, this, args);
  };
  Object.defineProperty(emitter, "emit", { value: emit, writable: true, configurable: true, enumerable: false });
}

/** Runs `fn` in the SDK's own context: requests it makes are not traced and get no header. */
export const quiet = <T>(fn: () => T): T => registry.als.run({ quiet: true }, fn);
