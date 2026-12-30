// `genclass privacy`: what this project's setup sends from its visitors' browsers, to whom, what is kept and for how
// long, and how a visitor is left out. For the app's owner, before they write their privacy page.
//
// Invariants:
// - Reads this project's files only (options.mjs): no sign-in, no plan, no network, nothing written.
// - Every sentence is true of the runtime this command was built with (1.0.0) and genclass.dev's collector as packages/runtime/TELEMETRY.md and
//   PRIVACY.md describe them; the field list is compared with TELEMETRY.md by test/privacy.test.ts. A change there
//   that this file does not say is a bug here.
// - "off" is said only when every place that starts GenClass certainly gets the option that turns it off (options.mjs).
//   Analytics and recordings that nothing turns on are "off at the start": code may still start them. Everything else
//   that is not known to be on is "not read", with the file, the line and the reason. A key that is not found turns
//   nothing off: it may be in a file that is not read.

import { TOKEN_RE } from "../../runtime/bin/lib/token.mjs";
import { inspectProject } from "../../runtime/bin/lib/init.mjs";
import { compareVersions, installedVersion } from "../../runtime/bin/lib/version.mjs";
import { c, err, out, sym } from "../../runtime/bin/lib/ui.mjs";
import { BUILD } from "./assets.mjs";
import { hostOf, pick, UNREAD, webhookOf } from "./options.mjs";
import { readSetup, readUnknown } from "./shared.mjs";
import { appsBelow } from "./state.mjs";
import { clean, linkLine, para, rule } from "./tui.mjs";

const REPO = "https://github.com/genclass-dev/GenClass/blob/main";
/** The runtime this report describes: the one this command was built with. */
const DESCRIBES = BUILD.runtimeVersion;

/**
 * Every field TELEMETRY.md lists for a batch the browser sends, by event (`--all` prints them). `part`: "diagnostics"
 * (with telemetry on) or "analytics" (with visitor analytics on too). `only`: a field sent only in some setups.
 */
export const TELEMETRY_FIELDS = [
  { event: "batch", part: "diagnostics", fields: ["schema", "token", "sid", "sent", "runtime", "model", "events"], only: { token: "with the app's key" } },
  { event: "every event", part: "diagnostics", fields: ["t", "seq", "at"] },
  { event: "session", part: "diagnostics", fields: ["runtime", "host", "route", "mode", "effectiveMode", "aggressiveness", "sampled", "model", "modelState", "modelVersion", "triage", "shadow", "holdWrites", "device", "device.webgpu", "device.cores", "device.memoryGB", "device.crossOriginIsolated", "device.effectiveType", "device.saveData", "sample", "situation", "visual", "fix"] },
  { event: "model", part: "diagnostics", fields: ["state", "version", "model", "variant", "device", "threads", "worker", "workerError", "gpu", "ort", "loadMs", "warmupMs", "fromCache", "bytes", "phase", "reason", "error", "attempts"] },
  { event: "status", part: "diagnostics", fields: ["mode", "effectiveMode", "aggressiveness", "breaker"] },
  {
    event: "decision",
    part: "diagnostics",
    fields: ["id", "trigger", "route", "model", "latencyMs", "held", "situation", "autoState", "budget", "compact", "questions", "answers", "diagnosis", "diagnosisConfidence", "action", "confidence", "tier", "candidate", "ran", "executed", "acted", "reason", "mass", "gateKind", "threshold", "gain", "margin", "thresholdSource", "gates", "effectiveMode", "shadow", "fn"],
    only: { situation: "page text, only with include: { situation: true }", fn: "with the app's key" },
  },
  { event: "detect", part: "diagnostics", fields: ["decision", "trigger", "diagnosis", "p", "tier"] },
  { event: "action", part: "diagnostics", fields: ["id", "decision", "action", "tier", "trigger", "outcome", "late", "reversible", "droppedFields"] },
  { event: "veto", part: "diagnostics", fields: ["decision", "action", "enforced"] },
  { event: "breaker", part: "diagnostics", fields: ["tripped", "reason", "undos", "errors", "decisions"] },
  { event: "model-error", part: "diagnostics", fields: ["code", "message"] },
  { event: "summary", part: "diagnostics", fields: ["reason", "counts", "runtime", "counts.checks", "counts.checksByRoute", "counts.fixes", "runtime.visual", "telemetry"] },
  { event: "interactions", part: "analytics", fields: ["view", "route", "start", "engagedMs", "scroll", "clicks", "rage", "dead", "end"] },
  { event: "interactions, visits", part: "analytics", fields: ["visit", "entry", "ref", "utm", "device", "browser", "os", "returning"] },
  { event: "interactions, navigation paths", part: "analytics", fields: ["nav", "from", "fromMs", "first", "firstMs", "exit", "path"] },
];

/** What situation text can hold: [TELEMETRY.md's words, the report's]. The test compares the first with that page. */
export const SITUATION_CONTENTS = [
  ["request names with their query strings", "request names with their query strings"],
  ["route changes with query string and fragment", "page addresses with their query and fragment"],
  ["the page title", "the page title"],
  ["the first 100 characters of your app's error messages", "the first 100 characters of error messages"],
  ["the first 40 characters typed into ordinary inputs", "the first 40 characters typed into ordinary inputs"],
  ["fragments of WebSocket / SSE messages", "pieces of WebSocket and EventSource messages"],
  ["store leaf values up to 48 characters", "values of your app's state, up to 48 characters each"],
  ["including state the runtime discovered on its own", "also from state GenClass found on its own"],
];

const DAYS_90 = "90 days. On Solo Dev, Startup and Enterprise your app's copy up to 1 year.";
const older = (v, than) => !!v && compareVersions(v, than) === -1;

/** The setup `npx genclass setup` writes, for a project that has none yet. */
const STANDARD = { starts: [{ kind: "auto" }], sets: [], calls: {}, files: [], notRead: [], opts: { token: `gc_${"0".repeat(22)}`, analytics: true, watch: true } };

const NO_KEY = "No key was found in the files read here. Without one it stays off.";

/**
 * The report as data. `st`: the runtime CLI's inspectProject; `r`: shared.mjs readSetup of it. Each `sends` row:
 * { id, label, state: "on" | "off" | "off at the start" | "not read", to, what, use, kept, stop }, with "not read" for
 * want of a key the sentence that says so (`why`), and with "off at the start" the call that would turn it on (`call`)
 * and where the code may make it (`called`; absent when none was found). `notFollowed`: files and imports not read.
 */
export function privacyReport(st, r = readSetup(st)) {
  const setUp = r.starts.length > 0;
  if (!setUp) r = { ...STANDARD, files: r.files };
  const o = r.opts;
  const tag = r.starts.find((s) => s.kind === "tag");
  const versions = [r.starts.some((s) => s.kind !== "tag") ? installedVersion(st.cwd) : null, tag?.version && /^\d/.test(tag.version) ? tag.version : null].filter(Boolean);
  const runtime = setUp ? (versions.find((v) => older(v, DESCRIBES)) ?? versions[0] ?? null) : null;
  const marked = st.marked?.length > 0;
  const mode = { on: "on", off: "off", unread: "not read", later: "off at the start" };

  // where the batches go: genclass.dev, or a collector of the app's own
  const tel = o.telemetry;
  // (a transport is the app's own code: where it sends is not read)
  const endpoint = pick(tel, "transport") === undefined ? pick(tel, "endpoint") : UNREAD;
  const own = typeof endpoint === "string" && /^https?:\/\//i.test(endpoint);
  const to = own ? hostOf(endpoint) : "genclass.dev";
  const unlessSet = endpoint === UNREAD ? "Your files may name another address: that is not read." : null;
  const off = o.enabled === false || tel === false;
  const telState = off ? mode.off : tel === UNREAD || o.enabled === UNREAD ? mode.unread : mode.on;
  const kept = (words) => (to === "genclass.dev" ? words : "as long as that server keeps it.");
  const key = o.token === UNREAD || (typeof o.token === "string" && TOKEN_RE.test(o.token));

  // a part that needs diagnostics on, and the key or a collector of the app's own
  const part = (k) => {
    if (off) return mode.off;
    if (o[k] === UNREAD) return mode.unread;
    if (!o[k]) return mode.later;
    return telState === mode.unread || ((!key || o.token === UNREAD) && !own) ? mode.unread : mode.on;
  };
  const keyless = !key && !own && !off;
  const why = (k) => (keyless && part(k) === mode.unread && o[k] !== UNREAD ? { why: NO_KEY } : {});
  const later = (k) => (part(k) === mode.later ? { call: `runtime.${k}.start()`, ...(r.calls[k] ? { called: r.calls[k], stop: `Take runtime.${k}.start() out of your code.` } : {}) } : {});
  const stop = (command, option) => (marked || !setUp ? `npx genclass ${command}` : `${option} where you start GenClass.`);
  const text = off ? undefined : pick(pick(tel, "include"), "situation");
  const sends = [
    {
      id: "diagnostics",
      label: "Diagnostics",
      state: telState,
      to,
      what: `What GenClass decided: the kind of problem, how sure it was, what it did and how long that took. With it your site's hostname, the page's path (ids and e-mail addresses in it replaced), GenClass's settings and its own errors, and the device's cores, memory and connection type.${to === "genclass.dev" ? " genclass.dev adds the visitor's country." : ""}${text ? "" : " No page text."}`,
      use: to === "genclass.dev" ? `${key ? "For your dashboard, and for GenClass" : "For GenClass"} to test and train its own model.${key ? " Alerts you connect on genclass.dev (Slack, Sentry and others) get each likely finding, never page text." : ""}` : null,
      kept: kept(DAYS_90),
      where: tel === UNREAD ? null : tel === true || (tel && typeof tel === "object") ? "Sent from localhost too, because telemetry is set in your files." : "Not sent from localhost or a private address.",
      stop: `${stop("init --no-telemetry", "Set telemetry: false")}${marked || !setUp ? " (it turns the parts below off too)" : " It turns the parts below off too."}`,
    },
  ];
  if (text === true || text === UNREAD)
    sends.push({
      id: "page-text",
      label: "Page text in the diagnostics",
      state: text === true && telState === mode.on ? mode.on : mode.unread,
      to,
      what: `${text === true ? "Your files ask for it with include: { situation: true }." : "Sent only if your files set include: { situation: true }, which is not read."} It can hold ${SITUATION_CONTENTS.map(([, w]) => w).join(", ")}. Fields named like a secret are replaced; a name in an ordinary field is not.`,
      kept: kept(DAYS_90),
      stop: "Take include: { situation: true } out.",
    });
  sends.push({
    id: "analytics",
    label: "Visitor analytics",
    state: part("analytics"),
    to,
    what: "Page views and the way between them, time on a page, how far visitors scroll, what they click (by its name in the markup, never its text), the site or campaign they came from, device type, browser, system, country, and whether this browser came before.",
    use: to === "genclass.dev" ? "For your dashboard, never for training." : null,
    kept: kept(DAYS_90),
    stop: stop("analytics off", "Take analytics: true out"),
    ...why("analytics"),
    ...later("analytics"),
  });
  const maskText = pick(o.watch, "maskText") === true;
  sends.push({
    id: "watch",
    label: "Live Watch and recordings",
    state: part("watch"),
    to,
    what: `A recording of what the visitor's screen shows: ${maskText ? "the page's structure and styles (its text as dots, because maskText is on)" : "the page's text, structure and styles"}, page and image addresses, the pointer, clicks, scrolling and errors, with their country and city. What they type is dots, unless a field has data-genclass-unmask. Password, card and one-time-code fields are never read; e-mail addresses and long numbers are dots.${maskText ? "" : " Anything else a page shows, a name or an order for example, is in it: put data-genclass-mask on what should not be."}`,
    use: to === "genclass.dev" ? "For your dashboard, never for training." : null,
    kept: kept("30 days, or until you delete it. Nothing is kept of visits from the EU, the EEA, the UK, Switzerland or Quebec."),
    stop: stop("live off", "Take watch: true out"),
    ...why("watch"),
    ...later("watch"),
  });
  // the app's own sinks: a webhook, or code ({ send }, a function). None of the switches above stops them. The other
  // names ("console-json") send nothing
  for (const s of [o.sinks].flat()) {
    const url = typeof s === "string" ? webhookOf(s) : null;
    if (!s || (typeof s === "string" && !url)) continue;
    sends.push({
      id: "webhook",
      label: url ? "Your webhook" : "A sink in your code",
      state: url ? mode.on : mode.unread,
      to: url ? (hostOf(url) ?? "your own site") : "an address that is not read",
      what: "Each finding, with what it rests on: request names, error messages and short pieces of what the page holds or a visitor typed into an ordinary field. Fields named like a secret are replaced.",
      kept: "as long as that server keeps it.",
      where: "Of the ways out below, only ?genclass=off stops it.",
      stop: "Take it out of sinks.",
    });
  }

  // what the page loads
  const loads = [];
  if (tag?.host) loads.push({ from: tag.host, what: "GenClass's script. That host sees each visitor's IP address, as every host of a script does." });
  const engine = pick(o.model, "engine");
  const wants = [engine === UNREAD ? engine : engine === "text", pick(o.vocabulary, "diagnoses"), pick(o.vocabulary, "actions")];
  const textModel = o.model === false ? false : older(runtime, "1.0.0") || wants.some((v) => v && v !== UNREAD) ? true : wants.includes(UNREAD) ? UNREAD : null;
  const base = pick(o.model, "baseUrl");
  const modelHost = typeof base === "string" ? hostOf(base) : "cdn.jsdelivr.net";
  if (textModel !== false && modelHost)
    loads.push({
      from: modelHost,
      what: `GenClass's text model, a file that runs in the visitor's browser. ${textModel === true ? "Your setup uses it." : textModel === UNREAD ? "Whether your setup uses it is not read." : "Only if your code gives GenClass questions, actions or diagnoses of its own, or if the built-in model cannot load."}`,
    });

  // what stays in the browser
  const active = (id) => sends.some((s) => s.id === id && s.state !== mode.off && (s.state !== mode.later || s.called));
  const persist = pick(o.learn, "persist");
  const stores = [];
  if (active("analytics")) stores.push({ where: "localStorage", name: "genclass.analytics.<your key>", what: "a random visit id, the time of the last event, and that this browser came before" });
  if (active("watch")) stores.push({ where: "sessionStorage", name: "genclass.watch.<your key>", what: "the tab's recording id, for 30 idle minutes" });
  if (persist !== false) {
    const at = persist === UNREAD ? "browser storage" : persist === true || persist === "local" ? "localStorage" : "sessionStorage";
    const name = typeof pick(o.learn, "key") === "string" ? pick(o.learn, "key") : "genclass:learn";
    stores.push({ where: at, name: `${name}:late`, what: "counts of answers that overlapped, no page text" });
    if (persist !== undefined || pick(o.learn, "expectations")) stores.push({ where: persist === undefined ? "localStorage" : at, name, what: `how your app's requests behave: their names, page paths, field names and counts, no page text${o.learn === UNREAD ? " (your learn option is not read)" : ""}` });
  }
  stores.push({ where: "sessionStorage", name: "genclass:breaker", what: "only when GenClass switched its own fixes off" });
  if (o.sample === UNREAD || (typeof o.sample === "number" && o.sample > 0 && o.sample < 1)) stores.push({ where: "sessionStorage", name: "genclass:bucket", what: "whether this visit is in the share you chose" });
  if (textModel === true || textModel === UNREAD) stores.push({ where: "Cache Storage", name: "genclass-runtime-v1", what: "the text model's files" });

  // who else handles it (PRIVACY.md): only what concerns visitors, and only on its way to genclass.dev
  const others = [];
  if (telState !== mode.off && to === "genclass.dev") {
    others.push({ name: "Cloudflare", what: "genclass.dev runs there, and all of this is stored there." });
    others.push({ name: "OpenAI", what: `${key ? "Its" : "Only with a key, and none was found in the files read here: its"} API gets ${active("watch") ? "a text summary of the recordings, to write suggestions, and " : ""}numbers from your dashboard (pages, kinds of problem, counts${active("analytics") ? ", visits, sources, devices, countries, names of clicked elements" : ""}), for the summary in your e-mail reports and to answer what you ask Cluks or genclass ask.` });
  }

  // the switches below are telemetry's: a webhook or a sink of the app's own is not stopped by them (TELEMETRY.md)
  const whom = own ? to : "GenClass";
  const optOuts = [
    `A browser with Global Privacy Control on sends nothing to ${whom}, wherever the visitor is.`,
    `?genclass=no-telemetry in the address: nothing is sent to ${whom} for that page load. ?genclass=off turns GenClass off.`,
    `localStorage.setItem("genclass.telemetry", "off") in the console: nothing is sent to ${whom} from that browser again.`,
  ];

  const notes = [];
  const sending = sends.filter((s) => s.state !== mode.off);
  if (sending.length) notes.push(`Say in your privacy page that you use GenClass, what it collects and why.${active("watch") ? " Say that visits are recorded." : ""}`);
  if (active("analytics") && part("analytics") !== mode.later) notes.push("Where consent must come first (the EU and the UK, for example), leave analytics off at the start and call runtime.analytics.start() once the visitor agrees.");
  if (active("watch") && part("watch") !== mode.later) notes.push("To ask before recording, leave watch off and call runtime.watch.start() once the visitor agrees.");
  if (setUp && !runtime) notes.push(`Which version of GenClass your site runs is not read here. This describes ${DESCRIBES}.`);
  if (runtime && older(DESCRIBES, runtime)) notes.push(`This describes GenClass ${DESCRIBES} and yours is ${runtime}. For yours, run npx genclass@latest privacy.`);
  if (runtime && older(runtime, DESCRIBES)) notes.push(`This describes GenClass ${DESCRIBES}. Yours is ${runtime}, and older versions can send more. Run npx genclass doctor to see how to update.`);
  if (unlessSet) for (const s of sends) if (s.to === to) s.where = [s.where, unlessSet].filter(Boolean).join(" ");
  return { setUp, app: st.project.name ?? null, runtime, describes: DESCRIBES, files: r.files, sends, others, loads, stores, optOuts, notes, notRead: r.notRead, notFollowed: r.notFollowed ?? [] };
}

const MARKS = { on: () => c.cyan(sym.dot), off: () => c.gray(sym.dot), "not read": () => c.yellow(sym.warn), "off at the start": () => c.gray(sym.dot) };

/** Prints the report. `all`: every field too. */
function print(rep, all) {
  const head = (t) => {
    out();
    out(`  ${c.bold(t)}`);
  };
  out();
  out(`  ${c.bold(c.magenta("GenClass"))}${rep.app ? ` ${c.gray(sym.dot)} ${c.bold(clean(rep.app, 40))}` : ""}`);
  rule();
  para(rep.setUp ? "What your setup sends from your visitors' browsers, read from this folder's files" + (rep.files.some((f) => f.startsWith("../")) ? " and the packages of your repository it uses." : ".") : "No file here starts GenClass yet. This is what the standard setup (npx genclass setup) would send from your visitors' browsers.");
  para("A script added another way, by a tag manager or a server's template for example, is not seen here.", "  ", c.gray);

  head("What is sent");
  for (const s of rep.sends) {
    out(`  ${MARKS[s.state]()} ${c.bold(s.label)}  ${/^off/.test(s.state) ? c.gray(s.state) : s.state === "not read" ? c.yellow("not read: it may be on") : s.state}`);
    if (s.state === "off") continue;
    if (s.why) para(s.why, "    ");
    if (s.call && !s.called) {
      const left = rep.notFollowed;
      para(`Only a call to ${s.call} would turn it on, and none was found ${left.length ? `in the files read. Not read: ${left.slice(0, 3).map((f) => clean(f, 80)).join(", ")}${left.length > 3 ? ` and ${left.length - 3} more` : ""}` : "here"}.`, "    ", c.gray);
      continue;
    }
    para(`To ${clean(s.to, 80)}${s.to === "genclass.dev" ? " (GenClass, Inc.)" : ""}. ${s.what}`, "    ");
    if (s.called) para(`Your code may start it (${s.called}).`, "    ");
    if (s.use) para(s.use, "    ");
    if (s.where) para(s.where, "    ");
    para(`Kept: ${s.kept}`, "    ");
    para(`Turn it off: ${s.stop}`, "    ", c.gray);
  }
  if (rep.sends.some((s) => s.to === "genclass.dev" && s.state !== "off")) para("GenClass stores no IP address, user agent or cookie with any of this. It is not sold and not used for ads.");

  if (rep.others.length) {
    head("Who else handles it");
    for (const x of rep.others) para(`${x.name}: ${x.what}`, "    ");
    para("GenClass's privacy page, linked below, has the rest.", "    ", c.gray);
  }

  if (rep.loads.length) {
    head("What the page loads from elsewhere");
    for (const l of rep.loads) para(`${clean(l.from, 80)}: ${l.what}`, "    ");
  }
  head("What stays in the visitor's browser");
  for (const s of rep.stores) para(`${s.where} ${clean(s.name, 80)}: ${s.what}.`, "    ");
  para("No cookies.", "    ");

  head("How a visitor is left out");
  for (const l of rep.optOuts) para(l, "    ");

  if (rep.notRead.length) {
    head("Not read");
    para("This command cannot tell for certain what your site gets of these. Count them as on until you have looked.", "    ");
    for (const at of new Set(rep.notRead.map((n) => n.at))) {
      const here = rep.notRead.filter((n) => n.at === at);
      const reasons = [...new Set(here.map((n) => n.why).filter(Boolean))];
      para(`${clean(at, 120)}: ${here.length > 6 ? "any option" : here.map((n) => n.option).join(", ")}${reasons.length ? `. ${reasons.join(" ")}` : ""}`, "    ", c.yellow);
    }
  }
  if (rep.notes.length) {
    head("Before you publish");
    for (const n of rep.notes) para(n, "    ");
  }
  if (all) {
    head("Every field sent");
    for (const e of TELEMETRY_FIELDS) {
      para(`${e.event}${e.part === "analytics" ? " (visitor analytics)" : ""}`, "    ", c.bold);
      para(e.fields.map((f) => (e.only?.[f] ? `${f} (${e.only[f]})` : f)).join(", "), "      ");
    }
  }
  out();
  linkLine("Every field, explained", `${REPO}/packages/runtime/TELEMETRY.md`);
  linkLine("GenClass's privacy page", `${REPO}/PRIVACY.md`);
  if (!all) para("Every field in one list: npx genclass privacy --all. This is not legal advice.", "  ", c.gray);
  else para("This is not legal advice.", "  ", c.gray);
  out();
}

/** `genclass privacy [--all] [--json] [--cwd <dir>]`. Exit code: 0; 1 when the folder holds no web app; 2 when it cannot be read. */
export async function privacy(o = {}) {
  let rep = null;
  let apps = [];
  try {
    const st = inspectProject({ cwd: o.cwd });
    if (!st.project.refused && st.project.framework) rep = privacyReport(st);
    else ({ apps } = appsBelow(st.cwd));
    const other = rep || apps.length ? null : readUnknown(st);
    if (other) rep = privacyReport(other.st, other.r);
  } catch (e) {
    err(`genclass privacy: ${clean(e?.message ?? e, 200)}`);
    return 2;
  }
  if (!rep) {
    if (o.json) out(JSON.stringify({ ok: false, error: "no web app in this folder", apps: apps.map((a) => a.dir) }, null, 2));
    else {
      out();
      para(apps.length ? `There is no web app in this folder itself. Try npx genclass privacy --cwd ${apps[0].dir}` : "No web app was found in this folder.");
      out();
    }
    return 1;
  }
  if (o.json) out(JSON.stringify({ ok: true, ...rep, fields: TELEMETRY_FIELDS }, null, 2));
  else print(rep, !!o.all);
  return 0;
}
