// Changing a JSON file without reformatting it. Package managers write package.json afresh: they sort the
// dependencies, open arrays that were on one line and drop a byte order mark, so an app that adds GenClass and takes
// it out again would keep a diff it never asked for. rewriteJson(before, value) gives the text that means `value` and
// differs from `before` only in the entries that changed; adding an entry and taking it out again gives back the same
// bytes.
//
// Invariants: the result is parsed and compared with `value` before it is returned (the order of an object's keys
// does not count); when it is not the same, or `before` is not JSON, the answer is null and the caller keeps the
// text it had.

const isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);

/** Whether two JSON values mean the same, whatever the order of their keys. */
export function sameJson(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (!isObject(a) || !isObject(b)) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameJson(a[k], b[k]));
}

const parse = (text) => {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
};

const space = (text, i) => {
  while (/\s/.test(text[i] ?? "")) i++;
  return i;
};
/** The offset just after the string whose opening quote is at `i`. */
function stringEnd(text, i) {
  for (i++; text[i] !== '"'; i++) if (text[i] === "\\") i++;
  return i + 1;
}
/** The offset just after the value at `i` (in valid JSON). */
function valueEnd(text, i) {
  if (text[i] === '"') return stringEnd(text, i);
  if (text[i] !== "{" && text[i] !== "[") return i + /^[^\s,\]}]+/.exec(text.slice(i))[0].length;
  let depth = 0;
  for (; ; i++) {
    if (text[i] === '"') i = stringEnd(text, i) - 1;
    else if (text[i] === "{" || text[i] === "[") depth++;
    else if ((text[i] === "}" || text[i] === "]") && --depth === 0) return i + 1;
  }
}
/** The entries of the object whose `{` is at `open`: [{ name, start, value, end }]. */
function entriesOf(text, open) {
  const found = [];
  for (let i = space(text, open + 1); text[i] === '"'; ) {
    const start = i;
    i = stringEnd(text, i);
    const name = JSON.parse(text.slice(start, i));
    const value = space(text, space(text, i) + 1);
    const end = valueEnd(text, value);
    found.push({ name, start, value, end });
    i = space(text, end);
    if (text[i] !== ",") break;
    i = space(text, i + 1);
  }
  return found;
}

/** How the file is written: its line break (null: all on one line), one level of indentation, what follows a key. */
function styleOf(text) {
  const eol = text.includes("\r\n") ? "\r\n" : /\n|^\uFEFF?\s*\{\s*\}\s*$/.test(text.trim()) ? "\n" : null;
  return { eol, unit: /^\s*\{[ \t]*\r?\n([ \t]+)"/.exec(text.replace(/^\uFEFF/, ""))?.[1] ?? "  ", colon: /"\s*:(\s*)["\d[{tfn]/.exec(text)?.[1] === "" ? ":" : ": " };
}
/** `value` as text at `depth` levels in, the way the file is written. */
function print(value, style, depth) {
  if (!style.eol) return style.colon === ":" ? JSON.stringify(value) : JSON.stringify(value, null, 1).replace(/\n\s*/g, " ");
  return JSON.stringify(value, null, style.unit).replace(/\n/g, style.eol + style.unit.repeat(depth));
}

const sorted = (names) => names.every((n, i) => i === 0 || names[i - 1].localeCompare(n, "en") <= 0);

/** `text` with an entry added to the object at `open` (depth: how deep its entries are). */
function addEntry(text, open, name, value, style, depth, after) {
  const list = entriesOf(text, open);
  const entry = `${JSON.stringify(name)}${style.colon}${print(value, style, depth)}`;
  if (!list.length) {
    const close = space(text, open + 1);
    const inner = style.eol ? `${style.eol}${style.unit.repeat(depth)}${entry}${style.eol}${style.unit.repeat(depth - 1)}` : entry;
    return `${text.slice(0, open + 1)}${inner}${text.slice(close)}`;
  }
  // in alphabetical order where the others are, as a package manager does; else after `after`, else at the end
  const names = list.map((x) => x.name);
  let at = after ? names.indexOf(after) + 1 : 0;
  if (!at) at = depth > 1 && list.length > 1 && sorted(names) ? names.filter((n) => n.localeCompare(name, "en") < 0).length : list.length;
  if (at < list.length) {
    // before the next one, with the same space between them as there was before it
    const next = list[at].start;
    const from = at ? text.indexOf(",", list[at - 1].end) + 1 : open + 1;
    return `${text.slice(0, next)}${entry},${text.slice(from, next) || ""}${text.slice(next)}`;
  }
  const last = list[list.length - 1];
  const gap = list.length > 1 ? text.slice(text.indexOf(",", list[list.length - 2].end) + 1, last.start) : text.slice(open + 1, last.start);
  return `${text.slice(0, last.end)},${gap}${entry}${text.slice(last.end)}`;
}

/** `text` without the entry `name` of the object at `open`. */
function dropEntry(text, open, name) {
  const list = entriesOf(text, open);
  const i = list.findIndex((x) => x.name === name);
  if (i < 0) return text;
  if (i < list.length - 1) return text.slice(0, list[i].start) + text.slice(list[i + 1].start);
  if (i > 0) return text.slice(0, list[i - 1].end) + text.slice(list[i].end);
  return text.slice(0, open + 1) + text.slice(space(text, list[i].end));
}

/** Changes the object at `open` from `was` to `want`, entry by entry. */
function change(text, path, was, want, style) {
  const openOf = (t) => {
    let at = space(t, t.startsWith("\uFEFF") ? 1 : 0);
    for (const key of path) at = entriesOf(t, at).find((x) => x.name === key).value;
    return at;
  };
  for (const name of Object.keys(was)) if (!Object.prototype.hasOwnProperty.call(want, name)) text = dropEntry(text, openOf(text), name);
  let previous = null;
  for (const [name, value] of Object.entries(want)) {
    if (!Object.prototype.hasOwnProperty.call(was, name)) text = addEntry(text, openOf(text), name, value, style, path.length + 1, path.length ? null : previous);
    else if (isObject(was[name]) && isObject(value) && path.length < 4) text = change(text, [...path, name], was[name], value, style);
    else if (!sameJson(was[name], value)) {
      const x = entriesOf(text, openOf(text)).find((e) => e.name === name);
      text = text.slice(0, x.value) + print(value, style, path.length + 1) + text.slice(x.end);
    }
    previous = name;
  }
  return text;
}

/**
 * The text of a JSON file whose object `before` holds, changed to mean `value`, with everything else in it as it was;
 * null when that cannot be done.
 */
export function rewriteJson(before, value) {
  const was = parse(before);
  if (!isObject(was) || !isObject(value)) return null;
  if (sameJson(was, value)) return before;
  try {
    const text = change(before, [], was, value, styleOf(before));
    const now = parse(text);
    return now !== undefined && sameJson(now, value) ? text : null;
  } catch {
    return null;
  }
}

/** A file a package manager wrote (`after`), in the format it had (`before`): `after` itself when that is not possible. */
export function keepFormat(before, after) {
  const value = parse(after);
  return value === undefined ? after : (rewriteJson(before, value) ?? after);
}
