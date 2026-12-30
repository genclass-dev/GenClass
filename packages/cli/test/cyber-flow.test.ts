// `genclass cyber`: a visitor's words followed through the app's own functions (src/cyber/flow.mjs). Every hole has a safe twin.
import { describe, expect, it } from "vitest";
import * as flow from "../src/cyber/flow.mjs";
import { isolate } from "./helpers.js";
import { named } from "./cyber-repo.js";

isolate();
const app = (files: Record<string, string>) => named(flow, { "package.json": '{"name":"shop"}', ...files });
const lines = (...l: string[]) => `${l.join("\n")}\n`;
const db = { "src/db.js": "export const db = null;\n" };

describe("genclass cyber: SQL written in a function that a route calls", () => {
  const service = (order: string) => ({
    ...db,
    "src/services/items.js": lines('import { db } from "../db.js";', "export async function listItems(owner, options = {}) {", `  const order = ${order};`, "  const sql = `", "    SELECT * FROM items", "    WHERE owner_id = $1", "    ORDER BY ${order}`;", "  const { rows } = await db.query(sql, [owner]);", "  return rows;", "}"),
  });
  const route = (body: string) => ({ "src/routes/items.js": lines('import { Router } from "express";', 'import { listItems } from "../services/items.js";', "export const items = Router();", 'items.get("/items", async (req, res) => {', `  ${body}`, "});") });
  const plain = route("res.json(await listItems(req.user.id, { sort: req.query.sort }));");

  it("names the line where the words are pasted in, whichever file they come from", () => {
    expect(app({ ...service("options.sort || 'id'"), ...plain })).toEqual({ "sql-passed": ["src/services/items.js:7"] });
  });
  it("says nothing when the column is looked up, compared or listed on the way", () => {
    expect(app({ ...service("({ name: 'name', price: 'price_cents' })[options.sort] ?? 'id'"), ...plain })).toEqual({});
    expect(app({ ...service("options.sort === 'price' ? 'price_cents' : 'id'"), ...plain })).toEqual({});
    expect(app({ ...service("options.sort"), ...route('if (!["id", "name"].includes(req.query.sort)) return res.status(400).end();\n  res.json(await listItems(req.user.id, { sort: req.query.sort }));') })).toEqual({});
  });
  it("a check of one field says nothing about another", () => {
    expect(app({ ...service("options.sort"), ...route("const q = req.query;\n  if (!isEmail(q.owner)) return res.status(400).end();\n  res.json(await listItems(req.user.id, q));") })).toEqual({ "sql-passed": ["src/services/items.js:7"] });
    expect(app({ ...service("options.sort"), ...route("const q = req.query;\n  if (!isColumn(q.sort)) return res.status(400).end();\n  res.json(await listItems(req.user.id, q));") })).toEqual({});
  });
  it("a text put together piece by piece, not one with parameters", () => {
    const model = (add: string) => ({ ...db, "src/models/product.js": lines('const { db } = require("../db");', "exports.search = async (term) => {", '  let sql = "SELECT * FROM products WHERE active = 1";', "  const params = [];", `  if (term) ${add}`, "  const [rows] = await db.query(sql, params);", "  return rows;", "};") });
    const use = { "src/routes/products.js": lines('const router = require("express").Router();', 'const Product = require("../models/product");', 'router.get("/", async (req, res) => res.json(await Product.search(req.query.q)));', "module.exports = router;") };
    expect(app({ ...model(`sql += " AND name LIKE '%" + term + "%'";`), ...use })).toEqual({ "sql-passed": ["src/models/product.js:5"] });
    expect(app({ ...model('sql += " AND name LIKE ?", params.push("%" + term + "%");'), ...use })).toEqual({});
  });
  it("names of columns taken from the body, not from a list or a fixed object", () => {
    const save = (call: string, first = "") => ({
      ...db,
      "src/lib/people.ts": lines('import { db } from "../db";', "export async function savePerson(id: string, data: Record<string, unknown>) {", `  const keys = Object.keys(data)${first};`, '  const set = keys.map((key, i) => `${key} = $${i + 2}`).join(", ");', "  return db.query(`UPDATE people SET ${set} WHERE id = $1`, [id, ...keys.map((k) => data[k])]);", "}"),
      "src/app/api/people/[id]/route.ts": lines('import { savePerson } from "@/lib/people";', "export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {", "  const { id } = await params;", "  const body = await request.json();", `  await savePerson(id, ${call});`, "  return Response.json({ ok: true });", "}"),
    });
    expect(app(save("body"))).toEqual({ "sql-passed": ["src/lib/people.ts:4"] });
    expect(app(save("{ name: body.name, phone: body.phone }"))).toEqual({});
    expect(app(save("body", '.filter((key) => ["name", "phone"].includes(key))'))).toEqual({});
  });
  it("classes, a repository that extends another, and a schema that lets only a few words in", () => {
    const base = { "src/repos/base.ts": lines("export class BaseRepository {", "  constructor(protected readonly pool: Pool, protected readonly table: string) {}", "  async page(orderBy: string) {", "    const { rows } = await this.pool.query(`SELECT * FROM ${this.table} ORDER BY ${orderBy}`);", "    return rows;", "  }", "}"), "src/repos/customers.ts": lines('import { BaseRepository } from "./base";', "export class CustomerRepository extends BaseRepository {}") };
    const server = (sort: string) => ({ "src/server/customers.ts": lines('import { z } from "zod";', 'import { CustomerRepository } from "../repos/customers";', 'const customers = new CustomerRepository(pool, "customers");', "export const customersRouter = router({", `  list: protectedProcedure.input(z.object({ sort: ${sort} })).query(({ input }) => customers.page(input.sort)),`, "});") });
    expect(app({ ...base, ...server("z.string().max(40)") })).toEqual({ "sql-passed": ["src/repos/base.ts:4"] });
    expect(app({ ...base, ...server('z.enum(["name", "created_at"])') })).toEqual({});
  });
  it("a number in the text is not a hole", () => {
    const page = (n: string) => ({ ...db, "src/lib/page.js": lines('import { db } from "../db.js";', "export const page = (n) => db.query(`SELECT * FROM items LIMIT 20 OFFSET ${n}`);"), "src/routes/list.js": lines('import { page } from "../lib/page.js";', `app.get("/list", async (req, res) => res.json(await page(${n})));`) });
    expect(app(page("req.query.from"))).toEqual({ "sql-passed": ["src/lib/page.js:2"] });
    expect(app(page("Number(req.query.from)"))).toEqual({});
  });
});

describe("genclass cyber: a command, a file and a template a route hands on", () => {
  it("a command line with the words in it, not a list of arguments", () => {
    const route = { "src/routes/video.js": lines('const video = require("../services/video");', 'router.post("/thumb", (req, res) => {', "  video.thumbnail(req.body.time);", "  res.sendStatus(202);", "});") };
    const service = (run: string) => ({ "src/services/video.js": lines('const { exec, execFile } = require("child_process");', "function thumbnail(time) {", `  ${run}`, "}", "module.exports = { thumbnail };") });
    expect(app({ ...route, ...service("exec(`ffmpeg -i in.mp4 -ss ${time} out.png`);") })).toEqual({ "command-passed": ["src/services/video.js:3"] });
    expect(app({ ...route, ...service('execFile("ffmpeg", ["-i", "in.mp4", "-ss", time, "out.png"]);') })).toEqual({});
    expect(app({ ...route, ...service("if (!/^\\d+$/.test(time)) return;\n  exec(`ffmpeg -i in.mp4 -ss ${time} out.png`);") })).toEqual({});
  });
  it("a shell that goes by the app's own name for it", () => {
    const shell = { "src/lib/shell.ts": lines('import { exec } from "node:child_process";', 'import { promisify } from "node:util";', "export const sh = promisify(exec);") };
    const git = (line: string) => ({ "src/services/git.ts": lines('import { sh } from "../lib/shell";', `export const clone = (url: string) => sh(${line});`), "src/routes/import.ts": lines('import { clone } from "../services/git";', 'router.post("/import", async (req, res) => res.json(await clone(req.body.repo)));') });
    expect(app({ ...shell, ...git("`git clone ${url} /tmp/repo`") })).toEqual({ "command-passed": ["src/services/git.ts:2"] });
    expect(app({ ...shell, ...git('"git fetch --all"') })).toEqual({});
  });
  it("a file by the visitor's name, not one kept in its folder or with a fixed ending", () => {
    const route = { "src/routes/files.ts": lines('import { readUpload } from "../services/files";', 'router.get("/files", async (req, res) => {', "  res.end(await readUpload(req.query.name as string));", "});") };
    const service = (body: string) => ({ "src/services/files.ts": lines('import fs from "fs/promises";', 'import path from "path";', 'const ROOT = path.join(process.cwd(), "uploads");', "export async function readUpload(name: string) {", `  ${body}`, "}") });
    expect(app({ ...route, ...service("return fs.readFile(path.join(ROOT, name));") })).toEqual({ "file-passed": ["src/services/files.ts:5"] });
    expect(app({ ...route, ...service("return fs.readFile(path.join(ROOT, path.basename(name)));") })).toEqual({});
    expect(app({ ...route, ...service("const full = path.resolve(ROOT, name);\n  if (!full.startsWith(ROOT + path.sep)) throw new Error();\n  return fs.readFile(full);") })).toEqual({});
    expect(app({ ...route, ...service("return fs.readFile(path.join(ROOT, `${name}.md`));") })).toEqual({});
  });
  it("a template that a visitor wrote, not one of the app's own", () => {
    const mailer = { "src/mailer.js": lines('import Handlebars from "handlebars";', "export function render(source, data) {", "  return Handlebars.compile(source)(data);", "}") };
    const route = (call: string) => ({ "src/routes/preview.js": lines('import { render } from "../mailer.js";', 'router.post("/preview", (req, res) => {', `  res.json({ html: ${call} });`, "});") });
    expect(app({ ...mailer, ...route('render(req.body.template, { name: "Ada" })') })).toEqual({ "code-passed": ["src/mailer.js:3"] });
    expect(app({ ...mailer, ...route('render("Hello {{name}}", { name: req.body.name })') })).toEqual({});
  });
});

describe("genclass cyber: an address the server opens for a visitor", () => {
  const preview = (body: string) => ({ "src/lib/preview.ts": lines("export async function preview(link: string) {", `  ${body}`, "}"), "src/app/api/preview/route.ts": lines('import { preview } from "@/lib/preview";', "export async function GET(request: Request) {", '  const link = new URL(request.url).searchParams.get("link");', '  if (!link) return new Response("Missing", { status: 400 });', "  return Response.json(await preview(link));", "}") });
  it("any address, also when only its first letters are looked at", () => {
    expect(app(preview("return (await fetch(link)).text();"))).toEqual({ "fetch-passed": ["src/lib/preview.ts:2"] });
    expect(app(preview("if (!/^https?:\\/\\//.test(link)) throw new Error();\n  return (await fetch(link)).text();"))).toEqual({ "fetch-passed": ["src/lib/preview.ts:3"] });
  });
  it("not one whose host is checked or fixed", () => {
    expect(app(preview('if (!["example.com"].includes(new URL(link).hostname)) throw new Error();\n  return (await fetch(link)).text();'))).toEqual({});
    expect(app(preview("return (await fetch(`https://api.example.com/pages/${link}`)).text();"))).toEqual({});
  });
  it("one that waits in a queue until a worker takes it", () => {
    const queue = (check = "") => ({ "src/routes/import.ts": lines('import { Queue } from "bullmq";', 'export const imports = new Queue("imports");', 'router.post("/import", async (req, res) => {', '  await imports.add("feed", { feedUrl: req.body.feedUrl });', "  res.status(202).end();", "});"), "src/worker.ts": lines('import { Worker } from "bullmq";', 'new Worker("imports", async (job) => {', `  ${check}const res = await fetch(job.data.feedUrl);`, "  return res.status;", "});") });
    expect(app(queue())).toEqual({ "fetch-passed": ["src/worker.ts:3"] });
    expect(app(queue("await assertPublicHost(job.data.feedUrl); "))).toEqual({});
  });
  it("one that was saved first and is opened later, not when nobody outside can save it or it is checked", () => {
    const save = (value: string) => ({ "src/routes/settings.js": lines('import { db } from "../db.js";', 'router.put("/webhook", async (req, res) => {', `  await db.query("UPDATE shops SET webhook_url = $1 WHERE id = $2", [${value}, req.user.shopId]);`, "  res.json({ ok: true });", "});") });
    const send = (check = "") => ({ ...db, "src/jobs/notify.js": lines('import { db } from "../db.js";', "export async function notify(shopId, event) {", '  const { rows } = await db.query("SELECT webhook_url FROM shops WHERE id = $1", [shopId]);', `  ${check}await fetch(rows[0].webhook_url, { method: "POST", body: JSON.stringify(event) });`, "}") });
    expect(app({ ...save("req.body.webhookUrl"), ...send() })).toEqual({ "fetch-saved": ["src/jobs/notify.js:4"] });
    expect(app(send())).toEqual({});
    expect(app({ ...save("req.body.webhookUrl"), ...send("await assertPublicUrl(rows[0].webhook_url); ") })).toEqual({});
  });
});

describe("genclass cyber: HTML put together as a text", () => {
  const layout = (title: string) => ({ "src/views/layout.js": lines("export const esc = (s) => String(s).replace(/[&<>\"']/g, (c) => `&#${c.charCodeAt(0)};`);", "export function layout(title, body) {", "  return `<!doctype html>", "<html>", `<head><title>\${${title}}</title></head>`, "<body>${body}</body>", "</html>`;", "}") });
  it("what is in the address, sent back as a page, not when it is escaped", () => {
    const search = { "src/routes/search.js": lines('import { layout } from "../views/layout.js";', 'router.get("/search", (req, res) => {', '  res.send(layout("Results for " + req.query.q, "<p>None</p>"));', "});") };
    expect(app({ ...layout("title"), ...search })).toEqual({ "html-passed": ["src/routes/search.js:3"] });
    expect(app({ ...layout("esc(title)"), ...search })).toEqual({});
  });
  it("what somebody saved, shown to whoever opens the page, not when it is escaped or nobody can save it", () => {
    const save = { "src/routes/reviews.js": lines('import { db } from "../db.js";', 'router.post("/reviews", async (req, res) => {', '  const comment = String(req.body?.comment ?? "").slice(0, 400);', '  await db.query("INSERT INTO reviews (shop_id, comment) VALUES ($1, $2)", [req.body.shopId, comment]);', "  res.status(201).end();", "});") };
    const show = (text: string) => ({ ...db, ...layout("esc(title)"), "src/routes/admin.js": lines('import { db } from "../db.js";', 'import { esc, layout } from "../views/layout.js";', "function card(review) {", `  const text = ${text}.replace(/\\n/g, "<br>");`, "  return `<li><b>${esc(review.stars)}</b> ${text}</li>`;", "}", 'router.get("/reviews", async (req, res) => {', '  const { rows } = await db.query("SELECT stars, comment FROM reviews WHERE shop_id = $1", [req.user.shopId]);', '  res.send(layout("Reviews", `<ul>${rows.map(card).join("")}</ul>`));', "});") });
    expect(app({ ...save, ...show("review.comment.trim()") })).toEqual({ "html-saved": ["src/routes/admin.js:5"] });
    expect(app({ ...save, ...show("esc(review.comment)") })).toEqual({});
    expect(app(show("review.comment.trim()"))).toEqual({});
  });
});

describe("genclass cyber: the shapes the way through an app comes in", () => {
  const LIST = "SELECT * FROM orders ORDER BY ${sort}";
  const orders = { ...db, "src/orders.js": lines('import { db } from "./db.js";', `export const list = (sort) => db.query(\`${LIST}\`);`) };
  const at = { "sql-passed": ["src/orders.js:2"] };
  const route = (body: string, imports = 'import { list } from "./orders.js";', before = "") => ({ "src/routes.js": lines('import { Router } from "express";', imports, "export const router = Router();", `router.get("/orders/:name", ${before}async (req, res) => {`, ...body.split("\n").map((l) => `  ${l}`), "});") });
  const direct = "res.json(await list(req.query.sort));";

  it("functions handed out by their names: from a maker, in an object, by default", () => {
    const fns = ["async function list(sort) {", `  const { rows } = await pool.query(\`${LIST}\`);`, "  return rows;", "}"];
    const made = { ...db, "src/orders.js": lines("export function makeOrders(pool) {", ...fns, "  return { list };", "}") };
    const use = (arg: string) => route(`res.json(await orders.list(${arg}));`, 'import { makeOrders } from "./orders.js";\nimport { pool } from "./db.js";\nconst orders = makeOrders(pool);');
    expect(app({ ...made, ...use("req.query.sort") })).toEqual({ "sql-passed": ["src/orders.js:3"] });
    expect(app({ ...made, ...use('req.query.sort === "date" ? "created_at" : "id"') })).toEqual({});
    for (const out of ["export default { list };", "export const orders = { list };"]) {
      expect(app({ ...db, "src/orders.js": lines('import { pool } from "./db.js";', ...fns, out), ...route("res.json(await orders.list(req.query.sort));", `import ${out.includes("default") ? "orders" : "{ orders }"} from "./orders.js";`) }), out).toEqual({ "sql-passed": ["src/orders.js:3"] });
    }
  });
  it("a service made in the file that puts the app together", () => {
    const service = { ...db, "src/order.service.js": lines("export class OrderService {", "  constructor(pool) { this.pool = pool; }", `  search(sort) { return this.pool.query(\`${LIST}\`); }`, "}"), "src/container.js": lines('import { OrderService } from "./order.service.js";', 'import { pool } from "./db.js";', "export const shop = new OrderService(pool);") };
    expect(app({ ...service, ...route("res.json(await shop.search(req.query.sort));", 'import { shop } from "./container.js";') })).toEqual({ "sql-passed": ["src/order.service.js:3"] });
    expect(app({ ...service, ...route('await shop.search("id");\nres.json(await index.search(req.query.sort));', 'import { shop } from "./container.js";\nimport { index } from "./search.js";') })).toEqual({});
  });
  it("a method called delete, and a path that is the visitor's own list of folders", () => {
    const storage = (check = "") => ({ "src/storage.ts": lines('import fs from "node:fs/promises";', 'import path from "node:path";', "export class Storage {", "  private locate(key: string) {", `    ${check}return path.join(this.root, key);`, "  }", "  async delete(key: string) {", "    await fs.unlink(this.locate(key));", "  }", "}"), "app/docs/[...path]/route.ts": lines('import { Storage } from "../../../src/storage";', "const storage = new Storage();", "export async function DELETE(_: Request, { params }: { params: Promise<{ path: string[] }> }) {", "  const { path } = await params;", '  await storage.delete(path.map(decodeURIComponent).join("/"));', "  return new Response(null, { status: 204 });", "}") });
    expect(app(storage())).toEqual({ "file-passed": ["src/storage.ts:8"] });
    expect(app(storage('if (key.includes("..")) throw new Error("outside"); '))).toEqual({});
  });
  it("a name that only sounds like a check or a keyword", () => {
    const git = (check = "") => ({ "src/git.js": lines('import { exec } from "node:child_process";', "export const importBranch = (branch) => new Promise((done) => {", `  ${check}exec(\`git checkout \${branch}\`, () => done());`, "});"), ...route("await checkoutBranch(req.query.status);\nres.sendStatus(204);", 'import { importBranch } from "./git.js";\nconst checkoutBranch = (branch) => importBranch(branch);') });
    expect(app(git())).toEqual({ "command-passed": ["src/git.js:3"] });
    expect(app(git("assertBranch(branch); "))).toEqual({});
  });
  it("a shell kept in a class", () => {
    const dns = (line: string) => ({ "src/dns.js": lines('import { exec } from "child_process";', 'import * as util from "util";', "export class Dns {", "  run = util.promisify(exec);", `  resolve(domain) { return this.run(${line}); }`, "}"), ...route("res.json(await dns.resolve(req.query.domain));", 'import { Dns } from "./dns.js";\nconst dns = new Dns();') });
    expect(app(dns("`dig +short ${domain}`"))).toEqual({ "command-passed": ["src/dns.js:5"] });
    expect(app(dns('"dig +short example.com"'))).toEqual({});
  });
  it("text that a class collects before it is used", () => {
    const query = { ...db, "src/query.js": lines('import { pool } from "./db.js";', "export class Query {", "  constructor(table) { this.table = table; this.parts = []; }", "  where(text) { this.parts.push(text); return this; }", '  run() { return pool.query(`SELECT * FROM ${this.table} WHERE ${this.parts.join(" AND ")}`); }', "}") };
    const use = (text: string) => route(`res.json(await new Query("orders").where(${text}).run());`, 'import { Query } from "./query.js";');
    expect(app({ ...query, ...use("`name = '${req.query.name}'`") })).toEqual({ "sql-passed": ["src/query.js:5"] });
    expect(app({ ...query, ...use('"active = 1"') })).toEqual({});
  });

  it("a check that stands in front of the route, not a function that only looks", () => {
    const door = (body: string) => ({ "src/door.js": lines('import { z } from "zod";', 'const SORTS = ["id", "name"];', 'const Query = z.object({ sort: z.enum(["id", "name"]) });', body) });
    const mine = 'import { list } from "./orders.js";\nimport { door } from "./door.js";';
    expect(app({ ...orders, ...door("export const door = (req, res, next) => { console.log(req.query.sort); next(); };"), ...route(direct, mine, "door, ") })).toEqual(at);
    expect(app({ ...orders, ...door("export const door = (req, res, next) => (SORTS.includes(req.query.sort) ? next() : res.sendStatus(400));"), ...route(direct, mine, "door, ") })).toEqual({});
    expect(app({ ...orders, ...door("export const door = (req, res, next) => { req.query = Query.parse(req.query); next(); };"), ...route(direct, mine, "door, ") })).toEqual({});
    expect(app({ ...orders, ...door("export const door = (list) => (req, res, next) => (list.includes(req.query.sort) ? next() : res.sendStatus(400));"), ...route(direct, mine, 'door(["id"]), ') })).toEqual({});
    expect(app({ ...orders, ...door("export const door = (req, res, next) => (SORTS.includes(req.query.sort) ? next() : res.sendStatus(400));"), "src/routes.js": route(direct, mine)["src/routes.js"].replace("Router();", "Router();\nrouter.use(door);") })).toEqual({});
  });
  it("a small helper that lets only a list through, and what a signed token says", () => {
    const pick = { "src/pick.js": lines("export const oneOf = (value, list, other) => (list.includes(value) ? value : other);") };
    expect(app({ ...orders, ...pick, ...route('res.json(await list(oneOf(req.query.sort, ["id", "name"], "id")));', 'import { list } from "./orders.js";\nimport { oneOf } from "./pick.js";') })).toEqual({});
    expect(app({ ...orders, ...route('const known = ["id", "name"].some((name) => name === req.query.sort);\nif (!known) return res.sendStatus(400);\n' + direct) })).toEqual({});
    const token = (check: string) => ({ "src/token.js": lines('import { createHmac } from "node:crypto";', 'const sign = (data) => createHmac("sha256", process.env.LINK_KEY).update(data).digest("hex");', "export function open(token) {", '  const [data, sig] = token.split(".");', `  ${check}`, '  return JSON.parse(Buffer.from(data, "base64url").toString());', "}") });
    const use = route("const { sort } = open(req.query.token);\nres.json(await list(sort));", 'import { list } from "./orders.js";\nimport { open } from "./token.js";');
    expect(app({ ...orders, ...token("if (!sig) return {};"), ...use })).toEqual(at);
    expect(app({ ...orders, ...token("if (sign(data) !== sig) return {};"), ...use })).toEqual({});
  });
  it("an address saved in one table is not the one of another", () => {
    const files = (table: string) => ({ "src/routes.js": lines('import { prisma } from "./prisma.js";', 'router.post("/x", async (req, res) => {', `  await prisma.${table}.create({ data: { url: req.body.url } });`, "  res.sendStatus(201);", "});"), "src/jobs/ping.js": lines('import { prisma } from "../prisma.js";', "export async function ping() {", "  for (const monitor of await prisma.monitor.findMany()) await fetch(monitor.url);", "}") });
    expect(app(files("monitor"))).toEqual({ "fetch-saved": ["src/jobs/ping.js:3"] });
    expect(app(files("bookmark"))).toEqual({});
  });
  it("a long empty file takes no time", () => {
    const start = process.cpuUsage();
    app({ ...orders, "src/routes.js": `import { list } from "./orders.js";\nrouter.get("/x", async (req, res) => {\n  const sort = req.query.sort;\n  await list(sort);\n${" ".repeat(300_000)}\n});\n` });
    expect(process.cpuUsage(start).user / 1000).toBeLessThan(1500);
  });
});

describe("genclass cyber: the rules themselves", () => {
  it("each has a score, a reason and what to write instead, in plain signs", () => {
    for (const [id, rule] of Object.entries(flow.RULES)) {
      expect(rule.score, id).toBeGreaterThanOrEqual(40);
      expect(rule.score, id).toBeLessThanOrEqual(100);
      expect(`${rule.title} ${rule.why} ${rule.fix}`, id).not.toMatch(/[\u2013\u2014]|!(?=\s|$)/);
      expect(rule.cwe.length, id).toBeGreaterThan(0);
    }
  });
});
