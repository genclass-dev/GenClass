// `genclass cyber`: the ways into the app, what stands in front of them, and the few that are clearly open
// (src/cyber/doors.mjs). Every hole has a safe twin; the maps are written out whole, so that a lost route shows.
import { describe, expect, it } from "vitest";
import * as doors from "../src/cyber/doors.mjs";
import { signedBySender, unheeded } from "../src/cyber/doors-words.mjs";
import * as packs from "../src/cyber/packs.mjs";
import { isolate } from "./helpers.js";
import { growth, named, repoOf } from "./cyber-repo.js";

isolate();

type Door = { way: string; method: string | null; kind: string; file: string; line: number; takes: string[]; does: string[]; auth: string; by: string | null; limit: boolean; captcha: boolean; checks: boolean; open: boolean };
const SIGNS_IN = { "package.json": '{"name":"shop","dependencies":{"next":"16.0.0","next-auth":"4.24.0"}}' };
const PLAIN = { "package.json": '{"name":"shop"}' };
/** The rules named in an app where people sign in. */
const app = (files: Record<string, string>) => named(doors, { ...SIGNS_IN, ...files });
const mapOf = (files: Record<string, string>) => doors.doors(repoOf({ ...PLAIN, ...files })) as { doors: Door[]; gate: { file: string; line: number; covers: string[] | null } | null };
/** The map in short: "POST /api/x checked". */
const map = (files: Record<string, string>) => mapOf(files).doors.map((d) => `${d.method ?? "ANY"} ${d.way} ${d.auth}`);
const one = (files: Record<string, string>) => {
  const list = mapOf(files).doors;
  expect(list).toHaveLength(1);
  return list[0];
};

describe("genclass cyber doors: Next.js", () => {
  it("app router: one door for each method, its address, what it takes, what it does and the check in it", () => {
    const list = mapOf({
      "src/app/api/orders/[id]/route.ts": 'import { getServerSession } from "next-auth";\nexport async function GET(req, { params }) {\n  const session = await getServerSession();\n  if (!session) return new Response(null, { status: 401 });\n  return Response.json(await prisma.order.findUnique({ where: { id: params.id } }));\n}\nexport const DELETE = async (req, { params }) => {\n  await prisma.order.delete({ where: { id: params.id } });\n  return Response.json({ ok: true });\n};\n',
      "src/app/(shop)/api/search/route.ts": 'export async function GET(req) {\n  const q = new URL(req.url).searchParams.get("q");\n  return Response.json(await prisma.product.findMany({ where: { name: q } }));\n}\n',
    }).doors;
    expect(list).toEqual([
      expect.objectContaining({ way: "/api/orders/:id", method: "DELETE", kind: "api", file: "src/app/api/orders/[id]/route.ts", line: 7, takes: ["path"], does: ["deletes"], auth: "none seen", by: null, open: false }),
      expect.objectContaining({ way: "/api/orders/:id", method: "GET", line: 2, does: ["reads"], auth: "checked", by: "getServerSession" }),
      expect.objectContaining({ way: "/api/search", method: "GET", takes: ["query"], does: ["reads"], auth: "none seen", open: true }),
    ]);
    expect(Object.keys(list[0])).not.toContain("seen");
  });
  it("pages router, server actions in a file and in a page, and a page that takes a search", () => {
    expect(
      map({
        "pages/api/users/[id].ts": 'export default async function handler(req, res) {\n  if (req.method !== "DELETE") return res.status(405).end();\n  const user = await getUserFromRequest(req);\n  res.json({});\n}\n',
        "app/actions.ts": '"use server";\nimport { auth } from "@/auth";\nexport async function removeItem(id: string) {\n  const session = await auth();\n  if (!session) throw new Error("no");\n  await db.item.delete({ where: { id } });\n}\n',
        "app/notes/page.tsx": 'export default async function Page({ searchParams }) {\n  const { q } = await searchParams;\n  async function save(formData: FormData) {\n    "use server";\n    await db.note.create({ data: { text: formData.get("text") } });\n  }\n  return <form action={save}>{q}</form>;\n}\n',
      }),
    ).toEqual(["DELETE /api/users/:id checked", "GET /notes none seen", "POST removeItem() checked", "POST save() none seen"]);
  });
  it("a check two steps away, through a helper, a barrel and tsconfig's prefix", () => {
    const d = one({
      "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
      "src/app/api/notes/route.ts": 'import { load } from "@/lib";\nexport async function POST(req) {\n  const me = await load(req);\n  await db.note.create({ data: { by: me.id, text: (await req.json()).text } });\n  return Response.json({});\n}\n',
      "src/lib/index.ts": 'export * from "./load";\n',
      "src/lib/load.ts": 'import { requireUser } from "./session";\nexport async function load(req) {\n  return requireUser(req);\n}\n',
      "src/lib/session.ts": 'export async function requireUser(req) {\n  const user = await db.session.findUser(req.cookies.get("session")?.value);\n  if (!user) throw new Error("401");\n  return user;\n}\n',
    });
    expect(d).toMatchObject({ way: "/api/notes", auth: "checked", by: "requireUser", takes: ["body"], does: ["writes"] });
  });
  it("a wrapper around the handler, and the @/ prefix of an app in a folder of its own", () => {
    const files = {
      "apps/web/app/api/admin/items/route.ts": 'import { adminRoute } from "@/lib/route";\nexport const POST = adminRoute<null, { id: string }>(async ({ body }) => {\n  await db.item.update({ where: { id: body.id }, data: {} });\n  return Response.json({});\n});\n',
      "apps/web/lib/route.ts": 'import { requireAdmin } from "./admin";\nexport function adminRoute<P, B>(handler: (x: { body: B }) => Promise<Response>): (req: Request) => Promise<Response> {\n  return async (req) => {\n    await requireAdmin(req);\n    return handler({ body: await req.json() });\n  };\n}\n',
      "apps/web/lib/admin.ts": 'export async function requireAdmin(req: Request) {\n  const me = await db.session.find(req.headers.get("cookie"));\n  if (me?.role !== "admin") throw new Error("no");\n}\n',
    };
    expect(one(files)).toMatchObject({ way: "/api/admin/items", auth: "checked", by: "requireAdmin" });
  });
  it("a shared secret and a signature are told apart from a person's sign-in", () => {
    expect(
      map({
        "app/api/cron/clean/route.ts": 'export async function GET(req) {\n  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return new Response("no", { status: 401 });\n  await db.session.deleteMany({ where: { old: true } });\n  return Response.json({});\n}\n',
        "app/api/stripe/webhook/route.ts": 'export async function POST(req) {\n  const event = stripe.webhooks.constructEvent(await req.text(), req.headers.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET);\n  await db.order.update({ where: { id: event.id }, data: {} });\n  return Response.json({});\n}\n',
      }),
    ).toEqual(["GET /api/cron/clean secret", "POST /api/stripe/webhook signature"]);
  });
  it("a key of the app's own that only pays for a call is not a check", () => {
    const d = one({ "app/api/chat/route.ts": 'export async function POST(req) {\n  const key = process.env.OPENAI_API_KEY;\n  if (key === undefined) return new Response("no key", { status: 500 });\n  const lang = req.headers.get("accept-language");\n  const r = await fetch("https://api.openai.com/v1/chat/completions", { headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ lang }) });\n  if (r.status === 429) return new Response("busy", { status: 503 });\n  return r;\n}\n' });
    expect(d).toMatchObject({ auth: "none seen", limit: false, does: ["model"] });
  });
});

describe("genclass cyber doors: the file that stands in front (the gate)", () => {
  const route = 'export async function POST(req) {\n  await db.item.create({ data: await req.json() });\n  return Response.json({});\n}\n';
  const routes = { "src/app/api/items/route.ts": route, "src/app/api/health/route.ts": route, "src/app/dashboard/api/route.ts": route };
  const gate = (text: string) => {
    const m = mapOf({ ...routes, "src/middleware.ts": text });
    return { auth: Object.fromEntries(m.doors.map((d) => [d.way, d.auth])), gate: m.gate };
  };
  it("reads the matcher", () => {
    const g = gate('export { default } from "next-auth/middleware";\nexport const config = { matcher: ["/dashboard/:path*", "/api/items"] };\n');
    expect(g.auth).toEqual({ "/api/health": "none seen", "/api/items": "gate", "/dashboard/api": "gate" });
    expect(g.gate).toEqual({ file: "src/middleware.ts", line: 1, covers: ["/dashboard/:path*", "/api/items"] });
  });
  it("reads a matcher that leaves some paths out", () => {
    const g = gate('import { auth } from "@/auth";\nexport default auth((req) => {\n  if (!req.auth) return Response.redirect(new URL("/login", req.url));\n});\nexport const config = { matcher: ["/((?!api/health|_next/static|favicon.ico).*)"] };\n');
    expect(g.auth).toEqual({ "/api/health": "none seen", "/api/items": "gate", "/dashboard/api": "gate" });
  });
  it("reads a list of public paths, and one of protected paths", () => {
    const open = gate('import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";\nconst isPublicRoute = createRouteMatcher(["/", "/api/health(.*)"]);\nexport default clerkMiddleware(async (auth, req) => {\n  if (!isPublicRoute(req)) await auth.protect();\n});\n');
    expect(open.auth).toEqual({ "/api/health": "none seen", "/api/items": "gate", "/dashboard/api": "gate" });
    const closed = gate('import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";\nconst isProtectedRoute = createRouteMatcher(["/dashboard(.*)"]);\nexport default clerkMiddleware(async (auth, req) => {\n  if (isProtectedRoute(req)) await auth.protect();\n});\n');
    expect(closed.auth).toEqual({ "/api/health": "none seen", "/api/items": "none seen", "/dashboard/api": "gate" });
  });
  it("reads tested paths, and a branch that lets some of them through", () => {
    const g = gate('import { NextResponse } from "next/server";\nexport async function middleware(req) {\n  const { pathname } = req.nextUrl;\n  if (pathname.startsWith("/api/health")) return NextResponse.next();\n  if (pathname.startsWith("/dashboard") || pathname.startsWith("/api")) {\n    if (!(await sessions.find(req.cookies.get("session")?.value))) return NextResponse.redirect(new URL("/login", req.url));\n  }\n  return NextResponse.next();\n}\n');
    expect(g.auth).toEqual({ "/api/health": "none seen", "/api/items": "gate", "/dashboard/api": "gate" });
    expect(g.gate?.covers).toEqual(["/dashboard*", "/api*"]);
  });
  it("a middleware file that turns nobody away is not a gate", () => {
    const g = gate('import { NextResponse } from "next/server";\nexport function middleware(req) {\n  const res = NextResponse.next();\n  res.headers.set("x-path", req.nextUrl.pathname);\n  return res;\n}\n');
    expect(g.gate).toBeNull();
    expect(g.auth["/api/items"]).toBe("none seen");
  });
});

describe("genclass cyber doors: the other frameworks whose folders are routes", () => {
  it("SvelteKit: endpoints, form actions, load, and hooks.server.ts", () => {
    const files = {
      "src/routes/api/posts/[id]/+server.ts": 'export const DELETE = async ({ params, locals }) => {\n  if (!locals.user) throw error(401);\n  await db.delete(posts).where(eq(posts.id, params.id));\n  return new Response();\n};\n',
      "src/routes/notes/+page.server.ts": 'export const load = async ({ url }) => ({ q: url.searchParams.get("q") });\nexport const actions = {\n  default: async ({ request }) => {\n    const data = await request.formData();\n    await db.insert(notes).values({ text: data.get("text") });\n  },\n  remove: async ({ request, locals }) => {\n    if (!locals.user) return fail(401);\n  },\n};\n',
    };
    expect(map(files)).toEqual(["DELETE /api/posts/:id checked", "GET /notes none seen", "POST /notes none seen", "POST /notes?/remove checked"]);
    const hook = 'import { redirect } from "@sveltejs/kit";\nexport const handle = async ({ event, resolve }) => {\n  const session = await sessions.find(event.cookies.get("session"));\n  if (event.url.pathname.startsWith("/notes") && !session) throw redirect(303, "/login");\n  return resolve(event);\n};\n';
    expect(map({ ...files, "src/hooks.server.ts": hook })).toContain("POST /notes gate");
  });
  it("Nuxt and Nitro: the method in the file's name, and server/middleware", () => {
    const files = {
      "server/api/items/[id].delete.ts": 'export default defineEventHandler(async (event) => {\n  const id = getRouterParam(event, "id");\n  await db.delete(items).where(eq(items.id, id));\n});\n',
      "server/api/me.get.ts": 'export default defineEventHandler(async (event) => {\n  const session = await requireUserSession(event);\n  return session.user;\n});\n',
    };
    expect(map(files)).toEqual(["DELETE /api/items/:id none seen", "GET /api/me checked"]);
    expect(map({ ...files, "server/middleware/auth.ts": 'export default defineEventHandler(async (event) => {\n  if (!event.path.startsWith("/api")) return;\n  const session = await getUserSession(event);\n  if (!session.user) throw createError({ statusCode: 401 });\n});\n' })).toContain("DELETE /api/items/:id gate");
  });
  it("Astro: endpoints and actions", () => {
    expect(
      map({
        "src/pages/api/lead.ts": 'export const POST: APIRoute = async ({ request }) => {\n  const body = await request.json();\n  await db.insert(leads).values(body);\n  return new Response();\n};\n',
        "src/actions/index.ts": 'import { defineAction } from "astro:actions";\nexport const server = {\n  addComment: defineAction({ input: z.object({ text: z.string() }), handler: async (input, ctx) => {\n    if (!ctx.locals.user) throw new ActionError({ code: "UNAUTHORIZED" });\n  } }),\n};\n',
      }),
    ).toEqual(["POST /_actions/addComment checked", "POST /api/lead none seen"]);
  });
  it("Remix and React Router: actions and loaders", () => {
    expect(
      map({
        "app/routes/posts.$postId.tsx": 'export async function loader({ request, params }) {\n  const userId = await requireUserId(request);\n  return db.post.findFirst({ where: { id: params.postId, userId } });\n}\nexport async function action({ request, params }) {\n  await db.post.delete({ where: { id: params.postId } });\n  return null;\n}\nexport default function Post() { return null; }\n',
      }),
    ).toEqual(["GET /posts/:postId checked", "POST /posts/:postId none seen"]);
  });
  it("Supabase, Vercel and Netlify functions", () => {
    const m = mapOf({
      "supabase/functions/send-invoice/index.ts": 'Deno.serve(async (req) => {\n  const { id } = await req.json();\n  await supabaseAdmin.from("invoices").update({ sent: true }).eq("id", id);\n  return new Response("ok");\n});\n',
      "vercel.json": "{}",
      "api/hello.ts": 'export default async function handler(req, res) {\n  const { name } = req.body;\n  res.json({ name });\n}\n',
      "netlify/functions/subscribe.js": 'exports.handler = async (event) => {\n  const { email } = JSON.parse(event.body);\n  await addDoc(collection(db, "emails"), { email });\n  return { statusCode: 200 };\n};\n',
    });
    expect(m.doors.map((d) => `${d.way} ${d.auth}`)).toEqual(["/.netlify/functions/subscribe none seen", "/api/hello none seen", "/functions/v1/send-invoice none seen"]);
    expect(m.doors[2].by).toBe("Supabase asks for the project's public key, which every visitor has");
  });
});

describe("genclass cyber doors: routers in code", () => {
  it("Express: a router mounted under a prefix, middleware before it, and one that only notes who it is", () => {
    const files = {
      "src/index.ts": 'import express from "express";\nimport orders from "./routes/orders";\nimport { requireAuth } from "./auth";\nconst app = express();\napp.use(express.json());\napp.get("/health", (req, res) => res.send("ok"));\napp.post("/stripe", express.raw({ type: "*/*" }));\napp.use("/api/orders", requireAuth, orders);\napp.listen(3000);\n',
      "src/routes/orders.ts": 'import { Router } from "express";\nconst router = Router();\nrouter.get("/", (req, res) => res.json([]));\nrouter.delete("/:id", async (req, res) => {\n  await db.query("DELETE FROM orders WHERE id = $1", [req.params.id]);\n  res.end();\n});\nexport default router;\n',
      "src/auth.ts": 'export function requireAuth(req, res, next) {\n  if (!sessions.has(req.headers.authorization)) return res.status(401).end();\n  next();\n}\nexport function loadUser(req, res, next) {\n  req.user = read(req.headers.authorization);\n  next();\n}\n',
    };
    expect(map(files)).toEqual(["GET /api/orders checked", "DELETE /api/orders/:id checked", "GET /health none seen"]);
    const notes = { ...files, "src/index.ts": files["src/index.ts"].replaceAll("requireAuth", "loadUser") };
    expect(map(notes)).toContain("DELETE /api/orders/:id none seen");
  });
  it("Hono: chained routes, a limit for a path, and a check for the rest", () => {
    const list = mapOf({
      "src/index.ts": 'import { Hono } from "hono";\nimport { jwt } from "hono/jwt";\nimport { rateLimiter } from "hono-rate-limiter";\nimport { users } from "./users";\nconst app = new Hono();\napp.use("/api/chat/*", rateLimiter({ limit: 5 }));\napp.post("/api/chat/new", async (c) => c.json(await generateText({ model })));\napp.use("/api/users/*", jwt({ secret }));\napp.route("/api/users", users);\nexport default app;\n',
      "src/users.ts": 'import { Hono } from "hono";\nexport const users = new Hono()\n  .get("/", async (c) => c.json(await db.select().from(t)))\n  .delete("/:id", async (c) => {\n    await db.delete(t).where(eq(t.id, c.req.param("id")));\n    return c.body(null);\n  });\n',
    }).doors;
    expect(list.map((d) => `${d.method} ${d.way} ${d.auth} ${d.limit}`)).toEqual(["POST /api/chat/new none seen true", "GET /api/users checked false", "DELETE /api/users/:id checked false"]);
  });
  it("Fastify: a plugin with a prefix and a route's own preHandler", () => {
    expect(
      map({
        "server.ts": 'import Fastify from "fastify";\nimport items from "./items";\nconst fastify = Fastify();\nfastify.register(items, { prefix: "/v1/items" });\nfastify.listen({ port: 3000 });\n',
        "items.ts": 'export default async function items(fastify, opts) {\n  fastify.get("/", async () => db.select().from(t));\n  fastify.delete("/:id", { preHandler: [fastify.authenticate] }, async (req) => {\n    await db.delete(t).where(eq(t.id, req.params.id));\n  });\n}\n',
      }),
    ).toEqual(["GET /v1/items none seen", "DELETE /v1/items/:id checked"]);
  });
  it("tRPC: a public and a protected procedure", () => {
    expect(
      map({
        "src/server/trpc.ts": 'const t = initTRPC.create();\nexport const publicProcedure = t.procedure;\nexport const protectedProcedure = t.procedure.use(({ ctx, next }) => {\n  if (!ctx.session) throw new TRPCError({ code: "UNAUTHORIZED" });\n  return next();\n});\n',
        "src/server/routers/post.ts": 'import { publicProcedure, protectedProcedure, router } from "../trpc";\nexport const postRouter = router({\n  list: publicProcedure.query(() => db.post.findMany()),\n  remove: protectedProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => db.post.delete({ where: { id: input.id } })),\n});\n',
      }),
    ).toEqual(["GET /api/trpc/post.list none seen", "POST /api/trpc/post.remove checked"]);
  });
  it("a Worker that picks by the address: a check above the branches, and one for a whole folder", () => {
    const list = map({
      "src/worker.ts": 'export default {\n  async fetch(request, env) {\n    const url = new URL(request.url);\n    if (url.pathname === "/api/ping") return Response.json({ ok: true });\n    if (url.pathname.startsWith("/admin/") && !(await isSignedIn(request, env))) return new Response("no", { status: 401 });\n    if (url.pathname === "/admin/users") return Response.json(await env.DB.prepare("SELECT * FROM users").all());\n    if (url.pathname === "/api/notes" && request.method === "POST") {\n      await env.DB.prepare("INSERT INTO notes (t) VALUES (?)").bind((await request.json()).t).run();\n      return Response.json({ ok: true });\n    }\n    return new Response("not found", { status: 404 });\n  },\n};\nasync function isSignedIn(request, env) {\n  return !!(await env.SESSIONS.get(request.headers.get("cookie") ?? ""));\n}\n',
    });
    expect(list).toContain("ANY /api/ping none seen");
    expect(list).toContain("ANY /admin/users checked");
    expect(list).toContain("POST /api/notes none seen");
  });
  it("a Worker that hands a folder to another file: the doors are the ones in that file", () => {
    const list = map({
      "src/worker.js": 'import { admin } from "./admin.js";\nexport default {\n  async fetch(request, env) {\n    const path = new URL(request.url).pathname;\n    if (path.startsWith("/admin")) return admin(request, env, path);\n    return new Response("ok");\n  },\n};\n',
      "src/admin.js": 'export async function admin(request, env, path) {\n  if (!(await authed(request, env))) {\n    if (path.startsWith("/admin/api/")) return Response.json({ error: "unauthorized" }, { status: 401 });\n    return new Response("<html>", { headers: { "content-type": "text/html" } });\n  }\n  if (path === "/admin/api/stats") return Response.json(await stats(env));\n  return new Response(null, { status: 404 });\n}\nasync function authed(request, env) {\n  return request.headers.get("cookie") === env.ADMIN_SECRET;\n}\n',
    });
    expect(list.filter((l) => l.includes("/admin/api/stats"))).toEqual(["ANY /admin/api/stats checked"]);
    expect(list.filter((l) => / \/admin\/?\* /.test(l))).toEqual([]);
  });
});

describe("genclass cyber doors: Python, PHP, Ruby and Go", () => {
  it("FastAPI: a router's prefix, a dependency of the route and of the router", () => {
    expect(
      map({
        "app/main.py": 'from fastapi import FastAPI, Depends\nfrom app.routers import items, admin\nfrom app.deps import get_current_user\napp = FastAPI()\napp.include_router(items.router, prefix="/api")\napp.include_router(admin.router, prefix="/api/admin", dependencies=[Depends(get_current_user)])\n',
        "app/deps.py": 'def get_current_user(token: str = Header()):\n    me = db.query(User).filter(User.token == token).first()\n    if not me:\n        raise HTTPException(status_code=401)\n    return me\n',
        "app/routers/items.py": 'from fastapi import APIRouter, Depends\nfrom app.deps import get_current_user\nrouter = APIRouter(prefix="/items")\n\n@router.get("/{item_id}")\ndef read(item_id: int):\n    return db.query(Item).filter(Item.id == item_id).first()\n\n@router.delete("/{item_id}")\ndef remove(item_id: int, user=Depends(get_current_user)):\n    db.query(Item).filter(Item.id == item_id).delete()\n',
        "app/routers/admin.py": 'from fastapi import APIRouter\nrouter = APIRouter()\n\n@router.post("/reset")\ndef reset():\n    db.commit()\n',
      }),
    ).toEqual(["POST /api/admin/reset checked", "DELETE /api/items/:item_id checked", "GET /api/items/:item_id none seen"]);
  });
  it("Flask: a decorator, a check before every request, and OAuth's own words are not a check", () => {
    const flask = (more = "") => ({ "app.py": `from flask import Flask, request\nfrom flask_login import login_required\napp = Flask(__name__)\n${more}\n@app.route("/notes", methods=["GET", "POST"])\ndef notes():\n    db.session.add(Note(text=request.form["text"]))\n    db.session.commit()\n    return "ok"\n\n@app.route("/account")\n@login_required\ndef account():\n    return render_template("a.html")\n` });
    expect(map(flask())).toEqual(["GET /account checked", "GET /notes none seen", "POST /notes none seen"]);
    expect(map(flask('@app.before_request\ndef gate():\n    if not session.get("user"):\n        abort(401)\n'))).toContain("POST /notes checked");
    expect(map({ "app.py": 'app = Flask(__name__)\n\n@app.get("/config")\ndef config():\n    return {"google": has_oauth_client("google")}\n' })).toEqual(["GET /config none seen"]);
  });
  it("Django: urls.py names the views, one file includes another", () => {
    expect(
      map({
        "shop/urls.py": 'from django.urls import path, include\nurlpatterns = [\n    path("api/", include("orders.urls")),\n]\n',
        "orders/urls.py": 'from django.urls import path\nfrom . import views\nurlpatterns = [\n    path("orders/<int:pk>/", views.detail),\n    path("orders/<int:pk>/delete/", views.remove),\n]\n',
        "orders/views.py": 'from django.contrib.auth.decorators import login_required\n\n@login_required\ndef detail(request, pk):\n    return JsonResponse({})\n\ndef remove(request, pk):\n    Order.objects.filter(pk=pk).delete()\n    return JsonResponse({})\n',
      }),
    ).toEqual(["ANY /api/orders/:pk checked", "ANY /api/orders/:pk/delete none seen"]);
  });
  it("Laravel: a group's middleware and the controller's method", () => {
    expect(
      map({
        "routes/api.php": "<?php\nuse App\\Http\\Controllers\\OrderController;\nRoute::middleware('auth:sanctum')->group(function () {\n    Route::delete('/orders/{id}', [OrderController::class, 'destroy']);\n});\nRoute::get('/orders/{id}', [OrderController::class, 'show']);\n",
        "app/Http/Controllers/OrderController.php": "<?php\nclass OrderController extends Controller {\n    public function show($id) {\n        return Order::find($id);\n    }\n    public function destroy($id) {\n        Order::find($id)->delete();\n    }\n}\n",
      }),
    ).toEqual(["DELETE /api/orders/:id checked", "GET /api/orders/:id none seen"]);
  });
  it("Rails: before_action, and the actions it leaves out", () => {
    expect(
      map({
        "config/routes.rb": 'Rails.application.routes.draw do\n  resources :posts, only: [:index, :destroy]\nend\n',
        "app/controllers/posts_controller.rb": "class PostsController < ApplicationController\n  before_action :authenticate_user!, except: [:index]\n  def index\n    @posts = Post.all\n  end\n  def destroy\n    Post.find(params[:id]).destroy\n  end\nend\n",
        "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\nend\n",
      }),
    ).toEqual(["GET /posts none seen", "DELETE /posts/:id checked"]);
  });
  it("Go: net/http patterns and a gin group with its middleware", () => {
    expect(map({ "main.go": 'package main\n\nfunc main() {\n\tmux := http.NewServeMux()\n\tmux.HandleFunc("DELETE /items/{id}", removeItem)\n\thttp.ListenAndServe(":8080", mux)\n}\n\nfunc removeItem(w http.ResponseWriter, r *http.Request) {\n\tdb.Exec("DELETE FROM items WHERE id = $1", r.PathValue("id"))\n}\n' })).toEqual(["DELETE /items/:id none seen"]);
    expect(map({ "main.go": 'package main\n\nfunc main() {\n\tr := gin.Default()\n\tr.GET("/ping", ping)\n\tapi := r.Group("/api", AuthRequired())\n\tapi.POST("/items", addItem)\n\tr.Run()\n}\n\nfunc AuthRequired() gin.HandlerFunc {\n\treturn func(c *gin.Context) {\n\t\tif _, ok := sessions[c.GetHeader("Authorization")]; !ok {\n\t\t\tc.AbortWithStatus(401)\n\t\t}\n\t}\n}\n\nfunc ping(c *gin.Context) { c.String(200, "pong") }\n\nfunc addItem(c *gin.Context) { db.Exec("INSERT INTO items VALUES ($1)", c.PostForm("name")) }\n' })).toEqual(["POST /api/items checked", "GET /ping none seen"]);
  });
});

describe("genclass cyber doors: a record anyone can delete or change", () => {
  const file = "src/app/api/orders/[id]/route.ts";
  const del = (check = "", where = "{ id: params.id }") => `export async function DELETE(req, { params }) {\n  ${check}\n  await prisma.order.delete({ where: ${where} });\n  return Response.json({ ok: true });\n}\n`;
  it("names it at the line that does it, with the route, and is quiet with any check", () => {
    expect(app({ [file]: del() })).toEqual({ "door-delete": [`${file}:3`] });
    expect(doors.holes(repoOf({ ...SIGNS_IN, [file]: del() })).get("door-delete")?.[0]).toMatchObject({ route: "/api/orders/:id", text: "await prisma.order.delete({ where: { id: params.id } });" });
    expect(app({ [file]: del('const session = await getServerSession();\n  if (!session) return new Response(null, { status: 401 });') })).toEqual({});
    expect(app({ [file]: del("const user = await currentUser();", "{ id: params.id, userId: user.id }") })).toEqual({});
    expect(app({ [file]: del('if (req.headers.get("x-api-key") !== process.env.SHOP_API_KEY) return new Response(null, { status: 403 });') })).toEqual({});
  });
  it("follows the id into the app's own function, SQL, Drizzle and Supabase with the service key", () => {
    expect(app({ [file]: 'import { removeOrder } from "../../../../lib/orders";\nexport async function DELETE(req, { params }) {\n  const { id } = await params;\n  await removeOrder(id);\n  return Response.json({});\n}\n', "src/lib/orders.ts": 'export async function removeOrder(id) {\n  await db.query("DELETE FROM orders WHERE id = $1", [id]);\n}\n' })).toEqual({ "door-delete": [`${file}:4`] });
    expect(app({ [file]: 'export async function PATCH(req, { params }) {\n  const body = await req.json();\n  await db.update(orders).set({ note: body.note }).where(eq(orders.id, params.id));\n  return Response.json({});\n}\n' })).toEqual({ "door-delete": [`${file}:3`] });
    expect(app({ [file]: 'const supabase = createClient(process.env.URL, process.env.SUPABASE_SERVICE_ROLE_KEY);\nexport async function POST(req) {\n  const { id } = await req.json();\n  await supabase.from("orders").delete().eq("id", id);\n  return Response.json({});\n}\n' })).toEqual({ "door-delete": [`${file}:4`] });
  });
  it("is quiet where the database's row rules decide, and on what the app picks itself", () => {
    expect(app({ [file]: 'import { createClient } from "@/utils/supabase/server";\nexport async function DELETE(req, { params }) {\n  const supabase = createServerClient(url, key, { cookies });\n  await supabase.from("orders").delete().eq("id", params.id);\n  return Response.json({});\n}\n' })).toEqual({});
    expect(app({ "src/app/api/tidy/route.ts": 'export async function POST() {\n  await prisma.draft.deleteMany({ where: { createdAt: { lt: old() } } });\n  return Response.json({});\n}\n' })).toEqual({});
    expect(app({ "src/app/api/posts/[id]/like/route.ts": 'export async function POST(req, { params }) {\n  await prisma.post.update({ where: { id: params.id }, data: { likes: { increment: 1 } } });\n  return Response.json({});\n}\n' })).toEqual({});
    expect(app({ "src/app/api/cart/[id]/route.ts": del() })).toEqual({});
  });
  it("is quiet behind the gate, in an app where nobody signs in, and in a folder of samples", () => {
    expect(app({ [file]: del(), "src/middleware.ts": 'export { default } from "next-auth/middleware";\n' })).toEqual({});
    expect(named(doors, { ...PLAIN, [file]: del() })).toEqual({});
    expect(app({ [`examples/${file}`]: del(), [`demo/${file}`]: del(), [`backups/2026/${file}`]: del() })).toEqual({});
  });
  it("Express, Hono and a DELETE that writes back what is left", () => {
    const server = (front: string) => `import express from "express";\nconst app = express();\napp.post("/login", (req, res) => signIn(req, res));\napp.delete("/api/items/:id", ${front}async (req, res) => {\n  await Item.findByIdAndDelete(req.params.id);\n  res.end();\n});\n`;
    expect(named(doors, { ...PLAIN, "server.js": server("") })).toEqual({ "door-delete": ["server.js:5"] });
    expect(named(doors, { ...PLAIN, "server.js": server("requireAuth, ") })).toEqual({});
    const kept = (check: string) => `import { promises as fs } from "fs";\nexport async function DELETE(request) {\n  ${check}\n  const sku = new URL(request.url).searchParams.get("sku");\n  const items = await readAll();\n  await writeAll(items.filter((x) => x.sku !== sku));\n  return Response.json({});\n}\nasync function writeAll(items) {\n  await fs.writeFile("items.json", JSON.stringify(items));\n}\n`;
    expect(app({ "src/app/api/items/route.ts": kept("") })).toEqual({ "door-delete": ["src/app/api/items/route.ts:6"] });
    expect(app({ "src/app/api/items/route.ts": kept("await requireAdmin(request);") })).toEqual({});
  });
});

describe("genclass cyber doors: the shapes a coding agent writes most", () => {
  const at = "app/api/items/[id]/route.ts";
  const lib = { "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./*"]}}}' };
  it("Express with routes, controllers and middleware in their own files", () => {
    const files = (guard: string) => ({
      "server.js": 'const express = require("express");\nconst userRoutes = require("./routes/users");\nconst app = express();\napp.use(express.json());\napp.use("/api/users", userRoutes);\napp.post("/api/login", (req, res) => signIn(req, res));\n',
      "routes/users.js": `const router = require("express").Router();\nconst { protect } = require("../middleware/auth");\nconst { deleteUser } = require("../controllers/users");\nrouter.route("/:id").delete(${guard}deleteUser);\nmodule.exports = router;\n`,
      "controllers/users.js": 'exports.deleteUser = async (req, res) => {\n  await User.findByIdAndDelete(req.params.id);\n  res.json({ ok: true });\n};\n',
      "middleware/auth.js": 'const protect = async (req, res, next) => {\n  const token = req.cookies.jwt;\n  if (!token) return res.status(401).end();\n  next();\n};\nmodule.exports = { protect };\n',
    });
    expect(named(doors, { ...PLAIN, ...files("") })).toEqual({ "door-delete": ["controllers/users.js:2"] });
    expect(mapOf(files("")).doors[1]).toMatchObject({ way: "/api/users/:id", method: "DELETE", file: "routes/users.js", does: ["deletes"], auth: "none seen" });
    expect(named(doors, { ...PLAIN, ...files("protect, ") })).toEqual({});
  });
  it("a middleware for every route after it, in the parent or in the router itself", () => {
    const item = 'async (req, res) => {\n  await Item.findByIdAndDelete(req.params.id);\n  res.end();\n}';
    const auth = { "auth.js": 'module.exports = (req, res, next) => {\n  if (!req.header("Authorization")) return res.status(401).end();\n  next();\n};\n' };
    const top = (order: string[]) => `const express = require("express");\nconst auth = require("./auth");\nconst app = express();\napp.post("/login", (req, res) => signIn(req));\n${order.join("\n")}\n`;
    const route = `app.delete("/items/:id", ${item});`;
    expect(named(doors, { ...PLAIN, ...auth, "app.js": top(["app.use(auth);", route]) })).toEqual({});
    // put in front too late: it guards only what comes after it
    expect(named(doors, { ...PLAIN, ...auth, "app.js": top([route, "app.use(auth);"]) })).toEqual({ "door-delete": ["app.js:6"] });
    expect(named(doors, { ...PLAIN, "server.ts": 'import Fastify from "fastify";\nconst app = Fastify();\napp.addHook("onRequest", async (req) => { await req.jwtVerify(); });\napp.delete("/items/:id", async (req) => { await prisma.item.delete({ where: { id: req.params.id } }); });\n' })).toEqual({});
  });
  it("NestJS and Convex, with a guard and without", () => {
    const nest = (guard: string) => ({ "src/items.controller.ts": `import { Controller, Delete, Param, UseGuards } from "@nestjs/common";\nimport { ItemsService } from "./items.service";\n@Controller("items")\n${guard}export class ItemsController {\n  constructor(private readonly items: ItemsService) {}\n  @Delete(":id")\n  remove(@Param("id") id: string) {\n    return this.items.remove(id);\n  }\n}\n`, "src/items.service.ts": "export class ItemsService {\n  async remove(id: string) {\n    await this.prisma.item.delete({ where: { id } });\n  }\n}\n" });
    expect(app(nest(""))).toEqual({ "door-delete": ["src/items.controller.ts:8"] });
    expect(app(nest("@UseGuards(JwtAuthGuard)\n"))).toEqual({});
    const convex = (check: string) => ({ "convex/items.ts": `import { mutation } from "./_generated/server";\nexport const remove = mutation({\n  args: { id: v.id("items") },\n  handler: async (ctx, args) => {\n    ${check}\n    await ctx.db.delete(args.id);\n  },\n});\n` });
    expect(app(convex(""))).toEqual({ "door-delete": ["convex/items.ts:6"] });
    expect(app(convex("const me = await ctx.auth.getUserIdentity();"))).toEqual({});
  });
  it("Supabase: the service key skips the row rules, the public key does not", () => {
    const files = (key: string) => ({ ...lib, [at]: 'import { supabase } from "@/lib/supabase";\nexport async function DELETE(req, { params }) {\n  await supabase.from("items").delete().eq("id", params.id);\n  return Response.json({});\n}\n', "lib/supabase.ts": `import { createClient } from "@supabase/supabase-js";\nexport const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.${key}!);\n` });
    expect(app(files("SUPABASE_SERVICE_ROLE_KEY"))).toEqual({ "door-delete": [`${at}:3`] });
    expect(app(files("NEXT_PUBLIC_SUPABASE_ANON_KEY"))).toEqual({});
    expect(mapOf(files("NEXT_PUBLIC_SUPABASE_ANON_KEY")).doors[0].by).toBe("the database's own row rules, if they are on");
  });
  it("a check by any name that reads a cookie, and a visitor's own key for a paid call", () => {
    expect(app({ ...lib, [at]: 'import { whoami } from "@/lib/me";\nexport async function DELETE(req, { params }) {\n  const me = await whoami();\n  await prisma.note.delete({ where: { id: params.id, by: me.id } });\n  return Response.json({});\n}\n', "lib/me.ts": 'import { cookies } from "next/headers";\nexport async function whoami() {\n  return JSON.parse((await cookies()).get("me")?.value ?? "null");\n}\n' })).toEqual({});
    expect(app({ "app/api/chat/route.ts": 'export async function POST(req) {\n  const { apiKey, messages } = await req.json();\n  const openai = new OpenAI({ apiKey });\n  return Response.json(await openai.chat.completions.create({ model: "gpt-5", messages }));\n}\n' })).toEqual({});
  });
  it("FastAPI and Flask: a database session is not a person's session", () => {
    const api = (args: string) => ({ "main.py": `from fastapi import FastAPI, Depends\napp = FastAPI()\n\n@app.post("/login")\ndef login(body: Login):\n    return token_for(body)\n\n@app.delete("/items/{item_id}")\ndef remove(item_id: int, ${args}):\n    item = session.get(Item, item_id)\n    session.delete(item)\n    session.commit()\n` });
    expect(named(doors, api("session: Session = Depends(get_session)"))).toEqual({ "door-delete": ["main.py:8"] });
    expect(named(doors, api("session: SessionDep, me: CurrentUser"))).toEqual({});
    const flask = (guard: string) => ({ "app.py": `from flask import Flask\napp = Flask(__name__)\n\n@app.post("/login")\ndef login():\n    return "ok"\n\n@app.route("/items/<int:id>/delete", methods=["POST"])\n${guard}def delete(id):\n    db.session.delete(Item.query.get_or_404(id))\n    db.session.commit()\n` });
    expect(named(doors, flask(""))).toEqual({ "door-delete": ["app.py:8"] });
    expect(named(doors, flask("@login_required\n"))).toEqual({});
  });
});

describe("genclass cyber doors: a paid call, a timer, a password and a key", () => {
  const chat = (front = "") => `import { generateText } from "ai";\nexport async function POST(req) {\n  ${front}\n  const { prompt } = await req.json();\n  const { text } = await generateText({ model, prompt });\n  return Response.json({ text });\n}\n`;
  const at = "src/app/api/chat/route.ts";
  it("a model anyone can call without a limit", () => {
    expect(app({ [at]: chat() })).toEqual({ "door-cost": [`${at}:5`] });
    expect(app({ [at]: chat("const session = await auth();\n  if (!session) return new Response(null, { status: 401 });") })).toEqual({});
    expect(app({ [at]: chat("const { success } = await ratelimit.limit(ip);\n  if (!success) return new Response(null, { status: 429 });") })).toEqual({});
    expect(app({ [at]: chat("await verifyTurnstile(req);") })).toEqual({});
  });
  it("an answer of 429 from the provider is not the app's own limit", () => {
    const call = (after: string) => `export async function POST(req) {\n  const { prompt } = await req.json();\n  const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", body: JSON.stringify({ prompt }) });\n  ${after}\n  return r;\n}\n`;
    expect(app({ [at]: call('if (r.status === 429) return new Response("busy", { status: 503 });') })).toEqual({ "door-cost": [`${at}:3`] });
  });
  it("a scheduled job that answers anyone, and one that asks for its secret", () => {
    const job = (front: string) => `export async function GET(req) {\n  ${front}\n  await prisma.trial.updateMany({ where: { over: true }, data: { active: false } });\n  return Response.json({});\n}\n`;
    const files = { "vercel.json": '{"crons":[{"path":"/api/expire","schedule":"0 0 * * *"}]}' };
    expect(app({ ...files, "src/app/api/expire/route.ts": job("") })).toEqual({ "door-cron": ["src/app/api/expire/route.ts:1"] });
    expect(app({ ...files, "src/app/api/expire/route.ts": job('if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return new Response(null, { status: 401 });') })).toEqual({});
    expect(app({ "src/app/api/cron/expire/route.ts": job("") })).toEqual({ "door-cron": ["src/app/api/cron/expire/route.ts:1"] });
  });
  it("a password checked with no limit anywhere, named once", () => {
    const login = (front = "") => `import bcrypt from "bcrypt";\nexport async function POST(req) {\n  ${front}\n  const { email, password } = await req.json();\n  const user = await prisma.user.findUnique({ where: { email } });\n  if (!user || !(await bcrypt.compare(password, user.hash))) return new Response(null, { status: 401 });\n  return Response.json({});\n}\n`;
    const files = { "src/app/api/login/route.ts": login(), "src/app/api/admin-login/route.ts": login() };
    expect(app(files)).toEqual({ "door-signin-unlimited": ["src/app/api/admin-login/route.ts:2"] });
    expect(app({ ...files, "src/lib/limit.ts": 'export const limiter = rateLimit({ max: 5 });\n' })).toEqual({});
  });
  it("one of the app's own keys in an answer, not a publishable one, a yes or no, or a call that uses it", () => {
    const keys = (value: string, front = "") => ({ "src/app/api/config/route.ts": `export async function GET(req) {\n  ${front}\n  return Response.json({ apiKey: ${value} });\n}\n` });
    const hole = { "door-key": ["src/app/api/config/route.ts:3"] };
    expect(app(keys("process.env.OPENAI_API_KEY"))).toEqual(hole);
    expect(named(doors, { ...PLAIN, ...keys("process.env.OPENAI_API_KEY") })).toEqual(hole);
    expect(app(keys("key", "const key = process.env.OPENAI_API_KEY;"))).toEqual(hole);
    expect(app(keys("process.env.STRIPE_PUBLISHABLE_KEY"))).toEqual({});
    expect(app(keys("process.env.NEXT_PUBLIC_API_KEY"))).toEqual({});
    expect(app(keys("process.env.GOOGLE_MAPS_API_KEY"))).toEqual({});
    expect(app(keys("!!process.env.OPENAI_API_KEY"))).toEqual({});
    // the public half of a pair
    expect(app(keys("process.env.CLOUDINARY_API_KEY"))).toEqual({});
    expect(app(keys("process.env.VIDEO_API_KEY"))).toEqual(hole);
    expect(app({ ...keys("process.env.VIDEO_API_KEY"), "src/lib/video.ts": "export const sign = (t) => hmac(process.env.VIDEO_API_SECRET, t);\n" })).toEqual({});
    expect(app(keys("await shortLived({ key: process.env.OPENAI_API_KEY })"))).toEqual({});
    expect(app(keys("process.env.OPENAI_API_KEY", "await requireAdmin(req);"))).toEqual({});
    expect(named(doors, { ...PLAIN, "worker.js": 'import { Router } from "itty-router";\nconst router = Router();\nrouter.get("/api/keys", async (request, env) => {\n  return new Response(JSON.stringify({\n    key: env.OPENROUTER_API_KEYS,\n    pub: env.STRIPE_PUBLIC_KEY\n  }), { headers });\n});\n' })).toEqual({ "door-key": ["worker.js:5"] });
    expect(named(doors, { "app.py": 'app = Flask(__name__)\n\n@app.get("/config")\ndef config():\n    return {"key": os.environ["OPENAI_API_KEY"]}\n' })).toEqual({ "door-key": ["app.py:5"] });
  });
  it("a cart, a contact form and a sign-up are on the map and are not holes", () => {
    const files = {
      "src/app/api/cart/route.ts": 'export async function POST(req) {\n  const { id, qty } = await req.json();\n  await prisma.cart.update({ where: { id }, data: { qty } });\n  return Response.json({});\n}\n',
      "src/app/api/newsletter/route.ts": 'export async function POST(req) {\n  await prisma.subscriber.create({ data: await req.json() });\n  return Response.json({});\n}\n',
    };
    expect(app(files)).toEqual({});
    expect(mapOf(files).doors.map((d) => [d.way, d.open])).toEqual([["/api/cart", true], ["/api/newsletter", true]]);
  });
});

describe("genclass cyber doors: what a trial with unseen files turned up", () => {
  const remove = 'export async function DELETE(req, { params }) {\n  await prisma.item.delete({ where: { id: params.id } });\n  return Response.json({});\n}\n';
  const R = "src/app/api/items/[id]/route.ts";
  it("a middleware that asks everybody covers every address; one that tests the address some other way is left alone", () => {
    const front = (body: string) => app({ [R]: remove, "src/middleware.ts": `export function middleware(req) {\n  ${body}\n  return NextResponse.next();\n}\n` });
    expect(front("")).toEqual({ "door-delete": [`${R}:2`] });
    expect(front('if (req.headers.get("authorization") !== expected) return new Response("", { status: 401 });')).toEqual({});
    expect(front('const signedIn = req.cookies.has("session");\n  if (!signedIn && /^\\/(?!login)/.test(req.nextUrl.pathname)) return NextResponse.redirect(new URL("/login", req.url));')).toEqual({});
  });
  it("an Express app's middleware.js is a list of functions, not a gate", () => {
    const files = { "package.json": '{"name":"x","dependencies":{"express":"4.19.0"}}', "src/middleware.js": 'const jwt = require("jsonwebtoken");\nexports.requireUser = (req, res, next) => {\n  try { req.user = jwt.verify(req.cookies.token, KEY); next(); } catch { res.sendStatus(401); }\n};\n' };
    const server = (guard: string) => named(doors, { ...files, "src/server.js": `const express = require("express");\nconst { requireUser } = require("./middleware");\nconst app = express();\napp.get("/me", requireUser, (req, res) => res.json(req.user));\napp.delete("/todos/:id", ${guard}async (req, res) => {\n  await db.query("DELETE FROM todos WHERE id = $1", [req.params.id]);\n  res.sendStatus(204);\n});\n` });
    expect(server("")).toEqual({ "door-delete": ["src/server.js:6"] });
    expect(server("requireUser, ")).toEqual({});
  });
  it("a server action behind the gate of its page, or with a check of the project's own by any name", () => {
    const f = "src/app/(shop)/admin/orders/actions.ts";
    const action = (first: string, more = {}) => app({ [f]: `"use server";\nimport { mustBeIn } from "@/lib/guards";\nexport async function ship(id: string) {\n  ${first}\n  await prisma.order.update({ where: { id }, data: { status: "shipped" } });\n}\n`, ...more });
    const gate = (path: string) => ({ "src/middleware.ts": `export async function middleware(req) {\n  if (!(await getToken({ req }))) return NextResponse.redirect("/login");\n}\nexport const config = { matcher: ["${path}"] };\n` });
    expect(action("")).toEqual({ "door-delete": [`${f}:5`] });
    expect(action("await mustBeIn();")).toEqual({});
    expect(action("", gate("/admin/:path*"))).toEqual({});
    expect(action("", gate("/account/:path*"))).toEqual({ "door-delete": [`${f}:5`] });
  });
  it("FastAPI: a guard by Depends on the route, the router or in a type, not the database's Depends", () => {
    const api = (route: string, takes: string, more = "") => named(doors, { "main.py": `from fastapi import Depends, FastAPI\napp = FastAPI()\n${more}\n@app.post("/login")\ndef login(form: Form):\n    return enter(form)\n@app.delete("/runs/{run_id}"${route})\ndef drop(run_id: int${takes}, db=Depends(get_db)):\n    db.query(Run).filter(Run.id == run_id).delete()\n` });
    expect(Object.keys(api("", ""))).toEqual(["door-delete"]);
    expect(api(", dependencies=[Depends(verify_key)]", "")).toEqual({});
    expect(api("", ", me=Depends(current_staff)")).toEqual({});
    expect(api("", ", me: Staff", "Staff = Annotated[User, Depends(current_staff)]")).toEqual({});
    expect(Object.keys(api("", ", svc=Depends(get_user_service)"))).toEqual(["door-delete"]);
  });
  it("Go: a handler that deletes in a function of its own, outside the guarded group and inside it", () => {
    const go = (on: string) => Object.keys(named(doors, { "main.go": `package main\nfunc main() {\n\tr := gin.Default()\n\tapi := r.Group("/api")\n\tapi.Use(AuthRequired())\n\tapi.GET("/me", me)\n\t${on}.DELETE("/products/:id", deleteProduct)\n\tr.Run()\n}\nfunc deleteProduct(c *gin.Context) {\n\tdb.Exec("DELETE FROM products WHERE id = ?", c.Param("id"))\n}\n` }));
    expect(go("r")).toEqual(["door-delete"]);
    expect(go("api")).toEqual([]);
  });
  it("NestJS with TypeORM: the service deletes, the controller has a guard or has none", () => {
    const nest = (guard: string) => named(doors, {
      "package.json": '{"name":"x","dependencies":{"@nestjs/core":"10.0.0"}}',
      "src/items.service.ts": "@Injectable()\nexport class ItemsService {\n  constructor(private readonly items: Repository<Item>) {}\n  remove(id: number) {\n    return this.items.delete(id);\n  }\n}\n",
      "src/items.controller.ts": `import { ItemsService } from "./items.service";\n@Controller("items")\nexport class ItemsController {\n  constructor(private readonly service: ItemsService) {}\n  @UseGuards(JwtAuthGuard)\n  @Post()\n  create(@Body() dto: ItemDto) {\n    return this.service.create(dto);\n  }\n  ${guard}\n  @Delete(":id")\n  remove(@Param("id") id: string) {\n    return this.service.remove(+id);\n  }\n}\n`,
    });
    expect(Object.keys(nest(""))).toEqual(["door-delete"]);
    expect(nest("@UseGuards(JwtAuthGuard)")).toEqual({});
  });
  it("Hono: a check on one path says that people sign in; the other paths are open", () => {
    const hono = (path: string) => named(doors, { "src/index.ts": `import { Hono } from "hono";\nimport { jwt } from "hono/jwt";\nconst app = new Hono();\napp.use("${path}", (c, next) => jwt({ secret: c.env.SECRET })(c, next));\napp.delete("/api/tasks/:id", async (c) => {\n  await c.env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(c.req.param("id")).run();\n  return c.json({ ok: true });\n});\nexport default app;\n` });
    expect(hono("/me/*")).toEqual({ "door-delete": ["src/index.ts:6"] });
    expect(hono("/api/*")).toEqual({});
  });
  it("a form that writes to the shop's own address costs little, one that writes to any address does", () => {
    const f = "src/app/api/enquiry/route.ts";
    const mail = (to: string) => app({ [f]: `import { Resend } from "resend";\nconst resend = new Resend(process.env.RESEND_API_KEY);\nconst OWNER = "owner@cafe.example";\nexport async function POST(req) {\n  const { email, message } = await req.json();\n  await resend.emails.send({ from: "web@cafe.example", to: ${to}, subject: "Enquiry", text: message });\n  return Response.json({});\n}\n` });
    expect(mail("email")).toEqual({ "door-cost": [`${f}:6`] });
    for (const own of ['"owner@cafe.example"', "[OWNER]", "process.env.OWNER_EMAIL!"]) expect(mail(own)).toEqual({});
  });
});

describe("genclass cyber doors: the review", () => {
  const door = (i: number, more: Partial<Door> = {}): Door => ({ way: `/api/things/of/some/length/:id/part-${i}`, method: "POST", kind: "api", file: `src/app/api/things/of/some/length/[id]/part-${i}/route.ts`, line: i + 1, takes: ["body", "path"], does: ["reads", "writes", "pays", "model"], auth: "none seen", by: null, limit: false, captcha: false, checks: false, open: false, ...more });
  it("stays under 12,000 characters, says how many doors are left out and that the list may be wrong", () => {
    const text = doors.review({ doors: Array.from({ length: 200 }, (_, i) => door(i)), gate: null });
    expect(text.length).toBeLessThanOrEqual(12_000);
    const listed = text.split("\n").filter((l) => /^\d+\. POST /.test(l)).length;
    expect(listed).toBeGreaterThan(25);
    expect(text).toContain(`${200 - listed} more doors take or do something and are not in this list`);
    expect(text).toContain("It can be wrong");
    expect(text).toContain('"no check seen" does not mean the door is open');
    expect(text).toContain("Change nothing else");
    expect(text).not.toMatch(/\u2014|\bAI\b/);
  });
  it("puts the riskiest first, with its place, what was seen, its questions and what the rules named", () => {
    const map = {
      doors: [door(1, { way: "/api/menu", method: "GET", takes: [], does: ["reads"], auth: "checked", by: "auth" }), door(2, { way: "/api/refund", does: ["pays"], file: "refund.ts", line: 4 }), door(3, { way: "/api/hook", kind: "webhook", does: ["writes"], auth: "signature", file: "hook.ts" })],
      gate: { file: "src/middleware.ts", line: 9, covers: ["/dashboard*"] },
    };
    const text = doors.review({ ...map, doors: [...map.doors, door(4, { way: "/about", method: "GET", kind: "page", takes: [], does: ["reads"] })] }, new Map([["door-delete", [{ file: "refund.ts", line: 6, text: "x", route: "/api/refund" }]]]), { name: "Shop" });
    const rows = text.split("\n").filter((l) => /^\d+\. (?:GET|POST) /.test(l));
    expect(rows).toEqual(["1. POST /api/refund [api] refund.ts:4", "2. POST /api/hook [webhook] hook.ts:4", "3. GET /api/menu [api] src/app/api/things/of/some/length/[id]/part-1/route.ts:2"]);
    expect(text).toContain("   payments, takes body, path. no check seen; no limit seen; no schema seen; rules named: door-delete. A C D E");
    expect(text).toContain("In front of the app: src/middleware.ts:9, it asks for a sign-in on /dashboard*.");
    expect(text).toContain("Security review of this app's ways in");
    expect(text).toMatch(/^D\. Can a step be skipped/m);
    expect(text).not.toMatch(/^I\. /m);
  });
  it("reads a whole small app the same way twice", () => {
    const files = { "src/app/api/a/route.ts": 'export async function POST(req) {\n  await db.item.create({ data: await req.json() });\n  return Response.json({});\n}\n' };
    expect(doors.review(mapOf(files))).toBe(doors.review(mapOf(files)));
  });
});

describe("genclass cyber doors: Java and Kotlin", () => {
  const J = "src/main/java/shop/";
  const POM = { "pom.xml": "<project><dependencies><dependency><artifactId>spring-boot-starter-security</artifactId></dependency></dependencies></project>" };
  const ORDERS = `package shop;
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private final OrderService orders;
    OrderController(OrderService orders) { this.orders = orders; }

    @GetMapping("/{id:\\\\d+}")
    public Order one(@PathVariable long id) {
        return orders.find(id);
    }

    @PreAuthorize("hasRole('STAFF')")
    @DeleteMapping("/{id}")
    public ResponseEntity<Void> remove(@PathVariable long id) {
        orders.drop(id);
        return ResponseEntity.noContent().build();
    }

    @PostMapping({"", "/new"})
    public Order create(@RequestBody @Valid NewOrder body, @RequestPart MultipartFile photo) {
        return orders.place(body);
    }
}
`;
  const SERVICE = `package shop;
@Service
public class OrderService {
    private final OrderRepository repository;
    private final JavaMailSender mailSender;
    public Order find(long id) { return repository.findById(id).orElseThrow(); }
    public void drop(long id) { repository.deleteById(id); }
    public Order place(NewOrder body) {
        Order made = repository.save(new Order(body));
        mailSender.send(letter(made));
        return made;
    }
}
`;
  const RULES = `@Configuration
@EnableMethodSecurity
public class Security {
    @Bean
    SecurityFilterChain chain(HttpSecurity http) throws Exception {
        http.authorizeHttpRequests(on -> on
            .requestMatchers(HttpMethod.POST, "/api/orders").permitAll()
            .requestMatchers("/api/orders/**").authenticated()
            .anyRequest().permitAll());
        return http.build();
    }
}
`;
  const short = (files: Record<string, string>) => mapOf(files).doors.map((d) => `${d.method ?? "ANY"} ${d.way} ${d.auth} | ${d.takes} | ${d.does} | ${d.line}`);

  it("Spring: the address, what the method and the classes it calls do, and the first rule that names it", () => {
    const files = { ...POM, [`${J}OrderController.java`]: ORDERS, [`${J}OrderService.java`]: SERVICE, [`${J}Security.java`]: RULES };
    expect(short(files)).toEqual([
      "POST /api/orders none seen | body,file | writes,sends | 20",
      "DELETE /api/orders/:id checked | path | deletes | 14",
      "GET /api/orders/:id gate | path | reads | 8",
      "POST /api/orders/new gate | body,file | writes,sends | 20",
    ]);
    const m = mapOf(files);
    expect(m.gate).toEqual({ file: `${J}Security.java`, line: 8, covers: ["/api/orders/**"] });
    expect(m.doors.find((d) => d.method === "DELETE")?.by).toBe("@PreAuthorize(\"hasRole('STAFF')\")");
  });
  it("Spring Security without a rule of the app's own asks everywhere, and without it nobody does", () => {
    const one = { [`${J}OrderController.java`]: ORDERS, [`${J}OrderService.java`]: SERVICE, [`${J}App.java`]: "@EnableMethodSecurity\n@SpringBootApplication\npublic class App {\n}\n" };
    expect(new Set(mapOf({ ...POM, ...one }).doors.map((d) => d.auth))).toEqual(new Set(["gate", "checked"]));
    expect(mapOf(one).doors.map((d) => d.auth)).toEqual(["none seen", "checked", "none seen", "none seen"]);
  });
  /** What stands in front of `DELETE /api/orders/:id`: the word for it, and why when none was seen. */
  const front = (rules: string, more: Record<string, string> = {}, controller = '@RestController\npublic class C {\n  private final Repo repo;\n  @DeleteMapping("/api/orders/{id}")\n  public void drop(@PathVariable long id) { repo.deleteById(id); }\n}\n') => {
    const d = mapOf({ ...POM, [`${J}C.java`]: controller, ...(rules ? { [`${J}S.java`]: rules } : {}), ...more }).doors.find((x) => x.way.includes("orders"))!;
    return [d.auth, d.by];
  };
  const chain = (body: string, above = "") => `@Configuration\npublic class S {\n  static final String[] LIST = { "/api/orders/**", "/health" };\n  static final String API = "/api";\n  ${above}\n  @Bean SecurityFilterChain chain(HttpSecurity http) throws Exception {\n    ${body}\n    return http.build();\n  }\n}\n`;
  const rest = ".anyRequest().authenticated())";
  const unread = `${J}S.java has a rule that could not be read`;

  it("Spring: a rule that opens an address opens it, however it is written, and one nobody can read is never a sign-in", () => {
    const on = (rule: string) => front(chain(`http.authorizeHttpRequests(a -> a${rule}${rest};`));
    expect(on("")).toEqual(["gate", `${J}S.java`]);
    for (const open of [".requestMatchers(LIST).permitAll()", '.requestMatchers(API + "/orders/**").permitAll()', ".requestMatchers(HttpMethod.DELETE).permitAll()", '.requestMatchers(new AntPathRequestMatcher("/api/orders/**")).permitAll()', '.requestMatchers("/api/orders/{id}").permitAll()', '.requestMatchers("/api/*/*").permitAll()', '.requestMatchers("/**/orders/**").permitAll()']) expect(on(open), open).toEqual(["none seen", null]);
    for (const dark of ['.regexMatchers("/api/orders/.*").permitAll()', '.requestMatchers("api/orders/**").permitAll()', '.requestMatchers("/api/orders/**").access((x, y) -> new AuthorizationDecision(true))', '.requestMatchers(new OrRequestMatcher(new AntPathRequestMatcher("/api/orders/**"), other)).permitAll()']) expect(on(dark), dark).toEqual(["none seen", unread]);
    for (const other of ['.requestMatchers("/health", "/login").permitAll()', '.requestMatchers(HttpMethod.GET, "/api/**").permitAll()', '.requestMatchers("/api/orders").permitAll()', '.requestMatchers(API + "/admin").hasRole("ADMIN")', `.requestMatchers("/api/**").access("hasRole('STAFF')")`]) expect(on(other), other).toEqual(["gate", `${J}S.java`]);
    // everything is open but what a constant of the class names
    expect(front(chain('http.authorizeHttpRequests(a -> a.requestMatchers(API + "/orders/**").authenticated().anyRequest().permitAll());'))).toEqual(["gate", `${J}S.java`]);
    // a door for every method is as open as its most open one
    const any = '@RestController\npublic class C {\n  @RequestMapping("/api/orders/any")\n  public void any() { repo.deleteById(1); }\n}\n';
    expect(front(chain(`http.authorizeHttpRequests(a -> a.requestMatchers(HttpMethod.POST, "/api/**").permitAll()${rest};`), {}, any)).toEqual(["none seen", null]);
    expect(front(chain(`http.authorizeHttpRequests(a -> a${rest};`, '@Bean WebSecurityCustomizer off() { return (web) -> web.ignoring().requestMatchers("/api/orders/**"); }'))).toEqual(["none seen", null]);
  });
  it("Spring: the sign-in it asks for by itself ends where the app has a chain of its own", () => {
    expect(front("")[0]).toBe("gate");
    expect(front(chain("http.csrf(c -> c.disable());"))).toEqual(["none seen", null]);
    expect(front("@Configuration\nclass S {\n  @Bean SecurityWebFilterChain chain(ServerHttpSecurity http) { return http.authorizeExchange(e -> e.anyExchange().permitAll()).build(); }\n}\n")).toEqual(["none seen", null]);
    expect(front("@Configuration\nclass S {\n  @Bean SecurityWebFilterChain chain(ServerHttpSecurity http) { return http.authorizeExchange(e -> e.pathMatchers(\"/health\").permitAll().anyExchange().authenticated()).build(); }\n}\n")[0]).toBe("gate");
    expect(front("@SpringBootApplication(exclude = { SecurityAutoConfiguration.class })\npublic class S {\n}\n")[0]).toBe("none seen");
    const kotlin = (rules: string) => front("", { "src/main/kotlin/Sec.kt": `@Configuration\nclass Sec {\n  @Bean\n  fun chain(http: HttpSecurity): SecurityFilterChain {\n    http {\n      authorizeHttpRequests {\n        ${rules}\n      }\n    }\n    return http.build()\n  }\n}\n` })[0];
    expect(kotlin("authorize(anyRequest, permitAll)")).toBe("none seen");
    expect(kotlin('authorize("/health", permitAll)\n        authorize(anyRequest, authenticated)')).toBe("gate");
    expect(kotlin('authorize("/api/orders/**", permitAll)\n        authorize(anyRequest, authenticated)')).toBe("none seen");
    const pom = "<project><artifactId>shop</artifactId><!-- <artifactId>spring-boot-starter-security</artifactId> --></project>";
    expect(front("", { "pom.xml": pom })).toEqual(["none seen", null]);
  });
  it("Spring: a chain is read for its own addresses, its own profile and its own app", () => {
    const two = (first: string, second: string) => `@Configuration\npublic class S {\n  @Bean @Order(1) SecurityFilterChain a(HttpSecurity http) throws Exception {\n    ${first}\n    return http.build();\n  }\n  @Bean SecurityFilterChain b(HttpSecurity http) throws Exception {\n    ${second}\n    return http.build();\n  }\n}\n`;
    const staff = 'http.securityMatcher("/admin/**").authorizeHttpRequests(x -> x.anyRequest().hasRole("ADMIN"));';
    expect(front(two(staff, "http.authorizeHttpRequests(x -> x.anyRequest().permitAll());"))).toEqual(["none seen", null]);
    expect(front(two(staff, "http.authorizeHttpRequests(x -> x.anyRequest().authenticated());"))[0]).toBe("gate");
    expect(front(two(staff.replace("/admin/**", "/api/**"), "http.authorizeHttpRequests(x -> x.anyRequest().permitAll());"))[0]).toBe("gate");
    expect(mapOf({ ...POM, [`${J}S.java`]: two(staff, "http.authorizeHttpRequests(x -> x.anyRequest().permitAll());"), [`${J}C.java`]: ORDERS }).gate).toMatchObject({ covers: ["/admin/**"] });
    const local = (name: string, how: string) => `@Configuration\n@Profile("${name}")\npublic class S${how} {\n  @Bean SecurityFilterChain chain(HttpSecurity http) throws Exception {\n    http.authorizeHttpRequests(a -> a.anyRequest().${how}());\n    return http.build();\n  }\n}\n`;
    expect(front("", { [`${J}A.java`]: local("local", "authenticated"), [`${J}B.java`]: local("!local", "permitAll") })[0]).toBe("none seen");
    // two services in one repository, and two parts of one
    const shut = chain("http.authorizeHttpRequests(a -> a.anyRequest().authenticated());");
    const c = '@RestController\npublic class C {\n  @DeleteMapping("/api/orders/{id}")\n  public void drop(@PathVariable long id) { repo.deleteById(id); }\n}\n';
    const split = (bPom: string) => mapOf({ "a/pom.xml": "<project><artifactId>a</artifactId><dependencies><dependency><artifactId>spring-boot-starter-security</artifactId></dependency></dependencies></project>", "a/src/main/java/shop/S.java": shut, "b/pom.xml": bPom, "b/src/main/java/shop/C.java": c }).doors[0].auth;
    expect(split("<project><artifactId>b</artifactId></project>")).toBe("none seen");
    expect(split("<project><artifactId>b</artifactId><dependencies><dependency><artifactId>a</artifactId></dependency></dependencies></project>")).toBe("gate");
  });
  it("an annotation that lets everybody in is no check, nor is a neighbour's, nor one that nothing switches on", () => {
    const at = (text: string, file = `${J}C.java`) => mapOf({ [`${J}App.java`]: "@SpringBootApplication\n@EnableMethodSecurity\npublic class App {\n}\n", [file]: text }).doors.map((d) => `${d.method} ${d.auth}`);
    const one = (above: string) => at(`@RestController\npublic class C {\n  ${above}\n  @DeleteMapping("/x/{id}")\n  public void drop(@PathVariable long id) { repo.deleteById(id); }\n}\n`);
    expect(one("@PreAuthorize(\"hasRole('A')\")")).toEqual(["DELETE checked"]);
    expect(one('@PreAuthorize("permitAll()")')).toEqual(["DELETE none seen"]);
    expect(one('@PreAuthorize("isAnonymous()")')).toEqual(["DELETE none seen"]);
    expect(at('@Path("/x")\n@RolesAllowed("user")\npublic class C {\n  @DELETE\n  @PermitAll\n  public void drop() { repo.deleteById(1); }\n  @GET\n  public String all() { return repo.findAll(); }\n}\n')).toEqual(["DELETE none seen", "GET checked"]);
    expect(at("@RestController\nclass N(private val notes: Notes) {\n  @PreAuthorize(\"hasRole('A')\") @GetMapping(\"/n/{id}\") fun one(@PathVariable id: Long) = notes.findById(id)\n  @DeleteMapping(\"/n/{id}\") fun drop(@PathVariable id: Long) = notes.deleteById(id)\n}\n", "src/main/kotlin/N.kt")).toEqual(["DELETE none seen", "GET checked"]);
    const off = mapOf({ [`${J}C.java`]: "@RestController\npublic class C {\n  @PreAuthorize(\"hasRole('A')\")\n  @DeleteMapping(\"/x/{id}\")\n  public void drop(@PathVariable long id) { repo.deleteById(id); }\n}\n" }).doors[0];
    expect([off.auth, off.by]).toEqual(["none seen", "@PreAuthorize is written there, and nothing that switches it on was seen"]);
  });
  it("a controller whose annotation opens a list, and a service behind an interface, are read like the others", () => {
    expect(short({ [`${J}C.java`]: '@RestController\n@RequestMapping(value = {\n  "/api/orders",\n  "/v1/orders"\n})\npublic class C {\n  @GetMapping\n  public String all() { return repo.findAll(); }\n}\n' })).toEqual(["GET /api/orders none seen |  | reads | 7", "GET /v1/orders none seen |  | reads | 7"]);
    expect(short({ [`${J}C.java`]: '@RestController\n@RequestMapping("/orders")\n@ApiResponses({\n  @ApiResponse(code = 200)\n})\npublic class C {\n  @GetMapping\n  public String all() { return repo.findAll(); }\n}\n' })).toEqual(["GET /orders none seen |  | reads | 7"]);
    const service = { [`${J}OrderService.java`]: "public interface OrderService {\n  void remove(long id);\n}\n", [`${J}OrderServiceImpl.java`]: "@Service\npublic class OrderServiceImpl extends Base<Order> implements OrderService {\n  public void remove(long id) { repository.deleteById(id); }\n}\n" };
    expect(short({ ...service, [`${J}C.java`]: '@RestController\npublic class C {\n  private final OrderService orderService;\n  @DeleteMapping("/orders/{id}")\n  public void drop(@PathVariable long id) { orderService.remove(id); }\n}\n' })).toEqual(["DELETE /orders/:id none seen | path | deletes | 4"]);
  });
  it("a record's own name in the address is no key, and a JavaScript middleware stands in front of its own app only", () => {
    const c = '@RestController\npublic class C {\n  @DeleteMapping("/api/coupons/{code}")\n  public void drop(@PathVariable String code) { repo.deleteById(code); }\n  @GetMapping("/api/invites/{code}")\n  public String one(@PathVariable String code) { return repo.findById(code); }\n}\n';
    expect(mapOf({ [`${J}C.java`]: c }).doors.map((d) => `${d.method} ${d.auth}`)).toEqual(["DELETE none seen", "GET secret"]);
    const next = { "package.json": '{"dependencies":{"next":"16.0.0"}}', "middleware.ts": 'import { NextResponse } from "next/server";\nexport function middleware(req) {\n  if (!req.cookies.get("session")) return NextResponse.redirect(new URL("/login", req.url));\n  return NextResponse.next();\n}\nexport const config = { matcher: ["/api/:path*"] };\n' };
    expect(mapOf({ ...next, "backend/src/main/java/shop/C.java": c }).doors.map((d) => d.auth)).toEqual(["none seen", "secret"]);
    const py = 'from fastapi import FastAPI\napp = FastAPI()\n@app.delete("/api/orders/{id}")\ndef drop(id: int):\n    db.delete(id)\n';
    expect(mapOf({ ...next, "backend/requirements.txt": "fastapi==0.120.0\n", "backend/main.py": py }).doors.map((d) => d.auth)).toEqual(["none seen"]);
  });
  it("a file made to fill the memory, or to take for ever, does neither", () => {
    const paths = Array.from({ length: 400 }, (_, i) => `"/p${i}"`).join(", ");
    const made = `@RestController\n@RequestMapping({${paths}})\npublic class C {\n  @GetMapping({${paths}})\n  public String all() { return ""; }\n}\n`;
    const repo = repoOf({ [`${J}C.java`]: made });
    expect(doors.doors(repo).doors).toHaveLength(2000);
    expect((repo as { more?: string[] }).more?.[0]).toMatch(/^158000 more addresses/);
    const stars = chain(`http.authorizeHttpRequests(a -> a.requestMatchers("${"/**".repeat(12)}/zz", "/${"*".repeat(12)}zz").permitAll()${rest};`);
    const before = process.cpuUsage();
    expect(front(stars, {}, `@RestController\npublic class C {\n  @GetMapping("/orders${"/a".repeat(100)}")\n  public String all() { return ""; }\n}\n`)[0]).toBe("gate");
    mapOf({ [`${J}Many.java`]: "class A {}\n".repeat(60_000) });
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(5_000);
  });
  it("Kotlin, and JAX-RS", () => {
    expect(short({ "src/main/kotlin/Notes.kt": '@RestController\n@RequestMapping("/notes")\nclass Notes(private val notes: NoteRepository) {\n  @PutMapping("/{id}")\n  fun change(@PathVariable id: Long, @RequestBody body: Change): Note = notes.save(body.on(id))\n\n  @GetMapping\n  fun all(@RequestParam q: String) = notes.findAllByTitle(q)\n}\n' })).toEqual([
      "GET /notes none seen | query | reads | 7",
      "PUT /notes/:id none seen | body,path | writes | 4",
    ]);
    expect(short({ [`${J}Files.java`]: '@Path("/files")\npublic class FilesResource {\n  @GET\n  @Path("/{name}")\n  @RolesAllowed("user")\n  public Response get(@PathParam("name") String name, @QueryParam("v") String v) {\n    return Response.ok().build();\n  }\n}\n' })).toEqual(["GET /files/:name checked | query,path |  | 3"]);
  });
  it("a class that is no controller has no way in, and a file of nothing but openings holds it up for a moment only", () => {
    expect(short({ [`${J}Client.java`]: 'interface Api {\n  @GetMapping("/x")\n  String x();\n}\n' })).toEqual([]);
    const bad = ["@GetMapping(".repeat(9_000), "class A {".repeat(9_000), ".requestMatchers(".repeat(9_000), "a.b(".repeat(20_000), "@A(\"".repeat(9_000), "String x(".repeat(9_000)];
    const files = Object.fromEntries(bad.map((t, i) => [`${J}C${i}.java`, `@RestController\nclass C${i} {\n SecurityFilterChain c;\n${t.replace(/(.{400})/g, "$1\n")}\n}\n`]));
    const before = process.cpuUsage();
    doors.doors(repoOf(files));
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(6_000);
  });
});

describe("genclass cyber doors: what stands before the handler", () => {
  it("no rule says that nobody is asked where another file asks", () => {
    const at = (line: number) => ({ file: "src/people.ts", line, text: "" });
    const piece = (from: number, to: number, shut: boolean) => ({ file: "src/people.ts", from, to, line: from, shut });
    const left = (map: ReturnType<typeof piece>[]) => [...packs.once(new Map([["people-open", [at(16)]], ["user-id-visitor", [at(18)]]]), map).keys()];
    const both = ["people-open", "user-id-visitor"];
    expect(left([])).toEqual(both);
    // the way in before it is behind the sign-in, its own is not
    expect(left([piece(3, 12, true), piece(14, 20, false)])).toEqual(both);
    // (whose record it is stays a question of its own)
    expect(left([piece(3, 12, false), piece(14, 20, true)])).toEqual(["user-id-visitor"]);
    // a function that an open way in uses too is as open as that one, and a line in none is nobody's to hide
    expect(left([piece(14, 20, true), piece(15, 17, false)])).toEqual(both);
    expect(left([piece(3, 12, true)])).toEqual(both);
  });
  it("no rule says that a message is taken unsigned where its signature is checked in front of the handler", () => {
    const named = (files: Record<string, string>) => [...packs.allHoles(repoOf(files), null).found.keys()].filter((k) => /-unsigned$/.test(k));
    const flask = (wrong: string) => ({
      "requirements.txt": "flask==3.1.0\n",
      "app.py": `import hashlib\nimport hmac\nimport os\n\nfrom flask import Flask, abort, request\n\napp = Flask(__name__)\n\n\n@app.before_request\ndef check():\n    ours = "sha256=" + hmac.new(os.environ["GITHUB_WEBHOOK_SECRET"].encode(), request.get_data(), hashlib.sha256).hexdigest()\n    if not hmac.compare_digest(ours, request.headers.get("X-Hub-Signature-256", "")):\n        ${wrong}\n\n\n@app.post("/github/webhook")\ndef hook():\n    event = request.get_json()\n    if event["action"] == "closed":\n        db.issues.update_one({"id": event["issue"]["id"]}, {"$set": {"state": "closed"}})\n    return "", 204\n`,
    });
    expect(named(flask("abort(401)"))).toEqual([]);
    expect(named(flask('app.logger.warning("wrong signature")'))).toEqual(["partner-event-unsigned"]);
    const twilio = (guard: string) => ({
      "package.json": '{"dependencies":{"express":"5.1.0","twilio":"5.4.0"}}',
      "server.ts": `import express from "express";\nimport twilio from "twilio";\nimport { db } from "./db";\nconst app = express();\napp.use(express.urlencoded({ extended: false }));\napp.post("/twilio/webhook", ${guard}async (req, res) => {\n  await db.message.create({ data: { from: req.body.From, text: req.body.Body } });\n  res.type("text/xml").send("<Response/>");\n});\napp.listen(3000);\n`,
    });
    expect(named(twilio("twilio.webhook(), "))).toEqual([]);
    expect(named(twilio(""))).toEqual(["partner-event-unsigned"]);
    // (told by the list of ways in, not by the rule)
    expect(doors.doors(repoOf(twilio("twilio.webhook({ validate: false }), "))).doors.map((d: { auth: string }) => d.auth)).toEqual(["none seen"]);
  });
  it("handlers written below the routes: a sign-in on the last route is not one on the first", () => {
    const routes = ['app.get("/api/customers", listCustomers);', 'app.get("/api/orders", requireAuth, listOrders);', 'app.get("/api/notes", requireAuth, listNotes);'];
    const app = (order: number[]) => ({
      "package.json": '{"dependencies":{"express":"5.1.0","express-session":"1.18.0","@prisma/client":"6.0.0"}}',
      "prisma/schema.prisma": "model User {\n  id String @id\n  name String\n  email String\n  phone String\n  address String\n}\nmodel Order {\n  id String @id\n  userId String\n}\nmodel Note {\n  id String @id\n  userId String\n}\n",
      "server.js": `const express = require("express");\nconst { PrismaClient } = require("@prisma/client");\nconst prisma = new PrismaClient();\nconst app = express();\nfunction requireAuth(req, res, next) {\n  if (!req.session.user) return res.status(401).end();\n  next();\n}\n${order.map((i) => routes[i]).join("\n")}\nasync function listCustomers(req, res) {\n  res.json(await prisma.user.findMany({ select: { id: true, email: true, phone: true, address: true } }));\n}\nasync function listOrders(req, res) {\n  res.json(await prisma.order.findMany({ where: { userId: req.session.user.id } }));\n}\nasync function listNotes(req, res) {\n  res.json(await prisma.note.findMany({ where: { userId: req.session.user.id } }));\n}\napp.listen(3000);\n`,
    });
    const named = (order: number[]) => [...packs.allHoles(repoOf(app(order)), null).found.keys()].filter((k) => k === "people-open");
    expect(named([0, 1, 2])).toEqual(["people-open"]);
    expect(named([1, 2, 0])).toEqual(["people-open"]);
    const all = app([0, 1, 2]);
    all["server.js"] = all["server.js"].replace('customers", list', 'customers", requireAuth, list');
    expect([...packs.allHoles(repoOf(all), null).found.keys()]).not.toContain("people-open");
  });
  it("knows a sign-in that another file puts in front", () => {
    const files = (use: string) => ({ "package.json": '{"dependencies":{"hono":"4.9.0"}}', "src/people.ts": 'import { Hono } from "hono";\nexport const people = new Hono();\npeople.get("/", async (c) => {\n  return c.json(await db.query("SELECT id, name FROM customers"));\n});\n', "src/auth.ts": 'export const signedIn = async (c, next) => {\n  const user = await readToken(c.req.header("authorization"));\n  if (!user) return c.json({ error: "Sign in" }, 401);\n  await next();\n};\n', "src/app.ts": `import { Hono } from "hono";\nimport { people } from "./people";\nimport { signedIn } from "./auth";\nconst app = new Hono();\n${use}app.route("/api/people", people);\nexport default app;\n` });
    const shut = (use: string) => new Set(doors.pieces(repoOf(files(use))).filter((p) => p.file === "src/people.ts").map((p) => p.shut));
    expect(shut('app.use("/api/*", signedIn);\n')).toEqual(new Set([true]));
    expect(shut("")).toEqual(new Set([false]));
  });
  it("a middleware that lets guests through, or only sets a session up, is no sign-in", () => {
    const app = (guard: string, use: string) => mapOf({ "package.json": '{"dependencies":{"express":"5.1.0","openai":"6.0.0"}}', "guard.js": guard, "server.js": `const express = require("express");\nconst { g } = require("./guard");\nconst app = express();\n${use}\napp.post("/api/ask", async (req, res) => {\n  const r = await openai.chat.completions.create({ model: "x", messages: req.body.messages });\n  res.json(r);\n});\n` }).doors[0];
    const by = (body: string) => app(`exports.g = async function g(req, res, next) {\n${body}\n  next();\n};\n`, "app.use(g);");
    const seen = (body: string) => by(body).auth;
    expect(seen("  if (!req.session.user) return res.status(401).end();")).toBe("checked");
    expect(seen("  const token = req.headers.authorization;\n  if (!token) return next();\n  try { req.user = verify(token); } catch { return res.status(401).end(); }")).toBe("none seen");
    expect(seen('  if (req.path.startsWith("/api/admin") && !req.session.user?.isAdmin) return res.status(403).end();')).toBe("none seen");
    expect(seen('  if (req.path.startsWith("/api") && !req.session.user) return res.status(401).end();')).toBe("checked");
    expect(seen('  if (req.path === "/login") return next();\n  if (!req.session.user) return res.status(401).end();')).toBe("checked");
    expect(seen('  if (req.path === "/api/ask") return next();\n  if (!req.session.user) return res.status(401).end();')).toBe("none seen");
    expect(seen("  if (OPEN.includes(req.path)) return next();\n  if (!req.session.user) return res.status(401).end();")).toBe("none seen");
    expect(seen("  const user = req.session.user;\n  if (user?.banned) return res.status(403).end();")).toBe("none seen");
    expect(seen('  const user = req.session.user;\n  if (user && user.role === "admin") return next();\n  return res.status(403).end();')).toBe("checked");
    expect(by("  if (OPEN.includes(req.path)) return next();\n  if (!req.session.user) return res.status(401).end();").by).toBe("g stands in front, and was not seen to ask every request for a sign-in");
    const used = (use: string) => app("exports.g = 1;\n", use).auth;
    for (const no of ["app.use(cookieSession({ keys: [K] }));", "app.use(expressSession({ secret: K }));", "app.use(sessionMiddleware({ store }));", "app.use(doubleCsrfProtection);", "app.use(auth({ authRequired: false }));", "app.use(expressjwt({ secret: K, credentialsRequired: false }));", 'app.use(expressjwt({ secret: K }).unless({ path: ["/api/ask"] }));']) expect(used(no), no).toBe("none seen");
    for (const yes of ["app.use(requireAuth());", "app.use(auth());", 'app.use(expressjwt({ secret: K }).unless({ path: ["/login"] }));', "app.use(requireSession);", "app.use(sessionRequired);"]) expect(used(yes), yes).toBe("checked");
  });
  it("a count of what is open already, held against a constant, is a limit", () => {
    const at = "app/routes/forgot.tsx";
    const text = (test: string) => `import { sendMail } from "../mail.server";\nconst OPEN_LINKS = 3;\nexport async function action({ request }) {\n  const form = await request.formData();\n  const person = await db.person.findUnique({ where: { email: String(form.get("email")) } });\n  if (${test}) {\n    await db.reset.create({ data: { personId: person.id } });\n    await sendMail(person.email, "Your link");\n  }\n  return { sent: true };\n}\n`;
    const limit = (test: string) => mapOf({ "package.json": '{"dependencies":{"react-router":"7.9.0","@react-router/node":"7.9.0"}}', [at]: text(test) }).doors.map((d) => d.limit);
    expect(limit("person && person._count.resets < OPEN_LINKS")).toEqual([true]);
    expect(limit("person")).toEqual([false]);
  });
});

/** The map as an object: { "DELETE /items/:id": "checked" }. */
const seen = (files: Record<string, string>) => Object.fromEntries(mapOf(files).doors.map((d) => [`${d.method ?? "ANY"} ${d.way}`, d.auth]));
/** What the map says stands there, in words, for one way in. */
const said = (files: Record<string, string>, way: string) => mapOf(files).doors.find((d) => `${d.method ?? "ANY"} ${d.way}` === way)?.by ?? null;
/** The rules that name something there. */
const holesOf = (files: Record<string, string>) => Object.keys(named(doors, files));
const deps = (...names: string[]) => ({ "package.json": JSON.stringify({ name: "shop", dependencies: Object.fromEntries(names.map((n) => [n, "1.0.0"])) }) });

describe("genclass cyber doors: a guard is what it does for this one route (JavaScript)", () => {
  const EXPRESS = deps("express", "express-session", "cookie-parser", "passport", "jsonwebtoken");
  /** An Express app with two ways to delete, `/items/:id` below `middle` and `/public/items/:id` too. */
  const app = (middle: string, more: Record<string, string> = {}) => ({
    ...EXPRESS,
    "server.js": `import express from "express";\nimport session from "express-session";\nimport cookieParser from "cookie-parser";\nimport passport from "passport";\nimport jwt from "jsonwebtoken";\nimport { db } from "./db.js";\nconst app = express();\n${middle}\napp.get("/items", async (req, res) => res.json(await db.item.findMany()));\napp.delete("/items/:id", async (req, res) => { await db.item.delete({ where: { id: req.params.id } }); res.json({ ok: true }); });\napp.delete("/public/items/:id", async (req, res) => { await db.item.delete({ where: { id: req.params.id } }); res.json({ ok: true }); });\napp.listen(3000);\n`,
    ...more,
  });
  const ways = (middle: string, more = {}) => {
    const m = seen(app(middle, more));
    return [m["GET /items"], m["DELETE /items/:id"], m["DELETE /public/items/:id"]];
  };
  const OPEN = "none seen";
  const SHUT = "checked";

  it("a session, cookies or a token that are only set up ask nobody", () => {
    expect(ways('app.use(session({ secret: process.env.SESSION_SECRET }));\napp.use(cookieParser());\napp.use(passport.initialize());\napp.use(passport.session());')).toEqual([OPEN, OPEN, OPEN]);
    expect(ways('app.use(session({ secret: process.env.SESSION_SECRET }));\napp.use((req, res, next) => (req.session.userId ? next() : res.sendStatus(401)));')).toEqual([SHUT, SHUT, SHUT]);
  });
  it("a middleware that reads who it is and goes on for everybody is no check", () => {
    const note = (end: string) => `app.use((req, res, next) => {\n  const token = req.headers.authorization?.split(" ")[1];\n  if (!token) ${end}\n  try { req.user = jwt.verify(token, process.env.JWT_SECRET); } catch { return res.status(401).end(); }\n  next();\n});`;
    expect(ways(note("return next();"))).toEqual([OPEN, OPEN, OPEN]);
    expect(ways(note("return res.status(401).end();"))).toEqual([SHUT, SHUT, SHUT]);
  });
  it("addresses that are let through: from a list, a Set, a pattern and a helper in another file", () => {
    const guard = (test: string) => `app.use((req, res, next) => {\n  if (${test}) return next();\n  if (!req.session.userId) return res.status(401).json({ error: "sign in" });\n  next();\n});`;
    const want = [SHUT, SHUT, OPEN];
    expect(ways(`const FREE = ["/public", "/login"];\n${guard("FREE.some((p) => req.path.startsWith(p))")}`)).toEqual(want);
    expect(ways(`const FREE = [/^\\/public\\//, /^\\/login$/];\n${guard("FREE.some((re) => re.test(req.path))")}`)).toEqual(want);
    expect(ways(`import { isFree } from "./free.js";\n${guard("isFree(req.path)")}`, { "free.js": 'const FREE = new Set(["public", "login"]);\nexport const isFree = (path) => FREE.has(path.split("/")[1]);\n' })).toEqual(want);
    expect(ways(guard('req.path === "/login"'))).toEqual([SHUT, SHUT, SHUT]);
    // the way in that is let through is the one that is named
    const files = app(guard('req.path.startsWith("/public")'));
    const line = files["server.js"].split("\n").findIndex((l) => l.startsWith('app.delete("/public')) + 1;
    expect(named(doors, files)["door-delete"]).toEqual([`server.js:${line}`]);
  });
  it("a guard that spares one method leaves that method open, and no other", () => {
    const guard = (test: string) => `app.use((req, res, next) => {\n  if (${test}) return next();\n  if (!req.session.userId) return res.sendStatus(401);\n  next();\n});`;
    expect(ways(guard('req.method === "GET"'))).toEqual([OPEN, SHUT, SHUT]);
    expect(ways(guard('["GET", "HEAD", "OPTIONS"].includes(req.method)'))).toEqual([OPEN, SHUT, SHUT]);
    expect(ways(guard('req.method !== "GET"'))).toEqual([SHUT, OPEN, OPEN]);
    expect(ways(guard('req.method === "OPTIONS"'))).toEqual([SHUT, SHUT, SHUT]);
  });
  it("a guard that hangs on what cannot be read is no sign-in, says so, and no hole is named behind it", () => {
    const files = app('import { settings } from "./settings.js";\napp.use((req, res, next) => {\n  if (settings.freePaths.includes(req.path)) return next();\n  if (!req.session.userId) return res.sendStatus(401);\n  next();\n});', { "settings.js": "export const settings = await loadSettings();\n" });
    expect(seen(files)["DELETE /items/:id"]).toBe(OPEN);
    expect(said(files, "DELETE /items/:id")).toMatch(/could not be read/);
    expect(holesOf(files)).not.toContain("door-delete");
    const kept = app('app.use(async (req, res, next) => {\n  const free = await db.freePath.findFirst({ where: { path: req.path } });\n  if (free) return next();\n  if (!req.session.userId) return res.sendStatus(401);\n  next();\n});');
    expect(seen(kept)["DELETE /items/:id"]).toBe(OPEN);
    expect(said(kept, "DELETE /items/:id")).toMatch(/could not be read \(db\.freePath\.findFirst\)/);
    const plain = app('app.use((req, res, next) => { if (!req.session.userId) req.guest = true; next(); });\napp.get("/api/me", (req, res) => { if (!req.session.userId) return res.sendStatus(401); res.json({}); });');
    expect(holesOf(plain)).toContain("door-delete");
  });
  it("a guard put in front only when a setting says so is no sign-in; one in front in any case is", () => {
    const files = (cond: string) => app(`function signedIn(req, res, next) { if (!req.session.userId) return res.sendStatus(401); next(); }\n${cond}app.use(signedIn);`);
    expect(seen(files('if (process.env.ASK_SIGN_IN === "yes") '))["DELETE /items/:id"]).toBe(OPEN);
    expect(said(files('if (process.env.ASK_SIGN_IN === "yes") '), "DELETE /items/:id")).toMatch(/ASK_SIGN_IN/);
    expect(seen(files(""))["DELETE /items/:id"]).toBe(SHUT);
  });
  it("a setting inside a guard is read as one nobody made: a switch that skips it leaves it shut, one that turns it on does not", () => {
    const guard = (test: string, more = "") => app(`${more}app.use((req, res, next) => {\n  if (${test}) return next();\n  if (!req.session.userId) return res.sendStatus(401);\n  next();\n});`);
    for (const skip of ['process.env.SKIP_SIGN_IN === "yes"', 'process.env.NODE_ENV === "test"', "process.env.SKIP_SIGN_IN"]) expect(seen(guard(skip))["DELETE /items/:id"], skip).toBe(SHUT);
    expect(seen(guard("isDev", 'const isDev = process.env.NODE_ENV !== "production";\n'))["DELETE /items/:id"]).toBe(SHUT);
    for (const ask of ['process.env.ASK_SIGN_IN !== "yes"', "!process.env.ASK_SIGN_IN"]) {
      expect(seen(guard(ask))["DELETE /items/:id"], ask).toBe(OPEN);
      expect(said(guard(ask), "DELETE /items/:id"), ask).toMatch(/could not be read \(ASK_SIGN_IN\)/);
    }
  });
  it("turning somebody away for another reason is no sign-in: a block list, a limit, a setting that is missing", () => {
    const guard = (first: string, last: string) => ways(`import { limits, blocks } from "./lists.js";\napp.use(async (req, res, next) => {\n  ${first}\n  const token = req.headers.authorization;\n  ${last}\n});`, { "lists.js": "export const blocks = async (ip) => !!(await db.block.findFirst({ where: { ip } }));\nexport const limits = { ok: async (ip) => (await db.hit.count({ where: { ip } })) < 100 };\n" })[1];
    for (const first of ["if (await blocks(req.ip)) return res.status(403).end();", "if (!(await limits.ok(req.ip))) return res.status(429).end();", 'if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is not set");']) {
      expect(guard(first, "req.person = token ? jwt.decode(token) : null;\n  next();"), first).toBe(OPEN);
      expect(guard(first, "if (!token) return res.sendStatus(401);\n  req.person = jwt.verify(token, process.env.JWT_SECRET);\n  next();"), first).toBe(SHUT);
    }
  });
  it("asking what somebody may do is a sign-in, asking about their address or a switch is not", () => {
    const guard = (test: string) => app(`import { hasPermission, checkAccess, ability, flags, isBanned } from "./perms.js";\napp.use(async (req, res, next) => {\n  if (${test}) return res.status(403).end();\n  next();\n});`);
    for (const may of ['!(await hasPermission("items:delete"))', "!(await checkAccess())", 'ability.cannot("delete", "Item")']) expect(seen(guard(may))["DELETE /items/:id"], may).toBe(SHUT);
    for (const other of ['!(await flags.isOn("deletes"))', "await isBanned(req.ip)", '/bot/i.test(req.headers["user-agent"] ?? "")']) expect(seen(guard(other))["DELETE /items/:id"], other).toBe(OPEN);
  });
  it("`unless` spares the addresses and methods it is given", () => {
    const koa = (opts: string) => seen({ ...deps("express", "express-jwt"), "server.js": `import express from "express";\nimport { expressjwt } from "express-jwt";\nconst app = express();\napp.use(expressjwt({ secret: process.env.JWT_SECRET, algorithms: ["HS256"]${opts} }).unless({ path: ["/login", /^\\/public\\/.*/, { url: "/news", methods: ["GET"] }] }));\napp.delete("/items/:id", (req, res) => res.end());\napp.delete("/public/items/:id", (req, res) => res.end());\napp.get("/news", (req, res) => res.end());\napp.post("/news", (req, res) => res.end());\n` });
    expect(koa("")).toEqual({ "DELETE /items/:id": SHUT, "DELETE /public/items/:id": OPEN, "GET /news": OPEN, "POST /news": SHUT });
    expect(koa(", credentialsRequired: false")["DELETE /items/:id"]).toBe(OPEN);
  });
  it("a project's own regular expression that could run for ever is not run: the way in is not called shut", () => {
    const guard = (re: string) => app(`app.use((req, res, next) => {\n  if (${re}.test(req.path)) return next();\n  if (!req.session.userId) return res.sendStatus(401);\n  next();\n});`);
    for (const re of ["/^(\\/|[a-z]+)+$/", `/^${"(a|a)".repeat(40)}$/`, `/${"a?".repeat(40)}${"a".repeat(40)}$/`, "/.*.*.*.*.*x$/"]) {
      const before = process.cpuUsage();
      expect(seen(guard(re))["DELETE /items/:id"], re).toBe(OPEN);
      expect(process.cpuUsage(before).user / 1000, re).toBeLessThan(2_000);
    }
    expect(seen(guard("/^\\/(?:login|signup)(?:\\/.*)?$/"))["DELETE /items/:id"]).toBe(SHUT);
  });
  it("route(...).all(guard) and a controller written as a list: the guard is the route's own", () => {
    const files = {
      ...EXPRESS,
      "server.js": 'import express from "express";\nimport { items } from "./items.js";\nimport { signedIn } from "./guard.js";\nconst app = express();\napp.route("/pages/:id").all(signedIn).delete((req, res) => res.end());\napp.route("/posts/:id").delete((req, res) => res.end());\napp.delete("/items/:id", items.remove);\napp.delete("/notes/:id", items.drop);\n',
      "items.js": 'import { signedIn } from "./guard.js";\nexport const items = {\n  remove: [signedIn, async (req, res) => { res.end(); }],\n  drop: [async (req, res) => { res.end(); }],\n};\n',
      "guard.js": "export const signedIn = (req, res, next) => (req.session?.userId ? next() : res.status(401).end());\n",
    };
    expect(seen(files)).toEqual({ "DELETE /items/:id": SHUT, "DELETE /notes/:id": OPEN, "DELETE /pages/:id": SHUT, "DELETE /posts/:id": OPEN });
  });
  it("routes that another file adds to the app: a guard stands before those added after it", () => {
    const routes = (name: string) => `module.exports = (app) => {\n  app.delete("/${name}/:id", async (req, res) => { res.end(); });\n};\n`;
    const files = { ...EXPRESS, "server.js": 'const express = require("express");\nconst app = express();\nrequire("./notes")(app);\napp.use((req, res, next) => (req.session.userId ? next() : res.sendStatus(401)));\nrequire("./items")(app);\n', "items.js": routes("items"), "notes.js": routes("notes") };
    expect(seen(files)).toEqual({ "DELETE /items/:id": SHUT, "DELETE /notes/:id": OPEN });
  });
  it("a look-up that finds nobody and goes on is no check; one that stops is", () => {
    const guard = (end: string) => `app.use(async (req, res, next) => {\n  const found = await db.session.findUnique({ where: { id: req.cookies.sid ?? "" } });\n  req.person = found?.person ?? null;\n  ${end}\n});`;
    expect(ways(guard("next();"))[1]).toBe(OPEN);
    expect(ways(guard("if (!req.person) return res.sendStatus(401);\n  next();"))[1]).toBe(SHUT);
  });
  it("Fastify: a hook that asks the route's address or its options, and a plugin for the whole app", () => {
    const files = (hook: string) => ({
      ...deps("fastify", "fastify-plugin", "@fastify/jwt"),
      "server.js": `import Fastify from "fastify";\nimport auth from "./auth.js";\nconst app = Fastify();\napp.register(auth);\napp.delete("/items/:id", async () => ({}));\napp.delete("/news/:id", { config: { open: true } }, async () => ({}));\n`,
      "auth.js": `import fp from "fastify-plugin";\nexport default fp(async (app) => {\n  app.addHook("onRequest", async (request, reply) => {\n${hook}\n  });\n});\n`,
    });
    expect(seen(files("    if (request.routeOptions.config.open) return;\n    await request.jwtVerify();"))).toEqual({ "DELETE /items/:id": SHUT, "DELETE /news/:id": OPEN });
    expect(seen(files('    if (request.url.startsWith("/news")) return;\n    await request.jwtVerify();'))).toEqual({ "DELETE /items/:id": SHUT, "DELETE /news/:id": OPEN });
    expect(seen(files("    try { await request.jwtVerify(); } catch { request.user = null; }"))).toEqual({ "DELETE /items/:id": OPEN, "DELETE /news/:id": OPEN });
  });
  it("Hono: the library's jwt, one that is spared for some addresses, and a cookie that is only read", () => {
    const files = (middle: string) => ({ ...deps("hono"), "src/index.ts": `import { Hono } from "hono";\nimport { jwt } from "hono/jwt";\nimport { except } from "hono/combine";\nimport { getSignedCookie } from "hono/cookie";\nconst app = new Hono();\n${middle}\napp.delete("/api/items/:id", (c) => c.json({}));\napp.delete("/api/public/:id", (c) => c.json({}));\nexport default app;\n` });
    expect(seen(files('app.use("/api/*", jwt({ secret: process.env.JWT_SECRET }));'))).toEqual({ "DELETE /api/items/:id": SHUT, "DELETE /api/public/:id": SHUT });
    expect(seen(files('app.use("/api/*", except("/api/public/*", jwt({ secret: process.env.JWT_SECRET })));'))).toEqual({ "DELETE /api/items/:id": SHUT, "DELETE /api/public/:id": OPEN });
    const cookie = (end: string) => files(`app.use("/api/*", async (c, next) => {\n  const id = await getSignedCookie(c, process.env.COOKIE_SECRET, "sid");\n  ${end}\n  await next();\n});`);
    expect(seen(cookie('if (!id) return c.json({ error: "sign in" }, 401);'))["DELETE /api/items/:id"]).toBe(SHUT);
    expect(seen(cookie('c.set("person", id);'))["DELETE /api/items/:id"]).toBe(OPEN);
  });
  it("NestJS: a guard for the whole app with a mark that opens a route, and a guard that turns nobody away", () => {
    const files = (guard: string) => ({
      ...deps("@nestjs/core", "@nestjs/common", "@nestjs/passport"),
      "src/app.module.ts": 'import { Module } from "@nestjs/common";\nimport { APP_GUARD } from "@nestjs/core";\nimport { SignInGuard } from "./sign-in.guard";\nimport { ItemsController } from "./items.controller";\n@Module({ controllers: [ItemsController], providers: [{ provide: APP_GUARD, useClass: SignInGuard }] })\nexport class AppModule {}\n',
      "src/open.ts": 'import { SetMetadata } from "@nestjs/common";\nexport const Open = () => SetMetadata("open", true);\n',
      "src/sign-in.guard.ts": guard,
      "src/items.controller.ts": 'import { Controller, Delete, Param } from "@nestjs/common";\nimport { Open } from "./open";\n@Controller("items")\nexport class ItemsController {\n  @Delete(":id")\n  remove(@Param("id") id: string) { return db.item.delete({ where: { id } }); }\n  @Open()\n  @Delete("old/:id")\n  drop(@Param("id") id: string) { return db.old.delete({ where: { id } }); }\n}\n',
    });
    const own = (end: string) => `import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";\nimport { Reflector } from "@nestjs/core";\n@Injectable()\nexport class SignInGuard implements CanActivate {\n  constructor(private reflector: Reflector) {}\n  canActivate(context: ExecutionContext) {\n    if (this.reflector.getAllAndOverride("open", [context.getHandler(), context.getClass()])) return true;\n    const request = context.switchToHttp().getRequest();\n    ${end}\n  }\n}\n`;
    expect(seen(files(own("return !!request.session?.userId;")))).toEqual({ "DELETE /items/:id": SHUT, "DELETE /items/old/:id": OPEN });
    expect(seen(files(own("request.guest = !request.session?.userId; return true;")))["DELETE /items/:id"]).toBe(OPEN);
    const passport = (body: string) => `import { Injectable } from "@nestjs/common";\nimport { AuthGuard } from "@nestjs/passport";\n@Injectable()\nexport class SignInGuard extends AuthGuard("jwt") {${body}}\n`;
    expect(seen(files(passport("")))["DELETE /items/:id"]).toBe(SHUT);
    expect(seen(files(passport("\n  handleRequest(err, user) { return user || null; }\n")))["DELETE /items/:id"]).toBe(OPEN);
  });
  it("tRPC and safe actions: the chain counts, not the name of the procedure", () => {
    const trpc = (use: string) => ({
      ...deps("@trpc/server"),
      "src/trpc.ts": `import { initTRPC, TRPCError } from "@trpc/server";\nconst t = initTRPC.create();\nexport const router = t.router;\nexport const open = t.procedure;\nexport const protectedProcedure = t.procedure${use};\n`,
      "src/items.ts": 'import { router, open, protectedProcedure } from "./trpc";\nexport const itemRouter = router({\n  remove: protectedProcedure.mutation(({ input }) => db.item.delete({ where: { id: input.id } })),\n  drop: open.mutation(({ input }) => db.item.delete({ where: { id: input.id } })),\n});\n',
    });
    const chain = '.use(({ ctx, next }) => {\n  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });\n  return next({ ctx });\n})';
    expect(seen(trpc(chain))).toEqual({ "POST /api/trpc/item.drop": OPEN, "POST /api/trpc/item.remove": SHUT });
    expect(seen(trpc(""))["POST /api/trpc/item.remove"]).toBe(OPEN);
    const action = (use: string) => ({
      ...deps("next", "next-safe-action"),
      "lib/safe-action.ts": `import { createSafeActionClient } from "next-safe-action";\nimport { auth } from "@/auth";\nexport const client = createSafeActionClient();\nexport const memberClient = client.use(async ({ next }) => {\n  const session = await auth();\n  ${use}\n  return next({ ctx: { user: session?.user } });\n});\n`,
      "app/actions.ts": '"use server";\nimport { memberClient } from "../lib/safe-action";\nexport const removeItem = memberClient.action(async ({ parsedInput }) => { await db.item.delete({ where: { id: parsedInput.id } }); });\n',
    });
    expect(seen(action('if (!session) throw new Error("Not signed in");'))).toEqual({ "POST removeItem()": SHUT });
    expect(seen(action(""))).toEqual({ "POST removeItem()": OPEN });
  });
  it("a handler that reads who is asking and turns nobody away has no check, and one with a reason in the map is no hole", () => {
    const files = (use: string) => ({ ...deps("next", "next-auth"), "auth.ts": 'import NextAuth from "next-auth";\nexport const { auth, handlers } = NextAuth({ providers: [] });\n', "app/api/items/[id]/route.ts": `import { auth } from "@/auth";\nexport async function DELETE(req, { params }) {\n  const session = await auth();\n  ${use}\n  await db.item.delete({ where: { id: (await params).id } });\n  return Response.json({ ok: true });\n}\n` });
    const only = files('console.log("removed by", session?.user?.email ?? "somebody");');
    expect(seen(only)).toEqual({ "DELETE /api/items/:id": OPEN });
    expect(said(only, "DELETE /api/items/:id")).toBe("auth is read, and nobody is turned away for it");
    expect(holesOf(only)).not.toContain("door-delete");
    expect(seen(files('if (!session) return new Response("no", { status: 401 });'))).toEqual({ "DELETE /api/items/:id": SHUT });
  });
  it("a session that is set, emptied or asked for a cart says nothing of who somebody is", () => {
    const files = (body: string) => ({ ...EXPRESS, "server.js": `import express from "express";\nconst app = express();\napp.post("/x", async (req, res) => {\n  ${body}\n  res.json({});\n});\n` });
    expect(seen(files("req.session.cart = [...(req.session.cart ?? []), req.body.id];"))).toEqual({ "POST /x": OPEN });
    expect(seen(files("await new Promise((done) => req.session.regenerate(done));"))).toEqual({ "POST /x": OPEN });
    expect(seen(files("if (!req.session.userId) return res.sendStatus(401);"))).toEqual({ "POST /x": SHUT });
  });
});

describe("genclass cyber doors: the file that stands in front is followed too", () => {
  const route = "export async function DELETE(req, { params }) {\n  await db.item.delete({ where: { id: (await params).id } });\n  return Response.json({});\n}\n";
  const app = (middleware: string, more: Record<string, string> = {}, ...names: string[]) => ({ ...deps("next", ...names), "app/api/items/[id]/route.ts": route, "app/api/public/items/[id]/route.ts": route, "middleware.ts": middleware, ...more });
  const two = (files: Record<string, string>) => {
    const m = seen(files);
    return [m["DELETE /api/items/:id"], m["DELETE /api/public/items/:id"]];
  };
  const GATE = "gate";
  const OPEN = "none seen";
  const ALL = 'export const config = { matcher: ["/((?!_next/static|favicon.ico).*)"] };\n';

  it("Auth.js: the session alone asks nobody; a redirect for nobody does, and public addresses are spared", () => {
    const v5 = (body: string) => app(`import { auth } from "@/auth";\nexport default auth((req) => {\n${body}\n});\n${ALL}`, {}, "next-auth");
    expect(two(app(`export { auth as middleware } from "@/auth";\n${ALL}`, { "auth.ts": 'import NextAuth from "next-auth";\nexport const { auth, handlers } = NextAuth({ providers: [] });\n' }, "next-auth"))).toEqual([OPEN, OPEN]);
    expect(two(app(`export { auth as middleware } from "@/auth";\n${ALL}`, { "auth.ts": 'import NextAuth from "next-auth";\nexport const { auth, handlers } = NextAuth({ providers: [], callbacks: { authorized({ auth, request }) {\n  if (request.nextUrl.pathname.startsWith("/api/public")) return true;\n  return !!auth?.user;\n} } });\n' }, "next-auth"))).toEqual([GATE, OPEN]);
    expect(two(v5('  if (!req.auth && !req.nextUrl.pathname.startsWith("/api/public")) return Response.redirect(new URL("/login", req.url));'))).toEqual([GATE, OPEN]);
    expect(two(v5('  if (req.auth && req.nextUrl.pathname === "/login") return Response.redirect(new URL("/", req.url));'))).toEqual([OPEN, OPEN]);
  });
  it("Clerk: the middleware alone asks nobody, protect() does", () => {
    const clerk = (body: string) => app(`import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";\nconst isPublic = createRouteMatcher(["/sign-in(.*)", "/api/public(.*)"]);\nexport default clerkMiddleware(${body});\n${ALL}`, {}, "@clerk/nextjs");
    expect(two(clerk(""))).toEqual([OPEN, OPEN]);
    expect(two(clerk("async (auth, req) => { if (!isPublic(req)) await auth.protect(); }"))).toEqual([GATE, OPEN]);
    expect(two(clerk("async (auth, req) => { await auth.protect(); }"))).toEqual([GATE, GATE]);
  });
  it("a session that is only kept fresh, and one that sends strangers away", () => {
    const own = (end: string) => app(`import { NextResponse } from "next/server";\nimport { createServerClient } from "@supabase/ssr";\nexport async function middleware(request) {\n  const response = NextResponse.next({ request });\n  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { cookies: {} });\n  const { data: { user } } = await supabase.auth.getUser();\n  ${end}\n  return response;\n}\n${ALL}`, {}, "@supabase/ssr");
    expect(two(own(""))).toEqual([OPEN, OPEN]);
    expect(two(own('if (!user && !request.nextUrl.pathname.startsWith("/api/public")) return NextResponse.redirect(new URL("/login", request.url));'))).toEqual([GATE, OPEN]);
  });
  it("one that asks for changes only, and a matcher that names other addresses", () => {
    const own = (test: string, config: string) => app(`import { NextResponse } from "next/server";\nexport async function middleware(req) {\n  if (${test} && !(await sessions.find(req.cookies.get("session")?.value))) return new NextResponse("sign in", { status: 401 });\n  return NextResponse.next();\n}\n${config}`, { "app/api/items/route.ts": "export async function GET() {\n  return Response.json(await db.item.findMany());\n}\n" });
    const changes = seen(own('["POST", "PUT", "PATCH", "DELETE"].includes(req.method)', ALL));
    expect([changes["GET /api/items"], changes["DELETE /api/items/:id"]]).toEqual([OPEN, GATE]);
    expect(two(own("true", 'export const config = { matcher: ["/api/items/:path*"] };\n'))).toEqual([GATE, OPEN]);
    expect(two(own("true", 'export const config = { matcher: ["/dashboard/:path*"] };\n'))).toEqual([OPEN, OPEN]);
  });
  it("what cannot be read is said, and no hole is named behind it", () => {
    const files = app(`import { NextResponse } from "next/server";\nimport { rules } from "./rules";\nexport async function middleware(req) {\n  const open = (await rules()).some((r) => r.matches(req.nextUrl.pathname));\n  if (!open && !req.cookies.get("session")) return NextResponse.redirect(new URL("/login", req.url));\n  return NextResponse.next();\n}\n${ALL}`, { "rules.ts": 'export const rules = async () => (await fetch("https://rules.example/list")).json();\n' }, "next-auth");
    expect(two(files)).toEqual([OPEN, OPEN]);
    expect(said(files, "DELETE /api/items/:id")).toBe("middleware.ts stands in front, and whether it lets this request through could not be read");
    expect(holesOf(files)).not.toContain("door-delete");
  });
  it("SvelteKit: a hook that asks on a folder's group or an address; one that only looks up who it is", () => {
    const handler = 'import { json } from "@sveltejs/kit";\nexport const DELETE = async ({ params }) => {\n  await db.item.delete({ where: { id: params.id } });\n  return json({});\n};\n';
    const files = (body: string) => ({ ...deps("@sveltejs/kit"), "src/routes/(app)/items/[id]/+server.ts": handler, "src/routes/share/[id]/+server.ts": handler, "src/hooks.server.ts": `import { redirect } from "@sveltejs/kit";\nexport const handle = async ({ event, resolve }) => {\n  event.locals.user = await findUser(event.cookies.get("sid"));\n${body}\n  return resolve(event);\n};\nasync function findUser(id) { return id ? db.user.findFirst({ where: { sid: id } }) : null; }\n` });
    expect(seen(files('  if (event.route.id?.startsWith("/(app)") && !event.locals.user) redirect(303, "/login");'))).toEqual({ "DELETE /items/:id": GATE, "DELETE /share/:id": OPEN });
    expect(seen(files('  if (!event.url.pathname.startsWith("/share") && !event.locals.user) redirect(303, "/login");'))).toEqual({ "DELETE /items/:id": GATE, "DELETE /share/:id": OPEN });
    expect(seen(files(""))).toEqual({ "DELETE /items/:id": OPEN, "DELETE /share/:id": OPEN });
  });
});

describe("genclass cyber doors: a guard is what it does for this one route (Python, PHP, Ruby and Go)", () => {
  const OPEN = "none seen";
  const SHUT = "checked";
  const PY = { "requirements.txt": "fastapi\nflask\ndjango\ndjangorestframework\n" };

  it("FastAPI: a middleware, as a function and as a class, with the addresses it spares", () => {
    const routes = '\n@app.delete("/api/items/{item_id}")\ndef remove(item_id: int):\n    db.execute("DELETE FROM items WHERE id = :id", {"id": item_id})\n    return {"ok": True}\n\n@app.get("/health")\ndef health():\n    return {"ok": True}\n';
    const fn = (body: string) => ({ ...PY, "main.py": `from fastapi import FastAPI, Request\nfrom fastapi.responses import JSONResponse\napp = FastAPI()\nOPEN_PATHS = {"/health", "/login"}\n\n@app.middleware("http")\nasync def who(request: Request, call_next):\n${body}\n    return await call_next(request)\n${routes}` });
    const refuse = '        return JSONResponse({"detail": "sign in"}, status_code=401)';
    expect(seen(fn(`    if request.url.path not in OPEN_PATHS and request.cookies.get("sid") not in SESSIONS:\n${refuse}`))).toEqual({ "DELETE /api/items/:item_id": SHUT, "GET /health": OPEN });
    expect(seen(fn(`    if request.method != "GET" and request.cookies.get("sid") not in SESSIONS:\n${refuse}`))).toEqual({ "DELETE /api/items/:item_id": SHUT, "GET /health": OPEN });
    expect(seen(fn('    request.state.user = request.cookies.get("sid")'))).toEqual({ "DELETE /api/items/:item_id": OPEN, "GET /health": OPEN });
    const cls = (more: string) => ({ ...PY, "main.py": `from fastapi import FastAPI\nfrom starlette.middleware.base import BaseHTTPMiddleware\nfrom starlette.responses import JSONResponse\n\nclass SignedIn(BaseHTTPMiddleware):\n    def __init__(self, app, spared=()):\n        super().__init__(app)\n        self.spared = spared\n\n    async def dispatch(self, request, call_next):\n        if any(request.url.path.startswith(p) for p in self.spared):\n            return await call_next(request)\n        if request.headers.get("authorization") not in SESSIONS:\n            return JSONResponse({"detail": "sign in"}, status_code=401)\n        return await call_next(request)\n\napp = FastAPI()\napp.add_middleware(SignedIn${more})\n${routes}` });
    expect(seen(cls(', spared=["/health"]'))).toEqual({ "DELETE /api/items/:item_id": SHUT, "GET /health": OPEN });
    expect(seen(cls(', spared=["/api", "/health"]'))["DELETE /api/items/:item_id"]).toBe(OPEN);
  });
  it("FastAPI: a person who must be there, one who may be, a scheme that only looks for a header, and a role made to order", () => {
    const file = (needs: string) => ({ ...PY, "main.py": `from fastapi import Depends, FastAPI, HTTPException\nfrom fastapi.security import OAuth2PasswordBearer\napp = FastAPI()\nscheme = OAuth2PasswordBearer(tokenUrl="token")\nloose = OAuth2PasswordBearer(tokenUrl="token", auto_error=False)\n\ndef person(token: str = Depends(loose)):\n    me = find(token)\n    if me is None:\n        raise HTTPException(status_code=401)\n    return me\n\ndef maybe_person(token: str = Depends(loose)):\n    if token is None:\n        return None\n    return find(token)\n\ndef role(name: str):\n    def check(me=Depends(person)):\n        if me.role != name:\n            raise HTTPException(status_code=403)\n        return me\n    return check\n\n@app.delete("/items/{item_id}")\ndef remove(item_id: int, me=Depends(${needs})):\n    db.execute("DELETE FROM items WHERE id = :id", {"id": item_id})\n` });
    const auth = (needs: string) => seen(file(needs))["DELETE /items/:item_id"];
    expect(["person", 'role("admin")'].map(auth)).toEqual([SHUT, SHUT]);
    expect(["maybe_person", "loose", "scheme"].map(auth)).toEqual([OPEN, OPEN, OPEN]);
  });
  it("Flask: what runs before every request, by the route's name and by its address, and what only looks", () => {
    const file = (body: string) => ({ ...PY, "app.py": `from flask import Flask, abort, g, redirect, request, session\napp = Flask(__name__)\n\n@app.before_request\ndef before():\n${body}\n\n@app.route("/login", methods=["POST"])\ndef login():\n    return "ok"\n\n@app.route("/items/<int:item_id>", methods=["DELETE"])\ndef remove(item_id):\n    db.execute("DELETE FROM items WHERE id = ?", (item_id,))\n    return "ok"\n` });
    const both = (body: string) => {
      const m = seen(file(body));
      return [m["POST /login"], m["DELETE /items/:item_id"]];
    };
    expect(both('    if request.endpoint in ("login", "static"):\n        return None\n    if "user_id" not in session:\n        return redirect("/login")')).toEqual([OPEN, SHUT]);
    expect(both('    if not request.path.startswith("/login") and not session.get("user_id"):\n        abort(401)')).toEqual([OPEN, SHUT]);
    expect(both('    g.user = session.get("user_id")')).toEqual([OPEN, OPEN]);
    // what somebody may do is about who they are; their address is not
    for (const may of ["not check_access()", 'not has_role("admin")', 'not current_permission.can("delete")']) expect(both(`    if ${may}:\n        abort(403)`)[1], may).toBe(SHUT);
    for (const other of ["ip_is_blocked(request.remote_addr)", '"bot" in request.headers.get("User-Agent", "")']) expect(both(`    if ${other}:\n        abort(403)`)[1], other).toBe(OPEN);
    // a setting is read as one nobody made, and a block list is no sign-in
    const asks = '    if not session.get("user_id"):\n        abort(401)';
    expect(both(`    if os.getenv("SKIP_SIGN_IN") == "1":\n        return None\n${asks}`)[1]).toBe(SHUT);
    expect(both(`    if os.getenv("ASK_SIGN_IN") != "1":\n        return None\n${asks}`)[1]).toBe(OPEN);
    expect(both(`    if Block.query.filter_by(ip=request.remote_addr).first() is not None:\n        abort(403)\n${asks}`)[1]).toBe(SHUT);
    expect(both('    if Block.query.filter_by(ip=request.remote_addr).first() is not None:\n        abort(403)\n    g.user = session.get("user_id")')[1]).toBe(OPEN);
  });
  it("Flask: a decorator of the project's own, one that lets guests through, and a class of handlers", () => {
    const file = (inner: string) => ({ ...PY, "app.py": `from functools import wraps\nfrom flask import Flask, abort, g, session\nfrom flask.views import MethodView\napp = Flask(__name__)\n\ndef signed_in(view):\n    @wraps(view)\n    def wrapped(*args, **kwargs):\n${inner}\n        return view(*args, **kwargs)\n    return wrapped\n\n@app.route("/items/<int:item_id>", methods=["DELETE"])\n@signed_in\ndef remove(item_id):\n    return "ok"\n\nclass Notes(MethodView):\n    decorators = [signed_in]\n    def delete(self, note_id):\n        return "ok"\n\nclass Tags(MethodView):\n    def delete(self, tag_id):\n        return "ok"\n\napp.add_url_rule("/notes/<int:note_id>", view_func=Notes.as_view("notes"))\napp.add_url_rule("/tags/<int:tag_id>", view_func=Tags.as_view("tags"))\n` });
    expect(seen(file('        if session.get("user_id") is None:\n            abort(401)'))).toEqual({ "DELETE /items/:item_id": SHUT, "DELETE /notes/:note_id": SHUT, "DELETE /tags/:tag_id": OPEN });
    // (one that cannot be followed to its end is read by its words)
    expect(seen(file('        match session:\n            case _:\n                pass\n        if g.user is None:\n            abort(401)'))["DELETE /items/:item_id"]).toBe(SHUT);
    expect(seen(file('        g.user = session.get("user_id")'))).toEqual({ "DELETE /items/:item_id": OPEN, "DELETE /notes/:note_id": OPEN, "DELETE /tags/:tag_id": OPEN });
  });
  it("Django: a middleware for all, the views it leaves out, and the REST framework's open classes", () => {
    const files = (settings: string, views: string) => ({ ...PY, "manage.py": "import django\n", "shop/settings.py": settings, "shop/urls.py": 'from django.urls import path\nfrom . import views\nurlpatterns = [path("orders/<int:pk>/delete/", views.remove), path("news/<int:pk>/delete/", views.news)]\n', "shop/views.py": views });
    const plain = "from django.contrib.auth.decorators import login_not_required, login_required, user_passes_test\nfrom rest_framework.decorators import api_view, permission_classes\nfrom rest_framework.permissions import AllowAny, IsAuthenticated, IsAuthenticatedOrReadOnly\n\n";
    const body = (name: string) => `def ${name}(request, pk):\n    Order.objects.filter(pk=pk).delete()\n    return done()\n\n`;
    const get = (settings: string, a: string, b: string) => {
      const m = Object.entries(seen(files(settings, `${plain}${a}${body("remove")}${b}${body("news")}`)));
      return ["orders", "news"].map((n) => m.find(([k]) => k.includes(n))?.[1]);
    };
    expect(get('MIDDLEWARE = ["django.contrib.auth.middleware.LoginRequiredMiddleware"]\n', "", "@login_not_required\n")).toEqual([SHUT, OPEN]);
    expect(get('MIDDLEWARE = ["django.contrib.auth.middleware.AuthenticationMiddleware"]\n', "@login_required\n", "")).toEqual([SHUT, OPEN]);
    expect(get("", "@user_passes_test(lambda user: user.is_staff)\n", "")).toEqual([SHUT, OPEN]);
    expect(get('REST_FRAMEWORK = {"DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"]}\n', '@api_view(["DELETE"])\n', '@api_view(["DELETE"])\n@permission_classes([AllowAny])\n')).toEqual([SHUT, OPEN]);
    expect(get("", '@api_view(["DELETE"])\n@permission_classes([IsAuthenticatedOrReadOnly])\n', '@api_view(["GET"])\n@permission_classes([IsAuthenticatedOrReadOnly])\n')).toEqual([SHUT, OPEN]);
  });
  it("signing somebody in is no check of who they are, in Python and in Rails", () => {
    const py = (body: string) => seen({ ...PY, "shop/urls.py": 'from django.urls import path\nfrom . import views\nurlpatterns = [path("enter/", views.enter)]\n', "shop/views.py": `from django.contrib.auth import authenticate, login\n\ndef enter(request):\n${body}\n    return done()\n` });
    expect(Object.values(py('    user = authenticate(request, username=request.POST["name"], password=request.POST["password"])\n    if user is not None:\n        login(request, user)'))).toEqual([OPEN]);
    expect(Object.values(py("    if not request.user.is_authenticated:\n        return HttpResponse(status=401)"))).toEqual([SHUT]);
    const rb = (body: string) => seen({ "config/routes.rb": 'Rails.application.routes.draw do\n  post "/session", to: "sessions#create"\nend\n', "app/controllers/sessions_controller.rb": `class SessionsController < ActionController::Base\n  def create\n${body}\n  end\nend\n` });
    expect(rb("    if user = User.authenticate_by(params.permit(:email, :password))\n      session[:user_id] = user.id\n    end\n    redirect_to root_path")).toEqual({ "POST /session": OPEN });
  });
  it("Laravel: middleware in the controller, only and except, taken away again, and a form request's own authorize()", () => {
    const files = (routes: string, controller: string, more = {}) => ({ "composer.json": '{"require":{"laravel/framework":"^12.0"}}', artisan: "", "routes/web.php": `<?php\nuse App\\Http\\Controllers\\ItemController;\n${routes}\n`, "app/Http/Controllers/ItemController.php": `<?php\nnamespace App\\Http\\Controllers;\nuse Illuminate\\Routing\\Controllers\\HasMiddleware;\nuse Illuminate\\Routing\\Controllers\\Middleware;\nclass ItemController extends Controller implements HasMiddleware {\n${controller}\n  public function index() { return Item::all(); }\n  public function destroy(DropItemRequest $request, $id) { Item::destroy($id); }\n}\n`, ...more });
    const both = (routes: string, controller = "", more = {}) => {
      const m = seen(files(routes, controller, more));
      return [m["GET /items"], m["DELETE /items/:id"]];
    };
    const plain = "Route::get('/items', [ItemController::class, 'index']);\nRoute::delete('/items/{id}', [ItemController::class, 'destroy']);";
    expect(both(plain)).toEqual([OPEN, OPEN]);
    expect(both(plain, "  public static function middleware(): array { return [new Middleware('auth', except: ['index'])]; }")).toEqual([OPEN, SHUT]);
    expect(both(plain, "  public static function middleware(): array { return [new Middleware('auth', only: ['index'])]; }")).toEqual([SHUT, OPEN]);
    expect(both(plain, "  public function __construct() { $this->middleware('auth')->except('index'); }")).toEqual([OPEN, SHUT]);
    expect(both("Route::middleware('auth')->group(function () {\n  Route::get('/items', [ItemController::class, 'index'])->withoutMiddleware('auth');\n  Route::delete('/items/{id}', [ItemController::class, 'destroy']);\n});")).toEqual([OPEN, SHUT]);
    const request = (body: string) => ({ "app/Http/Requests/DropItemRequest.php": `<?php\nnamespace App\\Http\\Requests;\nclass DropItemRequest extends FormRequest {\n  public function authorize(): bool { return ${body}; }\n}\n` });
    expect(both(plain, "", request("$this->user() !== null && $this->user()->is_admin"))).toEqual([OPEN, SHUT]);
    expect(both(plain, "", request("true"))).toEqual([OPEN, OPEN]);
  });
  it("Rails: what one controller adds another takes away; a line that only finds the person asks nobody", () => {
    const files = (base: string, own: string) => ({ "config/routes.rb": "Rails.application.routes.draw do\n  resources :items, only: [:index, :destroy]\nend\n", "app/controllers/application_controller.rb": `class ApplicationController < ActionController::Base\n${base}\nend\n`, "app/controllers/items_controller.rb": `class ItemsController < ApplicationController\n${own}\n  def index\n    @items = Item.all\n  end\n\n  def destroy\n    Item.find(params[:id]).destroy\n  end\nend\n` });
    const both = (base: string, own = "") => {
      const m = seen(files(base, own));
      return [m["GET /items"], m["DELETE /items/:id"]];
    };
    const asks = "  before_action :require_login\n\n  private\n\n  def require_login\n    redirect_to login_path unless session[:user_id]\n  end";
    expect(both(asks)).toEqual([SHUT, SHUT]);
    expect(both(asks, "  skip_before_action :require_login, only: [:index]")).toEqual([OPEN, SHUT]);
    expect(both(asks, "  skip_before_action :require_login")).toEqual([OPEN, OPEN]);
    expect(both("  before_action :set_current_user\n\n  private\n\n  def set_current_user\n    @current_user = User.find_by(id: session[:user_id])\n  end")).toEqual([OPEN, OPEN]);
    expect(both("", "  before_action :check_token, except: [:index]\n\n  def check_token\n    authenticate_or_request_with_http_token { |token, _| token == ENV[\"API_TOKEN\"] }\n  end\n")).toEqual([OPEN, SHUT]);
  });
  it("Go: a middleware that goes on without a sign-in, one that forgets to stop, and the addresses it spares", () => {
    const gin = (guard: string) => ({ "go.mod": "module example.com/shop\n", "main.go": `package main\n\nimport "github.com/gin-gonic/gin"\n\nfunc Signed() gin.HandlerFunc {\n\treturn func(c *gin.Context) {\n${guard}\n\t\tc.Next()\n\t}\n}\n\nfunc main() {\n\tr := gin.Default()\n\tr.Use(Signed())\n\tr.POST("/login", login)\n\tr.DELETE("/items/:id", remove)\n\tr.Run()\n}\n\nfunc login(c *gin.Context) { c.Status(204) }\nfunc remove(c *gin.Context) { db.Exec("DELETE FROM items WHERE id = $1", c.Param("id")) }\n` });
    const both = (guard: string) => {
      const m = seen(gin(guard));
      return [m["POST /login"], m["DELETE /items/:id"]];
    };
    expect(both('\t\tif _, ok := sessions[c.GetHeader("Authorization")]; !ok {\n\t\t\tc.AbortWithStatus(401)\n\t\t\treturn\n\t\t}')).toEqual([SHUT, SHUT]);
    expect(both('\t\tif c.Request.URL.Path != "/login" && find(c.GetHeader("Authorization")) == nil {\n\t\t\tc.AbortWithStatus(401)\n\t\t\treturn\n\t\t}')).toEqual([OPEN, SHUT]);
    expect(both('\t\tif c.GetHeader("Authorization") == "" {\n\t\t\tc.JSON(401, gin.H{"error": "sign in"})\n\t\t}')).toEqual([OPEN, OPEN]);
    expect(both('\t\tif token := c.GetHeader("Authorization"); token != "" {\n\t\t\tc.Set("user", find(token))\n\t\t}')).toEqual([OPEN, OPEN]);
  });
  it("Go: a guard stands before the routes of its own group, function and router, and before a router it is wrapped around", () => {
    const guard = 'func signed(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n\t\tif c, err := r.Cookie("sid"); err != nil || find(c.Value) == nil {\n\t\t\thttp.Error(w, "sign in", http.StatusUnauthorized)\n\t\t\treturn\n\t\t}\n\t\tnext.ServeHTTP(w, r)\n\t})\n}\n\nfunc remove(w http.ResponseWriter, r *http.Request) { db.Exec("DELETE FROM items WHERE id = $1", r.PathValue("id")) }\n';
    const go = (body: string, imports = '"net/http"') => seen({ "go.mod": "module example.com/shop\n", "main.go": `package main\n\nimport (\n\t${imports}\n)\n\n${body}\n\n${guard}` });
    const chi = '"net/http"\n\t"github.com/go-chi/chi/v5"';
    expect(go('func main() {\n\tr := chi.NewRouter()\n\tr.Delete("/notes/{id}", remove)\n\tr.Group(func(r chi.Router) {\n\t\tr.Use(signed)\n\t\tr.Delete("/items/{id}", remove)\n\t})\n\tr.Mount("/admin", admin())\n\thttp.ListenAndServe(":3000", r)\n}\n\nfunc admin() http.Handler {\n\tr := chi.NewRouter()\n\tr.Use(signed)\n\tr.Delete("/tags/{id}", remove)\n\treturn r\n}', chi)).toEqual({ "DELETE /admin/tags/:id": SHUT, "DELETE /items/:id": SHUT, "DELETE /notes/:id": OPEN });
    const mux = (serve: string) => go(`func routes() http.Handler {\n\tmux := http.NewServeMux()\n\tmux.HandleFunc("DELETE /items/{id}", remove)\n\treturn mux\n}\n\nfunc main() {\n\thttp.ListenAndServe(":3000", ${serve})\n}`);
    expect(mux("signed(routes())")).toEqual({ "DELETE /items/:id": SHUT });
    expect(mux("routes()")).toEqual({ "DELETE /items/:id": OPEN });
    expect(mux("http.NewCrossOriginProtection().Handler(routes())")).toEqual({ "DELETE /items/:id": OPEN });
  });
});

/** What a stranger meets on each way in: "shut" (a sign-in, in the route or in front), "secret" (what they send is looked at) or "open". */
const meets = (files: Record<string, string>, ...packages: string[]) =>
  Object.fromEntries(
    mapOf({ "package.json": JSON.stringify({ name: "shop", dependencies: Object.fromEntries(packages.map((p) => [p, "1.0.0"])) }), ...files }).doors.map((d) => [
      `${d.method ?? "ANY"} ${d.way}`,
      d.auth === "none seen" ? "open" : d.auth === "secret" ? "secret" : "shut",
    ]),
  );
const ADD = "async (req, res) => { res.json(await db.pan.create({ data: req.body })); }";
/** An Express app with these lines in it. */
const express = (lines: string, ...packages: string[]) => meets({ "app.js": `import express from "express";\nimport passport from "passport";\nimport jwt from "jsonwebtoken";\nconst app = express();\n${lines}\napp.listen(3000);\n` }, "express", ...packages);
const MUST = 'const must = (req, res, next) => { if (!req.user) return res.status(401).json({ error: "sign in" }); next(); };';

describe("genclass cyber doors: a reader of the session is no check (JavaScript)", () => {
  it("Passport: the session step and a guest strategy ask nobody, a token strategy does, a password is what is sent", () => {
    expect(
      express(`app.use(passport.authenticate("session"));
app.post("/pans", ${ADD});
app.post("/pots", passport.authenticate("jwt", { session: false }), ${ADD});
app.post("/lids", passport.authenticate(["jwt", "anonymous"], { session: false }), ${ADD});
app.post("/login", passport.authenticate("local"), (req, res) => res.json(req.user));
app.get("/auth/google", passport.authenticate("google"));`),
    ).toEqual({ "POST /pans": "open", "POST /pots": "shut", "POST /lids": "open", "POST /login": "secret", "GET /auth/google": "open" });
  });
  it("Passport with a function of the project's own, which says what happens to nobody; and a check of the body's shape", () => {
    expect(
      express(`app.post("/a", (req, res, next) => passport.authenticate("jwt", (err, user) => { if (err || !user) return res.status(401).end(); req.user = user; next(); })(req, res, next), ${ADD});
app.post("/b", (req, res, next) => passport.authenticate("jwt", (err, user) => { if (err) return next(err); req.user = user; next(); })(req, res, next), ${ADD});
app.post("/c", (req, res, next) => { const { error } = shape.validate(req.body); if (error) return res.status(403).json(error); next(); }, ${ADD});`),
    ).toEqual({ "POST /a": "shut", "POST /b": "open", "POST /c": "open" });
  });
  it("a token that is only taken apart, and one that is verified and forgiven", () => {
    expect(
      express(`const token = (req) => req.headers.authorization?.slice(7);
app.post("/apart", (req, res, next) => { req.user = jwt.decode(token(req)); if (!req.user) return res.sendStatus(401); next(); }, ${ADD});
app.post("/forgiven", (req, res, next) => { try { req.user = jwt.verify(token(req), process.env.KEY); } catch { req.user = null; } next(); }, ${ADD});
app.post("/verified", (req, res, next) => { try { req.user = jwt.verify(token(req), process.env.KEY); next(); } catch { res.sendStatus(401); } }, ${ADD});`),
    ).toEqual({ "POST /apart": "open", "POST /forgiven": "open", "POST /verified": "shut" });
  });
  it("a session that is there for everybody: only what is in it says who somebody is", () => {
    const next = (test: string) => meets({ "lib/s.ts": 'import { getIronSession } from "iron-session";\nexport const session = async () => getIronSession(await cookies(), { cookieName: "s" });\n', "app/api/pans/route.ts": `import { session } from "@/lib/s";\nexport async function POST(req) {\n  const s = await session();\n  if (${test}) return new Response(null, { status: 401 });\n  return Response.json(await db.pan.create({ data: await req.json() }));\n}\n` }, "next", "iron-session");
    expect(next("!s")).toEqual({ "POST /api/pans": "open" });
    expect(next("!s.userId")).toEqual({ "POST /api/pans": "shut" });
    expect(express(`app.post("/a", (req, res, next) => (req.session ? next() : res.sendStatus(401)), ${ADD});\napp.post("/b", (req, res, next) => (req.session.uid ? next() : res.sendStatus(401)), ${ADD});`, "express-session")).toEqual({ "POST /a": "open", "POST /b": "shut" });
  });
  it("nobody is `null` where the code says so: held against `undefined` it lets everybody on", () => {
    const kit = (test: string) =>
      meets(
        {
          "src/hooks.server.ts": "export const handle = async ({ event, resolve }) => {\n  const sid = event.cookies.get(\"sid\");\n  event.locals.user = sid ? await db.user.findFirst({ where: { sid } }) : null;\n  return resolve(event);\n};\n",
          "src/routes/api/pans/+server.ts": `export async function POST({ locals, request }) {\n  if (${test}) return new Response(null, { status: 401 });\n  return Response.json(await db.pan.create({ data: await request.json() }));\n}\n`,
        },
        "@sveltejs/kit",
      )["POST /api/pans"];
    expect([kit("locals.user === undefined"), kit("locals.user === null"), kit("!locals.user")]).toEqual(["open", "shut", "shut"]);
  });
  it("Prisma leaves out what is undefined: a record looked up by `session?.user?.id` is found for a stranger", () => {
    const acts = (by: string) => meets({ "auth.ts": 'import NextAuth from "next-auth";\nexport const { auth } = NextAuth({ providers: [] });\n', "app/actions.ts": `"use server";\nimport { auth } from "@/auth";\nexport async function rename(id: string, name: string) {\n  const session = await auth();\n  const pan = await prisma.pan.findFirst({ where: { id, ownerId: ${by} } });\n  if (!pan) return { error: "not found" };\n  await prisma.pan.update({ where: { id }, data: { name } });\n}\n` }, "next", "next-auth", "@prisma/client");
    expect(acts("session?.user?.id")).toEqual({ "POST rename()": "open" });
    expect(acts("session.user.id")).toEqual({ "POST rename()": "shut" });
  });
});

describe("genclass cyber doors: order, method and address (JavaScript)", () => {
  it("a route above the guard is open, one below it is shut, and a handler in front of a guard never hands on to it", () => {
    expect(express(`${MUST}\nconst r = express.Router();\nr.post("/early", ${ADD});\nr.use(must);\nr.post("/late", ${ADD});\nr.post("/odd", must, ${ADD});\napp.use("/r", r);\napp.delete("/x", ${ADD}, must);`)).toEqual({ "POST /r/early": "open", "POST /r/late": "shut", "POST /r/odd": "shut", "DELETE /x": "open" });
  });
  it("lists of addresses and patterns: the ones they name, and no neighbour", () => {
    expect(
      express(`${MUST}\napp.use(["/desk", "/me"], must);\napp.use(/^\\/ops/, must);
app.post("/desk/a", ${ADD});\napp.post("/me", ${ADD});\napp.post("/menu", ${ADD});\napp.post("/ops/a", ${ADD});\napp.post(["/one", "/two"], ${ADD});\napp.post("/spread", ...[must], ${ADD});`),
    ).toEqual({ "POST /desk/a": "shut", "POST /me": "shut", "POST /menu": "open", "POST /ops/a": "shut", "POST /one": "open", "POST /two": "open", "POST /spread": "shut" });
  });
  it("a router written as a class, and controllers whose handlers are fields", () => {
    expect(
      meets(
        {
          "src/app.ts": 'import express from "express";\nimport { PanRoutes } from "./pans";\nconst app = express();\napp.use("/pans", new PanRoutes().router);\napp.listen(1);\n',
          "src/pans.ts": 'import { Router } from "express";\nconst must = (req, res, next) => (req.user ? next() : res.sendStatus(401));\nclass Pans {\n  add = async (req, res) => { res.json(await db.pan.create({ data: req.body })); };\n}\nexport class PanRoutes {\n  router = Router();\n  pans = new Pans();\n  constructor() {\n    this.router.post("/", this.pans.add);\n    this.router.put("/:id", must, this.pans.add);\n  }\n}\n',
        },
        "express",
      ),
    ).toEqual({ "POST /pans": "open", "PUT /pans/:id": "shut" });
  });
  it("Hono: an exact address, `on`, a base address of its own, and one of two guards is enough", () => {
    const body = "async (c) => c.json(await db.pan.create({ data: await c.req.json() }))";
    expect(
      meets(
        {
          "src/index.ts": `import { Hono } from "hono";\nimport { some } from "hono/combine";\nimport { createFactory } from "hono/factory";\nconst must = async (c, next) => { if (!(await db.token.find(c.req.header("Authorization")))) return c.json({}, 401); await next(); };\nconst look = async (c, next) => { console.log(c.req.header("Authorization")); await next(); };\nconst app = new Hono();\napp.use("/desk", must);\napp.use("/shut/*", must);\napp.post("/desk", ${body});\napp.post("/desk/deep", ${body});\napp.on("POST", "/shut/a", ${body});\napp.post("/either", some(must, look), ${body});\nconst made = createFactory().createHandlers(must, ${body});\napp.post("/made", ...made);\nconst v2 = app.basePath("/v2");\nv2.use("*", must);\nv2.post("/pans", ${body});\nexport default app;\n`,
        },
        "hono",
      ),
    ).toEqual({ "POST /desk": "shut", "POST /desk/deep": "open", "POST /shut/a": "shut", "POST /either": "open", "POST /made": "shut", "POST /v2/pans": "shut" });
  });
  it("Koa: a guard that may be told to let guests on, and one that speaks only after the work", () => {
    const body = "async (ctx) => { ctx.body = await db.pan.create({ data: ctx.request.body }); }";
    expect(
      meets(
        {
          "app.js": `import Koa from "koa";\nimport Router from "@koa/router";\nimport jwt from "jsonwebtoken";\nconst auth = (guests = false) => async (ctx, next) => { const token = ctx.header.authorization; if (!token) { if (guests) return next(); ctx.throw(401); } ctx.state.user = jwt.verify(token, "k"); await next(); };\nconst late = async (ctx, next) => { await next(); if (!ctx.state.user) ctx.status = 401; };\nconst app = new Koa();\nconst r = new Router({ prefix: "/v1" });\nr.post("/a", auth(), ${body});\nr.post("/b", auth(true), ${body});\nr.post("/c", late, ${body});\napp.use(r.routes());\napp.listen(1);\n`,
        },
        "koa",
        "@koa/router",
      ),
    ).toEqual({ "POST /v1/a": "shut", "POST /v1/b": "open", "POST /v1/c": "open" });
  });
  it("Fastify: the files of a folder, each at the address of its own folder, with the plugins that were loaded the same way", () => {
    const add = "async (request) => db.pan.create({ data: request.body })";
    expect(
      meets(
        {
          "src/app.js": 'const { join } = require("node:path");\nconst load = require("@fastify/autoload");\nmodule.exports = async (app) => {\n  app.register(load, { dir: join(__dirname, "plugins") });\n  app.register(load, { dir: join(__dirname, "routes"), options: { prefix: "/v1" } });\n};\n',
          "src/plugins/gate.js": 'const fp = require("fastify-plugin");\nmodule.exports = fp(async (app) => {\n  app.addHook("onRequest", async (request, reply) => {\n    if (request.url.startsWith("/v1/desk") && !(await db.token.find(request.headers.authorization))) return reply.code(401).send({});\n  });\n});\n',
          "src/routes/root.js": `module.exports = async function (app) {\n  app.post("/in", ${add});\n};\n`,
          "src/routes/desk/pans/index.js": `module.exports = async function (app) {\n  app.post("/", ${add});\n};\n`,
        },
        "fastify",
        "@fastify/autoload",
      ),
    ).toEqual({ "POST /v1/in": "open", "POST /v1/desk/pans": "shut" });
  });
  it("Fastify: one of a list is enough, and a hook after the answer stops nobody", () => {
    expect(
      meets(
        {
          "app.js": 'const app = require("fastify")();\napp.register(require("@fastify/jwt"), { secret: "x" });\napp.decorate("byToken", async (req) => { await req.jwtVerify(); });\napp.decorate("guest", async () => {});\nconst handler = async (req) => db.pan.create({ data: req.body });\napp.route({ method: "POST", url: "/a", preHandler: app.auth([app.byToken]), handler });\napp.route({ method: "POST", url: "/b", preHandler: app.auth([app.byToken, app.guest]), handler });\napp.route({ method: "POST", url: "/c", onResponse: app.byToken, handler });\napp.listen({ port: 1 });\n',
        },
        "fastify",
        "@fastify/auth",
      ),
    ).toEqual({ "POST /a": "shut", "POST /b": "open", "POST /c": "open" });
  });
});

describe("genclass cyber doors: a refusal that does not stop the work (JavaScript)", () => {
  const route = (body: string) => express(`const send = (res, status, body) => { res.status(status); res.json(body); };\nconst mustUser = async (req) => { if (!req.user) throw new Error("401"); return req.user; };\napp.delete("/pans/:id", async (req, res, next) => { ${body} });`)["DELETE /pans/:id"];
  const WORK = "await db.pan.delete({ where: { id: req.params.id } }); res.json({});";
  it("an answer without a return, by itself, through a helper and through next(error)", () => {
    expect(route(`if (!req.user) { res.sendStatus(401); } ${WORK}`)).toBe("open");
    expect(route(`if (!req.user) return res.sendStatus(401); ${WORK}`)).toBe("shut");
    expect(route(`if (!req.user) { send(res, 401, {}); } ${WORK}`)).toBe("open");
    expect(route(`if (!req.user) { send(res, 401, {}); return; } ${WORK}`)).toBe("shut");
    expect(route(`if (!req.user) next(new Error("no")); ${WORK}`)).toBe("open");
    expect(route(`if (!req.user) return next(new Error("no")); ${WORK}`)).toBe("shut");
  });
  it("a check nobody waits for, one that is forgiven, one that comes after the work, and one that does what it says", () => {
    expect(route(`mustUser(req); ${WORK}`)).toBe("open");
    expect(route(`try { await mustUser(req); } catch (e) { console.error(e); } ${WORK}`)).toBe("open");
    expect(route(`${WORK} if (!req.user) return res.sendStatus(401);`)).toBe("open");
    expect(route(`await mustUser(req); ${WORK}`)).toBe("shut");
  });
  it("Next.js: a redirect or an error that is made and not given back", () => {
    const next = (line: string) => meets({ "middleware.ts": `import { NextResponse } from "next/server";\nexport async function middleware(req) {\n  if (!(await db.session.find(req.cookies.get("sid")?.value))) ${line}\n  return NextResponse.next();\n}\n`, "app/api/pans/route.ts": "export async function POST(req) {\n  return Response.json(await db.pan.create({ data: await req.json() }));\n}\n" }, "next")["POST /api/pans"];
    expect(next('NextResponse.redirect(new URL("/login", req.url));')).toBe("open");
    expect(next('return NextResponse.redirect(new URL("/login", req.url));')).toBe("shut");
  });
  it("a plain server that tells the addresses apart itself", () => {
    expect(
      meets({
        "server.mjs": 'import http from "node:http";\nconst keys = new Set((process.env.KEYS ?? "").split(","));\nconst send = (res, status, body) => { res.writeHead(status); res.end(JSON.stringify(body)); };\nconst allowed = (req) => keys.has(req.headers.authorization ?? "");\nhttp.createServer(async (req, res) => {\n  if (req.method === "POST" && req.url === "/a") { if (!allowed(req)) { send(res, 401, {}); } await db.pan.create({ data: await read(req) }); return send(res, 201, {}); }\n  if (req.method === "POST" && req.url === "/b") { if (!allowed(req)) return send(res, 401, {}); await db.pan.create({ data: await read(req) }); return send(res, 201, {}); }\n  if (req.method === "GET" && req.url === "/a") return send(res, 200, await db.pan.findMany());\n  send(res, 404, {});\n}).listen(1);\n',
      }),
    ).toEqual({ "POST /a": "open", "POST /b": "shut", "GET /a": "open" });
  });
  it("a key in the address that is looked at, with and without a stop", () => {
    expect(express('app.post("/a", async (req, res) => { if (req.query.key !== process.env.KEY) { res.sendStatus(403); } await db.pan.deleteMany(); });\napp.post("/b", async (req, res) => { if (req.query.key !== process.env.KEY) return res.sendStatus(403); await db.pan.deleteMany(); });')).toEqual({ "POST /a": "open", "POST /b": "secret" });
  });
});

describe("genclass cyber doors: signing in and out (JavaScript)", () => {
  it("a sign-in looks at what is sent; a page for people who are not signed in, and a sign-out, ask for nothing", () => {
    expect(
      express(`app.post("/login", async (req, res) => { const user = await db.user.findUnique({ where: { email: req.body.email } }); if (!user || !(await bcrypt.compare(req.body.password, user.hash))) return res.status(401).json({ error: "wrong" }); req.session.uid = user.id; res.json({}); });
app.post("/logout", (req, res) => { req.session.destroy(() => res.sendStatus(204)); });
app.get("/session", (req, res) => { res.json(req.user ?? null); });`),
    ).toEqual({ "POST /login": "secret", "POST /logout": "open", "GET /session": "open" });
    expect(meets({ "src/routes/login/+page.server.ts": 'import { fail, redirect } from "@sveltejs/kit";\nexport function load({ locals }) {\n  if (locals.user) redirect(303, "/");\n}\nexport const actions = { default: async ({ request }) => {\n  const f = await request.formData();\n  const user = await byPassword(f.get("email"), f.get("password"));\n  if (!user) return fail(401, { error: "wrong" });\n  redirect(303, "/");\n} };\n' }, "@sveltejs/kit")).toMatchObject({ "GET /login": "open", "POST /login": "secret" });
  });
});

describe("genclass cyber doors: each framework's own ways to ask (JavaScript)", () => {
  it("Nest: the global prefix with what it leaves out, versions, a middleware for a controller, and marks of the project's own", () => {
    expect(
      meets(
        {
          "src/main.ts": 'import { NestFactory } from "@nestjs/core";\nimport { AppModule } from "./app.module";\nasync function start() {\n  const app = await NestFactory.create(AppModule);\n  app.enableVersioning();\n  app.setGlobalPrefix("api", { exclude: ["ping"] });\n  await app.listen(1);\n}\nstart();\n',
          "src/app.module.ts": 'import { MiddlewareConsumer, Module, RequestMethod } from "@nestjs/common";\nimport { Pans, Pots } from "./c";\nimport { Token } from "./token";\n@Module({ controllers: [Pans, Pots] })\nexport class AppModule {\n  configure(consumer: MiddlewareConsumer) {\n    consumer.apply(Token).exclude({ path: "pans/open", method: RequestMethod.POST }).forRoutes(Pans);\n  }\n}\n',
          "src/token.ts": 'import { Injectable, UnauthorizedException } from "@nestjs/common";\n@Injectable()\nexport class Token {\n  async use(req, res, next) {\n    if (!(await db.token.find(req.headers.authorization))) throw new UnauthorizedException();\n    next();\n  }\n}\n',
          "src/c.ts": 'import { applyDecorators, Controller, Get, Post, Put, UseGuards } from "@nestjs/common";\nimport { AuthGuard } from "@nestjs/passport";\nconst Signed = () => applyDecorators(UseGuards(AuthGuard("jwt")), ApiBearerAuth());\nclass Guest extends AuthGuard("jwt") {\n  handleRequest(err, user) {\n    return user ?? null;\n  }\n}\n@Controller({ path: "pans", version: "1" })\nexport class Pans {\n  constructor(private s: Service) {}\n  @Post() add() { return this.s.add(); }\n  @Post("open") open() { return this.s.add(); }\n}\n@Controller()\nexport class Pots {\n  constructor(private s: Service) {}\n  @Get("ping") ping() { return "ok"; }\n  @Signed() @Post("pots") add() { return this.s.add(); }\n  @UseGuards(Guest) @Put("pots") put() { return this.s.add(); }\n}\n',
        },
        "@nestjs/core",
      ),
    ).toEqual({ "POST /api/v1/pans": "shut", "POST /api/v1/pans/open": "open", "GET /ping": "open", "POST /api/pots": "shut", "PUT /api/pots": "open" });
  });
  it("Hapi: the default sign-in, routes that switch it off or only try, a scope, a prefix and a step for every request", () => {
    expect(
      meets(
        {
          "server.js": 'const Hapi = require("@hapi/hapi");\nconst server = Hapi.server({ port: 1 });\nserver.auth.strategy("token", "jwt", {});\nserver.auth.default("token");\nserver.register(require("./pans"), { routes: { prefix: "/v1" } });\nserver.ext("onPreHandler", (request, h) => {\n  if (request.path.startsWith("/v1/deep") && !request.auth.isAuthenticated) return h.redirect("/login").takeover();\n  return h.continue;\n});\n',
          "pans.js": 'const handler = (request) => db.pan.create({ data: request.payload });\nmodule.exports = { name: "pans", register: async (server) => {\n  server.route({ method: "POST", path: "/a", handler });\n  server.route({ method: "POST", path: "/b", options: { auth: false }, handler });\n  server.route({ method: "POST", path: "/c/{id}", options: { auth: { mode: "try" } }, handler });\n  server.route({ method: ["PUT", "PATCH"], path: "/d", options: { auth: { scope: ["admin"] } }, handler });\n  server.route({ method: "POST", path: "/deep/e", options: { auth: { mode: "optional" } }, handler });\n} };\n',
        },
        "@hapi/hapi",
      ),
    ).toEqual({ "POST /v1/a": "shut", "POST /v1/b": "open", "POST /v1/c/:id": "open", "PUT /v1/d": "shut", "PATCH /v1/d": "shut", "POST /v1/deep/e": "shut" });
  });
  it("Hapi: each server is judged by its own sign-in, not by that of a demo or of another server beside it", () => {
    const route = (path: string) => `server.route({ method: "DELETE", path: "${path}/{id}", handler: (request) => db.query("DELETE FROM pears WHERE id = $1", [request.params.id]) });\n`;
    const server = (rest: string) => `import Hapi from "@hapi/hapi";\nconst server = Hapi.server({ port: 1 });\n${rest}await server.start();\n`;
    const FALLBACK = 'server.auth.strategy("token", "jwt", { key: process.env.KEY });\nserver.auth.default("token");\n';
    const STEP = 'server.ext("onPreHandler", (request, h) => {\n  if (!SESSIONS.has(request.headers.authorization)) return h.response("no").code(401).takeover();\n  return h.continue;\n});\n';
    for (const signIn of [FALLBACK, STEP]) {
      expect(meets({ "src/server.js": server(route("/pears")), "demo/server.js": server(signIn + route("/crates")) }, "@hapi/hapi"), signIn).toEqual({ "DELETE /pears/:id": "open", "DELETE /crates/:id": "shut" });
      expect(meets({ "src/server.js": server(signIn + route("/pears")), "demo/server.js": server(route("/crates")) }, "@hapi/hapi"), signIn).toEqual({ "DELETE /pears/:id": "shut", "DELETE /crates/:id": "open" });
    }
    // (the sign-in in a plugin of its own, and the routes in a file of theirs, belong to the server that loads them)
    const parts = { "src/auth.js": `export default { name: "auth", register: async (server) => {\n${FALLBACK}} };\n`, "src/pears.js": 'export default [{ method: "DELETE", path: "/pears/{id}", handler: (request) => db.query("DELETE FROM pears WHERE id = $1", [request.params.id]) }];\n' };
    const main = (rest: string) => `import auth from "./auth.js";\nimport pears from "./pears.js";\n${server(`${rest}server.route(pears);\n`)}`;
    expect(meets({ ...parts, "src/server.js": main("await server.register(auth);\n") }, "@hapi/hapi")).toEqual({ "DELETE /pears/:id": "shut" });
    expect(meets({ "src/pears.js": parts["src/pears.js"], "src/server.js": main("").replace('import auth from "./auth.js";\n', ""), "demo/server.js": server(FALLBACK) }, "@hapi/hapi")).toEqual({ "DELETE /pears/:id": "open" });
  });
  it("React Router: the addresses are in routes.ts; a middleware above stands before an action, a loader above does not", () => {
    const action = "export async function action({ request }) {\n  return db.pan.create({ data: await request.json() });\n}\nexport default () => null;\n";
    const ask = 'if (!(await db.session.find(request.headers.get("Cookie")))) throw redirect("/login");';
    expect(
      meets(
        {
          "app/routes.ts": 'import { index, layout, prefix, route } from "@react-router/dev/routes";\nexport default [index("home.tsx"), route("pans/:id", "files/pan.tsx"), ...prefix("desk", [layout("shut.tsx", [route("a", "a.tsx")]), layout("loose.tsx", [route("b", "b.tsx")])])];\n',
          "app/home.tsx": "export default () => null;\n",
          "app/files/pan.tsx": action,
          "app/a.tsx": action,
          "app/b.tsx": action,
          "app/shut.tsx": `import { redirect } from "react-router";\nexport const middleware = [async ({ request }, next) => { ${ask} return next(); }];\nexport default () => null;\n`,
          "app/loose.tsx": `import { redirect } from "react-router";\nexport async function loader({ request }) { ${ask} return null; }\nexport default () => null;\n`,
        },
        "react-router",
      ),
    ).toEqual({ "POST /pans/:id": "open", "POST /desk/a": "shut", "POST /desk/b": "open" });
  });
  it("SvelteKit: a page is behind its group's layout only where it waits for it, and a layout stands before no action", () => {
    const page = (load: string) => meets({ "src/routes/(in)/+layout.server.ts": 'import { redirect } from "@sveltejs/kit";\nexport const load = async ({ locals }) => {\n  if (!locals.user) redirect(303, "/login");\n  return {};\n};\n', "src/routes/(in)/desk/+page.server.ts": `export const load = async (${load}\n  return { pans: await db.pan.findMany() };\n};\nexport const actions = { add: async ({ request }) => {\n  await db.pan.create({ data: { n: (await request.formData()).get("n") } });\n} };\n` }, "@sveltejs/kit");
    expect(page("{ parent }) => {\n  await parent();")).toMatchObject({ "GET /desk": "shut", "POST /desk?/add": "open" });
    expect(page(") => {")).toMatchObject({ "GET /desk": "open", "POST /desk?/add": "open" });
  });
  it("SvelteKit with Auth.js: the library's handle asks nobody, the project's own does where it says", () => {
    const post = "export const POST = async ({ request }) => Response.json(await db.pan.create({ data: await request.json() }));\n";
    expect(
      meets(
        {
          "src/auth.ts": 'import { SvelteKitAuth } from "@auth/sveltekit";\nexport const { handle } = SvelteKitAuth({ providers: [] });\n',
          "src/hooks.server.ts": 'import { sequence } from "@sveltejs/kit/hooks";\nimport { redirect } from "@sveltejs/kit";\nimport { handle as signIn } from "./auth";\nconst gate = async ({ event, resolve }) => {\n  if (event.url.pathname.startsWith("/desk")) {\n    const session = await event.locals.auth();\n    if (!session) redirect(303, "/login");\n  }\n  return resolve(event);\n};\nexport const handle = sequence(signIn, gate);\n',
          "src/routes/desk/api/+server.ts": post,
          "src/routes/shop/api/+server.ts": post,
        },
        "@sveltejs/kit",
      ),
    ).toEqual({ "POST /desk/api": "shut", "POST /shop/api": "open" });
  });
  it("Elysia: what a plugin asks stays its own unless it says otherwise; a mark in the options, jwt.verify, and a group", () => {
    expect(
      meets(
        {
          "src/index.ts": 'import { Elysia } from "elysia";\nimport { jwt } from "@elysiajs/jwt";\nconst ask = async ({ headers, status }) => { if (!(await db.token.find(headers.authorization))) return status(401); };\nconst own = new Elysia().onBeforeHandle(ask);\nconst all = new Elysia().onBeforeHandle({ as: "global" }, ask);\nconst add = ({ body }) => db.pan.create({ data: body });\nconst a = new Elysia({ prefix: "/a" }).use(own).post("/x", add);\nconst b = new Elysia({ prefix: "/b" }).use(all).post("/x", add);\nconst marks = new Elysia().macro({ signedIn: { async resolve({ status, cookie }) { if (!(await db.session.find(cookie.sid.value))) return status(401); } } });\nconst c = new Elysia({ prefix: "/c" }).use(marks).use(jwt({ secret: "x" })).post("/x", add, { signedIn: true }).post("/y", add).put("/x", async ({ jwt, headers, set, body }) => { if (!(await jwt.verify(headers.authorization))) { set.status = 401; return "no"; } return add({ body }); }).put("/y", async ({ jwt, headers, set, body }) => { if (!(await jwt.verify(headers.authorization))) { set.status = 401; } return add({ body }); });\nnew Elysia().use(a).use(b).group("/v1", (app) => app.use(c)).listen(1);\n',
        },
        "elysia",
      ),
    ).toEqual({ "POST /a/x": "open", "POST /b/x": "shut", "POST /v1/c/x": "shut", "POST /v1/c/y": "open", "PUT /v1/c/x": "shut", "PUT /v1/c/y": "open" });
  });
  it("Adonis: a named middleware, one that only looks, a resource with a guard for some of its actions, and the controller itself", () => {
    expect(
      meets(
        {
          "start/routes.ts": 'import router from "@adonisjs/core/services/router";\nimport { middleware } from "#start/kernel";\nconst Pans = () => import("#controllers/pans_controller");\nrouter.group(() => {\n  router.post("/a", [Pans, "store"]).use(middleware.auth());\n  router.post("/b", [Pans, "store"]).use(middleware.silent());\n  router.post("/c", [Pans, "own"]);\n  router.put("/c", [Pans, "may"]);\n  router.put("/d", [Pans, "look"]);\n  router.resource("pans", Pans).only(["store", "destroy"]).use(["destroy"], middleware.auth());\n}).prefix("/v1");\n',
          "start/kernel.ts": 'import router from "@adonisjs/core/services/router";\nexport const middleware = router.named({ auth: () => import("#middleware/auth_middleware"), silent: () => import("#middleware/silent_middleware") });\n',
          "app/middleware/auth_middleware.ts": "export default class AuthMiddleware {\n  async handle(ctx, next, options = {}) {\n    await ctx.auth.authenticateUsing(options.guards);\n    return next();\n  }\n}\n",
          "app/middleware/silent_middleware.ts": "export default class SilentMiddleware {\n  async handle(ctx, next) {\n    await ctx.auth.check();\n    return next();\n  }\n}\n",
          "app/controllers/pans_controller.ts": "export default class PansController {\n  async store({ request }) { return Pan.create(request.all()); }\n  async destroy({ params }) { const pan = await Pan.findOrFail(params.id); await pan.delete(); }\n  async may({ bouncer, request }) { await bouncer.with(PanPolicy).authorize('edit'); return Pan.create(request.all()); }\n  async look({ bouncer, request }) { console.log(await bouncer.with(PanPolicy).allows('edit')); return Pan.create(request.all()); }\n  async own({ auth, request }) { const user = auth.getUserOrFail(); return Pan.create({ ...request.all(), by: user.id }); }\n}\n",
        },
        "@adonisjs/core",
      ),
    ).toEqual({ "POST /v1/a": "shut", "POST /v1/b": "open", "POST /v1/c": "shut", "PUT /v1/c": "shut", "PUT /v1/d": "open", "POST /v1/pans": "open", "DELETE /v1/pans/:id": "shut" });
  });
  it("Bun's routes, itty-router's base, Cloudflare Pages, a Supabase function and next-connect", () => {
    expect(meets({ "s.ts": 'const who = async (req) => (req.cookies.get("sid") ? db.session.find(req.cookies.get("sid")) : null);\nBun.serve({ routes: { "/pans": { GET: async () => Response.json(await db.pan.findMany()), POST: async (req) => {\n  if (!(await who(req))) return new Response(null, { status: 401 });\n  return Response.json(await db.pan.create({ data: await req.json() }));\n} } } });\n' }, "bun-types")).toEqual({ "GET /pans": "open", "POST /pans": "shut" });
    expect(meets({ "src/i.js": 'import { Router, error } from "itty-router";\nconst must = async (request, env) => { if (!(await env.KV.get(request.headers.get("Authorization") ?? ""))) return error(401); };\nconst router = Router({ base: "/v1" });\nrouter.post("/a", must, async (request, env) => env.DB.prepare("insert into a values (1)").run()).post("/b", async (request, env) => env.DB.prepare("insert into b values (1)").run());\nexport default router;\n' }, "itty-router")).toEqual({ "POST /v1/a": "shut", "POST /v1/b": "open" });
    const pages = 'export const onRequestPost = async ({ request, env }) => {\n  await env.DB.prepare("insert into a values (?)").bind(await request.text()).run();\n  return new Response("ok");\n};\n';
    expect(meets({ "functions/desk/_middleware.ts": 'export async function onRequest(context) {\n  if (!(await context.env.KV.get(context.request.headers.get("Cookie") ?? ""))) return new Response("no", { status: 401 });\n  return context.next();\n}\n', "functions/desk/a.ts": pages, "functions/b.ts": pages }, "wrangler")).toEqual({ "POST /desk/a": "shut", "POST /b": "open" });
    const chain = 'import nc from "next-connect";\nimport { getSession } from "next-auth/react";\nconst add = async (req, res) => res.json(await db.pan.create({ data: req.body }));\nexport default nc().post(add).use(async (req, res, next) => { if (!(await getSession({ req }))) return res.status(401).end(); next(); }).put(add);\n';
    expect(meets({ "pages/api/pans.js": chain }, "next", "next-connect")).toEqual({ "POST /api/pans": "open", "PUT /api/pans": "shut" });
  });
  it("tRPC: the address it is served at with the guard in front, routers inside a router, and a mark on the procedure", () => {
    const app = (front: string) =>
      meets(
        {
          "src/app.ts": `import express from "express";\nimport { createExpressMiddleware } from "@trpc/server/adapters/express";\nimport { appRouter } from "./r";\nconst app = express();\n${MUST}\napp.use("/rpc", ${front}createExpressMiddleware({ router: appRouter }));\napp.listen(1);\n`,
          "src/r.ts": 'import { initTRPC, TRPCError } from "@trpc/server";\nconst t = initTRPC.context().meta().create();\nconst byMark = t.middleware(({ meta, ctx, next }) => { if (meta?.signedIn && !ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" }); return next(); });\nconst procedure = t.procedure.use(byMark);\nexport const appRouter = t.router({ pans: t.router({\n  add: procedure.mutation(({ input }) => db.pan.create({ data: input })),\n  cut: procedure.meta({ signedIn: true }).mutation(({ input }) => db.pan.delete({ where: { id: input } })),\n}) });\n',
        },
        "express",
        "@trpc/server",
      );
    expect(app("")).toMatchObject({ "POST /rpc/pans.add": "open", "POST /rpc/pans.cut": "shut" });
    expect(app("must, ")).toMatchObject({ "POST /rpc/pans.add": "shut", "POST /rpc/pans.cut": "shut" });
  });
  it("Next.js: a guard made by a wrapper with an option, React's cache(), and next-auth's withAuth around a function", () => {
    const files = {
      "lib/api.ts": 'import { getServerSession } from "next-auth";\nexport const api = (handler, options = {}) => async (req) => {\n  const session = await getServerSession();\n  if (options.auth && !session) return Response.json({}, { status: 401 });\n  return handler(req);\n};\n',
      "app/api/pans/route.ts": 'import { api } from "@/lib/api";\nconst add = async (req) => Response.json(await db.pan.create({ data: await req.json() }));\nexport const POST = api(add, { auth: true });\nexport const PUT = api(add);\n',
      "lib/dal.ts": 'import { cache } from "react";\nimport { cookies } from "next/headers";\nimport { redirect } from "next/navigation";\nexport const look = cache(async () => (await db.session.find((await cookies()).get("sid")?.value)) ?? null);\nexport const must = cache(async () => { const user = await look(); if (!user) redirect("/login"); return user; });\n',
      "app/actions.ts": '"use server";\nimport { look, must } from "@/lib/dal";\nexport async function add(n: string) { const user = await must(); await db.pan.create({ data: { n, by: user.id } }); }\nexport async function tap(id: string) { const user = await look(); await db.pan.update({ where: { id }, data: { by: user?.id } }); }\n',
    };
    expect(meets(files, "next", "next-auth")).toEqual({ "POST /api/pans": "shut", "PUT /api/pans": "open", "POST add()": "shut", "POST tap()": "open" });
    const wrapped = (options: string) => meets({ "middleware.ts": `import { withAuth } from "next-auth/middleware";\nimport { NextResponse } from "next/server";\nexport default withAuth(function middleware(req) { return NextResponse.next(); }${options});\n`, "app/api/pans/route.ts": "export async function POST(req) {\n  return Response.json(await db.pan.create({ data: await req.json() }));\n}\n" }, "next", "next-auth");
    expect(wrapped("")).toEqual({ "POST /api/pans": "shut" });
    expect(wrapped(", { callbacks: { authorized: () => true } }")).toEqual({ "POST /api/pans": "open" });
  });
  it("Nuxt: a wrapper with types of its own, and one that only writes down who it was", () => {
    const util = (body: string) => meets({ "server/utils/h.ts": `import type { EventHandler } from "h3";\nexport const ownHandler = <T extends Request, D>(handler: EventHandler<T, D>): EventHandler<T, D> => defineEventHandler<T>(async (event) => {\n  const session = await getUserSession(event);\n  ${body}\n  return handler(event);\n});\n`, "server/api/pans.post.ts": "export default ownHandler(async (event) => db.pan.create({ data: await readBody(event) }));\n" }, "nuxt");
    expect(util("if (!session?.user) throw createError({ statusCode: 401 });")).toEqual({ "POST /api/pans": "shut" });
    expect(util("console.log(session?.user);")).toEqual({ "POST /api/pans": "open" });
  });
});

/** An address of the "open"/"shut" kind for each name that says which it is: `n1-...` lets a stranger through, `y1-...` does not. */
const twins = (got: Record<string, string>) => {
  expect(Object.keys(got).length).toBeGreaterThan(1);
  expect(got).toEqual(Object.fromEntries(Object.keys(got).map((k) => [k, /[/ ]y\d/.test(k) ? "shut" : "open"])));
};
const NEXT = (files: Record<string, string>) => meets(Object.fromEntries(Object.entries(files).map(([p, t]) => [/\.ts$/.test(p) ? p : `app/api/${p}/route.ts`, t])), "next");

describe("genclass cyber doors: a stranger who makes something up (JavaScript)", () => {
  it("a cookie or a token that is only there is no check; one that is looked up is", () => {
    twins(
      express(`const there = (req, res, next) => (req.cookies.sid ? next() : res.sendStatus(401));
const known = async (req, res, next) => { const row = await db.session.findUnique({ where: { id: req.cookies.sid ?? "" } }); if (!row) return res.sendStatus(401); next(); };
const shaped = (req, res, next) => { if (!req.headers.authorization?.startsWith("Bearer ")) return res.sendStatus(401); next(); };
const proved = (req, res, next) => { try { jwt.verify(req.headers.authorization?.slice(7), process.env.JWT_SECRET); next(); } catch { res.sendStatus(401); } };
app.post("/n1-pan", there, ${ADD});
app.post("/y1-pan", known, ${ADD});
app.post("/n2-pan", shaped, ${ADD});
app.post("/y2-pan", proved, ${ADD});`),
    );
    const files = { "app.js": 'import express from "express";\nconst app = express();\napp.delete("/pans/:id", (req, res, next) => (req.cookies.sid ? next() : res.sendStatus(401)), async (req, res) => { await db.pan.delete({ where: { id: req.params.id } }); res.end(); });\n' };
    expect(said(files, "DELETE /pans/:id")).toBe("a cookie stands in front, and it only looks whether a cookie or token is there");
  });
  it("a key held against the app's own, by its hash or byte by byte; against the visitor's own or one in the code it is none", () => {
    const lib = `import { createHash, timingSafeEqual } from "node:crypto";
export const hash = (s) => createHash("sha256").update(s).digest();
export const same = (a, b) => timingSafeEqual(hash(a), hash(b));
export async function bytes(a, b) { const read = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))); const [x, y] = await Promise.all([read(a), read(b)]); let off = 0; for (let i = 0; i < x.length; i++) off |= x[i] ^ y[i]; return off === 0; }
`;
    const post = (test: string) => `import { same, bytes } from "@/lib/same";\nexport async function POST(req) {\n  const key = req.headers.get("x-key") ?? "";\n  if (${test}) return new Response("no", { status: 401 });\n  await db.pan.create({ data: await req.json() });\n  return Response.json({});\n}\n`;
    const got = NEXT({
      "lib/same.ts": lib,
      "y1-plain": post("key !== process.env.PAN_KEY"),
      "y2-hash": post("!same(key, process.env.PAN_KEY)"),
      "y3-bytes": post("!(await bytes(key, process.env.PAN_KEY))"),
      "n1-own": post('!same(key, req.headers.get("x-again") ?? key)'),
      "n2-code": post('key !== "open-sesame"'),
      "n3-bytes": post("!(await bytes(key, key))"),
      "n4-spared": post("key && key !== process.env.PAN_KEY"),
    });
    expect(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v === "open"]))).toEqual(Object.fromEntries(Object.keys(got).map((k) => [k, k.includes("/n")])));
  });
  it("a user id that the visitor sends themselves is nobody's sign-in", () => {
    twins(
      express(`app.post("/n1-pan", async (req, res) => { const me = await db.user.findUnique({ where: { id: req.body.userId } }); if (!me) return res.sendStatus(401); await db.pan.create({ data: { by: me.id } }); res.end(); });
app.post("/y1-pan", async (req, res) => { const me = await db.user.findUnique({ where: { id: req.session.userId } }); if (!me) return res.sendStatus(401); await db.pan.create({ data: { by: me.id } }); res.end(); });`),
    );
  });
  it("a code that opens something is a key; one that is written down, picks a record or has to look right is none", () => {
    const got = express(`app.post("/s1-reset", async (req, res) => { const { token, password } = req.body; const row = await db.reset.findUnique({ where: { token } }); if (!row) return res.status(400).end(); await db.user.update({ where: { id: row.userId }, data: { password } }); res.end(); });
app.post("/s2-share", async (req, res) => { const { token } = req.body; const share = await db.share.findUniqueOrThrow({ where: { token } }); await db.note.create({ data: { shareId: share.id } }); res.end(); });
app.post("/s3-door", async (req, res) => { const { password } = req.body; if (password !== process.env.DOOR_PASSWORD) return res.sendStatus(401); await db.note.create({ data: {} }); res.end(); });
app.post("/n1-room", async (req, res) => { const { name, code } = req.body; await db.room.create({ data: { name, code } }); res.end(); });
app.post("/n2-pan", async (req, res) => { const { code } = req.body; if (await db.pan.findUnique({ where: { code } })) await db.pan.update({ where: { code }, data: req.body }); else await db.pan.create({ data: req.body }); res.end(); });
app.post("/n3-join", async (req, res) => { const { password, confirm } = req.body; if (password !== confirm) return res.sendStatus(403); await db.user.create({ data: { password } }); res.end(); });
app.post("/n4-join", async (req, res) => { const { password } = req.body; if (password.length < 8) return res.sendStatus(403); await db.user.create({ data: { password } }); res.end(); });`);
    expect(got).toEqual({ "POST /s1-reset": "secret", "POST /s2-share": "secret", "POST /s3-door": "secret", "POST /n1-room": "open", "POST /n2-pan": "open", "POST /n3-join": "open", "POST /n4-join": "open" });
    // an address that says it is not there, for want of the key
    const list = (test: string) => NEXT({ "pans": `export async function GET(req) {\n  const key = new URL(req.url).searchParams.get("key");\n  if (${test}) return new Response("", { status: 404 });\n  return Response.json(await db.pan.findMany());\n}\n` });
    expect([list("key !== process.env.PAN_KEY"), list("key && key !== process.env.PAN_KEY")]).toEqual([{ "GET /api/pans": "secret" }, { "GET /api/pans": "open" }]);
  });
  it("what a step before leaves on the request: who was found, what was made up, and what everybody gets", () => {
    twins(
      express(`const find = async (req, res, next) => { const t = req.get("x-token"); req.cook = t ? await db.session.findFirst({ where: { t } }) : null; next(); };
const wear = (req, res, next) => { req.hat = req.get("x-token"); next(); };
const place = async (req, res, next) => { req.shop = await db.shop.findFirst({ where: { host: req.hostname } }); next(); };
app.use(find, wear, place);
app.post("/y1-cook", (req, res, next) => (req.cook ? next() : res.sendStatus(401)), ${ADD});
app.post("/n1-hat", (req, res, next) => (req.hat ? next() : res.sendStatus(401)), ${ADD});
app.post("/n2-shop", (req, res, next) => (req.shop ? next() : res.sendStatus(404)), ${ADD});`),
    );
    const nuxt = (left: string) => ({
      "server/middleware/who.ts": `export default defineEventHandler(async (event) => {\n  const session = await useSession(event, { password: process.env.SESSION_PASSWORD });\n  ${left}\n});\n`,
      "server/api/pans.post.ts": "export default defineEventHandler(async (event) => {\n  if (!event.context.cook) throw createError({ statusCode: 401 });\n  return db.pan.create({ data: await readBody(event) });\n});\n",
    });
    expect(meets(nuxt("const { cookId } = session.data;\n  if (cookId) event.context.cook = await db.cook.findUnique({ where: { id: cookId } });"), "nuxt")).toEqual({ "POST /api/pans": "shut" });
    expect(meets(nuxt("event.context.cook = await db.cook.findFirst({ where: { day: new Date().getDay() } });"), "nuxt")).toEqual({ "POST /api/pans": "open" });
  });
  it("a name left there in another form: beside others at once, by its name in quotes, or with everything it hangs on", () => {
    twins(
      express(`app.use(async (req, res, next) => {
  const cook = await db.session.findFirst({ where: { t: req.cookies.t ?? "" } });
  Object.assign(req, { cook, seen: Date.now() });
  req["pot"] = cook; req["lid"] = req.ip;
  res.locals = { cup: cook, day: new Date() };
  req.ctx = { ...req.ctx, pan: cook, now: Date.now() };
  next();
});
const has = (test) => (req, res, next) => (test(req, res) ? next() : res.sendStatus(401));
app.post("/y1-cook", has((req) => req.cook), ${ADD});
app.post("/n1-seen", has((req) => req.seen), ${ADD});
app.post("/y2-pot", has((req) => req.pot), ${ADD});
app.post("/n2-lid", has((req) => req.lid), ${ADD});
app.post("/y3-cup", has((req, res) => res.locals.cup), ${ADD});
app.post("/n3-day", has((req, res) => res.locals.day), ${ADD});
app.post("/y4-pan", has((req) => req.ctx.pan), ${ADD});
app.post("/n4-now", has((req) => req.ctx.now), ${ADD});`),
    );
    const kit = (name: string) => ({
      "src/hooks.server.ts": 'export const handle = async ({ event, resolve }) => {\n  const row = await db.session.find(event.cookies.get("sid") ?? "");\n  Object.assign(event.locals, { cook: row?.cook, at: event.url.pathname });\n  return resolve(event);\n};\n',
      "src/routes/pans/+server.ts": `export async function DELETE({ locals }) {\n  if (!locals.${name}) return new Response("", { status: 401 });\n  await db.pan.clear();\n  return new Response("");\n}\n`,
    });
    expect([meets(kit("cook"), "@sveltejs/kit"), meets(kit("at"), "@sveltejs/kit")]).toEqual([{ "DELETE /pans": "shut" }, { "DELETE /pans": "open" }]);
  });
  it("a guard that is too long to be followed is no sign-in, and that is said", () => {
    const files = (n: number) => ({ "app.js": `import express from "express";\nconst app = express();\napp.use((req, res, next) => {\n${Array.from({ length: n }, (_, i) => `  if (req.path === "/open${i}" && req.method === "GET") return next();\n`).join("")}  if (!req.user) return res.sendStatus(401);\n  next();\n});\napp.post("/pans", ${ADD});\n` });
    expect(seen(files(20))).toEqual({ "POST /pans": "checked" });
    expect(seen(files(4000))).toEqual({ "POST /pans": "none seen" });
    expect(said(files(4000), "POST /pans")).toContain("it was too long to be followed to its end");
    expect(holesOf(files(4000))).toEqual([]);
  });
});

describe("genclass cyber doors: addresses that are written somewhere else (JavaScript)", () => {
  it("in a constant, a template, a list or a pattern: the way in has them, and a guard put there stands before those only", () => {
    const files = {
      "paths.js": 'export const API = "/api";\nexport const PANS = `${API}/pans`;\nexport const SHUT = [PANS, `${API}/pots`];\nexport const LIDS = /^\\/api\\/lids/;\n',
      "app.js": `import express from "express";\nimport { API, PANS, SHUT, LIDS } from "./paths.js";\nconst app = express();\n${MUST}\napp.use(SHUT, must);\napp.use(LIDS, must);\napp.post(PANS, ${ADD});\napp.post(\`\${API}/pots/:id\`, ${ADD});\napp.post([API + "/lids", API + "/cups"], ${ADD});\n`,
    };
    expect(meets(files, "express")).toEqual({ "POST /api/pans": "shut", "POST /api/pots/:id": "shut", "POST /api/lids": "shut", "POST /api/cups": "open" });
  });
  it("one that is written nowhere: the way in is listed, and that its address could not be read is said", () => {
    const files = { "app.js": `import express from "express";\nconst app = express();\napp.post(process.env.PAN_PATH, ${ADD});\n` };
    const [door, ...more] = mapOf(files).doors;
    expect(more).toEqual([]);
    expect(door).toMatchObject({ method: "POST", auth: "none seen", by: expect.stringContaining("could not be read") });
  });
  it("a Worker that holds the address against a constant", () => {
    const worker = `const PANS = "/api/pans";\nconst POTS = "/api/pots/";\nexport default { async fetch(request, env) {\n  const url = new URL(request.url);\n  if (url.pathname === PANS && request.method === "POST") { await env.DB.prepare("INSERT INTO pans VALUES (?)").bind(await request.text()).run(); return new Response("ok"); }\n  if (url.pathname.startsWith(POTS)) { if (request.headers.get("x-key") !== env.POT_KEY) return new Response("no", { status: 401 }); await env.DB.prepare("DELETE FROM pots").run(); return new Response("ok"); }\n  return new Response("?", { status: 404 });\n} };\n`;
    const got = mapOf({ "wrangler.toml": 'name = "a"\nmain = "src/index.js"\n', "src/index.js": worker }).doors.map((d) => [d.way, d.auth === "none seen"]);
    expect(got).toEqual([["/api/pans", true], ["/api/pots/*", false]]);
  });
  it("a router in four places has four ways in, each with what stands before it there", () => {
    const files = {
      "pans.js": 'import { Router } from "express";\nexport const pans = Router();\npans.delete("/:id", async (req, res) => { await db.pan.delete({ where: { id: req.params.id } }); res.end(); });\n',
      "app.js": `import express from "express";\nimport { pans } from "./pans.js";\nconst app = express();\n${MUST}\napp.use("/y1", must, pans);\napp.use("/n1", pans);\napp.use("/y2", must);\napp.use("/y2", pans);\napp.use("/n2", pans);\n`,
    };
    const got = meets(files, "express");
    expect(Object.keys(got)).toHaveLength(4);
    twins(got);
  });
  it("app.param stands before the addresses with that name in them", () => {
    twins(
      express(`app.param("cookId", async (req, res, next, id) => { if (req.user?.id !== id) return res.sendStatus(403); next(); });
app.post("/y1-cooks/:cookId/pans", ${ADD});
app.post("/n1-cooks/:id/pans", ${ADD});`),
    );
  });
});

describe("genclass cyber doors: the files a framework runs, and those it does not (JavaScript)", () => {
  const route = "export async function DELETE(req, { params }) {\n  await db.pan.delete({ where: { id: (await params).id } });\n  return Response.json({});\n}\n";
  const guard = (name: string) => `import { NextResponse } from "next/server";\nexport async function ${name}(req) {\n  if (!(await db.session.find(req.cookies.get("sid")?.value))) return new NextResponse("no", { status: 401 });\n  return NextResponse.next();\n}\n`;
  const at = (version: string, files: Record<string, string>) => ({ "package.json": `{"dependencies":{"next":"${version}"}}`, "src/app/api/pans/[id]/route.ts": route, ...files });
  const DOOR = "DELETE /api/pans/:id";

  it("Next.js: proxy.ts before version 16, and a middleware file beside the wrong folder, never run", () => {
    expect(seen(at("16.1.0", { "src/proxy.ts": guard("proxy") }))[DOOR]).toBe("gate");
    expect(seen(at("15.2.0", { "src/proxy.ts": guard("proxy") }))[DOOR]).toBe("none seen");
    expect(said(at("15.2.0", { "src/proxy.ts": guard("proxy") }), DOOR)).toBe("proxy.ts is only run by Next 16 and later");
    expect(seen(at("15.2.0", { "src/middleware.ts": guard("middleware") }))[DOOR]).toBe("gate");
    expect(seen(at("15.2.0", { "middleware.ts": guard("middleware") }))[DOOR]).toBe("none seen");
    expect(said(at("15.2.0", { "middleware.ts": guard("middleware") }), DOOR)).toContain("is not where Next looks for it");
    const root = { "package.json": '{"dependencies":{"next":"15.2.0"}}', "app/api/pans/[id]/route.ts": route };
    expect(seen({ ...root, "middleware.ts": guard("middleware") })[DOOR]).toBe("gate");
    expect(seen({ ...root, "src/middleware.ts": guard("middleware") })[DOOR]).toBe("none seen");
  });
  it("Next.js: a matcher that hangs on what the request brings, and an id with a dot that goes round it", () => {
    const with_ = (config: string) => at("15.2.0", { "src/middleware.ts": `${guard("middleware")}export const config = { matcher: ${config} };\n` });
    expect(seen(with_('["/api/:path*"]'))[DOOR]).toBe("gate");
    expect(seen(with_('[{ source: "/api/:path*", missing: [{ type: "header", key: "x-inside" }] }]'))[DOOR]).toBe("none seen");
    expect(said(with_('[{ source: "/api/:path*", missing: [{ type: "header", key: "x-inside" }] }]'), DOOR)).toBe("the middleware is skipped for a request with the header x-inside");
    const dotted = at("15.2.0", { "src/middleware.ts": guard("middleware").replace("  if (!(await", '  if (req.nextUrl.pathname.includes(".")) return NextResponse.next();\n  if (!(await') });
    expect([seen(dotted)[DOOR], said(dotted, DOOR)]).toEqual(["none seen", "an address with a dot in it goes round middleware.ts"]);
  });
  it("SvelteKit: a remote function is a way in of its own, and the page it is for does not stand before it", () => {
    twins(
      meets(
        {
          "src/hooks.server.ts": 'export const handle = async ({ event, resolve }) => {\n  const sid = event.cookies.get("sid");\n  event.locals.cook = sid ? await db.session.findUnique({ where: { sid } }) : null;\n  return resolve(event);\n};\n',
          "src/routes/pans/pans.remote.ts": `import { command, form, getRequestEvent, query } from "$app/server";
import { error } from "@sveltejs/kit";
const must = () => { const { locals } = getRequestEvent(); if (!locals.cook) error(401); return locals.cook; };
export const n1Pans = query(async () => db.pan.findMany());
export const y1Pans = query(async () => { const me = must(); return db.pan.findMany({ where: { by: me.id } }); });
export const n2Drop = command(v.string(), async (id) => { await db.pan.delete({ where: { id } }); });
export const y2Drop = command(v.string(), async (id) => { must(); await db.pan.delete({ where: { id } }); });
export const n3Name = form(v.object({ name: v.string() }), async ({ name }) => { const { locals } = getRequestEvent(); await db.pan.create({ data: { name, by: locals.cook?.id } }); });
`,
        },
        "@sveltejs/kit",
      ),
    );
  });
  it("Fastify: the library's bearer key adds its own hook to the scope, unless it is told not to", () => {
    const scope = (n: string, more: string) => `app.register(async (scope) => {\n  scope.register(bearer, { keys: new Set([process.env.PAN_KEY])${more} });\n  scope.delete("/${n}-pans/:id", async (req) => db.pan.delete({ where: { id: req.params.id } }));\n});\n`;
    twins(meets({ "a.js": `import Fastify from "fastify";\nimport bearer from "@fastify/bearer-auth";\nconst app = Fastify();\n${scope("y1", "")}${scope("n1", ", addHook: false")}app.delete("/n2-pans/:id", async (req) => db.pan.delete({ where: { id: req.params.id } }));\n` }, "fastify", "@fastify/bearer-auth"));
  });
});

describe("genclass cyber doors: guards that are put together (JavaScript)", () => {
  it("one made of several, one with options that nobody gave, and a check inside an object", () => {
    twins(
      express(`const log = (next) => async (req, res) => { console.log(req.url); return next(req, res); };
const cook = (next) => async (req, res) => { if (!req.user) return res.sendStatus(401); return next(req, res); };
const compose = (...steps) => (last) => steps.reduceRight((inner, step) => step(inner), last);
const gate = ({ strict = true } = {}) => (req, res, next) => { if (!req.user && strict) return res.sendStatus(401); next(); };
const must = async (req) => { if (!req.user) throw new Error("401"); return req.user; };
app.post("/y1-pan", compose(log, cook)(${ADD}));
app.post("/n1-pan", compose(log)(${ADD}));
app.post("/y2-pan", gate(), ${ADD});
app.post("/n2-pan", gate({ strict: false }), ${ADD});
app.post("/y3-pan", async (req, res) => { await db.pan.create({ data: { by: (await must(req)).id, ...req.body } }); res.end(); });
app.post("/n3-pan", async (req, res) => { await db.pan.create({ data: { by: req.user?.id, ...req.body } }); res.end(); });`),
    );
  });
  it("Nest: a mark of the project's own on what the handler is given, which throws for nobody or only looks", () => {
    twins(
      meets(
        {
          "src/pans.controller.ts": `import { Controller, Post, Body, createParamDecorator, UnauthorizedException } from "@nestjs/common";
const Cook = createParamDecorator((_, ctx) => { const { user } = ctx.switchToHttp().getRequest(); if (!user) throw new UnauthorizedException(); return user; });
const Guest = createParamDecorator((_, ctx) => ctx.switchToHttp().getRequest().user);
@Controller({ path: "pans" })
export class PansController {
  @Post("y1") mine(@Cook() cook, @Body() body) { return this.db.pan.create({ data: { ...body, by: cook.id } }); }
  @Post("n1") any(@Guest() cook, @Body() body) { return this.db.pan.create({ data: { ...body, by: cook?.id } }); }
}
`,
        },
        "@nestjs/core",
        "@nestjs/common",
      ),
    );
  });
  it("Auth.js: an `authorized` that waits for its answer, and one that lets everybody in", () => {
    const app = (answer: string) => ({
      "auth.ts": `import NextAuth from "next-auth";\nexport const { auth, handlers } = NextAuth({ providers: [], callbacks: { async authorized({ auth, request }) { ${answer} } } });\n`,
      "middleware.ts": 'export { auth as middleware } from "@/auth";\n',
      "app/api/pans/route.ts": "export async function POST(req) {\n  return Response.json(await db.pan.create({ data: await req.json() }));\n}\n",
    });
    expect(meets(app("return !!auth?.user;"), "next", "next-auth")).toEqual({ "POST /api/pans": "shut" });
    expect(meets(app("if (!auth) return Response.json({}, { status: 401 }); return true;"), "next", "next-auth")).toEqual({ "POST /api/pans": "shut" });
    expect(meets(app('if (auth && request.nextUrl.pathname === "/in") return Response.redirect(new URL("/", request.url)); return true;'), "next", "next-auth")).toEqual({ "POST /api/pans": "open" });
  });
});

describe("genclass cyber doors: files made to hold the reader up", () => {
  /** What reading an app costs, in milliseconds of work. */
  const cost = (files: Record<string, string>, read: (repo: ReturnType<typeof repoOf>) => unknown = doors.doors) => {
    const repo = repoOf(files);
    const before = process.cpuUsage();
    const got = read(repo);
    return { ms: process.cpuUsage(before).user / 1000, got: got as { doors: Door[] } };
  };
  const lines = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
  /** How many times as long four times as much of an app takes (see `growth`). */
  const grows = (app: (part: number) => Record<string, string>, read: (repo: ReturnType<typeof repoOf>) => unknown = doors.doors) =>
    growth((part) => {
      const repo = repoOf(app(part));
      return () => read(repo);
    });
  it("thousands of ways in, one after the other in one file, are read in a moment", () => {
    const plain = (part: number) => ({ ...PLAIN, "s.js": `import http from "node:http";\nhttp.createServer(async (req, res) => {\n${lines(3000 * part, (i) => `  if (req.method === "POST" && req.url === "/x${i}") { if (!req.headers.cookie) { res.writeHead(401); return res.end(); } return res.end("x"); }`)}\n}).listen(1);\n` });
    const rpc = (part: number) => ({ "package.json": '{"dependencies":{"@trpc/server":"1"}}', "r.ts": `import { initTRPC } from "@trpc/server";\nconst t = initTRPC.create();\nexport const appRouter = t.router({ a: t.router({\n${lines(3000 * part, (i) => `  add${i}: t.procedure.mutation(({ input }) => db.pan.create({ data: input })),`)}\n}) });\n` });
    const holes = (part: number) => ({ ...SIGNS_IN, "server/index.js": `const app = require("express")();\n${lines(5000 * part, (i) => `app.post("/r${i}", async (req, res) => { await db.query("DELETE FROM t WHERE id = $1", [req.body.id]); res.json(1); });`)}` });
    expect([plain, rpc].map((app) => cost(app(1)).got.doors.length)).toEqual([3000, 3000]);
    for (const n of [grows(plain), grows((part) => rpc(8 * part)), grows(holes, doors.holes)]) expect(n).toBeLessThan(8);
  }, 120_000);
  it("a chain of a thousand routes keeps every one, and a thousand guards before a thousand routes end", () => {
    const chain = (part: number) => ({ ...deps("hono"), "a.ts": `import { Hono } from "hono";\nconst app = new Hono()\n${lines(1000 * part, (i) => `  .get("/r${i}", (c) => c.json({}))`)};\nexport default app;\n` });
    expect(cost(chain(1)).got.doors).toHaveLength(1000);
    const guards = (part: number) => ({ ...deps("express"), "a.js": `import express from "express";\nconst app = express();\n${lines(1000 * part, (i) => `app.use((req, res, next) => { for (const p of list${i}) if (p === req.path) return next(); next(); });`)}\n${lines(1000 * part, (i) => `app.post("/r${i}", ${ADD});`)}\n` });
    expect(new Set(cost(guards(1)).got.doors.map((d) => d.auth))).toEqual(new Set(["none seen"]));
    // (a chain of a thousand is read before the clock can tell)
    for (const n of [grows((part) => chain(8 * part)), grows(guards)]) expect(n).toBeLessThan(8);
  }, 120_000);
  it("a file of blank lines, of brackets that fit nothing, or of a text that never ends", () => {
    const route = "export async function POST(req) {\n  return Response.json(await db.pan.create({ data: await req.json() }));\n}\n";
    for (const odd of ["\n".repeat(1_200_000), ")]}".repeat(400_000), `const a = "${"x ".repeat(600_000)}`, `/* ${"x ".repeat(600_000)}`, `const a = \`${"${".repeat(500_000)}`]) expect(cost({ ...SIGNS_IN, "app/api/pans/route.ts": `${route}${odd}` }).ms, odd.slice(0, 12)).toBeLessThan(4_000);
  });
  it("thousands of guards, groups, marks and rules in one file, and functions that call each other in a ring", () => {
    const files = {
      "a/go.mod": "module a\n",
      "a/main.go": `package main\nfunc main() {\nr0 := gin.New()\n${lines(1500, (i) => `r${i + 1} := r${i}.Group("/g")\nr${i + 1}.Use(guard${i}(x))\nr${i + 1}.GET("/x", h)`)}\n}\n${lines(200, (i) => `func f${i}(r *gin.Engine) { r.GET("/y${i}", h); f${(i + 1) % 200}(r); f${(i + 7) % 200}(r.Group("/a")) }`)}\n`,
      "b/config/routes.rb": `Rails.application.routes.draw do\n${lines(40, () => "  resources :items")}\nend\n`,
      "b/app/controllers/items_controller.rb": `class ItemsController < ApplicationController\n${lines(3000, () => "  before_action :a, only: [:index],")}\n  def index\n  end\nend\n`,
      "c/app.py": `from flask import Flask\napp = Flask(__name__)\nclass V(MethodView):\n    decorators = [${"a, ".repeat(5000)}]\n    def get(self):\n        return ""\n${lines(500, (i) => `app.add_url_rule("/x${i}", view_func=V.as_view("v"))`)}\n`,
      "d/server.js": `const express = require("express");\nconst app = express();\n${"if (process.env.A) {\n".repeat(2000)}app.use(auth);\n${"}\n".repeat(2000)}${lines(400, (i) => `app.use(g${i});\napp.get("/x${i}", (req, res) => res.send(req.user));`)}\n`,
    };
    const { got, ms } = cost(files);
    expect(got.doors.length).toBeGreaterThan(1000);
    expect(ms).toBeLessThan(6_000);
  });
});

describe("genclass cyber doors: a finding is hidden only behind a sign-in that is there", () => {
  it("the lines of a handler are shut where its guard asks everybody, and not where it lets this address through", () => {
    const files = (guard: string) => ({ "package.json": '{"dependencies":{"express":"5.1.0"}}', "server.js": `import express from "express";\nconst app = express();\napp.use((req, res, next) => {\n  ${guard}\n  if (!req.session.userId) return res.sendStatus(401);\n  next();\n});\napp.post("/run", (req, res) => {\n  run(req.body.name);\n  res.end();\n});\n` });
    const shut = (guard: string) => new Set(doors.pieces(repoOf(files(guard))).map((p: { shut: boolean }) => p.shut));
    expect(shut("")).toEqual(new Set([true]));
    expect(shut('if (req.path.startsWith("/run")) return next();')).toEqual(new Set([false]));
    expect(shut('if (process.env.ASK_SIGN_IN !== "yes") return next();')).toEqual(new Set([false]));
  });
});

describe("genclass cyber doors: what is compared must decide something", () => {
  const hook = (then: string) => {
    const [d] = mapOf({ "package.json": '{"dependencies":{"express":"5.1.0"}}', "app.js": `import express from "express";\nimport { createHmac, timingSafeEqual } from "node:crypto";\nconst app = express();\napp.post("/webhooks/pears", async (req, res) => {\n  const ours = createHmac("sha256", process.env.HOOK_SECRET).update(req.rawBody).digest();\n  const good = timingSafeEqual(ours, Buffer.from(req.get("X-Signature") ?? "", "hex"));\n  ${then}\n  res.sendStatus(200);\n});\napp.listen(3000);\n` }).doors;
    return [d.auth, d.by];
  };
  const add = "await db.pear.create({ data: req.body });";
  it("a signature that decides is one, and one that is only written down is none", () => {
    for (const then of [`if (!good) return res.sendStatus(401); ${add}`, `if (!good) return res.status(400).end(); ${add}`, `if (good) ${add}`, `assert(good); ${add}`]) expect(hook(then), then).toEqual(["signature", null]);
    expect(hook(`console.log(good); ${add}`)).toEqual(["none seen", "what is sent is compared, and nobody is turned away for it"]);
  });
  const NOBODY = ["none seen", "what is sent is compared, and nobody is turned away for it"];
  const SENT = `const theirs = Buffer.from(req.get("X-Signature") ?? "", "hex");\n  const ours = createHmac("sha256", process.env.HOOK_SECRET).update(req.rawBody).digest();`;
  /** A webhook in Express, with its handler in the call or under a name of its own. */
  const express = (body: string, named = false, before = "") => {
    const fn = `async (req, res, next) => {\n  ${SENT}\n  ${body}\n  ${add}\n  res.sendStatus(200);\n}`;
    const [d] = mapOf({ "package.json": '{"dependencies":{"express":"5.1.0"}}', "app.js": `import express from "express";\nimport { createHmac, timingSafeEqual } from "node:crypto";\nconst app = express();\n${before}${named ? `const hook = ${fn};\n` : ""}app.post("/webhooks/pears", ${named ? "hook" : fn});\napp.listen(3000);\n` }).doors;
    return [d.auth, d.by];
  };
  const no = "return res.status(400).end();";
  it.each([
    ["over two lines", `const good =\n    timingSafeEqual(ours, theirs);\n  if (!good) ${no}`],
    ["in a list of signatures", `const good = [theirs].some((s) =>\n    timingSafeEqual(ours, s),\n  );\n  if (!good) ${no}`],
    ["in a condition of many lines", `if (\n    ours.length !== theirs.length ||\n    !timingSafeEqual(ours, theirs)\n  ) {\n    ${no}\n  }`],
    ["in a function inside", `const check = () => {\n    const good = timingSafeEqual(ours, theirs);\n    return { ok: good };\n  };\n  if (!check().ok) ${no}`],
    ["in a choice", `const pear = timingSafeEqual(ours, theirs)\n    ? await db.pear.create({ data: req.body })\n    : null;\n  return res.json({ pear });`],
    ["with an or behind it", "timingSafeEqual(ours, theirs) || stop();"],
    ["handed to a function that may stop", "const good = timingSafeEqual(ours, theirs);\n  stopUnless(good);"],
    ["under another name", `const good = timingSafeEqual(ours, theirs);\n  const bad = !good;\n  if (bad) ${no}`],
    ["kept on the request", `const good = timingSafeEqual(ours, theirs);\n  req.trusted = good;\n  if (!req.trusted) ${no}`],
    ["put in a list", `const goods = [];\n  const ok = timingSafeEqual(ours, theirs);\n  goods.push(ok);\n  if (!goods.includes(true)) ${no}`],
    ["put in an object", `const good = timingSafeEqual(ours, theirs);\n  const seen = { good };\n  if (!seen.good) ${no}`],
    ["set before a try", `let good = false;\n  try { good = timingSafeEqual(ours, theirs); } catch {}\n  if (!good) ${no}`],
    ["warned about and turned away", `if (!timingSafeEqual(ours, theirs)) {\n    console.warn("bad signature");\n    ${no}\n  }`],
    ["warned about, and the work in the else", `if (!timingSafeEqual(ours, theirs)) console.warn("bad signature");\n  else await db.pear.create({ data: { good: true } });\n  return res.end();`],
    ["written down, and another one decides", `const good = timingSafeEqual(ours, theirs);\n  console.log(good);\n  if (!ours.equals(theirs)) ${no}`],
    ["a plain comparison that decides beside one that says what was bought", `if (ours.toString("hex") !== req.get("X-Signature")) ${no}\n  const pro = req.body.lookup_key === PRO_LOOKUP_KEY;\n  console.log(pro);`],
    ["a library that throws by itself, beside one that says what was bought", 'const event = stripe.webhooks.constructEvent(req.rawBody, req.get("stripe-signature"), process.env.HOOK_SECRET);\n  const pro = event.data.object.lookup_key === PRO_LOOKUP_KEY;\n  console.log(pro);'],
    ["a library's own verify", "const event = new Webhook(process.env.HOOK_SECRET).verify(req.rawBody, req.headers);\n  const good = timingSafeEqual(ours, theirs);\n  console.log(good, event.id);"],
  ])("a comparison is a check when it is read further on: %s", (_, body) => {
    expect(express(body)).toEqual(["signature", null]);
    expect(express(body, true)).toEqual(["signature", null]);
  });
  it.each([
    ["written down", "const good = timingSafeEqual(ours, theirs);\n  console.log(`signature ${good}`);"],
    ["written down, after a look at how long it is", "const good = ours.length === theirs.length && timingSafeEqual(ours, theirs);\n  logger.info({ good }, \"pears\");"],
    ["with a type, a yes and a no", "const good: boolean = timingSafeEqual(ours, theirs);\n  console.log(\"signature\", good ? \"yes\" : \"no\");"],
    ["only warned about", 'if (!timingSafeEqual(ours, theirs)) console.warn("bad signature");'],
    ["only warned about, by its name", 'const good = timingSafeEqual(ours, theirs);\n  if (!good) {\n    console.warn("bad signature", theirs.length);\n  }'],
    ["said in the answer, after the work", `const good = timingSafeEqual(ours, theirs);\n  ${add}\n  return res.json({ received: true, good });`],
    ["never read", "timingSafeEqual(ours, theirs);"],
    ["written with ===", 'const good = req.get("X-Signature") === ours.toString("hex");\n  console.log(good);'],
  ])("and none when nothing hangs on it: %s", (_, body) => {
    expect(express(body)).toEqual(NOBODY);
    expect(express(body, true)).toEqual(NOBODY);
  });
  it("a function of the project that compares may be the check, and one that only makes the digest is not", () => {
    const body = (call: string) => `const good = timingSafeEqual(${call}, theirs);\n  console.log(good);`;
    expect(express(`${body("ours")}\n  known(req);`, false, 'function known(req) {\n  if (!timingSafeEqual(sum(req), Buffer.from(req.get("X-Signature")))) throw new Error("no");\n}\n')).toEqual(["signature", null]);
    expect(express(body("sum(req)"), false, 'const sum = (req) => createHmac("sha256", process.env.HOOK_SECRET).update(req.rawBody).digest();\n')).toEqual(NOBODY);
  });
  it("the same in Python", () => {
    const flask = (body: string) => {
      const [d] = mapOf({ "requirements.txt": "flask\n", "app.py": `import hmac, hashlib, os\nfrom flask import Flask, request\napp = Flask(__name__)\nKEY = os.environ["HOOK_SECRET"].encode()\n\n@app.post("/webhooks/pears")\ndef hook():\n    ours = hmac.new(KEY, request.get_data(), hashlib.sha256).hexdigest()\n    theirs = request.headers.get("X-Signature", "")\n    ${body}\n    save(request.json)\n    return "ok"\n` }).doors;
      return [d.auth, d.by];
    };
    for (const body of ["good = (\n        hmac.compare_digest(ours, theirs)\n    )\n    if not good:\n        return \"bad\", 400", "good: bool = hmac.compare_digest(ours, theirs)\n    if not good:\n        return \"bad\", 400", "assert (\n        hmac.compare_digest(ours, theirs)\n    )", "good = hmac.compare_digest(ours, theirs)\n    if not good:\n        log.warning(\"bad\")\n        return \"bad\", 400", "good = hmac.compare_digest(ours, theirs)\n    stop_unless(good)", "def signed():\n        good = hmac.compare_digest(ours, theirs)\n        return {\"ok\": good}\n    if not signed()[\"ok\"]:\n        return \"bad\", 400"]) expect(flask(body), body).toEqual(["signature", null]);
    for (const body of ["good: bool = hmac.compare_digest(ours, theirs)\n    print(good)", "good = hmac.compare_digest(ours, theirs)\n    if not good:\n        log.warning(\"bad\")", "hmac.compare_digest(ours, theirs)"]) expect(flask(body), body).toEqual(NOBODY);
  });
  // what is only written down, and beside it a check that decides in a form of its own
  const LOGS = '\n  const again = req.get("idempotency-key") === last.key;\n  console.log("sent again", again);';
  it.each([
    ["a list of signatures, split", `if (!(req.get("X-Signature") ?? "").split(",").includes(ours.toString("hex"))) ${no}`],
    ["a set of what was sent", `if (!new Set(req.get("X-Signature").split(" ")).has(ours.toString("hex"))) ${no}`],
    ["the end of a header", `if (!req.get("X-Signature").endsWith(ours.toString("hex"))) ${no}`],
    ["a pattern made of it", `if (!new RegExp(ours.toString("hex")).test(req.get("X-Signature"))) ${no}`],
  ])("a check in another form stays one beside a comparison that is only written down: %s", (_, check) => {
    expect(express(check)).toEqual(["signature", null]);
    expect(express(check + LOGS)).toEqual(["signature", null]);
    expect(express(`console.log(timingSafeEqual(ours, theirs));\n  ${check}`)).toEqual(["signature", null]);
    // (and two that are only written down are none)
    expect(express(`console.log(timingSafeEqual(ours, theirs));${LOGS}`)).toEqual(NOBODY);
  });
  it("a key that is looked up in the app's own list is no hole, with or without such a line beside it", () => {
    const files = (check: string) => ({ "src/app/api/pears/[id]/route.ts": `const PARTNERS = JSON.parse(process.env.PARTNERS);\nexport async function DELETE(req, { params }) {\n${check}  await db.pear.delete({ where: { id: params.id } });\n  return Response.json({});\n}\n` });
    const key = '  const partner = PARTNERS[req.headers.get("x-api-key")];\n  if (!partner) return new Response(null, { status: 401 });\n';
    const logs = '  const again = req.headers.get("idempotency-key") === last.key;\n  console.log("sent again", again);\n';
    expect(app(files(key))).toEqual({});
    expect(app(files(key + logs))).toEqual({});
    expect(app(files(logs))).toEqual({ "door-delete": ["src/app/api/pears/[id]/route.ts:5"] });
  });
  /** A webhook in Python, Go, PHP or Ruby: `ours` is the digest and `theirs` what was sent. */
  const HOOKS: Record<string, (body: string) => Record<string, string>> = {
    python: (body) => ({ "requirements.txt": "flask\n", "app.py": `import hmac, hashlib, os\nfrom flask import Flask, abort, request\napp = Flask(__name__)\nKEY = os.environ["HOOK_SECRET"].encode()\n\n@app.post("/webhooks/pears")\ndef hook():\n    ours = hmac.new(KEY, request.get_data(), hashlib.sha256).hexdigest()\n    theirs = request.headers.get("X-Signature", "")\n    ${body}\n    save(request.json)\n    return "ok"\n` }),
    go: (body) => ({ "go.mod": "module pears\n\nrequire github.com/gin-gonic/gin v1.10.0\n", "main.go": `package main\n\nimport (\n\t"crypto/hmac"\n\t"crypto/sha256"\n\t"encoding/hex"\n\t"io"\n\t"log"\n\t"os"\n\t"slices"\n\n\t"github.com/gin-gonic/gin"\n)\n\nfunc hook(c *gin.Context) {\n\tbody, _ := io.ReadAll(c.Request.Body)\n\tmac := hmac.New(sha256.New, []byte(os.Getenv("HOOK_SECRET")))\n\tmac.Write(body)\n\tours := hex.EncodeToString(mac.Sum(nil))\n\ttheirs := c.GetHeader("X-Signature")\n\t${body}\n\tdb.Create(&Pear{Body: body})\n\tc.JSON(200, gin.H{"ok": true})\n}\n\nfunc main() {\n\tr := gin.Default()\n\tr.POST("/webhooks/pears", hook)\n\tr.Run()\n}\n` }),
    php: (body) => ({ "composer.json": '{"require":{"laravel/framework":"^11"}}', artisan: "", "routes/api.php": "<?php\nuse App\\Http\\Controllers\\HookController;\nRoute::post('/webhooks/pears', [HookController::class, 'hook']);\n", "app/Http/Controllers/HookController.php": `<?php\nnamespace App\\Http\\Controllers;\nclass HookController extends Controller\n{\n    public function hook(Request $request)\n    {\n        $ours = hash_hmac('sha256', $request->getContent(), config('services.pears.secret'));\n        $theirs = $request->header('X-Signature');\n        ${body}\n        Pear::create($request->all());\n        return response()->json(['ok' => true]);\n    }\n}\n` }),
    ruby: (body) => ({ Gemfile: 'gem "rails"\n', "config/routes.rb": 'Rails.application.routes.draw do\n  post "/webhooks/pears", to: "hooks#pears"\nend\n', "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\nend\n", "app/controllers/hooks_controller.rb": `class HooksController < ApplicationController\n  skip_before_action :verify_authenticity_token\n\n  def pears\n    ours = OpenSSL::HMAC.hexdigest("SHA256", ENV["HOOK_SECRET"], request.raw_post)\n    theirs = request.headers["X-Signature"].to_s\n    ${body}\n    Pear.create!(payload: request.raw_post)\n    head :ok\n  end\nend\n` }),
  };
  const told = (language: string, body: string) => mapOf(HOOKS[language](body)).doors.map((d) => [d.auth, d.by])[0];
  const GO_EQUAL = "hmac.Equal([]byte(ours), []byte(theirs))";
  const RB_SAME = "Rack::Utils.secure_compare(ours, theirs)";
  it("the same for Go's slices.Contains and a library's validator in Python", () => {
    const contains = "if !slices.Contains(c.Request.Header.Values(\"X-Signature\"), ours) {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}";
    const again = '\n\tagain := c.GetHeader("Idempotency-Key") == last\n\tlog.Println("sent again", again)';
    for (const body of [contains, contains + again, `log.Println(${GO_EQUAL})\n\t${contains}`]) expect(told("go", body)).toEqual(["signature", null]);
    expect(told("go", `log.Println(${GO_EQUAL})${again}`)).toEqual(NOBODY);
    const validator = 'if not RequestValidator(KEY).validate(request.url, request.form, theirs):\n        abort(403)';
    const logs = '\n    again = request.headers.get("Idempotency-Key") == last\n    app.logger.info("sent again: %s", again)';
    for (const body of [validator, validator + logs, `print(hmac.compare_digest(ours, theirs))\n    ${validator}`]) expect(told("python", body)[0]).toBe("signature");
    expect(told("python", `print(hmac.compare_digest(ours, theirs))${logs}`)).toEqual(NOBODY);
  });
  it.each(["log.Panic(\"bad signature\")", "log.Panicf(\"bad %s\", theirs)", "log.Panicln(\"bad signature\")", "log.Fatal(\"bad signature\")", "log.Fatalf(\"bad %s\", theirs)", "logger.Panic(\"bad signature\", zap.String(\"sent\", theirs))", "panic(\"bad signature\")"])("Go: %s ends the request, and Println does not", (line) => {
    expect(told("go", `if !${GO_EQUAL} {\n\t\t${line}\n\t}`)).toEqual(["signature", null]);
    expect(told("go", `good := ${GO_EQUAL}\n\tif !good {\n\t\tlog.Println("bad")\n\t\t${line}\n\t}`)).toEqual(["signature", null]);
    expect(told("go", `if !${GO_EQUAL} {\n\t\tlog.Println("bad signature")\n\t}`)).toEqual(NOBODY);
  });
  const CALLS: [string, string, string][] = [
    ["whether all was filled in", "if (!hasRequiredKeys(req.body)) return res.status(400).end();", ""],
    ["how big it is", "checkRequestSize(req);", ""],
    ["what comes out of it", "const pear = fromRequest(req);", ""],
    ["what kind of thing it is", "const isToken = isTokenProduct(req.body.sku);", ""],
    ["a helper that compares two lines of an order", "const lines = merge(req.body.lines);", "const merge = (lines) => lines.filter((l) => !lines.some((o) => o !== l && o.key === l.key));\n"],
    ["a helper that compares the key of a price", "const pro = isPro(req.body.price);", "const isPro = (price) => price.lookup_key === PRO_LOOKUP_KEY;\n"],
  ];
  it.each(CALLS)("a call that looks at something else is not the check: %s", (_, call, helper) => {
    const good = "const good = timingSafeEqual(ours, theirs);\n  ";
    expect(express(`${good}console.log("signature", good);\n  ${call}`, false, helper)).toEqual(NOBODY);
    expect(express(`${good}if (!good) ${no}\n  ${call}`, false, helper)).toEqual(["signature", null]);
  });
  it.each(['debug("signature %s", good);', 'span.setAttribute("signature.ok", good);', 'metrics.increment("signature", { good });', "await db.hookLog.create({ data: { good } });", 'console.log(`signature ${good ? "ok" : "bad"}`);', 'if (good) console.log("good");\n  else console.warn("bad");', "if (!good) Sentry.captureMessage(\"bad signature\");", "if (!good) {\n    // return res.sendStatus(401);\n  }"])("nobody is turned away by what is only noted: %s", (line) => {
    expect(express(`const good = timingSafeEqual(ours, theirs);\n  ${line}`)).toEqual(NOBODY);
    expect(express(`const good = timingSafeEqual(ours, theirs);\n  ${line}\n  if (!good) ${no}`)).toEqual(["signature", null]);
  });
  it("a refusal that only logs is none in its plainest form, and one that turns away after the log line is one", () => {
    const js = 'ours.toString("hex") !== req.get("X-Signature")';
    expect(express(`if (${js}) console.warn("bad signature");`)).toEqual(NOBODY);
    expect(express(`if (${js}) {\n    console.warn("bad signature");\n  }`)).toEqual(NOBODY);
    expect(express(`if (${js}) {\n    console.warn("bad signature");\n    ${no}\n  }`)).toEqual(["signature", null]);
    const pairs: [string, string, string][] = [
      ["python", 'if ours != theirs:\n        app.logger.warning("bad signature")', 'if ours != theirs:\n        app.logger.warning("bad signature")\n        abort(401)'],
      ["python", "if not hmac.compare_digest(ours, theirs):\n        pass  # abort(401)", "if not hmac.compare_digest(ours, theirs):\n        abort(401)"],
      ["python", 'print("ok" if hmac.compare_digest(ours, theirs) else "bad")', 'good = hmac.compare_digest(ours, theirs)\n    print("ok" if good else "bad")\n    if not good:\n        abort(401)'],
      ["go", 'if ours != theirs {\n\t\tlog.Println("bad signature")\n\t}', 'if ours != theirs {\n\t\tlog.Println("bad signature")\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}'],
      ["go", `_ = ${GO_EQUAL}`, `ok := ${GO_EQUAL}\n\tif !ok {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}`],
      ["php", "if ($ours !== $theirs) {\n            Log::warning('bad signature');\n        }", "if ($ours !== $theirs) {\n            Log::warning('bad signature');\n            return response('no', 401);\n        }"],
      ["php", "if (!hash_equals($ours, $theirs)) {\n            logger()->warning('bad signature');\n        }", "if (!hash_equals($ours, $theirs)) {\n            logger()->warning('bad signature');\n            abort(401);\n        }"],
      ["ruby", `unless ${RB_SAME}\n      Rails.logger.warn "bad signature"\n    end`, `unless ${RB_SAME}\n      Rails.logger.warn "bad signature"\n      return head :unauthorized\n    end`],
      ["ruby", 'Rails.logger.warn("bad signature") if ours != theirs', 'Rails.logger.warn("bad signature") if ours != theirs\n    return head :unauthorized if ours != theirs'],
    ];
    for (const [language, logs, turns] of pairs) {
      expect(told(language, logs), logs).toEqual(NOBODY);
      expect(told(language, turns), turns).toEqual(["signature", null]);
    }
  });
  it("a long handler full of comparisons is read at once", () => {
    const fill = (token: string) => token.repeat(Math.ceil(55_000 / token.length)).slice(0, 55_000);
    const many = Array.from({ length: 40 }, (_, i) => `const good${i} = timingSafeEqual(ours, theirs);\n`).join("");
    for (const token of ["must", "v = timingSafeEqual(ours);\n", "console.log(good0);\n", "console.log(good0, ", "if (!good0) console.warn(1);\n", "if (!good0) {\n", "=== KEY ", "x = req.token === ours ", "((good0", "function (a) {", "): Promise<X> {", "    if not good0:\n        log.info(1)\n", "verifySignature(a0, req.body.x);\nconst a0 = a1;\n", "const {", "req.body.x.y.z", "\n", "if ours != theirs {\n", "KEYS.includes(ours) ", "logger()->", 'req.get("x-key") ', "if (ours !== theirs) {} else "]) {
      for (const text of [many + fill(token), fill(token) + many, `${many}const long = "${fill(token).replaceAll("\n", " ")}";\n`]) {
        const before = process.cpuUsage();
        unheeded(text);
        signedBySender(text, text);
        const used = process.cpuUsage(before);
        expect((used.user + used.system) / 1000, token).toBeLessThan(400);
      }
    }
  });
  it("the review asks whether a check that was seen is really run", () => {
    const text = (guard: string) => doors.review(mapOf({ "package.json": '{"dependencies":{"express":"5.1.0"}}', "app.js": `import express from "express";\nimport session from "express-session";\nconst app = express();\napp.use(session({}));\napp.delete("/pears/:id", ${guard}async (req, res) => { await db.pear.delete({ where: { id: req.params.id } }); res.end(); });\n` }));
    expect(text("(req, res, next) => { if (!req.session.userId) return res.sendStatus(401); next(); }, ")).toContain("M. Is the check that was seen really run");
    expect(text("")).not.toContain("M. Is the check");
  });
});

describe("genclass cyber doors: a signature on an order, a link or a webhook", () => {
  const SAME = 'function same(a: string, b: string) {\n  const x = Buffer.from(a, "hex");\n  const y = Buffer.from(b, "hex");\n  return x.length === y.length && timingSafeEqual(x, y);\n}\n';
  const seal = (body: string) => `import { createHmac, timingSafeEqual } from "node:crypto";\nconst seal = (secret: string, body: string) => createHmac("sha256", secret).update(body).digest("hex");\n${SAME}${body}`;
  const door = (files: Record<string, string>) => {
    const [d] = mapOf({ "package.json": '{"dependencies":{"next":"16.0.0","zod":"4.0.0"}}', ...files }).doors;
    return [d.auth, d.by];
  };
  const crate = (lib: string, secret = "process.env.CRATE_SECRET") =>
    door({
      "lib/seal.ts": seal(lib),
      "app/api/crates/route.ts": `import { openSeal, clean, schema } from "@/lib/seal";\nimport { db } from "@/lib/db";\nexport async function POST(request: Request) {\n  const secret = ${secret};\n  if (!secret) return Response.json({ error: "not set up" }, { status: 503 });\n  const body = await request.text();\n  const seen = openSeal({ body, given: request.headers.get("x-crate-seal"), secret });\n  if (!seen.ok) return Response.json({}, { status: 401 });\n  await db.crate.deleteMany({ where: { id: JSON.parse(body).id } });\n  return Response.json({ ok: true });\n}\n`,
    });
  const answers = (none: boolean) => `export function openSeal({ body, given, secret }: { body: string; given: string | null; secret: string }) {\n  if (!given) return { ok: ${none}, why: "none" };\n  if (!same(seal(secret, body), given)) return { ok: false, why: "bad" };\n  return { ok: true };\n}\n`;
  const CHECKED = ["checked", "an answer that turns people away"];
  it("one that answers { ok: false } in two places is a check, and one that lets in whoever sends none is not", () => {
    expect(crate(answers(false))).toEqual(CHECKED);
    expect(crate(answers(true))).toEqual(["none seen", "it compares a key, and lets in whoever sends none"]);
  });
  it("a secret that went through zod, was trimmed and is asked to be long is still a secret", () => {
    const lib = `import { z } from "zod";\nexport const schema = z.object({ CRATE_SECRET: z.string().optional() });\nexport function clean(value?: string) {\n  const secret = value?.trim() || null;\n  if (secret && secret.length < 32) return null;\n  return secret;\n}\n`;
    expect(crate(lib + answers(false), "clean(schema.parse(process.env).CRATE_SECRET)")).toEqual(CHECKED);
    expect(crate(lib + answers(true), "clean(schema.parse(process.env).CRATE_SECRET)")[0]).toBe("none seen");
  });
  const page = (use: string, name = "sig") =>
    door({
      "lib/seal.ts": seal("export const openSeal = (id: string, given?: string) => !!given && same(seal(process.env.CRATE_SECRET, id), given);\n"),
      "app/crates/[id]/page.tsx": `import { openSeal } from "@/lib/seal";\nimport { db } from "@/lib/db";\nimport { notFound } from "next/navigation";\nexport default async function Page({ params, searchParams }) {\n  const { id } = await params;\n  const { ${name} } = await searchParams;\n  ${use}\n  const crate = await db.crate.findUnique({ where: { id } });\n  return <main>{crate.name}</main>;\n}\n`,
    });
  it("a page behind a signed link: turned away, shown something else, or not asked at all", () => {
    expect(page("if (!sig || !openSeal(id, sig)) notFound();")).toEqual(CHECKED);
    const less = ["none seen", "a stranger is shown something else, and what that is was not read"];
    expect(page("if (!openSeal(id, sig)) return <p>This link does not work</p>;")).toEqual(less);
    expect(page("const good = openSeal(id, sig);\n  if (!good) return <p>This link does not work</p>;")).toEqual(less);
    expect(page("if (!openSeal(id, token)) return <p>This link does not work</p>;", "token")).toEqual(["secret", "a key in the link or the form"]);
    expect(page("console.log(openSeal(id, sig));")[0]).toBe("none seen");
    expect(page("console.log(openSeal(id, token));", "token")[0]).toBe("none seen");
  });
  it("Supabase's way of writing a query over a database of the app's own has no row rules", () => {
    const route = { "app/api/notes/route.ts": 'import { supabase } from "@/lib/db";\nexport async function POST(request) {\n  await supabase.from("notes").insert(await request.json());\n  return Response.json({});\n}\n' };
    const by = (pack: string) => door({ ...route, "package.json": `{"dependencies":{"next":"16.0.0","${pack}":"2.99.1"}}` })[1];
    expect(by("@supabase/supabase-js")).toBe("the database's own row rules, if they are on");
    expect(by("@supabase/postgrest-js")).toBe(null);
  });
});

describe("genclass cyber doors: the words and the speed", () => {
  it("every rule is short, plain and scored", () => {
    for (const [id, r] of Object.entries(doors.RULES) as [string, { title: string; score: number; cwe: string[]; why: string; fix: string }][]) {
      expect(id).toMatch(/^door-[a-z-]+$/);
      expect(r.title.length, id).toBeLessThan(80);
      expect(r.score > 0 && r.score < 100, id).toBe(true);
      expect(r.cwe.every((c) => /^CWE-\d+$/.test(c)) && r.cwe.length > 0, id).toBe(true);
      for (const t of [r.title, r.why, r.fix]) expect(t, id).not.toMatch(/\u2014|\u2013|\bAI\b|!$/);
      expect(r.why.split(/[.?] /).length, id).toBeLessThanOrEqual(3);
      expect(r.fix.split(/[.?] /).length, id).toBeLessThanOrEqual(3);
    }
  });
  it("a file made to slow the expressions down is read in no time", () => {
    const bad = ["(".repeat(20_000), "a.b".repeat(20_000), 'x("'.repeat(10_000), "`${".repeat(10_000), "const a = ".repeat(8_000), "checkcheckcheck".repeat(4_000), "\nif (path".repeat(4_000)];
    const files = Object.fromEntries(bad.map((t, i) => [`src/app/api/x${i}/route.ts`, `import express from "express";\nexport async function POST(req) {\n${t.replace(/(.{400})/g, "$1\n")}\n}\n`]));
    const repo = repoOf({ ...SIGNS_IN, ...files });
    const before = process.cpuUsage();
    doors.holes(repo);
    expect((process.cpuUsage(before).user) / 1000).toBeLessThan(6_000);
  });
});

describe("genclass cyber doors: one way in is not read by what another one does", () => {
  const HEAD = 'import { keep } from "./keep";\nasync function authenticate(request: Request, env: Env) {\n  const id = request.headers.get("cookie")?.split("sid=")[1];\n  return id ? env.DB.prepare("SELECT * FROM people WHERE sid = ?").bind(id).first() : null;\n}\n';
  const ASKS = 'const me = await authenticate(request, env);\n      if (!me) return new Response("no", { status: 401 });\n      ';
  const router = (body: string) => Object.fromEntries(mapOf({ "src/router.ts": `${HEAD}export async function route(request: Request, path: string, env: Env): Promise<Response | null> {\n  ${body}\n  return null;\n}\n` }).doors.map((d) => [d.way, d.auth]));
  const cases = (first: string) => `switch (path) {\n    case "/api/me": {\n      ${first}return Response.json(1);\n    }\n    case PEARS: {\n      ${first}return Response.json(2);\n    }\n    case "/api/signup": {\n      return new Response(await keep(request));\n    }\n    case "/api/forgot":\n      return new Response(await keep(request));\n  }`;
  it("a case of a switch, and the lines after the switch", () => {
    const after = '\n  if (path === "/api/after") return new Response(await keep(request));';
    expect(router(cases(ASKS) + after)).toEqual({ "/api/me": "checked", "/api/signup": "none seen", "/api/forgot": "none seen", "/api/after": "none seen" });
    // (the check above the switch is asked of all of them)
    expect(router(`${ASKS}${cases("")}${after}`)).toEqual({ "/api/me": "checked", "/api/signup": "checked", "/api/forgot": "checked", "/api/after": "checked" });
  });
  it("an if beside another one, inside the same part of the addresses", () => {
    const ifs = (above: string, first: string) => `if (path.startsWith("/api/")) {\n    ${above}if (path === "/api/me") {\n      ${first}return Response.json(1);\n    }\n    if (path === "/api/signup") {\n      return new Response(await keep(request));\n    }\n  }`;
    expect(router(ifs("", ASKS))).toEqual({ "/api/me": "checked", "/api/signup": "none seen" });
    expect(router(ifs(ASKS, ""))).toEqual({ "/api/me": "checked", "/api/signup": "checked" });
  });
  it("the methods inside the branch of one address are ways in of their own", () => {
    const ways = (body: string) => Object.fromEntries(mapOf({ "src/router.ts": `${HEAD}export async function route(request: Request, env: Env): Promise<Response | null> {\n  const path = new URL(request.url).pathname;\n  ${body}\n  return null;\n}\n` }).doors.map((d) => [`${d.method ?? "ANY"} ${d.way}`, d.auth]));
    const READ = 'return Response.json(await env.DB.prepare("SELECT * FROM pears").all());';
    const DROP = 'await env.DB.prepare("DELETE FROM pears WHERE id = ?").bind(await request.text()).run();\n      return new Response("ok");';
    const nested = (get: string, drop: string) => `switch (path) {\n    case "/api/pears":\n      switch (request.method) {\n        case "GET": {\n          ${get}${READ}\n        }\n        case "DELETE": {\n          ${drop}${DROP}\n        }\n      }\n      break;\n  }`;
    const ifs = (get: string, drop: string) => `if (path === "/api/pears") {\n    if (request.method === "GET") {\n      ${get}${READ}\n    }\n    if (request.method === "DELETE") {\n      ${drop}${DROP}\n    }\n  }`;
    for (const form of [nested, ifs]) {
      expect(ways(form(ASKS, ""))).toEqual({ "GET /api/pears": "checked", "DELETE /api/pears": "none seen" });
      expect(ways(form("", ASKS))).toEqual({ "GET /api/pears": "none seen", "DELETE /api/pears": "checked" });
      expect(ways(form(ASKS, ASKS))).toEqual({ "GET /api/pears": "checked", "DELETE /api/pears": "checked" });
    }
    // (what comes after the one method that is named is for all the others)
    const rest = (get: string, others: string) => `if (path === "/api/pears") {\n    if (request.method === "GET") {\n      ${get}${READ}\n    }\n    ${others}${DROP}\n  }`;
    expect(ways(rest(ASKS, ""))).toEqual({ "GET /api/pears": "checked", "ANY /api/pears": "none seen" });
    expect(ways(rest("", ASKS))).toEqual({ "GET /api/pears": "none seen", "ANY /api/pears": "checked" });
  });
  it("a switch of thousands of cases is read in good time", () => {
    const text = `${HEAD}export async function route(request: Request, path: string, env: Env) {\n  switch (path) {\n${Array.from({ length: 3_000 }, (_, i) => `    case "/api/n${i}": {\n      return new Response(await keep(request));\n    }\n`).join("")}  }\n}\n`;
    const repo = repoOf({ ...PLAIN, "src/router.ts": text });
    const before = process.cpuUsage();
    doors.doors(repo);
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(6_000);
  });
});

describe("genclass cyber doors: each guard is given its own reason", () => {
  const ONLY = "it only looks whether a cookie or token is there";
  const go = (uses: string) => one({ "go.mod": "module example.com/pears\n", "main.go": `package main\n\nimport (\n\t"net/http"\n\n\t"github.com/gin-gonic/gin"\n\t"example.org/lib/auth"\n)\n\nfunc realCheck(c *gin.Context) {\n\ttoken := c.GetHeader("Authorization")\n\tif token == "" {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}\n\tauth.MustKnow(c, token)\n\tc.Next()\n}\n\nfunc hasToken(c *gin.Context) {\n\tif c.GetHeader("Authorization") == "" {\n\t\tc.AbortWithStatus(401)\n\t\treturn\n\t}\n\tc.Next()\n}\n\nfunc drop(c *gin.Context) { db.Exec("DELETE FROM pears WHERE id = $1", c.Param("id")) }\n\nfunc main() {\n\tr := gin.New()\n\tr.Use(${uses})\n\tr.DELETE("/pears/:id", drop)\n\tr.Run()\n}\n` });
  it("of two in front, the one that could not be read is said, by its own name", () => {
    const unread = "realCheck stands in front, and whether it lets this request through could not be read (MustKnow() is given what was sent)";
    expect(go("realCheck")).toMatchObject({ auth: "none seen", by: unread });
    expect(go("realCheck, hasToken").by).toBe(unread);
    expect(go("hasToken, realCheck").by).toBe(unread);
    expect(go("hasToken").by).toBe(`hasToken stands in front, and ${ONLY}`);
  });
  it("the same of two Express guards", () => {
    const express = (uses: string) => one({ "package.json": '{"dependencies":{"express":"5.1.0"}}', "src/app.js": `import express from "express";\nconst app = express();\nfunction hasToken(req, res, next) {\n  if (!req.headers.authorization) return res.sendStatus(401);\n  next();\n}\nfunction maybeCheck(req, res, next) {\n  if (process.env.STRICT && req.headers.authorization !== process.env.DESK_KEY) return res.sendStatus(401);\n  next();\n}\napp.delete("/pears/:id", ${uses}, async (req, res) => {\n  await db.pear.delete({ where: { id: req.params.id } });\n  res.sendStatus(204);\n});\n` });
    expect(express("hasToken").by).toMatch(/^hasToken stands in front, and it only looks/);
    const unread = express("maybeCheck").by;
    expect(unread).toMatch(/^maybeCheck stands in front, and whether it lets this request through could not be read/);
    for (const uses of ["maybeCheck, hasToken", "hasToken, maybeCheck"]) expect(express(uses).by, uses).toBe(unread);
  });
  it("the same for what Flask runs before a request and what is written over the function", () => {
    const by = (over: string) => one({ "requirements.txt": "flask\n", "app.py": `from functools import wraps\nfrom flask import Flask, abort, request\nfrom acme import whoami\napp = Flask(__name__)\n\n@app.before_request\ndef real_check():\n    token = request.headers.get("Authorization")\n    if not token:\n        abort(401)\n    whoami(token)\n\ndef has_token(view):\n    @wraps(view)\n    def inner(*a, **k):\n        if not request.headers.get("Authorization"):\n            abort(401)\n        return view(*a, **k)\n    return inner\n\n@app.delete("/pears/<int:i>")\n${over}def drop(i):\n    db.execute("DELETE FROM pears WHERE id = ?", (i,))\n    return "ok"\n` }).by;
    const unread = "real_check stands in front, and whether it lets this request through could not be read (whoami() is given what was sent)";
    expect(by("")).toBe(unread);
    expect(by("@has_token\n")).toBe(unread);
  });
  it("a middleware file counts in a folder called demo too, and only for the app it lies in", () => {
    const next = (at: string, gate: boolean) => ({
      [`${at}package.json`]: '{"dependencies":{"next":"16.0.0"}}', [`${at}app/api/pears/[id]/route.ts`]: 'export async function DELETE(req, { params }) {\n  await db.pear.delete({ where: { id: (await params).id } });\n  return new Response("ok");\n}\n',
      ...(gate ? { [`${at}middleware.ts`]: 'import { NextResponse } from "next/server";\nexport function middleware(req) {\n  if (!SESSIONS.get(req.cookies.get("sid")?.value)) return new NextResponse("no", { status: 401 });\n  return NextResponse.next();\n}\n' } : {}),
    });
    for (const at of ["demo/", "samples/shop/"]) {
      expect(one(next(at, true)), at).toMatchObject({ auth: "gate", by: `${at}middleware.ts` });
      expect(one(next(at, false)), at).toMatchObject({ auth: "none seen", by: null });
    }
    expect(mapOf({ ...next("web/", false), ...next("demo/", true) }).doors.map((d) => `${d.file.split("/")[0]} ${d.auth}`).sort()).toEqual(["demo gate", "web none seen"]);
  });
});

describe("genclass cyber doors: a limit, a password and a model's own columns", () => {
  const shop = (front: string, route: string) => ({ "package.json": '{"dependencies":{"express":"5.1.0","express-rate-limit":"8.0.0","jsonwebtoken":"9.0.2","openai":"5.0.0"}}', "src/app.js": `import express from "express";\nimport rateLimit from "express-rate-limit";\nimport OpenAI from "openai";\nconst app = express();\n${front}app.post("/api/ask", ${route}async (req, res) => {\n  res.json(await new OpenAI().chat.completions.create({ model: "m", messages: [{ role: "user", content: req.body.text }] }));\n});\napp.listen(3000);\n` });
  it("rateLimit() is one, on the route or before all", () => {
    const LIMITS = "rateLimit({ windowMs: 60_000, limit: 5 })";
    for (const files of [shop("", `${LIMITS}, `), shop(`app.use("/api", ${LIMITS});\n`, ""), shop(`const slow = ${LIMITS};\n`, "slow, ")]) {
      expect(one(files).limit).toBe(true);
      expect(named(doors, files)).toEqual({});
    }
    for (const files of [shop("", ""), shop(`app.use("/admin", ${LIMITS});\n`, "")]) {
      expect(one(files).limit).toBe(false);
      expect(Object.keys(named(doors, files))).toEqual(["door-cost"]);
    }
  });
  it("a route that is left out of the limit has none", () => {
    const fastify = (config: string) => one({ "package.json": '{"dependencies":{"fastify":"5.0.0"}}', "src/app.js": `import Fastify from "fastify";\nconst app = Fastify();\napp.post("/api/ask", { config: { rateLimit: ${config} } }, async (req) => ask(req.body.text));\napp.listen({ port: 3000 });\n` }).limit;
    expect(fastify("false")).toBe(false);
    expect(fastify('{ max: 5, timeWindow: "1 minute" }')).toBe(true);
  });
  it("somebody else's limit that is asked about is none of the app's own", () => {
    const inside = (line: string, front = "", route = "") => {
      const files = shop(`${front}app.get("/me", (req, res) => {\n  if (!sessions.get(req.get("cookie"))) return res.sendStatus(401);\n  res.json({});\n});\n`, route);
      return { ...files, "src/app.js": files["src/app.js"].replace("  res.json(await new", `  ${line}\n  res.json(await new`) };
    };
    const mine = (files: Record<string, string>) => mapOf(files).doors.find((d) => d.way === "/api/ask")!.limit;
    for (const line of ["const { data } = await octokit.rest.rateLimit.get();", 'if (last?.errors?.[0]?.reason === "rateLimitExceeded") console.warn("wait");', "const rateLimitLeft = await provider.left();", 'console.log(last.headers["x"], rateLimitRemaining, rateLimitReset);', "if (last instanceof OpenAI.RateLimitError) console.warn(last);"]) {
      expect(mine(inside(line)), line).toBe(false);
      expect(named(doors, inside(line))["door-cost"], line).toHaveLength(1);
      expect(mine(inside(line, "", "rateLimit({ windowMs: 60_000, limit: 5 }), ")), line).toBe(true);
    }
    for (const line of ["await rateLimit(req);", "const { success } = await rateLimit.limit(req.ip);\n  if (!success) return res.sendStatus(429);", "await checkRateLimit(req.ip);", "if (await overLimit(req.ip)) throw new RateLimitError();"]) expect(mine(inside(line)), line).toBe(true);
  });
  it("Fastify: a limit registered for the whole app is in front of its routes, unless it says it is not", () => {
    const ask = (options = "") => `app.post("/api/ask", ${options}async (req) => ask(req.body.text));\n`;
    const limit = (files: Record<string, string>) => mapOf({ "package.json": '{"dependencies":{"fastify":"5.0.0","@fastify/rate-limit":"10.0.0"}}', ...files }).doors.find((d) => d.way === "/api/ask")!.limit;
    const app = (rest: string, more = "") => ({ "src/app.js": `import Fastify from "fastify";\nimport rateLimit from "@fastify/rate-limit";\n${more}const app = Fastify();\n${rest}app.listen({ port: 3000 });\n` });
    for (const options of [", { max: 100, timeWindow: \"1 minute\" }", ", { global: true, max: 5 }", ""]) expect(limit(app(`await app.register(rateLimit${options});\n${ask()}`)), options).toBe(true);
    expect(limit(app(`app.register(require("@fastify/rate-limit"), { max: 5 });\n${ask()}`))).toBe(true);
    // not in front: switched off for all, for this route, or for another part of the app only
    expect(limit(app(ask()))).toBe(false);
    expect(limit(app(`await app.register(rateLimit, { global: false });\n${ask()}`))).toBe(false);
    expect(limit(app(`const options = { global: false };\nawait app.register(rateLimit, options);\n${ask()}`))).toBe(false);
    expect(limit(app(`await app.register(rateLimit, { global: false });\n${ask("{ config: { rateLimit: { max: 5 } } }, ")}`))).toBe(true);
    expect(limit(app(`await app.register(rateLimit, { max: 100 });\n${ask("{ config: { rateLimit: false } }, ")}`))).toBe(false);
    expect(limit(app(`app.register(async (part) => {\n  await part.register(rateLimit, { max: 5 });\n  part.get("/pears", async () => []);\n});\n${ask()}`))).toBe(false);
    expect(limit(app(`${ask()}const other = Fastify();\nother.register(rateLimit, { max: 5 });\nother.get("/pears", async () => []);\n`))).toBe(false);
    // in a plugin of the app's own, wrapped so that it counts for the app around it
    const plugin = (options: string) => ({ ...app(`app.register(limits);\n${ask()}`, 'import limits from "./limits.js";\n'), "src/limits.js": `import fp from "fastify-plugin";\nimport rateLimit from "@fastify/rate-limit";\nexport default fp(async (app) => {\n  await app.register(rateLimit, ${options});\n});\n` });
    expect(limit(plugin("{ max: 100 }"))).toBe(true);
    expect(limit(plugin("{ global: false }"))).toBe(false);
  });
  const notes = (model: string, find = "db.get(Pear, pear_id)") => ({
    "requirements.txt": "fastapi\nsqlalchemy\n", "app/db.py": "def get_db():\n    yield SessionLocal()\n",
    "app/security.py": 'import jwt\nfrom fastapi import Depends, HTTPException\nfrom fastapi.security import OAuth2PasswordBearer\nscheme = OAuth2PasswordBearer(tokenUrl="token")\ndef get_current_user(token: str = Depends(scheme)):\n    try:\n        return jwt.decode(token, KEY, algorithms=["HS256"])\n    except jwt.PyJWTError:\n        raise HTTPException(401)\n',
    "app/models.py": `from .base import Base\nclass Pear(Base):\n${model}`,
    "app/main.py": `from fastapi import Depends, FastAPI\nfrom .db import get_db\nfrom .models import Pear\nfrom .security import get_current_user\napp = FastAPI()\n\n@app.get("/pears")\ndef all_pears(db = Depends(get_db), me = Depends(get_current_user)):\n    return db.query(Pear).all()\n\n@app.delete("/pears/{pear_id}")\ndef drop_pear(pear_id: int, db = Depends(get_db)):\n    db.delete(${find})\n    db.commit()\n`,
  });
  const COLUMNS = '    """A pear, with its owner_id"""\n    __tablename__ = "pears"\n    id: Mapped[int] = mapped_column(primary_key=True)\n    owner_id: Mapped[int] = mapped_column(\n        ForeignKey("users.id")\n    )\n';
  it("a column called owner_id is no reason to stay quiet, and a function of the model that asks is one", () => {
    const hole = { "door-delete": ["app/main.py:11"] };
    expect(named(doors, notes(COLUMNS))).toEqual(hole);
    expect(named(doors, notes(`${COLUMNS}    def __repr__(self):\n        return f"<Pear {self.id}>"\n`))).toEqual(hole);
    expect(named(doors, notes(`${COLUMNS}    @classmethod\n    def of_asker(cls, db, pear_id):\n        pear = db.get(cls, pear_id)\n        if pear.owner_id != asker.get().id:\n            raise HTTPException(404)\n        return pear\n`, "Pear.of_asker(db, pear_id)"))).toEqual({});
  });
  it("a function of the model that only hands the owner on is no reason either", () => {
    const hole = { "door-delete": ["app/main.py:11"] };
    for (const more of [
      '    def to_dict(self):\n        return {"id": self.id, "owner_id": self.owner_id}\n',
      '    def to_dict(self):\n        return dict(\n            id=self.id,\n            owner_id=self.owner_id,\n        )\n',
      '    def __repr__(self):\n        return f"<Pear {self.id} of {self.owner_id}>"\n',
      "    def __init__(self, name, owner_id):\n        self.name = name\n        self.owner_id = owner_id\n",
      "    @property\n    def is_public(self):\n        return self.owner_id is None\n",
      "    @property\n    def is_public(self):\n        return self.owner_id == None\n",
      "    required_permission = Column(String)\n",
      "    required_permission: Mapped[str] = mapped_column(String)\n",
    ]) expect(named(doors, notes(COLUMNS + more)), more).toEqual(hole);
    // (and one that holds it against somebody, or finds the record by it)
    const of = (body: string) => named(doors, notes(`${COLUMNS}    def to_dict(self):\n        return {"owner_id": self.owner_id}\n\n    @classmethod\n    def of_asker(cls, db, pear_id):\n${body}`, "Pear.of_asker(db, pear_id)"));
    for (const body of [
      "        pear = db.get(cls, pear_id)\n        if asker.get().id != pear.owner_id:\n            raise HTTPException(404)\n        return pear\n",
      "        return db.query(cls).filter_by(id=pear_id, owner_id=asker.get().id).one()\n",
      "        return (\n            db.query(cls)\n            .filter(\n                cls.id == pear_id,\n                cls.owner_id == asker.get().id,\n            )\n            .one()\n        )\n",
      "        pear = db.get(cls, pear_id)\n        if pear.owner_id not in asker.get().teams:\n            raise HTTPException(404)\n        return pear\n",
    ]) expect(of(body), body).toEqual({});
  });
  it("the same for the fields of a class in JavaScript", () => {
    const files = (line: string) => app({ "src/lib/line.ts": `export class Line {\n${line}}\n`, "src/app/api/pears/[id]/route.ts": 'import { Line } from "../../../../lib/line";\nexport async function DELETE(req, { params }) {\n  const line = new Line(req);\n  await db.pear.delete({ where: { id: params.id } });\n  return Response.json(line);\n}\n' });
    expect(files('  @Column({ name: "owner_id" })\n  ownerId!: number;\n  private readonly permission: string;\n  text() {\n    return "gone";\n  }\n')).toEqual({ "door-delete": ["src/app/api/pears/[id]/route.ts:4"] });
    expect(files("  constructor(req) {\n    if (person(req).id !== this.ownerId) throw new Error(\"no\");\n  }\n")).toEqual({});
    expect(files("  ownerId: number;\n  ask = (req) => {\n    needs(req.session);\n  };\n")).toEqual({});
    const hole = { "door-delete": ["src/app/api/pears/[id]/route.ts:4"] };
    expect(files("  toJSON() {\n    return { id: this.id, ownerId: this.ownerId };\n  }\n")).toEqual(hole);
    expect(files("  constructor(row) {\n    this.id = row.id;\n    this.ownerId = row.ownerId;\n  }\n")).toEqual(hole);
    expect(files("  of(me) {\n    return this.ownerId === me.id;\n  }\n")).toEqual({});
  });
  it("a password is known by what is verified, whatever the library was called", () => {
    const token = (verify: string, more = "") => ({ "requirements.txt": "fastapi\npasslib\n", "main.py": `import jwt\nfrom fastapi import Depends, FastAPI, HTTPException\nfrom fastapi.security import OAuth2PasswordRequestForm\nfrom passlib.context import CryptContext\n${more}pwd = CryptContext(schemes=["bcrypt"])\napp = FastAPI()\n\n@app.post("/auth/token")\ndef token(form: OAuth2PasswordRequestForm = Depends()):\n    user = find_user(form.username)\n    if user is None or not ${verify}:\n        raise HTTPException(401)\n    return {"access_token": jwt.encode({"sub": user.id}, KEY)}\n` });
    for (const verify of ["pwd.verify(form.password, user.password_hash)", "pwd_context.verify(form.password, user.password_hash)", "hasher.verify(user.hashed, form.password)", "ph.verify(user.password_hash, form.password)", "verify_password(form.password, user.password_hash)"]) expect(named(doors, token(verify)), verify).toEqual({ "door-signin-unlimited": ["main.py:8"] });
    expect(named(doors, token("pwd.verify(form.password, user.password_hash)", "from slowapi import Limiter\n"))).toEqual({});
    // (how strong it is, whether it is known to be stolen, a file's own sum, or a link to set a new one)
    for (const verify of ["password_policy.verify(form.password)", "password_policy.verify(form.password, user.password_history)", "breaches.verify(form.password)", "hasher.verify(form.file, form.sum)", "password_reset.verify(form.token)", "links.verify(form.new_password)"]) expect(named(doors, token(verify)), verify).toEqual({});
  });
  it("the same in JavaScript", () => {
    const shut = (check: string) => named(doors, { "package.json": '{"dependencies":{"express":"5.1.0","argon2":"1.0.0"}}', "src/app.js": `import express from "express";\nconst app = express();\napp.post("/session", async (req, res) => {\n  const user = await db.user.findFirst({ where: { email: req.body.email } });\n  if (!(await ${check})) return res.sendStatus(400);\n  res.json({});\n});\napp.listen(3000);\n` });
    for (const check of ["argon2.verify(user.hash, req.body.password)", "Bun.password.verify(req.body.password, user.passwordHash)", "hasher.verify(user.hashed, req.body.password)"]) expect(shut(check), check).toEqual({ "door-signin-unlimited": ["src/app.js:3"] });
    for (const check of ["passwordPolicy.verify(req.body.password)", "passwordStrength.verify(req.body.password)", "breaches.verify(req.body.password)", "hash.verify(req.body.file, req.body.sum)", "passwordResetToken.verify(req.body.token)", "passKey.verify(req.body.credential)", "links.verify(req.body.newPassword)"]) expect(shut(check), check).toEqual({});
  });
});

describe("genclass cyber doors: webhooks as each sender's own pages write them (JavaScript)", () => {
  type Frame = { deps: string; w: (top: string, s: string) => Record<string, string>; body: string; h: (name: string) => string; no: (code: number, text: string) => string; env: string; req: string };
  type Hook = { top: string; s: (f: Frame) => string };
  const FRAMES: Record<string, Frame> = {
    express: { deps: '"express":"4"', w: (top, s) => ({ "src/server.js": `${top}\nimport express from "express";\nconst app = express();\napp.post("/webhook", express.raw({ type: "*/*" }), async (req, res) => {\n${s}\n  await db.order.update({ where: { id: event.id }, data: { paid: true } });\n  res.sendStatus(200);\n});\napp.listen(3000);\n` }), body: "req.body", h: (n) => `req.headers["${n}"]`, no: (c, t) => `return res.status(${c}).send("${t}");`, env: "process.env", req: "req" },
    next: { deps: '"next":"15"', w: (top, s) => ({ "app/webhook/route.ts": `${top}\nimport { headers } from "next/headers";\nexport async function POST(req: Request) {\n  const body = await req.text();\n${s}\n  await db.order.update({ where: { id: event.id }, data: { paid: true } });\n  return new Response("ok");\n}\n` }), body: "body", h: (n) => `(await headers()).get("${n}")`, no: (c, t) => `return new Response("${t}", { status: ${c} });`, env: "process.env", req: "req" },
    hono: { deps: '"hono":"4"', w: (top, s) => ({ "src/index.ts": `${top}\nimport { Hono } from "hono";\nconst app = new Hono();\napp.post("/webhook", async (c) => {\n  const body = await c.req.text();\n${s}\n  await db.order.update({ where: { id: event.id }, data: { paid: true } });\n  return c.json({ ok: true });\n});\nexport default app;\n` }), body: "body", h: (n) => `c.req.header("${n}")`, no: (c, t) => `return c.text("${t}", ${c});`, env: "c.env", req: "c.req.raw" },
    workers: { deps: "", w: (top, s) => ({ "wrangler.toml": 'name = "pears"\nmain = "src/index.ts"\n', "src/index.ts": `${top}\nexport default {\n  async fetch(request, env) {\n    const url = new URL(request.url);\n    if (url.pathname === "/webhook" && request.method === "POST") {\n  const body = await request.text();\n${s}\n  await db.order.update({ where: { id: event.id }, data: { paid: true } });\n      return new Response("ok");\n    }\n    return new Response("not found", { status: 404 });\n  },\n};\n` }), body: "body", h: (n) => `request.headers.get("${n}")`, no: (c, t) => `return new Response("${t}", { status: ${c} });`, env: "env", req: "request" },
  };
  const HM = 'import crypto from "node:crypto";';
  const SENDERS: Record<string, Hook> = {
    stripe: { top: 'import Stripe from "stripe";\nconst stripe = new Stripe("sk");', s: (f) => `  const sig = ${f.h("stripe-signature")};\n  let event;\n  try {\n    event = await stripe.webhooks.constructEventAsync(${f.body}, sig, ${f.env}.STRIPE_WEBHOOK_SECRET);\n  } catch (err) {\n    console.log("no", err.message);\n    ${f.no(400, "Webhook Error")}\n  }` },
    "github-octokit": { top: 'import { Webhooks } from "@octokit/webhooks";\nconst webhooks = new Webhooks({ secret: process.env.WEBHOOK_SECRET });', s: (f) => `  const signature = ${f.h("x-hub-signature-256")};\n  if (!(await webhooks.verify(${f.body}, signature))) {\n    ${f.no(401, "Unauthorized")}\n  }\n  const event = JSON.parse(${f.body});` },
    github: { top: `${HM}\nconst verify_signature = (header, body, secret) => {\n  const signature = crypto.createHmac("sha256", secret).update(body).digest("hex");\n  let trusted = Buffer.from(\`sha256=\${signature}\`, "ascii");\n  let untrusted = Buffer.from(header, "ascii");\n  return crypto.timingSafeEqual(trusted, untrusted);\n};`, s: (f) => `  if (!verify_signature(${f.h("x-hub-signature-256")}, ${f.body}, ${f.env}.WEBHOOK_SECRET)) {\n    ${f.no(401, "Unauthorized")}\n  }\n  const event = JSON.parse(${f.body});` },
    "github-subtle": { top: `let encoder = new TextEncoder();\nasync function verifySignature(secret, header, payload) {\n  let parts = header.split("=");\n  let sigHex = parts[1];\n  let algorithm = { name: "HMAC", hash: { name: "SHA-256" } };\n  let keyBytes = encoder.encode(secret);\n  let extractable = false;\n  let key = await crypto.subtle.importKey("raw", keyBytes, algorithm, extractable, ["sign", "verify"]);\n  let sigBytes = hexToBytes(sigHex);\n  let dataBytes = encoder.encode(payload);\n  let equal = await crypto.subtle.verify(algorithm.name, key, sigBytes, dataBytes);\n  return equal;\n}\nfunction hexToBytes(hex) {\n  let len = hex.length / 2;\n  let bytes = new Uint8Array(len);\n  let index = 0;\n  for (let i = 0; i < hex.length; i += 2) {\n    let c = hex.slice(i, i + 2);\n    let b = parseInt(c, 16);\n    bytes[index] = b;\n    index += 1;\n  }\n  return bytes;\n}`, s: (f) => `  const ok = await verifySignature(${f.env}.WEBHOOK_SECRET, ${f.h("x-hub-signature-256")}, ${f.body});\n  if (!ok) {\n    ${f.no(401, "Unauthorized")}\n  }\n  const event = JSON.parse(${f.body});` },
    shopify: { top: HM, s: (f) => `  const hmac = ${f.h("x-shopify-hmac-sha256")};\n  const genHash = crypto.createHmac("sha256", ${f.env}.SHOPIFY_SECRET).update(${f.body}, "utf8", "hex").digest("base64");\n  if (genHash !== hmac) {\n    ${f.no(403, "Forbidden")}\n  }\n  const event = JSON.parse(${f.body});` },
    "shopify-else": { top: HM, s: (f) => `  const hmac = ${f.h("x-shopify-hmac-sha256")};\n  const digest = crypto.createHmac("sha256", ${f.env}.SHOPIFY_SECRET).update(${f.body}).digest("base64");\n  const valid = crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(hmac));\n  if (valid) {\n    console.log("from the shop");\n  } else {\n    ${f.no(401, "Forbidden")}\n  }\n  const event = JSON.parse(${f.body});` },
    "shopify-lib": { top: 'import { shopifyApi } from "@shopify/shopify-api";\nconst shopify = shopifyApi({ apiSecretKey: process.env.S });', s: (f) => `  const { valid, topic } = await shopify.webhooks.validate({ rawBody: ${f.body}, rawRequest: ${f.req} });\n  if (!valid) {\n    ${f.no(400, "no")}\n  }\n  const event = JSON.parse(${f.body});` },
    twilio: { top: 'import twilio from "twilio";', s: (f) => `  const twilioSignature = ${f.h("x-twilio-signature")};\n  const params = Object.fromEntries(new URLSearchParams(${f.body}));\n  const requestIsValid = twilio.validateRequest(${f.env}.TWILIO_AUTH_TOKEN, twilioSignature, "https://pears.example/webhook", params);\n  if (!requestIsValid) {\n    ${f.no(401, "Unauthorized")}\n  }\n  const event = { id: params.From };` },
    slack: { top: HM, s: (f) => `  const timestamp = ${f.h("x-slack-request-timestamp")};\n  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 60 * 5) {\n    ${f.no(400, "too old")}\n  }\n  const sigBasestring = "v0:" + timestamp + ":" + ${f.body};\n  const mySignature = "v0=" + crypto.createHmac("sha256", ${f.env}.SLACK_SIGNING_SECRET).update(sigBasestring, "utf8").digest("hex");\n  const slackSignature = ${f.h("x-slack-signature")};\n  if (!crypto.timingSafeEqual(Buffer.from(mySignature, "utf8"), Buffer.from(slackSignature, "utf8"))) {\n    ${f.no(400, "Verification failed")}\n  }\n  const event = JSON.parse(${f.body});` },
    discord: { top: 'import { verifyKey } from "discord-interactions";', s: (f) => `  const signature = ${f.h("x-signature-ed25519")};\n  const timestamp = ${f.h("x-signature-timestamp")};\n  const isValidRequest = signature && timestamp && (await verifyKey(${f.body}, signature, timestamp, ${f.env}.DISCORD_PUBLIC_KEY));\n  if (!isValidRequest) {\n    ${f.no(401, "Bad request signature.")}\n  }\n  const event = JSON.parse(${f.body});\n  if (event.type === 1) { console.log("ping"); }` },
    "discord-nacl": { top: 'import nacl from "tweetnacl";', s: (f) => `  const signature = ${f.h("x-signature-ed25519")};\n  const timestamp = ${f.h("x-signature-timestamp")};\n  const isVerified = nacl.sign.detached.verify(Buffer.from(timestamp + ${f.body}), Buffer.from(signature, "hex"), Buffer.from(${f.env}.PUBLIC_KEY, "hex"));\n  if (!isVerified) {\n    ${f.no(401, "invalid request signature")}\n  }\n  const event = JSON.parse(${f.body});` },
    svix: { top: 'import { Webhook } from "svix";', s: (f) => `  const wh = new Webhook(${f.env}.SVIX_SECRET);\n  let event;\n  try {\n    event = wh.verify(${f.body}, { "svix-id": ${f.h("svix-id")}, "svix-timestamp": ${f.h("svix-timestamp")}, "svix-signature": ${f.h("svix-signature")} });\n  } catch (err) {\n    ${f.no(400, "no")}\n  }` },
    clerk: { top: 'import { Webhook } from "svix";', s: (f) => `  const SIGNING_SECRET = ${f.env}.SIGNING_SECRET;\n  if (!SIGNING_SECRET) {\n    throw new Error("Error: Please add SIGNING_SECRET from Clerk Dashboard to .env");\n  }\n  const wh = new Webhook(SIGNING_SECRET);\n  const svix_id = ${f.h("svix-id")};\n  const svix_timestamp = ${f.h("svix-timestamp")};\n  const svix_signature = ${f.h("svix-signature")};\n  if (!svix_id || !svix_timestamp || !svix_signature) {\n    ${f.no(400, "Error: Missing Svix headers")}\n  }\n  let evt;\n  try {\n    evt = wh.verify(${f.body}, { "svix-id": svix_id, "svix-timestamp": svix_timestamp, "svix-signature": svix_signature });\n  } catch (err) {\n    console.error("Error: Could not verify webhook:", err);\n    ${f.no(400, "Error: Verification error")}\n  }\n  const event = evt.data;` },
    "clerk-own": { top: 'import { verifyWebhook } from "@clerk/backend/webhooks";', s: (f) => `  let event;\n  try {\n    const evt = await verifyWebhook(${f.req});\n    event = evt.data;\n  } catch (err) {\n    console.error("Error verifying webhook:", err);\n    ${f.no(400, "Error verifying webhook")}\n  }` },
    paypal: { top: `import { PP } from "./pp";\n`, s: (f) => `  const res2 = await fetch("https://api-m.paypal.com/v1/notifications/verify-webhook-signature", { method: "POST", headers: { Authorization: "Bearer " + (await PP()) }, body: JSON.stringify({ auth_algo: ${f.h("paypal-auth-algo")}, cert_url: ${f.h("paypal-cert-url")}, transmission_id: ${f.h("paypal-transmission-id")}, transmission_sig: ${f.h("paypal-transmission-sig")}, transmission_time: ${f.h("paypal-transmission-time")}, webhook_id: ${f.env}.PAYPAL_WEBHOOK_ID, webhook_event: JSON.parse(${f.body}) }) });\n  const { verification_status } = await res2.json();\n  if (verification_status !== "SUCCESS") {\n    ${f.no(400, "no")}\n  }\n  const event = JSON.parse(${f.body});` },
    "paypal-cert": { top: `${HM}\nimport crc32 from "buffer-crc32";\nasync function verifySignature(event, headers) {\n  const transmissionId = headers["paypal-transmission-id"];\n  const timeStamp = headers["paypal-transmission-time"];\n  const crc = parseInt("0x" + crc32(event).toString("hex"));\n  const message = \`\${transmissionId}|\${timeStamp}|\${process.env.WEBHOOK_ID}|\${crc}\`;\n  const certPem = await downloadAndCache(headers["paypal-cert-url"]);\n  const signatureBuffer = Buffer.from(headers["paypal-transmission-sig"], "base64");\n  const verifier = crypto.createVerify("SHA256");\n  verifier.update(message);\n  return verifier.verify(certPem, signatureBuffer);\n}`, s: (f) => `  const isSignatureValid = await verifySignature(${f.body}, ${/^(?:c|request|\()/.test(f.h("x")) ? "Object.fromEntries(" + f.req + ".headers)" : "req.headers"});\n  if (isSignatureValid) {\n    console.log("Signature is valid.");\n  } else {\n    console.log("Signature is not valid");\n    ${f.no(400, "no")}\n  }\n  const event = JSON.parse(${f.body});` },
    mailgun: { top: `${HM}\nconst verify = ({ signingKey, timestamp, token, signature }) => {\n  const encodedToken = crypto.createHmac("sha256", signingKey).update(timestamp.concat(token)).digest("hex");\n  return encodedToken === signature;\n};`, s: (f) => `  const event = JSON.parse(${f.body});\n  const { timestamp, token, signature } = event.signature;\n  if (!verify({ signingKey: ${f.env}.MAILGUN_KEY, timestamp, token, signature })) {\n    ${f.no(406, "no")}\n  }` },
    paddle: { top: 'import { Paddle } from "@paddle/paddle-node-sdk";\nconst paddle = new Paddle("k");', s: (f) => `  const signature = ${f.h("paddle-signature") } || "";\n  const secretKey = ${f.env}.WEBHOOK_SECRET_KEY || "";\n  let event;\n  try {\n    if (signature && ${f.body}) {\n      event = await paddle.webhooks.unmarshal(${f.body}, secretKey, signature);\n    } else {\n      console.log("Signature missing in header");\n      ${f.no(400, "no")}\n    }\n  } catch (e) {\n    console.log(e);\n    ${f.no(400, "no")}\n  }` },
    lemon: { top: HM, s: (f) => `  const secret = ${f.env}.LEMONSQUEEZY_WEBHOOK_SECRET;\n  const hmac = crypto.createHmac("sha256", secret);\n  const digest = Buffer.from(hmac.update(${f.body}).digest("hex"), "utf8");\n  const signature = Buffer.from(${f.h("x-signature")} || "", "utf8");\n  if (!crypto.timingSafeEqual(digest, signature)) {\n    throw new Error("Invalid signature.");\n  }\n  const event = JSON.parse(${f.body});` },
    "lemon-len": { top: HM, s: (f) => `  const signature = ${f.h("x-signature")};\n  const hmac = Buffer.from(crypto.createHmac("sha256", ${f.env}.SECRET).update(${f.body}).digest("hex"), "hex");\n  const sig = Buffer.from(signature ?? "", "hex");\n  if (sig.length === 0 || ${f.body}.length === 0) {\n    ${f.no(400, "Invalid request.")}\n  }\n  if (!crypto.timingSafeEqual(hmac, sig)) {\n    ${f.no(400, "Request signature is invalid.")}\n  }\n  const event = JSON.parse(${f.body});` },
    sendgrid: { top: 'import { EventWebhook, EventWebhookHeader } from "@sendgrid/eventwebhook";\nconst verifyRequest = function (publicKey, payload, signature, timestamp) {\n  const eventWebhook = new EventWebhook();\n  const ecPublicKey = eventWebhook.convertPublicKeyToECDSA(publicKey);\n  return eventWebhook.verifySignature(ecPublicKey, payload, signature, timestamp);\n};', s: (f) => `  const signature = ${f.h("X").replace('"X"', "EventWebhookHeader.SIGNATURE()")};\n  const timestamp = ${f.h("X").replace('"X"', "EventWebhookHeader.TIMESTAMP()")};\n  if (!verifyRequest(${f.env}.SENDGRID_KEY, ${f.body}, signature, timestamp)) {\n    ${f.no(403, "no")}\n  }\n  const event = JSON.parse(${f.body});` },
  };
  const TWINS: Record<string, Hook> = {
    "only there": { top: HM, s: (f) => `  const signature = ${f.h("x-signature")};\n  if (!signature) {\n    ${f.no(400, "missing")}\n  }\n  const event = JSON.parse(${f.body});` },
    "written down": { top: HM, s: (f) => `  const signature = ${f.h("x-signature")};\n  const digest = crypto.createHmac("sha256", ${f.env}.SECRET).update(${f.body}).digest("hex");\n  if (digest !== signature) {\n    console.warn("bad signature");\n  }\n  const event = JSON.parse(${f.body});` },
    "answer thrown away": { top: 'import { verifyKey } from "discord-interactions";', s: (f) => `  const signature = ${f.h("x-signature-ed25519")};\n  const timestamp = ${f.h("x-signature-timestamp")};\n  const valid = await verifyKey(${f.body}, signature, timestamp, ${f.env}.KEY);\n  console.log(valid);\n  const event = JSON.parse(${f.body});` },
    caught: { top: 'import { Webhook } from "svix";', s: (f) => `  const wh = new Webhook(${f.env}.SVIX_SECRET);\n  let event = JSON.parse(${f.body});\n  try {\n    wh.verify(${f.body}, { "svix-id": ${f.h("svix-id")}, "svix-signature": ${f.h("svix-signature")} });\n  } catch (err) {\n    console.error("bad", err);\n  }` },
    optional: { top: HM, s: (f) => `  const signature = ${f.h("x-signature")};\n  if (signature) {\n    const digest = crypto.createHmac("sha256", ${f.env}.SECRET).update(${f.body}).digest("hex");\n    if (digest !== signature) {\n      ${f.no(401, "no")}\n    }\n  }\n  const event = JSON.parse(${f.body});` },
  };
  const at = (name: string, { top, s }: Hook, change: Partial<Frame> = {}) => {
    const f = { ...FRAMES[name], ...change };
    const found = mapOf({ "package.json": `{"dependencies":{${f.deps}}}`, ...f.w(top, s(f)) }).doors.filter((d) => d.way === "/webhook");
    expect(found).toHaveLength(1);
    return [found[0].auth, found[0].by];
  };
  const WHY = /^(?:\w+ stands in front, and )?(?:the signature is read, and never checked|the signature is checked, and nobody is turned away when it is wrong|what is sent is compared, and nobody is turned away for it|the signature is checked, but a request without one was not seen to be turned away|it only looks whether a cookie or token is there)$/;
  // (what these do hangs on what the check gives back: without it there is nothing to work with, or it throws itself)
  const HANGS = /^(?:stripe|svix|clerk|clerk-own|lemon)$/;
  it.each(Object.keys(FRAMES))("%s: each is a check of the signature, and none where its refusal only writes a line", (name) => {
    for (const [who, hook] of Object.entries(SENDERS)) {
      expect(at(name, hook), who).toEqual(["signature", null]);
      if (HANGS.test(who)) continue;
      const [auth, by] = at(name, hook, { no: () => 'console.log("not from them");' });
      expect(auth, who).toBe("none seen");
      expect(by, who).toMatch(WHY);
    }
  });
  it.each(Object.keys(FRAMES))("%s: a signature that is only there, written down, thrown away, caught or left out is none", (name) => {
    for (const [what, hook] of Object.entries(TWINS)) {
      const [auth, by] = at(name, hook);
      expect(auth, what).toBe("none seen");
      expect(by, what).toMatch(WHY);
    }
  });
});

describe("genclass cyber doors: a signature that is checked, and heeded", () => {
  const EXPRESS = { "package.json": '{"dependencies":{"express":"4.21.0"}}' };
  const PAID = "await db.order.update({ where: { id: 1 }, data: { paid: true } });";
  /** One webhook in Express: `top` before the app, `front` in the call, `body` the handler's first lines. */
  const hook = (body: string, top = "", front = "") => {
    const [d] = mapOf({ ...EXPRESS, "app.js": `const express = require("express");\nconst crypto = require("crypto");\nconst assert = require("node:assert");\nconst app = express();\n${top}\napp.post("/webhook", ${front}async (req, res) => {\n  ${body}\n  ${PAID}\n  res.json({ received: true });\n});\napp.listen(3000);\n` }).doors.filter((d) => d.way === "/webhook");
    return [d.auth, d.by];
  };
  const SIGNED = ["signature", null];
  const READ = ["none seen", "the signature is read, and never checked"];
  const LOST = ["none seen", "the signature is checked, and nobody is turned away when it is wrong"];
  const LEFT_OUT = ["none seen", "the signature is checked, but a request without one was not seen to be turned away"];
  const no = "return res.sendStatus(400);";
  const HELPER = 'const verify_signature = (req) => {\n  const ours = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(req.rawBody).digest("hex");\n  return crypto.timingSafeEqual(Buffer.from(`sha256=${ours}`), Buffer.from(req.get("x-hub-signature-256") ?? ""));\n};';
  it("reading the header, or asking that it is there, checks nothing", () => {
    const sig = 'const sig = req.headers["stripe-signature"];';
    for (const body of [`${sig}\n  if (!sig) ${no}\n  const event = JSON.parse(req.body);`, `${sig}\n  const event = JSON.parse(req.body);`]) expect(hook(body), body).toEqual(READ);
    expect(hook(`${sig}\n  if (!sig) ${no}\n  const event = stripe.webhooks.constructEvent(req.body, sig, process.env.HOOK_SECRET);`)).toEqual(SIGNED);
  });
  it.each([
    ["thrown away", "verify_signature(req);"],
    ["written down", 'const ok = verify_signature(req);\n  console.log("signature ok:", ok);'],
    ["warned about", 'if (!verify_signature(req)) {\n    console.warn("bad signature");\n  }'],
  ])("the answer of the project's own check: %s", (_, body) => {
    expect(hook(body, HELPER)).toEqual(LOST);
    expect(hook(`${body}\n  if (!verify_signature(req)) ${no}`, HELPER)).toEqual(SIGNED);
  });
  it("a library's check whose error is caught and only written down", () => {
    const call = 'stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.HOOK_SECRET);';
    const caught = (then: string) => `try {\n    ${call}\n  } catch (err) {\n    console.log("bad signature", err.message);\n    ${then}\n  }\n  const event = JSON.parse(req.body);`;
    expect(hook(caught(""))).toEqual(LOST);
    expect(hook(caught(no))).toEqual(SIGNED);
    expect(hook(caught("throw err;"))).toEqual(SIGNED);
  });
  it.each(["assert.strictEqual(ours, theirs);", 'assert.equal(ours, theirs, "bad signature");', "assert(ours === theirs);"])("one that throws by itself is a check: %s", (line) => {
    const digests = 'const theirs = req.get("x-hub-signature-256") || "";\n  const ours = "sha256=" + crypto.createHmac("sha256", process.env.HOOK_SECRET).update(req.body).digest("hex");';
    expect(hook(`${digests}\n  ${line}`)).toEqual(SIGNED);
    expect(hook(`${digests}\n  try {\n    ${line}\n  } catch (err) {\n    console.warn(err);\n  }`)[0]).toBe("none seen");
  });
  it("one that is asked only where the header is there lets in whoever leaves it out", () => {
    const parser = (none: string) => `app.use(express.json({ verify: verifyRequestSignature }));\nfunction verifyRequestSignature(req, res, buf) {\n  const signature = req.headers["x-hub-signature"];\n  if (!signature) {\n    ${none}\n  } else {\n    const theirs = signature.split("=")[1];\n    const ours = crypto.createHmac("sha1", process.env.APP_SECRET).update(buf).digest("hex");\n    if (theirs != ours) throw new Error("not from them");\n  }\n}`;
    expect(hook("", parser('console.warn("no signature in the headers");'))).toEqual(LEFT_OUT);
    expect(hook("", parser('throw new Error("no signature");'))).toEqual(SIGNED);
  });
  const digest = 'const digest = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(req.rawBody).digest("hex");';
  const step = (body: string) => `const signed = (req, res, next) => {\n  const sig = req.get("x-signature");\n  ${body}\n  next();\n};`;
  it("the same in a step in front of the handler", () => {
    const said = (body: string) => hook("", step(body), "signed, ");
    expect(said(`${digest}\n  if (sig !== digest) return res.sendStatus(401);`)).toEqual(SIGNED);
    expect(said(`${digest}\n  if (sig !== digest) console.warn("bad signature");`)).toEqual(LOST);
    for (const body of [`if (!sig) return next();\n  ${digest}\n  if (sig !== digest) return res.sendStatus(401);`, `${digest}\n  if (sig && sig !== digest) return res.sendStatus(401);`]) expect(said(body), body).toEqual(LEFT_OUT);
    expect(said("if (!sig) return res.sendStatus(401);")).toEqual(READ);
  });
  it("a function for the body parser throws what it gives back away", () => {
    const parser = (then: string) => `app.use(express.json({ verify: (req, res, buf) => {\n  const digest = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(buf).digest("hex");\n  ${then}\n} }));`;
    expect(hook("", parser('return digest === req.headers["x-signature"];'))).toEqual(LOST);
    expect(hook("", parser('if (digest !== req.headers["x-signature"]) throw new Error("no");'))).toEqual(SIGNED);
  });
  it("a header that is only handed on to another server is no check of a webhook", () => {
    const ask = (then: string) => `const answer = await fetch("https://api-m.paypal.com/v1/notifications/verify-webhook-signature", { method: "POST", body: JSON.stringify({ auth_algo: req.headers["paypal-auth-algo"], transmission_sig: req.headers["paypal-transmission-sig"] }) });\n  const { verification_status } = await answer.json();\n  ${then}`;
    expect(hook(ask('if (verification_status !== "SUCCESS") console.log("bad");'))[0]).toBe("none seen");
    expect(hook(ask(`if (verification_status !== "SUCCESS") ${no}`))).toEqual(SIGNED);
  });

  describe("in a Worker that picks by the address", () => {
    const worker = (way: string, check: string, more = "") => {
      const list = mapOf({ "wrangler.toml": 'name = "pears"\nmain = "src/index.ts"\n', "src/index.ts": `import nacl from "tweetnacl";\nimport { verifyKey } from "discord-interactions";\n${more}export default {\n  async fetch(request, env) {\n    const url = new URL(request.url);\n    if (url.pathname === "${way}" && request.method === "POST") {\n      const body = await request.text();\n      ${check}\n      await env.DB.prepare("UPDATE orders SET paid = 1").run();\n      return new Response("ok");\n    }\n    return new Response("not found", { status: 404 });\n  },\n};\n` }).doors;
      return list.filter((d) => d.way === way).map((d) => [d.auth, d.by])[0];
    };
    const heads = 'const sig = request.headers.get("x-signature-ed25519");\n      const time = request.headers.get("x-signature-timestamp");';
    const turned = 'return new Response("bad signature", { status: 401 });';
    it.each([
      ["/discord", `${heads}\n      const ok = await crypto.subtle.verify("Ed25519", key, hex(sig), new TextEncoder().encode(time + body));`],
      ["/discord", `${heads}\n      const ok = nacl.sign.detached.verify(new TextEncoder().encode(time + body), hex(sig), hex(env.PUBLIC_KEY));`],
      ["/discord", `${heads}\n      const ok = await verifyKey(body, sig, time, env.PUBLIC_KEY);`],
      ["/slack/events", 'const ok = "v0=" + (await hmac(env.SLACK_SECRET, "v0:" + request.headers.get("x-slack-request-timestamp") + ":" + body)) === request.headers.get("x-slack-signature");'],
      ["/shopify/orders", 'const ok = (await hmac(env.SHOPIFY_SECRET, body)) === request.headers.get("x-shopify-hmac-sha256");'],
    ])("a check of the signature counts whatever the address is called: %s", (way, check) => {
      expect(["signature", "checked"]).toContain(worker(way, `${check}\n      if (!ok) ${turned}`)[0]);
      expect(worker(way, `${check}\n      if (!ok) console.log("bad signature");`)[0]).toBe("none seen");
    });
  });

  it.each([
    ["Twilio's middleware", { "package.json": '{"dependencies":{"express":"4.21.0","twilio":"5.0.0"}}' }, (on: boolean) => ({ "app.js": `const app = require("express")();\nconst twilio = require("twilio");\napp.post("/webhook", twilio.webhook(${on ? "" : "{ validate: false }"}), async (req, res) => {\n  ${PAID}\n  res.end();\n});\n` })],
    ["Shopify's Remix template", { "package.json": '{"dependencies":{"@remix-run/node":"2.0.0","@shopify/shopify-app-remix":"3.0.0"}}' }, (on: boolean) => ({ "app/shopify.server.ts": 'import { shopifyApp } from "@shopify/shopify-app-remix/server";\nconst shopify = shopifyApp({ apiSecretKey: process.env.S });\nexport const authenticate = shopify.authenticate;\n', "app/routes/webhook.tsx": `import { authenticate } from "../shopify.server";\nexport const action = async ({ request }) => {\n  ${on ? "const { topic, shop } = await authenticate.webhook(request);" : 'const shop = request.headers.get("x-shopify-shop-domain");'}\n  ${PAID}\n  return new Response();\n};\n` })],
    ["Shopify's library", EXPRESS, (on: boolean) => ({ "app.js": `const app = require("express")();\napp.post("/webhook", async (req, res) => {\n  const { valid } = await shopify.webhooks.validate({ rawBody: req.body, rawRequest: req, rawResponse: res });\n  if (!valid) {\n    ${on ? "res.sendStatus(400);\n    return;" : 'console.log("bad");'}\n  }\n  ${PAID}\n  res.end();\n});\n` })],
    ["standardwebhooks", EXPRESS, (on: boolean) => ({ "app.js": `import { Webhook } from "standardwebhooks";\nimport express from "express";\nconst app = express();\napp.post("/webhook", async (req, res) => {\n  const wh = new Webhook(process.env.HOOK_SECRET);\n  try {\n    wh.verify(req.body, req.headers);\n  } catch (err) {\n    ${on ? "return res.sendStatus(400);" : "console.log(err);"}\n  }\n  ${PAID}\n  res.end();\n});\n` })],
    ["PayPal's own answer", EXPRESS, (on: boolean) => ({ "app.js": `import express from "express";\nconst app = express();\napp.post("/webhook", async (req, res) => {\n  const answer = await fetch("https://api-m.paypal.com/v1/notifications/verify-webhook-signature", { method: "POST", body: JSON.stringify({ transmission_sig: req.headers["paypal-transmission-sig"], webhook_event: req.body }) });\n  const { verification_status } = await answer.json();\n  if (verification_status !== "SUCCESS") ${on ? "return res.sendStatus(400);" : 'console.log("bad");'}\n  ${PAID}\n  res.end();\n});\n` })],
  ] as [string, Record<string, string>, (on: boolean) => Record<string, string>][])("a check by a library that is known: %s", (_, deps, files) => {
    const auth = (on: boolean) => mapOf({ ...deps, ...files(on) }).doors.filter((d) => /webhook/.test(d.way)).map((d) => d.auth);
    expect(auth(true)).toEqual(["signature"]);
    expect(auth(false)).toEqual(["none seen"]);
  });
  it("what the message says is no key: asking its type is no check", () => {
    const caught = (then: string) => `const sig = req.headers["stripe-signature"];\n  let event;\n  try {\n    event = stripe.webhooks.constructEvent(req.body, sig, process.env.HOOK_SECRET);\n  } catch (err) {\n    console.log("bad signature", err.message);\n    ${then}\n  }\n  if (event.type !== "invoice.paid") return res.sendStatus(204);`;
    expect(hook(caught("event = JSON.parse(req.body);"))[0]).toBe("none seen");
    expect(hook(caught(no))).toEqual(SIGNED);
    expect(hook('const sig = req.headers["stripe-signature"];\n  const event = JSON.parse(req.body);\n  if (event.type !== "invoice.paid") return res.sendStatus(204);')).toEqual(READ);
  });
  it("a key from the settings is not one that was sent", () => {
    const uses = (key: string, check = "") => hook(`const sig = req.get("x-hub-signature-256");${check}\n  const mailer = makeMailer(${key});\n  await mailer.send(req.body.email);`, HELPER);
    for (const key of ['config.get("MAIL_API_KEY")', "process.env.MAIL_API_KEY", 'Deno.env.get("MAIL_API_KEY")', 'settings.get("mail_api_key")', 'this.config.get("MAIL_API_KEY")']) {
      expect(uses(key), key).toEqual(READ);
      expect(uses(key, `\n  if (!verify_signature(req)) ${no}`), key).toEqual(SIGNED);
    }
  });
  it("one that is checked only where it was sent, and taken as it came where it was not", () => {
    const sig = 'const sig = req.headers["stripe-signature"];\n  const secret = process.env.HOOK_SECRET;\n  ';
    const check = "stripe.webhooks.constructEvent(req.body, sig, secret)";
    const plain = "JSON.parse(req.body)";
    for (const body of [
      `let event;\n  if (secret && sig) {\n    event = ${check};\n  } else {\n    event = ${plain};\n  }`,
      `let event;\n  if (!sig || !secret) event = ${plain};\n  else event = ${check};`,
      `const event = sig ? ${check} : ${plain};`,
      `const event = sig && secret\n    ? ${check}\n    : ${plain};`,
    ]) expect(hook(sig + body), body).toEqual(LEFT_OUT);
    for (const body of [`let event;\n  if (secret && sig) {\n    event = ${check};\n  } else {\n    ${no}\n  }`, `if (!sig || !secret) ${no}\n  const event = ${check};`]) expect(hook(sig + body), body).toEqual(SIGNED);
  });
  it("what the check gives back is asked for after it: one without a signature is turned away all the same", () => {
    const sig = 'const sig = req.headers["stripe-signature"];\n  ';
    const event = "if (sig) {\n    event = stripe.webhooks.constructEvent(req.body, sig, process.env.HOOK_SECRET);\n  }\n  ";
    const valid = 'if (sig) {\n    const ours = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(req.rawBody).digest("hex");\n    valid = crypto.timingSafeEqual(Buffer.from(ours), Buffer.from(sig));\n  }\n  ';
    for (const body of [
      `let event;\n  ${event}if (!event) ${no}`,
      `let event = null;\n  ${event}if (event === null) {\n    ${no}\n  }`,
      `let valid = false;\n  ${valid}if (!valid) ${no}`,
    ]) expect(hook(sig + body), body).toEqual(SIGNED);
    for (const body of [
      `let event;\n  ${event}if (!event) console.warn("no event");`,
      `let event = JSON.parse(req.body);\n  ${event}if (!event) ${no}`,
      `let valid = true;\n  ${valid}if (!valid) ${no}`,
      `let event;\n  ${event}if (event?.type === "paid") {\n    console.log(event.type);\n  }`,
    ]) expect(hook(sig + body), body).toEqual(LEFT_OUT);
    // (a line between them that only reads what was sent, a field of nothing, and the answer picked by it)
    for (const body of [
      `let event;\n  ${event}const data = JSON.parse(req.body);\n  const kind = req.get("x-kind");\n  if (!event) ${no}`,
      `let event;\n  ${event}if (!event?.id) ${no}`,
      `let event = null;\n  ${event}const { type, data } = event;`,
      `let event;\n  ${event}if (!event) throw new Error("not signed");`,
      `let valid = false;\n  ${valid}const status = valid ? 200 : 400;\n  if (status !== 200) return res.sendStatus(status);`,
    ]) expect(hook(sig + body), body).toEqual(SIGNED);
    for (const body of [
      `let event;\n  ${event}await save(JSON.parse(req.body));\n  if (!event) ${no}`,
      `let event;\n  ${event}if (!event?.id) console.warn("no event");`,
      `let event = null;\n  ${event}const { type, data } = event ?? JSON.parse(req.body);`,
      `let valid = false;\n  ${valid}const status = valid ? 200 : 400;\n  if (status !== 200) console.warn(status);`,
    ]) expect(hook(sig + body), body).toEqual(LEFT_OUT);
    // (the work itself stands in the question)
    const asked = (cond: string) => mapOf({ ...EXPRESS, "app.js": `const app = require("express")();\napp.post("/webhook", async (req, res) => {\n  ${sig}let event;\n  ${event}if (${cond}) {\n    ${PAID}\n  }\n  res.json({});\n});\napp.listen(1);\n` }).doors.map((d) => [d.auth, d.by]);
    expect(asked('event?.type === "paid"')).toEqual([SIGNED]);
    expect(asked('req.body.type === "paid"')).toEqual([LEFT_OUT]);
    // (work that is written as no call, or as one with the name of an answer)
    const works = (work: string, then = "") => mapOf({ ...EXPRESS, "app.js": `const app = require("express")();\napp.post("/webhook", async (req, res) => {\n  ${sig}let event = null;\n  ${event}${then}const { id } = req.body;\n  ${work}\n  res.json({ ok: true });\n});\napp.listen(1);\n` }).doors.map((d) => [d.auth, d.by]);
    for (const work of ['await kv.set(id, "paid");', "await sql`UPDATE orders SET paid = true WHERE id = ${id}`;", 'await inngest.send({ name: "order/paid", data: { id } });', "paid[id] = true;", "await resend.emails.send({ to: id });"]) {
      expect(works(work), work).toEqual([LEFT_OUT]);
      expect(works(work, `if (!event) ${no}\n  `), work).toEqual([SIGNED]);
      // (whoever is told so, and is not sent away)
      expect(works(work, 'if (!event) res.status(400).json({ error: "no" });\n  '), work).toEqual([LEFT_OUT]);
    }
    for (const reads of ["const url = new URL(req.url, base);", "const now = Date.now();", "const data = Pear.parse(JSON.parse(req.body));", 'const kind = req.query.get("kind");']) expect(hook(`${sig}let event;\n  ${event}${reads}\n  if (!event) ${no}`), reads).toEqual(SIGNED);
  });
  it("a message that is taken as it came after the check failed", () => {
    const tried = (then: string) => `let event = null;\n  try {\n    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.HOOK_SECRET);\n  } catch (err) {\n    console.warn("bad signature", err);\n  }\n  ${then}`;
    for (const then of ["if (!event) event = JSON.parse(req.body);", "event = event ?? JSON.parse(req.body);"]) expect(hook(tried(then))[0], then).toBe("none seen");
    expect(hook(tried(`if (!event) ${no}`))).toEqual(SIGNED);
  });
  it("a check of the project's own that says yes to all, or to whoever sends no signature", () => {
    const asks = (inside: string) => hook('if (!validSignature(req.rawBody, req.get("x-pears-signature"))) return res.sendStatus(401);', `function validSignature(body, signature) {\n  ${inside}\n}`);
    const ours = 'const ours = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(body).digest("hex");\n  return crypto.timingSafeEqual(Buffer.from(ours), Buffer.from(signature));';
    for (const inside of ["return true;", "return !!signature;", 'console.log("signature", signature);\n  return true;']) expect(asks(inside)[0], inside).toBe("none seen");
    for (const skip of ["if (!signature) return true;", 'if (!signature) {\n    console.warn("no signature");\n    return true;\n  }']) expect(asks(`${skip}\n  ${ours}`), skip).toEqual(LEFT_OUT);
    for (const first of ["", "if (!signature) return false;\n  ", 'if (!signature) throw new Error("no signature");\n  ']) expect(asks(first + ours), first).toEqual(SIGNED);
  });
  it("an answer of 401 after which the work goes on", () => {
    for (const answer of ["res.sendStatus(401);", 'res.status(401).json({ error: "bad signature" });']) {
      expect(hook(`if (!verify_signature(req)) {\n    ${answer}\n  }`, HELPER)[0], answer).toBe("none seen");
      expect(hook(`if (!verify_signature(req)) {\n    ${answer}\n    return;\n  }`, HELPER), answer).toEqual(SIGNED);
    }
    expect(hook('const sig = req.headers["x-signature"];\n  const ours = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(req.body).digest("hex");\n  if (sig.length !== ours.length) return res.status(401).end();')).toEqual(READ);
  });
  it("a new Response that nobody gives back turns nobody away", () => {
    const next = (line: string) => mapOf({ "package.json": '{"dependencies":{"next":"16.0.0"}}', "app/api/webhooks/pears/route.ts": `import crypto from "node:crypto";\nimport { NextResponse } from "next/server";\nexport async function POST(req: Request) {\n  const body = await req.text();\n  const ours = crypto.createHmac("sha256", process.env.HOOK_SECRET!).update(body).digest("hex");\n  if (req.headers.get("x-signature") !== ours) {\n    ${line}\n  }\n  await db.order.create({ data: JSON.parse(body) });\n  return NextResponse.json({ ok: true });\n}\n` }).doors[0].auth;
    for (const answer of ['NextResponse.json({ error: "bad" }, { status: 401 });', 'new Response("bad", { status: 401 });']) {
      expect(next(answer), answer).toBe("none seen");
      expect(next(`return ${answer}`), answer).toBe("signature");
    }
  });
  it("a library's yes or no, made in this file, in another one or in a field, has to be heeded", () => {
    const octokit = (made: Record<string, string>, call: string) => (use: string) => mapOf({ "package.json": '{"dependencies":{"express":"4.21.0","@octokit/webhooks":"13.0.0"}}', ...made, "src/server.js": `import express from "express";\n${made["src/hooks.js"] ? 'import { hooks } from "./hooks.js";' : 'import { Webhooks } from "@octokit/webhooks";\nconst hooks = new Webhooks({ secret: process.env.HOOK_SECRET });\nconst lib = { hooks: new Webhooks({ secret: process.env.HOOK_SECRET }) };'}\nconst app = express();\napp.post("/webhook", async (req, res) => {\n  ${use.replace("CHECK", `await ${call}.verify(req.body, req.headers["x-hub-signature-256"])`)}\n  ${PAID}\n  res.end();\n});\n` }).doors[0].auth;
    const other = { "src/hooks.js": 'import { Webhooks } from "@octokit/webhooks";\nexport const hooks = new Webhooks({ secret: process.env.HOOK_SECRET });\n' };
    for (const at of [octokit({}, "hooks"), octokit({}, "lib.hooks"), octokit(other, "hooks")]) {
      for (const use of ["CHECK;", "console.log(CHECK);", 'if (!(CHECK)) console.warn("bad signature");']) expect(at(use), use).toBe("none seen");
      expect(at("if (!(CHECK)) return res.sendStatus(401);")).toBe("signature");
    }
  });
  it("a check whose error is caught at the end of its own line", () => {
    const queue = (end: string) => hook(`await receiver.verify({ signature: req.headers["upstash-signature"], body: req.body })${end};`, 'const { Receiver } = require("@upstash/qstash");\nconst receiver = new Receiver({ currentSigningKey: process.env.K1, nextSigningKey: process.env.K2 });');
    expect(queue(".catch((e) => console.error(e))")[0]).toBe("none seen");
    expect(queue(".catch((e) => { throw e; })")).toEqual(SIGNED);
    expect(queue("")).toEqual(SIGNED);
  });
  it("a signature handed to a library that is not known: said so, and not that it is never checked", () => {
    const sig = 'const sig = req.headers["pears-signature"];\n  ';
    const lib = 'const pears = require("pears-pay");';
    expect(hook(`${sig}const events = pears.webhooks.parse(req.body, sig, process.env.HOOK_SECRET);`, lib)).toEqual(["none seen", "the signature is handed to parse(), and what that does with it could not be read"]);
    expect(hook(`${sig}let events;\n  try {\n    events = pears.webhooks.parse(req.body, sig, process.env.HOOK_SECRET);\n  } catch (err) {\n    ${no}\n  }`, lib)).toEqual(SIGNED);
    expect(hook(`${sig}console.log("signature", sig);`, lib)).toEqual(READ);
    const polar = (then: string) => hook(`let event;\n  try {\n    event = validateEvent(req.body, req.headers, process.env.HOOK_SECRET);\n  } catch (err) {\n    ${then}\n  }`, 'const { validateEvent } = require("@polar-sh/sdk/webhooks");');
    expect(polar(no)).toEqual(SIGNED);
    expect(polar("console.warn(err);")[0]).toBe("none seen");
  });
  it("a signature that only finds an earlier delivery is not checked", () => {
    const seen = 'const signature = req.headers["x-signature"];\n  const before = await db.delivery.findUnique({ where: { signature } });\n  if (before) return res.sendStatus(200);';
    expect(hook(seen)).toEqual(READ);
    expect(hook(`${seen}\n  if (!verify_signature(req)) ${no}`, HELPER)).toEqual(SIGNED);
  });
  it("a body parser that leaves its answer on the request: the handler has to look there", () => {
    const parser = 'function check(req, res, buf) {\n  const ours = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(buf).digest("base64");\n  req.fromPears = ours === req.get("x-pears-hmac");\n}\napp.use(express.json({ verify: check }));';
    const [auth, by] = hook("", parser);
    expect([auth, by]).toEqual(LOST);
    for (const look of ["if (!req.fromPears) return res.sendStatus(401);", "if (req.fromPears !== true || !req.body.id) return res.sendStatus(401);"]) expect(hook(look, parser), look).toEqual(SIGNED);
    const unsure = ["none seen", "the answer of the signature's check is left in the request's fromPears, and what is done with it could not be read"];
    for (const look of ['if (!req.fromPears) console.warn("bad signature");', "if (!req.fromPears && process.env.STRICT) return res.sendStatus(401);", "await db.order.create({ data: req.body });\n  if (!req.fromPears) return res.sendStatus(401);"]) expect(hook(look, parser), look).toEqual(unsure);
  });
  it("Nest: a guard that gives back what its comparison says", () => {
    const nest = (end: string, more = "") => mapOf({
      "package.json": '{"dependencies":{"@nestjs/common":"10.0.0","@nestjs/core":"10.0.0"}}',
      "src/hook.controller.ts": 'import { Body, Controller, Post, UseGuards } from "@nestjs/common";\nimport { SignatureGuard } from "./signature.guard";\n@Controller("webhook")\n@UseGuards(SignatureGuard)\nexport class HookController {\n  @Post()\n  take(@Body() body: any) {\n    return this.orders.save(body);\n  }\n}\n',
      "src/signature.guard.ts": `import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";\nimport { createHmac, timingSafeEqual } from "crypto";\n@Injectable()\nexport class SignatureGuard implements CanActivate {\n  canActivate(context: ExecutionContext): boolean {\n    const request = context.switchToHttp().getRequest();\n    const signature = request.headers["x-hub-signature-256"];\n    const digest = "sha256=" + createHmac("sha256", process.env.HOOK_SECRET).update(request.rawBody).digest("hex");\n    ${end}\n  }\n${more}}\n`,
    }).doors[0].auth;
    for (const end of ["return digest === signature;", "const ok = digest === signature;\n    return ok;", "if (!signature) return false;\n    return timingSafeEqual(Buffer.from(digest), Buffer.from(signature));"]) expect(nest(end), end).toBe("signature");
    for (const end of ["request.verified = digest === signature;\n    return true;", "if (!signature) return false;\n    request.verified = digest === signature;\n    return true;", "return !signature || digest === signature;"]) expect(nest(end), end).toBe("none seen");
    const same = (gives: string) => nest("return this.same(digest, signature);", `  private same(a: string, b: string) {\n    return ${gives};\n  }\n`);
    expect([same("timingSafeEqual(Buffer.from(a), Buffer.from(b))"), same("true")]).toEqual(["signature", "none seen"]);
  });
  it("the pieces of a way in say whether its signature is checked, in front of the handler or in it", () => {
    const signed = (front: string, first = "") => new Set(doors.pieces(repoOf({ "package.json": '{"dependencies":{"express":"4.21.0","twilio":"5.0.0"}}', "app.js": `const app = require("express")();\nconst twilio = require("twilio");\nconst crypto = require("crypto");\n${HELPER}\napp.post("/sms", ${front}async (req, res) => {\n  ${first}\n  ${PAID}\n  res.end();\n});\n` })).map((p) => p.signed));
    expect(signed("twilio.webhook(), ")).toEqual(new Set([true]));
    expect(signed("", `if (!verify_signature(req)) ${no}`)).toEqual(new Set([true]));
    for (const front of ["", "twilio.webhook({ validate: false }), "]) expect(signed(front), front).toEqual(new Set([false]));
  });
  it("what makes the thing that checks is looked for once, however often it is asked", () => {
    const repo = repoOf({ ...EXPRESS, "app.js": `const app = require("express")();\n${Array.from({ length: 10 }, (_, i) => `app.post("/hook${i}", async (req, res) => {\n  const sig = req.headers["x-signature"];\n${"  a.verify(b);\n".repeat(3_900)}  await save(req.body);\n  res.end();\n});\n`).join("")}` });
    const from = process.cpuUsage();
    expect(doors.doors(repo).doors).toHaveLength(10);
    expect(process.cpuUsage(from).user / 1000).toBeLessThan(3000);
  }, 60_000);
});

describe("genclass cyber doors: a Worker's own fetch handler, with no address or a switch on true", () => {
  const worker = (code: string) => mapOf({ "wrangler.toml": 'name = "pears"\nmain = "src/index.ts"\n', "src/index.ts": code }).doors.map((d) => [d.method, d.way, d.auth]);
  const WIPE = 'await env.DB.prepare("DELETE FROM pears WHERE id = ?").bind(new URL(request.url).searchParams.get("id")).run();';
  const LOOKS = 'const key = request.headers.get("authorization");\n    if (key !== `Bearer ${env.ADMIN_KEY}`) return new Response("no", { status: 401 });\n    ';
  it("one that asks for no address is one way in, and not nothing", () => {
    const plain = (first: string) => `export default {\n  async fetch(request, env, ctx) {\n    ${first}${WIPE}\n    return new Response("ok");\n  },\n};\n`;
    expect(worker(plain(""))).toEqual([[null, "/*", "none seen"]]);
    expect(worker(plain(LOOKS))).toEqual([[null, "/*", "checked"]]);
  });
  it("one that turns every other address away is one way in, at that address", () => {
    const only = (first: string, then = "") => `export default {\n  async fetch(request, env) {\n    ${first}\n    ${then}${WIPE}\n    return new Response("ok");\n  },\n};\n`;
    const GONE = 'return new Response("no", { status: 404 });';
    for (const first of [
      `if (new URL(request.url).pathname !== "/run") ${GONE}`,
      `const url = new URL(request.url);\n    if (url.pathname !== "/run") {\n      ${GONE}\n    }`,
      `const { pathname } = new URL(request.url);\n    if (pathname !== "/run") ${GONE}`,
      `const pathname = new URL(request.url).pathname;\n    if ("GET" === "GET" && pathname !== '/run') ${GONE}`,
    ]) {
      expect(worker(only(first)), first).toEqual([[null, "/run", "none seen"]]);
      expect(worker(only(first, LOOKS)), first).toEqual([[null, "/run", "checked"]]);
    }
    // two addresses turned away from, or one that is asked again below: which does what is not read here
    expect(worker(only(`const { pathname } = new URL(request.url);\n    if (pathname !== "/a" && pathname !== "/b") ${GONE}`))).toEqual([]);
    expect(worker(only(`const { pathname } = new URL(request.url);\n    if (pathname !== "/a") return pages[pathname](request);`))).toEqual([]);
  });
  it("one whose first line answers every other method: what stands after it is there for that method", () => {
    const code = (first: string, then: string) => `export default {\n  async fetch(request, env) {\n    ${first}\n    ${then}${WIPE}\n    return new Response("ok");\n  },\n};\n`;
    const SAYS = 'if (key !== `Bearer ${env.ADMIN_KEY}`) console.log("not ours");\n    ';
    for (const first of ['return new Response("OK");', '{\n      return new Response("Not found", { status: 404 });\n    }', 'return Response.redirect("https://pears.example/", 302);']) {
      const line = `if (request.method !== "POST") ${first}`;
      expect(worker(code(line, LOOKS)), first).toEqual([["POST", "/*", "checked"]]);
      expect(worker(code(line, "")), first).toEqual([["POST", "/*", "none seen"]]);
      expect(worker(code(line, `const key = request.headers.get("authorization");\n    ${SAYS}`)), first).toEqual([["POST", "/*", "none seen"]]);
    }
    // the side for the other methods is a way in of its own where it does something
    const list = 'if (request.method !== "POST") return Response.json(await env.DB.prepare("SELECT * FROM pears").all());';
    expect(worker(code(list, LOOKS)).sort()).toEqual([["POST", "/*", "checked"], [null, "/*", "none seen"]].sort());
  });
  it("one that asks at every address but one is checked, and not only that one address", () => {
    const code = (then: string) => `export default {\n  async fetch(request, env) {\n    const { pathname } = new URL(request.url);\n    if (pathname !== "/health" && request.headers.get("x-api-key") !== env.API_KEY) ${then}\n    ${WIPE}\n    return new Response("ok");\n  },\n};\n`;
    expect(worker(code('return new Response("no", { status: 401 });')).sort()).toEqual([[null, "/*", "checked"], [null, "/health", "none seen"]].sort());
    expect(worker(code('console.log("not ours");'))).not.toContainEqual([null, "/*", "checked"]);
  });
  it("one that turns people away where it could not be read whom is listed as open with that said, and never left out", () => {
    const repo = (then: string) => repoOf({ ...PLAIN, "wrangler.toml": 'name = "pears"\nmain = "src/index.ts"\n', "src/index.ts": `export default {\n  async fetch(request, env) {\n    ${then}\n    ${WIPE}\n    return new Response("ok");\n  },\n};\n` });
    const said = (then: string) => {
      const files = repo(then);
      const all = (doors.doors(files).doors as Door[]).map((d) => [d.way, d.auth, d.by]);
      expect(files.more ?? [], then).toEqual([]);
      return all;
    };
    const UNREAD = [["/*", "none seen", "it can answer 401 or 403, and what for could not be read"]];
    const no = (code: number) => `return new Response("no", { status: ${code} });`;
    // (none of these asks who is there: whoever writes the header, or is in the right country, is let in)
    for (const line of [
      `if (request.headers.get("Origin") !== "https://pears.example") ${no(403)}`,
      `if (request.cf?.country === "XX") ${no(403)}`,
      `const form = await request.formData();\n    if (form.get("website")) ${no(403)}`,
      `const robot = await (await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: await request.text() })).json();\n    if (!robot.success) ${no(403)}`,
      `const up = await fetch("https://api.pears.example/v1", { headers: { authorization: env.UP_KEY } });\n    if (up.status === 401) ${no(401)}`,
      `if (!["POST", "PUT"].includes(request.method)) return new Response("OK");\n    if (request.headers.get("x-api-key") !== env.API_KEY) ${no(401)}`,
    ]) expect(said(line), line).toEqual(UNREAD);
    const KEY = `if (request.headers.get("x-api-key") !== env.API_KEY) ${no(401)}`;
    expect(said(KEY)).toEqual([["/*", "checked", "a header"]]);
    expect(said(KEY.replace(no(401), 'console.log("not ours");'))[0].slice(0, 2)).toEqual(["/*", "none seen"]);
    // (an address that is spared, and a check that nobody is turned away for: the rest is counted)
    const spared = repo('if (new URL(request.url).pathname !== "/health" && request.headers.get("x-api-key") !== env.API_KEY) console.log("not ours");');
    expect((doors.doors(spared).doors as Door[]).map((d) => [d.way, d.auth])).toEqual([["/health", "none seen"]]);
    expect(spared.more).toContain("1 Worker whose check could not be read");
  });
  it("a check that comes after the rows are deleted stands in front of nothing", () => {
    const code = (first: string, then: string) => `export default {\n  async fetch(request, env) {\n    if (request.method !== "POST") return new Response("OK");\n    ${first}\n    if (request.headers.get("x-api-key") !== env.API_KEY) return new Response("no", { status: 401 });\n    ${then}\n    return new Response("ok");\n  },\n};\n`;
    expect(worker(code(WIPE, "")).map((d) => d[2])).toEqual(["none seen"]);
    for (const first of ["", 'await env.DB.prepare("INSERT INTO hits (at) VALUES (1)").run();', "const body = await request.json();"]) expect(worker(code(first, WIPE)), first).toEqual([["POST", "/*", "checked"]]);
  });
  it("a switch on true is read like the conditions in its cases", () => {
    const code = (first: string) => `export default {\n  async fetch(request, env) {\n    const url = new URL(request.url);\n    switch (true) {\n      case url.pathname === "/pears" && request.method === "DELETE": {\n        ${first}${WIPE}\n        return new Response("ok");\n      }\n      case url.pathname === "/plums":\n        return Response.json(await env.DB.prepare("SELECT * FROM plums").all());\n      default:\n        return new Response("not found", { status: 404 });\n    }\n  },\n};\n`;
    expect(worker(code("")).sort()).toEqual([["DELETE", "/pears", "none seen"], [null, "/plums", "none seen"]].sort());
    expect(worker(code(LOOKS)).find((d) => d[1] === "/pears")).toEqual(["DELETE", "/pears", "checked"]);
  });
});

describe("genclass cyber doors: an id that the visitor sends is no proof of who they are (JavaScript)", () => {
  const HIS_WORD = "guard stands in front, and it takes the visitor's word for who they are";
  const said = (look: string) => {
    const [d] = mapOf({ "package.json": '{"dependencies":{"express":"4.21.0","mongoose":"8.0.0","cookie-parser":"1.0.0"}}', "app.js": `const express = require("express");\nconst app = express();\napp.use(require("cookie-parser")());\nasync function guard(req, res, next) {\n  const user = await ${look};\n  if (!user) return res.sendStatus(401);\n  req.user = user;\n  next();\n}\napp.delete("/pears/:id", guard, async (req, res) => {\n  await Pear.deleteOne({ _id: req.params.id });\n  res.end();\n});\n` }).doors;
    return [d.auth, d.by];
  };
  it.each(['User.findById(req.get("x-user-id"))', "User.findById(req.cookies.user_id)", "User.findOne({ _id: req.cookies.userId })", 'db.user.findUnique({ where: { id: req.headers["x-user-id"] } })', "User.findById(req.query.uid)"])("only looked up: %s", (look) => {
    expect(said(look)).toEqual(["none seen", HIS_WORD]);
  });
  it("one that goes into a digest with a key is not looked up by it, and the way in beside it stays told", () => {
    const files = (guard: string) => ({ "package.json": '{"dependencies":{"express":"4.21.0","@prisma/client":"6.0.0"}}', "app.js": `const crypto = require("crypto");\nconst app = require("express")();\nasync function guard(req, res, next) {\n  const id = req.get("x-user-id");\n  const given = req.get("x-signature");\n  ${guard}\n  next();\n}\nconst drop = async (req, res) => {\n  await prisma.pear.delete({ where: { id: req.params.id } });\n  res.end();\n};\napp.delete("/pears/:id", guard, drop);\napp.delete("/plums/:id", drop);\napp.listen(1);\n` });
    const at = (guard: string) => mapOf(files(guard)).doors.map((d) => [d.way, d.auth, d.by]);
    const mac = (what: string, key = "process.env.WIDGET_SECRET") => `const ours = crypto.createHmac("sha256", ${key}).update(${what}).digest("hex");\n  `;
    const no = "return res.sendStatus(401);";
    for (const guard of [
      `${mac("id")}if (given !== ours) ${no}`,
      `${mac("id")}if (!given || !crypto.timingSafeEqual(Buffer.from(ours), Buffer.from(given))) ${no}`,
      `${mac('`${id}.${req.get("x-time")}`')}if (given !== ours) ${no}`,
    ]) {
      expect(at(guard), guard).toEqual([["/pears/:id", "checked", "guard"], ["/plums/:id", "none seen", null]]);
      expect(Object.keys(named(doors, files(guard))), guard).toEqual(["door-delete"]);
    }
    // (a digest is always there, one that nobody is turned away for is no check, and with a key that is sent anybody can make it)
    for (const guard of [`${mac("id")}if (!ours) ${no}`, `${mac("id")}if (given !== ours) console.warn("bad");`, `${mac("id", "given")}if (given !== ours) ${no}`, `const user = await prisma.user.findUnique({ where: { id } });\n  if (!user) ${no}`]) expect(at(guard)[0][1], guard).toBe("none seen");
  });
  it.each(['Session.findOne({ token: req.get("x-session-token") })', "Session.findById(req.cookies.sid)", 'db.apiKey.findUnique({ where: { key: req.headers["x-api-key"] } })', "User.findOne({ sessionToken: req.cookies.session })"])("a session, a token or a key that is looked up stays a check: %s", (look) => {
    expect(said(look)).toEqual(["checked", "guard"]);
  });
});

describe("genclass cyber doors: what makes the way in and checks the signature itself", () => {
  const next = (line: string) => mapOf({ "package.json": '{"dependencies":{"next":"16.0.0","@upstash/qstash":"2.0.0","inngest":"3.0.0"}}', "app/api/pears/route.ts": line }).doors.map((d) => d.auth);
  it("Upstash's wrapper and Inngest's own handler, and not a function of the same name", () => {
    const wrapped = (from: string) => `import { verifySignatureAppRouter } from "${from}";\nasync function handler(req) {\n  await db.pear.update({ where: { id: 1 }, data: { sold: true } });\n  return Response.json({});\n}\nexport const POST = verifySignatureAppRouter(handler);\n`;
    expect(next(wrapped("@upstash/qstash/nextjs"))).toEqual(["signature"]);
    expect(next(wrapped("some-other-wrapper"))).toEqual(["none seen"]);
    const served = (from: string) => `import { serve } from "${from}";\nimport { inngest, sell } from "@/inngest";\nexport const { GET, POST, PUT } = serve({ client: inngest, functions: [sell] });\n`;
    expect(new Set(next(served("inngest/next")))).toEqual(new Set(["signature"]));
    expect(next(served("some-other-server"))).not.toContain("signature");
  });
});

describe("genclass cyber doors: the reason never shows a text that is written in the code", () => {
  // (a made-up key, as it would stand there)
  const KEY = "bluepearsummer";
  const DROP = 'app.delete("/pears/:id", async (req, res) => {\n  await db.pear.delete({ where: { id: req.params.id } });\n  res.end();\n});\n';
  const app = (code: string) => {
    const list = mapOf({ "package.json": '{"dependencies":{"express":"4.21.0"}}', "app.js": `const app = require("express")();\n${code}app.listen(1);\n` }).doors;
    expect(JSON.stringify(list)).not.toContain(KEY);
    return list[0].by;
  };
  it("a condition around a step in front", () => {
    const by = (cond: string) => app(`if (${cond}) app.use(requireAuth);\n${DROP}`);
    expect(by(`config.mode !== "${KEY}"`)).toMatch(/could not be read \(config\.mode !== "\[hidden\]"\)/);
    expect(by(`lib.open('${KEY}')`)).toMatch(/could not be read \(lib\.open\('\[hidden\]'\)\)/);
    expect(by(`lib.open(\`${KEY}\`)`)).toMatch(/could not be read \(lib\.open\(`\[hidden\]`\)\)/);
  });
  it("an address that is held against something: the words of that question, and no others", () => {
    const by = (cond: string) => app(`const guard = (req, res, next) => {\n  if (${cond}) return next();\n  if (!req.user) return res.sendStatus(401);\n  next();\n};\napp.use(guard);\n${DROP}`);
    expect(by(`req.path.startsWith(lib.of("${KEY}"))`)).toMatch(/could not be read \(req\.path\.startsWith\(lib\.of\("\[hidden\]"\)\)\)/);
    expect(by(`req.path.endsWith(some["${KEY}"])`)).toMatch(/could not be read \(req\.path\.endsWith\(some\["\[hidden\]"\]\)\)/);
  });
});

describe("genclass cyber doors: one line again and again", () => {
  it("a limit that is registered thousands of times is looked at once", () => {
    let list: Door[] = [];
    expect(growth((part) => {
      const repo = repoOf({ "package.json": '{"dependencies":{"express":"4.21.0"}}', "app.js": `const app = require("express")();\nconst limiter = rateLimit({ max: 5 });\n${"app.use(limiter);\n".repeat(80_000 * part)}app.post("/pears", (req, res) => res.end());\napp.listen(1);\n` });
      return () => (list = doors.doors(repo).doors as Door[]);
    })).toBeLessThan(8);
    expect(list.map((d) => [d.way, d.limit])).toEqual([["/pears", true]]);
  }, 120_000);
});
