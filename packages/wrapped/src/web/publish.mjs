// Public links: the only network calls the Wrapped app makes, and only when the person presses Publish, Update or
// Revoke. What is sent: the public artifact (share.mjs buildPublic, re-checked with validatePublic) and the two PNGs
// drawn from that same artifact (the card and the link preview). The server checks the artifact with the same
// validatePublic and stores nothing else.
//
// Each link's edit token stays in this browser's localStorage; without it a link cannot be changed or revoked.

const API = "/wrapped/api/shares";
const KEY = "gw-shares";

/** The links published from this browser: [{ id, token, url, created, updated, label, sel }]. */
export function myShares() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function save(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 30)));
  } catch {}
}

async function call(method, path, { token, form } = {}) {
  const res = await fetch(path, { method, body: form, headers: token ? { authorization: `Bearer ${token}` } : {}, credentials: "omit", referrerPolicy: "no-referrer" });
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (!res.ok) throw new Error(body?.error ?? `The server said ${res.status}.`);
  return body;
}

function form(pub, card, og) {
  const f = new FormData();
  f.set("pub", JSON.stringify(pub));
  f.set("card", card, "card.png");
  f.set("og", og, "og.png");
  return f;
}

/** Publish a new link. Returns the stored entry. */
export async function publish(pub, card, og, { label, sel }) {
  const r = await call("POST", API, { form: form(pub, card, og) });
  const entry = { id: r.id, token: r.token, url: r.url, created: Date.now(), updated: Date.now(), label, sel };
  save([entry, ...myShares()]);
  return entry;
}

/** Replace what an existing link shows. */
export async function update(entry, pub, card, og, { label, sel }) {
  const r = await call("PUT", `${API}/${encodeURIComponent(entry.id)}`, { token: entry.token, form: form(pub, card, og) });
  const next = { ...entry, url: r.url ?? entry.url, updated: Date.now(), label, sel };
  save(myShares().map((e) => (e.id === entry.id ? next : e)));
  return next;
}

/** Take a link down: the page and its images stop existing. */
export async function revoke(entry) {
  await call("DELETE", `${API}/${encodeURIComponent(entry.id)}`, { token: entry.token });
  save(myShares().filter((e) => e.id !== entry.id));
}

/** Forget a link locally (when the server no longer has it). */
export function forget(id) {
  save(myShares().filter((e) => e.id !== id));
}

/** A published artifact by id (for versus cards): { pub } or null. */
export async function fetchShare(id) {
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(id ?? "")) return null;
  try {
    const r = await fetch(`${API}/${encodeURIComponent(id)}`, { credentials: "omit" });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}
