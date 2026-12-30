// The whole repository as `genclass cyber` reads it, once: source files in every language the rules know, the files that
// configure where and how it runs (workflows, containers, databases' rules, hosting), and the names of everything else.
//
// Invariants:
// - Read only, on this machine; nothing read here is sent anywhere.
// - Only the folder's own files: no link is followed, to a file or to a folder on the way to one, so nothing outside the
//   folder is read through one, and what is not a plain file (a pipe, a device) is not opened.
// - Never .env files, dependencies or built output, and no key: a file whose name says key is opened by infra.mjs only
//   to see whether a private key is in it, and nothing of it is kept or shown. Copies in a backup folder, tests, examples and fixtures are left out too: a hole in one
//   is not a way into the app (their paths are still in `paths`).
// - What a limit left out is said in `left` (files over MAX_FILE, or past MAX_ALL), never dropped in silence.

import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { aliases, readCode, walked } from "../code.mjs";
import { gitNow } from "./git.mjs";
import { Watched } from "./within.mjs";

const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|php|phtml|erb|ejs|hbs|liquid|twig|njk|j2|jinja2?|cshtml|razor|jsp|ftl|mustache|handlebars|gohtml|tmpl|haml|slim|pug|py|rb|go|java|kt|cs|rs|mdx)$/i;
/** Files that say how the app is built, hosted, stored and guarded. */
const CONFIG = /(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?|Dockerfile[\w.-]*|Containerfile|Gemfile|\.ruby-version|Procfile|(?:docker-)?compose[\w.-]*\.ya?ml|nginx[\w.-]*|Caddyfile|\.htaccess|\.npmrc|\.yarnrc\.yml|pnpm-workspace\.yaml|bunfig\.toml|package\.json|vercel\.json|netlify\.toml|firebase\.json|now\.json|fly\.toml|render\.yaml|railway\.(?:json|toml)|app\.json|_headers|_redirects|config\.toml|wrangler\.(?:toml|jsonc?)|serverless\.ya?ml|template\.ya?ml|settings\.py|schema\.prisma|CODEOWNERS|dependabot\.ya?ml|renovate\.json5?|\.vscode\/tasks\.json|[\w.-]+\.config\.[cm]?[jt]s|(?:application|bootstrap)[\w-]*\.properties)$|\.(?:sql|rules|tf|conf|ya?ml|toml)$/i;
/** Named like a settings file, and holds who may come in (Auth.js): read as code, and as what other files import. */
const AUTH_CODE = /(?:^|\/)auth\.config\.[cm]?[jt]sx?$/;
const SKIP = /(?:^|\/)(?:node_modules|bower_components|dist|build|out|coverage|vendor|venv|\.venv|site-packages|__pycache__|\.next|\.nuxt|\.svelte-kit|\.output|\.wrangler|\.vercel|tests?|__tests__|__mocks__|__snapshots__|specs?|e2e|cypress|playwright|fixtures?|stories|testdata|third_party|_?backups?|archives?|\.history|\.git)\//i;
const SKIP_FILE = /(?:[._-](?:test|tests|spec|stories|min|bundle|d|generated|gen)\.[a-z]+|(?:^|\/)test_[^/]+\.py|(?:^|\/)conftest\.py|-lock\.(?:ya?ml|json))$/i;
const MAX_FILES = 20_000;
const MAX_FILE = 1_500_000;
const MAX_ALL = 120_000_000;

/** Says of a folder's path from `cwd` whether it is a real folder of the project all the way, and no link to another place. */
export function ownFolders(cwd) {
  const had = new Map();
  const own = (dir) => {
    // (the way up out of `cwd` is the check's own: readLocks looks for the repository's lockfile)
    if (dir === "." || dir === "" || /^(?:\.\.\/)*\.\.$/.test(dir)) return true;
    if (!had.has(dir)) {
      let ok = false;
      try {
        ok = own(posix.dirname(dir)) && lstatSync(join(cwd, dir)).isDirectory();
      } catch {
        /* gone */
      }
      had.set(dir, ok);
    }
    return had.get(dir);
  };
  return own;
}

/** A plain file of the folder as text, or null: a link, one behind a link, a pipe, a folder, or longer than `max` bytes. */
export function readOwn(cwd, p, max = MAX_FILE) {
  try {
    if (!ownFolders(cwd)(posix.dirname(p))) return null;
    const st = lstatSync(join(cwd, p));
    return st.isFile() && st.size <= max ? readFileSync(join(cwd, p), "utf8") : null;
  } catch {
    return null;
  }
}

/** The folder's own plain files, what git tracks and what is new, or without git a walk; and the repositories inside it. */
function ownPaths(cwd, git) {
  const list = git ? gitNow(["ls-files", "-z", "-co", "--exclude-standard"], cwd) : null;
  const own = ownFolders(cwd);
  const inner = [];
  const paths = (list ? [...new Set(list.split("\0").filter(Boolean))] : walked(cwd, SKIP)).filter((p) => {
    try {
      const st = lstatSync(join(cwd, p));
      // git names a repository inside this one, and a submodule, by its folder only
      if (st.isDirectory() && !SKIP.test(`${p}/`)) inner.push(p.replace(/\/$/, ""));
      return st.isFile() && own(posix.dirname(p));
    } catch {
      return false;
    }
  });
  return { paths, inner };
}

/**
 * { cwd, paths, inner, code, files, conf, cache, owner, left }. `inner`: repositories inside this one, not read. `git`:
 * whether to ask git for the list. `code`: code.mjs readCode (imports between files); `files`:
 * Map(path -> text) of every source file; `conf`: the same for configuration; `cache`: base.mjs openFile's.
 */
export function readRepo(cwd, owner = null, git = true) {
  const { paths, inner } = ownPaths(cwd, git);
  const code = readCode(cwd, paths);
  const files = new Map();
  const conf = new Map();
  const left = [];
  let bytes = 0;
  for (const p of paths) {
    const isConf = CONFIG.test(p) && !AUTH_CODE.test(p);
    if ((!isConf && !SOURCE.test(p)) || SKIP.test(p) || (!isConf && SKIP_FILE.test(p)) || /-lock\.(?:ya?ml|json)$/.test(p)) continue;
    let text = code.files.get(p);
    if (text === undefined) {
      if (files.size + conf.size >= MAX_FILES || bytes > MAX_ALL) {
        left.push(p);
        continue;
      }
      try {
        const st = lstatSync(join(cwd, p));
        if (!st.isFile()) continue;
        if (st.size > MAX_FILE) {
          left.push(p);
          continue;
        }
        bytes += st.size;
        text = readFileSync(join(cwd, p), "utf8");
      } catch {
        continue;
      }
    }
    (isConf ? conf : files).set(p, text);
    // a settings file can hold code of its own (next.config.ts): the rules for code read it too
    if (isConf && /\.py$/.test(p)) files.set(p, text);
    if (AUTH_CODE.test(p)) code.files.set(p, text);
  }
  // (which file was read last, for the time limit: packs.mjs)
  const at = { file: null };
  code.files = new Watched([...code.files].filter(([p]) => !SKIP.test(p)), at);
  // the apps of a repository that holds several
  const dirs = paths.filter((p) => /\/package\.json$/.test(p) && !SKIP.test(p)).map((p) => posix.dirname(p));
  code.apps = dirs.sort((a, b) => b.length - a.length).slice(0, 60).map((dir) => ({ dir, alias: aliases(join(cwd, dir)).map(([a, to]) => [a, posix.join(dir, to) + (to.endsWith("/") || !to ? "/" : "")]) }));
  return { cwd, paths, inner, code, files: new Watched(files, at), conf: new Watched(conf, at), cache: new Map(), owner, left, at };
}
