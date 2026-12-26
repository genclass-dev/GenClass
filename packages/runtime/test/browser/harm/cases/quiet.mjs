// Correct pages that come as near as they can to what a check of a visit looks for (src/visit): nothing may be told of
// them. Each says which real product or library behaves this way (named from memory, none was looked up). The visit ends as
// its maker wants (`ok`), also without GenClass. What needs no layout, no real focus and no real form is in test/visit-quiet.test.ts.
//   nice node test/browser/harm/run.mjs --workers 2 --checks quiet.mjs
// A line "TOLD quiet.mjs <case>: ..." is a false alarm.
import { W } from "../lab.mjs";

const V = `const $ = (s, e = document) => e.querySelector(s); const all = (s, e = document) => [...e.querySelectorAll(s)]; const on = (s, t, f) => (typeof s === "string" ? $(s) : s).addEventListener(t, f); const api = async (method, url, body) => { const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); };`;
const R = `import { useEffect, useRef, useState } from "react"; import { createRoot } from "react-dom/client"; import { createPortal, flushSync } from "react-dom"; const api = async (method, url, body) => (await fetch(url, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) })).json();`;
const UP = `requestAnimationFrame(() => (window.__up = true));`;
const APP = `createRoot(document.getElementById("app")).render(<App />); ${UP}`;
const CSS = `<style>body{font:16px system-ui;margin:24px;background:#fff;color:#111}button{font:inherit;padding:8px 14px}label{display:block;margin:8px 0}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0}</style>`;
/**
 * The visitor presses where it stands, whatever lies on top, and looks at what comes of it. (With the mouse alone:
 * Playwright's own click() looks at the page again afterwards, which counts as another act of the visitor's, and then
 * navigator.userActivation does not say any more that a window was opened.)
 */
const click = async (p, sel, ms = 900) => {
  const b = await p.locator(sel).first().boundingBox();
  await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await W(ms);
};
const thrice = async (p, sel, end = 3800) => { for (let i = 0; i < 3; i++) await click(p, sel, 900); await W(end); };
const text = (p, s) => p.locator(s).first().innerText();
/** Everything that is written is kept: st.log. */
const keeps = { state: () => ({ log: [] }), routes: (st, q, json) => (q.method === "GET" || st.log.push({ path: q.path, ...(q.body ?? {}) }), json(q.method === "POST" ? 201 : 200, { ok: true, id: st.log.length }, 120)) };

const FORM = [
  {
    // MUI <Checkbox required>: the real box has opacity 0 and lies over the drawn one; the browser's message points at it
    name: "MUI: a required box with opacity 0 over its picture",
    html: `${CSS}<style>.box{position:relative;display:inline-flex;width:24px;height:24px;border:2px solid #666;border-radius:4px;vertical-align:middle}.box input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}.box:has(:checked){background:#1976d2}</style><h1>Create your account</h1><form><label>E-mail <input name="email" type="email" value="ana@post.example" required></label><label><span class="box"><input type="checkbox" name="terms" required></span> I accept the terms</label><button>Sign up</button></form><p id="msg"></p>`,
    app: `${V} on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/accounts", { terms: true }); $("#msg").textContent = "Welcome"; }); ${UP}`,
    visit: async (p) => { await click(p, "button", 1200); await p.locator("[name=terms]").check(); await click(p, "button"); },
  },
  {
    // Tailwind UI, Flowbite: plans as cards, the radio is "sr-only peer"
    name: "Tailwind: plans as cards, the required radios are for screen readers only",
    html: `${CSS}<style>.card{border:2px solid #ccc;border-radius:12px;padding:16px;width:240px}.peer:checked+.card{border-color:#4f46e5}.peer:focus-visible+.card{outline:2px solid #4f46e5}</style><h1>Choose a plan</h1><form><label style="position:relative"><input class="sr-only peer" type="radio" name="plan" value="starter" required><div class="card">Starter, $9</div></label><label style="position:relative"><input class="sr-only peer" type="radio" name="plan" value="team" required><div class="card">Team, $29</div></label><button>Continue</button></form><p id="msg"></p>`,
    app: `${V} on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/plan", { plan: new FormData(e.target).get("plan") }); $("#msg").textContent = "Next: payment"; }); ${UP}`,
    visit: async (p) => { await click(p, "button", 1200); await click(p, "text=Team, $29"); await click(p, "button"); },
  },
  {
    // Radix Select in a form: a native select, visually hidden and aria-hidden, carries `required` for the browser
    name: "Radix Select: the native select behind it is required",
    lang: "jsx",
    html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [open, set] = useState(false); const [v, pick] = useState(""); const [done, say] = useState("");
      return <form onSubmit={async (e) => { e.preventDefault(); await api("POST", "/api/tickets", { topic: v }); say("Thanks, we are on it"); }}><h1>Contact support</h1>
        <div style={{ position: "relative" }}><button type="button" role="combobox" aria-expanded={open} aria-label="Topic" onClick={() => set(!open)}>{v || "Choose a topic"} ▾</button>
          <select aria-hidden tabIndex={-1} required name="topic" value={v} onChange={(e) => pick(e.target.value)} style={{ position: "absolute", border: 0, width: 1, height: 1, padding: 0, margin: -1, overflow: "hidden", clip: "rect(0, 0, 0, 0)", whiteSpace: "nowrap", wordWrap: "normal" }}><option value="" /><option>Billing</option><option>Login</option></select>
          {open && createPortal(<div role="listbox" style={{ position: "absolute", top: 180, left: 24, background: "#fff", border: "1px solid #ccc" }}>{["Billing", "Login"].map((x) => <div role="option" key={x} style={{ padding: 8 }} onClick={() => (pick(x), set(false))}>{x}</div>)}</div>, document.body)}</div>
        <button id="send">Send</button><p id="msg">{done}</p></form>; }; ${APP}`,
    visit: async (p) => { await click(p, "#send", 1200); await click(p, "[role=combobox]"); await click(p, "[role=option]"); await click(p, "#send"); },
  },
  {
    // Tailwind UI "Upload a file or drag and drop"
    name: "dropzone: the required file field is for screen readers only",
    html: `${CSS}<h1>Add a cover photo</h1><form><label for="f" style="border:2px dashed #bbb;padding:32px;width:320px;text-align:center;position:relative">Upload a file or drag and drop<input id="f" name="photo" type="file" class="sr-only" required></label><button>Save photo</button></form><p id="msg"></p>`,
    app: `${V} on("#f", "change", (e) => ($("label").firstChild.data = e.target.files[0].name)); on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/photos", { name: $("#f").files[0].name }); $("#msg").textContent = "Saved"; }); ${UP}`,
    visit: async (p) => { await click(p, "button", 1200); await p.setInputFiles("#f", { name: "lake.jpg", mimeType: "image/jpeg", buffer: Buffer.from("x") }); await click(p, "button"); },
  },
  {
    // star ratings (WooCommerce, Yotpo): radios with opacity 0 under the stars
    name: "stars: required radios that cannot be seen under the stars",
    html: `${CSS}<style>.stars{display:inline-flex;position:relative}.stars label{margin:0;font-size:32px;color:#bbb;cursor:pointer}.stars input{position:absolute;bottom:0;left:50%;opacity:0;pointer-events:none}.stars:has(:checked) label{color:#f5a623}</style><h1>How was the stay?</h1><form><fieldset class="stars"><input type="radio" id="s1" name="stars" value="1" required><label for="s1">★</label><input type="radio" id="s2" name="stars" value="2"><label for="s2">★</label><input type="radio" id="s3" name="stars" value="3"><label for="s3">★</label></fieldset><p><button>Send review</button></p></form><p id="msg"></p>`,
    app: `${V} on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/reviews", { stars: 3 }); $("#msg").textContent = "Thank you"; }); ${UP}`,
    visit: async (p) => { await click(p, "button", 1200); await click(p, "label[for=s3]"); await click(p, "button"); },
  },
  {
    // Typeform, JotForm: a draft may be saved at any time; the app asks the browser whether everything is there
    name: "wizard: Save draft asks checkValidity() whether the later steps are complete",
    html: `${CSS}<h1>Apply for the grant</h1><form><section id="s1"><label>Project <input name="project" value="School garden" required></label></section><section id="s2" hidden><label>Budget <input name="budget" required></label></section><button type="button" id="draft">Save draft</button> <button type="button" id="next">Next</button></form><p id="msg"></p>`,
    app: `${V} on("#draft", "click", async () => { $("#draft").classList.add("busy"); await api("POST", "/api/drafts", { project: $("[name=project]").value, complete: $("form").checkValidity() }); $("#draft").classList.remove("busy"); $("#msg").textContent = "Draft saved"; }); on("#next", "click", () => (($("#s1").hidden = true), ($("#s2").hidden = false))); ${UP}`,
    ...keeps, routes: (st, q, json) => (st.log.push(q.body), json(201, {}, 900)),
    visit: async (p) => { await click(p, "#draft", 1800); },
    ok: (r) => r.log.length === 1 && r.log[0].complete === false && r.msg === "Draft saved",
  },
  {
    // LinkedIn-like "profile strength", tax programmes: a bar that says how much is filled in
    name: "wizard: the bar counts the fields that are valid, hidden steps too",
    html: `${CSS}<style>#bar{height:8px;background:#ddd;width:300px}#bar i{display:block;height:100%;background:#0a0;width:0;transition:width .2s}</style><h1>Moving in</h1><div id="bar" role="progressbar" aria-valuenow="0"><i></i></div><form><section id="s1"><p>Do you have pets?</p><label><input type="radio" name="pets" value="yes" required> Yes</label><label><input type="radio" name="pets" value="no" required> No</label></section><section id="s2" hidden><label>Your phone <input name="phone" required></label></section><button type="button" id="next">Next</button><button id="send" hidden>Send</button></form><p id="msg"></p>`,
    app: `${V} const count = () => { const f = ["pets", "phone"].filter((n) => $("form").elements[n][0]?.checkValidity() ?? $("form").elements[n].checkValidity()); $("#bar").setAttribute("aria-valuenow", f.length * 50); $("#bar i").style.width = f.length * 50 + "%"; }; on("form", "input", count); on("#next", "click", () => (($("#s1").hidden = $("#next").hidden = true), ($("#s2").hidden = $("#send").hidden = false))); on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/moves", { pets: $("form").pets.value }); $("#msg").textContent = "Done"; }); ${UP}`,
    visit: async (p) => { await click(p, "[value=no]", 1200); await click(p, "#next"); await p.fill("[name=phone]", "555 0123"); await click(p, "#send"); },
  },
  {
    // shop themes with swatches: the select behind them is hidden, the theme marks the swatches when it is empty
    name: "shop: a hidden select behind the swatches, a class shows the message that is there already",
    html: `${CSS}<style>.hint{visibility:hidden;color:#b00}.missing .hint{visibility:visible}.missing .sw{outline:2px solid #b00}.sw{width:32px;height:32px;border-radius:50%;margin-right:8px}.sw.on{box-shadow:0 0 0 3px #111}</style><h1>Linen shirt</h1><form><fieldset id="colour"><legend>Colour</legend><button type="button" class="sw" style="background:#335" aria-label="Navy"></button><button type="button" class="sw" style="background:#a43" aria-label="Rust"></button><p class="hint">Please choose a colour</p><select name="colour" required style="display:none"><option></option><option>Navy</option><option>Rust</option></select></fieldset><button id="add">Add to basket</button></form><p id="msg"></p>`,
    app: `${V} on("select", "invalid", () => $("#colour").classList.add("missing")); for (const b of all(".sw")) on(b, "click", () => { $("select").value = b.getAttribute("aria-label"); all(".sw").forEach((x) => x.classList.toggle("on", x === b)); $("#colour").classList.remove("missing"); }); on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/basket", { colour: $("select").value }); $("#msg").textContent = "In your basket"; }); ${UP}`,
    visit: async (p) => { await click(p, "#add", 1200); await click(p, ".sw"); await click(p, "#add"); },
  },
  {
    // the same with the popover API: the hint opens in the top layer, nothing on the page changes for it
    name: "date picker: the hint opens as a popover at the calendar",
    html: `${CSS}<h1>Book a visit</h1><form><div id="cal"><button type="button" data-d="2026-05-12">12 May</button> <button type="button" data-d="2026-05-13">13 May</button></div><input name="day" required style="display:none"><div id="hint" popover style="border:1px solid #b00;padding:8px">Pick a day first</div><p><button id="send">Book</button></p></form><p id="msg"></p>`,
    app: `${V} on("[name=day]", "invalid", () => $("#hint").showPopover()); for (const b of all("[data-d]")) on(b, "click", () => { $("[name=day]").value = b.dataset.d; all("[data-d]").forEach((x) => (x.ariaPressed = String(x === b))); }); on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/visits", { day: $("[name=day]").value }); $("#msg").textContent = "Booked"; }); ${UP}`,
    visit: async (p) => { await click(p, "#send", 1200); await p.keyboard.press("Escape"); await click(p, "[data-d]"); await click(p, "#send"); },
  },
  {
    // GOV.UK pattern "conditionally revealing": what is hidden is disabled
    name: "a field that only some need is disabled while it is hidden",
    html: `${CSS}<h1>How may we reach you?</h1><form><label><input type="radio" name="by" value="mail" checked> By post</label><label><input type="radio" name="by" value="phone"> By phone</label><div id="more" hidden><label>Phone number <input name="phone" required disabled></label></div><button>Continue</button></form><p id="msg"></p>`,
    app: `${V} on("form", "change", (e) => { if (e.target.name !== "by") return; const on = e.target.value === "phone"; $("#more").hidden = !on; $("[name=phone]").disabled = !on; }); on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/contact", { by: $("form").by.value }); $("#msg").textContent = "Thanks"; }); ${UP}`,
    visit: async (p) => { await click(p, "button"); },
  },
].map((c) => ({ ...keeps, result: async (p, st) => ({ log: st.log, msg: await text(p, "#msg") }), ok: (r) => r.log.length === 1 && !!r.msg, ...c, name: `form-refused: ${c.name}` }));

const COVERED = [
  {
    // Elementor, Webflow, form builders: what stands on the canvas is there to be picked, not to be pressed
    name: "page builder: a press on the block that is picked already",
    html: `${CSS}<style>.block{position:relative;width:360px;padding:16px;border:1px dashed #ccc}.block .shield{position:absolute;inset:0}.block.on{outline:2px solid #2684ff}aside{position:absolute;left:460px;top:80px}</style><h1>Edit page</h1><div class="block"><h2>Spring sale</h2><div class="shield"></div></div><div class="block" id="cta"><button type="button">Shop now</button><div class="shield"></div></div><aside><label>Text <input id="t"></label></aside>`,
    app: `${V} let picked; for (const b of all(".block")) on(b, "click", () => { if (picked === b) return; picked = b; all(".block").forEach((x) => x.classList.toggle("on", x === b)); $("#t").value = b.querySelector("h2,button").textContent; }); on("#t", "input", () => { if (picked) picked.querySelector("h2,button").textContent = $("#t").value; }); ${UP}`,
    visit: async (p) => { await click(p, "#cta button"); await click(p, "#cta button"); await p.fill("#t", "Shop the sale"); await W(300); },
    result: (p) => text(p, "#cta button"), ok: (r) => r === "Shop the sale",
  },
  {
    // comment boxes of many sites (Draft.js, Quill themes): the placeholder is an element of its own and hands the focus on
    name: "editor: a press on the placeholder puts the caret in the field below it",
    html: `${CSS}<style>.ed{position:relative;border:1px solid #bbb;width:420px;min-height:80px}.ed [contenteditable]{min-height:80px;padding:12px}.ph{position:absolute;left:0;right:0;top:0;padding:12px;color:#888}.full .ph{display:none}</style><h1>Discussion</h1><div class="ed"><div contenteditable="true" role="textbox" aria-label="Comment"></div><div class="ph">Write a comment…</div></div>`,
    app: `${V} on(".ph", "click", () => $("[contenteditable]").focus()); on("[contenteditable]", "input", () => $(".ed").classList.toggle("full", !!$("[contenteditable]").textContent)); ${UP}`,
    visit: async (p) => { await click(p, ".ph", 1200); await p.keyboard.type("Looks good", { delay: 40 }); await W(300); },
    result: (p) => text(p, "[contenteditable]"), ok: (r) => r === "Looks good",
  },
  {
    // jsPDF, ffmpeg.wasm, Squoosh: the work is done in a worker, a clear layer keeps the page as it is meanwhile
    name: "export: a clear layer keeps the page still while a worker makes the file",
    html: `${CSS}<style>#block{position:fixed;inset:0}#block[hidden]{display:none}#spin{position:fixed;top:16px;right:16px;padding:8px 12px;background:#111;color:#fff;border-radius:8px}@keyframes r{to{rotate:1turn}}#spin i{display:inline-block;width:12px;height:12px;border:2px solid #fff;border-top-color:transparent;border-radius:50%;animation:r 1s linear infinite}</style><h1>Holiday album</h1><button id="pdf">Make PDF</button> <button id="title">Change title</button><div id="block" hidden><div id="spin"><i></i> Making your PDF…</div></div><p id="msg"></p>`,
    app: `${V} on("#pdf", "click", () => { $("#block").hidden = false; const w = new Worker(URL.createObjectURL(new Blob(["setTimeout(() => postMessage(1), 2600)"]))); w.onmessage = () => { $("#block").hidden = true; $("#msg").textContent = "album.pdf is ready"; }; }); on("#title", "click", () => ($("h1").textContent = "Summer album")); ${UP}`,
    visit: async (p) => { await click(p, "#pdf", 600); await click(p, "#title", 2600); await click(p, "#title", 400); },
    result: async (p) => [await text(p, "#msg"), await text(p, "h1")], ok: (r) => r[0] === "album.pdf is ready" && r[1] === "Summer album",
  },
  {
    // start pages of SaaS products (Linear, Stripe): the product drawn in HTML, as a picture, behind a clear layer
    name: "start page: the product is shown as a picture made of HTML",
    html: `${CSS}<style>.shot{position:relative;width:520px;border:1px solid #ddd;border-radius:12px;padding:16px;box-shadow:0 8px 30px #0002}.shot .glass{position:absolute;inset:0}</style><h1>Plan work without meetings</h1><a href="#start" id="cta">Start for free</a><div class="shot" aria-hidden="true"><b>Sprint 12</b> <button tabindex="-1" type="button">New issue</button><ul><li>Fix the login page</li><li>Write the invoice mail</li></ul><div class="glass"></div></div><p id="start">Create an account</p>`,
    app: `${V} ${UP}`,
    visit: async (p) => { await click(p, ".shot button"); await click(p, "#cta"); },
    result: (p) => p.evaluate(() => location.hash), ok: (r) => r === "#start",
  },
  {
    // MUI Dialog, Bootstrap modal: the backdrop fades out for 0.3 s and still lies there
    name: "a dialog fades out, and the visitor presses before it is gone",
    html: `${CSS}<style>.back{position:fixed;inset:0;background:#0006;opacity:1;transition:opacity .3s;display:grid;place-items:center}.back.out{opacity:0}</style><h1>Orders</h1><button id="new">New order</button><p id="msg"></p><div class="back"><div role="dialog" style="background:#fff;padding:24px">We changed our prices <button id="ok">Got it</button></div></div>`,
    app: `${V} on("#ok", "click", () => { $(".back").classList.add("out"); setTimeout(() => $(".back").remove(), 320); }); on("#new", "click", () => ($("#msg").textContent = "New order")); ${UP}`,
    visit: async (p) => { await click(p, "#ok", 180); await click(p, "#new", 900); await click(p, "#new", 500); },
    result: (p) => text(p, "#msg"), ok: (r) => r === "New order",
  },
  {
    // Radix Toast, Sonner: the region for the notes covers the page's lower part and lets presses through
    name: "the region for notes lies over the page and lets presses through",
    html: `${CSS}<style>.region{position:fixed;inset:0;pointer-events:none;display:flex;align-items:end}.note{pointer-events:auto;background:#111;color:#fff;padding:12px;margin:16px}</style><h1>Team</h1><button id="b">Invite</button><p id="msg"></p><div class="region" role="region" aria-label="Notifications"><div class="note">Ana joined</div></div>`,
    app: `${V} on("#b", "click", () => ($("#msg").textContent = "Invited")); ${UP}`,
    visit: (p) => click(p, "#b"), result: (p) => text(p, "#msg"), ok: (r) => r === "Invited",
  },
  {
    // Headless UI 1, MUI Popover: a clear layer behind the open panel closes it, and nothing more
    name: "a clear layer closes the open panel, the press goes no further",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [open, set] = useState(false); const [n, more] = useState(0); return <main><h1>Photos</h1><button id="f" onClick={() => set(true)}>Filter</button> <button id="s" onClick={() => more(n + 1)}>Share</button><p id="msg">{n ? "Shared" : ""}</p>{open && createPortal(<><div style={{ position: "fixed", inset: 0 }} aria-hidden onClick={() => set(false)} /><div style={{ position: "absolute", top: 160, left: 24, border: "1px solid #ccc", background: "#fff", padding: 16 }}>Only favourites</div></>, document.body)}</main>; }; ${APP}`,
    visit: async (p) => { await click(p, "#f"); await click(p, "#s"); await click(p, "#s"); }, result: (p) => text(p, "#msg"), ok: (r) => r === "Shared",
  },
  {
    // MUI Tooltip around a button that is off: the span on top takes the pointer so that the reason can be shown
    name: "a clear span over a button that is off says why",
    html: `${CSS}<style>.why{position:relative;display:inline-block}.why span{position:absolute;inset:0}.why button{color:#999;background:#eee;border:0}.why:hover::after{content:"Add a card first";position:absolute;top:44px;left:0;background:#111;color:#fff;padding:6px;white-space:nowrap}</style><h1>Billing</h1><div class="why"><button aria-disabled="true">Upgrade</button><span></span></div> <button id="card">Add a card</button><p id="msg"></p>`,
    app: `${V} on("#card", "click", () => ($("#msg").textContent = "Card number")); ${UP}`,
    visit: async (p) => { await click(p, ".why button"); await click(p, "#card"); }, result: (p) => text(p, "#msg"), ok: (r) => r === "Card number",
  },
  {
    // Figma, Vercel Comments: in comment mode a clear layer over the page takes the press and puts a pin there
    name: "comment mode: a press on the page puts a pin there",
    html: `${CSS}<style>#layer{position:fixed;inset:0;cursor:default}.pin{position:absolute;width:20px;height:20px;border-radius:50%;background:#f50}</style><h1>Draft of the shop</h1><button id="buy">Buy</button><div id="layer"></div>`,
    app: `${V} on("#layer", "click", (e) => { const i = document.createElement("i"); i.className = "pin"; i.style.left = e.clientX + "px"; i.style.top = e.clientY + "px"; $("#layer").append(i); }); ${UP}`,
    visit: (p) => click(p, "#buy"), result: (p) => p.locator(".pin").count(), ok: (r) => r === 1,
  },
  {
    // same-document view transitions (Astro, React Router): the page is a picture for as long as they run
    name: "a view transition runs, and the visitor presses",
    html: `${CSS}<style>::view-transition-group(*){animation-duration:.5s}</style><h1>Overview</h1><button id="t">Details</button> <button id="b">Follow</button><p id="msg"></p>`,
    app: `${V} on("#t", "click", () => document.startViewTransition(() => ($("h1").textContent = "Details"))); on("#b", "click", () => ($("#msg").textContent = "Following")); ${UP}`,
    visit: async (p) => { await click(p, "#t", 200); await click(p, "#b", 1000); await click(p, "#b", 500); }, result: (p) => text(p, "#msg"), ok: (r) => r === "Following",
  },
].map((c) => ({ ...keeps, ...c, name: `press-covered: ${c.name}` }));

/** A second of a quiet tone. */
const wav = (() => { const n = 800, b = Buffer.alloc(44 + n, 128); b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(n, 40); return b; })();
const DEAD = [
  {
    // Google Translate, Duolingo: the word is read out
    name: "Listen reads the word out (speech)",
    html: `${CSS}<h1>la cerise</h1><p>the cherry</p><button id="b">Listen</button>`,
    app: `${V} on("#b", "click", () => { const u = new SpeechSynthesisUtterance("la cerise"); u.lang = "fr-FR"; speechSynthesis.speak(u); __log.push(1); }); ${UP}`,
  },
  {
    // dictionaries (Leo, Cambridge): new Audio(url).play(), the player is never on the page
    name: "Pronunciation plays a sound that is not on the page",
    html: `${CSS}<h1>thorough</h1><button id="b">Pronunciation</button>`, files: { "/thorough.wav": ["audio/wav", wav] },
    app: `${V} on("#b", "click", () => { const a = new Audio("/thorough.wav"); a.addEventListener("play", () => __log.push(1)); a.play(); }); ${UP}`,
  },
  {
    // drum machines, metronomes, sound boards: Web Audio
    name: "a drum pad (Web Audio)",
    html: `${CSS}<h1>Beat maker</h1><button id="b">Snare</button> <button>Kick</button>`,
    app: `${V} let c; on("#b", "click", () => { c ??= new AudioContext(); const o = c.createOscillator(); o.connect(c.destination); o.start(); o.stop(c.currentTime + 0.1); __log.push(1); }); ${UP}`,
  },
  {
    // FileSaver.js, TanStack Table's CSV export: a link that is never on the page is pressed by the code
    name: "Export CSV saves a file",
    html: `${CSS}<h1>Expenses</h1><table><tr><td>Train</td><td>42.00</td></tr></table><button id="b">Export CSV</button>`,
    app: `${V} on("#b", "click", () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["Train;42.00"], { type: "text/csv" })); a.download = "expenses.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 40000); }); ${UP}`,
    before: (p, st) => p.on("download", () => st.log.push(1)), result: (p, st) => st.log.length,
  },
  {
    // password managers, sign-up forms: v-model writes the field's value, which changes nothing in the page's tree
    name: "Vue: Generate puts a new password in the field",
    html: `${CSS}<div id="app"></div>`,
    app: `import { createApp, ref } from "vue/dist/vue.esm-bundler.js"; createApp({ setup() { const pw = ref(""); let n = 0; return { pw, make() { pw.value = ["brisk-otter-41", "calm-river-77", "plain-stone-19", "warm-cedar-52"][n++]; } }; }, template: '<h1>New password</h1><label>Password <input v-model="pw" name="pw"></label><button id="b" type="button" @click="make">Generate</button>' }).mount("#app"); ${UP}`,
    result: (p) => p.inputValue("[name=pw]"), ok: (r) => r === "plain-stone-19",
  },
  {
    // shop themes: input.stepUp() in the button's handler, or jQuery's .val(n).trigger("change"), which is no event of the page
    name: "jQuery: the stepper of a basket",
    html: `${CSS}<h1>Olive oil</h1><div class="quantity"><button type="button" aria-label="Decrease quantity">−</button><input type="number" name="quantity" value="1" min="1"><button type="button" id="b" aria-label="Increase quantity">+</button></div><button id="add">Add to basket</button>`,
    app: `import $ from "jquery"; $(".quantity").on("click", "button", function () { const f = $("[name=quantity]"); f.val(Math.max(1, +f.val() + (this.id === "b" ? 1 : -1))).trigger("change"); }); ${UP}`,
    result: (p) => p.inputValue("[name=quantity]"), ok: (r) => r === "4",
  },
  {
    // Svelte's bind:value and hand-written pages do the same
    name: "Shorter and Longer set a slider",
    html: `${CSS}<h1>Timer</h1><input type="range" id="r" min="0" max="60" value="10" step="5"><button id="b">Longer</button>`,
    app: `${V} on("#b", "click", () => $("#r").stepUp()); ${UP}`,
    result: (p) => p.inputValue("#r"), ok: (r) => r === "25",
  },
  {
    // DaisyUI, Bulma "is-hoverable", many CSS-only menus: the menu is there for as long as the focus is
    name: "DaisyUI: a menu that opens with the focus (:focus-within)",
    html: `${CSS}<style>.menu{visibility:hidden;border:1px solid #ccc;padding:8px;width:160px}.dropdown:focus-within .menu{visibility:visible}</style><h1>Files</h1><div class="dropdown"><div tabindex="0" role="button" id="b" style="display:inline-block;padding:8px;border:1px solid #888">Options</div><ul tabindex="0" class="menu"><li><a href="#rename">Rename</a></li></ul></div><p id="else">12 files</p>`,
    app: `${V} ${UP}`,
    visit: async (p) => { for (let i = 0; i < 3; i++) { await click(p, "#b", 800); await click(p, "#else", 400); } await click(p, "#b", 3800); },
    result: (p) => p.locator(".menu").evaluate((e) => getComputedStyle(e).visibility), ok: (r) => r === "visible",
  },
  {
    // readers and news sites (design systems with constructable sheets: Fluent, Lit): no element changes
    name: "Larger text changes a style sheet",
    html: `${CSS}<h1>The long read</h1><p id="p">It had rained for a week.</p><button id="b">Larger text</button>`,
    app: `${V} let n = 16; const s = new CSSStyleSheet(); document.adoptedStyleSheets = [s]; on("#b", "click", () => s.replaceSync("#p{font-size:" + (n += 2) + "px}")); ${UP}`,
    result: (p) => p.locator("#p").evaluate((e) => getComputedStyle(e).fontSize), ok: (r) => r === "22px",
  },
  {
    // Motion One, animation docs: element.animate() changes no attribute
    name: "Replay runs an animation again (Web Animations)",
    html: `${CSS}<h1>Easing: spring</h1><div id="d" style="width:40px;height:40px;background:#f50"></div><button id="b">Replay</button>`,
    app: `${V} on("#b", "click", () => { $("#d").animate([{ transform: "none" }, { transform: "translateX(200px)" }], { duration: 600, easing: "ease-out" }); __log.push(1); }); ${UP}`,
  },
  {
    // code blocks of docs sites: "Copied" is written by the style sheet while the button has the focus
    name: "Copy writes to the clipboard, the style sheet says so",
    html: `${CSS}<style>#b:focus::after{content:" ✓ Copied"}</style><h1>Install</h1><pre>npm i left-pad</pre><button id="b">Copy</button>`,
    app: `${V} on("#b", "click", () => navigator.clipboard.writeText("npm i left-pad").then(() => __log.push(1))); ${UP}`,
    before: (p, _st, { ctx }) => ctx.grantPermissions(["clipboard-read", "clipboard-write"]),
  },
  {
    // editors that save by themselves keep a Save button for those who look for one
    name: "Save when everything is saved already, as the page says",
    html: `${CSS}<h1>Minutes of the meeting</h1><textarea>Present: Ana, Bo</textarea><p id="msg">All changes saved</p><button id="b">Save</button>`,
    app: `${V} let was = $("textarea").value; on("#b", "click", async () => { const now = $("textarea").value; if (now === was) return; $("#msg").textContent = "Saving…"; await api("POST", "/api/minutes", { text: now }); was = now; $("#msg").textContent = "All changes saved"; }); ${UP}`,
    result: (p) => text(p, "#msg"), ok: (r) => r === "All changes saved",
  },
  {
    // Google Calendar: Today on today
    name: "Today, in a calendar that shows today",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [m, go] = useState(0); return <main><h1>{["May", "June", "July"][m + 1]} 2026</h1><button onClick={() => go(-1)}>Previous month</button> <button id="b" onClick={() => go(0)}>Today</button> <button onClick={() => go(1)}>Next month</button></main>; }; ${APP}`,
    result: (p) => text(p, "h1"), ok: (r) => r === "June 2026",
  },
  {
    // Bootstrap's and Vuetify's older markup: off by a class, grey, "not allowed" under the pointer, and the page says why
    name: "a button that is off by its class, and the page says why",
    html: `${CSS}<style>.off{opacity:.45;cursor:not-allowed}</style><h1>Rent a bike</h1><p>Choose a day to go on.</p><div role="button" tabindex="0" class="btn off" id="b" style="display:inline-block;padding:8px 14px;background:#06c;color:#fff">Continue</div>`,
    app: `${V} on("#b", "click", (e) => { if (e.currentTarget.classList.contains("off")) return; location.hash = "pay"; }); ${UP}`,
    result: (p) => text(p, "p"), ok: () => true,
  },
  {
    // Google Slides' remote, reveal.js speaker view: the slides are in another window
    name: "a remote for slides in another window (BroadcastChannel)",
    html: `${CSS}<h1>Remote</h1><button>Previous slide</button> <button id="b">Next slide</button>`,
    app: `${V} const c = new BroadcastChannel("slides"); on("#b", "click", () => c.postMessage({ by: 1 })); ${UP}`,
    before: async (p, st, { ctx, base }) => { const q = await ctx.newPage(); await q.goto(`${base}/`); await q.evaluate(() => { window.n = 0; window.ch = new BroadcastChannel("slides"); window.ch.onmessage = (e) => (window.n += e.data.by); }); st.wall = q; await p.bringToFront(); },
    result: (_p, st) => st.wall.evaluate(() => window.n),
  },
  {
    // Google Photos, file managers: boxes are ticked by the code
    name: "Invert selection ticks other boxes",
    html: `${CSS}<h1>12 photos</h1><label><input type="checkbox" checked> Lake</label><label><input type="checkbox"> Pier</label><button id="b">Invert selection</button>`,
    app: `${V} on("#b", "click", () => all("input").forEach((x) => (x.checked = !x.checked))); ${UP}`,
    result: (p) => p.locator("input").evaluateAll((l) => l.map((x) => x.checked).join()), ok: (r) => r === "false,true",
  },
  {
    // avatars: the file field is made by the code, and the visitor closes the browser's window again
    name: "Choose a photo opens the browser's window for files",
    html: `${CSS}<h1>Profile</h1><button id="b">Choose a photo</button>`,
    app: `${V} on("#b", "click", () => { const f = document.createElement("input"); f.type = "file"; f.onchange = () => ($("h1").textContent = f.files[0].name); f.click(); __log.push(1); }); ${UP}`,
  },
  {
    // banks, invoices
    name: "Open invoice opens a window of its own",
    html: `${CSS}<h1>Invoice 1042</h1><button id="b">Open as PDF</button>`, files: { "/invoice.txt": ["text/plain", "Invoice 1042"] },
    app: `${V} on("#b", "click", () => void window.open("/invoice.txt")); ${UP}`,
    before: (_p, st, { ctx }) => ctx.on("page", () => st.log.push(1)), result: (p, st) => st.log.length,
  },
  {
    // Shoelace, Salesforce components: what is drawn is in a closed root
    name: "a component with a closed root shows what the button does",
    html: `${CSS}<h1>Seats</h1><seat-count></seat-count><button id="b">One more seat</button>`,
    app: `${V} customElements.define("seat-count", class extends HTMLElement { constructor() { super(); this.r = this.attachShadow({ mode: "closed" }); this.n = 1; this.r.innerHTML = "<b>1</b>"; } more() { this.r.querySelector("b").textContent = ++this.n; } }); on("#b", "click", () => $("seat-count").more()); ${UP}`,
    result: (p) => p.evaluate(() => document.querySelector("seat-count").n), ok: (r) => r === 4,
  },
  {
    // Stripe Elements: the card stands in a frame, and what is wrong with it is said there
    name: "Pay, and the frame with the card says what is missing",
    html: `${CSS}<h1>Your order</h1><iframe src="/card.html" width="400" height="90"></iframe><button id="b">Pay 42 €</button>`, files: { "/card.html": ["text/html", `<input placeholder="1234 1234 1234 1234"><p></p><script>onmessage = () => (document.querySelector("p").textContent = "Your card's number is incomplete.")</script>`] },
    app: `${V} on("#b", "click", () => $("iframe").contentWindow.postMessage("pay", "*")); ${UP}`,
    result: (p) => p.frames()[1].textContent("p"), ok: (r) => /incomplete/.test(r),
  },
].map((c) => ({
  ...keeps, result: (p) => p.evaluate(() => window.__log.length), ok: (r) => r === 3, ...c, name: `button-dead: ${c.name}`,
  visit: async (p, st, t) => { await c.before?.(p, st, t); await (c.visit ?? ((q) => thrice(q, "#b")))(p, st, t); },
}));

const ENTER = [
  {
    // Spotify "Recommended", Slack "Add people": Enter takes the first match, and the search word stays for the next one
    name: "playlist: Enter adds the first song that was found",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const SONGS = ["Blue Moon", "Blue Monday", "Blue Train", "Red House"]; const App = () => { const [q, set] = useState(""); const [mine, add] = useState([]); const found = q ? SONGS.filter((s) => s.toLowerCase().includes(q) && !mine.includes(s)) : []; return <form onSubmit={(e) => e.preventDefault()}><h1>My playlist</h1><ol>{mine.map((s) => <li key={s}>{s}</li>)}</ol><label>Find songs <input value={q} onChange={(e) => set(e.target.value)} /></label><small>Enter adds the first one</small><ul>{found.map((s) => <li key={s}>{s} <button onClick={(e) => (e.preventDefault(), add([...mine, s]))}>Add</button></li>)}</ul></form>; }; ${APP}`,
    visit: async (p) => { await p.locator("input").pressSequentially("blue", { delay: 60 }); await W(300); await p.keyboard.press("Enter"); await W(1200); await p.keyboard.press("Enter"); await W(1200); },
    result: (p) => text(p, "ol"), ok: (r) => /Blue Moon\s+Blue Monday/.test(r),
  },
  {
    // packing stations (ShipStation, Shopify's fulfilment): the scanner types a code and Enter, the line with it is packed
    name: "packing: a scanned code leaves its own line, Enter packs it",
    html: `${CSS}<h1>Pack order 1042</h1><form><label>Scan <input id="scan" autofocus></label><ul><li data-c="4006381">Pencils <button>Packed</button></li><li data-c="5012345">Notebook <button>Packed</button></li><li data-c="7310865">Milk <button>Packed</button></li></ul></form><p id="msg"></p>`,
    app: `${V} on("#scan", "input", () => { const v = $("#scan").value; const l = $("ul"); const hit = all("li").find((x) => x.dataset.c === v); if (hit) l.prepend(hit); }); on("ul", "click", (e) => { if (!e.target.matches("button")) return; e.preventDefault(); const li = e.target.closest("li"); li.remove(); $("#msg").textContent += li.firstChild.data.trim() + " packed. "; $("#scan").select(); }); ${UP}`,
    visit: async (p) => { for (const c of ["5012345", "7310865"]) { await p.locator("#scan").focus(); await p.keyboard.type(c, { delay: 15 }); await p.keyboard.press("Enter"); await W(1200); } },
    result: async (p) => [await text(p, "#msg"), await p.locator("li").count()], ok: (r) => r[0] === "Notebook packed. Milk packed." && r[1] === 1,
  },
  {
    // Shopify's admin: a bar "Unsaved changes" with Save on top, and Save at the end of the page as well
    name: "settings: Enter saves, and the bar for unsaved changes goes",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [was, keep] = useState("Corner Shop"); const [v, set] = useState(was); const save = async (e) => { e.preventDefault(); await api("PUT", "/api/shop", { name: v }); keep(v); }; return <form>{v !== was && <div style={{ background: "#222", color: "#fff", padding: 12 }}>Unsaved changes <button onClick={save}>Save</button></div>}<h1>Shop details</h1><label>Name <input value={v} onChange={(e) => set(e.target.value)} /></label><button onClick={save}>Save</button></form>; }; ${APP}`,
    visit: async (p) => { await p.locator("input").focus(); await p.keyboard.press("End"); await p.keyboard.type(" No 7", { delay: 50 }); await W(300); await p.keyboard.press("Enter"); await W(1500); },
    result: (p, st) => st.log.map((x) => x.name), ok: (r) => r.join() === "Corner Shop No 7",
  },
  {
    // moderation queues (Discourse, Disqus): the reason stays for the next one
    name: "moderation: Enter turns down the first in the queue with the reason that is given",
    html: `${CSS}<h1>3 comments to look at</h1><form><label>Reason <input id="why"></label><p>Enter turns down the first one.</p><div id="q"><article>Cheap watches!!! <button name="no">Turn down</button></article><article>Win a phone now <button name="no">Turn down</button></article><article>Nice photo <button name="no">Turn down</button></article></div></form>`,
    app: `${V} on("#q", "click", async (e) => { if (e.target.name !== "no") return; e.preventDefault(); const a = e.target.closest("article"); a.remove(); await api("POST", "/api/turned-down", { text: a.firstChild.data.trim(), why: $("#why").value }); }); ${UP}`,
    visit: async (p) => { await p.locator("#why").pressSequentially("spam", { delay: 50 }); await W(300); for (let i = 0; i < 2; i++) { await p.keyboard.press("Enter"); await W(1300); } },
    result: (p, st) => st.log.map((x) => x.text), ok: (r) => r.join() === "Cheap watches!!!,Win a phone now",
  },
  {
    // react-hook-form's useFieldArray example, as it should be
    name: "guests: Remove has a type, Enter sends the list",
    html: `${CSS}<h1>Guests</h1><form><div class="row"><input value="Marta"> <button type="button">Remove</button></div><div class="row"><input value="Henrik"> <button type="button">Remove</button></div><button>Save</button></form><p id="msg"></p>`,
    app: `${V} on("form", "click", (e) => e.target.textContent === "Remove" && e.target.closest(".row").remove()); on("form", "submit", async (e) => { e.preventDefault(); await api("POST", "/api/guests", { n: all(".row").length }); $("#msg").textContent = "Saved"; }); ${UP}`,
    visit: async (p) => { await p.locator("input").nth(1).pressSequentially(" Lund", { delay: 50 }); await p.keyboard.press("Enter"); await W(1200); }, result: (p, st) => st.log.map((x) => x.n), ok: (r) => r.join() === "2",
  },
  {
    // MUI Autocomplete with freeSolo, GitHub topics: Enter makes a tag of the word
    name: "tags: Enter makes a tag of what was typed",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [tags, set] = useState(["garden", "tools"]); const [v, type] = useState(""); return <form onSubmit={(e) => e.preventDefault()}><h1>Tags</h1>{tags.map((t) => <span key={t} style={{ marginRight: 8 }}>{t} <button aria-label={"Remove " + t} onClick={() => set(tags.filter((x) => x !== t))} type="button">×</button></span>)}<input value={v} onChange={(e) => type(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && v) { e.preventDefault(); set([...tags, v]); type(""); } }} /></form>; }; ${APP}`,
    visit: async (p) => { await p.locator("input").pressSequentially("roses", { delay: 50 }); await p.keyboard.press("Enter"); await W(1200); }, result: (p) => p.locator("span").count(), ok: (r) => r === 3,
  },
  {
    // downshift, Algolia: Enter takes the marked suggestion, the list goes away
    name: "suggestions: Enter takes the first one and the list goes",
    html: `${CSS}<h1>Find a station</h1><form><input id="q" aria-label="Station"><ul hidden><li><button class="s">Hamburg Hbf</button></li><li><button class="s">Hamburg Altona</button></li></ul></form><p id="msg"></p>`,
    app: `${V} on("#q", "input", () => ($("ul").hidden = !$("#q").value)); on("ul", "click", (e) => { e.preventDefault(); $("#q").value = e.target.textContent; $("ul").remove(); $("#msg").textContent = "Departures from " + $("#q").value; }); ${UP}`,
    visit: async (p) => { await p.locator("#q").pressSequentially("ham", { delay: 60 }); await p.keyboard.press("Enter"); await W(1200); }, result: (p) => text(p, "#msg"), ok: (r) => r === "Departures from Hamburg Hbf",
  },
].map((c) => ({ ...keeps, ...c, name: `enter-removes: ${c.name}` }));

const Q = `import { QueryClient, QueryClientProvider, useQuery, useMutation, keepPreviousData } from "@tanstack/react-query"; const client = new QueryClient();`;
const key = async (p, sel, words, delay = 90) => (await p.locator(sel).first().focus(), await p.keyboard.type(words, { delay }));
/** Pages made with the libraries that such pages are made with. The kind stands in the name. */
const LIBS = [
  {
    // tabs drawn by the style sheet alone (Tailwind's group-has, daisyUI): what the page asked for as "overview" stands in its head as well
    name: "choice-ignored: project page: tabs that the style sheet shows and hides, a summary stays above them",
    html: `${CSS}<style>.p{display:none}main:has(#t1[aria-selected=true]) #p1,main:has(#t2[aria-selected=true]) #p2{display:block}</style><main><header><h1></h1><p id="sum"></p></header><div role="tablist"><button role="tab" id="t1" aria-controls="p1" aria-selected="true">Overview</button><button role="tab" id="t2" aria-controls="p2" aria-selected="false">People</button></div><section class="p" id="p1"><ul id="next"></ul></section><section class="p" id="p2">Ana Lopez, Bo Winther</section></main>`,
    routes: (st, q, json) => json(200, { name: "Harbour bridge", state: "Two weeks late", next: ["Order the steel", "Close the lane"] }, 60),
    app: `${V} for (const t of all("[role=tab]")) on(t, "click", () => all("[role=tab]").forEach((x) => x.setAttribute("aria-selected", String(x === t)))); api("GET", "/api/projects/7/overview").then((x) => { $("h1").textContent = x.name; $("#sum").textContent = x.state; $("#next").innerHTML = x.next.map((y) => "<li>" + y + "</li>").join(""); ${UP} });`,
    visit: async (p) => { await W(800); await click(p, "#t2", 3500); }, result: async (p) => [await p.isVisible("#p1"), await p.isVisible("#p2")], ok: (r) => !r[0] && r[1],
  },
  {
    // Plausible, Google Analytics: a week is a part of the month that is there, only the chart is drawn anew
    name: "choice-ignored: visitors: the week is cut out of the month that is there, on a canvas",
    html: `${CSS}<h1>Visitors</h1><div role="tablist"><button role="tab" aria-selected="true">Month</button><button role="tab" aria-selected="false">Week</button></div><canvas width="400" height="80"></canvas><h2>Where they came in, this quarter</h2><ul></ul>`,
    routes: (st, q, json) => json(200, { days: Array.from({ length: 30 }, (_, i) => 100 + i), pages: ["Pricing page", "Start page"] }, 60),
    app: `${V} let d; const draw = (l) => { const c = $("canvas").getContext("2d"); c.clearRect(0, 0, 400, 80); l.forEach((v, i) => c.fillRect((i * 400) / l.length, 80 - v / 2, 380 / l.length, v / 2)); window.__drawn = l.length; }; for (const t of all("[role=tab]")) on(t, "click", () => { all("[role=tab]").forEach((x) => x.setAttribute("aria-selected", String(x === t))); draw(t.textContent === "Week" ? d.days.slice(-7) : d.days); }); api("GET", "/api/visitors?span=month").then((x) => { d = x; draw(x.days); $("ul").innerHTML = x.pages.map((y) => "<li>" + y + "</li>").join(""); ${UP} });`,
    visit: async (p) => { await W(800); await click(p, "[role=tab]:nth-child(2)", 3500); }, result: (p) => p.evaluate(() => window.__drawn), ok: (r) => r === 7,
  },
  {
    // TanStack Query's example for pages: the old rows stay, dimmed, until the new ones are there
    name: "choice-ignored: TanStack Query: keepPreviousData, and the server takes 4 s",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    routes: (st, q, json) => { const t = q.query.get("team"); json(200, t === "blue" ? ["Ana Lopez", "Bo Winther"] : ["Marta Holt", "Henrik Lund"], t === "blue" ? 50 : 4000); },
    app: `${R}${Q} const App = () => { const [t, set] = useState("blue"); const { data = [], isPlaceholderData } = useQuery({ queryKey: ["team", t], queryFn: () => api("GET", "/api/people?team=" + t), placeholderData: keepPreviousData }); return <main><div role="tablist">{["blue", "green"].map((x) => <button role="tab" id={x} key={x} aria-selected={x === t} onClick={() => set(x)}>{x}</button>)}</div><ul style={{ opacity: isPlaceholderData ? 0.5 : 1 }}>{data.map((n) => <li key={n}>{n}</li>)}</ul></main>; }; createRoot(document.getElementById("app")).render(<QueryClientProvider client={client}><App /></QueryClientProvider>); ${UP}`,
    visit: async (p) => { await W(800); await click(p, "#green", 6500); }, result: (p) => text(p, "ul"), ok: (r) => /Marta/.test(r),
  },
  {
    // SWR: a tab that was open before comes from the cache, and is asked for again in the back
    name: "choice-ignored: SWR: a tab comes from the cache",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    routes: (st, q, json) => json(200, q.path.endsWith("stock") ? [q.path + " lamp", q.path + " chair"] : [q.path + " van", q.path + " lorry"], 80),
    app: `${R} import useSWR from "swr"; const get = (u) => api("GET", u); const List = ({ u }) => { const { data = [] } = useSWR(u, get); return <ul>{data.map((x) => <li key={x}>{x}</li>)}</ul>; }; const App = () => { const [t, set] = useState("leeds"); return <main><div role="tablist">{["leeds", "bristol"].map((x) => <button role="tab" id={x} key={x} aria-selected={x === t} onClick={() => set(x)}>{x}</button>)}</div><section><List u={"/api/" + t + "/stock"} /><List u={"/api/" + t + "/vans"} /></section></main>; }; ${APP}`,
    visit: async (p) => { await W(800); await click(p, "#bristol", 1200); await click(p, "#leeds", 1200); await click(p, "#bristol", 3500); }, result: (p) => text(p, "section"), ok: (r) => !/leeds/.test(r),
  },
  {
    // Outlook, Discourse: the mail is marked as read after a second
    name: "undo-ignored: React mail: opened, Back, and it is marked as read",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const MAILS = [{ id: 7, title: "Rent for May", text: "Due on the 3rd" }, { id: 8, title: "Choir on Friday", text: "At eight" }]; const App = () => { const [open, set] = useState(null); const [read, mark] = useState([]); const show = (m) => { set(m); setTimeout(() => fetch("/api/mails/" + m.id + "/read", { method: "POST" }).then(() => mark((r) => [...r, m.id])), 1000); }; return open ? <main><button id="back" onClick={() => set(null)}>Back</button><h1>{open.title}</h1><p>{open.text}</p></main> : <main><h1>Inbox</h1><ul>{MAILS.map((m) => <li key={m.id} style={{ fontWeight: read.includes(m.id) ? 400 : 700 }}><button id={"m" + m.id} onClick={() => show(m)}>{m.title}</button></li>)}</ul></main>; }; ${APP}`,
    visit: async (p) => { await W(500); await click(p, "#m7", 850); await click(p, "#back", 4500); }, result: (p, st) => st.log.length, ok: (r) => r === 1,
  },
  {
    // Uppy, UploadThing, Amazon's presigned addresses
    name: "write-twice: React: an upload address for each of two photos",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [files, set] = useState([]); const [done, up] = useState(0); const go = () => files.forEach(async (f) => { const { id } = await api("POST", "/api/uploads", { type: f.type }); await fetch("/api/files/" + id, { method: "PUT", body: f }); up((n) => n + 1); }); return <main><h1>New album</h1><input type="file" multiple onChange={(e) => set([...e.target.files])} /><button id="go" onClick={go}>Upload {files.length} photos</button><p id="msg">{done} uploaded</p></main>; }; ${APP}`,
    visit: async (p) => { await p.setInputFiles("input", ["lake", "pier"].map((n) => ({ name: `${n}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from(n) }))); await W(600); await click(p, "#go", 3500); }, result: (p) => text(p, "#msg"), ok: (r) => r === "2 uploaded",
  },
  {
    // TanStack Query's retry around an API client that gives every POST a key (axios interceptors); what is confirmed is named
    name: "retry-new-key: TanStack Query: confirming one booking is tried again after a time-out",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    state: () => ({ log: [], tries: 0, confirmed: 0 }), routes: (st, q, json) => ((st.confirmed = 1), json(200, { status: "confirmed" }, ++st.tries === 1 ? 5000 : 80)),
    app: `${R}${Q} const post = async (u) => { const r = await fetch(u, { method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, signal: AbortSignal.timeout(1200) }); if (!r.ok) throw new Error(r.status); return r.json(); }; const App = () => { const m = useMutation({ mutationFn: () => post("/api/bookings/1042/confirm"), retry: 3 }); return <main><h1>Booking 1042</h1><button id="b" disabled={m.isPending} onClick={() => m.mutate()}>Confirm</button><p id="msg">{m.isSuccess ? "Confirmed" : m.isPending ? "One moment" : ""}</p></main>; }; createRoot(document.getElementById("app")).render(<QueryClientProvider client={client}><App /></QueryClientProvider>); ${UP}`,
    visit: async (p) => { await W(500); await click(p, "#b", 4500); }, result: async (p, st) => [await text(p, "#msg"), st.confirmed], ok: (r) => r[0] === "Confirmed" && r[1] === 1,
  },
  {
    // print shops
    name: "value-changed: React: a size of 40x60, sent with Enter",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [v, set] = useState(""); const [got, say] = useState(""); return <form onSubmit={async (e) => { e.preventDefault(); const [width, height] = v.split("x").map(Number); await api("POST", "/api/posters", { size: { width, height } }); say(width + " × " + height + " cm, 19 €"); }}><h1>Poster</h1><label>Size in cm <input name="size" placeholder="50x70" value={v} onChange={(e) => set(e.target.value)} /></label><button>Next</button><p id="msg">{got}</p></form>; }; ${APP}`,
    visit: async (p) => { await key(p, "input", "40x60"); await W(150); await p.keyboard.press("Enter"); await W(6000); }, result: (p) => text(p, "#msg"), ok: (r) => r === "40 × 60 cm, 19 €",
  },
  {
    // react-number-format, AutoNumeric: signs are put in while the visitor types
    name: "value-changed: a field for money that puts its commas in by itself",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [c, set] = useState(0); const show = (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 }); return <form onSubmit={(e) => (e.preventDefault(), api("POST", "/api/transfers", { amount: c / 100 }))}><label>Amount <input name="amount" inputMode="decimal" value={show} onChange={(e) => set(+e.target.value.replace(/\\D/g, ""))} /></label><button>Send</button></form>; }; ${APP}`,
    visit: async (p) => { await p.locator("input").focus(); await p.keyboard.press("End"); await p.keyboard.type("123450", { delay: 90 }); await W(200); await p.keyboard.press("Enter"); await W(5500); }, result: (p, st) => st.log.map((x) => x.amount), ok: (r) => r.join() === "1234.5",
  },
  {
    // Material Web, Shoelace: a form inside an open shadow root, from right to left, with Arabic digits
    name: "value-changed: Lit: Arabic, from right to left, with its own digits",
    html: `${CSS}<pay-form dir="rtl" lang="ar"></pay-form>`,
    app: `import { LitElement, html } from "lit"; customElements.define("pay-form", class extends LitElement { static properties = { v: {}, done: {} }; constructor() { super(); this.v = ""; this.done = ""; } async send(e) { e.preventDefault(); const amount = +this.v.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace("٫", "."); await fetch("/api/transfers", { method: "POST", body: JSON.stringify({ amount }) }); this.done = "تم"; } render() { return html\`<form @submit=\${this.send}><label>المبلغ <input name="amount" .value=\${this.v} @input=\${(e) => (this.v = e.target.value)}></label><button>إرسال</button><p>\${this.done}</p></form>\`; } }); ${UP}`,
    visit: async (p) => { await key(p, "input", "٦٤٠٫٥٠"); await W(300); await click(p, "button", 5500); }, result: (p, st) => st.log.map((x) => x.amount), ok: (r) => r.join() === "640.5",
  },
  {
    // Zustand, Redux: one search word for the head of the page and for the results
    name: "fields-linked: Zustand: the search in the header and the one above the results",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} import { create } from "zustand"; const useStore = create((set) => ({ q: "", set: (q) => set({ q }) })); const Box = () => { const { q, set } = useStore(); return <input type="search" name="q" placeholder="Search" value={q} onChange={(e) => set(e.target.value)} />; }; const App = () => { const [on, go] = useState(false); const q = useStore((s) => s.q); return <><header><form onSubmit={(e) => (e.preventDefault(), go(true))}><Box /></form></header><main>{on ? <><h1>Results for {q}</h1><Box /></> : <h1>Welcome</h1>}</main></>; }; ${APP}`,
    visit: async (p) => { await key(p, "header input", "lamp"); await p.keyboard.press("Enter"); await W(800); await p.locator("main input").focus(); await p.keyboard.press("End"); await p.keyboard.type(" oak", { delay: 120 }); await W(800); }, result: (p) => text(p, "h1"), ok: (r) => r === "Results for lamp oak",
  },
  {
    // steps of a form: each step's first field takes the focus
    name: "focus-lost: React: the next step takes over while the visitor types on",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [a, setA] = useState(""); const [b, setB] = useState(""); return a.length < 5 ? <label key="a">Post code <input name="v" value={a} onChange={(e) => setA(e.target.value)} /></label> : <label key="b">Street <input name="v" autoFocus value={b} onChange={(e) => setB(e.target.value)} /></label>; }; ${APP}`,
    visit: async (p) => { await key(p, "input", "10115Hill", 130); await W(600); }, result: (p) => p.inputValue("input"), ok: (r) => r === "Hill",
  },
  {
    // Google Japanese Input in a field that is saved while it is written in
    name: "typing-undone: React: Japanese with an IME, saved on the way",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    app: `${R} const App = () => { const [v, set] = useState(""); const t = useRef(); return <label>Note <textarea value={v} onChange={(e) => { const text = e.target.value; set(text); clearTimeout(t.current); t.current = setTimeout(() => api("PUT", "/api/note", { text }), 80); }} /></label>; }; ${APP}`,
    visit: async (p, st, { ctx }) => { await p.locator("textarea").focus(); const c = await ctx.newCDPSession(p); for (const x of ["ｋ", "きょ", "きょうｔ", "きょうと", "京都"]) { await c.send("Input.imeSetComposition", { text: x, selectionStart: x.length, selectionEnd: x.length }); await W(260); } await c.send("Input.insertText", { text: "京都" }); await W(1500); }, result: (p) => p.inputValue("textarea"), ok: (r) => r === "京都",
  },
  {
    // SWR reads again whenever the window gets the focus; what is typed is the form's own
    name: "typing-undone: SWR reads the profile again while the visitor types",
    lang: "jsx", html: `${CSS}<div id="app"></div>`,
    routes: (st, q, json) => json(200, { name: "Ana" }, 150),
    app: `${R} import useSWR from "swr"; const Form = ({ data }) => { const [v, set] = useState(data.name); return <label>Name <input value={v} onChange={(e) => set(e.target.value)} /></label>; }; const App = () => { const { data } = useSWR("/api/me", (u) => api("GET", u), { refreshInterval: 300 }); return data ? <Form data={data} /> : <p>One moment</p>; }; ${APP}`,
    visit: async (p) => { await p.waitForSelector("input"); await p.locator("input").focus(); await p.keyboard.press("End"); await p.keyboard.type(" Lopez Garcia", { delay: 110 }); await W(900); }, result: (p) => p.inputValue("input"), ok: (r) => r === "Ana Lopez Garcia",
  },
].map((c) => ({ ...keeps, ...c }));

export default [...FORM, ...COVERED, ...DEAD, ...ENTER, ...LIBS];
