// When two parts of a page renew a login at once, whether one renewal does for both. It does where a renewal uses up the
// token it is made with: the second one would show a spent token, and many servers end the session for that. Where the
// token stays good, a page may need both (an access token that is good for one call). The answer to a renewal tells: it
// brings another refresh token, the same one again, or none. Only the first is a yes.
// Nobody can wait for that answer to find out: sent after it, the second renewal shows a token that is spent by then,
// where two at once are often both taken. So it waits only at an address where an earlier renewal on this page used its
// token up, only for a login that was good for more than one call, and never again where a server took one token twice
// (ResponseCache.shareable). Read in memory; no token is stored, logged or sent.

/** A renewal is a small request; its answer can hold a whole profile. */
const [SENT_MAX, ANSWER_MAX] = [16 * 1024, 256 * 1024];
const flat = (k: string): string => k.replace(/[^a-z\d]/gi, "").toLowerCase();

/** What a body shows of a login: its refresh tokens in any spelling (refresh_token, refreshToken, refresh, or {access: {token}, refresh: {token}}), and every text in it but ids. */
function read(body: unknown, max: number): { renew: string[]; all: Set<string> } | undefined {
  const renew: string[] = [];
  const all = new Set<string>();
  let whole = true;
  const put = (n: string, v: unknown): void => {
    if (typeof v !== "string" || v.length > SENT_MAX || /id$/.test(n)) return;
    all.add(v);
    if (!/\s|^\d{4}-\d\d-\d\dT/.test(v) && (/(refresh|renew)token$/.test(n) ? v.length >= 8 : /^(refresh|renew)$/.test(n) && v.length >= 16 && /\d/.test(v) && /[a-z]/i.test(v))) renew.push(v);
  };
  const walk = (o: object, depth: number, renews = false): void => {
    const own = Object.entries(o).map(([k, v]) => [flat(k), v] as const);
    // (a bare `token` is a refresh token only beside its pair: a mutation called refreshToken answers {refreshToken: {token: the pass}})
    const pair = own.some(([n, v]) => /^access(token)?$/.test(n) && v && typeof v === "object");
    for (const [n, v] of own) {
      if (!v || typeof v !== "object") put(renews && n === "token" ? "refreshtoken" : n, v);
      else if (depth < 12) walk(v as object, depth + 1, pair && /^refresh(token)?$/.test(n));
      else whole = false;
    }
  };
  try {
    if (typeof FormData === "function" && body instanceof FormData) body.forEach((v, k) => put(flat(k), v));
    else {
      const bytes = body instanceof ArrayBuffer || ArrayBuffer.isView(body);
      const text = typeof body === "string" ? body : bytes && body.byteLength <= max ? new TextDecoder().decode(body as ArrayBuffer) : body instanceof URLSearchParams ? String(body) : "";
      // (nearly every write ends here)
      if (text.length > max || !/refresh|renew/i.test(text)) return undefined;
      if (/^\s*[[{]/.test(text)) walk(JSON.parse(text) as object, 0);
      else new URLSearchParams(text).forEach((v, k) => put(flat(k), v));
    }
  } catch {
    return undefined;
  }
  return whole && renew.length ? { renew, all } : undefined;
}

/** Whether a request shows a refresh token at all: any other write that follows a refused request is no renewal. */
export const renews = (sent: unknown): boolean => !!read(sent, SENT_MAX);

/** A refusal that comes as a 200, as with GraphQL: it says nothing of the token. */
function refusal(answer: unknown): boolean {
  try {
    const o = JSON.parse(typeof answer === "string" ? answer : new TextDecoder().decode(answer as ArrayBuffer)) as { errors?: unknown; error?: unknown } | null;
    return !!(o?.errors || o?.error);
  } catch {
    return false;
  }
}

/** Whether the answer says that the refresh token the request was made with is used up: it brings another one, and that one nowhere. Undefined: the request shows none, or was refused. */
export function usedUp(sent: unknown, answer: unknown): boolean | undefined {
  const was = read(sent, SENT_MAX);
  if (!was) return undefined;
  const now = read(answer, ANSWER_MAX);
  if (!now && refusal(answer)) return undefined;
  return !!now && !was.renew.some((v) => now.all.has(v));
}
