// Shared by the tests of `genclass cyber`: a small repository from a few files, read as the command reads one.
import { readRepo } from "../src/cyber/repo.mjs";
import { tempDir, write } from "./helpers.js";

/** `files` (path -> text) as src/cyber/repo.mjs reads them. */
export function repoOf(files: Record<string, string>, owner: string | null = null) {
  const dir = tempDir("genclass-cyber-");
  write(dir, files);
  return readRepo(dir, owner);
}

/** The rules a pack's `holes` names for these files, with their places: { rule: ["path:line", ...] }. */
export function named(pack: { holes: (repo: unknown) => Map<string, { file: string; line: number }[]> }, files: Record<string, string>, owner: string | null = null): Record<string, string[]> {
  return Object.fromEntries([...pack.holes(repoOf(files, owner))].map(([id, list]) => [id, list.map((p) => `${p.file}:${p.line}`)]));
}

/** The processor time this run has used, in milliseconds: how long the work takes, and not how busy the machine is. */
export function cpu(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

/**
 * How many times as long four times as much takes: about 4 where every line is looked at once, about 16 where each is
 * held against all the others, on a quick machine and on a slow one. `make` gets the part to build (a quarter, or 1) and
 * gives back the work to be timed. Below 8 is what the tests ask for.
 */
export function growth(make: (part: number) => () => unknown): number {
  const cost = (part: number) => {
    const work = make(part);
    const from = cpu();
    work();
    return cpu() - from;
  };
  cost(1 / 4); // (the first run is slow by itself)
  const few = Math.min(cost(1 / 4), cost(1 / 4));
  const many = cost(1);
  return (many < 8 * few ? many : Math.min(many, cost(1))) / few;
}
