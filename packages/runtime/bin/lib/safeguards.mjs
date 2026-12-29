// What every GenClass tool that sends requests to a site it does not run applies (docs/runtime/SCANNING.md): the
// government exclusion, the strain watch that stops a run early, and a small pacer for the tool's own requests (a
// budget per run, a concurrency cap, a gap between two starts on one host).
//
// Used by `scan` (scan.mjs), the genclass command's site facts (packages/cli/src/suggest/site.mjs), Cyber Safe in
// the collector (telemetry-worker/src/cyber-detect.ts) and the visual bench's public sites (bench/visual/corpus.mjs),
// so they agree on what they refuse. The MCP server carries a generated copy of the government rule and of
// isPrivateHost (packages/mcp/src/government.ts, written by `npm run sync -w @genclass/mcp`).
//
// The government rule has a twin in the private genclass-site repository: scan-worker/src/government.ts
// (governmentHost), used by the hosted page check and the site check. Keep the two in step: the same rule, the same
// curated list, and the same refused/passed table in both tests (here test/install/government-table.ts, run by
// test/install/safeguards.test.ts and packages/mcp/test/government.test.ts; there scan-worker/test/government.test.ts).
//
// Invariants:
// - No Node APIs and no imports: the collector (a Cloudflare Worker) imports this file too.
// - Pure functions, except the pacer, whose clock and timer are passed in.
// - Nothing here sends a request or throws on bad input: an address that cannot be read is not a government one (the
//   caller refuses it for its own reasons).

/** What a run that stopped on the site's strain says. */
export const STOP_MESSAGE = "Stopped early: the site started to slow down or asked us to wait.";
/** How a skipped request to a government host is counted. */
export const SKIPPED_GOV = "skipped: government site";

// government:start (copied as it is into packages/mcp/src/government.ts by `npm run sync -w @genclass/mcp`)

/** The refusal, in the words every tool prints. */
export const GOV_MESSAGE = "GenClass does not check government websites.";

/** Top-level domains that only governments and treaty bodies use. */
const GOV_TLDS = new Set(["gov", "mil", "int"]);
/** A government label right before any two-letter country code: gov.uk, gouv.fr, gob.mx, govt.nz, mil.br. */
const GOV_SECOND = new Set(["gov", "gouv", "gob", "govt", "mil"]);
/**
 * The short labels count only before the country codes whose governments use them, so an ordinary name under an open
 * country domain passes (shop.go.co, go.io, gc.ai, app.gv.me).
 */
const SHORT_GOV = {
  go: new Set(["jp", "kr", "th", "id", "ke", "tz", "ug", "cr", "ci"]),
  gv: new Set(["at", "ao"]),
  gc: new Set(["ca"]),
};
/** Canada's provinces and territories: gov.<pp>.ca and gouv.<pp>.ca are their governments' namespaces (Yukon: yk and yt). */
const CA_PROVINCES = new Set(["ab", "bc", "mb", "nb", "nl", "ns", "nt", "nu", "on", "pe", "qc", "sk", "yk", "yt"]);
/** US states, DC and the territories: <label>.<st>.us is a locality namespace (state.tx.us, ci.seattle.wa.us). */
const US_STATES = new Set(
  "al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc as gu mp pr vi".split(" "),
);

/**
 * Domains clearly run by a government that the rules above do not catch. A host is refused when it is one of these or
 * ends with "." and one of these. Add one per line, with its group; never a name a business could also hold.
 */
export const GOV_DOMAINS = [
  // the Government of Canada, Parliament, Elections Canada and the Supreme Court
  "canada.ca",
  "gc.ca",
  "parl.ca",
  "ourcommons.ca",
  "sencanada.ca",
  "elections.ca",
  "scc-csc.ca",
  // provinces and territories under their own names (gov.<pp>.ca and gouv.qc.ca are caught by the rule above)
  "ontario.ca",
  "ola.org",
  "alberta.ca",
  "quebec.ca",
  "assnat.qc.ca",
  "saskatchewan.ca",
  "manitoba.ca",
  "novascotia.ca",
  "gnb.ca",
  "princeedwardisland.ca",
  "yukon.ca",
  // the largest Canadian cities and regions
  "toronto.ca",
  "montreal.ca",
  "ville.montreal.qc.ca",
  "vancouver.ca",
  "calgary.ca",
  "edmonton.ca",
  "ottawa.ca",
  "winnipeg.ca",
  "mississauga.ca",
  "brampton.ca",
  "hamilton.ca",
  "ville.quebec.qc.ca",
  "surrey.ca",
  "halifax.ca",
  "laval.ca",
  "gatineau.ca",
  "regina.ca",
  "saskatoon.ca",
  "victoria.ca",
  "kitchener.ca",
  "waterloo.ca",
  "regionofwaterloo.ca",
  "london.ca",
  "markham.ca",
  "vaughan.ca",
  "burnaby.ca",
  "richmond.ca",
  "oakville.ca",
  "citywindsor.ca",
  "longueuil.quebec",
  // Canadian police services
  "tps.ca",
  "opp.ca",
  "vpd.ca",
  "spvm.qc.ca",
  // elsewhere
  "europa.eu",
  "police.uk",
  "nhs.uk",
  "parliament.uk",
  "bund.de",
  "admin.ch",
  "nic.in",
];

/**
 * A host name as the checks compare it: lower case, without a trailing dot, an international name in its ASCII form
 * (through the URL parser). Takes a host or a whole address; "" when it cannot be read.
 * @param {unknown} input
 * @returns {string}
 */
export function normaliseHost(input) {
  const s = String(input ?? "").trim();
  if (!s) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`);
    return u.hostname.toLowerCase().replace(/\.+$/, "").replace(/^\[|\]$/g, "");
  } catch {
    return "";
  }
}

/**
 * Whether a host (or the host of an address) is a government's: a government top-level domain, a government label
 * before a country code, a Canadian provincial or a US locality namespace (or fed.us), gov.scot or gov.wales, or a
 * name on GOV_DOMAINS. An ordinary .ca, .com or .org name never is, whatever words it holds (gov-tech.com,
 * government.ca).
 * @param {unknown} input  a host name or an address
 * @returns {boolean}
 */
export function isGovernmentHost(input) {
  const h = normaliseHost(input);
  if (!h || h.includes(":") || /^[\d.]+$/.test(h)) return false;
  const l = h.split(".");
  const n = l.length;
  const last = l[n - 1];
  const second = n >= 2 ? l[n - 2] : "";
  if (GOV_TLDS.has(last)) return true;
  if (second && /^[a-z]{2}$/.test(last) && (GOV_SECOND.has(second) || (Object.hasOwn(SHORT_GOV, second) && SHORT_GOV[second].has(last)))) return true;
  if (n >= 3 && last === "ca" && CA_PROVINCES.has(second) && (l[n - 3] === "gov" || l[n - 3] === "gouv")) return true;
  if (last === "us" && (second === "fed" || (n >= 3 && US_STATES.has(second)))) return true;
  if (second === "gov" && (last === "scot" || last === "wales")) return true;
  return GOV_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

/**
 * A loopback, private or link-local address, or a name only this network knows (localhost, *.localhost, *.local,
 * *.internal, *.test, a single label): a site on this machine or its network, which the person runs. The scan never
 * sends one to the hosted check, and a tool applies no strain stop and no gap to one (its request budget stays).
 * Takes a host or a whole address; "" (nothing readable) is not one.
 * @param {unknown} input
 * @returns {boolean}
 */
export function isPrivateHost(input) {
  const h = normaliseHost(input);
  // nothing readable is no host at all, not this machine
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".test") || (!h.includes(".") && !h.includes(":"))) return true;
  if (/^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (h.includes(":") && (h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:"))) return true;
  return false;
}

// government:end

/** When a site shows strain: a response more than `slowFactor` times the first one and over `slowMs`, or `timeouts` in a row. */
export const STRAIN = { slowFactor: 3, slowMs: 5000, timeouts: 2 };

/**
 * Watches one site's answers to a run's own requests and says when to stop: an HTTP 429 or 503, a Retry-After header,
 * two timeouts in a row, or an answer much slower than the first one. Once stopped it stays stopped.
 * `record` takes `{ status, retryAfter, ms, timedOut, doc }` and returns whether the run should stop; `ms` is the time
 * to the answer's headers (never its body). The first one is the baseline: the first answer that is not a redirect
 * (3xx) and not marked `doc: false` (a tool marks its side requests so, and the home page's answer sets it). `reason`
 * is "busy" (429 or 503), "wait" (Retry-After), "timeouts" or "slow".
 * @param {{ slowFactor: number, slowMs: number, timeouts: number }} [o]
 */
export function strainWatch(o = STRAIN) {
  let first = null;
  let timeouts = 0;
  let reason = null;
  return {
    get stopped() {
      return reason !== null;
    },
    get reason() {
      return reason;
    },
    /** @param {{ status?: number | null, retryAfter?: string | null, ms?: number | null, timedOut?: boolean, doc?: boolean }} a */
    record(a) {
      if (reason) return true;
      if (a && a.timedOut) {
        timeouts++;
        if (timeouts >= o.timeouts) reason = "timeouts";
        return reason !== null;
      }
      timeouts = 0;
      const status = Number(a?.status);
      if (status === 429 || status === 503) reason = "busy";
      else if (a?.retryAfter) reason = "wait";
      else if (typeof a?.ms === "number" && Number.isFinite(a.ms) && a.ms >= 0) {
        if (first !== null) {
          if (a.ms > o.slowFactor * first && a.ms > o.slowMs) reason = "slow";
        } else if (a.doc !== false && !(status >= 300 && status < 400)) first = a.ms;
      }
      return reason !== null;
    },
  };
}

/**
 * A run's own requests to the sites it reads: `take()` spends one of `budget` (false when it is spent); `turn(host)`
 * waits until a request to that host may start, at least `gapMs` after the last start there (a start is reserved before
 * the wait, so requests running at once still keep the gap). `now()` and `wait(ms)` are passed in.
 * @param {{ budget: number, gapMs: number, now: () => number, wait: (ms: number) => Promise<unknown> }} o
 */
export function pacer(o) {
  const last = new Map();
  let used = 0;
  return {
    get used() {
      return used;
    },
    take() {
      if (used >= o.budget) return false;
      used++;
      return true;
    },
    async turn(host) {
      const t = o.now();
      const prev = last.get(host);
      const at = prev === undefined ? t : Math.max(t, prev + o.gapMs);
      last.set(host, at);
      if (at > t) await o.wait(at - t);
    },
  };
}

/**
 * At most `limit` tasks at once: `run(fn)` starts `fn` when a slot is free (in the order asked) and settles as it does.
 * @param {number} limit
 * @returns {<R>(fn: () => Promise<R>) => Promise<R>}
 */
export function limiter(limit) {
  const max = Math.max(1, Math.floor(limit) || 1);
  const queue = [];
  let active = 0;
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const job = queue.shift();
    Promise.resolve()
      .then(job.fn)
      .then(job.ok, job.ko)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn) =>
    new Promise((ok, ko) => {
      queue.push({ fn, ok, ko });
      next();
    });
}

/**
 * A whole number from a flag or a setting, within [min, max]; `fallback` when it is missing or not a number.
 * @param {unknown} v
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
export function boundedInt(v, fallback, min, max) {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
