// `genclass cyber`: what one person writes that runs in another's browser, and settings that open a door
// (src/cyber/page.mjs). Every hole has a safe twin.
import { describe, expect, it } from "vitest";
import * as page from "../src/cyber/page.mjs";
import { isolate } from "./helpers.js";
import { growth, named } from "./cyber-repo.js";

isolate();
const app = (files: Record<string, string>) => named(page, files);
/** The rules named, without their places. */
const ids = (files: Record<string, string>) => Object.keys(app(files)).sort();

describe("genclass cyber: text people type, printed as HTML by a page", () => {
  it.each([
    ["Svelte", "src/routes/bookings/+page.svelte", "<p>{@html data.booking.note.replaceAll('\\n', '<br>')}</p>\n", "<p>{data.booking.note}</p>\n"],
    ["Vue", "components/CommentList.vue", '<template>\n  <li v-for="c in comments" :key="c.id" v-html="c.body"></li>\n</template>\n', '<template>\n  <li v-for="c in comments" :key="c.id" v-html="DOMPurify.sanitize(c.body)"></li>\n</template>\n'],
    ["Astro", "src/pages/reviews.astro", "---\nconst reviews = await db.all();\n---\n{reviews.map((r) => <p set:html={r.text} />)}\n", "---\nconst reviews = await db.all();\n---\n{reviews.map((r) => <p>{r.text}</p>)}\n"],
    ["React", "src/components/Profile.tsx", "export function Profile({ user }) {\n  return <div dangerouslySetInnerHTML={{ __html: user.bio }} />;\n}\n", "export function Profile({ user }) {\n  return <div dangerouslySetInnerHTML={{ __html: sanitizeHtml(user.bio) }} />;\n}\n"],
    ["Angular", "src/app/ticket.component.ts", "@Component({})\nexport class TicketComponent {\n  show(ticket) {\n    this.html = this.sanitizer.bypassSecurityTrustHtml(ticket.message);\n  }\n}\n", "@Component({})\nexport class TicketComponent {\n  show(ticket) {\n    this.html = ticket.message;\n  }\n}\n"],
    ["Thymeleaf", "src/main/resources/templates/messages.html", '<article th:each="m : ${thread}">\n<p th:utext="${#strings.replace(m.body, \'a\', \'b\')}"></p></article>\n', '<article th:each="m : ${thread}">\n<p th:text="${m.body}"></p></article>\n'],
    ["Jinja", "app/templates/tickets.html", "{% for t in tickets %}\n<p>{{ t.description|safe }}</p>{% endfor %}\n", "{% for t in tickets %}\n<p>{{ t.description|escape|safe }}</p>{% endfor %}\n"],
    ["Jinja, escaping switched off", "app/templates/ticket.html", "{% autoescape false %}\n<p>{{ ticket.comment }}</p>\n{% endautoescape %}\n", "{% autoescape true %}\n<p>{{ ticket.comment }}</p>\n{% endautoescape %}\n"],
    ["Blade", "resources/views/customers/show.blade.php", "<h1>x</h1>\n<p>{!! nl2br($customer->notes) !!}</p>\n", "<h1>x</h1>\n<p>{!! nl2br(e($customer->notes)) !!}</p>\n"],
    ["ERB raw", "app/views/orders/show.html.erb", "<h1>x</h1>\n<p><%= raw @order.note %></p>\n", "<h1>x</h1>\n<p><%= simple_format(@order.note) %></p>\n"],
    ["ERB html_safe", "app/views/comments/_comment.html.erb", "<h1>x</h1>\n<p><%= comment.body.html_safe %></p>\n", "<h1>x</h1>\n<p><%= sanitize comment.body %></p>\n"],
    ["ERB ==", "app/views/profiles/show.html.erb", "<h1>x</h1>\n<p><%== @user.bio %></p>\n", "<h1>x</h1>\n<p><%= @user.bio %></p>\n"],
    ["EJS", "views/guestbook.ejs", "<% entries.forEach((entry) => { %>\n<p><%- entry.message %></p><% }) %>\n", "<% entries.forEach((entry) => { %>\n<p><%= entry.message %></p><% }) %>\n"],
    ["Handlebars", "views/comments.hbs", "{{#each comments}}\n<p>{{{this.body}}}</p>{{/each}}\n", "{{#each comments}}\n<p>{{this.body}}</p>{{/each}}\n"],
    ["Twig", "templates/review/show.html.twig", "<h1>x</h1>\n<p>{{ review.comment|raw }}</p>\n", "<h1>x</h1>\n<p>{{ review.comment|striptags|raw }}</p>\n"],
    ["Razor", "Views/Tickets/Details.cshtml", "<h1>x</h1>\n<p>@Html.Raw(Model.Comment)</p>\n", "<h1>x</h1>\n<p>@Model.Comment</p>\n"],
    ["Pug", "views/profile.pug", "h1 x\np!= user.bio\n", "h1 x\np= user.bio\n"],
    ["plain PHP", "public/patients.php", "<h1>x</h1>\n<td><?= nl2br($patient['notes']) ?></td>\n", "<h1>x</h1>\n<td><?= nl2br(htmlspecialchars($patient['notes'])) ?></td>\n"],
    ["PHP echo", "public/comments.php", "<ul>\n<?php while ($row = $list->fetch_assoc()) { echo \"<li>\" . $row['comment'] . \"</li>\"; } ?>\n</ul>\n", "<ul>\n<?php while ($row = $list->fetch_assoc()) { echo \"<li>\" . htmlspecialchars($row['comment']) . \"</li>\"; } ?>\n</ul>\n"],
  ])("%s", (_name, file, hole, safe) => {
    expect(app({ [file]: hole })).toEqual({ "html-typed": [`${file}:${file.endsWith("t.tsx") || file.endsWith("e.tsx") || /\.(?:html|blade\.php|html\.erb|ejs|hbs|twig|cshtml|pug|php|vue)$/.test(file) ? 2 : hole.split("\n").findIndex((l) => /@html|set:html|bypass/.test(l)) + 1}`] });
    expect(app({ [file]: safe })).toEqual({});
  });
  it("not what the owner of the site writes, a constant, a translation or a name it does not know", () => {
    expect(app({ "src/routes/blog/[slug]/+page.svelte": "<article>{@html data.post.body}</article>\n", "src/routes/admin/new/+page.svelte": '<textarea name="body"></textarea>\n' })).toEqual({});
    expect(app({ "src/components/Icon.svelte": "<script>\n  const PATHS = { a: '<path/>' };\n  let { name } = $props();\n</script>\n<svg>{@html PATHS[name]}</svg>\n" })).toEqual({});
    expect(app({ "src/Product.tsx": "export const P = ({ product }) => <div dangerouslySetInnerHTML={{ __html: product.description }} />;\n", "components/Hero.vue": '<template><p v-html="$t(\'hero.message\')"></p></template>\n' })).toEqual({});
    expect(app({ "src/Toast.tsx": "export const T = ({ error }) => <p dangerouslySetInnerHTML={{ __html: error.message }} />;\n" })).toEqual({});
    expect(app({ "src/Comment.tsx": "import { tidy } from 'somewhere';\nexport const C = ({ comment }) => <p dangerouslySetInnerHTML={{ __html: tidy(comment.body) }} />;\n" })).toEqual({});
  });
  it("not when the text is cleaned before it is kept", () => {
    const view = "export const C = ({ comment }) => <p dangerouslySetInnerHTML={{ __html: comment.body }} />;\n";
    expect(ids({ "src/Comment.tsx": view })).toEqual(["html-typed"]);
    expect(app({ "src/Comment.tsx": view, "src/server/comments.ts": 'import sanitizeHtml from "sanitize-html";\nexport const addComment = (body) => db.comment.create({ data: { body: sanitizeHtml(body) } });\n' })).toEqual({});
    // cleaning something else says nothing about this text
    expect(ids({ "src/Comment.tsx": view, "src/server/pages.ts": 'import sanitizeHtml from "sanitize-html";\nexport const savePage = (body) => db.page.create({ data: { body: sanitizeHtml(body) } });\n' })).toEqual(["html-typed"]);
  });
  it("follows the name a page is given, one step back", () => {
    const code = (v: string) => `export function Note({ booking }) {\n  const html = ${v};\n  return <p dangerouslySetInnerHTML={{ __html: html }} />;\n}\n`;
    expect(ids({ "src/Note.tsx": code('booking.note.replace(/\\n/g, "<br>")') })).toEqual(["html-typed"]);
    expect(app({ "src/Note.tsx": code('escapeHtml(booking.note).replace(/\\n/g, "<br>")') })).toEqual({});
  });
  it("takes a form's field of that name as a sign that people type it", () => {
    const view = '<script setup>\nconst { data: job } = await useFetch("/api/jobs/1");\n</script>\n<template><div v-html="job.description" /></template>\n';
    expect(app({ "pages/jobs/show.vue": view })).toEqual({});
    expect(ids({ "pages/jobs/show.vue": view, "pages/jobs/new.vue": '<template><textarea v-model="form.description" /></template>\n' })).toEqual(["html-typed"]);
    expect(app({ "pages/jobs/show.vue": view, "pages/admin/jobs/new.vue": '<template><textarea v-model="form.description" /></template>\n' })).toEqual({});
  });
});

describe("genclass cyber: whose text it is, by the list a page walks and the name of the field", () => {
  const FILE = "app/product/[slug]/page.tsx";
  const shop = (list: string, v: string, field: string, before = "") => ({ [FILE]: `${before}\nexport default async function Page({ params }) {\n  const product = await find(params.slug);\n  return <main>{${list}.map((${v}) => <p key={${v}.id} dangerouslySetInnerHTML={{ __html: ${v}.${field} }} />)}</main>;\n}\n` });
  const HOLE = { "html-typed": [`${FILE}:4`] };
  it("a name of one letter is one of the list it comes from", () => {
    for (const [list, v] of [["product.reviews", "r"], ["product.reviews", "item"], ["product?.reviews?", "r"], ["(product.reviews ?? [])", "r"], ["product.reviews.filter((x) => x.ok).slice(0, 5)", "r"]] as const) {
      for (const field of ["body", "comment", "text"]) expect(app(shop(list, v, field)), `${list} ${v} ${field}`).toEqual(HOLE);
    }
    for (const [list, field] of [["product.sections", "body"], ["product.blocks", "text"], ["product.faqs", "answer"], ["product.features", "description"], ["product.reviews", "id"]] as const) expect(app(shop(list, "r", field)), `${list} ${field}`).toEqual({});
  });
  it("in the pages of other languages too", () => {
    const pages: [string, (list: string) => string][] = [
      ["src/routes/product/+page.svelte", (l) => `<main>\n{#each data.product.${l} as r}<p>{@html r.body}</p>{/each}\n</main>\n`],
      ["src/pages/Product.vue", (l) => `<template>\n<p v-for="r in product.${l}" :key="r.id" v-html="r.body"></p>\n</template>\n`],
      ["resources/views/product/show.blade.php", (l) => `@foreach ($product->${l} as $r)\n<p>{!! $r->body !!}</p>\n@endforeach\n`],
      ["app/views/products/show.html.erb", (l) => `<% @product.${l}.each do |r| %>\n<p><%= raw r.body %></p>\n<% end %>\n`],
      ["templates/product/show.html", (l) => `{% for r in product.${l}.all %}\n<p>{{ r.body|safe }}</p>\n{% endfor %}\n`],
    ];
    for (const [file, page] of pages) {
      expect(app({ [file]: page("reviews") }), file).toEqual({ "html-typed": [`${file}:2`] });
      expect(app({ [file]: page("sections") }), file).toEqual({});
    }
  });
  it("a loop that is over says nothing about the next one", () => {
    const two = (a: string, b: string) => ({ "src/Product.tsx": `export const P = ({ product }) => <>{product.${a}.map((r) => <p>{r.body}</p>)}\n{product.${b}.map((r) => <p dangerouslySetInnerHTML={{ __html: r.body }} />)}</>;\n` });
    expect(app(two("reviews", "blocks"))).toEqual({});
    expect(app(two("blocks", "reviews"))).toEqual({ "html-typed": ["src/Product.tsx:2"] });
    expect(app({ "src/Row.tsx": "export const Row = ({ r }) => <p dangerouslySetInnerHTML={{ __html: r.body }} />;\n" })).toEqual({});
  });
  it("a list that is written out in an object is the site's own", () => {
    const view = (before: string) => `${before}export const P = () => site.testimonials.map((t) => <p dangerouslySetInnerHTML={{ __html: t.body }} />);\n`;
    const site = 'const site = { name: "Pears", testimonials: [{ id: 1, body: "<b>Good</b>" }] };\n';
    expect(app({ "src/P.tsx": view(site) })).toEqual({});
    expect(app({ "src/P.tsx": view('import { site } from "./site";\n'), "src/site.ts": `export ${site}` })).toEqual({});
    expect(ids({ "src/P.tsx": view('const site = await fetch("/api/site").then((x) => x.json());\n') })).toEqual(["html-typed"]);
  });
  const save = (made: string, top = "") => ({ "app/api/reviews/route.ts": `${top}export async function POST(req) {\n  const { body, bodyHtml } = await req.json();\n  return Response.json(await db.review.create({ data: { body, bodyHtml: ${made} } }));\n}\n` });
  it("a field that is HTML by its name is typed when it is kept as it was sent", () => {
    for (const v of ["r", "review"]) expect(app({ ...shop("product.reviews", v, "bodyHtml"), ...save("bodyHtml") }), v).toEqual(HOLE);
    expect(app({ ...shop("product.reviews", "r", "html"), "app/api/reviews/route.ts": "export async function POST(req) {\n  const { html } = await req.json();\n  return Response.json(await db.review.create({ data: { html } }));\n}\n" })).toEqual(HOLE);
    expect(app({ ...shop("product.reviews", "r", "bodyHtml"), "app/api/reviews/route.ts": "const Body = z.object({ bodyHtml: z.string().max(4000) });\nexport async function POST(req) {\n  return Response.json(await db.review.create({ data: Body.parse(await req.json()) }));\n}\n" })).toEqual(HOLE);
    expect(app({ ...shop("product.reviews", "r", "bodyHtml"), ...save("marked.parse(body)", 'import { marked } from "marked";\n') })).toEqual(HOLE);
  });
  it("and not when the app makes it, cleans it, or nobody is seen to send it", () => {
    expect(app(shop("product.reviews", "r", "bodyHtml"))).toEqual({});
    expect(app({ ...shop("product.reviews", "r", "bodyHtml"), ...save("sanitizeHtml(body)", 'import sanitizeHtml from "sanitize-html";\n') })).toEqual({});
    expect(app({ ...shop("product.reviews", "r", "bodyHtml"), ...save("md.render(body)", 'import MarkdownIt from "markdown-it";\nconst md = new MarkdownIt();\n') })).toEqual({});
    expect(app({ ...shop("product.reviews", "r", "bodyHtml"), ...save("toHtml(body)", 'import { toHtml } from "pear-text";\n') })).toEqual({});
    for (const list of ["product.sections", "product.blocks"]) expect(app({ ...shop(list, "r", "bodyHtml"), ...save("bodyHtml") }), list).toEqual({});
    for (const field of ["iconHtml", "starsHtml", "dateHtml"]) expect(app({ ...shop("product.reviews", "r", field), ...save("bodyHtml") }), field).toEqual({});
  });
  const route = (t: string) => ({ "app/api/reviews/route.ts": t });
  const form = (name: string) => ({ "app/product/form.tsx": `// a review\nexport const Form = () => <form action="/api/reviews" method="post"><textarea name="${name}" /></form>;\n` });
  it("a form or a route that takes another field says nothing about this one", () => {
    const page = shop("product.reviews", "review", "bodyHtml");
    expect(app({ ...page, ...form("body") })).toEqual({});
    expect(app({ ...page, ...form("bodyHtml") })).toEqual(HOLE);
    // the page itself, with a form for the text beside what a service gave
    const thread = (name: string) => ({ "src/Thread.tsx": `export function Thread({ issue }) {\n  const [comments, setComments] = useState([]);\n  useEffect(() => { fetch("https://api.github.com/repos/pears/crates/issues/" + issue + "/comments").then((r) => r.json()).then(setComments); }, [issue]);\n  return <section>{comments.map((c) => <p dangerouslySetInnerHTML={{ __html: c.body_html }} />)}<textarea name="${name}" /></section>;\n}\n` });
    expect(app(thread("body"))).toEqual({});
    expect(app(thread("body_html"))).toEqual({ "html-typed": ["src/Thread.tsx:4"] });
    // a route that is sent numbers and passes on what a service has
    expect(app({ ...page, ...route("export async function POST(req) {\n  const { ids } = await req.json();\n  const list = await cms.reviews(ids);\n  return Response.json(list.map((r) => ({ id: r.id, bodyHtml: r.bodyHtml })));\n}\n") })).toEqual({});
    expect(app({ ...page, ...route("export async function POST(req) {\n  const { id } = await req.json();\n  const data = await cms.review(id);\n  return Response.json({ bodyHtml: data.bodyHtml });\n}\nexport async function PUT(req) {\n  const data = await req.json();\n  return Response.json(await save(data.body));\n}\n") })).toEqual({});
  });
  it("a field is sent by whatever way it is taken out of the request", () => {
    const page = shop("product.reviews", "review", "bodyHtml");
    for (const t of [
      "const data = await req.json();\n  return Response.json(await db.review.create({ data: { bodyHtml: data.bodyHtml } }));",
      "const { html } = await req.json();\n  return Response.json(await db.review.create({ data: { bodyHtml: html } }));",
      "const { bodyHtml: html } = await req.json();\n  return Response.json(await db.review.create({ data: { bodyHtml: html } }));",
      'const fd = await req.formData();\n  return Response.json(await db.review.create({ data: { bodyHtml: fd.get("bodyHtml") } }));',
    ]) expect(app({ ...page, ...route(`export async function POST(req) {\n  ${t}\n}\n`) }), t).toEqual(HOLE);
    // a schema counts where it is held against what was sent, not where a service's answer is
    const schema = (on: string) => route(`const Review = z.object({ bodyHtml: z.string() });\nexport async function POST(req) {\n  const { id } = await req.json();\n  const answer = await (await fetch(CMS + id)).json();\n  return Response.json(Review.parse(${on}));\n}\n`);
    expect(app({ ...page, ...schema("answer") })).toEqual({});
    expect(app({ ...page, ...schema("await req.json()") })).toEqual(HOLE);
  });
  it("in Python, by the form, the body or the model a route is given", () => {
    const html = "templates/product.html";
    const shown = (main: string) => app({ "requirements.txt": "fastapi\n", [html]: "{% for review in product.reviews %}\n<p>{{ review.body_html|safe }}</p>\n{% endfor %}\n", "main.py": main });
    const model = (name: string, way: string) => `from pydantic import BaseModel\nclass ${name}(BaseModel):\n    body_html: str\n${way}\n`;
    expect(shown(model("Review", '@app.post("/reviews")\ndef add(review: Review):\n    return save(review)'))).toEqual({ "html-typed": [`${html}:2`] });
    expect(shown(model("Review", '@app.get("/reviews")\ndef all(id: int) -> list[Review]:\n    return cms.reviews(id)'))).toEqual({});
    const flask = (of: string) => `@app.post("/reviews")\ndef add():\n    data = request.get_json()\n    got = cms.review(data["id"])\n    db.session.add(Review(body_html=${of}["body_html"]))\n`;
    expect(shown(flask("data"))).toEqual({ "html-typed": [`${html}:2`] });
    expect(shown(flask("got"))).toEqual({});
  });
  it("the list is found over several lines, sorted, spread and taken apart", () => {
    const FILE2 = "src/Product.tsx";
    const walk = (loop: string) => ({ [FILE2]: `export const P = ({ product }) => <>{${loop}}</>;\n` });
    const p = (v: string) => `<p dangerouslySetInnerHTML={{ __html: ${v} }} />`;
    const loops: ((list: string) => string)[] = [
      (l) => `[...product.${l}].sort((a, b) => b.at - a.at).map((r) => ${p("r.body")})`,
      (l) => `Object.values(product.${l}).map((r) => ${p("r.body")})`,
      (l) => `product.${l}.map(({ id, body }) => ${p("body")})`,
      (l) => `product.${l}.map(({ id, body: text }) => ${p("text")})`,
      (l) => `product.${l} .filter((r) => r.ok) .sort(byDate) .map((r) => ${p("r.body")})`,
    ];
    for (const loop of loops) {
      expect(app(walk(loop("reviews"))), loop("reviews")).toEqual({ "html-typed": [`${FILE2}:1`] });
      expect(app(walk(loop("sections"))), loop("sections")).toEqual({});
    }
    const lines = (l: string) => walk(`product.${l}\n  .filter((r) => r.ok)\n  .slice(0, 5)\n  .map((r) => ${p("r.body")})`);
    expect(app(lines("reviews"))).toEqual({ "html-typed": [`${FILE2}:4`] });
    expect(app(lines("sections"))).toEqual({});
    // taken apart, but written out by the site itself
    expect(app({ [FILE2]: `const site = { reviews: [{ id: 1, body: "<b>Good</b>" }] };\nexport const P = () => site.reviews.map(({ id, body }) => ${p("body")});\n` })).toEqual({});
  });
  it("long pages of Ruby with many places stay quick", () => {
    const filesOf = (front: string) => {
      const page = (`<% ${front.repeat(750)} %>\n${"<%= raw r.body %>\n".repeat(140)}`).repeat(4);
      return { ...Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`app/views/pears/a${i}.html.erb`, page])), "app/views/products/show.html.erb": "<% @product.reviews.each do |r| %>\n<p><%= raw r.body %></p>\n<% end %>\n" };
    };
    const [list, none] = [filesOf("a.b "), filesOf("#-#;")];
    expect(app(list)).toEqual({ "html-typed": ["app/views/products/show.html.erb:2"] });
    // (a list was looked for at every letter that could be one, and that took twelve times as long)
    expect(growth((part) => () => app(part < 1 ? none : list))).toBeLessThan(4);
  }, 120_000);
});

describe("genclass cyber: tags put around a text by hand", () => {
  const board = (note: string) => `import { Router } from "express";\nfunction row(booking) {\n  const note = ${note};\n  return \`<tr>\n    <td>\${escapeHtml(booking.guest)}</td>\n    <td>\${note || "-"}</td>\n  </tr>\`;\n}\nrouter.get("/board", async (req, res) => {\n  res.type("html").send(\`<table>\${(await list()).map(row).join("")}</table>\`);\n});\n`;
  it("on a server, in a file that answers with a page", () => {
    expect(app({ "src/routes/staff.js": board('booking.note.trim().replace(/\\n/g, "<br>")') })).toEqual({ "html-typed": ["src/routes/staff.js:6"] });
    expect(app({ "src/routes/staff.js": board('escapeHtml(booking.note.trim()).replace(/\\n/g, "<br>")') })).toEqual({});
  });
  it("in a view of its own that the route imports", () => {
    const view = (v: string) => `export function commentList(comments) {\n  return comments.map((c) => \`<li>\${${v}}</li>\`).join("");\n}\n`;
    const route = 'import { commentList } from "../views/comments.js";\napp.get("/", async (req, res) => res.send(commentList(await all())));\n';
    expect(ids({ "src/routes/index.js": route, "src/views/comments.js": view("c.text") })).toEqual(["html-typed"]);
    expect(app({ "src/routes/index.js": route, "src/views/comments.js": view("esc(c.text)") })).toEqual({});
    // a template that escapes by itself
    expect(app({ "src/routes/index.js": route, "src/views/comments.js": "export const commentList = (comments) => comments.map((c) => html`<li>${c.text}</li>`);\n" })).toEqual({});
  });
  it("not in an e-mail", () => {
    expect(app({ "src/routes/contact.js": 'app.post("/contact", async (req, res) => {\n  const booking = await save(req);\n  await resend.emails.send({ to: "a@example.com", subject: "New", html: `<p>${booking.note}</p>` });\n  res.send("ok");\n});\n' })).toEqual({});
  });
  it("in the browser, from what the server sent", () => {
    const js = (v: string, from = 'await (await fetch("/api/comments")).json()') => `const comments = ${from};\nlist.innerHTML = comments.map((c) => \`<li>\${${v}}</li>\`).join("");\n`;
    expect(app({ "public/app.js": js("c.text") })).toEqual({ "html-typed": ["public/app.js:2"] });
    expect(app({ "public/app.js": js("escapeHtml(c.text)") })).toEqual({});
    expect(app({ "public/app.js": js("c.id") })).toEqual({});
    expect(app({ "public/app.js": js("c.text", 'JSON.parse(localStorage.getItem("comments"))') })).toEqual({});
  });
  it("in Python, Go and Java", () => {
    const py = (v: string) => `@app.get("/wall", response_class=HTMLResponse)\ndef wall():\n    rows = "".join(f"<li>{${v}}</li>" for comment in all_comments())\n    return HTMLResponse(rows)\n`;
    expect(app({ "app/main.py": py("comment.body") })).toEqual({ "html-typed": ["app/main.py:3"] });
    expect(app({ "app/main.py": py("html.escape(comment.body)") })).toEqual({});
    const go = (v: string) => `package main\nimport "html/template"\nfunc show(w http.ResponseWriter, comment Comment) {\n\tview := Page{Body: ${v}}\n\tpage.Execute(w, view)\n}\n`;
    expect(app({ "main.go": go("template.HTML(comment.Body)") })).toEqual({ "html-typed": ["main.go:4"] });
    expect(app({ "main.go": go("template.HTML(policy.Sanitize(comment.Body))") })).toEqual({});
    expect(app({ "main.go": go("template.HTML(crest)") })).toEqual({});
    const java = (v: string) => `@RestController\nclass Wall {\n  @GetMapping(value = "/wall", produces = MediaType.TEXT_HTML_VALUE)\n  String wall(Comment comment) {\n    return "<p>" + ${v} + "</p>";\n  }\n}\n`;
    expect(app({ "src/Wall.java": java("comment.getBody()") })).toEqual({ "html-typed": ["src/Wall.java:5"] });
    expect(app({ "src/Wall.java": java("HtmlUtils.htmlEscape(comment.getBody())") })).toEqual({});
  });
  it("a Go template function that marks a text as safe", () => {
    const go = (b: string) => `package web\nvar funcs = template.FuncMap{\n\t"safeHTML": func(s string) template.HTML { return ${b} },\n}\n`;
    const tmpl = "{{range .Comments}}<p>{{safeHTML .Body}}</p>{{end}}\n";
    expect(ids({ "web/funcs.go": go("template.HTML(s)"), "web/templates/comments.html": tmpl })).toEqual(["html-typed"]);
    expect(app({ "web/funcs.go": go("template.HTML(bluemonday.UGCPolicy().Sanitize(s))"), "web/templates/comments.html": tmpl })).toEqual({});
  });
});

describe("genclass cyber: Markdown that keeps its tags", () => {
  const helper = (b: string) => `import { marked } from "marked";\nexport function notesToHtml(source) {\n  const text = source.trim();\n  return ${b};\n}\n`;
  const view = 'import { notesToHtml } from "@/lib/markdown";\nexport default async function Page() {\n  const invoice = await find();\n  const notes = notesToHtml(invoice.notes);\n  return <section dangerouslySetInnerHTML={{ __html: notes }} />;\n}\n';
  it("in a helper of the project's own", () => {
    expect(app({ "app/page.tsx": view, "lib/markdown.ts": helper("marked.parse(text)") })).toEqual({ "markdown-typed": ["app/page.tsx:5"] });
    expect(app({ "app/page.tsx": view, "lib/markdown.ts": helper("sanitizeHtml(marked.parse(text))") })).toEqual({});
  });
  it("only when the library was told to keep HTML, where it drops it by itself", () => {
    const md = (o: string) => `import MarkdownIt from "markdown-it";\nconst md = new MarkdownIt(${o});\nexport const C = ({ comment }) => <div dangerouslySetInnerHTML={{ __html: md.render(comment.body) }} />;\n`;
    expect(app({ "src/C.tsx": md("{ html: true, linkify: true }") })).toEqual({ "markdown-typed": ["src/C.tsx:3"] });
    expect(app({ "src/C.tsx": md("{ linkify: true }") })).toEqual({});
  });
  it("react-markdown with raw HTML let through", () => {
    const md = (p: string) => `import ReactMarkdown from "react-markdown";\nimport rehypeRaw from "rehype-raw";\nexport const C = ({ review }) => <ReactMarkdown rehypePlugins={[${p}]}>{review.text}</ReactMarkdown>;\n`;
    expect(app({ "src/C.tsx": md("rehypeRaw") })).toEqual({ "markdown-typed": ["src/C.tsx:3"] });
    expect(app({ "src/C.tsx": md("rehypeRaw, rehypeSanitize") })).toEqual({});
  });
  it("a Django filter, by what the pages hand it", () => {
    const filter = (b: string) => `import markdown\nfrom django.utils.safestring import mark_safe\n\n@register.filter\ndef rich_text(value):\n    html = markdown.markdown(value or "")\n    return mark_safe(${b})\n`;
    const html = "{% for message in messages %}<div>{{ message.body|rich_text }}</div>{% endfor %}\n";
    expect(app({ "shop/templatetags/text.py": filter("html"), "templates/detail.html": html })).toEqual({ "markdown-typed": ["shop/templatetags/text.py:7"] });
    expect(app({ "shop/templatetags/text.py": filter("nh3.clean(html)"), "templates/detail.html": html })).toEqual({});
    expect(app({ "shop/templatetags/text.py": filter("html"), "templates/detail.html": "<div>{{ page.intro_html|rich_text }}</div>\n" })).toEqual({});
  });
  it("a Laravel model that makes the HTML, and a Rails helper", () => {
    const model = (o: string) => `<?php\nclass Customer extends Model {\n  public function bioHtml(): string {\n    return Str::markdown($this->bio${o});\n  }\n}\n`;
    const blade = "<div>{!! $customer->bioHtml() !!}</div>\n";
    expect(ids({ "app/Models/Customer.php": model(""), "resources/views/show.blade.php": blade })).toEqual(["markdown-typed"]);
    expect(app({ "app/Models/Customer.php": model(", ['html_input' => 'strip']"), "resources/views/show.blade.php": blade })).toEqual({});
    const rb = (b: string) => `module TextHelper\n  def rich(text)\n    ${b}\n  end\nend\n`;
    const erb = "<div><%= rich(@booking.note) %></div>\n";
    expect(ids({ "app/helpers/text_helper.rb": rb("Kramdown::Document.new(text).to_html.html_safe"), "app/views/show.html.erb": erb })).toEqual(["markdown-typed"]);
    expect(app({ "app/helpers/text_helper.rb": rb("sanitize(Kramdown::Document.new(text).to_html)"), "app/views/show.html.erb": erb })).toEqual({});
  });
});

describe("genclass cyber: messages from another window", () => {
  const panel = (check: string, act: string) => `const APPS_ORIGIN = "https://apps.example.com";\nfunction onMessage(event) {\n  ${check}\n  const message = event.data;\n  if (message.type === "insert") ${act}\n}\nwindow.addEventListener("message", onMessage);\nframe.postMessage({}, APPS_ORIGIN);\n`;
  it("put on the page without asking who sent them", () => {
    expect(app({ "src/panel.js": panel("", 'editor.insertAdjacentHTML("beforeend", message.html);') })).toEqual({ "message-html": ["src/panel.js:5"] });
    expect(app({ "src/panel.js": panel("if (event.origin !== APPS_ORIGIN) return;", 'editor.insertAdjacentHTML("beforeend", message.html);') })).toEqual({});
    expect(app({ "src/panel.js": panel("", "editor.textContent = message.html;") })).toEqual({});
    expect(app({ "src/panel.js": panel("", 'editor.innerHTML = "<b>Ready</b>";') })).toEqual({});
  });
  it("as an arrow function, an address, and a state that is printed as HTML", () => {
    expect(ids({ "src/a.js": 'window.addEventListener("message", (e) => {\n  if (e.data.url) window.location.href = e.data.url;\n});\n' })).toEqual(["message-html"]);
    expect(app({ "src/a.js": 'window.addEventListener("message", ({ data, origin }) => {\n  if (origin === "https://a.example") window.location.href = data.url;\n});\n' })).toEqual({});
    const state = (c: string) => `export function P() {\n  const [html, setHtml] = useState("");\n  useEffect(() => {\n    const on = (e) => {\n      ${c}\n      setHtml(e.data.html);\n    };\n    window.addEventListener("message", on);\n  }, []);\n  return <div dangerouslySetInnerHTML={{ __html: html }} />;\n}\n`;
    expect(app({ "src/P.tsx": state("") })).toEqual({ "message-html": ["src/P.tsx:6"] });
    expect(app({ "src/P.tsx": state("if (e.origin !== location.origin) return;") })).toEqual({});
    // a socket's messages come from the app's own server
    expect(app({ "src/s.js": 'socket.addEventListener("message", (e) => {\n  box.innerHTML = e.data;\n});\n' })).toEqual({});
  });
});

describe("genclass cyber: XML that opens files", () => {
  it("Java, when what is read comes from outside", () => {
    const java = (f: string) => `@Controller\nclass Import {\n  void upload(MultipartFile file) throws Exception {\n    var factory = DocumentBuilderFactory.newInstance();\n    ${f}\n    factory.newDocumentBuilder().parse(file.getInputStream());\n  }\n}\n`;
    expect(app({ "src/Import.java": java("") })).toEqual({ "xml-entities": ["src/Import.java:4"] });
    expect(app({ "src/Import.java": java('factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);') })).toEqual({});
    // a service of its own, handed the upload by a controller
    const service = 'class FeedReader {\n  void read(InputStream in) throws Exception {\n    XMLInputFactory.newInstance().createXMLStreamReader(in);\n  }\n}\n';
    expect(ids({ "src/FeedReader.java": service, "src/FeedController.java": "@RestController\nclass FeedController { FeedReader reader; void up(MultipartFile f) {} }\n" })).toEqual(["xml-entities"]);
    expect(app({ "src/FeedReader.java": service })).toEqual({});
    expect(app({ "src/Menu.java": '@RestController\nclass Menu { Object load() throws Exception { return DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(getClass().getResourceAsStream("/menu.xml")); } }\n' })).toEqual({});
  });
  it("Python, PHP, Ruby, C# and Node, only when it was switched on", () => {
    const py = (o: string) => `from lxml import etree\ndef load(data):\n    return etree.fromstring(data, etree.XMLParser(${o}))\n`;
    expect(app({ "app/feed.py": py("resolve_entities=True") })).toEqual({ "xml-entities": ["app/feed.py:3"] });
    expect(app({ "app/feed.py": py("resolve_entities=False, no_network=True") })).toEqual({});
    const php = (o: string) => `<?php\n$doc = new DOMDocument();\n$doc->loadXML($request->getContent()${o});\n`;
    expect(app({ "src/Import.php": php(", LIBXML_NOENT | LIBXML_DTDLOAD") })).toEqual({ "xml-entities": ["src/Import.php:3"] });
    expect(app({ "src/Import.php": php(", LIBXML_NONET") })).toEqual({});
    const rb = (o: string) => `class Import\n  def read(io)\n    Nokogiri::XML(io)${o}\n  end\nend\n`;
    expect(app({ "app/services/import.rb": rb(" { |config| config.noent.dtdload }") })).toEqual({ "xml-entities": ["app/services/import.rb:3"] });
    expect(app({ "app/services/import.rb": rb(" { |config| config.strict.nonet }") })).toEqual({});
    const cs = (o: string) => `var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.${o} };\n`;
    expect(app({ "Import.cs": cs("Parse, XmlResolver = new XmlUrlResolver()") })).toEqual({ "xml-entities": ["Import.cs:1"] });
    expect(app({ "Import.cs": cs("Prohibit, XmlResolver = null") })).toEqual({});
    const js = (o: string) => `import libxmljs from "libxmljs2";\nexport const read = (body) => libxmljs.parseXml(body${o});\n`;
    expect(app({ "src/xml.js": js(", { noent: true }") })).toEqual({ "xml-entities": ["src/xml.js:2"] });
    expect(app({ "src/xml.js": js("") })).toEqual({});
  });
});

describe("genclass cyber: settings that show the inside", () => {
  it("Spring's actuator", () => {
    const yml = (v: string) => `management:\n  endpoints:\n    web:\n      exposure:\n        include: ${v}\n`;
    const file = "src/main/resources/application.yml";
    expect(app({ [file]: yml('"*"') })).toEqual({ "actuator-open": [`${file}:5`] });
    expect(app({ [file]: yml("health,info") })).toEqual({});
    expect(app({ [file.replace("application", "application-dev")]: yml('"*"') })).toEqual({});
    expect(app({ [file]: yml('"*"'), "src/Security.java": 'http.authorizeHttpRequests(a -> a.requestMatchers("/actuator/**").hasRole("ADMIN"));\n' })).toEqual({});
    expect(app({ [file]: `${yml('"*"')}  server:\n    port: 9090\n` })).toEqual({});
    expect(ids({ "src/main/resources/application.properties": "server.port=8080\nmanagement.endpoints.web.exposure.include=health,env,heapdump\n" })).toEqual(["actuator-open"]);
    expect(app({ "src/main/resources/application.properties": "management.endpoints.web.exposure.include=health\n" })).toEqual({});
  });
  it("debug mode in the live site's own settings", () => {
    expect(app({ Dockerfile: "FROM php:8.3\nENV APP_DEBUG=true\n" })).toEqual({ "debug-live": ["Dockerfile:2"] });
    expect(app({ Dockerfile: "FROM php:8.3\nENV APP_DEBUG=false\n" })).toEqual({});
    expect(app({ Dockerfile: "FROM php:8.3 AS dev\nENV APP_DEBUG=true\nFROM php:8.3 AS live\nENV APP_ENV=prod\n" })).toEqual({});
    expect(app({ "docker-compose.yml": "services:\n  app:\n    environment:\n      APP_DEBUG: true\n" })).toEqual({});
    expect(ids({ "config/environments/production.rb": "Rails.application.configure do\n  config.consider_all_requests_local = true\nend\n" })).toEqual(["debug-live"]);
    expect(app({ "config/environments/production.rb": "Rails.application.configure do\n  config.consider_all_requests_local = false\nend\n" })).toEqual({});
    expect(ids({ "shop/settings/production.py": "from .base import *\n\nDEBUG = True\n" })).toEqual(["debug-live"]);
    expect(app({ "shop/settings/production.py": "from .base import *\n\nDEBUG = False\n" })).toEqual({});
    expect(ids({ "config/bundles.php": "<?php\nreturn [\n    WebProfilerBundle::class => ['all' => true],\n];\n" })).toEqual(["debug-live"]);
    expect(app({ "config/bundles.php": "<?php\nreturn [\n    WebProfilerBundle::class => ['dev' => true, 'test' => true],\n];\n" })).toEqual({});
  });
  it("an error's trace in the answer", () => {
    const js = (b: string) => `app.use((err, req, res, next) => {\n  console.error(err.stack);\n  res.status(500).json(${b});\n});\n`;
    expect(app({ "src/app.js": js("{ message: err.message, stack: err.stack }") })).toEqual({ "errors-shown": ["src/app.js:3"] });
    expect(app({ "src/app.js": js('{ message: "Something broke" }') })).toEqual({});
    expect(app({ "src/app.js": js('{ message: "x", stack: process.env.NODE_ENV === "production" ? undefined : err.stack }') })).toEqual({});
    const py = (b: string) => `import traceback\n@app.errorhandler(Exception)\ndef broke(e):\n    logger.error(traceback.format_exc())\n    return ${b}, 500\n`;
    expect(app({ "app.py": py("jsonify(error=str(e), trace=traceback.format_exc())") })).toEqual({ "errors-shown": ["app.py:5"] });
    expect(app({ "app.py": py('jsonify(error="Something broke")') })).toEqual({});
  });
});

describe("genclass cyber: a stranger's words through a workflow", () => {
  const file = ".github/workflows/support.yml";
  const flow = (read: string, use: string, on = "issues:\n    types: [opened]") => `on:\n  ${on}\njobs:\n  tell:\n    runs-on: ubuntu-latest\n    steps:\n${read}      - name: Tell\n${use}`;
  const script = '      - id: form\n        uses: actions/github-script@v7\n        with:\n          script: |\n            const body = context.payload.issue.body ?? "";\n            const field = (name) => {\n              const m = body.match(new RegExp(name));\n              return m ? m[1] : "";\n            };\n            core.setOutput("who", field("Name"));\n            core.setOutput("late", String(/late/i.test(body)));\n';
  const shell = "      - id: form\n        env:\n          TITLE: ${{ github.event.issue.title }}\n        run: echo \"who=$TITLE\" >> \"$GITHUB_OUTPUT\"\n";
  it("by a step's output", () => {
    for (const read of [script, shell]) {
      const r = app({ [file]: flow(read, '        run: ./notify.sh "${{ steps.form.outputs.who }}"\n') });
      expect(Object.keys(r)).toEqual(["workflow-carried"]);
      expect(app({ [file]: flow(read, '        env:\n          WHO: ${{ steps.form.outputs.who }}\n        run: ./notify.sh "$WHO"\n') })).toEqual({});
    }
    expect(app({ [file]: flow(script, '        run: ./notify.sh "${{ steps.form.outputs.late }}"\n') })).toEqual({});
    expect(app({ [file]: flow(shell.replace('echo "who=$TITLE"', "echo \"who=$(echo \"$TITLE\" | tr -cd 'a-z0-9')\""), '        run: ./notify.sh "${{ steps.form.outputs.who }}"\n') })).toEqual({});
  });
  it("by env, into github-script, and by another job", () => {
    expect(ids({ [file]: flow("", "        env:\n          TITLE: ${{ github.event.issue.title }}\n        run: echo hi\n").replace("jobs:", "env:\n  TITLE: ${{ github.event.issue.title }}\njobs:").replace("echo hi", 'echo "${{ env.TITLE }}"') })).toEqual(["workflow-carried"]);
    expect(ids({ [file]: flow(shell, "        uses: actions/github-script@v7\n        with:\n          script: |\n            const who = `${{ steps.form.outputs.who }}`;\n") })).toEqual(["workflow-carried"]);
    expect(app({ [file]: flow(shell, "        uses: actions/github-script@v7\n        env:\n          WHO: ${{ steps.form.outputs.who }}\n        with:\n          script: |\n            const who = process.env.WHO;\n") })).toEqual({});
    const two = (run: string) => `on: issue_comment\njobs:\n  read:\n    runs-on: ubuntu-latest\n    outputs:\n      who: \${{ steps.form.outputs.who }}\n    steps:\n${shell.replace("issue.title", "comment.body")}  tell:\n    needs: read\n    runs-on: ubuntu-latest\n    env:\n      WHO: \${{ needs.read.outputs.who }}\n    steps:\n      - run: ${run}\n`;
    expect(ids({ [file]: two("echo ${{ needs.read.outputs.who }}") })).toEqual(["workflow-carried"]);
    expect(app({ [file]: two('echo "$WHO"') })).toEqual({});
  });
  it("into an action of the project's own", () => {
    const action = (run: string) => `name: tell\ninputs:\n  title:\n    required: true\nruns:\n  using: composite\n  steps:\n    - shell: bash\n      env:\n        TITLE: \${{ inputs.title }}\n      run: ${run}\n`;
    const call = "        uses: ./.github/actions/tell\n        with:\n          title: ${{ github.event.issue.title }}\n";
    expect(app({ [file]: flow("", call), ".github/actions/tell/action.yml": action("echo ${{ inputs.title }}") })).toEqual({ "workflow-carried": [".github/actions/tell/action.yml:11"] });
    expect(app({ [file]: flow("", call), ".github/actions/tell/action.yml": action('echo "$TITLE"') })).toEqual({});
  });
  it("not from the people of the repository, or without its secrets", () => {
    const use = '        run: ./notify.sh "${{ steps.form.outputs.who }}"\n';
    expect(app({ [file]: flow(shell, use).replace("    runs-on", "    if: github.event.issue.author_association == 'OWNER'\n    runs-on") })).toEqual({});
    expect(app({ [file]: flow(shell, use, "workflow_dispatch:") })).toEqual({});
  });
});

describe("genclass cyber: buckets everyone may read", () => {
  const tf = (who: string, name = "documents", more = "") => `resource "aws_s3_bucket" "${name}" {\n  bucket = "acme-${name}"\n}\ndata "aws_iam_policy_document" "${name}" {\n  statement {\n    ${more}\n    actions   = ["s3:GetObject"]\n    resources = ["\${aws_s3_bucket.${name}.arn}/*"]\n    principals {\n      type        = "AWS"\n      identifiers = [${who}]\n    }\n  }\n}\n`;
  it("a Terraform policy document", () => {
    expect(app({ "infra/s3.tf": tf('"*"') })).toEqual({ "bucket-read": ["infra/s3.tf:9"] });
    expect(app({ "infra/s3.tf": tf("aws_iam_role.app.arn") })).toEqual({});
    expect(app({ "infra/s3.tf": tf('"*"', "website-assets") })).toEqual({});
    expect(app({ "infra/s3.tf": tf('"*"', "documents", 'effect = "Deny"') })).toEqual({});
    expect(app({ "infra/s3.tf": `${tf('"*"')}resource "aws_s3_bucket_public_access_block" "d" {\n  bucket = aws_s3_bucket.documents.id\n  block_public_policy = true\n}\n` })).toEqual({});
  });
  it("a policy written as JSON, and other clouds", () => {
    const json = (key: string) => `resource "aws_s3_bucket_policy" "p" {\n  policy = jsonencode({\n    Statement = [{\n      Effect = "Allow"\n      Principal = "*"\n      Action = "s3:GetObject"\n      Resource = "arn:aws:s3:::acme-${key}/*"\n    }]\n  })\n}\n`;
    expect(app({ "infra/p.tf": json("invoices") })).toEqual({ "bucket-read": ["infra/p.tf:5"] });
    expect(app({ "infra/p.tf": json("public-site") })).toEqual({});
    const gcs = (n: string) => `resource "google_storage_bucket" "${n}" {\n  name = "acme-${n}"\n}\nresource "google_storage_bucket_iam_member" "m" {\n  bucket = google_storage_bucket.${n}.name\n  role   = "roles/storage.objectViewer"\n  member = "allUsers"\n}\n`;
    expect(ids({ "infra/g.tf": gcs("contracts") })).toEqual(["bucket-read"]);
    expect(app({ "infra/g.tf": gcs("static") })).toEqual({});
  });
});

describe("genclass cyber: Firebase rules", () => {
  const rules = (write: string) => `service cloud.firestore {\n  match /databases/{database}/documents {\n    function isSelf(uid) { return request.auth != null && request.auth.uid == uid; }\n    function isAdmin() { return get(/databases/$(database)/documents/users/$(request.auth.uid)).data.role == 'admin'; }\n    match /users/{uid} {\n      allow read: if isSelf(uid) || isAdmin();\n      ${write}\n    }\n    match /orders/{id} { allow read, write: if isAdmin(); }\n  }\n}\n`;
  it("a role read from a document its owner may write", () => {
    expect(app({ "firestore.rules": rules("allow write: if isSelf(uid) || isAdmin();") })).toEqual({ "firebase-self-role": ["firestore.rules:7"] });
    expect(app({ "firestore.rules": rules("allow write: if isAdmin();") })).toEqual({});
    expect(app({ "firestore.rules": rules("allow update: if isSelf(uid) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['role']);") })).toEqual({});
    expect(app({ "firestore.rules": rules("allow create: if isSelf(uid) && request.resource.data.role == 'member';") })).toEqual({});
  });
  it("one person's files, open to every account", () => {
    const st = (path: string, cond: string) => `service firebase.storage {\n  match /b/{bucket}/o {\n    match ${path} {\n      allow read: if ${cond};\n    }\n  }\n}\n`;
    expect(app({ "storage.rules": st("/medical/{uid}/{file}", "request.auth != null") })).toEqual({ "firebase-read-others": ["storage.rules:4"] });
    expect(app({ "storage.rules": st("/medical/{uid}/{file}", "request.auth.uid == uid") })).toEqual({});
    expect(app({ "storage.rules": st("/avatars/{uid}", "request.auth != null") })).toEqual({});
  });
});

describe("genclass cyber: the page set, less common shapes", () => {
  it("a value the code hands its view under another name", () => {
    const java = (say: string) => ({
      "src/main/java/Md.java": `import org.commonmark.parser.Parser;\nclass Md {\n  private final Parser parser = Parser.builder().build();\n  private final HtmlRenderer renderer = HtmlRenderer.builder()${say}.build();\n  public String toHtml(String text) {\n    return renderer.render(parser.parse(text));\n  }\n}\n`,
      "src/main/java/C.java": '@Controller class C {\n  String show(Model model) {\n    model.addAttribute("notesHtml", md.toHtml(booking.getNotes()));\n    return "bookings/show";\n  }\n}\n',
      "src/main/resources/templates/bookings/show.html": '<div th:utext="${notesHtml}"></div>\n',
    });
    expect(ids(java(""))).toEqual(["markdown-typed"]);
    expect(ids(java(".escapeHtml(true)"))).toEqual([]);
  });
  it("a Go function that makes HTML of a text, by who calls it", () => {
    const go = (value: string) => ({ "web/n.go": `package web\nfunc render(md string) template.HTML {\n\treturn template.HTML(blackfriday.Run([]byte(md)))\n}\nfunc show(w http.ResponseWriter) {\n\tview := struct{ Body template.HTML }{render(${value})}\n}\n` });
    expect(app(go("booking.Note"))).toEqual({ "markdown-typed": ["web/n.go:3"] });
    expect(app(go("site.About"))).toEqual({});
  });
  it("a class that cleans a text before it is saved", () => {
    const view = { "app/views/comments/_comment.html.erb": "<%= comment.body.html_safe %>\n" };
    expect(ids(view)).toEqual(["html-typed"]);
    expect(app({ ...view, "app/models/comment.rb": "class Comment\n  before_save { self.body = Sanitize.fragment(body) }\nend\n" })).toEqual({});
  });
  it("a form's field of that name counts only for the thing it belongs to", () => {
    expect(app({ "components/ServiceCard.vue": '<template><p v-html="service.description" /></template>\n', "pages/contact.vue": '<template><textarea v-model="form.description" /></template>\n' })).toEqual({});
  });
  it("a page that is sent as mail", () => {
    expect(app({ "app/templates/emails/new.html": "<p>{{ booking.note|safe }}</p>\n" })).toEqual({});
    expect(ids({ "app/templates/bookings/new.html": "<p>{{ booking.note|safe }}</p>\n" })).toEqual(["html-typed"]);
  });
  it("a message, asked about in a helper of the project's own", () => {
    const js = (ask: string) => ({ "src/e.js": `window.addEventListener('message', (e) => {\n${ask}  box.innerHTML = e.data.html;\n});\n` });
    expect(ids(js(""))).toEqual(["message-html"]);
    expect(app(js("  if (!isTrustedOrigin(e)) return;\n"))).toEqual({});
  });
  it("a role in the Realtime Database that its owner may write", () => {
    const rules = (own: string) => ({ "database.rules.json": `{\n  "rules": {\n    "users": { "$uid": { ${own} } },\n    "orders": { ".write": "root.child('users').child(auth.uid).child('role').val() === 'admin'" }\n  }\n}\n` });
    expect(app(rules('".write": "auth.uid === $uid"'))).toEqual({ "firebase-self-role": ["database.rules.json:3"] });
    expect(app(rules('".write": "auth.uid === $uid", "role": { ".validate": "newData.val() === data.val()" }'))).toEqual({});
  });
  it("a branch's name, which GitHub sets by itself, through a step's output", () => {
    const wf = (line: string) => ({ ".github/workflows/x.yml": `on: pull_request_target\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - id: n\n        run: |\n          ${line}\n      - run: echo \${{ steps.n.outputs.slug }}\n` });
    expect(ids(wf('echo "slug=$GITHUB_HEAD_REF" >> $GITHUB_OUTPUT'))).toEqual(["workflow-carried"]);
    expect(app(wf('echo "slug=$GITHUB_SHA" >> $GITHUB_OUTPUT'))).toEqual({});
  });
  it("a trace in the answer, in Go, PHP and Python", () => {
    const go = (out: string) => ({ "main.go": `package main\nimport "runtime/debug"\nfunc rec(w http.ResponseWriter) {\n\tif r := recover(); r != nil {\n\t\t${out}\n\t}\n}\n` });
    expect(ids(go("fmt.Fprintf(w, \"%s\", debug.Stack())"))).toEqual(["errors-shown"]);
    expect(app(go("log.Printf(\"%s\", debug.Stack())"))).toEqual({});
    expect(app(go("fmt.Fprintf(os.Stderr, \"%s\", debug.Stack())"))).toEqual({});
    const php = (out: string) => ({ "public/api.php": `<?php\nset_exception_handler(function ($e) {\n  ${out}\n});\n` });
    expect(ids(php("echo $e->getTraceAsString();"))).toEqual(["errors-shown"]);
    expect(app(php("error_log($e->getTraceAsString());"))).toEqual({});
    const py = (out: string) => ({ "app/main.py": `import traceback\n@app.exception_handler(Exception)\nasync def oops(request, exc):\n    ${out}\n` });
    expect(ids(py("return JSONResponse(\n        {\"trace\": traceback.format_exc()},\n        status_code=500,\n    )"))).toEqual(["errors-shown"]);
    expect(app(py("logger.error(traceback.format_exc())\n    return JSONResponse({\"error\": \"x\"}, status_code=500)"))).toEqual({});
  });
  it("a big file of one repeated piece is read in time that grows with its size", () => {
    for (const [file, piece] of [["src/a.ts", "addEventListener('message', "], ["src/b.tsx", "dangerouslySetInnerHTML={{__html:"], ["views/a.html", "<!-- {# "], [".github/workflows/a.yml", "\n"], ["main.tf", "principals {"], ["firestore.rules", "match /a/{uid} { allow read: if true; "], ["public/a.js", "fetch(); x.innerHTML = html; html += `<p>${c.text}</p>`; "], ["public/a.html", "<script>x.innerHTML = `"], ["app/a.py", "\"<p>\" + c.text + "], ["a.php", "printf(\"<p>%s</p>\", $c['body']); "]]) {
      const lead = file.endsWith("yml") ? "on: issues\njobs:\n  a:\n    steps:\n      - id: a\n        run: github.\n" : "";
      const files = { [file]: lead + `${piece.repeat(Math.ceil(4000 / piece.length))}\n`.repeat(20) };
      const from = process.cpuUsage();
      app(files);
      expect(process.cpuUsage(from).user / 1000, file).toBeLessThan(2000);
    }
  });
});

describe("genclass cyber: HTML made by hand in a script", () => {
  const js = (body: string) => ({ "public/js/main.js": body });
  const load = 'const comments = await (await fetch("/api/comments")).json();\n';
  it.each([
    ["a template over several lines", 'for (const comment of comments) {\n  list.insertAdjacentHTML("beforeend", `\n    <li>\n      <p>${X}</p>\n    </li>`);\n}\n', 5],
    ["html += in a loop, shown at the end", 'let html = "";\nfor (const comment of comments) {\n  html += `<li>${X}</li>`;\n}\nlist.innerHTML = html;\n', 4],
    ["a function that makes one row", 'const row = (comment) => `<li>${X}</li>`;\nlist.innerHTML = comments.map(row).join("");\n', 2],
    ["pieces joined with +, one of them without a tag", 'for (const comment of comments) {\n  $("#list").append("<li>" + comment.id + ": " + X + "</li>");\n}\n', 3],
  ])("%s", (_name, body, line) => {
    expect(app(js(load + body.replace("X", "comment.text")))).toEqual({ "html-typed": [`public/js/main.js:${line}`] });
    expect(app(js(load + body.replace("X", "escapeHtml(comment.text)")))).toEqual({});
  });
  it("knows what a list with a plain name was fetched from, and what a socket sends", () => {
    const list = (url: string) => js(`fetch("${url}").then((r) => r.json()).then((data) => {\n  data.forEach((item) => { box.innerHTML += \`<p>\${item.text}</p>\`; });\n});\n`);
    expect(ids(list("/api/comments?post=1"))).toEqual(["html-typed"]);
    expect(app(list("/api/products"))).toEqual({});
    expect(app(list("data/testimonials.json"))).toEqual({});
    const chat = (who: string) => js(`const socket = io();\nsocket.on("message", (data) => {\n  box.innerHTML += \`<p>${who}\${data.message}</p>\`;\n});\n`);
    expect(ids(chat("${data.username}: "))).toEqual(["html-typed"]);
    expect(app(chat(""))).toEqual({});
  });
  it("a page's own <script> is read, and its message listener", () => {
    const page = (script: string) => ({ "public/index.html": `<ul id="list"></ul>\n<script>\n${script}\n</script>\n<p>No comments yet</p>\n` });
    const rows = (v: string) => `fetch("/api/feedback").then((r) => r.json()).then((items) => {\n  list.innerHTML = items.map((i) => \`<li>\${${v}}</li>\`).join("");\n});`;
    expect(app(page(rows("i.message")))).toEqual({ "html-typed": ["public/index.html:4"] });
    expect(app(page(rows("esc(i.message)")))).toEqual({});
    expect(ids(page('window.addEventListener("message", (e) => { list.innerHTML = e.data; });'))).toEqual(["message-html"]);
    expect(app(page('window.addEventListener("message", (e) => { if (e.origin !== location.origin) return; list.innerHTML = e.data; });'))).toEqual({});
    expect(app(page('onmessage = (e) => { list.innerHTML = e.data.pluginMessage.html; };'))).toEqual({});
  });
  it("not the page's own words, a number, a list written in the code, or what a person keeps in their own browser", () => {
    expect(app(js(`${load}if (!comments.length) list.innerHTML = "<p>No comments yet</p>";\nlist.innerHTML = \`<p>\${comments.length} comments</p><p>Leave a comment</p>\`;\n$("#n").html("<b>" + comments.length + "</b> comments");\n`))).toEqual({});
    expect(app({ "src/Empty.tsx": "export const Empty = ({ icon }) => <div dangerouslySetInnerHTML={{ __html: `<p>Leave a comment</p>${icon}` }} />;\n" })).toEqual({});
    const reviews = 'const reviews = [\n  { name: "Ann", text: "Great" },\n];\n';
    const show = 'grid.innerHTML = reviews.map((review) => `<p>${review.text}</p>`).join("");\nform.onsubmit = () => fetch("/api/contact", { method: "POST" });\n';
    expect(app(js(reviews + show))).toEqual({});
    expect(ids(js(`${reviews}reviews.push(...(await (await fetch("/api/reviews")).json()));\n${show}`))).toEqual(["html-typed"]);
    expect(app({ "src/reviews.ts": `export ${reviews}`, "src/Reviews.tsx": 'import { reviews } from "./reviews";\nexport const R = () => reviews.map((review) => <p dangerouslySetInnerHTML={{ __html: review.text }} />);\n' })).toEqual({});
    expect(app(js('let notes = JSON.parse(localStorage.getItem("notes")) || [];\nlist.innerHTML = notes.map((note) => `<li>${note.text}</li>`).join("");\nfetch("/api/quote");\n'))).toEqual({});
  });
  it("not when everything is cleaned at once", () => {
    expect(app(js(`${load}const html = DOMPurify.sanitize(\`<ul>\${comments.map((c) => \`<li>\${c.text}</li>\`).join("")}</ul>\`);\nlist.innerHTML = html;\nfunction row(c) { return DOMPurify.sanitize(\`<li>\${c.text}</li>\`); }\nbox.innerHTML = comments.map(row).join("");\n`))).toEqual({});
    const own = (last: string) => js(`import { clean } from "./x.js";\n${load}let html = "";\nfor (const comment of comments) html += \`<li>\${comment.text}</li>\`;\n${last}list.innerHTML = html;\n`);
    expect(ids(own(""))).toEqual(["html-typed"]);
    expect(app(own("html = clean(html);\n"))).toEqual({});
  });
  it("Angular: a pipe that tells Angular not to clean", () => {
    const pipe = (v: string) => ({ "src/app/safe-html.pipe.ts": `@Pipe({ name: "safeHtml" })\nexport class SafeHtmlPipe {\n  constructor(private sanitizer: DomSanitizer) {}\n  transform(value: string): SafeHtml { return this.sanitizer.bypassSecurityTrustHtml(${v}); }\n}\n`, "src/app/comment.component.html": '<div [innerHTML]="comment.body"></div>\n<div [innerHTML]="comment.body | safeHtml"></div>\n' });
    expect(app(pipe("value"))).toEqual({ "html-typed": ["src/app/comment.component.html:2"] });
    expect(app(pipe("DOMPurify.sanitize(value)"))).toEqual({});
  });
});

describe("genclass cyber: HTML made by hand in PHP and Python", () => {
  it.each([
    ["printf", 'printf("<li>%s</li>", X);'],
    ["a string that is echoed later", '$html .= "<li>" . X . "</li>";'],
    ["echo over several lines", 'echo "<li>\n  <p>" . X . "</p>\n</li>";'],
  ])("PHP: %s", (_name, line) => {
    const php = (v: string) => ({ "public/wall.php": `<?php\nforeach ($pdo->query("SELECT * FROM messages") as $row) {\n  ${line.replace("X", v)}\n}\necho $html;\n` });
    expect(ids(php('$row["body"]'))).toEqual(["html-typed"]);
    expect(app(php('htmlspecialchars($row["body"])'))).toEqual({});
    expect(app(php('$row["votes"]'))).toEqual({});
  });
  it("PHP: a mail, and a comment WordPress cleaned, are not named", () => {
    expect(app({ "contact.php": '<?php\n$body = sprintf("<p>%s</p>", $comment["message"]);\n$body .= "<p>" . $comment["name"] . "</p>";\nmail("me@example.com", "New message", $body);\n' })).toEqual({});
    expect(app({ "single.php": '<?php\nforeach (get_comments() as $comment) {\n  echo "<li>" . $comment->comment_content . "</li>";\n}\n' })).toEqual({});
  });
  it.each([['"<li>" + X + "</li>"'], ['"<li>%s</li>" % X'], ['"<li>{}</li>".format(X)'], ['f"<li>{X}</li>"']])("Flask: %s", (line) => {
    const py = (v: string) => ({ "app.py": `from flask import Flask\napp = Flask(__name__)\n\n@app.get("/")\ndef index():\n    return "".join(${line.replace("X", v)} for comment in Comment.query.all())\n` });
    expect(app(py("comment.text"))).toEqual({ "html-typed": ["app.py:6"] });
    expect(app(py("escape(comment.text)"))).toEqual({});
  });
});

describe("genclass cyber: a trace on its way to an answer", () => {
  it.each([
    ["Nest", "src/all.filter.ts", "export class AllFilter {\n  catch(exception, host) {\n    const body = {\n      message: exception.message,\n      trace: exception.stack,\n    };\n    SEND;\n  }\n}\n", "host.getResponse().status(500).json(body)", "this.logger.error(body)"],
    ["Express", "src/error.js", "module.exports = (err, req, res, next) => {\n  const payload = { message: 'x' };\n  payload.stack = err.stack;\n  SEND;\n};\n", "res.status(500).json(payload)", "logger.error(payload); res.status(500).json({ id: payload.id })"],
    ["FastAPI", "app/main.py", "import traceback\n\nasync def handler(request, exc):\n    tb = ''.join(traceback.format_exception(exc))\n    SEND\n", "return JSONResponse({'trace': tb}, status_code=500)", "print(tb)\n    return JSONResponse({'error': 'x'}, status_code=500)"],
    ["PHP", "src/Handler.php", "<?php\nfunction render($e) {\n  $body = [\n    'trace' => $e->getTraceAsString(),\n  ];\n  SEND;\n}\n", "return response()->json($body, 500)", "error_log(json_encode($body)); return response()->json(['error' => 'x'], 500)"],
    ["Java", "src/Advice.java", "class Advice {\n  ResponseEntity<?> handle(Exception ex) {\n    Map<String, Object> body = new HashMap<>();\n    body.put(\"trace\", ExceptionUtils.getStackTrace(ex));\n    SEND;\n  }\n}\n", "return ResponseEntity.status(500).body(body)", "monitor.record(body); return ResponseEntity.status(500).body(new Problem())"],
    ["Go", "main.go", "package main\n\nfunc failed(w http.ResponseWriter, err any) {\n\tresp := map[string]any{\"stack\": string(debug.Stack())}\n\tSEND\n}\n", "json.NewEncoder(w).Encode(resp)", "log.Println(resp)"],
  ])("%s: put in an object that is sent whole", (_name, file, code, sent, kept) => {
    expect(ids({ [file]: code.replace("SEND", sent) })).toEqual(["errors-shown"]);
    expect(app({ [file]: code.replace("SEND", kept) })).toEqual({});
  });
  it("not what is printed to the server's own log, sent to the team, or shown while developing", () => {
    expect(app({ "app.py": 'import traceback\nfrom flask import Flask, jsonify\n\n@app.errorhandler(Exception)\ndef oops(e):\n    print(traceback.format_exc())\n    return jsonify({"error": "x"}), 500\n' })).toEqual({});
    expect(app({ "src/bot.js": 'client.on("messageCreate", async (m) => {\n  try { await run(m); } catch (err) {\n    await logChannel.send({ content: err.stack });\n  }\n});\n' })).toEqual({});
    expect(app({ "server/error.ts": "export default defineNitroErrorHandler((error, event) =>\n  send(event, JSON.stringify({ stack: import.meta.dev ? error.stack : undefined })));\n" })).toEqual({});
  });
});

describe("genclass cyber: the page set as a whole", () => {
  it("every rule is written in full, and its words are plain", () => {
    for (const [id, r] of Object.entries(page.RULES)) {
      expect(r.title && r.why && r.fix && r.cwe.length, id).toBeTruthy();
      expect(`${r.title} ${r.why} ${r.fix}`, id).not.toMatch(/—|(?<!\w)!(?!\w|=|r)/);
    }
  });
  it("a comment and an empty project say nothing", () => {
    expect(app({ "src/a.ts": "// {@html comment.body}\n" })).toEqual({});
    expect(app({ "templates/comments.html": "{# {{ comment.body|safe }} #}\n<!-- x -->\n" })).toEqual({});
  });
});
