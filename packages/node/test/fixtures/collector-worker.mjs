// A stand-in collector on 127.0.0.1, run in a worker thread so the SDK's HTTP hooks in the test's thread never see
// its inbound requests. It answers each request with the next planned step (default 202) and, before it does, posts
// what it received to the parent on a port of its own: path, headers, the decoded body, whether it was gzipped, and the
// most requests it held at once.

import { parentPort, workerData } from "node:worker_threads";
import http from "node:http";
import { gunzipSync } from "node:zlib";

const plan = [];
let active = 0;
let maxActive = 0;
let n = 0;

const server = http.createServer((req, res) => {
  active++;
  maxActive = Math.max(maxActive, active);
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    const gzip = req.headers["content-encoding"] === "gzip";
    let text = "";
    try {
      text = (gzip ? gunzipSync(raw) : raw).toString("utf8");
    } catch {
      text = "";
    }
    const step = plan.length ? plan.shift() : { status: 202 };
    const answer = () => {
      workerData.requests.postMessage({ n: ++n, path: req.url, method: req.method, headers: req.headers, text, gzip, rawLength: raw.length, status: step.destroy ? 0 : step.status, maxActive });
      if (step.destroy) {
        req.socket.destroy();
      } else {
        res.writeHead(step.status, { "content-type": "application/json", ...(step.headers || {}) });
        res.end(JSON.stringify({ ok: step.status < 300 }));
      }
      active--;
    };
    if (step.delayMs) setTimeout(answer, step.delayMs);
    else answer();
  });
});

parentPort.on("message", (m) => {
  if (m.type === "plan") {
    plan.push(...m.steps);
    parentPort.postMessage({ type: "ack", id: m.id });
  } else if (m.type === "reset") {
    plan.length = 0;
    maxActive = 0;
    parentPort.postMessage({ type: "ack", id: m.id });
  } else if (m.type === "close") {
    server.closeAllConnections?.();
    server.close(() => parentPort.close());
  }
});

server.listen(0, "127.0.0.1", () => parentPort.postMessage({ type: "ready", port: server.address().port }));
