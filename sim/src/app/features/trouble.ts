// What goes wrong around writes: a while in which a share of them fails, a short outage, minutes without a network.

import type { Outage, OutageMode, Win } from "../../net/network.js";
import type { Rng } from "../../rng.js";

const MODES: readonly (readonly [OutageMode, number])[] = [["503", 4], ["502", 3], ["504", 2], ["neterr", 4], ["500", 2], ["429", 1], ["408", 0.5], ["hang", 0.5]];

export function trouble(rng: Rng, win: { t0: number; t1: number }, writes: string[]): { offline: Win[]; outages: Outage[] } {
  const span = Math.max(1000, win.t1 - win.t0);
  const at = (len: number): Win => {
    const start = win.t0 + rng.float(0, Math.max(1, span - len * 0.5));
    return { start, end: start + len };
  };
  const outages: Outage[] = [];
  const offline: Win[] = [];
  const mode = () => rng.weighted(MODES);
  const where = () => (rng.bool(0.75) ? writes : ("*" as const));
  // each try fails by its own luck
  if (rng.bool(0.6)) outages.push({ ...at(span * rng.float(0.1, 0.6)), endpoints: where(), mode: mode(), p: rng.float(0.1, 0.45) });
  // nothing gets through until it is over
  if (rng.bool(0.4)) outages.push({ ...at(Math.min(15000, rng.lognormal(1800, 0.9))), endpoints: where(), mode: mode() });
  if (rng.bool(0.35)) for (let n = rng.int(1, 2); n > 0; n--) offline.push(at(Math.min(40000, rng.lognormal(4000, 0.9))));
  return { offline, outages };
}
