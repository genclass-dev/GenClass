// The pages of a site without a bundler: plain .html files, and the templates a server renders them from (Django,
// Rails, Laravel, PHP, Express views, Jekyll, Hugo, a Shopify or WordPress theme, ...). A page and a template take the
// same thing, one script tag at the start of <head>, so they are one kind of project (detect.mjs, framework "html").
//
// Invariants:
// - Reads only. A folder that is another project (a package.json or a repository of its own), dependencies, build
//   output, caches, tests and mail or PDF templates are never looked into: a visitor's browser never opens those.
// - Below the folder itself pages count only when the folder is a site's or a project's own (looksLikeProject), so a
//   run in a folder that merely holds projects never touches theirs.

import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { documentTags, headStart } from "./html.mjs";
import { maxSource, readText } from "./text.mjs";

const HTML = /\.html?$/i;
/** A file the script tag goes into as text: a page, or a template a server renders one from. */
export const isPageFile = (file) => HTML.test(file) || TEMPLATE.test(file);
/** Templates that hold HTML as it is sent, so the tag can go in as text. (Razor reads `@` as code; Pug, Haml and Slim are not HTML.) */
const TEMPLATE = /\.(?:php|phtml|erb|ejs|hbs|handlebars|mustache|njk|liquid|twig|jinja2?|j2|jsp|gohtml|tmpl|eex|heex|ftl|edge|eta)$/i;

const SKIP = new Set([
  "node_modules", "bower_components", "vendor", "third_party", "dist", "build", "out", "target", "coverage", "tmp", "temp", "cache", "var", "storage", "log", "logs",
  "_site", "_build", "staticfiles", "venv", "env", "virtualenv", "site-packages", "__pycache__", "storybook-static", "wp-admin", "wp-includes",
  "test", "tests", "__tests__", "spec", "e2e", "fixtures", "example", "examples", "demo", "demos", "playwright-report", "test-results", "htmlcov",
]);
/** A path that names mail, PDF or print templates: what they render is no page in a browser. */
const NOT_A_PAGE = /(?:^|[\\/_.-])(?:e?mails?|mailers?|newsletters?|pdfs?|invoices?|receipts?)(?=[\\/_.-]|$)/i;
/** Folders a site's pages are usually in, when nothing else says that the folder above is a project. */
const SITE_DIRS = ["public", "src", "site", "www", "web", "website", "html", "static", "app", "docs", "htdocs", "public_html"];

/** Whether a path, relative to the project, is one of those; `emailTemplates` and `verifyEmail` count as words. */
export const isMail = (rel) => NOT_A_PAGE.test(rel.replace(/([a-z0-9])([A-Z])/g, "$1-$2"));

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const has = (dir, ...names) => names.some((n) => existsSync(join(dir, n)));
const names = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/**
 * What renders the pages of `dir`: `{ id, label }`, or null for plain files. `pkg` is its package.json. Only what is
 * plain to see: a file every project of that kind has.
 */
export function serverKind(dir, pkg = null) {
  const deps = { ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) };
  const kind = (id, label) => ({ id, label });
  if (has(dir, "wp-config.php", "wp-login.php", "wp-content")) return kind("wordpress", "WordPress");
  if (has(dir, "layout/theme.liquid")) return kind("shopify", "Shopify theme");
  if (/^\s*(?:\/\*)?[\s*]*Theme Name\s*:/im.test((readText(join(dir, "style.css")) ?? "").slice(0, 4000)) && has(dir, "functions.php", "index.php", "header.php")) return kind("wordpress-theme", "WordPress theme");
  if (has(dir, "manage.py")) return kind("django", "Django");
  if (has(dir, "config/application.rb")) return kind("rails", "Rails");
  if (has(dir, "artisan")) return kind("laravel", "Laravel");
  if (has(dir, "mix.exs")) return kind("phoenix", "Phoenix");
  if (has(dir, "hugo.toml", "hugo.yaml", "hugo.json") || (has(dir, "config.toml", "config.yaml") && has(dir, "layouts", "themes", "archetypes"))) return kind("hugo", "Hugo");
  if (has(dir, "_config.yml", "_config.yaml") && has(dir, "_layouts", "_posts", "_includes", "Gemfile", "index.md")) return kind("jekyll", "Jekyll");
  if ("@11ty/eleventy" in deps) return kind("eleventy", "Eleventy");
  for (const [dep, label] of [["express", "Express"], ["fastify", "Fastify"], ["koa", "Koa"], ["@hapi/hapi", "hapi"], ["hono", "Hono"], ["@adonisjs/core", "AdonisJS"]]) if (dep in deps) return kind("node", label);
  if (/\bflask\b/i.test(`${readText(join(dir, "requirements.txt")) ?? ""}${readText(join(dir, "pyproject.toml")) ?? ""}${readText(join(dir, "Pipfile")) ?? ""}`)) return kind("flask", "Flask");
  if (has(dir, "requirements.txt", "pyproject.toml", "app.py", "wsgi.py", "Pipfile")) return kind("python", "Python");
  if (has(dir, "composer.json") || names(dir).some((e) => e.isFile() && /\.php$/i.test(e.name))) return kind("php", "PHP");
  if (has(dir, "Gemfile")) return kind("ruby", "Ruby");
  if (has(dir, "go.mod")) return kind("go", "Go");
  if (has(dir, "pom.xml", "build.gradle", "build.gradle.kts")) return kind("java", "Java");
  if (names(dir).some((e) => e.isFile() && /\.(?:csproj|sln)$/i.test(e.name))) return kind("dotnet", "ASP.NET");
  return null;
}

/** Kinds told by a file no other folder has. The rest (a requirements.txt, a stray .php) may lie in a folder that holds projects. */
export const SURE_KINDS = new Set(["wordpress", "shopify", "wordpress-theme", "django", "rails", "laravel", "phoenix", "hugo", "jekyll"]);

/** Whether `dir` is a project's own folder, not one that merely holds projects. */
function looksLikeProject(dir, kind) {
  if (dir === resolve(homedir()) || dirname(dir) === dir) return false;
  return !!kind || has(dir, ".git", "package.json", "CNAME", ".htaccess", "netlify.toml", "vercel.json", "firebase.json", "wrangler.toml", "wrangler.jsonc", "wrangler.json", "Dockerfile");
}

/** Whether a file is a page of its own: a whole document; for a template only one that holds the <head> itself. */
function isPage(file, template) {
  if (statSync(file).size > maxSource(file)) return false;
  const text = readText(file);
  if (text === null || !/<(?:!doctype|html|head)\b/i.test(text)) return false;
  if (!template) return headStart(text) !== null;
  const t = documentTags(text);
  return !!t.head && !t.amp;
}

/** The .html pages in `dir` itself, in name order. */
export function htmlFiles(dir) {
  return names(dir)
    .filter((e) => e.isFile() && HTML.test(e.name))
    .map((e) => join(dir, e.name))
    .sort()
    .filter((f) => isPage(f, false));
}

/**
 * Every page of the site in `dir`: `{ files, below, kind }`. `files`: absolute paths, the folder's own pages first.
 * `more`: pages in the folders below were left out, because nothing says that they belong to this one.
 * `below`: the folder itself has no page, they are all in folders under it. `kind`: serverKind. `docs: false` leaves a
 * docs/ folder out (a library's documentation is not the app).
 */
export function sitePages(dir, pkg = null, { docs = true } = {}) {
  const root = resolve(dir);
  const kind = serverKind(root, pkg);
  // WordPress's own files, and themes and plugins it updates, are not the person's to edit
  if (kind?.id === "wordpress") return { files: [], below: true, kind };
  // beside a server, a page of mail or a printed one in the folder itself is no visitor's page either
  const own = htmlFiles(root).filter((f) => !kind || !isMail(basename(f)));
  const files = [...own];
  let from = [];
  // a page that merely lies in a folder (saved.html among other sites) says nothing about what is below it
  if (looksLikeProject(root, kind) || (own.some((f) => /^(?:index|home|default)\.html?$/i.test(basename(f))) && root !== resolve(homedir()))) from = [root];
  else if (own.length) {
    const more = names(root).some((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name.toLowerCase()) && htmlFiles(join(root, e.name)).length > 0);
    return { files, below: false, kind, more };
  }
  else if (root !== resolve(homedir()) && dirname(root) !== root) from = SITE_DIRS.map((d) => join(root, d)).filter((d) => isDir(d) && !has(d, ".git", "package.json"));
  let seen = 0;
  const walk = (at, depth) => {
    const list = names(at).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (at !== root && list.some((e) => ["package.json", ".git", "pyvenv.cfg", "wp-config.php", "wp-login.php", "wp-content"].includes(e.name))) return;
    for (const e of list) {
      if (++seen > 20_000) return;
      const p = join(at, e.name);
      const rel = relative(root, p);
      if (e.isDirectory()) {
        if (depth >= 8 || e.name.startsWith(".") || SKIP.has(e.name.toLowerCase()) || isMail(rel)) continue;
        // Hugo's public/ and resources/ are what it builds
        if (kind?.id === "hugo" && at === root && (e.name === "public" || e.name === "resources")) continue;
        // MkDocs writes the documentation it builds there
        if (at === root && e.name === "site" && has(root, "mkdocs.yml", "mkdocs.yaml")) continue;
        if (!docs && at === root && /^(?:docs?|website)$/i.test(e.name)) continue;
        walk(p, depth + 1);
      } else if (e.isFile()) {
        const template = TEMPLATE.test(e.name) || (!!kind && HTML.test(e.name));
        if (!template && !HTML.test(e.name)) continue;
        if (at === root && !template) continue; // htmlFiles has these
        if (own.includes(p)) continue;
        // a server's own error pages (public/404.html), and what it sends by mail or prints
        if (kind && (isMail(rel) || /^\d{3}\.html?$/i.test(e.name))) continue;
        if (isPage(p, template)) files.push(p);
      }
    }
  };
  for (const d of from) walk(d, 0);
  return { files, below: !own.length && files.length > 0, kind };
}

/** The page to name when one stands for all: the home page, or the layout the others are made from. */
export function mainPage(files, dir) {
  const rank = (f) => {
    const n = basename(f).toLowerCase();
    const at = /^index\./.test(n) ? 0 : /^(?:base|layout|default|app|application|theme|baseof|main|root|header|head)\b/.test(n) ? 1 : 2;
    return at * 100 + relative(dir, f).split(sep).length;
  };
  return [...files].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}
