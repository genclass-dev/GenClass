// The lists of packages whose exact versions this check cannot tell: a lockfile of a kind it does not read, a project's
// own list with no lockfile that holds what it names, packages a Dockerfile installs by name, and code that uses
// packages no list names. They are said under "Not checked" (check.mjs), so that nobody takes their silence for a clean
// result.
//
// Invariants:
// - Only names of files, of packages and of hosts come out, never a line of a file; and they are said on this machine, never sent.
// - A list that names no package is not one to miss: a pyproject.toml with nothing but settings is left out. So is one
//   whose packages are all in a list beside it that was read, and what only builds the project (pip, poetry, pnpm).
// - The time grows with the length of the files and no faster: every pattern is bounded.

import { posix } from "node:path";
import { hostOf, knownPython, pyName } from "../../../../telemetry-worker/src/cyber-lock.mjs";
import { TOOLING } from "./base.mjs";

/** Lists of a kind that is not read, whatever is in them. */
const UNREAD = /(?:^|\/)(?:Pipfile\.lock|pdm\.lock|pylock(?:\.[\w-]+)?\.toml|packages\.lock\.json|packages\.config|gradle\.lockfile|pom\.xml|build\.gradle(?:\.kts)?|bun\.lockb|deno\.lock|mix\.lock|pubspec\.lock|Podfile\.lock|Package\.resolved)$/i;

/** One part of a TOML file, from its heading to the next one. Its keys, one a line, are what is asked about. */
const part = (text, heading) => {
  const at = text.search(new RegExp(`^[ \\t]*\\[${heading}\\][ \\t]*(?:#.*)?$`, "m"));
  if (at < 0) return "";
  const from = text.indexOf("\n", at);
  if (from < 0) return "";
  const end = text.slice(from).search(/\n[ \t]*\[[^\]\n]+\]/);
  return text.slice(from, end < 0 ? undefined : from + end);
};
/** Whether a part of a TOML file has a key other than the language's own version. */
const hasKeys = (text) => /^[ \t]*(?!python\b|#)["\w][\w."-]*[ \t]*=/m.test(text);

/** The name a line of a Python list begins with: `Flask[async]>=2; python_version > "3"` -> "flask", or null. */
const nameIn = (x) => { const m = /^\s{0,40}([A-Za-z0-9][\w.-]{0,100})\s{0,9}(?:\[[^\]]{0,200}\]\s{0,9})?(?:$|[=<>!~;@(,#\s])/.exec(x)?.[1]; return m ? pyName(m) : null; };
/** The keys of a part of a TOML file, the language's own version left out. */
const keys = (text) => [...text.matchAll(/^[ \t]{0,40}"?([A-Za-z0-9][\w.-]{0,100})"?[ \t]{0,40}=/gm)].map((m) => pyName(m[1])).filter((n) => n !== "python" && n !== "python-version" && n !== "python-full-version");
/** The texts of the list that begins at `from`, up to its closing bracket: `["django==5.2", "x"]`, over as many lines as it takes. */
const texts = (text, from) => {
  const out = [];
  for (const m of text.slice(from, from + 60_000).matchAll(/#[^\n]*|"([^"\n]{0,300})"|'([^'\n]{0,300})'|\]/g)) {
    if (m[0] === "]") break;
    if (m[1] ?? m[2]) out.push(m[1] ?? m[2]);
  }
  return out;
};
/** The names in the lists of a part of a TOML file, under the keys `key` matches. */
const listed = (text, key) => [...text.matchAll(new RegExp(`^[ \\t]{0,40}${key}[ \\t]{0,40}=[ \\t]{0,40}\\[`, "gm"))].slice(0, 100).flatMap((m) => texts(text, m.index + m[0].length)).map(nameIn).filter(Boolean);

const pyproject = (text) => [...listed(part(text, "project"), "dependencies"), ...keys(part(text, "tool\\.poetry\\.dependencies"))];
/** What only its developers use of it. */
const pyprojectDev = (text) => [
  ...listed(part(text, "dependency-groups"), "[\\w.-]{1,100}"),
  ...[...text.matchAll(/^[ \t]*\[(tool\.poetry\.group\.[\w-]{1,100}\.dependencies)\]/gm)].slice(0, 50).flatMap((m) => keys(part(text, m[1].replace(/\./g, "\\.")))),
];
/** setup.py: the texts behind `install_requires=`, or behind the name that stands there. Null when it is made by a call, so that what it holds is not written there. */
const setupPy = (text) => {
  const m = /\binstall_requires["']?\s{0,9}[=:]\s{0,9}(\[|[A-Za-z_]\w{0,80})/.exec(text);
  if (!m) return [];
  if (m[1] === "[") return texts(text, m.index + m[0].length).map(nameIn).filter(Boolean);
  const list = new RegExp(`(?:^|\\n)[ \\t]{0,40}${m[1]}\\s{0,9}=\\s{0,9}\\[`).exec(text);
  return list ? texts(text, list.index + list[0].length).map(nameIn).filter(Boolean) : null;
};
/** setup.cfg: the lines under `install_requires` of [options]. */
const setupCfg = (text) => {
  const m = /^install_requires[ \t]{0,40}=([^\n]{0,1000}(?:\n(?:[ \t][^\n]{0,1000})?){0,2000})/m.exec(part(text, "options"));
  return m ? m[1].split("\n").map(nameIn).filter(Boolean) : [];
};
/** The names of a requirements file: requirements.in, which pip-compile makes the list of exact versions from. (It leaves out what it calls unsafe to pin, and says so in a comment.) */
const reqsIn = (text) => text.split(/\r?\n/).filter((l) => l.length < 1000).map(nameIn).filter((n) => n && !/^(?:pip|setuptools|distribute|wheel)$/.test(n));
/** What only builds a project or runs beside it, in a conda environment, with pip, npm or gem. */
const TOOLS = new Set("python python-dateutil-stubs pip setuptools wheel uv poetry poetry-core pipenv pdm pip-tools virtualenv build hatch hatchling pipx flit cython ninja cmake conda conda-build nodejs npm pnpm yarn corepack bun node-gyp node-pre-gyp turbo nx lerna rimraf typescript bundler rake foreman".split(" "));
/** conda's environment.yml: what stands under `dependencies:`, and under `pip:` in there. */
const conda = (text) => {
  const at = text.search(/^dependencies:[ \t]*(?:#.*)?$/m);
  if (at < 0) return [];
  const out = [];
  for (const l of text.slice(text.indexOf("\n", at) + 1).split(/\r?\n/)) {
    if (/^[^\s#-]/.test(l)) break;
    const m = /^\s{0,20}-\s{1,9}["']?(?:[\w./-]{1,60}::)?([A-Za-z0-9][\w.-]{0,100})(?=\s*(?:$|["'=<>!~[;#]|\s))/.exec(l.slice(0, 300));
    if (m) out.push(pyName(m[1]));
  }
  return out.filter((n) => !TOOLS.has(n));
};
const php = (text) => {
  try {
    const x = JSON.parse(text);
    return Object.keys({ ...x.require, ...x["require-dev"] }).some((name) => name.includes("/"));
  } catch {
    return false;
  }
};

/** What pip installs from, in a folder: the lists that may hold what a project's own list there names. */
const PY_BESIDE = /^(?:poetry\.lock|uv\.lock|pdm\.lock|Pipfile\.lock|pylock.*\.toml|.*requirements.*\.txt)$/i;
/**
 * The project's own lists: which file, and whether its text names a package (`lists`), or which ones (`names`, for
 * Python; `dev`, its developers' tools); the lockfiles that say what is installed when they are beside it, and those that
 * say it for every folder below (a workspace has one, at its top).
 */
const OWN = [
  { file: /(?:^|\/)pyproject\.toml$/i, names: pyproject, dev: pyprojectDev, beside: PY_BESIDE, above: /^uv\.lock$/i },
  { file: /(?:^|\/)Pipfile$/, names: (t) => keys(part(t, "packages")), dev: (t) => keys(part(t, "dev-packages")), beside: PY_BESIDE },
  { file: /(?:^|\/)setup\.py$/, names: setupPy, beside: PY_BESIDE, above: /^uv\.lock$/i },
  { file: /(?:^|\/)setup\.cfg$/, names: setupCfg, beside: PY_BESIDE, above: /^uv\.lock$/i },
  { file: /(?:^|\/)(?:[\w.-]*requirements[\w.-]*|requirements\/[\w.-]+)\.in$/i, names: reqsIn, beside: /\.txt$|^(?:poetry|uv|pdm)\.lock$/i, above: /^uv\.lock$/i },
  { file: /(?:^|\/)environment[\w.-]*\.ya?ml$/i, names: conda, beside: PY_BESIDE },
  { file: /(?:^|\/)composer\.json$/i, lists: php, beside: /^composer\.lock$/i },
  { file: /(?:^|\/)Gemfile$/, lists: (t) => /^[ \t]*gem[ \t(]+["']/m.test(t), beside: /^Gemfile\.lock$/i },
  { file: /(?:^|\/)[\w.-]+\.gemspec$/, lists: (t) => /\.add_(?:runtime_)?dependency[ \t(]{1,9}["']/.test(t), beside: /^Gemfile\.lock$/i },
  { file: /(?:^|\/)Cargo\.toml$/, lists: (t) => hasKeys(part(t, "(?:workspace\\.)?dependencies")), above: /^Cargo\.lock$/i },
  { file: /(?:^|\/)deno\.jsonc?$/, lists: (t) => /:\s{0,9}["'](?:npm|jsr):/.test(t), above: /^deno\.lock$/i },
  { file: /(?:^|\/)pubspec\.yaml$/, lists: (t) => /^dependencies:[ \t]*\n(?:[ \t]*(?:#[^\n]*)?\n){0,20}[ \t]{1,9}(?!flutter:|sdk:)\w/m.test(t), above: /^pubspec\.lock$/i },
  { file: /(?:^|\/)mix\.exs$/, lists: (t) => /\{\s{0,9}:\w{1,60}\s{0,9},\s{0,9}["']/.test(t), above: /^mix\.lock$/i },
  { file: /(?:^|\/)build\.sbt$/, lists: (t) => /["']\s{0,9}%%?\s{0,9}["']/.test(t) },
];
/** .NET keeps its packages in the project file itself, or in one list for all projects. */
const DOTNET = /(?:^|\/)(?:[^/]+\.(?:cs|fs|vb)proj|Directory\.Packages\.props)$/i;

/**
 * The lists among `paths` that say nothing this check can look up: `other`, of a kind it does not read, and `bare`, the
 * project's own list with no lockfile, or none that holds all it names. `read(path)` gives a file's text, or null;
 * `held(path)` the names a list for Python that was read holds (a Set, as pip compares them), or null.
 */
export function listsNotRead(paths, read, held = () => null) {
  const at = new Map();
  for (const p of paths) {
    const dir = posix.dirname(p);
    if (!at.has(dir)) at.set(dir, []);
    at.get(dir).push(posix.basename(p));
  }
  const beside = (dir, re) => (re ? (at.get(dir) ?? []).filter((f) => re.test(f)).map((f) => posix.join(dir, f)) : []);
  const over = (dir, re) => {
    const out = [];
    if (re) for (let d = dir; ; d = posix.dirname(d)) {
      out.push(...beside(d, re));
      if (d === "." || d === "/" || posix.dirname(d) === d) break;
    }
    return out;
  };
  const other = [];
  const bare = [];
  /** The project's own packages for Python: one of its folders that another one names is in no lockfile. */
  let mine = null;
  const isOwn = (n) => (mine ??= new Set(paths.filter((p) => /(?:^|\/)(?:pyproject\.toml|setup\.(?:py|cfg))$/.test(p)).slice(0, 500).map((p) => /^\s{0,40}name\s{0,9}=\s{0,9}["']?([\w.-]{1,100})/m.exec(read(p) ?? "")?.[1]).filter(Boolean).map(pyName))).has(n);
  for (const p of paths) {
    const dir = posix.dirname(p);
    if (UNREAD.test(p)) other.push(p);
    else if (DOTNET.test(p)) {
      if (!beside(dir, /^packages\.lock\.json$/i).length && /<Package(?:Reference|Version)\b/.test(read(p) ?? "")) other.push(p);
    } else {
      const kind = OWN.find((k) => k.file.test(p));
      if (!kind) continue;
      const locks = [...beside(dir, kind.beside), ...(kind.names ? beside(posix.join(dir, "requirements"), /\.txt$/i) : []), ...over(dir, kind.above)];
      if (!kind.names) {
        if (!locks.length && kind.lists(read(p) ?? "")) bare.push(p);
        continue;
      }
      const text = read(p) ?? "";
      const names = kind.names(text);
      // (a list of exact versions is often written without the tools)
      if (names && !names.length && (locks.length || !kind.dev?.(text).length)) continue;
      if (!locks.length) bare.push(p);
      // (one of a kind that is not read is named itself; what a list made by a call holds cannot be told)
      else if (names && locks.every((f) => !UNREAD.test(f) && held(f)) && names.some((n) => !locks.some((f) => held(f).has(n)) && !isOwn(n))) bare.push(p);
    }
  }
  return { other, bare };
}

/** What a Dockerfile installs by name: the command, what is behind it up to the next one, and the short options that take the next word as their value. */
const INSTALLS = [
  ["PyPI", /(?<![\w.-])(?:pip[\d.]{0,5}|uv\s{1,9}pip)["']?\s{1,9}install\s([^\n]{0,4000})/g, /^-[A-Za-z]{0,6}[rcitfepC]$/],
  ["npm", /(?<![\w.-])(?:(?:npm|pnpm)\s{1,9}(?:i|install|add)\s(?=[^\n]{0,400}(?:-g|--global)(?:\s|$))|yarn\s{1,9}global\s{1,9}add\s)([^\n]{0,4000})/g, /^-[Cw]$/],
  ["RubyGems", /(?<![\w.-])gem\s{1,9}install\s([^\n]{0,4000})/g, /^-[vsinpPg]$/],
];
/**
 * The long options that stand alone. Any other one without a `=` takes the next word as its value: that word is then no
 * package, and it can be a password. (`--no-binary` and pip's other two of that kind take one too.)
 */
const ALONE = /^--(?:no-(?!binary$|build-package$|binary-package$|build-isolation-package$)[\w-]+|upgrade|user|pre|prerelease|quiet|verbose|silent|debug|system|force(?:-reinstall)?|reinstall|ignore-(?:installed|requires-python|scripts|engines|platform)|require-(?:hashes|virtualenv)|prefer-(?:binary|offline|online|dedupe)|break-system-packages|disable-pip-version-check|use-pep517|compile(?:-bytecode)?|dry-run|isolated|exact|strict|native-tls|offline|all-extras|global|save(?:-dev|-exact|-optional|-prod|-peer|-bundle)?|production|prod|dev|legacy-peer-deps|strict-peer-deps|install-links|foreground-scripts|unsafe-perm|allow-root|frozen-lockfile|workspace-root|audit|fund|json|conservative|user-install|local|remote|both|minimal-deps|development|wrappers|env-shebang|clear-sources|document|explain|lock|suggestions)$/;

/**
 * Lines of a shell without the commands whose output stands in them, `$(...)` and `` `...` ``: a `$` is in their place,
 * and they are lines of their own at the end. (`gem install bundler -v "$(grep -A 1 'BUNDLED WITH' Gemfile.lock | tail -n 1)"`
 * installs neither BUNDLED nor WITH.) One that is not closed goes on to the end of its line.
 */
function apartIn(rows, level = 0) {
  const inner = [];
  let out = "";
  let from = 0;
  for (let at = rows.search(/\$\(|`/); at >= 0; ) {
    const tick = rows[at] === "`";
    const start = at + (tick ? 1 : 2);
    let end = start;
    let quote = "";
    for (let deep = 1; end < rows.length && rows[end] !== "\n"; end++) {
      const c = rows[end];
      if (tick ? c === "`" : !quote && c === ")" && --deep === 0) break;
      if (tick) continue;
      if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === "(") deep++;
    }
    inner.push(rows.slice(start, end));
    out += `${rows.slice(from, at)}$`;
    from = rows[end] === "\n" ? end : end + 1;
    const next = rows.slice(from).search(/\$\(|`/);
    at = next < 0 ? -1 : from + next;
  }
  return [out + rows.slice(from), ...(level < 3 ? inner.map((x) => apartIn(x, level + 1)) : [])].join("\n");
}

/**
 * The packages that Dockerfiles install by name and no list holds: [[file, [names], [hosts]], ...], the hosts those of
 * packages that are fetched from an address ("" where it names none). `files`: [path, text]; `has(eco, name)`: whether
 * a list that was read holds the name.
 */
export function namedInBuild(files, has) {
  const out = [];
  for (const [p, text] of files) {
    if (!/(?:^|\/)(?:[\w.-]*(?:Dockerfile|Containerfile)[\w.-]*)$/i.test(p) || /(?:^|\/)\.devcontainer\//.test(p)) continue;
    const names = new Set();
    const hosts = new Set();
    // (a line of comment inside a command that goes on is left out, as Docker does it)
    const rows = text.split(/\r?\n/).filter((l) => !/^\s{0,40}#/.test(l)).join("\n").replace(/\\\n/g, " ");
    for (const step of apartIn(rows).replace(/["']\s{0,40},\s{0,40}["']/g, " ").split(/&&|\|\||[;|\n]/)) for (const [eco, re, short] of INSTALLS) for (const m of step.matchAll(re)) {
      // (up to a comment, or to where the output goes)
      const said = m[1].split(/\s#|\s\d?>(?!=)|\s&>|\s<</, 1)[0];
      const words = said.replace(/["'[\],]{1,20}(?=\s|$)|(?<=^|\s)["'[,]{1,20}/g, "").trim().split(/\s{1,40}/);
      words.forEach((w, i) => {
        const before = words[i - 1] ?? "";
        if (w.startsWith("-") || short.test(before) || (/^--/.test(before) && !before.includes("=") && !ALONE.test(before))) return;
        // (`pears @ https://...` is one of an address too, and an address can hold a password: only its host is told)
        // (`gem install bundler:2.5.6` names a version so)
        if ((eco === "RubyGems" ? /:\/\// : /^(?:[a-z][\w+.-]{0,20}:|git@)|:\/\//i).test(w)) return void hosts.add(hostOf(w.replace(/^(?:git|hg|svn|bzr)\+/, "")) ?? "");
        if (w === "@" || words[i + 1] === "@") return;
        const name = (eco === "npm" ? /^((?:@[\w.~-]{1,100}\/)?[A-Za-z0-9][\w.-]{0,100})(?:@[\w.^~*$<>={}-]{1,60})?$/ : /^([A-Za-z0-9][\w.-]{0,100})(?:\[[\w,.-]{0,200}\]?)?(?:[=<>!~:].{0,100})?$/).exec(w)?.[1];
        const n = name && (eco === "PyPI" ? pyName(name) : name);
        // (`.`, `./wheels/a.whl` and `$PEARS` are no names)
        if (n && !TOOLS.has(n) && !/\.(?:whl|tgz|gz|zip|txt)$/i.test(name) && !/^poetry-plugin-/.test(n) && !has(eco, n)) names.add(n);
      });
    }
    if (names.size || hosts.size) out.push([p, [...names], [...hosts]]);
  }
  return out;
}

/** What Python code calls a package, where that is not the package's own name. */
const CALLED = { yaml: "pyyaml", bs4: "beautifulsoup4", PIL: "pillow", cv2: "opencv-python", sklearn: "scikit-learn", dotenv: "python-dotenv", jwt: "pyjwt", rest_framework: "djangorestframework", MySQLdb: "mysqlclient", Crypto: "pycryptodome", dateutil: "python-dateutil", jose: "python-jose" };
/** Names among those everybody knows that are Python's own too, or a tool's. */
const NOT_A_SIGN = /^(?:configparser|setuptools|pip|wheel|build|py|future|mock|pytest|importlib-\w+|zipp|notebook|channels|regex|invoke|decorator|responses|distro|packaging|motor)$/;
/** How code in a language says that it uses a package: [the language, its files, its lists, what it says (the name, or null)]. */
const USES = [
  ["Python", /\.py$/, (text, own) => {
    for (const m of text.matchAll(/^[ \t]{0,40}(?:from|import)[ \t]{1,9}([A-Za-z_]\w{0,60})/gm)) {
      const n = CALLED[m[1]] ?? pyName(m[1]);
      if (!own.has(m[1]) && (CALLED[m[1]] || knownPython(n)) && !NOT_A_SIGN.test(n)) return n;
    }
    return null;
  }, /(?:^|\/)(?:pyproject\.toml|Pipfile(?:\.lock)?|setup\.(?:py|cfg)|(?:poetry|uv|pdm)\.lock|pylock[\w.-]*\.toml|environment[\w.-]*\.ya?ml|[\w.-]*requirements[\w.-]*\.(?:txt|in)|requirements\/[^/]+)$/i],
  ["PHP", /\.php$/, (text) => (/\b(?:require|include)(?:_once)?\b[^\n;]{0,200}\bvendor\/autoload\.php\b/.test(text) ? "vendor/autoload.php" : null), /(?:^|\/)composer\.(?:json|lock)$/i],
  ["Ruby", /\.(?:rb|ru)$/, (text) => /^[ \t]{0,40}require[ \t]{1,9}["'](sinatra|rails|rack|active_record|nokogiri|sequel|sidekiq|puma|faraday|httparty|redis|pg|mysql2|jwt|devise|grape|roda|stripe)(?:\/[\w/]{1,60})?["']/m.exec(text)?.[1] ?? null, /(?:^|\/)(?:Gemfile(?:\.lock)?|[\w.-]+\.gemspec)$/i],
  ["Go", /\.go$/, (text) => /^(?:import[ \t]{1,9})?[ \t]{0,40}(?:[\w.]{1,40}[ \t]{1,9})?"((?:github\.com|gitlab\.com|bitbucket\.org|golang\.org|gopkg\.in|google\.golang\.org)\/[\w./-]{1,200})"/m.exec(text)?.[1] ?? null, /(?:^|\/)go\.mod$/],
];

/**
 * Code that uses packages in a language none of whose lists was read or named: [[file, name, language], ...], one for
 * each language. `files`: [path, text] of the source; `told(path)`: whether a list was read and holds something, or is named.
 */
export function usesNoList(files, paths, told) {
  const out = [];
  const list = [...files];
  for (const [lang, ext, says, lists] of USES) {
    if (!list.some(([p]) => ext.test(p)) || paths.some((p) => lists.test(p) && told(p))) continue;
    // (a folder or a file of the project's own can be called like a package)
    const own = new Set(paths.filter((p) => ext.test(p)).flatMap((p) => p.replace(/\.\w+$/, "").split("/")));
    for (const [p, text] of list) {
      const name = ext.test(p) && !TOOLING.test(p) && !/(?:^|\/)(?:setup|conftest|noxfile|fabfile|tasks)\.py$/.test(p) ? says(text, own) : null;
      if (name) {
        out.push([p, name, lang]);
        break;
      }
    }
  }
  return out;
}
