// What stands between this app and an attack while a hole is still there: which shields are up, which are not seen in the
// repository, and the text to put each one up for this app's framework and host. stackOf() says what the app is built
// with, stopgap() writes the firewall rule that holds a hole for the days until its fix is live.
//
// Invariants:
// - Read only, and nothing is sent anywhere. A shield says what is in the repository: "missing" means "not seen here",
//   because a host can set a header or a limit that no file shows, and the words of every such shield say so.
// - A finding is not told twice: a shield names the place another rule found and leaves the why to that rule.
// - What is suggested is the documented setting of the tool the app already uses, and the gentlest form of it first: a
//   policy only reports before it blocks, a firewall rule asks before it refuses.
// - No value of a settings file that can hold a key (.npmrc) is ever quoted.
// - Pure once the files are read: the same repository gives the same shields in the same order.
//
// Where the settings come from (read 2026-12-29): nextjs.org/docs (content-security-policy, proxy), svelte.dev/docs/kit
// (configuration, csp), docs.astro.build (security.csp), nuxt-security.vercel.app, helmet.js.org, hono.dev
// (secure-headers), docs.djangoproject.com (howto/csp), docs.stripe.com/security/guide, developers.google.com
// (tag-platform/security/guides/csp, identity/gsi), developers.cloudflare.com (turnstile, waf/custom-rules,
// ruleset-engine, workers rate-limit binding, static-assets/headers), vercel.com/docs (vercel-firewall, cli/firewall,
// cdn-security/encryption), docs.netlify.com, docs.npmjs.com (cli v11 and v12 config), pnpm.io (settings,
// supply-chain-security), yarnpkg.com (configuration, blog), bun.com/docs (bunfig), docs.astral.sh/uv, docs.github.com
// (dependabot options, actions secure-use, workflow lockfiles), docs.renovatebot.com (presets).

import { createHash } from "node:crypto";
import { posix } from "node:path";
import { fileRoute, importsOf } from "../code.mjs";
import { CLIENT, openFile, place, SERVER, TOOLING, withHandlers } from "./base.mjs";
import { lineOf, mask } from "./read.mjs";
import { readOwn } from "./repo.mjs";
import { workflowHoles } from "./workflows.mjs";

/**
 * @typedef {import("./base.mjs").Place} Place
 * @typedef {{ way: string, method?: string, kind?: string, file: string, line: number, auth?: string, limit?: unknown, does: string[] }} Door
 * @typedef {{ id: string, title: string, state: "on" | "partly" | "missing", stops: string, cwe: string[], how: string, put: { file: string, text: string } | null, seen: Place | null, score: number }} Shield
 *   `put.file`: a path from the repository's root, or where it goes when that is not a file ("your terminal").
 * @typedef {{ framework: string | null, version: string | null, host: string | null, manager: string | null, managerVersion: string | null, names: string[], root: string, ts: boolean, server: string | null }} Stack
 *   `root`: the folder of the app the shields are for, "" or with a "/" at its end; `server`: what answers its requests
 *   ("Worker": a Cloudflare Worker with no framework).
 */

/** Folders that hold somebody's copy, sample or trial of an app, not the app. */
const SAMPLES = /(?:^|\/)(?:examples?|samples?|demos?|compat|backups?|bench(?:marks?)?|research|realapps|corpus|sandbox|playgrounds?|starters?|temp(?:_folder)?|tmp|\.(?!github\/)[\w-]+)\//i;
/** A templates/ folder holds a server's own pages, or the starters a tool hands out: the first are files of HTML. */
const elsewhere = (p) => SAMPLES.test(p) || (/(?:^|\/)templates?\//.test(p) && !/\.(?:html?|j2|jinja2?|twig|njk|erb|ejs|hbs|liquid|phtml|php)$/i.test(p));
/** Reports a tool wrote: nobody's page. */
const WRITTEN = /(?:^|\/)(?:playwright-report|test-results|storybook-static|coverage|lcov-report|allure-report|\.?docusaurus)\//i;
const major = (v) => Number(/\d+/.exec(v ?? "")?.[0] ?? Infinity);
const atLeast = (v, a, b = 0) => {
  const m = /(\d+)(?:\.(\d+))?/.exec(v ?? "");
  return !!m && (Number(m[1]) > a || (Number(m[1]) === a && Number(m[2] ?? 0) >= b));
};
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "");
const baseOf = (p) => p.slice(p.lastIndexOf("/") + 1);
const depth = (p) => p.split("/").length;
const list = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`);
const either = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} or ${a.at(-1)}`);
const some = (a, max = 3) => (a.length > max ? `${a.slice(0, max).join(", ")} and ${a.length - max} more` : list(a));

// ------------------------------------------------------------------------------------------------ what the app is

/** By the package that makes an app one of them, the ones that build on others first. */
const FRAMEWORKS = [
  ["next", "Next.js"], ["@sveltejs/kit", "SvelteKit"], ["nuxt", "Nuxt"], ["astro", "Astro"], ["@remix-run/react", "Remix"], ["@react-router/dev", "React Router"],
  ["@tanstack/react-start", "TanStack Start"], ["gatsby", "Gatsby"], ["@angular/core", "Angular"], ["react-scripts", "Create React App"], ["vite", "Vite"],
  ["@nestjs/core", "NestJS"], ["express", "Express"], ["fastify", "Fastify"], ["hono", "Hono"], ["koa", "Koa"], ["expo", "Expo"],
];
const SERVERS = ["NestJS", "Express", "Fastify", "Hono", "Koa"];

/** Products as the lists of attacks name them, by the package that brings them in. */
const PRODUCTS = [
  [/^react$/, "React"], [/^vue$/, "Vue"], [/^svelte$/, "Svelte"], [/^stripe$|^@stripe\//, "Stripe"], [/^@supabase\//, "Supabase"], [/^firebase(?:-admin)?$/, "Firebase"], [/^@?prisma(?:\/client)?$/, "Prisma"],
  [/^drizzle-orm$/, "Drizzle"], [/^mongo(?:ose|db)$/, "MongoDB"], [/^(?:pg|postgres|@neondatabase\/serverless)$/, "PostgreSQL"], [/^mysql2?$/, "MySQL"], [/^(?:redis|ioredis|@upstash\/redis)$/, "Redis"],
  [/^(?:better-)?sqlite3$/, "SQLite"], [/^@clerk\//, "Clerk"], [/^next-auth$|^@auth\//, "Auth.js"], [/^electron$/, "Electron"], [/^react-native$/, "React Native"], [/^openai$/, "OpenAI"],
  [/^@anthropic-ai\/sdk$/, "Anthropic"], [/^ai$/, "Vercel AI SDK"], [/^@?langchain/, "LangChain"], [/^socket\.io$/, "Socket.IO"], [/^graphql$/, "GraphQL"], [/^axios$/, "Axios"], [/^jquery$/, "jQuery"],
  [/^payload$/, "Payload"], [/^@strapi\/strapi$/, "Strapi"], [/^sanity$/, "Sanity"], [/^nodemailer$/, "Nodemailer"], [/^resend$/, "Resend"], [/^wrangler$/, "Cloudflare"],
];

/** Commands and files that say where the app is put online. */
const DEPLOYS = [
  ["Cloudflare", /\bwrangler\s+(?:deploy|publish|pages\s+deploy)\b|cloudflare\/wrangler-action|opennextjs-cloudflare\s+deploy/], ["Vercel", /\bvercel\s+(?:deploy|--prod)|vercel-action/], ["Netlify", /\bnetlify\s+deploy|netlify\/actions/],
  ["Firebase Hosting", /\bfirebase\s+deploy|action-hosting-deploy/], ["Fly.io", /\bfly(?:ctl)?\s+deploy/], ["GitHub Pages", /actions\/deploy-pages|\bgh-pages\b/], ["Railway", /\brailway\s+up\b/],
];

const stacks = new WeakMap();
/**
 * What the app is built with and where it runs, from package.json, the settings files and the workflows.
 * @returns {Stack}
 */
export function stackOf(repo) {
  if (!stacks.has(repo)) stacks.set(repo, readStack(repo));
  return stacks.get(repo);
}

function packagesOf(repo) {
  const out = [];
  for (const [p, text] of repo.conf) {
    if (baseOf(p) !== "package.json" || (p !== "package.json" && elsewhere(p))) continue;
    try {
      const json = JSON.parse(text);
      if (json && typeof json === "object") out.push({ dir: dirOf(p), json, deps: { ...json.peerDependencies, ...json.devDependencies, ...json.dependencies } });
    } catch {
      /* not a package.json anybody can read */
    }
  }
  return out;
}

function readStack(repo) {
  const paths = new Set(repo.paths);
  const packages = packagesOf(repo).map((p) => {
    // vitest brings vite in: a Vite app has a page of its own
    const i = FRAMEWORKS.findIndex(([dep]) => p.deps[dep] && (dep !== "vite" || paths.has(`${p.dir}index.html`)));
    return { ...p, rank: i < 0 ? 99 : i };
  });
  const apps = packages.filter((p) => p.rank < 99).sort((a, b) => a.rank - b.rank || depth(a.dir) - depth(b.dir) || a.dir.localeCompare(b.dir));
  const first = packages.find((p) => p.dir === "" && p.rank < FRAMEWORKS.length - 1) ?? apps[0] ?? null;
  const names = new Set();
  let framework = first ? FRAMEWORKS[first.rank][1] : null;
  const range = first ? first.deps[FRAMEWORKS[first.rank][0]] : null;
  let root = first?.dir ?? "";
  for (const p of packages) {
    if (p.rank < 99) names.add(FRAMEWORKS[p.rank][1]);
    for (const [dep, name] of FRAMEWORKS) if (p.deps[dep] && dep !== "vite") names.add(name);
    for (const dep of Object.keys(p.deps)) for (const [re, name] of PRODUCTS) if (re.test(dep)) names.add(name);
  }
  // what answers the app's requests when the pages are not what answers them
  let server = first && SERVERS.includes(framework) ? framework : first && framework !== "Expo" && !["Vite", "Create React App", "Angular"].includes(framework) ? framework : null;
  server ??= SERVERS.find((s) => packages.some((p) => p.deps[FRAMEWORKS.find(([, n]) => n === s)[0]])) ?? null;
  const other = otherServer(repo, paths);
  if (other) {
    names.add(other.name);
    if (["Laravel", "WordPress"].includes(other.name)) names.add("PHP");
    server ??= other.name;
    if (!framework || framework === "Expo") [framework, root] = [other.name, other.dir];
  }
  for (const [p, text] of repo.conf) {
    if (elsewhere(p)) continue;
    if (/(?:^|\/)(?:Dockerfile|Containerfile|(?:docker-)?compose)[\w.-]*$/i.test(p)) {
      names.add("Docker");
      for (const m of text.matchAll(/^[ \t]*(?:FROM|image:)\s+["']?(?:[\w.-]+\/)*(postgres|mysql|mariadb|redis|mongo|nginx|httpd|php|wordpress|elasticsearch|rabbitmq)\b/gim)) names.add({ postgres: "PostgreSQL", mysql: "MySQL", mariadb: "MariaDB", redis: "Redis", mongo: "MongoDB", nginx: "nginx", httpd: "Apache", php: "PHP", wordpress: "WordPress", elasticsearch: "Elasticsearch", rabbitmq: "RabbitMQ" }[m[1].toLowerCase()]);
    } else if (/(?:^|\/)nginx[\w.-]*$/i.test(p)) names.add("nginx");
    else if (/(?:^|\/)supabase\/config\.toml$/.test(p)) names.add("Supabase");
    else if (/\.rules$/.test(p) && /service\s+(?:cloud\.firestore|firebase\.storage)/.test(text)) names.add("Firebase");
  }
  const worker = workerOf(repo, root);
  if (worker) {
    const text = [worker, ...importsOf(repo.code, worker)].map((p) => repo.files.get(p) ?? "").join("\n");
    const from = (name) => new RegExp(`["']${FRAMEWORKS.find(([, n]) => n === name)[0].replace("/", "\\/")}["'/]`).test(text);
    // a package that is only listed answers nobody: the worker's own file does
    if (SERVERS.includes(framework) && !from(framework)) framework = null;
    if (!framework || STATIC.includes(framework)) server = SERVERS.find(from) ?? "Worker";
  }
  const host = hostOf(repo, packages, root);
  if (host && !["nginx", "GitHub Pages"].includes(host)) names.add(host.replace(/ Hosting$/, ""));
  if (host === "nginx") names.add("nginx");
  return {
    framework, version: /\d+(?:\.\d+){0,2}/.exec(framework && first ? range ?? "" : "")?.[0] ?? null, host, ...managerOf(repo, packages, root),
    names: [...names].sort(), root, ts: paths.has(`${root}tsconfig.json`) || paths.has("tsconfig.json"), server,
  };
}

/** The file a Cloudflare Worker of this folder starts with, or null. */
function workerOf(repo, root) {
  for (const f of ["wrangler.jsonc", "wrangler.json", "wrangler.toml"]) {
    const main = /^[^\S\n]*["']?main["']?\s*[:=]\s*["']([^"']+)["']/m.exec(repo.conf.get(`${root}${f}`) ?? "")?.[1];
    const p = main && posix.normalize(`${root}${main}`);
    if (p && repo.files.has(p)) return p;
  }
  return null;
}

/** A server that is not JavaScript: { name, dir }, or null. */
function otherServer(repo, paths) {
  const at = (re) => [...paths].find((p) => re.test(p) && !elsewhere(p));
  const artisan = at(/(?:^|\/)artisan$/);
  if (artisan) return { name: "Laravel", dir: dirOf(artisan) };
  const wp = at(/(?:^|\/)wp-(?:config(?:-sample)?|settings)\.php$/);
  if (wp) return { name: "WordPress", dir: dirOf(wp) };
  const rails = at(/(?:^|\/)config\/application\.rb$/);
  if (rails) return { name: "Rails", dir: rails.replace(/config\/application\.rb$/, "") };
  const by = new Map();
  let php = null;
  for (const [p, text] of repo.files) {
    if (elsewhere(p) || TOOLING.test(p)) continue;
    if (/\.py$/.test(p)) {
      const m = /^[^\S\n]*(?:from|import)\s+(django|flask|fastapi)\b/m.exec(text)?.[1];
      if (m) by.set(m, [...(by.get(m) ?? []), p]);
    } else if (!php && /\.php$/.test(p)) php = p;
  }
  const [name, files] = [...by].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  // a server is what makes the app, not one script that borrows a helper
  if (name) return { name: { django: "Django", flask: "Flask", fastapi: "FastAPI" }[name], dir: dirOf(files.sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))[0]) };
  return php ? { name: "PHP", dir: dirOf(php) } : null;
}

function hostOf(repo, packages, root) {
  const votes = new Map();
  const vote = (host, n) => votes.set(host, (votes.get(host) ?? 0) + n);
  for (const [p, text] of repo.conf) {
    if (elsewhere(p)) continue;
    const near = ["", root].includes(dirOf(p)) ? 2 : 0.5;
    const base = baseOf(p);
    // (a vercel.json with nothing in it is what is left of an app that moved away)
    if (base === "vercel.json" && /"(?!\$schema")\w+"\s*:/.test(text)) vote("Vercel", near);
    else if (base === "netlify.toml") vote("Netlify", near);
    else if (/^wrangler\.(?:toml|jsonc?)$/.test(base) || /^open-next\.config\./.test(base)) vote("Cloudflare", near);
    else if (base === "firebase.json" && /"hosting"/.test(text)) vote("Firebase Hosting", near);
    else if (base === "fly.toml") vote("Fly.io", near);
    else if (base === "render.yaml") vote("Render", near);
    else if (/^railway\./.test(base)) vote("Railway", near);
    else if (/^nginx[\w.-]*$/i.test(base) || /(?:^|\/)nginx\/.*\.conf$/i.test(p)) vote("nginx", 1);
    else if (base === "Caddyfile") vote("Caddy", 1);
    if (/(?:^|\/)\.github\/workflows\//.test(p)) for (const [host, re] of DEPLOYS) if (re.test(text)) vote(host, 3);
  }
  for (const p of packages) {
    if (p.dir !== "" && p.dir !== root) continue;
    const scripts = JSON.stringify(p.json.scripts ?? {});
    for (const [host, re] of DEPLOYS) if (re.test(scripts)) vote(host, 2);
    if (Object.keys(p.deps).some((d) => /^@vercel\/(?!og$|ncc$)/.test(d))) vote("Vercel", 1);
    if (Object.keys(p.deps).some((d) => /^@netlify\//.test(d))) vote("Netlify", 1);
  }
  if (repo.paths.some((p) => /^netlify\/(?:edge-)?functions\//.test(p))) vote("Netlify", 1);
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const LOCKS = { "package-lock.json": "npm", "npm-shrinkwrap.json": "npm", "pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn", "bun.lock": "bun", "bun.lockb": "bun" };

/** The package manager the project is installed with: { manager, managerVersion }. */
function managerOf(repo, packages, root) {
  if (!packages.length) return { manager: null, managerVersion: null };
  const classic = () => !repo.paths.some((p) => /(?:^|\/)\.yarnrc\.yml$/.test(p));
  for (const dir of ["", root]) {
    const said = /^(npm|pnpm|yarn|bun)@(\d[\w.-]*)/.exec(packages.find((p) => p.dir === dir)?.json.packageManager ?? "");
    if (said) return { manager: said[1] === "yarn" && major(said[2]) < 2 ? "yarn-classic" : said[1], managerVersion: said[2] };
  }
  const locks = repo.paths.filter((p) => LOCKS[baseOf(p)] && !elsewhere(p)).sort((a, b) => Number(dirOf(b) === root) - Number(dirOf(a) === root) || depth(a) - depth(b));
  let near = [...new Set(locks.filter((p) => dirOf(p) === dirOf(locks[0])).map((p) => LOCKS[baseOf(p)]))];
  if (near.length > 1) {
    // two lockfiles side by side: the one the build installs with
    const used = near.filter((m) => [...repo.conf].some(([p, t]) => /(?:^|\/)(?:Dockerfile[\w.-]*|vercel\.json|netlify\.toml|[\w.-]+\.ya?ml)$/.test(p) && new RegExp(`(?<![\\w-])${m}\\s+(?:ci|install|i)\\b`).test(t)));
    near = used.length ? used : near.includes("npm") ? ["npm"] : near;
  }
  const m = near[0] ?? "npm";
  return { manager: m === "yarn" && classic() ? "yarn-classic" : m, managerVersion: null };
}

// ------------------------------------------------------------------------------------------------ reading

const plains = new WeakMap();
/** A file's text with its comments blanked, whichever way the file writes them. Kept: many places of one file ask for it. */
function plain(repo, file) {
  if (!plains.has(repo)) plains.set(repo, new Map());
  const had = plains.get(repo);
  if (!had.has(file)) had.set(file, uncommented(repo, file));
  return had.get(file);
}
function uncommented(repo, file) {
  const text = repo.conf.get(file) ?? repo.files.get(file) ?? "";
  if (/\.(?:[cm]?[jt]sx?|vue|svelte|astro|php|jsonc)$/i.test(file)) return repo.code.files.has(file) ? openFile(repo.code, repo.cache, file).code : mask(text).code;
  if (/\.html?$/i.test(file)) return text.replace(/<!--[\s\S]*?-->/g, (s) => s.replace(/[^\n]/g, " "));
  if (/\.json$/i.test(file)) return text;
  return text.replace(/^[^\S\n]*#[^\n]*/gm, (s) => " ".repeat(s.length));
}

const all = (repo) => [...repo.conf, ...[...repo.files].filter(([p]) => !repo.conf.has(p))];
/** Files that are part of the app: not a tool's, a sample's or a page of documentation. */
const ours = (p) => !elsewhere(p) && !TOOLING.test(p) && !WRITTEN.test(p) && !/\.mdx?$/i.test(p);

/** Frameworks whose pages are files in the end: the host sends their headers, or the server that hands them out. */
const STATIC = ["Vite", "Create React App", "Angular", "Gatsby", null];
const SETTINGS = /(?:^|\/)(?:_headers|vercel\.json|now\.json|netlify\.toml|firebase\.json|Caddyfile|\.htaccess|settings\.py|[\w.-]+\.conf|nginx[\w.-]*)$|\.html?$/i;

/**
 * Who sends the pages, and which files speak for them: { by, counts(file) }. `by`: the framework, or the server that
 * hands out a built page. A monorepo's other apps, and an API beside pages a host sends, say nothing about the pages.
 */
function pagesOf(repo, stack) {
  // (a shared package names the framework too: an app of its own is started or put online)
  const apps = packagesOf(repo).filter((p) => FRAMEWORKS.some(([d]) => p.deps[d] && d !== "vite") && ["dev", "start", "serve", "deploy"].some((x) => p.json.scripts?.[x])).map((p) => p.dir);
  const workers = [...repo.conf.keys()].filter((p) => /^wrangler\.(?:toml|jsonc?)$/.test(baseOf(p))).map(dirOf);
  // (a site made of files is where its first page is, and a worker beside it speaks for its own pages)
  const home = stack.framework === null && !stack.server ? dirOf(startPage(repo, stack) ?? "") : stack.root;
  const away = [...new Set([...apps, ...workers])].filter((d) => d && !home.startsWith(d));
  const flat = STATIC.includes(stack.framework);
  const hands = flat && !!stack.server && [...repo.files].some(([p, t]) => ours(p) && /express\.static|serveStatic|@fastify\/static|koa-static|StaticFiles|send_from_directory|sendFile\([^\n]*index\.html/.test(t));
  const byHost = flat && ["Vercel", "Netlify", "Firebase Hosting", "GitHub Pages"].includes(stack.host);
  return {
    by: hands && !["Vercel", "Netlify", "Firebase Hosting", "GitHub Pages", "nginx", "Caddy"].includes(stack.host) ? stack.server : stack.framework ?? (stack.server === "Worker" ? "Worker" : null),
    counts: (p) => ours(p) && ((stack.framework === null && !home) || !away.some((d) => p.startsWith(d))) && (!byHost || SETTINGS.test(p)),
  };
}

const SETS_HEADERS = /content-?security-?policy|x-?frame-?options|x-content-type-options|strict-transport-security|referrer-policy|permissions-policy|frame-ancestors|\bhelmet\b|secureHeaders|\bSECURE_\w+|nuxt-security|contentSecurityPolicy|\bcsp\s*:|Talisman|content_security_policy/i;

/** A file that names one header more often than this is a list or made by a machine: the first ones say enough. */
const MOST = 40;
/** Every place that sets one of the browser's guards: Map(guard -> { file, i, value }[]). `counts`: pagesOf's. */
function headersSet(repo, counts) {
  const found = new Map(Object.keys(GUARDS).map((k) => [k, []]));
  for (const [file, raw] of all(repo)) {
    if (!SETS_HEADERS.test(raw) || !counts(file)) continue;
    const text = plain(repo, file);
    const words = /nginx|\.conf$|Caddyfile$|\.htaccess$/i.test(file);
    for (const [k, g] of Object.entries(GUARDS)) {
      let looked = 0;
      for (const m of text.matchAll(g.name)) {
        if (++looked > MOST) break;
        const value = valueAfter(text, m.index + m[0].length, words);
        if (value === null) continue;
        // the name and the value in one string (`header("X: v")`), or a sentence that names a header
        const open = !words && !SETTINGS.test(file) && text[m.index + m[0].length] === ":";
        if (open && !g.value.test(value.slice(0, value.search(/["'`\n]/) + 1 || 300))) continue;
        const said = /^(["'`])((?:(?!\1)[\s\S]){0,4000})/.exec(value);
        // in a list of names, or in a test of somebody else's page, no value follows
        if (said ? !g.value.test(said[2]) && !(said[1] === "`" && /\$\{/.test(said[2])) : !g.value.test(value.slice(0, value.search(/\n/) + 1 || 300)) && !/^(?!(?:string|undefined|null|boolean|number|true|false)\b)[A-Za-z_$[(]/.test(value)) continue;
        found.get(k).push({ file, i: m.index, value });
      }
    }
    // the libraries that set them all: helmet(), Hono's secureHeaders(), nuxt-security, Flask's Talisman
    const lib = /(?<![\w.])(?:helmet|secureHeaders|Talisman)\s*\(|["']nuxt-security["']|register\(\s*helmet\b/.exec(text);
    if (lib) for (const k of ["hsts", "nosniff", "referrer", "frame"]) found.get(k).push({ file, i: lib.index, value: "" });
    const csp = lib && /contentSecurityPolicy(ReportOnly)?\s*:\s*(?=\{|\[|[a-z])(?!false|true)/i.exec(text);
    // (Hono's sets no policy by itself; the others do, and fill in what a policy of yours leaves out)
    const full = !!lib && !/secureHeaders/.test(lib[0]);
    if (csp) found.get("csp").push({ file, i: csp.index, value: text.slice(csp.index + csp[0].length, csp.index + 4000), report: !!csp[1], full });
    else if (full && !/contentSecurityPolicy\s*:\s*false|content_security_policy\s*=\s*(?:None|False)/.test(text)) found.get("csp").push({ file, i: lib.index, value: "", full, lib: true });
    // Django sends these three by itself once SecurityMiddleware is on
    if (/django\.middleware\.security\.SecurityMiddleware/.test(text)) for (const k of ["nosniff", "referrer"]) found.get(k).push({ file, i: text.indexOf("django.middleware.security"), value: "" });
    if (/django\.middleware\.clickjacking/.test(text)) found.get("frame").push({ file, i: text.indexOf("django.middleware.clickjacking"), value: "" });
    const hsts = /^[^\S\n]*SECURE_HSTS_SECONDS\s*=\s*[1-9a-z(]/im.exec(text);
    if (hsts) found.get("hsts").push({ file, i: hsts.index, value: "" });
    const dj = /^[^\S\n]*(?:SECURE_CSP|CONTENT_SECURITY_POLICY)(_REPORT_ONLY)?\s*=\s*/m.exec(text);
    if (dj) found.get("csp").push({ file, i: dj.index, value: text.slice(dj.index + dj[0].length, dj.index + 4000), report: !!dj[1] });
    // what writes the nonces or hashes itself: SvelteKit's and Astro's own setting, Rails' initializer
    const own = /(?:svelte|vite|astro)\.config\./.test(file) ? /\bcsp\s*:\s*(?:\{|true)/.exec(text) : /\.rb$/.test(file) ? /content_security_policy\s+do\s*\|/.exec(text) : null;
    if (own) found.get("csp").push({ file, i: own.index, value: text.slice(own.index, own.index + 4000).replace(/\.(\w+)_(src|ancestors|uri)\b/g, " $1-$2"), hashed: true, report: /reportOnly\s*:\s*\{/.test(text.slice(own.index)) && !/directives\s*:\s*[{[]/.test(text.slice(own.index)) });
  }
  // a worker that hands out the site's files speaks for its pages: a file of its own admin page does not
  for (const [k, l] of found) {
    const site = l.filter((p) => SETTINGS.test(p.file) || /\bASSETS\s*\.\s*fetch\s*\(/.test(repo.files.get(p.file) ?? ""));
    if (site.length && site.length < l.length && !l.some((p) => SETTINGS.test(p.file))) found.set(k, site.map((p) => ({ ...p, site: true })));
  }
  return found;
}

/** What a header's name is given: `"X": "v"`, `"X", "v"`, `key: "X", value: "v"`, `["X"] = "v"`, `X: v`; null when nothing is. */
function valueAfter(text, from, words) {
  // (`"X", "v"`: a comma counts after a closed quote only, for a sentence has commas too)
  const m = /^(?:["'`]\s*,\s*|["'`]?\]?\s*[:=]\s*|["'`]?\]?\s*(?:(?=["'`])|(?=\s?content\s*=)))(?:\{\s*)?(?:["']?(?:value|content)["']?\s*[:=]\s*\{?\s*)?/.exec(text.slice(from, from + 200));
  if (m) return text.slice(from + m[0].length, from + m[0].length + 4000);
  const w = words ? /^[^\S\n]+/.exec(text.slice(from, from + 40)) : null;
  return w ? text.slice(from + w[0].length, from + w[0].length + 4000) : null;
}

const GUARDS = {
  csp: { name: /Content-Security-Policy(?:-Report-Only)?/gi, value: /(?:default|script|style|img|connect|frame|object|font)-src|frame-ancestors|base-uri|sandbox/i },
  hsts: { name: /Strict-Transport-Security/gi, value: /max-age=/i, header: "Strict-Transport-Security", put: "max-age=31536000" },
  nosniff: { name: /X-Content-Type-Options/gi, value: /nosniff/i, header: "X-Content-Type-Options", put: "nosniff" },
  frame: { name: /X-Frame-Options/gi, value: /DENY|SAMEORIGIN/i, header: "X-Frame-Options", put: "SAMEORIGIN" },
  referrer: { name: /Referrer-Policy/gi, value: /no-referrer|origin|unsafe-url/i, header: "Referrer-Policy", put: "strict-origin-when-cross-origin" },
  permissions: { name: /Permissions-Policy/gi, value: /=\s*(?:\(|\*)/, header: "Permissions-Policy", put: "" },
};

/** One directive of a policy, however it is written: `script-src 'self'; ...`, `scriptSrc: ["'self'"]`; null when absent. */
function directive(policy, name) {
  const camel = name.replace(/-(\w)/g, (_, x) => x.toUpperCase());
  const m = new RegExp(`(?<![\\w-])(?:${name}|${camel})(?![\\w-])["'\`]?\\s*[:,]?\\s*`, "i").exec(policy);
  if (!m) return null;
  const rest = policy.slice(m.index + m[0].length, m.index + m[0].length + 900);
  const end = rest.search(/;|(?<![\w-])(?:default|script|style|img|connect|frame|object|font|worker|media|manifest|child)(?:-src|Src)(?![\w])|(?:base|form|frame)-(?:uri|action|ancestors)|(?:baseUri|formAction|frameAncestors)\b|report-(?:uri|to)/);
  return end < 0 ? rest : rest.slice(0, end);
}

/** What the policy in the repository does: { kind: "strict" | "inline" | "wide" | "report" | "frame", file, i } or null. */
function policyOf(repo, set) {
  const rank = ["strict", "inline", "wide", "report", "frame"];
  const seen = [];
  let written;
  for (const p of set) {
    // one route's own policy (a download, an answer in JSON) is not the pages'
    if (/(?:^|\/)api\/(?:.*\/)?route\.[jt]s$/.test(p.file)) continue;
    const text = plain(repo, p.file);
    let value = p.value;
    // the value is a name: the text it stands for, in this file or in the one the policy is written in
    if (!p.lib && !GUARDS.csp.value.test(value.slice(0, value.search(/\n\s*\n|\}\s*[,\n]/) + 1 || 700)) && !/^\s*[{[]/.test(value)) {
      const here = text.search(/(?:default|script)-src|frame-ancestors/i);
      if (here < 0 && written === undefined) written = all(repo).find(([f, t]) => ours(f) && /\.[cm]?[jt]s$/.test(f) && /script-src/i.test(t) && /default-src/i.test(t)) ?? null;
      const other = here < 0 ? written : null;
      value = here >= 0 ? text.slice(here, here + 4000) : other ? plain(repo, other[0]).slice(other[1].search(/(?:default|script)-src/i)) : value;
    }
    const report = p.report || /^Content-Security-Policy-Report-Only/i.test(text.slice(p.i)) || /reportOnly\s*:\s*true|contentSecurityPolicyReportOnly\s*:\s*true/i.test(value + (p.lib ? text : ""));
    const script = directive(value, "script-src-elem") ?? directive(value, "script-src") ?? directive(value, "default-src");
    const own = p.hashed || /nonce|strict-dynamic|sha(?:256|384|512)-/i.test(script ?? "");
    const wide = /(?:^|[\s"'`[,])(?:\*|https:|http:|data:)(?=$|[\s"'`\],])/.test(script ?? "") && !/strict-dynamic/i.test(script);
    const kind = script === null && !p.hashed && !p.full ? "frame" : report ? "report" : script === null ? "strict" : !own && /unsafe-inline/i.test(script) ? "inline" : wide ? "wide" : "strict";
    // everything off is what a file or a plain answer is sent with: the pages' own policy names their scripts
    if (kind === "strict" && !SETTINGS.test(p.file) && !p.full && !p.hashed && /^[\s"'`[]*'none'/.test(script ?? "") && directive(value, "script-src") === null) continue;
    seen.push({ kind, file: p.file, i: p.i });
  }
  // (such a worker writes the policy of every page first, and those of single pages after it)
  if (set[0]?.site && seen.length) return seen[0];
  return seen.sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind))[0] ?? null;
}

// ------------------------------------------------------------------------------------------------ what the pages load

/**
 * Services whose scripts, frames and requests are not in the app's own code, with the hosts their documentation names.
 * `dep`: the package that brings it to the page; `host`: an address in a script or frame tag; `text`: words in a page.
 */
const SERVICES = [
  { name: "Stripe", dep: /^@stripe\/(?:stripe-js|react-stripe-js)$/, host: /^js\.stripe\.com$/, script: ["https://js.stripe.com", "https://*.js.stripe.com"], frame: ["https://js.stripe.com", "https://*.js.stripe.com", "https://hooks.stripe.com"], connect: ["https://api.stripe.com"] },
  { name: "Stripe", text: /EmbeddedCheckout|initEmbeddedCheckout|createEmbeddedCheckoutPage/, script: ["https://checkout.stripe.com"], frame: ["https://checkout.stripe.com"], connect: ["https://checkout.stripe.com"] },
  { name: "Stripe", dep: /^@stripe\/(?:react-)?connect-js$/, host: /^connect-js\.stripe\.com$/, script: ["https://connect-js.stripe.com", "https://js.stripe.com"], frame: ["https://connect-js.stripe.com", "https://js.stripe.com"] },
  { name: "PayPal", dep: /^@paypal\/(?:react-paypal-js|paypal-js)$/, host: /(?:^|\.)paypal\.com$/, script: ["https://*.paypal.com", "https://*.paypalobjects.com"], frame: ["https://*.paypal.com"], connect: ["https://*.paypal.com"] },
  { name: "Google Tag Manager", dep: /^react-(?:gtm-module|ga4)$/, host: /^www\.googletagmanager\.com$/, text: /\bGTM-[A-Z0-9]{5,}\b|<Google(?:TagManager|Analytics)\b/, script: ["https://www.googletagmanager.com"], frame: ["https://www.googletagmanager.com"], connect: ["https://www.googletagmanager.com", "https://*.google-analytics.com", "https://*.google.com"] },
  { name: "Cloudflare Turnstile", dep: /turnstile/, host: /^challenges\.cloudflare\.com$/, script: ["https://challenges.cloudflare.com"], frame: ["https://challenges.cloudflare.com"] },
  { name: "hCaptcha", dep: /hcaptcha/, host: /(?:^|\.)hcaptcha\.com$/, script: ["https://hcaptcha.com", "https://*.hcaptcha.com"], frame: ["https://hcaptcha.com", "https://*.hcaptcha.com"], style: ["https://hcaptcha.com", "https://*.hcaptcha.com"], connect: ["https://hcaptcha.com", "https://*.hcaptcha.com"] },
  { name: "reCAPTCHA", dep: /recaptcha/, text: /google\.com\/recaptcha\//, script: ["https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/"], frame: ["https://www.google.com/recaptcha/", "https://recaptcha.google.com/recaptcha/"], connect: ["https://www.google.com/recaptcha/"] },
  { name: "Google sign-in", dep: /^@react-oauth\/google$/, host: /^accounts\.google\.com$/, text: /accounts\.google\.com\/gsi\//, script: ["https://accounts.google.com/gsi/client"], frame: ["https://accounts.google.com/gsi/"], style: ["https://accounts.google.com/gsi/style"], connect: ["https://accounts.google.com/gsi/"] },
  { name: "Clerk", dep: /^@clerk\/(?!backend|types|testing)/, script: ["https://*.clerk.accounts.dev", "https://challenges.cloudflare.com", "https://*.protect.clerk.com"], frame: ["https://challenges.cloudflare.com", "https://*.protect.clerk.com"], connect: ["https://*.clerk.accounts.dev", "https://*.protect.clerk.com:*"] },
  { name: "Supabase", text: /(?:NEXT_PUBLIC|VITE|PUBLIC|NUXT_PUBLIC|REACT_APP)_SUPABASE_URL/, connect: ["https://*.supabase.co", "wss://*.supabase.co"] },
  { name: "Firebase", dep: /^firebase$/, script: ["https://apis.google.com"], frame: ["https://*.firebaseapp.com"], connect: ["https://*.googleapis.com", "https://*.firebaseio.com", "wss://*.firebaseio.com"] },
  { name: "PostHog", dep: /^posthog-js$/, script: ["https://*.posthog.com"], connect: ["https://*.posthog.com"] },
  { name: "Sentry", dep: /^@sentry\/(?:nextjs|react|browser|vue|svelte|sveltekit|astro|nuxt|remix|angular)$/, connect: ["https://*.sentry.io"] },
  { name: "Meta Pixel", host: /^connect\.facebook\.net$/, text: /connect\.facebook\.net/, script: ["https://connect.facebook.net"], connect: ["https://www.facebook.com"] },
  { name: "Microsoft Clarity", dep: /^@microsoft\/clarity$/, text: /www\.clarity\.ms\/tag/, script: ["https://*.clarity.ms"], connect: ["https://*.clarity.ms"] },
  { name: "Google Maps", dep: /^@(?:googlemaps\/js-api-loader|react-google-maps\/api|vis\.gl\/react-google-maps)$/, text: /maps\.googleapis\.com\/maps\/api\/js/, script: ["https://maps.googleapis.com"], connect: ["https://maps.googleapis.com"], style: ["https://fonts.googleapis.com"], font: ["https://fonts.gstatic.com"] },
  { name: "GenClass", dep: /^@genclass\/runtime$/, connect: ["https://genclass.dev"] },
];

const HOST = String.raw`(?:https?:)?\/\/([\w-]+(?:\.[\w-]+)+(?::\d+)?)`;
/** Hosts that serve every package anybody published: only the file itself is a source, not the host. */
const ANYBODYS = /^(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)$/;
const TAGS = {
  script: [new RegExp(String.raw`<[Ss]cript\b[^>]{0,300}?\bsrc\s*=\s*\{?\s*["'${"`"}]${HOST}`, "g"), new RegExp(String.raw`\.src\s*=\s*["'${"`"}]${HOST}[^"'${"`"}\s]{0,200}\.js\b`, "g")],
  frame: [new RegExp(String.raw`<iframe\b[^>]{0,300}?\bsrc\s*=\s*\{?\s*["'${"`"}]${HOST}`, "g")],
  style: [new RegExp(String.raw`<link\b[^>]{0,300}?\bhref\s*=\s*\{?\s*["'${"`"}]${HOST}[^"'${"`"}\s]{0,900}["'${"`"}][^>]{0,200}?\brel\s*=\s*["']stylesheet`, "g"), new RegExp(String.raw`<link\b[^>]{0,200}?\brel\s*=\s*["']stylesheet["'][^>]{0,200}?\bhref\s*=\s*\{?\s*["'${"`"}]${HOST}`, "g")],
};
const ASKS = /(?<![\w$])(?:fetch|\$fetch|EventSource|WebSocket|sendBeacon|axios(?:\.\w+)?|ky(?:\.\w+)?)\s*\(\s*["'`](https|wss?):\/\/([\w-]+(?:\.[\w-]+)+)/g;
const ASKS_NAME = /(?<![\w$])(?:fetch|\$fetch|EventSource|WebSocket|axios(?:\.\w+)?|ky(?:\.\w+)?)\s*\(\s*(?:`\$\{\s*([\w$]+)\s*\}|([\w$]+)\s*[+,)])/g;
const PUBLIC_ADDRESS = /(?:process\.env|import\.meta\.env)\.((?:NEXT_PUBLIC|VITE|PUBLIC|REACT_APP)_\w*(?:URL|HOST|ENDPOINT|ORIGIN|API_BASE|API)\w*)/g;
const PAGE = /\.(?:[jt]sx|vue|svelte|astro|html?|php|phtml|erb|ejs|hbs|liquid|twig|njk|j2|mdx)$/i;

/** Where the pages' scripts, frames, styles and requests come from, read from the code and from what is installed. */
function loadsOf(repo, stack) {
  const l = { script: new Set(), frame: new Set(), connect: new Set(), style: new Set(), font: new Set(), form: new Set(), code: [], others: new Set(), env: new Set(), wasm: false, media: false, camera: false, microphone: false, geolocation: false, lent: new Set() };
  const deps = new Set(packagesOf(repo).filter((p) => p.dir === "" || p.dir === stack.root).flatMap((p) => Object.keys(p.deps)));
  const on = new Set(SERVICES.filter((s) => s.dep && [...deps].some((d) => s.dep.test(d))));
  const next = stack.framework === "Next.js";
  for (const [file, text] of all(repo)) {
    if (!file.startsWith(stack.root) || !ours(file) || (repo.conf.has(file) && !/\.html?$/.test(file))) continue;
    const js = /\.[cm]?[jt]s$/.test(file);
    if (!js && !PAGE.test(file)) continue;
    const own = CLIENT.test(text) || /instrumentation-client\./.test(file);
    // a file that brings the server in asks from the server
    const serves = /(?:\brequire\(\s*|\bfrom\s+)["'](?:node:[\w/]+|express|fastify|koa|hono(?:\/[\w-]+)?|fs|http)["']/.test(text) && !own;
    const browser = own || (serves ? false : next ? /(?:^|\/)pages\/(?!api\/)/.test(file) || /\.html?$/.test(file) : !SERVER.test(file));
    for (const s of SERVICES) if (s.text && !on.has(s) && s.text.test(text)) on.add(s);
    if (text.includes("//")) {
      for (const k of ["script", "frame", "style"]) {
        if (!(k === "script" ? /<script|\.src\s*=/i : k === "frame" ? /<iframe/ : /<link/).test(text)) continue;
        for (const re of TAGS[k]) {
          for (const m of plain(repo, file).matchAll(re)) {
            if (/^(?:localhost|127\.|0\.0\.)/.test(m[1])) continue;
            const known = SERVICES.find((s) => s.host?.test(m[1]));
            if (known) {
              on.add(known);
              continue;
            }
            if (k === "script") l.others.add(m[1]);
            if (k === "script" && ANYBODYS.test(m[1])) {
              const file = /^[\w@./+-]+/.exec(text.slice(m.index + m[0].length, m.index + m[0].length + 300).replace(/^[^/"'`\s>]*/, ""))?.[0];
              l.script.add(`https://${m[1]}${file?.startsWith("/") && /\w$/.test(file) ? file : ""}`);
            } else l[k].add(`https://${m[1]}`);
            if (m[1] === "fonts.googleapis.com") l.font.add("https://fonts.gstatic.com");
          }
        }
      }
    }
    if (browser) {
      for (const m of text.matchAll(ASKS)) if (!/^(?:localhost|127\.)/.test(m[2])) l.connect.add(`${m[1].replace(/^http$|^ws$/, (x) => `${x}s`)}://${m[2]}`);
      for (const m of text.matchAll(ASKS_NAME)) {
        const at = new RegExp(`(?:const|let|var)\\s+${(m[1] ?? m[2]).replace(/\$/g, "\\$")}\\s*(?::[^=\\n]{1,60})?=\\s*["'\`]((?:https|wss):\\/\\/[\\w-]+(?:\\.[\\w-]+)+)`).exec(text);
        if (at) l.connect.add(at[1]);
      }
      for (const m of text.matchAll(PUBLIC_ADDRESS)) if (!/SITE_URL|APP_URL|BASE_PATH|SUPABASE|POSTHOG|SENTRY|VERCEL|KEY|TOKEN|_ID$/.test(m[1])) l.env.add(m[1]);
      if (/\bWebAssembly\.|onnxruntime-web|@ffmpeg\/ffmpeg|sql\.js|\bgenerateWasm|\.wasm["'`?]/.test(text)) l.wasm = true;
    }
    if (/<(?:video|audio)\b|new Audio\(/.test(text)) l.media = true;
    if (/getUserMedia\s*\(/.test(text)) {
      if (/\bvideo\s*:/.test(text)) l.camera = true;
      if (/\baudio\s*:/.test(text)) l.microphone = true;
      if (!/\b(?:video|audio)\s*:/.test(text)) l.camera = l.microphone = true;
    }
    if (/@elevenlabs\/(?:react|client)|@vapi-ai\/web|livekit-client|SpeechRecognition/.test(text)) l.microphone = true;
    if (/navigator\.geolocation|geolocation\.(?:getCurrentPosition|watchPosition)/.test(text)) l.geolocation = true;
    // a frame that is lent the camera: the header would have to name its address, or it takes the camera away again
    for (const m of text.matchAll(/\ballow\s*=\s*\{?\s*["'`]([^"'`\n]{1,300})["'`]/g)) for (const k of ["camera", "microphone", "geolocation"]) if (m[1].includes(k)) l.lent.add(k);
    // a form that ends on another site: the browser checks where the answer sends it, too
    if (/checkout\.sessions\.create/.test(text)) l.form.add("https://checkout.stripe.com");
    if (/billingPortal\.sessions\.create/.test(text)) l.form.add("https://billing.stripe.com");
  }
  for (const x of [...l.script]) if (/^https:\/\/[^/]+\/./.test(x) && l.script.has(x.replace(/^(https:\/\/[^/]+)\/.*$/, "$1"))) l.script.delete(x);
  for (const s of SERVICES) {
    if (!on.has(s)) continue;
    if (s.script && !l.code.includes(s.name)) l.code.push(s.name);
    for (const k of ["script", "frame", "connect", "style", "font"]) for (const h of s[k] ?? []) l[k].add(h);
  }
  return l;
}

/** The first page of a site made of files: the index.html nearest the top. */
const startPage = (repo, stack) => [...repo.files.keys()].filter((p) => p.startsWith(stack.root) && /(?:^|\/)index\.html$/.test(p) && ours(p)).sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))[0] ?? null;

/** The pages' own scripts written into an .html file, as hashes a policy can name: { hashes, inline } (`inline`: too many, or handlers). */
function inlineScripts(repo, stack) {
  const hashes = new Set();
  const home = stack.framework ? stack.root : dirOf(startPage(repo, stack) ?? stack.root);
  let inline = false;
  for (const [file, text] of repo.files) {
    if (!/\.html?$/i.test(file) || !file.startsWith(home) || !ours(file)) continue;
    // a built app's own pages are at its top and in its public folder
    if (STATIC.includes(stack.framework) && stack.framework && !/^(?:(?:public|static|src)\/)?[^/]+$/.test(file.slice(home.length))) continue;
    const page = plain(repo, file);
    if (/<[a-z][^>]{0,400}?\son[a-z]{3,20}\s*=\s*["']/i.test(page)) inline = true;
    for (const m of page.matchAll(/<script\b([^>]*)>/gi)) {
      if (/\bsrc\s*=|type\s*=\s*["']?(?:application\/(?:ld\+)?json|text\/(?:template|x-)|importmap|speculationrules)/i.test(m[1])) continue;
      const from = m.index + m[0].length;
      const end = text.indexOf("</script", from);
      const code = text.slice(from, end < 0 ? undefined : end).replace(/\r\n?/g, "\n");
      if (!code.trim() || /type\s*=\s*["']?module/i.test(m[1])) continue;
      // a value the build or the server writes in changes the hash
      if (/%[A-Z_]+%|\{\{|<%|<\?php/.test(code)) inline = true;
      else hashes.add(`'sha256-${createHash("sha256").update(code).digest("base64")}'`);
    }
  }
  if (hashes.size > 6) inline = true;
  return { hashes: inline ? [] : [...hashes], inline };
}

/** Packages of an app that is made to be shown inside another site's page: Shopify's admin, Discord, Teams, Farcaster. */
const LIVES_INSIDE = /^@shopify\/(?:app-bridge|shopify-app-)|^@discord\/embedded-app-sdk$|^@microsoft\/teams-js$|^@farcaster\/(?:frame|miniapp)-sdk$/;
const livesInside = (repo, stack) => packagesOf(repo).some((p) => (p.dir === "" || p.dir === stack.root) && Object.keys(p.deps).some((d) => LIVES_INSIDE.test(d)));

/** Whether the app writes script tags of its own, which need the nonce by hand. Data in a script tag is not run. */
const writesScripts = (repo, stack) => [...repo.files].some(([f, text]) => f.startsWith(stack.root) && ours(f) && /\.[jt]sx$/.test(f) && /<[Ss]cript\b/.test(text) && /<[Ss]cript\b(?![^>]{0,300}application\/(?:ld\+)?json)/.test(plain(repo, f)));

/** The policy for this app as [directive, sources]. `script`: what stands between 'self' and the hosts. */
function policyFor(l, script, frames) {
  const q = "https:";
  return [
    ["default-src", ["'self'"]],
    ["script-src", ["'self'", ...script, ...(l.wasm ? ["'wasm-unsafe-eval'"] : []), ...l.script]],
    ["style-src", ["'self'", "'unsafe-inline'", ...l.style]],
    // a picture, a film and a font run no code: the policy is about what does
    ["img-src", ["'self'", "data:", "blob:", q]],
    ...(l.media ? [["media-src", ["'self'", "data:", "blob:", q]]] : []),
    ["font-src", ["'self'", "data:", ...l.font]],
    ["connect-src", ["'self'", ...l.connect]],
    ["frame-src", ["'self'", ...l.frame]],
    ["worker-src", ["'self'", "blob:"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'", ...l.form]],
    ...(frames ? [["frame-ancestors", ["'self'"]]] : []),
  ];
}
const oneLine = (policy) => policy.map(([k, v]) => `${k} ${v.join(" ")}`).join("; ");
const camel = (k) => k.replace(/-(\w)/g, (_, x) => x.toUpperCase());
const REPORT = "Content-Security-Policy-Report-Only";

// ------------------------------------------------------------------------------------------------ putting headers up

/** A file that is there may hold this function already, and two of one name break it. */
const had = (repo, file, name) => (repo.files.has(file) ? `// you have this file: if ${name} is in it, add the lines that set the headers to it\n` : "");
const confOf = (repo, stack, re) => [...repo.conf.keys()].filter((p) => dirOf(p) === stack.root && re.test(baseOf(p)))[0] ?? null;
const pathOf = (repo, stack, re) => repo.paths.filter((p) => p.startsWith(stack.root) && re.test(p.slice(stack.root.length)))[0] ?? null;
/** Whether Next.js gives this app out as files, where its own headers() does not run. */
const exported = (repo, stack) => {
  const f = confOf(repo, stack, /^next\.config\./);
  return !!f && /output\s*:\s*["']export["']/.test(plain(repo, f));
};

/**
 * The text that sets these headers on every page, in the place this app sets headers: { file, text }, or null for a host
 * that lets nobody set one. `pairs`: [name, value].
 */
function headersText(repo, stack, by, pairs) {
  const js = (v) => JSON.stringify(v);
  const entries = (pad) => pairs.map(([k, v]) => `${pad}{ key: ${js(k)}, value: ${js(v)} },`).join("\n");
  const fw = by;
  if (fw === "Next.js" && !exported(repo, stack)) {
    const file = confOf(repo, stack, /^next\.config\./) ?? `${stack.root}next.config.${stack.ts ? "ts" : "mjs"}`;
    const has = /\bheaders\s*(?:\(\s*\)|:\s*(?:async\s*)?\()/.test(plain(repo, file));
    return { file, text: has ? `// one more entry in the list that headers() returns\n{\n  source: "/(.*)",\n  headers: [\n${entries("    ")}\n  ],\n},` : `// inside nextConfig\nasync headers() {\n  return [\n    {\n      source: "/(.*)",\n      headers: [\n${entries("        ")}\n      ],\n    },\n  ];\n},` };
  }
  if (fw === "SvelteKit" && !/adapter-static/.test(repo.conf.get(`${stack.root}package.json`) ?? "")) {
    const file = pathOf(repo, stack, /^src\/hooks\.server\.[jt]s$/) ?? `${stack.root}src/hooks.server.${stack.ts ? "ts" : "js"}`;
    return { file, text: `${had(repo, file, "handle")}export const handle = async ({ event, resolve }) => {\n  const response = await resolve(event);\n${pairs.map(([k, v]) => `  response.headers.set(${js(k)}, ${js(v)});`).join("\n")}\n  return response;\n};` };
  }
  if (fw === "Nuxt") return { file: confOf(repo, stack, /^nuxt\.config\./) ?? `${stack.root}nuxt.config.ts`, text: `// inside defineNuxtConfig({ ... })\nrouteRules: {\n  "/**": {\n    headers: {\n${pairs.map(([k, v]) => `      ${js(k)}: ${js(v)},`).join("\n")}\n    },\n  },\n},` };
  if (fw === "Astro" && /@astrojs\/(?:node|vercel|cloudflare|netlify)/.test(repo.conf.get(`${stack.root}package.json`) ?? "") && /output\s*:\s*["']server["']/.test(plain(repo, confOf(repo, stack, /^astro\.config\./) ?? ""))) {
    const file = pathOf(repo, stack, /^src\/middleware(?:\/index)?\.[jt]s$/) ?? `${stack.root}src/middleware.ts`;
    return { file, text: `${had(repo, file, "onRequest")}export const onRequest = async (context, next) => {\n  const response = await next();\n${pairs.map(([k, v]) => `  response.headers.set(${js(k)}, ${js(v)});`).join("\n")}\n  return response;\n};` };
  }
  if (fw === "Remix" || fw === "React Router") return { file: pathOf(repo, stack, /^app\/entry\.server\.[jt]sx?$/) ?? `${stack.root}app/entry.server.tsx`, text: `// in handleRequest, before the response is made\n${pairs.map(([k, v]) => `responseHeaders.set(${js(k)}, ${js(v)});`).join("\n")}` };
  if (["Express", "Fastify", "Hono", "Koa", "NestJS"].includes(fw)) {
    const set = pairs.map(([k, v]) => ({ Hono: `  c.header(${js(k)}, ${js(v)});`, Fastify: `  reply.header(${js(k)}, ${js(v)});`, Koa: `  ctx.set(${js(k)}, ${js(v)});` })[fw] ?? `  res.setHeader(${js(k)}, ${js(v)});`).join("\n");
    const open = { Hono: `app.use("*", async (c, next) => {\n  await next();\n${set}\n});`, Fastify: `app.addHook("onSend", async (request, reply) => {\n${set}\n});`, Koa: `app.use(async (ctx, next) => {\n${set}\n  await next();\n});` }[fw];
    return { file: serverFile(repo, stack, fw), text: `// before your routes\n${open ?? `app.use((req, res, next) => {\n${set}\n  next();\n});`}` };
  }
  if (fw === "Worker") return { file: workerOf(repo, stack.root), text: `// where your worker answers with a page\nconst out = new Response(response.body, response);\n${pairs.map(([k, v]) => `out.headers.set(${js(k)}, ${js(v)});`).join("\n")}\nreturn out;` };
  if (fw === "Rails") return { file: `${stack.root}config/application.rb`, text: `config.action_dispatch.default_headers.merge!(\n${pairs.map(([k, v]) => `  ${js(k)} => ${js(v)},`).join("\n")}\n)` };
  if (fw === "Django" && pairs.every(([k]) => DJANGO[k])) return { file: settingsPy(repo), text: [...new Set(pairs.map(([k]) => DJANGO[k]))].join("\n") };
  if (fw === "Flask") return { file: serverFile(repo, stack, fw), text: `@app.after_request\ndef add_headers(response):\n${pairs.map(([k, v]) => `    response.headers[${js(k)}] = ${js(v)}`).join("\n")}\n    return response` };
  if (fw === "FastAPI") return { file: serverFile(repo, stack, fw), text: `@app.middleware("http")\nasync def add_headers(request, call_next):\n    response = await call_next(request)\n${pairs.map(([k, v]) => `    response.headers[${js(k)}] = ${js(v)}`).join("\n")}\n    return response` };
  if (["PHP", "WordPress", "Laravel"].includes(fw) && !["nginx", "Caddy"].includes(stack.host)) return { file: `${stack.root}${fw === "Laravel" ? "public/" : ""}.htaccess`, text: pairs.map(([k, v]) => `Header always set ${k} "${v.replace(/"/g, '\\"')}"`).join("\n") };
  return hostPut(repo, stack, pairs);
}

const settingsPy = (repo) => [...repo.conf.keys()].filter((p) => baseOf(p) === "settings.py").sort((a, b) => depth(a) - depth(b))[0] ?? "settings.py";
const DJANGO = {
  "Strict-Transport-Security": "SECURE_HSTS_SECONDS = 31536000", "X-Frame-Options": "# in MIDDLEWARE\n\"django.middleware.clickjacking.XFrameOptionsMiddleware\",",
  "X-Content-Type-Options": "# in MIDDLEWARE, first (it sends X-Content-Type-Options and Referrer-Policy)\n\"django.middleware.security.SecurityMiddleware\",", "Referrer-Policy": "# in MIDDLEWARE, first (it sends X-Content-Type-Options and Referrer-Policy)\n\"django.middleware.security.SecurityMiddleware\",",
};

/**
 * The same, for a file that got a text of this kind already (`taken`: its name): the headers alone, to go in the place
 * that text made. Two of them would not add up: the second `headers()`, `handle` or `routeRules` replaces the first.
 */
function headersPut(repo, stack, by, pairs, taken = null) {
  const put = headersText(repo, stack, by, pairs);
  if (!put || put.file !== taken) return put;
  const js = (v) => JSON.stringify(v);
  const each = (fn) => ({ file: put.file, text: pairs.map(fn).join("\n"), joins: true });
  if (/^\/\/ inside nextConfig/.test(put.text)) return each(([k, v]) => `{ key: ${js(k)}, value: ${js(v)} },`);
  if (/routeRules: \{/.test(put.text)) return each(([k, v]) => `${js(k)}: ${js(v)},`);
  if (/export const (?:handle|onRequest) = /.test(put.text)) return each(([k, v]) => `response.headers.set(${js(k)}, ${js(v)});`);
  if (/^"headers": \[/.test(put.text)) return each(([k, v]) => `{ "key": ${js(k)}, "value": ${js(v)} },`);
  return put;
}

/** The same for an app that is files: the host sets the headers. */
function hostPut(repo, stack, pairs) {
  const js = (v) => JSON.stringify(v);
  const inside = (pad) => pairs.map(([k, v], i) => `${pad}{ "key": ${js(k)}, "value": ${js(v)} }${i < pairs.length - 1 ? "," : ""}`).join("\n");
  const lines = `/*\n${pairs.map(([k, v]) => `  ${k}: ${v}`).join("\n")}`;
  const assets = /["']?directory["']?\s*[:=]\s*["'](?:\.\/)?([^"']+?)\/?["']/.exec(["wrangler.jsonc", "wrangler.json", "wrangler.toml"].map((f) => repo.conf.get(`${stack.root}${f}`) ?? "").join("\n"))?.[1];
  const publicDir = assets && repo.paths.some((p) => p.startsWith(`${stack.root}${assets}/`)) ? `${assets}/` : pathOf(repo, stack, /^public\//) ? "public/" : pathOf(repo, stack, /^static\//) ? "static/" : STATIC.includes(stack.framework) && stack.framework ? "public/" : dirOf(pathOf(repo, stack, /(?:^|\/)index\.html$/) ?? "").slice(stack.root.length);
  switch (stack.host) {
    case "Vercel": {
      const file = confOf(repo, stack, /^vercel\.json$/) ?? (repo.conf.has("vercel.json") ? "vercel.json" : `${stack.root}vercel.json`);
      const has = /"headers"\s*:\s*\[/.test(repo.conf.get(file) ?? "");
      return { file, text: has ? `{\n  "source": "/(.*)",\n  "headers": [\n${inside("    ")}\n  ]\n}` : `"headers": [\n  {\n    "source": "/(.*)",\n    "headers": [\n${inside("      ")}\n    ]\n  }\n]` };
    }
    case "Netlify":
    case "Cloudflare":
    {
      // (beside the first page: another app in the repository can have a file of this name too)
      const beside = stack.framework === null && startPage(repo, stack) ? dirOf(startPage(repo, stack)) : `${stack.root}${publicDir}`;
      return { file: repo.paths.includes(`${beside}_headers`) ? `${beside}_headers` : pathOf(repo, stack, new RegExp(`^${stack.framework === null ? "[^/]*/?" : "(?:.*/)?"}_headers$`)) ?? `${beside}_headers`, text: lines };
    }
    case "Firebase Hosting":
      return { file: [...repo.conf.keys()].find((p) => baseOf(p) === "firebase.json"), text: `"headers": [\n  {\n    "source": "**",\n    "headers": [\n${inside("      ")}\n    ]\n  }\n]` };
    case "nginx":
      return { file: [...repo.conf.keys()].filter((p) => /nginx/i.test(p) && !elsewhere(p))[0] ?? "nginx.conf", text: pairs.map(([k, v]) => `add_header ${k} "${v.replace(/"/g, '\\"')}" always;`).join("\n") };
    case "Caddy":
      return { file: [...repo.conf.keys()].find((p) => baseOf(p) === "Caddyfile"), text: `header {\n${pairs.map(([k, v]) => `\t${k} "${v.replace(/"/g, '\\"')}"`).join("\n")}\n}` };
    case "GitHub Pages":
      return null;
    default:
      return { file: "where your host takes response headers", text: pairs.map(([k, v]) => `${k}: ${v}`).join("\n") };
  }
}

/** The file that makes the server: `const app = express()`, `app = FastAPI()`. */
function serverFile(repo, stack, by) {
  const made = { Express: /=\s*express\s*\(/, Fastify: /=\s*(?:fastify|Fastify)\s*\(/, Hono: /=\s*new\s+Hono\b/, Koa: /=\s*new\s+Koa\b/, NestJS: /NestFactory\.create/, Flask: /=\s*Flask\s*\(/, FastAPI: /=\s*FastAPI\s*\(/ }[by];
  // (a file in public/ is handed out, not run)
  const own = [...repo.files].filter(([p, t]) => ours(p) && made?.test(t) && !/(?:^|\/)(?:public|static)\//.test(p)).map(([p]) => p);
  return own.sort((a, b) => Number(b.startsWith(stack.root)) - Number(a.startsWith(stack.root)) || depth(a) - depth(b) || a.localeCompare(b))[0] ?? `the file that starts your ${by ?? "server"}`;
}

/** Whether every page of a Next.js app is made for its visit, or one that is built ahead: { ahead: Place | null, always }. */
function nextPages(repo, stack) {
  const conf = confOf(repo, stack, /^next\.config\./);
  const files = [...repo.code.files.keys()].filter((p) => p.startsWith(stack.root) && /(?:^|\/)app\/(?:.*\/)?(?:page|layout)\.[jt]sx?$/.test(p)).sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  if (conf && /cacheComponents\s*:\s*true|\bppr\s*:/.test(plain(repo, conf))) return { ahead: conf, always: false };
  const AHEAD = /export\s+const\s+revalidate\s*=\s*(?!0\b)[\w(]|export\s+(?:async\s+)?function\s+generateStaticParams|["']use cache["']|dynamic\s*=\s*["']force-static["']/;
  const layout = files.find((p) => /layout\.[jt]sx?$/.test(p));
  const always = !!layout && /(?<![\w.])(?:headers|cookies|connection|unstable_noStore|noStore|auth|currentUser)\s*\(\s*\)|dynamic\s*=\s*["']force-dynamic["']/.test(openFile(repo.code, repo.cache, layout).code);
  return { ahead: files.find((p) => /page\./.test(p) && AHEAD.test(openFile(repo.code, repo.cache, p).code)) ?? null, always };
}

// ------------------------------------------------------------------------------------------------ the shields

const WATCH = "It only reports at first and blocks nothing. Click through your pages with the browser's console open, and add each address it names.";
const ELSEWHERE = "Your host may set this where no file shows it.";
/** (GitHub Pages lets nobody set one, so there is nowhere else to look) */
const elsewhereToo = (stack) => (stack.host === "GitHub Pages" && STATIC.includes(stack.framework) ? "" : ` ${ELSEWHERE}`);
/** Where in the host's own file the lines go, when the file has more than one place for them. */
const within = (stack, put) => (!put ? "" : stack.host === "nginx" && /^add_header/.test(put.text) ? " Put it inside server { }. A location with an add_header of its own does not take these: repeat them there." : baseOf(put.file ?? "") === "firebase.json" ? " The list goes inside \"hosting\"." : "");

/** A list of what may run on the pages. Its text is made from what this app loads. */
function cspShield(c) {
  const { repo, stack, found, set } = c;
  if (!c.pages) return null;
  const p = policyOf(repo, set.get("csp"));
  const holes = ["script-json-visitor", "html-visitor", "html-passed", "html-typed", "markdown-typed", "message-html", "html-saved", "script-json-stored", "html-stored"].flatMap((id) => found.get(id) ?? []);
  const grave = ["script-json-visitor", "html-visitor", "html-passed", "html-typed", "markdown-typed", "message-html", "html-saved"].flatMap((id) => found.get(id) ?? []);
  const base = { id: "csp", title: "A list of which scripts may run (Content-Security-Policy)", cwe: ["CWE-79", "CWE-1021"], seen: p ? place(p.file, textOf(repo, p.file), p.i) : null };
  if (p?.kind === "strict") return { ...base, state: "on", stops: "A script that somebody gets onto a page does not run unless your policy names it.", how: "Keep it. When you add a service, add its host to the policy in the same change.", put: null, score: 0 };
  const l = loadsOf(repo, stack);
  const made = cspPut(c, l);
  const at = holes[0] ? `${holes[0].file}:${holes[0].line}` : "";
  const more = holes.length > 1 ? ` and ${holes.length - 1} more ${holes.length === 2 ? "place" : "places"}` : "";
  const from = list(["your own site", ...l.code.slice(0, 4), ...(l.others.size ? [`the ${l.others.size} ${l.code.length ? "other " : ""}${l.others.size === 1 ? "address" : "addresses"} you already use`.replace("the 1 ", "the one ")] : [])]);
  const stops = made.inline
    ? `Only code from ${from} loads, and a form cannot send what people type to somebody else.${at ? ` It does not stop a script written into the page itself, which ${at}${more} can let in: fix ${holes.length === 1 ? "that place" : "those places"} first.` : ""}`
    : `A script that somebody gets onto a page does not run: only code from ${from} does.${at ? ` Here that covers ${at}${more}.` : ""}`;
  if (p && ["inline", "wide"].includes(p.kind)) {
    // the policy is there and one word of it lets everything through
    const why = p.kind === "inline" ? "Yours names where scripts may come from, and 'unsafe-inline' in it still lets a script written into the page run." : "Yours lets scripts load from any address, so an attacker's own server is allowed too.";
    const next = p.kind === "wide" ? "Name the hosts you load scripts from instead of * or https:." : made.inline ? "Next.js can only drop it for pages made for each visit, with a nonce. While pages are built ahead, keep the policy and close the holes in the code." : "Give each script a nonce or a hash, then take 'unsafe-inline' out of script-src.";
    return { ...base, state: "partly", stops: why, how: stack.framework !== "Next.js" && p.kind === "inline" && made.inline ? "Move the scripts written into the page to files of their own, then take 'unsafe-inline' out of script-src." : next, put: p.kind === "wide" || made.inline || made.put?.file !== p.file ? null : made.put, score: grave.length && !made.inline ? 35 : 15 };
  }
  if (p?.kind === "report") return { ...base, state: "partly", stops: `${stops} Today it only reports and stops nothing.`, how: `When it names nothing new any more, let it work: ${enforce(textOf(repo, p.file), stack)}.`, put: null, score: grave.length ? 35 : 20 };
  const clerk = l.code.includes("Clerk") ? " Your live site has a Clerk address of its own, such as https://clerk.your-domain.com: add it to script-src and connect-src." : "";
  const env = l.env.size ? ` Add the address in ${some([...l.env].sort(), 2)} to connect-src.` : "";
  return {
    ...base, state: p ? "partly" : "missing", stops: p ? `Yours only says who may put your site in a frame. With the rest, ${stops[0].toLowerCase()}${stops.slice(1)}` : stops,
    how: `${made.how}${env}${clerk}${p ? "" : elsewhereToo(stack)}`, put: made.put, score: grave.length && !made.inline ? 45 : 30,
  };
}
const textOf = (repo, file) => repo.conf.get(file) ?? repo.files.get(file) ?? "";
/** How a policy that only reports begins to work, in the words of the file it is in. */
const enforce = (text, stack) => (/\bhelmet\s*[(,]/.test(text) ? "take reportOnly: true out"
  : /contentSecurityPolicyReportOnly\s*:\s*true/.test(text) ? "set contentSecurityPolicyReportOnly to false"
    : /contentSecurityPolicyReportOnly/.test(text) ? "rename contentSecurityPolicyReportOnly to contentSecurityPolicy"
      : /SECURE_CSP_REPORT_ONLY/.test(text) ? "rename SECURE_CSP_REPORT_ONLY to SECURE_CSP"
        : stack.framework === "SvelteKit" && /\breportOnly\s*:/.test(text) ? "move the list from reportOnly to directives" : "take -Report-Only out of the header's name");

/** The policy as this framework takes it: { put, how, inline } (`inline`: scripts written into a page still run). */
function cspPut(c, l) {
  const { repo, stack, set, by } = c;
  const frames = !c.inside && !set.get("frame").length && !set.get("csp").some((p) => /frame-ancestors|frameAncestors/.test(p.value.slice(0, 700)));
  const js = (v) => JSON.stringify(v);
  const fw = by;
  const out = (put, how, inline) => ({ put, how, inline });
  if (fw === "Next.js" && !exported(repo, stack)) {
    const { ahead, always } = nextPages(repo, stack);
    const dev = "${dev ? \" 'unsafe-eval'\" : \"\"}";
    const lines = (policy, pad) => policy.map(([k, v]) => (k === "script-src" ? `${pad}\`${k} ${v.slice(0, 1).join(" ")} ${v.slice(1).join(" ")}${dev}\`,` : `${pad}${js(`${k} ${v.join(" ")}`)},`)).join("\n");
    if (always && !ahead) {
      const had = pathOf(repo, stack, /^(?:src\/)?(?:proxy|middleware)\.[jt]s$/);
      const name = had ? baseOf(had).split(".")[0] : major(stack.version) >= 16 ? "proxy" : "middleware";
      const src = pathOf(repo, stack, /^src\/app\//) ? "src/" : "";
      const ts = had ? /\.ts$/.test(had) : stack.ts;
      const policy = lines(policyFor(l, ["'nonce-${nonce}'", "'strict-dynamic'"], frames), "    ");
      const text = `import { NextResponse${ts ? ", type NextRequest" : ""} } from "next/server";\n\nexport function ${name}(request${ts ? ": NextRequest" : ""}) {\n  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");\n  const dev = process.env.NODE_ENV === "development"; // React needs eval while you develop\n  const policy = [\n${policy}\n  ].join("; ");\n  const headers = new Headers(request.headers);\n  headers.set("x-nonce", nonce);\n  headers.set("Content-Security-Policy", policy); // on the way in: Next.js reads the nonce here, and no browser sees it\n  const response = NextResponse.next({ request: { headers } });\n  response.headers.set("${REPORT}", policy);\n  return response;\n}${had ? "" : `\n\nexport const config = {\n  matcher: [\n    {\n      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",\n      missing: [\n        { type: "header", key: "next-router-prefetch" },\n        { type: "header", key: "purpose", value: "prefetch" },\n      ],\n    },\n  ],\n};`}`;
      return out({ file: had ?? `${stack.root}${src}${name}.${ts ? "ts" : "js"}`, text }, `Your pages are made for each visit, so each script can carry a nonce, a password for that one visit.${had ? ` Work this into the ${name} you already have${/\bmatcher\b/.test(textOf(repo, had)) ? ", and let its matcher take in every page" : ""}.` : ""}${writesScripts(repo, stack) ? " Give each script tag you write yourself nonce={(await headers()).get(\"x-nonce\")}." : ""} ${WATCH}`, false);
    }
    const file = confOf(repo, stack, /^next\.config\./) ?? `${stack.root}next.config.${stack.ts ? "ts" : "mjs"}`;
    const has = /\bheaders\s*(?:\(\s*\)|:\s*(?:async\s*)?\()/.test(plain(repo, file));
    const entry = `{ source: "/(.*)", headers: [{ key: "${REPORT}", value: policy }] },`;
    const text = `// above nextConfig\nconst dev = process.env.NODE_ENV === "development"; // React needs eval while you develop\nconst policy = [\n${lines(policyFor(l, ["'unsafe-inline'"], frames), "  ")}\n].join("; ");\n\n${has ? `// one more entry in the list that headers() returns\n${entry}` : `// inside nextConfig\nasync headers() {\n  return [\n    ${entry}\n  ];\n},`}`;
    return out({ file, text }, `${ahead ? `${ahead} is built ahead of the visit, so its scripts cannot carry a nonce and` : "Next.js builds pages ahead of the visit where it can, and those cannot carry a nonce, so"} this policy names the addresses scripts may come from. ${WATCH}`, true);
  }
  if (fw === "SvelteKit") {
    const word = (x) => x.replace(/^'(.*)'$/, "$1");
    const body = (pad) => policyFor(l, [], frames).map(([k, v]) => `${pad}${js(k)}: [${v.map((x) => js(word(x))).join(", ")}],`).join("\n");
    const three = major(stack.version) >= 3;
    const file = three ? confOf(repo, stack, /^vite\.config\./) ?? `${stack.root}vite.config.${stack.ts ? "ts" : "js"}` : confOf(repo, stack, /^svelte\.config\./) ?? `${stack.root}svelte.config.js`;
    return out({ file, text: `// inside ${three ? "sveltekit({ ... })" : "kit: { ... }"}\ncsp: {\n  reportOnly: {\n${body("    ")}\n    "report-uri": ["/csp-report"],\n  },\n},` }, `SvelteKit adds a nonce or a hash to its own scripts. It wants an address for reports, which may answer 404 until you make one. ${WATCH}`, false);
  }
  if (fw === "Nuxt") {
    const body = policyFor(l, ["'nonce-{{nonce}}'", "'strict-dynamic'"], frames).map(([k, v]) => `        ${js(k)}: [${v.map(js).join(", ")}],`).join("\n");
    return out({ file: confOf(repo, stack, /^nuxt\.config\./) ?? `${stack.root}nuxt.config.ts`, text: `// after: npx nuxi@latest module add security\n// inside defineNuxtConfig({ ... })\nsecurity: {\n  nonce: true,\n  contentSecurityPolicyReportOnly: true,\n  // the module turns these on by itself, and each can turn an honest visitor away: read about one before you use it\n  rateLimiter: false,\n  requestSizeLimiter: false,\n  xssValidator: false,\n  corsHandler: false,\n  headers: {\n    crossOriginEmbedderPolicy: false,\n    crossOriginOpenerPolicy: false,\n    crossOriginResourcePolicy: false,\n    permissionsPolicy: false,${c.inside ? "\n    xFrameOptions: false," : ""}\n    referrerPolicy: "strict-origin-when-cross-origin",\n    strictTransportSecurity: { maxAge: 31536000, includeSubdomains: false },\n    contentSecurityPolicy: {\n${body.replace(/^ {2}/gm, "")}\n    },\n  },\n},` }, `The nuxt-security module gives Nuxt's own scripts a nonce, a password for one visit. ${WATCH}`, false);
  }
  // (Astro's own policy does not go with its ClientRouter: then the header does the work)
  if (fw === "Astro" && major(stack.version) >= 6 && ![...repo.files].some(([f, text]) => f.startsWith(stack.root) && ours(f) && /<(?:ClientRouter|ViewTransitions)\b/.test(text))) {
    const policy = policyFor(l, [], false);
    // since 7.1 a style written on an element can stay while every other style is held to the list
    const kinds = stack.version === null || atLeast(stack.version, 7, 1);
    const pick = (k) => policy.find(([x]) => x === k)[1];
    return out({ file: confOf(repo, stack, /^astro\.config\./) ?? `${stack.root}astro.config.mjs`, text: `// inside defineConfig({ ... })\nsecurity: {\n  csp: {\n    directives: [\n${policy.filter(([k]) => !/^(?:script|style)-src$/.test(k)).map(([k, v]) => `      ${js(`${k} ${v.join(" ")}`)},`).join("\n")}\n    ],\n    scriptDirective: { resources: [${pick("script-src").map(js).join(", ")}] },\n    styleDirective: { resources: [${[...pick("style-src").filter((x) => x !== "'unsafe-inline'").map(js), ...(kinds ? [`{ resource: "'unsafe-inline'", kind: "attribute" }`] : [])].join(", ")}] },\n  },\n},` }, `Astro adds a hash of each of its own scripts and styles. The policy works at once${kinds ? "" : ", and a style written on an element (style=\"...\") stops working"}: build the site and click through every page before you deploy.`, false);
  }
  const own = inlineScripts(repo, stack);
  const loose = own.inline || ["Astro", "Gatsby", "Remix", "React Router", "TanStack Start", "WordPress", "PHP", "Laravel", "Rails", "Django", "Flask", "FastAPI", "Worker"].includes(fw);
  const policy = policyFor(l, loose ? ["'unsafe-inline'"] : own.hashes, frames);
  const hashed = own.hashes.length && !loose ? ` The sha256 values stand for the scripts written into your pages as they are today: a changed script needs a new one.` : "";
  if (["Express", "NestJS", "Fastify"].includes(fw)) {
    const lib = fw === "Fastify" ? "@fastify/helmet" : "helmet";
    const body = policy.map(([k, v]) => `      ${camel(k)}: [${v.map(js).join(", ")}],`).join("\n");
    const opts = `{\n  contentSecurityPolicy: {\n    useDefaults: false,\n    reportOnly: true,\n    directives: {\n${body}\n    },\n  },\n  // ${CALM}\n  crossOriginOpenerPolicy: false,\n  crossOriginResourcePolicy: false,\n  strictTransportSecurity: { maxAge: 31536000, includeSubDomains: false },\n  referrerPolicy: { policy: "strict-origin-when-cross-origin" },${c.inside ? "\n  xFrameOptions: false," : ""}\n}`;
    return out({ file: serverFile(repo, stack, fw), text: `// after: ${installs(stack.manager)} ${lib}\n${brings("helmet", lib, textOf(repo, serverFile(repo, stack, fw)))}\n\n// before your routes\n${fw === "Fastify" ? `app.register(helmet, ${opts});` : `app.use(helmet(${opts}));`}` }, `helmet sets this policy and the smaller safety headers in one call. ${WATCH}${hashed}`, loose);
  }
  if (fw === "Hono") {
    const body = policy.map(([k, v]) => `      ${camel(k)}: [${v.map(js).join(", ")}],`).join("\n");
    return out({ file: serverFile(repo, stack, fw), text: `import { secureHeaders } from "hono/secure-headers";\n\n// before your routes\napp.use(\n  "*",\n  secureHeaders({\n    contentSecurityPolicyReportOnly: {\n${body}\n    },\n    // ${CALM}\n    crossOriginOpenerPolicy: false,\n    crossOriginResourcePolicy: false,\n    strictTransportSecurity: "max-age=31536000",\n    referrerPolicy: "strict-origin-when-cross-origin",${c.inside ? "\n    xFrameOptions: false," : ""}\n  }),\n);` }, `Hono's secureHeaders sets this policy and the smaller safety headers in one call. ${WATCH}${hashed}`, loose);
  }
  if (fw === "Django" && major(stack.version) >= 6) {
    const file = [...repo.conf.keys()].filter((p) => baseOf(p) === "settings.py")[0] ?? "settings.py";
    return out({ file, text: `# Django 6 or newer: add "django.middleware.csp.ContentSecurityPolicyMiddleware" to MIDDLEWARE\nSECURE_CSP_REPORT_ONLY = {\n${policy.map(([k, v]) => `    ${js(k)}: [${v.map(js).join(", ")}],`).join("\n")}\n}` }, WATCH, loose);
  }
  const put = headersPut(repo, stack, fw, [[REPORT, oneLine(policy)]]);
  if (!put) return out({ file: startPage(repo, stack) ?? "each page's <head>", text: `<meta http-equiv="Content-Security-Policy" content="${oneLine(policy.filter(([k]) => k !== "frame-ancestors"))}" />` }, `GitHub Pages lets nobody set a header, so the policy goes in each page's head, above everything else. It works there at once: try it before you publish.${hashed}`, loose);
  const long = stack.host === "Cloudflare" && /_headers$/.test(put.file) && put.text.split("\n").some((x) => x.length > 2000);
  return out(put, `${WATCH}${within(stack, put)}${hashed}${long ? " Cloudflare takes 2,000 characters in one line of this file and this policy is longer: take out the addresses you no longer use." : ""}`, loose);
}
/** Why a library that sets every header is given less to do than it does by itself. */
const CALM = "left to themselves these can break a sign-in window, a file another site of yours loads, or a subdomain without https";
/** How this file brings a package in: import, or require where it already does. */
const brings = (name, pkg, text) => (/\brequire\(\s*["']/.test(text) && !/^[^\S\n]*import\s/m.test(text) ? `const ${name} = require("${pkg}");` : `import ${name} from "${pkg}";`);
const installs = (m) => ({ pnpm: "pnpm add", yarn: "yarn add", "yarn-classic": "yarn add", bun: "bun add" })[m] ?? "npm install";

/** The other headers a browser obeys, as one shield. */
function headersShield(c) {
  const { repo, stack, set, pages } = c;
  if (!pages) return null;
  const up = new Set(["hsts", "nosniff", "frame", "referrer", "permissions"].filter((k) => set.get(k).length));
  const framed = set.get("csp").find((p) => /frame-ancestors|frameAncestors/.test(p.value.slice(0, 1500)));
  if (framed) up.add("frame");
  // an app that lives in Shopify's admin or in Discord is a page inside another: this header would switch it off
  if (c.inside) up.add("frame");
  // Vercel sends HSTS on every domain by itself; Rails sends three of the others
  const byHost = stack.host === "Vercel" && !up.has("hsts");
  if (byHost) up.add("hsts");
  if (stack.framework === "Rails") for (const k of ["nosniff", "frame", "referrer"]) up.add(k);
  if (repo.files.size && [...repo.files].some(([p, t]) => ours(p) && /\breferrer\s*:\s*["'](?:strict-)?origin|<meta\s+name=["']referrer["']/.test(t))) up.add("referrer");
  const missing = ["hsts", "nosniff", "frame", "referrer", "permissions"].filter((k) => !up.has(k));
  const first = ["nosniff", "frame", "hsts", "referrer", "permissions"].flatMap((k) => set.get(k))[0] ?? framed;
  const base = { id: "headers", title: "The smaller safety headers for frames, file types and https", cwe: ["CWE-1021", "CWE-693", "CWE-319"], seen: first ? place(first.file, textOf(repo, first.file), first.i) : null };
  if (!missing.length) return { ...base, state: "on", stops: `${c.inside ? "Your files" : "No stranger can put your pages in a frame, and your files"} are not read as another kind of file. A browser that has been here once stays on https.`, how: "Nothing to do.", put: null, score: 0 };
  const l = loadsOf(repo, stack);
  const DOES = { frame: "show your site in a hidden frame to steal clicks", hsts: "move a visitor off https on a shared network", nosniff: "have an uploaded file run as a script", permissions: "ask visitors for their camera through your page", referrer: "read the full address of the page a visitor came from, if the browser is old" };
  const allow = (on) => (on ? "(self)" : "()");
  const asks = ["camera", "microphone", "geolocation"].filter((k) => !l.lent.has(k)).map((k) => `${k}=${allow(l[k])}`);
  if (!asks.length) missing.splice(missing.indexOf("permissions"), Number(missing.includes("permissions")));
  if (!missing.length) return { ...base, state: "on", stops: "The ones that fit this site are set.", how: "Nothing to do.", put: null, score: 0 };
  const pairs = missing.map((k) => [GUARDS[k].header, k === "permissions" ? asks.join(", ") : GUARDS[k].put]);
  const embed = missing.includes("frame") && repo.paths.some((p) => /(?:^|\/)(?:embed|widget)(?:s|ded)?(?:\/|\.[jt]sx?$|\.html$)/i.test(p) && ours(p));
  const put = headersPut(repo, stack, c.by, c.by === "Django" ? pairs.filter(([k]) => DJANGO[k]) : pairs, c.taken);
  return {
    ...base, state: up.size - (byHost ? 1 : 0) ? "partly" : "missing", stops: `Without ${missing.length === 1 ? "it" : "them"} somebody can ${either(Object.keys(DOES).filter((k) => missing.includes(k)).slice(0, 2).map((k) => DOES[k]))}.`,
    how: `Not seen: ${list(missing.map((k) => GUARDS[k].header))}. ${put ? `${missing.length === 1 ? "It changes" : "They change"} nothing a visitor sees.` : "GitHub Pages lets nobody set a header: that needs another host, or Cloudflare in front."}${put && missing.includes("hsts") ? " A browser remembers Strict-Transport-Security for a year, so your site has to stay on https." : ""}${embed ? " Leave X-Frame-Options off the pages that other sites are meant to embed." : ""}${put?.joins ? " Put them where the content policy's text puts its header, in the same list: a second one would take the first one's place." : ""}${within(stack, put)}${elsewhereToo(stack)}`, put, score: up.size - (byHost ? 1 : 0) ? (["hsts", "nosniff", "frame"].some((k) => missing.includes(k)) ? 15 : 10) : 30,
  };
}

/** Anything that counts tries: a library, a binding, a table of its own, a puzzle for robots. */
const LIMIT = /rate[-_ ]?limit(?!["']?\s{0,3}:\s{0,3}false\b|(?:Exceeded|Left|Remaining|Reset|Error)\b|\s{0,3}\.\s{0,3}get\s{0,3}\()|slow_?api|flask_limiter|throttl(?:e|ing)_?(?:class|scope|rate|request|middleware|:)|\bThrottle|express-slow-down|\blimiter\b|too[-_ ]?many|(?:status\s*[:=(]\s*|HTTP_)429|(?:failed|login|sign_?in|otp|code|max)_?(?:attempts|tries)|attempts?_?(?:left|count|remaining)|lock(?:ed)?_?out|\bbotid\b|turnstile|captcha/i;
/** One limit for every route: nginx's, a framework's default, one the server uses before its routes. */
const FRONT = /^[^\S\n]*limit_req\s+zone|app\.use\(\s*(?:["'`]\/?(?:api\/?)?\*?["'`]\s*,\s*)?(?:\w*[lL]imiter\b|rateLimit\s*\()|SlowAPIMiddleware|default_limits\s*=|DEFAULT_THROTTLE_RATES|RATELIMIT_DEFAULT/m;
/** Ways in where a wrong answer costs nothing but another try, as words of an address (`signIn()` is read as sign-in). */
const TRIES = /(?:^|[/._-])(?:log-?in|sign-?in|password|passcode|forgot|otp|totp|2fa|mfa|magic-?link|unlock|redeem|(?:verify|check|confirm)-?(?:code|pin|otp|token)|gift-?cards?\/(?:check|balance|redeem)|(?:auth|account)\/(?:reset|verify|token))(?=$|[/._()-])/;
const JOINS = /(?:^|[/._-])(?:sign-?up|(?:auth|users?|accounts?)\/register)(?=$|[/._()-])|^\/(?:api\/)?(?:v\d+\/)?register$/;
const WORTH = { tries: "guess a password or a code", model: "run up the bill of your language model", sends: "send mail or texts in your name", pays: "try stolen cards on your checkout", joins: "make accounts by the thousand" };

/** public/app.js, and not a route whose address has "public" in it (src/app/api/public/quote/route.ts). */
const HANDED_OUT = /^(?:(?!(?:src|app|routes?|api|server|lib|pages|controllers?|modules|handlers|functions)\/)[^/]+\/){0,6}(?:public|static)\/.*\.[cm]?[jt]sx?$/;

/** The ways into the app that need a limit, the most open first: [{ way, method, file, line, why, signed, limited }]. */
function limitedDoors(c) {
  const { repo, doors } = c;
  const given = doors.length > 0;
  const by = new Map();
  for (const d of given ? doors : ownDoors(repo)) if (!elsewhere(d.file) && !WRITTEN.test(d.file)) by.set(d.file, [...(by.get(d.file) ?? []), d]);
  const out = [];
  for (const [file, list_] of by) {
    // a script in the folder the browser is given is not what the server runs
    if (HANDED_OUT.test(file)) continue;
    const text = repo.files.get(file) ?? "";
    /** The route's own part of a file that holds many. */
    const part = (d) => (list_.length === 1 ? text : text.split("\n").slice(d.line - 1, list_.reduce((to, x) => (x.line > d.line ? Math.min(to, x.line - 1) : to), Infinity)).join("\n"));
    for (const d of list_) {
      const does = d.does ?? [];
      const way = String(d.way).split("?")[0].replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
      // (its only check is the password that is sent: the sign-in, or a page behind one password)
      const asks = d.auth === "secret" && /password/.test(d.by ?? "");
      // a page is only looked at, and a sender with a signature or a job on a clock is not somebody who guesses
      if (d.kind === "page" || !/^(?:POST|PUT|PATCH|ANY|ALL|\*)$/i.test(d.method ?? "") || (!asks && ["signature", "secret", "gate"].includes(d.auth)) || ["webhook", "cron"].includes(d.kind)) continue;
      if (/webhook|\/cron(?:\/|$)|callback|log-?out|sign-?out/.test(way)) continue;
      // (a password that is turned down is the sign-in itself: only a check with a name says who is asking)
      const signed = d.auth === "checked" && !!d.by && !/^an answer/.test(d.by);
      const why = [];
      if (!signed && (asks || TRIES.test(way))) why.push("tries");
      else if (!signed && JOINS.test(way) && (!given || does.includes("writes") || does.includes("sends"))) why.push("joins");
      // the people the owner lets into the admin part may do these all day; every other account anybody can make
      if (!signed || !/(?:^|\/)(?:admin|internal|staff)(?:\/|$)/.test(way)) if (does.includes("model") && !/\badmin/i.test(d.by ?? "")) why.push("model");
      if (!signed && does.includes("sends") && !why.length) why.push("sends");
      if (!signed && does.includes("pays") && /paymentIntents\.create|setupIntents\.create|charges\.create|PaymentIntent\.create/.test(part(d))) why.push("pays");
      if (!why.length) continue;
      const near = () => LIMIT.test(repo.code.files.has(file) ? withHandlers(repo.code, file, openFile(repo.code, repo.cache, file)) : text);
      const own = () => LIMIT.test(repo.code.files.has(file) ? openFile(repo.code, repo.cache, file).code : text);
      if (!out.some((x) => x.way === d.way && x.method === d.method && x.limited === !!(d.limit || d.captcha))) out.push({ ...d, why, signed, limited: !!(d.limit || d.captcha) || (given ? list_.length === 1 && own() : near()) });
    }
  }
  const order = (d) => Number(d.signed) * 8 + Number(d.kind === "action") * 4 + (d.why.includes("tries") ? 0 : d.why.includes("model") ? 1 : d.why.includes("joins") ? 3 : 2);
  return out.sort((a, b) => order(a) - order(b));
}

const ROUTE_FILE = [/(?:^|\/)app\/(.+)\/route\.[cm]?[jt]sx?$/, /(?:^|\/)pages\/(api\/.+)\.[cm]?[jt]sx?$/, /(?:^|\/)routes\/(.+)\/\+server\.[cm]?[jt]s$/, /(?:^|\/)server\/((?:api|routes)\/.+?)(?:\.(?:get|post|put|patch|delete))?\.[cm]?[jt]s$/];
/** The address of a server's route file as parts, "*" for what changes, by the frameworks' rules; null for any other file. */
function apiParts(file) {
  for (const re of ROUTE_FILE) {
    const m = re.exec(file);
    // code.mjs fileRoute knows how a folder's name becomes an address: it is asked as if this were a page
    if (m) return fileRoute(`pages/x/${m[1]}.tsx`)?.slice(1) ?? null;
  }
  return null;
}

/** Routes read from the files' own names and calls, for when the list of ways in was not made. */
function ownDoors(repo) {
  const out = [];
  const does = (text) => [/generateText|streamText|chat\.completions|messages\.create|responses\.create|generateContent|openai|anthropic/i.test(text) ? "model" : "", /emails?\.send|sendMail|sendEmail|sgMail|messages\.create\(\s*\{\s*(?:to|from|body)/.test(text) ? "sends" : "", /checkout\.sessions\.create|paymentIntents\.create/.test(text) ? "pays" : ""].filter(Boolean);
  for (const [file, text] of repo.code.files) {
    if (!ours(file)) continue;
    const parts = apiParts(file);
    if (parts) {
      const f = openFile(repo.code, repo.cache, file);
      const i = f.bare.search(/export\s+(?:async\s+)?(?:function|const)\s+(?:POST|PUT|PATCH)\b|export\s+default/);
      if (i >= 0) out.push({ way: `/${parts.join("/")}`, method: "POST", file, line: lineOf(f.text, i), does: does(f.code) });
    } else if (/\.(?:post|put)\s*\(\s*["'`]\//.test(text)) {
      const f = openFile(repo.code, repo.cache, file);
      for (const m of f.code.matchAll(/(?<![\w$])(?:app|router|server|api|\w+Routes?|\w+Router)\.(post|put)\s*\(\s*["'`](\/[\w/:.*-]{1,120})["'`]/g)) out.push({ way: m[2], method: m[1].toUpperCase(), file, line: lineOf(f.text, m.index), does: does(f.code.slice(m.index, m.index + 1500)) });
    }
  }
  return out;
}

/** A limit on the ways in where one person can try again and again, or spend the owner's money. */
function limitShield(c) {
  const { repo } = c;
  const list_ = limitedDoors(c);
  if (!list_.length) return null;
  let front = null;
  for (const [file, text] of all(repo)) {
    if (front || !ours(file)) continue;
    const gate = !c.doors.length && /(?:^|\/)(?:middleware|proxy|hooks\.server)\.[cm]?[jt]s$|(?:^|\/)server\/middleware\//.test(file) && /rate[-_ ]?limit|limiter/i.test(text);
    if (!gate && !FRONT.test(text)) continue;
    const i = plain(repo, file).search(gate ? /rate[-_ ]?limit|limiter/i : FRONT);
    if (i >= 0) front = { file, i };
  }
  const bare = front ? [] : list_.filter((d) => !d.limited);
  // (a sign-in without a limit that has a finding of its own is not told twice)
  const open = bare.filter((d) => !(c.found.get("door-signin-unlimited") ?? []).some((p) => p.file === d.file && p.route === d.way));
  if (bare.length && !open.length) return null;
  const has = list_.find((d) => d.limited);
  const base = { id: "limits", title: "A limit on sign-in, codes and calls that cost money", cwe: ["CWE-307", "CWE-770", "CWE-799"] };
  const seen = front ? place(front.file, textOf(repo, front.file), front.i) : has ? { file: has.file, line: has.line, text: "" } : null;
  if (!open.length) return { ...base, state: "on", seen, stops: front ? "A limit in front of your routes ends a guessing run after a few tries." : `${list_.length === 1 ? "The one route" : list_.length === 2 ? "Both routes" : `All ${list_.length} routes`} where somebody could try again and again ${list_.length === 1 ? "has a limit" : "have a limit"}.`, how: "Nothing to do. Give a new route of this kind the same limit.", put: null, score: 0 };
  const names = [...new Set(open.map((d) => (d.kind === "action" ? d.way : `${d.method} ${d.way}`)))];
  const harm = [...new Set(open.flatMap((d) => d.why))].map((w) => WORTH[w]);
  const grave = open.some((d) => !d.signed && (d.why.includes("tries") || d.why.includes("model")));
  return {
    ...base, state: has ? "partly" : "missing", seen, ...limitPut(c, open),
    stops: `No limit was seen on ${some(names, 4)}. Without one, ${open.every((d) => d.signed) ? "anybody with an account" : "somebody"} can ${either(harm)}.`, score: grave ? 50 : open.some((d) => !d.signed && !d.why.includes("joins")) ? 42 : 32,
  };
}

// eslint-disable-next-line no-control-regex -- a file's name can hold them
const oneLined = (s) => String(s).replace(/[\s\u0000-\u001f\u2028\u2029]+/g, " ");
/** Where each host writes the visitor's address: in x-forwarded-for a visitor can write one of his own first. */
const ADDRESS = { Cloudflare: "cf-connecting-ip", "Fly.io": "fly-client-ip", Railway: "x-real-ip" };
const ONE = "or every visitor counts as one";
const pathRe = (way) => `^${way.replace(/\/$/, "").split("/").map((s) => (/^[:*[{<]/.test(s) ? "[^/]+" : s.replace(/[.+()^$|\\]/g, "\\$&"))).join("/")}/?$`;

/** The way to a limit that fits where the app runs: { put, how }. */
function limitPut(c, open) {
  const { repo, stack } = c;
  // a name out of the repository stays on its own line of what is given to paste
  const door = { ...open[0], way: oneLined(open[0].way), file: oneLined(open[0].file) };
  const ways = [...new Set(open.map((d) => d.way))].filter((w) => /^\/[\w/.:*[\]{}<>-]*$/.test(w)).slice(0, 12);
  const py = /\.py$/.test(door.file);
  if (py) {
    const flask = /^[^\S\n]*(?:from|import)\s+flask\b/m.test(textOf(repo, open[0].file));
    if (!flask && (stack.server === "Django" || /^[^\S\n]*(?:from|import)\s+(?:django|rest_framework)\b/m.test(textOf(repo, open[0].file)))) return { put: { file: door.file, text: `# after: pip install django-ratelimit\nfrom django_ratelimit.decorators import ratelimit\n\n# above the view that answers ${door.way}\n@ratelimit(key="ip", rate="10/m", block=True)` }, how: `django-ratelimit counts by address in Django's cache: use one that all your workers share, such as Redis. Behind a proxy, put the visitor's address in REMOTE_ADDR first, ${ONE}.` };
    const makes = flask ? /=\s*Flask\s*\(/ : /=\s*FastAPI\s*\(/;
    const main = makes.test(textOf(repo, open[0].file)) ? null : oneLined(serverFile(repo, stack, flask ? "Flask" : "FastAPI"));
    // (the routes may be in a file of their own, which must not import the app that imports it)
    const text = flask
      ? main ? `# after: pip install Flask-Limiter\n# in a file of its own, limits.py\nfrom flask_limiter import Limiter\nfrom flask_limiter.util import get_remote_address\n\nlimiter = Limiter(get_remote_address)\n\n# where the app is made: ${main}\nlimiter.init_app(app)\n\n# ${door.way}, under its route line: ${door.file}\n@limiter.limit("10 per minute")`
        : `# after: pip install Flask-Limiter\nfrom flask_limiter import Limiter\nfrom flask_limiter.util import get_remote_address\n\nlimiter = Limiter(get_remote_address, app=app)\n\n# ${door.way}, under its route line\n@limiter.limit("10 per minute")`
      : `# after: pip install slowapi\n${main ? "# in a file of its own, limits.py\n" : ""}from slowapi import Limiter\nfrom slowapi.util import get_remote_address\n\nlimiter = Limiter(key_func=get_remote_address)\n\n# where the app is made${main ? `: ${main}` : ""}\nfrom slowapi import _rate_limit_exceeded_handler\nfrom slowapi.errors import RateLimitExceeded\napp.state.limiter = limiter\napp.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)\n\n# ${door.way}, under its route line${main ? `: ${door.file}` : ""} (the function has to take request: Request)\n@limiter.limit("10/minute")`;
    return { put: { file: door.file, text }, how: `${flask ? "Flask-Limiter" : "slowapi"} counts by address. Behind a proxy, ${flask ? "wrap the app in werkzeug's ProxyFix" : "start uvicorn with --forwarded-allow-ips and the proxy's address"} first, ${ONE}. With more than one worker, give it a shared store such as Redis.` };
  }
  if (stack.host === "Vercel" && ways.length) {
    const wild = ways.some((w) => /[:*[{<]/.test(w));
    const cond = wild ? { type: "path", op: "re", value: ways.map(pathRe).join("|") } : { type: "path", op: ways.length > 1 ? "inc" : "eq", value: ways.length > 1 ? ways : ways[0] };
    return { put: { file: "your terminal", text: `npx vercel@latest firewall rules add "Limit tries" \\\n  --condition '${JSON.stringify(cond)}' \\\n  --action rate_limit --rate-limit-window 60 --rate-limit-requests 10 --rate-limit-keys ip\nnpx vercel@latest firewall publish` }, how: "Vercel's firewall counts by address before your code runs: 10 a minute here. Run it in your project's folder. A Hobby project can have one such rule, and a rule you made in Vercel's dashboard does not show in this repository." };
  }
  if (stack.host === "Cloudflare" && (stack.server === "Hono" || stack.framework === "Next.js" || repo.conf.has(`${stack.root}wrangler.jsonc`) || repo.conf.has(`${stack.root}wrangler.toml`))) {
    const toml = !repo.conf.has(`${stack.root}wrangler.jsonc`) && confOf(repo, stack, /^wrangler\.toml$/);
    const file = confOf(repo, stack, /^wrangler\.(?:jsonc?|toml)$/) ?? `${stack.root}wrangler.jsonc`;
    const open = /@opennextjs\/cloudflare/.test(repo.conf.get(`${stack.root}package.json`) ?? "");
    const env = stack.framework && open ? "getCloudflareContext().env" : stack.server === "Hono" ? "c.env" : "env";
    const bring = stack.framework && open ? "import { getCloudflareContext } from \"@opennextjs/cloudflare\";" : stack.framework && stack.server !== "Hono" ? "import { env } from \"cloudflare:workers\";" : "";
    const action = door.kind === "action";
    const req = action ? "(await headers()).get(\"cf-connecting-ip\")" : stack.server === "Hono" && stack.framework !== "Next.js" ? "c.req.header(\"cf-connecting-ip\")" : "request.headers.get(\"cf-connecting-ip\")";
    const use = [`then, first in ${door.way} (${door.file}):`, ...(bring ? [bring] : []), ...(action ? ["import { headers } from \"next/headers\";"] : []), `const { success } = await ${env}.TRIES.limit({ key: ${req} ?? "unknown" });`, action ? `if (!success) throw new Error("Too many tries. Wait a minute.");` : `if (!success) return new Response("Too many tries. Wait a minute.", { status: 429 });`];
    return { put: { file, text: toml ? `[[ratelimits]]\nname = "TRIES"\nnamespace_id = "1001"\n\n  [ratelimits.simple]\n  limit = 10\n  period = 60\n\n${use.map((x) => `# ${x}`).join("\n")}` : `"ratelimits": [\n  { "name": "TRIES", "namespace_id": "1001", "simple": { "limit": 10, "period": 60 } }\n],\n\n${use.map((x) => `// ${x}`).join("\n")}` }, how: "Cloudflare counts for you: 10 a minute for each address and each Cloudflare location. It needs Wrangler 4.36 or newer. If another worker of yours has the number 1001, take another one." };
  }
  // (the routes may be in files of their own: the limit goes where the server is made, which knows their full addresses)
  const main = ["Express", "NestJS", "Fastify"].includes(stack.server) && !/route\.[jt]sx?$/.test(door.file) ? (/(?:=|return)\s*(?:express|fastify|Fastify)\s*\(/.test(textOf(repo, open[0].file)) ? door.file : oneLined(serverFile(repo, stack, stack.server))) : null;
  if (main && stack.server === "Fastify") return { put: { file: main, text: `// after: ${installs(stack.manager)} @fastify/rate-limit\n${brings("rateLimit", "@fastify/rate-limit", textOf(repo, main))}\n\n// ${/\brequire\s*\(/.test(textOf(repo, main)) ? "before your routes, which then go inside app.after(() => { ... })\n" : "before your routes\nawait "}app.register(rateLimit, { global: false });\n\n// in the options of ${door.way} (${door.file})\nconfig: { rateLimit: { max: 10, timeWindow: "1 minute" } },` }, how: `It counts by address in memory. Behind a proxy or a host, make the server with trustProxy on first, ${ONE}.` };
  if (main) return { put: { file: main, text: `// after: ${installs(stack.manager)} express-rate-limit\n${brings("{ rateLimit }", "express-rate-limit", textOf(repo, main))}\n\nconst tries = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false });\n\n// before the routes themselves\napp.use(${JSON.stringify(ways.length ? ways : [door.way])}, tries);` }, how: `It counts by address in memory. Behind a proxy or a host, set app.set("trust proxy", 1) first, ${ONE}.` };
  if (stack.server === "Laravel") return { put: { file: door.file, text: "->middleware('throttle:10,1')" }, how: "Laravel's own throttle allows 10 tries a minute for each address. Put it on each of these routes." };
  if (/\.rb$/.test(door.file) && /\bRails\b|ApplicationController/.test(textOf(repo, open[0].file))) return { put: { file: "the controller of this route", text: "rate_limit to: 10, within: 1.minute" }, how: `Rails 7.2 and newer count tries themselves, by address. Put this line at the top of the controller that answers ${door.way}, with only: and the action's name.` };
  if (stack.host === "nginx" && ways.length) return { put: { file: [...repo.conf.keys()].find((p) => /nginx/i.test(p)) ?? "nginx.conf", text: `# in http { }\nlimit_req_zone $binary_remote_addr zone=tries:10m rate=10r/m;\n\n# in server { }, with the proxy_pass this path already has\nlocation ${/[:*[{<]/.test(ways[0]) ? `~ "${pathRe(ways[0])}"` : `= ${ways[0]}`} {\n  limit_req zone=tries burst=5 nodelay;\n  limit_req_status 429;\n}` }, how: `nginx counts by address before your app is asked. Repeat the location for each route. If Cloudflare or another proxy stands in front, set real_ip_header first, ${ONE}.` };
  // another language, or a file no rule above knows: words, and no code that would not run there
  if (!/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/.test(door.file)) return { put: null, how: "Count the tries of each address where your code checks them, and stop after ten a minute. If your domain runs through Cloudflare, a rate limiting rule there does it without code: a Free plan has one." };
  // in each framework's own words: where the visitor's address is read, and how a request is turned away
  const at = ADDRESS[stack.host] ?? "x-forwarded-for";
  const first = at === "x-forwarded-for" ? "?.split(\",\")[0]" : "";
  const NO = "Too many tries. Wait a minute.";
  const named = new RegExp(`(?<![\\w$])${/^[A-Z]+$/.test(door.method ?? "") ? door.method : "POST"}\\s*(?:=\\s*(?:async\\s*)?)?\\(\\s*([A-Za-z_$][\\w$]*)`).exec(textOf(repo, open[0].file))?.[1] ?? "request";
  const web = { ip: `${named}.headers.get("${at}")${first}`, no: `return new Response("${NO}", { status: 429 })` };
  const how = door.kind === "action" ? { ip: `(await headers()).get("${at}")${first}`, no: `throw new Error("${NO}")`, bring: "import { headers } from \"next/headers\";" }
    : stack.server === "Next.js" && /(?:^|\/)pages\/api\//.test(door.file) ? { ip: `String(req.headers["${at}"] ?? "")${first.replace("?", "")}`, no: `return res.status(429).end("${NO}")` }
      : stack.server === "Nuxt" ? { ip: `getRequestHeader(event, "${at}")${first}`, no: `throw createError({ statusCode: 429, statusMessage: "${NO}" })` }
        : stack.server === "Hono" ? { ip: `c.req.header("${at}")${first}`, no: `return c.text("${NO}", 429)` }
          : stack.framework === "SvelteKit" && /\+page\.server\.[jt]s$/.test(door.file) ? { ...web, no: `throw error(429, "${NO}")`, bring: "import { error } from \"@sveltejs/kit\";" }
            : stack.server === "Koa" ? { ip: `ctx.get("${at}")${first.replace("?", "")}`, no: `return ctx.throw(429, "${NO}")` } : web;
  return { put: { file: door.file, text: `// after: ${installs(stack.manager)} @upstash/ratelimit @upstash/redis\n${brings("{ Ratelimit }", "@upstash/ratelimit", textOf(repo, open[0].file))}\n${brings("{ Redis }", "@upstash/redis", textOf(repo, open[0].file))}\n${how.bring ? `${how.bring}\n` : ""}\nconst tries = new Ratelimit({ redis: Redis.fromEnv(), limiter: Ratelimit.slidingWindow(10, "60 s") });\n\n// first lines of ${door.way}\nconst ip = ${how.ip} || "unknown";\nconst { success } = await tries.limit(ip);\nif (!success) ${how.no};` }, how: `It counts in a small Redis store at Upstash: put its address and token in your settings as UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.${ADDRESS[stack.host] || stack.host === "Vercel" ? "" : " A visitor can make up x-forwarded-for, so if your host has its own header for the address, read that one."}` };
}

const WAIT = "The bad axios releases of March 2026 were up for about three hours: a wait of a few days would have missed them.";

/** Install scripts that ask first, and a wait before a release that is hours old: in each folder that installs packages. */
function packagesShield(c) {
  const { repo, stack, locks } = c;
  const { manager: m, managerVersion: v } = stack;
  const title = "New packages wait a few days, and run nothing on install";
  const base = { id: "packages", title, cwe: ["CWE-1357", "CWE-506", "CWE-829"] };
  const kind = (p) => (m ? { yarn: "yarn", "yarn-classic": "yarn" }[m] ?? m : "uv") === (LOCKS[baseOf(p)] ?? (baseOf(p) === "uv.lock" ? "uv" : null));
  // each folder with a lockfile installs by itself, and most of these tools read the settings beside it alone
  const homes = [...new Set([...locks, ...repo.paths].filter((p) => kind(p) && !elsewhere(p)).map(dirOf))].sort((a, b) => Number(b === stack.root) - Number(a === stack.root) || depth(a) - depth(b) || (a < b ? -1 : 1));
  if (!homes.length) return null;
  const all = homes.map((dir) => ({ dir, ...waitIn(repo, m, v, dir) }));
  const open = all.filter((h) => !h.wait || !h.scripts);
  const wait = all.every((h) => h.wait);
  const scripts = all.every((h) => h.scripts);
  const first = open[0] ?? all[0];
  const seen = first.seen ?? all.find((h) => h.seen)?.seen ?? null;
  // (uv has no such list: a package that comes as source runs its own build when it is installed)
  if (!m) return { ...base, title: "New packages wait a few days", state: wait ? "on" : "missing", stops: wait ? "A release that is only hours old is not installed." : `A package somebody took over reaches you the minute it is published. ${WAIT}`, how: wait ? "Nothing to do." : first.how, put: wait ? null : first.put, seen, score: wait ? 0 : 35 };
  if (!open.length) return { ...base, state: "on", stops: "A release that is only hours old is not installed, and a package runs nothing on install unless you allowed it.", how: first.on ?? "Nothing to do.", put: null, seen, score: 0 };
  const rest = open.slice(1).map((h) => h.dir || "the main folder");
  return {
    ...base, state: wait || scripts || all.length > open.length ? "partly" : "missing",
    stops: wait ? "New releases already wait here. A package can still run a script on every machine that installs it, where your keys are."
      : `${scripts ? "No package runs a script on install here, but a" : "A"} package somebody took over reaches you the minute it is published. ${WAIT}`,
    how: `${first.how}${rest.length ? ` Do the same in ${some(rest, 3)}.` : ""}`, put: first.put, seen, score: wait ? 25 : scripts ? 35 : 45,
  };
}

/** What one folder's settings say: { wait, scripts, seen, how, put, on? }. */
function waitIn(repo, m, v, dir) {
  const get = (name) => ({ file: dir + name, text: repo.conf.has(dir + name) ? plain(repo, dir + name) : "" });
  const at = (f, re) => {
    const i = f.text.search(re);
    // (.npmrc can hold a key: the place is given without its text)
    return i < 0 ? null : { file: f.file, line: lineOf(f.text, i + (f.text.slice(i).search(/\S/) || 0)), text: "" };
  };
  /** A table of a TOML file may stand in it once only. */
  const table = (f, name, lines) => ({ file: f.file, text: `${new RegExp(`^[^\\S\\n]*\\[${name.replace(".", "\\.")}\\]`, "m").test(f.text) ? `# under the [${name}] you have` : `[${name}]`}\n${lines}` });
  const pkg = packagesOf(repo).find((p) => p.dir === dir)?.json ?? {};
  if (!m) {
    const py = get("pyproject.toml");
    const own = get("uv.toml");
    const seen = at(py, /^[^\S\n]*exclude-newer\s*=/m) ?? at(own, /^[^\S\n]*exclude-newer\s*=/m);
    return { wait: !!seen, scripts: true, seen, how: "uv then leaves out every release younger than a week. It needs uv 0.9.17 or newer.", put: table(py, "tool.uv", "# to take one fix sooner: uv add <package> --exclude-newer-package <package>=false\nexclude-newer = \"7 days\"") };
  }
  if (m === "npm") {
    const rc = get(".npmrc");
    const wait = at(rc, /^[^\S\n]*min-release-age\s*=\s*[1-9]/m);
    const off = at(rc, /^[^\S\n]*(?:ignore-scripts|strict-allow-scripts)\s*=\s*true/m);
    const twelve = !!v && major(v) >= 12;
    const wants = scriptsWanted(repo, dir);
    const ask = wants.length ? ` Then allow the ones you need with npm approve-scripts: ${some(wants, 4)} ${wants.length === 1 ? "wants" : "want"} one here.` : "";
    const scripts = !!off || twelve || !!pkg.allowScripts;
    return {
      wait: !!wait, scripts, seen: wait ?? off,
      how: `${wait ? "" : "The wait needs npm 11.10 or newer. "}${scripts ? "npm 12 keeps to your list of packages that may run a script." : `npm 12 also stops install scripts: npm install -g npm@12, on Node 22.22.2, 24.15 or 26 and newer.${ask}`}`,
      on: off || twelve ? null : "Nothing to do with npm 12. An older npm runs every install script, whatever your allowScripts list says.",
      put: wait ? null : { file: rc.file, text: "# a release must be this many days old before it is installed (npm 11.10 or newer)\n# to take one fix sooner: npm install <package> --min-release-age=0\nmin-release-age=7" },
    };
  }
  if (m === "pnpm") {
    const ws = get("pnpm-workspace.yaml");
    const rc = get(".npmrc");
    // pnpm 11 reads its settings from pnpm-workspace.yaml alone
    const eleven = v ? atLeast(v, 11) : false;
    const inPkg = eleven ? {} : pkg.pnpm ?? {};
    const zero = /^[^\S\n]*minimumReleaseAge\s*:\s*0\s*$/m.test(ws.text);
    const wait = at(ws, /^[^\S\n]*minimumReleaseAge\s*:\s*[1-9]/m) ?? (eleven ? null : at(rc, /^[^\S\n]*minimum-release-age\s*=\s*[1-9]/m)) ?? (Number(inPkg.minimumReleaseAge) > 0 ? { file: `${dir}package.json`, line: 1, text: "" } : null);
    const every = /^[^\S\n]*dangerouslyAllowAllBuilds\s*:\s*true/m.test(ws.text) || inPkg.dangerouslyAllowAllBuilds === true;
    // since pnpm 10 a dependency's script runs only when it is on the list
    const scripts = !every && (v ? atLeast(v, 10) : !!at(ws, /^[^\S\n]*(?:allowBuilds|onlyBuiltDependencies)\s*:/m) || !!inPkg.onlyBuiltDependencies);
    return {
      wait: !!wait || (eleven && !zero), scripts, seen: wait ?? (v ? { file: "package.json", line: 1, text: `packageManager pnpm@${v.split("+")[0]}` } : null),
      how: every ? `Take dangerouslyAllowAllBuilds out.${wait || eleven ? "" : " The wait needs pnpm 10.16 or newer."}` : `The wait needs pnpm 10.16 or newer, and pnpm 11 waits one day by itself.${scripts ? "" : " Since pnpm 10 a package's script runs only when you allow it."}`,
      put: wait || (eleven && !zero) ? null : { file: ws.file, text: "# minutes: a release must be 7 days old before it is installed (pnpm 10.16 or newer)\n# to take one fix sooner, name it under minimumReleaseAgeExclude:\nminimumReleaseAge: 10080" },
    };
  }
  if (m === "yarn") {
    // Yarn reads the file of every folder above too
    const up = dir.split("/").filter(Boolean).map((_, i, l) => `${l.slice(0, l.length - 1 - i).join("/")}/`).map((d) => (d === "/" ? "" : d));
    const rcs = [get(".yarnrc.yml"), ...up.map((d) => ({ file: `${d}.yarnrc.yml`, text: repo.conf.has(`${d}.yarnrc.yml`) ? plain(repo, `${d}.yarnrc.yml`) : "" }))];
    const says = (re) => rcs.map((rc) => at(rc, re)).find(Boolean) ?? null;
    const wait = says(/^[^\S\n]*npmMinimalAgeGate\s*:\s*["']?[1-9]/m);
    const off = says(/^[^\S\n]*enableScripts\s*:\s*false/m);
    const own = atLeast(v, 4, 15) && !says(/^[^\S\n]*npmMinimalAgeGate\s*:\s*["']?0/m);
    const scripts = !!off || (atLeast(v, 4, 14) && !says(/^[^\S\n]*enableScripts\s*:\s*true/m));
    return {
      wait: !!wait || own, scripts, seen: wait ?? off,
      how: `The wait needs Yarn 4.10 or newer, and Yarn 4.15 waits one day by itself.${scripts ? "" : " To let one package run its script, give it built: true under dependenciesMeta in package.json."}`,
      put: { file: `${dir}.yarnrc.yml`, text: [wait || own ? "" : "# to take one fix sooner, name it under npmPreapprovedPackages:\nnpmMinimalAgeGate: \"7d\"", scripts ? "" : "enableScripts: false"].filter(Boolean).join("\n") },
    };
  }
  if (m === "bun") {
    const rc = get("bunfig.toml");
    const wait = at(rc, /^[^\S\n]*minimumReleaseAge\s*=\s*["']?[1-9]/m);
    return { wait: !!wait, scripts: true, seen: wait, how: "The wait needs Bun 1.3 or newer. Bun already runs install scripts only for packages on its own list or in trustedDependencies.", put: table(rc, "install", "# seconds: a release must be 7 days old before it is installed (Bun 1.3 or newer)\n# to take one fix sooner, name it in minimumReleaseAgeExcludes\nminimumReleaseAge = 604800") };
  }
  // Yarn 1 knows no wait at all
  const rc = repo.paths.includes(`${dir}.yarnrc`) ? safeRead(repo, `${dir}.yarnrc`) : "";
  const off = /^[^\S\n]*(?:--)?ignore-scripts\s+true/m.test(rc) || /^[^\S\n]*ignore-scripts\s*=\s*true/m.test(get(".npmrc").text);
  return { wait: false, scripts: off, seen: null, how: `Yarn 1 cannot wait: Yarn 4.10 and newer can.${off ? "" : " Until you move, turn install scripts off, your own postinstall too, and run the few you need by hand with npm rebuild."}`, put: off ? null : { file: `${dir}.yarnrc`, text: "ignore-scripts true" } };
}
/** A file the rules do not read, by repo.mjs's own rules for opening one. A lockfile can be long. */
const safeRead = (repo, file) => readOwn(repo.cwd, file, 60_000_000) ?? "";

/** The packages of the npm lockfile in `dir` that want to run a script on install. */
function scriptsWanted(repo, dir) {
  if (!repo.paths.includes(`${dir}package-lock.json`)) return [];
  try {
    const j = JSON.parse(safeRead(repo, `${dir}package-lock.json`));
    return [...new Set(Object.entries(j.packages ?? {}).filter(([k, x]) => k && x?.hasInstallScript && !x.optional).map(([k]) => k.slice(k.lastIndexOf("node_modules/") + 13)))].sort();
  } catch {
    return [];
  }
}

const ECOSYSTEM = { "package-lock.json": "npm", "npm-shrinkwrap.json": "npm", "pnpm-lock.yaml": "npm", "yarn.lock": "npm", "bun.lock": "bun", "uv.lock": "uv", "poetry.lock": "pip", "Pipfile.lock": "pip", "requirements.txt": "pip", "composer.lock": "composer", "Gemfile.lock": "bundler", "go.sum": "gomod", "Cargo.lock": "cargo" };

/** Fixes that arrive as pull requests, for the packages and for the actions. */
function updatesShield(c) {
  const { repo, stack, locks } = c;
  const flows = repo.paths.some((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p));
  const by = new Map();
  const near = new Map();
  for (const p of new Set([...locks, ...repo.paths.filter(ours)])) {
    const eco = ECOSYSTEM[baseOf(p)];
    if (!eco || elsewhere(p)) continue;
    // two lockfiles of one kind in a folder: the one the project installs with
    const kind = `${dirOf(p)}|${{ npm: "js", bun: "js", uv: "py", pip: "py" }[eco] ?? eco}`;
    const had = near.get(kind);
    if (!had || (had === "bun" && stack.manager !== "bun") || (had === "npm" && eco === "bun" && stack.manager === "bun") || (had === "pip" && eco === "uv")) near.set(kind, eco);
  }
  for (const [kind, eco] of near) by.set(eco, new Set([...(by.get(eco) ?? []), `/${kind.split("|")[0].replace(/\/$/, "")}`]));
  if (!by.size && !flows) return null;
  if (flows) by.set("github-actions", new Set(["/"]));
  const base = { id: "updates", title: "Package updates offered to you as pull requests", cwe: ["CWE-1395", "CWE-1104"] };
  const bot = repo.paths.find((p) => /^\.github\/dependabot\.ya?ml$/.test(p));
  const reno = repo.paths.find((p) => /^(?:\.github\/|\.gitlab\/)?renovate\.json[c5]?$|^\.renovaterc(?:\.json[c5]?)?$/.test(p));
  const flawed = "A fix for a known flaw reaches you as a pull request within days, not when somebody remembers to look.";
  if (reno) {
    const text = repo.conf.get(reno) ?? safeRead(repo, reno);
    // (what a preset kept in another repository says cannot be seen here)
    if (/minimumReleaseAge|config:best-practices|["'](?:github|gitlab|gitea|bitbucket|local)>/.test(text)) return { ...base, state: "on", stops: flawed, how: "Nothing to do. Read the pull requests it opens.", put: null, seen: { file: reno, line: 1, text: "" }, score: 0 };
    return { ...base, state: "partly", stops: `${flawed} Yours takes a release the day it is out, bad ones too.`, how: "config:best-practices waits three days after an npm release and pins actions to a commit.", put: { file: reno, text: "\"extends\": [\"config:best-practices\"]" }, seen: { file: reno, line: 1, text: "" }, score: 20 };
  }
  const had = bot ? plain(repo, bot) : "";
  const missing = [...by].filter(([eco]) => !new RegExp(`package-ecosystem\\s*:\\s*["']?${eco}["']?\\s*$`, "m").test(had));
  if (bot && !missing.length) return { ...base, state: "on", stops: flawed, how: "Nothing to do. Read the pull requests it opens.", put: null, seen: { file: bot, line: 1, text: "" }, score: 0 };
  if (!bot && !flows && repo.paths.some((p) => /^\.gitlab-ci\.yml$|^bitbucket-pipelines\.yml$/.test(p))) return { ...base, state: "missing", stops: flawed, how: "Turn on the Renovate app for this repository. This preset waits three days after an npm release.", put: { file: "renovate.json", text: "{\n  \"$schema\": \"https://docs.renovatebot.com/renovate-schema.json\",\n  \"extends\": [\"config:best-practices\"]\n}" }, seen: null, score: 30 };
  const one = ([eco, dirs]) => `  - package-ecosystem: "${eco}"\n${dirs.size > 1 ? `    directories:\n${[...dirs].sort().map((d) => `      - ${JSON.stringify(d)}`).join("\n")}` : `    directory: ${JSON.stringify([...dirs][0])}`}\n    schedule:\n      interval: "weekly"\n    cooldown:\n      default-days: 7${eco === "github-actions" ? "" : "\n    groups:\n      small-ones:\n        update-types: [\"minor\", \"patch\"]"}`;
  const words = missing.map(([eco]) => ({ "github-actions": "the actions in your workflows", npm: "npm packages", pip: "Python packages", uv: "Python packages" })[eco] ?? `${eco} packages`);
  return {
    ...base, state: bot ? "partly" : "missing", stops: bot ? `Dependabot already looks after a part of this project, not after ${list([...new Set(words)])}.` : flawed,
    how: "It opens one pull request a week for the small ones, and waits seven days after a release. Turn on Dependabot security updates in the repository's settings too: those do not wait.",
    put: { file: bot ?? ".github/dependabot.yml", text: `${bot ? "# more entries under updates:\n" : "version: 2\nupdates:\n"}${missing.map(one).join("\n")}` }, seen: bot ? { file: bot, line: 1, text: "" } : null, score: bot ? 20 : 30,
  };
}

/** Workflows whose token can only read, and actions nobody can swap. */
function workflowShield(c) {
  const { repo } = c;
  const flows = new Map([...repo.conf].filter(([p]) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)));
  if (!flows.size) return null;
  const f = workflowHoles(flows, repo.owner);
  const open = f.get("workflow-open") ?? [];
  // GitHub's own lockfile holds every action at a commit (generally available since October 2026)
  const locked = repo.paths.includes(".github/workflows/actions.lock");
  const loose = locked ? [] : [...(f.get("workflow-branch") ?? []), ...(f.get("workflow-tag") ?? [])];
  const base = { id: "workflows", title: "GitHub workflows that can only read, with actions nobody can swap", cwe: ["CWE-250", "CWE-829"] };
  const good = [...flows.keys()].find((p) => !open.some((x) => x.file === p));
  if (!open.length && !loose.length) return { ...base, state: "on", stops: "A bad step in a workflow cannot push code, and nobody can swap an action you use.", how: "Nothing to do.", put: null, seen: good ? { file: good, line: 1, text: "" } : null, score: 0 };
  const writes = open.filter((x) => /git\s+push|gh\s+(?:release|pr|issue)\b|semantic-release|changesets\/action|peter-evans\/create-pull-request|actions\/deploy-pages|npm\s+publish|git-auto-commit|action-gh-release|release-please|ghcr\.io|actions\/(?:github-script|labeler|stale)|codeql-action|gh-pages|pull-request-comment|JamesIves/.test(flows.get(x.file)));
  const names = [...new Set(loose.map((x) => x.text))];
  const who = flows.size === 1 ? "Your workflow does not" : open.length === flows.size ? `None of your ${flows.size} workflows` : `${open.length} of ${flows.size} workflows do${open.length === 1 ? "es" : ""} not`;
  const stops = [open.length ? `${who} ${flows.size > 1 && open.length === flows.size ? "says" : "say"} what the token may do, so a bad step may be able to push code.` : "", loose.length ? `${some(names, 3)} can be changed under you by whoever holds that account.` : ""].filter(Boolean).join(" ");
  return {
    ...base, state: open.length === flows.size ? "missing" : "partly", stops,
    how: `${open.length ? `Put permissions at the top of ${some(open.map((x) => baseOf(x.file)), 3)}.${writes.length ? ` The job in ${baseOf(writes[0].file)} that writes something needs a permissions block of its own that says what.` : ""}` : ""}${loose.length ? `${open.length ? " " : ""}Hold the actions in place with GitHub's lockfile (gh extension install github/gh-actions-lock, then gh actions-lock), or write the full commit after the @.` : ""}`,
    put: open.length ? { file: open[0].file, text: "permissions:\n  contents: read" } : { file: loose[0].file, text: `uses: ${loose[0].text.split("@")[0]}@<the release's full commit> # ${loose[0].text.split("@")[1]}` }, seen: good && open.length ? { file: good, line: 1, text: "" } : null, score: open.length === flows.size ? 30 : 20,
  };
}

/** Pointers to what other rules found about cookies and the database's own rules: said once there, named here. */
function pointers(c) {
  const { repo, found } = c;
  const out = [];
  const cookies = [...found].filter(([id]) => /^(?:cookie-open|session-cookie-plain)$/.test(id)).flatMap(([, l]) => l);
  const set = [...repo.code.files].find(([p, t]) => ours(p) && /httpOnly\s*:\s*true/i.test(t) && /cookie/i.test(t));
  if (cookies.length) out.push({ id: "cookies", title: "Sign-in cookies no script can read", state: set ? "partly" : "missing", stops: `A script on the page could take the session: see the finding at ${cookies[0].file}:${cookies[0].line}.`, cwe: ["CWE-1004", "CWE-614", "CWE-1275"], how: "Set httpOnly, secure and sameSite on that cookie.", put: null, seen: cookies[0], score: 10 });
  // (a session anybody can write by hand is not safe in a cookie no script reads)
  else if (set && !found.has("cookie-fixed")) out.push({ id: "cookies", title: "Sign-in cookies no script can read", state: "on", stops: "A script that gets onto a page cannot take the session.", cwe: ["CWE-1004", "CWE-614", "CWE-1275"], how: "Nothing to do.", put: null, seen: place(set[0], set[1], set[1].search(/httpOnly\s*:\s*true/i)), score: 0 });
  const rules = [...found].filter(([id]) => /^supabase-(?:table|policy|self|view|storage)|^firebase-(?!test-ended)/.test(id)).flatMap(([, l]) => l);
  const sql = [...repo.conf].find(([p, t]) => /\.sql$/.test(p) && ours(p) && /enable\s+row\s+level\s+security/i.test(t));
  const fire = [...repo.conf].find(([p, t]) => /\.rules$/.test(p) && ours(p) && /request\.auth/.test(t));
  const own = sql ?? fire;
  const name = sql || repo.paths.some((p) => /(?:^|\/)supabase\//.test(p)) ? "Supabase" : "Firebase";
  if (rules.length) out.push({ id: "database-rules", title: `${name} rules that say who may read what`, state: own ? "partly" : "missing", stops: `The browser talks to your database itself, so these rules are the only lock: see the finding at ${rules[0].file}:${rules[0].line}.`, cwe: ["CWE-862", "CWE-284"], how: "Fix that finding first.", put: null, seen: rules[0], score: 10 });
  else if (own) out.push({ id: "database-rules", title: `${name} rules that say who may read what`, state: "on", stops: "Somebody with your public key only gets the rows a rule lets them have.", cwe: ["CWE-862", "CWE-284"], how: "Nothing to do. A new table needs its own rules.", put: null, seen: place(own[0], own[1], own[1].search(sql ? /enable\s+row\s+level\s+security/i : /request\.auth/)), score: 0 });
  return out;
}

/** Whether somebody opens pages of this app in a browser: a framework's pages, a page file, or a server that answers with HTML. */
function hasPages(repo, stack) {
  if (["Next.js", "SvelteKit", "Nuxt", "Astro", "Remix", "React Router", "TanStack Start", "Gatsby", "Angular", "Create React App", "Vite", "WordPress"].includes(stack.framework)) return true;
  // files alone are a site when they are put somewhere, or when the first page is where a site has it
  if (!stack.framework && !stack.server) return (!!stack.host && !!startPage(repo, stack)) || repo.paths.some((p) => /^(?:(?:public|site|www|docs|static|web)\/)?index\.html$/.test(p));
  return [...repo.files].some(([p, t]) => ours(p) && p.startsWith(stack.root) && (/\.(?:html?|erb|ejs|hbs|twig|njk|j2|phtml|liquid)$/i.test(p) || (/\.php$/.test(p) && /<(?:html|body)\b/i.test(t)) || (!!stack.server && /\.(?:[cm]?[jt]sx?|py)$/.test(p) && /<!doctype html/i.test(t))));
}

/**
 * The shields of an app, the ones to put up first. `ctx`: { found, doors, locks } as check.mjs has them.
 * @param {object} repo  repo.mjs readRepo
 * @param {{ found?: Map<string, Place[]>, doors?: Door[], locks?: string[] }} [ctx]
 * @returns {Shield[]}
 */
export function shields(repo, ctx = {}) {
  const stack = stackOf(repo);
  const { by, counts } = pagesOf(repo, stack);
  const c = { repo, stack, by, found: ctx.found ?? new Map(), doors: ctx.doors ?? [], locks: ctx.locks ?? [], set: headersSet(repo, counts), pages: hasPages(repo, stack), inside: livesInside(repo, stack) };
  const order = { missing: 0, partly: 1, on: 2 };
  const csp = cspShield(c);
  c.taken = csp?.put?.file ?? null;
  return [csp, headersShield(c), limitShield(c), packagesShield(c), updatesShield(c), workflowShield(c), ...pointers(c)]
    .filter(Boolean)
    .map(({ id, title, state, stops, cwe, how, put, seen, score }) => ({ id, title, state, stops, cwe, how, put: put ? { file: oneLined(put.file), text: put.text } : null, seen: seen ?? null, score }))
    .sort((a, b) => b.score - a.score || order[a.state] - order[b.state]);
}

// ------------------------------------------------------------------------------------------------ a rule until the fix is live

const HOLDS = "It slows an attacker down and does not replace the fix: take it out once the fix is live.";
/** What an attack on each kind of hole has to carry in the address. `cf`: plain text once decoded; `re`: decoded or not. */
const CARRIES = {
  script: { cf: ["</script", "<script", "<!--"], re: String.raw`(?:<|%(?:25)*3c)(?:/|%(?:25)*2f|!|%(?:25)*21)?(?:script|--)`, what: "a script tag" },
  html: { cf: ["<"], re: String.raw`<|%(?:25)*3c`, what: "a < sign" },
  sql: { cf: ["union select", "union all select", "' or '", "' or 1", "'--", "' --", "';", "'||"], re: String.raw`union(?:\s|\+|%(?:25)*20)+(?:all(?:\s|\+|%(?:25)*20)+)?select|(?:\x27|%(?:25)*27)(?:\s|\+|%(?:25)*20)*(?:or(?:\s|\+|%(?:25)*20)|--|;|%(?:25)*3b|\|\|)`, what: "the marks of a changed query", soft: true },
  file: { cf: ["../", "..\\", "/etc/"], re: String.raw`\.\.(?:/|\\|%(?:25)*(?:2f|5c))|/etc/`, what: "../" },
  include: { cf: ["../", "..\\", "://", "/etc/"], re: String.raw`\.\.(?:/|\\|%(?:25)*(?:2f|5c))|(?::|%(?:25)*3a)(?:/|%(?:25)*2f){2}|/etc/`, what: "../ and other addresses" },
  command: { cf: [";", "|", "`", "$("], re: String.raw`;|\||\x60|\$\(|%(?:25)*(?:3b|7c|60|0a)|%(?:25)*24(?:\(|%(?:25)*28)`, what: "a shell's own signs", soft: true },
};
const KIND = { "script-json-visitor": "script", "html-visitor": "html", "sql-visitor": "sql", "file-visitor": "file", "include-visitor": "include", "command-visitor": "command", "html-passed": "html", "sql-passed": "sql", "sql-flow": "sql", "file-passed": "file", "file-flow": "file", "command-passed": "command", "command-flow": "command" };
/** Flaws in a package whose own advisory says what to refuse until it is upgraded. */
const MIDDLEWARE = { header: "x-middleware-subrequest", but: ["vercel", "netlify", "cloudflare"] };
const HELD = { "CVE-2025-29927": MIDDLEWARE, "GHSA-f82v-jwr5-mffw": MIDDLEWARE };

/** The address a place answers, as parts ("*" for what changes): from its route, its file, or the page that gives it the data. */
function addressOf(p) {
  const clean = (l) => (l && l.every((s) => /^(?:\*{1,2}|[\w.~@+-]+)$/.test(s)) ? l : null);
  if (p?.route?.startsWith("/")) return clean(p.route.split("/").filter((s) => s && !/^\(.*\)$/.test(s)).map((s) => (/^\[\[?\.\.\.|^\*\*$/.test(s) ? "**" : /^[:*[{<$]/.test(s) ? "*" : s)));
  for (const f of [p?.file, String(p?.from ?? "").replace(/:\d+$/, "")]) {
    if (!f) continue;
    const php = /^(?:(?:public|public_html|www|web|htdocs|src)\/)*(.+\.php)$/.exec(f);
    const l = php ? php[1].split("/") : apiParts(f) ?? fileRoute(f);
    if (l) return clean(l);
  }
  return null;
}

/** The names of the address's parameters a line or a file reads: `searchParams.get("q")`, `params.q`, `$_GET['q']`. */
function parametersOf(p, repo) {
  const out = new Set(p?.param ? [p.param] : []);
  const read = (t) => {
    for (const m of t.matchAll(/(?:searchParams\s*\.get(?:All)?\(\s*["'`]|\bquery\.get\(\s*["'`]|\$_(?:GET|REQUEST)\[\s*["']|request\.args(?:\.get\(|\[)\s*["'])([\w-]{1,40})|(?<![\w$])(?:searchParams|(?:req|request|ctx|c)\.query)\??\.([A-Za-z_]\w{0,39})(?!\w*\s*\()/g)) {
      const name = m[1] ?? m[2];
      if (!/^(?:get|getAll|has|set|toString|entries|keys|append|delete|forEach|then|size)$/.test(name)) out.add(name);
    }
    // const params = await searchParams; ... params.q
    const held = /(?:const|let)\s+(\w+)\s*=\s*await\s+(?:props\.)?searchParams\b/.exec(t)?.[1];
    if (held) for (const m of t.matchAll(new RegExp(`(?<![\\w$.])${held}\\??\\.([A-Za-z_]\\w{0,39})`, "g"))) out.add(m[1]);
    const apart = /(?:const|let)\s+\{([^}=]{1,300})\}\s*=\s*await\s+(?:props\.)?searchParams\b/.exec(t)?.[1];
    if (apart) for (const x of apart.split(",")) if (/^\s*\w/.test(x)) out.add(x.trim().split(/[\s:=]/)[0]);
  };
  read(String(p?.text ?? ""));
  if (!out.size && repo) for (const f of [p.file, String(p.from ?? "").replace(/:\d+$/, "")]) read(repo.files.get(f) ?? "");
  return [...out].slice(0, 4);
}

const FROM_ADDRESS = /\bsearchParams\b|\bquery_?(?:params|string)\b|\buseSearchParams\b|\b(?:req|request|ctx|c|r|event|this)\s*\??\.\s*(?:query|args|GET|params|url|URL|nextUrl|path|originalUrl|param)\b|(?<![\w$.])(?:query|url)\s*[,}][^;\n]{0,80}=\s*(?:req|request|ctx)\b|\bgetQuery\b|\$_(?:GET|REQUEST|SERVER)\b|\bparams\s*\[|\bQuery\s*\(|\b(?:Request|Query)Param\b|\bgetParameter\b|->(?:query|get|input)\s*\(/;
const FROM_BODY = /\b(?:req|request|ctx|c|r|event|context)\s*\??\.\s*(?:(?:req|request)\s*\.\s*)?(?:json|formData|parseBody|body|get_json|form|POST|raw|text)\b|\breadBody\b|\b@?RequestBody\b|\$_POST\b|php:\/\/input/;

/** Whether what is sent there comes in the body and nowhere in the address: a rule on the address would never see it. */
function onlyInBody(p, at, repo) {
  if (at.some((s) => s.startsWith("*"))) return false;
  const texts = [p.file, String(p.from ?? "").replace(/:\d+$/, "")].map((f) => repo?.files.get(f)).filter(Boolean);
  return texts.some((t) => FROM_BODY.test(t)) && !texts.some((t) => FROM_ADDRESS.test(t));
}

/**
 * A rule for the firewall in front of the app that holds a hole until its fix is live: { where, rule, note }, or null
 * for a kind of hole, a place or a host where a rule would only look like help.
 * @param {string} id  the rule that found it, or "upgrade" for a package's flaw
 * @param {Place & { param?: string, path?: string, header?: string, flaw?: string }} p  for "upgrade": `flaw` (a CVE or GHSA id), or the one `path` or `header` its flaw needs
 * @param {string | null} host  stackOf().host
 * @param {object} [repo]  with it, the parameters are read from the file the place is in
 * @returns {{ where: string, rule: string, note: string } | null}
 */
export function stopgap(id, p, host, repo = null) {
  const on = String(host ?? "").toLowerCase();
  // Vercel and nginx have rules of their own; any other site can stand behind Cloudflare
  const to = on === "vercel" ? "vercel" : on === "nginx" ? "nginx" : "cloudflare";
  if (id === "upgrade") {
    const flaw = { ...(HELD[p?.flaw] ?? {}), ...(p?.header ? { header: p.header } : {}), ...(p?.path ? { path: p.path } : {}) };
    if (flaw.but?.includes(on) || (!flaw.header && !flaw.path)) return null;
    if (flaw.header && !/^[\w-]+$/.test(flaw.header)) return null;
    const list_ = flaw.path ? addressOf({ route: flaw.path }) : null;
    if (flaw.path && !list_?.length) return null;
    return ruleFor(to, on, { path: list_, header: flaw.header ?? null, below: true }, `${flaw.header ? "No visitor's browser sends this header." : "Use it only if your app can do without this address for a while."} Upgrade the package as soon as you can.`);
  }
  // files that must never be asked for: the ones that hold keys
  if (/^(?:env-committed|docker-whole-folder|listing-on)$/.test(id)) return ruleFor(to, on, { files: true }, `Robots ask every site for these files, and this answers them with a no.${id === "env-committed" ? " It does nothing about the copy in git: replace the keys." : ""}`);
  if (id === "admin-open") {
    const at = addressOf(p);
    // a job on a clock comes from the host's own addresses, which nobody can write down
    if (!at?.length || at.some((s) => /^(?:cron|jobs?|webhooks?)$/i.test(s))) return null;
    return ruleFor(to, on, { path: at, below: true, only: "203.0.113.7" }, "Put your own address in place of 203.0.113.7 (search for: what is my IP). It locks out everybody else, colleagues too.");
  }
  const kind = KIND[id];
  const at = kind ? addressOf(p) : null;
  if (!at || onlyInBody(p, at, repo)) return null;
  const carries = CARRIES[kind];
  const params = to === "vercel" ? parametersOf(p, repo) : [];
  const blank = to === "vercel" && !params.length;
  return ruleFor(to, on, { path: at, carries, params: blank ? ["YOUR_PARAMETER"] : params }, `It refuses ${carries.what} in this page's address, and does not see what is sent in a form or as JSON.${carries.soft ? " It can stop an honest search too, so watch what it catches." : ""}${blank ? " Put the parameter's name from the address in place of YOUR_PARAMETER." : ""}`);
}

const quoted = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** One rule in the words of one firewall. `x`: { path, below, header, files, only, carries, params }. */
function ruleFor(to, on, x, says) {
  const parts = x.path ?? null;
  const flat = parts && !parts.some((s) => s.startsWith("*"));
  const address = parts ? `/${parts.join("/")}` : null;
  if (to === "cloudflare") {
    const both = [];
    if (parts) {
      const firstWild = parts.findIndex((s) => s.startsWith("*"));
      const start = `/${parts.slice(0, firstWild < 0 ? undefined : firstWild).join("/")}`;
      both.push(
        flat ? (x.below ? `starts_with(http.request.uri.path, ${quoted(address)})` : address === "/" ? `http.request.uri.path eq "/"` : `http.request.uri.path in {${quoted(address)} ${quoted(`${address}/`)}}`)
          : firstWild === parts.length - 1 && firstWild > 0 ? `starts_with(http.request.uri.path, ${quoted(`${start}/`)})` : `http.request.uri.path wildcard ${quoted(address.replace(/\*+/g, "*"))}`,
      );
    }
    if (x.header) both.push(`len(http.request.headers[${quoted(x.header)}]) > 0`);
    if (x.files) both.push(`(${["/.env", "/.git/", "/.aws/", "/.npmrc"].map((f) => `lower(http.request.uri.path) contains ${quoted(f)}`).join(" or ")})`);
    if (x.only) both.push(`not ip.src in {${x.only}}`);
    if (x.carries) {
      const fields = ["http.request.uri.query", ...(flat ? [] : ["http.request.uri.path"])];
      both.push(`(${fields.flatMap((f) => x.carries.cf.map((w) => `lower(url_decode(${f}, "r")) contains ${quoted(w)}`)).join(" or ")})`);
    }
    const front = on === "cloudflare" ? "It covers your own domain, not your workers.dev or pages.dev address." : "It works only when your domain runs through Cloudflare (the orange cloud).";
    return { where: "Cloudflare: Security rules, Create rule, Custom rules, Edit expression", rule: both.length === 1 ? both[0].replace(/^\((.*)\)$/s, "$1") : both.join(" and "), note: `${says} ${x.carries ? "Choose Managed Challenge first, and Block once you saw what it catches." : "Choose Block."} ${front} A Free plan has room for 5 rules. ${HOLDS}` };
  }
  if (to === "vercel") {
    const cond = (o) => `  --condition '${JSON.stringify(o).replace(/'/g, "\\u0027")}'`;
    const path = parts && { type: "path", ...(flat ? (x.below ? { op: "pre", value: address } : { op: "eq", value: address }) : { op: "re", value: `^${parts.map((s) => (s === "**" ? "/.*" : s === "*" ? "/[^/]+" : `/${s.replace(/[.+]/g, "\\$&")}`)).join("")}/?$` }) };
    let groups;
    if (x.files) groups = [[{ type: "path", op: "re", value: String.raw`/\.(?:env|git/|aws/|npmrc)` }]];
    else if (x.header) groups = [[...(path ? [path] : []), { type: "header", op: "ex", key: x.header }]];
    else if (x.only) groups = [[path, { type: "ip_address", op: "neq", value: x.only }]];
    else if (x.carries) groups = [...x.params.map((k) => [path, { type: "query", op: "re", key: k, value: x.carries.re }]), ...(flat ? [] : [[path, { type: "raw_path", op: "re", value: x.carries.re }]])];
    else groups = [[path]];
    return { where: "Vercel Firewall, from your terminal", rule: `npx vercel@latest firewall rules add "Until the fix is live" \\\n${groups.map((g) => g.map(cond).join(" \\\n")).join(" \\\n  --or \\\n")} \\\n  --action ${x.carries ? "challenge" : "deny"}\nnpx vercel@latest firewall publish`, note: `${says}${x.carries ? " A challenge makes the visitor's browser prove itself: change it to deny once you saw what it catches." : ""} A Hobby project has room for 3 rules. ${HOLDS}` };
  }
  // (in nginx's quotes a backslash that stands for itself is written twice)
  const tests = [];
  const letters = "abc";
  if (parts) tests.push(`$uri ~ "^${parts.map((s) => (s === "**" ? "/.*" : s === "*" ? "/[^/]+" : `/${s.replace(/[.+]/g, "\\$&")}`)).join("")}${x.below ? "(?:/|$)" : "/?$"}"`);
  if (x.header) tests.push(`$http_${x.header.toLowerCase().replace(/-/g, "_")}`);
  if (x.files) tests.push(String.raw`$uri ~* "/\.(?:env|git/|aws/|npmrc)"`);
  if (x.only) tests.push(`$remote_addr != "${x.only}"`);
  if (x.carries) tests.push(`${flat ? "$args" : "$request_uri"} ~* "${x.carries.re.replace(/\\\\/g, "\\\\\\\\")}"`);
  const rule = tests.length === 1 ? `if (${tests[0]}) { return 403; }` : `set $stop "";\n${tests.map((t, i) => `if (${t}) { set $stop "\${stop}${letters[i]}"; }`).join("\n")}\nif ($stop = "${letters.slice(0, tests.length)}") { return 403; }`;
  return { where: "nginx: inside the server { } block, before the locations", rule, note: `${says} Test it with nginx -t before you reload. ${HOLDS}` };
}
