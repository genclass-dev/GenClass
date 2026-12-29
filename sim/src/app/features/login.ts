// A login that changes while the page is open, for the features that write. Requests carry a token; the server forgets
// it after a while and then says 401. The page gets a new one (one for all requests, or one per request, which makes the
// other's worthless) and sends the request once more. Some pages get theirs before the old one runs out.

import type { Handler, VirtualServer } from "../../net/server.js";
import type { SimOp } from "../../oracle/knowledge.js";
import { hashAll, Rng } from "../../rng.js";
import type { AppEnv } from "../env.js";
import type { CallOpts, CallResult, Kit } from "../kit.js";
import type { Naming } from "../naming.js";

export interface LoginSpec {
  path: string;
  ttlMs: number;
  /** One renewal at a time, shared by all requests that got a 401. */
  shared: boolean;
  /** Renewed by a timer before it runs out. */
  ahead: boolean;
}

export function makeLogin(rng: Rng, naming: Naming, clean = false): LoginSpec {
  return { path: naming.route("auth", rng.pick(["refresh", "token", "renew"])), ttlMs: rng.int(6000, 40000), shared: rng.bool(0.7) || clean, ahead: rng.bool(0.4) };
}

const tokenOf = (s: LoginSpec, n: number): string => new Rng(hashAll("login", s.path, s.ttlMs, n)).token(24);

/** The server's side: the route that gives a new token, and a guard for the other routes. */
export function loginServer(id: string, s: LoginSpec | null, srv: VirtualServer): (h: Handler) => Handler {
  if (!s) return (h) => h;
  let n = 0;
  let until = s.ttlMs;
  srv.route("POST", s.path, (q) => {
    until = q.t + s.ttlMs;
    return { status: 200, body: { token: tokenOf(s, ++n) } };
  }, { feature: id, kind: "auth", idempotent: false });
  return (h) => (q) => (q.headers.get("authorization") === `Bearer ${tokenOf(s, n)}` && q.t <= until ? h(q) : { status: 401, body: { error: "unauthorized" } });
}

export class Login {
  private token: string;
  private renewing: Promise<boolean> | null = null;
  constructor(
    private readonly s: LoginSpec | null,
    private readonly id: string,
    private readonly env: AppEnv,
    private readonly kit: Kit,
  ) {
    this.token = s ? tokenOf(s, 0) : "";
    if (s?.ahead) env.setInterval(() => void this.renew(), Math.round(s.ttlMs * 0.8));
  }

  private renew(): Promise<boolean> {
    const s = this.s!;
    const run = async (): Promise<boolean> => {
      const op = this.kit.op({ role: "refresh", method: "POST", url: s.path, key: `${this.id}.token`, idempotent: false, background: true, handled: true });
      const r = await this.kit.call(op, { timeoutMs: 8000 });
      if (r.ok) this.token = String((r.body as { token: unknown }).token);
      return r.ok;
    };
    if (!s.shared) return run();
    return (this.renewing ??= run().finally(() => (this.renewing = null)));
  }

  /** Send the request that `make` describes; after a 401 once more with a new token. The last op and its answer. */
  async call(make: (again?: number) => SimOp, opts: CallOpts = {}): Promise<{ op: SimOp; r: CallResult }> {
    const send = async (again?: number) => {
      const op = make(again);
      return { op, r: await this.kit.call(op, this.s ? { ...opts, headers: { ...opts.headers, authorization: `Bearer ${this.token}` } } : opts) };
    };
    const first = await send();
    if (!this.s || first.r.status !== 401 || !(await this.renew())) return first;
    return send(first.op.id);
  }
}
