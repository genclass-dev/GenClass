// What one person writes that runs in another's browser, and settings that open a door. Stored text printed as HTML in
// every template language, Markdown that keeps its tags, messages from any window put on the page, XML that may open
// files, settings that show the inside of the app, and four doors in settings files: a stranger's words that travel
// through a workflow, a bucket everyone may read, and Firebase rules that trust a document its owner can write.
// base.mjs holds the rules for these rules; web.mjs and lang.mjs follow the request itself, this set what was stored.
//
// Invariants:
// - A text counts as somebody else's only by what it is called (a note, a comment, a person's name) together with what
//   holds it. What the owner of a site writes (a post, a product, a page, a translation) is not named.
// - Anything on the way that is not understood keeps the rule quiet: a function that is not in the project, a name
//   that says clean, safe or escape, a sanitizer in a file that also handles the field.
// - Markdown is judged by its library's own default: one that drops HTML by itself (markdown-it, goldmark, mistune) is
//   only named when a setting turns HTML on.
// - A settings file of a developer's machine says nothing about the live site.

import { posix } from "node:path";
import { importsOf } from "../code.mjs";
import { exprEnd, mask, namesOf } from "./read.mjs";
import { collector, meant, openFile, place, TOOLING } from "./base.mjs";
import { firebaseRules } from "./infra.mjs";
import { readOwn } from "./repo.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "html-typed": {
    title: "What one person writes can run as code in another's browser", score: 68, cwe: ["CWE-79"],
    why: "This text is typed by the people who use your app, and the page prints it as HTML. Someone can write a tag with a script in it, and it runs for whoever opens the page, staff included. It then reads and does what that person can.",
    fix: "Print it as text, the way your templates do by default, and keep line breaks with the CSS rule white-space: pre-line. If it must hold formatting, pass it through a sanitizer first: DOMPurify or sanitize-html in JavaScript, nh3 in Python, sanitize in Rails, Jsoup.clean in Java, HTMLPurifier in PHP, bluemonday in Go.",
  },
  "markdown-typed": {
    title: "Markdown that people write can carry code onto your page", score: 66, cwe: ["CWE-79"],
    why: "Markdown may hold plain HTML, and this library leaves it in. Someone can put a script in the text they send you, and it runs for whoever opens the page.",
    fix: "Clean the HTML the library makes before it is shown: DOMPurify or sanitize-html in JavaScript, nh3.clean in Python, sanitize in Rails, bluemonday in Go. In Laravel, write Str::markdown($text, ['html_input' => 'strip', 'allow_unsafe_links' => false]).",
  },
  "message-html": {
    title: "Any website can put its own code on your page", score: 70, cwe: ["CWE-79", "CWE-346"],
    why: "The page listens for messages from other windows and puts what is in them on the page, without asking which site sent them. A site that opens yours in a window or a frame can send a script, and it runs as the person who is signed in.",
    fix: "Start the listener with if (event.origin !== \"https://the-site-you-expect\") return; and show the text with textContent, or clean it with DOMPurify.",
  },
  "xml-entities": {
    title: "An XML file someone sends can read files on your server", score: 76, cwe: ["CWE-611"],
    why: "XML can name a file or an address to be filled in, and this reader does it. Someone can send a file that asks for your settings or an internal page, and get it back as part of the answer.",
    fix: "Turn it off. In Java: factory.setFeature(\"http://apache.org/xml/features/disallow-doctype-decl\", true). In Python, use defusedxml, or XMLParser(resolve_entities=False, no_network=True). In PHP, leave out LIBXML_NOENT and LIBXML_DTDLOAD. In Ruby, leave out noent.",
  },
  "actuator-open": {
    title: "Your app's inside pages are open: settings, passwords, memory", score: 74, cwe: ["CWE-497", "CWE-200"],
    why: "Spring's actuator is told to publish pages such as /actuator/env and /actuator/heapdump. They show the app's settings and a copy of its memory, with database passwords and sign-ins in it.",
    fix: "Publish only what a health check needs: management.endpoints.web.exposure.include=health. If you need more, put it on a port of its own (management.server.port) that the internet cannot reach.",
  },
  "debug-live": {
    title: "Debug mode is switched on for the live site", score: 58, cwe: ["CWE-489", "CWE-209"],
    why: "In debug mode an error page shows visitors your code, your settings and the queries you run. That is what someone needs to find the next hole.",
    fix: "Turn it off in the settings of the live site (DEBUG = False, APP_DEBUG=false, APP_ENV=prod), and turn it on only on your own computer.",
  },
  "errors-shown": {
    title: "Visitors see the inside of your code when something breaks", score: 42, cwe: ["CWE-209", "CWE-497"],
    why: "The answer holds the error's full trace: file paths, versions, and sometimes the query. Someone can cause errors on purpose and learn how the app is built.",
    fix: "Write the trace to your log, and answer with one plain sentence and an error number.",
  },
  "workflow-carried": {
    title: "A stranger's words reach a command in your GitHub workflow", score: 78, cwe: ["CWE-94", "CWE-78"],
    why: "Text from an issue, a comment or a pull request is kept by one step and pasted into the script of another. Anyone with a GitHub account can write a command there, and it runs with the workflow's token and secrets.",
    fix: "Hand the value over in env: (NAME: ${{ steps.x.outputs.name }}) and use \"$NAME\" in the script. In github-script, read process.env.NAME.",
  },
  "bucket-read": {
    title: "Anyone can read the private files in your storage bucket", score: 74, cwe: ["CWE-732", "CWE-284"],
    why: "The bucket's rules let the whole internet open every file in it, and its name says it holds things that are not for everyone. Someone who guesses or counts through the names gets them all.",
    fix: "Name only your app's own role as the principal, turn the public access block on, and give people links that your server signs and that end after a few minutes.",
  },
  "firebase-self-role": {
    title: "A person can make themselves an admin in your database", score: 84, cwe: ["CWE-269", "CWE-863"],
    why: "Your rules read a person's rights from their own document, and let them write any field of that document. One line in the browser's console gives them every right you hand out there.",
    fix: "Refuse a change of that field: allow update only if !request.resource.data.diff(resource.data).affectedKeys().hasAny(['role']), and on create ask for the lowest role. Or keep the role in a custom claim that only your server sets.",
  },
  "firebase-read-others": {
    title: "People can read what belongs to somebody else in Firebase", score: 64, cwe: ["CWE-639", "CWE-863"],
    why: "The path holds one person's own files or records, but the rule only asks that somebody is signed in, or nothing at all. Whoever makes an account can read everybody's.",
    fix: "Ask that the folder is their own: allow read: if request.auth.uid == userId; with your own admin check next to it if staff need it too.",
  },
};

// ------------------------------------------------------------------------------------------------- words people type

const words = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const setOf = (s) => new Set(s.trim().split(/\s+/));
/** Free text by its very name. */
const STRONG = setOf("note notes comment comments bio biography feedback remark remarks review testimonial complaint nickname allergies reply");
/** Text that is somebody's only when what holds it is. */
const WEAK = setOf("body content text description message title name subject summary about details headline caption reason signature instructions terms question answer request requests fullname username firstname lastname displayname address company value excerpt intro");
/** What a visitor or a customer fills in. */
const PERSON = setOf("comment comments message messages msg reply replies review reviews note notes feedback testimonial testimonials ticket tickets chat thread threads conversation conversations guestbook profile inquiry inquiries enquiry enquiries submission submissions complaint complaints question questions answer answers booking bookings reservation reservations appointment appointments");
/** Somebody with an account, or a record they fill in: their name and words are theirs. */
const PEOPLE = setOf("user users customer customers client clients guest guests member members patient patients author owner account visitor visitors sender commenter reviewer applicant student students tenant tenants applicant candidate lead contact contacts");
/** What the owner of the site writes, and what the code itself says. */
const OWNERS = setOf("release releases changelog version post posts page pages article articles blog blogs product products category categories collection section sections faq faqs help doc docs lesson lessons course courses slide slides hero feature features banner site config settings setting cms block blocks seo meta icon icons svg translation translations i18n locale step steps plan plans tier notice toast alert notification notifications error errors err exception result results response res status menu nav tab tabs tool tools snippet embed widget email mail template templates recipe news event quote product variant app schema label badge button code sql css script markup newsletter announcement policy license legal theme layout wp");
const NOT_TEXT = setOf("id ids url uri href src html count type kind status date at key slug hash token class icon svg json css length size color image avatar is has");
/** A discussion where whoever signs up writes. */
const FORUM = setOf("post posts topic topics story stories");
const has = (set, list) => list.some((w) => set.has(w));

/** What says that a text was cleaned or escaped, or can hold no tag. The marks for "this is safe" do not say it. */
const MARKS = /\bmark_safe\b|\bhtml_safe\b|\|\s*safe\w*|SafeString|SafeHtml\b|SafeValue|bypassSecurityTrustHtml|sanitize\s*[:=]\s*(?:false|False)|safe_mode\s*=\s*(?:False|None)|["']html_input["']\s*=>\s*["']allow["']|setSafeMode\(\s*false\s*\)|escape\s*=\s*False/g;
const CLEANS = /sani|purif|escap|clean|bleach|\bnh3\b|\bxss\w*\s*\(|strip_?tags|strip_?html|encod|\besc\w*\s*\(|htmlspecialchars|htmlentities|(?<![\w.$])[eh]\s*\(|\bh\s+@?\w|jsoup|safelist|whitelist|allowed_?(?:tags|elements)|policy|tidy|textContent|plain_?text|DOMParser|safe_?mode|html_input|filter_html|DisableHtml|SkipHTML|setMarkupEscaped|bluemonday|loofah|\bsafe|Safe|&lt;|&#0?60;|\\u003c|\/<\/g|\/\[[^\]\n]{0,12}<|parseInt|Number\s*\(|number_format|\bint(?:val)?\s*\(|toFixed|json|\bhighlight/i;
const cleans = (t) => CLEANS.test(t.replace(MARKS, " "));

/** Markdown libraries that leave HTML in as they come. */
const MARKDOWN = /(?<![\w$.])marked\s*(?:\.\s*(?:parse|parseInline)\s*)?\(|(?<![\w$.])snarkdown\s*\(|\.makeHtml\s*\(|\bmarkdown2?\.markdown\s*\(|(?<![\w$.>:])markdown\s*\(|\bMarkdown\([^()\n]{0,200}\)\.convert\s*\(|\bmistune\.html\s*\(|\bStr::(?:inlineMarkdown|markdown)\s*\(|\bParsedown\b|\bCommonMarkConverter\b|\bGithubFlavoredMarkdownConverter\b|\bKramdown::Document\.new\b|\bRedcarpet::Markdown\.new\b|\bRDiscount\.new\b|\bblackfriday\.(?:Run|MarkdownCommon|MarkdownBasic)\s*\(|\bmarkdown\.ToHTML\s*\(|\bMarkdown\.ToHtml\s*\(|\bHtmlRenderer\b/;
/** Those that drop HTML until they are told otherwise: the call, and the setting. */
const QUIET_MD = /\b(?:md|markdown\w*|mdit|parser|renderer|mistune)\w*\s*(?:\.\s*(?:render|renderInline|markdown|Convert|process|processSync))\s*\(|\bremark\s*\(|\bunified\s*\(|(?<![\w$.])micromark\s*\(|\bgoldmark\b/i;
const MD_HTML_ON = /\bhtml\s*:\s*true\b|allowDangerousHtml\s*:\s*true|\bsanitize\s*:\s*false|\bescape\s*=\s*False|\bhtml\.WithUnsafe\s*\(|\bunsafe\s*(?::|=>|=)\s*true/;
/** Whether a library that is quiet by default was told to keep HTML; commonmark-java keeps it until told not to. */
const keepsHtml = (text) => MD_HTML_ON.test(text) || (/\bHtmlRenderer\b/.test(text) && !/escapeHtml\(\s?true|ESCAPE_HTML|SUPPRESS_HTML/.test(text));
const MD_NAME = /markdown|marked|\bmd\b|remark|commonmark|mistune|goldmark|HtmlRenderer/i;

/** Calls that give back what they were given, tags and all. */
const PASS = setOf("trim trimEnd trimStart toString String string str replace replaceAll split join slice substring substr map concat nl2br unref toValue lower upper toLowerCase toUpperCase capitalize raw mark_safe Markup format_html HTML unsafeHTML unsafeHtml htmlSafe SafeString HtmlString Raw truncate gsub sub to_s strip get fetch getOrDefault orElse or default first last linebreaks linebreaksbr parse text render to_html toHtml convert convertToHtml getContent makeHtml markdown Markdown markdown2 marked parseInline snarkdown new Run ToHTML ToHtml build builder build Parsedown CommonMarkConverter Document inlineMarkdown isset empty Boolean useMemo computed decode bypassSecurityTrustHtml byte derived by ReplaceAll Replace TrimSpace Trim Sprintf Join ToString ToLower presence filter reverse sort blackfriday html document simple_format");

/** A template without its own words, what stands in ${ } kept: `<p>No comments yet</p>${x}` reads x and nothing else. */
function untext(e) {
  if (!e.includes("`")) return e;
  let out = "";
  const open = [];
  for (let i = 0; i < e.length; i++) {
    const ch = e[i];
    if (open.at(-1) === "`") {
      if (ch === "\\") i++;
      else if (ch === "`") open.pop(), (out += " ");
      else if (ch === "$" && e[i + 1] === "{") open.push("{"), i++, (out += ";(");
    } else if (ch === "`") open.push("`"), (out += " ");
    else if (open.length && ch === "}") open.pop(), (out += open.at(-1) === "`" ? ")" : ch);
    else {
      if (open.length && ch === "{") open.push("{");
      out += ch;
    }
  }
  return out;
}

/** An expression of any of the languages, with one way to write a path: a.b.c */
function norm(expr) {
  return untext(expr)
    .replace(/(?<=[(,=:]\s{0,3})\/(?![/*\s])(?:\\.|\[[^\]\n]{0,200}\]|[^/\n\\[]){1,300}\/[a-z]{0,6}/g, '""')
    .replace(/\?\./g, ".").replace(/->/g, ".").replace(/::/g, ".")
    .replace(/\[\s{0,3}["':]?([A-Za-z_]\w{0,60})["']?\s{0,3}\]/g, ".$1")
    .replace(/\.(?:get|getString|getOrDefault|dig|getAttribute)\(\s?["':]([A-Za-z_]\w{0,60})["']?(?:\s?,[^()\n]{0,40})?\)/g, ".$1")
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""')
    .replace(/[$@#](?=[A-Za-z_])/g, "")
    .replace(/\.(?:get|is)([A-Z]\w{0,60})\(\s?\)/g, (_, n) => `.${n[0].toLowerCase()}${n.slice(1)}`);
}
const TRAIL = /^(?:html_safe|to_s|strip|value|presence|chomp|squish|String)$/;
/** The paths an expression reads and the functions it calls: { paths: string[][], calls: { name, obj }[] }. */
function parts(expr) {
  const paths = [];
  const calls = [];
  let left = 60;
  for (const m of norm(expr).matchAll(/(?<![\w.])([A-Za-z_]\w*)((?:\.[A-Za-z_]\w*)*)(\s?\()?/g)) {
    if (!left--) return null;
    let segs = [m[1], ...m[2].split(".").filter(Boolean)];
    if (/^(?:await|return|new|if|else|and|or|not|null|nil|None|true|false|undefined|const|let|var|function|typeof|in|of|as|isset)$/.test(m[1]) && segs.length === 1) continue;
    if (m[3]) calls.push({ name: segs.at(-1), obj: segs.at(-2) ?? "" }), (segs = segs.slice(0, -1));
    // how many there are is a number: ${comments.length} comments
    if (segs.length > 1 && /^(?:length|size|count)$/.test(segs.at(-1))) continue;
    while (segs.length > 1 && TRAIL.test(segs.at(-1))) segs = segs.slice(0, -1);
    // a method in the middle: a.note.trim().x
    if (segs.length) paths.push(segs);
  }
  return { paths, calls };
}

// ------------------------------------------------------------------------------------------------- the whole project

const ADMIN = /(?:^|\/)(?:_?admin|cms|studio|sanity|strapi|backoffice|dashboard\/(?:posts|blog|content))(?:\/|\.|-)/i;
/** Page templates and code the project's reader (repo.mjs) does not keep: read here, a few at most. */
const MORE = /\.(?:cshtml|razor|pug|jade|jspx?|ftlh?|mustache|handlebars|gohtml|tmpl|tpl|haml|slim|properties|ini)$/i;
const SKIPPED = /(?:^|\/)(?:node_modules|vendor|dist|build|target|out|tests?|spec|fixtures?|examples?|__tests__|\.git)\//i;
const VIEW = /\.(?:html?|j2|njk|twig|erb|ejs|hbs|liquid|svelte|vue|astro|[jt]sx|cshtml|razor|pug|jade|jsp|ftlh?|mustache|handlebars|gohtml|tmpl|tpl|haml|slim)$|\.blade\.php$/i;
const SAVES = /purify|sanitize-?html|\bbleach\b|\bnh3\b|jsoup\s*\.\s*clean|PolicyFactory|HtmlPolicyBuilder|HTMLPurifier|Purifier::|bluemonday|loofah|HtmlSanitizer|rehype-?sanitize|\bSanitize\b|\bstrip_tags\s*\(|\bsanitize\w*\s*\(|\bxss\s*\(|htmlspecialchars\s*\(\s*\$_|(?:htmlspecialchars|htmlentities|strip_tags|striptags)\s*\([^()\n]{0,40}(?:request|input|_POST)|array_map\s*\(\s*["'](?:htmlspecialchars|strip_tags)/i;

/** What the rules ask of the whole project, each worked out once and only when it is asked. */
function project(repo) {
  const files = new Map(repo.files);
  for (const [p, t] of repo.code.files) if (!files.has(p)) files.set(p, t);
  let room = 400;
  for (const p of repo.paths) if (room > 0 && MORE.test(p) && !SKIPPED.test(p) && !files.has(p)) {
    const t = readOwn(repo.cwd, p, 400_000);
    if (t !== null) files.set(p, t), room--;
  }
  const lazy = (fn) => {
    let v;
    return () => (v ??= fn());
  };
  /** Files that clean HTML before it is kept, and their text: a field they handle is not named. */
  const saving = lazy(() => [...files].filter(([p, t]) => !VIEW.test(p) && t.length < 600_000 && SAVES.test(t)).map(([, t]) => t));
  /** The names of the fields people fill in (a form's, or read from what was sent), each with the files that do. */
  const typed = lazy(() => {
    const out = new Map();
    const re = /<(?:textarea|input)\b[^>]{0,300}?\bname=["'{]{1,2}(\w+)|(?:v-model(?:\.\w+)?=["']|bind:value=\{)(?:\w+\.){0,3}(\w+)|\bregister\(\s?["'](\w+)["']|\b(?:form|formData|data|body|fd|values)\.get\(\s?["'](\w+)["']|\b(?:req|request|ctx\.request)\.body\.(\w+)|\bbody\.(\w+)|\brequest\.(?:form|POST|json|data)(?:\.get\(|\[)\s?["'](\w+)["']|\$_POST\[["'](\w+)["']|\$request->(?:input\(["'])?(\w+)|\bparams(?:\[:\w+\])?\[:(\w+)|\b(?:f|form)\.text_?area\s*\(?\s?:(\w+)/g;
    let left = 40_000;
    for (const [p, t] of files) {
      if (ADMIN.test(p) || TOOLING.test(p) || t.length > 400_000 || !/<textarea|<input|v-model|bind:value|register\(|\.get\(|body\.|request\.|_POST|\$request|params\[|text_?area/.test(t)) continue;
      for (const m of t.matchAll(re)) {
        if (!left--) return out;
        const name = m.slice(1).find(Boolean).toLowerCase();
        if (!out.has(name)) out.set(name, new Set());
        out.get(name).add(p);
      }
    }
    return out;
  });
  /** Anybody can make an account here: a forum's posts are other people's words. */
  const joins = lazy(() => repo.paths.some((p) => /(?:sign-?up|register|registration|join)(?:[./_-]|$)/i.test(p)));
  const cleaned = new Map();
  const defs = new Map();
  const P = {
    repo, files, joins, judged: new Map(), given: new Map(), taken: new Map(),
    /** Whether people fill in a field of that name for the thing it belongs to: a job's description, not any description. */
    asked(field, of) {
      const near = of.map((w) => w.replace(/s$/, "")).filter((w) => w.length > 2 && !BLANK_OF.test(w));
      return near.length > 0 && [...(typed().get(field.toLowerCase()) ?? [])].some((p) => near.some((w) => p.toLowerCase().includes(w) || new RegExp(`(?<![a-z])${w}`, "i").test(files.get(p).slice(0, 100_000))));
    },
    /**
     * Whether a field that is HTML by its name (bodyHtml) is what somebody sent: a file that names what holds it takes it
     * out of what was sent (`namesSent`), and nothing in the project makes it in a way nobody can judge (`bodyHtml: toHtml(body)`).
     */
    sent(field, of) {
      const near = of.map((w) => w.replace(/s$/, "")).filter((w) => w.length > 2 && !BLANK_OF.test(w));
      const key = `sent:${field}\n${near.join(" ")}`;
      if (!P.given.has(key)) P.given.set(key, near.length > 0 && P.given.size < 400 && sentAs(P, field, new RegExp(`(?<![a-z])(?:${near.join("|")})`, "i")));
      return P.given.get(key);
    },
    masked(file) {
      const c = repo.cache;
      if (repo.code.files.has(file)) return openFile(repo.code, c, file);
      const key = `page:${file}`;
      if (!c.has(key)) {
        const text = files.get(file) ?? "";
        c.set(key, { text, ...mask(text), names: { valueOf: () => null } });
      }
      return c.get(key);
    },
    /** Whether something in the project cleans the field before it is kept. `of`: what holds it, for a name as common as "body". */
    cleaned(field, of) {
      const f = `${field.toLowerCase()} ${of.join(" ")}`;
      const its = of.length && !STRONG.has(field.toLowerCase()) ? new RegExp(of.map((w) => w.replace(/s$/, "")).join("|"), "i") : null;
      if (!cleaned.has(f)) {
        const w = field.replace(/[^\w]/g, "");
        const cap = w[0].toUpperCase() + w.slice(1);
        const re = new RegExp(`(?<![A-Za-z])(?:${w}|[gs]et${cap})(?![A-Za-z])`, "i");
        const set = new RegExp(`(?<![\\w$])${w}\\s{0,3}(?:[:=]|=>)\\s{0,3}(?:await\\s)?[\\w$.]{0,40}(?:escap|sanit|clean|strip|purif)\\w{0,20}\\s?\\(`, "i");
        cleaned.set(f, saving().some((t) => re.test(t) && (!its || its.test(t))) || [...files.values()].some((t) => t.length < 600_000 && set.test(t) && (!its || its.test(t))));
      }
      return cleaned.get(f);
    },
    /** The project's own function of that name: [{ file, at, body, params }], every one there is. */
    defsOf(name) {
      if (!/^\w{2,60}$/.test(name)) return [];
      if (!defs.has(name)) {
        const list = [];
        defs.set(name, list);
        if (defs.size > 80 || /^(?:for|if|while|switch|return|catch|with|is|on|in|do)$/.test(name)) return list;
        const re = new RegExp(`(?:\\bfunction\\s+|\\bdef\\s+(?:self\\.)?|\\bfunc\\s+(?:\\([^)\\n]{0,80}\\)\\s*)?|\\b(?:const|let|var)\\s+|^[ \\t]*(?:export\\s+|public\\s+|private\\s+|protected\\s+|static\\s+|async\\s+){0,4}(?:[\\w<>\\[\\].]{1,60}\\s+)?)${name}(?=\\s{0,3}[(=:\\n])`, "gm");
        for (const [p, t] of files) {
          if (!t.includes(name) || t.length > 600_000 || !/\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|php|go|java|kt|cs)$/.test(p)) continue;
          for (const m of t.matchAll(re)) {
            const body = bodyOf(p, t, m.index + m[0].length);
            if (body && list.length < 8) list.push({ file: p, at: m.index + m[0].length - name.length, text: t, body });
          }
        }
      }
      return defs.get(name);
    },
  };
  return P;
}

/** What says nothing about who holds a text: a part of a page. */
const BLANK_OF = /^(?:page|show|view|index|detail|list|item|main|component|template|layout|edit|new|card|id)$/;
/** Code that reads what somebody sent. */
const READ = "(?:\\b(?:req|request|ctx\\.req(?:uest)?)\\.(?:body|json|get_json|form|formData|payload|POST|post|data)\\b|\\bevent\\.body\\b|\\bc\\.req\\.|\\bformData\\b|\\breadBody\\(|\\bget_(?:body_)?argument\\b|\\$_POST\\b|php:\\/\\/input|\\$request\\b|\\bparams(?=\\[|\\.(?:require|expect|permit)\\b))";
const READS = new RegExp(READ);
/**
 * What a file takes out of what was sent: `names` (the places it is kept in: `const { body, bodyHtml: html } = await
 * req.json()` keeps body and html, `const data = req.body` keeps data) and `keys` (body, bodyHtml: what it is called there).
 */
function takenIn(text) {
  const names = new Set();
  const keys = new Set();
  const set = "(?::[^=\\n]{1,120})?=(?![=>])\\s{0,3}(?:await\\s{1,3})?";
  for (const m of text.matchAll(new RegExp(`(?<![\\w$.])([\\w$]{1,60})\\s{0,3}${set}[^;\\n]{0,160}?${READ}|\\.(?:Decode|ShouldBind\\w{0,10}|Bind\\w{0,10}|BodyParser)\\(\\s?&?(\\w{1,60})|@RequestBody\\s(?:@\\w{1,30}\\s)?(?:final\\s)?[\\w<>.]{1,80}\\s(\\w{1,60})`, "g"))) names.add(m[1] ?? m[2] ?? m[3]);
  const kept = [...names].slice(0, 20).map(dollar);
  for (const m of text.matchAll(new RegExp(`\\{([^{}]{1,600})\\}\\s{0,3}${set}(?:[^;\\n]{0,160}?${READ}${kept.length ? `|(?:${kept.join("|")})(?![\\w$(])` : ""})`, "g"))) {
    for (const one of m[1].split(",").slice(0, 60)) {
      const k = /^\s*["']?([\w$]{1,60})["']?\s*(?::\s*([\w$]{1,60}))?/.exec(one);
      if (k) keys.add(k[1]), names.add(k[2] ?? k[1]);
    }
  }
  return { names: new Set([...names].slice(0, 60)), keys };
}
/** The same, kept for every field that asks. */
const held = (P, file, text) => P.taken.get(file) ?? P.taken.set(file, takenIn(text)).get(file);
/** Whether `name` still holds what was sent at `at`: another handler of the file may keep in `data` what a service gave. */
function stillSent(text, name, at) {
  const last = [...text.slice(Math.max(0, at - 4000), at).matchAll(new RegExp(`(?<![\\w$.])${dollar(name)}\\s{0,3}(?::[^=\\n]{1,120})?=(?![=>])([^;\\n]{0,240})`, "g"))].at(-1);
  return !last || READS.test(last[1]);
}
/**
 * Whether a file takes `field` itself from what was sent: out of the body, by a schema for it, or in a form under that
 * name. A form for another field beside it says nothing (`<textarea name="body">` on a page that shows bodyHtml).
 */
function namesSent(P, text, field, { names, keys }) {
  if (keys.has(field)) return true;
  const f = `(?<![\\w$])${field}(?![\\w$])`;
  const q = `["'\`]`;
  const has = (re) => new RegExp(re).test(text);
  // req.body.bodyHtml, request.form["body_html"], $request->input('body_html'), formData.get("bodyHtml")
  if (has(`${READ}[\\w$()!?[\\]:"'.>-]{0,80}?${f}`)) return true;
  // data.bodyHtml, where data is what was sent
  const all = [...names].map(dollar);
  if (all.length && [...text.matchAll(new RegExp(`(?<![\\w$.])(${all.join("|")})(?:!?\\??\\.|->|\\[\\s?["':]|\\.get\\(\\s?["'])${f}`, "g"))].slice(0, 40).some((m) => stillSent(text, m[1], m.index))) return true;
  // params.require(:review).permit(:body_html), fields = ["body_html"], body_html: str = Form(...), @RequestParam String bodyHtml
  if (has(`(?:\\b(?:permit|expect|validate|only)\\(|\\bfields\\s?=\\s?[[(])[^()\\]]{0,600}[:"']${field}(?![\\w$])`) && has(`${READ}|\\bModelForm\\b|\\bSerializer\\b`)) return true;
  if (has(`${f}\\s?:\\s?\\w[\\w |[\\]]{0,40}=\\s?(?:Form|Body)\\(|@(?:RequestParam|FormParam)\\b[^;{}\\n]{0,80}\\s${f}`)) return true;
  // <input type="hidden" name="bodyHtml">, register("bodyHtml"), form.append("bodyHtml", ...), body: JSON.stringify({ bodyHtml })
  if (has(`<(?:input|textarea)\\b[^<>]{0,300}\\sname=\\{?${q}${field}${q}|\\b(?:register|append)\\(\\s?${q}${field}${q}|\\bv-model=["'][\\w.]{0,60}${f}["']|\\bbind:value=\\{[\\w.]{0,60}${f}\\}|\\bbody\\s?:\\s?JSON\\.stringify\\(\\s?\\{[^{}]{0,300}${f}`)) return true;
  // (`bodyHtml: z.string()`: a schema held against what was sent, and not one for what a service gives back)
  const near = (m) => text.slice(Math.max(0, m.index - 3000), m.index);
  for (const m of [...text.matchAll(new RegExp(`${f}["']?\\s{0,3}(?::\\s{0,3}(?:z|v|t|yup|[jJ]oi)|=\\s{0,3}(?:forms|serializers))\\.\\w`, "g"))].slice(0, 20)) {
    if (/=/.test(m[0])) return true;
    if (!has(READ)) break;
    const schema = [...near(m).matchAll(/\b(?:const|let|var)\s+([\w$]{1,60})\s?(?::[^=\n]{1,80})?=/g)].at(-1)?.[1];
    const uses = schema ? [...text.matchAll(new RegExp(`(?<![\\w$.])${dollar(schema)}\\.(?:safe)?(?:[pP]arse|validate|cast)(?:Async|Sync)?\\(([^;\\n]{0,160})`, "g"))].slice(0, 20) : [];
    if (!uses.length || uses.some((u) => READS.test(u[1]) || ((n) => names.has(n) && stillSent(text, n, u.index))(/^\s*(?:await\s+)?([\w$]+)/.exec(u[1])?.[1]))) return true;
  }
  // (`body_html: str` in a model that some route is given, `review: ReviewIn`, and not in one that is only given back)
  return /\bBaseModel\b/.test(text) && [...text.matchAll(new RegExp(`^[ \\t]{1,12}${field}\\s?:\\s?\\w`, "gm"))].slice(0, 20).some((m) => {
    const cls = [...near(m).matchAll(/^class (\w{1,60})/gm)].at(-1)?.[1];
    const given = cls && new RegExp(`[(,]\\s{0,20}\\w{1,60}\\s?:\\s?(?:Annotated\\[|list\\[|List\\[)?(?:\\w{1,40}\\.)?${cls}(?!\\w)`);
    return !!given && [...P.files.values()].some((x) => x.length < 400_000 && x.includes(cls) && given.test(x));
  });
}
/** What a field is by a schema, and no text yet: z.string().max(4000), models.TextField(), string. */
const SCHEMA = /^(?:z|v|t|yup|[jJ]oi|models|forms|serializers|fields|db|sa)\.\w|^(?:text|varchar|Column|mapped_column|Field|String|string|str|Optional)\b/;
function sentAs(P, field, its) {
  const set = new RegExp(`(?<![\\w$])["']?${field}["']?\\s{0,3}(?::=|=>|:|=)(?![=>])\\s{0,3}`, "g");
  let sent = false;
  let left = 60;
  for (const [p, t] of P.files) {
    if (!t.includes(field) || t.length > 400_000 || SKIPPED.test(p)) continue;
    const near = its.test(p) || its.test(t.slice(0, 100_000));
    const taken = near ? held(P, p, t) : null;
    if (near && !sent) sent = namesSent(P, t, field, taken);
    for (const m of t.matchAll(set)) {
      if (!left--) return false;
      const next = t.slice(m.index + m[0].length, m.index + m[0].length + 600);
      const expr = next.slice(0, exprEnd(mask(next).bare, 0));
      if (cleans(expr)) return false;
      if (SCHEMA.test(expr)) continue;
      if (MARKDOWN.test(expr)) {
        if (cleans(optionsNear(t))) return false;
        sent ||= near;
        continue;
      }
      if (QUIET_MD.test(expr) && !keepsHtml(t)) return false;
      for (const c of parts(expr)?.calls ?? [{ name: "" }]) {
        if ((PASS.has(c.name) && !OWN_NAME.test(c.name)) || /^(?:json|formData|input|param|form|body|safeParse)$/.test(c.name)) continue;
        const d = P.defsOf(c.name)[0];
        if (!["same", "tags", "markdown"].includes(d ? gives(P, d) : null)) return false;
      }
      // (`bodyHtml: await render(body)`, with a body that was sent; `bodyHtml: r.bodyHtml` of a service is none)
      sent ||= near && [...taken.names].some((n) => new RegExp(`(?<![\\w$.])${dollar(n)}(?![\\w$])`).test(expr) && stillSent(t, n, m.index));
    }
  }
  return sent;
}

/** What a function's name is followed by, to its end; null when it is a call or a plain value. */
function bodyOf(file, text, at) {
  const near = text.slice(at, at + 6000);
  if (/\.(?:py|rb)$/.test(file)) {
    const from = text.lastIndexOf("\n", at) + 1;
    if (!/^\s*def\s/.test(text.slice(from, at))) return null;
    const ind = /^[ \t]*/.exec(text.slice(from, at))[0].length;
    const lines = near.split("\n");
    const out = [lines[0]];
    for (const l of lines.slice(1)) {
      if (l.trim() && /^[ \t]*/.exec(l)[0].length <= ind && !/^\s*\)/.test(l)) break;
      out.push(l);
    }
    return out.join("\n");
  }
  const value = /^\s{0,3}(?::[^=\n]{1,120})?=\s{0,3}/.exec(near);
  if (value && !/^(?:async\s*)?(?:\([^()]{0,300}(?:\([^()]{0,100}\)[^()]{0,200})?\)\s*(?::[^=\n{]{1,80})?=>|\w+\s*=>|function\b)/.test(near.slice(value[0].length))) return null;
  const { bare } = mask(near);
  const open = value ? value[0].length : bare.indexOf("(");
  if (open < 0) return null;
  let i = value ? open : closing(bare, open + 1) + 1;
  if (value) {
    const arrow = bare.indexOf("=>", open);
    const fn = bare.slice(open, open + 20).startsWith("function");
    if (fn) i = closing(bare, bare.indexOf("(", open) + 1) + 1;
    else {
      const j = arrow + 2 + /^\s*/.exec(bare.slice(arrow + 2, arrow + 40))[0].length;
      if (bare[j] !== "{") return near.slice(open, exprEnd(bare, j));
      i = j;
    }
  }
  const brace = bare.indexOf("{", i);
  // a call is not a definition: only a type may stand between the bracket and the body
  if (brace < 0 || /[;,)]|=>/.test(bare.slice(i, brace)) || brace - i > 200) return null;
  return near.slice(open, closing(bare, brace + 1) + 1);
}

/** Where the bracket opened just before `i` closes. */
function closing(bare, i) {
  let d = 1;
  for (let k = i; k < bare.length; k++) {
    if ("([{".includes(bare[k])) d++;
    else if (")]}".includes(bare[k]) && --d === 0) return k;
  }
  return bare.length;
}

/** What a function gives back: "clean", "markdown", "tags" (a string with tags around what it was given), "same", or null. */
function gives(P, d, deep = 0) {
  if (cleans(d.body)) return "clean";
  if (/\brenderer\s*\.\s*html\b|renderer\s*:\s*\{[^}]{0,400}\bhtml\b/.test(d.text)) return "clean";
  if (MARKDOWN.test(d.body)) return cleans(optionsNear(d.text)) ? "clean" : "markdown";
  if (QUIET_MD.test(d.body) && MD_NAME.test(d.text)) return keepsHtml(d.text) ? "markdown" : "clean";
  const own = parts(d.body.slice(0, 1500))?.calls.filter((c) => !PASS.has(c.name)) ?? null;
  if (!own) return null;
  let kind = /["'`][^"'`\n]{0,80}<\/?[a-z]/i.test(d.body) ? "tags" : "same";
  for (const c of own.slice(0, 6)) {
    const to = deep < 2 ? P.defsOf(c.name).filter((x) => x.at !== d.at || x.file !== d.file) : [];
    const k = to.length ? gives(P, to[0], deep + 1) : null;
    if (k === "clean" || k === null) return k;
    if (k === "markdown") kind = k;
  }
  return kind;
}
/** The lines of a file that set up its Markdown library. */
const optionsNear = (text) => (text.match(/^.*(?:setSafeMode|setMarkupEscaped|html_input|filter_html|escape_html|escapeHtml|safe_mode|DisableHtml|marked\.use|marked\.setOptions|SkipHTML).*$/gm) ?? []).join("\n");

/** A name for a list that says nothing: what it was fetched from does. */
const BLANK_LIST = /^(?:data|res|resp|response|result|results|rows|items|list|json|entries|docs|all|payload|body)(?:\.(?:data|items|rows|results|docs|list))?$/;
const FETCHED = /(?:\bfetch|\baxios(?:\.get)?|\$\.(?:get|getJSON|ajax)|\bgetJSON|\burl\s?:|\b(?:api|http|client)\.get)\s?\(?\s?["'`]([^"'`\n]{1,160})["'`]/g;

/** A step on the way from a list to the loop over it: product.reviews.filter(...), $product->reviews()->latest()->get(). */
const STEP = /^(?:filter|sort|slice|map|flat|flatMap|concat|reverse|toSorted|toReversed|all|get|latest|oldest|take|limit|where|order|order_by|orderBy|sortBy|sort_by|values|items|data|rows|results|list|nodes|edges|entries|objects|value|includes|with_attached\w*|to_a|visible|published|approved|stream|select|iterator)$/;
/**
 * The name of the list that `obj` is one of at `at`: "reviews" for `product.reviews.map((r) => ...)`; null when no loop
 * says. With `apart` it is a piece of one, `product.reviews.map(({ id, body: text }) => ...)`, and `key` is what it is
 * called there.
 */
function listOf(P, file, text, obj, at, apart = false) {
  if (!/^[\w$]{1,40}$/.test(obj)) return null;
  const from = Math.max(0, at - 6000);
  const near = text.slice(from, at);
  const o = apart ? `\\{[^{}]{0,200}?(?<![\\w$])${dollar(obj)}(?![\\w$])(?!\\s?:)[^{}]{0,200}\\}` : `[$@]?${dollar(obj)}(?![\\w$])`;
  const js = JS.test(file) || PAGE.test(file);
  // the loop's own end, for the kinds that have a word for it: what stands after it is no part of the loop
  const loops = [
    ...(js ? near.matchAll(new RegExp(`\\.(?:map|forEach|flatMap)\\(\\s{0,20}(?:async\\s)?(?:function\\s?)?\\(?\\s?${o}`, "g")) : []),
    ...near.matchAll(new RegExp(`\\{#each\\s+([^{}\\n]{1,120}?)\\s+as\\s+${o}|v-for=["']\\(?\\s?${o}[^"'\\n]{0,40}\\s(?:in|of)\\s([^"'\\n]{1,120})["']|\\{%-?\\s?for\\s+${o}\\s+in\\s+([^%\\n]{1,120}?)-?%\\}|\\bforeach\\s?\\(\\s?([^\\n]{1,120}?)\\s+as\\s+(?:\\$\\w{1,40}\\s?=>\\s?)?${o}|(\\.)(?:each|find_each|map)\\s{0,20}(?:do|\\{)\\s{0,20}\\|\\s?${o}|\\bfor\\s?\\(\\s?(?:const|let|var|final)?\\s?(?:[\\w<>]{1,40}\\s+)?${o}\\s+(?:of|:|in)\\s+([^\\n]{1,120}?)\\)\\s*[{\\n]|\\bfor\\s+${o}\\s+in\\s+([^:\\n]{1,120}):|th:each=["']${o}[^:"'\\n]{0,30}:\\s?([^"'\\n]{1,120})`, "g")),
  ].sort((a, b) => a.index - b.index);
  for (const m of loops.reverse().slice(0, 6)) {
    let list = m.slice(1).find(Boolean);
    const i = from + m.index;
    // Ruby: what stands before `.each do |r|`, read from there back (it was looked for at every letter, and a long page took a minute)
    if (list === ".") list = /[\w$@.()?:& ]{1,120}$/.exec(text.slice(Math.max(0, i - 120), i))?.[0] ?? " ";
    if (list === undefined) {
      // (`reviews.map((r) => ...)` that is over by now says nothing about another r)
      const bare = P.masked(file).bare;
      if (bare.length !== text.length || closing(bare.slice(0, at + 1), bare.indexOf("(", i) + 1) < at) continue;
      list = beforeCall(bare, i);
    } else {
      const after = text.slice(i + m[0].length, at);
      const count = (re) => (after.match(re) ?? []).length;
      if (count(/\{%-?\s?endfor|@endforeach|\{\/each\}|\bendforeach\b/g) > count(/\{%-?\s?for\s|@foreach|\{#each\s|(?<!@)\bforeach\b/g)) continue;
    }
    // (a formatter writes `product.reviews`, `.filter(...)` and `.map(...)` on a line each; `[...product.reviews].sort(...)`, `Object.values(product.reviews)`)
    const plain = norm(list.split(/\?\?|\|\|/)[0]).replace(/\|.*$/, "").replace(/\s{1,200}(?=\??\.)/g, "").replace(/^\s*\[\s*\.{3}([\w$.?!]{1,200}(?:\([^()]{0,200}\))?)\s*\]/, "$1").replace(/^\s*(?:Object\.values|Array\.from)\(\s*([\w$.?!]{1,200})\s*\)/, "$1");
    let flat = plain;
    for (let k = 0; k < 6 && /\([^()]*\)/.test(flat); k++) flat = flat.replace(/\([^()]*\)/g, (x) => (/^\(\s*[\w.]+\s*\)$/.test(x) && k === 0 && flat.trim().startsWith(x) ? x.slice(1, -1) : ""));
    const segs = flat.replace(/[^\w.]+/g, " ").trim().split(" ").at(-1).split(".").filter(Boolean);
    while (segs.length > 1 && STEP.test(segs.at(-1))) segs.pop();
    const name = segs.at(-1) ?? "";
    const key = apart ? (new RegExp(`(?<![\\w$])["']?([\\w$]{1,60})["']?\\s?:\\s?${dollar(obj)}(?![\\w$])`).exec(m[0])?.[1] ?? obj) : null;
    return name.length > 2 && !BLANK_LIST.test(name) && !STEP.test(name) ? { name, root: segs.length > 1 ? segs[0] : null, key } : null;
  }
  return null;
}
/** What a call at `i` is made on, read backwards: `(product.reviews ?? [])` before `.map(`. */
function beforeCall(bare, i) {
  let k = i;
  const least = Math.max(0, i - 600);
  while (k > least) {
    const ch = bare[k - 1];
    if (ch === ")" || ch === "]") {
      let d = 0;
      for (k--; k > least; k--) {
        if (")]}".includes(bare[k])) d++;
        else if ("([{".includes(bare[k]) && --d === 0) break;
      }
    } else if (/[\w$.?!]/.test(ch) || (/\s/.test(ch) && /^\s*[.?]/.test(bare.slice(k - 1, k + 40)))) k--;
    else break;
  }
  return bare.slice(k, i);
}

/** Who holds a text, as far as its surroundings say: the list a loop walks, the page's own name. */
function holders(file, text, obj, at) {
  const out = words(file.split("/").slice(-3).join("/").replace(/\.\w+$/, "").replace(/^(?:src|app|resources|templates|views|components|pages|routes)\//g, ""));
  if (/^\w{1,40}$/.test(obj)) {
    const near = text.slice(Math.max(0, at - 6000), at + 40);
    const o = `[$@]?${obj}`;
    if (JS.test(file) || PAGE.test(file)) out.push(...sentBy(near, obj));
    // a row of a query: the table it was read from
    if (/^(?:row|r|rec|record|item|entry|line|x|m|c|n|data|res|result)$/.test(obj)) out.push(...words([...near.matchAll(/\bFROM\s+[`[]?(\w{3,40})/g)].at(-1)?.[1] ?? ""));
    const re = new RegExp(`\\beach\\s+([\\w$.?]{1,80})\\s+as\\s+${o}\\b|v-for=["']\\(?\\s?${o}\\b[^"']{0,40}\\s(?:in|of)\\s([\\w$.?]{1,80})|([\\w$.?()]{1,80})\\s{0,20}\\.(?:map|forEach|flatMap)\\(\\s?(?:async\\s)?(?:function\\s?)?\\(?\\s?${o}\\b|th:each=["']${o}\\b[^:"']{0,30}:\\s?([^"']{1,80})|\\bfor\\s+${o}\\s+in\\s+([\\w$.@()]{1,80})|\\bforeach\\s?\\(\\s?([\\w$>()-]{1,80})\\s+as\\s+(?:\\$\\w+\\s?=>\\s?)?${o}\\b|([\\w$@.]{1,80})\\.each\\s+do\\s+\\|\\s?${o}\\b|\\b${o}\\s?:=\\s?range\\s+([\\w$.]{1,80})|\\bfor\\s?\\(\\s?(?:const|let|var|final)?\\s?(?:[\\w<>]{1,40}\\s+)?${o}\\s+(?:of|:|in)\\s+([\\w$.()]{1,80})|\\{\\{-?\\s?range\\s[^}]{0,40}(\\.\\w{1,60})|(?:const|let|var)\\s+${o}\\s?=\\s?([^;\\n]{1,80})|^[ \\t]*${o}\\s?=\\s?([^;\\n]{1,80})`, "gm");
    for (const m of near.matchAll(re)) out.push(...words(m.slice(1).find(Boolean) ?? ""));
  }
  return out;
}
/** In a script: what the list `obj` is one of was fetched from ("/api/comments"), and the message it came with. */
function sentBy(near, obj) {
  const list = [...near.matchAll(new RegExp(`([\\w$.]{1,60})\\s{0,20}\\.(?:map|forEach)\\(\\s?(?:async\\s)?(?:function\\s?)?\\(?\\s?${obj}\\b|\\$\\.each\\(\\s?([\\w$.]{1,60})\\s?,\\s?(?:function\\s?)?\\(\\s?\\w{1,20}\\s?,\\s?${obj}\\b|\\bfor\\s?\\(\\s?(?:const|let|var)\\s+${obj}\\s+of\\s+([\\w$.]{1,60})`, "g"))].at(-1);
  if (list) {
    const name = list.slice(1).find(Boolean);
    if (!BLANK_LIST.test(name)) return words(name);
    const from = [...near.slice(0, list.index + 1).matchAll(FETCHED)].at(-1)?.[1] ?? "";
    return words(from.split("?")[0].replace(/\$\{[^}]{0,60}\}/g, "").split("/").filter((x) => /[a-z]{3}/i.test(x)).at(-1) ?? "");
  }
  // socket.on("chat message", (data) => ...): a bare "message" is any message, unless somebody is named as its writer
  const event = [...near.matchAll(new RegExp(`\\.(?:on|bind|listen)\\(\\s?["'\`]([\\w .:-]{1,40})["'\`]\\s?,\\s?(?:async\\s)?(?:function\\s?)?\\(?\\s?${obj}\\b`, "g"))].at(-1);
  if (!event) return [];
  const said = words(event[1]);
  const writer = new RegExp(`(?<![\\w$.])${obj}\\.(?:user\\w{0,10}|author|sender|from|nick\\w{0,10}|name)\\b`);
  return said.length > 1 || said[0] !== "message" || writer.test(near.slice(event.index)) ? said : [];
}

/** Whether what holds a text is one of a list the owner wrote out: `const testimonials = [{ text: "..." }]`, here or in
 * a file this one imports, a data file of the site itself, or what one person keeps in their own browser. */
function writtenOut(P, file, text, obj, at) {
  if (!JS.test(file) && !PAGE.test(file)) return false;
  const near = text.slice(Math.max(0, at - 6000), at + 40);
  const o = dollar(obj);
  const loop = [...near.matchAll(new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]{0,40})\\s{0,20}(?:\\.(?:slice|filter|sort)\\([^()\\n]{0,80}\\)\\s{0,20})?\\.(?:map|forEach|flatMap)\\(\\s?(?:function\\s?)?\\(?\\s?${o}\\b|\\beach\\s+([\\w$]{1,40})\\s+as\\s+${o}\\b|v-for=["']\\(?\\s?${o}\\b[^"']{0,40}\\s(?:in|of)\\s([\\w$]{1,40})["']|\\b${o}\\s+of\\s+([\\w$]{1,40})\\s?\\)`, "g"))].at(-1);
  if (!loop) return writtenIn(P, file, text, listOf(P, file, text, obj, at));
  return listWritten(P, file, text, loop.slice(1).find(Boolean), near.slice(0, loop.index + 1));
}
/** Whether the list of that name is written out by the owner. `near`: what stands before the loop over it. */
function listWritten(P, file, text, list, near) {
  const data = [...near.matchAll(FETCHED)].at(-1)?.[1] ?? "";
  if (/\.json$/.test(data) && (!/^(?:\/|https?:|\$)/.test(data) || /(?:^|\/)(?:data|assets|static|content)\//.test(data))) return true;
  const key = `list:${file}\n${list}`;
  if (!P.given.has(key)) {
    const n = dollar(list);
    const set = new RegExp(`\\b(?:const|let|var)\\s+${n}\\s?(?::[^=\\n]{1,80})?=\\s?(?:(?:ref|reactive|shallowRef)(?:<[^>\\n]{1,60}>)?\\(\\s?)?\\[\\s{0,80}[{"'\`[]`);
    const grows = new RegExp(`(?<![\\w$.])${n}(?:\\.value)?(?:\\.(?:push|unshift|splice|concat)\\(|\\s?=(?![=>]))`);
    const imports = new RegExp(`\\bimport\\b[^;"']{0,300}\\b${n}\\b[^;"']{0,300}["']([^"'\\n]{1,200})["']`).exec(text)?.[1];
    const from = imports && P.repo.code.files.has(file) ? importsOf(P.repo.code, file).slice(0, 30).map((p) => P.files.get(p) ?? "") : [];
    // what a person kept in their own browser is shown to nobody else
    const kept = new RegExp(`(?<![\\w$.])${n}\\s?=\\s?[^;\\n]{0,80}(?:local|session)Storage|(?:local|session)Storage\\.[gs]etItem\\(\\s?["'\`][^"'\`\\n]{0,40}${n}`, "i").test(text);
    P.given.set(key, kept || /\.(?:json|ya?ml|csv)$/.test(imports ?? "") || [text, ...from].some((x) => x.includes(list) && set.test(x) && !grows.test(x.replace(set, " "))));
  }
  return P.given.get(key);
}
/** The same for a list inside an object: `const site = { testimonials: [{ text: "..." }] }`, looped over as site.testimonials. */
function writtenIn(P, file, text, list) {
  if (!list?.root || !JS.test(file)) return false;
  const key = `in:${file}\n${list.root}.${list.name}`;
  if (!P.given.has(key)) {
    const root = dollar(list.root);
    const imports = new RegExp(`\\bimport\\b[^;"']{0,300}\\b${root}\\b[^;"']{0,300}["']([^"'\\n]{1,200})["']`).exec(text)?.[1];
    const from = imports && P.repo.code.files.has(file) ? importsOf(P.repo.code, file).slice(0, 30).map((p) => P.files.get(p) ?? "") : [];
    const whole = new RegExp(`\\b(?:const|let|var)\\s+${root}\\s?(?::[^=\\n]{1,80})?=\\s?\\{${imports ? "|\\bexport\\s+default\\s*\\{" : ""}`);
    const its = new RegExp(`(?<![\\w$.])["']?${dollar(list.name)}["']?\\s?:\\s?\\[\\s{0,80}[{"'\`[]`);
    P.given.set(key, /\.(?:json|ya?ml|csv)$/.test(imports ?? "") || [text, ...from].some((x) => whole.test(x) && its.test(x)));
  }
  return P.given.get(key);
}
const dollar = (name) => name.replace(/\$/g, "\\$");

/** Whether a path reads a text that somebody typed: the field, or null. */
function typedField(P, segs, file, text, at) {
  if (segs.length > 1 && writtenOut(P, file, text, segs.at(-2), at)) return null;
  const field = fieldOf(P, segs, file, text, at);
  if (!field && segs.length === 1 && (JS.test(file) || PAGE.test(file))) {
    // body in product.reviews.map(({ id, body }) => ...)
    const of = listOf(P, file, text, segs[0], at, true);
    const own = of && (of.root ? writtenIn(P, file, text, of) : listWritten(P, file, text, of.name, text.slice(Math.max(0, at - 6000), at)));
    return of && !own ? fieldOf(P, [of.name, of.key], file, text, at) : null;
  }
  if (field || segs.length < 2 || !blank(segs.at(-2))) return field;
  // r.body in product.reviews.map((r) => ...): one of the reviews, whatever page it is on
  const list = listOf(P, file, text, segs.at(-2), at);
  return list ? fieldOf(P, [list.name, segs.at(-1)], file, text, at) : null;
}
/** Whether a name says nothing about what it holds: r, item, row. */
const blank = (s) => s.length < 3 || /^(?:entry|data|props|state|this|self|value|form|item|row|r|m|c|x|it|loaderData|model|Model|params|d|rows|result|page|context|ctx|value|obj|object|record|doc|elem|el|node|instance|current)$/.test(s);
function fieldOf(P, segs, file, text, at) {
  const F = segs.at(-1);
  let f = words(F);
  // bodyHtml, comment_html, html: the text it is, when that is how it was sent
  const html = f.at(-1) === "html" && segs.length > 1;
  if (html) f = f.length > 1 ? f.slice(0, -1) : ["body"];
  const r = textOf(P, segs, F, f, file, text, at);
  return r && html && !P.sent(F, [...segs.slice(0, -1).filter((s) => !blank(s)).flatMap(words), ...f.slice(0, -1)]) ? null : r;
}
function textOf(P, segs, F, f, file, text, at) {
  const objs = segs.slice(0, -1).filter((s) => !blank(s));
  // guestName, comment_text: what holds it is in the name
  const o = [...objs.flatMap(words), ...f.slice(0, -1)];
  // this.name, self.name: the class it is in
  if (/^(?:this|self)$/.test(segs[0])) o.push(...words([...text.slice(Math.max(0, at - 20_000), at).matchAll(/\bclass\s+(\w+)/g)].at(-1)?.[1] ?? ""));
  if (!f.length || has(NOT_TEXT, f) || has(OWNERS, f)) return null;
  const last = f.at(-1);
  const strong = STRONG.has(last) || (f.length > 1 && f.some((w) => STRONG.has(w)) && (WEAK.has(last) || last === "text"));
  const joined = f.join("");
  if (!strong && !WEAK.has(last) && !WEAK.has(joined)) return null;
  // a name by itself: only one that can be nothing else
  if (segs.length === 1) return (strong && last !== "reply") || (WEAK.has(last) && f.length > 1 && (has(PERSON, o) || has(PEOPLE, o)) && !has(OWNERS, o)) ? F : null;
  const mine = [...o, ...(objs.length < segs.length - 1 || !o.length ? holders(file, text, segs.at(-2), at) : [])];
  if (has(OWNERS, o)) return has(FORUM, o) && WEAK.has(last) && P.joins() && P.asked(F, o) ? F : null;
  if (strong) return has(OWNERS, mine.filter((w) => !["post", "posts", "page", "pages", "layout", "app", "template", "templates", "row", "docs"].includes(w))) ? null : F;
  if (has(PERSON, o)) return F;
  if (has(PEOPLE, o)) return F;
  if (has(OWNERS, holders(file, "", "", 0).filter((w) => /^(?:blog|article|articles|product|products|docs|help|news|faq|recipe|course|lesson|email|mail)$/.test(w)))) return null;
  if (has(PERSON, mine)) return F;
  // free text with a form field of that name, outside the owner's own screens
  return /^(?:body|message|description|about|instructions|reason|details|summary|text|answer)$/.test(last) && !has(OWNERS, mine.filter((w) => !["page", "pages", "layout", "app", "template", "templates"].includes(w))) && P.asked(F, objs.length ? objs.flatMap(words) : mine) ? F : null;
}

/** A name of PASS that a project often gives to a function of its own. */
const OWN_NAME = /^(?:nl2br|render|markdown|text|to_?html|linebreaks\w*|parse|convert|simple_format|convertToHtml)$/i;

/** What a name was last set to before `at`, in any language. */
function setTo(f, name, at) {
  const js = f.names?.valueOf(name);
  if (js?.whole) return js;
  const re = new RegExp(`(?<![\\w$.])[$@]?${name}\\s{0,3}(?::=|=)(?![=>])\\s{0,3}`, "g");
  let m = null;
  for (const x of f.text.slice(Math.max(0, at - 5000), at).matchAll(re)) m = x;
  if (!m) return null;
  const from = Math.max(0, at - 5000) + m.index + m[0].length;
  return { expr: f.text.slice(from, from + exprEnd(mask(f.text.slice(from, from + 1500)).bare, 0)), at: from, whole: true };
}

/**
 * Whether an expression printed as HTML is what somebody typed: { field, markdown, from } or null. `from`: the project's
 * own function that made the HTML. `o.deep`: how many names were followed; `o.built`: one value among tags put together
 * by hand, where a name nobody can place says nothing.
 */
function judge(P, file, f, expr, at, o = {}) {
  if (!expr?.trim() || expr.length > 1500) return null;
  // one answer for one place, however many names lead to it; and an end to a file made of nothing but names
  const key = `${file}\n${at}\n${o.deep ?? 0}\n${o.built ? 1 : 0}\n${expr}`;
  if (P.judged.has(key)) return P.judged.get(key);
  if (P.judged.size > 40_000) return null;
  P.judged.set(key, null);
  const r = weigh(P, file, f, expr, at, o);
  P.judged.set(key, r);
  return r;
}
function weigh(P, file, f, expr, at, o) {
  const deep = o.deep ?? 0;
  if (cleans(expr)) return null;
  const p = parts(expr);
  if (!p) return null;
  let markdown = MARKDOWN.test(expr);
  if (markdown && cleans(optionsNear(f.text))) return null;
  if (!markdown && QUIET_MD.test(expr) && MD_NAME.test(f.text)) {
    if (!keepsHtml(f.text)) return null;
    markdown = true;
  }
  const mine = (field, segs, where = file, text = f.text, i = at) => {
    const of = [...segs.slice(0, -1).flatMap(words), ...holders(where, text, segs.at(-2) ?? "", i)].filter((w) => has(PERSON, [w]) || has(PEOPLE, [w]));
    return P.cleaned(field, [...new Set(of)].slice(0, 6)) ? null : { field };
  };
  let hit = null;
  const follow = [];
  for (const segs of p.paths) {
    // a name by itself is what it was set to, where that can be read
    const set = segs.length === 1 && deep < 3 ? setTo(f, segs[0], at) : null;
    if (follow.length > 3) return null;
    if (set && set.at !== at && set.expr.trim() && set.expr.trim() !== expr.trim()) {
      if (cleans(set.expr)) return null;
      follow.push(set);
      continue;
    }
    const field = hit ? null : typedField(P, segs, file, f.text, at);
    if (field && !(hit = mine(field, segs))) return null;
  }
  for (const set of follow) hit ??= judge(P, file, f, set.expr, set.at, { ...o, deep: deep + 1 });
  // data.noteHtml, ${body}: what the code hands the page under that name
  if (!hit && !o.built && deep < 3) for (const segs of p.paths) {
    if (segs.length > 1 && !/^(?:data|loaderData|props|model|Model|page|view|state|x|article|item)$/.test(segs.at(-2))) continue;
    for (const g of handed(P, file, segs.at(-1))) {
      if (cleans(g.expr)) return null;
      hit ??= judge(P, g.file, g.f, g.expr, g.at, { deep: 3 });
    }
  }
  const asks = p.calls.filter((c) => !PASS.has(c.name) || OWN_NAME.test(c.name));
  if (!hit && !asks.some((c) => c.obj && /html|markdown|rich|format|text/i.test(c.name))) return null;
  // every function on the way: one that cleans, or that is not in the project, and nothing is said
  let from = hit?.from ?? null;
  let made = null;
  for (const c of asks) {
    const own = P.defsOf(c.name);
    if (!own.length && !PASS.has(c.name)) return null;
    if (!own.length) continue;
    const near = own.filter((d) => d.file === file);
    const kinds = (near.length ? near : own).map((d) => ({ d, k: gives(P, d) }));
    if (kinds.some((x) => x.k === "clean" || x.k === null)) return null;
    const md = kinds.find((x) => x.k === "markdown");
    if (md) (markdown = true), (from = md.d);
    if (md && c.obj) made ??= { ...md.d, obj: c.obj };
  }
  // a method that reads the field itself: ticket.bodyHtml() with return Str::markdown($this->body)
  if (!hit && made) for (const segs of parts(made.body.slice(0, 1200))?.paths ?? []) {
    const own = /^(?:this|self)$/.test(segs[0]) ? [made.obj, ...segs.slice(1)] : segs.length === 1 ? [made.obj, ...segs] : segs;
    const field = hit || own.length < 2 ? null : typedField(P, own, made.file, made.text, made.at);
    if (field && !(hit = mine(field, own, made.file, made.text, made.at))) return null;
  }
  return hit ? { ...hit, markdown: markdown || !!hit.markdown, from } : null;
}

/** Where the code gives a page a value by name: a loader's return, addAttribute("body", ...), render(..., body=...), @body = ... */
function handed(P, file, name) {
  const key = `${file}\n${name}`;
  if (!P.given.has(key)) P.given.set(key, P.given.size > 400 ? [] : givers(P, file, name));
  return P.given.get(key);
}
function givers(P, file, name) {
  if (!/^\w{2,60}$/.test(name) || /^(?:id|data|props|value|item|name|title|children|key|class|type|style|text)$/.test(name)) return [];
  const dir = posix.dirname(file);
  const base = file.split("/").at(-1).replace(/^_/, "").replace(/\.(?:html\.erb|html\.twig|blade\.php|html\.j2|\w+)$/, "");
  let from = [];
  if (/\.svelte$/.test(file)) from = ["+page.server.ts", "+page.server.js", "+page.ts", "+page.js", "+layout.server.ts"].map((x) => posix.join(dir, x)).filter((x) => P.files.has(x));
  else if (JS.test(file)) from = [file, ...(P.repo.code.files.has(file) ? importsOf(P.repo.code, file).filter((x) => !/[jt]sx$/.test(x)) : [])].slice(0, 12);
  else {
    const named = new RegExp(`["'\`](?:[\\w./-]{0,80}[./])?${base.replace(/[^\w-]/g, ".")}(?:\\.[\\w.]{1,16})?["'\`]`);
    const rails = `controllers/${dir.split("views/").at(-1)}_controller.rb`;
    for (const [p, t] of P.files) if (from.length < 5 && /\.(?:py|rb|php|go|java|kt|cs|[cm]?[jt]s)$/.test(p) && t.includes(name) && (p.endsWith(rails) || (t.includes(base) && named.test(t)))) from.push(p);
  }
  const out = [];
  const re = new RegExp(`(?<![\\w$])(?:(?<!\\.)["']?${name}["']?\\s?(?::|=>)|(?:addAttribute|addObject|with|assign|put|set)\\(\\s?["']${name}["']\\s?,|@${name}\\s?=(?![=~>])|${name}=(?![=>]))\\s{0,3}`, "g");
  for (const p of from) {
    const text = P.files.get(p);
    if (!text || text.length > 400_000) continue;
    const g = JS.test(p) || !/\.(?:py|rb)$/.test(p) ? P.masked(p) : { text, code: text, names: null };
    for (const m of g.code.matchAll(re)) {
      const at = m.index + m[0].length;
      const near = text.slice(at, at + 1200);
      const expr = near.slice(0, exprEnd(mask(near).bare, 0)).trim();
      if (expr && !/^(?:z\.|string\b|boolean\b|number\b|text\(|true\b|false\b|\{)/.test(expr) && out.length < 8) out.push({ file: p, f: { text, code: g.code, names: g.names ?? null }, expr, at });
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------- text printed as HTML

const JS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
/** Pages that carry scripts of their own. */
const PAGE = /\.(?:html?|php|phtml|ejs|erb|hbs|handlebars|mustache|twig|njk|jinja2?|j2|jspx?|cshtml|gohtml|tmpl)$/i;
const MAIL = /mail|smtp|resend|sendgrid|postmark|newsletter|subject\s*[:=]|\bpdf\b|puppeteer|\.eml\b/i;
/** The frameworks' own "print this as it is". */
const RAW_JS = [
  [/dangerouslySetInnerHTML\s?=\s?\{\{\s{0,20}__html\s?:\s{0,20}/g, 0], [/\bdangerouslySetInnerHTML\s?:\s?\{\s{0,20}__html\s?:\s{0,20}/g, 0],
  [/\bset:html\s?=\s?\{\s{0,20}/g, 0], [/\{@html\s{1,20}/g, 0], [/(?<=[\s"'])(?:v-html|:inner-?html|\.innerHTML)\s?=\s?"/gi, '"'],
  [/\binnerHTML\s?=\s?\{\s{0,20}/g, 0], [/\bunsafeHTML\s?\(/g, 0], [/\$\{\s?raw\s?\(/g, 0], [/\bbypassSecurityTrustHtml\s?\(/g, 0], [/\bnew\s(?:\w+\.)?SafeString\s?\(/g, 0],
];
/** Plain scripts that write tags into the page. */
const RAW_DOM = /\.(?:innerHTML|outerHTML)\s?\+?=(?!=)\s{0,20}|\.insertAdjacentHTML\s?\(\s{0,20}["'`]\w+["'`]\s?,\s{0,20}|\bdocument\.write(?:ln)?\s?\(\s{0,20}|\$\([^()\n]{1,80}\)\.(?:html|append|prepend|after|before)\s?\(\s{0,20}(?=[`"'\w])/g;

/** A value put into a text whose name may be something typed. */
const TYPED_IN = /(?:\$\{|["']\s?\+)\s?[^}\n;+]{0,80}(?:note|comment|bio|feedback|remark|review|testimonial|complaint|body|content|text|description|message|title|name|subject|summary|about|detail|caption|reason|signature|instruction|question|answer|request|address|company|reply|allerg)/i;

/** An HTML comment or a template's own, blanked in place. */
function quietPage(t) {
  const out = [];
  let from = 0;
  // (a kind of comment that is opened and never closed is looked for once)
  const gone = new Set();
  for (const m of t.matchAll(/<!--|\{#(?![\w]*(?:if|each|await|key|snippet)\b)|\{\{!--|\{\{--|<%#/g)) {
    if (m.index < from || gone.has(m[0])) continue;
    const end = { "<!--": "-->", "{#": "#}", "{{!--": "--}}", "{{--": "--}}", "<%#": "%>" }[m[0]];
    const to = t.indexOf(end, m.index + m[0].length);
    if (to < 0) {
      gone.add(m[0]);
      continue;
    }
    out.push(t.slice(from, m.index), t.slice(m.index, to + end.length).replace(/[^\n]/g, " "));
    from = to + end.length;
  }
  return out.join("") + t.slice(from);
}

function tell(add, file, f, at, r) {
  add(r.markdown ? "markdown-typed" : "html-typed", place(file, f.text, at, r.from && r.from.file !== file ? { from: whereOf(r.from) } : {}));
}
const whereOf = (d) => `${d.file}:${d.text.slice(0, d.at).split("\n").length}`;

function scripts(P, add, file) {
  const raw = P.files.get(file);
  if (SENT.test(file)) return;
  const page = !/[jt]sx$/i.test(file) && sends(P, file) && /<\/?[a-z][^\n]{0,400}(?:\$\{|["']\s?\+)/i.test(raw) && TYPED_IN.test(raw);
  if (!page && !/__html|set:html|@html|v-html|inner-?html|unsafeHTML|bypassSecurity|SafeString|\$\{\s?raw\(|outerHTML|insertAdjacentHTML|document\.write|\$\([^\n]{1,80}\)\.(?:html|append|prepend|after|before)\(|rehypeRaw/i.test(raw)) return;
  const f = P.masked(file);
  const seen = (at, expr) => {
    const r = judge(P, file, f, expr, at);
    if (r) tell(add, file, f, at, r);
  };
  let left = 400;
  for (const [re, quote] of RAW_JS) for (const m of f.code.matchAll(re)) {
    if (!left--) return;
    const at = m.index + m[0].length;
    const end = quote ? f.code.indexOf(quote, at) : exprEnd(f.bare, at);
    if (end > at && end - at < 1500) seen(at, meant(f, f.code.slice(at, end)));
  }
  // <ReactMarkdown rehypePlugins={[rehypeRaw]}>{comment.body}</ReactMarkdown>
  if (/\brehypeRaw\b/.test(f.code) && !cleans(f.code.replace(/^[ \t]*import.*$/gm, " ").match(/rehypePlugins[^}]{0,400}/g)?.join(" ") ?? "")) {
    for (const m of f.code.matchAll(/<(?:React)?Markdown\b([^<]{0,600}?)>\s{0,40}\{([^{}\n]{1,200})\}/g)) {
      const at = m.index + m[0].lastIndexOf("{") + 1;
      const r = /rehypeRaw/.test(m[1]) ? judge(P, file, f, m[2], at) : null;
      if (r) tell(add, file, f, at, { ...r, markdown: true });
    }
  }
  dom(P, add, file, f);
  if (page) built(P, add, file, f, 0, f.code.length, true);
}

/** What a script in the browser puts on the page: innerHTML, insertAdjacentHTML, jQuery's html and append. */
function dom(P, add, file, f) {
  if (!/\bfetch\s?\(|axios|\$\.(?:get|post|ajax|getJSON)|socket|firebase|firestore|supabase|\bapi\b/i.test(f.code) && !/[jt]sx$/i.test(file)) return;
  let left = 400;
  const done = new Set();
  for (const m of f.code.matchAll(RAW_DOM)) {
    if (!left--) return;
    const at = m.index + m[0].length;
    const end = exprEnd(f.bare, at, 4000);
    const expr = f.code.slice(at, end);
    if (cleans(outside(f.bare.slice(at, end)))) continue;
    if (/^`/.test(expr) || /<[a-z]/i.test(expr)) built(P, add, file, f, at, end);
    else {
      const r = judge(P, file, f, meant(f, expr), at);
      if (r) {
        tell(add, file, f, at, r);
        continue;
      }
    }
    steps(P, add, file, f, at, end, done);
  }
}
/** An expression without its templates: what is done to them as a whole. */
const outside = (bare) => {
  let out = "";
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] !== "`") out += bare[i];
    else for (let d = 0; ++i < bare.length && (d || bare[i] !== "`"); ) d += bare[i] === "{" ? 1 : bare[i] === "}" ? -1 : 0;
  }
  return out;
};
/** HTML made in steps: html += `<li>${c.text}</li>` in a loop, then innerHTML = html; or a function of the file that makes one row. */
function steps(P, add, file, f, from, to, done, deep = 0) {
  for (const m of f.bare.slice(from, to).matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)/g)) {
    if (done.has(m[1]) || /^(?:function|return|const|let|var|if|else|for|of|in|new|await|async|document|window|true|false|null|undefined|JSON|String|Math|Object)$/.test(m[1])) continue;
    if (done.size > 40) return;
    done.add(m[1]);
    const n = dollar(m[1]);
    const places = [...f.bare.matchAll(new RegExp(`(?<![\\w$.])${n}\\s?\\+?=(?![=>])\\s{0,20}`, "g"))].slice(0, 20).map((x) => x.index + x[0].length).map((a) => [a, exprEnd(f.bare, a, 4000)]);
    const made = named(f, m[1]);
    if (made) places.push([made.at, made.at + made.body.length]);
    // (cleaned once it is whole: html = clean(html), return clean(html))
    if (places.some(([a, b]) => cleans(outside(f.bare.slice(a, b))))) continue;
    for (const [a, b] of places) {
      if (!/<\/?[a-z]/i.test(f.code.slice(a, b)) && !/\.map\(/.test(f.bare.slice(a, b))) continue;
      built(P, add, file, f, a, b);
      if (deep < 2) steps(P, add, file, f, a, b, done, deep + 1);
    }
  }
}
/** The scripts that stand in a page itself, read as a script: everything else is blanked in place. */
function inline(P, add, file, text) {
  if (SENT.test(file) || !/<script/i.test(text) || !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.(?:html|append|prepend)\(|["']message["']|onmessage/.test(text)) return;
  const parts = [];
  let from = 0;
  for (const m of text.matchAll(/<script\b[^>]{0,300}>/gi)) {
    const a = m.index + m[0].length;
    if (a < from) continue;
    const end = text.indexOf("</script", a);
    if (end < 0) break;
    parts.push(text.slice(from, a).replace(/[^\n]/g, " "), text.slice(a, end));
    from = end;
  }
  const only = parts.join("") + text.slice(from).replace(/[^\n]/g, " ");
  const m = mask(only);
  let names = null;
  const f = { text, ...m, get names() { return (names ??= namesOf(m.code, m.bare)); } };
  dom(P, add, file, f);
  listeners(add, f, file);
}

/** Whether a file answers with a page, or makes the HTML for one that does. */
const PAGE_OUT = /text\/html|\.type\(\s?["'](?:text\/)?html|\bres\.(?:send|write|end)\s?\(|\bc\.html\s?\(|\breply\.(?:type|html)\b|\bctx\.body\s?=|\bhtml\s?\(/;
function sends(P, file) {
  P.senders ??= (() => {
    const out = new Set();
    for (const [p, t] of P.repo.code.files) if (/\.[cm]?[jt]s$/.test(p) && PAGE_OUT.test(t)) {
      out.add(p);
      for (const m of t.matchAll(/(?:\bfrom|\brequire\()\s?["'](\.{1,2}\/[^"'\n]{1,120})["']/g)) out.add(m[1].split("/").at(-1).replace(/\.[cm]?[jt]s$/, ""));
    }
    return out;
  })();
  return !MAIL.test(file) && (P.senders.has(file) || P.senders.has(file.split("/").at(-1).replace(/\.[cm]?[jt]s$/, "")));
}

/** Text put between tags by hand: `<td>${note}</td>`, "<li>" + c.text + "</li>". */
function built(P, add, file, f, from, to, server = false) {
  let left = 600;
  const one = (at, expr) => {
    const e = expr.trim();
    // a list, a choice or another template inside: its own values are read when they come
    if (!e || /`|=>|["']\s?[+<]/.test(e)) return;
    if (server && MAIL.test(f.code.slice(Math.max(0, at - 900), at + 500))) return;
    const r = judge(P, file, f, meant(f, e.replace(/\s?(?:\|\||\?\?)\s?["'][^"'\n]{0,60}["']$/, "")), at, { built: true });
    if (r) tell(add, file, f, at, r);
  };
  const part = f.bare.slice(from, to);
  for (const m of part.matchAll(/\$\{/g)) {
    if (!left--) return;
    const at = from + m.index + 2;
    const before = f.code.slice(Math.max(0, at - 1500), at - 2);
    // inside a template that holds tags, at a place where text or an attribute's value stands
    const tick = lastTick(f.bare, at - 2);
    if (tick > 0 && /(?:sanit|purif|clean|escap)[\w.]{0,30}\s?\(\s{0,20}$/i.test(f.bare.slice(Math.max(0, tick - 80), tick))) continue;
    if (tick < 0 || /[\w$)\]]$/.test(f.bare.slice(Math.max(0, tick - 1), tick)) || !/<\/?[a-z!][^`]{0,1500}$/i.test(before.slice(Math.max(0, before.length - (at - 2 - tick))))) continue;
    one(at, f.code.slice(at, exprEnd(f.bare, at, 1500)));
  }
  for (const m of f.code.slice(from, to).matchAll(/(["'])(?:(?!\1)[^\n]){0,200}<\/?[a-z](?:(?!\1)[^\n]){0,200}\1\s{0,3}\+\s{0,20}(?=[\w$(])/gi)) {
    let at = from + m.index + m[0].length;
    // "<b>" + c.name + ": " + c.text: a piece without a tag between two values
    for (let go = 0; go < 6; go++) {
      if (!left--) return;
      const e = /^[\w$.?!()[\]]{1,120}/.exec(f.bare.slice(at, at + 130))?.[0];
      if (!e) break;
      one(at, f.code.slice(at, at + e.length));
      const next = /^\s{0,20}\+\s{0,20}(["'])(?:(?!\1)[^\n<]){0,100}\1\s{0,20}\+\s{0,20}(?=[\w$(])/.exec(f.code.slice(at + e.length, at + e.length + 300));
      if (!next) break;
      at += e.length + next[0].length;
    }
  }
}

/** Where the template that holds position `i` opens, a few thousand characters back at most. */
function lastTick(bare, i) {
  let d = 0;
  for (let k = i - 1; k >= 0 && k > i - 6000; k--) {
    if (bare[k] === "}") d++;
    else if (bare[k] === "{") {
      if (d) d--;
      else return -1; // inside ${ } of an outer one: not text
    } else if (bare[k] === "`" && !d) return k;
  }
  return -1;
}

// ------------------------------------------------------------------------------------------------- templates and other languages

/** How each kind of page prints a text as it is: the expression is the first group. */
const TEMPLATES = [
  [/\.(?:html?|j2|njk|twig|jinja2?)$/i, /\{\{-?\s{0,5}([^{}|]{1,200}?)\s{0,5}((?:\|[^{}|]{1,80}){0,5})-?\}\}/g, "filters"],
  [/\.html?$/i, /th:utext\s?=\s?"([^"\n]{1,300})"/g], [/\.html?$/i, /\[\(\s?(\$\{[^}\n]{1,200}\})\s?\)\]/g],
  [/\.blade\.php$/i, /\{!!\s{0,5}([^!]{1,300}?)\s{0,5}!!\}/g], [/\.erb$/i, /<%==\s?([^%]{1,300}?)-?%>/g], [/\.erb$/i, /<%=\s?raw[\s(]([^%]{1,300}?)-?%>/g],
  [/\.erb$/i, /<%=\s?([^%]{1,300}?\.html_safe)\s?-?%>/g], [/\.erb$/i, /<%=\s?([a-z_]\w{0,60}[ (][^%]{1,300}?)-?%>/g, "helper"], [/\.erb$/i, /[^=\s]\s?\braw\(\s?([^()%\n]{1,150}(?:\([^()%\n]{0,60}\))?)\)/g], [/\.erb$/i, /\bsimple_format\(?\s?([^(),%\n]{1,100}),[^%\n]{0,60}sanitize:\s?false/g], [/\.ejs$/i, /<%-\s{0,3}([^%]{1,300}?)-?%>/g],
  [/\.(?:hbs|handlebars|mustache)$/i, /\{\{\{\s{0,3}([^{}]{1,200}?)\s{0,3}\}\}\}/g, "handlebars"], [/\.(?:hbs|handlebars|mustache)$/i, /\{\{&\s{0,3}([^{}]{1,200}?)\s{0,3}\}\}/g, "handlebars"],
  [/\.(?:pug|jade)$/i, /(?:^|[ \t])[\w.#-]{0,80}(?:\([^)\n]{0,200}\))?!=\s?([^\n]{1,200})/gm], [/\.(?:pug|jade)$/i, /!\{([^{}\n]{1,200})\}/g],
  [/\.(?:cshtml|razor)$/i, /@?Html\.Raw\(([^\n]{1,200}?)\)(?=[\s<;]|$)/gm], [/\.razor$/i, /\(MarkupString\)\s?\(?([\w.!?()]{1,120})/g],
  [/\.jspx?$/i, /<%=\s?([^%]{1,300}?)%>/g], [/\.jspx?$/i, />\s{0,20}\$\{([^}\n]{1,200})\}/g], [/\.ftlh?$/i, /\$\{([^}\n]{1,200}?)\?no_esc\}/g], [/\.ftl$/i, />\s{0,20}\$\{([^}\n]{1,200})\}/g],
  [/\.haml$/i, /!=\s?([^\n]{1,200})/g], [/\.slim$/i, /==\s?([^\n]{1,200})/g],
  [/\.html$/i, /\[innerHTML\]\s?=\s?"([^"|\n]{1,200}\|\s?\w{2,40})[^"\n]{0,60}"/gi, "pipe"],
  [/\.(?:gohtml|tmpl|html|tpl)$/i, /\{\{-?\s?([^{}]{1,200}?)\s?-?\}\}/g, "go"],
];
const OPEN_FILTER = /^(?:safe|raw|markdownify|markdown_to_html|safeseq)$/;

/** Pages that are sent as mail or printed: no script runs there. */
const SENT = /(?:^|[/_.-])(?:e?-?mails?|mailers?|newsletters?|pdfs?)(?=[/_.-])/i;

function templates(P, add, file, text) {
  if (SENT.test(file)) return;
  if (!/\||utext|\[\(|\{!!|<%|\{\{\{|\{\{&|!=|!\{|Html\.Raw|MarkupString|\$\{|==|autoescape|\{\{-?\s?\w+\s[.$]/.test(text)) return;
  const f = { text: quietPage(text), code: text, bare: text, names: null };
  let left = 600;
  const say = (at, expr, md = null) => {
    const r = judge(P, file, f, expr, at);
    if (r) add(r.markdown || md ? "markdown-typed" : "html-typed", place(file, text, at, (md ?? r.from) && (md ?? r.from).file !== file ? { from: whereOf(md ?? r.from) } : {}));
  };
  for (const [kind, re, how] of TEMPLATES) {
    if (!kind.test(file)) continue;
    for (const m of f.text.matchAll(re)) {
      if (!left--) return;
      const at = m.index + m[0].indexOf(m[1]);
      if (how === "filters") {
        const list = (m[2] ?? "").split("|").map((x) => x.trim()).filter(Boolean);
        const names = list.map((x) => /^\w*/.exec(x)[0]);
        if (!list.length) continue;
        let open = names.some((x) => OPEN_FILTER.test(x));
        let md = null;
        let ok = true;
        for (const [i, x] of names.entries()) {
          if (/^(?:e|escape|force_escape|tojson|striptags|urlize|length|int|float|date\w*|floatformat|json_script)$/.test(x) || cleans(list[i].replace(/^safe\w*$/, ""))) ok = false;
          else if (/^(?:markdownify|markdown_to_html)$/.test(x)) md = md ?? undefined, (open = true);
          const own = P.defsOf(x).filter((d) => /\.(?:py|php|rb|[cm]?[jt]s)$/.test(d.file));
          if (own.length) {
            const k = gives(P, own[0]);
            // (a filter that marks its own work as safe is named where it does: backends)
            if (k === "clean" || k === null || (d => /\.py$/.test(d.file) && /\bmark_safe\s?\(|\bMarkup\s?\(/.test(d.body))(own[0])) ok = false;
            else if (k === "markdown") md = own[0];
            if (/is_safe\s?=\s?True|is_safe['"]\s?=>/.test(own[0].body + own[0].text.slice(Math.max(0, own[0].at - 160), own[0].at))) open = true;
          } else if (!OPEN_FILTER.test(x) && !/^(?:default|truncate\w*|trim|lower|upper|title|capfirst|capitalize|linebreaks\w*|nl2br|replace|markdown)$/.test(x)) ok = false;
          else if (x === "markdown") md = null, (open = open || /load markdown|markdown_deux|markdownify/.test(text));
        }
        if (open && ok) say(at, m[1], md);
      } else if (how === "go") {
        // {{ .Body | safeHTML }}, {{ safeHTML .Body }}, {{ markdown .Body }}: a function of the project that says it is safe
        const fn = /^(\w{3,40})\s+([.$][\w.]{1,80})$/.exec(m[1]) ?? /^([.$][\w.]{1,80})\s?\|\s?(\w{3,40})$/.exec(m[1]);
        if (!fn) continue;
        const [name, arg] = /^[.$]/.test(fn[1]) ? [fn[2], fn[1]] : [fn[1], fn[2]];
        const maker = goSafe(P, name);
        if (maker) say(at, arg.replace(/^[.$]\.?/, "x."), maker.markdown ? maker : null);
      } else if (how === "pipe") {
        // [innerHTML]="comment.body | safeHtml": Angular cleans what it is given, unless a pipe of the project tells it not to
        const [value, name] = m[1].split("|").map((x) => x.trim());
        if (trustingPipe(P, name)) say(at, value);
      } else if (how === "helper") {
        // <%= render_note(@booking.note) %>: only a helper of the project that marks what it makes as safe
        const name = /^\w+/.exec(m[1])[0];
        const own = P.defsOf(name).filter((d) => /\.rb$/.test(d.file));
        if (own.length && /\.html_safe\b|\braw[\s(]/.test(own[0].body)) say(at, /\(/.test(m[1]) ? m[1] : m[1].replace(/^(\w+)\s+([\s\S]*)$/, "$1($2)"));
      } else if (how === "handlebars") {
        const arg = /^(\w+)\s+([\w.@/]+)$/.exec(m[1]);
        if (arg && !P.defsOf(arg[1]).length) continue;
        say(at, arg ? `${arg[1]}(${arg[2]})` : m[1].replace(/^(?:this\.|\.\.\/)+/, "this."));
      } else if (/^\s*(?:include|yield|content_for|render|partial|body$|@yield|settings\.)/.test(m[1])) continue;
      else say(at, unwrapThymeleaf(m[1]).replace(/^\s*raw\s+/, ""));
    }
  }
  for (const m of f.text.matchAll(/\{%-?\s?autoescape\s(?:false|off)\s?-?%\}((?:(?!\{%-?\s?endautoescape)[\s\S]){0,8000})/g)) {
    for (const x of m[1].matchAll(/\{\{-?\s?([^{}|]{1,200}?)\s?-?\}\}/g)) say(m.index + m[0].indexOf(m[1]) + x.index, x[1]);
  }
}
/** ${#strings.replace(m.body, 'a', 'b')} is m.body with a call around it. */
const unwrapThymeleaf = (e) => e.replace(/^[$*]\{/, "").replace(/\}$/, "").replace(/&#?\w{1,8};/g, " ");

/** Whether an Angular pipe of the project marks what it is given as safe, without cleaning it. */
function trustingPipe(P, name) {
  const key = `pipe:${name}`;
  if (!P.given.has(key)) {
    const its = new RegExp(`@Pipe\\(\\s?\\{[^}]{0,200}\\bname\\s?:\\s?["']${name}["']`);
    const body = [...P.files].find(([p, t]) => p.endsWith(".ts") && t.includes("bypassSecurityTrustHtml") && its.test(t))?.[1].split(/\btransform\s?\(/)[1]?.slice(0, 800) ?? "";
    P.given.set(key, /bypassSecurityTrustHtml/.test(body) && !cleans(body.replace(/\b(?:this\.)?\w{0,30}[sS]anitizer\w{0,10}\.(?=bypass)/g, "")));
  }
  return P.given.get(key);
}

/** A Go template function that turns text into template.HTML, or null. */
function goSafe(P, name) {
  P.goFns ??= new Map();
  if (!P.goFns.has(name)) {
    let out = null;
    for (const [p, t] of P.files) {
      if (!p.endsWith(".go") || !t.includes(`"${name}"`)) continue;
      const i = t.search(new RegExp(`"${name}"\\s?:`));
      if (i < 0) continue;
      let body = t.slice(i, i + 600).split(/\n\s*"\w+"\s?:/)[0];
      const to = /^"\w+"\s?:\s?(\w+)\s?,/.exec(body)?.[1];
      const d = to ? P.defsOf(to)[0] : null;
      if (d) body = d.body;
      body = body.replace(`"${name}"`, "");
      if (/template\.HTML\b/.test(body) && !cleans(body)) out = { file: d?.file ?? p, at: d?.at ?? i, text: d?.text ?? t, body, markdown: MARKDOWN.test(body) };
      break;
    }
    P.goFns.set(name, out);
  }
  return P.goFns.get(name);
}

/** Lines that are a comment in Python, Ruby and PHP, blanked in place. */
const noHash = (t) => t.replace(/^[ \t]*#(?!\[)[^\n]*/gm, (x) => " ".repeat(x.length));

/** Other languages' "this HTML is safe", and tags put together by hand. */
function backends(P, add, file, text) {
  const ext = /\.(\w+)$/.exec(file)[1].toLowerCase();
  if (!/mark_safe|Markup\(|html_safe|template\.HTML|<\/?[a-z]|SafeString|HtmlString|Html\.Raw|\braw\b|text\/template/i.test(text)) return;
  const f = { text: /^(?:py|rb|php)$/.test(ext) ? noHash(text) : P.masked(file).code, code: text, bare: text, names: null };
  let left = 400;
  const say = (at, expr) => {
    const r = judge(P, file, f, expr, at);
    if (r) add(r.markdown ? "markdown-typed" : "html-typed", place(file, text, at, r.from && r.from.file !== file ? { from: whereOf(r.from) } : {}));
    return !!r;
  };
  const args = (at) => {
    const near = f.text.slice(at, at + 1200);
    return near.slice(0, exprEnd(mask(near).bare, 0));
  };
  if (ext === "py") for (const m of f.text.matchAll(/(?<![\w.])(?:mark_safe|Markup|SafeString)\(\s{0,20}(?=[^)\s])/g)) {
    if (!left--) return;
    const at = m.index + m[0].length;
    const expr = args(at);
    if (!say(at, expr)) filterUsed(P, add, file, f, at, expr);
  }
  if (ext === "go") for (const m of f.text.matchAll(/\btemplate\.HTML\(\s?/g)) {
    if (!left--) return;
    const at = m.index + m[0].length;
    if (!say(at, args(at))) filterUsed(P, add, file, f, at, args(at));
  }
  // the text/template package escapes nothing
  if (ext === "go" && /"text\/template"/.test(f.text) && /\bhttp\.ResponseWriter\b/.test(f.text) && /\.Execute(?:Template)?\(\s?w\s?,/.test(f.text) && /text\/html|<(?:html|body|h1|p|div)\b|\.html"/i.test(f.text)) add("html-typed", place(file, text, text.indexOf('"text/template"'), { note: "text/template escapes nothing: import html/template" }));
  if (ext === "kt") for (const m of f.text.matchAll(/\bunsafe\s?\{\s{0,20}(?:\+|raw\()\s?([^\n}]{1,200})/g)) if (left-- > 0) say(m.index + m[0].length - m[1].length, m[1].replace(/\)\s*$/, ""));
  if (ext === "php") for (const m of f.text.matchAll(/\bnew\s\\?(?:\w+\\)*HtmlString\(\s?/g)) if (left-- > 0) say(m.index + m[0].length, args(m.index + m[0].length));
  if (ext === "rb") for (const m of f.text.matchAll(/(?:^|[\s(,=])([\w@.()&]{2,120})\.html_safe\b/gm)) if (left-- > 0) say(m.index + m[0].indexOf(m[1]), m[1]);
  if (ext === "php" && !/\.blade\.php$/.test(file)) phpEcho(P, f, say);
  // tags with a value between them, in a file that answers with a page
  if (!(ext === "py" && /\bfrom flask\b|\bimport flask\b/i.test(text)) && !/text\/html|TEXT_HTML|HTMLResponse|HttpResponse|make_response|\.route\(|ResponseWriter|Results\.Content|getWriter\(|Markup|mark_safe|html_safe|template\.HTML|MediaType\.HTML/.test(text) || MAIL.test(file)) return;
  const here = (at, e) => !MAIL.test(f.text.slice(Math.max(0, at - 700), at + 400)) && say(at, e);
  if (ext === "py" || ext === "cs" || ext === "kt") {
    const re = ext === "py" ? /\bf("""|'''|"|')/g : ext === "kt" ? /("""|")/g : /\$@?(")/g;
    for (const m of f.text.matchAll(re)) {
      if (!left--) return;
      const from = m.index + m[0].length;
      const to = f.text.indexOf(m[1], from);
      const s = to > from && to - from < 8000 ? f.text.slice(from, to) : "";
      // (a name that stands for tags of its own is read where those are written)
      if (/<\/?[a-z]/i.test(s)) for (const x of s.matchAll(/(?<!\{)\{([\w.[\]"']{3,80})(?:!s)?\}(?!\})/g)) if (!/^\w+$/.test(x[1]) || !/<[a-z]/i.test(setTo(f, x[1], from + x.index)?.expr ?? "")) here(from + x.index + 1, x[1]);
      if (ext === "kt") re.lastIndex = to;
    }
  }
  if (ext === "py") for (const m of f.text.matchAll(/(["'])[^"'\n]{0,200}<\/?[a-z][^"'\n]{0,200}\1\s?(?:[+%]\s?\(?\s?|\.format\(\s?)([^\n]{3,200})/gi)) {
    if (!left--) return;
    if (/\b(?:log\w{0,10}|print|warn\w{0,4})[\w.]{0,20}\(\s?$/.test(f.text.slice(Math.max(0, m.index - 50), m.index))) continue;
    const at = m.index + m[0].length - m[2].length;
    for (const x of m[2].matchAll(/(?:^|[,+]\s?)(?:\w{1,30}=(?!=))?([a-z_]\w{0,40}(?:\.\w{1,40}|\[["']\w{1,40}["']\]){1,4})(?=\s?(?:$|[,+)]|for\b))/gi)) if (left-- > 0) here(at + x.index, x[1]);
  }
  if (ext === "go") for (const m of f.text.matchAll(/\bfmt\.(?:Fprintf\(\s?\w{1,20}\s?,|Sprintf\()\s?(["`][^"`]{0,600}<[a-z][^"`]{0,600}["`])\s?,\s?([^\n]{1,300})\)/gi)) {
    if (left-- > 0) for (const a of m[2].split(/,\s?/)) here(m.index + m[0].length - m[2].length - 1, a);
  }
  if (ext === "java" || ext === "kt" || ext === "cs") for (const m of f.text.matchAll(/"[^"\n]{0,200}<[a-z][^"\n]{0,200}"\s?\+\s?([\w.()]{3,60}(?:"\w{1,40}"\))?)/gi)) if (left-- > 0) here(m.index + m[0].length - m[1].length, m[1]);
  if (ext === "rb") for (const m of f.text.matchAll(/"[^"\n]{0,200}<[a-z][^"\n]{0,300}"(?=\.html_safe)/gi)) for (const x of m[0].matchAll(/#\{([^{}\n]{2,100})\}/g)) if (left-- > 0) here(m.index + x.index + 2, x[1]);
}

/** mark_safe(markdown(value)) in a function of its own: what do the pages and the code hand it? The line named is the function's. */
function filterUsed(P, add, file, f, at, expr) {
  const before = f.text.slice(Math.max(0, at - 2500), at);
  const go = file.endsWith(".go");
  const def = [...before.matchAll(go ? /^(func)\s(?:\([^()\n]{0,80}\)\s?)?(\w+)\(\s?(\w+)/gm : /^([ \t]*)def\s(\w+)\(\s?(?:self\s?,\s?)?(\w+)/gm)].at(-1);
  if (!def) return;
  const body = `${before.slice(def.index)}${expr}`;
  if (cleans(body)) return;
  const kind = MARKDOWN.test(body) && !cleans(optionsNear(f.text)) ? "markdown" : new RegExp(`\\b${def[3]}\\b`).test(expr) || new RegExp(`\\b${def[3]}\\b[^\\n]{0,80}(?:replace|join|format)|<[^\\n]{0,200}\\b${def[3]}\\b`).test(body) ? "tags" : null;
  if (!kind || !new RegExp(`\\b${def[3]}\\b`).test(body.slice(def[0].length))) return;
  // the name pages know it by: the function's own, or the one it is registered under
  const names = new Set([def[2]]);
  for (const m of before.slice(Math.max(0, def.index - 200), def.index).matchAll(/(?:filter|template_filter|simple_tag)\(\s?(?:name\s?=\s?)?["'](\w+)["']/g)) names.add(m[1]);
  for (const [p, t] of P.files) if (p.endsWith(".py") && t.includes(def[2])) for (const m of t.matchAll(new RegExp(`filters\\[["'](\\w+)["']\\]\\s?=\\s?(?:\\w+\\.)?${def[2]}\\b`, "g"))) names.add(m[1]);
  const say = (p, t, i) => add(kind === "markdown" ? "markdown-typed" : "html-typed", place(file, f.code, at, p === file ? {} : { from: `${p}:${t.slice(0, i).split("\n").length}` }));
  for (const [p, t] of P.files) {
    if (p.endsWith(go ? ".go" : ".py") && t.includes(def[2])) for (const m of t.matchAll(new RegExp(`(?<!(?:def|func)\\s)(?<![\\w)]\\s)\\b${def[2]}\\(\\s?([\\w.]{3,80})\\s?\\)`, "g"))) {
      if (/^\s*(?:async\s)?(?:def|func)\b/.test(t.slice(t.lastIndexOf("\n", m.index) + 1, m.index))) continue;
      const g = { text: t, code: t, bare: t, names: null };
      if (judge(P, p, g, m[1], m.index)) return say(p, t, m.index);
    }
    if (go || !/\.(?:html?|j2|jinja2?|txt)$/.test(p) || ![...names].some((n) => t.includes(n))) continue;
    const re = new RegExp(`\\{\\{-?\\s?([\\w.]{1,80})\\s?\\|\\s?(?:${[...names].join("|")})\\b([^}]{0,60})\\}\\}|\\{\\{-?\\s?(?:${[...names].join("|")})\\(\\s?([\\w.]{1,80})\\s?\\)|\\{%-?\\s?(?:${[...names].join("|")})\\s([\\w.]{1,80})\\s?-?%\\}`, "g");
    const g = { text: quietPage(t), code: t, bare: t, names: null };
    for (const m of g.text.matchAll(re)) {
      if (cleans(m[2]?.replace(/\|\s?safe/, "") ?? "")) continue;
      const r = judge(P, p, g, m[1] ?? m[3] ?? m[4], m.index);
      if (r) return say(p, t, m.index);
    }
  }
}

/** Plain PHP: what is echoed or printed between tags, and what is added to a string that is echoed later. */
function phpEcho(P, f, say) {
  if (!/<\/?[a-z]/i.test(f.text) || /application\/json|text\/(?:plain|csv)|PHP_SAPI|\$argv/.test(f.text) || /array_map\(\s?["'](?:htmlspecialchars|htmlentities|strip_tags|h|e)["']/.test(f.text)) return;
  let left = 500;
  // (WordPress cleans a comment before it keeps it)
  const one = (at, x) => !/\bcomment_(?:content|author)\b/.test(x) && say(at, x);
  const inText = (at, s) => {
    for (const y of s.matchAll(/\{(\$[\w>[\]'-]{2,80})\}|(\$\w{1,40}(?:->\w{1,40}|\[\w{1,40}\]))/g)) one(at + y.index, y[1] ?? y[2]);
  };
  const joined = (at, e) => {
    if (/\?|=>/.test(e.replace(/\?\?|\?->/g, ""))) return;
    for (const x of e.matchAll(/"((?:[^"\\]|\\.){0,600})"/g)) inText(at + x.index + 1, x[1]);
    for (const x of e.replace(/"(?:[^"\\]|\\.){0,600}"|'(?:[^'\\]|\\.){0,600}'(?!\])/g, (s, i, all) => (all[i - 1] === "[" ? s : " ")).split(/\s?[.,](?=\s|\$|\w+\()\s?/)) if (/\$\w/.test(x) && !/^\s*\(int\)/.test(x)) one(at, x);
  };
  // a string of its own may go into a mail
  const mail = MAIL.test(f.text) || /\bmail\s?\(/.test(f.text);
  for (const m of f.text.matchAll(/<\?=\s?([^?\n]{1,300}?);?\s?\?>|\becho\s([^;]{1,900});|\$\w{1,40}\s?\.=\s?([^;]{1,900});/g)) {
    if (!left--) return;
    const e = m[1] ?? m[2] ?? m[3];
    if (/^<<</.test(e) || (m[3] && (mail || !/<\/?[a-z]/i.test(e)))) continue;
    joined(m.index + m[0].indexOf(e), e);
  }
  for (const m of f.text.matchAll(/\b(s?printf)\s?\(\s{0,20}(?=["'][^;]{0,400}<\/?[a-z])/gi)) {
    if (!left--) return;
    if (m[1] === "sprintf" && mail) continue;
    const at = m.index + m[0].length;
    const { bare } = mask(f.text.slice(at, at + 1500));
    for (let i = exprEnd(bare, 0) + 1; i > 0 && bare[i - 1] === ","; ) {
      const end = exprEnd(bare, i);
      one(at + i, f.text.slice(at + i, at + end).trim());
      i = end + 1;
    }
  }
  if (!mail) for (const m of f.text.matchAll(/<<<"?([A-Za-z_]\w{0,20})"?\r?\n/g)) {
    if (!left--) return;
    const from = m.index + m[0].length;
    const near = f.text.slice(from, from + 4000);
    const end = near.search(new RegExp(`^[ \\t]*${m[1]}\\b`, "m"));
    if (end > 0 && /<\/?[a-z]/i.test(near.slice(0, end))) inText(from, near.slice(0, end));
  }
}

// ------------------------------------------------------------------------------------------------- messages between windows

const HTML_SINK = /\.(?:innerHTML|outerHTML)\s?\+?=(?!=)\s?|\.insertAdjacentHTML\s?\(\s?["'`][\w ]{0,20}["'`]\s?,\s?|\bdocument\.write(?:ln)?\s?\(\s?|(?<![\w$.])eval\s?\(\s?|\bnew\sFunction\s?\(\s?|\$\([^()\n]{1,60}\)\.(?:html|append|prepend)\s?\(\s?|\.createContextualFragment\s?\(\s?|(?<![\w$])location(?:\.href)?\s?=(?!=)\s?|\blocation\.(?:assign|replace)\s?\(\s?|\bwindow\.open\s?\(\s?/g;

/** A listener for messages of other windows that puts what they say on the page, and never looks who sent them. */
function listeners(add, f, file) {
  if (!/["'`](?:window:)?message["'`]|onmessage/.test(f.code) || !/\bdata\b/.test(f.code) || /acquireVsCodeApi|importScripts|\bpluginMessage\b|chrome\.runtime|browser\.runtime/.test(f.code)) return;
  const re = /(?<![\w$.])(?:(?:window|globalThis|top|parent)\s?\.\s?)?(?:addEventListener\s?\(\s{0,20}["'`]message["'`]\s?,\s{0,20}|onmessage\s?=\s?\{?\s?)|\$\(\s?window\s?\)\.on\(\s?["']message["']\s?,\s?|\buseEventListener\(\s?["']message["']\s?,\s?|<svelte:window[^>]{0,200}?\bon:?message=\{\s?|@HostListener\(\s?["']window:message["'][^)]{0,60}\)\s{0,20}/g;
  let left = 60;
  for (const m of f.code.matchAll(re)) {
    if (!left--) return;
    if (/^onmessage/.test(m[0]) && !/<svelte:window[^>]{0,200}$/.test(f.code.slice(Math.max(0, m.index - 220), m.index))) continue;
    const from = m.index + m[0].length;
    const h = handler(f, from);
    if (!h) continue;
    const { params, at, body } = h;
    const bare = f.bare.slice(at, at + body.length);
    const ev = /^\s?(?:\{|([\w$]+))/.exec(params)?.[1];
    if (/\borigin\b|\bsource\b/.test(params) || /isTrusted|\.ports\b|\btrusted|allowed/i.test(bare)) continue;
    // an address that only has to contain, start or end with a name is one anybody can register
    const loose = /\borigin\??\.(?:includes|indexOf|match|search)\(\s?["'`/]|\borigin\??\.startsWith\(\s?["'`]https?:\/\/[\w.-]+["'`]|\borigin\??\.endsWith\(\s?["'`][\w-]+\.[\w.]+["'`]/.exec(body);
    if (!loose && ev && new RegExp(`(?<![\\w$.])${ev.replace(/\$/g, "\\$")}\\??\\.(?:originalEvent\\.)?(?:origin|source)\\b|\\{[^{}]{0,80}\\b(?:origin|source)\\b[^{}]{0,80}\\}\\s?=\\s?${ev.replace(/\$/g, "\\$")}\\b|[\\w$]\\(\\s?${ev.replace(/\$/g, "\\$")}\\s?[,)]`).test(bare)) continue;
    // the names that hold what the message says
    const said = new Set(ev ? [] : [...params.matchAll(/\bdata\s?(?::\s?(\w+))?/g)].map((x) => x[1] ?? "data"));
    const sent = (e) => (ev ? new RegExp(`(?<![\\w$.])${ev.replace(/\$/g, "\\$")}\\??\\.(?:originalEvent\\.)?data\\b`).test(e) : false) || [...said].some((n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, "\\$")}\\b(?!\\s?:)`).test(e));
    for (let go = 0; go < 3; go++) for (const d of bare.matchAll(/\b(?:const|let|var)\s+(\{[^{}=]{1,200}\}|[\w$]+)\s?(?::[^=\n]{1,80})?=\s?([^;\n]{1,200})/g)) if (sent(d[2])) for (const n of d[1].matchAll(/(?:^|[{,\s])(?:[\w$]+\s?:\s?)?([\w$]+)\s?(?=[,}]|$)/g)) said.add(n[1]);
    const line = (i) => add("message-html", place(file, f.text, i, loose ? { note: "the check on origin lets other sites through: compare the whole address with ===" } : {}));
    let hit = false;
    for (const s of bare.matchAll(HTML_SINK)) {
      const i = at + s.index + s[0].length;
      const e = f.code.slice(i, exprEnd(f.bare, i, 1500));
      // an address with a start of its own cannot carry a script
      if (/location|window\.open/.test(s[0]) && (/^\s?["'`][^$]/.test(e) || /new URL|startsWith|\.test\(|includes\(|\.has\(/.test(bare))) continue;
      if (!sent(f.bare.slice(i, i + e.length)) || cleans(e)) continue;
      line(at + s.index);
      hit = true;
      break;
    }
    // setHtml(event.data.html), and the page prints html as it is
    if (!hit) for (const s of bare.matchAll(/(?<![\w$.])set([A-Z][\w$]*)\(([^()\n]{1,200})/g)) {
      const name = s[1][0].toLowerCase() + s[1].slice(1);
      if (!sent(s[2]) || cleans(s[2])) continue;
      if (new RegExp(`__html\\s?:\\s?${name.replace(/\$/g, "\\$")}\\s?\\}`).test(f.code)) {
        line(at + s.index);
        hit = true;
        break;
      }
    }
    if (!hit) for (const s of bare.matchAll(/(?<![\w$.])([A-Za-z_]\w{0,40})(?:\.value)?\s?=(?![=>])\s?([^;\n]{1,200})/g)) {
      if (!sent(s[2]) || cleans(s[2]) || !new RegExp(`(?:v-html="|:innerHTML="|\\{@html\\s|set:html=\\{)\\s?${s[1]}\\s?["}]`).test(f.code)) continue;
      line(at + s.index);
      break;
    }
  }
}

/** The function given at `i`, written there or by name: { params, at, body }. */
const handler = (f, i) => {
  const name = /^\s?(?:this\.)?([A-Za-z_$][\w$]*)\s?[,)};\n]/.exec(f.bare.slice(i, i + 200))?.[1];
  return name ? named(f, name) : handlerAt(f, i);
};
/** The file's own function of that name, or null. */
function named(f, name) {
  const n = dollar(name);
  const d = new RegExp(`\\bfunction\\s+${n}\\s?\\(|\\b(?:const|let|var)\\s+${n}\\s?(?::[^=\\n]{1,120})?=\\s?(?:\\w+\\(\\s?)?|^[ \\t]*(?:private\\s|async\\s)?${n}\\s?(?==\\s?\\(|\\([^()\\n]{0,80}\\)\\s?(?::\\s?\\w+\\s?)?\\{)`, "m").exec(f.bare);
  if (!d) return null;
  return handlerAt(f, d.index + d[0].length - (d[0].endsWith("(") && /^function/.test(d[0]) ? 1 : 0));
}
function handlerAt(f, from) {
  const head = /^\s?=?\s?(?:async\s)?(?:function\b[\s\w$]{0,40}|[A-Za-z_$][\w$]*\s?(?=\())?(?:\(([^()]{0,300})\)|([\w$]+))\s?(?::\s?[\w<>]{1,40}\s?)?(?:=>)?\s{0,3}/.exec(f.bare.slice(from, from + 500));
  if (!head) return null;
  const at = from + head[0].length;
  const end = f.bare[at] === "{" ? closing(f.bare, at + 1) + 1 : exprEnd(f.bare, at);
  return end - at > 20_000 ? null : { params: head[1] ?? head[2] ?? "", at, body: f.code.slice(at, end) };
}

// ------------------------------------------------------------------------------------------------- XML

const FROM_OUTSIDE = /MultipartFile|@RequestBody|@RequestParam|HttpServletRequest|HttpExchange|@Path\b|@POST|FilePart|Part\s|InputStreamResource|HttpClient|RestTemplate|@Controller|@RestController|RoutingContext|call\.receive/;
const XML_OFF = /disallow-doctype-decl|external-general-entities|SUPPORT_DTD|SUPPORTING_EXTERNAL|ACCESS_EXTERNAL|FEATURE_SECURE_PROCESSING|setEntityResolver|setXMLResolver|setExpandEntityReferences\(\s?false|javax\.xml\.stream\.(?:supportDTD|isSupportingExternalEntities)|setFeature\(/;

function xml(P, add, file, text) {
  const say = (i) => add("xml-entities", place(file, text, i));
  if (/\.(?:java|kt)$/.test(file)) {
    const on = /\.set(?:ProcessExternalEntities|SupportDtd)\(\s?true\s?\)/.exec(text);
    if (on) return say(on.index);
    if (!/(?:DocumentBuilderFactory|SAXParserFactory|XMLInputFactory|SAXBuilder|SAXReader|XMLReaderFactory)\b/.test(text) || XML_OFF.test(text)) return;
    const f = P.masked(file);
    const m = /(?:DocumentBuilderFactory|SAXParserFactory|XMLInputFactory)\s?\.\s?new(?:DefaultInstance|DefaultNSInstance|NSInstance|Instance|Factory)\s?\(|\b(?:new\s)?(?:SAXBuilder|SAXReader)\s?\(\s?\)|XMLReaderFactory\.createXMLReader\(/.exec(f.bare);
    if (!m || !/\.(?:parse|build|read|createXML(?:Stream|Event)Reader)\s?\(/.test(f.bare) || /getResource(?:AsStream)?\(|ClassPathResource|@Test\b/.test(f.bare)) return;
    const name = /\b(?:class|object|record)\s+(\w+)/.exec(f.bare)?.[1];
    const reached = FROM_OUTSIDE.test(f.bare) || (name && [...P.files].some(([p, t]) => p !== file && /\.(?:java|kt)$/.test(p) && t.includes(name) && FROM_OUTSIDE.test(t)));
    if (reached) say(m.index);
  } else if (/\.py$/.test(file)) {
    if (!/resolve_entities\s?=\s?True|load_dtd\s?=\s?True|feature_external_ges/.test(text) || /defusedxml/.test(text)) return;
    const f = noHash(text);
    for (const m of f.matchAll(/XMLParser\(([^()]{0,300})\)|setFeature\(\s?(?:\w+\.){0,3}feature_external_ges\s?,\s?(?:True|1)/g)) if (!m[1] || /resolve_entities\s?=\s?True|load_dtd\s?=\s?True(?![\s\S]*resolve_entities\s?=\s?False)/.test(m[1])) say(m.index);
  } else if (/\.php$/.test(file)) {
    if (!/LIBXML_NOENT|LIBXML_DTDLOAD|substituteEntities|libxml_disable_entity_loader\(\s?false/i.test(text) || /libxml_set_external_entity_loader|libxml_disable_entity_loader\(\s?true/i.test(text)) return;
    const f = P.masked(file).code;
    for (const m of f.matchAll(/(?:loadXML|simplexml_load_string|simplexml_load_file|->load|new\s\\?SimpleXMLElement|->XML|->open)\s?\(([^;]{1,300})(?:LIBXML_NOENT|LIBXML_DTDLOAD)/gi)) if (/\$/.test(m[1])) say(m.index);
    for (const m of f.matchAll(/=\s?(?:\w+\s?\|\s?){0,4}(?:LIBXML_NOENT|LIBXML_DTDLOAD)\b/g)) if (/(?:loadXML|simplexml_load_string|->XML)\s?\([^;]{0,200}\$/i.test(f)) say(m.index);
    for (const m of f.matchAll(/->substituteEntities\s?=\s?true/gi)) say(m.index);
  } else if (/\.rb$/.test(file)) {
    if (!/noent|NOENT|dtdload|DTDLOAD/.test(text) || !/Nokogiri/.test(text)) return;
    const f = noHash(text);
    for (const m of f.matchAll(/\.(?:noent|dtdload)\b|ParseOptions::(?:NOENT|DTDLOAD)|\bNOENT\b/g)) return say(m.index);
  } else if (/\.cs$/.test(file)) {
    if (!/XmlUrlResolver/.test(text) || !/DtdProcessing\.Parse|XmlDocument/.test(text)) return;
    const f = P.masked(file).code;
    const m = /XmlResolver\s?=\s?new\s(?:System\.Xml\.)?XmlUrlResolver/.exec(f);
    if (m) say(m.index);
  } else if (/\.[cm]?[jt]s$/.test(file)) {
    if (!/libxml/.test(text) || !/\bnoent\b|replaceEntities/.test(text)) return;
    const f = P.masked(file).code;
    for (const m of f.matchAll(/\bparseXml(?:String|Async)?\s?\([^;]{0,300}?(?:noent|replaceEntities)\s?:\s?true/g)) say(m.index);
  }
}

// ------------------------------------------------------------------------------------------------- settings that show the inside

const DEV = /(?:^|[/_.-])(?:local|dev|develop(?:ment)?|test(?:ing|s)?|ci|example|sample|demo|override|debug)(?:[/_.-]|$)/i;

/** A settings file in YAML or .properties, one line a setting: [{ key: "a.b.c", value, at }]. Lists are joined. */
function flat(text, yaml) {
  const out = [];
  const stack = [];
  let at = 0;
  for (const l of text.split("\n")) {
    const here = at;
    at += l.length + 1;
    if (/^\s*(?:#|$)/.test(l)) continue;
    if (!yaml) {
      const i = l.indexOf("=");
      if (i > 0) out.push({ key: l.slice(0, i).trim().toLowerCase(), value: l.slice(i + 1).trim(), at: here });
      continue;
    }
    if (/^---/.test(l)) {
      stack.length = 0;
      out.push({ key: "---", value: "", at: here });
      continue;
    }
    const ind = /^ */.exec(l)[0].length;
    const item = /^ *- +(.*)$/.exec(l);
    if (item && !/^["']?[\w.-]+["']?\s?:\s/.test(item[1])) {
      if (out.length) out.at(-1).value += ` ${item[1]}`;
      continue;
    }
    const m = /^ *["']?([\w.\-[\]]+)["']?\s?:(?:\s+(.*))?$/.exec(l);
    if (!m) continue;
    while (stack.length && stack.at(-1).ind >= ind) stack.pop();
    stack.push({ ind, key: m[1] });
    if (stack.length > 40) return out;
    out.push({ key: stack.map((s) => s.key).join(".").toLowerCase(), value: (m[2] ?? "").replace(/\s#.*$/, "").trim(), at: here });
  }
  return out;
}

function spring(P, add) {
  const list = [...P.repo.conf, ...P.files].filter(([p]) => /(?:^|\/)(?:application|bootstrap)(?:-(\w+))?\.(?:ya?ml|properties)$/.test(p) && !DEV.test(p));
  if (!list.length) return;
  const java = [...P.files].filter(([p]) => /\.(?:java|kt)$/.test(p)).map(([, t]) => t);
  // the pages have a check of their own
  const kept = java.some((t) => /EndpointRequest\b|["']\/?(?:actuator|manage(?:ment)?)\/?\*{0,2}["'][^;.]{0,80}\)\s{0,40}\.\s?(?:hasRole|hasAnyRole|hasAuthority|hasAnyAuthority|denyAll|hasIpAddress|access)\b/.test(t));
  for (const [file, text] of list) {
    const yaml = !file.endsWith(".properties");
    let docs = [[]];
    for (const s of flat(text, yaml)) s.key === "---" ? docs.push([]) : docs.at(-1).push(s);
    docs = docs.filter((d) => !d.some((s) => /on-profile$|^spring\.profiles$/.test(s.key) && /dev|local|test/i.test(s.value)));
    const all = docs.flat();
    const get = (k) => all.find((s) => s.key === k);
    const open = get("management.endpoints.web.exposure.include");
    const apart = get("management.server.port") ?? get("management.server.address");
    const shut = get("management.endpoints.web.exposure.exclude")?.value ?? "";
    if (open && !kept && !apart && /\*|\benv\b|heapdump|configprops/.test(open.value) && !(/\*/.test(shut) || (/env/.test(shut) && /heapdump/.test(shut)))) add("actuator-open", place(file, text, open.at));
    const trace = get("server.error.include-stacktrace");
    if (trace && /^["']?always/.test(trace.value)) add("errors-shown", place(file, text, trace.at));
  }
}

/** Debug switched on where the live site is described. */
function debugSettings(P, add) {
  for (const [file, text] of P.repo.conf) {
    if (DEV.test(file)) continue;
    const live = /(?:^|\/)(?:Dockerfile[\w.-]*|Containerfile|fly\.toml|render\.yaml|railway\.\w+|app\.ya?ml|vercel\.json|serverless\.ya?ml|wrangler\.\w+)$/i.test(file) || /(?:^|[/._-])(?:prod|production|live|k8s|kubernetes|helm|deploy(?:ment)?)(?:[/._-])/i.test(file);
    // the setting for the live site stands next to it
    if (!live || /\bproduction["']?\s?[:\]]|\b(?:APP_ENV|FLASK_ENV|ASPNETCORE_ENVIRONMENT|RAILS_ENV)["']?\s?[:= ]\s?["']?prod/i.test(text)) continue;
    for (const m of text.matchAll(/^[^#\n]{0,80}?\b(APP_DEBUG|FLASK_DEBUG|DJANGO_DEBUG|SYMFONY_DEBUG|FLASK_ENV|APP_ENV|ASPNETCORE_ENVIRONMENT|RAILS_ENV|WP_DEBUG_DISPLAY)["']?\s?[:= ]\s?["']?(\w+)/gm)) {
      const on = /DEBUG/.test(m[1]) ? /^(?:1|true|on|yes)$/i.test(m[2]) : /^(?:dev|development)$/i.test(m[2]);
      // a stage of the image that is built for developers only
      const stage = [...text.slice(0, m.index).matchAll(/^FROM\s+[^\n]{1,200}?\sAS\s+([\w-]+)/gim)].at(-1)?.[1];
      if (on && !/dev|test|local|debug/i.test(stage ?? "")) add("debug-live", place(file, text, m.index));
    }
  }
  for (const [file, text] of P.files) {
    if (/(?:^|\/)config\/environments\/production\.rb$/.test(file)) {
      for (const m of noHash(text).matchAll(/consider_all_requests_local\s?=\s?true/g)) add("debug-live", place(file, text, m.index));
    } else if (/(?:^|\/)(?:settings|config)\/(?:prod|production|live)\.py$/.test(file)) {
      for (const m of noHash(text).matchAll(/^DEBUG\s?=\s?True\s?$/gm)) add("debug-live", place(file, text, m.index));
    } else if (/(?:^|\/)config\/bundles\.php$/.test(file)) {
      for (const m of text.matchAll(/^[^/#\n]{0,120}(?:WebProfilerBundle|DebugBundle)::class\s?=>\s?\[[^\]\n]{0,120}["'](?:all|prod)["']\s?=>\s?true/gm)) add("debug-live", place(file, text, m.index));
    } else if (/(?:^|\/)config\/debugbar\.php$/.test(file)) {
      for (const m of text.matchAll(/^\s{0,8}["']enabled["']\s?=>\s?(?:true|env\(\s?["']\w+["']\s?,\s?true\s?\))/gm)) add("debug-live", place(file, text, m.index, { note: "the debug bar shows every visitor the queries and the session" }));
    } else if (/TelescopeServiceProvider\.php$/.test(file)) {
      const m = /viewTelescope["'][\s\S]{0,160}?(?:=>\s?true\b|return\s+true\s?;)/.exec(text);
      if (m) add("debug-live", place(file, text, m.index, { note: "/telescope shows every request, query and mail to anyone" }));
    } else if (/\.ini$/.test(file) && !DEV.test(file)) {
      for (const m of text.matchAll(/^\s{0,4}display_errors\s?=\s?(?:On|1|true|stdout)\s?$/gim)) add("errors-shown", place(file, text, m.index));
    } else if (/\.cs$/.test(file) && /UseDeveloperExceptionPage/.test(text) && !/IsDevelopment|IsProduction|EnvironmentName|#if\s+DEBUG/.test(text)) {
      add("debug-live", place(file, text, text.search(/UseDeveloperExceptionPage/)));
    } else if (/\.go$/.test(file) && /"net\/http\/pprof"/.test(text)) {
      const m = /http\.ListenAndServe\(\s?"(?:0\.0\.0\.0)?:\d+"\s?,\s?nil\s?\)/.exec(P.masked(file).code);
      if (m) add("debug-live", place(file, text, text.indexOf('"net/http/pprof"'), { note: "/debug/pprof is served on the same port as the site" }));
    }
  }
}

const GUARD_ENV = /NODE_ENV|isDev|\bdev\b|(?:show|include|expose|with)_?(?:stack|trace|errors?|details)|verbose|is_dev|isProd|development|production|\bDEBUG\b|\bdebug\b|__DEV__|IsDevelopment|APP_ENV|Rails\.env|environment/i;
/** An error's whole trace, and the calls that send an answer, in each language. */
const TRACE = /\b(?:err|error|e|ex|exc|exception|cause)\??\.(?:stack|backtrace|full_message|StackTrace)\b|\btraceback\.format_(?:exc|exception|tb)\(|->getTraceAsString\(|\bdebug\.Stack\(|\bExceptionUtils\.getStackTrace\(|\b(?:e|ex|exc|exception)\.getStackTrace\(\s?\)|\.printStackTrace\(\s?(?:\w+\.getWriter\(|new\sPrintWriter\(\s?\w+\.get)|\b(?:ex|exception)\.ToString\(\)/g;
const ANSWERS = /(?:^|\.)(?:json|send|end|jsonify|JSONResponse|JsonResponse|HttpResponse|HTMLResponse|PlainTextResponse|Response|make_response|HTTPException|render|WriteAsync|WriteAsJsonAsync|Problem|StatusCode|BadRequest|Text|Json|body|ResponseEntity|JsonResponse|respond|Encode)$|^(?:http\.Error|w\.Write|ctx\.body|echo|print|die|exit)$/;
const KEEPS = /log|console|print(?:ln|f)$|capture|report|track|insert|save|create|notify|sentry|alert|slack|mail/i;

const SAYS = /^\s{0,80}(?:echo|print|die|exit)\b/;

/** The name of the object a trace is put in: `const body = { ... stack: err.stack }`, `$body = [`, `body := map[string]any{`. */
const HOLDS = /(?:^|[\s;{(])\$?(\w{1,40})\s?(?::\s?[\w<>[\]{}|, ]{1,60}?)?\s?:?=\s?(?:new\s?(?:\w{1,40}(?:<[^>\n]{0,40}>)?(?:\(\))?\s?)?|(?:map\[string\](?:any|interface\s?\{\})|\w{1,20}\.(?:H|Map))\s?)?$/;
/** The one line that puts it there: `body.stack = err.stack`, `body["trace"] = `, `body.put("trace", `. */
const PUTS = /(?:^|[\n;{])\s{0,40}\$?(\w{1,40})(?:\.\w{1,40}\s?=|\[["']?\w{0,40}["']?\]\s?=|\.(?:put|Add|setProperty|addProperty)\(\s?["'][^"'\n]{0,40}["']\s?,)\s?(?:String\(\s?|string\(\s?|str\(\s?)?$/;
/** An answer is sent by the answer itself: channel.send(err.stack) is a message to the team. */
const SENDER = /^(?:res\w*|\w*[rR]es(?:ponse|p)?|reply|rep|ctx|c|context|h|w|rw|writer)\b/;

/**
 * Whether what stands at `i` goes into an answer: the calls around it, innermost first, or the statement it is in. The
 * name of the object it is put in, when that is what happens to it.
 */
function answered(bare, i, lang) {
  const put = PUTS.exec(bare.slice(Math.max(0, i - 140), i))?.[1];
  if (put) return put;
  let d = 0;
  for (let k = i - 1; k >= 0 && i - k < 900; k--) {
    const ch = bare[k];
    if (")]}".includes(ch)) d++;
    else if ("([{".includes(ch)) {
      if (d) {
        d--;
        continue;
      }
      const before = bare.slice(Math.max(0, k - 120), k);
      // (in Python content={ is a value handed over by name, not a name that is set)
      const into = ch === "(" || (lang === "py" && !/\s=\s?$/.test(before)) ? null : HOLDS.exec(before)?.[1];
      if (into) return into;
      if (lang === "php" && ch === "{" && SAYS.test(bare.slice(k + 1, i))) return true;
      if (ch === "{" && (/\breturn\s?$/.test(before) || (lang === "rb" && /\bjson:\s?$/.test(before)))) return lang === "py" || lang === "rb";
      if (ch !== "(") continue;
      const callee = /((?:new\s)?[\w$]+(?:(?:\.|->|::)[\w$]+|\([^()\n]{0,40}\)(?=\.|->)){0,6})\s?$/.exec(before)?.[1]?.replace(/^new\s/, "").replace(/->|::/g, ".").replace(/\([^()]*\)/g, "") ?? "";
      // (Go writes an answer and a log line with the same call: the first value says which)
      if (/^fmt\.Fprint(?:f|ln)?$/.test(callee)) return /^\s?(?:w|rw|res|resp|rsp|writer|\w+\.Writer)\s?,/.test(bare.slice(k + 1, k + 60));
      // print shows a visitor something in PHP only
      if (lang !== "php" && /^(?:p?print|puts|die|exit)$/.test(callee)) return false;
      if (/\.(?:send|end|reply)$/.test(callee) && !SENDER.test(callee)) return false;
      if (ANSWERS.test(callee) && !/^console/.test(callee)) return true;
      if (KEEPS.test(callee)) return false;
    } else if (!d && ch === ";") return lang === "php" && SAYS.test(bare.slice(k + 1, i));
  }
  return false;
}
function traces(P, add, file, text) {
  if (!/\.(?:[cm]?[jt]s|py|rb|php|go|java|kt|cs)$/.test(file) || !/\.stack\b|format_(?:exc|tb)|getTraceAsString|backtrace|full_message|StackTrace|debug\.Stack|printStackTrace|\.ToString\(\)/.test(text)) return;
  const lang = /\.(\w+)$/.exec(file)[1];
  const bare = /^(?:py|rb)$/.test(lang) ? noHash(text) : P.masked(file).bare;
  // a server only this machine can reach shows them to its developer
  if (/127\.0\.0\.1|["']localhost["']/.test(text)) return;
  let left = 100;
  for (const m of bare.matchAll(TRACE)) {
    if (!left--) return;
    if (GUARD_ENV.test(text.slice(Math.max(0, m.index - 700), m.index + 260).replace(/\bdebug\.(?:Stack|PrintStack)|runtime\/debug/g, ""))) continue;
    const goes = /^\.printStackTrace/.test(m[0]) || answered(bare, m.index, lang);
    if (goes === true) {
      add("errors-shown", place(file, text, m.index));
      continue;
    }
    // trace = traceback.format_exc(), sent a few lines on; or an object it is put in, sent whole
    const name = goes || /(?:^|\n)[ \t]*(?:const\s|let\s|var\s|String\s)?\$?(\w{1,40})\s?:?=\s?(?:str\(\s?|String\(\s?|string\(\s?|["']{2}\.join\(\s?|["']\\n["']\.join\(\s?)?$/.exec(bare.slice(Math.max(0, m.index - 80), m.index))?.[1];
    if (!name) continue;
    for (const x of bare.slice(m.index + m[0].length, m.index + 900).matchAll(new RegExp(`(?<![\\w.])\\$?${name}\\b(?!\\s?[=:.[(]|->)`, "g"))) {
      if (answered(bare, m.index + m[0].length + x.index, lang) !== true) continue;
      add("errors-shown", place(file, text, goes ? m.index : m.index + m[0].length + x.index));
      break;
    }
  }
}

// ------------------------------------------------------------------------------------------------- a stranger's words through a workflow

const EVENT_TEXT = String.raw`github\.(?:event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label))|comment\.body|review\.body|discussion\.(?:title|body)|head_commit\.message|workflow_run\.(?:head_branch|display_title))|head_ref)`;
const PAYLOAD = /context\.payload\.(?:issue|comment|pull_request|review|discussion|workflow_run)\??\.(?:title|body|head\.ref|head\.label|head_branch|display_title)|context\.payload\.head_commit\??\.message/;
const SECRETS_TRIGGER = /\b(?:pull_request_target|issues|issue_comment|discussion|discussion_comment|workflow_run)\b/;
/** Actions whose outputs are what a stranger wrote, as they wrote it. */
const PARSERS = /^(?:stefanbuck\/github-issue-parser|peter-murray\/issue-(?:forms-)?body-parser-action|zentered\/issue-forms-body-parser|issue-ops\/parser|cssnr\/parse-issue-form-action|actions-ecosystem\/action-regex-match|xt0rted\/pull-request-comment-branch|tj-actions\/(?:changed-files|branch-names))@/;
/** A shell line that leaves only letters, numbers, or a yes or no. */
const NARROWS = /\btr\s+-\w*[cd]\w*|sed\s[^|\n]*\[\^|grep\s+-\w*[oqEP]|\bsha\d*sum|\bwc\b|\bjq\b[^|\n]*(?:length|test)|printf\s+['"]?%q|\bcut\s+-c1?-?\d\b/;

/** A workflow's jobs and steps by its indentation: enough to follow one value. */
function stepsOf(text) {
  const jobs = [];
  const top = { env: [], on: "" };
  let job = null;
  let step = null;
  let inJobs = false;
  let block = null; // { ind, kind, to }
  let at = 0;
  const lines = text.split("\n");
  if (lines.length > 6000) return { jobs, top };
  for (const [n, l] of lines.entries()) {
    const here = at;
    at += l.length + 1;
    if (!l.trim() || /^\s*#/.test(l)) continue;
    let ind = /^ */.exec(l)[0].length;
    if (block && ind <= block.ind) block = null;
    if (block?.kind === "script") {
      block.to.push({ text: l, at: here, line: n });
      continue;
    }
    if (block?.kind === "map") {
      const kv = /^\s*(?:-\s+)?["']?([\w.-]+)["']?\s?:\s*(.*)$/.exec(l);
      if (kv) block.to.push({ name: kv[1], value: kv[2], at: here });
      continue;
    }
    if (ind === 0) {
      inJobs = /^jobs\s?:/.test(l);
      job = step = null;
      if (/^env\s?:/.test(l)) block = { ind: 0, kind: "map", to: top.env };
      if (/^["']?on["']?\s?:/.test(l)) (top.on += l), (block = { ind: 0, kind: "script", to: (top.lines = []) });
      continue;
    }
    if (!inJobs) continue;
    const jobName = ind === 2 || (!job && ind > 0) ? /^ +([\w-]+)\s?:\s*$/.exec(l)?.[1] : null;
    if (jobName && (!job || ind <= job.ind)) {
      job = { name: jobName, ind, env: [], outputs: [], matrix: [], steps: [], guard: "" };
      jobs.push(job);
      step = null;
      continue;
    }
    if (!job) continue;
    const item = /^( *- +)(.*)$/.exec(l);
    let rest = l.trim();
    if (item && job.inSteps !== undefined && ind >= job.inSteps && (!step || ind <= step.ind)) {
      step = { ind, id: null, uses: "", env: [], with: [], lines: [], guard: "" };
      job.steps.push(step);
      rest = item[2];
      ind = item[1].length;
    }
    const kv = /^([\w-]+)\s?:\s*(.*)$/.exec(rest);
    if (!kv) continue;
    const [, k, v] = kv;
    const o = step ?? job;
    if (step && k === "id") step.id = v.replace(/["']/g, "").trim();
    else if (k === "uses") o.uses = v.replace(/["']/g, "").trim();
    else if (k === "if") o.guard += v;
    else if (k === "env" || k === "with" || (!step && (k === "outputs" || k === "matrix"))) block = { ind, kind: "map", to: (o[k] ??= []) };
    else if (!step && k === "steps") job.inSteps = ind;
    else if (step && (k === "run" || k === "script")) {
      if (/^[|>]/.test(v)) block = { ind, kind: "script", to: step.lines };
      else step.lines.push({ text: v, at: here, line: n });
    }
    // (with: script: | is inside the map above)
    if (block?.kind === "map" && k === "with") block.kind = "with";
    if (block?.kind === "with") block = { ind, kind: "map", to: step?.with ?? [], step };
  }
  for (const j of jobs) for (const s of j.steps) scriptOf(s, lines);
  top.on += (top.lines ?? []).map((x) => x.text).join("\n");
  return { jobs, top };
}
/** github-script's own code: the lines under `script: |` of a step's `with`. */
function scriptOf(step, lines) {
  const k = step.with.findIndex((x) => x.name === "script");
  if (k < 0) return;
  const w = step.with[k];
  if (!/^[|>]/.test(w.value)) return step.lines.push({ text: w.value, at: w.at });
  let at = 0;
  let ind = -1;
  for (const l of lines) {
    const here = at;
    at += l.length + 1;
    if (here < w.at) continue;
    const i = /^ */.exec(l)[0].length;
    if (here === w.at) ind = i;
    else if (l.trim() && i <= ind) break;
    else step.lines.push({ text: l, at: here });
  }
  step.js = true;
}

const only = (e) => /^\$\{\{\s*([\w.-]+)\s*(?:\|\|\s*'[^']*'\s*)?\}\}$/.exec(e.trim().replace(/^["']|["']$/g, ""))?.[1] ?? null;
const anyRef = (e) => [...e.matchAll(/\$\{\{\s*(?:format\([^}]{0,80}?,\s*)?([\w.-]+)\s*(?:\|\|[^}]{0,60})?\)?\s*\}\}/g)].map((m) => ({ ref: m[1], i: m.index }));

function workflows(P, add) {
  const direct = new RegExp(`^${EVENT_TEXT}$`);
  const conf = [...P.repo.conf].filter(([p]) => /(?:^|\/)(?:\.github\/.+|action)\.ya?ml$/.test(p) || /(?:^|\/)action\.ya?ml$/.test(p));
  // actions and workflows of the project's own that paste an input into a script
  const pastes = new Map();
  for (const [p, t] of conf) {
    const got = [];
    if (/^[ \t]*using\s?:\s?["']?composite/m.test(t) || /\bworkflow_call\b/.test(t)) {
      let run = -1;
      let at = 0;
      for (const l of t.split("\n")) {
        const ind = l.length - l.trimStart().length;
        if (/^\s*(?:-\s*)?(?:run|script)\s*:/.test(l)) run = ind;
        else if (run >= 0 && l.trim() && ind <= run) run = -1;
        if (run >= 0 && !/^\s*#/.test(l)) for (const m of l.matchAll(/\$\{\{\s*(?:github\.event\.)?inputs\.([\w-]+)\s*\}\}/g)) got.push({ name: m[1], at: at + m.index });
        at += l.length + 1;
      }
    }
    if (got.length) pastes.set(p, { text: t, got });
  }
  for (const [file, text] of conf) {
    if (!/(?:^|\/)\.github\/workflows\/[^/]+$/.test(file) || !SECRETS_TRIGGER.test(text) || !/github\.|context\.payload|GITHUB_HEAD_REF/.test(text)) continue;
    const { jobs, top } = stepsOf(text);
    if (!SECRETS_TRIGGER.test(top.on.replace(/#.*$/gm, ""))) continue;
    const tainted = new Map(); // "steps.job/id.out", "needs.job.out", "env.X" -> line
    for (let go = 0; go < 3; go++) for (const job of jobs) {
      const local = (ref) => direct.test(ref) || tainted.has(ref) || tainted.has(ref.replace(/^steps\.([\w-]+)\.outputs\./, `steps.${job.name}/$1.`)) || tainted.has(ref.replace(/^needs\.([\w-]+)\.outputs\./, "needs.$1.")) || (/^(?:env|matrix)\./.test(ref) && tainted.has(`${job.name}/${ref}`)) || ([...tainted.keys()].some((k) => k.endsWith(".*") && ref.replace(/^steps\.([\w-]+)\.outputs\./, `steps.${job.name}/$1.`).startsWith(k.slice(0, -1))));
      const holds = (v) => anyRef(v).some((x) => local(x.ref));
      if (/author_association|github\.actor\s*==|github\.triggering_actor\s*==|sender\.login\s*==|head\.repo\.full_name\s*==/.test(job.guard)) continue;
      for (const e of top.env) if (direct.test(only(e.value) ?? "")) tainted.set(`env.${e.name}`, e.at);
      for (const e of job.env) if (holds(e.value)) tainted.set(`${job.name}/env.${e.name}`, e.at);
      for (const e of job.matrix) if (/fromJSON\(\s*(?:needs|steps)\.[\w.-]+/i.test(e.value) && local(/fromJSON\(\s*([\w.-]+)/i.exec(e.value)[1])) tainted.set(`${job.name}/matrix.${e.name}`, e.at);
      for (const step of job.steps) {
        if (/author_association|github\.actor\s*==/.test(step.guard)) break;
        const env = new Set(step.env.filter((e) => holds(e.value)).map((e) => e.name));
        for (const k of tainted.keys()) if (/^(?:[\w-]+\/)?env\./.test(k) && (k.startsWith("env.") || k.startsWith(`${job.name}/`))) env.add(k.split("env.")[1]);
        const id = step.id ? `steps.${job.name}/${step.id}` : null;
        if (id && PARSERS.test(step.uses)) tainted.set(`${id}.*`, 0);
        // what the script pastes
        for (const l of step.lines) if (!/^\s*(?:#|\/\/)/.test(l.text)) for (const x of anyRef(l.text)) {
          if (direct.test(x.ref) || !local(x.ref)) continue;
          add("workflow-carried", place(file, text, l.at + x.i));
        }
        const own = /^\.\//.test(step.uses) ? step.uses.replace(/^\.\//, "").replace(/\/$/, "") : null;
        if (own) for (const p of [`${own}/action.yml`, `${own}/action.yaml`]) handed(p, step.with, holds);
        const script = step.lines.map((l) => l.text).join("\n");
        if (step.js || /github-script@/.test(step.uses)) jsOutputs(script, env, (name) => id && tainted.set(`${id}.${name}`, 0));
        else shellOutputs(script, env, holds, (name, kind) => (kind === "ENV" ? tainted.set(`${job.name}/env.${name}`, 0) : id && tainted.set(`${id}.${name}`, 0)));
      }
      if (job.uses && /^\.\//.test(job.uses)) handed(job.uses.replace(/^\.\//, ""), job.with ?? [], holds);
      for (const o of job.outputs) if (holds(o.value)) tainted.set(`needs.${job.name}.${o.name}`, o.at);
    }
    /** An action or a workflow of the project's own is handed a stranger's words, and pastes them. */
    function handed(to, given, holds) {
      const a = pastes.get(to);
      if (!a) return;
      for (const g of a.got) {
        const w = given.find((x) => x.name === g.name);
        if (w && holds(w.value)) add("workflow-carried", place(to, a.text, g.at, { from: `${file}:${text.slice(0, w.at).split("\n").length}` }));
      }
    }
  }
}

/** The outputs of a shell step that hold a stranger's words. */
function shellOutputs(script, env, holds, out) {
  // (GitHub sets this one itself: the name of the branch a pull request comes from)
  const vars = new Set([...env, "GITHUB_HEAD_REF"]);
  const uses = (t) => holds(t) || [...t.matchAll(/\$\{?(\w+)/g)].some((m) => vars.has(m[1])) || /\bgh\s+(?:pr|issue)\s+view\b[^\n]*--json\s+["']?[\w,]*(?:title|body|headRefName)[^\n]*(?:-q|--jq)\s+["']?\.(?:title|body|headRefName)/.test(t);
  let heredoc = null;
  for (const l of script.split("\n")) {
    if (NARROWS.test(l)) continue;
    const set = /^\s*(?:export\s+|local\s+)?(\w+)=(.*)$/.exec(l);
    if (set && uses(set[2])) vars.add(set[1]);
    const write = />>\s*["']?\$\{?GITHUB_(OUTPUT|ENV)\b/.exec(l);
    const start = /(?:echo|printf)\s+["']?(\w[\w-]*)<<\s*["']?\$?\{?\w+/.exec(l);
    if (start) heredoc = start[1];
    else if (heredoc && uses(l)) out(heredoc, /GITHUB_ENV/.test(script) && !/GITHUB_OUTPUT/.test(script) ? "ENV" : "OUTPUT"), (heredoc = null);
    if (write && !start) {
      const kv = /(?:echo|printf)\s+(?:-\w+\s+)?["']?(\w[\w-]*)=([^\n]*?)>>/.exec(l);
      if (kv && uses(kv[2])) out(kv[1], write[1]);
    }
  }
}

/** The outputs of a github-script step that hold a stranger's words. */
function jsOutputs(script, env, out) {
  const said = new Set();
  const uses = (t) => PAYLOAD.test(t) || /process\.env\.(\w+)/.test(t) && [...t.matchAll(/process\.env\.(\w+)/g)].some((m) => env.has(m[1])) || [...t.matchAll(/(?<![\w$.])([\w$]+)/g)].some((m) => said.has(m[1]));
  const plain = (t) => /^\s*(?:String\(\s*)?(?:\/|!)|\.test\(|\.length\b|\.includes\(|\.startsWith\(|Number\(|parseInt\(|===|\?\s*["'][^"']*["']\s*:|JSON\.stringify|replace\(\s*\/\[\^/.test(t);
  const lines = script.split("\n").filter((l) => !/^\s*\/\//.test(l));
  for (let go = 0; go < 3; go++) for (const [i, l] of lines.entries()) {
    const d = /^\s*(?:const|let|var)\s+(?:\{([^}=]{1,200})\}|\[([^\]=]{1,200})\]|([\w$]+))\s*=\s*(.*)$/.exec(l);
    if (!d) continue;
    // a small function counts by the lines it holds
    const more = /(?:=>|\)|\{)\s*\{?\s*$/.test(d[4]) ? lines.slice(i + 1, i + 5).join("\n") : "";
    if ((uses(d[4]) || (/=>/.test(d[4]) && uses(more))) && !plain(d[4])) for (const n of (d[1] ?? d[2] ?? d[3]).split(",")) said.add(n.split(":").at(-1).trim());
  }
  for (const m of lines.join("\n").matchAll(/core\.(?:setOutput|exportVariable)\(\s*["'`]([\w-]+)["'`]\s*,\s*([^\n]{1,300})/g)) if (uses(m[2]) && !plain(m[2])) out(m[1]);
}

// ------------------------------------------------------------------------------------------------- storage buckets

const PRIVATE = /(?:^|[^a-z])(?:documents?|docs?-private|invoices?|contracts?|leases?|receipts?|statements?|passports?|medical|patients?|health|records?|backups?|private|confidential|customers?|kyc|payrolls?|payslips?|tax(?:es)?|reports?|exports?|attachments?|scans?|letters?|prescriptions?|user-?(?:data|files|uploads)|tfstate|state|dumps?|resumes?|cvs?|claims?|signatures?|recordings?|transcripts?|identity|ids?-?(?:cards|scans)|logs?)(?:[^a-z]|$)/i;
const PUBLIC = /public|static|assets?|website|\bwww\b|\bcdn\b|images?|photos?|media|logos?|avatars?|frontend|\bweb\b|\bsite\b|downloads?|landing/i;

function buckets(P, add) {
  for (const [file, text] of P.repo.conf) {
    if (/\.tf$/.test(file)) terraform(P, add, file, text);
    else if (/\.ya?ml$|template\.json$/.test(file) && /AWS::S3::BucketPolicy/.test(text)) cloudformation(add, file, text);
  }
  for (const p of P.repo.paths) {
    if (!/(?:bucket|s3)[\w.-]*polic[\w.-]*\.json$|polic[\w.-]*(?:bucket|s3)[\w.-]*\.json$/i.test(p) || SKIPPED.test(p)) continue;
    const text = readOwn(P.repo.cwd, p, 200_000) ?? "";
    for (const i of openStatements(text)) if (PRIVATE.test(resources(text, i)) && !PUBLIC.test(resources(text, i))) add("bucket-read", place(p, text, i));
  }
  // MinIO's own command, and a bucket made in code
  for (const [p, text] of P.repo.conf) if (!DEV.test(p)) for (const m of text.matchAll(/\bmc\s(?:anonymous|policy)\sset\s(?:download|public)\s\S{1,40}\/([\w-]{1,60})/g)) if (PRIVATE.test(m[1]) && !PUBLIC.test(m[1])) add("bucket-read", place(p, text, m.index));
  for (const [p, text] of P.files) {
    if (!/publicReadAccess/.test(text) || TOOLING.test(p)) continue;
    for (const m of text.matchAll(/new\s(?:\w+\.)?Bucket\(\s{0,20}this\s?,\s?["'](\w{1,60})["'][^;]{0,600}?publicReadAccess\s?:\s?true/g)) {
      const n = m[1].replace(/([a-z])([A-Z])/g, "$1-$2");
      if (PRIVATE.test(n) && !PUBLIC.test(n)) add("bucket-read", place(p, text, m.index + m[0].lastIndexOf("publicReadAccess")));
    }
  }
  // an upload that marks one person's file as readable by everybody
  for (const [p, text] of P.files) {
    if (!/public-read/.test(text) || TOOLING.test(p)) continue;
    for (const m of text.matchAll(/["']?\bACL["']?\s?[:=]\s?["']public-read["']/g)) {
      const near = text.slice(Math.max(0, m.index - 500), m.index + 300);
      const key = /["']?\bKey["']?\s?[:=]\s?([^\n]{1,160})/.exec(near)?.[1] ?? "";
      if (PRIVATE.test(key) && !PUBLIC.test(key)) add("bucket-read", place(p, text, m.index));
    }
  }
}
/** Where a JSON or HCL policy lets everyone read: the statement's principal. */
function openStatements(text) {
  const out = [];
  let left = 200;
  for (const m of text.matchAll(/["']?Principals?["']?\s?[:=]\s?(?:["']\*["']|\{\s{0,40}["']?AWS["']?\s?[:=]\s?(?:\[\s{0,20})?["']\*["'])/g)) {
    if (!left--) break;
    const st = around(text, m.index);
    if (!st || !/["']?Effect["']?\s?[:=]\s?["']Allow["']/.test(st.body) || /["']?Condition["']?\s?[:=]/.test(st.body)) continue;
    if (/["']s3:(?:\*|Get(?:Object)?\*?|GetObject)["']/.test(st.body)) out.push(m.index);
  }
  return out;
}
const resources = (text, i) => /["']?Resources?["']?\s?[:=]\s?([\s\S]{0,300})/.exec(around(text, i)?.body ?? "")?.[1] ?? "";
/** The { } a position stands in. */
function around(text, i) {
  let d = 0;
  let a = i;
  for (; a >= 0 && i - a < 4000; a--) {
    if (text[a] === "}") d++;
    else if (text[a] === "{" && d-- === 0) break;
  }
  if (text[a] !== "{") return null;
  d = 0;
  for (let k = a; k < text.length && k - a < 8000; k++) {
    if (text[k] === "{") d++;
    else if (text[k] === "}" && --d === 0) return { from: a, body: text.slice(a, k + 1) };
  }
  return null;
}
function terraform(P, add, file, text) {
  if (!/s3:|allUsers|container_access_type|public-read/.test(text)) return;
  const t = noHash(text).replace(/^[ \t]*\/\/[^\n]*/gm, (x) => " ".repeat(x.length));
  const all = [...P.repo.conf].filter(([p]) => p.endsWith(".tf")).map(([, x]) => x).join("\n");
  /** The bucket behind a name of Terraform's, and its real name where it is written. */
  const isPrivate = (ref) => {
    const real = new RegExp(`resource\\s+"(?:aws_s3_bucket|google_storage_bucket|azurerm_storage_container)"\\s+"${ref}"\\s*\\{[^}]{0,400}?\\b(?:bucket|name)\\s*=\\s*"([^"\\n]{1,120})"`).exec(all)?.[1] ?? "";
    const n = `${ref.replace(/_/g, "-")} ${real.replace(/\$\{[^}]*\}/g, "").replace(/_/g, "-")}`;
    return PRIVATE.test(n) && !PUBLIC.test(n);
  };
  const shut = (ref) => new RegExp(`aws_s3_bucket_public_access_block"[^{]{0,80}\\{(?:(?!\\n\\})[\\s\\S]){0,600}?aws_s3_bucket\\.${ref}\\b(?:(?!\\n\\})[\\s\\S]){0,600}?(?:block_public_policy|restrict_public_buckets)\\s*=\\s*true`).test(all);
  const bucketIn = (s) => /aws_s3_bucket\.([\w-]+)/.exec(s)?.[1];
  let left = 200;
  for (const m of t.matchAll(/\bprincipals\s?\{/g)) {
    if (!left--) break;
    const who = around(t, m.index + m[0].length)?.body ?? "";
    if (!/identifiers\s*=\s*\[\s*"\*"/.test(who) || /type\s*=\s*"(?:Service|Federated)"/.test(who)) continue;
    const st = around(t, m.index)?.body ?? "";
    const ref = bucketIn(st);
    if (ref && !/effect\s*=\s*"Deny"|\bcondition\s*\{|not_actions|not_principals/i.test(st) && /"s3:(?:\*|Get\*|GetObject\*?)"/.test(st) && isPrivate(ref) && !shut(ref)) add("bucket-read", place(file, text, m.index));
  }
  for (const i of openStatements(t)) {
    const ref = bucketIn(resources(t, i));
    if (ref ? isPrivate(ref) && !shut(ref) : PRIVATE.test(resources(t, i)) && !PUBLIC.test(resources(t, i))) add("bucket-read", place(file, text, i));
  }
  for (const m of t.matchAll(/\bacl\s*=\s*"public-read"/g)) {
    const b = t.slice(Math.max(0, m.index - 600), m.index).match(/resource\s+"aws_s3_bucket(?:_acl)?"\s+"([\w-]+)"/g)?.at(-1);
    const ref = b ? /"([\w-]+)"$/.exec(b)[1] : null;
    if (ref && isPrivate(ref)) add("bucket-read", place(file, text, m.index));
  }
  for (const m of t.matchAll(/\bmember\s*=\s*"all(?:Authenticated)?Users"/g)) {
    const b = around(t, m.index)?.body ?? "";
    const ref = /google_storage_bucket\.([\w-]+)/.exec(b)?.[1];
    if (ref && /objectViewer|legacyObjectReader|legacyBucketReader/.test(b) && isPrivate(ref)) add("bucket-read", place(file, text, m.index));
  }
  for (const m of t.matchAll(/\bcontainer_access_type\s*=\s*"(?:blob|container)"/g)) {
    const name = /\bname\s*=\s*"([^"\n]{1,80})"/.exec(around(t, m.index)?.body ?? "")?.[1] ?? "";
    if (PRIVATE.test(name) && !PUBLIC.test(name)) add("bucket-read", place(file, text, m.index));
  }
}
function cloudformation(add, file, text) {
  const lines = text.split("\n");
  let at = 0;
  lines.forEach((l, i) => {
    const here = at;
    at += l.length + 1;
    if (!/^\s*(?:-\s*)?["']?Principal["']?\s*:\s*["']?\*/.test(l) && !(/^\s*(?:-\s*)?["']?Principal["']?\s*:\s*$/.test(l) && /AWS["']?\s*:\s*["']?\*/.test(lines[i + 1] ?? ""))) return;
    const near = lines.slice(Math.max(0, i - 8), i + 9).join("\n");
    const res = /Resource["']?\s*:\s*([\s\S]{0,160})/.exec(near)?.[1] ?? "";
    if (/Effect["']?\s*:\s*["']?Allow/.test(near) && /s3:(?:Get|\*)/.test(near) && !/Condition/.test(near) && PRIVATE.test(res.replace(/([a-z])([A-Z])/g, "$1-$2")) && !PUBLIC.test(res)) add("bucket-read", place(file, text, here));
  });
}

// ------------------------------------------------------------------------------------------------- Firebase's rules

const ROLE = /^(?:roles?|is_?admin|admin|is_?staff|permissions?|access(?:_?level)?|is_?(?:owner|moderator|super\w*|premium|verified)|user_?type|account_?type|plan|tier|credits|status)$/i;
const OWN_ID = /^(?:uid|user_?id|owner_?id|member_?id|patient_?id|customer_?id|client_?id|account_?id|student_?id|person_?id|author_?id|user)$/i;
const SECRET_PATH = /medical|health|patient|document|invoice|contract|passport|\bkyc|private|\btax|payslip|payroll|receipt|record|statement|prescription|identity|\bids?\b|scan|resume|\bcv\b|backup|payment|order|address|message|chat|bank|salary|certificate|report|attachment/i;

/** The functions a rules file names, by name: { params, body }. */
function ruleFunctions(t) {
  const out = new Map();
  for (const m of t.matchAll(/\bfunction\s+(\w+)\s*\(([^)]{0,200})\)\s*\{/g)) {
    const body = around(t, m.index + m[0].length)?.body ?? "";
    let ret = /\breturn\s+([\s\S]{1,2000}?)(?:;|\}\s*$)/.exec(body)?.[1] ?? "";
    for (const l of body.matchAll(/\blet\s+(\w+)\s*=\s*([^;]{1,400});/g)) ret = ret.replace(new RegExp(`(?<![\\w.])${l[1]}\\b`, "g"), () => `(${l[2]})`);
    if (out.size < 200) out.set(m[1], { params: m[2].split(",").map((x) => x.trim()).filter(Boolean), body: ret.replace(/\s+/g, "") });
  }
  return out;
}
/** A condition with the file's own functions written out. */
function written(cond, fns, deep = 0) {
  if (deep > 6 || cond.length > 6000) return cond;
  let hit = false;
  const next = cond.replace(/(?<![\w.])(\w+)\(((?:[^()]|\([^()]*\)){0,300})\)/g, (all, name, args) => {
    const fn = fns.get(name);
    if (!fn) return all;
    hit = true;
    const given = args.split(",");
    return `(${fn.params.reduce((b, p, i) => b.replace(new RegExp(`(?<![\\w.])${p}\\b`, "g"), () => given[i] ?? ""), fn.body)})`;
  });
  return hit ? written(next, fns, deep + 1) : cond;
}

/** The same mistake in the Realtime Database: users/$uid may be written by its owner, and users/$uid/role is trusted. */
function realtime(P, add) {
  for (const file of P.repo.paths) {
    if (!/(?:^|\/)(?:database|firebase|rtdb)[\w.-]*rules[\w.-]*\.json$/i.test(file) || DEV.test(file) || SKIPPED.test(file)) continue;
    const text = readOwn(P.repo.cwd, file, 300_000) ?? "";
    const m = /root\.child\(\s?'([\w-]+)\/?'\s?(?:\)\.child\(\s?|\+\s?)auth\.uid\s?(?:\)\.child\(\s?'|\+\s?'\/)(\w+)'\)/.exec(text);
    if (!m || !ROLE.test(m[2])) continue;
    const at = text.search(new RegExp(`"${m[1]}"\\s?:\\s?\\{`));
    const node = at < 0 ? null : around(text, text.indexOf("{", at) + 1);
    if (!node || new RegExp(`"${m[2]}"\\s?:|newData|hasChild`).test(node.body)) continue;
    const w = /"\.write"\s?:\s?"[^"]{0,200}(?:auth\.uid\s?={2,3}\s?\$\w+|\$\w+\s?={2,3}\s?auth\.uid)/.exec(node.body);
    if (w) add("firebase-self-role", place(file, text, node.from + w.index));
  }
}

function firebase(P, add) {
  realtime(P, add);
  for (const [file, text] of P.repo.conf) {
    if (!/\.rules$/i.test(file) || DEV.test(file) || text.length > 256_000 || !/service\s+(?:cloud\.firestore|firebase\.storage)/.test(text)) continue;
    const t = P.masked(file).text || text;
    const src = t.replace(/\/\/[^\n]*/g, (x) => " ".repeat(x.length));
    const fns = ruleFunctions(src);
    const storage = /service\s+firebase\.storage/.test(src);
    // (a rule thirty folders deep is not somebody's: the paths would grow with every one)
    const rules = firebaseRules(text).filter((r) => r.path.length < 600).slice(0, 2000).map((r) => ({ ...r, full: written(r.cond, fns) }));
    const everything = rules.map((r) => r.full).join("\n");
    // where a person's rights are read from: the document of the one who asks
    const roles = new Map();
    for (const m of everything.matchAll(/\b(?:get|getAfter)\(\/databases\/(?:\$\(\w+\)|\(default\)|\{\w+\})\/documents\/([\w/-]{1,80})\/\$\(request\.auth\.uid\)\)\)*\.data\)*(?:\.get\(['"]|\.(?!get\()|\[['"])(\w+)/g)) if (ROLE.test(m[2])) roles.set(m[1], m[2]);
    for (const r of rules) {
      const last = /\/([\w-]+)\/\{(\w+)\}$/.exec(r.path);
      if (last && roles.has(last[1]) && !storage && r.methods.some((x) => /^(?:write|create|update)$/.test(x))) {
        const field = roles.get(last[1]);
        const id = last[2];
        const c = r.full.replace(/\b(?:get|getAfter|exists)\(\/databases[^)]{0,60}\)?[^)]{0,120}\)\)?(?:\.data(?:\.\w+)?)?/g, "ROLE");
        const own = new RegExp(`request\\.auth\\.uid==${id}\\b|\\b${id}==request\\.auth\\.uid`).test(c);
        const all = /^\(*request\.auth(?:\.uid)?!=null\)*$|^true$/.test(c);
        if ((own || all) && !/affectedKeys|hasOnly|hasAny|hasAll|\bdiff\(|changedKeys|\.keys\(\)/.test(c) && !new RegExp(`\\b${field}\\b`).test(c)) add("firebase-self-role", place(file, text, r.at, { note: `${field} is read from ${last[1]}/{${id}}, which its owner may write` }));
      }
      if (r.methods.some((x) => /^(?:read|get|list)$/.test(x))) {
        const c = r.full.replace(/[()]/g, "");
        const signed = /^request\.auth(?:\.uid)?!=null$/.test(c);
        const anyone = c === "true";
        const segs = r.path.replace(/^\/databases\/\{\w+\}\/documents|^\/b\/\{\w+\}\/o/, "");
        const owner = [...segs.matchAll(/\{(\w+)(?:=\*\*)?\}/g)].some((x) => OWN_ID.test(x[1]));
        const names = segs.replace(/\{[^}]*\}/g, "");
        if ((signed || anyone) && owner && SECRET_PATH.test(names.replace(/[_-]/g, " ")) && !/public|avatar|profile/i.test(names)) add("firebase-read-others", place(file, text, r.at));
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------- all of it

/** Every hole of these kinds in the project: Map(rule -> places). `repo`: repo.mjs readRepo. */
export function holes(repo) {
  const { found, add } = collector();
  const P = project(repo);
  for (const [file, text] of P.files) {
    if (text.length > 600_000 || TOOLING.test(file) || longLine(text)) continue;
    if (JS.test(file)) {
      scripts(P, add, file);
      if (/["'`](?:window:)?message["'`]|onmessage/.test(text)) listeners(add, P.masked(file), file);
    } else if (VIEW.test(file)) templates(P, add, file, text);
    else if (/\.(?:py|rb|php|go|java|kt|cs)$/i.test(file)) backends(P, add, file, text);
    if (PAGE.test(file)) inline(P, add, file, text);
    xml(P, add, file, text);
    traces(P, add, file, text);
  }
  spring(P, add);
  debugSettings(P, add);
  workflows(P, add);
  buckets(P, add);
  firebase(P, add);
  return found;
}

/** A line nobody typed: a built or generated file. */
function longLine(text) {
  for (let a = 0, b; a < text.length; a = b + 1) {
    b = text.indexOf("\n", a);
    if (b < 0) b = text.length;
    if (b - a > 20_000) return true;
  }
  return false;
}
