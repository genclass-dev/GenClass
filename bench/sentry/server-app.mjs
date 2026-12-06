// The app every server variant runs: a plain node:http server with three routes. The variant's SDK is loaded before
// this file with `node --import <variant>`, as each SDK documents for ES modules. It prints one JSON line when it
// listens: { port, startupMs }.
//
// /api/fail throws the same TypeError, with the same message and stack, every time (the default). With
// BENCH_DISTINCT=1 its message ends with a counter (" in order 1", " in order 2"...), so no two errors are alike and
// an SDK that drops a repeat of the error before (Sentry's Dedupe) sends each one.
import { createServer } from "node:http";

const started = Number(process.env.BENCH_T0 ?? "0");
const DISTINCT = process.env.BENCH_DISTINCT === "1";
let failed = 0;

const orders = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, total: (i * 7.31).toFixed(2), items: i % 5 }));

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/api/orders") {
    // a little real work: an await, a JSON answer of about 2 KB
    await new Promise((r) => setImmediate(r));
    const body = JSON.stringify({ orders });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  if (url.pathname === "/api/fail") {
    // a route that throws inside a handler the app catches as frameworks do: a 500 and an error the SDK sees
    try {
      if (DISTINCT) throw new TypeError(`Cannot read properties of undefined (reading 'total') in order ${++failed}`);
      throw new TypeError("Cannot read properties of undefined (reading 'total')");
    } catch (e) {
      globalThis.__benchCapture?.(e);
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("error");
    }
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  process.stdout.write(`${JSON.stringify({ port, startupMs: started ? Date.now() - started : null })}\n`);
});

process.on("message", (m) => {
  if (m === "cpu") process.send?.(process.cpuUsage());
  if (m === "mem") {
    globalThis.gc?.();
    const u = process.memoryUsage();
    process.send?.({ rss: u.rss, heapUsed: u.heapUsed });
  }
});
