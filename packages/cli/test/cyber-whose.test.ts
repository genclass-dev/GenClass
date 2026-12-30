// The rules of src/cyber/whose.mjs: who may do it, and to whose record. Every rule has the hole and its safe twin, in
// the shapes the common frameworks and database libraries give them.
import { describe, expect, it } from "vitest";
import { holes, RULES } from "../src/cyber/whose.mjs";
import { named, repoOf } from "./cyber-repo.js";

const pack = { holes } as { holes: (repo: unknown) => Map<string, { file: string; line: number }[]> };
const find = (files: Record<string, string>) => named(pack, files);
const rules = (files: Record<string, string>) => Object.keys(find(files)).sort();

const PRISMA = `model User {
  id           String  @id
  email        String  @unique
  name         String?
  passwordHash String
  role         String  @default("user")
  orders       Order[]
  posts        Post[]
}
model Order {
  id         String @id
  userId     String
  user       User   @relation(fields: [userId], references: [id])
  totalCents Int
  address    String
  status     String
}
model Post {
  id        String  @id
  authorId  String
  author    User    @relation(fields: [authorId], references: [id])
  title     String
  published Boolean
}
`;
const DB = 'import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n';
const AUTH = 'import { getServerSession } from "next-auth";\nexport async function requireUser() {\n  const session = await getServerSession();\n  if (!session?.user) throw new Error("401");\n  return session.user;\n}\nexport async function requireAdmin() {\n  const user = await requireUser();\n  if (user.role !== "admin") throw new Error("403");\n  return user;\n}\n';
const LIST = 'import { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\nexport async function GET() {\n  const user = await requireUser();\n  return Response.json(await prisma.order.findMany({ where: { userId: user.id }, select: { id: true } }));\n}\n';
const next = (files: Record<string, string>) => ({ "prisma/schema.prisma": PRISMA, "lib/db.ts": DB, "lib/auth.ts": AUTH, "app/api/orders/route.ts": LIST, ...files });
const orderRoute = (body: string, head = "") => next({ "app/api/orders/[id]/route.ts": `import { prisma } from "@/lib/db";\nimport { requireUser, requireAdmin } from "@/lib/auth";\n${head}export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {\n${body}\n}\n` });

const SQL = `CREATE TABLE users (id serial PRIMARY KEY, email text, name text, password_hash text, role text, company_id integer REFERENCES companies (id));
CREATE TABLE invoices (id serial PRIMARY KEY, user_id integer REFERENCES users (id), company_id integer, amount_cents integer, notes text);
CREATE TABLE companies (id serial PRIMARY KEY, name text);
`;

describe("record-anyone: a record found only by the id in the request", () => {
  const read = "  const { id } = await params;\n  const order = await prisma.order.findUnique({ where: { id } });\n  return Response.json({ order });";
  it("names a lookup that never looks at who is asking", () => {
    expect(find(orderRoute(`  const user = await requireUser();\n${read}`))).toEqual({ "record-anyone": ["app/api/orders/[id]/route.ts:6"] });
  });
  it.each([
    ["the owner in the lookup", "  const user = await requireUser();\n  const { id } = await params;\n  const order = await prisma.order.findFirst({ where: { id, userId: user.id } });\n  return Response.json({ order });"],
    ["the owner compared after it", `  const user = await requireUser();\n${read.replace("  return", "  if (order?.userId !== user.id) return new Response(null, { status: 404 });\n  return")}`],
    ["the owner compared in a function of the project", `  const user = await requireUser();\n${read.replace("  return", "  assertOwner(order, user);\n  return")}`],
    ["a role asked for first", `  await requireAdmin();\n${read}`],
    ["a check that is given the id", `  const { id } = await params;\n  await requireOrderAccess(id);\n${read.split("\n").slice(1).join("\n")}`],
    ["nobody known at all, another set's rule", read],
  ])("stays quiet for %s", (_, body) => {
    expect(rules(orderRoute(body))).toEqual([]);
  });
  it("stays quiet for a table anybody may read, and for one the project never ties to a person", () => {
    expect(rules(next({ "app/api/posts/[id]/route.ts": 'import { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\nexport async function GET(req, { params }) {\n  await requireUser();\n  return Response.json(await prisma.post.findUnique({ where: { id: params.id }, select: { id: true, title: true } }));\n}\n' }))).toEqual([]);
    const files = orderRoute(`  await requireUser();\n${read}`);
    delete (files as Record<string, string>)["app/api/orders/route.ts"];
    expect(rules(files)).toEqual([]);
  });
  it("follows the id into the project's own functions, and names the lookup there with where the id came in", () => {
    const service = (where: string) => ({ "schema.sql": SQL, "src/db.js": 'import pg from "pg";\nexport const pool = new pg.Pool();\n', "src/services/invoices.js": `import { pool } from "../db.js";\nexport async function listInvoices(userId) {\n  const { rows } = await pool.query("SELECT id FROM invoices WHERE user_id = $1", [userId]);\n  return rows;\n}\nexport async function getInvoice(id, userId) {\n  const { rows } = await pool.query("SELECT * FROM invoices WHERE ${where}", [${where.includes("user_id") ? "id, userId" : "id"}]);\n  return rows[0];\n}\n` });
    const route = (call: string) => ({ "src/routes/invoices.js": `import { Router } from "express";\nimport { requireAuth } from "../auth.js";\nimport { getInvoice, listInvoices } from "../services/invoices.js";\nconst router = Router();\nrouter.use(requireAuth);\nrouter.get("/", async (req, res) => res.json(await listInvoices(req.user.id)));\nrouter.get("/:id", async (req, res) => {\n  const invoice = await ${call};\n  if (!invoice) return res.status(404).end();\n  res.json(invoice);\n});\nexport default router;\n` });
    const bad = pack.holes(repoOf({ ...service("id = $1"), ...route("getInvoice(req.params.id)") }));
    expect([...bad].map(([id, l]) => [id, l.map((p) => [p.file, p.line, (p as { from?: string }).from])])).toEqual([["record-anyone", [["src/services/invoices.js", 7, "src/routes/invoices.js:7"]]]]);
    expect(rules({ ...service("id = $1 AND user_id = $2"), ...route("getInvoice(req.params.id, req.user.id)") })).toEqual([]);
  });
  it("takes Express's router.param for the check, as it runs in front of every address with the id", () => {
    const files = (param: string) => ({ "schema.sql": SQL, "src/invoices.js": `const router = Router();\nrouter.use(requireAuth);\n${param}\nrouter.get("/", async (req, res) => res.json((await pool.query("SELECT id FROM invoices WHERE user_id = $1", [req.user.id])).rows));\nrouter.delete("/:id", async (req, res) => {\n  await pool.query("DELETE FROM invoices WHERE id = $1", [req.params.id]);\n  res.end();\n});\n` });
    expect(find(files(""))).toEqual({ "record-anyone-change": ["src/invoices.js:6"] });
    expect(rules(files('router.param("id", async (req, res, next, id) => next((await isMine(id, req.user)) ? undefined : new Error("404")));'))).toEqual([]);
  });
  it("keeps a company's records from the staff of another one", () => {
    const files = (where: string, args: string) => ({ "schema.sql": SQL, "src/app.js": `import express from "express";\nimport { sql } from "./db.js";\nconst app = express();\napp.get("/staff/invoices", requireStaff, async (req, res) => {\n  res.json(await sql\`SELECT id FROM invoices WHERE company_id = \${req.user.companyId}\`);\n});\napp.get("/staff/invoices/:id", requireStaff, async (req, res) => {\n  const [invoice] = await sql\`SELECT amount_cents, notes FROM invoices WHERE id = \${${args}}${where}\`;\n  res.json(invoice);\n});\nfunction requireStaff(req, res, next) {\n  if (req.user?.role !== "staff") return res.status(403).end();\n  next();\n}\n`, "src/db.js": "export const sql = 1;\n" });
    expect(find(files("", "req.params.id"))).toEqual({ "record-anyone": ["src/app.js:8"] });
    expect(rules(files(" AND company_id = ${req.user.companyId}", "req.params.id"))).toEqual([]);
  });
  it.each([
    ["Drizzle", { "db/schema.ts": 'import { pgTable, text, integer } from "drizzle-orm/pg-core";\nexport const users = pgTable("users", { id: text("id"), email: text("email"), password: text("password") });\nexport const invoices = pgTable("invoices", { id: text("id"), userId: text("user_id").references(() => users.id), amount: integer("amount") });\n' }, "await db.select().from(invoices).where(eq(invoices.id, id))", "await db.select().from(invoices).where(and(eq(invoices.id, id), eq(invoices.userId, user.id)))", "db.select().from(invoices).where(eq(invoices.userId, user.id))"],
    ["Drizzle's queries", { "db/schema.ts": 'import { pgTable, text, integer } from "drizzle-orm/pg-core";\nexport const invoices = pgTable("invoices", { id: text("id"), userId: text("user_id"), amount: integer("amount") });\n' }, "await db.query.invoices.findFirst({ where: eq(invoices.id, id) })", "await db.query.invoices.findFirst({ where: and(eq(invoices.id, id), eq(invoices.userId, user.id)) })", "db.query.invoices.findMany({ where: eq(invoices.userId, user.id) })"],
    ["Mongoose", { "models/invoice.ts": 'import mongoose from "mongoose";\nconst schema = new mongoose.Schema({ user: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, amount: Number });\nexport const Invoice = mongoose.model("Invoice", schema);\n' }, "await Invoice.findById(id)", "await Invoice.findOne({ _id: id, user: user.id })", "Invoice.find({ user: user.id })"],
    ["Knex", { "migrations/1_init.ts": 'export async function up(knex) {\n  await knex.schema.createTable("invoices", (t) => {\n    t.increments("id");\n    t.integer("user_id").references("id").inTable("users");\n    t.integer("amount_cents");\n  });\n}\n' }, 'await db("invoices").where({ id }).first()', 'await db("invoices").where({ id, user_id: user.id }).first()', 'db("invoices").where({ user_id: user.id })'],
    ["Kysely", { "schema.sql": SQL }, 'await db.selectFrom("invoices").selectAll().where("id", "=", id).executeTakeFirst()', 'await db.selectFrom("invoices").selectAll().where("id", "=", id).where("user_id", "=", user.id).executeTakeFirst()', 'db.selectFrom("invoices").selectAll().where("user_id", "=", user.id).execute()'],
    ["Sequelize", { "models/invoice.ts": 'export const Invoice = sequelize.define("Invoice", { id: DataTypes.INTEGER, userId: DataTypes.INTEGER, amount: DataTypes.INTEGER });\n' }, "await Invoice.findByPk(id)", "await Invoice.findOne({ where: { id, userId: user.id } })", "Invoice.findAll({ where: { userId: user.id } })"],
  ])("reads %s", (_, schema, bad, good, list) => {
    const files = (lookup: string) => ({ ...schema, "lib/auth.ts": AUTH, "app/api/invoices/route.ts": `import { db, invoices, Invoice } from "@/db";\nimport { requireUser } from "@/lib/auth";\nexport async function GET() {\n  const user = await requireUser();\n  return Response.json(await ${list});\n}\n`, "app/api/invoices/[id]/route.ts": `import { db, invoices, Invoice } from "@/db";\nimport { requireUser } from "@/lib/auth";\nexport async function GET(req, { params }) {\n  const user = await requireUser();\n  const { id } = await params;\n  const found = ${lookup};\n  return Response.json(found);\n}\n` });
    expect(find(files(bad))).toEqual({ "record-anyone": ["app/api/invoices/[id]/route.ts:6"] });
    expect(rules(files(good))).toEqual([]);
  });
  it("reads controllers kept under a wrapper, behind router.route(...), and a record that is found, changed and saved", () => {
    const files = (check: string) => ({
      "models/orderModel.js": 'import mongoose from "mongoose";\nconst orderSchema = mongoose.Schema({ user: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, totalPrice: Number, isPaid: Boolean });\nconst Order = mongoose.model("Order", orderSchema);\nexport default Order;\n',
      "middleware/auth.js": 'export const protect = asyncHandler(async (req, res, next) => {\n  if (!req.cookies.jwt) { res.status(401); throw new Error("Not signed in"); }\n  req.user = await User.findById(jwt.verify(req.cookies.jwt, process.env.JWT_SECRET).userId);\n  next();\n});\n',
      "routes/orderRoutes.js": 'import express from "express";\nimport { getMine, getOne, pay } from "../controllers/orders.js";\nimport { protect } from "../middleware/auth.js";\nconst router = express.Router();\nrouter.route("/mine").get(protect, getMine);\nrouter.route("/:id").get(protect, getOne).put(protect, pay);\nexport default router;\n',
      "controllers/orders.js": `import asyncHandler from "../middleware/asyncHandler.js";\nimport Order from "../models/orderModel.js";\nconst getMine = asyncHandler(async (req, res) => {\n  res.json(await Order.find({ user: req.user._id }));\n});\nconst getOne = asyncHandler(async (req, res) => {\n  const order = await Order.findById(req.params.id);\n${check}  res.json(order);\n});\nconst pay = asyncHandler(async (req, res) => {\n  const order = await Order.findById(req.params.id);\n${check}  order.isPaid = true;\n  res.json(await order.save());\n});\nexport { getMine, getOne, pay };\n`,
    });
    expect(find(files(""))).toEqual({ "record-anyone": ["controllers/orders.js:7"], "record-anyone-change": ["controllers/orders.js:11"] });
    expect(rules(files("  if (!order.user.equals(req.user._id)) return res.status(404).end();\n"))).toEqual([]);
  });
  it("reads a Nest controller, its service and its repository", () => {
    const files = (call: string, where: string) => ({
      "src/invoice.entity.ts": '@Entity()\nexport class Invoice {\n  @PrimaryColumn() id: string;\n  @Column() userId: string;\n  @Column() amount: number;\n}\n',
      "src/invoices.service.ts": `import { Invoice } from "./invoice.entity";\n@Injectable()\nexport class InvoicesService {\n  constructor(@InjectRepository(Invoice) private readonly invoices: Repository<Invoice>) {}\n  mine(userId: string) {\n    return this.invoices.find({ where: { userId } });\n  }\n  findOne(id: string, userId?: string) {\n    return this.invoices.findOne({ where: ${where} });\n  }\n}\n`,
      "src/invoices.controller.ts": `import { InvoicesService } from "./invoices.service";\n@Controller("invoices")\n@UseGuards(JwtAuthGuard)\nexport class InvoicesController {\n  constructor(private readonly service: InvoicesService) {}\n  @Get()\n  list(@Req() req) {\n    return this.service.mine(req.user.id);\n  }\n  @Get(":id")\n  one(@Param("id") id: string, @Req() req) {\n    return ${call};\n  }\n}\n`,
    });
    expect(find(files("this.service.findOne(id)", "{ id }"))).toEqual({ "record-anyone": ["src/invoices.service.ts:9"] });
    expect(rules(files("this.service.findOne(id, req.user.id)", "{ id, userId }"))).toEqual([]);
    const guarded = files("this.service.findOne(id)", "{ id }");
    guarded["src/invoices.controller.ts"] = guarded["src/invoices.controller.ts"].replace('@Get(":id")', '@UseGuards(InvoiceOwnerGuard)\n  @Get(":id")');
    expect(rules(guarded)).toEqual([]);
  });
});

describe("record-anyone-change: a record changed or deleted by the id alone", () => {
  const action = (body: string) => next({ "app/orders/actions.ts": `"use server";\nimport { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\nexport async function cancelOrder(orderId: string) {\n${body}\n}\n` });
  it("names it in a server action, a route and a procedure", () => {
    expect(find(action('  const user = await requireUser();\n  await prisma.order.update({ where: { id: orderId }, data: { status: "cancelled", cancelledBy: user.id } });'))).toEqual({ "record-anyone-change": ["app/orders/actions.ts:6"] });
    // (a signed message from another server: its sender owns no order)
    expect(rules(action('  const user = await requireUser();\n  if (!timingSafeEqual(ours, theirs)) throw new Error("no");\n  await prisma.order.update({ where: { id: orderId }, data: { status: "cancelled", cancelledBy: user.id } });'))).toEqual([]);
    expect(find(next({ "server/orders.ts": 'import { prisma } from "@/lib/db";\nexport const orderRouter = router({\n  remove: protectedProcedure.input(z.object({ id: z.string() })).mutation(async ({ input }) => {\n    await prisma.order.delete({ where: { id: input.id } });\n  }),\n});\n' }))).toEqual({ "record-anyone-change": ["server/orders.ts:4"] });
    expect(find({ "schema.sql": SQL, "src/app.js": 'app.get("/invoices", requireLogin, async (req, res) => {\n  res.json((await pool.query("SELECT id FROM invoices WHERE user_id = $1", [req.user.id])).rows);\n});\napp.delete("/invoices/:id", requireLogin, async (req, res) => {\n  await pool.query("DELETE FROM invoices WHERE id = $1", [req.params.id]);\n  res.status(204).end();\n});\n' })).toEqual({ "record-anyone-change": ["src/app.js:5"] });
  });
  it.each([
    ["the owner is in the same query", "  const user = await requireUser();\n  await prisma.order.updateMany({ where: { id: orderId, userId: user.id }, data: { status: \"x\" } });"],
    ["the record was found by its owner first", "  const user = await requireUser();\n  const order = await prisma.order.findFirst({ where: { id: orderId, userId: user.id } });\n  if (!order) return;\n  await prisma.order.delete({ where: { id: orderId } });"],
    ["the project's own check is asked", "  const user = await requireUser();\n  if (!(await canEdit(user, orderId))) return;\n  await prisma.order.delete({ where: { id: orderId } });"],
  ])("stays quiet when %s", (_, body) => {
    expect(rules(action(body))).toEqual([]);
  });
  it("stays quiet when the database keeps people apart by itself", () => {
    const files = action("  await requireUser();\n  await prisma.order.delete({ where: { id: orderId } });");
    expect(rules({ ...files, "migrations/2.sql": "ALTER TABLE orders ENABLE ROW LEVEL SECURITY;\n" })).toEqual([]);
  });
});

describe("record-anyone-change: a comparison that says nothing of whose record it is", () => {
  const no = "return res.sendStatus(403);";
  const app = (check: string) => ({ "schema.sql": SQL, "src/app.js": `import { createHmac, timingSafeEqual } from "node:crypto";\napp.get("/invoices", requireLogin, async (req, res) => {\n  res.json((await pool.query("SELECT id FROM invoices WHERE user_id = $1", [req.user.id])).rows);\n});\napp.delete("/invoices/:id", requireLogin, async (req, res) => {\n${check}\n  await pool.query("DELETE FROM invoices WHERE id = $1", [req.params.id]);\n  res.status(204).end();\n});\n` });
  it.each([
    ["the token of a form", `if (!timingSafeEqual(Buffer.from(req.get("x-csrf-token") ?? ""), Buffer.from(req.cookies.csrf))) ${no}`],
    ["the token of a form under other names", `const sent = Buffer.from(req.get("x-form-token") ?? "");\n  const held = Buffer.from(req.cookies.form_token);\n  if (!timingSafeEqual(sent, held)) ${no}`],
    ["a signature that is only written down", 'const good = timingSafeEqual(Buffer.from(req.get("x-signature") ?? ""), ours);\n  console.log(good);'],
    ["a name signed on a document", `if (!validateSignature(req.body.signature)) ${no}`],
    ["the same, taken out of the body", `const { signature } = req.body;\n  if (!validateSignature(signature)) ${no}`],
    ["a webhook's own id", `if (!checkWebhook(req.params.id)) ${no}`],
  ])("names the record that anyone can delete, beside %s", (_, check) => {
    expect(rules(app(check))).toEqual(["record-anyone-change"]);
  });
  it.each([
    ["a digest with the app's secret", `const ours = createHmac("sha256", process.env.HOOK_SECRET).update(req.rawBody).digest();\n  if (!timingSafeEqual(ours, Buffer.from(req.get("x-signature") ?? "", "hex"))) ${no}`],
    ["a key of the app's own", `if (!timingSafeEqual(Buffer.from(req.get("x-internal-key") ?? ""), Buffer.from(process.env.INTERNAL_KEY))) ${no}`],
    ["the whole request, given to a check of its signature", `if (!verifySignature(req)) ${no}`],
    ["the raw body and its signature", `if (!verifyWebhookSignature(req.rawBody, req.get("x-signature"))) ${no}`],
    ["a library that throws by itself", 'const event = stripe.webhooks.constructEvent(req.rawBody, req.get("stripe-signature"), HOOK_SECRET);'],
    ["the id and its signature, given to a library", `if (!verifySignature(req.params.id, req.query.sig)) ${no}`],
  ])("stays quiet when another server signed it: %s", (_, check) => {
    expect(rules(app(check))).toEqual([]);
  });
  it("stays quiet when the app signed the id itself, with the check in the file or imported", () => {
    const seal = (word: string) => `${word}const sign = (id) => createHmac("sha256", process.env.LINK_SECRET).update(id).digest("hex");\n${word}function verifySignature(id, sig) {\n  const ours = Buffer.from(sign(id));\n  const theirs = Buffer.from(String(sig ?? ""));\n  return ours.length === theirs.length && timingSafeEqual(ours, theirs);\n}\n`;
    const checks = [`if (!verifySignature(req.params.id, req.query.sig)) ${no}`, `const { sig } = req.query;\n  if (!verifySignature(req.params.id, sig)) ${no}`];
    for (const check of checks) {
      const files = app(check);
      const own = (text: string) => ({ ...files, "src/app.js": files["src/app.js"].replace("app.get(", `${text}app.get(`) });
      expect(rules(own(seal(""))), check).toEqual([]);
      expect(rules({ ...own(""), "src/app.js": `import { verifySignature } from "./seal.js";\n${files["src/app.js"]}`, "src/seal.js": `import { createHmac, timingSafeEqual } from "node:crypto";\n${seal("export ")}` }), check).toEqual([]);
    }
    // what the project's own function does with it says more than how many things it is given
    const lone = (signed: string) => {
      const files = app(`if (!validateSignature(req.body.signature${signed.includes("name") ? ", req.body.name" : ""})) ${no}`);
      return rules({ ...files, "src/app.js": files["src/app.js"].replace("app.get(", `${signed}app.get(`) });
    };
    expect(lone('const validateSignature = (given) => timingSafeEqual(Buffer.from(given), createHmac("sha256", process.env.LINK_SECRET).update("invoices").digest());\n')).toEqual([]);
    // (one drawn on a document is no seal)
    expect(lone('const validateSignature = (drawn) => typeof drawn === "string" && drawn.length > 2;\n')).toEqual(["record-anyone-change"]);
    expect(lone("const validateSignature = (drawn, name) => drawn.length > 2 && name.length > 2;\n")).toEqual(["record-anyone-change"]);
  });
  it("stays quiet when a second function makes the digest, in the file or in another, with one thing given or two", () => {
    const seal = (word: string, body: string) => `${word}function makeSignature(id) {\n  return ${body};\n}\n${word}function verifySignature(id, sig) {\n  return makeSignature(id) === sig;\n}\n`;
    const signed = 'createHmac("sha256", process.env.LINK_SECRET).update(String(id)).digest("base64url")';
    const run = (check: string, make: string, elsewhere: boolean) => {
      const files = app(check);
      const text = files["src/app.js"];
      return rules(elsewhere ? { ...files, "src/app.js": `import { verifySignature } from "./links.js";\n${text}`, "src/links.js": `import { createHmac } from "node:crypto";\n${seal("export ", make)}` } : { ...files, "src/app.js": text.replace("app.get(", `${seal("", make)}app.get(`) });
    };
    const checks = [`if (!verifySignature(req.params.id, req.query.sig)) ${no}`, `const { id } = req.params;\n  const { sig } = req.query;\n  if (!verifySignature(id, sig)) ${no}`];
    for (const check of checks) for (const elsewhere of [false, true]) {
      expect(run(check, signed, elsewhere), check).toEqual([]);
      // (one that only puts the letters in another order proves nothing)
      expect(run(check, 'String(id).split("").reverse().join("")', elsewhere), check).toEqual(["record-anyone-change"]);
    }
  });
  it("stays quiet when a library is given the id and its signature in one object, and not when it is given the signature alone", () => {
    const run = (given: string, from = "query") => rules(app(`const { id } = req.params;\n  const { signature } = req.${from};\n  if (!verifySignature(${given})) ${no}`));
    expect(run("{ id, signature }")).toEqual([]);
    expect(run("{ payload: id, signature: signature }")).toEqual([]);
    // (a name signed on a document)
    expect(run("{ signature }", "body")).toEqual(["record-anyone-change"]);
  });
});

describe("staff-action-anyone: a staff action that asks only for a sign-in", () => {
  const file = (guard: string, path = "app/admin/orders/actions.ts") => next({ [path]: `"use server";\nimport { prisma } from "@/lib/db";\nimport { requireAdmin, requireUser } from "@/lib/auth";\nexport async function setStatus(id: string, status: string) {\n  await requireAdmin();\n  await prisma.order.update({ where: { id }, data: { status } });\n}\nexport async function refundOrder(id: string) {\n  await ${guard}();\n  await prisma.order.update({ where: { id }, data: { status: "refunded" } });\n}\n` });
  it("names the one that lost its role check", () => {
    expect(find(file("requireUser"))["staff-action-anyone"]).toEqual(["app/admin/orders/actions.ts:8"]);
  });
  it("stays quiet when every one asks for the role", () => {
    expect(rules(file("requireAdmin"))).toEqual([]);
  });
  it("reads the role the folder's own layout asks for", () => {
    const files = (ask: string) => next({ "app/admin/layout.tsx": 'import { auth } from "@/auth";\nimport { redirect } from "next/navigation";\nexport default async function Layout({ children }) {\n  const session = await auth();\n  if (session?.user.role !== "admin") redirect("/");\n  return children;\n}\n', "app/admin/orders/actions.ts": `"use server";\nimport { prisma } from "@/lib/db";\nimport { auth } from "@/auth";\nexport async function markPaid(id: string) {\n  const session = await auth();\n  if (${ask}) throw new Error("Not allowed");\n  await prisma.order.update({ where: { id }, data: { status: "paid" } });\n}\n` });
    expect(find(files("!session?.user"))).toEqual({ "staff-action-anyone": ["app/admin/orders/actions.ts:4"] });
    expect(rules(files('session?.user.role !== "admin"'))).toEqual([]);
  });
  it("reads a router for staff, and leaves a customer's own action next to a staff one alone", () => {
    const router = (guard: string) => ({ "prisma/schema.prisma": PRISMA, "src/routes/admin.js": `import { prisma } from "../db.js";\nimport { requireAuth, requireAdmin } from "../auth.js";\nrouter.patch("/orders/:id", requireAuth, requireAdmin, async (req, res) => {\n  res.json(await prisma.order.update({ where: { id: req.params.id }, data: { status: req.body.status }, select: { id: true } }));\n});\nrouter.post("/orders/:id/refund", requireAuth${guard}, async (req, res) => {\n  await prisma.order.update({ where: { id: req.params.id }, data: { status: "refunded" } });\n  res.end();\n});\n` });
    expect(find(router(""))).toEqual({ "staff-action-anyone": ["src/routes/admin.js:6"] });
    expect(rules(router(", requireAdmin"))).toEqual([]);
    expect(rules(next({ "app/posts/actions.ts": '"use server";\nimport { prisma } from "@/lib/db";\nimport { requireAdmin, requireUser } from "@/lib/auth";\nexport async function hidePost(id: string) {\n  await requireAdmin();\n  await prisma.post.update({ where: { id }, data: { published: false } });\n}\nexport async function likePost(id: string) {\n  await requireUser();\n  await prisma.post.update({ where: { id }, data: { likes: { increment: 1 } } });\n}\n' }))).toEqual([]);
  });
});

describe("layout-check-only: an action or an endpoint that leaves the check to a layout", () => {
  const LAYOUT = 'import { redirect } from "@sveltejs/kit";\nexport const load = async ({ locals }) => {\n  if (!locals.user) redirect(303, "/login");\n  return { user: locals.user };\n};\n';
  const page = (check: string) => `import { prisma } from "$lib/server/db";\nexport const actions = {\n  remove: async ({ params, locals }) => {\n${check}    await prisma.order.delete({ where: { id: params.id } });\n  },\n};\n`.replace(check ? "" : ", locals", "");
  const app = (files: Record<string, string>) => ({ "prisma/schema.prisma": PRISMA, "src/lib/server/db.ts": DB, "src/routes/(app)/+layout.server.ts": LAYOUT, ...files });
  it("names a form action and an endpoint under a layout with a check", () => {
    expect(find(app({ "src/routes/(app)/orders/[id]/+page.server.ts": page("") }))).toEqual({ "layout-check-only": ["src/routes/(app)/orders/[id]/+page.server.ts:3"] });
    expect(find(app({ "src/routes/(app)/orders/[id]/export/+server.ts": 'import { prisma } from "$lib/server/db";\nimport { json } from "@sveltejs/kit";\nexport async function GET({ params }) {\n  return json(await prisma.order.findMany({ where: { status: params.id } }));\n}\n' }))["layout-check-only"]).toEqual(["src/routes/(app)/orders/[id]/export/+server.ts:3"]);
  });
  it("stays quiet when the action asks, when a hook turns people away, and when no layout has a check", () => {
    const bad = { "src/routes/(app)/orders/[id]/+page.server.ts": page("") };
    expect(rules(app({ "src/routes/(app)/orders/[id]/+page.server.ts": page("    if (!locals.user) return fail(401);\n") })).filter((r) => r === "layout-check-only")).toEqual([]);
    expect(rules(app({ ...bad, "src/hooks.server.ts": 'export const handle = async ({ event, resolve }) => {\n  if (!event.locals.user && event.route.id?.startsWith("/(app)")) redirect(303, "/login");\n  return resolve(event);\n};\n' }))).toEqual([]);
    expect(rules({ ...app(bad), "src/routes/(app)/+layout.server.ts": "export const load = async () => ({ year: 2026 });\n" })).toEqual([]);
  });
  it("names a loader under a layout route of React Router", () => {
    const files = (check: string) => ({ "prisma/schema.prisma": PRISMA, "app/db.server.ts": DB, "app/session.server.ts": "export async function requireUser(request) {\n  if (!request.headers.get(\"cookie\")) throw redirect(\"/login\");\n}\n", "app/routes.ts": 'import { layout, route } from "@react-router/dev/routes";\nexport default [layout("routes/console.tsx", [route("orders", "routes/orders.tsx")])];\n', "app/routes/console.tsx": 'import { requireUser } from "../session.server";\nimport { Outlet } from "react-router";\nexport async function loader({ request }) {\n  await requireUser(request);\n  return null;\n}\n', "app/routes/orders.tsx": `import { prisma } from "../db.server";\nimport { requireUser } from "../session.server";\nimport { useLoaderData } from "react-router";\nexport async function loader({ request }) {\n${check}  const orders = await prisma.order.findMany({ select: { id: true, address: true } });\n  return { orders };\n}\n` });
    expect(find(files(""))).toEqual({ "layout-check-only": ["app/routes/orders.tsx:4"] });
    expect(rules(files("  await requireUser(request);\n"))).toEqual([]);
  });
});

describe("gate-left-out: a route the check in front does not cover", () => {
  const files = (matcher: string, own = "") => next({ "proxy.ts": `import { NextResponse } from "next/server";\nimport { getToken } from "next-auth/jwt";\nexport async function proxy(request) {\n  const token = await getToken({ req: request });\n  if (!token) return NextResponse.redirect(new URL("/login", request.url));\n  return NextResponse.next();\n}\nexport const config = { matcher: [${matcher}] };\n`, "app/api/orders/route.ts": 'import { prisma } from "@/lib/db";\nexport async function GET() {\n  return Response.json(await prisma.order.findMany({ select: { id: true, address: true } }));\n}\n', "app/api/orders/export/route.ts": `import { prisma } from "@/lib/db";\nimport { requireAdmin } from "@/lib/auth";\nexport async function GET() {\n${own}  return Response.json(await prisma.order.findMany({ select: { id: true, address: true, totalCents: true } }));\n}\n` });
  it("reads Next's matcher", () => {
    expect(find(files('"/dashboard/:path*", "/api/orders"'))).toEqual({ "gate-left-out": ["app/api/orders/export/route.ts:3"] });
    expect(rules(files('"/dashboard/:path*", "/api/orders/:path*"'))).toEqual([]);
    expect(rules(files('"/((?!_next/static|favicon.ico).*)"'))).toEqual([]);
    expect(rules(files('"/api/orders"', "  await requireAdmin();\n"))).toEqual([]);
  });
  it("reads a list of prefixes in Nuxt's server middleware", () => {
    const nuxt = (list: string) => ({ "schema.sql": SQL, "server/middleware/auth.ts": `const PROTECTED = [${list}];\nexport default defineEventHandler(async (event) => {\n  const path = getRequestURL(event).pathname;\n  if (!PROTECTED.some((p) => path.startsWith(p))) return;\n  const { user } = await getUserSession(event);\n  if (!user) throw createError({ statusCode: 401 });\n});\n`, "server/api/invoices/index.get.ts": 'export default defineEventHandler(() => sql`SELECT id, amount_cents FROM invoices`);\n', "server/api/exports/invoices.get.ts": 'export default defineEventHandler(async () => {\n  return await sql`SELECT id, amount_cents, notes FROM invoices`;\n});\n', "server/api/me.get.ts": 'export default defineEventHandler(() => sql`SELECT id, amount_cents FROM invoices LIMIT 1`);\n' });
    expect(find(nuxt('"/api/invoices", "/api/me"'))).toEqual({ "gate-left-out": ["server/api/exports/invoices.get.ts:1"] });
    expect(rules(nuxt('"/api/invoices", "/api/me", "/api/exports"'))).toEqual([]);
  });
  it("reads the routers of an Express app", () => {
    const router = 'import { Router } from "express";\nimport { pool } from "../db.js";\nconst router = Router();\nrouter.get("/", async (req, res) => {\n  const { rows } = await pool.query("SELECT id, amount_cents, notes FROM invoices");\n  res.json(rows);\n});\nexport default router;\n';
    const app = (guard: string) => ({ "schema.sql": SQL, "src/db.js": "export const pool = 1;\n", "src/auth.js": 'export function requireAuth(req, res, next) {\n  if (!req.user) return res.status(401).end();\n  next();\n}\n', "src/routes/invoices.js": router, "src/routes/clients.js": router, "src/routes/reports.js": router, "src/app.js": `import invoices from "./routes/invoices.js";\nimport clients from "./routes/clients.js";\nimport reports from "./routes/reports.js";\nimport { requireAuth } from "./auth.js";\nconst app = express();\napp.use("/api/invoices", requireAuth, invoices);\napp.use("/api/clients", requireAuth, clients);\napp.use("/api/reports", ${guard}reports);\n` });
    expect(find(app(""))).toEqual({ "gate-left-out": ["src/routes/reports.js:4"] });
    expect(rules(app("requireAuth, "))).toEqual([]);
  });
});

describe("people-open: people's details for anybody, next to routes that ask", () => {
  const route = (path: string, check: string, select = "{ id: true, email: true }") => ({ [`app/api/${path}/route.ts`]: `import { prisma } from "@/lib/db";\nimport { requireAdmin } from "@/lib/auth";\nexport async function GET() {\n${check}  return Response.json(await prisma.user.findMany({ select: ${select} }));\n}\n` });
  const asks = "  await requireAdmin();\n";
  const app = (files: Record<string, string>) => next({ ...route("customers", asks), ...route("staff", asks), ...files });
  it("names the one that asks nobody", () => {
    expect(find(app(route("clients", "")))).toEqual({ "people-open": ["app/api/clients/route.ts:3"] });
  });
  it.each([
    ["one that asks too", app(route("clients", asks))],
    ["names anybody may see", app(route("clients", "", "{ id: true, name: true }"))],
    ["an address made to be open", app(route("public/clients", ""))],
    ["a check in front of every address", app({ ...route("clients", ""), "middleware.ts": 'export { auth as middleware } from "@/auth";\n' })],
    ["a wrapper of the project that asks", app({ "app/api/clients/route.ts": 'import { prisma } from "@/lib/db";\nimport { withUser } from "@/lib/with-user";\nexport const GET = withUser(async () => {\n  return Response.json(await prisma.user.findMany({ select: { id: true, email: true } }));\n});\n', "lib/with-user.ts": 'import { requireUser } from "./auth";\nexport const withUser = (run) => async (req) => {\n  await requireUser();\n  return run(req);\n};\n' })],
    ["an app in which nothing asks", { "prisma/schema.prisma": PRISMA, "lib/db.ts": DB, ...route("clients", ""), ...route("customers", ""), ...route("staff", "") }],
  ])("stays quiet for %s", (_, files) => {
    expect(rules(files as Record<string, string>)).toEqual([]);
  });
});

describe("gate-any-text: a check the address can talk its way past", () => {
  const hook = (test: string) => ({ "src/auth.js": `const OPEN = ["/public/", "/health"];\nexport function auth(req, res, next) {\n  if (${test}) return next();\n  if (!req.session.userId) return res.status(401).json({ error: "Sign in" });\n  next();\n}\n` });
  it.each(['req.url.includes("/public/")', "OPEN.some((p) => req.originalUrl.includes(p))", 'req.url.endsWith(".css")', "/\\/public\\//.test(req.url)", 'req.url.indexOf("/public/") !== -1', 'req.originalUrl.match(/login|public/)'])("names %s", (test) => {
    expect(find(hook(test))).toEqual({ "gate-any-text": ["src/auth.js:3"] });
  });
  it.each(['req.path.startsWith("/public/")', 'req.url.startsWith("/public/")', "OPEN.some((p) => req.path.includes(p))", "/^\\/public\\//.test(req.url)", '!req.url.includes("/admin")', 'req.url.split("?")[0].endsWith(".css")', 'req.method === "GET" && req.url.includes("/public/")'])("stays quiet for %s", (test) => {
    expect(rules(hook(test))).toEqual([]);
  });
});

describe("gate-never-runs: a Fastify check that stays inside its own plugin", () => {
  const files = (plugin: string) => ({ "src/auth.js": plugin, "src/app.js": 'import auth from "./auth.js";\nimport orders from "./orders.js";\nconst app = Fastify();\napp.register(auth);\napp.register(orders, { prefix: "/orders" });\n', "src/orders.js": 'export default async function routes(app) {\n  app.get("/", async () => []);\n}\n' });
  const body = '  app.addHook("onRequest", async (req, reply) => {\n    try {\n      await req.jwtVerify();\n    } catch {\n      return reply.code(401).send();\n    }\n  });\n';
  it("names a hook that reaches no route, and not one wrapped in fastify-plugin or with its routes inside", () => {
    expect(find(files(`export default async function auth(app) {\n${body}}\n`))).toEqual({ "gate-never-runs": ["src/auth.js:2"] });
    expect(rules(files(`import fp from "fastify-plugin";\nexport default fp(async (app) => {\n${body}});\n`))).toEqual([]);
    expect(rules(files(`export default async function auth(app) {\n${body}  app.get("/me", async (req) => req.user);\n}\n`))).toEqual([]);
  });
});

describe("account-any-field: all of what was sent, written to an account", () => {
  const action = (body: string, head = "") => next({ "app/profile/actions.ts": `"use server";\nimport { z } from "zod";\nimport { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\n${head}export async function save(input: { name: string }) {\n  const user = await requireUser();\n${body}\n}\n` });
  const write = (data: string) => `  await prisma.user.update({ where: { id: user.id }, data: ${data} });`;
  it("names a server action's whole object, a loose schema, and a body that goes through a service", () => {
    expect(find(action(write("input")))).toEqual({ "account-any-field": ["app/profile/actions.ts:7"] });
    expect(find(action(`  const changes = { ...input, name: input.name.trim() };\n${write("changes")}`))).toEqual({ "account-any-field": ["app/profile/actions.ts:8"] });
    expect(find(action(`  const changes = Profile.parse(input);\n${write("changes")}`, "const Profile = z.object({ name: z.string() }).passthrough();\n"))).toEqual({ "account-any-field": ["app/profile/actions.ts:9"] });
    const service = { "src/services/users.js": 'import { prisma } from "../db.js";\nexport const updateUser = (id, changes) => prisma.user.update({ where: { id }, data: changes, select: { id: true } });\n', "src/db.js": DB, "prisma/schema.prisma": PRISMA };
    const route = (arg: string) => ({ ...service, "src/routes/me.js": `import { updateUser } from "../services/users.js";\nrouter.patch("/me", requireAuth, async (req, res) => {\n  res.json(await updateUser(req.user.id, ${arg}));\n});\n` });
    expect(find(route("req.body"))).toEqual({ "account-any-field": ["src/services/users.js:2"] });
    expect(rules(route("{ name: req.body.name }"))).toEqual([]);
  });
  it.each([
    ["named fields", write("{ name: input.name }"), ""],
    ["a schema that keeps only its fields", `  const changes = Profile.parse(input);\n${write("changes")}`, "const Profile = z.object({ name: z.string() });\n"],
    ["the role taken out", `  const { role, ...rest } = input as any;\n${write("rest")}`, ""],
    ["the role set after it", write('{ ...input, role: "user" }'), ""],
  ])("stays quiet for %s", (_, body, head) => {
    expect(rules(action(body, head))).toEqual([]);
  });
});

describe("people-rows-sent: whole rows of people on their way to the browser", () => {
  const loader = (query: string, out = "{ people }") => ({ "prisma/schema.prisma": PRISMA, "app/db.server.ts": DB, "app/routes/team.tsx": `import { prisma } from "../db.server";\nimport { useLoaderData } from "react-router";\nexport async function loader({ request }) {\n  const me = await requireUser(request);\n  const people = await ${query};\n  return ${out};\n}\n` });
  it("names a loader, an answer with a person joined in, and a page that hands the row to a component", () => {
    expect(find(loader("prisma.user.findMany()"))).toEqual({ "people-rows-sent": ["app/routes/team.tsx:5"] });
    expect(find(next({ "app/api/posts/route.ts": 'import { prisma } from "@/lib/db";\nexport async function GET() {\n  const posts = await prisma.post.findMany({ where: { published: true }, include: { author: true } });\n  return Response.json(posts);\n}\n' }))).toEqual({ "people-rows-sent": ["app/api/posts/route.ts:3"] });
    const page = (props: string) => next({ "app/profile/form.tsx": '"use client";\nexport function Form(props) {\n  return null;\n}\n', "app/profile/page.tsx": `import { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\nimport { Form } from "./form";\nexport default async function Page() {\n  const me = await requireUser();\n  const user = await prisma.user.findUnique({ where: { id: me.id } });\n  return <Form ${props} />;\n}\n` });
    expect(find(page("user={user}"))).toEqual({ "people-rows-sent": ["app/profile/page.tsx:6"] });
    expect(rules(page("name={user.name}"))).toEqual([]);
  });
  it.each([
    ["columns that are picked", loader("prisma.user.findMany({ select: { id: true, name: true } })")],
    ["rows made anew", loader("prisma.user.findMany()", "{ people: people.map((p) => ({ id: p.id })) }")],
    ["a table without secrets", loader("prisma.post.findMany()")],
    ["a client that leaves the hash out everywhere", { ...loader("prisma.user.findMany()"), "app/db.server.ts": 'import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient({ omit: { user: { passwordHash: true } } });\n' }],
  ])("stays quiet for %s", (_, files) => {
    expect(rules(files as Record<string, string>)).toEqual([]);
  });
});

describe("ways in that are made by something else", () => {
  const LISTED = { "lib/orders.ts": 'import { prisma } from "@/lib/db";\nexport const ordersOf = (userId: string) => prisma.order.findMany({ where: { userId } });\n' };
  const made = (head: string, action: string) => next({ ...LISTED, "lib/action.ts": `import { createSafeActionClient } from "next-safe-action";\nimport { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\n${head}`, "app/orders/actions.ts": `"use server";\nimport { z } from "zod";\nimport { prisma } from "@/lib/db";\nimport { authAction, orderAction, actionWithUser } from "@/lib/action";\n${action}` });
  const CLIENT = "export const authAction = createSafeActionClient().use(async ({ next }) => next({ ctx: { user: await requireUser() } }));\n";
  const OWN = "export const orderAction = authAction.use(async ({ next, ctx, clientInput }) => {\n  await prisma.order.findFirstOrThrow({ where: { id: clientInput.id, userId: ctx.user.id } });\n  return next();\n});\n";
  const remove = (client: string, where = "{ id }") => `export const remove = ${client}\n  .schema(z.object({ id: z.string() }))\n  .action(async ({ parsedInput: { id }, ctx: { user } }) => {\n    await prisma.order.delete({ where: ${where} });\n  });\n`;
  it("reads a server action made by a client or a wrapper, and what the client itself checks", () => {
    expect(find(made(CLIENT, remove("authAction")))).toEqual({ "record-anyone-change": ["app/orders/actions.ts:8"] });
    expect(rules(made(CLIENT, remove("authAction", "{ id, userId: user.id }")))).toEqual([]);
    expect(rules(made(CLIENT + OWN, remove("orderAction")))).toEqual([]);
    const wrapper = "export const actionWithUser = (schema, run) => async (_prev, form) => {\n  const user = await requireUser();\n  return run(schema.parse(Object.fromEntries(form)), form, user);\n};\n";
    const cancel = (where: string) => `export const cancel = actionWithUser(z.object({ orderId: z.string() }), async (data, _, user) => {\n  await prisma.order.update({ where: ${where}, data: { status: "canceled" } });\n});\n`;
    expect(find(made(wrapper, cancel("{ id: data.orderId }")))).toEqual({ "record-anyone-change": ["app/orders/actions.ts:6"] });
    expect(rules(made(wrapper, cancel("{ id: data.orderId, userId: user.id }")))).toEqual([]);
  });
  it("reads a handler that is named and then wrapped, and the wrapper's own check", () => {
    const files = (wrap: string) => next({ "lib/with.ts": 'import { requireUser } from "@/lib/auth";\nimport { prisma } from "@/lib/db";\nexport const withAuth = (run, opts = {}) => async (req, res) => {\n  const user = await requireUser();\n  if (opts.roles && !opts.roles.includes(user.role)) return res.status(403).end();\n  return run(req, res, user);\n};\nexport const withOrder = (run) => async (req, res) => {\n  const user = await requireUser();\n  const order = await prisma.order.findUnique({ where: { id: req.query.id } });\n  if (order?.userId !== user.id) return res.status(404).end();\n  return run(req, res);\n};\n', "pages/api/orders/[id].ts": `import { prisma } from "@/lib/db";\nimport { withAuth, withOrder } from "@/lib/with";\nasync function handler(req, res) {\n  res.json(await prisma.order.findUnique({ where: { id: String(req.query.id) } }));\n}\nexport default ${wrap};\n` });
    expect(find(files("withAuth(handler)"))).toEqual({ "record-anyone": ["pages/api/orders/[id].ts:4"] });
    expect(rules(files('withAuth(handler, { roles: ["admin"] })'))).toEqual([]);
    expect(rules(files("withOrder(handler)"))).toEqual([]);
  });
  it("reads GraphQL resolvers, their guards and the schema's directives", () => {
    const graph = (order: string, more: Record<string, string> = {}) => ({ "prisma/schema.prisma": PRISMA, "src/resolvers.js": `export const resolvers = {\n  Query: {\n    myOrders: (_, __, { prisma, user }) => prisma.order.findMany({ where: { userId: user.id } }),\n    order: ${order},\n  },\n};\n`, ...more });
    const open = '(_, { id }, { prisma, user }) => {\n      if (!user) throw new Error("Sign in");\n      return prisma.order.findUnique({ where: { id } });\n    }';
    expect(find(graph(open))).toEqual({ "record-anyone": ["src/resolvers.js:6"] });
    expect(rules(graph(open, { "src/schema.js": "export const typeDefs = `\n  type Query { order(id: ID!): Order @isOwner\n  }\n`;\n" }))).toEqual([]);
    expect(rules(graph(open.replace("return prisma.order.findUnique({ where: { id } });", "return prisma.order.findUnique({ where: { id } }).then((o) => (o.userId === user.id ? o : null));")))).toEqual([]);
    expect(rules(graph(`combineResolvers(isAuthenticated, isMine, ${open})`))).toEqual([]);
  });
  it("reads getServerSideProps, a Hono chain, Koa's ctx.body and a Nest guard", () => {
    const page = (where: string) => next({ "pages/orders/[id].tsx": `import { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\nexport const getServerSideProps = async (context) => {\n  const user = await requireUser(context.req);\n  const order = await prisma.order.findFirst({ where: ${where} });\n  return { props: { order: JSON.parse(JSON.stringify(order)) } };\n};\n` });
    expect(find(page("{ id: context.params.id }"))).toEqual({ "record-anyone": ["pages/orders/[id].tsx:5"] });
    expect(rules(page("{ id: context.params.id, userId: user.id }"))).toEqual([]);
    const list = "SELECT * FROM invoices WHERE user_id = $1";
    expect(find({ "schema.sql": SQL, "src/invoices.js": `const app = new Hono()\n  .use(requireAuth)\n  .get("/", requireAuth, async (c) => c.json(await pool.query("${list}", [c.get("user").id])))\n  .get("/:id", requireAuth, async (c) => {\n    const { id } = c.req.param();\n    const invoice = await pool.query("SELECT * FROM invoices WHERE id = $1", [id]);\n    return c.json(invoice);\n  });\n` })["record-anyone"]).toEqual(["src/invoices.js:6"]);
    expect(find({ "schema.sql": SQL, "src/invoices.js": `router.get("/", requireAuth, async (ctx) => {\n  ctx.body = await pool.query("${list}", [ctx.state.user.id]);\n});\nrouter.get("/:id", requireAuth, async (ctx) => {\n  ctx.body = await pool.query("SELECT * FROM invoices WHERE id = $1", [ctx.params.id]);\n});\n` })["record-anyone"]).toEqual(["src/invoices.js:5"]);
    const nest = (guards: string) => ({ "prisma/schema.prisma": PRISMA, "src/orders.controller.ts": `@Controller("orders")\n@UseGuards(JwtAuthGuard)\nexport class OrdersController {\n  constructor(private readonly prisma: PrismaService) {}\n  @Get()\n  list(@Req() req) {\n    return this.prisma.order.findMany({ where: { userId: req.user.id } });\n  }\n  @Get(":id")\n  ${guards}\n  one(@Param("id") id: string) {\n    return this.prisma.order.findUnique({ where: { id } });\n  }\n}\n` });
    expect(find(nest(""))).toEqual({ "record-anyone": ["src/orders.controller.ts:12"] });
    expect(rules(nest("@UseGuards(OrderGuard)"))).toEqual([]);
  });
});

describe("what looks like a hole and is right", () => {
  const SITE = 'import { prisma } from "@/lib/db";\nimport { requireUser } from "@/lib/auth";\n';
  it("a helper that is given only the id and looks at the signed-in person itself", () => {
    const files = (check: string) => next({ "data/orders.ts": `${SITE}export async function getOrder(id: string) {\n  const order = await prisma.order.findUnique({ where: { id } });\n${check}  return order;\n}\nexport async function dropOrder(id: string) {\n  await getOrder(id);\n  await prisma.order.delete({ where: { id } });\n}\n`, "app/orders/actions.ts": `"use server";\nimport { dropOrder } from "@/data/orders";\nimport { requireUser } from "@/lib/auth";\nexport async function remove(id: string) {\n  await requireUser();\n  await dropOrder(id);\n}\n` });
    expect(rules(files("  const user = await requireUser();\n  if (order?.userId !== user.id) throw new Error();\n"))).toEqual([]);
    expect(rules(files(""))).toEqual(["record-anyone-change"]);
  });
  it("staff that look up one customer's orders, and a board the whole team sees", () => {
    const staff = (own: string) => ({ "schema.sql": SQL, "src/invoices.js": `router.get("/users/:userId/invoices", requireLogin, async (req, res) => res.json(await pool.query("SELECT * FROM invoices WHERE user_id = $1", [${own}])));\nrouter.get("/invoices/:id", requireLogin, async (req, res) => {\n  res.json(await pool.query("SELECT * FROM invoices WHERE id = $1", [req.params.id]));\n});\n` });
    expect(rules(staff("req.params.userId"))).toEqual([]);
    expect(rules(staff("req.session.userId"))).toEqual(["record-anyone"]);
    const board = (all: string) => orderRoute("  await requireUser();\n  return Response.json(await prisma.order.findUnique({ where: { id: (await params).id } }));", all);
    expect(rules(board("export async function POST() {\n  await requireUser();\n  return Response.json(await prisma.order.findMany({ orderBy: { id: \"desc\" } }));\n}\n"))).toEqual([]);
    expect(rules(board(""))).toEqual(["record-anyone"]);
  });
  it("a counter, a list of shops and a sign-up form next to a gate", () => {
    const files = (path: string, body: string) => ({ ...next({ "middleware.ts": 'import { getToken } from "next-auth/jwt";\nexport async function middleware(req) {\n  if (!(await getToken({ req }))) return new Response(null, { status: 401 });\n}\nexport const config = { matcher: ["/api/orders/:path*"] };\n', "app/api/orders/all/route.ts": 'import { prisma } from "@/lib/db";\nexport async function GET() {\n  return Response.json(await prisma.order.findMany());\n}\n', [path]: `import { prisma } from "@/lib/db";\n${body}` }), "prisma/schema.prisma": `${PRISMA}model Location {\n  id String @id\n  name String\n  address String\n  phone String\n}\n` });
    const change = (data: string) => files("app/api/posts/[id]/seen/route.ts", `export async function POST(_req, { params }) {\n  await prisma.post.update({ where: { id: params.id }, data: ${data} });\n  return new Response(null);\n}\n`);
    expect(rules(change("{ views: { increment: 1 } }"))).toEqual([]);
    expect(rules(change("{ title: params.title }"))).toEqual(["gate-left-out"]);
    const list = (table: string) => files(`app/api/${table}s/list/route.ts`, `export async function GET() {\n  return Response.json(await prisma.${table}.findMany({ select: { id: true, address: true } }));\n}\n`);
    expect(rules(list("location"))).toEqual([]);
  });
  it("a layout that sends somebody on for another reason, or that leaves some pages open", () => {
    const app = (check: string, hook = "") => ({ "prisma/schema.prisma": PRISMA, "src/lib/server/db.ts": DB, "src/lib/server/auth.ts": "export const readSession = async (sid) => ({ id: sid });\nexport const onlyMembers = async ({ event, resolve }) => {\n  if (!event.locals.user) throw redirect(303, \"/login\");\n  return resolve(event);\n};\n", "src/hooks.server.ts": `import { sequence } from "@sveltejs/kit/hooks";\nimport { onlyMembers, readSession } from "$lib/server/auth";\nconst first = async ({ event, resolve }) => {\n  event.locals.user = await readSession(event.cookies.get("sid"));\n  return resolve(event);\n};\nexport const handle = sequence(first${hook});\n`, "src/routes/(app)/+layout.server.ts": `import { redirect } from "@sveltejs/kit";\nexport const load = async ({ locals, url }) => {\n  ${check}\n  return { user: locals.user };\n};\n`, "src/routes/(app)/orders/+page.server.ts": 'import { prisma } from "$lib/server/db";\nexport const actions = {\n  remove: async ({ request }) => {\n    const form = await request.formData();\n    await prisma.order.delete({ where: { id: form.get("id") } });\n  },\n};\n' });
    expect(rules(app('if (!locals.user) redirect(303, "/login");'))).toEqual(["layout-check-only"]);
    expect(rules(app('if (!locals.user) redirect(303, "/login");', ", onlyMembers"))).toEqual([]);
    expect(rules(app('if (locals.user && !locals.user.name) redirect(303, "/welcome");'))).toEqual([]);
    expect(rules(app('if (!locals.user && !OPEN.includes(url.pathname)) redirect(303, "/login");'))).toEqual([]);
  });
  it("tells the person a staff action is about from the one who calls it, and a role that is set from one that is asked for", () => {
    const actions = (check: string) => next({ "app/admin/users/actions.ts": `"use server";\n${SITE.replace("requireUser", "requireAdmin, requireUser")}export async function removeUser(id: string) {\n  await requireAdmin();\n  await prisma.user.delete({ where: { id } });\n}\nexport async function renameUser(id: string) {\n  await requireAdmin();\n  await prisma.user.update({ where: { id }, data: { name: "" } });\n}\nexport async function setRole(form: FormData) {\n${check}  const userId = form.get("userId") as string;\n  const role = form.get("role") as string;\n  await prisma.user.update({ where: { id: userId }, data: { role } });\n}\n` });
    expect(find(actions("  const me = await requireUser();\n  if (!me) return;\n"))).toEqual({ "staff-action-anyone": ["app/admin/users/actions.ts:12"] });
    expect(rules(actions('  const me = await requireUser();\n  if (me.role !== "admin") return;\n'))).toEqual([]);
    expect(rules(actions("  const { role: mine } = await requireUser();\n  if (!STAFF.has(mine)) return;\n"))).toEqual([]);
  });
  it("reads a gate that keeps its answer in a name, and an account written from a whole form", () => {
    const gate = (test: string) => ({ "src/auth.js": `const OPEN = ["/login", "/health"];\nmodule.exports = (req, res, next) => {\n  const isOpen = OPEN.some((p) => ${test});\n  if (isOpen) return next();\n  if (!req.session.userId) return res.status(401).end();\n  next();\n};\n` });
    expect(find(gate("req.url.indexOf(p) > -1"))).toEqual({ "gate-any-text": ["src/auth.js:3"] });
    expect(rules(gate("req.path.startsWith(p)"))).toEqual([]);
    const form = (data: string) => next({ "app/profile/actions.ts": `"use server";\n${SITE}export async function save(formData: FormData) {\n  const user = await requireUser();\n  await prisma.user.update({ where: { id: user.id }, data: ${data} });\n}\n` });
    expect(find(form("Object.fromEntries(formData.entries())"))).toEqual({ "account-any-field": ["app/profile/actions.ts:6"] });
    expect(rules(form("Profile.parse(Object.fromEntries(formData))"))).toEqual([]);
    const sync = (check: string) => next({ "lib/users.ts": `${SITE}export const createUser = (input) => prisma.user.create({ data: input });\n`, "app/api/sync/route.ts": `import { createUser } from "@/lib/users";\nexport async function POST(req: Request) {\n${check}  const body = await req.json();\n  await createUser(body);\n  return new Response("ok");\n}\n` });
    expect(rules(sync(""))).toEqual(["account-any-field"]);
    expect(rules(sync('  if (req.headers.get("x-sync-key") !== process.env.SYNC_KEY) return new Response(null, { status: 403 });\n'))).toEqual([]);
  });
});

describe("the set as a whole", () => {
  it("has words for every rule and stays within its time on a long file", () => {
    for (const r of Object.values(RULES)) expect(r.title && r.why && r.fix && r.cwe.length && !/\u2014|!(?:\s|$)/.test(r.title + r.why + r.fix)).toBeTruthy();
    for (const token of ["a(", "if (user) ", "(a) => {", "`select ${", "const { a } = ", ".from(x)", "app.use(a);", "{ id: ", "req.url.includes(", '"select a from orders where id = $1", ', "user.id && ", "a.b."]) {
      const files = next({ "app/api/x/route.ts": `export async function GET(req) {\n${token.repeat(Math.floor(390_000 / token.length))}\n}\n` });
      const repo = repoOf(files);
      const from = process.cpuUsage();
      pack.holes(repo);
      const used = process.cpuUsage(from);
      expect((used.user + used.system) / 1000, token).toBeLessThan(2500);
    }
  });
});
