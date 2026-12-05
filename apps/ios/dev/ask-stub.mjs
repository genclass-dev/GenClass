#!/usr/bin/env node
// A stand-in for Cluks's model while working on the iPhone app. A local collector has no model key, so its
// POST /api/cli/ask always says "no-model" and the chat never shows an answer. This listens on its own port, passes
// every request on to the local collector unchanged, and answers that one request itself with a FIXED text in the
// server's own shape (telemetry-worker/src/cli.ts ask). Nothing here is a model: the text below is written by hand
// around the numbers apps/ios/dev/seed.mjs puts in, and says so.
//
//   node apps/ios/dev/ask-stub.mjs                      listens on 8799, passes on to http://localhost:8798
//   node apps/ios/dev/ask-stub.mjs --port 8801 --to http://localhost:8787
//   then launch the app with  -GCHost http://localhost:8799  and sign in again (a session belongs to one host)
//
// Local only: it refuses to pass on to anything but localhost, and listens on 127.0.0.1.

import http from "node:http";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const port = Number(arg("--port", "8799"));
const to = arg("--to", "http://localhost:8798").replace(/\/+$/, "");
const me = `http://localhost:${port}`;
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(to)) {
  console.error("ask-stub: it only passes on to a collector on this machine (http://localhost:<port>)");
  process.exit(1);
}

/**
 * The hand-written answers, by what the question is about. In the form the server asks its model for
 * (telemetry-worker/src/ask.ts SYSTEM): plain words, no bold, a few lines that start with "- ".
 */
function fixedAnswer(question) {
  const q = question.toLowerCase();
  const note = "\n\n(A fixed stand-in text from ask-stub.mjs, not a model's answer.)";
  if (q.includes("slow")) {
    return "Two page loads of /products/:id were slow in the last 7 days, out of 64. Nothing else was slow.\n\nThat is too few to call a pattern yet. If it grows, look at what that page loads first." + note;
  }
  if (q.includes("fix")) {
    return "Start with the stale responses on /search: 9 times in the last 7 days, and only 3 were fixed live. A visitor who types quickly can see the results of an earlier search.\n\nThen the 3 failing requests on /cart. The duplicate submits on /checkout were all fixed live (5 of 5), so they can wait until the other two are in the code.\n\nThe command npx genclass fix hands a problem to your coding agent with the steps to reproduce it." + note;
  }
  if (q.includes("drop")) {
    return "There is no funnel set up for this app yet, so I cannot say where visitors leave.\n\nWhat the numbers do show: the problems are on /search, /cart and /checkout, the pages on the way to paying." + note;
  }
  return "Acme Store had 64 page loads in the last 7 days and 19 problems, 8 of them fixed live.\n\n- Stale responses on /search: 9 times, 3 fixed live\n- Duplicate submits on /checkout: 5 times, all fixed live\n- Failing requests on /cart: 3 times\n- Slow page /products/:id: 2 times\n\nThe one to look at first is /search: most of its stale responses reached the visitor." + note;
}

async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  try {
    const sent = await body(req);
    if (req.method === "POST" && req.url.split("?")[0] === "/api/cli/ask") {
      let question = "";
      try {
        question = String(JSON.parse(sent.toString("utf8")).question ?? "");
      } catch {}
      // signed in or not is the collector's call: ask it who this is before answering
      const who = await fetch(to + "/api/cli/overview", { headers: { authorization: req.headers.authorization ?? "" } });
      if (who.status !== 200) {
        res.writeHead(who.status, { "content-type": "application/json" });
        res.end(await who.text());
        return;
      }
      await new Promise((r) => setTimeout(r, 1400)); // long enough to see Cluks working on it
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, answer: fixedAnswer(question), why: null, range: "7d", remaining_today: 19, per_day: 20, upgrade_url: null }));
      return;
    }
    const headers = { ...req.headers };
    delete headers.host;
    delete headers.connection;
    delete headers["content-length"];
    const up = await fetch(to + req.url, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : sent, redirect: "manual" });
    const out = {};
    for (const [k, v] of up.headers) {
      if (["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"].includes(k)) continue;
      out[k] = k === "location" ? v.replace(to, me) : v;
    }
    const cookies = up.headers.getSetCookie();
    if (cookies.length) out["set-cookie"] = cookies;
    // the collector writes its own address into answers and pages (the sign-in page's link, for one); the app follows
    // only links on the host it talks to, so they are given this address
    let answer = Buffer.from(await up.arrayBuffer());
    if (/json|text|javascript/.test(up.headers.get("content-type") ?? "")) answer = Buffer.from(answer.toString("utf8").replaceAll(to, me));
    res.writeHead(up.status, out);
    res.end(answer);
  } catch (e) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "ask-stub: the collector at " + to + " did not answer" }));
  }
});

server.listen(port, "127.0.0.1", () => console.log(`ask-stub: http://localhost:${port} passes on to ${to}; POST /api/cli/ask gets a fixed text`));
