// The spool (src/spool.ts): crash reports kept on disk for the next start. Only a directory of the user's own is
// used, links are never followed, and a claim left by a process that ended mid-send is taken over later.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGE_MAX, CLAIM_STALE_MS, FILES_MAX, Spool } from "../src/spool.js";

const PREFIX = "0123456789abcdef";
const posix = typeof process.getuid === "function";

function fresh(): { dir: string; spool: Spool } {
  const dir = join(mkdtempSync(join(tmpdir(), "gc-spool-")), "genclass-node");
  return { dir, spool: new Spool(dir, PREFIX) };
}

const collect = () => {
  const bodies: string[] = [];
  return { bodies, send: async (json: string) => (bodies.push(json), "sent" as const) };
};

describe("the spool", () => {
  it("writes a file the next drain sends and deletes", async () => {
    const { dir, spool } = fresh();
    expect(spool.writeSync('{"a":1}')).toBe(true);
    expect(readdirSync(dir)).toHaveLength(1);
    const c = collect();
    expect(await spool.drain(c.send)).toBe(1);
    expect(c.bodies).toEqual(['{"a":1}']);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it.runIf(posix)("does not use a directory that others can write to (another user may have made it on a shared /tmp)", async () => {
    const { dir, spool } = fresh();
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, `${PREFIX}-1-1-aaaaaaaa.json`), '{"planted":true}');
    chmodSync(dir, 0o777);
    expect(spool.writeSync('{"a":1}')).toBe(false);
    const c = collect();
    expect(await spool.drain(c.send)).toBe(0);
    expect(c.bodies).toEqual([]);
  });

  it.runIf(posix)("does not use a directory that is a link", async () => {
    const base = mkdtempSync(join(tmpdir(), "gc-spool-"));
    const real = join(base, "elsewhere");
    mkdirSync(real, { mode: 0o700 });
    const dir = join(base, "genclass-node");
    symlinkSync(real, dir);
    const spool = new Spool(dir, PREFIX);
    expect(spool.writeSync('{"a":1}')).toBe(false);
    expect(readdirSync(real)).toHaveLength(0);
  });

  it.runIf(posix)("never reads a file through a link: a link named like a report is deleted unread", async () => {
    const { dir, spool } = fresh();
    mkdirSync(dir, { mode: 0o700 });
    const secret = join(mkdtempSync(join(tmpdir(), "gc-secret-")), "id_rsa");
    writeFileSync(secret, "PRIVATE KEY");
    symlinkSync(secret, join(dir, `${PREFIX}-1-1-aaaaaaaa.json`));
    const c = collect();
    expect(await spool.drain(c.send)).toBe(0);
    expect(c.bodies).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(0);
    expect(existsSync(secret)).toBe(true);
  });

  it("a claim left by a process that ended mid-send is taken over once it is stale; a fresh one is left alone", async () => {
    const { dir, spool } = fresh();
    mkdirSync(dir, { mode: 0o700 });
    const stale = join(dir, `${PREFIX}-1-1-aaaaaaaa.json.99999.claim`);
    const live = join(dir, `${PREFIX}-2-1-bbbbbbbb.json.99998.claim`);
    writeFileSync(stale, '{"stale":true}');
    writeFileSync(live, '{"live":true}');
    const c = collect();
    // the stale claim's rename happened long ago: drain reads "now" as later than that by more than CLAIM_STALE_MS
    expect(await spool.drain(c.send, Date.now() + CLAIM_STALE_MS + 1000)).toBe(2);
    expect(c.bodies.sort()).toEqual(['{"live":true}', '{"stale":true}']);

    writeFileSync(live, '{"live":true}');
    const d = collect();
    expect(await spool.drain(d.send)).toBe(0);
    expect(d.bodies).toEqual([]);
    expect(existsSync(live)).toBe(true);
  });

  it("keeps at most FILES_MAX files, the oldest go first; a fresh claim being sent by a live process is left to it", () => {
    const { dir, spool } = fresh();
    mkdirSync(dir, { mode: 0o700 });
    for (let i = 0; i < 25; i++) writeFileSync(join(dir, `${PREFIX}-${1000 + i}-1-aaaaaaaa.json`), "{}");
    const live = `${PREFIX}-0999-1-cccccccc.json.4242.claim`;
    writeFileSync(join(dir, live), "{}");
    writeFileSync(join(dir, "ffffffffffffffff-1-1-dddddddd.json"), "{}"); // another key's file: never touched
    expect(spool.writeSync('{"new":true}')).toBe(true);
    const left = readdirSync(dir);
    expect(left).toContain(live);
    expect(left).toContain("ffffffffffffffff-1-1-dddddddd.json");
    // FILES_MAX - 1 old files kept (the live claim is not deleted, so it is one more on top) plus the new one
    expect(left.filter((f) => f.startsWith(`${PREFIX}-`) && f.endsWith(".json"))).toHaveLength(FILES_MAX);
    expect(left).toContain(`${PREFIX}-1024-1-aaaaaaaa.json`);
    expect(left).toContain(`${PREFIX}-1006-1-aaaaaaaa.json`);
    expect(left).not.toContain(`${PREFIX}-1005-1-aaaaaaaa.json`);
  });

  it("a file older than AGE_MAX is deleted unread", async () => {
    const { dir, spool } = fresh();
    mkdirSync(dir, { mode: 0o700 });
    const f = join(dir, `${PREFIX}-1-1-aaaaaaaa.json`);
    writeFileSync(f, '{"old":true}');
    const old = (Date.now() - AGE_MAX - 60_000) / 1000;
    utimesSync(f, old, old);
    const c = collect();
    expect(await spool.drain(c.send)).toBe(0);
    expect(c.bodies).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(0);
  });
});
