// Local preview of the Wrapped web app: serves /wrapped/me, the share pages and their API (src/server/shares.mjs with
// an in-memory store, so nothing is kept after it stops) and the built bundle (run `node build.mjs` first).
// Usage: node dev.mjs [port]   then open http://127.0.0.1:<port>/wrapped/me?sample=1

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { handleWrapped, memoryStore } from "./src/server/shares.mjs";

const port = Number(process.argv[2] ?? process.env.PORT ?? 4320);
const dist = fileURLToPath(new URL("./dist/web/", import.meta.url));
const store = memoryStore();
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith("/wrapped/web/")) {
      const name = url.pathname.slice("/wrapped/web/".length);
      if (!/^[\w.-]+$/.test(name)) throw Object.assign(new Error("bad name"), { code: 404 });
      const body = await readFile(dist + name);
      res.writeHead(200, { "content-type": TYPES[name.slice(name.lastIndexOf("."))] ?? "application/octet-stream", "cache-control": "no-store" });
      return res.end(body);
    }
    // WRAPPED_DEV_DIR: extra static files for local review pages (card sheets), served under /dev/
    if (url.pathname.startsWith("/dev/") && process.env.WRAPPED_DEV_DIR) {
      const name = url.pathname.slice(5) || "index.html";
      if (!/^[\w.-]+$/.test(name)) throw Object.assign(new Error("bad name"), { code: 404 });
      const body = await readFile(`${process.env.WRAPPED_DEV_DIR}/${name}`);
      res.writeHead(200, { "content-type": name.endsWith(".html") ? "text/html; charset=utf-8" : TYPES[name.slice(name.lastIndexOf("."))] ?? "application/octet-stream", "cache-control": "no-store" });
      return res.end(body);
    }
    if (url.pathname === "/" || url.pathname === "/wrapped") {
      res.writeHead(302, { location: "/wrapped/me" });
      return res.end();
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body, duplex: "half" });
    const out = await handleWrapped(request, { store });
    if (!out) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("Not found");
    }
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (e) {
    res.writeHead(e.code === 404 || e.code === "ENOENT" ? 404 : 500, { "content-type": "text/plain" });
    res.end(String(e.message));
  }
}).listen(port, "127.0.0.1", () => console.log(`Wrapped dev server: http://127.0.0.1:${port}/wrapped/me?sample=1`));
