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
