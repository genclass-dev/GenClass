// GenClass does not check government websites: the rule genclass_scan refuses one by (src/scan.ts runScan), before
// anything runs, and the test of a site on this machine or its network (isPrivateHost), which says when a runtime
// without the scan's safeguards may still run. Generated: a copy of packages/runtime/bin/lib/safeguards.mjs (between
// its government:start and government:end markers) written by `npm run sync -w @genclass/mcp`
// (test/manifests.test.ts). Do not edit it here; change the rule there and sync. test/government.test.ts runs the
// runtime's refused/passed table against this copy.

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
const SHORT_GOV: Record<string, Set<string>> = {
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
export const GOV_DOMAINS: string[] = [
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
export function normaliseHost(input: unknown): string {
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
export function isGovernmentHost(input: unknown): boolean {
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
export function isPrivateHost(input: unknown): boolean {
  const h = normaliseHost(input);
  // nothing readable is no host at all, not this machine
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".test") || (!h.includes(".") && !h.includes(":"))) return true;
  if (/^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (h.includes(":") && (h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:"))) return true;
  return false;
}
