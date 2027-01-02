// `genclass cyber`: the holes in what a JavaScript app does (src/cyber/logic.mjs). Every hole has a safe twin that
// must name nothing.
import { describe, expect, it } from "vitest";
import * as logic from "../src/cyber/logic.mjs";
import { isolate } from "./helpers.js";
import { named, repoOf } from "./cyber-repo.js";

isolate();

const manifest = (...deps: string[]) => JSON.stringify({ name: "shop", dependencies: Object.fromEntries(deps.map((d) => [d, "1.0.0"])) });
const NEXT = manifest("next", "next-auth", "stripe", "@prisma/client");
const EXPRESS = manifest("express", "mongoose", "jsonwebtoken", "stripe");
const ROUTE = "src/app/api/items/route.ts";
/** One file in a small project. */
const app = (text: string, file = ROUTE, more: Record<string, string> = {}) => named(logic, { "package.json": NEXT, [file]: text, ...more });
const express = (text: string, file = "server/index.js", more: Record<string, string> = {}) => named(logic, { "package.json": EXPRESS, [file]: text, ...more });
const lines = (...l: string[]) => `${l.join("\n")}\n`;

describe("genclass cyber: money the browser names", () => {
  const checkout = (body: string[], unit: string) => lines(
    'import Stripe from "stripe";',
    "const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);",
    "export async function POST(req: Request) {",
    ...body,
    "  const session = await stripe.checkout.sessions.create({",
    '    mode: "payment",',
    "    line_items: lineItems,",
    `    ${unit}`,
    "  });",
    "  return Response.json({ url: session.url });",
    "}",
  );
  it("a cart whose prices come with it, not one whose prices are looked up", () => {
    expect(app(checkout(["  const { items } = await req.json();", "  const lineItems = items.map((item: { name: string; price: number; quantity: number }) => ({", '    price_data: { currency: "usd", product_data: { name: item.name },', "      unit_amount: Math.round(item.price * 100) },", "    quantity: item.quantity,", "  }));"], ""), "app/api/checkout/route.ts")).toEqual({ "price-visitor": ["app/api/checkout/route.ts:7"] });
    expect(app(checkout(["  const { items } = await req.json();", "  const products = await prisma.product.findMany({ where: { id: { in: items.map((i) => i.id) } } });", "  const lineItems = items.map((item) => {", "    const product = products.find((p) => p.id === item.id);", '    return { price_data: { currency: "usd", product_data: { name: product.name }, unit_amount: Math.round(product.price * 100) }, quantity: item.quantity };', "  });"], ""), "app/api/checkout/route.ts")).toEqual({});
    expect(app(checkout(["  const { plan } = await req.json();", "  const amount = PRICES[plan];", '  const lineItems = [{ price_data: { currency: "usd", unit_amount: amount * 100 }, quantity: 1 }];'], ""), "app/api/checkout/route.ts")).toEqual({});
  });
  it("a payment for the amount in the body, not one that is compared with the order", () => {
    const pay = (check: string) => lines(
      'const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);',
      'app.post("/create-payment-intent", async (req, res) => {',
      "  const { amount, orderId } = req.body;",
      `  ${check}`,
      "  const intent = await stripe.paymentIntents.create({",
      "    amount: Math.round(Number(amount) * 100),",
      '    currency: "usd",',
      "  });",
      "  res.send({ clientSecret: intent.client_secret });",
      "});",
    );
    expect(express(pay("if (!amount || amount < 0.5) return res.status(400).end();"))).toEqual({ "price-visitor": ["server/index.js:6"] });
    expect(express(pay("const order = await getOrder(orderId);\n  if (amount !== order.total) return res.status(400).end();"))).toEqual({});
    expect(express(pay("// a donation: people pick the amount").replace("create-payment-intent", "donate"))).toEqual({});
  });
  it("a total added up from the visitor's own prices, not from the shop's", () => {
    const sum = (from: string) => lines(
      "export async function POST(request: Request) {",
      "  const body = await request.json();",
      "  const products = await db.product.findMany({ where: { id: { in: body.ids } } });",
      "  let total = 0;",
      `  for (const line of ${from}) {`,
      "    total += line.price * line.quantity;",
      "  }",
      "  const intent = await stripe.paymentIntents.create({ amount: total, currency: \"cad\" });",
      "  return Response.json({ id: intent.id });",
      "}",
    );
    expect(app(sum("body.items"))).toEqual({ "price-visitor": [`${ROUTE}:8`] });
    expect(app(sum("products"))).toEqual({});
  });
  it("an order saved with the browser's total, not one worked out here", () => {
    const order = (total: string) => lines(
      "export async function POST(req) {",
      "  const session = await auth();",
      "  const { items, total, address } = await req.json();",
      "  const order = await prisma.order.create({",
      "    data: {",
      "      userId: session.user.id,",
      `      total: ${total},`,
      "      address,",
      "    },",
      "  });",
      "  return Response.json({ id: order.id });",
      "}",
    );
    expect(app(order("total"))).toEqual({ "order-total-visitor": [`${ROUTE}:7`] });
    expect(app(order("await cartTotal(items)"))).toEqual({});
  });
});

describe("genclass cyber: what a visitor may write", () => {
  const SCHEMA = "model User {\n  id String @id\n  email String\n  role String @default(\"user\")\n  password String\n}\nmodel Post {\n  id String @id\n  title String\n  userId String\n}\nmodel Color {\n  id String @id\n  name String\n}\n";
  const patch = (data: string, more = "") => lines(
    "export async function PATCH(req: Request) {",
    "  const session = await getServerSession(authOptions);",
    "  if (!session) return new Response(null, { status: 401 });",
    "  const body = await req.json();",
    `  ${more}`,
    `  const user = await prisma.user.update({ where: { id: session.user.id }, data: ${data}, select: { id: true } });`,
    "  return Response.json(user);",
    "}",
  );
  const schema = { "prisma/schema.prisma": SCHEMA };
  it("a whole body saved on an account, not the fields picked from it", () => {
    expect(app(patch("body"), ROUTE, schema)).toEqual({ "body-saved-user": [`${ROUTE}:6`] });
    expect(app(patch("{ ...body, updatedAt: new Date() }"), ROUTE, schema)).toEqual({ "body-saved-user": [`${ROUTE}:6`] });
    expect(app(patch("{ name: body.name }"), ROUTE, schema)).toEqual({});
    expect(app(patch("data", "const data = profileSchema.parse(body);"), ROUTE, schema)).toEqual({});
  });
  it("the same in Express with Mongoose, and in a server action", () => {
    const put = (data: string) => `router.put("/users/:id", requireAuth, async (req, res) => {\n  const user = await User.findByIdAndUpdate(req.params.id, ${data}, { new: true });\n  res.json({ ok: true });\n});\n`;
    expect(express(put("req.body"))).toEqual({ "body-saved-user": ["server/index.js:2"] });
    expect(express(put("{ $set: req.body }"))).toEqual({ "body-saved-user": ["server/index.js:2"] });
    expect(express(put("{ name: req.body.name }"))).toEqual({});
    const action = (data: string) => `"use server";\nexport async function updateProfile(input: { name: string }) {\n  const session = await auth();\n  await db.update(users).set(${data}).where(eq(users.id, session.user.id));\n}\n`;
    expect(app(action("input"), "src/app/actions.ts")).toEqual({ "body-saved-user": ["src/app/actions.ts:4"] });
    expect(app(action("{ name: input.name }"), "src/app/actions.ts")).toEqual({});
  });
  it("a record that has an owner, not one with nothing to take", () => {
    const post = (table: string) => `export async function POST(req) {\n  const body = await req.json();\n  const x = await prisma.${table}.create({ data: body });\n  return Response.json({ id: x.id });\n}\n`;
    expect(app(post("post"), ROUTE, schema)).toEqual({ "body-saved": [`${ROUTE}:3`] });
    expect(app(post("color"), ROUTE, schema)).toEqual({});
  });
  it("a sign-up that takes its role from the form, not one that sets it", () => {
    const signup = (role: string, check = "") => lines(
      'const bcrypt = require("bcryptjs");',
      'router.post("/register", async (req, res) => {',
      "  const { name, email, password, role } = req.body;",
      `  ${check}`,
      "  const hashed = await bcrypt.hash(password, 10);",
      "  const user = new User({ name, email: String(email), password: hashed, role: " + role + " });",
      "  await user.save();",
      "  res.status(201).json({ message: \"ok\" });",
      "});",
      'const requireAdmin = (req, res, next) => (req.user.role === "admin" ? next() : res.sendStatus(403));',
    );
    expect(express(signup("role"))).toEqual({ "role-visitor": ["server/index.js:6"] });
    expect(express(signup('role || "user"'))).toEqual({ "role-visitor": ["server/index.js:6"] });
    expect(express(signup('"user"'))).toEqual({});
    expect(express(signup("role", 'if (!["buyer", "seller"].includes(role)) return res.sendStatus(400);'))).toEqual({});
  });
  it("a plan taken from the request, not one a payment set", () => {
    const upgrade = (plan: string) => `export async function POST(req) {\n  const session = await auth();\n  const { plan } = await req.json();\n  await prisma.user.update({ where: { id: session.user.id }, data: { plan: ${plan} } });\n  return Response.json({ ok: true });\n}\n`;
    expect(app(upgrade("plan"))).toEqual({ "plan-visitor": [`${ROUTE}:4`] });
    expect(app(upgrade('"free"'))).toEqual({});
  });
  it("a page that sets its own credits, not one that sets a name", () => {
    const page = (row: string) => `import { supabase } from "@/integrations/supabase/client";\nexport function Generate({ user, credits }) {\n  const run = async () => {\n    await supabase.from("profiles").update(${row}).eq("id", user.id);\n  };\n  return <button onClick={run}>Go</button>;\n}\n`;
    expect(app(page("{ credits: credits - 1 }"), "src/components/Generate.tsx")).toEqual({ "plan-browser": ["src/components/Generate.tsx:4"] });
    expect(app(page("{ full_name: name }"), "src/components/Generate.tsx")).toEqual({});
  });
});

describe("genclass cyber: who is asking", () => {
  const SCHEMA = { "prisma/schema.prisma": "model Invoice {\n  id String @id\n  total Int\n  userId String\n}\nmodel Product {\n  id String @id\n  name String\n}\n" };
  it("a user named by the request, not by the session", () => {
    const get = (who: string) => `export async function GET(req: Request) {\n  ${who}\n  const list = await prisma.invoice.findMany({ where: { userId } });\n  return Response.json(list);\n}\n`;
    expect(app(get('const userId = new URL(req.url).searchParams.get("userId");'), ROUTE, SCHEMA)).toEqual({ "user-id-visitor": [`${ROUTE}:3`] });
    expect(app(get("const { userId } = await auth();"), ROUTE, SCHEMA)).toEqual({});
    // staff look up any customer
    expect(app("app.get('/customers/:customerId/invoices', (req, res, next) => (req.session.staffId ? next() : res.sendStatus(401)), async (req, res) => res.json(await prisma.invoice.findMany({ where: { userId: req.params.customerId } })));\n", "src/server.js", SCHEMA)).toEqual({});
    // a gate in front of every route
    expect(app(get('const userId = new URL(req.url).searchParams.get("userId");'), ROUTE, { ...SCHEMA, "src/middleware.ts": "export default auth((req) => { if (!req.auth) return Response.redirect(new URL(\"/login\", req.url)); });\n" })).toEqual({});
  });
  it("a server action that deletes for anyone, not one that asks first", () => {
    const action = (first: string) => `"use server";\nimport { prisma } from "@/lib/prisma";\nexport async function deleteInvoice(id: string) {\n  ${first}\n  await prisma.invoice.delete({ where: { id } });\n}\n`;
    expect(app(action(""), "src/app/invoices/actions.ts", SCHEMA)).toEqual({ "action-open": ["src/app/invoices/actions.ts:5"] });
    expect(app(action("const user = await requireUser();\n  await assertOwns(user, id);"), "src/app/invoices/actions.ts", SCHEMA)).toEqual({});
    // its own helper asks
    expect(app(action("await mine(id);").replace("export async", "async function mine(id) {\n  const s = await getSession();\n  if (!s) throw new Error(\"no\");\n}\nexport async"), "src/app/invoices/actions.ts", SCHEMA)).toEqual({});
  });
  it("a public procedure that deletes, not a protected one", () => {
    const router = (kind: string) => `import { createTRPCRouter, protectedProcedure, publicProcedure } from "../trpc";\nexport const invoices = createTRPCRouter({\n  list: protectedProcedure.query(({ ctx }) => ctx.db.invoice.findMany({ where: { userId: ctx.session.user.id } })),\n  remove: ${kind}.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {\n    return ctx.db.invoice.delete({ where: { id: input.id } });\n  }),\n});\n`;
    expect(app(router("publicProcedure"), "src/server/api/routers/invoice.ts", SCHEMA)).toEqual({ "procedure-open": ["src/server/api/routers/invoice.ts:5"] });
    expect(app(router("adminProcedure"), "src/server/api/routers/invoice.ts", SCHEMA)).toEqual({});
  });
});

describe("genclass cyber: secrets and passwords", () => {
  it("a sign-in secret with a spare in the code, not a port or a check that stops the app", () => {
    expect(express('const JWT_SECRET = process.env.JWT_SECRET || "supersecret";\n', "server/config.js")).toEqual({ "secret-fallback": ["server/config.js:1"] });
    expect(express('export const env = z.object({ SESSION_SECRET: z.string().min(8).default("change-me-please") }).parse(process.env);\n', "server/config.js")).toEqual({ "secret-fallback": ["server/config.js:1"] });
    expect(express('const port = process.env.PORT || "3000";\nconst host = process.env.HOST ?? "localhost";\nconst key = process.env.STRIPE_SECRET_KEY || "sk_test_placeholder";\nconst s = process.env.JWT_SECRET ?? "";\n', "server/config.js")).toEqual({});
    expect(express('if (!process.env.JWT_SECRET && process.env.NODE_ENV === "production") throw new Error("JWT_SECRET is not set");\nconst JWT_SECRET = process.env.JWT_SECRET || "dev";\n', "server/config.js")).toEqual({});
  });
  it("a signing key typed in, not one from the environment", () => {
    const sign = (key: string) => `const jwt = require("jsonwebtoken");\nmodule.exports = (user) => jwt.sign({ id: user.id }, ${key}, { expiresIn: "7d" });\n`;
    expect(express(sign('"my-secret-key"'), "server/token.js")).toEqual({ "sign-secret-code": ["server/token.js:2"] });
    expect(express(sign("process.env.JWT_SECRET"), "server/token.js")).toEqual({});
    const session = (secret: string, secure: string) => `const session = require("express-session");\napp.use(session({\n  secret: ${secret},\n  resave: false,\n  cookie: { secure: ${secure} },\n}));\n`;
    expect(express(session('"keyboard cat"', "false"))).toEqual({ "sign-secret-code": ["server/index.js:3"], "session-cookie-plain": ["server/index.js:5"] });
    expect(express(session("process.env.SESSION_SECRET", 'process.env.NODE_ENV === "production"'))).toEqual({});
  });
  it("passwords kept as typed, not hashed ones", () => {
    const register = (value: string) => `router.post("/register", async (req, res) => {\n  const { email, password } = req.body;\n  ${value === "password" ? "" : "const hashed = await bcrypt.hash(password, 12);"}\n  await prisma.user.create({ data: { email, password: ${value} } });\n  res.sendStatus(201);\n});\n`;
    expect(express(register("password"))).toEqual({ "password-plain": ["server/index.js:4"] });
    expect(express(register("hashed"))).toEqual({});
    const login = (check: string) => `router.post("/login", async (req, res) => {\n  const { password } = req.body;\n  const user = await prisma.user.findUnique({ where: { email: String(req.body.email) } });\n  if (!user || ${check}) return res.sendStatus(401);\n  res.json({ ok: true });\n});\n`;
    expect(express(login("user.password !== password"))).toEqual({ "password-plain": ["server/index.js:4"] });
    expect(express(login("!(await bcrypt.compare(password, user.password))"))).toEqual({});
    expect(express('router.post("/r", async (req, res) => {\n  if (req.body.password !== req.body.confirmPassword) return res.sendStatus(400);\n  res.end();\n});\n')).toEqual({});
  });
  it("passwords in a fast hash, not a checksum", () => {
    expect(express('const hashPassword = (password) => crypto.createHash("sha256").update(password).digest("hex");\n', "server/hash.js")).toEqual({ "password-fast-hash": ["server/hash.js:1"] });
    expect(express('const etag = (body) => crypto.createHash("sha256").update(body).digest("hex");\nconst same = (a) => crypto.createHash("md5").update(a.url).digest("hex");\n', "server/hash.js")).toEqual({});
  });
  it("a whole person in the answer, not the fields picked", () => {
    const schema = { "prisma/schema.prisma": "model User {\n  id String @id\n  email String\n  password String\n}\n" };
    const route = (query: string, answer: string) => `export async function GET() {\n  const session = await auth();\n  const user = await prisma.user.findUnique({ where: { id: session.user.id }${query} });\n  return Response.json(${answer});\n}\n`;
    expect(app(route("", "{ user }"), ROUTE, schema)).toEqual({ "password-returned": [`${ROUTE}:4`] });
    expect(app(route(", select: { id: true, email: true }", "{ user }"), ROUTE, schema)).toEqual({});
    expect(app(route("", "{ id: user.id }"), ROUTE, schema)).toEqual({});
  });
  it("a one-time code in the answer, not one only sent", () => {
    const send = (answer: string) => `router.post("/send-code", async (req, res) => {\n  const otp = Math.floor(100000 + crypto.randomInt(900000));\n  await saveCode(req.body.phone, otp);\n  res.json(${answer});\n});\n`;
    expect(express(send("{ success: true, otp }"))).toEqual({ "code-returned": ["server/index.js:4"] });
    expect(express(send("{ success: true }"))).toEqual({});
  });
});

describe("genclass cyber: what a visitor sends, handed to something that trusts it", () => {
  it("a Mongo query given an object, not text", () => {
    const login = (email: string, check = "") => `router.post("/login", async (req, res) => {\n  const { email } = req.body;\n  ${check}\n  const user = await User.findOne({ email: ${email} });\n  res.json({ ok: !!user });\n});\n`;
    expect(express(login("email"))).toEqual({ "nosql-visitor": ["server/index.js:4"] });
    expect(express(login("String(email)"))).toEqual({});
    expect(express(login("email.toLowerCase()"))).toEqual({});
    expect(express(login("email", 'if (typeof email !== "string") return res.sendStatus(400);'))).toEqual({});
    expect(express(login("email"), "server/index.js", { "server/app.js": 'const clean = require("express-mongo-sanitize");\n' })).toEqual({});
  });
  it("live code out of data, and templates and scripts a visitor writes", () => {
    const post = (head: string, call: string) => `${head}\napp.post("/x", (req, res) => {\n  res.send(${call});\n});\n`;
    expect(express(post('const serialize = require("node-serialize");', "serialize.unserialize(req.body.state)"))).toEqual({ "unserialize-visitor": ["server/index.js:3"] });
    expect(express(post('const yaml = require("js-yaml");', "yaml.load(req.body.config)"))).toEqual({});
    expect(express(post('const vm = require("vm");', "vm.runInNewContext(req.body.code, {})"))).toEqual({ "run-visitor": ["server/index.js:3"] });
    expect(express(post('const vm = require("vm");', "vm.runInNewContext(RULES[req.body.rule], {})"))).toEqual({});
    expect(express(post('const ejs = require("ejs");', "ejs.render(req.body.template, {})"))).toEqual({ "template-visitor": ["server/index.js:3"] });
    expect(express(post('const ejs = require("ejs");', "ejs.render(LETTER, { name: req.body.name })"))).toEqual({});
  });
  it("a copy that reaches __proto__, not one that skips it", () => {
    const merge = (guard: string) => `function deepMerge(target, source) {\n  for (const key in source) {\n    ${guard}\n    if (source[key] && typeof source[key] === "object") {\n      target[key] = deepMerge(target[key] || {}, source[key]);\n    } else target[key] = source[key];\n  }\n  return target;\n}\napp.post("/settings", (req, res) => {\n  deepMerge(settings, req.body);\n  res.end();\n});\n`;
    expect(express(merge(""))).toEqual({ "merge-visitor": ["server/index.js:11"] });
    expect(express(merge('if (key === "__proto__" || key === "constructor") continue;'))).toEqual({});
  });
  it("an upload kept under its own name in public, not one with a checked type", () => {
    const upload = (check: string) => `export async function POST(req: Request) {\n  const formData = await req.formData();\n  const file = formData.get("file") as File;\n  ${check}\n  const filePath = path.join(process.cwd(), "public", "uploads", file.name);\n  await writeFile(filePath, Buffer.from(await file.arrayBuffer()));\n  return Response.json({ ok: true });\n}\n`;
    expect(app(upload(""), "app/api/upload/route.ts")).toEqual({ "upload-own-name": ["app/api/upload/route.ts:6"] });
    expect(app(upload('if (!["image/png", "image/jpeg"].includes(file.type)) return new Response(null, { status: 415 });'), "app/api/upload/route.ts")).toEqual({});
  });
  it("a token with no signature, not one with an algorithm", () => {
    const verify = (rest: string) => `const jwt = require("jsonwebtoken");\nconst who = (t) => jwt.verify(t, ${rest});\n`;
    expect(express(verify('process.env.JWT_SECRET, { algorithms: ["HS256", "none"] }'), "server/who.js")).toEqual({ "jwt-none": ["server/who.js:2"] });
    expect(express(verify('process.env.JWT_SECRET, { algorithms: ["HS256"] }'), "server/who.js")).toEqual({});
  });
  it("an error's stack in the answer, not in the log", () => {
    const fail = (answer: string) => `app.use((err, req, res, next) => {\n  console.error(err.stack);\n  res.status(500).json(${answer});\n});\n`;
    expect(express(fail("{ error: err.message, stack: err.stack }"))).toEqual({ "stack-shown": ["server/index.js:3"] });
    expect(express(fail('{ error: "Something went wrong" }'))).toEqual({});
    expect(express(fail('{ error: err.message, stack: process.env.NODE_ENV === "development" ? err.stack : undefined }'))).toEqual({});
  });
});

describe("genclass cyber: calls a stranger makes you pay for", () => {
  const chat = (first: string) => lines(
    'import { streamText } from "ai";',
    "export async function POST(req: Request) {",
    `  ${first}`,
    "  const { messages } = await req.json();",
    '  const result = streamText({ model: openai("gpt-4o"), messages, maxTokens: 800 });',
    "  return result.toDataStreamResponse();",
    "}",
  );
  it("a model anyone can call, not one behind a sign-in or a limit", () => {
    expect(app(chat(""), "app/api/chat/route.ts")).toEqual({ "model-open": ["app/api/chat/route.ts:5"] });
    expect(app(chat("const { userId } = await auth();\n  if (!userId) return new Response(null, { status: 401 });"), "app/api/chat/route.ts")).toEqual({});
    expect(app(chat("const { success } = await ratelimit.limit(ip(req));\n  if (!success) return new Response(null, { status: 429 });"), "app/api/chat/route.ts")).toEqual({});
  });
  it("mail and texts to whoever the request names, not to the owner", () => {
    const mail = (to: string) => `export async function POST(req) {\n  const { email, subject, message } = await req.json();\n  await resend.emails.send({ from: "Shop <hi@shop.com>", to: ${to}, subject, html: \`<p>\${message}</p>\` });\n  return Response.json({ ok: true });\n}\n`;
    expect(app(mail("email"))).toEqual({ "mail-open": [`${ROUTE}:3`] });
    expect(app(mail('"owner@shop.com"'))).toEqual({});
    const text = (limit: string) => `app.post("/notify", ${limit}async (req, res) => {\n  await client.messages.create({ body: "Your table is ready", from: FROM, to: req.body.phone });\n  res.end();\n});\n`;
    expect(express(text(""))).toEqual({ "sms-open": ["server/index.js:2"] });
    expect(express(text("smsLimiter, "))).toEqual({});
  });
});

describe("genclass cyber: the page's own windows, storage and desktop shell", () => {
  it("a message obeyed from anyone, not one whose origin is checked", () => {
    const listen = (check: string) => `"use client";\nuseEffect(() => {\n  const onMessage = (event) => {\n    ${check}\n    if (event.data.type === "login") localStorage.setItem("session", event.data.value);\n  };\n  window.addEventListener("message", onMessage);\n}, []);\n`;
    expect(app(listen(""), "src/components/Popup.tsx")).toEqual({ "message-any-origin": ["src/components/Popup.tsx:7"] });
    expect(app(listen("if (event.origin !== window.location.origin) return;"), "src/components/Popup.tsx")).toEqual({});
    // a height is not worth stealing
    expect(app('"use client";\nwindow.addEventListener("message", (e) => {\n  if (e.data.height) setHeight(e.data.height);\n});\n', "src/components/Embed.tsx")).toEqual({});
  });
  it("a token sent to any window, not to one address", () => {
    const send = (to: string) => `"use client";\nexport const done = (token) => window.opener.postMessage({ type: "auth", token }, ${to});\n`;
    expect(app(send('"*"'), "src/lib/popup.ts")).toEqual({ "message-token-any": ["src/lib/popup.ts:2"] });
    expect(app(send("window.location.origin"), "src/lib/popup.ts")).toEqual({});
    expect(app('"use client";\nparent.postMessage({ type: "resize", height: 40 }, "*");\n', "src/lib/popup.ts")).toEqual({});
  });
  it("a sign-in token in localStorage, once for the app, and not a theme", () => {
    const login = "export async function login(r) {\n  localStorage.setItem(\"token\", r.token);\n}\n";
    expect(app(login, "src/login.ts", { "src/register.ts": login })).toEqual({ "token-storage": ["src/login.ts:2"] });
    expect(app('localStorage.setItem("userToken", "user_" + Math.random().toString(36));\n', "src/visitor.ts")).toEqual({});
    expect(app('localStorage.setItem("theme", "dark");\nlocalStorage.setItem("csrfToken", x);\n', "src/theme.ts")).toEqual({});
  });
  it("a website with the computer's own rights, not the app's own files", () => {
    const main = (load: string) => `const { BrowserWindow } = require("electron");\nconst win = new BrowserWindow({ webPreferences: { nodeIntegration: true } });\nwin.${load};\n`;
    expect(app(main('loadURL("https://app.example.com")'), "electron/main.js")).toEqual({ "electron-node": ["electron/main.js:2"] });
    expect(app(main('loadFile("index.html")'), "electron/main.js")).toEqual({});
    expect(app(main('loadURL("http://localhost:3000")'), "electron/main.js")).toEqual({});
  });
});

describe("genclass cyber: the same holes, written another way", () => {
  const R = "app/api/x/route.ts";
  const post = (...body: string[]) => lines("export async function POST(req: Request) {", ...body.map((l) => `  ${l}`), "  return Response.json({ ok: true });", "}");

  it("a discount the browser names, not one looked up by its code", () => {
    const pay = (line: string) => post("const { cartId, discount: off, code } = await req.json();", "const cart = await prisma.cart.findUnique({ where: { id: cartId } });", line, 'await stripe.paymentIntents.create({ amount: Math.round((cart.total - discount) * 100), currency: "usd" });');
    expect(app(pay("const discount = off;"), R)).toEqual({ "price-visitor": [`${R}:5`] });
    expect(app(pay("const discount = (await prisma.coupon.findUnique({ where: { code } }))?.amount ?? 0;"), R)).toEqual({});
  });
  it("a customer's billing page by an id from the request, not from the account", () => {
    const portal = (first: string, customer: string) => post(first, `await stripe.billingPortal.sessions.create({ customer: ${customer}, return_url: "https://x.example" });`);
    expect(app(portal("const { customerId } = await req.json();", "customerId"), R)).toEqual({ "portal-visitor": [`${R}:3`] });
    expect(app(portal("const session = await auth();", "session.user.stripeCustomerId"), R)).toEqual({});
  });
  it("a request copied onto the account and saved, not the fields picked from it", () => {
    const me = (from: string) => `router.put("/me", auth, async (req, res) => {\n  const user = await User.findById(req.user.id);\n  Object.assign(user, ${from});\n  await user.save();\n  res.json({ ok: true });\n});\n`;
    expect(express(me("req.body"))).toEqual({ "body-saved-user": ["server/index.js:3"] });
    expect(express(me("{ name: req.body.name }"))).toEqual({});
  });
  it("the database client that skips the row rules is not a check of who asks", () => {
    const up = (first: string) => `const supabaseAdmin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!);\n${post(first, "const { userId, plan } = await req.json();", 'await supabaseAdmin.from("profiles").update({ plan }).eq("id", userId);')}`;
    expect(app(up(""), R)).toEqual({ "plan-visitor": [`${R}:5`], "user-id-visitor": [`${R}:5`] });
    expect(app(up('if ((await auth())?.user.role !== "admin") return new Response("", { status: 403 });'), R)).toEqual({});
  });
  it("a subscription the page makes for itself, not a free one", () => {
    const page = (plan: string) => `export const Billing = () => {\n  const done = async () => {\n    await supabase.from("subscriptions").insert({ user_id: user.id, plan: "${plan}", status: "active" });\n  };\n  return <Pay onApprove={done} />;\n};\n`;
    expect(app(page("pro"), "src/Billing.tsx")).toEqual({ "plan-browser": ["src/Billing.tsx:3"] });
    expect(app(page("free"), "src/Billing.tsx")).toEqual({});
    const coins = (data: string) => `import { doc, updateDoc } from "firebase/firestore";\nexport const win = () => updateDoc(doc(db, "users", uid), { ${data} });\n`;
    expect(app(coins("coins: coins + 100"), "src/game.js")).toEqual({ "plan-browser": ["src/game.js:2"] });
    expect(app(coins('theme: "dark"'), "src/game.js")).toEqual({});
  });
  it("SQL by hand: passwords as typed, people named by the request, whole rows sent back", () => {
    const schema = { "schema.sql": "CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT, password_hash TEXT);\n" };
    const add = (hash: string, value: string) => `app.post("/register", async (req, res) => {\n  const { email, password } = req.body;\n  ${hash}\n  await pool.query("INSERT INTO users (email, password) VALUES ($1, $2)", [email, ${value}]);\n  res.end();\n});\n`;
    expect(express(add("", "password"))).toEqual({ "password-plain": ["server/index.js:4"] });
    expect(express(add("const hash = await argon2.hash(password);", "hash"))).toEqual({});
    const orders = (id: string) => `import { verify } from "jsonwebtoken";\napp.get("/orders", async (c) => {\n  const userId = ${id};\n  const { results } = await c.env.DB.prepare("SELECT * FROM orders WHERE user_id = ?").bind(userId).all();\n  return c.json(results);\n});\n`;
    expect(app(orders('c.req.query("userId")'), "src/index.ts")).toEqual({ "user-id-visitor": ["src/index.ts:4"] });
    expect(app(orders('c.get("user").id'), "src/index.ts")).toEqual({});
    const all = (cols: string) => `app.get("/users", async (req, res) => {\n  const result = await pool.query("SELECT ${cols} FROM users");\n  res.json(result.rows);\n});\n`;
    expect(express(all("*"), "server/index.js", schema)).toEqual({ "password-returned": ["server/index.js:3"] });
    expect(express(all("id, email"), "server/index.js", schema)).toEqual({});
  });
  it("a list of users with their passwords, not with a hash", () => {
    const signup = (value: string) => `app.post("/signup", async (req, res) => {\n  const { email, password } = req.body;\n  users.push({ email, password: ${value} });\n  res.end();\n});\n`;
    expect(express(signup("password"))).toEqual({ "password-plain": ["server/index.js:3"] });
    expect(express(signup("await bcrypt.hash(password, 10)"))).toEqual({});
  });
  it("a password written in the code, not a word beside a password field", () => {
    expect(app('export function Admin() {\n  const go = () => { if (password === "letmein24") setOk(true); };\n  return <form onSubmit={go} />;\n}\n', "src/Admin.tsx")).toEqual({ "password-code": ["src/Admin.tsx:2"] });
    expect(app('const ADMIN_PASSWORD = "letmein24";\nexport const open = (form) => form.password === ADMIN_PASSWORD;\n', "src/gate.ts")).toEqual({ "password-code": ["src/gate.ts:2"] });
    expect(app('if (type === "password") a();\nif (passwordStrength === "weak") b();\nif (login.methods.password === "enabled") c();\nif (password === confirm) d();\n', "src/form.ts")).toEqual({});
  });
  it("a cookie that always says the same, not one with a value of its own", () => {
    const middleware = { "middleware.ts": 'export function middleware(req) {\n  if (!req.cookies.get("admin_auth")) return NextResponse.redirect("/login");\n}\n' };
    const login = (...sets: string[]) => post("if (!(await right(req))) return new Response(null, { status: 401 });", "const jar = await cookies();", ...sets);
    expect(app(login('(await cookies()).set("admin_auth", "true", { httpOnly: true });'), R, middleware)).toEqual({ "cookie-fixed": [`${R}:4`] });
    expect(app(login('(await cookies()).set("admin_auth", token, { httpOnly: true });'), R, middleware)).toEqual({});
    // a mark for the page beside the real one, and a sign-out
    expect(app(login('(await cookies()).set("session_token", token, { httpOnly: true });', '(await cookies()).set("admin_auth", "1");'), R, middleware)).toEqual({});
    expect(app(login('(await cookies()).set("admin_auth", "0", { maxAge: 0 });'), R, middleware)).toEqual({});
  });
  it("a paid service's key in the page, not one a route reads", () => {
    expect(app("export const client = new OpenAI({ apiKey: import.meta.env.VITE_OPENAI_API_KEY, dangerouslyAllowBrowser: true });\n", "src/client.ts")).toEqual({ "model-key-page": ["src/client.ts:1"] });
    expect(app('export const maps = import.meta.env.VITE_GOOGLE_MAPS_KEY;\nexport const on = import.meta.env.VITE_OPENAI_ENABLED === "1";\n', "src/client.ts")).toEqual({});
  });
  it("an old cookie turned back into code, and a copying helper in a file of its own", () => {
    expect(express('const serialize = require("node-serialize");\napp.get("/p", (req, res) => {\n  const p = serialize.unserialize(Buffer.from(req.cookies.profile, "base64").toString());\n  res.send(p.name);\n});\n')).toEqual({ "unserialize-visitor": ["server/index.js:3"] });
    const merge = (skip: string) => ({ "src/merge.js": `export function deepMerge(target, source) {\n  for (const key of Object.keys(source)) {\n    ${skip}\n    if (typeof source[key] === "object") target[key] = deepMerge(target[key] || {}, source[key]);\n    else target[key] = source[key];\n  }\n  return target;\n}\n` });
    const use = 'import { deepMerge } from "../src/merge.js";\napp.post("/settings", (req, res) => {\n  deepMerge(settings, req.body);\n  res.end();\n});\n';
    expect(express(use, "server/index.js", merge(""))).toEqual({ "merge-visitor": ["server/index.js:3"] });
    expect(express(use, "server/index.js", merge('if (key === "__proto__" || key === "constructor") continue;'))).toEqual({});
  });
  it("a paid model behind a helper, in another file, or through an address kept in a name", () => {
    const helper = { "lib/words.ts": 'import OpenAI from "openai";\nconst client = new OpenAI();\nexport async function summarize(text: string) {\n  return client.responses.create({ model: "gpt-4.1", input: text });\n}\n' };
    const route = (first: string) => `import { summarize } from "../../../lib/words";\n${post(first, "const { text } = await req.json();", "await summarize(text);")}`;
    expect(app(route(""), R, helper)).toEqual({ "model-open": [`${R}:5`] });
    expect(app(route('if (!(await auth())) return new Response("", { status: 401 });'), R, helper)).toEqual({});
    const named = (first: string) => `const MODEL_URL = "https://openrouter.ai/api/v1/chat/completions";\napp.post("/look", async (req, res) => {\n  ${first}\n  const r = await fetch(MODEL_URL, { method: "POST", body: JSON.stringify(req.body) });\n  res.json(await r.json());\n});\n`;
    expect(express(named(""))).toEqual({ "model-open": ["server/index.js:4"] });
    expect(express(named("await limiter.consume(req.ip);"))).toEqual({});
    // (Fastify's limit for all routes is registered)
    const limit = (options: string) => ({ "server/limit.js": `import rateLimit from "@fastify/rate-limit";\nexport const limits = (app) => app.register(rateLimit, ${options});\n` });
    expect(express(named(""), undefined, limit("{ max: 100 }"))).toEqual({});
    expect(express(named(""), undefined, limit("{ global: false, max: 100 }"))).toEqual({ "model-open": ["server/index.js:4"] });
    // the visitor's own key is the visitor's own money
    expect(app(post("const { messages, apiKey } = await req.json();", "const openai = new OpenAI({ apiKey });", 'await openai.chat.completions.create({ model: "gpt-4o", messages });'), R)).toEqual({});
  });
  describe("a limit counts for the app it is registered in, and for nothing else", () => {
    const CHAT = "src/routes/chat.js";
    const chat = `import OpenAI from "openai";\nconst openai = new OpenAI();\nexport default async function chat(app) {\n  app.post("/chat", async (request) => {\n    const r = await openai.chat.completions.create({ model: "gpt-4o", messages: request.body.messages });\n    return r.choices[0].message;\n  });\n}\n`;
    const server = (first: string, body: string) => `import Fastify from "fastify";\nimport chat from "./routes/chat.js";\n${first}\nconst app = Fastify();\n${body}\nawait app.register(chat);\nawait app.listen({ port: 3000 });\n`;
    const LIB = 'import rateLimit from "@fastify/rate-limit";';
    const fastify = (first: string, body: string, more: Record<string, string> = {}) => named(logic, { "package.json": manifest("fastify", "openai", "@fastify/rate-limit"), "src/server.js": server(first, body), [CHAT]: chat, ...more });
    const OPEN = { "model-open": [`${CHAT}:5`] };
    const auth = (on: string) => ({ "src/routes/auth.js": `${LIB}\nexport default async function auth(app) {\n  ${on}\n  app.post("/login", async () => ({ ok: true }));\n}\n` });
    it("registered on the server itself, or by a function that puts it there", () => {
      expect(fastify(LIB, "await app.register(rateLimit, { max: 100 });")).toEqual({});
      expect(fastify('import { limits } from "./limits.js";', "await limits(app);", { "src/limits.js": `${LIB}\nexport const limits = (app) => app.register(rateLimit, { max: 100 });\n` })).toEqual({});
      expect(fastify('import limits from "./limits.js";', "await app.register(limits);", { "src/limits.js": `${LIB}\nimport fp from "fastify-plugin";\nexport default fp(async (app) => {\n  await app.register(rateLimit, { max: 100 });\n});\n` })).toEqual({});
      expect(fastify("", "", { [CHAT]: chat.replace("export default async function chat(app) {\n", `${LIB}\nexport default async function chat(app) {\n  await app.register(rateLimit, { max: 5 });\n`) })).toEqual({});
    });
    it("not one in a comment, one that is only brought in, or one another plugin keeps to itself", () => {
      expect(fastify(`// ${LIB}`, "await app.register(cors);\n// await app.register(rateLimit, { max: 100 });")).toEqual(OPEN);
      expect(fastify(LIB, "await app.register(cors);")).toEqual(OPEN);
      expect(fastify('import auth from "./routes/auth.js";', "await app.register(auth);", auth('await app.register(rateLimit, { max: 5, timeWindow: "1 minute" });'))).toEqual(OPEN);
      expect(fastify('import limits from "./limits.js";', "await app.register(limits);", { "src/limits.js": `${LIB}\nexport default async function limits(app) {\n  await app.register(rateLimit, { max: 100 });\n}\n` })).toEqual(OPEN);
    });
    it("not the limit of another app of the same repository", () => {
      const two = (first: string) => ({
        "apps/api/package.json": manifest("fastify", "@fastify/rate-limit"),
        "apps/api/src/server.js": `import Fastify from "fastify";\n${LIB}\nconst app = Fastify();\nawait app.register(rateLimit, { max: 100 });\napp.get("/pears", async () => []);\n`,
        "apps/web/package.json": NEXT,
        "apps/web/app/api/chat/route.js": chatIn(first),
      });
      const chatIn = (first: string) => `import { streamText } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport async function POST(req) {\n  ${first}const { messages } = await req.json();\n  return streamText({ model: openai("gpt-4o"), messages }).toDataStreamResponse();\n}\n`;
      expect(named(logic, two(""))).toEqual({ "model-open": ["apps/web/app/api/chat/route.js:5"] });
      expect(named(logic, two('const { success } = await ratelimit.limit(ip(req));\n  if (!success) return new Response(null, { status: 429 });\n  '))).toEqual({});
    });
    it("the same for Express: the whole app, one address, one router, a comment", () => {
      const main = (use: string) => `const express = require("express");\nconst rateLimit = require("express-rate-limit");\nconst app = express();\nconst limiter = rateLimit({ max: 100 });\n${use}\napp.post("/chat", async (req, res) => {\n  const r = await openai.chat.completions.create({ model: "gpt-4o", messages: req.body.messages });\n  res.json(r);\n});\n`;
      const at = { "model-open": ["server/index.js:7"] };
      expect(express(main("app.use(limiter);"))).toEqual({});
      expect(express(main('app.use("/chat", limiter);'))).toEqual({});
      expect(express(main("// app.use(limiter);"))).toEqual(at);
      expect(express(main('app.use("/login", limiter);'))).toEqual(at);
      expect(express(main(""), undefined, { "server/login.js": 'const router = require("express").Router();\nrouter.use(limiter);\nrouter.post("/login", login);\nmodule.exports = router;\n' })).toEqual(at);
    });
    it("Express: a limit by any other name, and only for the routes that are written after it", () => {
      const main = (name: string, before: string, after = "", from = "") => `const express = require("express");\nconst rateLimit = require("express-rate-limit");\nconst app = express();\n${from || `const ${name} = rateLimit({ max: 100 });`}\n${before}\napp.post("/chat", async (req, res) => {\n  const r = await openai.chat.completions.create({ model: "gpt-4o", messages: req.body.messages });\n  res.json(r);\n});\n${after}\n`;
      const at = { "model-open": ["server/index.js:7"] };
      for (const use of ["app.use(slow);", 'app.use("/chat", slow);', 'app.use(["/chat", "/ask"], slow);']) expect(express(main("slow", use)), use).toEqual({});
      for (const use of ["", "app.use(helmet());", 'app.use("/login", slow);']) expect(express(main("slow", use)), use).toEqual(at);
      expect(express(main("", "app.use(slow);", "", 'const { slow } = require("./limits.js");'))).toEqual({});
      for (const name of ["limiter", "slow"]) expect(express(main(name, "", `app.use(${name});`)), name).toEqual(at);
      expect(express(main("limiter", "app.use(limiter);", 'app.use("/late", limiter);'))).toEqual({});
      // (the function is called after the limit is put down)
      expect(express(main("limiter", "function routes() {", "}\napp.use(limiter);\nroutes();"))).toEqual({});
    });
    it("a route that is left out of the limit has none", () => {
      const out = (set: string) => fastify(LIB, "await app.register(rateLimit, { max: 100 });", { [CHAT]: chat.replace('app.post("/chat", ', `app.post("/chat", ${set}`) });
      expect(out("{ config: { rateLimit: false } }, ")).toEqual(OPEN);
      expect(out("{ config: { rateLimit: { max: 5 } } }, ")).toEqual({});
    });
    it("and a sign-in that stands in front is one that is run: not in a comment, not the limit of the sign-in, not the sign-in's own routes", () => {
      const main = (use: string) => ({ "server/index.js": `import express from "express";\nimport chat from "./chat.js";\nimport auth from "./auth.js";\nconst app = express();\n${use}\napp.use("/chat", chat);\napp.listen(3000);\n`, "server/chat.js": 'import { Router } from "express";\nconst router = Router();\nrouter.post("/", async (req, res) => {\n  const r = await openai.chat.completions.create({ model: "gpt-4o", messages: req.body.messages });\n  res.json(r);\n});\nexport default router;\n' });
      const holes = (use: string) => named(logic, { "package.json": EXPRESS, ...main(use) });
      const at = { "model-open": ["server/chat.js:4"] };
      expect(holes("app.use(requireAuth);")).toEqual({});
      for (const use of ["// app.use(requireAuth);", 'app.use("/auth", auth);']) expect(holes(use), use).toEqual(at);
      const own = (use: string) => express(`const app = require("express")();\n${use}\napp.post("/chat", async (req, res) => {\n  const r = await openai.chat.completions.create({ model: "gpt-4o", messages: req.body.messages });\n  res.json(r);\n});\n`);
      expect(own("app.use(requireAuth);")).toEqual({});
      expect(own('app.use("/login", authLimiter);')).toEqual({ "model-open": ["server/index.js:4"] });
    });
  });
  it("a Supabase function only when its own check of the key is off", () => {
    const f = "supabase/functions/chat/index.ts";
    const chat = 'serve(async (req) => {\n  const { messages } = await req.json();\n  const r = await fetch("https://api.openai.com/v1/chat/completions", { method: "POST", body: JSON.stringify({ messages }) });\n  return new Response(r.body);\n});\n';
    expect(app(chat, f, { "supabase/config.toml": "[functions.chat]\nverify_jwt = false\n" })).toEqual({ "model-open": [`${f}:3`] });
    expect(app(chat, f, { "supabase/config.toml": "[functions.chat]\nverify_jwt = true\n" })).toEqual({});
    expect(app(chat, f)).toEqual({});
  });
  it("a gate in front counts for the addresses it covers, not for the others", () => {
    const ask = post("const { text } = await req.json();", 'await openai.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: text }] });');
    const front = (paths: string) => ({ "middleware.ts": `export async function middleware(req) {\n  if (!(await getToken({ req }))) return NextResponse.redirect("/login");\n}\nexport const config = { matcher: [${paths}] };\n` });
    expect(app(ask, R, front('"/api/:path*"'))).toEqual({});
    expect(app(ask, R, front('"/((?!_next).*)"'))).toEqual({});
    expect(app(ask, R, front('"/dashboard/:path*"'))).toEqual({ "model-open": [`${R}:3`] });
    const routes = (gate: string) => ({ "server/index.js": `const app = require("express")();\n${gate}\napp.use("/api", require("./routes/ask"));\n` });
    const router = 'const router = require("express").Router();\nrouter.post("/ask", async (req, res) => {\n  res.json(await openai.chat.completions.create({ model: "gpt-4o", messages: req.body.messages }));\n});\nmodule.exports = router;\n';
    expect(express(router, "server/routes/ask.js", routes("app.use(requireAuth);"))).toEqual({});
    expect(express(router, "server/routes/ask.js", routes("app.use(cors());"))).toEqual({ "model-open": ["server/routes/ask.js:3"] });
  });
  it("SvelteKit's form actions are server actions too", () => {
    const f = "src/routes/posts/+page.server.ts";
    const actions = (first: string) => `import { lucia } from "lucia";\nexport const actions = {\n  delete: async ({ request, locals }) => {\n    ${first}\n    const data = await request.formData();\n    await prisma.post.delete({ where: { id: data.get("id") } });\n  },\n};\n`;
    expect(app(actions(""), f)).toEqual({ "action-open": [`${f}:6`] });
    expect(app(actions("if (!locals.user) return fail(401);"), f)).toEqual({});
  });
  it("a public page found by a person's id, and a server only this machine reaches, are left alone", () => {
    expect(app('export async function GET(req: Request) {\n  const userId = new URL(req.url).searchParams.get("userId");\n  return Response.json(await prisma.profile.findUnique({ where: { userId }, select: { name: true } }));\n}\n', R)).toEqual({});
    const server = (host: string) => `http.createServer((req, res) => {\n  try { answer(req, res); } catch (err) { res.end(String(err.stack)); }\n}).listen(8080${host});\n`;
    expect(app(server(""), "server/main.mjs")).toEqual({ "stack-shown": ["server/main.mjs:2"] });
    expect(app(server(', "127.0.0.1"'), "server/main.mjs")).toEqual({});
  });
});

describe("genclass cyber: what a trial with unseen files turned up", () => {
  const SHOP = "lib/shop.ts";
  const PRISMA_USER = { "prisma/schema.prisma": "model User {\n  id String @id\n  email String\n  role String\n}\n" };
  const from = (names: string, ...body: string[]) => lines(`import { ${names} } from "@/lib/shop";`, "export async function POST(req: Request) {", ...body, "  return Response.json({ ok: true });", "}");
  it("a price handed to the app's own function, not one that function looks up or the route compares", () => {
    const pay = (amount: string) => ({ [SHOP]: lines('import Stripe from "stripe";', "const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);", `export const checkout = async (id: string, price: number) => stripe.paymentIntents.create({ amount: ${amount}, currency: "usd" });`) });
    const route = from("checkout", "  const { id, price } = await req.json();", "  await checkout(id, price);");
    expect(app(route, ROUTE, pay("price * 100"))).toEqual({ "price-visitor": [`${ROUTE}:4`] });
    expect(app(route, ROUTE, pay("PRICES[id]"))).toEqual({});
    expect(app(route.replace("  await checkout", "  if (price !== (await priceOf(id))) return new Response(null, { status: 409 });\n  await checkout"), ROUTE, pay("price * 100"))).toEqual({});
  });
  it("a function called checkout does not check the price, one that compares it does", () => {
    const action = (line: string) => lines('"use server";', 'import { stripe } from "@/lib/stripe";', "export async function checkout(cart: { title: string; price: number }) {", `  ${line}`, '  return stripe.paymentIntents.create({ amount: Math.round(cart.price * 100), currency: "usd" });', "}");
    expect(app(action(""), "src/app/actions/pay.ts")).toEqual({ "price-visitor": ["src/app/actions/pay.ts:5"] });
    expect(app(action("await checkPrice(cart.title, cart.price);"), "src/app/actions/pay.ts")).toEqual({});
  });
  it("a price put in the shop's own list charges nobody, one sold in the same breath does", () => {
    const text = (sell: string) => lines('import { stripe } from "@/lib/stripe";', "export async function POST(req: Request) {", "  const { name, price } = await req.json();", '  const cost = await stripe.prices.create({ product: name, unit_amount: price * 100, currency: "usd" });', `  ${sell}`, "}");
    expect(app(text("await prisma.product.create({ data: { name, stripePriceId: cost.id } });"))).toEqual({});
    expect(app(text('await stripe.checkout.sessions.create({ mode: "payment", line_items: [{ price: cost.id, quantity: 1 }] });'))).toEqual({ "price-visitor": [`${ROUTE}:4`] });
  });
  it("a whole body handed to a function that saves it, not to one that picks its fields, nor after a schema", () => {
    const save = (data: string) => ({ ...PRISMA_USER, [SHOP]: `import { prisma } from "./prisma";\nexport const addUser = (data: any) => prisma.user.create({ data: ${data} });\n` });
    const route = from("addUser", "  await addUser(await req.json());");
    expect(app(route, ROUTE, save("data"))).toEqual({ "body-saved-user": [`${ROUTE}:3`] });
    expect(app(route, ROUTE, save('{ email: data.email, role: "user" }'))).toEqual({});
    expect(app(route.replace("await req.json()", "NewUser.parse(await req.json())"), ROUTE, save("data"))).toEqual({});
    const fastify = (options: string) => express(`import { prisma } from "./db";\nexport default async function (app) {\n  app.post("/users", ${options}async (request, reply) => {\n    await prisma.user.create({ data: request.body });\n    return reply.code(201).send({});\n  });\n}\n`, "src/users.ts", PRISMA_USER);
    expect(fastify("")).toEqual({ "body-saved-user": ["src/users.ts:4"] });
    expect(fastify("{ schema: { body: NewUser } }, ")).toEqual({});
  });
  it("TypeORM: the body copied onto an account and saved, not the fields picked from it", () => {
    const more = { "src/entity/User.ts": 'import { Column, Entity } from "typeorm";\n@Entity()\nexport class User {\n  @Column() email: string;\n  @Column({ default: "user" }) role: string;\n}\n' };
    const me = (from: string) => express(`const users = AppDataSource.getRepository(User);\nexport async function updateMe(req, res) {\n  const user = await users.findOneByOrFail({ id: req.user.id });\n  Object.assign(user, ${from});\n  await users.save(user);\n  res.json({ ok: true });\n}\n`, "src/me.ts", more);
    expect(me("req.body")["body-saved-user"]).toHaveLength(1);
    expect(me("{ email: req.body.email }")).toEqual({});
  });
  it("a person named by a header the browser can write, not one the app's own middleware sets", () => {
    const route = 'export async function GET(req: Request) {\n  const userId = req.headers.get("x-user-id");\n  return Response.json(await prisma.note.findMany({ where: { userId } }));\n}\n';
    expect(app(route)).toEqual({ "user-id-visitor": [`${ROUTE}:3`] });
    expect(app(route, ROUTE, { "middleware.ts": 'export async function middleware(req) {\n  const headers = new Headers(req.headers);\n  headers.set("x-user-id", await readUser(req));\n  return NextResponse.next({ request: { headers } });\n}\n' })).toEqual({});
  });
  it("Supabase's own sign-in counts as a sign-in; without one in the app nothing is said", () => {
    const f = "src/app/api/profile/route.ts";
    const files = { "package.json": manifest("next", "@supabase/supabase-js"), [f]: 'const admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);\nexport async function PUT(req: Request) {\n  const { user_id, name } = await req.json();\n  await admin.from("profiles").update({ name }).eq("user_id", user_id);\n  return Response.json({ ok: true });\n}\n' };
    expect(named(logic, { ...files, "src/login.tsx": "export const enter = (email, password) => supabase.auth.signInWithPassword({ email, password });\n" })).toEqual({ "user-id-visitor": [`${f}:4`] });
    expect(named(logic, files)).toEqual({});
  });
  it("an admin folder is no check, a guard, a middleware or a guest's own cookie is", () => {
    const f = "src/app/admin/orders/actions.ts";
    const ship = (first: string, where = "id") => `"use server";\nexport async function ship(id: string) {\n  ${first}\n  await prisma.order.update({ where: { ${where} }, data: { status: "shipped" } });\n}\n`;
    expect(app(ship(""), f)).toEqual({ "action-open": [`${f}:4`] });
    expect(app(ship("await requireAdmin();"), f)).toEqual({});
    expect(app(ship(""), f, { "middleware.ts": 'export async function middleware(req) {\n  if (!(await getToken({ req }))) return NextResponse.redirect("/login");\n}\nexport const config = { matcher: ["/admin/:path*"] };\n' })).toEqual({});
    expect(app(ship('const basketId = (await cookies()).get("basket")?.value;', "id, basketId"), "src/app/actions.ts")).toEqual({});
  });
  it("a gate for one address leaves the others open", () => {
    const server = (gate: string) => express(`const app = require("express")();\n${gate}\napp.post("/ask", async (req, res) => {\n  res.json(await openai.chat.completions.create({ model: "gpt-4o", messages: req.body.messages }));\n});\n`);
    expect(server('app.use("/admin", requireAuth);')).toEqual({ "model-open": ["server/index.js:4"] });
    expect(server("app.use(\n  requireAuth,\n);")).toEqual({});
  });
  it("the older way to call a model, and a tool only its own machine reaches", () => {
    const server = (host: string) => express(`app.post("/ask", async (req, res) => {\n  res.json(await openai.createChatCompletion({ model: "gpt-3.5-turbo", messages: req.body.messages }));\n});\napp.listen(3000${host});\n`);
    expect(server("")).toEqual({ "model-open": ["server/index.js:2"] });
    expect(server(', "127.0.0.1"')).toEqual({});
  });
  it("a password beside the code that reads it, not a word for a screen, dots in a field or a made-up person", () => {
    const f = "src/Gate.tsx";
    const gate = (word: string, name = "ADMIN_PASSWORD", left = "value") => app(`const ${name} = "${word}";\nexport const open = (${left}: string) => ${left} === ${name};\n`, f);
    expect(gate("wedding-2026")).toEqual({ "password-code": [`${f}:2`] });
    expect(gate("wedding-2026", "correctPassword", "typed")).toEqual({ "password-code": [`${f}:2`] });
    expect(gate("reset-password", "RESET_PASSWORD", "screen")).toEqual({});
    expect(gate("password", "PASSWORD", "providerId")).toEqual({});
    expect(app('export const kept = (password: string) => password === "********";\n', f)).toEqual({});
    expect(app('export const login = http.post("/login", ({ password }) => password === "hunter22");\n', "src/mocks/handlers.ts")).toEqual({});
  });
  it("a helper that hashes a password fast, not one that hashes a token", () => {
    const hash = (name: string) => app(`import { createHash } from "node:crypto";\nexport function ${name}(plain: string) {\n  return createHash("sha256").update(plain).digest("hex");\n}\n`, "src/lib/hash.ts");
    expect(hash("hashPassword")).toEqual({ "password-fast-hash": ["src/lib/hash.ts:3"] });
    expect(hash("hashToken")).toEqual({});
    expect(hash("hashPasswordResetToken")).toEqual({});
  });
  it("a code deep in the answer, not an empty one", () => {
    const start = (code: string) => express(`exports.start = async (req, res) => {\n  const code = crypto.randomInt(100000, 999999);\n  await sendSms(req.body.phone, \`Your code is \${code}\`);\n  res.json({ ok: true, data: { meta: { verificationCode: ${code} } } });\n};\n`, "controllers/verify.js")["code-returned"];
    expect(start("code")).toEqual(["controllers/verify.js:4"]);
    expect(start("null")).toBeUndefined();
  });
  it("an upload's own name in a folder the site serves, not in one it keeps to itself", () => {
    const up = (more: string) => express(`app.post("/upload", { preHandler: app.authenticate }, async (req) => {\n  const data = await req.file();\n  await pipeline(data.file, createWriteStream(\`./uploads/\${data.filename}\`));\n  return { ok: true };\n});\n${more}\n`, "src/upload.js");
    expect(up('app.use("/uploads", express.static("uploads"));')).toEqual({ "upload-own-name": ["src/upload.js:3"] });
    expect(up("")).toEqual({});
  });
  it("a copying helper that leaves some keys out is not named", () => {
    const merge = (test: string) => app(`export function merge(target, source) {\n  for (const key in source) {\n    ${test}\n    if (typeof source[key] === "object") target[key] = merge(target[key] ?? {}, source[key]);\n    else target[key] = source[key];\n  }\n  return target;\n}\nexport async function PUT(req: Request) {\n  return Response.json(merge({}, await req.json()));\n}\n`);
    expect(Object.keys(merge(""))).toHaveLength(1);
    expect(merge("if (BLOCKED.includes(key)) continue;")).toEqual({});
  });
  it("one very long line, and twenty thousand brackets, are read in no time", () => {
    const route = (x: string) => `import { db } from "@/lib/db";\nexport async function POST(req: Request) {\n  const body = await req.json();\n  await db.user.update({ where: { id: body.id }, data: body });\n  ${x}\n}\n`;
    const long = (part: string) => part.repeat(Math.ceil(400_000 / part.length));
    const files = Object.fromEntries([`x = ${long("req.body.user.")}a`, long("f(a, req.body.x); "), long('cookies().set("a", "1"); '), `x = ${"(".repeat(20_000)}1${")".repeat(20_000)}`, `x = ${"{a:".repeat(20_000)}1${"}".repeat(20_000)}`].map((x, i) => [`src/app/api/x${i}/route.ts`, route(x)]));
    const repo = repoOf({ "package.json": NEXT, ...files });
    const before = process.cpuUsage();
    logic.holes(repo);
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(12_000);
  });
});

describe("genclass cyber: the words of these rules", () => {
  it("are short, plain and complete", () => {
    for (const [id, r] of Object.entries(logic.RULES)) {
      expect(r.title.length, id).toBeLessThan(80);
      expect(r.cwe.length, id).toBeGreaterThan(0);
      expect(`${r.title} ${r.why} ${r.fix}`, id).not.toMatch(/—|–|\bAI\b/);
      expect(r.why && r.fix, id).toBeTruthy();
    }
  });
});
