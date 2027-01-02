// For the ways in (doors.mjs): the routes of Python (FastAPI, Flask, Django), PHP (Laravel), Ruby (Rails) and Go, each with
// what stands in front of it. Java and Kotlin are in doors-jvm.mjs.

import { TOOLING } from "./base.mjs";
import { basesOf, classLine, goAll, goFind, goFn, goGuard, goSpares, handlerAsks, inClass, once, OPENS, outside, ownFn, pyAllows, pyDecorator, pyNeeds, remembered, say, setTo, starts, tale } from "./doors-guard-lang.mjs";
import { ANY, Flow, following, HIS_WORD, Lost, NO_GUARD, personal, SAYS_ID, ws } from "./doors-guard.mjs";
import {
  argsIn, asShown, blockEnd, COPY, covers, enclosing, exported, fileOf, fnsOf, GUARD, importsIn, joined, kebab, LIMIT, lookup,
  member, noted, ONLY_NOTES, saysKept, segOf, shown, signs, speaksOfSign, turnsAway, unit, withSign, works,
} from "./doors-words.mjs";

// ------------------------------------------------------------------------------------------------ Python, PHP, Ruby, Go

const strIn = (text) => /["']([^"'\n]*)["']/.exec(text)?.[1] ?? null;
/** Flask's <int:id> and FastAPI's {id:path}, as ":id". */
const pyPath = (p) => p.replace(/<(?:\w+:)?(\w+)>/g, ":$1").replace(/\{(\w+)(?::\w+)?\}/g, ":$1").replace(/\(\?P<(\w+)>[^)]*\)/g, ":$1").replace(/^\^|\$$/g, "");

/** The methods a Python route names, `methods=["GET", "POST"]`; GET where it names none. */
const methodsIn = (args) => ((list) => (list === undefined ? ["GET"] : [...list.matchAll(/["'](\w+)["']/g)].map((v) => v[1].toUpperCase())))(/\bmethods\s*=\s*[[({]([^\])}]*)/.exec(args)?.[1]);

/**
 * What a handler itself says to a stranger, for `add`: { only, front, unread }. `f`: the function, ready to be followed;
 * `seg`: its text. Where it was followed nothing is said by its words: `only` is then an empty piece.
 */
function handlerSays(x, f, seg, d, front = null) {
  const v = remembered(x, `${seg.u.file}:${seg.from}:${seg.to}:own`, d, () => ({ v: handlerAsks(x, f, d) })).v;
  const s = shown(x, [seg], 2);
  const nothing = segOf(seg.u, seg.from, seg.from);
  const words = s.who?.text ?? "an answer that turns people away";
  if (!v && s.who && (s.who.rank === 2 || !turnsAway(s, seg.u.code.slice(seg.from, seg.to)))) return { only: nothing, front: { unread: "", ...front }, unread: front?.some ? undefined : s.who.rank === 2 ? "it can answer 401 or 403, and what for could not be read" : `${words} is read, and what is done about it could not be` };
  if (!v) return { only: seg, front };
  if (v.why) return { only: nothing, front, unread: v.why };
  if (v.as === "asks") return { only: seg, front: { ...front, who: words + (v.more ?? "") } };
  if (v.as === "sent") return { only: nothing, front: { ...front, sent: true } };
  if (v.as === "unread") return { only: nothing, front: { unread: "", ...front }, unread: `it can answer 401 or 403, and what for could not be read${v.what ? ` (${v.what})` : ""}` };
  // (`session = event["data"]`: a word that says who somebody is, and nobody is asked)
  if (!v.asked && s.who?.rank !== 0) return { only: s.who ? nothing : seg, front };
  return { only: nothing, front: { unread: "", ...front }, unread: front?.some || !v.asked || !s.who || s.who.rank === 2 ? undefined : `${words} is read, and nobody is turned away for it` };
}

export function python(x, list, add) {
  const routes = [];
  const mounts = [];
  const prefix = new Map();
  const front = new Map();
  const prints = new Map();
  const put = (map, k, v) => map.set(k, [...(map.get(k) ?? []), ...v]);
  const keyOf = (u, expr) => {
    const m = /^([\w]+)(?:\.(\w+))?$/.exec(expr.trim());
    if (!m) return null;
    const i = importsIn(u).get(m[1]);
    if (!i) return `${u.file}#${m[1]}`;
    const file = m[2] ? (fileOf(x, u, `${i.spec}${/\.$/.test(i.spec) ? "" : "."}${i.name}`) ?? fileOf(x, u, i.spec)) : fileOf(x, u, i.spec);
    return file ? `${file}#${m[2] ?? i.name}` : null;
  };
  /** What `dependencies=[...]` or `dependencies=SIGNED_IN` puts in front, from where it is written. */
  const wants = (u, open) => {
    const [a, z] = argsIn(u, open).find((v) => /^\s*dependencies\s*=/.test(u.bare.slice(...v))) ?? [];
    const name = a === undefined ? null : /^\s*dependencies\s*=\s*(\w+)\s*$/.exec(u.bare.slice(a, z))?.[1];
    const set = name ? setTo(x, u, name, {}) : null;
    return a === undefined ? [] : [set ? segOf(set.u, set.from, set.to) : segOf(u, a, z)];
  };
  /** The names in `(a, b)` or `[a, b]` at a place in a loop's line; none where it is written another way. */
  const named = (u, at) => {
    const items = /[[(]/.test(u.bare[ws(u, at)]) ? argsIn(u, ws(u, at)).map((v) => u.code.slice(...v).trim()) : [];
    return items.every((v) => /^\w+(?:\.\w+)?$/.test(v)) ? items : [];
  };
  let lost = null;
  const django = djangoSettings(x, list);
  for (const u of list) {
    const { bare, code } = u;
    for (const m of bare.matchAll(/^[ \t]*(\w+)[ \t]*(?::[ \t]*\w+[ \t]*)?=[ \t]*(?:\w+\.)?(APIRouter|Blueprint|FastAPI|Flask|Api)\s*\(/gm)) {
      const open = m.index + m[0].length - 1;
      const args = code.slice(open, u.pair[open] + 1);
      const p = /\b(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(args)?.[1];
      if (p) prefix.set(`${u.file}#${m[1]}`, p);
      // (flask-restful: `api = Api(blueprint)` puts its routes on it)
      const of = m[2] === "Api" ? argsIn(u, open)[0] : null;
      if (of) mounts.push({ parent: keyOf(u, code.slice(...of)), child: `${u.file}#${m[1]}`, prefix: "", guards: [] });
      if (m[2] === "Blueprint") prints.set(`${u.file}#${m[1]}`, strIn(args));
      put(front, `${u.file}#${m[1]}`, wants(u, open));
    }
    for (const m of bare.matchAll(/\b(\w+)\.(include_router|register_blueprint)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const args = argsIn(u, open);
      const text = code.slice(open, u.pair[open] + 1);
      const what = args[0] ? code.slice(...args[0]).trim() : "";
      // (`for part in (shops, orders): app.include_router(part.router)`)
      const loop = /\n[ \t]*for[ \t]+(\w+)[ \t]+in\b[^\n]*:[ \t]*\n[^\n]*$/.exec(bare.slice(Math.max(0, m.index - 400), m.index));
      const turns = loop && new RegExp(`^${loop[1]}\\b`).test(what) ? named(u, m.index - loop[0].length + loop[0].indexOf(" in") + 3) : null;
      if (turns && !turns.length) lost ??= m[1];
      for (const one of turns ? turns.map((v) => what.replace(/^\w+/, v)) : [what]) {
        const child = one ? keyOf(u, one) : null;
        if (child) mounts.push({ parent: keyOf(u, m[1]) ?? `${u.file}#${m[1]}`, child, prefix: /\b(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(text)?.[1] ?? "", guards: wants(u, open) });
      }
    }
    // app.mount("/api", api): an app of its own under an address
    for (const m of code.matchAll(/^[ \t]*(\w+)\.mount\s*\(\s*["']([^"'\n]*)["']\s*,\s*(?:app\s*=\s*)?([\w.]+)\s*[,)]/gm)) mounts.push({ parent: `${u.file}#${m[1]}`, child: keyOf(u, m[3]), prefix: m[2], guards: [], own: true });
    // before every request: @app.before_request, @app.middleware("http"), app.add_middleware(SignedIn)
    for (const m of bare.matchAll(/^[ \t]*@(\w+)\.(before_request|before_app_request|middleware)\b[^\n]*\n(?:[ \t]*@[^\n]*\n){0,12}[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)/gm)) {
      const fn = fnsOf(u).get(m[3]);
      if (fn) put(front, m[2] === "before_app_request" ? "*" : `${u.file}#${m[1]}`, [{ ...fn, fn, role: m[2] === "middleware" ? "next" : "before", marks: m[2] === "middleware" ? [] : marksAbove(u, m.index, fn.from).slice(1) }]);
    }
    for (const m of bare.matchAll(/\b(\w+)\.(add_middleware|before_request|before_app_request)\s*\(/g)) {
      const args = argsIn(u, m.index + m[0].length - 1);
      if (!args[0]) continue;
      // (`bp.before_request(login_required(lambda: None))`)
      const [marks, at] = wrapped(u, ...args[0]);
      const name = /^\(*([A-Za-z_]\w*)[\s)]*$/.exec(bare.slice(at, args[0][1]))?.[1];
      const fn = name ? lookup(x, u, name) : /^lambda\b/.test(bare.slice(at, at + 8)) ? { u, name: /^\s*[\w.]*?(\w+)\s*\(/.exec(bare.slice(...args[0]))?.[1] ?? "lambda", at, from: at, to: at + /^[^)]*/.exec(bare.slice(at, args[0][1]))[0].length, lambda: true } : null;
      if (fn && /\.py$/.test(fn.u.file)) put(front, m[2] === "before_app_request" ? "*" : `${u.file}#${m[1]}`, [{ ...fn, fn, role: m[2] === "add_middleware" ? "next" : "before", args: madeWith(u, args.slice(1)), marks }]);
    }
    for (const m of bare.matchAll(/^([ \t]*)@(\w+)\.(get|post|put|patch|delete|route|websocket|api_route)\s*\(/gm)) {
      const open = m.index + m[0].length - 1;
      const close = u.pair[open];
      if (close < 0) continue;
      const args = code.slice(open + 1, close);
      const path = strIn(args) ?? "";
      if (/^(?:https?:|\w+\.)/.test(path) || (path && !path.startsWith("/"))) continue;
      const def = /^[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)/m.exec(bare.slice(close, close + 4000));
      if (!def) continue;
      const at = close + def.index;
      const sig = bare.indexOf("(", at + def[0].length - 1);
      const to = blockEnd(bare, sig >= 0 && u.pair[sig] > 0 ? u.pair[sig] : at, m[1].length);
      const verbs = m[3] === "websocket" ? [null] : /^(?:route|api_route)$/.test(m[3]) ? methodsIn(args) : [m[3].toUpperCase()];
      const typed = sig >= 0 && u.pair[sig] > 0 ? code.slice(sig, u.pair[sig]) : "";
      const body = sig >= 0 && u.pair[sig] > 0 ? Math.max(u.pair[sig], bare.indexOf(":", u.pair[sig])) + 1 : at;
      // (what stands above the route's own line is not in front of it: the route was made from what is below)
      const lost = marksAbove(u, topOf(u, m.index), m.index).filter(([a, z]) => GUARD.test(bare.slice(a, z).replace(/\([^]*/, "")));
      routes.push({ key: `${u.file}#${m[2]}`, u, path, verbs, name: def[1], sign: { u, marks: marksAbove(u, m.index, at), lost, fn: { u, name: def[1], at, from: at, to }, sig: sig >= 0 && u.pair[sig] > 0 ? [sig + 1, u.pair[sig]] : null, body: segOf(u, body, to, { params: typed }) }, kind: m[3] === "websocket" ? "socket" : undefined, seg: segOf(u, m.index, to, { params: typed }), input: /:\s*[A-Z]\w+(?!\w*\s*=\s*Depends)/.test(typed.replace(/:\s*(?:Request|Response|Any|Optional|Dict|List|Annotated|BackgroundTasks|Session|AsyncSession|User)\b/g, "")), body: /:\s*(?!Request|Response|Any|Session|AsyncSession|BackgroundTasks)[A-Z]\w+/.test(typed) });
    }
    // Flask: app.add_url_rule("/x", view_func=ItemView.as_view("items")), and flask-restful's api.add_resource(Item, "/x")
    for (const m of bare.matchAll(/\b(\w+)\.(add_url_rule|add_resource)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const all = argsIn(u, open);
      const args = all.map(([a, z]) => code.slice(a, z).trim());
      const path = args.map((t) => /^(?:rule\s*=\s*)?["'](\/[^"']*)["']$/.exec(t)?.[1]).find(Boolean);
      const by = m[2] === "add_resource" ? all[0] : (all.find(([a, z]) => /^\s*view_func\s*=/.test(bare.slice(a, z))) ?? all[2]);
      if (!path || !by) continue;
      // (`view_func=signed(views.Item.as_view("item"))`)
      const [marks, at] = wrapped(u, by[0] + (/^\s*view_func\s*=\s*/.exec(bare.slice(...by))?.[0].length ?? 0), by[1]);
      const [, of, name] = /^\s*(?:(\w+)\.)??(\w+)(?:\.as_view\b|[\s)]*$)/.exec(bare.slice(at, by[1])) ?? [];
      const fn = of ? member(x, u, of, name) : name ? lookup(x, u, name) : null;
      if (!fn || !/\.py$/.test(fn.u.file)) continue;
      const w = fn.u;
      const isClass = /^\s*class\b/.test(w.bare.slice(fn.from, fn.from + 40));
      // (`decorators = [login_required]` of the class)
      const on = marks.map((r) => Object.assign(r, { u }));
      const wraps = on.length;
      for (const c of isClass ? classLine(x, fn) : []) {
        const own = on.length > wraps ? null : /\n[ \t]+(?:method_)?decorators\s*=\s*(?=[[(])/.exec(c.u.bare.slice(c.from, c.to));
        if (own) on.push(...argsIn(c.u, c.from + own.index + own[0].length).slice(0, 40).map((r) => Object.assign(r, { u: c.u })));
      }
      for (const verb of isClass ? ["GET", "POST", "PUT", "PATCH", "DELETE"] : methodsIn(args.join(","))) {
        const def = isClass ? inClass(fn, verb.toLowerCase()) : fn;
        const sig = def ? w.bare.indexOf("(", def.at) : -1;
        if (sig < 0 || w.pair[sig] < 0) continue;
        const top = topOf(w, def.from);
        const seg = segOf(w, Math.max(w.pair[sig], w.bare.indexOf(":", w.pair[sig])) + 1, def.to, { at: def.at });
        routes.push({ key: `${u.file}#${m[1]}`, u: w, path, verbs: [verb], name: isClass ? name : def.name, sign: { u: w, marks: [...on, ...marksAbove(w, top, def.from)], fn: def, cls: isClass ? fn : null, sig: [sig + 1, w.pair[sig]], body: seg }, seg: segOf(w, top, def.to, { at: def.at }) });
      }
    }
    // Django: urls.py names the views
    if (/\burlpatterns\b/.test(bare)) {
      const at = (i) => {
        const open = enclosing(u, i, "[");
        const name = open < 0 ? null : /(\w+)[ \t]*\+?=\s*$/.exec(bare.slice(Math.max(0, open - 80), open))?.[1];
        return `${u.file}#${!name && open >= 0 ? `at${open}` : name && name !== "urlpatterns" ? name : "urls"}`;
      };
      /** Another list of addresses: `include("shop.urls")`, `include(router.urls)`, `include([...])`, `router.urls`. */
      const other = (text, open) => {
        const named = /^\s*\(?\s*["']([\w.]+)["']/.exec(text)?.[1];
        const file = named ? fileOf(x, u, named) : null;
        const name = /^\s*\(?\s*(\w+)(?:\.(\w+))?/.exec(text);
        if (named) return /^django\.contrib\.auth\.urls$/.test(named) ? "auth" : file ? `${file}#urls` : null;
        if (/^\s*\(?\s*\[/.test(text)) return `${u.file}#at${bare.indexOf("[", open)}`;
        return !name ? null : name[2] === "urls" || !name[2] ? keyOf(u, name[1]) : keyOf(u, name[0].replace(/[\s(]/g, ""));
      };
      for (const m of bare.matchAll(/\burlpatterns\s*\+?=\s*(?:\[[^[\]]*\]\s*\+\s*)?(\w+)\.urls\b/g)) mounts.push({ parent: `${u.file}#urls`, child: keyOf(u, m[1]), prefix: "", guards: [] });
      for (const m of bare.matchAll(/\b(?:re_path|path|url)\s*\(/g)) {
        const open = m.index + m[0].length - 1;
        const args = argsIn(u, open);
        if (args.length < 2) continue;
        const path = strIn(code.slice(...args[0]));
        const what = code.slice(...args[1]).trim();
        if (path === null) continue;
        const key = at(m.index);
        const wrap = segOf(u, ...args[1]);
        const inc = /^include\s*\(/.exec(what);
        if (inc) {
          const child = other(what.slice(inc[0].length), args[1][0]);
          if (child === "auth") for (const [name, kind] of [["login", "LoginView"], ["logout", "LogoutView"], ["password_change", "PasswordChangeView"], ["password_reset", "PasswordResetView"]]) routes.push(...libraryViews(kind, { key, u, path: `${path}${name}/`, seg: wrap }));
          else if (child) mounts.push({ parent: key, child, prefix: path, guards: [] });
          continue;
        }
        const names = [...what.matchAll(/([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?/g)].filter((n) => !/^(?:admin|include|TemplateView|RedirectView)$/.test(n[1]));
        const [marks, inner] = wrapped(u, ...args[1]);
        const last = names.filter((n) => args[1][0] + code.slice(...args[1]).indexOf(what) + n.index >= inner);
        let fn = null;
        for (const n of [...last, ...names]) fn ??= (n[2] && n[2] !== "as_view" ? member(x, u, n[1], n[2]) : null) ?? lookup(x, u, n[1]);
        if (!fn) {
          routes.push(...libraryViews(/(\w+)(?:\.as_view\b|\s*$)/.exec(what)?.[1] ?? "", { key, u, path, seg: wrap }));
          continue;
        }
        const isClass = /^\s*class\b/.test(fn.u.bare.slice(fn.from, fn.from + 40));
        const top = topOf(fn.u, fn.from);
        const seg = { ...fn, from: top };
        const asks = /@(?:api_view|require_http_methods)\s*\(\s*[[(]([^\])]{0,200})|@require_(POST|GET)\b/.exec(fn.u.code.slice(top, fn.from));
        const verbs = asks ? (asks[2] ? [asks[2]] : [...asks[1].matchAll(/[A-Z]+/g)].map((v) => v[0])) : isClass ? viewVerbs(x, fn) : [askedMethod(fn.u.code.slice(fn.from, fn.to))];
        routes.push({ key, u: fn.u, path, verbs: verbs.length ? verbs : [null], seg, more: [wrap], csrf: true, view: { ...fn, wraps: Object.assign(marks, { u }) } });
      }
    }
    // the REST framework's routers: a list, one of its things, and what `@action` adds
    // (looked for once a file: `app.register(` can stand there a hundred thousand times)
    const routers = new Map();
    for (const m of bare.matchAll(/\b(\w+)\s*=\s*(?:\w+\.)*(\w*Router)\s*\(([^()]*)\)/g)) if (!routers.has(m[1])) routers.set(m[1], m);
    for (const m of routers.size ? bare.matchAll(/\b(\w+)\.register\s*\(/g) : []) {
      const args = argsIn(u, m.index + m[0].length - 1);
      const made = routers.get(m[1]);
      const cls = made && args.length > 1 ? /^\s*(?:(\w+)\.)?(\w+)\s*$/.exec(bare.slice(...args[1])) : null;
      const fn = cls ? (cls[1] ? member(x, u, cls[1], cls[2]) : lookup(x, u, cls[2])) : null;
      const key = `${u.file}#${m[1]}`;
      const slash = /trailing_slash\s*=\s*False/.test(made?.[3] ?? "") ? "" : "/";
      if (made?.[2] === "DefaultRouter" && !routes.some((r) => r.key === key && r.root)) routes.push({ key, u, path: "", verbs: ["GET"], seg: segOf(u, made.index, made.index + made[0].length), root: true });
      if (fn) for (const r of viewsetRoutes(x, fn)) routes.push({ key, u: fn.u, path: `${strIn(code.slice(...args[0])) ?? ""}${r.path}${slash}`, verbs: [r.verb], seg: r.seg, view: { ...fn, action: r.action, marks: r.marks } });
    }
  }
  const over = new Map();
  for (const m of mounts) if (m.parent !== m.child) once(over, m.child, () => []).push(m);
  const climb = (key, deep = 0) => {
    const own = prefix.get(key) ?? "";
    const up = deep > 6 ? [] : (over.get(key) ?? []);
    const guards = [...(deep ? [] : (front.get("*") ?? [])), ...(front.get(key) ?? [])];
    if (!up.length) return [{ prefix: own, guards }];
    return up.slice(0, 3).flatMap((m) => climb(m.parent, deep + 1).slice(0, 2).map((p) => ({ prefix: joined(joined(p.prefix, pyPath(m.prefix)), own), guards: [...p.guards, ...m.guards, ...guards] })));
  };
  for (const r of routes) for (const c of climb(r.key).slice(0, 2)) for (const verb of r.verbs) {
    const door = { way: joined(pyPath(c.prefix), pyPath(r.path)), method: verb };
    // (Django's own addresses end in "/", and a middleware compares with that)
    if (r.view && /.\/$/.test(r.path)) door.address = `${door.way}/`;
    if (r.name) door.endpoint = `${prints.get(r.key) ? `${prints.get(r.key)}.` : ""}${r.name}`;
    const own = r.sign ? pySigned(x, r.sign, door) : r.view ? djangoSigned(x, r.view, door, django) : r.root ? { front: { who: restAsks(x, r.u, django.rest ?? "", door) ? "a check in settings.py" : null } } : r;
    const loose = lost && r.sign && !over.has(r.key) && !/#app$/.test(r.key) && !own?.front?.who ? `the routers are put into ${lost} in a loop, and what stands in front of this one could not be read` : undefined;
    add({ ...door, kind: r.kind, segs: [r.seg, ...(r.more ?? [])], guards: [...c.guards, ...(r.view ? django.front : [])], input: r.input, body: r.body, u: r.u, only: own?.only, front: own?.front, unread: loose ?? own?.unread });
  }
}

/** What a Django project's settings put in front of its views: { front, asks (Django's own LoginRequiredMiddleware), rest (the REST framework's default permissions) }. */
function djangoSettings(x, list) {
  const out = { front: [], asks: false, rest: null };
  x.settings = list.filter((u) => /(?:^|\/)settings(?:\/\w+)?\.py$/.test(u.file));
  for (const u of x.settings) {
    out.asks ||= /["']django\.contrib\.auth\.middleware\.LoginRequiredMiddleware["']/.test(u.code);
    out.rest ??= /DEFAULT_PERMISSION_CLASSES["']?\s*[:=]\s*[[(]([^\])]{0,600})/.exec(u.code)?.[1] ?? null;
    const at = /^MIDDLEWARE\s*\+?=\s*(?=[[(])/m.exec(u.bare);
    if (!at || out.front.length) continue;
    const open = at.index + at[0].length;
    for (const m of u.code.slice(open, u.pair[open] > 0 ? u.pair[open] : open).matchAll(/["']([\w.]+)\.(\w+)["']/g)) {
      const file = x.py.get(m[1].replace(/\./g, "/"));
      const fn = file ? exported(x, file, m[2]) : null;
      if (fn) out.front.push({ ...fn, fn, role: "next" });
    }
  }
  return out;
}

/** The views that come with Django and the REST framework, by their class: [route]. A sign-in that says 401 to a wrong password is "secret". */
function libraryViews(kind, r) {
  const open = /^(?:LoginView|obtain_auth_token|ObtainAuthToken|PasswordResetView|PasswordResetConfirmView)$/.test(kind);
  const front = /^PasswordChange/.test(kind) ? { who: kind } : /^Token(?:Obtain\w*|Refresh\w*|Verify)View$/.test(kind) ? { sent: true } : null;
  if (!open && !front && kind !== "LogoutView") return [];
  return (/^(?:obtain|Obtain|Token|Logout)/.test(kind) ? ["POST"] : ["GET", "POST"]).map((verb) => ({ ...r, verbs: [verb], front }));
}

/** `login_required(cache_page(60)(view))` in urls.py: [the ranges of what is around the view, where the view begins]. */
function wrapped(u, from, to) {
  const marks = [];
  for (let at = ws(u, from), n = 0; n < 6; n++) {
    const path = /^[\w.]+/.exec(u.bare.slice(at, to))?.[0];
    let open = at + (path?.length ?? 0);
    if (!path || /\bas_view$/.test(path) || u.bare[open] !== "(" || u.pair[open] < 0) return [marks, at];
    const last = u.bare[u.pair[open] + 1] === "(" ? u.pair[open] + 1 : open;
    marks.push([at, last === open ? open : last]);
    at = ws(u, last + 1);
  }
  return [marks, from];
}

const REST = { list: ["GET", ""], create: ["POST", ""], retrieve: ["GET", "/:"], update: ["PUT", "/:"], partial_update: ["PATCH", "/:"], destroy: ["DELETE", "/:"] };
/** What the classes a view is made from give it, by the REST framework's own names. */
const GIVES = [[/\bModelViewSet\b/, ["list", "create", "retrieve", "update", "partial_update", "destroy"]], [/\bReadOnlyModelViewSet\b/, ["list", "retrieve"]], [/\bList(?:ModelMixin|\w*APIView)\b/, ["list"]], [/(?:^|[^a-z])(?:List)?Create(?:ModelMixin|APIView)\b/, ["create"]], [/\bRetrieve(?:ModelMixin|\w*APIView)\b/, ["retrieve"]], [/\b(?:Retrieve)?Update(?:ModelMixin|\w*APIView)\b/, ["update", "partial_update"]], [/(?:Destroy(?:ModelMixin|APIView))\b/, ["destroy"]]];
const givenActions = (line) => {
  const bases = line.map(basesOf).join(",");
  return new Set(GIVES.flatMap(([re, list]) => (re.test(bases) ? list : [])));
};
/** The methods a class view answers, its own and those of the class it is made from. */
function viewVerbs(x, view) {
  const line = classLine(x, view);
  const given = [...givenActions(line)].map((a) => REST[a][0]);
  return ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((v) => given.includes(v) || line.some((c) => inClass(c, v.toLowerCase())));
}
/** The addresses a router gives a view set: [{ verb, path, seg, action, marks }]. */
function viewsetRoutes(x, view) {
  const line = classLine(x, view);
  const given = givenActions(line);
  const text = (re) => line.map((c) => re.exec(c.u.code.slice(c.from, c.to))?.[1]).find((t) => t !== undefined);
  const pk = `/:${text(/\n[ \t]+lookup_url_kwarg\s*=\s*["'](\w+)/) ?? text(/\n[ \t]+lookup_field\s*=\s*["'](\w+)/) ?? "pk"}`;
  const verbs = text(/\n[ \t]+http_method_names\s*=\s*[[(]([^\])]*)/)?.toUpperCase();
  const out = [];
  const put = (verb, path, action, def, marks) => (!verbs || verbs.includes(verb)) && out.push({ verb, path, action, marks, seg: def ? { ...def, params: "request" } : view });
  for (const [name, [verb, path]] of Object.entries(REST)) {
    const def = line.map((c) => inClass(c, name)).find(Boolean);
    if (def || given.has(name)) put(verb, path && pk, name, def);
  }
  for (const c of line) for (const m of c.u.bare.slice(c.from, c.to).matchAll(/\n[ \t]+@action\b[^\n]*(?:\n(?![ \t]*(?:async[ \t]+)?def\b)[^\n]*){0,12}\n[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)/g)) {
    const def = inClass(c, m[1]);
    const marks = def ? marksAbove(c.u, topOf(c.u, def.from), def.from) : [];
    const mark = marks.find(([a, z]) => /^\s*action\b/.test(c.u.bare.slice(a, z)));
    const words = mark ? c.u.code.slice(...mark) : "";
    const path = /\burl_path\s*=\s*r?["']([^"']*)["']/.exec(words)?.[1] ?? m[1];
    for (const v of (/\bmethods\s*=\s*[[(]([^\])]*)/.exec(words)?.[1] ?? "'get'").match(/\w+/g) ?? []) put(v.toUpperCase(), `${/\bdetail\s*=\s*True/.test(words) ? pk : ""}/${pyPath(path)}`, m[1], def, mark && c.u === view.u ? c.u.bare.indexOf("(", mark[0]) : undefined);
  }
  return out;
}

/** The name of the first class that asks who is there before the view itself runs (`LoginRequiredMixin`), or null. */
function mixinAsks(x, view, d, deep = 0) {
  // (a `dispatch` of its own that never calls the next one: what the others would ask is not asked)
  const own = inClass(view, "dispatch");
  if (own && !/\bsuper\s*\(|\b\w*(?:Mixin|Required\w*)\.dispatch\s*\(/.test(own.u.bare.slice(own.from, own.to))) return { open: true };
  for (const [, name] of deep < 5 ? basesOf(view).matchAll(/([A-Z]\w*)\s*(?=,|$)/g) : []) {
    const up = lookup(x, view.u, name);
    const got = up && /\.py$/.test(up.u.file) ? mixinAsks(x, up, d, deep + 1) : null;
    if (got) return got;
    if (!up && /^(?:LoginRequired|PermissionRequired|UserPassesTest|AccessMixin|\w*(?:Login|Staff|Admin|Superuser|Auth\w*|Role|Group|Member|Owner)\w*Required\w*)/.test(name)) {
      const test = /^UserPassesTest/.test(name) ? classLine(x, d.view ?? view).map((c) => inClass(c, "test_func")).find(Boolean) : null;
      return test && pyAllows(x, view, test, d) === true ? { open: true } : { name };
    }
    // (a view of Django's own runs, and never asks what stands after it)
    if (!up && /View(?:Set)?$/.test(name)) return { open: true };
  }
  return null;
}

const anyAsks = (all) => (all.includes(true) ? true : all.includes(null) ? null : false);
/** `permission_classes = [A] + MORE`: what is between two places, each list by the file it is written in; null where a name is not found. */
function restSays(x, u, [from, to], d, deep = 0) {
  const plus = outside(u, from, to, "+");
  if (plus > 0 && deep < 6) return anyAsks([restSays(x, u, [from, plus], d, deep + 1), restSays(x, u, [plus + 1, to], d, deep + 1)]);
  const at = ws(u, from);
  if (/[[(]/.test(u.bare[at]) && u.pair[at] > 0) return restAsks(x, u, u.code.slice(at + 1, u.pair[at]), d);
  const name = /^\s*(\w+)\s*$/.exec(u.bare.slice(from, to))?.[1];
  const set = name && deep < 6 ? setTo(x, u, name, {}) : null;
  return set ? restSays(x, set.u, [set.from, set.to], d, deep + 1) : null;
}
/**
 * What a list of the REST framework's permission classes does with a stranger: true (turned away), false, or null (not
 * read). `[A, B]` and `A & B` want both, `A | B` one of them.
 */
function restAsks(x, u, list, d) {
  const reads = !d.method || /^(?:GET|HEAD|OPTIONS)$/.test(d.method);
  const one = (u, text, deep = 0) => {
    const name = /(\w+)\s*(?:\(\s*\))?\s*$/.exec(text.replace(/["'()\s]+$/, ""))?.[1];
    if (/^\s*~/.test(text)) return name === "IsAuthenticated" ? false : null;
    if (!name || /^(?:AllowAny|BasePermission)$/.test(name)) return false;
    if (/Or(?:Anon)?ReadOnly$/.test(name) && !lookup(x, u, name)) return !reads;
    const cls = lookup(x, u, name);
    if (!cls) return /^(?:Is|Has|Django|Can|Token)/.test(name) || GUARD.test(name) ? true : null;
    const fn = inClass(cls, "has_permission");
    if (!fn) return deep < 4 ? anyAsks(basesOf(cls).split(",").map((b) => one(cls.u, b, deep + 1))) : null;
    const says = pyAllows(x, cls, fn, d);
    return says === null ? (/\.user\b|\bauth\b|headers|META|super\(\)/.test(fn.u.code.slice(fn.from, fn.to)) && !/SAFE_METHODS|\.method\b/.test(fn.u.code.slice(fn.from, fn.to)) ? true : null) : !says;
  };
  return anyAsks(list.split(",").filter((t) => /\w/.test(t)).map((item) => {
    const ways = item.split("|").map((way) => anyAsks(way.split("&").map((t) => one(u, t))));
    return ways.includes(false) ? false : ways.includes(null) ? null : true;
  }));
}

/** What stands before a Django view itself: its decorators, the classes it is made from, its permissions. */
function djangoSigned(x, view, d, django) {
  const { u } = view;
  const isClass = /^\s*class\b/.test(u.bare.slice(view.from, view.from + 40));
  const marks = marksAbove(u, topOf(u, view.from), view.from);
  const words = marks.map(([a, z]) => u.code.slice(a, z));
  const ancestry = isClass ? classLine(x, view) : [];
  const bases = ancestry.map(basesOf).join(",");
  const body = isClass ? (view.action ? inClass(view, view.action) : d.method ? inClass(view, d.method.toLowerCase()) : null) : null;
  const def = isClass ? body : view;
  const open = def ? u.bare.indexOf("(", def.at) : -1;
  const only = def && open > 0 && u.pair[open] > 0 ? segOf(u, u.pair[open] + 1, def.to, { params: "request" }) : undefined;
  const asks = (name) => ({ front: { who: name } });
  const test = { ...d, view };
  const mixin = isClass ? mixinAsks(x, view, test) : null;
  if (mixin?.name) return asks(mixin.name);
  // @login_required, @method_decorator(login_required, name="dispatch"), on the class or on the function of it
  const near = [...(view.wraps ?? []).map(([a, z]) => [view.wraps.u, a, z]), ...marks.map(([a, z]) => [u, a, z]), ...(body ? marksAbove(u, topOf(u, body.from), body.from).map(([a, z]) => [u, a, z]) : [])];
  let some = null;
  const seen = [];
  for (const [w, a, z] of near.flatMap(([w, a, z]) => {
    const inner = /^\s*method_decorator\s*\(/.exec(w.bare.slice(a, z));
    const [first, ...more] = inner ? argsIn(w, a + inner[0].length - 1) : [];
    if (!first) return [[w, a, z]];
    // (above a class, `name` says which of its functions it is put around)
    const on = isClass && a < view.from && w === u ? more.map((v) => /^\s*(?:name\s*=\s*)?["'](\w+)["']/.exec(w.code.slice(...v))?.[1]).find(Boolean) : null;
    if (on && on !== "dispatch" && on !== (view.action ?? d.method?.toLowerCase())) return [];
    const at = ws(w, first[0]);
    return /[[(]/.test(w.bare[at]) && w.pair[at] > 0 ? argsIn(w, at).map((v) => [w, ...v]) : [[w, ...first]];
  })) {
    if (/^\s*(?:api_view|\w+_classes|login_not_required|csrf_exempt)\b/.test(w.bare.slice(a, z))) continue;
    const v = remembered(x, `${w.file}:${a}:mark`, d, () => pyDecorator(x, { u: w, from: a, to: z }, d));
    if (!v) return null;
    seen.push(v);
    if (v.as === "asks") return { front: { ...signsOf(x, seen), who: v.name } };
    if (v.as !== "nothing") some ??= v;
  }
  const rest = /\bAPIView\b|ViewSet\b|\w+APIView\b|\bAPI\w*View\b/.test(bases) || words.some((w) => /^\s*api_view\b/.test(w));
  if (rest) {
    // (a mark above `@api_view` comes too late: the view is made by then)
    const api = words.findIndex((w) => /^\s*api_view\b/.test(w));
    let list = marks.filter((_, i) => i > api && /^\s*permission_classes\s*\(/.test(words[i])).map(([a]) => [u, argsIn(u, u.bare.indexOf("(", a))[0]]).find(([, v]) => v);
    if (view.marks) list ??= argsIn(u, view.marks).filter((v) => /^\s*permission_classes\s*=/.test(u.bare.slice(...v))).map(([a, z]) => [u, [u.bare.indexOf("=", a) + 1, z]])[0];
    for (const c of ancestry) list ??= ((m) => m && [c.u, lineOf(c.u, c.from + m.index + m[0].length)])(/\n[ \t]+permission_classes\s*(?::[^=\n]*)?=/.exec(c.u.bare.slice(c.from, c.to)));
    const hazy = (what) => ({ only: segOf(u, view.from, view.from), front: { unread: "" }, unread: `${what} decides who may come in, and that could not be read` });
    if (ancestry.some((c) => inClass(c, "get_permissions"))) return hazy("get_permissions");
    const v = list ? restSays(x, ...list, d) : restAsks(x, u, django.rest ?? "", d);
    if (v) return asks(list ? "permission_classes" : "a check in settings.py");
    if (v === null) return hazy("permission_classes");
  }
  const first = ancestry.map((c) => [c, inClass(c, "dispatch")]).find(([, f]) => f);
  const before = first && remembered(x, `${first[0].u.file}:${first[1].from}:dispatch`, d, () => ({ v: handlerAsks(x, inView(ownFn(first[1]), first[0]), d) })).v;
  if (before?.as === "asks") return asks("dispatch");
  if (django.asks && !words.some((w) => /^\s*login_not_required\b/.test(w) || /login_not_required/.test(w))) return asks("a check in settings.py");
  const front = some ? { some: some.name, unread: some.as === "unread" ? (some.what ?? "") : undefined, why: some.why, ...signsOf(x, seen) } : test.lets || d.lets ? { some: test.lets ? "test_func" : "permission_classes", why: test.lets ?? d.lets } : signsOf(x, seen);
  return only ? handlerSays(x, inView(ownFn(def), isClass ? view : null), only, d, front) : { only: isClass ? segOf(u, view.from, view.from) : undefined, front };
}

/** From a place to the end of its line, over brackets that go on: [from, to]. */
function lineOf(u, from) {
  let to = from;
  while (to < u.bare.length && u.bare[to] !== "\n") to = OPENS.test(u.bare[to]) && u.pair[to] > 0 ? u.pair[to] + 1 : to + 1;
  return [from, to];
}

/** What the project's own functions in front of a Python one do with a signature: { signature } or { unsigned }, or null. `all`: what each does with a stranger. */
function signsOf(x, all) {
  const out = {};
  for (const v of all) if (v?.fn) saysKept(x, out, shown(x, [v.fn], 1), [v.fn], v.as);
  return Object.keys(out).length ? out : null;
}

/**
 * FastAPI: `event=Depends(guard)`, where the guard does nothing but `try: return construct_event(...)` and `except: return
 * None`, and the handler begins with `if event is None: raise ...`: whoever has no right signature is turned away there.
 */
function askedAfter(u, sig, body, fn) {
  const own = fn.u.code.slice(fn.from, fn.to);
  if (/\b(?:if|while|for|match|lambda)\b/.test(own) || !/\bconstruct_event\s{0,4}\(|\bWebhook\s{0,4}\([^()\n]{0,80}\)\s{0,4}\.\s{0,4}verify\s{0,4}\(/.test(own)) return false;
  const caught = [...own.matchAll(/\bexcept\b[^\n]{0,120}:\s{0,40}([^\n]{0,80})/g)];
  if (!caught.length || !caught.every((m) => /^return(?:\s{1,4}(?:None|False))?\s{0,9}(?:#|$)/.test(m[1]))) return false;
  const name = new RegExp(`\\b(\\w{1,60})\\s{0,4}(?::[^=,\\n]{0,80})?=\\s{0,4}(?:\\w{1,40}\\.)?Depends\\(\\s{0,4}(?:\\w{1,40}\\.)?${fn.name}\\s{0,4}\\)`).exec(u.bare.slice(...sig))?.[1];
  const text = u.bare.slice(body.from, body.to);
  const asks = name && new RegExp(`\\n[ \\t]{1,8}if\\s{1,4}(?:not\\s{1,4}${name}|${name}\\s{1,4}is\\s{1,4}None)\\s{0,4}:\\s{0,40}raise\\b`).exec(text);
  return !!asks && !works(text.slice(0, asks.index));
}

/** Where the decorators above a function begin. */
function topOf(u, from) {
  for (let top = from; ; ) {
    const prev = u.bare.lastIndexOf("\n", top - 2) + 1;
    if (prev >= top || !/^[ \t]*@/.test(u.bare.slice(prev, top))) return top;
    top = prev;
  }
}

/** The decorators written between two places, without their "@": [[from, to]]. */
function marksAbove(u, from, to) {
  const out = [];
  for (const m of u.bare.slice(from, to).matchAll(/^[ \t]*@/gm)) {
    const at = from + m.index + m[0].length;
    out.push(lineOf(u, at));
  }
  return out;
}

/** What `add_middleware(X, exempt=[...])` hands to the class it names. */
const madeWith = (u, ranges) => {
  const of = (c, kw) => ranges.map(([a, z]) => [/^\s*(\w+)\s*=(?!=)/.exec(u.bare.slice(a, Math.min(z, a + 80))), a, z]).filter(([m]) => !!m === kw).map(([m, a, z]) => [m?.[1], say(u, a + (m?.[0].length ?? 0), z, starts(), c)]);
  return { args: (c) => [ANY, ...of(c, false).map(([, v]) => v)], named: (c) => new Map(of(c, true)) };
};
/**
 * What a Python function's own decorators and signature ask for. `only`: they let a stranger through, so what says who is
 * asking must stand in the function itself.
 */
function pySigned(x, { u, marks, sig, body, fn, cls, lost = [] }, d) {
  const all = marks.map(({ 0: from, 1: to, u: w = u }) => remembered(x, `${w.file}:${from}:mark`, d, () => pyDecorator(x, { u: w, from, to }, d)));
  for (const { 0: from, 1: to, u: w = u } of [...marks, ...(sig ? [sig] : [])]) {
    if (!/\b(?:Depends|Security|dependencies)\b|:\s*(?:\w+\.)?[A-Z]/.test(w.bare.slice(from, to))) continue;
    all.push(...(remembered(x, `${w.file}:${from}:needs`, d, () => pyNeeds(x, w, from, to, d)) ?? [null]));
  }
  const by = (as) => all.find((v) => v?.as === as);
  const sign = signsOf(x, all.map((v) => (sig && v?.fn && v.as === "nothing" && askedAfter(u, sig, body, v.fn) ? { ...v, as: null } : v)));
  if (by("asks")) return { front: { ...sign, who: by("asks").name } };
  if (all.includes(null)) return null;
  const some = by("unread") ?? by("lets");
  const out = handlerSays(x, inView(ownFn(fn), cls), body, d, some ? { some: some.name, unread: some.as === "unread" ? (some.what ?? "") : undefined, why: some.why, ...sign } : sign);
  const above = lost.length && !some && !out.front?.who ? /^[\w.]+/.exec(u.code.slice(lost[0][0], lost[0][0] + 80))?.[0] : null;
  return above ? { ...out, unread: `${above} stands above the line that makes the route, so it is not in front of it` } : out;
}
/** A function of a class, with the class as its `self`. */
const inView = (f, cls) => (cls && f.k === "own" ? { ...f, vars: new Map([["self", { k: "inst", fn: cls, name: cls.name, handler: true }]]) } : f);

// PHP and Ruby are not followed step by step: how a refusal is written says what it hangs on

const PHP = {
  who: /->user\s*\(|\bsession\s*\(\s*\)\s*->\s*(?:has|get|exists|missing)\s*\(\s*["']\w*(?:user|auth|login|admin|member|account)|\bAuth::(?!attempt|validate|once)|\bauth\s*\(\s*(?:["']\w+["'])?\s*\)(?!->(?:attempt|validate))|\bGate::|->can(?:not)?\s*\(|\$_SESSION|\bsession\s*\(\s*["']\w*(?:user|auth|login|admin)|bearerToken/i,
  weak: /\$(?:user|me|viewer|account|admin)\b/,
  sent: /\bHash::check|(?:->|::)(?:attempt|validate|once)\s*\(|\bpassword_verify|\bhash_equals|->(?:\w*[pP]assword|code|token|otp|pin)\b|\$(?:\w*[pP]assword|code|token|otp|pin)\b|\$_(?:POST|GET|REQUEST)/,
  stops: /\babort\s*\(|\bredirect\b|\bto_route\s*\(|\b40[13]\b|HTTP_(?:UNAUTHORIZED|FORBIDDEN)|\bthrow\b|\bexit\b|\bdie\b/,
  hard: /\babort\s*\(|\bthrow\b|\bexit\b|\bdie\b/,
  reads: /(?:->user\(\)|\bAuth::user\(\))->\w/g,
  not: /!=|\bguest\s*\(|is_null|\bempty\s*\(|===?\s*(?:null|false)|->cannot\s*\(|Gate::denies/,
};
const RUBY_STOPS = /\bredirect_to\b|\bhead\s*[(:]|\bstatus:\s*(?::unauthorized|:forbidden|401|403)|\braise\b|\bauthenticate_or_request_with_http_\w+|\brequest_http_\w+|\bdeny_access\b|\baccess_denied\b|\bauthenticate_\w+!|\bdoorkeeper_authorize!|\brequest_authentication\b|\bnot_found\b|\brender_unauthorized\b|\.find_(?:sole_)?by!\s*\([^)\n]{0,80}\b(?:headers|cookies|session)\b/;
const RUBY = {
  who: /\bsession\b|\bcurrent_\w+|\bCurrent\.|signed_in|logged_?in|cookies|\bheaders\b|\bwarden\b/i,
  weak: /@\w*(?:user|account)\b|\badmin|token|authoriz/i,
  sent: /\bauthenticate(?:_by)?\s*\(|valid_password\?|\bparams\b[^\n]{0,40}:\w*(?:password|token|code|otp|pin|secret)|secure_compare/,
  stops: RUBY_STOPS,
  hard: /\braise\b|\bthrow\b|\bauthenticate_\w+!|\b\.find_(?:sole_)?by!/,
  reads: /\bcurrent_\w+\.(?!(?:nil\?|present\?|blank\?|try\b))\w|\.find\s*\(?\s*session\[/g,
  not: /\.nil\?|\.blank\?|!=|==\s*nil/,
};
/** `redirect('/login');` with no `return` before it sends nobody anywhere. */
const stopping = (t) => t.replace(/(^|[;{}]\s*)(?:redirect|response|back|to_route|Redirect::\w+)\s*\([^;]*;/g, "$1");
/** How much of what stands on either side of a question is read, and how many questions of one function. */
const [SIDE, QUESTIONS] = [4000, 400];
/**
 * Where a PHP or a Ruby text goes two ways: [{ cond, yes, no, last, at, mid, end }], what is written on either side.
 * `last`: nothing comes after it; `at`, `mid`, `end`: where the question and its two sides begin and end.
 */
function forks(u, from, to) {
  const out = [];
  if (/\.php$/.test(u.file)) {
    const side = (a, z) => stopping(u.code.slice(a, Math.min(z, a + SIDE)));
    const block = (i) => (u.bare[i] === "{" && u.pair[i] > 0 ? u.pair[i] + 1 : u.bare.indexOf(";", i) + 1 || to);
    for (const m of u.bare.slice(from, to).matchAll(/\b(?:if|(?:abort|throw)_(if|unless))\s*\(/g)) {
      const open = from + m.index + m[0].length - 1;
      if (u.pair[open] < 0) continue;
      if (out.length > QUESTIONS) break;
      const [a, z] = m[1] ? (argsIn(u, open)[0] ?? [open, open]) : [open + 1, u.pair[open]];
      const body = ws(u, u.pair[open] + 1);
      const mid = Math.min(block(body), to);
      const more = m[1] ? null : /^\s*else\b\s*/.exec(u.bare.slice(mid, mid + 40));
      const end = more ? Math.min(block(mid + more[0].length), to) : mid;
      const yes = m[1] ? "abort(403)" : side(body, mid);
      const no = m[1] ? "" : more ? side(mid, end) : /\breturn\b/.test(yes) ? side(mid, to) : "";
      out.push({ cond: u.code.slice(a, z), yes: m[1] === "unless" ? "" : yes, no: m[1] === "unless" ? yes : no, at: open, mid, end });
    }
    // `$user = $request->user() ?? throw new ...;`, `Auth::check() or abort(403);`
    for (const m of u.code.slice(from, to).matchAll(/[;{}]\s{0,40}([^;{}\n]{1,200}?)(?:\?\?|\|\||\bor\b)\s*((?:throw|abort|exit|die)\b)/g)) if (out.length <= QUESTIONS && !/^\s*(?:return\s+)?(?:if|while|for\w*)\b/.test(m[1])) out.push({ cond: m[1], yes: "", no: m[2], at: from + m.index, mid: from + m.index, end: from + m.index });
    return out;
  }
  const text = u.code.slice(from, to);
  const ended = (i) => /^\s*(?:end\s*)*$/.test(text.slice(i, i + 200)) && text.length - i < 200;
  for (const m of text.matchAll(/^[ \t]*(\S[^\n]*?)(?<![ \t])[ \t]+(unless|if)[ \t]+([^\n]+)$/gm)) {
    if (out.length > QUESTIONS || /^(?:if|unless|elsif|#)/.test(m[1])) continue;
    const at = { last: ended(m.index + m[0].length), at: m.index, mid: m.index, end: m.index };
    out.push(m[2] === "if" ? { cond: m[3], yes: m[1], no: "", ...at } : { cond: m[3], yes: "", no: m[1], ...at });
  }
  for (const m of text.matchAll(/^([ \t]*)(unless|if)[ \t]+([^\n]+)\n/gm)) {
    if (out.length > 2 * QUESTIONS) break;
    const start = m.index + m[0].length;
    const rest = text.slice(start, start + SIDE);
    // (the lines as deep as the question: its `else` and its `end`)
    const level = [...rest.matchAll(/^([ \t]*)(els(?:e|if)|end)\b/gm)].filter((e) => e[1] === m[1]);
    const end = level.find((e) => e[2] === "end")?.index ?? rest.length;
    const other = level[0]?.index ?? end;
    const [a, b] = [rest.slice(0, other), other < end ? rest.slice(other, end) : /\breturn\b/.test(rest.slice(0, other)) ? rest.slice(end) : ""];
    const at = { last: ended(start + end) || (other === end && !!b), at: m.index, mid: start + other, end: start + end };
    out.push(m[2] === "if" ? { cond: m[3], yes: a, no: b, ...at } : { cond: m[3], yes: b, no: a, turned: true, ...at });
  }
  return out;
}
/** What a condition of PHP or Ruby is for a guest, part by part: true, false, or null where something else decides. */
function guestIs(cond, who, not) {
  let t = cond.trim().replace(/\s+then$/, "");
  const parts = (re) => {
    const out = [""];
    for (let i = 0, deep = 0; i < t.length; i++) {
      deep += /[([{]/.test(t[i]) ? 1 : /[)\]}]/.test(t[i]) ? -1 : 0;
      const m = deep ? null : re.exec(t.slice(i, i + 5));
      if (!m) out[out.length - 1] += t[i];
      else i += m[0].length - 1 + (out.push("") && 0);
    }
    return out;
  };
  if (t[0] === "(" && parts(/^$/)[0].indexOf(")") === t.length - 1) t = t.slice(1, -1).trim();
  for (const [re, one] of [[/^(?:\|\||\bor\s)/, true], [/^(?:&&|\band\s)/, false]]) {
    const all = parts(re);
    if (all.length > 1) return ((is) => (is.includes(one) ? one : is.includes(null) ? null : !one))(all.map((p) => guestIs(p, who, not)));
  }
  const word = /^(?:(true)|false|null|nil)$/i.exec(t);
  if (word) return !!word[1];
  const no = /^(?:!(?![=~])|not\s)/.exec(t);
  const is = no ? guestIs(t.slice(no[0].length), who, not) : !who(t) ? null : /!==?\s*(?:null|nil|false)\b|\bnull\s*!==?/i.test(t) ? false : not.test(t);
  return no && is !== null ? !is : is;
}
/**
 * What a question before a place in the text (`return if params[:open]`) does with a guest: true (gone by then), the
 * condition that decides, or null. `leaves`: whether what is written on a side goes away with nobody turned away.
 */
function leftBefore(list, at, who, not, leaves) {
  let hangs = null;
  for (const g of list) {
    if (g.at >= at) continue;
    // (what stands behind a question that returns is not one of its own sides)
    const [yes, no] = g.at === g.mid || g.end > g.mid ? [g.yes, g.no] : g.turned ? ["", g.no] : [g.yes, ""];
    if (g.end > at || !(leaves(yes) || leaves(no))) continue;
    const there = who(g.cond) ? guestIs(g.cond, who, not) : PLACE.test(g.cond) ? false : null;
    if (there === null) hangs ??= g.cond;
    else if (leaves(there ? yes : no)) return true;
  }
  return hangs;
}
/**
 * Which of these turn a guest away, whose conditions `who` knows: { all: every time, some: the condition it hangs on,
 * any }. `stops(text, last)`: whether what is written on a side ends the request; `leaves`: as above.
 */
function turned(list, who, not, stops, leaves = () => false) {
  const out = { all: false, some: null, any: false };
  for (const f of list) {
    if (!who(f.cond)) continue;
    const [yes, no] = [stops(f.yes, f.last), stops(f.no, f.last)];
    if (!yes && !no) continue;
    out.any = true;
    const is = guestIs(f.cond, who, not);
    // (asked inside another question: only of those who get there)
    let hangs = is === null ? f.cond : null;
    let gone = false;
    for (const g of list) {
      if (g.at >= f.at || g.end <= f.end) continue;
      const there = who(g.cond) ? guestIs(g.cond, who, not) : null;
      if (there === null) hangs ??= g.cond;
      else gone ||= (g.turned ? !there : there) !== f.at < g.mid;
    }
    const left = leftBefore(list, f.at, who, not, leaves);
    if (gone || left === true) continue;
    if ((hangs ??= left)) out.some ??= asShown(hangs);
    else out.all ||= is ? yes : no;
  }
  return out;
}
/** Whether a piece of a PHP or a Ruby text names a variable that holds what `is` knows: `$person = $request->user();`. */
function heldBy(text, is) {
  const names = new Set([...text.matchAll(/([$@]?\b\w+)\s*=(?![=>~])([^\n;]{1,300})/g)].filter((m) => is(m[2].trim())).map((m) => m[1]));
  return (t) => names.size > 0 && [...t.matchAll(/[$@]?\b\w+/g)].some(([n]) => names.has(n));
}
/**
 * Whether a side of a question ends an action: something is thrown, or a refusal is given back, or nothing comes after
 * it (`redirect_to "/login" unless user` goes on). `helper`: the text of a function of the project's own, by its name.
 */
const ending = (w, helper = () => null) => (t, last) => {
  const all = [t, ...[...t.matchAll(/^\s*(?:return\s+)?(?:\$this->)?([a-z_]\w*[!?]?)(?:\s*\([^\n]{0,200}\)\s*;?)?\s*$/gm)].map((m) => helper(m[1]) ?? "")];
  return all.some((s) => w.hard.test(s)) || ((last || /\breturn\b/.test(t)) && all.some((s) => w.stops.test(s)));
};
/** Calls that do not look a value up, nor hold it against another. */
const PLAIN_CALL = /^(?:if|unless|elseif|elsif|while|and|or|not|return|headers?|cookies?|has_?[hH]eader|hasCookie|json|abort\w*|response|redirect\w*|next|render|head|blank|present|merge|set|put|info|warn\w*|debug|error|log|trim|filled|empty|isset|is_null|is_string|starts?_?[wW]ith|substr|strlen|count|length|route|to|back|with|view|plain|bearerToken|after|before|str_\w+|delete_prefix|g?sub|split|explode|function|handle|fn|def)$/;
/** What looks for somebody: `User.find_by(id: request.headers["X-User-Id"])`. */
const FINDS = /^(?:find\w*|where|first\w*|take|get|query|orElse|new)$/;
/**
 * What is said of a key or a cookie that is only asked to be there, or of a header the visitor writes that says who they
 * are, looked up or not: anybody passes. "" where more is asked.
 */
function onlyThere(text) {
  const names = [...text.matchAll(/\b(?:headers?|cookies?|has_?[hH]eader|hasCookie)\s*[[(]\s*[:"']([\w-]+)/g)].map((m) => m[1]);
  if (!names.length && !/\bbearerToken\s*\(/.test(text)) return "";
  const his = names.length > 0 && names.every((n) => SAYS_ID.test(n)) && /\bfind|\bwhere\b/.test(text);
  const open = names.length > 0 && !names.some((n) => /key|token|secret|auth|sign|pass|session|sid/i.test(n));
  const bare = text.replace(/([=!]==?)\s*(["'])\w{0,12}\2/g, (all, op, q) => (open || /["']{2}/.test(all) ? "" : all)).replace(/(["'])(?:(?!\1)[^\\\n]|\\.){0,300}\1/g, "''");
  if (/[^=!<>]==|![=]|\b(?:session|current_\w+|Current|[aA]uth|Gate|env|ENV|config|credentials|user)\b(?!\s*:)/.test(bare.replace(/[=!]==?\s*(?:null|nil|'')/g, "").replace(his ? /\buser\b(?!\s*(?:->|\.|&\.))/g : /$^/, ""))) return "";
  const plain = [...bare.matchAll(/(\w+[!?]?)\s*\(\s*[^)\s]|\.(\w+[!?]?)[ \t]+(?!(?:if|unless|and|or|do)\b)[:@$\w'"]/g)].every((m) => ((n) => PLAIN_CALL.test(n) || (his && FINDS.test(n)))((m[1] ?? m[2]).replace(/[!?]$/, "")));
  return !plain ? "" : his ? HIS_WORD : "only that a header or a cookie is there is asked";
}

/** Something is changed: what is asked after it comes too late. */
const CHANGES = /(?:->|\.)(?:update|destroy|delete|save|create|insert|forceDelete)(?:_all|_columns?)?!?\s*(?:[(;]|$)/m;
/** A Rails session that keeps who somebody is, whatever the helper that reads it is called: `Person.find_by(id: session[:person_id])`. */
const WHOSE = /\b(?:session|cookies(?:\.\w{1,20})?)\[\s*[:"']?\w{0,30}(?:user|member|account|person|admin|staff|customer|login)(?:_?(?:id|token|key))?["']?\s*\]/i;
/**
 * What an action of PHP or Ruby itself says to a stranger, for `add`, as `handlerSays` does; {} where its words are
 * right. `helper`: the text of a function by its name; `calls`: the one that is called on a line of its own and refuses;
 * `rules`: the project's own rules it asks, [{ word, throws, late, says: true (a guest is let in), false or null (not read) }].
 */
function textSays(x, seg, { helper = () => null, calls = () => null, rules: asked = () => [] }) {
  const php = /\.php$/.test(seg.u.file);
  const w = php ? PHP : RUBY;
  const text = seg.u.code.slice(seg.from, seg.to);
  const { who, signature } = shown(x, [seg], 2);
  const nothing = segOf(seg.u, seg.from, seg.from);
  const hazy = (unread) => ({ only: nothing, front: { unread: "" }, unread });
  const by = calls();
  if (by) return { front: { who: by } };
  // (`authorize Report`: the project's rules decide, and they may let a guest in)
  const rules = asked(text);
  const lax = rules.find((r) => r.says !== false || r.late);
  if (!lax && rules.some((r) => r.throws)) return who ? {} : { front: { who: rules[0].word } };
  // (`current_cart` is no person: what the helper reads says so, or its name where there is none)
  const told = (t) => /\bwarden\b|authenticat|token|\bCurrent\./.test(t) || [...t.matchAll(/\b(?:session|cookies(?:\.\w+)?|headers)\[\s*[:"']?([\w-]+)/g)].some((m) => personal(m[1]));
  const person = (t) => [...t.matchAll(/\bcurrent_\w+|\b\w+(?=_signed_in\?)/g)].some(([n]) => (helper(n) ? told(helper(n)) : personal(n))) || (!php && namesIn(t).some((n) => !/^current_/.test(n) && WHOSE.test(helper(n) ?? "")));
  const known = (t) => (php ? w.who.test(lax ? t.replace(/\bGate::\w+\s*\(/g, "") : t) : person(t) || w.who.test(t.replace(/\bcurrent_\w+/g, "")));
  // (`$person = $request->user();`, `person = Person.authenticate_by(...)`: the name says the same)
  const people = heldBy(text, (t) => (/^[^?]*(?:->|::|\.)(?:find|where|first|by)\w*\W/i.test(t) && (told(t) || /->bearerToken\(|->header\(\s*['"](?:Authorization|X-[\w-]*(?:Key|Token))/i.test(t)) && !w.sent.test(t)) || (/^(?:\$\w+->user\(\)|\\?Auth::user\(\)|auth\(\)->user\(\)|[a-z_]\w*)$/.test(t) && known(t)));
  const tried = heldBy(text, (t) => w.sent.test(t));
  const isSent = (f) => w.sent.test(f.cond) || tried(f.cond);
  const all = forks(seg.u, seg.from, seg.to);
  const ends = ending(w, helper);
  const asks = (is) => turned(all.filter((f) => !isSent(f)), is, w.not, ends, (t) => /\breturn\b/.test(t) && !ends(t));
  const first = asks((t) => known(t) || people(t));
  // (something of nobody's is an error: but not in `$user ? $user->name : "guest"`)
  // (and after `Auth::attempt(...)` there is somebody)
  const uses = [...text.matchAll(w.reads)].some((m) => !(php && /(?:->|::)(?:attempt|login|loginUsingId|once)\s*\(/.test(text.slice(0, m.index))) && (php || person(m[0]) || /session/.test(m[0])) && !/\?(?!->)|&&|\bisset\b|\bif\b|\bunless\b/.test(text.slice(Math.max(0, text.slice(0, m.index).search(/[^;{}\n]*$/)), m.index) + (php ? "" : /^[^\n]*/.exec(text.slice(m.index))[0])));
  if (first.all && onlyThere(text)) return hazy(onlyThere(text));
  if (first.all || (uses && !all.some((f) => known(f.cond)))) return who ? {} : { front: { who: w.who.exec(text)?.[0] ?? "an answer that turns people away" } };
  if (all.some(isSent) && !signature && /\b40[13]\b|unauthorized|forbidden/i.test(text)) return { only: nothing, front: { sent: true } };
  if (lax) return hazy(`${lax.word} decides who may come in, and ${lax.late ? "it is asked after the change" : lax.says ? "its rule takes a guest too" : "its rules were not read"}`);
  if (first.some) return hazy(`whether it turns people away hangs on ${first.some}`);
  if (!who || asks((t) => w.weak.test(t)).all) return {};
  return hazy(who.rank === 2 ? (/\b40[13]\b|unauthorized|forbidden/i.test(text) ? "it can answer 401 or 403, and what for could not be read" : undefined) : `${who.text} is read, and nobody is turned away for it`);
}

/** What one thing in front of a route says, put with what the others say: { who, some, unread }. */
function tell(front, v) {
  if (v.sign) front.signature = true;
  if (v.as === "asks") front.who ??= v.name;
  else if (v.as === "lets" || v.as === "unread") {
    front.some ??= v.name;
    noted(front, v, v.name);
  }
}
/** A door with what stands in front of it and what it says itself. */
const putDoor = (add, d, front, says) => add({ ...d, guards: [], ...says, front: { ...says.front, ...front, who: front.who ?? says.front?.who ?? null, unread: front.unread ?? says.front?.unread } });

// Laravel

/** Laravel's own names for "somebody is signed in" (or holds a signed link), and those of the packages most apps use. */
const SIGNED_IN = /^(?:auth(?!\.session)|admin|can|role|permission|role_or_permission|verified|jwt|sanctum|signed|ability|abilities|password\.confirm)\b/i;
/** Its own classes of middleware that ask who is there. */
const ASKING = /(?:^|\\)(?:Authenticate(?:WithBasicAuth)?|Authorize|EnsureEmailIsVerified|ValidateSignature|RequirePassword)$/;
const spaceOf = (text) => /^\s*namespace\s+([\w\\]+)\s*[;{]/m.exec(text.slice(0, 6000))?.[1] ?? "";
/** The names a PHP file's `use` lines bring in: Map(the short name, or its alias -> the full one). */
const phpUses = (u) => (u.uses ??= new Map([...u.code.slice(0, 30_000).matchAll(/^[ \t]*use\s+\\?([\w\\]+?)(?:\\?\{([^{}]{1,3000})\}|\s+as\s+(\w+))?\s*;/gm)].flatMap((m) => (m[2] ?? `${m[1]}${m[3] ? ` as ${m[3]}` : ""}`).split(",").map((part) => {
  const [, name, as] = /^\s*([\w\\]+)(?:\s+as\s+(\w+))?/.exec(part) ?? [null, ""];
  return [as ?? name.split("\\").at(-1), m[2] ? `${m[1].replace(/\\$/, "")}\\${name}` : name];
}))));
/** The PHP class a file means by a name: `Admin\PostController` after `use App\Http\Controllers\Admin`, or null. */
function phpClass(x, name, u) {
  if (!x.classes) {
    x.classes = new Map();
    for (const [p, text] of x.repo.files) if (p.endsWith(".php") && !TOOLING.test(p) && !COPY.test(p)) {
      const short = p.split("/").at(-1).slice(0, -4);
      once(x.classes, short, () => []).push({ p, full: `${spaceOf(text)}\\${short}` });
    }
  }
  const [first, ...rest] = name.replace(/^\\/, "").split("\\");
  const used = name[0] === "\\" ? null : phpUses(u).get(first);
  const full = [used ?? first, ...rest].join("\\");
  const all = x.classes.get(full.split("\\").at(-1)) ?? [];
  const within = all.filter((c) => c.full.endsWith(`\\${full}`)).sort((a, b) => a.full.length - b.full.length)[0];
  // (one of a library has the name of one of the app's: only a file that says no namespace may be meant all the same)
  const hit = all.find((c) => c.full === full) ?? all.find((c) => c.full === `${spaceOf(u.code)}\\${full}`) ?? within ?? all.find((c) => all.length === 1 && (!used || c.full[0] === "\\"));
  return hit ? unit(x, hit.p) : null;
}
/** A PHP class, the traits it uses and what it is made from, in the order PHP asks them: [unit]. */
function phpLine(x, u, out = []) {
  if (!u || out.includes(u) || out.length > 8) return out;
  out.push(u);
  const at = Math.max(0, u.bare.search(/\b(?:class|trait)\s+\w/));
  for (const m of u.code.slice(at).matchAll(/^[ \t]+use\s+([\w\\,\s]{1,400})[;{]/gm)) for (const n of m[1].split(",")) phpLine(x, phpClass(x, n.trim(), u), out);
  const up = /\bextends\s+(\\?[\w\\]+)/.exec(u.bare.slice(at, at + 400))?.[1];
  return up ? phpLine(x, phpClass(x, up, u), out) : out;
}
const phpFn = (line, name) => line.map((u) => fnsOf(u).get(name)).find(Boolean) ?? null;
/** The functions a PHP class calls on itself, by their text; and whether one of them that is called for its own sake refuses. */
const phpHelper = (line) => (name) => ((f) => (f ? stopping(f.u.code.slice(f.from, Math.min(f.to, f.from + 2 * SIDE))) : null))(phpFn(line, name));
function phpCalls(x, line, seg, deep = 0) {
  const { u } = seg;
  const body = u.bare.indexOf("{", u.pair[seg.from] > 0 ? u.pair[seg.from] : seg.from);
  for (const m of u.bare.slice(seg.from, seg.to).matchAll(/[;{}]\s*(?:\$\w+\s*=\s*)?(?:\$this->|self::|static::|parent::)(\w+)\s*\(/g)) {
    const fn = enclosing(u, seg.from + m.index + 1, "{") === body ? phpFn(line, m[1]) : null;
    if (!fn || fn === seg || deep > 2) continue;
    const text = fn.u.code.slice(fn.from, fn.to);
    const helper = phpHelper(line);
    const held = heldBy(text, (t) => PHP.who.test(t));
    const own = turned(forks(fn.u, fn.from, fn.to), (t) => (PHP.who.test(t) || held(t)) && !/\bGate::/.test(t), PHP.not, (t) => PHP.hard.test(t) || [...t.matchAll(/\$this->(\w+)\s*\(/g)].some((h) => PHP.hard.test(helper(h[1]) ?? "")));
    if ((own.all && !onlyThere(text)) || phpRules(x, fn, text).some((r) => r.throws && r.says === false) || phpCalls(x, line, fn, deep + 1)) return m[1];
  }
  return null;
}

/** Whether a function of PHP that gives yes or no says no to a guest, whichever way it ends. */
const saysNo = (text, who) => ((all) => all.length > 0 && all.every((m) => guestIs(m[1], who, PHP.not) === false))([...text.matchAll(/(?:\breturn\b|=>)\s*([^;]{1,600});/g)]);
/** What an ability is called where only the action says it: `$this->authorize($post)`. */
const ABILITY = { index: "viewAny", show: "view", store: "create", edit: "update", destroy: "delete" };
/**
 * The rules an action asks: `Gate::authorize("edit", $row)`, `$this->authorize($row)`: [{ word, throws, says }]. `says`:
 * false (its function takes a user who is there, or says no to nobody), true (it takes a guest too), null (not found).
 */
function phpRules(x, seg, text) {
  return [...text.matchAll(/(\bGate::(\w+)|\$this->authorize\w*)\s*\(\s*(?:['"]([\w.:-]+)['"])?([^;]{0,300})/g)].slice(0, 20).map((m) => {
    const throws = !m[2] || /^(?:authorize|allowIf|denyIf)$/.test(m[2]);
    const inline = /^(?:allowIf|denyIf)$/.test(m[2] ?? "") ? /^\s*(?:static\s+)?(?:fn|function)\s*\(\s*([^,)]*)/.exec(m[4])?.[1] : undefined;
    return { word: m[1], throws, late: CHANGES.test(text.slice(0, m.index)), says: inline !== undefined ? takesGuests(inline) : guestRule(x, m[3] ?? ABILITY[seg.name] ?? seg.name ?? "", `${seg.params ?? ""} ${m[4]}`) };
  });
}
/** Laravel asks a rule about a guest only where its first parameter may be nobody. */
const takesGuests = (param) => /^\s*\?|\bnull\b/.test(param);
/**
 * Whether the project's rule of a name lets a guest in; null where another one does and this one was not found (Laravel
 * says no to a rule it does not know). `about`: where the model it is for may be named.
 */
function guestRule(x, ability, about) {
  x.rules ??= [...x.repo.files].filter(([p, text]) => p.endsWith(".php") && !TOOLING.test(p) && !COPY.test(p) && (/Policy\.php$/.test(p) || /\bGate::(?:define|before)\b/.test(text))).flatMap(([p]) => {
    const u = unit(x, p);
    const model = /(\w+)Policy\.php$/.exec(p)?.[1];
    return [
      ...(model ? [...fnsOf(u).values()].map((fn) => ({ name: fn.name, model, param: fn.params.split(",")[0], text: u.code.slice(fn.from, fn.to) })) : []),
      ...[...u.code.matchAll(/\bGate::(?:define\s*\(\s*['"]([\w.:-]+)['"]\s*,|before\s*\()\s*(?:static\s+)?(?:fn|function)\s*\(\s*([^,)]*)([^;]{0,600};)/g)].map((m) => ({ name: m[1] ?? "before", param: m[2], text: m[3] })),
    ].map((r) => ({ ...r, lets: takesGuests(r.param) && !saysNo(r.text, (t) => new RegExp(`\\${/\$\w+/.exec(r.param)?.[0] ?? "$user"}\\b`).test(t)) }));
  });
  const named = x.rules.filter((r) => (r.model ? r.name === ability.replace(/[-_](\w)/g, (_, c) => c.toUpperCase()) : r.name === ability));
  const sure = named.filter((r) => !r.model || new RegExp(`\\b${r.model}\\b`, "i").test(about));
  if (x.rules.some((r) => r.name === "before" && r.lets)) return null;
  return named.length ? (sure.length ? sure : named).some((r) => r.lets) : x.rules.some((r) => r.lets) ? null : false;
}

/**
 * What Laravel calls a middleware by, from its settings: Map(alias -> { n: its class, u }), the groups of them, and what
 * stands before every route.
 */
function laravelNames(x) {
  if (x.aliases) return x.aliases;
  const out = (x.aliases = { alias: new Map(), groups: new Map(), always: [] });
  for (const [p, text] of x.repo.files) {
    if (!/(?:^|\/)(?:bootstrap\/app|app\/Http\/Kernel)\.php$/.test(p) || text.length > 100_000) continue;
    const u = unit(x, p);
    const { code } = u;
    const put = (list, from, to) => list.push(...middlewareIn(code.slice(from, to)).map((n) => ({ n, u })));
    for (const m of code.matchAll(/['"]([\w.-]{1,60})['"]\s*=>\s*(\\?(?:\w+\\)*\w+)::class/g)) out.alias.set(m[1], { n: m[2], u });
    for (const m of code.matchAll(/->(append|prepend|use|web|api|appendToGroup|prependToGroup|group)\s*\(|\$(middleware|middlewareGroups)\s*=\s*\[/g)) {
      const args = argsIn(u, m.index + m[0].length - 1);
      const group = (name) => once(out.groups, name, () => []);
      if (m[2] === "middleware" || /pend$|^use$/.test(m[1] ?? "")) for (const a of args) put(out.always, ...a);
      else if (m[2]) for (const [a, z] of args) put(group(strIn(code.slice(a, z)) ?? ""), a + (/=>/.exec(code.slice(a, z))?.index ?? 0), z);
      else if (/^(?:web|api)$/.test(m[1])) for (const a of args) if (!/^\s*re(?:move|place)\s*:/.test(code.slice(...a))) put(group(m[1]), ...a);
      if (/[gG]roup$/.test(m[1] ?? "") && args.length > 1) put(group(strIn(code.slice(...args[0])) ?? ""), ...args[1]);
    }
  }
  return out;
}

/** The names in a list of middleware: 'auth:sanctum', EnsureAdmin::class. */
const middlewareIn = (text) => [...text.matchAll(/['"]([\w:.,|\\-]{2,120})['"]|(\\?(?:\w+\\)*\w+)::(?:class|using\s*\()/g)].map((m) => m[1] ?? m[2]);
/** What asks a library whether a signature is right. */
const SIGN_CHECK = /(?:->|::)\s*(?:verify|validate|isValid)\w*\s*\(|\bopenssl_verify\s*\(|\bsodium_crypto_sign_verify_detached\s*\(/i;
/** What a middleware is made of: { as: its full name, own: its class, line, fn: its `handle` }, the last three where it is the project's own. */
function laravelClass(x, base, u) {
  const as = laravelNames(x).alias.get(base) ?? { n: base, u };
  const own = /[A-Z]/.test(as.n) ? phpClass(x, as.n, as.u) : null;
  const line = phpLine(x, own);
  return { as, own, line, fn: phpFn(line, "handle") };
}
/** What one middleware does with a stranger's request, by its class, or by its name where that is not the project's own: { as, name, what, past, why, sign }. */
function laravelGuard(x, name, d, u) {
  const base = name.split(":")[0];
  const { fn } = laravelClass(x, base, u);
  const v = laravelWords(x, name, d, u);
  return fn ? withSign(x, { name: base.split("\\").at(-1), ...v }, fn, PHP.who) : v;
}
function laravelWords(x, name, d, u) {
  const base = name.split(":")[0];
  const { as, own, line, fn } = laravelClass(x, base, u);
  const made = own ? /\bextends\s+(\\?[\w\\]+)/.exec(line.at(-1).bare)?.[1] : null;
  const from = made ? (phpUses(line.at(-1)).get(made) ?? made) : own ? "" : (phpUses(as.u).get(as.n) ?? as.n);
  const byName = () => {
    if (/^can$|(?:^|\\)Authorize$/.test(base)) {
      const [ability, model] = name.slice(base.length + 1).split(",");
      return guestRule(x, ability ?? "", model ?? "") ? { as: "unread", name, what: "its rule takes a guest too" } : { as: "asks", name };
    }
    if (ASKING.test(from) || (!own && SIGNED_IN.test(name) && !/optional/i.test(name))) return { as: "asks", name };
    const short = as.n.split("\\").at(-1);
    // (what Laravel puts before every page keeps the session, and asks nobody)
    return !/^\\?Illuminate\\/.test(from) && GUARD.test(short) && !ONLY_NOTES.test(short) && !NO_GUARD.test(short) && !/guest|optional/i.test(short) ? { as: own ? "unread" : "asks", name, what: "its class was not read" } : { as: "nothing" };
  };
  if (!fn) return byName();
  const helper = phpHelper(line);
  const text = stopping(fn.u.code.slice(fn.from, fn.to));
  const s = shown(x, [fn], 1);
  // (`$request->header("X-Api-Key")`, `$this->mayEnter($request)`: what the helper reads)
  const key = /\b(?:header|cookie|query|input|bearerToken|server)\s*\([^()]{0,60}(?:auth|key|token|secret|signature)|hash_equals|\$(?:token|key|api_?key|secret)\b/i;
  // (`if (!$verifier->verify($request, $secret)) abort(403)`)
  const checked = speaksOfSign(x, [fn]) && signs(x, [fn], true).signed;
  const helps = new Map();
  const who = (t, deep = 0) => PHP.who.test(t) || key.test(t) || (checked && SIGN_CHECK.test(t)) || (deep < 2 && [...t.matchAll(/\$this->(\w+)\s*\(/g)].some((m) => once(helps, m[1], () => m[1] !== "handle" && who(helper(m[1]) ?? "", deep + 1))));
  // (`return parent::handle($request, $next);`: the framework's own asks)
  if (/\bparent::handle\s*\(/.test(text) && ASKING.test(from)) return /\$next\s*\(\s*\$/.test(text) ? { as: "unread", name, what: "" } : { as: "asks", name };
  const by = phpCalls(x, line, fn);
  if (!by && (!(turnsAway(s, text) || who(text)) || !(PHP.stops.test(text) || /\$this->\w+\(/.test(text)) || !/\$next\s*\(/.test(text))) return { as: "nothing", past: !s.refuses };
  // (`if (Auth::check()) return redirect('/home');`: only those who are signed in are sent away)
  const held = heldBy(text, who);
  const all = forks(fn.u, fn.from, fn.to);
  const stops = ending(PHP, helper);
  const says = turned(all, (t) => who(t) || held(t), PHP.not, stops);
  if (!by) {
    // (`if (in_array($request->ip(), $blocked)) abort(403);`: turned away for something else)
    const other = says.any ? null : all.find((f) => stops(f.yes) || stops(f.no));
    if (other) return { as: "unread", name, what: asShown(other.cond) };
    if (!says.any && !PHP.stops.test(text)) return { as: "nothing", past: !s.refuses };
    if (says.any && !says.all && !says.some) return { as: "nothing", past: true };
  }
  const why = onlyThere([text, ...[...text.matchAll(/\$this->(\w+)\s*\(/g)].map((m) => helper(m[1]) ?? "$x->unknown($x)")].join("\n"));
  if (why) return { as: "lets", name, past: true, why };
  // if ($request->is('login', 'public/*')) return $next($request);
  let hazy = !by && !says.all && says.some;
  const spare = /->(?:is|routeIs|isMethod|fullUrlIs|path|getPathInfo|method|getMethod|getRequestUri)\s*\(/;
  for (const f of all) {
    if (!/^\{?\s*return\s+\$next\s*\(/.test(f.yes) || who(f.cond) || held(f.cond)) continue;
    const one = /^\s*\$request->(is|isMethod)\s*\(([^()]*)\)\s*$/.exec(f.cond);
    const items = one ? stringsIn(one[2]) : null;
    if (!items) hazy ||= f.cond;
    else if (one[1] === "isMethod" ? items.some((i) => i.toUpperCase() === d.method) : items.some((i) => covers(`/${i.replace(/^\//, "")}`, d.way))) return { as: "lets", name, past: true };
  }
  return hazy || (spare.test(text) && !all.some((f) => /\$next\s*\(/.test(f.yes))) ? { as: "unread", name, what: hazy ? asShown(hazy) : "" } : { as: "asks", name };
}

/** A list of texts written out, `['store', 'update']`, or null when it is something else. */
const stringsIn = (text) => (/^\s*(?:\[\s*)?(?:['"][^'"$]*['"]\s*,?\s*)+\]?\s*$/.test(text) && text.length < 1000 ? [...text.matchAll(/['"]([^'"]*)['"]/g)].map((m) => m[1]) : null);
/**
 * What a controller, or what it is made from, puts in front of one of its functions: in its constructor, or in `static
 * function middleware()`: [{ n, u, some: it hangs on something that was not read }].
 */
function laravelOwn(line, action) {
  const out = [];
  const put = (u, names, limits, some = false) => {
    for (const [word, a, z] of limits) {
      const list = stringsIn(u.code.slice(a, z));
      if (!list) some = true;
      else if (list.includes(action) !== (word === "only")) return;
    }
    out.push(...middlewareIn(names).map((n) => ({ n, u, some })));
  };
  /** `only: [...]`, `['only' => [...]]`: [[word, from, to]]. */
  const limitsIn = (u, args) => args.flatMap(([a, z]) => (/^\s*\[/.test(u.bare.slice(a, z)) ? argsIn(u, u.bare.indexOf("[", a)) : [[a, z]])).map(([a, z]) => [/^\s*['"]?(only|except)['"]?\s*(?::|=>)/.exec(u.code.slice(a, z)), a, z]).filter(([m]) => m).map(([m, a, z]) => [m[1], a + m[0].length, z]);
  const trait = (u) => /^[ \t]*trait\s/m.test(u.bare);
  let [below, last] = [false, false];
  for (const u of line) {
    const ctor = last || (below && trait(u)) ? null : fnsOf(u).get("__construct");
    if (!ctor) continue;
    const body = u.bare.indexOf("{", u.pair[ctor.from]);
    for (const m of u.bare.slice(ctor.from, ctor.to).matchAll(/->middleware\s*\(/g)) {
      const open = ctor.from + m.index + m[0].length - 1;
      const args = argsIn(u, open);
      const limits = limitsIn(u, args.slice(1));
      let end = u.pair[open] + 1;
      for (let c; end > 0 && (c = /^\s*->\s*(only|except)\s*\(/.exec(u.bare.slice(end, end + 200))); end = u.pair[end + c[0].length - 1] + 1) limits.push([c[1], end + c[0].length, u.pair[end + c[0].length - 1]]);
      // (options kept under a name, or an `if` around it: whether it holds here is not known)
      const some = (args.length > 1 && !limits.length) || enclosing(u, open, "{") !== body;
      if (args.length) put(u, u.code.slice(...args[0]), limits, some);
    }
    [below, last] = [true, !/\bparent::__construct\b/.test(u.bare.slice(ctor.from, ctor.to))];
  }
  const fixed = phpFn(line, "middleware");
  if (!fixed || !/\bstatic\s+function\s+middleware\b/.test(fixed.u.bare)) return out;
  const { u } = fixed;
  let rest = u.code.slice(fixed.from, fixed.to);
  for (const m of u.bare.slice(fixed.from, fixed.to).matchAll(/\bnew\s+(?:\w+\\)*Middleware\s*\(/g)) {
    const open = fixed.from + m.index + m[0].length - 1;
    const args = argsIn(u, open);
    const limits = limitsIn(u, args);
    if (args.length) put(u, u.code.slice(...args[0]), limits, args.length > 1 && !limits.length);
    rest = rest.replace(u.code.slice(open, u.pair[open] + 1), "");
  }
  put(u, /\breturn\s*\[([\s\S]{0,2000}?)\]\s*;/.exec(rest)?.[1] ?? "", []);
  return out;
}

/** What `authorize()` of the request a function takes says of a guest: `destroy(DeletePostRequest $request)`: { who } or { unread }. */
function laravelRequest(x, fn) {
  for (const m of (fn?.params ?? "").matchAll(/(\\?[\w\\]*Request)\s+\$\w+/g)) {
    const own = phpFn(phpLine(x, phpClass(x, m[1], fn.u)), "authorize");
    const text = own ? own.u.code.slice(own.from, own.to) : "";
    const held = heldBy(text, (t) => PHP.who.test(t));
    if (own && saysNo(text, (t) => PHP.who.test(t) || held(t))) return { who: `${m[1]}'s own authorize()` };
    if (PHP.who.test(text.replace(/\b(?:Log::\w+|info|logger)\s*\([^;]*;/g, ""))) return { unread: `${m[1]}'s own authorize() decides who may come in, and it does not say no to every guest` };
  }
  return {};
}

/** The groups of a file of routes: [{ from, to, prefix, controller, names, without }]. */
function laravelScopes(u) {
  if (u.scopes) return u.scopes;
  const { bare, code } = u;
  u.scopes = [];
  for (const m of bare.matchAll(/(?:\bRoute::|->)group\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const to = u.pair[open];
    if (to < 0) continue;
    const inner = code.slice(open, Math.min(to, open + 2000)).search(/\bfunction\b|\bfn\b/);
    const head = code.slice(bare.lastIndexOf("Route::", m.index + 1), m.index) + code.slice(open, open + Math.min(1000, inner < 0 ? 300 : inner));
    u.scopes.push({ from: open, to, prefix: prefixIn(head), controller: /\bcontroller\s*\(\s*(\\?(?:\w+\\)*\w+)::class/.exec(head)?.[1], ...laravelMarks(head, u) });
  }
  return u.scopes;
}
const prefixIn = (head) => /prefix(?:\(|['"]\s*=>)\s*['"]([^'"]*)/.exec(head)?.[1] ?? "";

/** The files that load others, and what they load: `->group(base_path('routes/admin.php'))`, `require __DIR__.'/admin.php'`. */
function laravelLoads(x) {
  if (x.loads) return x.loads;
  x.loads = [];
  for (const [p, text] of x.repo.files) {
    if (!/(?:^|\/)(?:bootstrap\/app|\w*ServiceProvider|routes\/(?:[\w-]+\/){0,3}[\w-]+)\.php$/.test(p) || text.length > 1_500_000 || !/\.php['"]/.test(text) || TOOLING.test(p) || COPY.test(p)) continue;
    const u = unit(x, p);
    for (const m of u.code.matchAll(/\b(group|require(?:_once)?|include(?:_once)?|loadRoutesFrom|web|api)\b(\s*:)?[^;{}'"]{0,60}['"]([^'"\n]{1,200}\.php)['"]/g)) {
      const path = m[3].replace(/^(?:\.{0,2}\/)+/, "");
      const at = m.index + m[0].length;
      // (from `__DIR__` on, or from the top of the app)
      const root = p.replace(/(?:^|\/)(?:bootstrap|app|routes)\/.*$/, "");
      const here = /__DIR__/.test(m[0]) && !/\.\.\//.test(m[3]) ? p.replace(/[^/]*$/, "") : root && `${root}/`;
      if (/^(?:web|api)$/.test(m[1]) !== !!m[2] || !x.repo.files.has(here + path)) continue;
      const head = m[1] === "group" ? u.code.slice(Math.max(0, u.code.lastIndexOf("Route::", m.index)), at) : "";
      x.loads.push({ u, at: m.index, file: here + path, prefix: m[1] === "api" ? (/\bapiPrefix:\s*["']([^"']*)/.exec(u.code)?.[1] ?? "api") : prefixIn(head), ...laravelMarks(head, u), ...(m[2] ? { names: [{ n: m[1], u }] } : null) });
    }
  }
  return x.loads;
}
/** What stands around a whole file of routes: [{ prefix, names, without }], one for each place that loads it. */
function laravelAround(x, u, deep = 0) {
  const by = deep > 4 ? [] : laravelLoads(x).filter((l) => l.file === u.file && l.u !== u);
  const group = /(?:^|\/)routes\/(api|web)\.php$/.exec(u.file)?.[1];
  if (!by.length) return [{ prefix: group === "api" ? "api" : "", names: group ? [{ n: group, u }] : [], without: [] }];
  return by.slice(0, 4).flatMap((l) => laravelAround(x, l.u, deep + 1).map((up) => {
    // (a provider and bootstrap/app.php are no files of routes: nothing stands around them)
    const on = [/(?:^|\/)routes\//.test(l.u.file) ? up : { prefix: "", names: [], without: [] }, ...laravelScopes(l.u).filter((s) => s.from < l.at && s.to > l.at && !l.u.bare.slice(s.from, l.at).match(/^\(\s*(?:base_path\s*\(\s*|__DIR__\s*\.\s*)?$/)), l];
    return { prefix: on.map((s) => s.prefix).join("/"), names: on.flatMap((s) => s.names), without: on.flatMap((s) => s.without) };
  })).slice(0, 4);
}

export function laravel(x, u, add) {
  const { bare, code } = u;
  if (!x.loads) for (const { file, u: w } of laravelLoads(x)) {
    // (a file of routes in a folder of its own is read when another one loads it)
    if (!/(?:^|\/)routes\/\w+\.php$/.test(file) && /\bRoute::/.test(x.repo.files.get(file)) && w.file !== file) once((x.loaded ??= new Map()), file, () => laravel(x, unit(x, file), add) ?? true);
    // Laravel's own health route
    const health = x.health ? null : /\bhealth:\s*["']([^"']+)/.exec(w.code);
    if (health) add({ way: joined("", (x.health = health[1])), method: "GET", segs: [segOf(w, health.index, health.index + health[0].length)], guards: [], u: w });
  }
  const around = laravelAround(x, u);
  const { always, groups, alias } = laravelNames(x);
  /** What a middleware is, whichever way it is written: `auth`, or `Authenticate::class`. */
  const keyOf = (n) => (alias.get(n.split(":")[0])?.n ?? n.split(":")[0]).split("\\").at(-1);
  for (const m of code.matchAll(/(?:\bRoute::|->)(get|post|put|patch|delete|any|match|resource|apiResource|singleton)\s*\(\s*(?:\[([^\]\n]{1,100})\]\s*,\s*)?['"]([^'"\n]*)['"]\s*,/g)) {
    if ((m[1] === "match") !== !!m[2]) continue;
    const open = bare.indexOf("(", m.index);
    const args = argsIn(u, open);
    if (args.length < (m[2] ? 3 : 2)) continue;
    const act = args[m[2] ? 2 : 1];
    const what = code.slice(...act);
    const inside = laravelScopes(u).filter((s) => s.from < m.index && s.to > m.index);
    const near = inside.findLast((s) => s.controller)?.controller;
    const c = /(\\?(?:\w+\\)*[A-Z]\w*)::class\s*(?:,\s*['"](\w+)['"])?|['"](\\?(?:\w+\\)*[A-Z]\w*)@(\w+)['"]/.exec(what) ?? (near && /^\s*['"](\w+)['"]\s*$/.test(what) ? [null, near, /(\w+)/.exec(what)[1]] : null);
    const line = phpLine(x, c ? phpClass(x, c[1] ?? c[3], u) : null);
    const fn = c?.[2] ?? c?.[4] ?? "__invoke";
    const end = u.pair[open] + 1;
    const stop = bare.indexOf(";", end);
    const tail = code.slice(end, Math.min(stop < 0 ? bare.length : stop, end + 600));
    const start = bare.lastIndexOf("Route::", m.index + 1);
    const marks = [...inside, laravelMarks(code.slice(start, m.index + 2), u), laravelMarks(tail, u)];
    const limits = ["only", "except"].map((word) => [word, new RegExp(`->${word}\\s*\\(([^()]*)\\)`).exec(tail)?.[1]]);
    const has = (n) => phpFn(line, n) && limits.every(([word, list]) => list === undefined || new RegExp(`\\b${n}\\b`).test(list) === (word === "only"));
    const verbs = m[2] ? [...m[2].matchAll(/\w+/g)].map((v) => v[0].toUpperCase()) : [m[1] === "any" ? null : m[1].toUpperCase()];
    const actions = /esource$|^singleton$/.test(m[1])
      ? [["GET", "index", ""], ["GET", "show", "/:id"], ["POST", "store", ""], ["PUT", "update", "/:id"], ["DELETE", "destroy", "/:id"], ...(m[1] === "resource" ? [["GET", "create", "/create"], ["GET", "edit", "/:id/edit"]] : [])].filter(([, n]) => has(n)).map(([verb, name, more]) => ({ verb, name, more, seg: phpFn(line, name) }))
      : verbs.map((verb) => ({ verb, name: fn, more: "", seg: phpFn(line, fn) ?? segOf(u, ...act, { at: m.index }) }));
    for (const up of around) for (const r of actions) {
      const way = `${joined(joined(up.prefix, inside.map((s) => s.prefix).join("/")), m[3].replace(/\{(\w+)(?::\w+)?\??\}/g, ":$1"))}${r.more}`;
      const d = { way, method: r.verb };
      const front = { who: null };
      const all = [up, ...marks];
      const taken = all.flatMap((s) => s.without).filter((t) => !t.only || t.only.includes(r.name)).map((t) => keyOf(t.n));
      const names = [...all.flatMap((s) => s.names).filter((g) => !g.only || g.only.includes(r.name)), ...laravelOwn(line, r.name)].flatMap((g) => groups.get(g.n) ?? [g]).filter((g) => !taken.includes(keyOf(g.n)));
      for (const { n, u: by, some } of [...always, ...names]) {
        const v = remembered(x, `php:${n}:${by.file}`, d, () => laravelGuard(x, n, d, by));
        tell(front, some && v.as === "asks" ? { ...v, as: "unread", what: "whether it holds for this one hangs on something else" } : v);
        if (/^throttle/i.test(n)) front.limit = true;
      }
      const asked = front.who ? {} : laravelRequest(x, r.seg);
      front.who ??= asked.who ?? null;
      const says = front.who ? {} : textSays(x, r.seg, { helper: phpHelper(line), calls: () => phpCalls(x, line, r.seg), rules: (text) => phpRules(x, r.seg, text) });
      putDoor(add, { ...d, segs: [r.seg], u: r.seg.u }, front, asked.unread && !says.front?.who ? { ...says, only: segOf(r.seg.u, r.seg.from, r.seg.from), front: { unread: "", ...says.front }, unread: asked.unread } : says);
    }
  }
}

/** The middleware a piece of a routes file names: `->middleware(['auth', X::class])->withoutMiddleware('verified')`. */
function laravelMarks(text, u) {
  const names = [];
  const without = [];
  for (const m of text.matchAll(/(without)?[mM]iddleware(For)?\s*(?:\(|['"]\s*=>)\s*((?:[^()[\]]|\[[^\]]{0,1000}\]|\([^()]{0,300}\)){1,1200}?)(?=\)|,\s*['"]\w+['"]\s*=>|\]|$)/g)) {
    // (`->middlewareFor(['store', 'update'], 'auth')`: for these only)
    const only = m[2] ? /^\s*(?:\[[^\]]*\]|['"][^'"]*['"])\s*,/.exec(m[3])?.[0] : undefined;
    (m[1] ? without : names).push(...middlewareIn(m[3].slice(only?.length ?? 0)).map((n) => ({ n, u, ...(only ? { only: stringsIn(only.replace(/,\s*$/, "")) ?? [] } : null) })));
  }
  for (const m of text.matchAll(/->can\s*\(\s*['"]([\w.-]+)['"]\s*(?:,\s*['"]?([\w\\]+))?/g)) names.push({ n: `can:${m[1]},${m[2] ?? ""}`, u });
  return { names, without };
}

// Rails

/** A symbol list in Ruby: `[:index, :show]`, `%i[index show]`, `:index`; null when it is something else. */
const symbols = (t) => (/^\s*(?:%[iIwW]\s*[[({][\w\s!?]*[\])}]|\[[\s:"'\w,!?]*\]|:\w+)\s*$/.test(t) ? [...t.replace(/^\s*%[iIwW]/, "").matchAll(/\w+[!?]?/g)].map((m) => m[0]) : null);
/** The value of an option of a Ruby call: `only: [:index]`, or undefined. */
const option = (t, name) => new RegExp(`(?:\\b${name}:|:${name}\\s*=>)\\s*(%[iIwW]\\s*[[({][^\\])}]*[\\])}]|\\[[^\\]]*\\]|->\\s*(?:\\([^)]*\\)\\s*)?\\{[^}]*\\}|:?[\\w.!?]+)`).exec(t)?.[1];
/** What says who is asking in Ruby, and what turns them away. */
const RUBY_WHO = /\bsession\b|\bcurrent_\w+|\bCurrent\.|sign|log(?:ged)?_?in|token|authenticat|authoriz|cookies|\badmin|headers|warden|\bjwt\b|\bJWT\b|@\w*user\b|@\w*account\b|api_?key/i;
/** A condition of the place the app runs in, and not of who asks. */
const PLACE = /devise_controller|\bRails\.env|production/;

const snake = (name) => name.split("::").filter(Boolean).map((s) => kebab(s).toLowerCase().replace(/-/g, "_")).join("/");
/** The file of a Ruby class, by its name, wherever it is kept. */
const rubyFile = (x, name) => once((x.rubyFiles ??= new Map()), name, () => ((p) => (p ? unit(x, p) : null))([...x.repo.files.keys()].find((p) => `/${p}`.endsWith(`/${snake(name)}.rb`) && !TOOLING.test(p) && !COPY.test(p))));

/** A controller, the ones above it and what they include, the nearest first: [unit]. */
const rubyLine = (x, file) => once((x.rubyLines ??= new Map()), file, () => {
  const out = [];
  const add = (u) => !out.includes(u) && out.length < 14 && out.push(u);
  for (let f = file, n = 0; f && n < 5; n++) {
    const u = unit(x, f);
    add(u);
    for (const m of u.code.matchAll(/^[ \t]*include[ \t]+([\w:]+)/gm)) {
      const got = [...x.concerns].find(([p]) => p.endsWith(`/${snake(m[1])}.rb`));
      if (got) add(unit(x, got[0]));
    }
    const up = /class\s+[\w:]+\s*<\s*(?:::)?([\w:]+)Controller/.exec(u.code)?.[1];
    const path = up ? snake(up) : null;
    // (a parent named without its folder is looked for beside the controller first)
    const dir = /app\/controllers\/(.+)\/[^/]+$/.exec(f)?.[1];
    const next = path ? ((dir && x.ruby.get(`${dir}/${path}`)) ?? x.ruby.get(path)) : null;
    f = next === f ? null : next;
  }
  return out;
});

/** A method written in a Ruby file: { at, from: after its name, to }, or null. */
function rubyDef(u, name) {
  if (!u.rubyDefs) {
    u.rubyDefs = new Map();
    for (const m of u.bare.matchAll(/^([ \t]*)def[ \t]+(?:self\.)?(\w+[!?]?)/gm)) if (!u.rubyDefs.has(m[2])) u.rubyDefs.set(m[2], m);
  }
  const m = u.rubyDefs.get(name);
  if (!m) return null;
  const from = m.index + m[0].length;
  const first = /^[^\n]{0,400}/.exec(u.bare.slice(from, from + 400))[0];
  // (`def ping = head(:ok)` and `def ping; head :ok; end` end on their own line)
  if (/;\s*end\s*$|^\s*(?:\([^()]*\)\s*)?=\s/.test(first)) return { at: m.index, from, to: from + first.length };
  const end = new RegExp(`^${m[1]}end\\b`, "m").exec(u.bare.slice(from));
  return { at: m.index, from, to: end ? from + end.index : u.code.length };
}

/** A Ruby method by its name, in these files: its text without its parameters, line by line, or null. */
const rubyText = (ancestry, name) => once((ancestry.texts ??= new Map()), name, () => {
  for (const u of ancestry) {
    const def = rubyDef(u, name);
    if (!def) continue;
    const text = u.code.slice(def.from, Math.min(def.to, def.from + 20_000)).replace(/^\s*\([^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)/, "").replace(/^\s*=\s/, "");
    return text.trim().includes("\n") ? text : text.replace(/^\s*;|;\s*end\s*$/g, "").replace(/;\s*/g, "\n").trim();
  }
  return null;
});
/** The same with the text of the methods it calls. */
const rubyMethod = (ancestry, name, deep = 0) => once((ancestry.whole ??= new Map()), `${name}:${deep}`, () => {
  let text = rubyText(ancestry, name);
  if (text === null) return null;
  if (deep < 2) for (const m of namesIn(text).slice(0, 30)) if (m !== name) text += `\n${rubyMethod(ancestry, m, deep + 1) ?? ""}`;
  return text.slice(0, 20_000);
});
const namesIn = (text) => [...new Set([...text.matchAll(/(?<![\w.:@"'/])([a-z_]\w*[!?]?)/g)].map((m) => m[1]))];

/** Whether a name put before an action turns a stranger away: true, false, or the condition it hangs on. `stops`: what ends it there. */
const rubyGuard = (ancestry, name, stops = RUBY_STOPS, deep = 0) => once((ancestry.guards ??= new Map()), `${name}:${stops === RUBY_STOPS}`, () => {
  const text = rubyText(ancestry, name);
  if (text !== null) return deep < 5 && rubySays(ancestry, text, name, stops, deep);
  if (stops !== RUBY_STOPS) return /^(?:authenticate|require|ensure|authorize|verify)_\w+!$/.test(name);
  return (GUARD.test(name) || /authoriz|authenticat/i.test(name)) && !ONLY_NOTES.test(name) && !/^(?:set|load|find|assign|store|track|log|remember|touch|refresh)_|authenticity|csrf/.test(name);
});
/** Whether a piece of Ruby turns a guest away: true, false, or the condition it hangs on. */
function rubySays(ancestry, text, name, stops, deep = 0) {
  const all = forks({ file: "", code: text }, 0, text.length);
  const says = (t) => RUBY_WHO.test(t) || namesIn(t).some((m) => m !== name && RUBY_WHO.test(rubyMethod(ancestry, m, 1) ?? ""));
  const held = heldBy(text, says);
  const known = (t) => says(t) || held(t);
  const ends = (t) => stops.test(t) || namesIn(t).some((m) => m !== name && stops.test(rubyMethod(ancestry, m, 1) ?? ""));
  const leaves = (t) => /\breturn\b/.test(t) && !ends(t);
  const own = turned(all, known, RUBY.not, ends, leaves);
  if (own.all) return onlyThere(text) || true;
  let some = own.some;
  // `require_member` on a line of its own, and `require_member if params[:x]`
  for (const { call, top, cond, at } of rubyCalls(text)) {
    const got = call === name || (cond && known(cond)) || (rubyText(ancestry, call) === null && !/^(?:require|ensure|authorize|verify)_\w+|^authenticate_\w+!$/.test(call)) ? false : rubyGuard(ancestry, call, stops, deep + 1);
    const left = got ? leftBefore(all, at, known, RUBY.not, leaves) : null;
    if (left === true) continue;
    if (got === true && top && !cond && !left) return true;
    if (got) some ??= cond ?? left ?? (got === true ? "an if around it" : got);
  }
  if (some) return some;
  // (`redirect_to "/list" if @page.nil?`: sent away for something else)
  if (own.any || !(says(text) || RUBY_WHO.test(name)) || !stops.test(text) || all.some((f) => ends(f.yes) || ends(f.no))) return false;
  const left = leftBefore(all, text.length + 1, known, RUBY.not, leaves);
  return left === true ? false : (left ?? true);
}
/** The methods a piece of Ruby calls for their own sake: [{ call, at, top: every time, cond: what stands behind its `if`, back }]. */
function rubyCalls(text) {
  const lines = [...text.matchAll(/^([ \t]*)(?:(return[ \t]+unless)[ \t]+)?([a-z_]\w*[!?]?)(?=[ \t(]|$)(?!\s*(?:[-+|&*]?=(?!=)|[.&]))([^\n]*)$/gm)];
  let least = Infinity;
  for (const m of text.matchAll(/^([ \t]*)\S/gm)) least = Math.min(least, m[1].length || Infinity);
  return lines.filter((m) => !/^(?:if|unless|else|elsif|end|return|do|def|case|when|begin|rescue|ensure|raise|render|head|redirect_to|respond_to)$/.test(m[3])).slice(0, 60).map((m) => ({ call: m[3], at: m.index, top: m[1].length <= least || least === Infinity, cond: /[ \t](?:if|unless)[ \t]+(.+)$/.exec(m[4])?.[1] ?? null, back: !!m[2] || /[ \t](?:or|and)[ \t]+return\b/.test(m[4]) }));
}

/** Whether a question a Ruby method answers is a no for a guest: true, false (a yes), or null. `who`: what knows who asks. */
function rubyNo(text, who) {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(?:end|#.*)$/.test(l));
  const held = heldBy(text, who);
  const all = [...lines.slice(-1), ...lines.filter((l) => /^return\b/.test(l))].map((l) => /^return\b(.*?)(?:\s(?:if|unless)\s.*)?$/.exec(l)?.[1] ?? l).map((l) => guestIs(l, (t) => who(t) || held(t), RUBY.not));
  return all.length && all.every((is) => is === false) ? true : all.length === 1 && all[0] === true ? false : null;
}
/** What the project's own rules say of a guest who asks for an action: false (turned away), true (let in) or null. */
function rubyRule(x, ability, model) {
  const user = (t) => /\b@?(?:current_)?user\b/.test(t);
  // CanCan: what anybody `can` do, whoever they are
  const u = rubyFile(x, "Ability");
  const def = u && rubyDef(u, "initialize");
  if (def) {
    const text = u.code.slice(def.from, def.to);
    const all = forks(u, def.from, def.to);
    const names = { index: "read", show: "read", new: "create", edit: "update" };
    let says = false;
    for (const m of text.matchAll(/^[ \t]*can[ \t(]+(\[[^\]\n]*\]|:\w+)\s*,\s*([^\n]*)/gm)) {
      const on = [...m[1].matchAll(/\w+/g)].map((n) => n[0]);
      if (!on.some((n) => n === "manage" || n === ability || n === names[ability]) || !(/:all\b/.test(m[2]) || !model || new RegExp(`\\b${model}\\b`).test(m[2]))) continue;
      const at = m.index;
      // (whether a guest gets as far as this line)
      const there = all.map((f) => {
        const is = guestIs(f.cond, user, /\.nil\?|\.blank\?|new_record\?|==\s*nil/);
        const back = f.at !== at;
        if (f.at > at || (f.at === f.mid ? back && !/^\s*return\b/.test(f.yes || f.no) : f.end < at)) return true;
        return is === null ? null : is === (f.at === f.mid ? !f.yes === back : f.at < at && at < f.mid !== !!f.turned);
      });
      if (there.includes(false)) continue;
      if (there.includes(null) || user(m[2].replace(/\s(?:if|unless)\s.*/, ""))) says = null;
      else return true;
    }
    return says;
  }
  // Pundit
  const own = model ? rubyFile(x, `${model}Policy`) : null;
  const text = own ? rubyText([own, rubyFile(x, "ApplicationPolicy")].filter(Boolean), `${ability}?`) : null;
  const no = text === null ? null : rubyNo(text, user);
  return no === null ? null : !no;
}

/** The lines of a controller's class that put something in front of its actions, or take it away: [[name, the rest, the `if` around it]]. */
function railsMarks(u) {
  const out = [];
  for (const m of u.bare.matchAll(/^[ \t]*(prepend_before_action|append_before_action|before_action|before_filter|skip_before_action|skip_before_filter|load_and_authorize_resource|authorize_resource|http_basic_authenticate_with|allow_unauthenticated_access|require_unauthenticated_access|skip_authentication|authenticate_\w+!?|doorkeeper_for)\b/gm)) {
    const around = inMethod(u, m.index);
    if (around === true) continue;
    let to = m.index;
    for (;;) {
      to = u.bare.indexOf("\n", to + 1);
      if (to < 0) to = u.bare.length;
      const now = u.bare.slice(m.index, to).trimEnd();
      if (to >= u.bare.length || to - m.index > 1500 || !(/[,([{|]$/.test(now) || /^\s*(?:only|except|if|unless):/.test(u.bare.slice(to, to + 60)))) break;
    }
    // (a block over more lines: to its end)
    if (/\bdo\s*(?:\|[^|\n]*\|)?\s*$/.test(u.bare.slice(m.index, to))) {
      const end = new RegExp(`\\n${/^[ \t]*/.exec(m[0])[0]}end\\b`).exec(u.bare.slice(to, to + 4000));
      if (end) to += end.index;
    } else for (let k = m.index; k < to; k++) if (u.bare[k] === "{" && u.pair[k] > to) to = u.pair[k] + 1;
    const text = u.code.slice(m.index + m[0].length, to);
    // (`def allow_guests(**options)` that hands them on: said where it is called)
    if (!/\*\*\w/.test(text)) out.push([m[1], text, around]);
  }
  return out;
}

/** Whether a line of Ruby stands inside a method; or the `if` of the class it stands in; null for a line of the class itself. */
function inMethod(u, at) {
  const deep = (from) => /^[ \t]*/.exec(u.bare.slice(from, from + 200))[0].length;
  let own = deep(at);
  let around = null;
  for (let i = at, n = 0; i > 0 && n < 200; n++) {
    i = u.bare.lastIndexOf("\n", i - 2) + 1;
    const line = u.bare.slice(i, i + 200);
    if (!/^[ \t]*\S/.test(line) || deep(i) >= own) {
      if (i === 0) return around;
      continue;
    }
    if (/^[ \t]*def\b/.test(line)) return true;
    if (/^[ \t]*(?:class|module|included)\b/.test(line)) return around;
    if (/^[ \t]*(?:if|unless)\b/.test(line)) [around, own] = [u.code.slice(i, i + 80).split("\n")[0].trim(), deep(i)];
  }
  return around;
}

/** Somebody who is signed in, and not a header. */
const RUBY_PERSON = /\bsession\b|\bcurrent_\w+|\bCurrent\.|signed_in|\bwarden\b|\bcookies\b/;
/** What stands before one action of a controller: { who, some, unread, why, signature }. */
function railsFront(x, file, action) {
  const ancestry = rubyLine(x, file);
  const model = snake(/([^/]+)_controller\.rb$/.exec(file)?.[1] ?? "").replace(/ies$/, "y").replace(/(ss|x|ch|sh)es$/, "$1").replace(/([^s])s$/, "$1").replace(/(?:^|_)(\w)/g, (_, c) => c.toUpperCase());
  const on = new Map();
  // from the controller at the top down: what one adds the next may take away
  for (const u of [...ancestry].reverse()) {
    for (const [kind, text, around] of (u.railsMarks ??= railsMarks(u))) {
      const skips = /^(?:skip_|allow_)/.test(kind);
      const has = (t) => (t === undefined ? null : (symbols(t)?.includes(action) ?? "?"));
      const only = has(option(text, "only"));
      const except = has(option(text, "except"));
      if (only === false || except === true) continue;
      // before_action { redirect_to login_path unless current_user }
      const block = /^\s*\(?\s*(?:->\s*(?:\([^)]*\)\s*)?|(?:\([^)]*\)|(?:only|except):[^{\n]*?)?\s*)(?:\{|do\b)\s*(?:\|[^|]*\|)?([\s\S]*)/.exec(text)?.[1];
      const cond = option(text, "if") ?? option(text, "unless") ?? (block ? null : /[^\n]\s(?:if|unless)\s+(\S[^\n]*)$/.exec(text)?.[1]) ?? around;
      const hazy = only === "?" || except === "?" ? "only:" : cond && !PLACE.test(cond) ? cond : null;
      const names = /^(?:allow_unauth|skip_auth)/.test(kind) ? ["require_authentication", "authenticate_user!", "authenticate"] : block ? [] : [...text.replace(/\b(?:only|except|if|unless|raise|prepend|with):[\s\S]*$/, "").matchAll(/:(\w+[!?]?)/g)].map((n) => n[1]);
      if (skips) for (const n of names) hazy ? on.has(n) && on.set(n, { hazy }) : on.delete(n);
      else if (/^(?:load_and|authorize_res)/.test(kind)) {
        const guest = rubyRule(x, action, /^\s*:(\w)(\w*)/.exec(text)?.slice(1).reduce((a, b) => a.toUpperCase() + b) ?? model);
        on.set(kind, { is: guest === false, hazy: hazy ?? (guest ? "the project's own rules let a guest in" : guest === null ? "the project's own rules were not read" : null) });
      } else if (/^(?:http_basic|authenticate_|doorkeeper)/.test(kind)) on.set(kind, { is: rubyGuard(ancestry, kind), hazy });
      else if (block) on.set(`${kind} {`, { is: rubySays(ancestry, block.replace(/(?:\}|\bend\b)[^}\n]*$/, "").replace(/^[ \t]*;?|[ \t;]+$/g, "").replace(/;\s*/g, "\n"), "", RUBY_STOPS), hazy });
      else for (const n of names) on.set(n, { is: rubyGuard(ancestry, n), hazy });
    }
  }
  const out = { who: null };
  for (const [name, { is, hazy }] of on) {
    const short = name.replace(/ \{$/, "");
    const at = is === true || is === false ? ancestry.map((u) => [u, rubyDef(u, name)]).find(([, def]) => def) : null;
    // (`head :unauthorized unless secure_compare(ours, theirs)`: a signature, and what becomes of it)
    const v = at ? withSign(x, { as: is ? "asks" : "nothing" }, segOf(at[0], at[1].from, at[1].to), RUBY_PERSON) : {};
    if (v.why) {
      out.some ??= short;
      noted(out, v, short);
      continue;
    }
    if (is === false && !/^(?:load_and|authorize_res)/.test(name)) continue;
    if (v.sign && !hazy) out.signature = true;
    if (is === true && !hazy) out.who ??= short;
    else {
      out.some ??= short;
      if (is === HIS_WORD) noted(out, { why: is }, short);
      else out.unread ??= asShown(hazy ?? is);
    }
  }
  return { ...out, line: ancestry, model };
}

/** What `constraints(...)` around a part of the routes asks of a guest: { who } or { some, unread }, or {} where it is about the address. */
function railsAsked(x, text) {
  const block = /^\s*\(?\s*(?:lambda|proc|->)\s*(?:\([^)]*\)|\w+)?\s*(?:\{|do\b)\s*(?:\|[^|]*\|)?([^\n]*?)\}?\s*\)?\s*do\b/.exec(text)?.[1];
  const name = block ? null : /^\s*\(?\s*((?:::)?[A-Z][\w:]*)/.exec(text)?.[1];
  if (!block && !name) return {};
  const u = name ? rubyFile(x, name) : null;
  const rule = block ?? (u ? rubyText([u], "matches?") : null);
  return rule && rubyNo(rule, (t) => RUBY_WHO.test(t)) ? { who: "constraints" } : { some: "constraints", unread: "its rule was not read" };
}

export function rails(x, u, add) {
  const stack = [];
  const lines = u.code.split("\n");
  const controllers = x.ruby;
  const emit = (way, verb, ctrl, action) => {
    const ns = stack.filter((s) => s.module).map((s) => s.module).join("/");
    const file = controllers.get(`${ns ? `${ns}/` : ""}${ctrl}`) ?? controllers.get(ctrl);
    if (!file) return;
    const c = unit(x, file);
    const def = rubyDef(c, action);
    if (!def) return;
    const { line: ancestry, model, ...front } = railsFront(x, file, action);
    const seg = segOf(c, def.at, def.to, { at: def.at });
    // (devise: `authenticate :user do` around the routes; and `constraints(StaffOnly.new) do`)
    for (const s of stack) for (const k of ["who", "some", "unread"]) front[k] ??= s[k] ?? null;
    // (`require_admin` on a line of its own in the action: a redirect there ends nothing, an error does)
    const calls = () => {
      const text = c.code.slice(def.from, def.to);
      for (const { call, top, cond, back } of rubyCalls(text)) {
        const ends = back || /^[ \t]*return[ \t]+if[ \t]+performed\?/m.test(text);
        const own = rubyText(ancestry, call);
        if (!top || cond || (own === null && !/^(?:authenticate|require|ensure|authorize|verify)_\w+!$/.test(call) && !(ends && GUARD.test(call)))) continue;
        if (rubyGuard(ancestry, call, ends && (!back || own === null || /\b(?:false|nil)\b|\band\b/.test(own + text)) ? undefined : RUBY.hard) === true) return call;
      }
      return null;
    };
    const rules = (text) => [...text.matchAll(/^[ \t]*(authorize!?)(?![\w.])[ \t(]*(?::(\w+)\s*,\s*)?(?:::)?([A-Z]\w*)?([^\n]*)/gm)].slice(0, 5).map((m) => ({ word: m[1], throws: true, late: CHANGES.test(text.slice(0, m.index)), says: rubyRule(x, m[2] ?? /:(\w+)\?/.exec(m[4])?.[1] ?? action, m[3] ?? model) }));
    const says = front.who ? {} : textSays(x, seg, { helper: (name) => rubyMethod(ancestry, name), calls, rules });
    putDoor(add, { way, method: verb, segs: [seg], u: c }, front, says);
  };
  // (`resource :settings` is served by SettingsController)
  const plural = (s) => (/[^aeiou]y$/.test(s) ? `${s.slice(0, -1)}ies` : /(?:ss|x|ch|sh|status|alias|bus)$/.test(s) ? `${s}es` : /s$/.test(s) ? s : `${s}s`);
  let next = 0;
  for (const raw of lines) {
    const l = raw.trim();
    const at = next;
    next += raw.length + 1;
    const base = () => {
      const p = stack.map((s) => s.path).filter(Boolean).join("/");
      return stack.at(-1)?.all ? p.replace(/\/:\w+$/, "") : p;
    };
    let m;
    if (/^end\b/.test(l)) {
      stack.pop();
      continue;
    }
    const opens = /\bdo\b(?:\s*\|[^|]*\|)?\s*$/.test(l);
    const ctrlOf = () => stack.filter((s) => s.ctrl).at(-1)?.ctrl;
    if ((m = /^(?:namespace)\s+:?["']?([\w/]+)/.exec(l))) stack.push({ path: m[1], module: m[1] });
    else if ((m = /^scope\b(.*)/.exec(l))) stack.push({ path: /^\s*\(?["'](\/?[\w/:-]+)["']|path:\s*["'](\/?[\w/:-]+)["']/.exec(m[1])?.slice(1).find(Boolean) ?? "", module: /module:\s*:?["']?(\w+)/.exec(m[1])?.[1] });
    else if ((m = /^devise_for\s+:(\w+)(.*)/.exec(l))) {
      const model = x.repo.files.get([...x.repo.files.keys()].find((p) => p.endsWith(`app/models/${m[1].replace(/ies$/, "y").replace(/s$/, "")}.rb`))) ?? "";
      const has = (name) => new RegExp(`:${name}\\b`).test(model) && !new RegExp(`skip:[^\\n]*${{ registerable: "registrations", recoverable: "passwords", confirmable: "confirmations" }[name]}`).test(m[2]);
      const root = joined(base(), /\bpath:\s*["']([^"']*)/.exec(m[2])?.[1] ?? m[1]);
      const list = /skip:\s*:all\b/.test(m[2]) ? [] : [["GET", "/sign_in"], ["POST", "/sign_in"], ["DELETE", "/sign_out"], ...(has("registerable") ? [["GET", "/sign_up"], ["POST", ""], ["GET", "/edit", 1], ["PATCH", "", 1], ["DELETE", "", 1]] : []), ...(has("recoverable") ? [["GET", "/password/new"], ["GET", "/password/edit"], ["POST", "/password"], ["PATCH", "/password"]] : []), ...(has("confirmable") ? [["GET", "/confirmation"], ["GET", "/confirmation/new"], ["POST", "/confirmation"]] : [])];
      for (const [method, way, own] of list) add({ way: joined(root, way), method, segs: [segOf(u, at, at + raw.length)], u, only: segOf(u, at, at), front: { who: own ? "Devise's own sign-in" : null } });
    } else if ((m = /^authenticated?\s*\(?\s*:?(\w+)?/.exec(l)) && opens) stack.push({ who: "authenticate" });
    else if ((m = /^constraints\b(.*)/.exec(l)) && opens) stack.push(railsAsked(x, m[1]));
    else if ((m = /^(resources?)\s+((?::\w+\s*,\s*)*:\w+)(.*)/.exec(l))) {
      const only = /only:\s*(?:%i)?\[?([^\]\n]*)/.exec(m[3])?.[1];
      const except = /except:\s*(?:%i)?\[?([^\]\n]*)/.exec(m[3])?.[1];
      const one = m[1] === "resource";
      const names = [...m[2].matchAll(/\w+/g)].map((n) => n[0]);
      const ctrl = (n) => /controller:\s*:?["']?([\w/]+)/.exec(m[3])?.[1] ?? (one ? plural(n) : n);
      const path = (n) => /\bpath:\s*["']([^"']*)["']/.exec(m[3])?.[1] ?? n;
      const id = one ? "" : "/:id";
      for (const n of names) for (const [verb, action, more] of [["GET", "index", ""], ["GET", "show", id], ["POST", "create", ""], ["PATCH", "update", id], ["DELETE", "destroy", id], ["GET", "new", "/new"], ["GET", "edit", `${id}/edit`]]) if (!(one && action === "index") && (!only || new RegExp(`\\b${action}\\b`).test(only)) && !(except && new RegExp(`\\b${action}\\b`).test(except))) emit(joined(base(), path(n) + more), verb, ctrl(n), action);
      if (opens) stack.push({ path: one ? path(names[0]) : `${path(names[0])}/:${names[0].replace(/s$/, "")}_id`, ctrl: ctrl(names[0]) });
    } else if (/^collection\b/.test(l) && opens) stack.push({ all: true });
    else if ((m = /^root\b.*?["']([\w/]+)#(\w+)["']/.exec(l))) emit(joined(base(), ""), "GET", m[1], m[2]);
    else if ((m = /^(get|post|put|patch|delete|match)\s*\(?\s*["':]([\w/:.*-]+)["']?(.*)/.exec(l))) {
      const to = /["']([\w/]+)#(\w+)["']/.exec(m[3]);
      const ctrl = to?.[1] ?? /controller:\s*:?["']?([\w/]+)/.exec(m[3])?.[1] ?? ctrlOf();
      const verbs = m[1] !== "match" ? [m[1].toUpperCase()] : [...(/via:\s*(\[[^\]]*\]|:\w+)/.exec(m[3])?.[1] ?? "").matchAll(/\w+/g)].map((v) => (v[0] === "all" ? null : v[0].toUpperCase()));
      if (/^rails\//.test(ctrl ?? "")) add({ way: joined(base(), m[2]), method: verbs[0], segs: [segOf(u, at, at + raw.length)], guards: [], u });
      else if (ctrl) for (const verb of verbs) emit(joined(base(), m[2]), verb, ctrl, to?.[2] ?? /action:\s*:?["']?(\w+)/.exec(m[3])?.[1] ?? m[2].split("/").at(-1));
      if (opens) stack.push({});
    } else if (opens) stack.push({});
  }
}

const GO_ROUTER = /(?:^|[\s*])(?:gin\.(?:Engine|RouterGroup|IRouter|IRoutes)|chi\.(?:Router|Mux)|echo\.(?:Echo|Group|Router)|mux\.Router|fiber\.(?:Router|App|Group)|http\.ServeMux)\s*$/;
/** What a router's call hangs on, `r.With(auth).Get`, `r.Group("/x", auth).GET`: { name, field, prefix, guards }, or null. `dot`: the last dot. */
function goOn(u, dot) {
  const { bare, code } = u;
  const guards = [];
  let prefix = "";
  for (let i = dot, n = 0; n < 6; n++) {
    let k = i - 1;
    while (k >= 0 && /\s/.test(bare[k])) k--;
    if (bare[k] !== ")") {
      const name = /(\.?)([A-Za-z_]\w*)$/.exec(bare.slice(Math.max(0, k - 60), k + 1));
      return name ? { name: name[2], field: !!name[1], prefix, guards } : null;
    }
    const open = u.pair[k];
    const call = open < 0 ? null : /\.\s*(With|Group|Route|PathPrefix|Subrouter|NewRoute)\s*$/.exec(bare.slice(Math.max(0, open - 40), open));
    if (!call) return null;
    const args = argsIn(u, open);
    const path = args[0] ? /^\s*"([^"]*)"\s*$/.exec(code.slice(...args[0]))?.[1] : undefined;
    if (path !== undefined) prefix = joined(path, prefix);
    // (`r.Route("/x", routes)`, `r.Group(routes)`: the function is given the router, and guards nothing)
    const own = call[1] === "Route" || (call[1] === "Group" && path === undefined) ? [] : args.slice(path === undefined ? 0 : 1);
    guards.unshift(...own.filter(([a, z]) => !/^\s*func\b/.test(bare.slice(a, z))).map(([a, z]) => segOf(u, a, z)));
    i = open - call[0].length;
  }
  return null;
}

/** The place in a list, kept in the order of the text, of the last thing that begins before `at`; -1 where there is none. */
function lastAt(list, at) {
  let [a, z] = [0, list.length];
  while (a < z) {
    const m = (a + z) >> 1;
    if (list[m].at < at) a = m + 1;
    else z = m;
  }
  return a - 1;
}

/** What a Go file says of its routers: the functions, `v1 := r.Group(...)`, `r.Route("/x", func(r chi.Router) {`, `r.Use(...)`. */
function goRouters(u) {
  if (u.routers) return u.routers;
  const { bare } = u;
  const out = (u.routers = { funcs: [], groups: new Map(), scopes: [], uses: new Map(), stands: new Map(), mux: /gorilla\/mux/.test(u.code), echo: /labstack\/echo/.test(u.code), fiber: /gofiber\/fiber/.test(u.code) });
  for (const m of bare.matchAll(/^func\s+(?:\(\s*(?:\w+\s+)?\*?(\w+)[^()\n]{0,60}\)\s*)?(\w+)\s*\(/gm)) {
    const open = m.index + m[0].length - 1;
    const body = u.pair[open] < 0 ? -1 : bare.indexOf("{", u.pair[open]);
    if (body < 0 || u.pair[body] < 0) continue;
    out.funcs.push({ name: m[2], of: m[1], at: m.index, params: argsIn(u, open).map(([a, z]) => u.code.slice(a, z).trim()), from: body, to: u.pair[body] });
  }
  for (const m of bare.matchAll(/\.\s*(?:Route|Group)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const args = argsIn(u, open);
    const fn = args.length ? /^\s*func\s*\(\s*(\w+)/.exec(bare.slice(...args.at(-1))) : null;
    const on = fn ? goOn(u, u.pair[open] + 1) : null;
    if (!on) continue;
    let up = out.scopes.at(-1) ?? null;
    while (up && up.to < m.index) up = up.up;
    out.scopes.push({ var: fn[1], at: args.at(-1)[0], to: args.at(-1)[1], up, ...on });
  }
  const put = (map, key, v) => once(map, key, () => []).push(v);
  for (const m of bare.matchAll(/\.\s*(Use|Group)\s*\(/g)) {
    const args = argsIn(u, m.index + m[0].length - 1);
    const under = args.length > 1 ? /^\s*"([^"]*)"\s*$/.exec(u.code.slice(...args[0]))?.[1] : undefined;
    // (fiber: `app.Use("/admin", auth)` is for the addresses under it, and so is `app.Group("/admin", auth)`)
    const on = m[1] === "Use" || (out.fiber && under !== undefined) ? goOn(u, m.index) : null;
    if (on) put(once(out.uses, goScope(out, m.index), () => new Map()), on.name, { at: m.index, under, guards: args.slice(under === undefined ? 0 : 1).map(([a, z]) => segOf(u, a, z)) });
  }
  for (const m of bare.matchAll(/\b(\w+)\s*:?=\s*[\w.]{1,80}\.\s*(?=(?:Group|With|PathPrefix|NewRoute)\s*\()/g)) {
    // (to the end of the chain: `r.PathPrefix("/x").Subrouter()`)
    let end = u.pair[bare.indexOf("(", m.index + m[0].length)] + 1;
    for (let c; end > 0 && (c = /^\s*\.\s*(?:With|Group|Subrouter|PathPrefix)\s*\(/.exec(bare.slice(end, end + 60))); ) end = u.pair[end + c[0].length - 1] + 1;
    const on = end > 0 ? goOn(u, end) : null;
    if (on) put(out.groups, m[1], { at: m.index, ...on });
  }
  return out;
}
/** The innermost `r.Route("/x", func(r chi.Router) {` around a place, or null. */
function goScope(r, at) {
  let s = r.scopes[lastAt(r.scopes, at)] ?? null;
  while (s && s.to < at) s = s.up;
  return s;
}
/** The function of a Go file a place is in, or null. */
const goAround = (r, at) => ((f) => (f && f.to > at ? f : null))(r.funcs[lastAt(r.funcs, at)]);

/** Where the Go files name a function of their own: Map(name -> [{ u, at, call }]). `call`: brackets stand after it; else it is handed on. */
function goNamed(x) {
  if (x.goNamed) return x.goNamed;
  x.goNamed = new Map();
  for (const p of x.gos ?? []) {
    const u = unit(x, p);
    for (const m of u.bare.matchAll(/(?<!\bfunc[ \t]{1,4}|\)[ \t]{1,4})\b(\w+)\s*([()])/g)) if (goAll(x).has(m[1])) once(x.goNamed, m[1], () => []).push({ u, at: m.index, open: m.index + m[0].length - 1, call: m[2] === "(" });
  }
  return x.goNamed;
}
/** Whether it is this function of `u` that is named there: true, false, or null where what it is called on is not known. */
function goSame(x, site, u, fn) {
  const { u: w, at } = site;
  site.path ??= /(?:\w+\.)*$/.exec(w.bare.slice(Math.max(0, at - 120), at))[0];
  const dot = at - site.path.length - 1;
  // `items.New(db).Register(api)`
  if (!site.path && w.bare[dot] === ".") {
    site.type ??= ((open) => (open > 0 && goFind(x, w, /((?:\w+\.)*\w+)\s*$/.exec(w.bare.slice(Math.max(0, open - 80), open))?.[1] ?? "", open)?.gives) || "")(w.bare[dot - 1] === ")" ? w.pair[dot - 1] : -1);
    return !fn.of ? false : site.type ? site.type === fn.of : null;
  }
  if (site.got === undefined) site.got = goFind(x, w, site.path + fn.name, at) ?? null;
  return site.got ? site.got.u === u && site.got.at === fn.at : site.path && fn.of ? null : false;
}
/** Of the places that name a function, those that surely mean it; where none does, those that may. `maybe`: it could be any of them. */
const surely = (list) => {
  const sure = list.filter((p) => p.same);
  return sure.length ? sure : list.map((p) => ({ ...p, maybe: list.length > 1 }));
};

/**
 * Where a Go router, or a function that makes one, is handed on: `r.Mount("/x", admin())`, `items.Register(api)`,
 * `serve(auth(routes()))`. `within`: the function a router's name belongs to; `made`: the function that gives one.
 */
const goHanded = (x, u, name, within, made) => once((x.handed ??= new Map()), `${u.file}:${name}:${within?.at}:${!!made}`, () => {
  const out = [];
  const [first, last] = within ? [within.from, within.to] : [0, u.bare.length];
  const sites = made ? (goNamed(x).get(name) ?? []).filter((s) => s.call) : [...u.bare.slice(first, last).matchAll(new RegExp(`\\b${name}\\s*[,)}]`, "g"))].map((m) => ({ u, at: first + m.index }));
  for (const site of sites) {
    const w = site.u;
    if (made && !/^\s*[,)}\n]/.test(w.bare.slice(w.pair[site.open] + 1, w.pair[site.open] + 40))) continue;
    const same = made ? goSame(x, site, u, made) : true;
    const lead = same === false ? null : /[(,:]\s*&?(?:\w+\.){0,3}$/.exec(w.bare.slice(Math.max(0, site.at - 120), site.at));
    if (!lead) continue;
    const from = site.at - lead[0].length + 1;
    const guards = [];
    let [prefix, on] = ["", null];
    for (let i = from, n = 0; n < 8; n++) {
      const open = enclosing(w, i, "(");
      const before = open > 0 ? /((?:\w+\.)*)(\w+)\s*$/.exec(w.bare.slice(Math.max(0, open - 80), open)) : null;
      if (!before) break;
      const path = /^\s*"([^"]*)"/.exec(w.code.slice(open + 1, open + 200))?.[1];
      if (/^(?:Mount|Handle|HandleFunc)$/.test(before[2])) {
        const at = open - before[0].length + before[1].length - 1;
        on = w.bare[at] === "." ? goOn(w, at) : null;
        if (before[2] === "Mount") prefix = joined(path ?? "", prefix);
        break;
      }
      if (/^StripPrefix$/.test(before[2])) prefix = joined(path ?? "", prefix);
      else if (/^(?:ListenAndServe\w*|Serve|Fatal\w*|New\w*|func|append|panic|Println|Printf)$/.test(before[2])) break;
      else guards.unshift(segOf(w, open - before[0].length, open));
      i = open - before[0].length;
    }
    // (`admin(r)` as a line of its own puts routes on it, and wraps nothing)
    const start = guards[0]?.from ?? from;
    if (!on && /(?:^|[;{}\n])[ \t]*$/.test(w.bare.slice(Math.max(0, start - 80), start))) continue;
    if (guards.length || prefix || on) out.push({ u: w, at: from, guards: guards.slice(0, 6), prefix, on, same });
    if (out.length > 8) break;
  }
  return surely(out);
});

/** What stands in front of a router that is one of several `places`, and which one is not known: a guard that not all of them have only may. */
function either(list, places) {
  if (!places.some((h) => h.maybe)) return list;
  const id = (g) => `${g.u.file}:${g.from}`;
  const all = new Map(list.flatMap((b) => b.guards).map((g) => [id(g), g]));
  return list.map((b) => ({ ...b, guards: [...all].map(([k, g]) => (list.every((o) => o.guards.some((h) => id(h) === k)) ? g : { ...g, maybe: true })) }));
}
/** What stands in front of a Go router's variable at a place in the code, and under which address: a list of { prefix, guards }. */
function goStands(x, u, name, field, at, deep = 0) {
  if (deep > 40) return [{ prefix: "", guards: [] }];
  const r = goRouters(u);
  const fn = goAround(r, at);
  const near = (i) => !fn || (i > fn.at && i < fn.to);
  const all = [];
  for (let s = goScope(r, at); s; s = s.up) all.push(s);
  const scope = field ? undefined : all.find((s) => s.var === name);
  const groups = r.groups.get(name) ?? [];
  const last = groups[lastAt(groups, at)];
  const group = last && near(last.at) && (!scope || last.at > scope.at) ? last : undefined;
  const key = `${name}:${field}:${fn?.at}:${scope?.at}:${group?.at}`;
  const find = () => {
    const place = fn && !field && !group && !scope ? fn.params.findIndex((p) => new RegExp(`^${name}\\s`).test(p) && GO_ROUTER.test(p)) : -1;
    const own = !!group || !!scope || place >= 0 || (!!fn && !field && new RegExp(`\\b${name}\\s*(?:,\\s*\\w+\\s*)?:=|\\bvar\\s+${name}\\b`).test(u.bare.slice(fn.from, fn.to)));
    const up = group ?? scope;
    if (up) return { own, base: goStands(x, u, up.name, up.field, up.at, deep + 1).map((b) => ({ prefix: joined(b.prefix, up.prefix), guards: [...b.guards, ...up.guards] })) };
    if (place >= 0) return { own, base: goGiven(x, u, fn, place, deep) };
    const handed = [...goHanded(x, u, name, own ? fn : null, null), ...(fn && own ? goHanded(x, u, fn.name, null, fn) : [])];
    const base = handed.flatMap((h) => (h.on ? goStands(x, h.u, h.on.name, h.on.field, h.at, deep + 1).map((b) => ({ prefix: joined(joined(b.prefix, h.on.prefix), h.prefix), guards: [...b.guards, ...h.on.guards, ...h.guards] })) : [{ prefix: h.prefix, guards: h.guards }]));
    return { own, base: either(base, handed) };
  };
  // (what is asked again while it is being found goes round in a circle)
  if (!r.stands.has(key)) r.stands.set(key, { own: true, base: [] }), r.stands.set(key, find());
  const { own, base } = r.stands.get(key);
  // gorilla/mux asks its middleware when a request comes, and echo the app's own: the order they are written in says nothing
  const always = r.mux || (!group && !scope && r.echo);
  const start = Math.max(group?.at ?? -1, scope?.at ?? -1);
  const uses = [];
  for (const piece of [...all, null].reverse()) {
    const list = r.uses.get(piece)?.get(name) ?? [];
    for (let i = own ? lastAt(list, start + 1) + 1 : 0; i < list.length && uses.length < 40 && !(own && !near(list[i].at) && list[i].at > at); i++) if ((always || list[i].at < at || !near(list[i].at)) && (!own || near(list[i].at))) uses.push(list[i]);
  }
  return (base.length ? base : [{ prefix: "", guards: [] }]).slice(0, 4).map((b) => ({ prefix: b.prefix === "/" ? "" : b.prefix.slice(0, 600), guards: [...b.guards, ...uses.flatMap((s) => (s.under === undefined ? s.guards : s.guards.map((g) => ({ ...g, under: joined(b.prefix, s.under) }))))].slice(0, 40) }));
}

/** `items.Register(api.Group("/items", auth))`, `r.Route("/items", itemRoutes)`: what a router stands for that a function is given. */
function goGiven(x, u, fn, place, deep) {
  const out = [];
  for (const site of goNamed(x).get(fn.name) ?? []) {
    const { u: w, open } = site;
    if (out.length > 8) break;
    const same = goSame(x, site, u, fn);
    if (same === false) continue;
    let on = null;
    if (site.call) {
      const arg = argsIn(w, open)[place];
      // (a dot after the argument makes it what a call would hang on)
      if (arg && /[\w)]\s*$/.test(w.bare.slice(...arg))) on = goOn(w, arg[0] + w.bare.slice(...arg).trimEnd().length);
    } else if (w.pair[open] >= 0 && /\.\s*(?:Route|Group)\s*$/.test(w.bare.slice(Math.max(0, w.pair[open] - 12), w.pair[open]))) on = goOn(w, open + 1);
    if (on) out.push({ u: w, at: site.at, on, same });
  }
  const sites = surely(out).slice(0, 4);
  const base = sites.flatMap((h) => goStands(x, h.u, h.on.name, h.on.field, h.at, deep + 1).map((b) => ({ prefix: joined(b.prefix, h.on.prefix), guards: [...b.guards, ...h.on.guards] })));
  return either(base, sites);
}

/** What a piece of Go stands for as a handler: { f: the function, ready to be followed, or null, guards: what is wrapped around it }. */
function goHandler(x, u, from, to, deep = 0) {
  const text = u.bare.slice(from, to).trim();
  const at = from + u.bare.slice(from, to).search(/\S/);
  const c = following(x, { go: true });
  if (/^func\s*\(/.test(text)) return { f: say(u, at, to, starts(), c), guards: [] };
  const path = /^[\w.]+/.exec(text)?.[0];
  if (!path || deep > 5) return { f: null, guards: [] };
  // `alice.New(logged, signedIn).ThenFunc(show)`
  const then = /\.Then(?:Func)?\s*\(/.exec(text);
  if (then && u.pair[at + then.index + then[0].length - 1] > 0) {
    const inner = goHandler(x, u, at + then.index + then[0].length, u.pair[at + then.index + then[0].length - 1], deep + 1);
    return { f: inner.f, guards: [segOf(u, at, at + then.index), ...inner.guards] };
  }
  const fn = goFind(x, u, path, at);
  const open = at + path.length;
  // `handler(show)`, `gate{next: show}`: a type of the app's own that takes the request, and hands it on
  const type = !fn && /[({]/.test(u.bare[open]) ? goFn(x, u, "ServeHTTP", { type: path.split(".").at(-1) }) : null;
  if (type?.of) {
    const held = argsIn(u, open).map(([a, z]) => goHandler(x, u, a + (/^\s*\w+\s*:/.exec(u.bare.slice(a, z))?.[0].length ?? 0), z, deep + 1)).find((h) => h.f);
    const me = /^func\s*\(\s*(\w+)/.exec(type.u.bare.slice(type.at, type.at + 80))?.[1];
    if (held) return { ...held, run: { ...ownFn(type), vars: new Map([[me, u.bare[open] === "(" ? held.f : { k: "any", type: type.of }]]) } };
  }
  if (u.bare[open] !== "(") return { f: fn ? ownFn(fn) : null, guards: [] };
  // `auth(h.Login)`, `auth(db)(h.Login)`, `http.HandlerFunc(show)`: what is handed on is the handler
  const calls = [open];
  while (u.pair[calls.at(-1)] > 0 && u.bare[u.pair[calls.at(-1)] + 1] === "(") calls.push(u.pair[calls.at(-1)] + 1);
  const all = argsIn(u, calls.at(-1)).map(([a, z]) => ({ a, z, ...goHandler(x, u, a, z, deep + 1) })).reverse();
  // (`chain(show, logged, signedIn)`: the one that takes the request is the handler, the others stand in front of it)
  const inner = all.find((h) => h.f?.params?.some(([a, z]) => /\bRequest\b|\bContext\b|\bCtx\b/.test(h.f.u.bare.slice(a, z)))) ?? all.find((h) => h.f || (u.pair[calls.at(-1)] < to && /^\s*(?:\w+\.)*(?:handle\w*|\w*Handler)\s*$/.test(u.bare.slice(h.a, h.z))));
  if (inner) {
    const { f, guards } = inner;
    return { f, guards: /(?:^|\.)HandlerFunc$/.test(path) ? guards : [segOf(u, at, calls.length > 1 ? calls.at(-1) : open), ...all.filter((h) => h !== inner).map((h) => segOf(u, h.a, h.z)), ...guards] };
  }
  // `s.handleLogin()`, which gives the handler
  if (!fn) return { f: null, guards: [] };
  try {
    const f = tale(ownFn(fn), argsIn(u, open).map(() => ANY), new Map(), starts(), c);
    return { f: f.k === "own" ? f : ownFn(fn), guards: [] };
  } catch (e) {
    if (!(e instanceof Lost) && !(e instanceof Flow)) throw e;
    return { f: ownFn(fn), guards: [] };
  }
}

/** A library's Go middleware that only looks at who is asking, or keeps the session: the next one may turn them away. */
const GO_LOOKS = /(?:^|\.)(?:Verifier|Verify|With\w+Authorization|LoadAndSave|Sessions?|SessionsMany|NewStore|Load\w*|Attach\w*)$|^sessions?\./;
/** What one piece of Go in front of a route does with a stranger: [{ as, name, what }]. */
function goJudge(x, u, from, to, d, deep = 0) {
  const text = u.bare.slice(from, to).trim();
  const at = from + u.bare.slice(from, to).search(/\S/);
  if (!text || deep > 4) return [];
  // `[]Middleware{a, b}`, `chain(a, b)`, `append(base, c)`
  const list = /^(?:\[\][^{]{1,80}\{|(?:alice\.New|append|\w*[cC]hain\w*)\()/.exec(text)?.[0];
  if (list && u.pair[at + list.length - 1] > 0) return argsIn(u, at + list.length - 1).flatMap(([a, z]) => goJudge(x, u, a, z, d, deep + 1));
  const lit = /^func\s*\(/.test(text);
  const path = lit ? "" : (/^&?((?:\w+\.)*\w+)/.exec(text)?.[1] ?? "");
  let fn = lit ? { u, name: "a check written in place", at, from: u.bare.indexOf("(", at), to, params: "" } : path ? goFind(x, u, path, at) : null;
  // `(&Gate{keys: keys}).Need`
  const of = path ? null : /^\(\s*&?(?:\w+\.)?(\w+)\s*\{/.exec(text)?.[1];
  if (of) fn = goFn(x, u, /\.\s*(\w+)\s*$/.exec(text)?.[1], { type: of, method: true });
  // `authn.New(db).Handler`: a function of what the call gives
  const more = !lit && fn && u.pair[at + path.length] > 0 ? /^\s*\.\s*(\w+)/.exec(u.bare.slice(u.pair[at + path.length] + 1, to))?.[1] : null;
  if (more && fn.gives) fn = goFn(x, fn.u, more, { type: fn.gives, method: true }) ?? fn;
  if (fn) {
    const s = shown(x, [segOf(fn.u, fn.from, fn.to, { params: fn.params })], 1);
    // (`RequireRole("admin")`: what is written there is what it holds the request against)
    const open = lit || more ? -1 : at + (path ? text.indexOf(path) + path.length : 0);
    const given = u.bare[open] === "(" ? argsIn(u, open).map(([a, z]) => /^\s*"([^"\\]*)"\s*$/.exec(u.code.slice(a, z))?.[1]) : [];
    const v = remembered(x, `${fn.u.file}:${fn.from}${given.some((g) => g !== undefined) ? given.join() : ""}`, d, () => goGuard(x, fn, d, given));
    const words = v ? null : turnsAway(s, fn.u.code.slice(fn.from, fn.to));
    // (a name that says it guards, and no way to see what it does: not "nothing")
    const hidden = GUARD.test(path) && !GO_LOOKS.test(path) && !ONLY_NOTES.test(fn.name) && !NO_GUARD.test(path);
    return [{ ...(v ?? { as: words && !NO_GUARD.test(fn.name) ? "asks" : hidden ? "unread" : "nothing", what: path }), name: v?.name ?? fn.name, s, fn, limit: LIMIT.test(fn.name) }];
  }
  const name = path.split(".").at(-1);
  // `auth := middleware.Auth(db)`, somewhere before it or at the top of the file
  const first = path.split(".")[0];
  const sets = once((u.givenTo ??= new Map()), first, () => [...u.bare.matchAll(new RegExp(`(?<![\\w.])${first}(?:\\s*,\\s*\\w+)?\\s*:?=(?!=)\\s*`, "g"))].map((m) => ({ at: m.index, start: m.index + m[0].length })));
  const set = sets[lastAt(sets, at)] ?? sets[0];
  if (set && first !== "_") {
    const [start, end] = lineOf(u, set.start);
    if (path === first && !(start <= at && end >= at)) return goJudge(x, u, start, end, d, deep + 1);
    // `jwtMiddleware.MiddlewareFunc()`: what made it says what it is
    if (/^(?:MiddlewareFunc|Handler|Middleware|Handle|Wrap)$/.test(name) && GUARD.test(`${path} ${u.bare.slice(start, start + 80)}`) && !NO_GUARD.test(path)) return [{ as: "asks", name: path }];
  }
  const limit = LIMIT.test(path);
  if (!GUARD.test(path) || GO_LOOKS.test(path) || ONLY_NOTES.test(name) || NO_GUARD.test(path.replace(/\.With(?:Config)?$/, ""))) return [{ as: "nothing", limit }];
  // (`Skipper: func(c echo.Context) bool { ... }`: the addresses a library's guard leaves alone)
  const spare = /\b(?:Skipper|Next|Filter)\s*:\s*/.exec(u.bare.slice(at, to));
  if (spare) {
    const t = goSpares(x, u, at + spare.index + spare[0].length, to, d);
    if (t !== false) return [{ as: t ? "lets" : "unread", name: path, what: `the addresses ${path} leaves alone could not be read`, limit }];
  }
  return [{ as: "asks", name: GUARD.test(name) ? name : path, limit }];
}

/** All of what stands in front of a Go route: { who, some, unread, limit, captcha, signature, secret }. */
function goFront(x, guards, d) {
  const out = { who: null };
  for (const g of guards) for (const v of g.under !== undefined && !covers(g.under, d.way) ? [] : goJudge(x, g.u, g.from, g.to, d)) {
    // (one of several functions of that name is given this router, and which one is not known)
    tell(out, g.maybe && v.as === "asks" ? { ...v, as: "unread", what: "whether it stands before this one" } : v);
    out.limit ||= v.limit || v.s?.limit;
    out.captcha ||= v.s?.captcha;
    if (v.s && v.fn) saysKept(x, out, v.s, [v.fn], v.as);
  }
  return out;
}

/** The methods a Go handler tells apart itself: `switch r.Method`, `if r.Method != http.MethodPost`; [null] where it says nothing of them. */
function goMethods(f) {
  const text = f?.fn ? f.u.code.slice(f.fn.from, Math.min(f.fn.to, f.fn.from + 20_000)) : "";
  if (!/\.Method\b/.test(text)) return [null];
  const list = [...text.matchAll(/(?:\bcase\s|\.Method\s*[!=]=)([^:\n{]{1,120})/g)].flatMap((m) => [...m[1].matchAll(/\bMethod(Get|Post|Put|Patch|Delete)\b|"(GET|POST|PUT|PATCH|DELETE)"/g)].map((v) => (v[1] ?? v[2]).toUpperCase()));
  return list.length ? [...new Set(list), ...(/\bswitch\b|\.Method\s*!=/.test(text) ? [] : [null])] : [null];
}

/** Go: net/http, gin, echo, chi, gorilla, fiber. */
export function go(x, u, add) {
  const { bare, code } = u;
  for (const m of code.matchAll(/\.\s*(?:(?:Method|MethodFunc|Handle|Add)\s*\(\s*(?:"(GET|POST|PUT|PATCH|DELETE)"|http\.Method(\w+))\s*,\s*|(GET|POST|PUT|PATCH|DELETE|Any|Get|Post|Put|Patch|Delete|All|HandleFunc|Handle)\s*\(\s*)"([^"\n]*)"\s*,/g)) {
    const paren = bare.indexOf("(", m.index);
    const named = m[1] ?? m[2];
    const args = argsIn(u, paren).slice(named ? 1 : 0);
    const on = args.length > 1 ? goOn(u, m.index) : null;
    if (!on) continue;
    const r = goRouters(u);
    const pat = /^(?:(GET|POST|PUT|PATCH|DELETE)\s+)?(\/?.*)$/.exec(m[4]);
    if (!/^HandleFunc$|^Handle$/.test(m[3] ?? "") && !m[4].startsWith("/") && m[4] && !r.groups.has(on.name)) continue;
    // (a router of its own under an address is no way in: its routes are)
    const inner = m[3] === "Handle" ? /(\w+)[\s()]*$/.exec(bare.slice(...args.at(-1)))?.[1] : null;
    if (inner && (/(?:[Mm]ux|[Rr]outer)$/.test(inner) || new RegExp(`\\b${inner}\\s*:?=\\s*(?:http\\.NewServeMux|(?:chi|mux)\\.New\\w*|gin\\.(?:New|Default)|echo\\.New)\\(`).test(bare))) continue;
    // (echo takes the handler first, and what stands in front of it after)
    const echo = args.length > 2 && r.echo;
    const list = args.slice(1);
    // (gin and fiber go from one to the next: what answers and never says `c.Next()` is the end of it, or comes first)
    const early = echo || list.length < 2 ? -1 : list.slice(0, -1).findIndex(([a, z]) => goEnds(x, goHandler(x, u, a, z).f, r.fiber));
    if (early >= 0) list.length = early + 1;
    const last = echo ? list[0] : list.at(-1);
    const own = goHandler(x, u, last[0], last[1]);
    const guards = [...on.guards, ...(echo ? list.slice(1) : list.slice(0, -1)).map(([a, b]) => segOf(u, a, b)), ...own.guards];
    // gorilla: r.HandleFunc("/x", h).Methods("DELETE")
    const after = /^\s*\.\s*Methods\s*\(([^()]{0,200})\)/.exec(code.slice(u.pair[paren] + 1, u.pair[paren] + 260))?.[1];
    const verbs = after ? [...after.matchAll(/"([A-Z]+)"|\bMethod(\w+)/g)].map((v) => v[1] ?? v[2].toUpperCase()).filter((v) => v !== "OPTIONS") : [];
    const verb = named?.toUpperCase() ?? pat[1] ?? (/^(?:Any|All|Handle|HandleFunc)$/.test(m[3]) ? null : m[3].toUpperCase());
    for (const b of goStands(x, u, on.name, on.field, m.index)) {
      for (const method of verbs.length ? verbs.slice(0, 4) : verb ? [verb] : goMethods(own.f)) {
        const door = { way: joined(joined(b.prefix, on.prefix), pat[2]).replace(/\{(\w+)(?:\.\.\.|:[^{}]{1,60})?\}/g, ":$1").replace(/\{\$\}$/, ""), method };
        const front = goFront(x, [...b.guards, ...guards], door);
        const f = own.f;
        const seg = f?.fn ? segOf(f.u, f.fn.from, f.fn.to, { params: f.fn.params ?? "" }) : null;
        const says = front.who || !seg ? { front } : handlerSays(x, own.run ?? f, seg, door, front);
        add({ ...door, segs: [segOf(u, ...last, { at: m.index }), ...(seg && (f.u !== u || !(seg.from >= last[0] && seg.to <= last[1])) ? [seg] : [])], guards: [], u, ...says });
      }
    }
  }
}
/** Whether one of several functions behind an address of gin or fiber is where a request ends, or does its work before the others are asked. */
function goEnds(x, f, fiber) {
  const text = f?.fn ? f.u.code.slice(f.fn.from, f.fn.to) : "";
  if (!text || /\.(?:Next|Abort\w*)\s*\(/.test(text)) return false;
  return fiber || (/\.(?:JSON|String|Status|HTML|Redirect|File|Data)\s*\(/.test(text) && !/\b40[13]\b|Unauthorized|Forbidden/.test(text)) || [...shown(x, [segOf(f.u, f.fn.from, f.fn.to)], 1).does].some((k) => /writes|deletes|pays|sends/.test(k));
}

/** The one method a handler asks for, or null. */
export const askedMethod = (text) => {
  const list = new Set([...text.matchAll(/method\s*(?:\)|\.toUpperCase\(\))?\s*[!=]==?\s*["'`](GET|POST|PUT|PATCH|DELETE)["'`]|\bcase\s+["'`](GET|POST|PUT|PATCH|DELETE)["'`]/g)].map((m) => m[1] ?? m[2]));
  return list.size === 1 ? [...list][0] : null;
};
