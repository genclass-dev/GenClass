// The whole check `genclass cyber` runs, as data: the ways in and the holes in the code that its rules know, the
// settings, the workflows and the packages, what the project has already run, the shields that are up, and one list of
// what to do, worst first. What was there and could not be read is in `gaps`. The words on the screen are report.mjs's,
// the ones for a coding agent prompt.mjs's.
//
// Invariants:
// - The code is read on this machine and stays here. What is asked of others: OSV and the registries (npm, deps.dev) get package names
//   and versions, FIRST and the CVE program get CVE ids, CISA's catalog is fetched whole. Never the project's name, its
//   address, its code or who asks (telemetry-worker/src/cyber-engine.mjs).
// - Nothing that could not be checked is passed over: `gaps` holds a sentence for each (a source that did not answer, a
//   set of rules that broke, files past the limits, no lockfile, no git).
// - No step throws into the command.

import { existsSync, readdirSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { actionAnswers, actionFindings, advisories, allows, band, byPackage, exposures, lookUp, OSV_VULN } from "../../../../telemetry-worker/src/cyber-engine.mjs";
import { attacksLike, exploitFacts } from "../../../../telemetry-worker/src/cyber-exploits.mjs";
import { dependabotPlaces, ecoOf, fitsGlob, goPlaces, hostOf, LOCKFILES, lockKind, MANY, mergeLocked, notWhole, npmPlaces, pipIndexes, publicNpm, pyName, readLock, renovatePlaces } from "../../../../telemetry-worker/src/cyber-lock.mjs";
import { collectRepoFacts } from "../suggest/repo.mjs";
import { clean } from "../tui.mjs";
import { TOOLING } from "./base.mjs";
import { doors } from "./doors.mjs";
import { argsIn, COPY, unit } from "./doors-words.mjs";
import { gitNow, ownHistory } from "./git.mjs";
import { hide, hideFile, hideWay } from "./hide.mjs";
import { lockHistory, settingsBefore } from "./history.mjs";
import { allHoles, inTime, ruleAt } from "./packs.mjs";
import { repoTop } from "./program.mjs";
import { readOwn, readRepo } from "./repo.mjs";
import { listsNotRead, namedInBuild, usesNoList } from "./lists.mjs";
import { partly } from "./partly.mjs";
import { lineOf } from "./read.mjs";
import { everyKey, pastSecrets } from "./secrets.mjs";
import { shields, stackOf, stopgap } from "./shields.mjs";
import { within } from "./within.mjs";
import { actionsUsed, intruders } from "./workflows.mjs";

/** Lockfiles that are not the app's: a dependency's own, a test's, an example's. */
const NOT_OURS = /(?:^|\/)(?:node_modules|vendor|dist|build|fixtures?|testdata|__tests__|tests?|examples?|third_party)\//i;
/** The longest lockfile that is read. */
const MAX_LOCK = 60_000_000;
const read = (cwd, p) => readOwn(cwd, p, MAX_LOCK);

/** The longest one lockfile may take to read, in ms: its walk grows with its depth and its names at once. And all of them together. */
const LOCK_TIME = 10_000;
const LOCKS_TIME = 30_000;
/** How much text all the lockfiles together may hold before the rest is left (and said). */
const MAX_LOCKS = 120_000_000;

/** Files that say where packages come from, and are no list of them: what a build, a script or a workflow of any host passes to pip, npm or Go, and the settings of uv, Poetry, PDM and Pipenv. */
const SAID = /(?:^|\/)(?:[\w.-]*(?:Dockerfile|Containerfile|Makefile)[\w.-]*|(?:docker-)?compose[\w.-]*|(?:pyproject|uv|pdm|poetry|pixi|nixpacks|netlify|railway)\.toml|Pipfile|tox\.ini|setup\.cfg|noxfile\.py|(?:requirements[\w.-]*|[\w.-]+requirements)\.in|environment[\w.-]*\.ya?ml|[\w.-]+\.(?:sh|bash|ps1|bat|cmd|mk)|Justfile|Taskfile\.ya?ml|\.github\/workflows\/[^/]+\.ya?ml|action\.ya?ml|[\w.-]*\.gitlab-ci\.ya?ml|\.(?:gitlab|circleci|buildkite|azure[\w-]*|devcontainer)\/(?:[^/]+\/){0,4}[^/]+\.(?:ya?ml|json)|[\w.-]*azure-pipelines[\w.-]*\.ya?ml|bitbucket-pipelines\.yml|Jenkinsfile[\w.-]*|(?:buildspec|cloudbuild|render|heroku|appveyor)[\w.-]*\.(?:ya?ml|json)|\.(?:travis|drone)\.yml|(?:vercel|railway|devcontainer)\.json)$/i;
const DEPENDABOT = /(?:^|\/)\.github\/dependabot\.ya?ml$/i;
/** npm's, yarn's and bun's settings under a name of their own: `.npmrc.docker`, `.npmrc.example`, `ci/npmrc`. */
const NPMRC_LIKE = /^[\w.-]*?(npmrc|yarnrc|bunfig)[\w.-]*$/i;
/**
 * Any other file can name such a place too: a build is written in a hundred kinds of settings and scripts. Not read for
 * it are programs, pages, words for people, data, pictures, lockfiles, and what holds keys.
 */
const NO_PLACE = /\.(?:pth|ckpt|safetensors|gguf|ggml|h5|hdf5|keras|tflite|mlmodel|joblib|npz|tfrecord|apk|aab|ipa|dmg|iso|[cm]?[jt]sx?|vue|svelte|astro|mdx?|rst|adoc|txt|html?|s?css|less|styl|php|phtml|py[iwx]?|rb|go|java|kt|cs|fs|vb|rs|[ch]|cc|cpp|hpp|mm?|swift|scala|clj|exs?|erl|hs|dart|lua|p[lm]|r|jl|sql|proto|graphql|gql|prisma|xml|xsd|xlsx?|docx?|pptx?|pdf|svg|csv|tsv|jsonl|ndjson|geojson|ipynb|parquet|log|lockb?|sum|mod|map|snap|pot?|mo|strings|resx|png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|psd|ai|fig|sketch|mp[34]|m4[av]|mov|webm|wav|ogg|flac|woff2?|ttf|otf|eot|zip|t?gz|bz2|xz|7z|rar|tar|jar|war|whl|exe|dll|so|dylib|a|o|class|pyc|wasm|bin|dat|db|sqlite3?|onnx|pt|pkl|npy|pem|key|crt|cer|csr|p12|pfx|jks|keystore|gpg|asc|sig)$|[.-]lock\.(?:json|ya?ml)$|(?:^|\/)id_[a-z][^/]*$|(?:^|\/)(?:locales?|i18n|translations?|messages|public|static|assets|data|datasets|schemas?)\//i;
/** `.env`, `prod.env`, `compose.env.local`: what holds a project's keys is not opened for it, whatever else its name says. (`.envrc` and `web.env.yml` are none of these.) */
const KEYS = /(?:^|\/)(?:\.env(?!rc$)[^/]*|[^/]*\.env(?:\.(?!(?:sh|bash|ya?ml|json|toml|Dockerfile)$)[\w-]{1,40})?)$/i;
/** And no copies, and nothing a test or an example says of itself. */
const NOT_BUILT = /(?:^|\/)(?:dist|fixtures?|testdata|__tests__|tests?|examples?|third_party)\//i;
/** Programs that build or ship: in a folder for scripts, or called after what they do. */
const SCRIPT = /(?:^|\/)(?:(?:scripts?|tools?|ci|hack|ops|infra|deploy(?:ment)?|bin|docker|\.[\w-]{1,30})\/(?:[^/]+\/){0,3}[^/]+|(?:tasks|fabfile|noxfile|dodo|build|release|deploy|publish|install|make))\.(?:[cm]?[jt]s|py|rb)$/i;
/** Whether a file is one that says where packages come from, by its name: one known for it, or one of any other kind that is no program, no data and no test. */
const isKnown = (p) => (SAID.test(p) || DEPENDABOT.test(p)) && !KEYS.test(p);
const isOther = (p, program = "") => !KEYS.test(p) && !NOT_BUILT.test(p) && !lockKind(p) && (SCRIPT.test(p) || !NO_PLACE.test(p) || program.startsWith("#!"));
/** What a file has to hold to be gone through at all. */
const NAMES_PLACE = /registr|npmrc|npmScopes|useFeed|Authenticate@|codeartifact|print-settings|\bjf|\bpip|pypi|[-_]index|index[-_]|python-repos|find[-_]links|\bGO[A-Z]{4,8}|insteadOf|\bmachine\s/i;
/** The longest of those files in JSON (a longer one is data) and of any other kind, how many files, and how much text in all. */
const PLACE_JSON = 1_000_000;
const PLACE_OTHER = 2_000_000;
const PLACE_FILES = 10_000;
const PLACE_ALL = 60_000_000;
const PYTHON_LOCK = /^(?:(?:poetry|uv|pdm|Pipfile)\.lock|pylock(?:\.[\w-]+)?\.toml)$/;
const PIP_CONF = ["pip.conf", "pip.ini", ".pip/pip.conf", ".config/pip/pip.conf"];

/** Nothing said yet of private places: see sayOf. */
const noPlaces = () => ({ any: false, copied: new Set(), hosts: new Set(), npm: new Set(), modules: new Set(), ties: new Set(), loose: new Map() });

/**
 * Puts into `out` what one file says of places that are not known to be public: `any` and `hosts`, an index for Python,
 * and where; `copied`, the settings files of pip's that a build takes and that have to be somewhere; `npm`, words for
 * `elsewhere`, with `ties` and `loose` (cyber-lock.mjs More); `modules`, patterns of Go's. `owner`: whose repository it
 * is, on GitHub; `other`: whether the file is of no kind that is known for it; `cut`: whether the text is only a part of it.
 */
function sayOf(out, p, text, owner, { other = false, cut = false } = {}) {
  const base = posix.basename(p);
  const bot = DEPENDABOT.test(p) ? dependabotPlaces(text, owner, out) : /^\.?renovate/i.test(base) ? renovatePlaces(text, out) : null;
  if (bot) {
    out.any ||= bot.pip;
    for (const h of bot.hosts) out.hosts.add(h);
    for (const n of bot.npm) out.npm.add(n);
    if (bot.go) out.modules.add("\0");
    if (DEPENDABOT.test(p)) return;
  }
  const like = NPMRC_LIKE.exec(base)?.[1].toLowerCase();
  if (like) {
    const its = new Set();
    registriesIn(like === "bunfig" ? "bunfig.toml" : like === "yarnrc" && /\.ya?ml/i.test(base) ? ".yarnrc.yml" : ".npmrc", text, its, out.ties);
    for (const n of its) out.npm.add(`~${n}`);
    return;
  }
  // (what a project publishes to is no word for what it installs, in package.json; lerna.json's is for both)
  if (base === "package.json" && !cut) text = Object.values(parsed(text)?.scripts ?? {}).filter((x) => typeof x === "string").join("\n");
  const lerna = base === "lerna.json" ? /"registry"\s{0,9}:\s{0,9}"([^"\s]{1,1000})"/.exec(text)?.[1] : null;
  if (lerna && outside(lerna)) out.loose.set("lerna", ["~@", hostOf(lerna)]);
  const x = pipIndexes(text, other && !/pip\.(?:conf|ini)/i.test(base));
  out.any ||= x.way !== null;
  for (const h of x.hosts) out.hosts.add(h);
  for (const n of npmPlaces(text, owner, out)) out.npm.add(n);
  for (const n of goPlaces(text)) out.modules.add(n);
  // (`COPY pip.conf /etc/`, and pip sent to a file by its path)
  for (const m of text.matchAll(/^[ \t]{0,40}(?:COPY|ADD)[ \t](?:[^\n]{0,400}?[\s"'/,[])??([\w.-]{0,60}\bpip\.(?:conf|ini)[\w.-]{0,40})/gim)) out.copied.add(m[1]);
  const at = /(?:>|\btee\s)[^\n]{0,200}pip\.(?:conf|ini)\b/.test(text) ? null : /(?<![\w$])PIP_CONFIG_FILE["']?\s{0,9}[:=\s]\s{0,9}["']?([\w./~-]{1,300})/.exec(text)?.[1];
  if (at && at !== "/dev/null") out.copied.add(posix.basename(at));
  // (more than a project has: which ones are private is then as good as not told)
  if (out.modules.size > MANY) out.modules = new Set(["\0"]);
}
/** The words among them that count: of `loose`, those for a host no scope is tied to. `names`: what the project's files are called. */
function wordsFor(out, names) {
  const words = new Set(out.npm);
  for (const [word, host] of out.loose.values()) if (host?.startsWith("/") ? !out.ties.size && !names.has(host.slice(1)) : host ? !out.ties.has(host) : !out.ties.size) words.add(word);
  return words;
}

/**
 * What the project says of places its packages come from that are not known to be public: { any, hosts, npm, modules, cut }.
 * `any` and `hosts`: an index for Python, and where. Named for one list it counts for all: a build passes it to pip for
 * no list in particular, and one list takes in another with -r. `npm`: words for `elsewhere`, `modules`: patterns of
 * Go's (cyber-lock.mjs npmPlaces, goPlaces); `cut`: whether not all of it could be read, and then what may be private is
 * taken for private. `lists`: the lists pip takes; `owner`: whose repository it is, on GitHub; `seen`: what privateScopes
 * found (`ties`, `npmrc`); `programs`: Map(path -> text) of the source.
 */
function placesSaid(cwd, paths, lists, { owner = null, seen = null, programs = new Map() }) {
  const own = paths.filter((p) => !/(?:^|\/)(?:node_modules|vendor)\//.test(p));
  // (a pip.conf can hold a password, so git often leaves it out: looked for on disk too, up to the repository's top)
  const said = new Map(own.filter((p) => /(?:^|\/)pip\.(?:conf|ini)$/i.test(p)).map((p) => [p, [cwd, p]]));
  for (const dir of ["", ...lists.map(folderOf)]) for (const n of PIP_CONF) said.set(posix.join(dir, n), [cwd, posix.join(dir, n)]);
  const top = repoTop(cwd);
  for (let dir = resolve(cwd); top && dir !== top && dirname(dir) !== dir; ) {
    dir = dirname(dir);
    for (const n of PIP_CONF) said.set(join(dir, n), [dir, n]);
  }
  const conf = [...said.values()].some(([at, p]) => existsSync(join(at, p)));
  for (const p of [...lists, ...own.filter((p) => lockKind(p) === "requirements.txt").slice(0, 300)]) said.set(p, [cwd, p]);
  const out = noPlaces();
  for (const h of seen?.ties ?? []) out.ties.add(h);
  // the files known for it first, then the ones nearest to the top
  const known = own.filter(isKnown);
  const had = new Set([...said.keys(), ...known]);
  const deep = (p) => p.split("/").length;
  const others = own.filter((p) => !had.has(p) && !NPM_CONF.includes(posix.basename(p)) && isOther(p, programs.get(p))).sort((a, b) => deep(a) - deep(b));
  let size = 0;
  try {
    within(LOCK_TIME, () => {
      for (const [at, p] of said.values()) {
        const text = readOwn(at, p, MAX_LOCK);
        // (one that is there and cannot be read could name one: names stay here rather than go out)
        if (text === null) out.any ||= existsSync(join(at, p));
        else {
          const x = pipIndexes(text);
          out.any ||= x.way !== null;
          for (const h of x.hosts) out.hosts.add(h);
        }
      }
      for (const [i, p] of [...known, ...others].entries()) {
        if (i >= PLACE_FILES || size > PLACE_ALL) {
          out.cut = true;
          break;
        }
        const other = i >= known.length;
        const json = other && /\.json[c5]?$/i.test(p);
        const text = programs.get(p) ?? readOwn(cwd, p, json ? PLACE_JSON : other ? PLACE_OTHER : MAX_LOCK);
        // (a long file of no kind that is known for it is data, and so is one that git takes for no text: a model, a program)
        if (text === null || (other && text.slice(0, 8000).includes("\0"))) {
          out.cut ||= !other;
          continue;
        }
        size += text.length;
        if (!other || NAMES_PLACE.test(text)) sayOf(out, p, text, owner, { other });
      }
    });
  } catch {
    out.cut = true; // (not read to the end)
  }
  const names = new Set(own.map((p) => posix.basename(p)));
  if (!conf) for (const n of out.copied) out.any ||= !names.has(n);
  if (seen?.npmrc) names.add(".npmrc");
  const npm = wordsFor(out, names);
  if (out.cut) (out.any = true), npm.add("~@"), out.modules.add("\0");
  return { any: out.any, hosts: [...out.hosts], npm, modules: [...out.modules], cut: !!out.cut };
}

/** Whether a file that a list for pip names may be opened: one of the project, and none that holds keys. */
const mayRead = (cwd, to) => {
  const root = repoTop(cwd) ?? resolve(cwd);
  return `${resolve(cwd, to)}${sep}`.startsWith(`${root}${sep}`) && !/^\.|\.(?:env|pem|key|p12|pfx|jks)$|^id_[a-z]/i.test(posix.basename(to));
};

/**
 * The lists that lists for pip take in with -r or -c, whatever they are called, and those that these take in:
 * { files, takes, missing, away }. `takes`: file -> what it takes in; `missing`: what -r names and cannot be read;
 * `away`: [the list, the host] for one that is kept at an address (null where the host cannot be told), and
 * [the list, null, the name] for a file of -c that is not here: it says versions and installs nothing.
 */
function takenIn(cwd, lists, time) {
  const out = { files: [...lists], takes: new Map(), missing: [], away: [] };
  const had = new Set(lists);
  for (const file of out.files) {
    if (out.files.length > 500) break;
    const apart = {};
    try {
      time(() => readLock("requirements.txt", read(cwd, file) ?? "", null, apart));
    } catch {
      continue; // (said of the list itself, below)
    }
    const bounds = new Set(apart.bounds ?? []);
    for (const name of new Set([...(apart.names ?? []), ...bounds])) {
      if (/^(?:[a-z][\w+.-]{0,20}:|\/\/)|\$|:[^/]{0,400}@/i.test(name)) {
        const host = /^https?:\/{1,2}(?:[^/\s]*@)?([\w-]{1,63}(?:\.[\w-]{1,63}){1,8})(?::\d{1,5})?(?:[/?#][^@]*)?$/i.exec(name)?.[1] ?? null;
        out.away.push([file, host]);
        continue;
      }
      const to = posix.join(posix.dirname(file), name);
      if (!mayRead(cwd, to) || read(cwd, to) === null) {
        if (bounds.has(name)) out.away.push([file, null, to]);
        else out.missing.push(to);
        continue;
      }
      out.takes.set(file, [...(out.takes.get(file) ?? []), to]);
      if (!had.has(to)) (had.add(to), out.files.push(to));
    }
  }
  return out;
}

/** The folders a pnpm-workspace.yaml names: a line for each, or a list in brackets. Null where it names some and none could be read. */
function pnpmFolders(text) {
  const out = [];
  const list = /^(?:[ \t{]{0,40}|[ \t]{0,40}\{[^\n]{0,1000}?,[ \t]{0,40})["']?packages["']?[ \t]{0,9}:(?:\s|#[^\n]*\n){0,5000}\[/m.exec(text);
  if (list) {
    for (const m of text.slice(list.index + list[0].length).matchAll(/#[^\n]*|\]|"([^"\n]*)"|'([^'\n]*)'|([^\s,"'#[\]][^\n,#\]]*)/g)) {
      if (m[0] === "]") return out;
      if (!m[0].startsWith("#")) out.push((m[1] ?? m[2] ?? m[3]).trim());
    }
    return null;
  }
  let on = false;
  let odd = false;
  for (const l of text.split(/\r?\n/)) {
    const key = /^([ \t{]{0,40})["']?packages["']?[ \t]{0,9}:[ \t]{0,40}(.?)/.exec(l);
    if (key) odd ||= key[1] !== "" || !/^#?$/.test(key[2]);
    if (/^[^\s#-]/.test(l)) on = key?.[1] === "";
    else if (on && /^\s*[^\s#]/.test(l)) {
      const folder = /^\s{0,40}-\s{1,40}(?:"([^"]{1,300})"|'([^']{1,300})'|["']?([^\s"'#]{1,300}))/.exec(l);
      if (folder) out.push(folder[1] ?? folder[2] ?? folder[3]);
      else odd = true;
    }
  }
  return out.length || !odd ? out : null;
}

/** How many folders of a workspace are looked at, and how many of its patterns. */
const MAX_FOLDERS = 5000;
const MAX_GLOBS = 1000;
/**
 * The packages of the workspaces `cwd` is the top of or lies in, up to the repository's top: { names, tops }, what they
 * are called, and folder -> the top that names it. yarn 1's lockfile names none of them, lerna's packages have one each,
 * and a new folder is in none yet: what one asks of another looks there like a package of the registry's. Where not every
 * folder could be looked through, `cut` says that some lie out of sight, outside `cwd`, and `aside` holds what every
 * package.json in it, those of `paths`, is called.
 */
function workspaces(cwd, paths) {
  const out = { names: new Set(), tops: new Map(), cut: false, aside: new Set() };
  const git = repoTop(cwd);
  const top = git ?? resolve(cwd);
  const inside = (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")).map((e) => e.name);
    } catch {
      return [];
    }
  };
  let left = MAX_FOLDERS;
  for (let root = resolve(cwd); ; root = dirname(root)) {
    const its = parsed(readOwn(root, "package.json", 1_000_000))?.workspaces;
    const lerna = parsed(readOwn(root, "lerna.json", 1_000_000));
    const pnpm = pnpmFolders((readOwn(root, "pnpm-workspace.yaml", 1_000_000) ?? "").replace(/^\uFEFF/, ""));
    const globs = [its, its?.packages, pnpm, lerna && (lerna.packages ?? ["packages/*"])].filter(Array.isArray).flat().filter((g) => typeof g === "string" && g.length < 300 && !g.startsWith("!"));
    let found = false;
    // (`{core,plugins/*}`, a brace over a slash, is not followed)
    let far = !pnpm || globs.length > MAX_GLOBS || globs.some((g) => /\{[^}]*\//.test(g));
    for (const glob of globs.slice(0, MAX_GLOBS)) {
      const parts = glob.split("/").filter((x) => x && x !== ".");
      let at = [""];
      for (const part of parts) {
        if (part === "**") for (const d of at) for (const n of left > 0 ? inside(join(root, d)) : []) (left--, at.push(posix.join(d, n)));
        else if (/[*?{[(]/.test(part)) at = at.flatMap((d) => (left > 0 ? inside(join(root, d)) : []).filter((n) => /[{[(]/.test(part) || fitsGlob(part, n)).map((n) => (left--, posix.join(d, n))));
        // (what lies outside the repository is somebody else's)
        else at = at.map((d) => posix.join(d, part)).filter((d) => part !== ".." || !relative(top, join(root, d)).startsWith(".."));
      }
      for (const d of at) {
        const one = parsed(readOwn(root, posix.join(d, "package.json"), 1_000_000));
        const name = d && one?.name;
        found ||= one !== null;
        if (typeof name === "string") (out.names.add(name), out.tops.has(join(root, d)) || out.tops.set(join(root, d), root));
      }
    }
    far ||= left <= 0;
    // (one above that names folders, with no package in any, was not understood. Here every package.json is in `paths`,
    // but without git those in folders called like a test's are not)
    if (root !== resolve(cwd)) out.cut ||= far || (globs.length > 0 && !found);
    else if (far && !git) out.cut = true;
    else if (far) for (const p of paths) if (posix.basename(p) === "package.json") out.aside.add(parsed(readOwn(cwd, p, 1_000_000))?.name);
    if (root === top || dirname(root) === root) return out;
  }
}

/**
 * The lockfiles of a folder: [{ file, components }], every one of them: which of two an app is installed from cannot be
 * told, and a flaw in the one nobody looked at is no less a flaw. A folder of a workspace with none has the one above
 * it, up to the repository's root and no further (outside a repository, what lies above is somebody else's); a project
 * with no lockfile at all gives the lowest versions its package.json allows (`loose`). `unread` gets the lists that
 * could not be read or understood, `apart` what cyber-lock.mjs readLock says it left out, and `thin`, the requirements
 * files that do not name everything that gets installed (notWhole); `away`, the lists that are kept at an address;
 * `names`, for each list that was read the names it holds; `kept` and `hidden`, the names a registry of somebody's own
 * has (npm's, and Python's as pip compares them), and `part`ly: whether so much was left out that it must be said;
 * `unsure`, how many of npm's and Go's may be from a private place, `near`, how many may be of the workspace itself, and
 * `cut`, whether not every file that could name a private place was read; `shown`, the names each list gives npm's
 * public address, and `here`, whether the settings of today name a private place and not what is from there. `apart` can
 * hold what is known already: `elsewhere`, `owner`, `modules`, `seen` (privateScopes) and `programs`, the text of the
 * source files.
 */
export function readLocks(cwd, paths, unread = [], apart = {}) {
  const until = performance.now() + LOCKS_TIME;
  /** `fn` within the time of one file, and of what is left for all of them. */
  const time = (fn) => within(Math.max(1, Math.min(LOCK_TIME, until - performance.now())), fn);
  const at = new Map();
  const put = (file) => at.set(posix.dirname(file), [...new Set([...(at.get(posix.dirname(file)) ?? []), posix.basename(file)])]);
  const known = new Set(paths);
  const low = new Set(paths.map((p) => p.toLowerCase())); // (a Mac's disk opens Package-Lock.json by either name)
  for (const p of paths) if (lockKind(p) && !NOT_OURS.test(p)) put(p);
  // beside a package.json, one that git ignores or that is a link: the package manager uses it all the same
  const manifests = paths.filter((p) => posix.basename(p) === "package.json" && !NOT_OURS.test(p));
  for (const m of manifests) for (const f of LOCKFILES) {
    const file = posix.join(posix.dirname(m), f);
    if (!low.has(file.toLowerCase()) && existsSync(join(cwd, file))) put(file);
  }
  if (!at.size) {
    const top = repoTop(cwd) ?? resolve(cwd);
    for (let dir = resolve(cwd); ; dir = dirname(dir)) {
      const here = LOCKFILES.filter((f) => existsSync(join(dir, f)));
      if (here.length) at.set(relative(cwd, dir).split(sep).join("/") || ".", here);
      if (here.length || dir === top || dirname(dir) === dir) break;
    }
  }
  const out = [];
  /** The names a list showed to be private: they are private in every other list too. */
  const kept = (apart.kept ??= new Set());
  /** The same for Python, by the name pip compares. */
  const hidden = (apart.hidden ??= new Set());
  const inAt = ([dir, files]) => files.map((f) => (dir === "." ? f : `${dir}/${f}`));
  const taken = takenIn(cwd, [...at].flatMap(inAt).filter((f) => lockKind(f) === "requirements.txt"), time);
  /** Lists for pip under names of their own, `deps/base.in` or `constraints.txt`. */
  const odd = new Set(taken.files.filter((f) => !lockKind(f)));
  for (const f of taken.files) put(f);
  unread.push?.(...taken.missing);
  if (taken.away.length) apart.away = taken.away;
  const kindOf = (apart.kindOf = (file) => lockKind(file) ?? (odd.has(file) ? "requirements.txt" : posix.basename(file)));
  // (asked also where no such list is left: the history can hold one, history.mjs)
  const said = placesSaid(cwd, paths, taken.files, apart);
  apart.elsewhere = new Set([...(apart.elsewhere ?? []), ...said.npm, ...(said.any ? ["pip beside"] : [])]);
  if (said.any) apart.hosts = said.hosts;
  if (said.cut) apart.cut = true;
  // (one go.mod names its own module, and so whose modules the others in the project may be)
  const mods = [...at].flatMap(inAt).filter((f) => kindOf(f) === "go.mod").slice(0, 1000).map((f) => /^[ \t]*module[ \t]+([\w.-]{1,100}\/[\w.~-]{1,100})/m.exec((read(cwd, f) ?? "").slice(0, 10_000))?.[1]).filter(Boolean);
  apart.modules = [...new Set([...(apart.modules ?? []), ...said.modules, ...mods])];
  if (apart.modules.length > MANY) apart.modules = [...apart.modules.slice(0, MANY), "\0"];
  // (whether a private place is named today without what is from there; if not, only the settings of before did)
  apart.here = said.npm.has("~@") || said.npm.has("~*") || said.modules.some((x) => x.startsWith("\0"));
  /** The lists a requirements file takes in with -r or -c. */
  const takes = (apart.takes = taken.takes);
  /** The yarn.lock files yarn 1 wrote: its commands are others than those of the yarn after it. */
  const classic = new Set();
  /** Of npm's lists: the names each gives the public registry's address, the folders each speaks for, and the names it left out for certain, and in doubt. */
  const shown = (apart.shown = new Map());
  const folders = new Map();
  const left = new Map();
  const doubt = new Map();
  const holds = (apart.names ??= new Map());
  /** One file's packages, or null when it could not be read, understood or finished in time. */
  let size = 0;
  const one = (file, kind) => {
    const text = size > MAX_LOCKS ? null : read(cwd, file);
    if (text === null) return null;
    size += text.length;
    const mine = { elsewhere: apart.elsewhere, owner: apart.owner, modules: apart.modules };
    let components = null;
    try {
      components = time(() => readLock(kind, text, /^(?:yarn\.lock|package-lock\.json|npm-shrinkwrap\.json)$/.test(kind) ? read(cwd, posix.join(posix.dirname(file), "package.json")) : null, mine));
      if (kind === "yarn.lock" && /^# yarn lockfile v1/m.test(text.slice(0, 500))) classic.add(file);
    } catch {
      return null;
    }
    for (const k of ["private", "skipped", "open", "maybe", "unsure"]) apart[k] = (apart[k] ?? 0) + (mine[k] ?? 0);
    for (const n of mine.kept ?? []) if (ecoOf(kind) === "PyPI") hidden.add(pyName(n)); else if (ecoOf(kind) === "npm") kept.add(n);
    // (a list of which nothing at all could be looked up, or a good part not, or that is from a copy of npm's registry)
    if (mine.private && (!components.length || (mine.private > 3 && mine.private * 10 > components.length + mine.private) || mine.mirror > 1)) apart.partly = true;
    shown.set(file, mine.shown);
    folders.set(file, mine.folders);
    left.set(file, mine.left);
    doubt.set(file, mine.doubt);
    holds.set(file, mine.list ? new Set(mine.list.names.map((x) => pyName(x[0]))) : mine.holds ?? new Set());
    if (mine.list && components.length) (apart.lists ??= []).push({ file, ...mine.list });
    if (mine.part) (apart.part ??= []).push({ file, by: mine.part });
    if (mine.other) (apart.other ??= []).push(...mine.other.map((x) => ({ ...x, file })));
    if (mine.skipped) (apart.in ??= []).push(file);
    // (a project that has no package has a short lockfile; a long one that gives none was not understood)
    return mine.broken || (!components.length && text.length > 600 && !mine.private && !mine.skipped && !mine.open && !mine.maybe && !mine.unsure) ? null : components;
  };
  // (uv.lock and poetry.lock say of each package where it is from: where one names an index of the company's own, the
  // lists for pip, which say it of none, can hold packages from there too)
  const ready = new Map();
  for (const file of [...at].flatMap(inAt)) if (/^(?:uv|poetry)\.lock$/.test(kindOf(file))) ready.set(file, one(file, kindOf(file)));
  if (hidden.size) apart.elsewhere.add("pip beside");
  for (const [dir, files] of at) {
    const npm = [];
    for (const f of files) {
      const file = dir === "." ? f : `${dir}/${f}`;
      const kind = kindOf(file);
      const components = ready.has(file) ? ready.get(file) : one(file, kind);
      if (components === null) unread.push(file);
      else if (components.length) {
        // (what requirements-dev.txt lists is the developer's)
        const dev = kind === "requirements.txt" && /(?:^|[._-])(?:dev|test|lint|docs?|ci)(?:s|elopment|ing)?(?=[._-]|$)/i.test(posix.basename(file).replace(/^requirements/i, ""));
        out.push({ file, components: dev ? components.map((x) => ({ ...x, dev: true })) : components, ...(classic.has(file) ? { manager: "yarn-classic" } : {}) });
        if (ecoOf(kind) === "npm") npm.push(f);
      }
    }
    if (npm.length > 1) (apart.several ??= []).push(npm.join(" and "));
  }
  // a name that one list shows to be private is private in the others too: uv.lock's in the requirements file made from
  // it, package-lock.json's in a pnpm-lock.yaml, which says of no package where it is from. (Where the list itself gives
  // the public registry's address, that is what counts.) They are counted, and "no flaw was found" is not said then.
  const theirs = scopesOf(kept);
  const quiet = new Set();
  const unsure = new Set();
  const holdBack = (l) => {
    const own = notOurs(l, { kept, hidden, theirs }, apart);
    if (!own.length) return;
    apart.partly = true;
    for (const c of own) if (!kept.has(c.name) && c.eco === "npm") quiet.add(c.name);
    const gone = new Set(own);
    l.components = l.components.filter((c) => !gone.has(c));
  };
  for (const l of out) holdBack(l);
  /** Whether what lies in folder `d` is there for folder `dir` too: the same one, or one above it. */
  const above = (d, dir) => d === "." || d.startsWith("..") || dir === d || dir.startsWith(`${d}/`);
  apart.thin = notWhole(besides(apart.lists ?? [], out.filter((l) => ecoOf(kindOf(l.file)) === "PyPI" && kindOf(l.file) !== "requirements.txt"), takes, above, paths));
  // a package.json that no lockfile is over: its own, or one of a folder above
  const over = (dir) => [...at].filter(([d]) => above(d, dir)).flatMap(inAt).filter((f) => LOCKFILES.includes(kindOf(f)) && ecoOf(kindOf(f)) === "npm" && holds.has(f));
  // a package.json does not say where a package is from: a name that is private in a lockfile, one of the same scope, and
  // the project's own folders are left out
  const spaces = manifests.length ? workspaces(cwd, paths) : { names: [], tops: new Map() };
  const near = new Set();
  const own = new Set([...manifests.map((m) => parsed(read(cwd, m))?.name), ...spaces.names]);
  /** The versions a lockfile holds of each package it was asked about: "name" -> [versions], by the name it is installed under. */
  const versions = new Map();
  const versionsIn = (f) => {
    if (versions.has(f)) return versions.get(f);
    const by = new Map();
    for (const c of out.find((l) => l.file === f)?.components ?? []) if (!by.get(c.as ?? c.name)?.push(c.version)) by.set(c.as ?? c.name, [c.version]);
    versions.set(f, by);
    return by;
  };
  for (const m of manifests) {
    const { open, private: before, unsure: some } = apart;
    const dir = posix.dirname(m);
    const locks = over(dir);
    const all = one(m, "package.json")?.filter((c) => !own.has(c.name)) ?? [];
    // (a lockfile above says which version a range came to, and has counted the private ones)
    if (locks.length) Object.assign(apart, { open, private: before, unsure: some });
    // (cut short, or with the marks of a merge in it)
    else if (parsed(read(cwd, m)) === null) unread.push?.(m);
    /** Whether a lockfile says that it speaks for this folder, says that it does not, or says nothing of folders (yarn 1's: then the package.json beside it does). */
    const its = locks.map((f) => (!folders.get(f) ? (classic.has(f) && spaces.tops.get(resolve(cwd, dir)) === resolve(cwd, posix.dirname(f))) || null : [...folders.get(f)].some((x) => resolve(cwd, posix.dirname(f), x) === resolve(cwd, dir))));
    const lock = locks.find((f, i) => its[i] ?? (posix.dirname(f) === dir && holds.get(f).size > 0));
    const known = (n) => locks.some((f) => holds.get(f).has(n));
    const lacks = all.filter((c) => !known(c.as ?? c.name));
    // (what the settings keep here, and the lockfile has not counted)
    if (locks.length) for (const [names, to] of [[left, quiet], [doubt, unsure]]) for (const n of names.get(m) ?? []) if (!known(n) && !own.has(n)) to.add(n);
    // (a folder that is no part of the workspace above it installs packages of its own, whatever the lockfile there holds;
    // but a library of Nx's or Angular's, which has none to install, is built with what the lockfile above it holds)
    const asks = !lock && !lacks.length ? parsed(read(cwd, m)) : null;
    const covers = (f) => all.every(({ as, name }) => {
      const n = as ?? name;
      const range = DEPENDS.map((k) => asks?.[k]?.[n]).find((x) => typeof x === "string") ?? "";
      return holds.get(f).has(n) && (versionsIn(f).get(n)?.some((v) => allows(range.replace(/^npm:(?:@[^/@]+\/)?[^@]+@/, ""), v)) ?? true);
    });
    const apartFrom = !lock && !(asks && locks.some(covers)) && (its.every((x) => x === false) || lacks.length * 2 > all.length);
    const l = { file: m, components: apartFrom ? all : lacks, loose: true };
    shown.set(m, locks.length ? new Set(locks.flatMap((f) => [...(shown.get(f) ?? [])])) : null);
    holdBack(l);
    // (not every folder of the workspace was seen: what no lockfile holds can be the name of one)
    l.components = l.components.filter((c) => !(spaces.cut || spaces.aside.has(c.name)) || known(c.as ?? c.name) || void near.add(c.name));
    if (!l.components.length) continue;
    // (named there and not in its own lockfile: one of the two is older than the other)
    if (lock) l.lacks = lock;
    out.push(l);
  }
  if (quiet.size) apart.partly = true;
  apart.private = (apart.private ?? 0) + quiet.size;
  apart.unsure = (apart.unsure ?? 0) + unsure.size;
  apart.near = near.size;
  return out.sort((a, b) => a.file.split("/").length - b.file.split("/").length || a.file.localeCompare(b.file));
}

/** Those of a list's packages that another list shows to be private: `kept`, `hidden` and `theirs` (the scopes of `kept`) are its names. */
const notOurs = (l, { kept, hidden, theirs }, { kindOf, shown }) => l.components.filter((c) => c.eco === "PyPI" ? hidden.has(pyName(c.name)) && kindOf(l.file) === "requirements.txt" : c.eco === "npm" && !shown.get(l.file)?.has(c.name) && (kept.has(c.name) || theirs.has(c.name.split("/")[0])));

/** What a package.json asks for to be installed. */
const DEPENDS = ["dependencies", "optionalDependencies", "devDependencies"];

/** Pins to compare: 3.0 is 3.0.0. */
const pinOf = (v) => String(v).toLowerCase().replace(/(?:\.0){1,9}$/, "");

/**
 * The requirements files for notWhole, each with what is installed with it (`near`), or `whole`. That is told by its own
 * folder, the folders above it and the lists it takes in (`takes`), never by another service's; and one that holds a
 * package at another version than this list is of another install. `locks`: the project's poetry.lock and uv.lock.
 */
function besides(lists, locks, takes, above, paths) {
  const pins = new Map();
  const put = (file, names) => {
    const by = new Map();
    for (const [n, v] of names) by.set(pyName(n), [...(by.get(pyName(n)) ?? []), v && v !== "@" ? pinOf(v) : null]);
    pins.set(file, by);
  };
  for (const l of lists) put(l.file, l.names);
  for (const l of locks) put(l.file, l.components.map((c) => [c.name, c.version]));
  return lists.map((l) => {
    const dir = posix.dirname(l.file);
    const own = l.names.filter(([, v]) => v && v !== "@").map(([n, v]) => [pyName(n), pinOf(v)]);
    /** Whether a list or a lockfile holds one of these packages, and not at the version it has here. */
    const other = (file) => own.some(([n, v]) => pins.get(file).get(n)?.every((x) => x !== null && x !== v));
    const mine = [dir, ...(posix.basename(dir) === "requirements" ? [posix.dirname(dir)] : [])];
    const over = locks.filter((x) => above(posix.dirname(x.file), dir));
    // (a lockfile beside a list is what it was made from or for, one this check cannot read too: that one is named as such)
    const beside = paths.some((p) => mine.includes(posix.dirname(p)) && PYTHON_LOCK.test(posix.basename(p))) && !over.some((x) => mine.includes(posix.dirname(x.file)) && other(x.file));
    if (beside || over.some((x) => !other(x.file) && l.names.every(([n]) => pins.get(x.file).has(pyName(n))))) return { ...l, whole: true };
    const near = new Set([l.file]);
    for (const f of near) for (const to of takes.get(f) ?? []) near.add(to);
    for (const x of [...lists, ...over]) if (above(posix.dirname(x.file), dir)) near.add(x.file);
    return { ...l, near: [...near].filter((f) => f !== l.file && pins.has(f)).slice(0, 60).filter((f) => !other(f)).map((f) => pins.get(f)) };
  });
}

/** The scopes among names, npm's that everybody knows left out by cyber-lock.mjs already. */
const scopesOf = (names) => new Set([...names].filter((n) => n.startsWith("@")).map((n) => n.split("/")[0]));

const parsed = (text) => {
  try {
    const d = JSON.parse(String(text).replace(/^\uFEFF/, ""));
    return d && typeof d === "object" ? d : null;
  } catch {
    return null;
  }
};

/** The hosts that keep somebody's code for everybody, as a git address and a Go module name them. */
const CODE_HOSTS = ["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"];
/** Whose GitHub Actions everybody uses. */
const ACTIONS = new Set("8398a7 actions actions-rs actions-rust-lang amannn anchore android-actions anthropics appleboy apple-actions aquasecurity astral-sh aws-actions azure bufbuild changesets chromaui cloudflare codecov codespell-project coverallsapp crazy-max cypress-io denoland dependabot depot docker dorny dtolnay easingthemes eslint expo fastly firebaseextended github gitleaks golang golangci google-github-actions goreleaser gradle hadolint hashicorp helm imranismail ishaan-jaff jamesives jetbrains jidicula jlumbroso julia-actions jwalton lycheeverse mathieudutour maxim-lobanov microsoft mikepenz mxschmitt netlify nick-fields nwtgck ossf oven-sh peaceiris peter-evans pnpm pre-commit psf pulumi pypa r-lib r0adkll release-drafter renovatebot ruby rust-lang salsify securego sigstore slackapi snyk softprops sonarsource step-security stefanzweifel subosito supabase superfly swatinem taiki-e tauri-apps technote-space thollander treosh trufflesecurity trunk-io vercel wagoid webfactory wntrblm xt0rted".split(" "));
/**
 * Whose repository this is, from what `git remote -v` says: ["gitlab.com/acme", ...], for readLock's `modules`. An ssh
 * name of somebody's own (`git@work:acme/shop.git`) can stand for any host. (`upstream` is the project this one was
 * copied from: its modules are not this one's own.)
 */
export function ownersOf(remotes) {
  const out = new Set();
  for (const l of String(remotes ?? "").split(/\r?\n/).slice(0, 100)) {
    const m = /^(\S{1,200})\s{1,9}(?:(?:https?|ssh|git):\/\/(?:[^/@\s]{1,400}@)?([\w.-]{1,253})(?::\d{1,5})?\/|(?:[\w.-]{1,100}@)?([\w.-]{1,253}):(?!\/))\/?([\w.~-]{1,100})\//.exec(l);
    if (!m || m[1] === "upstream") continue;
    const host = (m[2] ?? m[3]).toLowerCase();
    // (`github.com-work`, `ssh.github.com`, `altssh.gitlab.com`)
    const real = CODE_HOSTS.find((h) => host === h || host.endsWith(`.${h}`) || new RegExp(`^${h.replace(".", "\\.")}[^\\w.]|^${h.replace(".", "\\.")}_`).test(host));
    for (const h of real ? [real] : host.includes(".") ? [host] : CODE_HOSTS) out.add(`${h}/${m[4].toLowerCase()}`);
  }
  return [...out];
}

/** Whether a registry named in a settings file is not known to be public. */
const outside = (url) => !publicNpm(`${url.replace(/^["']+|["',;]+$/g, "")}/`);

/** The settings files of npm, yarn and bun that name registries. */
const NPM_CONF = [".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml"];

/** Puts into `out` the scopes one of these files, or a pnpm-workspace.yaml, has from a private registry: "@acme", "*" for all; and into `ties` the hosts that a scope is named for. */
export function registriesIn(base, text, out, ties = new Set()) {
  let scope = null;
  let on = false;
  const tie = (name, url) => (out.add(name.toLowerCase()), ties.add(hostOf(url) ?? ""));
  for (const l of text.split(/\r?\n/).filter((x) => x.length < 1000)) {
    if (base === "pnpm-workspace.yaml") {
      // `registries:` with a line for each scope and "default" for the rest, or `registry:` for all of them
      const main = /^["']?registry["']?\s*:\s*(\S+)/.exec(l);
      if (main && outside(main[1])) out.add("*");
      if (/^\S/.test(l)) on = /^["']?registries["']?\s*:/.test(l);
      const its = on ? /^\s+["']?(default|@[\w.~-]+)["']?\s*:\s*(\S+)/.exec(l) : null;
      if (its && outside(its[2])) its[1] === "default" ? out.add("*") : tie(its[1], its[2]);
      continue;
    }
    const own = /^\s*"?(@[\w.~-]+):registry"?\s*[= ]\s*(\S+)/.exec(l); // .npmrc, .yarnrc
    if (own && outside(own[2])) tie(own[1], own[2]);
    const main = /^\s*(?:registry\s*[= ]|npmRegistryServer\s*:)\s*(\S+)/.exec(l);
    if (main && outside(main[1]) && !(base === ".yarnrc.yml" && /^\s/.test(l))) out.add("*");
    // .yarnrc.yml's npmScopes: a name, then its registry below it; bunfig.toml's [install.scopes]
    const name = /^\s{2,}["']?@?([\w.~-]+)["']?\s*:\s*$/.exec(l);
    if (name) scope = name[1];
    const its = /^\s{4,}npmRegistryServer\s*:\s*(\S+)/.exec(l);
    if (its && scope && outside(its[1])) tie(`@${scope}`, its[1]);
    const bun = base === "bunfig.toml" ? /^\s*["']?@?([\w.~-]+)["']?\s*=\s*(?:\{[^}]*url\s*=\s*)?(["']https?:[^"']+["'])/.exec(l) : null;
    if (bun && bun[1] !== "registry" && outside(bun[2])) tie(`@${bun[1]}`, bun[2]);
  }
}

/**
 * What the settings of before had from a private place: { now, then }, each { elsewhere, modules }. `then` is for the
 * lists of before; `now` for those of today, where an address in the lockfile counts for more (`~@acme`), from the files
 * that would be asked today; which packages came from a registry for all of them (`~*`) is not told. `list`: history.mjs
 * settingsBefore; `owner`, `seen`: as for placesSaid.
 */
export function heldBefore(list, { owner = null, seen = null } = {}) {
  const out = noPlaces();
  for (const h of seen?.ties ?? []) out.ties.add(h);
  const exact = new Set();
  const names = new Set(list.map(([p]) => posix.basename(p)));
  const told = () => ({ elsewhere: new Set([...exact, ...wordsFor(out, { has: () => true }), ...(out.any || out.copied.size ? ["pip beside"] : [])]), modules: [...out.modules] });
  const ours = ([p]) => {
    const base = posix.basename(p);
    return [...NPM_CONF, "package.json", "pnpm-workspace.yaml"].includes(base) ? !NOT_OURS.test(p) : /^pip\.(?:conf|ini)$/i.test(base) || lockKind(p) === "requirements.txt" || isKnown(p) || isOther(p);
  };
  const take = ([p, text]) => {
    const base = posix.basename(p);
    if ([...NPM_CONF, "pnpm-workspace.yaml"].includes(base)) registriesIn(base, text, exact, out.ties);
    else sayOf(out, p, text, owner, { other: !SAID.test(p) && !/^pip\.(?:conf|ini)$/i.test(base), cut: true });
    // (the project was called so then, and was private: its scope is its own)
    const scope = base === "package.json" ? /"name"\s{0,9}:\s{0,9}"(@[\w.~-]{1,100})\//.exec(text)?.[1].toLowerCase() : null;
    if (scope && /"private"\s{0,9}:\s{0,9}true/.test(text)) exact.add(scope);
  };
  list.filter(ours).forEach(take);
  // (a pip.conf that a build takes and that git had says itself what is in it)
  const copied = out.copied;
  out.copied = new Set([...copied].filter((n) => !names.has(n)));
  const now = told();
  now.elsewhere = new Set([...now.elsewhere].map((x) => (/^[@*]/.test(x) ? `~${x}` : x)));
  out.copied = copied;
  list.filter((x) => !ours(x)).forEach(take);
  return { now, then: told() };
}

/**
 * The scopes whose packages stay on this machine: ["@acme"], "*" for all. Those the project's settings fetch from a
 * registry that is not the public one, and the project's own (the scope of a package.json of its own that is private).
 * "~@acme" where the lockfile's own word counts for more (cyber-lock.mjs heldBack). `seen`, when given, gets `ties`, the
 * hosts a scope is named for, and `npmrc`, whether there is an .npmrc.
 */
export function privateScopes(repo, seen = { ties: new Set(), npmrc: false }) {
  const out = new Set();
  for (const [p, text] of repo.conf) {
    const d = posix.basename(p) === "package.json" && !NOT_OURS.test(p) ? parsed(text) : null;
    const scope = /^@[\w.~-]+(?=\/)/.exec(d?.name ?? "")?.[0].toLowerCase();
    if (scope && d.private === true) out.add(scope);
    // (published somewhere of its own; one of its scope that the lockfile has from npm is as public as the rest)
    else if (scope && typeof d.publishConfig?.registry === "string" && outside(d.publishConfig.registry)) out.add(`~${scope}`);
    if (scope && typeof d.publishConfig?.registry === "string" && outside(d.publishConfig.registry)) seen.ties.add(hostOf(d.publishConfig.registry) ?? "");
    if (posix.basename(p) === "pnpm-workspace.yaml") registriesIn("pnpm-workspace.yaml", text, out, seen.ties);
  }
  // (often left out of git, since it can hold a token: looked for on disk, beside each package.json and up to the top)
  const places = new Map();
  for (const p of repo.paths) if ([...NPM_CONF, "package.json"].includes(posix.basename(p)) && !NOT_OURS.test(p)) for (const n of NPM_CONF) places.set(posix.join(posix.dirname(p), n), [repo.cwd, posix.join(posix.dirname(p), n)]);
  const top = repoTop(repo.cwd);
  for (let dir = resolve(repo.cwd); ; dir = dirname(dir)) {
    for (const n of NPM_CONF) places.set(dir === resolve(repo.cwd) ? n : join(dir, n), [dir, n]);
    if (!top || dir === top || dirname(dir) === dir) break;
  }
  for (const [at, p] of places.values()) {
    const text = readOwn(at, p, 200_000);
    if (text === null) continue;
    if (posix.basename(p) === ".npmrc") seen.npmrc = true;
    registriesIn(posix.basename(p), text, out, seen.ties);
  }
  return out;
}

/** Where the app's own code uses each npm package it names: Map(package -> ["file:line", ...]). */
export function usesOf(files) {
  const by = new Map();
  for (const [file, text] of files) {
    if (!/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/.test(file)) continue;
    const here = new Set();
    let n = 1;
    let pos = 0;
    for (const m of text.matchAll(/(?:\bfrom\s{0,20}|\bimport\s{0,20}\(?\s{0,20}|\brequire\s{0,20}\(\s{0,20})["']((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/[^"'\n]*)?["']/g)) {
      const list = by.get(m[1]) ?? [];
      if (!by.has(m[1])) by.set(m[1], list);
      if (here.has(m[1])) continue;
      here.add(m[1]);
      // (counted on from the last one: a file can have thousands)
      for (let k = text.indexOf("\n", pos); k >= 0 && k < m.index; k = text.indexOf("\n", pos)) (n++, (pos = k + 1));
      list.push(`${file}:${n}`);
    }
  }
  return by;
}

const many = (n, one, more = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;

/** What a package's flaws are, in a few words: "2 critical, 1 high, 6 moderate". */
export const flawWords = (counts) => {
  const of = ["critical", "high", "moderate", "low"].filter((s) => counts[s]);
  if (!of.length) return "";
  return of.length === 1 && counts[of[0]] === 1 && !counts.unknown ? of[0] : [...of.map((s) => `${counts[s]} ${s}`), counts.unknown ? `${counts.unknown} not rated` : ""].filter(Boolean).join(", ");
};

/** The same for a list of flaws. */
const gravely = (flaws) => flawWords(Object.fromEntries(["critical", "high", "moderate", "low", "unknown"].map((s) => [s, flaws.filter((x) => String(x.severity).toLowerCase() === s).length]).filter(([, n]) => n)));
const inWords = (words) => (words ? ` (${words})` : "");

/** What a package's known flaws are and what the step does to them: which it ends, which stay, and which it brings. */
function flawsSaid(p) {
  const stay = p.to ? p.flaws.filter((x) => x.stays) : [];
  const gone = p.flaws.filter((x) => !stay.includes(x));
  const used = p.flaws.filter((x) => x.kind === "exploited");
  const out = p.flaws.some((x) => x.exploit === "public") && p.kind !== "exploited";
  // (one that stays has a fix where the advisory names one: in a release that has more flaws than this one)
  const none = stay.every((x) => x.unfixed);
  return [
    p.kind !== "exploited" ? "" : `${p.flaws.length === 1 ? "Its known flaw is" : used.length > 1 ? `${used.length} of its flaws are` : "One of its flaws is"} used in real attacks${used.length && used.every((x) => stay.includes(x)) ? `, and this step does not end ${used.length > 1 ? "them" : "it"}` : ""}.`,
    p.to ? `Ends ${stay.length ? `${gone.length} of ` : ""}${many(p.flaws.length, "known flaw")}${inWords(gravely(gone))}.` : `Has ${many(p.flaws.length, "known flaw")}${inWords(gravely(gone))}.`,
    stay.length ? `${stay.length} ${stay.length === 1 ? "stays" : "stay"}${inWords(gravely(stay))}${none ? `: ${stay.length === 1 ? "it has" : "they have"} no fixed version yet` : ""}.` : "",
    p.to && p.own?.length ? `${p.to} has ${many(p.own.length, "known flaw")} of its own${inWords(gravely(p.own))}.` : p.to && p.left > stay.length ? `${p.to} has ${p.left - stay.length === 1 ? "one" : p.left - stay.length} of its own.` : "",
    out ? `How to attack ${p.flaws.length > 1 ? "one of them" : "it"} is public.` : "",
  ];
}

/** The lockfiles a package is in. */
const locksOf = (p, locks) => locks.filter((l) => l.components.some((c) => c.name === p.name && c.version === p.version)).map((l) => l.file);
/** The same to be shown, when that is not simply the project's own: `{ in: [...] }` or nothing. */
function lockOf(p, locks) {
  const files = locksOf(p, locks);
  return files.length && !(files.length === 1 && files[0] === locks[0].file) ? { in: files } : {};
}

/** The name a package is installed under, when that is another one than its own. */
const asOf = (p, locks) => {
  const all = locks.flatMap((l) => l.components).filter((c) => c.name === p.name && c.version === p.version);
  return all.length && all.every((c) => c.as) ? { as: all[0].as } : {};
};

/** The folders whose package.json names each package, those under a lockfile's folder that have no lockfile of their own: "lockfile|name" -> [[folder, range], ...]. */
function namedIn(repo, locks) {
  const own = locks.filter((l) => !l.loose && lockKind(l.file) && ecoOf(lockKind(l.file)) === "npm").map((l) => [folderOf(l.file), l.file]).sort((a, b) => b[0].length - a[0].length);
  const by = new Map();
  for (const [file, text] of repo?.conf ?? []) {
    if (posix.basename(file) !== "package.json" || NOT_OURS.test(file)) continue;
    const dir = folderOf(file);
    const lock = own.find(([at]) => !at || dir === at || dir.startsWith(`${at}/`))?.[1];
    if (!lock) continue;
    const d = parsed(text);
    for (const key of DEPENDS) for (const [n, range] of Object.entries(d?.[key] ?? {})) {
      const k = `${lock}|${n}`;
      by.set(k, [...(by.get(k) ?? []), [folderOf(lock) ? dir.slice(folderOf(lock).length + 1) : dir, String(range)]]);
    }
  }
  return by;
}

/** Those of them that ask for this version: the step from express 3 is not one for the folder that has express 4. */
function foldersOf(named, key, version) {
  const all = named.get(key);
  const its = all?.filter(([, range]) => allows(range, version) !== false) ?? [];
  return all ? [...new Set((its.length ? its : all).map((x) => x[0]))] : null;
}

/** The package the project names that brings `p` in, when its newest release of the same major version is a step to try: { top } or {}. */
function topOf(p, lock, named) {
  const c = p.via && p.eco === "npm" ? lock.components.find((x) => x.eco === "npm" && x.name === p.via && x.direct === true && !x.as) : null;
  const v = /^(\d+)\.(\d+)\.\d+/.exec(c?.version ?? "");
  const dirs = c ? foldersOf(named, `${lock.file}|${p.via}`, c.version) : null;
  return v && isName(c.name) ? { top: { name: c.name, line: v[1] === "0" ? `0.${v[2]}` : v[1], ...(dirs ? { dirs } : {}) } } : {};
}

/** What each lockfile says of a package: whether the project names it there and in which folders, and who holds it back. */
function whereabouts(p, locks, named) {
  const at = {};
  for (const l of locks) {
    const c = l.components.find((x) => x.eco === p.eco && x.name === p.name && x.version === p.version);
    if (!c) continue;
    const dirs = foldersOf(named, `${l.file}|${c.as ?? c.name}`, c.version);
    const held = p.to && c.direct === false ? (c.asks ?? []).find(([, range]) => allows(range, p.to) === false) : null;
    at[l.file] = { direct: c.direct === true, ...(l.manager ? { manager: l.manager } : {}), ...(dirs ? { dirs } : {}), ...(held ? { held: { by: held[0], range: held[1], ...topOf(p, l, named) } } : {}) };
  }
  return at;
}

/** The one list of what to do: holes, packages and the marks of an attack, worst first. */
export function itemsOf({ found, packages, marks, uses, kev, now, stack, host, locks, repo = null, other = [] }) {
  const items = [];
  const named = namedIn(repo, locks);
  for (const x of other.slice(0, 20)) items.push({ type: "mark", id: "lock-mismatch", score: 90, band: band(90), title: `The lockfile says ${x.name} ${x.version} and downloads ${x.gets}`, why: "The two always agree in a lockfile a package manager wrote. Somebody may have changed this one by hand, so that another package runs than the one a reviewer sees.", fix: "Do not install the project from this file. Look at the commit that changed the line, and make the lockfile again from package.json.", places: [{ file: x.file, line: 1, text: "" }], cwe: ["CWE-506"] });
  for (const m of marks) items.push({ type: "mark", id: "mark", score: 95, band: band(95), title: m.what, why: "This is what an attack on a developer's machine leaves behind. It may already have read the keys on every machine that opened or installed this project.", fix: "Do not install or run the project. Take the file out, look at the commit that brought it in, and replace every key those machines could read.", places: [{ file: m.file, line: m.line, text: "" }], cwe: ["CWE-506"] });
  for (const [id, places] of found) {
    const r = ruleAt(id, places[0].file);
    const gap = r.score >= 60 ? places.map((p) => stopgap(id, p, host, repo)).find(Boolean) ?? null : null;
    items.push({ type: "hole", id, score: r.score, band: band(r.score), title: r.title, why: r.why, fix: places[0].fix && places.every((p) => p.fix === places[0].fix) ? places[0].fix : r.fix, places: places.map(({ fix: _, ...p }) => p), cwe: r.cwe, ...(gap ? { stopgap: gap } : {}) });
  }
  for (const p of packages) {
    const used = p.eco === "npm" && p.direct ? uses.get(p.name) ?? [] : null;
    const action = p.eco === "GitHub Actions";
    const gap = p.kind !== "malware" ? p.flaws.flatMap((x) => [x.id, ...(x.cves ?? [])]).map((flaw) => stopgap("upgrade", { file: "package.json", line: 1, text: "", flaw }, host, repo)).find(Boolean) : null;
    // (without a lockfile the version is only the lowest one package.json allows: nobody is told to act now on that)
    const places = locksOf(p, locks);
    const loose = p.kind !== "malware" && places.length > 0 && places.every((f) => locks.find((l) => l.file === f)?.loose);
    // (a flaw of Windows alone is no reason to drop everything: few apps are served from there)
    const windows = p.eco === "npm" && p.kind !== "malware" && p.kind !== "exploited" && p.flaws.every((x) => /\b(?:on|in) Windows\b/i.test(x.title ?? ""));
    const capped = loose || windows;
    const score = capped ? Math.min(p.score, 55) : p.score;
    const at = whereabouts(p, locks, named);
    const held = Object.values(at).map((x) => x.held).find(Boolean);
    const big = p.to && p.jump === "major";
    // (what brings it in can have a step of its own in this list: the two must not send somebody to different versions)
    const own = held?.top ? packages.find((x) => x.eco === "npm" && x.name === held.top.name && x.to && x.kind !== "malware" && `${x.version}.`.startsWith(`${held.top.line}.`)) : null;
    // (always the newest of its line: a step of its own can end at the very version that holds this one back)
    const newest = held?.top ? `its newest ${held.top.line}.x` : "";
    const fix = held ? `Upgrade what brings it in first: ${held.top ? `${held.top.name}, to ${own?.jump === "major" ? `${own.to}, or for now to ${newest}` : newest}` : p.via ?? held.by}. Then check again. If that is not enough, set ${p.name} to ${p.to} in your package manager's overrides, run your tests, and deploy.` : null;
    items.push({
      type: "package", id: `${p.name}@${p.version}`, score, band: capped ? band(score) : p.band, cwe: [],
      title: p.kind === "malware" ? `Remove ${p.name} ${p.version}: it is malicious` : p.to ? `Upgrade ${p.name} ${p.version} to ${p.to}` : p.unread ? `${p.name} ${p.version}: a known flaw whose details could not be read` : `${p.name} ${p.version}: no fixed version yet`,
      why: [
        ...(p.kind === "malware" ? ["It steals from every machine that installs it."] : flawsSaid(p)),
        windows ? "Only on Windows." : "",
        big ? "The step may break something: read its notes first." : "",
        held ? `${held.by} asks for ${held.range}, so an update alone does not get there.` : "",
        loose ? "This is the lowest version package.json allows. Which one is installed could not be told: there is no lockfile." : "",
        p.dev ? "Only your developer tools use it." : p.via && !action ? `${p.via} brings it in.` : used?.length ? `Your code uses it in ${many(used.length, "file")}.` : "",
      ].filter(Boolean).join(" "),
      ...(held ? { held: true } : {}), fix: p.unread ? `Run the check again in a minute, or read it at ${p.flaws[0]?.link ?? "osv.dev"}.` : fix ?? p.steps[0] ?? "", places: (used ?? []).slice(0, 3).map((u) => ({ file: u.slice(0, u.lastIndexOf(":")), line: Number(u.slice(u.lastIndexOf(":") + 1)), text: "" })), package: { ...p, locks: locksOf(p, locks), at, ...asOf(p, locks) }, ...(gap ? { stopgap: gap } : {}),
      ...lockOf(p, locks),
    });
  }
  for (const x of items) if (x.cwe.length) x.attacks = attacksLike(kev, x.cwe, now, { stack });
  const order = { mark: 0, hole: 1, package: 2 };
  const used = (x) => Number(x.package?.kind === "exploited");
  return items.sort((a, b) => b.score - a.score || order[a.type] - order[b.type] || Number(!!a.package?.dev) - Number(!!b.package?.dev) || used(b) - used(a) || a.title.localeCompare(b.title));
}

/** The package manager a lockfile belongs to. */
const MANAGER = { "package-lock.json": "npm", "npm-shrinkwrap.json": "npm", "pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn", "bun.lock": "bun", "bun.lockb": "bun" };
const folderOf = (file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

/** A name or a version that is not one does not get into a line somebody pastes into a shell; nor does a folder like that. */
const isName = (x) => /^(?:@[\w.-]+\/)?\w[\w.-]*$/.test(x);
const isFolder = (x) => /^\w[\w.@-]*(?:\/[\w.@-]+)*$/.test(x);
const isStep = (p) => p.eco === "npm" && p.to && !p.unsure && p.kind !== "malware" && isName(p.name) && (!p.as || isName(p.as)) && /^\d[\w.+-]*$/.test(p.to);

/**
 * The commands that make the upgrades: [{ what, run }]. `packages`: what byPackage made, with `locks` (the lockfiles
 * each is in) where the project has several: every folder gets commands of its own, for its own package manager. None
 * at all while something malicious is in the project (`items`). `spaces`: the folders that hold a pnpm workspace.
 */
export function upgradeCommands(packages, manager, items = [], spaces = []) {
  // (an install runs the scripts of everything in the project)
  if (items.some((x) => x.type === "mark" || x.package?.kind === "malware")) return [];
  const folders = new Map([["", []]]);
  for (const p of packages) for (const file of p.locks?.length ? p.locks : ["package.json"]) {
    const at = folderOf(file);
    const how = p.at?.[file];
    if (!folders.has(at)) folders.set(at, Object.assign([], { manager: MANAGER[file.slice(at ? at.length + 1 : 0)] }));
    if (how?.manager) folders.get(at).manager = how.manager;
    folders.get(at).push(how ? { ...p, direct: how.direct, dirs: how.dirs, held: how.held } : p);
  }
  const out = [];
  for (const [at, list] of folders) {
    if (at && !isFolder(at)) continue;
    for (const x of commandsIn(list, list.manager ?? manager, spaces.includes(at))) out.push(at ? { what: `In ${at}: ${x.what.toLowerCase()}`, run: x.file ? x.run : `(cd ${at} && ${x.run})` } : { what: x.what, run: x.run });
  }
  return out;
}

/** The same for one folder. */
function commandsIn(packages, manager, space) {
  // (no update crosses a major version or a range that stops before it: those are named apart, leftOut)
  const npm = packages.filter((p) => isStep(p) && p.jump !== "major" && !p.held);
  // what holds others back: its own newest release of the same major version is what asks for the newer ones. One that has
  // a step of its own goes there in that step (express@4, not the 4.21.2 that ends its flaws and still asks for the old qs)
  const lines = new Map(packages.filter((p) => p.held?.top && isStep(p)).map((p) => [p.held.top.name, p.held.top.line]));
  const newest = (p) => `${p.to}.`.startsWith(`${lines.get(p.name)}.`);
  const spec = (p) => (p.as ? `${p.as}@npm:${p.name}@${p.to}` : `${p.name}@${newest(p) ? lines.get(p.name) : p.to}`);
  const own = npm.filter((p) => p.direct);
  const brought = npm.filter((p) => !p.direct);
  const names = [...new Set(brought.map((p) => p.as ?? p.name))].join(" ");
  const out = [];
  const inFolder = (dir, list) => {
    const line = `${{ "yarn-classic": "yarn upgrade", bun: "bun add" }[manager] ?? "npm install"} ${list}`;
    return !dir ? line : manager === "yarn-classic" || manager === "bun" ? `(cd ${dir} && ${line})` : `${line} -w ${dir}`;
  };
  const add = { pnpm: space ? "pnpm -r update" : "pnpm update", yarn: "yarn up" }[manager];
  // pnpm and the newer yarn find who names a package by themselves; the others are told which folder does
  if (own.length && add) out.push({ what: "The ones your project names", run: `${add} ${[...new Set(own.map(spec))].join(" ")}` });
  else if (own.length) {
    const by = new Map();
    for (const p of own) for (const dir of p.dirs?.length ? p.dirs : [""]) if (!dir || isFolder(dir)) by.set(dir, [...new Set([...(by.get(dir) ?? []), spec(p)])]);
    for (const [dir, list] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
      out.push({ what: dir ? `The ones ${dir} names` : "The ones your project names", run: inFolder(dir, list.join(" ")) });
    }
  }
  /** The others that hold one back, by folder. */
  const tops = new Map();
  for (const p of packages) {
    const t = p.held?.top;
    if (!t || !isStep(p)) continue;
    for (const dir of t.dirs?.length ? t.dirs : [""]) {
      // (what a command above installs in this folder is not installed a second time)
      if ((dir && !isFolder(dir)) || own.some((x) => !x.as && x.name === t.name && (add || (x.dirs?.length ? x.dirs : [""]).includes(dir)))) continue;
      tops.set(dir, [...new Set([...(tops.get(dir) ?? []), `${t.name}@${t.line}`])]);
    }
  }
  const holders = "The ones that hold others back, to their newest release of the same major version. Then check again";
  if (add && tops.size) out.push({ what: holders, run: `${add} ${[...new Set([...tops.values()].flat())].join(" ")}` });
  else for (const [dir, list] of [...tops].sort((a, b) => a[0].localeCompare(b[0]))) out.push({ what: dir ? `${holders} (${dir})` : holders, run: inFolder(dir, list.join(" ")) });
  // (yarn 1 has no command for what a package brings in: a line in package.json does it)
  if (names && manager === "yarn-classic") out.push({ file: true, what: 'The ones they bring in: put this in package.json, then run "yarn install"', run: `"resolutions": { ${[...new Set(brought.map((p) => `"${p.as ?? p.name}": "${p.to}"`))].join(", ")} }` });
  else if (names) out.push({ what: "The ones they bring in, as far as their ranges allow", run: `${{ pnpm: space ? "pnpm -r update --depth Infinity" : "pnpm update --depth Infinity", yarn: "yarn up -R", bun: "bun update" }[manager] ?? "npm update"} ${names}` });
  return out;
}

/** How a version that npm knows nothing of is raised. */
const BY_HAND = {
  PyPI: "write the version in requirements.txt or pyproject.toml, then install again", "crates.io": "cargo update -p <name>, or the version in Cargo.toml", RubyGems: "bundle update <name>, or the version in the Gemfile",
  Packagist: "composer update <name>, or the version in composer.json", Go: "go get <name>@v<version>, then go mod tidy", "GitHub Actions": "write the version in the workflow file",
};

/** The packages with a version to go to that are in no command: { why, names, steps } for each reason (`steps`: "next 15.5.29"). */
export function leftOut(packages) {
  const by = new Map();
  for (const p of packages) {
    if (!p.to || p.kind === "malware") continue;
    const held = Object.values(p.at ?? {}).some((x) => x.held);
    const why = p.eco !== "npm" ? BY_HAND[p.eco] ?? "not from npm" : p.jump === "major" ? "the step may break something, read its notes first" : held ? "held back by what brings it in" : p.unsure ? "the registry did not confirm the version" : (p.locks ?? []).every((f) => folderOf(f) && !isFolder(folderOf(f))) && p.locks?.length ? "its lockfile is in another folder" : null;
    if (why) by.set(why, [...(by.get(why) ?? []), p]);
  }
  return [...by].map(([why, list]) => ({ why, names: [...new Set(list.map((p) => p.name))], steps: [...new Set(list.map((p) => `${p.name} ${p.to}`))] }));
}

/** Languages the frameworks below are written in. */
const [PY, PHP, RB, GO, JVM, JS] = [/\.py$/, /\.(?:php|phtml)$/, /\.(?:rb|ru)$/, /\.go$/, /\.(?:java|kt)$/, /\.[cm]?[jt]s$/];
/** Whether JavaScript takes a package in to use it (`from "x"`, `require("x")`): not in a comment or a list of names, and more of it than its types. */
const takes = (pack) => (u) => [...u.code.matchAll(new RegExp(`["'](?:${pack})["']`, "g"))].slice(0, 50).some((m) => {
  const before = u.code.slice(Math.max(0, m.index - 600), m.index);
  if (/(?:\brequire\s{0,9}\(|\bimport\s{0,9}\(?)\s{0,9}$/.test(before)) return true;
  const at = /\bfrom\s{0,9}$/.test(before) ? Math.max(before.lastIndexOf("import"), before.lastIndexOf("export")) : -1;
  const names = before.slice(at + 6).replace(/\bfrom\s{0,9}$/, "").trim();
  return at >= 0 && !/^type\b/.test(names) && !/^\{(?:\s{0,99}type\s[^,}]{1,200},?){1,50}\s{0,99}\}$/.test(names);
});
/**
 * Frameworks none of whose ways in doors.mjs lists: [name, the language, what its code says (a pattern, or several that
 * must all be there, or `takes`), its package where that alone is enough]. A name in a comment, in a text or in a list
 * of names is no use of it. One that doors.mjs learns to read leaves this list. A way
 * in that is listed in the same file is another framework's (`/healthz` beside a gRPC server), so it takes no name away.
 * What others bring in for themselves (sinatra with Sidekiq) is told by the code only.
 */
const NOT_READ = [
  ["Symfony", PHP, /\bSymfony\\(?:Component\\Routing\\(?:Attribute|Annotation|Loader)\\|Bundle\\FrameworkBundle\\)/, "symfony/framework-bundle"],
  ["Slim", PHP, /\bSlim\\(?:Factory\\AppFactory|App|Slim)\b/, "slim/slim"],
  ["CodeIgniter", PHP, /\bCodeIgniter\\|\bextends\s{1,9}(?:CI|MY)_Controller\b/, "codeigniter4/framework"],
  ["CakePHP", PHP, /\bCake\\(?:Controller|Routing)\\/, "cakephp/cakephp"],
  ["Yii", PHP, /\byii\\(?:web|rest)\\/, "yiisoft/yii2"],
  ["Laminas", PHP, /\bLaminas\\Mvc\\/, "laminas/laminas-mvc"],
  ["Lumen", PHP, /\bLaravel\\Lumen\\/, "laravel/lumen-framework"],
  ["Drupal", PHP, /\bDrupal\\Core\\(?:Controller|Form|Routing)\\/, "drupal/core"],
  ["ThinkPHP", PHP, /\bthink\\(?:facade\\Route|Controller)\b/, "topthink/framework"],
  ["Magento", PHP, /\bMagento\\Framework\\(?:App\\Action|Webapi)\\/],
  ["Phalcon", PHP, /\bPhalcon\\Mvc\\/],
  ["Flight", PHP, /\bFlight::(?:route|start)\s{0,9}\(/, "flightphp/core"],
  ["Sinatra", RB, /^[ \t]{0,40}require\s{1,9}["']sinatra(?:\/base)?["']|\bSinatra::(?:Base|Application)\b/m],
  ["Grape", RB, /<\s{0,9}Grape::API\b/],
  ["Roda", RB, /<\s{0,9}Roda\b/],
  ["Hanami", RB, /\bHanami::(?:Routes|Action|App|Application)\b/],
  ["Padrino", RB, /<\s{0,9}Padrino::Application\b/],
  ["Cuba", RB, /<\s{0,9}Cuba\b|\bCuba\.define\b/],
  ["Tornado", PY, /\btornado\.web\b|\bfrom\s{1,9}tornado\s{1,9}import\s[^\n#]{0,200}\bweb\b/],
  ["Falcon", PY, /\bfalcon\.(?:asgi\.)?(?:App|API)\s{0,9}\(|^[ \t]{0,40}from\s{1,9}falcon(?:\.asgi)?\s{1,9}import\s[^\n#]{0,200}\bA(?:pp|PI)\b/m],
  ["Pyramid", PY, /\bpyramid\.(?:config|view)\b/],
  ["CherryPy", PY, /^[ \t]{0,40}(?:from|import)\s{1,9}cherrypy\b/m],
  ["Litestar", PY, /^[ \t]{0,40}(?:from|import)\s{1,9}(?:litestar|starlite)\b/m],
  ["Streamlit", PY, /^[ \t]{0,40}(?:from|import)\s{1,9}streamlit\b/m],
  ["Gradio", PY, /^[ \t]{0,40}(?:from|import)\s{1,9}gradio\b/m],
  ["Dash", PY, /^[ \t]{0,40}(?:from|import)\s{1,9}dash\b/m],
  ["web.py", PY, [/^[ \t]{0,40}import\s{1,9}web\b/m, /\bweb\.application\s{0,9}\(/]],
  ["Socket.IO", PY, /\bsocketio\.(?:Async)?Server\s{0,9}\(|\bflask_socketio\b/],
  ["Django Channels", PY, /\bchannels\.generic\.(?:websocket|http)\b/],
  ["websockets", PY, [/\bwebsockets\b/, /\bwebsockets\.serve\s{0,9}\(|\bfrom\s{1,9}websockets[\w.]{0,40}\s{1,9}import\s[^\n#]{0,200}\bserve\b/]],
  ["Functions Framework", PY, /@functions_framework\.http\b/],
  ["Azure Functions", PY, /\bfunc\.HttpRequest\b/],
  ["Beego", GO, /^[ \t]{0,40}(?:import[ \t]{1,9})?(?:[\w.]{1,40}[ \t]{1,9})?"github\.com\/(?:beego|astaxie)\/beego(?:\/v\d{1,3})?(?:\/server\/web[\w/]{0,80})?"[ \t]{0,200}$/m],
  ["GoFrame", GO, [/^[ \t]{0,40}(?:import[ \t]{1,9})?(?:[\w.]{1,40}[ \t]{1,9})?"github\.com\/gogf\/gf\b/m, /\bghttp\.|\bg\.Server\s{0,9}\(/]],
  ["Vert.x", JVM, /\bRouter\.router\s{0,9}\(|\.createHttpServer\s{0,9}\(|\bio\.quarkus\.vertx\.web\.Route\b/],
  ["Spark", JVM, /\bimport\s{1,9}(?:static\s{1,9})?spark\.(?:Spark|Service|Request|Route)\b/],
  ["Play", JVM, /\bplay\.(?:api\.)?mvc\b/],
  ["Struts", JVM, /\b(?:org\.apache\.struts2|com\.opensymphony\.xwork2|org\.apache\.struts\.action)\b/],
  ["Undertow", JVM, /\bUndertow\.builder\s{0,9}\(/],
  ["Ratpack", JVM, /\bRatpackServer\.(?:start|of)\s{0,9}\(/],
  ["restify", JS, /\brestify\.createServer\s{0,9}\(/],
  // (`module.exports.routes = [{ path: "/" }]` is a list of pages of a front end)
  ["Sails", JS, /\bmodule\.exports\.routes\s{0,9}=\s{0,9}\{/, "sails"],
  // (its other packages are in the browser too)
  ["Feathers", JS, takes("@feathersjs/(?:express|koa|socketio)"), "@feathersjs/express"],
  ["LoopBack", JS, takes("@loopback/rest"), "@loopback/rest"],
  ["Meteor", JS, takes("meteor/meteor")],
  ["Strapi", JS, takes("@strapi/strapi"), "@strapi/strapi"],
  ["gRPC", GO, /\bgrpc\.NewServer\s{0,9}\(/], ["gRPC", PY, /\bgrpc\.(?:aio\.)?server\s{0,9}\(/], ["gRPC", JS, /\.bindAsync\s{0,9}\(/], ["gRPC", JVM, /\bextends\s{1,9}\w{1,80}Grpc(?:Kt)?\.\w{1,80}Base\b/],
];
/** A route as Starlette's lists hold it: `Route("/pears", gone)`, `Mount("/api", api)`. */
const LISTED = /\b(?:WebSocketRoute|Route|Mount)\s{0,9}\(\s{0,40}(?:path\s{0,9}=\s{0,9})?["']\//;
/**
 * Frameworks doors.mjs reads in one way of writing (`@app.get("/x")`, `r.POST("/x", f)`) and not in the others: [name, the
 * language, what its code says, the ways of writing that are not read, how a file with ways in of it is told]. One is named
 * for a file that writes them the other way, or where no file of it gave a way in.
 */
const PART_READ = [
  ["Starlette", PY, [/\bstarlette\b/, new RegExp(`\\bStarlette\\s{0,9}\\(|${LISTED.source}`)], new RegExp(`${LISTED.source}|\\.add_(?:websocket_)?route\\s{0,9}\\(`), /\bStarlette\s{0,9}\(/],
  ["aiohttp", PY, [/\baiohttp\b/, /\bfrom\s{1,9}aiohttp\s{1,9}import\s{1,9}(?:\([^)#]{0,400}?\bweb\b|[^\n#(]{0,200}?\bweb\b)|\baiohttp\.web\b|\bweb\.(?:Application|AppRunner|RouteTableDef|run_app)\b/], /\bweb\.(?:get|post|put|patch|delete|view)\s{0,9}\(\s{0,40}["']|\.add_(?:get|post|put|patch|delete|route|view)\s{0,9}\(/, /\baiohttp\b/],
  ["Bottle", PY, /^[ \t]{0,40}(?:from|import)\s{1,9}bottle\b/m, /^[ \t]{0,40}@(?:route|get|post|put|patch|delete)\s{0,9}\(/m, /\bbottle\b/],
  ["Sanic", PY, /^[ \t]{0,40}(?:from|import)\s{1,9}sanic\b/m, /\.add_(?:websocket_)?route\s{0,9}\(/, /\bsanic\b/],
  ["fasthttp", GO, /\bfasthttp\.(?:ListenAndServe|Server\b)/, null, /\bfasthttp\b/],
  ["Hertz", GO, /^[ \t]{0,40}(?:import[ \t]{1,9})?(?:[\w.]{1,40}[ \t]{1,9})?"github\.com\/cloudwego\/hertz\/pkg\/app\/server"[ \t]{0,200}$/m, null, /\bcloudwego\/hertz\b/],
  ["Ktor", JVM, /\bio\.ktor\.server\b/, null, /\bio\.ktor\.server\b/],
];
/** What a function called "handler" that takes an event says when a server calls it, and when a browser does. */
const CALLED = /\bstatusCode\b|\bAPIGateway|\baws-lambda\b|\bLambdaFunctionURL|\bqueryStringParameters\b|\bhandler\b[^\n(]{0,60}\(\s{0,9}(?:async\s{0,9})?\(?\s{0,9}event\b[^\n,)]{0,80},\s{0,9}_?context\b/;
const CLICKED = /\b(?:preventDefault|stopPropagation|currentTarget|addEventListener)\b|\bevent\.target\b|\b(?:document|window)\.|\b(?:Mouse|Pointer|Keyboard|Touch|Focus|Input|Change|Submit|Form|Drag|Synthetic|Custom|Message|Storage)Event\b|["']use client["']|\.(?:jsx|tsx)$/;
/** What code says that answers somebody from outside, whatever it is built with. */
const SERVES = [
  // (`.listen(port)`, `.listen(this.httpPort)`: a word of its own, not the end of `report` or `viewport`)
  ["JavaScript", /\.[cm]?[jt]sx?$/, /\b(?:http|https|http2|net|tls)\.create(?:Secure)?Server\s{0,9}\(|\bcreateServer\s{0,9}\(\s{0,9}(?:async\b|function\b|\(\s{0,9}\w)|\.listen\s{0,9}\(\s{0,9}(?:\d{2,5}\b|(?:Number\s{0,9}\(\s{0,9})?process\.env\b|(?:[\w.$]{0,40}[._$])?(?:port|PORT)\b(?!\s{0,9}=>)|[\w.$]{0,40}[a-z\d]P(?:ort|ORT)\b|\{\s{0,9}port\b)|\b(?:Bun|Deno)\.serve\s{0,9}\(|\bexport(?:s\.|\s{1,9}(?:const|(?:async\s{1,9})?function)\s{1,9})(?:handler|lambdaHandler)\b[^\n(]{0,60}\(\s{0,9}(?:async\s{0,9})?\(?\s{0,9}(?:req|request)\b/],
  ["JavaScript", /\.[cm]?[jt]sx?$/, /\bexport(?:s\.|\s{1,9}(?:const|(?:async\s{1,9})?function)\s{1,9})(?:handler|lambdaHandler)\b[^\n(]{0,60}\(\s{0,9}(?:async\s{0,9})?\(?\s{0,9}event\b/, (p, text) => CALLED.test(text) || !(CLICKED.test(text) || CLICKED.test(p))],
  ["Python", PY, /\b(?:uvicorn|hypercorn)\.run\s{0,9}\(|\bserve_forever\s{0,9}\(|\bget_[aw]sgi_application\s{0,9}\(|^[ \t]{0,20}@(?:\w[\w.]{0,60}\.)?(?:route|get|post|put|patch|delete|head|options|any|websocket|page|api_route|endpoint|view|expose)\(\s{0,40}["']\/|\bdef\s{1,9}(?:lambda_)?handler\s{0,9}\(\s{0,9}event\b|\bstart_response\b|^urlpatterns\s{0,9}=/m],
  ["PHP", PHP, /\$_(?:GET|POST|REQUEST|COOKIE|FILES)\b|\bphp:\/\/input\b|\$(?:app|router?|routes)->(?:get|post|put|patch|delete|any|map|add)\s{0,9}\(\s{0,9}["'][^"'\n]{0,200}["']\s{0,9},/],
  ["Ruby", RB, /\bWEBrick::HTTPServer\b|\bTCPServer\b|\bRack::(?:Builder|Request)\b/],
  ["Go", GO, /\bListenAndServe(?:TLS)?\s{0,9}\(|\bhttp\.Serve(?:TLS)?\s{0,9}\(|\bnet\.Listen\s{0,9}\(|\blambda\.Start\s{0,9}\(/],
  ["Java", JVM, /\bHttpServer\.create\s{0,9}\(|\bnew\s{1,9}ServerSocket\s{0,9}\(|\bextends\s{1,9}HttpServlet\b|\bimplements\s{1,9}Request(?:Stream)?Handler\b|@(?:Rest)?Controller\b|\bembeddedServer\s{0,9}\(/],
];

/** A fetch handler that is given out, as a Worker's (or Bun's) is: `export default { async fetch(request) { ... } }`, `{ fetch }`, `{ fetch: app.fetch }`, or the older `addEventListener("fetch", ...)`. */
const WORKER = [
  /\bexport\s{1,9}default\s{0,9}\{[^{}]{0,1000}(?<![\w$.])fetch\s{0,9}(?::\s{0,9}[\w$.]{1,80}\s{0,9}(?:\([^(){}]{0,80}\)\s{0,9})?)?[,}]/,
  /(?<![\w$.])fetch\s{0,9}(?::\s{0,9}(?:async\s{0,9})?(?:function\s{0,9}[\w$]{0,60}\s{0,9})?)?\(\s{0,9}_?req(?:uest)?\b[^()]{0,300}\)\s{0,9}(?::\s{0,9}[\w$<>.| ]{1,80})?\s{0,9}(?:=>|\{)/,
  /\bextends\s{1,9}WorkerEntrypoint\b/,
];
const HANDED = /\bfetch\s{0,9}:\s{0,9}[\w$.]{1,60}\.fetch\b|\bexport\s{1,9}default\s{0,9}\{[^{}]{0,1000}(?<![\w$.])(?:port|scheduled|queue|websocket)\b|\bExportedHandler\b/;
const OLD_WORKER = /\baddEventListener\s{0,9}\(\s{0,9}["']fetch["']/;
/** A browser's own service worker listens for "fetch" too, and answers nobody but the page it belongs to. */
const IN_BROWSER = /\bskipWaiting\b|\bclients\s{0,9}\.\s{0,9}claim\b|\bregistration\b|\bcaches\s{0,9}\.\s{0,9}(?:open|match|keys)\b|\bprecache|\bworkbox\b/;
const PAGE_WORKER = /(?:^|\/)(?:sw|service-?worker|[\w.-]{1,60}-sw)[\w.-]{0,60}\.[cm]?[jt]s$|(?:^|\/)(?:public|static)\//i;
/** Whether a file is a Worker that answers requests: "own" with its own code, "handed" where that is somewhere else, or null. */
function workerOf(p, u) {
  if (OLD_WORKER.test(u.code)) return IN_BROWSER.test(u.bare) || PAGE_WORKER.test(p) ? null : "own";
  if (!/\bexport\s{1,9}default\b|\bexport\s{0,9}\{[^}]{0,400}\bdefault\b|\bWorkerEntrypoint\b/.test(u.bare)) return null;
  return WORKER.slice(1).some((re) => re.test(u.bare)) ? "own" : WORKER[0].test(u.bare) ? "handed" : null;
}

/** What makes an app or a router in JavaScript, and in the other languages. */
const MAKES = {
  js: /(?<![\w$.])(?:const|let|var)\s{1,9}([\w$]{1,60})\s{0,9}(?::\s{0,9}[\w$.<>, ]{1,80})?=\s{0,9}(?:await\s{1,9})?(?:new\s{1,9})?(?:[\w$]{1,40}\s{0,9}\.\s{0,9})?(?:express|fastify|Fastify|polka|restana|uWS|(?!use)[\w$]{0,40}Router|[\w$]{0,40}Hono|Elysia|Koa|createServer|require\s{0,9}\(\s{0,9}["']\s{0,80}["']\s{0,9}\))\s{0,9}(?:<[^>\n]{0,200}>\s{0,9})?\(/g,
  py: /^[ \t]{0,40}(?:self\.)?(\w{1,60})[ \t]{0,9}(?::[ \t]{0,9}[\w.]{1,60}[ \t]{0,9})?=[ \t]{0,9}(?:\w{1,40}\.)?(?:Flask|Quart|FastAPI|APIRouter|Blueprint|APIBlueprint|Sanic|Bottle|Api|Router|Starlette|Namespace)\(/gm,
  go: /(?<![\w.])(\w{1,60})\s{0,9}(?:,\s{0,9}\w{1,60}\s{0,9})?:?=\s{0,9}(?:(?:gin\.(?:Default|New)|chi\.New(?:Router|Mux)|echo\.New|fiber\.New|mux\.NewRouter|http\.NewServeMux|httprouter\.New)\s{0,9}\(|\w{1,60}\.(?:Group|Subrouter|PathPrefix)\s{0,9}\()|(?<![\w.])(\w{1,60})\s{1,9}(?:\*gin\.(?:Engine|RouterGroup)|gin\.IRouter|chi\.Router|\*chi\.Mux|\*echo\.(?:Echo|Group)|fiber\.Router|\*fiber\.App|\*mux\.Router|\*http\.ServeMux|\*httprouter\.Router)\b/g,
};
/** Whether `name` is an app or a router that this file was given: a parameter or one from a file of the project, not a package's. */
function given(u, name) {
  if (!/^(?:app|router|fastify|server)$/.test(name) || new RegExp(`(?<![\\w$.])(?:const|let|var)\\s{1,9}(?:${name}\\b|\\{[^}]{0,400}\\b${name}\\b)(?![^\\n]{0,200}\\brequire\\s{0,9}\\(\\s{0,9}["']\\.)`).test(u.code)) return false;
  const from = new RegExp(`\\bimport\\s[^"';]{0,400}\\b${name}\\b[^"';]{0,400}\\bfrom\\s{0,9}["']([^"'\\n]{1,200})`).exec(u.code)?.[1];
  return from === undefined || /^(?:\.|@\/|~\/|#)/.test(from);
}
/** An address that is written out: one text and nothing else, or a pattern, or a list of texts. */
const WRITTEN = /^\s{0,40}(?:[bru]?("|')(?:(?!\1)[^\n]){0,2000}\1|\/(?:[^/\\\n]|\\.){1,2000}\/\w{0,9}|\[(?=[^\]]{0,2000}["'])[\s\S]{0,4000}\])\s{0,40}$/;
/** The calls that put up a way in: [the language, what the call looks like (its receiver first), which argument is the address, how few arguments it has]. */
const PUTS_UP = [
  [JS, /(?<![\w$.\])])([\w$]{1,60})\s{0,9}(?:\.\s{0,9}(?:get|post|put|patch|delete|del|all|options|openapi)\s{0,9}(?:<[^()\n]{0,200}>)?|\[[^\]\n]{1,100}\]\s{0,9})\(/g, 0, 2],
  [JS, /(?<![\w$.\])])([\w$]{1,60})\s{0,9}\.\s{0,9}on\s{0,9}\(/g, 1, 3],
  [JS, /(?<![\w$.\])])([\w$]{1,60})\s{0,9}\.\s{0,9}route\s{0,9}\(/g, 0, 1, 1],
  [PY, /(?<![\w.])(\w{1,60})\.(?:add_url_rule|add_api_route|add_api_websocket_route|add_websocket_route|add_route)\s{0,9}\(/g, 0, 2],
  [PY, /(?<![\w.])()(?:re_)?path\s{0,9}\(/g, 0, 2],
  [PY, /(?<![\w.])(\w{1,60})\.add_resource\s{0,9}\(/g, 1, 2],
  [PY, /(?<![\w.])(\w{1,60})\.(?:route|get|post|put|patch|delete|websocket|api_route)\s{0,9}\(/g, 0, 1],
  [GO, /(?<![\w.])(\w{1,60})\s{0,9}\.\s{0,9}(?:HandleFunc|Handle|GET|POST|PUT|PATCH|DELETE|Any|Get|Post|Put|Patch|Delete|All|Method|MethodFunc)\s{0,9}\(/g, 0, 2],
  [GO, /(?<![\w])()\.\s{0,9}Path\s{0,9}\(/g, 0, 1, 1],
  [PHP, /(?<![\w\\$>])()Route::(?:get|post|put|patch|delete|any|resource|apiResource)\s{0,9}\(/g, 0, 2],
  [PHP, /\$(app|router?|routes|group)->(?:get|post|put|patch|delete|any)\s{0,9}\(/g, 0, 2],
  // (Rails writes them without brackets; the space or the bracket before the address ends the match)
  [RB, /(?:^|[{;|]|\bdo\b)[ \t]{0,40}()(?:get|post|put|patch|delete|match|resources?)[ \t(](?=["']|[a-z_][\w.]{0,60}[ \t]{0,9}(?:[,})]|$))/gm, 0, 1],
];
/**
 * Where a way in is put up at an address this check could not read, and the list does not have it: ["server.js:4", ...],
 * the first of each file. `app.delete(path, fn)` in a loop over a table, `mux.HandleFunc(r.Path, r.Handler)`.
 */
function atUnread(x, repo, list) {
  const lines = new Map();
  for (const d of list) (lines.get(d.file) ?? lines.set(d.file, new Set()).get(d.file)).add(d.line);
  const out = [];
  for (const [p, text] of repo.files) {
    const forms = TOOLING.test(p) || COPY.test(p) || text.length > 1_500_000 ? [] : PUTS_UP.filter(([lang, re]) => lang.test(p) && text.search(re) >= 0 && (!/Path/.test(re.source) || /gorilla\/mux/.test(text)) && (!/re_/.test(re.source) || /\bdjango\.(?:urls|conf)\b/.test(text)));
    if (!forms.length || (RB.test(p) && !/(?:^|\/)config\/routes(?:\.rb$|\/)/.test(p))) continue;
    const u = unit(x, p);
    const [js, py, go] = [JS, PY, GO].map((lang) => lang.test(p));
    const made = new Set([...((js ? u.bare.matchAll(MAKES.js) : py ? u.bare.matchAll(MAKES.py) : go ? u.bare.matchAll(MAKES.go) : null) ?? [])].flatMap((m) => [m[1], m[2]]).filter(Boolean));
    const isApp = new Map([["", true]]);
    const app = (name) => {
      if (!isApp.has(name)) isApp.set(name, made.has(name) || (js ? given(u, name) : py ? /^(?:app|router|bp|blueprint|\w{1,40}_(?:router|bp|blueprint))$/.test(name) : !go || name === "http"));
      return isApp.get(name);
    };
    let first = null;
    let asked = 0;
    for (const [, re, nth, least, most = 99] of forms) for (const m of u.bare.matchAll(re)) {
      if (first !== null && m.index >= first) break;
      const said = m[0];
      if (!app(m[1]) || (m[1] === "http" && !/\.\s{0,9}Handle/.test(said))) continue;
      const open = m.index + said.length - 1;
      const args = !RB.test(p) ? argsIn(u, open) : [[open + 1, open + 1 + Math.max(0, u.bare.slice(open + 1, open + 400).search(/,|=>|[)}\n]|$/))]];
      // (gin's Handle and chi's Method take the method first)
      const is = /\.\s{0,9}(?:Method|MethodFunc)\s{0,9}\(|\bHandle\s{0,9}\(/.test(said) && args.length > 2 ? 1 : nth;
      if (args.length < Math.max(least, is + 1) || args.length > most) continue;
      const where = u.code.slice(args[is][0], Math.min(args[is][1], args[is][0] + 5000));
      // (Koa's `router.get("pears", "/pears/:id", fn)`: the first is the way's own name)
      const named = js && nth === 0 && args.length > 2 && /^\s{0,40}["'][^"'\n/*]{1,200}["']\s{0,40}$/.test(where) && /^\s{0,40}["'`]\//.test(u.code.slice(...args[1]));
      if (WRITTEN.test(where) && !named && !(RB.test(p) && /#\{/.test(where))) {
        // (`app[method]("/pears", fn)`: the address is there, and the method is not)
        if (!/\]\s{0,9}\($/.test(said)) continue;
      }
      // (`route({ method: "GET", url: "/pears" })`, `api.get(url, { headers })`: the first is read, the second a request that is sent)
      if (js && args.length > 1 && /^\s{0,40}[{"'`\d]/.test(u.code.slice(...args.at(-1)))) continue;
      // (a few hundred that the list has: so it has the rest)
      if (++asked > 300) break;
      const [from, to] = [lineOf(u.text, m.index + said.search(/\S/)), lineOf(u.text, Math.max(open, args.at(-1)[1]))];
      if ([...(lines.get(p) ?? [])].some((l) => l >= from && l <= to)) continue;
      first = m.index;
      break;
    }
    if (first !== null) out.push(`${p}:${lineOf(u.text, first + (/^\s*/.exec(u.bare.slice(first, first + 60))[0].length))}`);
  }
  return out;
}

/** The names of the packages a composer.json or a package.json asks for, what only its developers use left out. */
const asksFor = (text) => { const d = parsed(text); return ["dependencies", "optionalDependencies", "require"].flatMap((k) => Object.keys(d?.[k] ?? {})); };

/**
 * Sentences for ways in that are there and could not be listed: a framework that is not read, a route whose address could
 * not be read, a Worker none of whose ways in was found, and in a language where no way in at all was found, the first
 * file that looks like it answers somebody. `list`: the ways in; `packages`: the
 * names of all packages the project has.
 */
export function waysNotRead(repo, list, packages = new Set()) {
  const found = new Set(list.map((d) => d.file));
  const x = { repo: { ...repo, files: repo.files, cache: new Map() }, units: new Map() };
  /** Whether the code says it: first in the text as it is, and then with its comments taken out, and its texts where the pattern has none. */
  const says = (what, p, text) => {
    if (typeof what === "function") return !/\.min\.js$/.test(p) && what(unit(x, p));
    const all = Array.isArray(what) ? what : [what];
    return all.every((re) => re.test(text)) && all.every((re) => re.test(/["']/.test(re.source) ? unit(x, p).code : unit(x, p).bare));
  };
  /** The frameworks to name, with their languages. */
  const not = new Map();
  /** Of those read in part: used and nothing found there, and those a way in was found of. */
  const silent = new Map();
  const read = new Set();
  // (beside a site whose ways in are listed there can be a second server in another language)
  const dumb = SERVES.filter(([, lang]) => !list.some((d) => lang.test(d.file)));
  const rack = dumb.some((x) => x[0] === "Ruby") ? repo.paths.find((p) => /(?:^|\/)config\.ru$/.test(p) && !TOOLING.test(p)) : null;
  const serves = new Map(rack ? [["Ruby", rack]] : []);
  const workers = [];
  const roots = [...repo.conf.keys()].filter((p) => /(?:^|\/)wrangler\.(?:toml|jsonc?)$/.test(p)).map((p) => p.slice(0, p.lastIndexOf("/") + 1)).sort((a, b) => b.length - a.length);
  for (const [p, text] of repo.files) {
    if (/\.(?:config|setup)\.\w+$/.test(p) || TOOLING.test(p)) continue;
    for (const [name, lang, code] of NOT_READ) if (lang.test(p) && says(code, p, text)) not.set(name, lang);
    for (const [name, lang, code, unread, its] of PART_READ) {
      if (!lang.test(p)) continue;
      if (found.has(p) && its.test(text)) read.add(name);
      if (says(code, p, text)) (unread?.test(text) ? not : silent).set(name, lang);
    }
    for (const [name, lang, code, also] of dumb) if (!serves.has(name) && lang.test(p) && code.test(text) && (!also || also(p, text))) serves.set(name, p);
    // (a Worker beside another app: its own folder, or the one its settings are in, is what it is known by)
    const worker = JS.test(p) && /\bfetch\b|\bWorkerEntrypoint\b/.test(text) && /\bexport\b|\baddEventListener\b/.test(text) ? workerOf(p, unit(x, p)) : null;
    // (`export default { fetch: load, save }` is a front end's own helper, but where the settings of a Worker are)
    if (worker === "own" || (worker && (HANDED.test(text) || roots.some((dir) => p.startsWith(dir))))) {
      const root = worker === "handed" ? "" : (roots.find((dir) => p.startsWith(dir)) ?? p.slice(0, p.lastIndexOf("/") + 1));
      if (!list.some((d) => d.file.startsWith(root) && JS.test(d.file)) && !workers.some((w) => w.startsWith(root))) workers.push(p);
    }
  }
  for (const [name, lang] of silent) if (!read.has(name)) not.set(name, lang);
  // (the package alone tells it too: Symfony's ways in can stand in a settings file, beside an old page of PHP that is listed)
  const asks = new Set(repo.paths.filter((p) => /(?:^|\/)(?:composer|package)\.json$/.test(p) && !NOT_OURS.test(p) && !TOOLING.test(p)).slice(0, 100).flatMap((p) => asksFor(repo.conf.get(p) ?? readOwn(repo.cwd, p, 200_000) ?? "")));
  for (const [name, lang, , pack] of NOT_READ) if (pack && (packages.has(pack) || asks.has(pack))) not.set(name, lang);
  const names = [...not.keys()];
  const out = names.length ? [`This app uses ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}, whose ways in are not read yet. They are not in the list, and who may use them was not checked.`] : [];
  if (workers.length && !serves.has("JavaScript") && !list.some((d) => JS.test(d.file))) serves.set("JavaScript", workers[0]);
  // (a framework that is named above explains its own language)
  const left = [...serves].filter(([, p]) => ![...not.values()].some((lang) => lang.test(p)));
  if (left.length) out.push(`${list.length || names.length ? `No way in was found in the ${left.map((x) => x[0]).join(" and ")} code here` : "No way into this app was found"}, and ${left.map((x) => x[1]).join(" and ")} ${left.length > 1 ? "look like they answer" : "looks like it answers"} requests. It may be written in a way this check does not know, so who may come in there was not checked.`);
  const more = workers.filter((p) => ![...serves.values()].includes(p));
  if (more.length) out.push(`${more.slice(0, 3).join(", ")}${more.length > 3 ? ` and ${more.length - 3} more` : ""} ${more.length > 1 ? "look like they answer" : "looks like it answers"} requests, and no way in was found there. So who may come in there was not checked.`);
  const places = atUnread(x, repo, list).filter((at) => !left.some(([, p]) => at.startsWith(`${p}:`)));
  if (places.length) out.push(`${places.slice(0, 3).join(", ")}${places.length > 3 ? ` and ${places.length - 3} more files` : ""} ${places.length > 1 ? "put up ways in at addresses" : "puts up ways in at an address"} that could not be read. They are not in the list, and who may use them was not checked.`);
  return out;
}

/** What a person does not see and a terminal or a model reads: control and direction codes, tags, fillers. */
const UNSEEN = /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** Where a key can stand in a route's or a file's own name. */
const HIDDEN_IN = { file: hideFile, way: hideWay, route: hideWay, note: hide, from: hideWay, by: hide };

/**
 * The result with every text in it made harmless to print: file names, routes and lines of code are the project's, and
 * could hold what repaints a terminal or starts a line of its own in the coding agent's words. A line break stays only
 * in the text of a file to add (`put`), which is ours.
 */
export function tame(x, lines = false) {
  if (typeof x === "string") return (lines ? x : x.includes("\n") ? x.split("\n").map((l) => l.trim()).filter(Boolean).join(" ") : x).replace(UNSEEN, (ch) => (ch === "\t" ? " " : ""));
  if (Array.isArray(x)) return x.map((v) => tame(v, lines));
  if (x instanceof Map) return new Map([...x].map(([k, v]) => [tame(k), tame(v, lines)]));
  if (x && typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, tame(typeof v === "string" && HIDDEN_IN[k] ? HIDDEN_IN[k](v) : v, lines || k === "put" || k === "stopgap")]));
  return x;
}

/** The longest one request to a public list may take, and all of them together, in ms. */
const LONGEST = 25_000;
const ALL = 120_000;
/** The most packages asked about. */
const MAX_ASKED = 30_000;

/** `f` with an end: a place that let two requests in a row run out of time is not asked again (`slow` gets its name). */
function patient(ask, slow) {
  let until = 0; // (from the first question on: the history is read before it)
  const missed = new Map();
  return async (url, init) => {
    const host = new URL(url).host;
    until ||= Date.now() + ALL;
    const left = Math.min(LONGEST, until - Date.now());
    if (left <= 0 || (missed.get(host) ?? 0) >= 2) {
      slow.add(host);
      throw new Error(`${host} is too slow`);
    }
    const from = Date.now();
    try {
      const r = await ask(url, { signal: AbortSignal.timeout(left), ...init });
      missed.delete(host);
      return r;
    } catch (e) {
      if (Date.now() - from >= left - 50) missed.set(host, (missed.get(host) ?? 0) + 1);
      throw e;
    }
  };
}

/** `f` that asks for an advisory once, however many parts of the check want it. */
function readOnce(f) {
  const had = new Map();
  return async (url, init) => {
    if (!String(url).startsWith(OSV_VULN)) return f(url, init);
    if (!had.has(url)) {
      const asked = f(url, init).then(async (r) => ({ ok: r.ok, status: r.status, body: r.ok ? await r.json() : null }));
      had.set(url, asked);
      // one that failed is asked again by whoever wants it next
      asked.then((x) => x.ok || had.delete(url), () => had.delete(url));
    }
    const x = await had.get(url);
    return { ok: x.ok, status: x.status, json: async () => x.body };
  };
}

/** everyKey within its time, or null. */
function attemptKeys(repo, facts) {
  try {
    return within(20_000, () => everyKey(repo, facts));
  } catch {
    return null;
  }
}

/**
 * Runs the whole check on a folder. `say(step)`: called as each part begins. `deps`: { fetchFn, now }.
 * @param {string} cwd
 */
export async function runCheck(cwd, { say = () => {}, deps = {} } = {}) {
  const ask = deps.fetchFn ?? globalThis.fetch;
  // (a source that does not answer is said to be down, never waited for without an end)
  const slow = new Set();
  const f = readOnce(patient(ask, slow));
  const now = deps.now ?? new Date();
  const gaps = [];
  // three kinds: what the project is like (`gaps.push`), what makes "nothing found" no answer for all of it (`part`), and
  // what this check failed to do (`miss`: the exit code is not 0 then)
  let whole = true;
  let done = true;
  const part = (text) => void (gaps.push(text), (whole = false));
  const miss = (text) => void (part(text), (done = false));
  say("reading your code");
  // the screen draws its first line before the reading, which holds the process for a second or two
  await new Promise((r) => setTimeout(r, 0));
  // (a folder that says its history is somewhere else is read without git)
  const history = ownHistory(cwd);
  let facts = null;
  try {
    facts = within(20_000, () => collectRepoFacts(cwd, { runGit: (args, dir) => (history ? gitNow(args, dir, 3000) : null) }));
  } catch {
    miss("The project's files could not be searched for keys.");
  }
  const owner = facts?.git.github?.split("/")[0] ?? null;
  const repo = readRepo(cwd, owner, history);
  // (a link's own target is not a file of this project)
  const own = new Set(repo.paths);
  if (facts) facts.secrets = (facts.secrets ?? []).filter((s) => own.has(s.file));
  const keys = facts && attemptKeys(repo, facts);
  if (keys) facts.secrets = keys.secrets.filter((s) => own.has(s.file));
  else if (facts) miss("Not every file could be searched for keys.");
  if (keys?.left.length) part(`${many(keys.left.length, "file")} too long to search for keys: ${keys.left.slice(0, 3).join(", ")}${keys.left.length > 3 ? "..." : ""}`);
  const { found, aside, nameless, failed } = allHoles(repo, facts);
  if (nameless.length) gaps.push(`A genclass-ignore comment that names no rule sets nothing aside: ${nameless.slice(0, 3).join(", ")}${nameless.length > 3 ? ` and ${nameless.length - 3} more` : ""}. Write genclass-ignore and the rule's name (--all shows it).`);
  if (failed.length) miss(`Some rules broke on this project and found nothing: ${failed.join(" · ")}. Please tell us: support@genclass.dev.`);
  if (repo.left.length) part(`${many(repo.left.length, "file")} too large to read: ${repo.left.slice(0, 3).join(", ")}${repo.left.length > 3 ? "..." : ""}`);
  for (const text of partly(repo)) part(text);
  if (repo.inner.length) part(`${many(repo.inner.length, "repository", "repositories")} inside this one ${repo.inner.length === 1 ? "was" : "were"} not read: ${repo.inner.slice(0, 3).join(", ")}${repo.inner.length > 3 ? "..." : ""}. Run the check in there too.`);
  const attempt = (fn, fallback, what) => {
    try {
      return fn();
    } catch {
      miss(what);
      return fallback;
    }
  };
  const map = attempt(() => inTime(repo, doors), { doors: [], gate: null, gates: [] }, "The ways into the app could not be listed.");
  const flows = new Map([...repo.conf].filter(([p]) => /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(p)));
  const marks = attempt(() => inTime(repo, (x) => intruders(x.conf, x.paths)), [], "The marks of an earlier attack could not be looked for.");
  const stack = attempt(() => inTime(repo, stackOf), { names: [], manager: "npm", host: null, framework: null }, "The framework could not be told.");
  const unread = [];
  const seen = { ties: new Set(), npmrc: false };
  const owners = ownersOf(history ? gitNow(["remote", "-v"], cwd, 3000) : null);
  // (a name the settings or the lockfiles of before show to be private is private today too: they are read first)
  const inGit = history && !!facts?.git.repo;
  const codeKeys = new Set((facts?.secrets ?? []).map((s) => `${s.kind}|${s.file}`));
  const keysBefore = inGit ? pastSecrets(cwd, codeKeys, undefined, new Set(facts?.git.tracked ?? [])).catch(() => null) : null;
  const scopes = privateScopes(repo, seen);
  const list = inGit ? await settingsBefore(cwd).catch(() => null) : null;
  let before = null;
  try {
    before = list && within(LOCK_TIME, () => heldBefore(list, { owner, seen }));
  } catch {
    // as when git could not tell them all
  }
  const apart = { elsewhere: new Set([...scopes, ...(before?.now.elsewhere ?? [])]), owner, modules: [...owners, ...(before?.now.modules ?? [])], seen, programs: repo.files };
  let locks = readLocks(cwd, repo.paths, unread, apart);
  const asks = (c) => `${c.eco}|${c.eco === "PyPI" ? pyName(c.name) : c.name}`;
  const past = !inGit ? null : await lockHistory(cwd, locks.filter((l) => !l.loose).map((l) => l.file), {
    ...apart, elsewhere: new Set([...apart.elsewhere, ...(before?.then.elsewhere ?? [])]), modules: [...new Set([...apart.modules, ...(before?.then.modules ?? [])])],
    // (names that are asked about for today's lists are asked about for the old ones too, whatever the settings said then)
    asked: new Set(locks.flatMap((l) => l.components.map(asks))),
  }).catch(() => null);
  /** Names of today's lists that only an older lockfile shows to be private. */
  const late = new Set();
  if (past) for (const l of locks) {
    const own = new Set(notOurs(l, { kept: past.kept, hidden: past.hidden, theirs: scopesOf(past.kept) }, apart));
    for (const c of own) late.add(asks(c));
    if (own.size) l.components = l.components.filter((c) => !own.has(c));
  }
  if (late.size) Object.assign(apart, { partly: true, private: (apart.private ?? 0) + late.size });
  locks = locks.filter((l) => !l.loose || l.components.length);
  const every = mergeLocked(locks.flatMap((l) => l.components));
  // (the app's own first: that is what is left when a project has more than can be asked about)
  const components = every.length > MAX_ASKED ? every.sort((a, b) => Number(a.dev === true) - Number(b.dev === true)).slice(0, MAX_ASKED) : every;
  if (every.length > components.length) miss(`${many(every.length - components.length, "package")} of ${every.length.toLocaleString("en-US")} were not looked up: there are more than this check asks about.`);
  const ours = repo.paths.filter((p) => !NOT_OURS.test(p));
  const held = new Map();
  /** The names a list that was read holds, with those of the lists it takes in; null for one that was not read. (Asked for every name of the list beside it: put together once.) */
  const holds = (p) => {
    if (held.has(p)) return held.get(p);
    const files = new Set([p]);
    for (const f of files) for (const to of apart.takes.get(f) ?? []) files.add(to);
    held.set(p, apart.names.has(p) ? new Set([...files].flatMap((f) => [...(apart.names.get(f) ?? [])])) : null);
    return held.get(p);
  };
  const { other, bare: open } = attempt(() => inTime(repo, () => listsNotRead(ours, (p) => repo.conf.get(p) ?? readOwn(cwd, p), holds)), { other: [], bare: [] }, "Whether every list of packages here is one this check reads could not be told.");
  const ecoAt = (p) => ecoOf(apart.kindOf(p));
  const inLists = new Set([...apart.names].flatMap(([p, names]) => [...names].map((n) => `${ecoAt(p)}|${n}`)));
  const built = attempt(() => inTime(repo, (x) => namedInBuild(x.conf, (eco, n) => inLists.has(`${eco}|${n}`))), [], "What your Dockerfiles install by name could not be read.");
  const said = (p) => other.includes(p) || open.includes(p) || unread.includes(p) || (apart.names.has(p) && (ecoAt(p) !== "PyPI" || holds(p).size > 0));
  const used = attempt(() => inTime(repo, (x) => usesNoList(x.files, ours, said)), [], "Whether your code uses packages that no list names could not be told.").filter((x) => !built.some(([, names]) => names.includes(x[1])));
  const named = (list) => `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}`;
  /** " (pypi.acme.example)": hosts, each part of one that is a key taken out. */
  const inBrackets = (hosts) => { const all = [...new Set(hosts.filter(Boolean).map((h) => h.split(".").map(hide).join(".")))]; return all.length ? ` (${named(all)})` : ""; };
  // (a wrong folder in somebody's CI must not pass for ever)
  if (!repo.files.size && !repo.conf.size && !locks.length && !unread.length && !other.length && !open.length) miss("No code, no settings and no list of packages was found here. Is this the right folder?");
  for (const text of attempt(() => inTime(repo, (x) => waysNotRead(x, map.doors, new Set(every.filter((c) => !c.dev).map((c) => c.name)))), [], "Whether every framework here is one this check reads could not be told.")) part(text);
  if (unread.length) miss(`${unread.some((p) => posix.basename(p) === "package.json") ? many(unread.length, "list of packages", "lists of packages") : many(unread.length, "lockfile")} could not be read, so what ${unread.length === 1 ? "it installs" : "they install"} was not checked: ${named([...new Set(unread)])}.`);
  // (an address can hold a password, and a file's name what somebody pasted there: of the one only the host is shown)
  const away = [...new Set((apart.away ?? []).filter((x) => !x[2]).map(([file, , ]) => file))];
  if (away.length) part(`${named(away)} ${away.length === 1 ? "takes" : "take"} in a list that is kept elsewhere${inBrackets(apart.away.map((x) => x[1]))}, so what that one names was not checked.`);
  for (const [file, , to] of (apart.away ?? []).filter((x) => x[2]).slice(0, 3)) part(`${file} takes in ${to}, which could not be read, so the versions it asks for were not checked.`);
  if (other.length) miss(`This check does not know ${other.length === 1 ? "this list" : "these lists"} of packages, so what ${other.length === 1 ? "it installs" : "they install"} was not checked: ${named(other)}.`);
  if (apart.skipped) miss(`${many(apart.skipped, "entry", "entries")} of ${named(apart.in ?? [])} could not be told, and ${apart.skipped === 1 ? "was" : "were"} not checked.`);
  if (apart.open) part(`${many(apart.open, "package")} ${apart.open === 1 ? "is" : "are"} asked for with no exact version, so which one is installed could not be told. A lockfile says it.`);
  if (apart.several) gaps.push(`${apart.several[0]} are in one folder: both were checked, only one is what gets installed.`);
  const lefts = repo.paths.filter((p) => lockKind(p) && NOT_OURS.test(p) && !/(?:^|\/)(?:node_modules|vendor)\//.test(p));
  if (lefts.length) gaps.push(`${many(lefts.length, "lockfile")} in ${lefts.length === 1 ? "a folder" : "folders"} for tests, examples or built files ${lefts.length === 1 ? "was" : "were"} left out: ${named(lefts)}.`);
  // (where nothing at all of a list could be looked up, or a good part not, "no known flaw" would be said of it unseen)
  if (apart.private) (apart.partly ? part : (text) => gaps.push(text))(`${many(apart.private, "package")} from a private place ${apart.private === 1 ? "was" : "were"} not looked up, so that ${apart.private === 1 ? "its name stays" : "their names stay"} on this machine.`);
  if (apart.unsure) part(`${many(apart.unsure, "package")} may come from a private place: the settings ${apart.here ? "here" : "this project had before"} name one, and not which packages are from there. So ${apart.unsure === 1 ? "it was not looked up and its name stays" : "they were not looked up and their names stay"} on this machine. If ${apart.unsure === 1 ? "it is" : "they are"} public, ${apart.unsure === 1 ? "a flaw in it is" : "flaws in them are"} not in this list.`);
  if (apart.near) part(`${many(apart.near, "package")} may be your own: not every folder of the workspace could be looked through, and no lockfile here holds ${apart.near === 1 ? "it. So it was not looked up and its name stays" : "them. So they were not looked up and their names stay"} on this machine.`);
  if (apart.cut) part("Not every settings file here could be read, and one of them could name a private registry. So packages that may be private were not looked up.");
  if (apart.maybe) part(`${many(apart.maybe, "Python package")} may come from an index this check does not know as a public one${inBrackets(apart.hosts ?? [])}, so ${apart.maybe === 1 ? "it was not looked up and its name stays" : "they were not looked up and their names stay"} on this machine. Only packages everybody knows, like requests, were.`);
  // (what is certain of one list is not said of another)
  const sure = (apart.thin ?? []).filter((x) => x.why);
  const unsure = (apart.thin ?? []).filter((x) => !x.why);
  const write = "To have it checked, write the list with pip-compile or pip freeze.";
  const brings = (x) => `(${x.why[0]} brings in ${x.why[1]})`;
  if (sure.length === 1) part(`${sure[0].file} does not name everything that gets installed ${brings(sure[0])}, so what your packages bring in was not checked. ${write}`);
  else if (sure.length) part(`These lists do not name everything that gets installed, so what your packages bring in was not checked: ${named(sure.map((x) => `${x.file} ${brings(x)}`))}. ${write}`);
  if (unsure.length) part(`${named(unsure.map((x) => x.file))} may name only the packages you picked. Then what those bring in was not checked. ${write}`);
  if (apart.part) part(`${named(apart.part.map((x) => x.file))} ${apart.part.length === 1 ? "is" : "are"} written for ${apart.part[0].by}, which does not name everything your modules bring in, so that was not checked. After "go mod tidy -go=1.17" the file names it.`);
  if (open.length) part(`${named(open)} ${open.length === 1 ? "names" : "name"} packages that no lockfile beside ${open.length === 1 ? "it holds" : "them holds"}, so which versions are installed could not be told, and they were not checked.`);
  for (const [file, , hosts] of built.filter((x) => x[2].length).slice(0, 3)) part(`${file} installs from an address${inBrackets(hosts)}, so what is there was not checked.`);
  for (const [file, names] of built.filter((x) => x[1].length).slice(0, 3)) part(`${file} installs ${named(names)} by name, and no list here holds ${names.length === 1 ? "it, so it was" : "them, so they were"} not checked.`);
  for (const [file, name, lang] of used) part(`${file} uses ${name}, and no list of packages for ${lang} was found here, so none of them was checked.`);
  const loose = locks.filter((l) => l.loose && !l.lacks);
  if (!components.length && !unread.length && !other.length && !open.length && !away.length && !built.length && !used.length && !apart.private && !apart.open && !apart.maybe && !apart.unsure && !apart.near) part("No lockfile this check can read was found, so no package was checked.");
  else if (loose.length) part(`${named(loose.map((l) => l.file))} ${loose.length === 1 ? "has" : "have"} no lockfile: the lowest versions allowed there were checked, not the ones installed, nor what they bring in.`);
  for (const l of locks.filter((l) => l.lacks).slice(0, 3)) part(`${l.file} asks for ${named(l.components.map((c) => c.as ?? c.name))}, which ${l.lacks} does not hold: the lowest version allowed was checked, not the one installed. Install again, and the lockfile holds it.`);

  say(`looking up ${many(components.length, "package")}`);
  const files = locks.filter((l) => !l.loose).map((l) => l.file);
  // (an action of the repository's own owner may be private: its name stays here, whatever name the remote gives the host.
  // On a server of the company's own every action can be one of its own: only those everybody uses are asked about there)
  const allActions = actionsUsed(flows);
  const ofOwner = new Set([...owners.map((x) => x.slice(x.indexOf("/") + 1)), ...(owner ? [owner.toLowerCase()] : [])]);
  const server = owners.length > 0 && !owners.some((x) => CODE_HOSTS.includes(x.slice(0, x.indexOf("/"))));
  const by = (a) => a.name.split("/")[0].toLowerCase();
  const others = allActions.filter((a) => !ofOwner.has(by(a)));
  const theirs = server ? others.filter((a) => ACTIONS.has(by(a))) : others;
  const inHouse = new Set(others.filter((a) => !theirs.includes(a)).map((a) => a.name.toLowerCase()));
  if (inHouse.size) part(`${many(inHouse.size, "GitHub Action")} may be your company's own, since this repository is on a server of its own. So ${inHouse.size === 1 ? "it was not looked up and its name stays" : "they were not looked up and their names stay"} on this machine.`);
  const asked = new Set([...new Set(theirs.map((a) => a.name.toLowerCase()))].slice(0, 200));
  const actions = theirs.filter((a) => asked.has(a.name.toLowerCase()));
  if (actions.length < theirs.length) miss("Only the first 200 GitHub Actions were looked up.");
  if (past) {
    const today = new Set(components.map(asks));
    // (where the settings of then could not be read, a name that is in no list of today could be a private one)
    const some = before ? past.past : past.past.filter((x) => today.has(asks(x)));
    if (some.length < past.past.length) part("The settings this project had before could not all be read, so packages that only its older lists hold were not looked up: they may be from a private place.");
    // (a name that is private in one list is private in the lists of before too, whatever they were)
    const kept = new Set([...apart.kept, ...past.kept]);
    const theirs = scopesOf(kept);
    past.past = some.filter((x) => !late.has(asks(x)) && (x.eco === "PyPI" ? !apart.hidden.has(pyName(x.name)) && !past.hidden.has(pyName(x.name)) : x.eco !== "npm" || x.shown || !(kept.has(x.name) || theirs.has(x.name.split("/")[0]))));
    // (one of them can be asked about all the same: today's lockfile has it from the public registry)
    if (past.private && !apart.private) gaps.push(`Packages from a private place that this project had before were not looked up${past.told ? "" : ", so that their names stay on this machine"}.`);
    else if (past.unsure && !apart.unsure && !apart.maybe) gaps.push("Packages that this project had before and that may be from a private place were not looked up, so that their names stay on this machine.");
    if (past.past.length > MAX_ASKED) past.cut = !!(past.past.length = MAX_ASKED);
  }
  const [r, ranAdv, old, act] = await Promise.all([
    lookUp(f, components, now, { facts: exploitFacts }).catch(() => null),
    // what is there now was there before too: both look-ups run at once, and an advisory is read once (`f`)
    past?.past.length ? advisories(f, past.past).catch(() => null) : null,
    keysBefore,
    actions.length ? actionAnswers(f, actions).catch(() => ({ ok: false, by: new Map() })) : { ok: true, by: new Map() },
  ]);
  const kev = r?.kev ?? [];
  const packages = r?.packages ?? [];
  if (components.length && !r?.sources.osv) miss("The list of known flaws (OSV) did not answer, so no package was checked. Try again in a minute.");
  if (!r?.sources.kev) miss("CISA's list of flaws used in real attacks did not answer.");
  if (r?.sources.unread) {
    const of = packages.filter((p) => p.flaws.some((x) => x.unread)).map((p) => `${p.name} ${p.version}`);
    miss(`${many(r.sources.unread, "advisory", "advisories")} could not be read in full${of.length ? `: about ${named(of)}` : ""}.`);
  }
  if (r?.packages.length && !r.sources.targets) miss("The versions to go to could not be checked for flaws of their own.");
  if (r && !r.sources.epss) gaps.push("FIRST's chances of an attack (EPSS) did not all answer.");
  if (r && !r.sources.exploits) gaps.push("The CVE records did not all answer, so a public exploit may not be named.");
  if (r && r.sources.versions < r.sources.versions_asked) gaps.push(`The newest release of ${many(r.sources.versions_asked - r.sources.versions, "package")} could not be looked up.`);
  if (slow.size) gaps.push(`Too slow today, and not waited for any longer: ${[...slow].join(", ")}.`);
  if (old?.places.length) found.set("secret-past", old.places);
  if (old?.still.length) found.set("secret-live", [...(found.get("secret-live") ?? []), ...old.still]);
  if (old && !old.commits && old.of) part("The history was not searched for keys: it took too long.");
  else if (old && old.commits < old.of) part(`Keys were looked for in the newest ${old.commits.toLocaleString("en-US")} of ${old.of.toLocaleString("en-US")} commits${old.from ? `, back to ${old.from.slice(0, 10)}` : ""}.`);
  if (past?.shallow) part("This copy holds only the newest part of the history, so what the project ran before, and keys taken out of the code since, could not be read. In CI, fetch all of it (actions/checkout: fetch-depth: 0).");
  if (r?.sources.versions_left) gaps.push(`Newer releases were looked up for ${many(r.sources.versions_asked, "package")}, not for the other ${r.sources.versions_left.toLocaleString("en-US")}.`);
  if (r?.sources.exploits_left) gaps.push(`${many(r.sources.exploits_left, "flaw")} ${r.sources.exploits_left === 1 ? "was" : "were"} not asked about for a public exploit: there are more than this check asks about.`);
  if (!inGit) gaps.push(facts?.git.repo ? "This folder's .git leads to another place, so its history was not read." : "This folder is not in git, so what the project ran before could not be read.");

  const uses = attempt(() => inTime(repo, (x) => usesOf(x.files)), new Map(), "Where your code uses each package could not be read.");
  const bare = new Set(allActions.unknown);
  if (bare.size) part(`${many(bare.size, "GitHub Action")} ${bare.size === 1 ? "is" : "are"} pinned to a commit with no version beside it, so ${bare.size === 1 ? "it" : "they"} could not be looked up: ${named([...bare])}.`);
  if (!act.ok) miss("The GitHub Actions in your workflows could not all be looked up.");
  const actionPackages = byPackage(actionFindings(act, actions, kev, now));
  let ran = null;
  if (past?.past.length) {
    if (ranAdv) ran = { from: past.from, versions: past.past.length, commits: past.commits, cut: past.cut || !!past.shallow, exposures: exposures(past.past, ranAdv.osv, kev, now) };
    else miss("The versions this app ran before could not be looked up.");
    if (past.cut) part(`What this app ran before ${String(past.from).slice(0, 10)} was not read: its lockfiles changed too often.`);
  }
  const up = attempt(() => inTime(repo, (x) => shields(x, { found, doors: map.doors, locks: files })), [], "The shields could not be read.");
  if (repo.more?.length) miss(`Not listed: ${repo.more.join(", ")}.`);
  if (repo.slow?.length) miss(`${many(repo.slow.length, "file")} took too long to read and ${repo.slow.length === 1 ? "was" : "were"} left out: ${[...new Set(repo.slow)].slice(0, 5).join(", ")}.`);
  const items = itemsOf({ found, packages: [...packages, ...actionPackages], marks, uses, kev, now, stack: stack.names, host: stack.host, locks, repo, other: apart.other });
  return tame({
    checked: now.toISOString(), cwd, stack: { ...stack, spaces: repo.paths.filter((p) => posix.basename(p) === "pnpm-workspace.yaml").map(folderOf) },
    read: { source: repo.files.size, config: repo.conf.size, packages: components.length, lockfiles: locks.map((l) => l.file), aside },
    items, doors: map.doors, gate: map.gate, gates: map.gates ?? [], name: clean(facts?.name ?? "", 60) || null, shields: up, packages, updates: r?.updates ?? [], components, ran,
    // (`osv` null: there was no package to ask about, so it was not asked)
    sources: { ...(r?.sources ?? { kev: false }), osv: components.length || actions.length ? (!components.length || !!r?.sources.osv) && act.ok : null, actions: act.ok }, gaps: gaps.map(hideFile), found,
    // (no lockfile is a project without packages; a list that did not answer is a check that did not happen)
    // and a list of packages that was not read, or read in part, is one that did not happen either
    // `whole`: nothing was left out that could hold a hole; `done`: the check did all it does
    whole, done,
    checkedPackages: (!components.length || !!r?.sources.osv) && !unread.length && !other.length && !apart.skipped && !r?.sources.unread,
  });
}
