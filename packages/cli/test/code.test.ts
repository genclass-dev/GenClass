// Where in a folder's code the thing a visitor met is (src/code.mjs): pages by their framework's rule or their router,
// elements by id and words, requests by both ends. Every case is a small folder on disk, as a person's would be.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { changedBefore, elementPlaces, fileRoute, pageAsks, pageFiles, readCode, requestPlaces, routeScore, usedBy, wordRuns } from "../src/code.mjs";
import { isolate, tempDir, write } from "./helpers.js";

isolate();
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const folder = (files: Record<string, string>) => {
  const dir = tempDir();
  write(dir, files);
  return readCode(dir) as Any;
};
const pageOf = (code: Any, route: string) => pageFiles(code, route).map((p: Any) => (p.text ? `${p.file}:${p.line}` : p.file));
const where = (list: Any[]) => list.map((p) => `${p.by ? `${p.by} ` : ""}${p.file}:${p.line}`);

describe("the file behind a page's address (src/code.mjs pageFiles)", () => {
  it("the framework's own rule names it", () => {
    for (const [file, route] of [
      ["src/app/(shop)/products/[slug]/page.tsx", "products/*"],
      ["app/page.tsx", ""],
      ["pages/blog/[...rest].js", "blog/**"],
      ["src/routes/(app)/cart/+page.svelte", "cart"],
      ["app/routes/orders.$id.tsx", "orders/*"],
      ["app/routes/_index.tsx", ""],
      ["pages/account/index.vue", "account"],
      ["src/pages/about.astro", "about"],
      ["public/pricing.html", "pricing"],
      ["contact.php", "contact"],
    ] as const)
      expect([file, fileRoute(file)?.join("/")]).toEqual([file, route]);
    for (const file of ["pages/api/cart.ts", "pages/_app.tsx", "src/lib/money.ts"]) expect(fileRoute(file)).toBeNull();
  });

  it("a page with its own file wins over the one that takes any address", () => {
    expect(routeScore(["products", "new"], ["products", "new"])).toBeGreaterThan(routeScore(["products", "*"], ["products", "new"]));
    expect(routeScore(["products"], ["products", "new"])).toBe(0);
    const code = folder({ "app/products/[id]/page.tsx": "x", "app/products/new/page.tsx": "x", "app/layout.tsx": "x" });
    expect(pageOf(code, "/products/new")).toEqual(["app/products/new/page.tsx"]);
    expect(pageOf(code, "/products/:id")).toEqual(["app/products/[id]/page.tsx"]);
    expect(pageOf(code, "/nowhere")).toEqual([]);
  });

  it("a router's component, whether imported at the top or on demand", () => {
    const code = folder({
      "src/App.jsx": 'import { Checkout } from "./pages-of/Checkout";\nexport default () => <Routes><Route path="/checkout" element={<Checkout />} /></Routes>;\n',
      "src/pages-of/Checkout.jsx": "export const Checkout = () => null;\n",
      "src/router.ts": 'export const routes = [{ path: "/orders/:id", component: () => import("./views/Order.vue") }];\n',
      "src/views/Order.vue": "<template></template>\n",
    });
    expect(pageOf(code, "/checkout")).toEqual(["src/pages-of/Checkout.jsx"]);
    expect(pageOf(code, "/orders/:id")).toEqual(["src/views/Order.vue"]);
  });

  it("a server that names its pages: Express, Flask, Django, Laravel, a plain switch", () => {
    for (const [file, text, line] of [
      ["server.js", 'const app = express();\napp.get("/pricing", (q, r) => r.send(page));\n', 2],
      ["app.py", '@app.route("/pricing")\ndef pricing():\n    return page\n', 1],
      ["shop/urls.py", 'urlpatterns = [\n    path("pricing/", views.pricing),\n]\n', 2],
      ["routes/web.php", "<?php\nRoute::get('/pricing', [Page::class, 'show']);\n", 2],
      ["src/worker.ts", 'switch (url.pathname) {\n  case "/pricing":\n    return page();\n}\n', 2],
      ["src/worker.ts", 'if (url.pathname === "/pricing") return page();\n', 1],
    ] as const)
      expect([file, ...pageOf(folder({ [file]: text }), "/pricing")]).toEqual([file, `${file}:${line}`]);
  });

  it("nothing found is an empty list, and so is an address several sites of one repository have", () => {
    const four = Object.fromEntries(["a", "b", "c", "d"].map((s) => [`sites/${s}/app/cart/page.tsx`, "x"]));
    expect(pageOf(folder(four), "/cart")).toEqual([]);
    expect(pageOf(folder({ "src/lib/x.ts": "x" }), "/cart")).toEqual([]);
  });
});

describe("the line behind an element (src/code.mjs elementPlaces)", () => {
  const SHOP = {
    "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
    "src/app/checkout/page.tsx": 'import { PayForm } from "@/components/pay-form";\nexport default () => <PayForm />;\n',
    "src/components/pay-form.tsx": 'export function PayForm() {\n  return (\n    <form>\n      <button id="pay-now" type="submit">\n        Place order\n      </button>\n      <button>Save</button>\n    </form>\n  );\n}\n',
    "src/components/unused.tsx": "// Place order is written here too\nexport const X = () => <button>Save</button>;\n",
    "src/components/other.tsx": "export const Y = () => <button>Save</button>;\n",
  };
  const used = (code: Any, route: string) => usedBy(code, pageFiles(code, route));

  it("by its id, then by its words, in a file the page uses", () => {
    const code = folder(SHOP);
    expect([...used(code, "/checkout").keys()]).toEqual(["src/app/checkout/page.tsx", "src/components/pay-form.tsx"]);
    expect(where(elementPlaces(code, { label: "", key: "button#pay-now" }, used(code, "/checkout")))).toEqual(["src/components/pay-form.tsx:4"]);
    // a comment with the same words is not on the page
    expect(where(elementPlaces(code, { label: "Place order", key: "form > button" }, used(code, "/checkout")))).toEqual(["src/components/pay-form.tsx:5"]);
  });

  it("a word that is everywhere counts only where the page uses it", () => {
    const code = folder(SHOP);
    expect(where(elementPlaces(code, { label: "Save", key: "button" }, used(code, "/checkout")))).toEqual(["src/components/pay-form.tsx:7"]);
    expect(elementPlaces(code, { label: "Save", key: "button" })).toEqual([]);
  });

  it("numbers and prices in the words are what changes, not what to look for", () => {
    expect(wordRuns("Show image 2 of 6").map((r: string[]) => r.join(" "))).toEqual(["Show image"]);
    expect(wordRuns("$12.84 Add to cart").map((r: string[]) => r.join(" "))).toEqual(["Add to cart"]);
    const code = folder({ "src/gallery.tsx": "export const G = ({ i, n }) => (\n  <button aria-label={`Show image ${i} of ${n}`} />\n);\n" });
    expect(where(elementPlaces(code, { label: "Show image 2 of 6", key: "button" }))).toEqual(["src/gallery.tsx:2"]);
  });

  it("words kept in a translations file lead to the line with their key", () => {
    const code = folder({ "src/locales/en.json": '{ "checkout": { "submit": "Place order" } }', "src/pay.tsx": 'export const P = () => {\n  const { t } = useTranslation();\n  return <button>{t("checkout.submit")}</button>;\n};\n' });
    expect(where(elementPlaces(code, { label: "Place order", key: "button" }))).toEqual(["src/pay.tsx:3"]);
  });
});

describe("the two ends of a request (src/code.mjs requestPlaces)", () => {
  it("where the page asks and where the server answers", () => {
    const code = folder({
      "src/cart.ts": 'export const add = (id: string) =>\n  fetch(`/api/cart/${id}`, { method: "POST" });\n',
      "src/app/api/cart/[id]/route.ts": "import x from 'x';\nexport async function GET() {}\nexport async function POST() {}\n",
    });
    expect(where(requestPlaces(code, "POST", "/api/cart/:id"))).toEqual(["asks src/cart.ts:2", "answers src/app/api/cart/[id]/route.ts:3"]);
  });

  it("the call is chosen over an example that only names the address", () => {
    const code = folder({
      "src/a-sample.ts": 'export const SAMPLE = { method: "POST", path: "/api/projects", took: 120 };\n',
      "src/new.ts": 'export const make = (name) => gcPost("/api/projects", { name });\n',
      "src/server.ts": 'switch (path) {\n  case "/api/projects":\n    return create();\n}\n',
    });
    expect(where(requestPlaces(code, "POST", "/api/projects"))).toEqual(["asks src/new.ts:1", "answers src/server.ts:2"]);
  });

  it("a plain read of the same address is not the call that sent something", () => {
    const code = folder({ "src/apps.ts": 'export const list = () => fetch("/api/projects", { cache: "no-store" }).then(read);\nexport const make = () => fetch("/api/projects", { method: "POST" });\n' });
    expect(where(requestPlaces(code, "POST", "/api/projects"))).toEqual(["asks src/apps.ts:2"]);
  });

  it("one file that asks twice gives both lines: which of the two it was is not known", () => {
    const code = folder({ "src/pay.ts": 'export const saved = () => fetch("/api/shipping", { method: "POST" });\nexport const typed = () => fetch("/api/shipping", { method: "POST" });\n' });
    expect(where(requestPlaces(code, "POST", "/api/shipping"))).toEqual(["asks src/pay.ts:1", "asks src/pay.ts:2"]);
  });

  it("what a page asks its server for, from the files it is made of", () => {
    const code = folder({
      "src/pages/checkout.jsx": 'import { load } from "../pay";\nexport default () => load();\n',
      "src/pay.js": 'export const load = () => fetch("/api/checkout", { method: "POST" });\nexport const one = (id) => api.get(`/api/orders/${id}`);\n// fetch("/api/old")\nconst css = url("/x.png");\n',
      "src/other.js": 'export const no = () => fetch("/api/other");\n',
    });
    expect(pageAsks(code, usedBy(code, pageFiles(code, "/checkout"))).map((p: Any) => [p.path, p.file, p.line])).toEqual([["/api/checkout", "src/pay.js", 1], ["/api/orders/:id", "src/pay.js", 2]]);
  });

  it("a page asked for by its address is answered by that page; an unknown address by nothing", () => {
    const code = folder({ "app/products/[id]/page.tsx": "x" });
    expect(where(requestPlaces(code, "GET", "/products/:id"))).toEqual(["answers app/products/[id]/page.tsx:1"]);
    expect(requestPlaces(code, "POST", "/api/none")).toEqual([]);
    expect(requestPlaces(code, "GET", "/")).toEqual([]);
  });
});

describe("what is read of a folder, and its history (src/code.mjs readCode, changedBefore)", () => {
  it("source files only: no settings with secrets, tests, built output or dependencies", () => {
    const code = folder({ ".env": "KEY=1", ".env.local.ts": "x", "src/a.ts": "a", "src/a.test.ts": "x", "dist/a.js": "x", "node_modules/p/i.js": "x", "tests/b.ts": "x", "vite.config.ts": "x", "key.pem": "x", "public/v.min.js": "x" });
    expect([...code.files.keys()].filter((f: string) => f !== ".env.local.ts")).toEqual(["src/a.ts"]);
    expect(code.files.has(".env.local.ts")).toBe(false);
  });

  it("the commits that changed a file in the days before a problem began", () => {
    const dir = tempDir();
    const git = (args: string[], at = "2026-12-10T10:00:00Z") => spawnSync("git", args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    git(["init", "-q"]);
    for (const [k, v] of [["user.email", "a@example.com"], ["user.name", "A"], ["commit.gpgsign", "false"]]) git(["config", k!, v!]);
    for (const [text, at, says] of [["1", "2026-12-01T10:00:00Z", "first"], ["2", "2026-12-10T10:00:00Z", "new pay button"], ["3", "2026-12-20T10:00:00Z", "later"]] as const) {
      write(dir, { "pay.ts": text });
      git(["add", "-A"], at);
      git(["commit", "-qm", says], at);
    }
    expect(changedBefore(dir, "pay.ts", "2026-12-11T00:00:00Z").map((k: Any) => [k.day, k.subject])).toEqual([["2026-12-10", "new pay button"]]);
    expect(changedBefore(dir, "pay.ts", "2026-12-08T00:00:00Z")).toEqual([]);
    expect(changedBefore(dir, "pay.ts", "nonsense")).toEqual([]);
    expect(changedBefore(tempDir(), "pay.ts", "2026-12-11T00:00:00Z")).toEqual([]);
  });
});
