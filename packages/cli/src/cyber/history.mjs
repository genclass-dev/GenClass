// What the project has already run, from its own lockfiles' history in git: every version of every package they ever
// held, and from when to when. `genclass cyber` asks OSV and CISA's catalog about these too, so a malicious package
// that was installed for a day in March, or a hole that was open for three weeks before the upgrade, is still found.
//
// Invariants:
// - Reads git only (log and show, nothing that writes), on this machine; what leaves it is what every check sends:
//   package names and versions, to OSV.
// - Dates are the commits' own. A lockfile says what was installed for whoever used that commit, not that it was
//   deployed: the words that print this say "in your lockfile".
// - Without git there is no history, a shallow clone says so (`shallow`), and `from` says since when.
// - Each lockfile has its own times: a version is gone when no lockfile has it any more, and the days it was away for
//   do not count (`spans`). Lockfiles that were taken out of the project are read too.

import { pool } from "../../../../telemetry-worker/src/cyber-engine.mjs";
import { ecoOf, LOCKFILES, lockKind, pyName, readLock } from "../../../../telemetry-worker/src/cyber-lock.mjs";
import { git as runGit } from "./git.mjs";
import { within } from "./within.mjs";

/** Changes of one lockfile read, the newest first; and how long all of it may take, in ms. */
export const MAX_COMMITS = 150;
/** Lockfiles that are gone from the project and still read. */
const MAX_GONE = 10;
const NOT_OURS = /(?:^|\/)(?:node_modules|vendor|dist|build|fixtures?|testdata|__tests__|tests?|examples?|third_party)\//i;
/** How many packages, of all the lockfiles read together, are held at once. */
const MAX_KEPT = 1_500_000;
const BUDGET = 25_000;

/** The times of one version in all the lockfiles, as one list without overlaps: { first, last, spans }. */
function joined(list) {
  const spans = [];
  for (const [a, b] of [...list].sort((x, y) => Date.parse(x[0]) - Date.parse(y[0]))) {
    const open = spans.at(-1);
    if (open && (!open[1] || Date.parse(open[1]) >= Date.parse(a))) open[1] = !open[1] || !b ? null : Date.parse(b) > Date.parse(open[1]) ? b : open[1];
    else spans.push([a, b]);
  }
  return { first: spans[0][0], last: spans.at(-1)[1], spans };
}

/** The settings files of npm's, yarn's, bun's and pip's: every version of them is read. */
const SETTINGS = [".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml", "pnpm-workspace.yaml", "pip.conf", "pip.ini"];
/** The JSON files that can name a private place: any other one is data. */
const JSON_ONES = ["package.json", "lerna.json", "vercel.json", "renovate.json", "renovate.json5", ".renovaterc", ".renovaterc.json", ".*/*.json"];
/**
 * Of all the others only the changes with a line that has one of these: what check.mjs sayOf goes by, and the project's
 * own scope. (Plain words: git's search is slow with anything finer, and what is found is read closely anyway.)
 */
const NAMES_PLACE = `registr|npm_?rc|npmScopes|npmAuth|useFeed|codeartifact|print-settings|PipAuth|_url|_URL|-url|-index|_INDEX|find-links|FIND_LINKS|pip.conf|uv\\.index|source]|indexes|GOPR|GONO|insteadOf|machine |"name": *"@`;
/** Files that name none, whose changes would only cost time: the lockfiles, programs, pages, words, pictures and what is made. And `.env` files, which hold keys (`.envrc` is a script). */
const NOT_THERE = [".env", ".env[!r]*", "*.env", "*.env.*", ...LOCKFILES.filter((f) => f !== "requirements.txt"), "*.lock", "*.lockb", "*-lock.*", ..."json js jsx ts tsx mjs cjs mts cts vue svelte astro md mdx rst html htm css scss sass less php py rb go java kt cs rs c cc cpp h hpp m swift scala ex exs dart lua sql proto graphql prisma xml svg csv tsv jsonl ipynb log sum map snap po png jpg jpeg gif webp ico pdf zip gz jar woff woff2 ttf mp3 mp4 webm wasm onnx pem key crt".split(" ").map((x) => `*.${x}`)].map((f) => `:(exclude,glob)**/${f}`);
const FOLDERS = ["node_modules", "vendor", "dist", ".next", "fixtures", "testdata", "__tests__", "examples"].map((d) => `:(exclude,glob)**/${d}/**`);

/**
 * What the files that can name a private place said in all their versions: [[path, its lines]], or null when git could not
 * tell, or not in time. They can hold a password: they are only searched for registries (check.mjs), never shown.
 */
export async function settingsBefore(cwd, { git = runGit } = {}) {
  const log = (more, ...at) => git(["log", "-p", "--no-renames", "--no-color", "--relative", "--unified=200", "--format=", ...more, "--", ...at], cwd);
  const those = ["--extended-regexp", "-G", NAMES_PLACE];
  const all = await Promise.all([
    log([], ...SETTINGS.map((f) => `:(glob)**/${f}`)),
    log(those, ...JSON_ONES.map((f) => `:(glob)**/${f}`), ...FOLDERS),
    log(those, ".", ...NOT_THERE, ...FOLDERS, ...SETTINGS.map((f) => `:(exclude,glob)**/${f}`)),
  ]);
  if (all.includes(null)) return null;
  return all.flatMap((text) => text.split(/^diff --git /m).slice(1)).map((d) => {
    const lines = d.split("\n");
    // (the new name, or the old one of a file that was taken away)
    const name = lines.slice(0, 10).map((l) => /^(?:\+{3} "?b|-{3} "?a)\/(.*?)"?\t?$/.exec(l)?.[1]).filter(Boolean).at(-1);
    return [name, lines.filter((l) => /^[-+ ](?![-+]{2} )/.test(l)).map((l) => l.slice(1)).join("\n")];
  }).filter((x) => x[0]);
}

/**
 * Every version the lockfiles held: { past: [{ eco, name, version, first, last, spans, dev, shown }], from, commits, cut,
 * shallow, kept, hidden }. `last` is null while it is still there, `spans` the times it was; `cut` when older changes
 * were not read. `shown`: a lockfile gave it the address of npm's public registry; `kept` and `hidden`: the names one of
 * them had from a registry of somebody's own (npm's, and Python's as pip compares them). They are not in `past`;
 * `private`: whether something was left out so, `told`: whether the name of one of those is asked about all the same
 * (`asked`), or not known; `unsure`: whether something was that may be private.
 * @param {string} cwd
 * @param {string[]} locks  the lockfiles' paths from `cwd`
 * @param {{ elsewhere?: Set<string>, owner?: string | null, modules?: string[], asked?: Set<string> }} [o]  what the project's settings call private, whose names stay here, and what is looked up anyway (cyber-lock.mjs readLock)
 */
export async function lockHistory(cwd, locks, { git = runGit, budget = BUDGET, elsewhere, owner, modules, asked } = {}) {
  const past = new Map();
  let from = null;
  let commits = 0;
  let cut = false;
  let kept = 0;
  let left = false;
  let unsure = false;
  let told = false;
  const names = { npm: new Set(), PyPI: new Set() };
  const files = LOCKFILES.map((f) => `:(glob)**/${f}`);
  const [part, away] = await Promise.all([git(["rev-parse", "--is-shallow-repository"], cwd), git(["log", "--diff-filter=D", "--name-only", "--relative", "--no-renames", "--format=", "--", ...files], cwd)]);
  const shallow = part?.trim() === "true";
  const until = performance.now() + budget;
  const gone = [...new Set((away ?? "").split("\n").map((l) => l.trim()).filter((l) => lockKind(l) && !locks.includes(l) && !NOT_OURS.test(l)))];
  if (gone.length > MAX_GONE) cut = true;
  /** Per version, the times each lockfile held it: [[from, until or null], ...]. */
  const spans = new Map();
  for (const lock of [...locks, ...gone.slice(0, MAX_GONE)]) {
    // (a list that another one takes in can be called anything: check.mjs)
    const kind = lockKind(lock) ?? "requirements.txt";
    if (performance.now() > until) {
      cut = true;
      break;
    }
    const log = await git(["log", `-n${MAX_COMMITS + 1}`, "--format=%H %cI", "--", lock], cwd);
    const list = (log ?? "").split("\n").map((l) => l.trim().split(" ")).filter((x) => /^[0-9a-f]{40,64}$/.test(x[0]) && x[1]);
    if (!list.length) continue;
    if (list.length > MAX_COMMITS) {
      cut = true;
      list.length = MAX_COMMITS;
    }
    // the newest first, and only the packages are kept: a hundred lockfiles at once do not fit in memory
    const held = await pool(list, 8, async ([h]) => {
      if (performance.now() > until) return null;
      const text = kept > MAX_KEPT ? null : await git(["show", `${h}:./${lock}`], cwd);
      if (kept > MAX_KEPT) cut = true;
      try {
        const mine = { elsewhere, owner, modules, asked };
        const list = text && within(5000, () => readLock(kind, text, null, mine));
        kept += list?.length ?? 0;
        left ||= mine.private > 0;
        told ||= !!mine.told;
        unsure ||= mine.unsure > 0 || mine.maybe > 0;
        for (const n of mine.kept ?? []) names[ecoOf(kind)]?.add(n);
        return list && new Map(list.map(({ eco, name, version, dev }) => [`${eco}|${name}|${version}`, { eco, name, version, dev, shown: mine.shown?.has(name) }]));
      } catch {
        cut = true;
        return null;
      }
    });
    const reached = held.findLastIndex((x) => x !== null) + 1;
    if (performance.now() > until && reached < list.length) {
      cut = true;
      list.length = held.length = reached;
      if (!list.length) break;
    }
    list.reverse();
    held.reverse();
    commits += list.length;
    if (!from || list[0][1] < from) from = list[0][1];
    let had = new Map();
    list.forEach(([, at], i) => {
      // a change that took the file away, or that git could not show, says nothing about its packages
      const now = held[i];
      if (!now) return;
      for (const [k, x] of now) {
        const p = past.get(k);
        if (!p) past.set(k, { eco: x.eco, name: x.name, version: x.version, ...(x.dev === undefined ? {} : { dev: x.dev }), ...(x.shown ? { shown: true } : {}) });
        else {
          if (p.dev && x.dev === false) p.dev = false;
          if (x.shown) p.shown = true;
        }
        if (!had.has(k)) spans.set(k, [...(spans.get(k) ?? []), [at, null]]);
      }
      for (const k of had.keys()) if (!now.has(k)) spans.get(k).at(-1)[1] = at;
      had = now;
    });
    // (the change that took the file away is the newest one of it)
    if (gone.includes(lock)) for (const k of had.keys()) spans.get(k).at(-1)[1] = list.at(-1)[1];
  }
  for (const [k, p] of past) Object.assign(p, joined(spans.get(k)));
  return { past: [...past.values()], from, commits, cut, ...(shallow ? { shallow } : {}), kept: names.npm, hidden: new Set([...names.PyPI].map(pyName)), private: left, unsure, told };
}
