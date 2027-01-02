// `genclass cyber`: what the rules read only in part or not at all is said, and never passes for "no hole found"
// (src/cyber/partly.mjs); keys are looked for in every file git tracks (src/cyber/secrets.mjs).
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { runCheck, waysNotRead } from "../src/cyber/check.mjs";
import { doors } from "../src/cyber/doors.mjs";
import { partly, tooLong } from "../src/cyber/partly.mjs";
import { printReport } from "../src/cyber/report.mjs";
import { cpu, repoOf } from "./cyber-repo.js";
import { isolate, printed, tempDir, write } from "./helpers.js";

isolate();
const deps = { fetchFn: async (url: string) => (String(url).endsWith("/querybatch") ? Response.json({ results: [] }) : Response.json({ vulnerabilities: [] })), now: new Date("2026-12-29T12:00:00Z") } as Record<string, unknown>;
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
// (a key in one piece must not stand in a file of this repository)
const KEY = ["sk", "live", "51Hq8ZkLmNoPqRsTuVwXyZ0aB"].join("_");
const EXEC = 'import { exec } from "node:child_process";\nimport express from "express";\nconst app = express();\napp.get("/ping", (req, res) => exec(`ping ${req.query.host}`, () => res.end()));\napp.listen(3000);\n';
const LOCKED = { "package.json": JSON.stringify({ name: "a", dependencies: { express: "5.1.0" } }), "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { express: "5.1.0" } }, "node_modules/express": { version: "5.1.0" } } }) };
async function check(files: Record<string, string>, inGit = false) {
  const dir = tempDir("genclass-cyber-partly-");
  write(dir, files);
  if (inGit) {
    git(dir, "init", "-q");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "one");
  }
  const r = await runCheck(dir, { deps });
  const screen = await printed(() => printReport(r, {}));
  return { r, dir, screen: screen.replace(/\s+/g, " ") };
}
const notChecked = (files: Record<string, string>) => partly(repoOf(files)).join(" ");

describe("genclass cyber: what no rule reads is said", () => {
  it("a language no rule reads is no project without holes", async () => {
    const { r, screen } = await check({ ...LOCKED, "src/main.rs": 'fn main() { let q = format!("select {}", name); }\n', "lib/a.ex": "defmodule A do\nend\n" });
    expect(r.whole).toBe(false);
    expect(r.gaps.join(" ")).toContain("No rule reads Elixir (1 file), Rust (1 file). Only keys were looked for there.");
    expect(screen).not.toContain("found no hole");
  });
  it("leaves out what is not the project's own code, and says nothing where all of it was read", () => {
    expect(notChecked({ "vendor/x/a.c": "int a;", "target/debug/b.rs": "x", "tests/c.rs": "x", "src/a.ts": "export const a = 1;\n" })).toBe("");
  });
  it("Ktor: only where none of its ways in was found", () => {
    const named = (code: string) => { const x = repoOf({ "src/App.kt": code }); return waysNotRead(x, doors(x).doors).join(" "); };
    expect(named('import io.ktor.server.application.*\nimport io.ktor.server.routing.*\nfun Application.a() { routing { get("/pears") { call.respondText("") } } }\n')).toBe("");
    expect(named("import io.ktor.server.application.*\nfun Application.a() { install(Pears) }\n")).toContain("This app uses Ktor, whose ways in are not read yet.");
  });
  it("a folder that holds nothing but a list of packages is no wrong folder", async () => {
    const wrong = "Is this the right folder?";
    expect((await check({ "requirements.txt": "pears==1.0.0\n" })).r.gaps.join(" ")).not.toContain(wrong);
    expect((await check({ "notes.txt": "pears\n" })).r.gaps.join(" ")).toContain(wrong);
  });
  it("C#: the ways in are not known, and that is said", () => {
    expect(notChecked({ "Program.cs": 'app.MapPost("/pay", () => 1);\n' })).toContain("C# (1 file) was read one function at a time");
  });
  it("a file too long for the rules is named", async () => {
    const pad = "// x\n".repeat(120_000);
    const { r, screen } = await check({ ...LOCKED, "src/server.js": EXEC + pad });
    expect(r.whole).toBe(false);
    expect(r.gaps.join(" ")).toContain("1 file is very long or generated, and was read only in part: src/server.js.");
    expect(screen).not.toContain("found no hole");
    expect(notChecked({ "src/server.js": `const a = "${"x".repeat(30_000)}";\n${EXEC}` })).toContain("src/server.js");
  });
  it("where the line is", () => {
    expect([tooLong("a\n".repeat(150_000)), tooLong("a\n".repeat(250_000)), tooLong(`${"a".repeat(19_999)}\n${"b\n".repeat(40)}`), tooLong(`${"a".repeat(3000)}\n`.repeat(10)), tooLong("")]).toEqual([false, true, false, true, false]);
  });
  it("source files past the limit are counted", () => {
    const repo = repoOf({ "src/a.ts": "export const a = 1;\n" });
    repo.code.left = 1200;
    expect(partly(repo).join(" ")).toContain("1,200 files of JavaScript and TypeScript were left out by most rules");
  });
});

describe("genclass cyber: what can wait is mentioned", () => {
  it("never says no hole was found when one was", async () => {
    const { r, screen } = await check({ ...LOCKED, Dockerfile: "FROM node:24-slim\nCOPY . .\nCMD node server.js\n", "src/pay.js": `export const key = "${KEY.replace("live", "test")}";\n` });
    expect(r.items.length).toBeGreaterThan(1);
    expect(r.items.every((x: { score: number }) => x.score < 40)).toBe(true);
    expect(screen).toContain(`${r.items.length} things can wait: add --all to see them.`);
    expect(screen).not.toContain("found no hole");
  });
});

describe("genclass cyber: keys are looked for in every file git tracks", () => {
  const line = `export const key = "${KEY}";\n`;
  it("in a long file, and far down a long list", async () => {
    const many = Object.fromEntries(Array.from({ length: 1700 }, (_, i) => [`src/a${String(i).padStart(4, "0")}.js`, "export {};\n"]));
    const { r } = await check({ ...LOCKED, ...many, "src/long.js": `${"// y\n".repeat(45_000)}${line}`, "src/zz/last.js": line }, true);
    const live = r.items.find((x: { id: string }) => x.id === "secret-live")!;
    expect(live.places.map((p: { file: string; line: number }) => `${p.file}:${p.line}`).sort()).toEqual(["src/long.js:45001", "src/zz/last.js:1"]);
    expect(r.items.some((x: { id: string }) => x.id === "secret-past")).toBe(false);
  }, 60_000);
  it("a file too long to search is named, and a key of the history that is still in it is not called gone", async () => {
    const { r } = await check({ ...LOCKED, "src/huge.js": `${line}${"// y\n".repeat(320_000)}` }, true);
    expect(r.gaps.join(" ")).toContain("1 file too long to search for keys: src/huge.js");
    expect(r.items.find((x: { id: string }) => x.id === "secret-live")!.places[0]).toMatchObject({ file: "src/huge.js", line: 1 });
    expect(r.items.some((x: { id: string }) => x.id === "secret-past")).toBe(false);
  }, 60_000);
  it("a .env file that git no longer tracks is this machine's own: its old key is in the history only", async () => {
    const dir = tempDir("genclass-cyber-partly-");
    write(dir, { ...LOCKED, ".env": `STRIPE_SECRET_KEY=${KEY}\n` });
    git(dir, "init", "-q");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "one");
    git(dir, "rm", "-q", "--cached", ".env");
    write(dir, { ".gitignore": ".env\n" });
    git(dir, "add", ".gitignore");
    git(dir, "commit", "-qm", "two");
    const r = await runCheck(dir, { deps });
    expect(r.items.filter((x: { id: string }) => /^(?:secret|env)-/.test(x.id)).map((x: { id: string }) => x.id)).toEqual(["secret-past"]);
  }, 60_000);
});

/** Every source answers, and knows no flaw: what then keeps the check from saying that all is well is the project. */
const fine = { ...deps, fetchFn: async (url: string, init: RequestInit = {}) => {
  const u = String(url);
  if (u.endsWith("/querybatch")) return Response.json({ results: JSON.parse(String(init.body)).queries.map(() => ({})) });
  if (u.includes("cisa.gov")) return Response.json({ dateReleased: "2026-12-28T00:00:00Z", vulnerabilities: [{ cveID: "CVE-1999-0001", dateAdded: "2021-01-01" }] });
  return u.includes("dist-tags") ? Response.json({ latest: "1.0.0" }) : new Response("{}", { status: 404 });
} } as Record<string, unknown>;
const well = async (files: Record<string, string>) => {
  const dir = tempDir("genclass-cyber-well-");
  write(dir, files);
  const r = await runCheck(dir, { deps: fine });
  return { r, gaps: r.gaps.join(" "), clear: /found no hole/.test(await printed(() => printReport(r, {}))) };
};

describe("genclass cyber: a list that names only the packages somebody picked", () => {
  const APP = 'from fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/pears")\ndef pears():\n    return []\n';
  const PICKED = "fastapi==0.109.1\nuvicorn==0.27.0\n";
  const FREEZE = "annotated-types==0.6.0\nanyio==4.2.0\nclick==8.1.7\nfastapi==0.109.1\nh11==0.14.0\nidna==3.6\npydantic==2.5.3\npydantic_core==2.14.6\nsniffio==1.3.0\nstarlette==0.35.1\ntyping_extensions==4.9.0\nuvicorn==0.27.0\n";
  const uv = (all: Record<string, string>) => Object.entries(all).map(([n, v]) => `[[package]]\nname = "${n}"\nversion = "${v}"\nsource = { registry = "https://pypi.org/simple" }\n`).join("\n");
  // what another service installs is not installed for this one, and a lock that holds other versions is not of this list
  it.each<[string, Record<string, string>]>([
    ["another service's pip freeze", { "worker/requirements.txt": FREEZE }],
    ["another service's uv.lock", { "worker/uv.lock": uv({ fastapi: "0.109.1", uvicorn: "0.27.0", starlette: "0.35.1" }) }],
    ["a uv.lock above it with other versions", { "uv.lock": uv({ fastapi: "0.115.0", uvicorn: "0.30.6", starlette: "0.38.6" }) }],
    ["a list above it with other versions", { "requirements.txt": FREEZE.replace("0.109.1", "0.115.0") }],
  ])("%s does not make it whole", async (_, files) => {
    const { r, gaps, clear } = await well({ "api/app.py": APP, "api/requirements.txt": PICKED, ...files });
    expect(gaps).toContain("api/requirements.txt does not name everything that gets installed (fastapi brings in starlette), so what your packages bring in was not checked.");
    expect([r.whole, clear]).toEqual([false, false]);
  });
  it("says what is certain of one list, and what may be so of another, in two sentences", async () => {
    const both = await well({ "app.py": "x = 1\n", "a/requirements.txt": "flask==3.0.0\n", "b/requirements.txt": "pears-sdk==1.0.0\n" });
    expect(both.r.gaps.filter((g: string) => /requirements/.test(g))).toEqual([
      "a/requirements.txt does not name everything that gets installed (flask brings in werkzeug), so what your packages bring in was not checked. To have it checked, write the list with pip-compile or pip freeze.",
      "b/requirements.txt may name only the packages you picked. Then what those bring in was not checked. To have it checked, write the list with pip-compile or pip freeze.",
    ]);
    // (two of which it is certain, each with its own reason)
    const sure = await well({ "app.py": "x = 1\n", "a/requirements.txt": "flask==3.0.0\n", "b/requirements.txt": PICKED });
    expect(sure.r.gaps.filter((g: string) => /requirements/.test(g))).toEqual([expect.stringContaining("These lists do not name everything that gets installed, so what your packages bring in was not checked: a/requirements.txt (flask brings in werkzeug), b/requirements.txt (fastapi brings in starlette).")]);
  });
  it("gives no all clear, and says what was not checked and what to do", async () => {
    const { r, gaps, clear } = await well({ "app.py": APP, "requirements.txt": PICKED });
    expect(gaps).toContain("requirements.txt does not name everything that gets installed (fastapi brings in starlette), so what your packages bring in was not checked. To have it checked, write the list with pip-compile or pip freeze.");
    expect([r.whole, clear, r.items.filter((x: { score: number }) => x.score >= 60).length]).toEqual([false, false, 0]);
  });
  it("where that cannot be told, says it may be so", async () => {
    const { gaps, clear } = await well({ "app.py": "x = 1\n", "requirements.txt": "pears-sdk==1.0.0\ncrates-client==2.0.0\n" });
    expect([gaps.includes("requirements.txt may name only the packages you picked. Then what those bring in was not checked."), clear]).toEqual([true, false]);
  });
  it.each<[string, Record<string, string>]>([
    ["written by pip-compile", { "requirements.txt": "fastapi==0.109.1\n    # via -r requirements.in\nstarlette==0.35.1\n    # via fastapi\n" }],
    ["written by pip freeze", { "requirements.txt": "annotated-types==0.6.0\nanyio==4.2.0\nclick==8.1.7\nfastapi==0.109.1\nh11==0.14.0\nidna==3.6\npydantic==2.5.3\npydantic_core==2.14.6\nsniffio==1.3.0\nstarlette==0.35.1\ntyping_extensions==4.9.0\nuvicorn==0.27.0\n" }],
    ["with poetry.lock beside it", { "requirements.txt": PICKED, "poetry.lock": '[[package]]\nname = "fastapi"\nversion = "0.109.1"\n\n[[package]]\nname = "starlette"\nversion = "0.35.1"\n' }],
    ["with all of it in the uv.lock at the top", { "api/requirements.txt": PICKED, "uv.lock": uv({ fastapi: "0.109.1", uvicorn: "0.27.0", starlette: "0.35.1" }) }],
    ["that takes in the list of what it brings in", { "api/requirements.txt": `${PICKED}-r ../base/all.requirements.txt\n`, "base/all.requirements.txt": FREEZE }],
    ["with the whole list in the folder above", { "api/requirements.txt": PICKED, "requirements.txt": FREEZE }],
  ])("one %s is the whole list, and nothing is said", async (_, files) => {
    const { gaps, clear } = await well({ "app.py": APP, ...files });
    expect([/picked|brings in/.test(gaps), clear]).toEqual([false, true]);
  });
  it("a go.mod for an old Go is no whole list either", async () => {
    const mod = (go: string) => ({ "main.go": "package main\n\nfunc main() {}\n", "go.mod": `module pears.example/shop\n\ngo ${go}\n\nrequire golang.org/x/net v0.30.0\n` });
    const old = await well(mod("1.15"));
    expect([old.gaps.includes('go.mod is written for Go 1.15, which does not name everything your modules bring in, so that was not checked. After "go mod tidy -go=1.17" the file names it.'), old.clear]).toEqual([true, false]);
    const now = await well(mod("1.23"));
    expect([now.gaps.includes("go.mod"), now.clear]).toEqual([false, true]);
  });
});

describe("genclass cyber: ways in that are there and not listed", () => {
  it.each<[string, Record<string, string>]>([
    ["Symfony", { "composer.lock": JSON.stringify({ packages: [{ name: "symfony/framework-bundle", version: "7.0.0", "notification-url": "https://packagist.org/downloads/" }] }), "src/Controller/CrateController.php": "<?php\nnamespace App\\Controller;\nclass CrateController { #[Route('/crates/{id}/delete', methods: ['POST'])] public function gone($id) { return 1; } }\n" }],
    ["Symfony", { "src/Controller/CrateController.php": "<?php\nuse Symfony\\Component\\Routing\\Attribute\\Route;\nclass CrateController {}\n" }],
    ["Sinatra", { "app.rb": "require 'sinatra'\n\npost '/crates/:id/delete' do\n  Crate.find(params[:id]).destroy\nend\n" }],
    ["Starlette", { "app.py": 'from starlette.applications import Starlette\nfrom starlette.routing import Route\napp = Starlette(routes=[Route("/crates/{id}", gone, methods=["DELETE"])])\n' }],
    ["Slim", { "composer.json": '{"require":{"slim/slim":"4.*"}}', "public/index.php": "<?php\n$app = make();\n$app->run();\n" }],
    ["Tornado", { "app.py": 'import tornado.web\napp = tornado.web.Application([(r"/crates", Crates)])\n' }],
    ["fasthttp", { "main.go": 'package main\n\nimport "github.com/valyala/fasthttp"\n\nfunc main() { fasthttp.ListenAndServe(":80", h) }\n' }],
  ])("%s is named, and nothing is called fine", async (name, files) => {
    const { gaps, clear } = await well({ ...LOCKED, ...files });
    expect(gaps).toContain(`This app uses ${name}, whose ways in are not read yet. They are not in the list, and who may use them was not checked.`);
    expect(clear).toBe(false);
  });
  it("server code none of whose ways in was found is said too", async () => {
    const { gaps, clear } = await well({ ...LOCKED, "server.ts": "export default Bun.serve({ port: 3000, fetch(req) { return new Response(new URL(req.url).pathname); } });\n" });
    expect(gaps).toContain("No way into this app was found, and server.ts looks like it answers requests. It may be written in a way this check does not know, so who may come in there was not checked.");
    expect(clear).toBe(false);
  });
  it("and beside a site whose ways in are listed, in another language", () => {
    const list = [{ file: "app/api/pears/route.ts" }];
    const files = { "app/api/pears/route.ts": "export async function GET() { return Response.json([]); }\n", "jobs/api.py": "from http.server import HTTPServer\nHTTPServer(('', 8000), H).serve_forever()\n" };
    expect(waysNotRead(repoOf(files), list)).toEqual(["No way in was found in the Python code here, and jobs/api.py looks like it answers requests. It may be written in a way this check does not know, so who may come in there was not checked."]);
    expect(waysNotRead(repoOf(files), [...list, { file: "jobs/api.py" }])).toEqual([]);
  });
  // (whole lists for Python: without one, what is installed is not known, and that is said)
  const ASKS = "aiohappyeyeballs==2.4.0\naiohttp==3.10.5\naiosignal==1.3.1\nattrs==24.2.0\ncertifi==2024.8.30\ncharset-normalizer==3.3.2\nfrozenlist==1.4.1\nidna==3.8\nmultidict==6.0.5\nrequests==2.32.3\nurllib3==2.2.2\nyarl==1.9.7\n";
  const FAST = "annotated-types==0.6.0\nanyio==4.2.0\nclick==8.1.7\nfastapi==0.109.1\nh11==0.14.0\nidna==3.6\npydantic==2.5.3\npydantic_core==2.14.6\nsniffio==1.3.0\nstarlette==0.35.1\ntyping_extensions==4.9.0\nuvicorn==0.27.0\n";
  it.each<[string, Record<string, string>]>([
    ["a library", { "src/index.ts": "export const add = (a: number, b: number) => a + b;\n" }],
    ["a command", { "src/cli.ts": 'import { readFileSync } from "node:fs";\nconsole.log(readFileSync(process.argv[2]!, "utf8"));\n' }],
    ["a page in the browser that listens to events", { "src/a.ts": 'window.addEventListener("click", () => {});\nstore.listen(() => {});\nexport const handler = (e) => e;\n' }],
    ["a tool for the developer", { "scripts/dev.mjs": 'import http from "node:http";\nhttp.createServer((q, s) => s.end()).listen(3000);\n' }],
    ["Python that only asks others", { "requirements.txt": ASKS, "a.py": 'import requests\nfrom aiohttp import ClientSession\nprint(requests.get("https://pears.example").text)\n' }],
    ["FastAPI, which Starlette is part of", { "requirements.txt": FAST, "app.py": 'from fastapi import FastAPI\nfrom starlette.middleware.cors import CORSMiddleware\nfrom starlette.applications import Starlette\napp: Starlette = FastAPI()\n\n@app.get("/pears")\ndef pears():\n    return []\n' }],
  ])("%s has no such line", async (_, files) => {
    const { gaps, clear } = await well({ ...LOCKED, ...files });
    expect([/ways? in/.test(gaps), clear]).toEqual([false, true]);
  });
  /** The names in the sentence, with the ways in that are really found. */
  const unread = (files: Record<string, string>) => { const repo = repoOf(files); return waysNotRead(repo, doors(repo).doors).join(" "); };
  const SANIC = 'from sanic import Sanic\napp = Sanic("pears")\n';
  it("a framework that is read is no longer named once its ways in are listed", () => {
    expect(unread({ "app.py": SANIC })).toContain("Sanic");
    expect(unread({ "app.py": `${SANIC}\n@app.get("/pears")\nasync def pears(request):\n    return text("a")\n` })).toBe("");
    // (one way in is listed, the other is written in a form that is not read)
    expect(unread({ "app.py": `${SANIC}\n@app.get("/pears")\nasync def pears(request):\n    return text("a")\n\napp.add_route(gone, "/pears/<id>", methods=["DELETE"])\n` })).toContain("Sanic");
  });
  const GRPC = 'package main\n\nimport (\n\t"net/http"\n\n\t"google.golang.org/grpc"\n)\n\nfunc main() {\n';
  const HEALTH = '\thttp.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })\n';
  it.each<[string, Record<string, string>, Record<string, string>]>([
    ["gRPC", { "main.go": `${GRPC}${HEALTH}\ts := grpc.NewServer()\n\ts.Serve(lis)\n}\n` }, { "main.go": `${GRPC}${HEALTH}\tconn, _ := grpc.Dial("pears.example:443")\n\thttp.ListenAndServe(":80", nil)\n}\n` }],
    ["Starlette",
      { "main.py": 'from fastapi import FastAPI\nfrom starlette.applications import Starlette\nfrom starlette.routing import Mount\napi = FastAPI()\n\n@api.get("/pears")\ndef pears():\n    return []\n\napp = Starlette(routes=[Mount("/api", api)])\n', "admin.py": 'from starlette.applications import Starlette\nfrom starlette.routing import Route\nadmin = Starlette(routes=[Route("/admin/delete", gone, methods=["POST"])])\n' },
      { "main.py": 'from fastapi import FastAPI\nfrom starlette.middleware.cors import CORSMiddleware\napp = FastAPI()\n\n@app.get("/pears")\ndef pears():\n    return []\n' }],
    ["Symfony",
      { "composer.json": '{"require":{"symfony/framework-bundle":"7.*"}}', "config/routes.yaml": "gone:\n  path: /crates/{id}/delete\n  controller: App\\Controller\\Crates::gone\n", "public/hook.php": "<?php\n$a = $_POST['a'];\nfile_put_contents('a.txt', $a);\n" },
      { "composer.json": '{"require":{"symfony/yaml":"7.*"}}', "public/hook.php": "<?php\n$a = $_POST['a'];\nfile_put_contents('a.txt', $a);\n" }],
  ])("%s is named beside another way in that is listed, and not where it is not served", (name, files, twin) => {
    expect(doors(repoOf(files)).doors.length).toBeGreaterThan(0);
    expect(unread(files)).toContain(`This app uses ${name}, whose ways in are not read yet.`);
    expect(unread(twin)).not.toContain(name);
  });
  it.each<[string, string, string, string]>([
    ["aiohttp", "app.py", "from aiohttp import (\n    ClientSession,\n    web,\n)\napp = web.Application()\n", "from aiohttp import (\n    ClientSession,\n    ClientTimeout,\n)\nimport webbrowser\n"],
    ["Gradio", "app.py", "from gradio import Interface\nInterface(f, 'text', 'text').launch()\n", "from gradio_client import Client\nClient('https://pears.example').predict('a')\n"],
    ["websockets", "app.py", "import websockets\nasync def main():\n    async with websockets.serve(echo, '', 8765):\n        await stop\n", "import websockets\nasync def main():\n    async with websockets.connect('wss://pears.example') as ws:\n        await ws.recv()\n"],
    ["Socket.IO", "app.py", "import socketio\nsio = socketio.AsyncServer()\n", "import socketio\nsio = socketio.Client()\n"],
    ["Functions Framework", "main.py", "import functions_framework\n\n@functions_framework.http\ndef pears(request):\n    return 'a'\n", "import functions_framework\n\n@functions_framework.cloud_event\ndef pears(event):\n    return None\n"],
    ["Azure Functions", "function_app.py", "import azure.functions as func\n\ndef main(req: func.HttpRequest) -> str:\n    return 'a'\n", "import azure.functions as func\n\ndef main(t: func.TimerRequest) -> None:\n    print(t)\n"],
    ["Dash", "app.py", "from dash import Dash, html\napp = Dash()\n", "from dashing import Text\napp = Text('a')\n"],
    ["web.py", "app.py", "import web\napp = web.application(('/(.*)', 'pears'), globals())\n", "import web\nprint(web.version)\n"],
    ["Undertow", "src/App.java", "class App { static void main(String[] a) { Undertow.builder().addHttpListener(80, \"a\").build(); } }\n", "class App { static void main(String[] a) { Crates.builder().build(); } }\n"],
    ["Ratpack", "src/App.java", "class App { static void main(String[] a) { RatpackServer.start(s -> s.handlers(c -> c)); } }\n", "class App { static void main(String[] a) { CrateServer.name(); } }\n"],
    ["Flight", "index.php", "<?php\nFlight::route('/pears', function () { echo 'a'; });\nFlight::start();\n", "<?php\nFlight::book('pears');\n"],
    ["Phalcon", "app/PearController.php", "<?php\nuse Phalcon\\Mvc\\Controller;\nclass PearController extends Controller {}\n", "<?php\nuse Phalcon\\Text;\nclass Pear {}\n"],
    ["Drupal", "src/Controller/Pears.php", "<?php\nuse Drupal\\Core\\Controller\\ControllerBase;\nclass Pears extends ControllerBase {}\n", "<?php\nuse Drupal\\Component\\Utility\\Html;\nclass Pears {}\n"],
    ["ThinkPHP", "route/app.php", "<?php\nuse think\\facade\\Route;\nRoute::get('pears', 'pears/index');\n", "<?php\nuse think\\helper\\Str;\necho Str::lower('A');\n"],
    ["Magento", "Controller/Index.php", "<?php\nclass Index extends \\Magento\\Framework\\App\\Action\\Action {}\n", "<?php\nclass Index extends \\Magento\\Framework\\DataObject {}\n"],
    ["Padrino", "app/app.rb", "class Pears < Padrino::Application\nend\n", "class Pears < Padrino::Helpers\nend\n"],
    ["Cuba", "app.rb", "require 'cuba'\nCuba.define do\nend\n", "COUNTRIES = ['Cuba']\n"],
  ])("%s is named where it serves, and not where it is a name or a client", (name, file, serves, twin) => {
    expect(unread({ [file]: serves })).toContain(`This app uses ${name}, whose ways in are not read yet.`);
    expect(unread({ [file]: twin })).toBe("");
  });
  it("Go that serves on a socket it opened itself is said", () => {
    expect(unread({ "main.go": 'package main\n\nimport "net/http"\n\nfunc main() { http.Serve(lis, mux) }\n' })).toContain("main.go looks like it answers requests");
    expect(unread({ "main.go": 'package main\n\nimport "net/http"\n\nfunc main() { http.Get("https://pears.example") }\n' })).toBe("");
  });
  // [what it is, a file that answers nobody, the one like it that does]
  it.each<[string, Record<string, string>, Record<string, string>]>([
    ["a click in the browser", { "src/a.js": "export const handler = (event) => {\n  event.preventDefault();\n  open(event.target.href);\n};\n" }, { "src/a.js": "export const handler = async (event) => {\n  return { statusCode: 200, body: event.path };\n};\n" }],
    ["a typed one", { "src/a.ts": "export function handler(event: MouseEvent) {\n  return event.clientX;\n}\n" }, { "src/a.ts": "export async function handler(event: APIGatewayProxyEvent) {\n  return event.path;\n}\n" }],
    ["a bus somebody listens to", { "src/a.js": "bus.listen(report => save(report));\n" }, { "src/a.js": "app.listen(port, () => ready());\n" }],
    ["a window's size", { "src/a.js": "resizer.listen(viewport);\n" }, { "src/a.js": "server.listen(this.httpPort);\n" }],
    ["a decorator with a path on disk", { "a.py": "@cache('/tmp/x')\ndef pears():\n    return 1\n" }, { "a.py": "@site.page('/pears')\ndef pears():\n    return 1\n" }],
  ])("%s answers no requests", (_, files, twin) => {
    expect(unread(files)).toBe("");
    expect(unread(twin)).toContain("looks like it answers requests");
  });
  const EXPRESS = 'const express = require("express");\nconst app = express();\nconst router = express.Router();\n';
  const HEALTH_JS = 'app.get("/health", (req, res) => res.json({ ok: true }));\n';
  const AT = "puts up ways in at an address that could not be read. They are not in the list, and who may use them was not checked.";
  // [what it is, the file, a way in at an address that is not there to read, the same with one that is, the lines above and below]
  it.each<[string, string, string, string, string, string]>([
    ["a loop over a table", "server.js", "for (const [path, fn] of routes) app.delete(path, fn);\n", 'app.delete("/pears", (req, res) => res.end());\n', EXPRESS, HEALTH_JS],
    ["the method from a table too", "server.js", "routes.forEach((r) => app[r.method](r.path, r.handler));\n", 'app.post("/pears", (req, res) => res.end());\n', EXPRESS, HEALTH_JS],
    ["a router's", "server.js", "Object.entries(routes).forEach(([path, fn]) => router.post(path, fn));\n", 'router.post("/pears", (req, res) => res.end());\n', EXPRESS, `app.use("/api", router);\n${HEALTH_JS}`],
    ["a name before the address", "server.js", "router.delete('plums', '/plums/:id', (ctx) => gone(ctx));\n", "router.delete('/plums/:id', (ctx) => gone(ctx));\n", 'import Router from "@koa/router";\nconst router = new Router();\n', "router.get('/health', (ctx) => { ctx.body = 1; });\n"],
    ["Fastify's route()", "server.js", "for (const r of routes) app.route({ method: r.method, url: r.url, handler: r.handler });\n", 'app.route({ method: "DELETE", url: "/pears", handler: (req, reply) => reply.send(1) });\n', 'const app = require("fastify")();\n', HEALTH_JS],
    ["an app that is handed in", "routes.js", "  for (const r of routes) app.post(r.path, r.handler);\n", "", "module.exports = (app, routes) => {\n", '  app.get("/x", (req, res) => res.end());\n};\n'],
    ["Flask", "app.py", 'for path, view in ROUTES:\n    app.add_url_rule(path, view_func=view, methods=["DELETE"])\n', "", "from flask import Flask\napp = Flask(__name__)\n", '@app.route("/health")\ndef health():\n    return "ok"\n'],
    ["FastAPI", "app.py", 'for path, view in ROUTES:\n    app.add_api_route(path, view, methods=["DELETE"])\n', "", "from fastapi import FastAPI\napp = FastAPI()\n", '@app.get("/health")\ndef health():\n    return "ok"\n'],
    ["Go's own", "main.go", "\tfor _, r := range routes {\n\t\thttp.HandleFunc(r.Path, r.Handler)\n\t}\n", '\thttp.HandleFunc("/pears", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("a")) })\n', 'package main\n\nimport "net/http"\n\nfunc main() {\n', `${HEALTH}\thttp.ListenAndServe(":80", nil)\n}\n`],
    ["Gin", "main.go", "\tfor _, x := range routes {\n\t\tr.Handle(x.Method, x.Path, x.Handler)\n\t}\n", "", 'package main\n\nimport "github.com/gin-gonic/gin"\n\nfunc main() {\n\tr := gin.Default()\n', '\tr.GET("/health", health)\n\tr.Run()\n}\n'],
    ["Laravel", "routes/web.php", "foreach ($routes as $path => $to) { Route::delete($path, $to); }\n", "Route::delete('/pears', [PearController::class, 'gone']);\n", "<?php\n", 'Route::get("/health", fn () => "ok");\n'],
    ["Rails", "config/routes.rb", '  %w[pears plums].each { |n| delete "/#{n}", to: "#{n}#gone" }\n', '  delete "/pears", to: "pears#gone"\n', "Rails.application.routes.draw do\n", '  get "/health", to: "health#show"\nend\n'],
  ])("%s at an address nobody can read is said, with its line", (_, file, unreadable, readable, above, below) => {
    const line = above.split("\n").length - 1 + unreadable.split("\n").findIndex((l) => /\.(?:delete|post|route|add_\w+|Handle\w*)\(|\[r\.method\]|::delete|delete "/.test(l)) + 1;
    expect(unread({ [file]: above + unreadable + below })).toBe(`${file}:${line} ${AT}`);
    expect(unread({ [file]: above + readable + below })).toBe("");
  });
  it.each<[string, Record<string, string>]>([
    ["requests that are sent, settings and stores", { "server.js": `${EXPRESS}const p = app.get(name);\nconst x = cache.get(key, spare);\nmap.delete(key);\naxios.get(url, { headers });\nclient.get(url, (res) => {});\nserver.on("request", fn);\n${HEALTH_JS}` }],
    ["a comment and a text", { "server.js": `${EXPRESS}// app.delete(path, fn);\nconst s = "app.delete(path, fn)";\n${HEALTH_JS}` }],
    ["a page's own router", { "src/x.ts": 'import { router } from "@inertiajs/vue3";\nrouter.post(url, data);\nrouter.get(url, data, { keep: true });\n', "src/y.js": "const router = useRouter();\nrouter.route(x);\nconst app = new Map();\napp.get(key, 1);\n" }],
    ["a list of addresses and a pattern", { "server.js": `${EXPRESS}app.get(["/a", "/b"], (req, res) => res.end());\napp.get(/^\\/pears/, (req, res) => res.end());\n${HEALTH_JS}` }],
    ["a test that asks", { "src/x.ts": "const app = await build();\nawait app.get(url, opts);\nconst api = axios.create();\napi.post(url, data);\n" }],
    ["Go that asks others", { "main.go": `package main\n\nimport "net/http"\n\nfunc main() {\n\tres, _ := http.Get(u)\n\thttp.Post(u, "text/plain", body)\n\tcache.Get(ctx, key)\n${HEALTH}}\n` }],
    ["Rails's short forms", { "config/routes.rb": 'Rails.application.routes.draw do\n  get "a" => "b#c"\n  get :health, on: :member\n  resources :pears, only: %i[index]\n  match "/z", via: :get, to: "y#z"\nend\n' }],
  ])("%s: no such line", (_, files) => expect(unread(files)).toBe(""));
  it("Django's path() at an address from the settings is said beside those that are listed", () => {
    const views = { "site/views.py": 'def home(request):\n    return HttpResponse("a")\n' };
    const urls = (own: string) => ({ ...views, "site/urls.py": `from django.conf import settings\nfrom django.contrib import admin\nfrom django.urls import path\nfrom . import views\nurlpatterns = [\n${own}    path("home", views.home, name="home"),\n]\n` });
    expect(unread(urls("    path(settings.ADMIN_URL, admin.site.urls),\n"))).toBe(`site/urls.py:6 ${AT}`);
    expect(unread(urls(""))).toBe("");
  });

  it.each<[string, Record<string, string>, string]>([
    ["Strapi", { "a.js": 'export const STACK = [{ name: "Strapi", npm: "@strapi/strapi" }];\n// import { createStrapi } from "@strapi/strapi";\n', "b.ts": 'import type { Core } from "@strapi/strapi";\nimport { type Schema } from "@strapi/strapi";\n' }, 'import { createStrapi, type Core } from "@strapi/strapi";\ncreateStrapi().start();\n'],
    ["Feathers", { "a.js": 'const known = ["@feathersjs/express", "@feathersjs/koa"];\n', "b.ts": 'import type { Application } from "@feathersjs/express";\n' }, 'const { feathers } = require("@feathersjs/feathers");\nconst express = require("@feathersjs/express");\nconst app = express(feathers());\n'],
    ["LoopBack", { "a.js": '/* @loopback/rest */\nconst known = "@loopback/rest";\n' }, 'import { RestApplication } from "@loopback/rest";\nnew RestApplication().start();\n'],
  ])("%s is named for an import, never for its name in a text, a list, a comment or a type", (name, files, real) => {
    expect(unread(files)).toBe("");
    expect(unread({ "a.ts": real })).toContain(`This app uses ${name}, whose ways in are not read yet.`);
  });
  it("in other languages too", () => {
    expect(unread({ "c.py": 'NAMES = ["pyramid.config", "tornado.web"]\n# from litestar import Litestar\n"""\nimport gradio\n"""\n' })).toBe("");
    expect(unread({ "d.go": 'package d\n\nvar known = []string{\n\t"github.com/beego/beego/v2",\n\t"github.com/gogf/gf",\n}\n// grpc.NewServer()\n' })).toBe("");
    expect(unread({ "main.go": 'package main\n\nimport (\n\t"github.com/beego/beego/v2/server/web"\n)\n\nfunc main() { web.Run() }\n' })).toContain("This app uses Beego");
  });

  const GONE = 'await env.DB.prepare("DELETE FROM pears").run(); return new Response("ok");';
  // (a table of handlers is what no way in is read from)
  const TABLE = 'const routes = {};\nconst pick = (r) => routes[new URL(r.url).pathname];\n';
  const WRANGLER = { "wrangler.toml": 'name = "pears"\nmain = "src/index.ts"\n' };
  it.each<[string, string]>([
    ["a method", `${TABLE}export default { async fetch(request, env) { const h = pick(request); ${GONE} } };\n`],
    ["a method that is typed", `${TABLE}export default { async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> { const h = pick(request); ${GONE} } } satisfies ExportedHandler<Env>;\n`],
    ["an arrow", `${TABLE}const worker: ExportedHandler<Env> = { fetch: async (request, env) => { const h = pick(request); ${GONE} } };\nexport default worker;\n`],
    ["a function by its short name", `${TABLE}async function fetch(request, env) { const h = pick(request); ${GONE} }\nexport default { fetch };\n`],
    ["the old form", `${TABLE}addEventListener("fetch", (event) => event.respondWith(answer(event.request)));\nasync function answer(request) { const h = pick(request); ${GONE} }\n`],
  ])("a Worker none of whose ways in is read is said: %s", (_, code) => {
    expect(unread({ ...WRANGLER, "src/index.ts": code })).toContain("src/index.ts looks like it answers requests");
    // beside a server whose ways in are listed, too
    const both = { "web/server.js": EXPRESS + HEALTH_JS, "worker/wrangler.toml": WRANGLER["wrangler.toml"], "worker/src/index.ts": code };
    expect(unread(both)).toBe("worker/src/index.ts looks like it answers requests, and no way in was found there. So who may come in there was not checked.");
  });
  it.each<[string, Record<string, string>]>([
    ["one whose app has its ways in listed", { ...WRANGLER, "src/index.ts": 'import { Hono } from "hono";\nconst app = new Hono();\napp.get("/pears", (c) => c.json([]));\nexport default { fetch: app.fetch, scheduled };\n' }],
    ["a page's own service worker", { "server.js": EXPRESS + HEALTH_JS, "src/sw.js": 'self.addEventListener("fetch", (event) => { event.respondWith(caches.match(event.request)); });\n', "client/worker.js": 'self.addEventListener("install", () => self.skipWaiting());\nself.addEventListener("fetch", (event) => {});\n' }],
    ["a front end's helper called fetch", { "src/a.js": 'export default { fetch(id) { return axios.get("/x/" + id); }, get() {} };\n', "src/b.js": "export default { fetch: load, save };\n", "src/c.js": "export default function go() { return fetch(request).then((r) => r); }\n" }],
  ])("%s is not", (_, files) => expect(unread(files)).toBe(""));
  it("takes no time over a file made to be long", () => {
    const from = cpu();
    for (const [file, unit] of [["a.js", "app.get(p, f);\n"], ["b.js", 'app.get("/a", f);\n'], ["c.js", "app.get("], ["d.js", "const app = express("], ["e.js", "export default { fetch"], ["f.py", "app.route("], ["g.py", 'app.route("/a")\n'], ["h.go", "http.HandleFunc("], ["i.php", "Route::get("], ["config/routes.rb", "get "], ["k.js", "import { app "], ["l.js", 'import "@strapi/strapi"']] as const) waysNotRead(repoOf({ [file]: `const app = require("express")();\n${unit.repeat(Math.ceil(400_000 / unit.length))}` }), []);
    expect(cpu() - from).toBeLessThan(12_000);
  }, 60_000);
  it("Sails is told by what the project asks for, not by its own name or a front end's list of pages", () => {
    const pack = (o: object) => ({ "package.json": JSON.stringify(o) });
    expect(unread(pack({ name: "sails", dependencies: { crates: "1.0.0" } }))).toBe("");
    expect(unread({ "config/routes.js": "module.exports.routes = [\n  { path: '/', component: './pears' },\n];\n" })).toBe("");
    expect(unread(pack({ name: "pears", devDependencies: { sails: "1.5.0" } }))).toBe("");
    expect(unread(pack({ name: "pears", dependencies: { sails: "1.5.0" } }))).toContain("This app uses Sails");
    expect(unread({ "config/routes.js": "module.exports.routes = {\n  'POST /pears': 'PearController.create',\n};\n" })).toContain("This app uses Sails");
  });
});
