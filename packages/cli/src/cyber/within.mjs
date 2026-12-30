// A time limit that holds whatever the code inside does: a rule's pattern that never comes back on somebody's strange
// file must cost that file, not the whole check. Used by packs.mjs and check.mjs.
//
// Invariants:
// - `within` runs a plain function of ours, at once, and gives its result; past `ms` it is stopped, in the middle of a
//   regular expression too, and TooLong is thrown. Nothing of the project is ever run.
// - `watched` maps remember which file was read last, so the one that took too long can be left out and named.

import vm from "node:vm";

export class TooLong extends Error {}

const SLOT = Symbol.for("genclass.cyber.within");
const go = new vm.Script('globalThis[Symbol.for("genclass.cyber.within")].at(-1)()');

/** `fn()`, stopped after `ms` milliseconds with a TooLong. */
export function within(ms, fn) {
  const stack = (globalThis[SLOT] ??= []);
  let out;
  stack.push(() => {
    out = fn();
  });
  try {
    go.runInThisContext({ timeout: Math.max(1, Math.ceil(ms)) });
    return out;
  } catch (e) {
    throw e?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? new TooLong(`took longer than ${Math.round(ms / 1000)} s`) : e;
  } finally {
    stack.pop();
  }
}

/** A map of files that notes in `at.file` which one was read last. */
export class Watched extends Map {
  constructor(from, at) {
    super();
    this.at = at;
    for (const [k, v] of from) super.set(k, v);
  }
  get(k) {
    if (this.at && super.has(k)) this.at.file = k;
    return super.get(k);
  }
  *entries() {
    for (const e of super.entries()) {
      this.at.file = e[0];
      yield e;
    }
  }
  [Symbol.iterator]() {
    return this.entries();
  }
}
