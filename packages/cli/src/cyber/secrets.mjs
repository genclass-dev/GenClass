// Keys that are in the repository for everyone who can read it: written in a file git tracks, in a tracked .env file, or
// taken out of the code and still in its history. Used by `genclass cyber` (check.mjs).
//
// Invariants:
// - A key's value is never printed, returned or sent: a finding is its kind, its file and its line (for the history,
//   the commit). This is AGENTS.md rule 11's promise, kept here too.
// - The history is read newest first, within a time limit; what was not reached is said (`from`, `cut`).

import { basename } from "node:path";
import { EXAMPLE_ENV, findSecrets, secretsOfFile } from "../suggest/repo.mjs";
import { git } from "./git.mjs";
import { readOwn } from "./repo.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "secret-live": {
    title: "A live key is written in the code", score: 90, cwe: ["CWE-798"],
    why: "Everyone who can read the repository, or its history, has the key.",
    fix: "Replace the key at the provider first: deleting the line does not take it back. Then read the new one from the environment.",
  },
  "secret-past": {
    title: "A live key is still in the repository's history", score: 65, cwe: ["CWE-798"],
    why: "The line is gone from the code, and the key can still be read in the old commit by everyone who has the repository.",
    fix: "Replace the key at the provider. That is enough: once it is dead, the old commit gives nothing away.",
  },
  "secret-code": {
    title: "A key is written in the code", score: 60, cwe: ["CWE-798"],
    why: "Everyone who can read the repository, or its history, has the key.",
    fix: "Replace the key at the provider first, then read the new one from the environment.",
  },
  "env-committed": {
    title: "Your .env file is in the repository", score: 70, cwe: ["CWE-798", "CWE-200"],
    why: "Git tracks the file with the app's keys, so its values are in the history for everyone who can read it.",
    fix: "Run git rm --cached on the file, add it to .gitignore, and replace every key that was in it.",
  },
  "secret-test": {
    title: "A test key is written in the code", score: 20, cwe: ["CWE-798"],
    why: "It opens only the provider's test mode. The next key somebody pastes in the same place may be the live one.",
    fix: "Read it from the environment, as with the live one.",
  },
};

const WORDS = { "stripe-secret-live": "a Stripe live key", "stripe-secret-test": "a Stripe test key", "anthropic-key": "an Anthropic key", "openai-key": "an OpenAI key", "aws-access-key": "an AWS access key", "github-token": "a GitHub token", "slack-token": "a Slack token", "private-key": "a private key", "generic-secret": "a secret" };
const wordsOf = (kind) => WORDS[kind] ?? "a key";
const ruleOf = (kind) => (kind === "stripe-secret-test" ? "secret-test" : kind === "generic-secret" ? "secret-code" : "secret-live");

/** Whether a line is in the tests that Rust keeps in the file they test: a key there opens nothing. */
const inRustTest = (file, line, files) => /\.rs$/.test(file) && (files?.get(file) ?? "").split("\n", line).some((l) => l.includes("#[cfg(test)]"));

/** The longest file keys are looked for in, and what all of them may hold together, in bytes. */
const MAX_FILE = 1_500_000;
const MAX_ALL = 300_000_000;

/**
 * The keys in every file of the project (`facts.secrets` holds those of the first files only): { secrets, left }. With
 * git the files it tracks; without, every file but .env files, where keys belong (an example of one is for others to read). `left`: files that were too long.
 */
export function everyKey(repo, facts) {
  const tracked = facts.git?.repo ? new Set(facts.git.tracked ?? []) : null;
  const secrets = [];
  const left = [];
  let bytes = 0;
  for (const p of repo.paths) {
    if (tracked ? !tracked.has(p) : /^\.env(?:\.|$)/.test(basename(p)) && !EXAMPLE_ENV.test(basename(p))) continue;
    const hits = secretsOfFile(p, () => {
      const t = repo.files.get(p) ?? repo.conf.get(p) ?? (bytes > MAX_ALL ? null : readOwn(repo.cwd, p, MAX_FILE));
      if (t === null) left.push(p);
      else bytes += t.length;
      return t;
    });
    const seen = new Set();
    for (const h of hits ?? []) {
      if (seen.has(`${h.line}:${h.kind}`) || seen.size >= 50) continue;
      seen.add(`${h.line}:${h.kind}`);
      secrets.push({ file: p, ...h });
    }
  }
  return { secrets, left };
}

/** The keys in the files as they are now. `facts`: suggest/repo.mjs collectRepoFacts; `files`: the texts. Map(rule -> places). */
export function holes(facts, files) {
  const found = new Map();
  const add = (id, p) => found.set(id, [...(found.get(id) ?? []), p]);
  const envs = new Set(facts.env?.tracked ?? []);
  // a tracked .env file is one finding: the live key in it when there is one, else the file
  const live = new Map();
  for (const s of facts.secrets ?? []) if (envs.has(s.file) && ruleOf(s.kind) === "secret-live" && !live.has(s.file)) live.set(s.file, s);
  for (const file of envs) {
    const s = live.get(file);
    if (s) add("secret-live", { file, line: s.line, text: wordsOf(s.kind), fix: "Replace the key at the provider first, and every other key in the file. Then run git rm --cached on the file and add it to .gitignore." });
    else add("env-committed", { file, line: 1, text: "tracked by git" });
  }
  for (const s of facts.secrets ?? []) if (!envs.has(s.file) && !inRustTest(s.file, s.line, files)) add(ruleOf(s.kind), { file: s.file, line: s.line, text: wordsOf(s.kind) });
  return found;
}

// the same shapes as suggest/repo.mjs SECRET_PATTERNS, for git's own search: what it finds is judged by findSecrets
const SEARCH = "(sk|rk)_live_[A-Za-z0-9]{16}|sk-ant-[A-Za-z0-9_-]{20}|sk-[A-Za-z0-9_-]{32}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{36}|xox[baprs]-[A-Za-z0-9-]{10}|BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY";
const SKIPPED = [":(exclude)*lock*", ":(exclude)*.min.*", ":(exclude)*.map", ":(exclude)*.svg", ":(exclude)*.csv", ":(exclude,glob)**/node_modules/**", ":(exclude,glob)**/dist/**"];
const TESTS = /(?:^|\/)(?:tests?|__tests__|specs?|e2e|fixtures?|testdata|examples?|docs?)\/|\.(?:test|spec)\.|\.(?:md|mdx|example|sample)$|\.env\.(?:example|sample|template)/i;

const run = (args, cwd, input, ms) => git(args, cwd, { input, ms, max: 40_000_000 });

/**
 * Live keys that were in the code once and are not now: { places, still, commits, of, from }. `still`: keys of the history
 * that are in a file which was not searched (a built one, a very long one), so they are there now. `commits` of `of` were read,
 * back to `from`; the time limit is `budget` milliseconds.
 * @param {string} cwd
 * @param {Set<string>} now  the kinds and files that are in the code today ("kind|file"), found already
 * @param {number} budget
 * @param {Set<string>} tracked  the files git tracks
 */
export async function pastSecrets(cwd, now = new Set(), budget = 12_000, tracked = new Set()) {
  const none = { places: [], still: [], commits: 0, of: 0, from: null };
  const list = (await run(["rev-list", "--no-commit-header", "--format=%H %cI", "--branches", "--remotes", "HEAD", "--"], cwd, "", 5000))?.split("\n").filter(Boolean).map((l) => l.split(" "));
  if (!list?.length) return none;
  const until = performance.now() + budget;
  // (small parts first: on a slow machine the newest commits are read all the same)
  const parts = [];
  for (let i = 0, size = 5; i < list.length; i += size, size = Math.min(60, size * 2)) parts.push(list.slice(i, i + size));
  const read = new Array(parts.length).fill(null);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < parts.length && performance.now() < until) {
      const i = next++;
      read[i] = await run(["log", "--no-walk=unsorted", "--stdin", "--no-renames", "--no-color", "--diff-filter=AM", "-p", "-U0", "--format=%x00%H %cI", "--extended-regexp", "-G", SEARCH, "--", ".", ...SKIPPED], cwd, `${parts[i].map((x) => x[0]).join("\n")}\n`, Math.max(500, until - performance.now()));
    }
  }));
  // only what was read without a gap counts as read
  let whole = 0;
  while (whole < parts.length && read[whole] !== null) whole++;
  const places = new Map();
  let late = false;
  for (const [i, text] of read.entries()) {
    if (late) {
      whole = Math.min(whole, i);
      break;
    }
    for (const block of (text ?? "").split("\0").slice(1)) {
      const [commit, at] = block.slice(0, block.indexOf("\n")).split(" ");
      if (performance.now() > until + 5000) {
        late = true;
        break;
      }
      // (asked once for a whole change: whether it holds the lines a key is made of)
      let body;
      const hasBody = () => (body ??= /^\+[A-Za-z0-9+/=]{40,}$/m.test(block));
      let file = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "").trim();
        else if (line.startsWith("+") && file && !TESTS.test(file)) {
          for (const s of findSecrets(line.slice(1), false, false)) {
            const key = `${s.kind}|${file}`;
            if (ruleOf(s.kind) !== "secret-live" || now.has(key)) continue;
            // the oldest commit that holds it says since when
            places.set(key, { file, line: 1, text: `${wordsOf(s.kind)}, in commit ${commit.slice(0, 10)} of ${at.slice(0, 10)}`, commit });
          }
          // (a private key's own lines are after the one git found)
          if (/BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY/.test(line) && !now.has(`private-key|${file}`) && !places.has(`private-key|${file}`) && /PRIVATE KEY-----\s*(?:\\n)?[A-Za-z0-9+/]{20}|PRIVATE KEY-----\s*$/.test(line) && hasBody()) places.set(`private-key|${file}`, { file, line: 1, text: `a private key, in commit ${commit.slice(0, 10)} of ${at.slice(0, 10)}`, commit });
        }
      }
    }
  }
  // (a file that was not searched for keys, for its length or because it is a built one, may hold the key still)
  const still = [];
  for (const [key, x] of places) {
    // (one that git no longer tracks is out of the code: a .env file on this machine)
    if (!tracked.has(x.file)) continue;
    const line = findSecrets(readOwn(cwd, x.file, 60_000_000) ?? "", false, false).find((s) => key.startsWith(`${s.kind}|`))?.line;
    if (!line) continue;
    places.delete(key);
    still.push({ file: x.file, line, text: x.text.replace(/, in commit .*$/, "") });
  }
  const commits = parts.slice(0, whole).reduce((n, x) => n + x.length, 0);
  return { places: [...places.values()].sort((a, b) => a.file.localeCompare(b.file)), still, commits, of: list.length, from: commits ? list[commits - 1][1] : null };
}
