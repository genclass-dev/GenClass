// Cyber Safe's readers of lockfiles: what a project installs, whether it reaches production or only the developer's
// tools, and which of its own dependencies brings each package in. The `genclass cyber` command (packages/cli/src/cyber/)
// runs this file on the files on disk; it is kept here so that the collector's own look-up can share it.
//
// Invariants:
// - Pure: text in, components out; nothing here reads a file or the network. No Node and no Workers API.
// - Never throws: a file that cannot be read as its kind gives no components.
// - `dev`, `direct` and `via` are given only when the file says so (or its graph does); left out, they are unknown,
//   never guessed. A package that anything in production needs is production's (`dev: false`).
// - Only packages of the public registries come out: one the file says is from a private registry, a repository, a
//   folder or an address has no place on a public list, and its name is not sent to one. They are counted, and so are
//   entries whose name or version could not be one. Where a project names an index for Python that is not known to be
//   public, only names everybody knows come out of its requirements files (KNOWN), and the others are counted.
// - A private registry makes a NAME private, wherever else it stands (`apart.kept`). A repository, a folder or a file at
//   some address makes only that one entry one that is not looked up: `flask @ git+https://...` says nothing of flask.

/**
 * @typedef {object} Locked
 * @property {string} eco        OSV's name of the ecosystem ("npm", "PyPI", ...)
 * @property {string} name
 * @property {string} version
 * @property {boolean} [dev]     only the developer's tools need it
 * @property {boolean} [direct]  the project names it itself
 * @property {string} [as]       the name it is installed under, when that is another one
 * @property {string} [via]      the project's own dependency that brings it in
 * @property {string} [deprecated]  what its author says about not using it any more
 */

/** The lockfiles read, by file name; the order is which one counts when a folder has several for one ecosystem. */
export const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "requirements.txt", "poetry.lock", "uv.lock", "Cargo.lock", "composer.lock", "Gemfile.lock", "go.mod"];

/** Which lockfile a path is, whatever its capitals and requirements files under other names included; or null. */
export function lockKind(path) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (/^(?:[\w.]{1,30}[-_.])?requirements[\w.-]*\.txt$/i.test(base) || /(?:^|\/)requirements\/[^/]+\.txt$/i.test(path)) return "requirements.txt";
  return LOCKFILES.find((f) => f.toLowerCase() === base.toLowerCase()) ?? null;
}

/** The ecosystem a lockfile is of. */
export const ecoOf = (file) => ({ "requirements.txt": "PyPI", "poetry.lock": "PyPI", "uv.lock": "PyPI", "Cargo.lock": "crates.io", "composer.lock": "Packagist", "Gemfile.lock": "RubyGems", "go.mod": "Go" })[file] ?? "npm";

const DEP_KEYS = ["dependencies", "optionalDependencies", "devDependencies"];

/** Where npm's packages are fetched from in public: the registry, yarn's name for it, and the copies of it kept for everybody in China. */
const NPM = /^https?:\/\/(?:(?:registry\.npmjs\.(?:org|com)|registry\.yarnpkg\.com|(?:registry|cdn)\.npmmirror\.com|registry\.npm\.taobao\.org|registry\.nlark\.com|r\.cnpmjs\.org)(?::\d+)?(?:\/|$)|(?:mirrors\.(?:cloud\.tencent|tencent|huaweicloud)|repo\.huaweicloud)\.com\/(?:repository\/)?npm(?:\/|$))/i;
/** Hosts that keep code: a file from there is one of a repository, and no registry's. (GitLab's registry is under /api/.) */
const CODE = /^https?:\/\/(?:(?:codeload\.|gist\.|raw\.)?github(?:usercontent)?\.com|gitlab\.com(?!\/api\/)|bitbucket\.org|codeberg\.org|pkg\.pr\.new)\//i;
/** What an address of a registry has in it: npm's `/-/`, GitHub's `/download/`, or the name of such a server. */
const REGISTRY = /\/-\/|\/download\/|npm|registry|artifact|nexus|verdaccio|packages?\b/i;
/** Where an npm entry comes from by its address: `shown` for the public registry, `private` true for one of somebody's own, "entry" for a repository, a folder or a lone file. */
function whence(name, url) {
  if (typeof url !== "string" || !url) return {};
  if (NPM.test(url)) return { shown: true };
  return { private: /^https?:\/\//i.test(url) && !CODE.test(url) && (String(name).startsWith("@") || REGISTRY.test(url)) ? true : "entry" };
}
/** Whether an address of a registry for npm is one that anybody can read. */
export const publicNpm = (url) => NPM.test(url);
/** npm's scopes that everybody knows: which of their packages somebody uses says nothing about who it is. */
const SCOPES = new Set("@ai-sdk @ampproject @angular @ant-design @antfu @anthropic-ai @antv @apollo @ariakit @asamuzakjp @astrojs @auth @auth0 @aws-amplify @aws-cdk @aws-crypto @aws-sdk @azure @babel @biomejs @bufbuild @capacitor @chakra-ui @changesets @clerk @cloudflare @codemirror @commitlint @cspotcode @csstools @datadog @dnd-kit @docusaurus @drizzle-team @elastic @electron @emotion @esbuild @eslint @eslint-community @expo @fastify @firebase @floating-ui @fontsource @formatjs @fortawesome @google @google-cloud @graphql-codegen @graphql-tools @graphql-typed-document-node @grpc @hapi @headlessui @heroicons @hono @hookform @humanwhocodes @iconify @img @inquirer @internationalized @ionic @ioredis @isaacs @istanbuljs @jest @jridgewell @langchain @lexical @lezer @libsql @lit @lukeed @mantine @mapbox @material-ui @mdx-js @microsoft @modelcontextprotocol @mongodb-js @mswjs @mui @napi-rs @neondatabase @nestjs @netlify @next @noble @node-rs @nodelib @npmcli @nuxt @nx @octokit @open-draft @openai @opentelemetry @oxc-project @paralleldrive @parcel @phosphor-icons @pinia @pkgjs @playwright @pnpm @popperjs @preact @prisma @protobufjs @puppeteer @radix-ui @react-aria @react-email @react-native @react-navigation @react-pdf @react-spring @react-stately @react-three @react-types @reduxjs @remix-run @repeaterjs @rolldown @rollup @rspack @sanity @sendgrid @sentry @shikijs @sideway @sinclair @sindresorhus @smithy @socket.io @solidjs @standard-schema @storybook @strapi @stripe @supabase @sveltejs @svgr @swc @szmarczak @t3-oss @tabler @tailwindcss @tanstack @testing-library @tiptap @tootallnate @trpc @tsconfig @turf @types @typescript-eslint @uiw @unhead @unocss @unrs @upstash @vanilla-extract @vercel @visx @vitejs @vitest @volar @vue @vueuse @wdio @webassemblyjs @whatwg-node @wordpress @xmldom @xstate @xtuc @xyflow @yarnpkg".split(" "));
/**
 * Whether a project's settings keep an npm package's name on this machine: true where they say it is from a place of
 * somebody's own, "maybe" where they name such a place and not what is from there. `elsewhere` holds what they say:
 * "@acme", a scope with a registry of its own; "*", all of them; "~@acme" and "~*", the same read from a command or a
 * workflow, and "~@", a registry whose scopes are not told (then those everybody knows are not meant). `shown`: the
 * lockfile gives this very entry the public registry's address, which counts for more than what the settings say in general.
 */
function heldBack(name, shown, elsewhere) {
  const scope = name.startsWith("@") ? name.split("/")[0].toLowerCase() : null;
  if (scope && elsewhere.has(scope)) return true;
  if (shown) return false;
  if (elsewhere.has("*") || (scope && elsewhere.has(`~${scope}`))) return true;
  return elsewhere.has("~*") || (scope && elsewhere.has("~@") && !SCOPES.has(scope)) ? "maybe" : false;
}
/** Go names a module by its address: hosts that serve public ones. */
const GO = /^(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|golang\.org|google\.golang\.org|cloud\.google\.com|gopkg\.in|go\.uber\.org|k8s\.io|sigs\.k8s\.io|go\.opentelemetry\.io|go\.opencensus\.io|go\.mongodb\.org|go\.etcd\.io|gorm\.io|gotest\.tools|honnef\.co|mvdan\.cc|modernc\.org|gonum\.org|entgo\.io|dario\.cat|filippo\.io|cuelang\.org|helm\.sh|istio\.io|knative\.dev|oras\.land|rsc\.io|nhooyr\.io|gocloud\.dev|go\.starlark\.net|go\.starlark\.io|gitea\.com|charm\.land|go\.yaml\.in|connectrpc\.com|buf\.build|lukechampine\.com|software\.sslmate\.com|layeh\.com|storj\.io|tailscale\.com|zombiezen\.com|zgo\.at|maunium\.net|go\.mau\.fi|gioui\.org|fyne\.io|goa\.design|goji\.io|gvisor\.dev|howett\.net|inet\.af|kernel\.org|perkeep\.org|pault\.ag|periph\.io|rogchap\.com|sourcegraph\.com|upspin\.io|vitess\.io|xorm\.io)\//i;
/** A version and a package's name as each registry allows them. An address, a path or a sentence is neither. */
const VERSION = /^v?\d[\w.+!~-]{0,100}$/;
const nameOk = (eco, name) => (eco === "npm" ? /^(?:@[\w.~-]+\/)?[\w.~-]{1,214}$/ : eco === "Go" ? /^[\w.~@/-]{1,214}$/ : /^[\w.-]+(?:\/[\w.-]+)?$/).test(name) && name.length <= 214 && !name.includes("..");

/** One entry per name and version: production wins over dev, named by the project wins over brought in. */
export function mergeLocked(list) {
  const by = new Map();
  for (const x of list) {
    if (!x?.name || !x.version) continue;
    const key = `${x.eco}|${x.eco === "PyPI" ? x.name.toLowerCase().replace(/[-_.]+/g, "-") : x.name}|${x.version}`;
    const had = by.get(key);
    if (!had) {
      by.set(key, { ...x });
      continue;
    }
    if (x.dev !== undefined) had.dev = had.dev === undefined ? x.dev : had.dev && x.dev;
    if (x.direct !== undefined) had.direct = !!had.direct || x.direct;
    if (!x.as) delete had.as;
    if (had.direct) delete had.via;
    else if (!had.via && x.via) had.via = x.via;
    if (!had.deprecated && x.deprecated) had.deprecated = x.deprecated;
    if (x.asks) had.asks = [...(had.asks ?? []), ...x.asks].slice(0, 20);
  }
  return [...by.values()];
}

/**
 * Walks a dependency graph from the project's own dependencies, production first, and says for every node whether
 * production needs it and which of them reaches it by the shortest way. `roots`: [name, node, dev]; `next(node)`: nodes;
 * `peers(node)`: the nodes it expects beside it.
 */
function walk(roots, next, peers = () => []) {
  // (what the project itself lists for its developers alone stays that, though a package it ships would sit beside it)
  const named = new Set(roots.filter((r) => !r[2]).map((r) => r[1]));
  const aside = new Set(roots.filter((r) => r[2] && !named.has(r[1])).map((r) => r[1]));
  const seen = new Map();
  for (const dev of [false, true]) {
    let edge = roots.filter((r) => r[2] === dev && r[1] !== undefined).map((r) => [r[1], r[0]]);
    while (edge.length) {
      const after = [];
      for (const [node, via] of edge) {
        if (seen.has(node)) continue;
        seen.set(node, { dev, via });
        for (const n of next(node)) if (n !== undefined && !seen.has(n)) after.push([n, via]);
        for (const n of peers(node)) if (n !== undefined && !seen.has(n) && (dev || !aside.has(n))) after.push([n, via]);
      }
      edge = after;
    }
  }
  return seen;
}

/** Keeps who asks for what: `asks` is node -> [["next 15.5.29", "8.4.31"], ...], a few of each. */
function ask(asks, node, name, version, range) {
  if (node === undefined || typeof range !== "string") return;
  const had = asks.get(node) ?? [];
  if (had.length < 20) asks.set(node, [...had, [`${name} ${version}`, range]]);
}

/** What a tarball's address on the public registry says it is: { name, version }, or null. */
function inAddress(url) {
  const m = typeof url === "string" && NPM.test(url) ? /^https?:\/\/[^/]+\/((?:@[^/]+(?:\/|%2f))?[^/@]+)\/-\/([^/?#]+)\.tgz(?:[?#]|$)/i.exec(url) : null;
  if (!m) return null;
  const name = m[1].replace(/%2f/i, "/");
  // the file is called after the package, and a package's own name can hold a number (crc-32)
  const own = `${name.slice(name.indexOf("/") + 1)}-`;
  let file = m[2];
  try {
    file = decodeURIComponent(file);
  } catch {
    // as it is
  }
  return file.startsWith(own) && /^\d/.test(file.slice(own.length)) ? { name, version: file.slice(own.length) } : null;
}
/** An entry, and when what it downloads is another package or version than it says, that one too: it is what runs. */
function withAddress(x, url, apart) {
  const got = inAddress(url);
  if (!got || (got.name === x.name && got.version.split("+")[0] === String(x.version).split("+")[0])) return [x];
  (apart.other ??= []).push({ name: x.name, version: x.version, gets: `${got.name} ${got.version}` });
  return [x, { ...x, ...got }];
}
const skip = (apart, n = 1) => void (apart.skipped = (apart.skipped ?? 0) + n);

function fromNpm(d, apart, manifest = null) {
  const out = [];
  if (d.packages && typeof d.packages === "object") {
    const all = d.packages;
    // (a name that is nowhere in the file is looked for once, not at every step of every path)
    const names = new Set(Object.keys(all).map((k) => k.slice(k.lastIndexOf("node_modules/") + 13)));
    const at = (path, name) => {
      if (!names.has(name) || path.length > MAX_PATH) return undefined;
      // Node's own rule: the nearest node_modules on the way up
      for (let p = path; ; p = p.includes("/node_modules/") ? p.slice(0, p.lastIndexOf("/node_modules/")) : "") {
        const k = `${p ? `${p}/` : ""}node_modules/${name}`;
        if (all[k]) return all[k].link && all[k].resolved ? all[k].resolved : k;
        if (!p) return undefined;
      }
    };
    const own = Object.keys(all).filter((k) => !k.includes("node_modules/"));
    const roots = [];
    for (const w of own) for (const key of DEP_KEYS) for (const n of Object.keys(all[w][key] ?? {})) roots.push([n, at(w, n), key === "devDependencies"]);
    apart.folders = new Set(own);
    apart.holds = names;
    const direct = new Set(roots.map((r) => r[1]));
    const to = (keys) => (k) => keys.flatMap((key) => Object.keys(all[k]?.[key] ?? {})).map((n) => at(k, n));
    const needs = walk(roots, to(["dependencies", "optionalDependencies"]), to(["peerDependencies"]));
    const asks = new Map();
    for (const [k, v] of Object.entries(all)) if (k.includes("node_modules/")) for (const key of ["dependencies", "optionalDependencies"]) for (const [n, range] of Object.entries(v?.[key] ?? {})) ask(asks, at(k, n), typeof v.name === "string" ? v.name : k.slice(k.lastIndexOf("node_modules/") + 13), v.version, range);
    for (const [k, v] of Object.entries(all)) {
      if (!k.includes("node_modules/") || v?.link) continue;
      if (typeof v?.version !== "string") {
        skip(apart);
        continue;
      }
      // an alias ("a": "npm:b@1") is installed under its own name and is `name` in the lockfile
      const as = k.slice(k.lastIndexOf("node_modules/") + 13);
      const name = typeof v.name === "string" ? v.name : as;
      const how = needs.get(k);
      // (what the project's own lists reach counts before the entry's own word for it)
      out.push(...withAddress({ eco: "npm", name, version: v.version, ...(name === as ? {} : { as }), ...whence(name, v.resolved), dev: how ? how.dev : v.dev === true, direct: direct.has(k), ...(!direct.has(k) && how ? { via: how.via } : {}), ...(!direct.has(k) && asks.has(k) ? { asks: asks.get(k) } : {}), ...(typeof v.deprecated === "string" ? { deprecated: v.deprecated.slice(0, 200) } : {}) }, v.resolved, apart));
    }
    return out;
  }
  // lockfileVersion 1: a tree of objects (which ones the project names, package.json says)
  const named = manifest ? new Set(DEP_KEYS.flatMap((key) => Object.keys(manifest[key] ?? {}))) : null;
  const mine = (name, depth) => (named ? { direct: depth === 0 && named.has(name) } : {});
  const down = (deps, depth) => {
    for (const [name, v] of Object.entries(deps ?? {})) {
      if (!v || typeof v !== "object") continue;
      const alias = /^npm:((?:@[^/@]+\/)?[^@]+)@(\d.*)$/.exec(String(v.version ?? ""));
      if (alias) out.push({ eco: "npm", name: alias[1], version: alias[2], as: name, ...mine(name, depth), dev: v.dev === true });
      else if (typeof v.version === "string" && /^\d/.test(v.version)) out.push(...withAddress({ eco: "npm", name, version: v.version, ...mine(name, depth), ...whence(name, v.resolved), dev: v.dev === true }, v.resolved, apart));
      else if (/^(?:git|file|https?|ssh|github)\b/.test(String(v.version ?? ""))) out.push({ eco: "npm", name, version: "0", private: "entry" });
      else if (!v.bundled) skip(apart);
      if (v.dependencies && depth < 200) down(v.dependencies, depth + 1);
      else if (v.dependencies) skip(apart);
    }
  };
  down(d.dependencies, 0);
  return out;
}

/** One range of package.json that begins with a version. */
const ONE = /^(?:[\^~=v]|>=)*\s*(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+(?:[-+][\w.-]+)?|[xX*]))?(?=$|[\s,|])/;
/** package.json: the lowest version each range allows, since what is installed is not said. */
function fromManifest(d, apart) {
  const out = [];
  for (const key of DEP_KEYS) {
    for (const [name, r] of Object.entries(d[key] ?? {})) {
      const from = String(r ?? "").trim();
      const alias = /^npm:((?:@[^/@]+\/)?[^@]+)@(.+)$/.exec(from);
      const lowest = (range) => range.split("||").map((x) => ONE.exec(x.trim())).sort((a, b) => (a && b ? [1, 2, 3].map((i) => (parseInt(a[i], 10) || 0) - (parseInt(b[i], 10) || 0)).find(Boolean) ?? 0 : a ? 1 : -1))[0];
      const m = lowest(alias ? alias[2] : from);
      const low = (x) => (!x || /^[xX*]$/.test(x) ? "0" : x);
      if (m) out.push({ eco: "npm", name: alias ? alias[1] : name, version: `${m[1]}.${low(m[2])}.${low(m[3])}`, ...(alias ? { as: name } : {}), dev: key === "devDependencies", direct: true });
      // (a folder of the project is no package, one from a repository or an address none of the registry's)
      else if (/^(?:git|github|gitlab|bitbucket|https?|ssh)\b|^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(from)) out.push({ eco: "npm", name, version: "0", private: "entry" });
      else if (!/^(?:workspace|file|link|portal)\b|\//.test(from)) apart.open = (apart.open ?? 0) + 1;
    }
  }
  return out;
}

function fromPnpm(text, apart) {
  // the file's own shape, by indentation: importers (what the project names), packages, and from version 9 snapshots
  const roots = [];
  const deps = new Map();
  const flags = new Map();
  const peers = new Map();
  let section = "";
  let node = null;
  let key = "";
  let dep = null;
  const unquote = (s) => s.replace(/^['"]|['"]$/g, "");
  const bare = (s) => unquote(s).replace(/^\//, "").replace(/\(.*$/, "");
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const ind = line.length - line.trimStart().length;
    const t = line.trim();
    if (ind === 0) {
      section = t.replace(/:.*$/, "");
      node = null;
      key = "";
      if (section === "importers") Object.assign(apart, { folders: new Set(), holds: new Set() });
      // before version 6 a project with no workspaces names its dependencies at the top
      if (DEP_KEYS.includes(section)) [node, key] = [".", section];
      continue;
    }
    if (section === "importers") {
      if (ind === 2) apart.folders.add((node = t).replace(/:$/, "").replace(/^['"]|['"]$/g, ""));
      else if (ind === 4) key = t.replace(/:$/, "");
      else if (ind === 6 && DEP_KEYS.includes(key)) {
        dep = /^(['"]?)(.+?)\1:/.exec(t)?.[2] ?? null;
        if (dep) apart.holds.add(dep);
        const v = /:\s+(\S+)$/.exec(t)?.[1];
        if (v && dep) roots.push([dep, `${dep}@${bare(v)}`, key === "devDependencies"]);
      } else if (ind === 8 && t.startsWith("version:") && DEP_KEYS.includes(key) && dep) roots.push([dep, `${dep}@${bare(t.slice(8).trim())}`, key === "devDependencies"]);
    } else if (section === "packages" || section === "snapshots") {
      if (ind === 2) {
        // a key as YAML writes one: in quotes, bare, after a question mark when it is very long, with or without its value
        const k = t.replace(/^\?\s+/, "");
        const raw = /^(["'])(.*?)\1/.exec(k)?.[2] ?? k.split(/:(?:\s|$)/)[0];
        node = bare(raw.trim());
        key = "";
        const m = /^(?:@[^/@]+\/)?[^@/\\]+@(\d.*)$/.exec(node);
        // (before version 6 a key is /name/version, or for a scope /@scope/name/version)
        const old = m ? null : /^((?:@[^/@]+\/)?[^@/\\]+)\/(\d[^/]*)$/.exec(node);
        if (old) node = `${old[1]}@${old[2].replace(/_.*$/, "")}`;
        else if (!m && section === "packages") /(?:^|@|\/)(?:file|link|https?|git\+\w+|ssh|git|github\.com|gitlab\.com|bitbucket\.org|codeload\.github\.com)[:/@]/.test(node) ? (apart.private = (apart.private ?? 0) + 1) : skip(apart);
        if (!m && !old) node = null;
        else if (!deps.has(node)) deps.set(node, []);
      } else if (node && ind === 4) {
        key = t.replace(/:.*$/, "");
        const d = /^dev:\s*(true|false)/.exec(t);
        if (d) flags.set(node, d[1] === "true");
        const dp = /^deprecated:\s*(.+)$/.exec(t);
        if (dp) flags.set(`${node}|deprecated`, unquote(dp[1]).slice(0, 200));
        const tar = /^resolution:.*[{,]\s*(tarball|repo):\s*['"]?([^\s,}'"]+)/.exec(t);
        if (tar) flags.set(`${node}|from`, tar[1] === "repo" ? { private: "entry" } : whence(node, tar[2]));
      } else if (node && ind === 6 && key === "peerDependencies") peers.set(node, [...(peers.get(node) ?? []), unquote(t.replace(/:\s.*$|:$/, ""))]);
      else if (node && ind === 6 && (key === "dependencies" || key === "optionalDependencies")) {
        const m = /^['"]?((?:@[^/'"]+\/)?[^:'"]+)['"]?:\s*(.+)$/.exec(t);
        if (m) deps.get(node).push(/^\d/.test(unquote(m[2])) ? `${m[1]}@${bare(m[2])}` : bare(m[2]));
      }
    } else if (DEP_KEYS.includes(section) && ind === 2) {
      const m = /^['"]?((?:@[^/'"]+\/)?[^:'"]+)['"]?:\s*(\d\S*)$/.exec(t);
      if (m) roots.push([m[1], `${m[1]}@${bare(m[2])}`, section === "devDependencies"]);
    }
  }
  const direct = new Set(roots.map((r) => r[1]));
  // (what a package expects beside it is among what it needs here)
  const beside = (k, n) => peers.get(k)?.includes(n.slice(0, n.lastIndexOf("@"))) ?? false;
  const needs = walk(roots, (k) => (deps.get(k) ?? []).filter((n) => !beside(k, n)), (k) => (deps.get(k) ?? []).filter((n) => beside(k, n)));
  return [...deps.keys()].map((k) => {
    const i = k.lastIndexOf("@");
    const how = needs.get(k);
    const dev = how ? how.dev : flags.get(k);
    return { eco: "npm", name: k.slice(0, i), version: k.slice(i + 1), ...flags.get(`${k}|from`), ...(dev === undefined ? {} : { dev }), ...(roots.length ? { direct: direct.has(k) } : {}), ...(how && !direct.has(k) ? { via: how.via } : {}), ...(flags.get(`${k}|deprecated`) ? { deprecated: flags.get(`${k}|deprecated`) } : {}) };
  });
}

function fromYarn(text, manifest, apart) {
  const spec = new Map();
  const nodes = [];
  let cur = null;
  let inDeps = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!line.startsWith(" ")) {
      cur = null;
      if (!line.endsWith(":")) {
        if (/@/.test(line)) skip(apart);
        continue;
      }
      const names = line.slice(0, -1).replace(/["']/g, "").split(",").map((s) => s.trim());
      const at = names[0].lastIndexOf("@") > 0 && /@(?:npm|patch|workspace|https?|git|git\+\w+|ssh|file|portal|link):/.test(names[0]) ? names[0].indexOf("@", 1) : names[0].lastIndexOf("@");
      if (at <= 0) continue;
      cur = { name: names[0].slice(0, at), version: "", deps: [], local: /@(?:workspace|link|portal):/.test(names[0]), private: /@(?:git|git\+\w+|https?|file|ssh):/.test(names[0]) ? "entry" : false };
      (apart.holds ??= new Set()).add(cur.name);
      for (const n of names) {
        const dir = /@workspace:([^,"']+)$/.exec(n)?.[1];
        if (dir && !/[*^~]/.test(dir)) (apart.folders ??= new Set()).add(dir);
      }
      // "a@npm:b@^1" installs b under the name a
      const alias = /@npm:((?:@[^/@]+\/)?[^@]+)@/.exec(names[0]);
      if (alias) cur.name = alias[1];
      nodes.push(cur);
      for (const n of names) spec.set(n.replace("@npm:", "@"), cur);
      inDeps = false;
      continue;
    }
    if (!cur) continue;
    const v = /^\s{2}["']?version["']?:?\s+["']?([^"'\s]+)/.exec(line);
    if (v) cur.version = v[1];
    else if (/^\s{2}resolved\s/.test(line)) {
      cur.from = line.replace(/^\s{2}resolved\s+["']?/, "").replace(/["'].*$/, "");
      const from = whence(cur.name, cur.from);
      cur.private ||= from.private ?? false;
      cur.shown = !!from.shown;
    }
    else if (/^\s{2}["']?resolution["']?:/.test(line)) {
      const is = /["']?((?:@[^/@"']+\/)?[^@"'\s]+)@npm:(\d[^"':\s]*)/.exec(line.replace(/^\s{2}["']?resolution["']?:\s*/, ""));
      if (is) cur.is = { name: is[1], version: is[2] };
      cur.private ||= /@(?:git|git\+\w+|https?|file|ssh):|\.git#/i.test(line) ? "entry" : /::__archiveUrl=(?!https?%3A%2F%2F(?:registry\.npmjs\.org|registry\.yarnpkg\.com)%2F)/i.test(line);
    }
    else if (/^\s{2}\S/.test(line)) inDeps = /^\s{2}(?:dependencies|optionalDependencies):/.test(line);
    else if (inDeps) {
      const m = /^\s{4}"?((?:@[^/"\s]+\/)?[^":\s]+)"?:?\s+"?([^"\s][^"]*)"?$/.exec(line);
      if (m) cur.deps.push(`${m[1]}@${m[2].replace(/^npm:/, "")}`);
    }
  }
  const roots = [];
  if (manifest) for (const key of DEP_KEYS) for (const [n, r] of Object.entries(manifest[key] ?? {})) roots.push([n, spec.get(`${n}@${String(r).replace(/^npm:/, "")}`), key === "devDependencies"]);
  const direct = new Set(roots.map((r) => r[1]).filter(Boolean));
  const needs = walk(roots, (n) => n.deps.map((d) => spec.get(d)));
  const asks = new Map();
  for (const n of nodes) for (const d of n.deps) ask(asks, spec.get(d), n.name, n.version, d.slice(d.lastIndexOf("@") + 1));
  // berry's `resolution` is what is installed, whatever the entry is called
  for (const n of nodes) if (n.is) Object.assign(n, n.is);
  skip(apart, nodes.filter((n) => !n.version && !n.local && !n.private).length);
  return nodes.filter((n) => n.version && !n.local && /^\d/.test(n.version) && n.version !== "0.0.0-use.local").flatMap((n) => {
    const how = needs.get(n);
    return withAddress({ eco: "npm", name: n.name, version: n.version, ...(n.private ? { private: n.private } : n.shown ? { shown: true } : {}), ...(how ? { dev: how.dev } : {}), ...(direct.size ? { direct: direct.has(n) } : {}), ...(how && !direct.has(n) ? { via: how.via } : {}), ...(asks.has(n) && !direct.has(n) ? { asks: asks.get(n) } : {}) }, n.from, apart);
  });
}

function fromBun(text, apart) {
  // JSON with trailing commas; a comma inside a string is never followed by a closing bracket outside of one
  const d = JSON.parse(text.replace(/("(?:[^"\\]|\\.)*(?:"|$))|,([ \t\r\n]{0,200}[}\]])/g, (_, s, end) => s ?? end));
  const pk = d.packages ?? {};
  const names = new Set(Object.keys(pk).map((k) => /((?:@[^/]+\/)?[^/]+)$/.exec(k)?.[1]));
  Object.assign(apart, { holds: names, folders: new Set(Object.keys(d.workspaces ?? {})) });
  const at = (from, name) => {
    if (!names.has(name) || from.length > MAX_PATH) return undefined;
    for (let p = from; ; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") {
      const k = p ? `${p}/${name}` : name;
      if (pk[k]) return k;
      if (!p) return undefined;
    }
  };
  const roots = [];
  for (const w of Object.values(d.workspaces ?? {})) for (const key of DEP_KEYS) for (const n of Object.keys(w[key] ?? {})) roots.push([n, at("", n), key === "devDependencies"]);
  const direct = new Set(roots.map((r) => r[1]).filter(Boolean));
  const info = (k) => pk[k]?.find?.((x) => x && typeof x === "object") ?? {};
  const needs = walk(roots, (k) => Object.keys({ ...info(k).dependencies, ...info(k).optionalDependencies }).map((n) => at(k, n)));
  const asks = new Map();
  for (const k of Object.keys(pk)) for (const [n, range] of Object.entries({ ...info(k).dependencies, ...info(k).optionalDependencies })) ask(asks, at(k, n), k.slice(k.lastIndexOf("/", k.lastIndexOf("/@") > k.lastIndexOf("/") - 60 && /\/@[^/]+\/[^/]+$/.test(k) ? k.lastIndexOf("/") - 1 : undefined) + 1), String(pk[k]?.[0] ?? "").replace(/^.*@/, ""), range);
  return Object.entries(pk).flatMap(([k, v]) => {
    const m = /^((?:@[^/@]+\/)?[^@]+)@(\d.*)$/.exec(String(v?.[0] ?? ""));
    if (!m && !/@(?:workspace|file|link|git|https?|github|root)[:+]/.test(String(v?.[0] ?? ""))) skip(apart);
    const how = needs.get(k);
    const from = typeof v?.[1] === "string" ? v[1] : "";
    return m ? [{ eco: "npm", name: m[1], version: m[2], ...(/^https?:/i.test(from) && !NPM.test(from) ? { private: true } : {}), ...(how ? { dev: how.dev } : {}), direct: direct.has(k), ...(how && !direct.has(k) ? { via: how.via } : {}), ...(!direct.has(k) && asks.has(k) ? { asks: asks.get(k) } : {}) }] : [];
  });
}

// Patterns with the m flag use spaces and tabs, never \s, which would run on over blank lines; and no line past MAX_LINE
// is a package: the work grows with the file, whatever is in it.
const MAX_LINE = 1000;
const lines = (text, max = MAX_LINE) => text.split(/\r\n|\r|\n/).filter((l) => l.length <= max).join("\n");
/** pnpm's keys and yarn's lists of ranges are long in honest files. */
const LONG_LINE = 8000;
/** Where npm puts a package, folder in folder: no disk takes a path this long. */
const MAX_PATH = 1000;

/** The [[package]] parts of a TOML lockfile: `isPublic(part)` says whether it comes from the public registry (true), from another one (false), from none ("entry"), or is the project itself (null). */
function fromBlocks(text, eco, isPublic, apart) {
  return lines(text).split(/^[ \t]*\[\[[ \t]*package[ \t]*\]\][ \t]*(?:#.*)?$/m).slice(1).flatMap((part) => {
    const from = isPublic(part);
    if (from === null) return []; // the project itself
    // ("entry": from a repository, a folder or a file, and from no registry at all)
    const head = part.split(/^[ \t]*\[/m)[0];
    const of = (key) => new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*["']([^"'\\n]+)["']`, "m").exec(head)?.[1];
    if (!of("name") || !of("version")) return skip(apart), [];
    return [{ eco, name: of("name"), version: of("version"), ...(from === true ? {} : { private: from || true }) }];
  });
}
const PYPI = /^https:\/\/(?:pypi\.org|files\.pythonhosted\.org)\//;
/** uv names the place on one line, poetry in a part of its own; neither says anything when it is PyPI's by default. (A copy of PyPI, or PyTorch's index, is as public.) */
function fromPyPi(part) {
  const uv = /^source = \{\s*(\w+) = "([^"\n]*)"/m.exec(part);
  if (uv) return uv[1] === "registry" ? publicPip(uv[2]) : /^(?:editable|virtual)$/.test(uv[1]) ? null : "entry";
  const poetry = /^\[package\.source\][ \t]*\n((?:[ \t]*[\w-]+ = .*\n?)*)/m.exec(part);
  const url = /^url = "([^"\n]*)"/m.exec(poetry?.[1] ?? "")?.[1] ?? "";
  // (`type` is "legacy" for an index, and "git", "url", "file" or "directory" for the rest)
  return !poetry || PYPI.test(url) || (/^type = "(?:git|url|file|directory)"/m.test(poetry[1]) ? "entry" : /^type = "legacy"/m.test(poetry[1]) && publicPip(url));
}
const CRATES = /^source = "(?:registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index|sparse\+https:\/\/index\.crates\.io\/?)"/m;

/** Gemfile.lock: a part for each place gems come from, "GEM" with the address of its server, "GIT" and "PATH". */
function fromGemfile(text) {
  const out = [];
  let open = false;
  let isPublic = true;
  for (const l of lines(text).split("\n")) {
    if (/^\S/.test(l)) [open, isPublic] = [/^(?:GEM|GIT|PATH|PLUGIN SOURCE)[ \t]*$/.test(l), /^GEM/.test(l)];
    else if (/^ {2}remote: /.test(l) && open) isPublic &&= /^ {2}remote: https?:\/\/(?:www\.)?rubygems\.org\/?[ \t]*$/.test(l);
    const m = open ? /^ {4}([\w.-]+) \((\d[\w.]*)[^)]*\)$/.exec(l) : null;
    if (m) out.push({ eco: "RubyGems", name: m[1], version: m[2], ...(isPublic ? {} : { private: true }) });
  }
  return out;
}

/** Whether one part of an address fits one part of a pattern, with `*` and `?` (from left to right, never back further than the last `*`). */
export function fitsGlob(glob, s) {
  let [i, j, star, from] = [0, 0, -1, 0];
  while (j < s.length) {
    if (glob[i] === "*") [star, from] = [i++, j];
    else if (i < glob.length && (glob[i] === "?" || glob[i] === s[j])) (i++, j++);
    else if (star >= 0) [i, j] = [star + 1, ++from];
    else return false;
  }
  while (glob[i] === "*") i++;
  return i === glob.length;
}
/** Says of a module whether it is one of these: `github.com/acme`, `*.acme.example`, `github.com/acme/*`, as Go reads GOPRIVATE: a pattern stands for all that begins like it. */
function oneOf(patterns) {
  const all = patterns.map((p) => p.toLowerCase().replace(/\/+$/, "").split("/"));
  return (name) => {
    const parts = name.toLowerCase().split("/");
    return all.some((by) => by.length <= parts.length && by.every((x, i) => fitsGlob(x, parts[i])));
  };
}
/** Whose Go modules everybody uses: where a project says that some are private and not which, only these are looked up. */
const GO_KNOWN = /^(?:github\.com\/(?:alecthomas|andybalholm|aws|azure|beorn7|blevesearch|burntsushi|bytedance|caarlos0|cenkalti|census-instrumentation|cespare|charmbracelet|cilium|cloudflare|cloudwego|containerd|coreos|cpuguy83|davecgh|dgrijalva|docker|dustin|emicklei|envoyproxy|fatih|felixge|fsnotify|gabriel-vasile|gin-contrib|gin-gonic|go-chi|go-kit|go-logr|go-openapi|go-playground|go-redis|go-sql-driver|go-stack|gobwas|goccy|gofiber|gofrs|gogo|golang|golang-jwt|golang-migrate|google|googleapis|gorilla|grpc-ecosystem|hashicorp|huandu|imdario|inconshreveable|jackc|jinzhu|jmespath|jmoiron|joho|josharian|json-iterator|julienschmidt|kelseyhightower|klauspost|kr|kylelemons|labstack|leodido|lib|magiconair|mailru|masterminds|mattn|microsoft|miekg|minio|mitchellh|moby|modern-go|munnerz|nats-io|oklog|onsi|opencontainers|opentracing|pelletier|pierrec|pkg|pkoukk|pmezard|prometheus|puerkitobio|quic-go|redis|rivo|robfig|rogpeppe|rs|russross|sagikazarmark|samber|sashabaranov|segmentio|sergi|shopify|shopspring|sirupsen|sony|spf13|stretchr|stripe|subosito|swaggo|tidwall|twitchyliquid64|twmb|ugorji|uptrace|urfave|valyala|vmihailenco|xdg-go|xeipuu|yuin|yusufpapurcu)\/|golang\.org\/|google\.golang\.org\/|cloud\.google\.com\/|gopkg\.in\/|go\.uber\.org\/|k8s\.io\/|sigs\.k8s\.io\/|go\.opentelemetry\.io\/|go\.mongodb\.org\/|go\.etcd\.io\/|gorm\.io\/|modernc\.org\/|dario\.cat\/)/i;

/** go.mod: a module at a host nobody knows, of the same owner as this one, or one the project's settings call private (`modules`), may be private. */
function fromGoMod(text, owner, apart) {
  const said = apart.modules ?? [];
  const theirs = oneOf([...(owner ? [owner.includes("/") ? owner : `github.com/${owner}`] : []), ...said.filter((x) => !x.startsWith(UNKNOWN))]);
  /** The hosts some of whose modules are private, and which ones is not told ("" for any host). */
  const hosts = new Set(said.filter((x) => x.startsWith(UNKNOWN)).map((x) => x.slice(1)));
  const unsure = (n) => (hosts.has("") || hosts.has(n.slice(0, n.indexOf("/")).toLowerCase())) && !GO_KNOWN.test(n);
  const own = /^[ \t]*module[ \t]+(\S+)/m.exec(text)?.[1]?.split("/").slice(0, 2).join("/");
  const by = new Map();
  const list = [];
  let part = "";
  for (const line of lines(text).split("\n")) {
    const l = line.replace(/["`]/g, "").trim();
    const word = /^(module|go|toolchain|require|replace|exclude|retract|tool|godebug|ignore)\b/.exec(l)?.[1];
    if (/^\w+\s*\($/.test(l)) part = word ?? "";
    else if (l === ")") part = "";
    else if ((word ?? part) === "require") {
      const m = /^(?:require\s+)?(\S+)\s+v(\d\S*)(.*)$/.exec(l);
      if (m && /^[^/]*\.[^/]/.test(m[1])) list.push({ eco: "Go", name: m[1], version: m[2], direct: !/\/\/\s*indirect/.test(m[3]) });
      else if (l && !l.startsWith("//")) skip(apart);
    } else if ((word ?? part) === "replace") {
      const m = /^(?:replace\s+)?(\S+)(?:\s+v\S+)?\s*=>\s*(\S+)(?:\s+v(\d\S*))?/.exec(l);
      if (m) by.set(m[1], m[3] ? { name: m[2], version: m[3] } : null);
    }
  }
  // (before Go 1.17 the file named only what the project itself asks for; with no line that says which, it is an old one)
  const go = /^[ \t]*go[ \t]+1(?:\.(\d+))?/m.exec(text);
  if (list.length && Number(go?.[1] ?? 0) < 17 && !/^[ \t]*go[ \t]+[2-9]/m.test(text)) apart.part = go ? `Go 1.${go[1] ?? 0}` : "an old Go";
  // what stands behind the arrow is what is built; a folder there is the project's own
  return list
    .flatMap((x) => (by.has(x.name) ? (by.get(x.name) ? [{ ...x, ...by.get(x.name) }] : []) : [x]))
    .map((x) => (!GO.test(x.name) || theirs(x.name) || (own?.includes("/") && x.name.startsWith(`${own}/`)) || (own && x.name === own) ? { ...x, private: true } : unsure(x.name) ? { ...x, private: "maybe" } : x));
}

/** A Python package's name as pip compares it: Flask_Cors is flask-cors. */
export const pyName = (name) => String(name).toLowerCase().replace(/[-_.]+/g, "-");
/**
 * Hosts whose Python packages anybody can see: PyPI, the copies of it that countries, companies and universities keep for
 * everybody (piwheels, Baidu's, `mirrors.zju.edu.cn`), and the indexes of single projects (PyTorch, NVIDIA, the pages of a
 * repository: `abetlen.github.io`).
 */
const PIP = /^(?:(?:(?:test|www)\.)?pypi\.org|pypi\.python\.org|files\.pythonhosted\.org|(?:(?:www|archive1)\.)?piwheels\.org|[\w-]{1,63}\.github\.io|download\.pytorch\.org|data\.pyg\.org|data\.dgl\.ai|pypi\.(?:ngc\.)?nvidia\.com|developer\.download\.nvidia\.com|pypi\.jetson-ai-lab\.(?:dev|io)|repo\.radeon\.com|pytorch-extension\.intel\.com|wheels\.vllm\.ai|download\.openmmlab\.com|dl\.fbaipublicfiles\.com|(?:www\.)?paddlepaddle\.org\.cn|paddle-wheel\.bj\.bcebos\.com|extras\.wxpython\.org|wheels\.home-assistant\.io|wheel-index\.linuxserver\.io|pypi\.tuna\.tsinghua\.edu\.cn|pypi\.mirrors\.ustc\.edu\.cn|mirrors?\.(?:[\w-]{1,63}\.){1,2}edu\.cn|mirrors\.(?:aliyun|cloud\.aliyuncs|cloud\.tencent|tencentyun|huaweicloud|volces|163)\.com|mirror\.(?:baidu|kakao)\.com|repo\.huaweicloud\.com|pypi\.douban(?:io)?\.com)$/i;
/** Hosts that keep what anybody can see beside what is somebody's own: how the address goes on tells them apart (JAX's releases, a public channel of Anaconda, the files of a release on GitHub). */
const PIP_AT = /^(?:storage\.googleapis\.com\/(?:jax-releases|libtpu-[\w-]{1,40}|tpu-pytorch|pytorch-xla-releases)|us-python\.pkg\.dev\/ml-oss-artifacts-published|pypi\.anaconda\.org\/(?!t\/)[\w-]{1,100}|dl\.cloudsmith\.io\/public|aiinfra\.pkgs\.visualstudio\.com\/PublicPackages|s3\.amazonaws\.com\/pytorch|github\.com\/[\w.-]{1,100}\/[\w.-]{1,100}\/releases)(?:[/?#]|$)/i;
/** An address in parts: what may stand before the host (a name and a password), the host, and the rest. */
const ADDRESS = /^https?:\/\/(?:[^/?#\s]{0,400}@)?([\w.-]{1,253})(?::\d{1,5})?([/?#]\S{0,400})?$/i;
/** Whether anybody can see the packages at an address. */
function publicPip(url) {
  const m = ADDRESS.exec(url.slice(0, 1200));
  return !!m && (PIP.test(m[1]) || PIP_AT.test(m[1] + (m[2] ?? "")));
}
/** The words for where packages come from: options of pip and uv, the same as variables, and as keys of pip.conf and pyproject.toml. */
const PLACE = /(?<![\w$-])(?:--(extra-index(?:-url)?|index(?:-url)?|default-index|find-links|pypi-mirror)|(?<!\.)(?:PIP|UV|PIPENV)_(EXTRA_INDEX_URL|INDEX_URL|DEFAULT_INDEX|FIND_LINKS|INDEX|PYPI_MIRROR)|(?:experimental_)?(extra[-_]index[-_]urls?|index[-_]url|default[-_]index|find[-_]links))(?![\w-])["']?(?:\s{0,40}(?:[:?+]?=|:-?)\s{0,40}|\s{1,40}|$)/g;
/** The programs those options are of, `$(PIP)` of a Makefile too. (`apt-get install python3-pip` and `get-pip.py` are none.) */
const TOOL = /(?<![\w.@-])(?:pip[\d.]{0,5}(?:\.exe)?|pip-(?:compile|sync)|pipenv|pipx|uvx?|\$[({]?PIP\d?[)}]?)["']?\s/;
/** What starts a program of somebody's own: the short options behind it are that program's. */
const RUNS = /\buvx\s|\b(?:uv|pipx)\s{1,9}(?:--?[\w-]{1,30}\s{1,9}){0,4}run\s/;
/** The short forms: `-i` of --index-url and `-f` of --find-links, also behind others (`-Ui`). */
const SHORT = /(?:^|\s)-[UqvI]{0,6}([if])\s{0,9}=?\s{0,9}["']?([^\s"']{1,1000})/g;
/** The tables of pyproject.toml, uv.toml and Pipfile that name an index each, and the keys that hold several in one. */
const INDEX_TABLE = /^(?:(?:tool\.uv\.)?index|(?:tool\.(?:poetry|pdm)\.)?source|tool\.rye\.sources)$/;
const INDEX_LIST = /^\s{0,40}(?:tool\.(?:uv|poetry|pdm|rye)\.)?(?:index|sources?)\s{0,40}=\s{0,40}(?=\[)/;
/** What says that there is an index of somebody's own without its address: [the words, its name]. */
const TOLD = [
  [/\bcodeartifact\s{1,9}login\b[^\n]{0,400}?\s--tool[\s=]{1,9}pip\b/, "AWS CodeArtifact"], [/(?<![\w.-])jf(?:rog)?\s{1,9}(?:rt\s{1,9})?pip/, "Artifactory"], [/\bPipAuthenticate@\d/, "Azure Artifacts"], [/\bartifacts\s{1,9}print-settings\s{1,9}python\b/, "Google Artifact Registry"],
  // (a secret that is handed to one command of a build: pip's settings, the address itself, or the password for it)
  [/--mount=(?=\S{0,300}type=secret)\S{0,300}(?:pip[._-]?(?:conf|ini)|(?:PIP|UV|PIPENV)_(?:EXTRA_INDEX|INDEX|DEFAULT_INDEX|PYPI_MIRROR|CONFIG_FILE)|(?<![A-Za-z])index[-_]url)/i, ""], [/--mount=type=secret\S{0,300}\bnetrc\b[^\n]{0,400}?\bpip\d?\s/, ""],
  [/(?<![\w$])(?:PIP|UV)_CONFIG_FILE["']?\s{0,9}[:=\s]\s{0,9}["']?(?:\/run)?\/secrets?\//, ""], [/\$\{secrets\.\w{0,60}PIP_?(?:CONF|INI)(?![a-z])/i, ""],
];
/** A step that signs in to a feed of Azure's to publish there: it names the feed a few lines below. */
const FEED = /\bTwineAuthenticate@\d[^\0]{0,400}?\bartifactFeeds?["']?\s{0,9}:/;
/** The end of a command that writes a settings file of pip's, or of npm's: `> ~/.pip/pip.conf`, `| tee -a .npmrc`. */
const INTO_PIP = /(?:>{1,2}|\btee(?:\s{1,9}-a)?\s)\s{0,9}["']?[^\s"'|;&<>]{0,200}pip\.(?:conf|ini)(?![\w.-])/;
const INTO_NPMRC = /(?:>{1,2}|\btee(?:\s{1,9}-a)?\s)\s{0,9}["']?[^\s"'|;&<>]{0,200}npmrc(?![\w.-])/;
/**
 * Whether a command fills such a file with what only a variable or a secret holds: `echo "$NPMRC" > .npmrc`,
 * `base64 -d <<< $PIP_CONF | tee pip.conf`. A line that is written out (`echo "timeout = $T"`), or a copy of a file that
 * is read itself (`envsubst < .npmrc.in`), says what is in it.
 */
function filledIn(row, into) {
  const m = into.exec(row);
  if (!m) return false;
  const cmd = row.slice(0, m.index).split(/&&|;/).at(-1);
  return /\/secrets?\//.test(cmd) || (cmd.includes("$") && !/=|\/\/|registry|\.npmrc|npmrc\.|pip\.(?:conf|ini)/.test(cmd));
}
/** A variable: `$NAME`, `${NAME:-spare}`, a Makefile's or Azure's `$(NAME)`, tox's `{env:NAME:spare}`. */
const VARIABLE = /\$\{([\w.-]{1,120})(?::?[-=]([^{}\s"']{0,1000}))?\}|\{env:(\w{1,80})(?::([^{}\s"']{0,1000}))?\}|\$\(([\w.-]{1,80})\)|\$([A-Za-z_]\w{0,80})/g;
/** Names of variables that hold a folder. */
const FOLDER = /(?:pwd|home|dir|path|folder|root|house|workspace|wheels?|dist|cache|te?mp)$/i;
/** Stands where a variable's value is not known. */
const UNKNOWN = "\0";
/** More different private places than any project names: past that they are as good as not told. */
export const MANY = 100;

/** A text of commands or settings as lines: one that goes on after a backslash is one, `["pip", "install", "-i", "..."]` is the command it stands for, GitHub's `${{ env.NAME || 'spare' }}` is a variable, and comments are left out. */
const rowsOf = (text) =>
  String(text)
    .replace(/\\\r?\n/g, " ")
    // (`- name: PIP_INDEX_URL` and `value: https://...` below it, as Kubernetes and Terraform write a variable)
    .replace(/\bname["']?\s{0,9}[:=]\s{0,9}["']?(\w{0,20}(?:INDEX|REGISTRY|PRIVATE|GOPROXY)\w{0,20})["']?\s{0,9},?\s{1,80}["']?value["']?\s{0,9}[:=]\s{0,9}/g, "$1=")
    .replace(/["']\s{0,40},\s{0,40}["']/g, " ")
    .replace(/\$\{\{\s{0,9}([\w.-]{1,120})([^{}]{0,200})\}\}/g, (_, name, more) => `\${${name}${/\|\|\s{0,9}["']([^"'\s]{1,200})/.exec(more)?.[1].replace(/^/, ":-") ?? ""}}`)
    .split(/\r\n|\r|\n/)
    .filter((l) => l.trim() && !/^\s{0,40}(?:[#;]|\/\/)/.test(l));

/** Where a text gives a variable its value: the name, and what stands between it and the value. */
const GIVES = /(?<![\w$.{(-])([A-Za-z_][\w-]{0,119})(?:["']?[ \t]{0,40}(?:[:?+]?=|:)[ \t]{0,40}|(?=[ \t])(?<=\bENV[ \t]{1,9}[\w-]{1,120})[ \t]{1,40})/g;

/** What a text gives its variables: `given(name)`, every value of `ARG NAME=x`, `NAME: x`, `NAME: [x, y]`; and `spelled(value, links)`, a value with its variables written out, once for each thing they can be. */
function variablesOf(src) {
  const known = new Map();
  /** Name -> where its values begin, 60 of them at most. (The text is gone through once, however many names are asked for.) */
  let at = null;
  const given = (full) => {
    const name = full.slice(full.lastIndexOf(".") + 1);
    if (/^(?:secrets|vars)\./.test(full) || !name) return [];
    if (known.has(name)) return known.get(name);
    if (!at) {
      at = new Map();
      for (const m of src.matchAll(GIVES)) {
        const had = at.get(m[1]);
        if (!had) at.set(m[1], [m.index + m[0].length]);
        else if (had.length < 60) had.push(m.index + m[0].length);
      }
    }
    const all = new Set();
    const its = at.get(name) ?? [];
    for (const k of its) {
      const value = src.slice(k, k + 1200);
      const list = value[0] === "[" ? value.slice(1, value.indexOf("]") >>> 0).split(/[\s,"']{1,40}/) : [/^"([^"\n]*)|^'([^'\n]*)|^([^\s"',;]+)/.exec(value)?.slice(1).find((x) => x !== undefined)];
      for (const x of list) if (x) all.add(x);
    }
    // (more than can be gone through is as good as not known)
    known.set(name, its.length < 60 && all.size <= 12 ? [...all] : []);
    return known.get(name);
  };
  const spelled = (v, links, seen = []) => {
    let out = [""];
    let from = 0;
    let n = 0;
    for (const m of v.matchAll(VARIABLE)) {
      const name = m[1] ?? m[3] ?? m[5] ?? m[6];
      const again = seen.includes(name);
      const all = ++n > 4 || seen.length > 2 ? [] : [...(again ? [] : given(name)), m[2] ?? m[4]].filter(Boolean).flatMap((x) => spelled(x, links, [...seen, name]));
      // (`ENV PIP_INDEX_URL=$PIP_INDEX_URL` says nothing more of it)
      const to = all.length ? all : again ? [] : [links && FOLDER.test(name) && !/^secrets\./.test(name) ? "." : UNKNOWN];
      out = out.flatMap((a) => to.map((b) => a + v.slice(from, m.index) + b)).slice(0, 12);
      from = m.index + m[0].length;
    }
    return out.map((a) => a + v.slice(from));
  };
  return { given, spelled };
}

/**
 * The names of variables a text says somebody else fills in, without a value of its own: `ARG NAME` and `ARG NAME=""` of
 * a Dockerfile, `- NAME` and `NAME:` under a compose file's `args` or `environment`, `--build-arg NAME`, `docker run -e NAME`,
 * and tox's `passenv`. That is how a build is handed what must not stand in a file. `re`: which names, from the first letter to the last. One the text
 * gives a value anywhere, or a spare one, is not among them.
 */
function handedIn(rows, src, given, re) {
  const out = new Set();
  const had = new Set();
  const one = new RegExp(`^(?:${re})$`);
  let passed = false;
  rows.forEach((row, i) => {
    if (row.length > 1000) return;
    const names = [];
    const pass = /^\s{0,40}["']?pass_?env["']?\s{0,9}=(.*)$/i.exec(row)?.[1] ?? (passed && /^\s{1,40}[^=]*$/.test(row) ? row : null);
    passed = pass !== null;
    if (passed) names.push(...pass.split(/[\s,"'[\]]{1,40}/));
    const arg = /^\s{0,40}(?:ONBUILD\s{1,9})?ARG\s{1,40}(.*)$/i.exec(row);
    if (arg) for (const x of arg[1].split(/\s{1,40}/)) names.push(/^(\w{1,80})(?:=(?:""|'')?)?$/.exec(x)?.[1]);
    else {
      names.push(/^\s{1,40}-\s{1,9}["']?(\w{1,80})["']?\s{0,40}$/.exec(row)?.[1]);
      const key = /^\s{1,40}["']?(\w{1,80})["']?\s{0,9}:\s{0,40}$/.exec(row)?.[1];
      // (GitLab: the value stands in a line of its own below)
      if (key && !/^\s{1,40}(?:value|default)\s{0,9}:\s{0,9}["']?https?:/.test(rows[i + 1] ?? "") && !/^\s{1,40}(?:value|default)\s{0,9}:\s{0,9}["']?https?:/.test(rows[i + 2] ?? "")) names.push(key);
      for (const m of row.matchAll(/(?:--build-arg|\s--env|\s-e)[\s=]{1,9}["']?(\w{1,80})["']?(?=\s|$)/g)) names.push(m[1]);
    }
    // (each name is looked for in the whole text once)
    for (const n of names) if (n && one.test(n) && !had.has(n) && had.add(n) && !given(n).length && !new RegExp(`\\$\\{${n}:?-[^}\\s]`).test(src)) out.add(n);
  });
  return out;
}

/**
 * Where a text says Python's packages come from: { way, hosts }. `way`: "only" a private place, a private one "beside"
 * the public one (which package is from which is not said), or null when it names none that is private; `hosts`: where
 * the private ones are, as far as that is written down. A place is private when it is not known to be public: what is
 * behind a variable is too, unless the same text says what the variable is. A folder (`--find-links ./wheels`) is no index.
 * A variable for an index that the text only names (`ARG PIP_INDEX_URL`) is one whose value is private.
 * @param {string} text  a requirements file, a pip.conf, a pyproject.toml, a Dockerfile, a workflow, a script
 * @param {boolean} [any]  whether it can be a file of any other kind: a bare key like `index_url` counts only where the
 *   text speaks of pip or of such an index, since the settings of an app can have one of that name too
 */
export function pipIndexes(text, any = false) {
  const none = { way: null, hosts: [] };
  // (a requirements file can say it in two letters: `-i https://...`)
  if (!/index|links|mirror|source|pip|pypi|print-settings|netrc|Authenticate|^[ \t]{0,40}-[if]/im.test(text)) return none;
  const rows = rowsOf(text);
  const src = rows.join("\n");
  const { given, spelled } = variablesOf(src);
  const all = { index: new Set(), more: new Set(), links: new Set() };
  /** What a key may go on in: the next lines of a pip.conf (`last`), or a list in brackets over several (`open`). */
  let last = null;
  let open = null;
  let part = "";
  const inList = (l) => {
    if (open.urls) for (const m of l.matchAll(/\burl["']?\s{0,9}[=:]\s{0,9}["']([^"'\s]{1,1000})/g)) open.to.add(m[1]);
    else for (const x of l.replace(/\].*$/, "").split(/[\s,"'[]{1,40}/)) if (x) open.to.add(x);
    open.depth += (l.match(/\[/g)?.length ?? 0) - (l.match(/\]/g)?.length ?? 0);
    if (open.depth <= 0 || ++open.lines > 200) open = null;
  };
  /** The value behind a key. `many`: a variable or a key of a settings file, which can hold several (`https://a https://b`). */
  const take = (to, rest, many) => {
    if (rest[0] === "[") {
      open = { to, depth: 0, lines: 0 };
      return inList(rest);
    }
    const quote = /^["']/.exec(rest)?.[0];
    const words = (quote ? rest.slice(1).split(quote, 1)[0] : rest).split(/\s{1,40}/);
    // (uv's variables and --index also take `name=https://...`)
    words.forEach((w, i) => (!i || quote || (many && words.slice(1, i + 1).every((x) => /^https?:/i.test(x)))) && w && to.add(w));
    last = many || !words[0] ? to : null;
  };
  const hosts = new Set();
  let own = handedIn(rows, src, given, "(?:PIP|UV|PIPENV)_(?:EXTRA_INDEX_URL|INDEX_URL|DEFAULT_INDEX|INDEX|PYPI_MIRROR|CONFIG_FILE)").size > 0;
  if (FEED.test(src)) (own = true), hosts.add("Azure Artifacts");
  const bare = !any || /\bpip\b|pypi|\/simple\b/i.test(src);
  /** How many more lines `repo:` can stand in below `pypi:`, as Databricks names a package and its index. */
  let pypi = 0;
  for (const raw of rows) {
    // (more than any project names: that one of them is private is then as good as said)
    if (all.index.size + all.more.size + all.links.size > 300) {
      own = true;
      break;
    }
    // (a `#` with nothing before it is part of an address)
    const row = raw.replace(/\s#.*$/, "");
    if (filledIn(row.slice(0, 16_000), INTO_PIP)) own = true;
    if (open) {
      inList(row);
      continue;
    }
    if (last && /^\s{1,40}["']?https?:\/\/[^\s"']+(?:\s{1,40}https?:\/\/[^\s"']+)*["']?\s*$/i.test(row.slice(0, 4000))) {
      for (const x of row.trim().split(/["'\s]{1,40}/)) if (x) last.add(x);
      continue;
    }
    last = null;
    const head = /^\s{0,40}\[\[?\s{0,9}([\w.-]{1,100})\s{0,9}\]\]?\s{0,40}$/.exec(row);
    if (head) {
      part = `${head[1]}${/^\s{0,40}\[\[/.test(row) ? "[]" : ""}`;
      continue;
    }
    // [[tool.uv.index]], [[tool.poetry.source]], [[source]], and `index = [{ name = "a", url = "..." }]`
    if (part.endsWith("[]") && INDEX_TABLE.test(part.slice(0, -2))) {
      const url = /^\s{0,40}["']?url["']?\s{0,40}=\s{0,40}["']([^"'\s]{1,1000})/.exec(row);
      if (url) all.more.add(url[1]);
    }
    // (Pants: `indexes = ["https://...", ...]`)
    const repos = part === "python-repos" ? /^\s{0,40}indexes(?:\.add)?\s{0,40}=\s{0,40}(?=\[)/.exec(row) : null;
    if (repos) {
      open = { to: all.more, depth: 0, lines: 0 };
      inList(row.slice(repos[0].length));
      continue;
    }
    pypi = /\bpypi["']?\s{0,9}:/.test(row) ? 3 : pypi - 1;
    const repo = pypi > 0 ? /\brepo["']?\s{0,9}:\s{0,9}["']?(https?:[^\s"'}]{1,1000})/.exec(row) : null;
    if (repo) all.more.add(repo[1]);
    const list = /^(?:|tool\.(?:uv|poetry|pdm|rye))$/.test(part) ? INDEX_LIST.exec(row) : null;
    if (list) {
      open = { to: all.more, urls: true, depth: 0, lines: 0 };
      inList(row.slice(list[0].length));
      continue;
    }
    // one command after another: `pip install -r a.txt && curl -f https://...`. (`; python_version < "3.9"` ends none)
    const steps = row.split(/&&|\|\|?|;(?!\s{0,9}(?:python_|sys_platform|platform_|os_name|implementation_|extra\b))/);
    steps.forEach((long, i) => {
      const step = long.slice(0, 16_000);
      const tool = TOOL.exec(step)?.index ?? -1;
      const first = i ? -1 : /^\s*/.exec(step)[0].length;
      for (const [says, name] of TOLD) if (says.test(step)) (own = true) && name && hosts.add(name);
      const added = /\bpoetry\s{1,9}source\s{1,9}add\b[^\n]{0,300}?\s["']?(https?:[^\s"']{1,1000})/.exec(step);
      if (added) all.more.add(added[1]);
      for (const m of step.matchAll(PLACE)) {
        const key = (m[1] ?? m[2] ?? m[3]).toLowerCase().replace(/_/g, "-");
        // (--index is a word of other programs too; `index_url` in the settings of another tool is that tool's)
        if (m[1] === "index" && m.index !== first && !(tool >= 0 && tool < m.index)) continue;
        if (m[3] && !bare) continue;
        if (m[3] && /^tool\.(?!(?:uv|poetry|pdm|rye|hatch|pixi|cibuildwheel|pip)\b)/.test(part)) continue;
        const at = m.index + m[0].length;
        take(key === "find-links" ? all.links : /^(?:index-url|default-index|pypi-mirror)$/.test(key) ? all.index : all.more, step.slice(at, at + (step[at] === "[" ? 4000 : 1200)), !m[1]);
      }
      // a line of a requirements file begins with the short form, anywhere else it stands behind pip
      const from = tool >= 0 && !RUNS.test(step) ? tool : /^\s{0,40}-[if]/.test(step) && !i ? 0 : -1;
      if (from >= 0) for (const m of step.slice(from).matchAll(SHORT)) if (tool >= 0 || !m.index) (m[1] === "i" ? all.index : all.links).add(m[2]);
    });
  }
  /** What one address is: true for a public one, null for none at all (a folder), and the host of a private one, "" where that is not known. */
  const tell = (v) => {
    const url = /https?:\/\/.*/i.exec(v)?.[0].replace(/[)}\]'",;]+$/, "");
    if (url) {
      // (with an "@" further on, what looks like the host may be half of a password)
      const m = ADDRESS.exec(url.slice(0, 1200));
      return publicPip(url) || (m && !m[2]?.includes("@") ? m[1] : "");
    }
    // (wheels in a store of files: `s3://pears/wheels`)
    return v.includes(UNKNOWN) || /^(?:[\w.-]{1,60}=)?(?:\$|%\w{1,80}%)|^["']?(?:s3|gs|gcs|abfss?|az|s?ftp|ssh):\/\//i.test(v) ? "" : null;
  };
  const told = (set, links = false) => [...set].flatMap((v) => spelled(v, links)).map(tell).filter((x) => x !== null);
  const index = told(all.index);
  const more = [...told(all.more), ...told(all.links, true)];
  const ours = [...index, ...more].filter((x) => x !== true);
  if (!ours.length && !own) return none;
  for (const h of ours) if (h) hosts.add(h);
  return { way: index.length && ![...index, ...more].includes(true) && !own ? "only" : "beside", hosts: [...hosts] };
}

/** A scope as a command writes it: its name, or the variable that holds it (`@${CI_PROJECT_ROOT_NAMESPACE}`). */
const SCOPE = "(@[\\w.~-]{1,100}|@?\\$\\{?[\\w.]{1,100}\\}?)";
/** The commands that set a registry for npm, pnpm, yarn or bun: `npm config set @acme:registry https://...`. */
const SET = new RegExp(`\\b(?:npm|pnpm|yarn|bun)\\s{1,9}(?:config\\s{1,9})?set\\s{1,9}(?:--?[\\w=-]{1,30}\\s{1,9}){0,4}["']?(?:${SCOPE}:registry|npmScopes(?:\\.|\\[["']?)([\\w~-]{1,100})["']?\\]?\\.npmRegistryServer|registry|npmRegistryServer)["']?[\\s=]{1,9}["']?([^\\s"']{1,1000})`, "g");
/** The same as a line of an .npmrc, wherever it is written: `echo "@acme:registry=https://..." >> .npmrc`. */
const LINE = new RegExp(`${SCOPE}:registry["']?\\s{0,9}[=\\s]\\s{0,9}["']?([^\\s"'\\\\]{1,1000})`, "g");
/** And as yarn's settings in one line: `npmScopes --json '{"acme":{"npmRegistryServer":"https://..."}}'`. */
const SCOPE_IN = /["']?@?([\w~-]{1,100})["']?\s{0,9}:\s{0,9}\{[^{}]{0,400}?\bnpmRegistryServer["']?\s{0,9}:\s{0,9}["']?([^\s"'}]{1,1000})/g;
/** The variables they read it from, and what a command that installs is told. */
const REGISTRY_IS = /(?<![\w$-])(?:(?:npm_config|NPM_CONFIG|BUN_CONFIG|YARN)_(?:registry|REGISTRY)|YARN_NPM_REGISTRY_SERVER)["']?\s{0,9}[:=]\s{0,9}["'`]?([^\s"'`]{1,1000})|\b(?:npm|pnpm|yarn|bun)\b(?=[^\n]{0,300}\s(?:i|ci|install|add|update)\b)(?![^\n]{0,300}\b(?:publish|login|adduser)\b)[^\n]{0,300}?\s--registry[\s=]{1,9}["']?([^\s"']{1,1000})/g;
/**
 * An .npmrc that a build is handed and that lies nowhere in the project: a secret of a build or of a workflow, a file npm
 * is sent to, and Azure's steps, which write the feed and the password for it.
 */
const NPMRC_GIVEN = /(?:--mount=(?=\S{0,300}type=secret)|--secret[\s=]{1,9})\S{0,300}(?:npm_?rc|(?:npm_config|YARN_NPM)_registry)|\$\{secrets\.\w{0,60}npm_?rc|\bnpm_config_userconfig["']?\s{0,9}[:=\s]\s{0,9}["']?(?:\/run)?\/secrets?\/|\bnpmAuthenticate@\d|\bcustomRegistry["']?\s{0,9}:\s{0,9}["']?useFeed\b/i;
/** The same of one that is copied from the project's folder, or read there by another path: its name. It says all there is when it is there, and git was told to leave it out when it is not. (`COPY .npmrc* ./` takes one if there is one.) */
const NPMRC_COPIED = /^\s{0,40}(?:ONBUILD\s{1,9})?(?:COPY|ADD)\s(?![^\n]{0,1000}<<)(?:[^\n]{0,1000}?[\s"'/,[])??([\w.-]{0,60}npmrc[\w.-]{0,40})(?![\w.*-])|\bnpm_config_userconfig["']?\s{0,9}[:=\s]\s{0,9}["']?(?!\/dev\/null)(?:[\w.~-]{0,60}\/){0,12}([\w.-]{1,100})/i;
/** The host of an address, in small letters, or null. */
export const hostOf = (url) => /^["']?https?:\/\/(?:[^/@\s]{1,400}@)?([\w.-]{1,253})/i.exec(url)?.[1].toLowerCase() ?? null;
/** A registry on the machine itself or beside the one that runs a test: nobody's own names are kept there. */
const NEAR = /^https?:\/\/(?:localhost|127\.\d|0\.0\.0\.0|\[::1\]|(?:host\.docker\.internal|verdaccio|registry)(?=[:/]|$))/i;

/**
 * What the readers below find beside their words, for whoever reads all of a project's files: `ties`, the hosts a scope
 * is named for, and `loose`, the words that say nothing new where the project ties a scope to that host: [the word, the
 * host], null for a host that is not told, "/.npmrc" for a file of the project's own that is copied (it says all there
 * is when it is there). Without it those words are among the others.
 * @typedef {{ ties: Set<string>, loose: Map<string, [string, string | null]> }} More
 */
const loosely = (more, out, word, host) => void (more && more.loose.size < MANY ? more.loose.set(`${word} ${host}`, [word, host]) : out.add(word));

/**
 * What a text of commands or settings that is no file of npm's own says of private registries: words for `elsewhere`
 * (heldBack): "~@acme", "~*" or "~@". `owner`: whose repository it is, which is whose scope GitHub's registry has.
 * @param {string} text  a Dockerfile, a script, a workflow, a dependabot.yml
 * @param {string | null} [owner]
 * @param {More | null} [more]
 */
export function npmPlaces(text, owner = null, more = null) {
  const out = new Set();
  if (!/registry|codeartifact|npm_?rc|npmScopes|npm_config|npmAuthenticate|useFeed|print-settings|\bjf(?:rog)?\s/i.test(text)) return out;
  const rows = rowsOf(text);
  const src = rows.join("\n");
  const { given, spelled } = variablesOf(src);
  const own = owner && /^[\w.-]{1,100}$/.test(owner) ? `~@${owner.toLowerCase()}` : "~@";
  const loose = (word, host) => loosely(more, out, word, host);
  /** Puts down a registry that is not public, for a scope or for all. `aside`: a step is told of it, for what it installs or for what it publishes. */
  const put = (scope, url, aside = false) => {
    for (const v of spelled(url, false)) {
      const known = /^https?:\/\/[^\0]*$/i.test(v);
      if (NEAR.test(v) || (known ? publicNpm(`${v}/`) : !v.includes(UNKNOWN))) continue;
      const github = /^https?:\/\/npm\.pkg\.github\.com/i.test(v);
      if (scope) for (const s of spelled(scope, false)) {
        out.add(s.includes(UNKNOWN) ? "~@" : `~${s.startsWith("@") ? "" : "@"}${s.toLowerCase()}`);
        more?.ties.add(hostOf(v) ?? "");
      } else if (github && own !== "~@") out.add(own);
      else if (aside || github) loose(known && !github ? "~*" : "~@", hostOf(v));
      else out.add(known ? "~*" : "~@");
    }
  };
  if (handedIn(rows, src, given, "(?:npm_config|NPM_CONFIG|BUN_CONFIG|YARN)_(?:registry|REGISTRY)|YARN_NPM_REGISTRY_SERVER").size) out.add("~@");
  // (one that the text writes itself says what is in it)
  const writes = INTO_NPMRC.test(src);
  /** How many more lines stand in what a command writes into an .npmrc: `cat > .npmrc <<EOF`. */
  let into = 0;
  rows.forEach((long, i) => {
    // (more places than a project has: which scopes are private is then as good as not told)
    if (out.size > MANY) return void out.add("~@");
    const row = long.slice(0, 16_000);
    for (const m of row.matchAll(SET)) put(m[1] ?? m[2], m[3]);
    for (const m of row.matchAll(LINE)) put(m[1], m[2]);
    if (row.includes("npmScopes")) for (const m of row.matchAll(SCOPE_IN)) put(m[1], m[2]);
    for (const m of row.matchAll(REGISTRY_IS)) put(null, m[1] ?? m[2]);
    const main = into > 0 || /npmrc/i.test(row) ? /(?:^|[\s"'])registry\s{0,9}=\s{0,9}["']?([^\s"'\\]{1,1000})/.exec(row) : null;
    if (main) put(null, main[1]);
    into = /npmrc[^\n]{0,200}<<|<<[^\n]{0,200}npmrc/i.test(row) ? 20 : into - 1;
    if (NPMRC_GIVEN.test(row) || filledIn(row, INTO_NPMRC)) loose("~@", null);
    else if (!writes) {
      const file = NPMRC_COPIED.exec(row);
      if (file) loose("~@", `/${file[1] ?? file[2]}`);
    }
    if (/\bcodeartifact\s{1,9}login\b[^\n]{0,400}?\s--tool[\s=]{1,9}npm\b/.test(row)) out.add(/\s--namespace[\s=]{1,9}["']?@?([\w.~-]{1,100})/.exec(row)?.[1].toLowerCase().replace(/^/, "~@") ?? "~*");
    if (/\bartifacts\s{1,9}print-settings\s{1,9}npm\b/.test(row)) out.add(/\s--scope[\s=]{1,9}["']?@?([\w.~-]{1,100})/.exec(row)?.[1].toLowerCase().replace(/^/, "~@") ?? "~*");
    if (/(?<![\w.-])jf(?:rog)?\s{1,9}(?:rt\s{1,9})?(?:npm|pnpm|yarn)/.test(row)) out.add("~*");
    // actions/setup-node: `registry-url`, and `scope` beside it
    const url = /^(\s{0,60})["']?registry-url["']?\s{0,9}:\s{0,9}["']?([^\s"']{1,1000})/.exec(row);
    if (url) {
      const near = (step) => { for (let k = i + step, n = 0; n < 8 && rows[k]?.startsWith(url[1]); k += step, n++) { const m = /^\s{0,60}["']?scope["']?\s{0,9}:\s{0,9}["']?(@?[\w.~-]{1,100})/.exec(rows[k].slice(0, 400)); if (m) return m[1]; } return null; };
      put(near(-1) ?? near(1), url[2], true);
    }
  });
  return out;
}

/** What Renovate's settings name, as dependabotPlaces gives it. `registryUrls` stands for packages of every kind: what is beside it says which. */
export function renovatePlaces(text, more = null) {
  const out = { pip: false, hosts: [], npm: new Set(), go: false };
  let n = 0;
  for (const m of text.matchAll(/registryUrls["']?\s{0,40}:\s{0,40}\[([^\]]{0,2000})\]/gi)) {
    if (++n > 100) break;
    const from = Math.max(0, m.index - 600);
    const open = from + text.slice(from, m.index).lastIndexOf("{") + 1;
    const near = text.slice(Math.max(0, open - 60), m.index + m[0].length + 600).split("}")[0];
    const python = /pypi|\bpip|python|poetry|pep621|\/simple\b/i.test(near);
    if (!python && /docker|helm|maven|gradle|nuget|terraform|packagist|composer|rubygems|crate|galaxy|\bgo\b/i.test(near)) continue;
    for (const [url] of m[1].matchAll(/https?:\/\/[^\s"',]{1,1000}/gi)) {
      if (python && !publicPip(url)) {
        out.pip = true;
        if (hostOf(url)) out.hosts.push(hostOf(url));
      } else if (!python && !publicNpm(`${url}/`)) {
        const scopes = near.match(/@[\w.~-]{1,100}(?=\\?\/)/g) ?? [];
        for (const s of scopes) out.npm.add(`~${s.toLowerCase()}`);
        if (!scopes.length) loosely(more, out.npm, "~@", hostOf(url));
      }
    }
  }
  return out;
}

/** The names Go gives what is private: GOPRIVATE, and the two that stand for it in part. */
const GO_SAID = /(?<![\w$])(?:GOPRIVATE|GONOSUMDB|GONOPROXY)["']?(?:\s{0,9}[:?+]?=\s{0,9}|\s{0,9}:\s{1,9}|\s{1,9})["']?([^\s"';&]{1,2000})/g;
/** Where Go fetches modules from. */
const GO_FROM = /(?<![\w$])GOPROXY["']?(?:\s{0,9}[:?+]?=\s{0,9}|\s{0,9}:\s{1,9}|\s{1,9})["']?([^\s"';&]{1,2000})/g;
/** The places that hand out public modules to everybody: Google's, and the copies kept in China. */
const GO_PROXY = /^https?:\/\/(?:proxy\.golang\.(?:org|com\.cn)|(?:[\w-]{1,40}\.)?goproxy\.(?:io|cn|dev|link)|gocenter\.io|athens\.azurefd\.net|goproxy\.(?:baidu|bj\.bcebos)\.com|goproxy\.ustclug\.org|mirrors?\.(?:aliyun|cloud\.tencent|tencent|huaweicloud)\.com|repo\.huaweicloud\.com|mirrors?\.(?:[\w-]{1,63}\.){1,2}edu\.cn)(?=[:/]|$)/i;
/** What an address stands in for, in git's settings: for one owner's repositories, or for a whole host. */
const FOR_OWNER = /insteadOf[\\"'\s=]{1,9}(?:https?:\/\/|ssh:\/\/git@|git@)([\w.-]{1,100})[/:]([\w.-]{1,100})/gi;
const FOR_HOST = /insteadOf[\\"'\s=]{1,9}(?:https?:\/\/|ssh:\/\/(?:git@)?|git:\/\/|git@)([\w.-]{1,100})[/:]?(?![\w./:-])/gi;
/**
 * The Go modules a text calls private: patterns for readLock's `modules`. "\0" is among them where some are private and
 * which ones cannot be told, and "\0github.com" where that is so of one host.
 */
export function goPlaces(text) {
  const out = new Set();
  if (!/GOPRIVATE|GONOSUMDB|GONOPROXY|GOPROXY|insteadOf|\bmachine\s/i.test(text)) return out;
  const rows = rowsOf(text);
  const src = rows.join("\n");
  const { given, spelled } = variablesOf(src);
  if (handedIn(rows, src, given, "GOPRIVATE|GONOSUMDB|GONOPROXY").size) out.add(UNKNOWN);
  /** The address of a part of git's settings: `[url "https://..."]`, with `insteadOf = ...` below it. */
  let heading = "";
  for (const long of rows) {
    const row = long.slice(0, 16_000);
    for (const m of row.matchAll(GO_SAID)) for (const v of spelled(m[1], false)) for (const x of v.split(",")) {
      // (`GOPRIVATE=*` says that some are and not which; with the other two it only turns a check of Go's off)
      if (x.includes(UNKNOWN) || (x === "*" && m[0].startsWith("GOPRIVATE"))) out.add(UNKNOWN);
      else if (/^[\w.*?~/-]{2,200}$/.test(x) && /[.*]/.test(x)) out.add(x);
    }
    // (a proxy of somebody's own has private modules beside the public ones. `ARG GOPROXY` alone is for whoever builds far from Google's)
    for (const m of row.matchAll(GO_FROM)) if (/^https?:|\$\{?(?:secrets|vars)\./i.test(m[1])) for (const v of spelled(m[1], false)) for (const x of v.split(/[,|]/)) {
      if (x.includes(UNKNOWN) || (/^https?:/i.test(x) && !GO_PROXY.test(x) && !NEAR.test(x))) out.add(UNKNOWN);
    }
    heading = /^\s{0,40}\[/.test(row) ? /^\s{0,40}\[\s{0,9}url\s([^\]]{1,1000})/i.exec(row)?.[1] ?? "" : heading;
    // `git config --global url."https://$TOKEN@github.com/acme/".insteadOf "https://github.com/acme/"`: a sign-in for one owner
    for (const m of row.matchAll(FOR_OWNER)) out.add(`${m[1]}/${m[2]}`);
    // and `url."https://$TOKEN@github.com/".insteadOf "https://github.com/"` for all of a host: some there are private
    let from = 0;
    for (const m of row.matchAll(FOR_HOST)) {
      const by = row.slice(from, m.index);
      const at = by.lastIndexOf("url.");
      if (at >= 0 ? by.includes("@", at) : !by.trim() && heading.includes("@")) out.add(`${UNKNOWN}${m[1].toLowerCase()}`);
      from = m.index + m[0].length;
    }
    for (const m of row.matchAll(/\bmachine\s{1,9}([\w-]{1,63}(?:\.[\w-]{1,63}){1,5})\s{1,9}login\s/g)) if (GO.test(`${m[1]}/`)) out.add(`${UNKNOWN}${m[1].toLowerCase()}`);
    // (more places than a project has: which ones are private is then as good as not told)
    if (out.size > MANY) return new Set([UNKNOWN]);
  }
  return out;
}

/** What .github/dependabot.yml says of private registries: { pip, hosts, npm, go }: whether there is an index for Python and where, words for `elsewhere` as npmPlaces gives them, and whether there is a proxy for Go. */
export function dependabotPlaces(text, owner = null, more = null) {
  const out = { pip: false, hosts: [], npm: new Set(), go: false };
  let on = false;
  const list = [];
  for (const row of String(text).split(/\r?\n/).filter((l) => l.length < MAX_LINE && l.trim() && !/^\s{0,40}#/.test(l))) {
    if (/^\S/.test(row)) on = /^registries\s{0,9}:/.test(row);
    else if (on) {
      const m = /^(\s{1,40})["']?([\w.-]{1,100})["']?\s{0,9}:\s{0,9}["']?([^\s"']{0,900})/.exec(row);
      if (m && (!list.length || m[1].length <= list[0].at)) list.push({ at: m[1].length });
      else if (m) list.at(-1)[m[2]] = m[3];
    }
  }
  for (const { type, url = "", ...x } of list) {
    if (type === "python-index" && !publicPip(url)) {
      out.pip = true;
      const host = ADDRESS.exec(url)?.[1];
      if (host) out.hosts.push(host);
    } else if (type === "npm-registry" && !publicNpm(`${url}/`)) {
      if (x["replaces-base"] === "true") out.npm.add("~*");
      else if (owner && /^https?:\/\/npm\.pkg\.github\.com/i.test(url)) out.npm.add(`~@${owner.toLowerCase()}`);
      else loosely(more, out.npm, "~@", hostOf(url));
    } else if (type === "goproxy-server" && !/^https:\/\/proxy\.golang\.org\b/.test(url)) out.go = true;
  }
  return out;
}

/** The way of pipIndexes alone. */
export const pipPlaces = (text) => pipIndexes(text).way;

/** Python packages everybody knows: their names say nothing about who asks, so they are looked up also where a private index could have been the one that gave them. */
const KNOWN = new Set(("absl-py accelerate aiobotocore aiofiles aiohappyeyeballs aiohttp aioredis aiosignal aiosqlite alabaster alembic altair amqp annotated-types ansible ansible-core anthropic antlr4-python3-runtime anyio apache-airflow apache-beam apispec appdirs apscheduler argcomplete argon2-cffi arrow asgiref asn1crypto astroid asttokens async-timeout asyncpg attrs authlib autobahn autopep8 awscli azure-common azure-core azure-identity azure-keyvault-secrets azure-storage-blob babel backoff backports-zoneinfo bcrypt beautifulsoup4 billiard black bleach blinker bokeh boto boto3 botocore bottle brotli build cachecontrol cachelib cachetools catalogue celery certifi cffi cfgv channels channels-redis chardet charset-normalizer cherrypy click cloudpickle colorama coloredlogs configobj configparser contourpy coverage croniter cryptography cssselect cycler cython daphne dash databricks-sdk datasets dateparser dbt-core debugpy decorator defusedxml deprecated diffusers dill distlib distributed distro dj-database-url django django-allauth django-cors-headers django-debug-toolbar django-environ django-extensions django-filter django-ninja django-redis django-storages djangorestframework djangorestframework-simplejwt dnspython docker docopt docutils dulwich ecdsa elastic-transport elasticsearch email-validator et-xmlfile eventlet execnet executing faker falcon fastapi fastapi-users fastavro fastjsonschema feedparser filelock flake8 flask flask-admin flask-appbuilder flask-caching flask-cors flask-jwt-extended flask-limiter flask-login flask-mail flask-migrate flask-restful flask-security flask-session flask-socketio flask-sqlalchemy flask-wtf flower fonttools frozenlist fsspec ftfy future gensim gevent gitdb gitpython google-api-core google-api-python-client google-auth google-auth-httplib2 google-auth-oauthlib google-cloud-bigquery google-cloud-core google-cloud-pubsub google-cloud-storage google-genai google-generativeai googleapis-common-protos gql gradio graphene graphene-django graphql-core greenlet grpcio grpcio-status grpcio-tools gspread gunicorn h11 h2 h5py hiredis hpack html5lib httpcore httplib2 httptools httpx httpx-sse huggingface-hub humanize hupper hvac hypercorn hyperframe hypothesis identify idna imageio imagesize importlib-metadata importlib-resources iniconfig invoke ipykernel ipython ipywidgets isodate isort itsdangerous itypes jaraco-context jedi jinja2 jiter jmespath joblib json5 jsonpatch jsonpointer jsonschema jupyter jupyter-client jupyter-core jupyter-server jupyterlab jwcrypto keras keyring kiwisolver kombu kubernetes langchain langchain-community langchain-core langchain-openai langgraph langsmith lazy-object-proxy ldap3 librosa litellm litestar llama-index llvmlite loguru lxml lz4 mako markdown markdown-it-py markupsafe marshmallow marshmallow-sqlalchemy matplotlib mccabe mdurl mistune mlflow mock more-itertools motor mpmath msal msgpack msrest multidict mypy mypy-extensions mysql-connector-python mysqlclient nbconvert nbformat nest-asyncio networkx nltk nodeenv notebook numba numpy oauthlib onnx onnxruntime openai opencv-python opencv-python-headless openpyxl opentelemetry-api opentelemetry-sdk orjson packaging pandas paramiko parso passlib pathspec peewee pendulum pexpect pillow pip pip-tools pipenv platformdirs playwright plotly pluggy ply poetry polars pre-commit prometheus-client prompt-toolkit propcache protobuf psutil psycopg psycopg-binary psycopg2 psycopg2-binary py pyarrow pyasn1 pyasn1-modules pycodestyle pycparser pycryptodome pycryptodomex pydantic pydantic-core pydantic-settings pydot pyflakes pygments pyjwt pylint pymongo pymssql pymysql pynacl pyodbc pyopenssl pyparsing pypdf pypdf2 pyramid pyrsistent pyserial pysocks pytest pytest-asyncio pytest-cov pytest-django pytest-mock pytest-xdist python-dateutil python-decouple python-docx python-dotenv python-engineio python-http-client python-jose python-magic python-multipart python-slugify python-socketio pytz pywin32 pyyaml pyzmq qrcode quart rapidfuzz ray redis referencing regex reportlab requests requests-oauthlib requests-toolbelt resend responses restrictedpython rich rpds-py rq rsa ruamel-yaml ruff s3fs s3transfer safetensors sanic scikit-image scikit-learn scipy scrapy seaborn selenium sendgrid sentence-transformers sentencepiece sentry-sdk setuptools shapely simplejson six slack-sdk slowapi smmap sniffio snowballstemmer snowflake-connector-python sortedcontainers soupsieve spacy sphinx sqlalchemy sqlalchemy-utils sqlmodel sqlparse sse-starlette starlette statsmodels streamlit stripe structlog supabase sympy tabulate tenacity tensorboard tensorflow tensorflow-cpu termcolor text-unidecode threadpoolctl tiktoken tinycss2 tokenizers toml tomli tomlkit toolz torch torchaudio torchvision tornado tox tqdm traitlets transformers trio twilio twisted txaio typer types-requests typing-extensions typing-inspect typing-inspection tzdata tzlocal ujson uritemplate urllib3 uvicorn uvloop validators vine virtualenv waitress watchdog watchfiles wcwidth weasyprint webencodings websocket-client websockets webob werkzeug wheel whitenoise wrapt wsproto wtforms xgboost xlrd xlsxwriter xmltodict yarl zipp zope-interface zstandard").split(" "));

/** Whether a Python package is one that everybody knows. */
export const knownPython = (name) => KNOWN.has(pyName(name));

/** requirements.txt: what is pinned. A range or a bare name does not say what is installed (`open`). */
function fromRequirements(text, apart) {
  const out = [];
  const names = [];
  // (a line goes on after a backslash, and pip's hashes can make it very long)
  for (const raw of text.replace(/\\\r?\n/g, " ").split(/\r\n|\r|\n/)) {
    const l = raw.slice(0, MAX_LINE).replace(/(?:^|\s)#.*$/, "").replace(/\s--(?:hash|global-option|config-settings)\b.*$/, "").split(";")[0].trim();
    // (`-e git+https://...#egg=pears`, as pip freeze writes one from a repository; a folder is the project's own)
    const edit = /^(?:-e|--editable)[\s=]{1,9}["']?((?:git|hg|svn|bzr)\+|https?:)?/.exec(l);
    if (edit?.[1]) {
      apart.private = (apart.private ?? 0) + 1;
      const egg = /[#&]egg=([\w.-]{1,100})/.exec(l)?.[1];
      if (egg) names.push([egg, "@"]);
    }
    if (!l || /^--?(?:i|f|e|editable|index-url|extra-index-url|find-links|no-index|no-binary|only-binary|prefer-binary|pre|trusted-host|use-feature|require-hashes)\b/.test(l)) continue;
    // (the files it names are read on their own, when they are in the project)
    const takes = /^(-[rc]\s*=?\s*|--(?:requirement|constraint)(?:\s*=\s*|\s+))["']?([^"']+)/.exec(l);
    if (takes) {
      (apart[/^--?c/.test(takes[1]) ? "bounds" : "names"] ??= []).push(takes[2].trim());
      continue;
    }
    // (`.` and `.[dev]`: the project itself, whose own list says what it needs)
    if (/^\.(?:\[[^\]]*\])?$/.test(l)) continue;
    const m = /^([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/.exec(l);
    const pin = m && /^\(?\s*={2,3}\s*([\w.+!-]+)\s*\)?$/.exec(m[2]);
    if (m && (pin || /^(?:$|[@(<>=~!])/.test(m[2]))) names.push([m[1], pin ? pin[1] : m[2].startsWith("@") ? "@" : null]);
    if (pin) out.push({ eco: "PyPI", name: m[1].toLowerCase(), version: pin[1] });
    else if (m && /^@\s*(?:git\+|https?:|file:|ssh:)/.test(m[2])) out.push({ eco: "PyPI", name: m[1], version: "0", private: "entry" });
    else if (m && /^(?:$|[(<>=~!])/.test(m[2])) apart.open = (apart.open ?? 0) + 1;
    else if (/^(?:git\+|https?:|file:|ssh:|\.{0,2}\/)/.test(l)) apart.private = (apart.private ?? 0) + 1;
    else skip(apart);
  }
  apart.list = { names, whole: marked(text, names.length) };
  return out;
}

/** Whether a tool that writes down everything that is installed left its mark in a requirements file: pip-compile, uv, PDM, `pip freeze -r`, hashes (pip then asks for one of every package). */
function marked(text, pins) {
  if (/--no-deps\b/.test(text.slice(0, 2000))) return false;
  if (/^#[^\n]{0,80}(?:\bautogenerated by (?:pip-compile|uv)\b|@generated by PDM\b)|^## The following requirements were added by pip freeze:/m.test(text) || /\s--hash[= ]\w{2,9}:/.test(text)) return true;
  // ("# via flask" under each one; a comment of somebody's own that says so stands at one or two)
  return pins > 0 && (text.match(/(?:^|[ \t])# via\b/gm)?.length ?? 0) * 2 >= pins;
}

/** What some packages have brought in from this version on, in every release since: "name version: what it brings in". */
const BRINGS = `fastapi 0: starlette pydantic; starlette 0.15: anyio; anyio 3.0: idna; uvicorn 0.12: click h11; pydantic 2.0: pydantic-core annotated-types typing-extensions; flask 1.0: werkzeug jinja2 itsdangerous click; jinja2 2.8: markupsafe; werkzeug 2.2: markupsafe; django 3.0: asgiref sqlparse; requests 2.16: urllib3 idna certifi; httpx 0.13: httpcore certifi; httpcore 1.0: h11 certifi; sqlalchemy 2.0: typing-extensions; alembic 1.0: sqlalchemy mako; mako 1.0: markupsafe; pandas 1.0: numpy python-dateutil; python-dateutil 2.7: six; scipy 1.0: numpy; scikit-learn 0.23: numpy scipy joblib threadpoolctl; matplotlib 3.0: numpy cycler kiwisolver pyparsing python-dateutil; boto3 1.4: botocore jmespath s3transfer; botocore 1.13: jmespath python-dateutil urllib3; celery 5.0: kombu billiard vine click; kombu 4.6: amqp; aiohttp 3.0: yarl multidict attrs; beautifulsoup4 4.8: soupsieve; openai 1.0: httpx pydantic tqdm distro; pytest 6.2: pluggy iniconfig packaging; djangorestframework 3.12: django; flask-sqlalchemy 3.0: flask sqlalchemy; flask-login 0.5: flask werkzeug; flask-migrate 3.0: flask alembic; python-jose 3.0: ecdsa rsa pyasn1; sentry-sdk 1.0: urllib3 certifi; torch 2.0: filelock sympy networkx jinja2; google-api-core 2.0: googleapis-common-protos protobuf google-auth requests; jsonschema 4.18: attrs referencing rpds-py jsonschema-specifications; streamlit 1.12: altair pandas numpy protobuf tornado click`
  .split("; ").map((x) => /^(\S+) (\d+)(?:\.(\d+))?: (.+)$/.exec(x)).map(([, name, a, b, list]) => [name, [Number(a), Number(b ?? 0), list.split(" ")]]);
/** Packages that bring nothing in: a list of these alone leaves nothing out. */
const ALONE = new Set("certifi docutils h11 idna itsdangerous lxml markupsafe numpy orjson passlib peewee pillow psutil psycopg2 psycopg2-binary pycryptodome pymysql python-dotenv pytz pyyaml simplejson six sqlparse tabulate toml ujson urllib3 whitenoise".split(" "));

/**
 * The requirements files that do not hold everything that gets installed: [{ file, why }]. `why`: [a package, what it
 * brings in and no list names] where that is certain, null where it cannot be told. `lists`: [{ file, names, whole }],
 * what readLock says of each (`apart.list`; `names`: [name, version], "@" for one from an address, null for no exact
 * one), and `near`, for each list that is installed with it, a Set of the names there; `also`: names every list has.
 * pip freeze leaves no mark. Its list is told by two things nobody who picks packages does: it is in the order of the
 * alphabet, and it names what those packages bring in, all that is known of it (`BRINGS`).
 */
export function notWhole(lists, also = []) {
  const brings = new Map(BRINGS);
  const sorted = (names) => [(n) => n.toLowerCase(), pyName].some((key) => names.every((n, i) => !i || key(names[i - 1]) <= key(n)));
  return lists.flatMap((l) => {
    if (l.whole || !l.names.some((x) => x[1])) return [];
    const named = [new Set([...also, ...l.names.map((x) => x[0])].map(pyName)), ...(l.near ?? [])];
    const links = new Set();
    for (const [n, v] of l.names) {
      const [a, b, list] = brings.get(pyName(n)) ?? [];
      const [x, y] = /^(\d+)(?:\.(\d+))?/.exec(v ?? "")?.slice(1).map((k) => Number(k ?? 0)) ?? [];
      if (!list || x === undefined || x < a || (x === a && y < b)) continue;
      const out = list.find((k) => !named.some((all) => all.has(k)));
      if (out) return [{ file: l.file, why: [n, out] }];
      for (const k of list) links.add(k);
    }
    const names = l.names.map((x) => x[0]);
    return l.names.every((x) => x[1]) && ((links.size > 1 && sorted(names)) || names.every((n) => ALONE.has(pyName(n)))) ? [] : [{ file: l.file, why: null }];
  });
}

/** composer.lock: what Packagist gave says so. */
const fromPackagist = (p) => (p["notification-url"] ? /^https:\/\/(?:repo\.)?packagist\.org\//.test(p["notification-url"]) : !p.dist?.url && !p.source?.url);

/**
 * What a lockfile installs. `name` is the file's own name; `manifest` is the text of the package.json beside it,
 * which yarn's file needs to tell the project's own dependencies from the rest. [] when it cannot be read. `apart`, when
 * given, says what was not read as a package: how many are from a private place (`private`), are written in a way this
 * does not understand or are no package's name or version (`skipped`), name no exact version (`open`); which files it
 * takes in with -r (`names`) and -c (`bounds`), which entries download something else than they say (`other`), whether it broke (`broken`), and
 * the names it left out because a registry of somebody's own has them (`kept`, a Set), for npm the names it gives the
 * public registry's address (`shown`), all the names it left out (`left`), how many names without a scope it left out (`mirror`), the folders it speaks for
 * (`folders`), and every name it holds in whatever way (`holds`). Of a requirements file also how many names may be private ones
 * (`maybe`) and what notWhole asks about (`list`); of a go.mod for a Go that lists only part of what is built, that Go (`part`).
 * npm's packages and Go's modules that may be private ones, since the settings name a private place and not what is from
 * there, are counted apart (`unsure`), and npm's named (`doubt`).
 * What it is given: `elsewhere`, what the project's settings say of npm's registries (heldBack), for Python "pip only" or
 * "pip beside" (pipIndexes), `owner`, whose repository this is ("acme" on GitHub, "gitlab.com/acme" elsewhere): their
 * other Go modules may be private, `modules`, the patterns of those the project calls so (goPlaces), and `asked`,
 * "ecosystem|name" of what is looked up anyway, whatever the settings of before said (`told`: whether one of those, or one whose name is not known, was left out).
 * @returns {Locked[]}
 */
export function readLock(name, text, manifest = null, apart = {}) {
  try {
    text = text.replace(/^\uFEFF/, "");
    let list = [];
    const own = () => {
      try {
        return manifest ? JSON.parse(manifest) : null;
      } catch {
        return null;
      }
    };
    if (name === "package-lock.json" || name === "npm-shrinkwrap.json") list = fromNpm(JSON.parse(text), apart, own());
    else if (name === "package.json") {
      const d = JSON.parse(text);
      list = d.packages ? fromNpm(d, apart) : fromManifest(d, apart);
    } else if (name === "pnpm-lock.yaml") list = fromPnpm(lines(text, LONG_LINE), apart);
    else if (name === "yarn.lock") list = fromYarn(lines(text, LONG_LINE), own(), apart);
    else if (name === "bun.lock") list = fromBun(text, apart);
    else if (name === "requirements.txt") list = fromRequirements(text, apart);
    else if (name === "poetry.lock" || name === "uv.lock") list = fromBlocks(text, "PyPI", fromPyPi, apart);
    else if (name === "Cargo.lock") list = fromBlocks(text, "crates.io", (part) => (/^source = /m.test(part) ? CRATES.test(part) || (/^source = "(?:git|path)\+/m.test(part) && "entry") : null), apart);
    else if (name === "composer.lock") {
      const d = JSON.parse(text);
      for (const [key, dev] of [["packages", false], ["packages-dev", true]]) for (const p of d[key] ?? []) list.push({ eco: "Packagist", name: p.name, version: String(p.version ?? "").replace(/^v/, ""), ...(fromPackagist(p) ? {} : { private: true }), dev });
    } else if (name === "Gemfile.lock") list = fromGemfile(text);
    else if (name === "go.mod") list = fromGoMod(text, apart.owner, apart);
    // (two people's changes that nobody put together yet: what stands between the marks is read as far as it goes)
    if (/^(?:<{7}|>{7})(?: |$)/m.test(text)) skip(apart);
    const elsewhere = apart.elsewhere ?? new Set();
    const pip = name === "requirements.txt" && (elsewhere.has("pip only") || elsewhere.has("pip beside") || pipPlaces(text) !== null);
    const out = [];
    if (apart.asked && apart.private) apart.told = true; // (left out above, by an address that does not say the name)
    for (const { private: hidden, shown, ...x } of list) {
      // (a name that has gone out already is no secret of the lists of before)
      const gone = apart.asked?.has(`${x.eco}|${x.eco === "PyPI" ? pyName(x.name) : x.name}`);
      const held = !hidden && !gone && x.eco === "npm" ? heldBack(String(x.name), shown, elsewhere) : hidden;
      if (x.eco === "npm") {
        (apart.holds ??= new Set()).add(String(x.name));
        if (x.as) apart.holds.add(String(x.as));
        if (shown) (apart.shown ??= new Set()).add(String(x.name));
      } else if (name !== "requirements.txt") (apart.holds ??= new Set()).add(x.eco === "PyPI" ? pyName(x.name) : String(x.name));
      // (`2.32.3+pears1`: a build of somebody's own of what everybody knows)
      if (!hidden && pip && !gone && (!KNOWN.has(pyName(x.name)) || /\+(?!cu\d|cpu\b|rocm)/.test(x.version))) apart.maybe = (apart.maybe ?? 0) + 1;
      else if (held === "maybe" && !gone) {
        apart.unsure = (apart.unsure ?? 0) + 1;
        (apart.doubt ??= new Set()).add(String(x.as ?? x.name));
      } else if (held && held !== "maybe") {
        apart.private = (apart.private ?? 0) + 1;
        if (gone) apart.told = true;
        // (a registry that has names without a scope is a copy of the public one, or stands in for it)
        if (hidden !== "entry" && x.eco === "npm" && !String(x.name).startsWith("@")) apart.mirror = (apart.mirror ?? 0) + 1;
        if (x.eco === "npm") (apart.left ??= new Set()).add(String(x.as ?? x.name));
        // (their names, for whoever reads the lists beside this one: they stay here)
        if (hidden === true && !(x.eco === "PyPI" ? KNOWN.has(pyName(x.name)) : SCOPES.has(String(x.name).split("/")[0]))) {
          const kept = (apart.kept ??= new Set());
          kept.add(String(x.name));
          if (x.as) kept.add(String(x.as));
        }
      } else if (!nameOk(x.eco, String(x.name)) || !VERSION.test(String(x.version))) skip(apart);
      else {
        if (x.via && !nameOk(x.eco, x.via)) delete x.via;
        out.push(x);
      }
    }
    return mergeLocked(out);
  } catch {
    apart.broken = true;
    return [];
  }
}
