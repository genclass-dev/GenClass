// Which hosts get a `traceparent` header on the app's outgoing requests (the `propagateTo` option).
//
// Invariants:
// - By default only private names: a trace id never leaves the app's own network unless the app lists a host.
// - A rule that throws (a pattern of the app's) counts as no match.

/** A host rule: an exact name, `*.example.com` for its subdomains, `"private"` for the default set, or a pattern. */
export type HostRule = string | RegExp;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** A host name in lower case without brackets, port or trailing dot. */
export function hostName(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 ? h.slice(1, end) : h.slice(1);
  }
  // one colon: a port; more: a bare IPv6 address
  const colon = h.indexOf(":");
  if (colon >= 0 && h.indexOf(":", colon + 1) < 0) h = h.slice(0, colon);
  return h.endsWith(".") ? h.slice(0, -1) : h;
}

/**
 * A name that only resolves inside the app's own network: localhost, the loopback and private IP ranges
 * (127/8, 10/8, 172.16/12, 192.168/16, ::1, fc00::/7), a single-label name (`redis`, `api`), and names under
 * `.localhost`, `.internal`, `.local` and `.svc`.
 */
export function isPrivateHost(host: string): boolean {
  const h = hostName(host);
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  const ip = IPV4.exec(h);
  if (ip) {
    const a = Number(ip[1]);
    const b = Number(ip[2]);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (h.includes(":")) return h === "::1" || /^f[cd][0-9a-f]{0,2}:/.test(h);
  if (!h.includes(".")) return /^[a-z0-9_-]+$/.test(h);
  return h.endsWith(".internal") || h.endsWith(".local") || h.endsWith(".svc");
}

/**
 * The test for the `propagateTo` option. Without rules: private names only. With rules: a host that matches any of
 * them; an empty list matches nothing. Answers are remembered per host (at most 500 hosts).
 */
export function hostMatcher(rules: readonly HostRule[] | undefined): (host: string) => boolean {
  const list = Array.isArray(rules) ? rules.filter((r) => typeof r === "string" || r instanceof RegExp) : null;
  const test = (h: string): boolean => {
    if (!list) return isPrivateHost(h);
    for (const rule of list) {
      try {
        if (typeof rule === "string") {
          const r = rule.trim().toLowerCase();
          if (r === "private" ? isPrivateHost(h) : r.startsWith("*.") ? h.endsWith(r.slice(1)) && h.length > r.length - 1 : hostName(r) === h) return true;
        } else {
          rule.lastIndex = 0;
          if (rule.test(h)) return true;
        }
      } catch {
        /* a rule that throws matches nothing */
      }
    }
    return false;
  };
  const known = new Map<string, boolean>();
  return (host: string): boolean => {
    const h = hostName(host);
    if (!h) return false;
    let yes = known.get(h);
    if (yes === undefined) {
      yes = test(h);
      if (known.size >= 500) known.clear();
      known.set(h, yes);
    }
    return yes;
  };
}
