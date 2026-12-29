#!/usr/bin/env node
// Event codes (src/event-codes.ts): makes the SQL that adds them, one code per event, from a CSV on stdin.
//
//   node telemetry-worker/scripts/event-codes.mjs < events.csv > event-codes.sql
//   npx --yes wrangler@4 d1 execute genclass-dashboard --remote --file event-codes.sql     (the owner's yes first)
//
// Columns: name,event,closes,max_uses[,days]. `name` is the readable part of the code (3 to 16 letters and digits),
// `closes` the last day it can be redeemed (YYYY-MM-DD), `max_uses` the people it is for. A code is printed as a
// comment above its row. Nothing is sent anywhere.

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const MOST_USES = 5000;

/** <NAME>-<6 base32>, the last part random. */
export function makeEventCode(name, random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const n = String(name).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
  if (n.length < 3) throw new Error(`"${name}" gives fewer than 3 letters or digits`);
  return `${n}-${[...random(6)].map((b) => B32[b & 31]).join("")}`;
}

const text = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** The INSERT for one event; throws on a value that would make a code nobody bounded. */
export function eventSql({ name, event, closes, max_uses, days = 90 }, now = new Date(), code = makeEventCode(name)) {
  if (!event) throw new Error(`${name}: the event's name is missing`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(closes) || Number.isNaN(Date.parse(closes))) throw new Error(`${name}: closes must be YYYY-MM-DD`);
  const uses = Number(max_uses);
  const d = Number(days || 90);
  if (!Number.isInteger(uses) || uses < 1 || uses > MOST_USES) throw new Error(`${name}: max_uses is 1 to ${MOST_USES}`);
  if (!Number.isInteger(d) || d < 1 || d > 365) throw new Error(`${name}: days is 1 to 365`);
  return `-- ${event}: ${code}\nINSERT INTO event_codes (code, event, plan, days, closes, max_uses, created) VALUES (${text(code)}, ${text(event)}, 'team', ${d}, ${text(`${closes}T23:59:59.999Z`)}, ${uses}, ${text(now.toISOString())});`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const lines = input.split(/\r?\n/).filter((l) => l.trim() && !/^name,/i.test(l));
  try {
    console.log(lines.map((l) => { const [name, event, closes, max_uses, days] = l.split(",").map((x) => x.trim()); return eventSql({ name, event, closes, max_uses, days }); }).join("\n"));
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(2);
  }
}
