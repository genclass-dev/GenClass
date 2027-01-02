#!/usr/bin/env node
// Fills a LOCAL collector (telemetry-worker under `wrangler dev`) with a test account, two apps, dashboard events and
// visits, so the iPhone app has something to show when it runs against it (see apps/ios/README.md, "Run against a
// local collector").
//
//   node apps/ios/dev/seed.mjs                      the account, the apps, their numbers and three finished visits
//   node apps/ios/dev/seed.mjs --live 10            the same, then two visitors stay on the site for 10 minutes
//   node apps/ios/dev/seed.mjs --again              adds another set of numbers to apps that already have theirs
//   node apps/ios/dev/seed.mjs --approve ABCD-EFGH  approves the sign-in code the app shows, as the test account
//
// Invariants:
// - It only talks to localhost or 127.0.0.1, over plain HTTP: it refuses every other address, so it can never write
//   to genclass.dev.
// - The account is a test account that exists only in the local database. Its password is the one the worker's own
//   tests use (telemetry-worker/test/account-helpers.ts PASSWORD); it is never a real person's.
// - Running it again reuses the account and the apps and adds their numbers only once (unless --again); it deletes
//   nothing.

import { randomBytes } from "node:crypto";

const args = process.argv.slice(2);
const host = (args.find((a) => /^https?:/.test(a)) ?? "http://localhost:8798").replace(/\/+$/, "");
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) {
  console.error("seed: only a local collector (http://localhost:<port>), not " + host);
  process.exit(2);
}
const after = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const liveMinutes = Math.min(Number(after("--live") ?? 0) || 0, 120);
const again = process.argv.includes("--again");
const approve = after("--approve");

const EMAIL = "ada@example.com";
const PASSWORD = "correct horse battery staple";
const RUNTIME = "0.3.0-beta.11";
const hex = (bytes) => randomBytes(bytes).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cookie = "";
async function call(method, path, body, headers = {}) {
  const res = await fetch(host + path, {
    method,
    headers: { origin: host, ...(cookie ? { cookie } : {}), ...(body !== undefined && !headers["content-type"] ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, res };
}

async function signIn() {
  for (const path of ["/api/auth/password/signup", "/api/auth/password/login"]) {
    const r = await call("POST", path, { email: EMAIL, password: PASSWORD });
    // signing up answers with the account, signing in only with `ok`
    if (r.status === 200 && r.json?.ok) {
      cookie = r.res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      return r.json.account ?? { email: EMAIL };
    }
  }
  throw new Error("seed: could not sign the test account in");
}

/** The test app by its name, made when missing; `fresh` says it was just made (and so has no test data yet). */
async function app(name) {
  const list = await call("GET", "/api/account/projects");
  const found = list.json?.projects?.find((p) => p.name === name);
  if (found) return { ...found, fresh: false };
  const made = await call("POST", "/api/account/projects", { name });
  if (made.status !== 201) throw new Error(`seed: could not create ${name}: ${made.status} ${made.text.slice(0, 200)}`);
  return { ...made.json.project, fresh: true };
}

// ---- dashboard events: one batch is one page load

function pageLoad(token, host_, route, problems = []) {
  let seq = 0;
  const events = [{ t: "session", seq: seq++, at: 0, runtime: RUNTIME, host: host_, route, mode: "guard", effectiveMode: "guard", model: "local", modelVersion: "2.0.0", device: { webgpu: true, cores: 8 }, visual: "on" }];
  events.push({ t: "interactions", seq: seq++, at: 50, route, start: true, entry: true, visit: hex(8), engagedMs: 4000 + Math.floor(Math.random() * 30000), scroll: [25, 50], exit: true, path: [route] });
  problems.forEach((p, i) => {
    const id = `d${i + 1}`;
    const at = 1000 * (i + 1);
    events.push({ t: "decision", seq: seq++, at, id, trigger: "delivery", route: p.route ?? route, fn: p.fn, model: "genclass-2", latencyMs: 30 + Math.floor(Math.random() * 60), diagnosis: p.kind, diagnosisConfidence: 0.95, action: p.fixed ? "discard" : "deliver", confidence: 0.95, tier: p.fixed ? "guard" : "passive", ran: p.fixed ? "discard" : "deliver", executed: true, acted: !!p.fixed, effectiveMode: "guard" });
    events.push({ t: "detect", seq: seq++, at: at + 1, decision: id, trigger: "delivery", diagnosis: p.kind, p: 0.95 });
    if (p.fixed) events.push({ t: "action", seq: seq++, at: at + 2, id: `a${i + 1}`, decision: id, action: "discard", tier: "guard", trigger: "delivery", outcome: "applied", reversible: true });
  });
  return { schema: "genclass-telemetry/1", sid: hex(12), sent: Date.now(), runtime: RUNTIME, model: "2.0.0", token, events };
}

async function send(batch) {
  const r = await call("POST", "/api/v1/events", JSON.stringify(batch), { "content-type": "text/plain" });
  if (r.status !== 202) throw new Error(`seed: events refused: ${r.status} ${r.text.slice(0, 200)}`);
}

// ---- visits: the recorder's own events, as the runtime sends them

const page = (title) => [
  [1, 0, 1, "html", {}],
  [2, 1, 1, "head", {}],
  [3, 1, 1, "body", {}],
  [4, 3, 1, "h1", {}],
  [5, 4, 3, title],
  [6, 3, 1, "input", { placeholder: "Search products", type: "search" }],
  [7, 3, 1, "a", { href: "/products/42" }],
  [8, 7, 3, "Trail jacket"],
  [9, 3, 1, "button", { id: "add" }],
  [10, 9, 3, "Add to cart"],
  [11, 3, 1, "a", { href: "/checkout" }],
  [12, 11, 3, "Checkout"],
  [13, 3, 1, "button", { id: "pay" }],
  [14, 13, 3, "Pay now"],
];
const meta = (route, dev) => ({ w: dev === "mobile" ? 390 : 1280, h: dev === "mobile" ? 844 : 800, url: `https://acme.test${route}`, route, dev, load: 1 });

async function chunk(token, rec, seq, events, o) {
  const q = new URLSearchParams({ t: token, r: rec, s: String(seq), z: "0", d: String(o.dur), n: String(o.pages), c: String(o.clicks), g: String(o.flags ?? 0), dev: o.dev, w: o.dev === "mobile" ? "390" : "1280", h: o.dev === "mobile" ? "844" : "800", u: o.entry, ...(o.ended ? { e: "1" } : {}) });
  const r = await call("POST", `/api/v1/watch?${q}`, JSON.stringify(events), { "content-type": "text/plain" });
  if (r.status !== 202) throw new Error(`seed: visit refused: ${r.status} ${r.text.slice(0, 200)}`);
}

/** Three finished visits: one that went wrong at the cart, one that bought, one that left at once. */
async function finishedVisits(token) {
  await chunk(
    token,
    hex(8),
    0,
    [
      ["S", 0, meta("/", "desktop"), page("Acme Store"), [0, 0]],
      ["T", 900, { n: 1, v: 0, r: "/", fcp: 640, lcp: 1180, ttfb: 120 }],
      ["C", 2400, 400, 180, 6],
      ["I", 3300, 6, "•••"],
      ["C", 5200, 300, 260, 7],
      ["U", 5600, "/products/42"],
      ["C", 9000, 320, 330, 9],
      ["C", 9300, 320, 330, 9],
      ["C", 9600, 320, 330, 9],
      ["F", 9700, "rage"],
      ["F", 11000, "error", { m: "TypeError: cart.items is undefined", s: "cart.js:41" }],
      ["F", 12000, "finding", { d: "duplicate", w: "POST /api/cart sent twice" }],
      ["X", 21000],
    ],
    { dur: 21000, pages: 2, clicks: 5, flags: 3, dev: "desktop", entry: "/", ended: true },
  );
  await chunk(
    token,
    hex(8),
    0,
    [
      ["S", 0, meta("/products/42", "mobile"), page("Trail jacket"), [0, 0]],
      ["T", 1100, { n: 1, v: 0, r: "/products/42", fcp: 900, lcp: 2300, ttfb: 210 }],
      ["C", 4000, 180, 330, 9],
      ["M", 4200, [["t", 10, "Added"]]],
      ["C", 8000, 180, 400, 11],
      ["U", 8300, "/checkout"],
      ["C", 15000, 180, 470, 13],
      ["M", 15300, [["t", 14, "Paid"]]],
      ["X", 64000],
    ],
    { dur: 64000, pages: 2, clicks: 3, dev: "mobile", entry: "/products/42", ended: true },
  );
  await chunk(token, hex(8), 0, [["S", 0, meta("/", "desktop"), page("Acme Store"), [0, 0]], ["X", 3000]], { dur: 3000, pages: 1, clicks: 0, dev: "desktop", entry: "/", ended: true });
}

/** Two visitors who stay: each gets a new step every 15 seconds, so they count as on the site now. */
async function liveVisits(token, minutes) {
  const visitors = [
    { rec: hex(8), dev: "desktop", entry: "/", seq: 0, t: 0, clicks: 0 },
    { rec: hex(8), dev: "mobile", entry: "/products/42", seq: 0, t: 0, clicks: 0 },
  ];
  const targets = [7, 9, 11, 13, 9, 6];
  const until = Date.now() + minutes * 60_000;
  console.log(`seed: two visitors on the site for ${minutes} min (Ctrl-C ends it; they drop off the live list 90 s later)`);
  for (let round = 0; Date.now() < until; round++) {
    for (const v of visitors) {
      const events = [];
      if (v.seq === 0) events.push(["S", 0, meta(v.entry, v.dev), page("Acme Store"), [0, 0]], ["T", 800, { n: 1, v: 0, r: v.entry, fcp: 700, lcp: 1500, ttfb: 140 }]);
      v.t += 15_000;
      const node = targets[(round + (v.dev === "mobile" ? 2 : 0)) % targets.length];
      events.push(["C", v.t - 9000, 300, 300, node]);
      v.clicks++;
      if (node === 6) events.push(["I", v.t - 8000, 6, "•••"]);
      if (node === 7) events.push(["U", v.t - 8500, "/products/42"]);
      if (node === 11) events.push(["U", v.t - 8500, "/checkout"]);
      if (node === 9) events.push(["M", v.t - 8800, [["t", 10, round % 2 ? "Add to cart" : "Added"]]]);
      if (node === 13 && round % 4 === 3) events.push(["F", v.t - 8000, "error", { m: "Payment failed: network error", s: "pay.js:12" }]);
      await chunk(token, v.rec, v.seq++, events, { dur: v.t, pages: 1 + Math.floor(v.clicks / 3), clicks: v.clicks, dev: v.dev, entry: v.entry });
    }
    await sleep(15_000);
  }
}

// ---- run

const account = await signIn();

if (approve) {
  const r = await call("POST", "/api/device/approve", { user_code: approve, approve: true });
  console.log(r.status === 200 ? `seed: approved ${approve} as ${account.email}` : `seed: could not approve ${approve}: ${r.status} ${r.text.slice(0, 200)}`);
  process.exit(r.status === 200 ? 0 : 1);
}

const shop = await app("Acme Store");
const docs = await app("Acme Docs");

const routes = ["/", "/search", "/products/:id", "/cart", "/checkout"];
const plan = [
  ...Array.from({ length: 9 }, (_, i) => ({ route: "/search", kind: "stale", fn: "search", fixed: i < 3 })),
  ...Array.from({ length: 5 }, () => ({ route: "/checkout", kind: "duplicate", fn: "placeOrder", fixed: true })),
  ...Array.from({ length: 3 }, () => ({ route: "/cart", kind: "failing", fn: "saveCart", fixed: false })),
  ...Array.from({ length: 2 }, () => ({ route: "/products/:id", kind: "slow", fn: "loadReviews", fixed: false })),
];
console.log(`seed: ${account.email} on ${host}`);
// an app gets its test data once, so running this again (for --live) does not pile up page loads; --again adds a set
if (shop.fresh || again) {
  for (let i = 0; i < 64; i++) {
    const p = plan[i];
    await send(pageLoad(shop.token, "acme.test", p ? p.route : routes[i % routes.length], p ? [p] : []));
  }
  await finishedVisits(shop.token);
  console.log(`seed: Acme Store ${shop.id}: 64 page loads, 19 problems (8 fixed live), 3 finished visits`);
} else console.log(`seed: Acme Store ${shop.id} already has its test data (--again adds another set)`);
if (docs.fresh || again) {
  for (let i = 0; i < 18; i++) await send(pageLoad(docs.token, "docs.acme.test", ["/", "/guide", "/api"][i % 3]));
  console.log(`seed: Acme Docs ${docs.id}: 18 page loads, no problems`);
} else console.log(`seed: Acme Docs ${docs.id} already has its test data`);

if (liveMinutes > 0) await liveVisits(shop.token, liveMinutes);
