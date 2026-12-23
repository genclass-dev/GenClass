// The signatures in the links GenClass emails carry (src/report.ts, src/report-confirm.ts): an HMAC over what a link
// says, under a key derived from INTEGRATIONS_KEY. In a file of its own so the sign-in code can ask for a confirmation
// email without loading the whole report.
//
// Invariants:
// - A signature is only for the text it was made over, and every use puts its own word first ("settings:", "prompt:",
//   "confirm:"), so a link of one kind never opens another.
// - The derived key cannot open what INTEGRATIONS_KEY encrypts. Without that secret there is no key, and no link.
// - Compared in constant time over the signature's length. Nothing is logged.

import type { Env } from "./collector.js";

const enc = new TextEncoder();
const keys = new Map<string, CryptoKey>();
async function linkKey(env: Pick<Env, "INTEGRATIONS_KEY">): Promise<CryptoKey | null> {
  const raw = (env.INTEGRATIONS_KEY ?? "").trim();
  if (!raw) return null;
  const k = keys.get(raw);
  if (k) return k;
  // a key of its own for these links, derived so it cannot open what INTEGRATIONS_KEY encrypts
  const material = await crypto.subtle.digest("SHA-256", enc.encode(`genclass-report-links:${raw}`));
  const key = await crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  keys.set(raw, key);
  return key;
}
const b64url = (b: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The signature of `what` (32 characters of base64url), or null without a key. */
export async function signLink(env: Pick<Env, "INTEGRATIONS_KEY">, what: string): Promise<string | null> {
  const k = await linkKey(env);
  return k ? b64url(await crypto.subtle.sign("HMAC", k, enc.encode(what))).slice(0, 32) : null;
}

/** Whether `t` is the signature `want` (constant time over its length); false when either is missing. */
export function sameSignature(want: string | null, t: string | null): boolean {
  if (!want || !t || t.length !== want.length) return false;
  let d = 0;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ t.charCodeAt(i);
  return d === 0;
}
