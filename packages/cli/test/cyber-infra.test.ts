// `genclass cyber`: holes in how an app is stored, built and hosted (src/cyber/infra.mjs). Every hole has a safe twin.
import { describe, expect, it } from "vitest";
import * as infra from "../src/cyber/infra.mjs";
import { isolate } from "./helpers.js";
import { cpu, named, repoOf } from "./cyber-repo.js";

isolate();
const PAGE = { "package.json": '{"dependencies":{"@supabase/supabase-js":"^2.49.4"}}', "src/lib/supabase.ts": "export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);\n" };
const M = "supabase/migrations/20250110000000_init.sql";
const LATER = "supabase/migrations/20250220000000_later.sql";
/** What one migration (and a second one) leaves open, in an app whose pages hold the public key. */
const sql = (text: string, later = "", more: Record<string, string> = {}) => named(infra, { ...PAGE, [M]: text, ...(later ? { [LATER]: later } : {}), ...more });
const of = (files: Record<string, string>) => named(infra, files);
const at = (files: Record<string, string>, day: string) => infra.holes(repoOf(files), Date.parse(day));
const ORDERS = "create table public.orders (\n  id uuid primary key,\n  user_id uuid references auth.users,\n  email text,\n  total numeric(10, 2)\n);\n";
const LOCK = "alter table public.orders enable row level security;\n";
// put together here, so that this file holds nothing that looks like a key
const RANDOM = ["q7Zp2LxV", "9mTc4RbN", "8wKd5HsY", "3fGj6EuA"].join("");
const B64 = `${RANDOM}${RANDOM}${RANDOM}`;
const PEM = `-----BEGIN ${"PRIVATE"} KEY-----`;

describe("genclass cyber: Supabase tables, after every migration ran", () => {
  it("a table nobody locked, and not one that a later file locks", () => {
    expect(sql(ORDERS)).toEqual({ "supabase-table-open": [`${M}:1`] });
    expect(sql(ORDERS + LOCK)).toEqual({});
    expect(sql(ORDERS, LOCK)).toEqual({});
    expect(sql('CREATE TABLE IF NOT EXISTS "public"."orders" (\n  "id" uuid NOT NULL,\n  "email" text,\n  "total" numeric\n);\nALTER TABLE ONLY "public"."orders" ENABLE ROW LEVEL SECURITY;\n')).toEqual({});
    expect(sql("CREATE TABLE Orders (id uuid, email text, total int);\nALTER TABLE orders ENABLE ROW LEVEL SECURITY;\n")).toEqual({});
  });
  it("a lock taken off again, a table dropped, renamed or kept in another schema", () => {
    expect(sql(ORDERS + LOCK, "alter table orders disable row level security;\n")).toEqual({ "supabase-table-open": [`${LATER}:1`] });
    expect(sql(ORDERS, "drop table if exists public.orders cascade;\n")).toEqual({});
    expect(sql(ORDERS, "alter table orders rename to sales;\nalter table sales enable row level security;\n")).toEqual({});
    expect(sql("create schema private;\ncreate table private.orders (id uuid, email text, total int);\n")).toEqual({});
    expect(sql("create temp table orders_tmp (id uuid, email text, total int);\n")).toEqual({});
  });
  it("one block that locks every table, or the ones it lists", () => {
    const every = "do $$\ndeclare t record;\nbegin\n  for t in select tablename from pg_tables where schemaname = 'public' loop\n    execute format('alter table public.%I enable row level security', t.tablename);\n  end loop;\nend $$;\n";
    expect(sql(ORDERS + every)).toEqual({});
    const some = "do $$\ndeclare t text;\nbegin\n  foreach t in array array['orders', 'items'] loop\n    execute 'alter table public.' || t || ' enable row level security';\n  end loop;\nend $$;\n";
    expect(sql(ORDERS + "create table public.items (id uuid, email text, n int);\ncreate table public.refunds (id uuid, order_id uuid, total int);\n" + some)).toEqual({ "supabase-table-open": [`${M}:8`] });
    expect(sql(ORDERS + "do $$ begin\n  if not exists (select 1 from pg_policies) then\n    alter table public.orders enable row level security;\n  end if;\nend $$;\n")).toEqual({});
  });
  it("rights taken away close a table too, and a commented-out line does not", () => {
    expect(sql(ORDERS + "revoke all on public.orders from anon, authenticated;\n")).toEqual({});
    expect(sql(ORDERS + "revoke all on all tables in schema public from anon, authenticated;\n")).toEqual({});
    expect(sql(ORDERS + "-- alter table public.orders enable row level security;\n")).toEqual({ "supabase-table-open": [`${M}:1`] });
  });
  it("tells apart an app whose pages never hold the public key, and says nothing without Supabase", () => {
    const server = { "package.json": PAGE["package.json"], "src/lib/db.ts": "export const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);\n" };
    expect(of({ ...server, [M]: ORDERS })).toEqual({ "supabase-table-unlocked": [`${M}:1`] });
    expect(of({ "package.json": '{"dependencies":{"pg":"^8"}}', "db/migrations/001_init.sql": ORDERS.replace("references auth.users", "") })).toEqual({});
    expect(sql(ORDERS, "", { "supabase/config.toml": "[api]\nenabled = false\n" })).toEqual({});
  });
  it("Prisma's steps, each in a folder of its own", () => {
    const prisma = (second: string) => of({ ...PAGE, "prisma/schema.prisma": "// Supabase\ndatasource db {\n  provider = \"postgresql\"\n}\n", "prisma/migrations/20250101_init/migration.sql": 'CREATE TABLE "Order" (\n  "id" TEXT NOT NULL,\n  "email" TEXT,\n  "total" INT\n);\n', "prisma/migrations/20250201_more/migration.sql": second });
    expect(prisma('ALTER TABLE "Order" ADD COLUMN "note" TEXT;\n')).toEqual({ "supabase-table-open": ["prisma/migrations/20250101_init/migration.sql:1"] });
    expect(prisma('ALTER TABLE "Order" ENABLE ROW LEVEL SECURITY;\n')).toEqual({});
  });
  it("a table made after new tables start closed (October 2026), unless a grant opens it", () => {
    const made = (text: string) => of({ ...PAGE, [M]: "create table public.notes (id int);\nalter table notes enable row level security;\n", "supabase/migrations/20261115000000_orders.sql": text });
    expect(made(ORDERS)).toEqual({});
    expect(made(`${ORDERS}grant select, insert, update, delete on public.orders to anon, authenticated;\n`)).toEqual({ "supabase-table-open": ["supabase/migrations/20261115000000_orders.sql:1"] });
  });
});

describe("genclass cyber: Supabase policies, functions, views and files", () => {
  const T = ORDERS + LOCK;
  it("a policy that lets everyone write, also when its name says it is for the server", () => {
    expect(sql(`${T}create policy "Service role can manage orders" on public.orders for all using (true);\n`)).toEqual({ "supabase-policy-write": [`${M}:8`] });
    expect(sql(`${T}create policy "Service role can manage orders" on public.orders for all to service_role using (true);\n`)).toEqual({});
    expect(sql(`${T}create policy "Service role can manage orders" on public.orders for all using (auth.role() = 'service_role');\n`)).toEqual({});
    expect(sql(`${T}CREATE POLICY "w" ON "public"."orders" FOR UPDATE USING (true) WITH CHECK (true);\n`, 'drop policy if exists "w" on public.orders;\n')).toEqual({});
    expect(sql(`${T}create policy "own" on public.orders for all using (auth.uid() = user_id);\n`)).toEqual({});
  });
  it("one that only asks for a sign-in, a restrictive one beside it", () => {
    expect(sql(`${T}create policy "edit" on public.orders for update to authenticated using (true);\n`)).toEqual({ "supabase-policy-signed-in": [`${M}:8`] });
    expect(sql(`${T}CREATE POLICY "edit" ON "public"."orders" FOR DELETE USING (("auth"."role"() = 'authenticated'::"text"));\n`)).toEqual({ "supabase-policy-signed-in": [`${M}:8`] });
    expect(sql(`${T}create policy "edit" on public.orders for update to authenticated using (true);\ncreate policy "mine" on public.orders as restrictive for update using (auth.uid() = user_id);\n`)).toEqual({});
  });
  it("made-up orders, but not a contact form", () => {
    expect(sql(`${T}create policy "Anyone can create orders" on public.orders for insert with check (true);\n`)).toEqual({ "supabase-policy-insert": [`${M}:8`] });
    expect(sql('create table public.contact_messages (id uuid, email text, body text);\nalter table contact_messages enable row level security;\ncreate policy "form" on contact_messages for insert to anon with check (true);\n')).toEqual({});
  });
  it("reading for everyone: personal details, not a catalogue or a shop's phone number", () => {
    expect(sql(`${T}create policy "read" on public.orders for select using (true);\n`)).toEqual({ "supabase-policy-read": [`${M}:8`] });
    expect(sql('create table public.products (id uuid, name text, price int);\nalter table products enable row level security;\ncreate policy "read" on products for select using (true);\n')).toEqual({});
    expect(sql('create table public.shops (id uuid, name text, phone text);\nalter table shops enable row level security;\ncreate policy "read" on shops for select using (true);\n')).toEqual({});
  });
  const PROFILES = "create table public.profiles (\n  id uuid primary key references auth.users,\n  full_name text,\n  role text not null default 'user'\n);\nalter table public.profiles enable row level security;\ncreate policy \"Users can update own profile\" on public.profiles for update using (auth.uid() = id);\ncreate policy \"admins\" on public.profiles for select using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'));\n";
  it("a role in a row that its owner may change, unless something looks after the column", () => {
    expect(sql(PROFILES)).toEqual({ "supabase-self-promote": [`${M}:7`] });
    expect(sql(PROFILES, "create function public.touch() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;\ncreate trigger touched before update on public.profiles for each row execute function public.touch();\n")).toEqual({ "supabase-self-promote": [`${M}:7`] });
    expect(sql(PROFILES, "create function public.keep_role() returns trigger language plpgsql as $$ begin new.role = old.role; return new; end $$;\ncreate trigger kept before update on public.profiles for each row execute function public.keep_role();\n")).toEqual({});
    expect(sql(PROFILES, "revoke update on public.profiles from authenticated;\ngrant update (full_name) on public.profiles to authenticated;\n")).toEqual({});
    expect(sql(PROFILES.replace("default 'user'", "default 'buyer' check (role in ('buyer', 'seller'))"))).toEqual({});
  });
  it("a role taken from what the browser sent: at sign-up, in a policy, in the server's code", () => {
    const signUp = (role: string) => `${PROFILES.replace(/create policy "Users[^\n]*\n/, "")}create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$\nbegin\n  insert into public.profiles (id, role) values (new.id, ${role});\n  return new;\nend $$;\n`;
    expect(sql(signUp("coalesce(new.raw_user_meta_data->>'role', 'user')"))).toEqual({ "supabase-signup-role": [`${M}:10`] });
    expect(sql(signUp("'user'"))).toEqual({});
    expect(sql(`${T}create policy "admin" on public.orders for select using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');\n`)).toEqual({ "supabase-metadata": [`${M}:8`] });
    expect(sql(`${T}create policy "admin" on public.orders for select using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');\n`)).toEqual({});
    const route = (where: string) => of({ "package.json": "{}", "src/app/api/admin/route.ts": `export async function GET() {\n  const { data: { user } } = await supabase.auth.getUser();\n  if (user?.${where}?.role !== "admin") return new Response(null, { status: 403 });\n  return Response.json(await everything());\n}\n` });
    expect(route("user_metadata")).toEqual({ "supabase-metadata": ["src/app/api/admin/route.ts:3"] });
    expect(route("app_metadata")).toEqual({});
  });
  it("a function with the owner's rights that anyone may call", () => {
    const fn = (body: string, rest = "") => `${T}create or replace function public.mark_order_paid(p_order uuid) returns void language plpgsql security definer set search_path = '' as $$\nbegin\n  ${body}\n  update public.orders set total = 0 where id = p_order;\nend $$;\n${rest}`;
    expect(sql(fn(""))).toEqual({ "supabase-function-open": [`${M}:8`] });
    expect(sql(fn("if auth.uid() is null then raise exception 'no'; end if;"))).toEqual({});
    expect(sql(fn("", "revoke execute on function public.mark_order_paid(uuid) from public, anon, authenticated;\n"))).toEqual({});
    expect(sql(fn("", "do $$ declare fn regprocedure; begin for fn in select p.oid::regprocedure from pg_proc p where p.proname in ('mark_order_paid') loop execute format('revoke execute on function %s from public, anon', fn); end loop; end $$;\n"))).toEqual({});
    expect(sql(fn("perform auth.uid();").replace(" set search_path = ''", ""))).toEqual({ "supabase-function-path": [`${M}:8`] });
    expect(sql(fn("perform auth.uid();").replace(" set search_path = ''", ""), "alter function public.mark_order_paid(uuid) set search_path = '';\n")).toEqual({});
  });
  it("a view over a locked table", () => {
    expect(sql(`${T}create view public.order_list as select id, email from public.orders;\n`)).toEqual({ "supabase-view-open": [`${M}:8`] });
    expect(sql(`${T}create view public.order_list with (security_invoker = true) as select id, email from public.orders;\n`)).toEqual({});
    expect(sql(`${T}create view public.order_totals as select id, total from public.orders;\n`)).toEqual({});
  });
  it("files anyone can replace, files anyone can add, a folder for each user", () => {
    const policy = (p: string) => sql(`create policy "files" on storage.objects ${p};\n`);
    expect(policy("for all using (bucket_id = 'avatars')")).toEqual({ "supabase-storage-write": [`${M}:1`] });
    expect(policy("for insert with check (bucket_id = 'avatars')")).toEqual({ "supabase-storage-add": [`${M}:1`] });
    expect(policy("for delete to authenticated using (bucket_id = 'avatars')")).toEqual({ "supabase-policy-signed-in": [`${M}:1`] });
    expect(policy("for insert to authenticated with check (bucket_id = 'avatars')")).toEqual({});
    expect(policy("for all using (bucket_id = 'avatars' and auth.uid()::text = (storage.foldername(name))[1])")).toEqual({});
    expect(policy("for select using (bucket_id = 'avatars')")).toEqual({});
  });
  it("the service key written out, by what the key itself says", () => {
    const token = (role: string, iss = "supabase") => ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", Buffer.from(JSON.stringify({ iss, ref: "abcdefghijklmnopqrst", role, iat: 1, exp: 2 })).toString("base64url"), RANDOM].join(".");
    const client = (key: string) => of({ "package.json": "{}", "src/lib/admin.ts": `export const db = createClient("https://x.supabase.co", "${key}");\n` });
    expect(client(token("service_role"))).toEqual({ "supabase-service-key": ["src/lib/admin.ts:1"] });
    expect(client(token("anon"))).toEqual({});
    expect(client(token("service_role", "supabase-demo"))).toEqual({});
    expect(of({ "package.json": "{}", "src/lib/admin.ts": "export const key = import.meta.env.VITE_SUPABASE_SERVICE_KEY;\n" })).toEqual({ "supabase-service-public": ["src/lib/admin.ts:1"] });
    const shown = infra.holes(repoOf({ "package.json": "{}", "src/lib/admin.ts": `const key = "${token("service_role")}";\n` })).get("supabase-service-key");
    expect(shown?.[0].text).toBe('const key = "[redacted]";');
    // the public key beside it is not shown either
    const both = infra.holes(repoOf({ "package.json": "{}", "src/lib/admin.ts": `const keys = ["${token("anon")}", "${token("service_role")}"];\n` })).get("supabase-service-key");
    expect(both?.[0].text).toBe('const keys = ["[redacted]", "[redacted]"];');
  });
  it("a server function that asks nobody who they are", () => {
    const fn = (body: string, name = "delete-account", jwt = "false") => of({ "package.json": "{}", "supabase/config.toml": `[functions.${name}]\nverify_jwt = ${jwt}\n`, [`supabase/functions/${name}/index.ts`]: `const cors = { "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };\nDeno.serve(async (req) => {\n  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);\n  ${body}\n  const { id } = await req.json();\n  await db.from("users").delete().eq("id", id);\n  return new Response("ok", { headers: cors });\n});\n` });
    expect(fn("")).toEqual({ "edge-function-open": ["supabase/functions/delete-account/index.ts:2"] });
    expect(fn("", "delete-account", "true")).toEqual({});
    expect(fn('const { data } = await db.auth.getUser(req.headers.get("Authorization")!.slice(7));')).toEqual({});
    expect(fn("", "stripe-webhook")).toEqual({ "edge-webhook-unsigned": ["supabase/functions/stripe-webhook/index.ts:2"] });
    expect(fn("const event = await stripe.webhooks.constructEventAsync(raw, sig, whsec);", "stripe-webhook")).toEqual({});
  });
});

describe("genclass cyber: what a second reader broke, each beside its safe twin", () => {
  const people = (cols: string) => sql(`create table public.entries (id uuid, ${cols});\nalter table public.entries enable row level security;\ncreate policy "all" on public.entries for select using (true);\n`);
  it("the address of a coin or a contract is public, a person's is not", () => {
    expect(people("name text, contract_address text, mint_token text")).toEqual({});
    expect(people("symbol text, address text, token text, price numeric")).toEqual({});
    expect(people("name text, address text")).toEqual({ "supabase-policy-read": [`${M}:3`] });
    expect(people("name text, access_token text")).toEqual({ "supabase-policy-read": [`${M}:3`] });
  });
  it("a schema kept outside supabase/, by what its title says", () => {
    const table = "create table leads (id uuid primary key, name text, email text, phone text);\n";
    const used = { "src/leads.ts": 'export const all = () => supabase.from("leads").select("*");\n' };
    expect(of({ ...PAGE, ...used, "schema.sql": `-- Run this in the Supabase SQL editor\n${table}` })).toEqual({ "supabase-table-open": ["schema.sql:2"] });
    // its age is not known, and a new table starts closed: with nothing that uses it, it can wait
    expect(of({ ...PAGE, "schema.sql": `-- Run this in the Supabase SQL editor\n${table}` })).toEqual({ "supabase-table-unlocked": ["schema.sql:2"] });
    expect(of({ ...PAGE, ...used, "schema.sql": `-- Run this in the Supabase SQL editor\n${table}alter table leads enable row level security;\n` })).toEqual({});
    expect(of({ ...PAGE, ...used, "warehouse.sql": `-- The reporting database\n${table}` })).toEqual({});
  });
  it("a view that shows everybody's sign-in", () => {
    expect(sql("create view public.members as select id, email from auth.users;\n")).toEqual({ "supabase-view-open": [`${M}:1`] });
    expect(sql("create view public.me as select id, email from auth.users where id = auth.uid();\n")).toEqual({});
    expect(sql("create view public.member_count as select count(*) as n from auth.users;\n")).toEqual({});
    expect(sql("create view public.members as select id, email from auth.users;\nrevoke all on public.members from anon, authenticated;\n")).toEqual({});
  });
  it("a role picked at sign-up, when the rules ask for a role that is not admin", () => {
    const role = (value: string) => sql(`create table public.profiles (id uuid primary key references auth.users, name text, role text default 'buyer');\nalter table public.profiles enable row level security;\ncreate table public.payouts (id uuid primary key, total numeric);\nalter table public.payouts enable row level security;\ncreate policy "staff" on public.payouts for select using (exists (select 1 from public.profiles where id = auth.uid() and role = 'staff'));\ncreate function public.new_user() returns trigger language plpgsql security definer set search_path = '' as $$\nbegin\n  insert into public.profiles (id, role) values (new.id, ${value});\n  return new;\nend $$;\n`);
    expect(role("new.raw_user_meta_data->>'role'")).toEqual({ "supabase-signup-role": [`${M}:8`] });
    expect(role("'buyer'")).toEqual({});
  });
  it("Expo puts all of extra in the app, read or not", () => {
    const expo = (extra: string) => of({ "package.json": '{"dependencies":{"expo":"^52.0.0"}}', "app.config.ts": `export default {\n  name: "x",\n  extra: { ${extra} },\n};\n` });
    expect(expo("openaiApiKey: process.env.OPENAI_API_KEY")).toEqual({ "build-key": ["app.config.ts:3"] });
    expect(expo("apiUrl: process.env.API_URL, supabaseAnonKey: process.env.SUPABASE_ANON_KEY, sentryDsn: process.env.SENTRY_DSN")).toEqual({});
  });
  it("Vite: the whole environment read with process.cwd() in the call", () => {
    const vite = (last: string) => of({ "vite.config.ts": `export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, process.cwd()${last});\n  return { define: { "process.env": env } };\n});\n`, "src/ai.ts": "export const ai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });\n" });
    expect(Object.keys(vite(', ""'))).toEqual(["build-key"]);
    expect(vite("")).toEqual({});
  });
  it("a bucket's rule with a list of actions", () => {
    const tf = (who: string, actions: string) => of({ "s3.tf": `resource "aws_s3_bucket_policy" "a" {\n  policy = jsonencode({\n    Statement = [{\n      Effect = "Allow"\n      Principal = ${who}\n      Action = [${actions}]\n      Resource = "arn:aws:s3:::a/*"\n    }]\n  })\n}\n` });
    expect(tf('"*"', '"s3:GetObject", "s3:PutObject"')).toEqual({ "bucket-write": ["s3.tf:6"] });
    expect(tf('"*"', '"s3:GetObject", "s3:ListBucket"')).toEqual({});
    expect(tf("{ AWS = aws_iam_role.app.arn }", '"s3:GetObject", "s3:PutObject"')).toEqual({});
    const yaml = (who: string, actions: string) => of({ "template.yaml": `AWSTemplateFormatVersion: "2010-09-09"\nResources:\n  P:\n    Type: AWS::S3::BucketPolicy\n    Properties:\n      PolicyDocument:\n        Statement:\n          - Effect: Allow\n            Principal: ${who}\n            Action:\n${actions}            Resource: "arn:aws:s3:::a/*"\n` });
    expect(yaml('"*"', "              - s3:GetObject\n              - s3:PutObject\n")).toEqual({ "bucket-write": ["template.yaml:10"] });
    expect(yaml('"*"', "              - s3:GetObject\n")).toEqual({});
    expect(yaml("{ AWS: !GetAtt Role.Arn }", "              - s3:GetObject\n              - s3:PutObject\n")).toEqual({});
  });
});

describe("genclass cyber: Firebase's rules", () => {
  const fire = (rule: string, path = "/{document=**}") => ({ "firestore.rules": `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match ${path} {\n      ${rule}\n    }\n  }\n}\n` });
  it("everything open, everything for whoever is signed in, and rules for each owner", () => {
    expect(of(fire("allow read, write: if true;"))).toEqual({ "firebase-open": ["firestore.rules:5"] });
    expect(of(fire("allow read, write;"))).toEqual({ "firebase-open": ["firestore.rules:5"] });
    expect(of(fire("allow read: if true;"))).toEqual({ "firebase-read": ["firestore.rules:5"] });
    expect(of(fire("allow read, write: if request.auth != null;"))).toEqual({ "firebase-signed-in": ["firestore.rules:5"] });
    expect(of(fire("allow read, write: if false;"))).toEqual({});
    expect(of(fire("allow read, write: if request.auth.uid == userId;", "/users/{userId}"))).toEqual({});
    expect(of(fire("// allow read, write: if true;\n      allow read, write: if isAdmin();"))).toEqual({});
  });
  it("one collection: writing is a hole, reading and a contact form are not", () => {
    expect(of(fire("allow write: if true;", "/products/{id}"))).toEqual({ "firebase-write": ["firestore.rules:5"] });
    expect(of(fire("allow read: if true;\n      allow create: if true;", "/contacts/{id}"))).toEqual({});
  });
  it("test mode says its date, and whether it has passed", () => {
    const files = fire("allow read, write: if request.time < timestamp.date(2027, 1, 30);");
    expect(at(files, "2026-12-29").get("firebase-test-mode")?.[0].note).toBe("open until 2027-01-30");
    const past = at(files, "2027-03-01");
    expect([...past.keys()]).toEqual(["firebase-test-ended"]);
    expect(past.get("firebase-test-ended")?.[0].note).toBe("ran out on 2027-01-30");
  });
  it("storage and the realtime database", () => {
    const storage = (cond: string) => of({ "storage.rules": `service firebase.storage {\n  match /b/{bucket}/o {\n    match /{allPaths=**} {\n      allow read, write: if ${cond};\n    }\n  }\n}\n` });
    expect(storage("true")).toEqual({ "firebase-open": ["storage.rules:4"] });
    expect(storage("false")).toEqual({});
    expect(of({ "database.rules.json": '{\n  "rules": {\n    ".read": true,\n    ".write": true\n  }\n}\n' })).toEqual({ "firebase-open": ["database.rules.json:4"] });
    expect(of({ "database.rules.json": '{\n  "rules": {\n    ".read": true,\n    ".write": "auth.token.admin === true"\n  }\n}\n' })).toEqual({ "firebase-read": ["database.rules.json:3"] });
    expect(of({ "database.rules.json": '{\n  "rules": {\n    "users": { "$uid": { ".read": "auth.uid === $uid", ".write": "auth.uid === $uid" } }\n  }\n}\n' })).toEqual({});
    expect(at({ "database.rules.json": '{ "rules": { ".write": "now < 1801267200000" } }' }, "2026-12-29").get("firebase-test-mode")?.[0].note).toBe("open until 2027-01-30");
  });
});

describe("genclass cyber: containers", () => {
  const db = (ports: string, password = "${POSTGRES_PASSWORD}") => `services:\n  web:\n    build: .\n    ports:\n      - "80:3000"\n  db:\n    image: postgres:16\n    environment:\n      POSTGRES_PASSWORD: ${password}\n${ports}`;
  it("a database port on every address of a server, and on a developer's computer", () => {
    expect(of({ "docker-compose.prod.yml": db('    ports:\n      - "5432:5432"\n') })).toEqual({ "compose-db-open": ["docker-compose.prod.yml:11"] });
    expect(of({ "docker-compose.prod.yml": db('    ports:\n      - "127.0.0.1:5432:5432"\n') })).toEqual({});
    expect(of({ "docker-compose.prod.yml": db('    expose:\n      - "5432"\n') })).toEqual({});
    expect(of({ "docker-compose.prod.yml": db("    ports:\n      - target: 5432\n        published: 5432\n") })).toEqual({ "compose-db-open": ["docker-compose.prod.yml:11"] });
    expect(of({ "docker-compose.yml": 'services:\n  db:\n    image: postgres:16\n    environment:\n      - POSTGRES_PASSWORD=postgres\n    ports: ["5432:5432"]\n' })).toEqual({ "compose-db-local": ["docker-compose.yml:6"] });
    expect(of({ "docker-compose.dev.yml": db('    ports:\n      - "127.0.0.1:5432:5432"\n', "postgres") })).toEqual({});
  });
  it("a password everyone tries, never shown", () => {
    const found = infra.holes(repoOf({ "docker-compose.prod.yml": db("", "postgres") })).get("compose-password");
    expect(found?.map((p) => p.text)).toEqual(["POSTGRES_PASSWORD: [redacted]"]);
    expect(of({ "docker-compose.prod.yml": db("", "${POSTGRES_PASSWORD:?set it}") })).toEqual({});
  });
  it("Docker's own socket in a web app, not in the tools that need it", () => {
    const socket = (service: string) => of({ "docker-compose.prod.yml": `services:\n${service}    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n` });
    expect(socket("  web:\n    build: .\n")).toEqual({ "docker-socket": ["docker-compose.prod.yml:5"] });
    expect(socket("  proxy:\n    image: traefik:v3\n")).toEqual({});
    expect(of({ "docker-compose.prod.yml": "services:\n  web:\n    build: .\n    privileged: true\n" })).toEqual({ "docker-privileged": ["docker-compose.prod.yml:4"] });
  });
  it("a secret in the image, root, and the whole folder served", () => {
    const docker = (text: string, more = {}) => of({ Dockerfile: text, ...more });
    expect(docker(`FROM nginx:alpine\nENV STRIPE_SECRET_KEY=${RANDOM}\n`)).toEqual({ "docker-secret": ["Dockerfile:2"] });
    expect(docker("FROM nginx:alpine\nENV STRIPE_SECRET_KEY=build-placeholder\nENV NEXT_PUBLIC_KEY=abc\n")).toEqual({});
    expect(docker("FROM nginx:alpine\nARG API_SECRET\nENV API_SECRET=$API_SECRET\n")).toEqual({ "docker-secret-arg": ["Dockerfile:3"] });
    expect(docker("FROM node:22 AS build\nARG API_SECRET\nENV API_SECRET=$API_SECRET\nFROM nginx:alpine\nCOPY --from=build /app/dist /usr/share/nginx/html\n")).toEqual({});
    expect(docker('FROM node:22-alpine\nWORKDIR /app\nCOPY . .\nCMD ["node", "server.js"]\n')).toEqual({ "docker-root": ["Dockerfile:1"] });
    expect(docker('FROM node:22-alpine AS base\nUSER node\nFROM base\nCMD ["node", "server.js"]\n')).toEqual({});
    expect(docker("FROM nginx:alpine\nCOPY . /usr/share/nginx/html\n")).toEqual({ "folder-served": ["Dockerfile:2"] });
    expect(docker("FROM nginx:alpine\nCOPY . /usr/share/nginx/html\n", { ".dockerignore": ".git\n.env*\nnode_modules\n" })).toEqual({});
    expect(docker("FROM nginx:alpine\nCOPY dist /usr/share/nginx/html\n")).toEqual({});
    expect(docker("FROM php:8.3-fpm\nUSER www-data\nCOPY . /var/www/html\n")).toEqual({});
  });
});

describe("genclass cyber: web servers and cloud templates", () => {
  const nginx = (inside: string) => of({ "deploy/nginx.conf": `server {\n  listen 443 ssl;\n  ${inside}\n}\n` });
  it("nginx: a way out of the folder, a listing, old TLS, any address", () => {
    expect(nginx("location /static {\n    alias /srv/app/static/;\n  }")).toEqual({ "nginx-alias": ["deploy/nginx.conf:3"] });
    expect(nginx("location /static/ {\n    alias /srv/app/static/;\n  }")).toEqual({});
    expect(nginx("location = /logo.png {\n    alias /srv/app/logo.png;\n  }")).toEqual({});
    expect(nginx("autoindex on;")).toEqual({ "listing-on": ["deploy/nginx.conf:3"] });
    expect(nginx("# autoindex on;\n  autoindex off;")).toEqual({});
    expect(nginx("ssl_protocols TLSv1 TLSv1.1 TLSv1.2;")).toEqual({ "tls-old": ["deploy/nginx.conf:3"] });
    expect(nginx("ssl_protocols TLSv1.2 TLSv1.3;")).toEqual({});
    expect(nginx("location /proxy {\n    proxy_pass $arg_url;\n  }")).toEqual({ "proxy-any": ["deploy/nginx.conf:4"] });
    expect(nginx("location /api/ {\n    proxy_pass http://backend:8000;\n    proxy_set_header Host $http_host;\n  }")).toEqual({});
    expect(of({ Caddyfile: "example.com {\n  root * /srv\n  file_server browse\n}\n" })).toEqual({ "listing-on": ["Caddyfile:3"] });
    expect(of({ ".htaccess": "Options +Indexes\n" })).toEqual({ "listing-on": [".htaccess:1"] });
    expect(of({ ".htaccess": "Options -Indexes\n" })).toEqual({});
  });
  it("nginx in front of a PHP project: its folder, or the public one in it", () => {
    const php = (root: string, more = "") => of({ "index.php": "<?php\n", "composer.json": "{}", "nginx.conf": `server {\n  root ${root};\n  location ~ \\.php$ {\n    fastcgi_pass app:9000;\n  }\n${more}}\n` });
    expect(php("/var/www/shop")).toEqual({ "folder-served": ["nginx.conf:2"] });
    expect(php("/var/www/shop/public")).toEqual({});
    expect(php("/var/www/shop", "  location ~ /\\. {\n    deny all;\n  }\n")).toEqual({});
  });
  it("phpinfo, not a comment about it", () => {
    expect(of({ "public/info.php": "<?php\nphpinfo();\n" })).toEqual({ phpinfo: ["public/info.php:2"] });
    expect(of({ "public/info.php": "<?php\n// phpinfo();\necho 'phpinfo()';\n" })).toEqual({});
  });
  const group = (port: number, cidr: string, way = "ingress") => `resource "aws_security_group" "db" {\n  ${way} {\n    from_port   = ${port}\n    to_port     = ${port}\n    protocol    = "tcp"\n    cidr_blocks = [${cidr}]\n  }\n}\n`;
  it("Terraform: who may connect, with a variable's own default", () => {
    expect(of({ "infra/main.tf": group(5432, '"0.0.0.0/0"') })).toEqual({ "cloud-db-open": ["infra/main.tf:2"] });
    expect(of({ "infra/main.tf": group(22, "var.from"), "infra/variables.tf": 'variable "from" {\n  default = "0.0.0.0/0"\n}\n' })).toEqual({ "cloud-admin-open": ["infra/main.tf:2"] });
    expect(of({ "infra/main.tf": group(22, "var.from"), "infra/variables.tf": 'variable "from" {\n  type = string\n}\n' })).toEqual({});
    expect(of({ "infra/main.tf": group(443, '"0.0.0.0/0"') })).toEqual({});
    expect(of({ "infra/main.tf": group(5432, '"0.0.0.0/0"', "egress") })).toEqual({});
    const google = (port: string) => of({ "infra/main.tf": `resource "google_compute_firewall" "in" {\n  source_ranges = ["0.0.0.0/0"]\n  allow {\n    protocol = "tcp"\n    ports    = ["${port}"]\n  }\n}\n` });
    expect(google("3306")).toEqual({ "cloud-db-open": ["infra/main.tf:1"] });
    expect(google("443")).toEqual({});
    expect(of({ "infra/main.tf": 'resource "aws_db_instance" "main" {\n  engine              = "postgres"\n  publicly_accessible = true\n}\n' })).toEqual({ "cloud-db-public": ["infra/main.tf:3"] });
  });
  it("Terraform: a role that may do everything, a bucket anyone writes to", () => {
    const role = (action: string, resource: string) => of({ "infra/iam.tf": `resource "aws_iam_policy" "app" {\n  policy = jsonencode({\n    Statement = [{\n      Effect   = "Allow"\n      Action   = "${action}"\n      Resource = "${resource}"\n    }]\n  })\n}\n` });
    expect(role("*", "*")).toEqual({ "iam-star": ["infra/iam.tf:5"] });
    expect(role("s3:GetObject", "*")).toEqual({});
    expect(of({ "infra/s3.tf": 'resource "aws_s3_bucket_acl" "files" {\n  acl = "public-read-write"\n}\n' })).toEqual({ "bucket-write": ["infra/s3.tf:2"] });
    expect(of({ "infra/s3.tf": 'resource "aws_s3_bucket_acl" "files" {\n  acl = "private"\n}\n' })).toEqual({});
  });
  it("CloudFormation: what comes in, not what goes out", () => {
    const stack = (way: string, port: string) => of({ "infra/template.yml": `AWSTemplateFormatVersion: "2010-09-09"\nResources:\n  Group:\n    Type: AWS::EC2::SecurityGroup\n    Properties:\n      SecurityGroup${way}:\n        - ${port}\n          CidrIp: 0.0.0.0/0\n` });
    expect(stack("Ingress", "IpProtocol: tcp\n          FromPort: 3306\n          ToPort: 3306")).toEqual({ "cloud-db-open": ["infra/template.yml:10"] });
    expect(stack("Ingress", "IpProtocol: tcp\n          FromPort: 443\n          ToPort: 443")).toEqual({});
    expect(stack("Egress", "IpProtocol: -1")).toEqual({});
    const serverless = (action: string) => of({ "serverless.yml": `service: shop\nprovider:\n  name: aws\n  iam:\n    role:\n      statements:\n        - Effect: Allow\n          Action: ${action}\n          Resource: "*"\n` });
    expect(serverless('"*"')).toEqual({ "iam-star": ["serverless.yml:8"] });
    expect(serverless('"dynamodb:GetItem"')).toEqual({});
  });
});

describe("genclass cyber: hosting settings and keys in them", () => {
  const next = (inside: string) => of({ "next.config.ts": `const nextConfig = {\n  ${inside}\n};\nexport default nextConfig;\n` });
  it("Next.js: source maps, pictures from anywhere, a proxy to anywhere", () => {
    expect(next("productionBrowserSourceMaps: true,")).toEqual({ "source-maps": ["next.config.ts:2"] });
    expect(next('images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },')).toEqual({ "image-any": ["next.config.ts:2"] });
    expect(next('images: { dangerouslyAllowLocalIP: true, remotePatterns: [{ hostname: "**" }] },')).toEqual({ "image-local": ["next.config.ts:2"] });
    expect(next('images: { remotePatterns: [{ protocol: "https", hostname: "**.supabase.co" }] },')).toEqual({});
    expect(next('images: { unoptimized: true, remotePatterns: [{ hostname: "**" }] },')).toEqual({});
    expect(next('async rewrites() {\n    return [{ source: "/proxy/:url*", destination: "https://:url*" }];\n  },')).toEqual({ "proxy-any": ["next.config.ts:3"] });
    expect(next('async rewrites() {\n    return [{ source: "/api/:path*", destination: "https://api.example.com/:path*" }];\n  },')).toEqual({});
  });
  it("Vite and Next.js: a key the build writes into the page, only when the page reads it", () => {
    const vite = (define: string, code = "const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });\n") => of({ "vite.config.ts": `export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, ".", "");\n  return {\n    define: {\n      ${define}\n    },\n  };\n});\n`, "services/gemini.ts": code });
    expect(vite("'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),")).toEqual({ "build-key": ["vite.config.ts:5"] });
    expect(vite("'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),", "export const x = 1;\n")).toEqual({});
    expect(vite("'process.env.API_URL': JSON.stringify(env.API_URL),")).toEqual({});
    expect(vite("'process.env': env,")).toEqual({ "build-key": ["vite.config.ts:5"] });
    expect(vite("'process.env': {},")).toEqual({});
    const env = { "next.config.js": "module.exports = {\n  env: { OPENAI_API_KEY: process.env.OPENAI_API_KEY },\n};\n" };
    expect(of({ ...env, "src/components/chat.tsx": '"use client";\nconst key = process.env.OPENAI_API_KEY;\n' })).toEqual({ "build-key": ["next.config.js:2"] });
    expect(of({ ...env, "src/app/api/chat/route.ts": "const key = process.env.OPENAI_API_KEY;\n" })).toEqual({});
    expect(of({ "vite.config.ts": "export default { build: { sourcemap: true } };\n" })).toEqual({ "source-maps": ["vite.config.ts:1"] });
    expect(of({ "vite.config.ts": 'export default { build: { sourcemap: "hidden" } };\n' })).toEqual({});
  });
  it("Vercel, Netlify and headers", () => {
    expect(of({ "vercel.json": '{ "rewrites": [{ "source": "/p/(.*)", "destination": "https://$1" }] }' })).toEqual({ "proxy-any": ["vercel.json:1"] });
    expect(of({ "vercel.json": '{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }' })).toEqual({});
    expect(of({ "netlify.toml": '[[redirects]]\n  from = "/cors/*"\n  to = "https://:splat"\n  status = 200\n' })).toEqual({ "proxy-any": ["netlify.toml:3"] });
    expect(of({ "netlify.toml": '[[redirects]]\n  from = "/api/*"\n  to = "https://api.example.com/:splat"\n  status = 200\n' })).toEqual({});
    expect(of({ "public/_headers": "/*\n  Access-Control-Allow-Origin: *\n  Access-Control-Allow-Credentials: true\n" })).toEqual({ "cors-star": ["public/_headers:2"] });
    expect(of({ "public/_headers": "/fonts/*\n  Access-Control-Allow-Origin: *\n" })).toEqual({});
  });
  it("GraphQL that always shows itself", () => {
    const server = (v: string) => of({ "package.json": "{}", "src/server.ts": `const server = new ApolloServer({ typeDefs, resolvers, introspection: ${v} });\n` });
    expect(server("true")).toEqual({ "graphql-open": ["src/server.ts:1"] });
    expect(server('process.env.NODE_ENV !== "production"')).toEqual({});
  });
  it("a key's value in a settings file: its name, never the value", () => {
    const worker = (vars: string) => infra.holes(repoOf({ "wrangler.toml": `name = "shop"\n[vars]\n${vars}\n` })).get("config-key");
    // a comment that says the value is public: somebody looked
    expect(worker(`# The app's key. Public, like every app key.\nAPP_TOKEN = "${RANDOM}"`)).toBeUndefined();
    expect(worker(`# Never make this public.\nAPP_TOKEN = "${RANDOM}"`)?.length).toBe(1);
    expect(worker(`SHOPIFY_API_KEY = "${RANDOM}"`)).toBeUndefined();
    const found = worker(`JWT_SECRET = "${RANDOM}"`);
    expect(found).toEqual([{ file: "wrangler.toml", line: 3, text: 'JWT_SECRET = "[hidden]"', note: "JWT_SECRET" }]);
    expect(worker('JWT_SECRET = "change-me-in-production"')).toBeUndefined();
    expect(worker(`TURNSTILE_SITE_KEY = "${RANDOM}"\nSUPABASE_ANON_KEY = "${RANDOM}"`)).toBeUndefined();
    expect(infra.holes(repoOf({ "wrangler.toml": `[env.dev.vars]\nJWT_SECRET = "${RANDOM}"\n` })).size).toBe(0);
    const secret = (kind: string, value: string) => of({ "k8s/secrets.yaml": `apiVersion: v1\nkind: ${kind}\nmetadata:\n  name: shop\nstringData:\n  password: ${value}\n` });
    expect(secret("Secret", RANDOM)).toEqual({ "config-key": ["k8s/secrets.yaml:6"] });
    expect(secret("SealedSecret", RANDOM)).toEqual({});
    expect(secret("Secret", "prod-db-creds-2024")).toEqual({});
    expect(secret("Secret", Buffer.from("change-me-please-1").toString("base64"))).toEqual({});
    expect(of({ "wrangler.jsonc": `{\n  // settings\n  "vars": { "API_TOKEN": "${RANDOM}" }\n}\n` })).toEqual({ "config-key": ["wrangler.jsonc:3"] });
  });
  it("key files and the registry's token", () => {
    const account = { "config/firebase-adminsdk.json": `{\n  "type": "service_account",\n  "private_key": "${PEM}\\n${B64}\\n-----END"\n}\n` };
    expect(of(account)).toEqual({ "private-key": ["config/firebase-adminsdk.json:3"] });
    expect(JSON.stringify([...infra.holes(repoOf(account)).values()])).not.toContain(RANDOM);
    expect(of({ "android/app/google-services.json": '{ "project_info": { "project_id": "x" }, "api_key": [{ "current_key": "x" }] }' })).toEqual({});
    expect(of({ "certs/server.key": `${PEM}\n${B64}\n` })).toEqual({ "private-key": ["certs/server.key:1"] });
    expect(of({ "certs/ca.pem": `-----BEGIN CERTIFICATE-----\n${B64}\n` })).toEqual({});
    const npm = infra.holes(repoOf({ ".npmrc": `//registry.npmjs.org/:_authToken=${RANDOM}\n` })).get("npm-token");
    expect(npm?.[0].text).toBe("//registry.npmjs.org/:_authToken=[redacted]");
    expect(of({ ".npmrc": "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n" })).toEqual({});
  });
});

describe("genclass cyber: the words of these rules", () => {
  it("are short, plain and complete", () => {
    for (const [id, r] of Object.entries(infra.RULES)) {
      expect(r.title.length, id).toBeLessThan(80);
      expect(`${r.title} ${r.why} ${r.fix}`, id).not.toMatch(/[\u2013\u2014]|\bAI\b/);
      expect(r.cwe.every((c) => /^CWE-\d+$/.test(c)) && r.cwe.length > 0, id).toBe(true);
    }
  });
  it("finish quickly on a file made to be slow", () => {
    const t = cpu();
    of({ ...PAGE, [M]: `${"create table t (a int, ".repeat(3000)}${"(".repeat(5000)}${"$a$ ' ".repeat(3000)}`, "deploy/nginx.conf": `server { ${"location /a".repeat(8000)} `, "firestore.rules": `service cloud.firestore { ${"match /a{b}".repeat(5000)} allow ${"read, ".repeat(5000)}`, "docker-compose.yml": `services:\n${"  a: b: c:".repeat(4000)}`, "infra/main.tf": `${'"Action" = "*" {'.repeat(3000)}` });
    expect(cpu() - t).toBeLessThan(2500);
  });
});
