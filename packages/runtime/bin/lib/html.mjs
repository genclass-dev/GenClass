// Where an HTML page or a server template has its <head>: a scan of the tags that skips what only looks like one (a
// `<head>` in a comment, in a script's text, in PHP or template code), so the script tag never lands above the doctype
// (the page would fall into quirks mode) or in a place no browser runs it.
//
// Invariants: reads text, writes nothing; no guess: a file without a real opening tag of a document is no page.

/**
 * Code of a server language or a template inside a page, which may hold anything: opener -> closer. A comment's opener
 * comes before the shorter one it starts with: `{{!-- {{title}} --}}` ends at its own closer.
 */
const CODE = [
  ["<!--", "-->"],
  ["<#--", "-->"],
  ["<?", "?>"],
  ["<%--", "--%>"],
  ["<%!--", "--%>"],
  ["<%", "%>"],
  ["{{!--", "--}}"],
  ["{{--", "--}}"],
  ["{{", "}}"],
  ["{%", "%}"],
  ["{#", "#}"],
];
/** Elements whose content is text, not markup. */
const RAW = /^<(script|style|title|textarea|noscript|template|svg|xmp)(?=[\s/>])/i;

/** The offset just after the `?>` that ends the PHP code at `i`: not one in a string, a heredoc or a block comment. */
function phpEnd(text, i) {
  for (let j = i + 2; j < text.length; j++) {
    const ch = text[j];
    if (ch === "?" && text[j + 1] === ">") return j + 2;
    if (ch === '"' || ch === "'" || ch === "`") {
      for (j++; j < text.length && text[j] !== ch; j++) if (text[j] === "\\") j++;
    } else if (ch === "/" && text[j + 1] === "*") {
      const end = text.indexOf("*/", j + 2);
      if (end < 0) return text.length;
      j = end + 1;
    } else if ((ch === "/" && text[j + 1] === "/") || (ch === "#" && text[j + 1] !== "[")) {
      // to the end of the line, or to a ?>, which ends the code there too
      while (j + 1 < text.length && text[j + 1] !== "\n" && !text.startsWith("?>", j + 1)) j++;
    } else if (text.startsWith("<<<", j)) {
      const name = /^<<<[ \t]*(["']?)(\w+)\1[ \t]*\r?\n/.exec(text.slice(j, j + 200));
      const end = name && new RegExp(`\\n[ \\t]*${name[2]}\\b`).exec(text.slice(j + name[0].length - 1));
      if (end) j += name[0].length - 1 + end.index + end[0].length - 1;
    }
  }
  return text.length;
}

/** The end of the code or comment that starts at `i`, or -1 when none starts there. One without an end runs to the end of the file. */
function codeEnd(text, i) {
  // Go: {{/* ... */}}, and with {{- or -}} at either end, whichever the other end has
  if (text[i] === "{" && /^\{\{(?:-\s)?\/\*/.test(text.slice(i, i + 6))) {
    const end = /\*\/(?:\s-)?\}\}/.exec(text.slice(i));
    return end ? i + end.index + end[0].length : text.length;
  }
  for (const [open, close] of CODE) {
    if (!text.startsWith(open, i)) continue;
    if (open === "<?" && !/^<\?xml\b/i.test(text.slice(i, i + 6))) return phpEnd(text, i);
    // {% comment %} ... {% endcomment %}: what is between is no markup either
    const block = open === "{%" && /^\{%-?\s*(comment|raw|verbatim)\b/.exec(text.slice(i, i + 40));
    if (block) {
      const end = new RegExp(`\\{%-?\\s*end${block[1]}\\s*-?%\\}`).exec(text.slice(i));
      return end ? i + end.index + end[0].length : text.length;
    }
    const at = text.indexOf(close, i + open.length);
    return at < 0 ? text.length : at + close.length;
  }
  return -1;
}

/** The end of the tag that opens at `i` (after its `>`), past quoted attributes and template code, or -1. */
function tagEnd(text, i) {
  let quote = "";
  for (let j = i + 1; j < text.length; j++) {
    const code = "<{".includes(text[j]) ? codeEnd(text, j) : -1;
    if (code > 0) {
      j = code - 1;
      continue;
    }
    if (quote) {
      if (text[j] === quote) quote = "";
    } else if (text[j] === '"' || text[j] === "'") quote = text[j];
    else if (text[j] === ">") return j + 1;
  }
  return -1;
}

/**
 * The document tags of a page: `{ doctype, html, head, headClose, body }`, each `{ start, end }` of the first real one,
 * or missing. `amp` is true for an AMP page, which may hold no script of its own.
 */
export function documentTags(text) {
  const found = {};
  for (let i = 0; i < text.length; ) {
    const lt = text[i] === "<" || text[i] === "{" ? i : -1;
    if (lt < 0) {
      i++;
      continue;
    }
    const code = codeEnd(text, i);
    if (code > 0) {
      i = code;
      continue;
    }
    const m = /^<(!doctype|\/?(?:html|head|body))(?=[\s/>])/i.exec(text.slice(i, i + 12));
    const raw = !m && RAW.exec(text.slice(i, i + 12));
    if (!m && !raw) {
      i++;
      continue;
    }
    const end = tagEnd(text, i);
    if (end < 0) break;
    if (raw) {
      const close = new RegExp(`</${raw[1]}\\s*>`, "i").exec(text.slice(end));
      i = close && !/\/>$/.test(text.slice(i, end)) ? end + close.index + close[0].length : end;
      continue;
    }
    const name = m[1].toLowerCase();
    const key = name === "!doctype" ? "doctype" : name === "/head" ? "headClose" : name.startsWith("/") ? null : name;
    if (key && !found[key]) found[key] = { start: i, end };
    if (key === "html" && /^<html\b[^>]*\s(?:amp|⚡|\u26a1\ufe0f?|amp4email|⚡4email)(?=[\s=>])/i.test(text.slice(i, end))) found.amp = true;
    if (key === "body") break;
    i = end;
  }
  return found;
}

/**
 * Where the first element of a page's <head> goes: the offset right after `<head ...>`, else after `<html ...>`, else
 * after the doctype (a page may leave those tags out: the browser opens the head at the first element that belongs
 * there). Null when the text is not a whole page (a fragment, a verification file) or is an AMP page.
 */
export function headStart(text) {
  const t = documentTags(text);
  if (t.amp) return null;
  const tag = t.head ?? t.html ?? t.doctype;
  return tag ? tag.end : null;
}

/** The offset of the page's real `</head>`, or null. */
export const headEnd = (text) => documentTags(text).headClose?.start ?? null;
