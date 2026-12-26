// The app's own stores, where no store reaches GenClass by hand (apps/_shared/way.ts): the page's plain stores tell the
// harness themselves. What GenClass finds of them (React state, a Redux store) is its own matter and is not measured, so
// a visit costs the same whatever GenClass can see. The names are those the wired app hands over, and the fields are
// compared as the runtime compares them, so the manifest's weights and relations hold in both ways, and so does the name of
// an answer, which its first write gives. A question about a write is about what GenClass found, and is named by that, field by
// field (`inside` in probe.ts).

import { diffLeaves, flatten } from "@rt/fields";

type Leaves = ReturnType<typeof flatten>;
export type Changes = { path: string; before: unknown; after: unknown }[];

export class OwnStores {
  private readonly gets = new Map<string, () => unknown>();
  private readonly leaves = new Map<string, Leaves>();
  private readonly fresh = new Set<string>();
  constructor(private readonly heard: (store: string, changes: Changes, proposed: boolean) => void) {}

  names = (): string[] => [...this.gets.keys()];
  get = (name: string): unknown => this.gets.get(name)?.();

  add = (name: string, get: () => unknown): void => {
    this.gets.set(name, get);
    this.leaves.delete(name);
    this.fresh.add(name);
  };
  /** The app writes `after` where `before` was. */
  write = (name: string, before: unknown, after: unknown): void => this.tell(name, before, after, true);
  /** The store changed by itself. */
  changed = (name: string): void => {
    const now = this.get(name);
    this.tell(name, now, now, false);
  };
  /** The initial values, before anything can change them (a store may not be readable yet when it is added). */
  settle(): void {
    for (const n of this.fresh) if (!this.leaves.has(n)) this.leaves.set(n, flatten(n, this.get(n)));
    this.fresh.clear();
  }

  private tell(name: string, before: unknown, after: unknown, proposed: boolean): void {
    const was = this.leaves.get(name) ?? flatten(name, before);
    const is = flatten(name, after, was);
    this.leaves.set(name, is);
    this.heard(name, diffLeaves(was, is), proposed);
  }
}
