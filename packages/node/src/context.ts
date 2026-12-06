// The context that follows a request through the app's async work, and the registry every copy of this package
// shares.
//
// Invariants:
// - One AsyncLocalStorage holds the active trace, the active span and the inbound request they belong to. The
//   server hook enters it with `enterWith` from the request's start channel, which runs synchronously before the
//   app's handler, so the handler's awaits, timers and promises carry it. Nothing of the app's is wrapped for this.
// - The registry lives on globalThis under a key that names this version, so the ES module build and the CommonJS
//   build loaded in one process share the active client and the context.

import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CheckedRequest } from "./checks.js";
import type { OpenSpan, Trace } from "./trace.js";
import { VERSION } from "./version.js";

/** One inbound request while it is open. */
export interface RequestState extends CheckedRequest {
  req: IncomingMessage;
  res: ServerResponse;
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

/** Runs `fn` in the SDK's own context: requests it makes are not traced and get no header. */
export const quiet = <T>(fn: () => T): T => registry.als.run({ quiet: true }, fn);
