// `genclass cyber`: the holes in a web app's own JavaScript and TypeScript (src/cyber/web.mjs). Every hole has a safe twin.
import { describe, expect, it } from "vitest";
import * as web from "../src/cyber/web.mjs";
import { isolate } from "./helpers.js";
import { named } from "./cyber-repo.js";

isolate();
const app = (text: string, file = "src/app/api/items/route.ts") => named(web, { "package.json": '{"name":"shop"}', [file]: text });

describe("genclass cyber: what a visitor types, followed into the page", () => {
  const page = (json: string) => `export default async function Page({ searchParams }) {\n  const params = await searchParams;\n  const q = params.q ?? "";\n  const data = { "@type": "WebPage", name: \`Results for "\${q}"\` };\n  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ${json} }} />;\n}\n`;
  it("names JSON put in a script tag without escaping <, and not when it is escaped", () => {
    expect(app(page("JSON.stringify(data)"), "src/app/products/page.tsx")).toEqual({ "script-json-visitor": ["src/app/products/page.tsx:5"] });
    expect(app(page('JSON.stringify(data).replace(/</g, "\\\\u003c")'), "src/app/products/page.tsx")).toEqual({});
  });
  it("accepts one helper that escapes, wherever it is, and names one that does not", () => {
    const at = "src/app/products/page.tsx";
    const uses = (from: string) => `import { jsonForScript } from "${from}";\n${page("jsonForScript(data)")}`;
    const helper = (body: string) => `export function jsonForScript(data: unknown): string {\n  return ${body};\n}\n`;
    const good = helper('JSON.stringify(data).replace(/</g, "\\\\u003c")');
    const files = (more: Record<string, string>) => named(web, { "package.json": '{"name":"shop"}', "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}', ...more });
    expect(files({ [at]: uses("@/lib/json"), "src/lib/json.ts": good })).toEqual({});
    expect(files({ [at]: uses("@/lib"), "src/lib/index.ts": 'export * from "./json";\n', "src/lib/json.ts": good })).toEqual({});
    expect(files({ [at]: uses("@/lib/json"), "src/lib/json.ts": `export const jsonForScript = (data: unknown) =>\n  JSON.stringify(data).replaceAll("<", "\\\\u003c");\n` })).toEqual({});
    // a helper that only turns it into text is the hole itself
    expect(files({ [at]: uses("@/lib/json"), "src/lib/json.ts": helper("JSON.stringify(data)") })).toEqual({ "script-json-visitor": [`${at}:6`] });
  });
  it("a helper that only sounds like escaping is none, and its neighbour's escaping is not its own", () => {
    const at = "src/app/products/page.tsx";
    const html = (helper: string, file = "src/lib/html.ts") => Object.keys(named(web, { "package.json": '{"name":"shop"}', "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}', [file]: helper, [at]: 'import { toHtml } from "@/lib/html";\nexport default async function Page({ searchParams }) {\n  const { q } = await searchParams;\n  return <div dangerouslySetInnerHTML={{ __html: toHtml(q) }} />;\n}\n' }));
    for (const bad of [
      "export const toHtml = (t) => marked.parse(t);\n",
      "export const toHtml = (t) => marked.parse(t, { sanitize: false });\n",
      'export function toHtml(t) {\n  return t.replace(/&lt;/g, "<").replace(/&gt;/g, ">");\n}\n',
      'export function toHtml(t: string, { bold = true }: { bold?: boolean } = {}): string {\n  return t.replace(new RegExp(escapeRegExp("a"), "g"), "<mark>a</mark>");\n}\n',
      "export const toHtml = (t) => unescape(t);\n",
      "export const toHtml = (t) => marked.parse(t);\nasync function escapeCsv(t) { return t; }\nclass Sanitizer {}\n",
      "export function toHtml(t) { return marked.parse(t); } export function escapeHtml(t) { return t; }\n",
      "const processor = unified().use(remarkParse).use(remarkRehype).use(rehypeStringify);\nexport function toHtml(t) {\n  return String(processor.processSync(t));\n}\n",
      "const processor = unified()\n  .use(remarkParse)\n  .use(rehypeSanitize)\n  .use(rehypeRaw)\n  .use(rehypeStringify);\nexport function toHtml(t) {\n  return String(processor.processSync(t));\n}\n",
      "export const toHtml = (t) => he.decode(t);\n",
    ]) expect(html(bad), bad).toEqual(["html-visitor"]);
    for (const good of [
      "export const toHtml = (t) => DOMPurify.sanitize(marked.parse(t));\n",
      "export const toHtml = (t) =>\n  marked\n    .parse(escapeHtml(t))\n    .trim();\n",
      'export function toHtml(t: string, { bold = true }: { bold?: boolean } = {}): string {\n  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");\n}\n',
      'export const toHtml = function (t) {\n  if (!t) {\n    return "";\n  }\n  return xss(t);\n};\n',
      "const processor = unified()\n  .use(remarkParse)\n  .use(remarkRehype)\n  .use(rehypeSanitize)\n  .use(rehypeStringify);\nexport function toHtml(t) {\n  return String(processor.processSync(t));\n}\n",
      'export const toHtml = (t) => he.encode(t).replace(/\\n/g, "<br>");\n',
      'export const toHtml = (t) => encodeHTML(t).replace(/\\n/g, "<br>");\n',
    ]) expect(html(good), good).toEqual([]);
  });
  it("tells stored text apart, and says nothing about a constant", () => {
    const stored = 'export default async function Page({ params }) {\n  const { slug } = await params;\n  const product = await getProduct(slug);\n  const data = { name: product.title };\n  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />;\n}\n';
    expect(app(stored, "src/app/products/[slug]/page.tsx")).toEqual({ "script-json-stored": ["src/app/products/[slug]/page.tsx:5"] });
    expect(app('const org = { "@type": "Organization", name: "Shop" };\nexport default function Page() {\n  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(org) }} />;\n}\n', "src/app/page.tsx")).toEqual({});
  });
});

describe("genclass cyber: what a visitor sends, followed into the server", () => {
  const get = (body: string) => `export async function GET(request) {\n  const id = new URL(request.url).searchParams.get("id");\n  ${body}\n}\n`;
  it("SQL with the value pasted in, not one passed as a parameter", () => {
    expect(app(get("return Response.json(await db.query(`SELECT * FROM orders WHERE id = '${id}'`));"))).toEqual({ "sql-visitor": ["src/app/api/items/route.ts:3"] });
    expect(app(get('return Response.json(await db.query("SELECT * FROM orders WHERE id = $1", [id]));'))).toEqual({});
    expect(app(get("return Response.json(await sql`SELECT * FROM orders WHERE id = ${id}`);"))).toEqual({});
  });
  it("an address the server opens, not one that is checked first", () => {
    expect(app(get("return fetch(id);"))).toEqual({ "fetch-visitor": ["src/app/api/items/route.ts:3"] });
    expect(app(get("if (!isAllowedImage(id)) return new Response(null, { status: 400 });\n  return fetch(id);"))).toEqual({});
    expect(app(get("return fetch(`https://api.example.com/items/${id}`);"))).toEqual({});
  });
  it("a redirect to wherever the link says, not one kept on the site", () => {
    expect(app(get("return Response.redirect(id);"))).toEqual({ "redirect-visitor": ["src/app/api/items/route.ts:3"] });
    expect(app(get('return Response.redirect(new URL("/done", request.url));'))).toEqual({});
  });
  it("an admin route nobody guards, and a webhook that checks nothing", () => {
    expect(app('export async function POST(request) {\n  const b = await request.json();\n  await db.orders.refund(b.id);\n  return Response.json({ ok: true });\n}\n', "src/app/api/admin/refund/route.ts")).toEqual({ "admin-open": ["src/app/api/admin/refund/route.ts:1"] });
    expect(app('export async function POST(request) {\n  await requireAdmin(request);\n  return Response.json({ ok: true });\n}\n', "src/app/api/admin/refund/route.ts")).toEqual({});
    expect(app('export async function POST(request) {\n  const e = await request.json();\n  await markPaid(e.order);\n  return new Response("ok");\n}\n', "src/app/api/webhooks/pay/route.ts")).toEqual({ "webhook-unsigned": ["src/app/api/webhooks/pay/route.ts:1"] });
  });
  it("a file the visitor names, but not inside a fixed folder or under a name from a table", () => {
    const at = "src/routes/files.ts";
    expect(app('app.get("/menu", (req, res) => {\n  const file = String(req.query.file);\n  res.sendFile(path.join(DIR, file));\n});\n', at)).toEqual({ "file-visitor": [`${at}:3`] });
    expect(app('app.get("/menu", (req, res) => {\n  const file = String(req.query.file);\n  res.sendFile(file, { root: DIR }, (err) => err && next(err));\n});\n', at)).toEqual({});
    expect(app('app.post("/up", async (c) => {\n  const form = await c.req.parseBody();\n  const ext = KINDS.get(form.file.type);\n  const stored = `${randomUUID()}${ext}`;\n  await writeFile(path.join(DIR, stored), await form.file.arrayBuffer());\n});\n', at)).toEqual({});
  });
  it("a secret with the browser's prefix", () => {
    expect(app("export const key = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;\n", "src/lib/pay.ts")).toEqual({ "secret-public": ["src/lib/pay.ts:1"] });
    expect(app("export const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;\n", "src/lib/pay.ts")).toEqual({});
    expect(app("export const ai = import.meta.env.VITE_OPENAI_API_KEY;\n", "src/lib/ai.ts")).toEqual({ "secret-public": ["src/lib/ai.ts:1"] });
  });
});
