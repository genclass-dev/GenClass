// Why an installed app's dashboard is still empty: a look at the live site itself. GenClass sends nothing from
// localhost, so an app waits until its site is published with GenClass in it, and until now the command could only say
// "deploy, then open your site once" to someone who believed they had. This reads the site's home page and the scripts
// it names, and says which it is: not there yet, there with another app's key, kept from sending by the site's own
// Content-Security-Policy, or there and only waiting for a visit.
//
// Invariants:
// - Only for an app of the account that never sent anything, and only at the address the person gave (--url, the
//   setup's question, the last `genclass suggest`), or named the app after.
// - A few GET requests to that site and to nothing else: the page, then at most MAX_SCRIPTS of the scripts it names on
//   its own domain, READERS at a time, each cut at MAX_BYTES and TIMEOUT_MS. A script from elsewhere counts by its
//   address only. Never a private address, never a government site (safeguards.mjs).
// - "Not found" is what was read, not a proof: a page can load GenClass from a script that is not in its HTML. The
//   sentence says so.
// - Never throws and never fails a command: a site that does not answer is one more thing to say.

import { isGovernmentHost, isPrivateHost } from "../../runtime/bin/lib/safeguards.mjs";
import { clean } from "./tui.mjs";

const MAX_SCRIPTS = 30;
const READERS = 6;
const MAX_BYTES = 6_000_000;
const TIMEOUT_MS = 8000;
const KEY = /\bgc_[A-Za-z0-9]{22}\b/g;
const RUNTIME = /@genclass\/runtime|GENCLASS_CONFIG|genclass\.dev\/api\/v1/;

/** An address as typed or as an app's name ("shop.com", "https://shop.com/") as a URL, or null when it is not a public site's. */
export function publicUrl(v) {
  const s = String(v ?? "").trim();
  if (!s || /\s/.test(s)) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (!/\.[a-z][a-z0-9-]+$/i.test(u.hostname) || isPrivateHost(u.hostname) || isGovernmentHost(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

/** The live site's address, as far as this machine knows it: given now, given before, the app's name. */
export const siteOf = (state, url = null) => publicUrl(url) ?? publicUrl(state.app?.site) ?? publicUrl(state.app?.name);

const domain = (host) => host.split(".").slice(-2).join(".");

async function read(url, fetchFn) {
  const r = await fetchFn(url, { headers: { "user-agent": "genclass-cli", accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) return { status: r.status, text: "", url: r.url || String(url), headers: r.headers };
  return { status: r.status, text: (await r.text()).slice(0, MAX_BYTES), url: r.url || String(url), headers: r.headers };
}

/** Whether a page's policy lets it send to GenClass. No policy, or one without a rule for requests, does. */
export function mayConnect(policy, host = "genclass.dev") {
  return String(policy ?? "")
    .split(",")
    .every((one) => {
      const rules = new Map(one.split(";").map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k.toLowerCase(), v.map((x) => x.toLowerCase())]));
      const list = rules.get("connect-src") ?? rules.get("default-src");
      return !list || list.some((x) => x === "*" || x === "https:" || x.replace(/^https:\/\//, "").replace(/[/:].*$/, "") === host);
    });
}

/**
 * Reads a live site and says whether GenClass is on it.
 * @param {URL} site
 * @param {string | null} token the app's key
 * @returns {Promise<{ found: "here" | "other" | "nokey" | "blocked" | "none" | "unreachable", site: string, scripts: number, status: number | null }>}
 */
export async function lookAtSite(site, token, deps = {}) {
  const fetchFn = deps.fetchFn ?? fetch;
  const say = (found, scripts = 0, status = null) => ({ found, site: site.host + (site.pathname === "/" ? "" : site.pathname), scripts, status });
  let page;
  try {
    page = await read(site, fetchFn);
  } catch {
    return say("unreachable");
  }
  if (!page.text) return say("unreachable", 0, page.status);
  const seen = [page.text];
  const base = new URL(page.url);
  const urls = new Set();
  for (const m of page.text.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi)) {
    try {
      const u = new URL(m[1].replaceAll("&amp;", "&"), base);
      if (/^https?:$/.test(u.protocol) && /\.m?js$/i.test(u.pathname) && domain(u.hostname) === domain(base.hostname)) urls.add(u.href);
    } catch {
      /* not an address */
    }
  }
  const list = [...urls].slice(0, MAX_SCRIPTS);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(READERS, list.length) }, async () => {
      while (i < list.length) {
        try {
          seen.push((await read(list[i++], fetchFn)).text);
        } catch {
          /* one script less to look in */
        }
      }
    }),
  );
  const all = seen.join("\n");
  const keys = new Set(all.match(KEY) ?? []);
  if (token && keys.has(token)) return say(mayConnect(page.headers?.get?.("content-security-policy")) ? "here" : "blocked", list.length, page.status);
  if (keys.size) return say("other", list.length, page.status);
  return say(RUNTIME.test(all) ? "nokey" : "none", list.length, page.status);
}

/** What it means and what to do, in a sentence or two. `r`: lookAtSite's answer. */
export function siteWords(r) {
  const at = clean(r.site, 80);
  return {
    here: `GenClass is on ${at} with this app's key. Nothing has arrived yet: open the site once in a normal browser window (an ad blocker can stop it).`,
    blocked: `GenClass is on ${at}, but the site's own Content-Security-Policy stops it from sending. Add https://genclass.dev to connect-src and publish again.`,
    other: `GenClass is on ${at} with another app's key, so its visits go to that app. Run npx genclass apps to see your apps.`,
    nokey: `GenClass is on ${at} without an app's key, so nothing reaches your account. Run npx genclass connect, then publish again.`,
    none: `I did not find GenClass on ${at} (that page and ${r.scripts} of its scripts). It is in your code here, so the published version is most likely older: publish it, then open the site once. On other pages only? Give one of them: npx genclass status --url <address>`,
    unreachable: `I could not open ${at}${r.status ? ` (it answered ${r.status})` : ""}. Is that the live address? Give another one: npx genclass status --url <address>`,
  }[r.found];
}
