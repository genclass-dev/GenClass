// The examples' server. Run `node examples/serve.mjs` and open http://localhost:4321. There is nothing to install.
// It serves each page, answers its API slowly or badly the way real servers do, and prints what it saw, so you can
// check what the page says against what really happened.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 4321);
const TEAS = ["Assam", "Earl Grey", "Jasmine", "Matcha", "Milk oolong", "Mint", "Mint and lemon", "Rooibos", "Sencha"];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

let charges = 0;
let menuRequests = 0;

const api = {
  "POST /api/new-order": () => {
    charges = 0;
    console.log("\ncharged-twice: a new order");
    return { charges };
  },
  // A payment takes 1.5 s here. The server charges once per request, so two requests are two charges.
  "POST /api/pay": async () => {
    await wait(1500);
    charges += 1;
    console.log(`  the server charged $24${charges > 1 ? `, that is ${charges} times now` : ""}`);
    return { charges };
  },
  // The first request of a visit fails, as when a server restarts. The next one works.
  "GET /api/menu": async () => {
    menuRequests += 1;
    const ok = menuRequests > 1;
    await wait(150);
    console.log(`  the server answered ${ok ? "200 with the menu" : "503"}`);
    return ok ? { teas: TEAS } : 503;
  },
  // Short searches match more and take longer, so the answer to "mi" comes after the answer to "mint".
  "GET /api/search": async (url) => {
    const q = url.searchParams.get("q") ?? "";
    await wait(Math.max(80, 1500 - q.length * 350));
    const teas = TEAS.filter((tea) => tea.toLowerCase().includes(q.toLowerCase()));
    console.log(`${q.length === 1 ? "\nold-results: a new search\n" : ""}  the server answered "${q}"`);
    return { teas };
  },
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const answer = api[`${req.method} ${url.pathname}`];
  if (answer) {
    const body = await answer(url);
    if (typeof body === "number") return res.writeHead(body).end();
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  }
  const page = { "/": "", "/charged-twice": "charged-twice/", "/gave-up": "gave-up/", "/old-results": "old-results/" }[url.pathname];
  if (page === undefined) return res.writeHead(404).end("Not found");
  if (page === "gave-up/") {
    menuRequests = 0;
    console.log("\ngave-up: a new visit");
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(await readFile(new URL(`${page}index.html`, import.meta.url)));
});

server.listen(PORT, "127.0.0.1", () => console.log(`Open http://localhost:${PORT} (Ctrl+C stops it)`));
