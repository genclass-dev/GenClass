// Headless Chromium runner: one browser per worker process and one page, loaded anew for every run and replaced every
// N runs. Loading was most of a run's time: a page that stays keeps its renderer, and scripts the browser may keep are
// neither sent nor compiled again. What a run leaves behind (storage, cookies) the world clears before the next one starts.
// Apps are served from memory at https://app.example.com/ (a secure context with no port in any URL; every other host fails
// DNS): by a server on this machine with a certificate made for it at the first start, or through request interception
// where there is no openssl (the same runs, slower). The run's config and the world are the first two scripts of the page.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { RunConfig, RunResult } from "../shared/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DIST = join(HERE, "..");
let WORLD: string | null = null;
function world(): string {
  if (!WORLD) WORLD = readFileSync(join(DIST, "world.js"), "utf8");
  return WORLD;
}
const versions = new Map<string, string>();
/** A name for a file's content, as it was when this process first read it. */
function versionOf(f: string): string {
  let v = versions.get(f);
  if (v === undefined) versions.set(f, (v = existsSync(f) ? statSync(f).mtimeMs.toString(36).replace(".", "") : "0"));
  return v;
}
const WORLD_V = versionOf(join(DIST, "world.js"));

/** Every app is served from this origin (secure context, no port); no request leaves the machine. */
export const ORIGIN = "https://app.example.com";
/** A certificate for it, made once per build; nobody but this browser, told to ignore certificate errors, ever sees it. */
function certificate(): { key: Buffer; cert: Buffer } | null {
  const dir = join(DIST, "cert");
  try {
    if (!existsSync(dir)) {
      mkdirSync(DIST, { recursive: true });
      const tmp = mkdtempSync(join(DIST, "cert-"));
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(tmp, "key.pem"), "-out", join(tmp, "cert.pem"), "-days", "3650", "-subj", "/CN=app.example.com", "-addext", "subjectAltName=DNS:app.example.com"], { stdio: "ignore" });
      try {
        renameSync(tmp, dir);
      } catch {
        /* another worker was first */
      }
    }
    return { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) };
  } catch {
    return null;
  }
}
const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", json: "application/json", svg: "image/svg+xml", png: "image/png", ico: "image/x-icon" };
const fileCache = new Map<string, Buffer | null>();
function appFile(app: string, path: string, apps = join(DIST, "apps")): { body: Buffer; type: string } | null {
  const clean = path.replace(/\?.*$/, "").replace(/\.\.+/g, "");
  let f = join(apps, app, clean === "/" ? "index.html" : clean);
  let body = fileCache.get(f);
  if (body === undefined) {
    body = existsSync(f) && !f.endsWith("/") ? readFileSync(f) : null;
    fileCache.set(f, body);
  }
  if (!body) {
    // SPA fallback: any unknown path is the app's index.html
    f = join(apps, app, "index.html");
    body = fileCache.get(f) ?? (existsSync(f) ? readFileSync(f) : null);
    if (body) fileCache.set(f, body);
  }
  if (!body) return null;
  const ext = f.split(".").pop() ?? "";
  return { body, type: TYPES[ext] ?? "application/octet-stream" };
}

export class Runner {
  private browser: Browser | null = null;
  private ctx: BrowserContext | null = null;
  private page: Page | null = null;
  private errors: string[] = [];
  /** The run under way: what the page's requests and questions are about. */
  private now: { cfg: RunConfig; apps?: string; decide?: (req: string) => Promise<string> } | null = null;
  private runs = 0;
  totalRuns = 0;
  realMs = 0;
  /** Time split (ms): page creation, navigation + app load, in-page session, close. */
  phases = { page: 0, load: 0, session: 0, close: 0 };
  private server: Server | null = null;

  /** What the page asks for. `keep`: the address names the content, so the browser need not ask again. */
  private answer(path: string): { status: number; body: Buffer | string; type: string; keep?: boolean } {
    const { cfg, apps = join(DIST, "apps") } = this.now!;
    if (path === `/__${WORLD_V}/world.js`) return { status: 200, body: world(), type: TYPES.js!, keep: true };
    const bundle = `/__${cfg.app}-${versionOf(join(apps, cfg.app, "bundle.js"))}/bundle.js`;
    const f = appFile(cfg.app, path === bundle ? "/bundle.js" : path, apps);
    if (!f) return { status: 404, body: "not found", type: "text/plain" };
    if (f.type !== TYPES.html) return { status: 200, ...f, ...(path === bundle ? { keep: true } : {}) };
    // "</" would end the script early
    const first = `<script>window.__RW_CFG=${JSON.stringify(cfg).replace(/<\//g, "<\\/")}</script><script src="/__${WORLD_V}/world.js"></script>`;
    return { status: 200, type: f.type, body: f.body.toString("utf8").replace(/<head[^>]*>/i, (h) => h + first).replace('src="/bundle.js"', `src="${bundle}"`) };
  }

  async start(): Promise<void> {
    const pem = certificate();
    if (pem) {
      const server = createServer(pem, (q, r) => {
        const a = this.answer(new URL(q.url ?? "/", ORIGIN).pathname);
        r.writeHead(a.status, { "content-type": a.type, "cache-control": a.keep ? "public, max-age=31536000, immutable" : "no-store" }).end(a.body);
      });
      await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
      server.unref();
      this.server = server;
    }
    const here = this.server ? `MAP app.example.com:443 127.0.0.1:${(this.server.address() as AddressInfo).port} , ` : "";
    this.browser = await chromium.launch({
      headless: true,
      // every host except *.localhost fails to resolve: images/fonts an app links to never load on real time
      args: [`--host-resolver-rules=${here}MAP * ~NOTFOUND , EXCLUDE *.localhost , EXCLUDE localhost , EXCLUDE 127.0.0.1`, "--ignore-certificate-errors", "--disable-gpu", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-dev-shm-usage", "--js-flags=--max-old-space-size=1024"],
    });
  }

  private async fresh(): Promise<Page> {
    if (this.page && this.runs < 60) return this.page;
    await this.drop();
    this.ctx = await this.browser!.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", reducedMotion: "reduce", serviceWorkers: "block", javaScriptEnabled: true });
    this.runs = 0;
    const page = await this.ctx.newPage();
    page.on("pageerror", (e) => this.errors.length < 5 && this.errors.push(String(e?.message ?? e).slice(0, 300)));
    page.on("crash", () => this.errors.push("page crashed"));
    await page.exposeFunction("__rwDecide", (req: string) => this.now!.decide!(req));
    if (!this.server)
      await page.route(`${ORIGIN}/**`, (route) => {
        const a = this.answer(new URL(route.request().url()).pathname);
        return route.fulfill({ status: a.status, body: a.body, contentType: a.type });
      });
    this.page = page;
    return page;
  }

  /** Closes the page with its context. A hung renderer can make that wait forever: it is left behind after 10 s. */
  private async drop(): Promise<void> {
    const c = this.ctx;
    this.ctx = this.page = null;
    if (c) await Promise.race([c.close().catch(() => undefined), new Promise((r) => setTimeout(r, 10000).unref())]);
  }

  /** `apps`: serve these built apps (another build of the library); `decide`: the model of a visit with a remote one. */
  async run(cfg: RunConfig, timeoutMs = 180000, o: { apps?: string; decide?: (req: string) => Promise<string> } = {}): Promise<RunResult> {
    if (!this.browser) await this.start();
    if (!appFile(cfg.app, "/", o.apps)) throw new Error(`${cfg.app} is not built: node build.mjs ${cfg.app}`);
    const t0 = Date.now();
    this.now = { cfg, ...o };
    this.errors = [];
    const { errors } = this;
    let t1 = t0;
    let t2 = t0;
    try {
      const page = await this.fresh();
      this.runs++;
      t1 = t2 = Date.now();
      this.phases.page += t1 - t0;
      await page.goto(`${ORIGIN}/`, { waitUntil: "load", timeout: 60000 });
      t2 = Date.now();
      this.phases.load += t2 - t1;
      let timer: NodeJS.Timeout | undefined;
      const json = await Promise.race([
        page.evaluate(() => (window as unknown as { __RW: { start(): Promise<string> } }).__RW.start()),
        new Promise<string>((_, rej) => (timer = setTimeout(() => rej(new Error(`run timeout ${timeoutMs} ms`)), timeoutMs))),
      ]).finally(() => clearTimeout(timer));
      this.phases.session += Date.now() - t2;
      const res = JSON.parse(json) as RunResult;
      if (errors.length) res.internalErrors.push(...errors.map((e) => `pageerror: ${e}`));
      return res;
    } catch (e) {
      const t4 = Date.now();
      await this.drop();
      this.phases.close += Date.now() - t4;
      return { runId: cfg.runId, ok: false, error: String((e as Error)?.message ?? e).slice(0, 500), tStop: cfg.tStop, tasks: 0, realMs: Date.now() - t0, decisions: [], snapshots: [], initial: { t: 0 }, net: [], server: { collections: {}, docs: {}, counters: {} }, errorEpisodes: [], uncaught: [], userOps: [], stepsRun: 0, stepsSkipped: 0, internalErrors: errors, wsMessages: 0 };
    } finally {
      this.totalRuns++;
      this.realMs += Date.now() - t0;
    }
  }

  async close(): Promise<void> {
    await this.drop();
    this.server?.close();
    this.server?.closeAllConnections();
    await this.browser?.close().catch(() => undefined);
  }
}
