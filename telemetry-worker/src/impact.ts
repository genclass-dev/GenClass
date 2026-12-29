// What a problem does to a visitor, in three groups, so the dashboard, the email report and Cluks name the useful ones
// first: "breaks" (the visitor cannot do what they came for, or gets a wrong result), "slows" (they can, with a wait,
// a second try or something hard to read) and "cosmetic" (it only looks wrong).
//
// Invariants:
// - Pure: one table and small functions over it. No storage, no clock, no model.
// - It orders and folds, and nothing else: no total, chart, status or alert rule reads it to count less than it did.
//   The report's P0 rules (src/report.ts) stay as they are; the test checks that no P0 or P1 check is called cosmetic.
// - It says what a kind does to a visitor. It never says what caused it: that stays the runtime's and the model's word.
// - Every kind in KINDS and CHECK_KINDS (src/report.ts) has a group (test/impact.test.ts fails when one has none). A
//   kind the table does not know (a newer runtime) is "slows": never folded away, never first.

export type Impact = "breaks" | "slows" | "cosmetic";

/** The groups in the order they are shown. */
export const IMPACTS: readonly Impact[] = ["breaks", "slows", "cosmetic"];

export const IMPACT: Readonly<Record<string, Impact>> = {
  // ---------- what the runtime finds (KINDS)
  failing: "breaks",
  duplicate: "breaks",
  stale: "breaks",
  conflict: "breaks",
  inconsistent: "breaks",
  slow: "slows",
  // failed once and usually works on a second try
  transient: "slows",
  // a request storm costs the server first; the visitor feels it as a slow page
  overload: "slows",
  // "did something different": worth a look, not yet something that broke
  unusual: "slows",

  // ---------- measured checks (CHECK_KINDS)
  "page-blank": "breaks",
  "pointer-events-leak": "breaks",
  "scroll-lock-stuck": "breaks",
  "click-blocked": "breaks",
  "request-stalled": "breaks",
  "control-unreachable": "breaks",
  "dialog-covered": "breaks",
  // without its stylesheet a page is raw HTML: menus open, dialogs in the flow
  "stylesheet-failed": "breaks",
  // the words are there and cannot be read
  "text-invisible": "slows",
  // "Hello, {{name}}" or "NaN": a price or a date may be what is missing
  "text-template-leak": "slows",
  // a product photo that is missing costs a visitor information; a background image (below) does not
  "image-broken": "slows",
  "media-failed": "slows",
  // an icon is often the button's only label (a cart, a menu)
  "icon-font-failed": "slows",
  // a keyboard user cannot see where they are; everyone else sees nothing
  "focus-obscured": "slows",
  // it may be a script, a payment frame or a font: the check does not say which, so it is not folded away
  "csp-blocked": "slows",
  "layout-shift": "cosmetic",
  "image-distorted": "cosmetic",
  "image-css-broken": "cosmetic",
  // the fallback font shows and the text reads
  "font-failed": "cosmetic",
  "css-var-undefined": "cosmetic",
  "text-warped": "cosmetic",
  "text-placeholder": "cosmetic",
  // a few wrong characters in text that still reads
  "text-encoding": "cosmetic",
  "viewport-meta-missing": "cosmetic",
  "page-overflow-x": "cosmetic",
  "ad-heavy": "cosmetic",

  // ---------- what recordings show (src/evidence.ts)
  // an uncaught error: the code behind a click or a render stopped halfway
  "js-error": "breaks",
  // both are measured as "nothing on the page changed": a sign of trouble, not proof that something broke
  "rage-click": "slows",
  "dead-click": "slows",
};

/** A kind's group. A kind the table does not know is "slows". */
export function impactOf(kind: string): Impact {
  return Object.prototype.hasOwnProperty.call(IMPACT, kind) ? IMPACT[kind]! : "slows";
}

/**
 * What comes before everything else, one rule for the report email (its P0), the dashboard's overview and the command: a
 * request sent twice, clashing or failing on a page that takes money; one that failed from three times on; and a page
 * that is blank or has stopped taking clicks. `packages/cli/src/kinds.mjs` keeps a copy (its test fails when they differ).
 */
export const URGENT = {
  /** Pages where a duplicate or a race can cost money. */
  page: /(checkout|payment|pay\b|\/pay|billing|cart|order|subscribe|subscription|purchase|invoice|donat)/i,
  /** Kinds that can charge someone twice or lose an order there. */
  kinds: ["duplicate", "conflict", "failing"],
  /** Measured checks that leave a page unusable: from `few` a period, a blank page from one. */
  checks: ["page-blank", "pointer-events-leak", "scroll-lock-stuck", "click-blocked"],
  few: 3,
};
/** Whether a kind on these pages (its three most frequent) can cost money. */
export const onMoneyPage = (kind: string, pages: readonly string[]): boolean => URGENT.kinds.includes(kind) && pages.some((p) => URGENT.page.test(p));
/** Whether a problem comes first of all. `check`: a measured check, not one of the model's kinds. */
export function urgent(x: { key: string; count: number; check: boolean }, pages: readonly string[]): boolean {
  if (x.check) return URGENT.checks.includes(x.key) && (x.key === "page-blank" || x.count >= URGENT.few);
  return (x.key === "failing" && x.count >= URGENT.few) || onMoneyPage(x.key, pages);
}

/** Rage clicks in a period from which they are one thing to fix. */
export const RAGE_FEW = 5;

/** The place of a group in the order: 0 first. */
export function impactRank(i: Impact): number {
  return IMPACTS.indexOf(i);
}

/**
 * An uncaught JavaScript error's group, from its message. "breaks", but for:
 * - the two a browser raises when no code was stopped: a ResizeObserver whose callbacks did not all fit in one frame
 *   (the rest run in the next), and a request the page itself cancelled (AbortError; a timeout is a TimeoutError);
 * - an error that says nothing: no message, or "Script error." (another site's script, whose details browsers hide).
 *   What it stopped is unknown, so it never comes before one that says what broke.
 */
export function errorImpact(message: string): Impact {
  const m = message.trim();
  if (/^(?:\w*Error(?:Event)?: )?ResizeObserver loop\b/i.test(m) || /^AbortError\b/.test(m)) return "cosmetic";
  if (!m || /^(?:\w*Error: )?Script error\.?$/i.test(m)) return "slows";
  return IMPACT["js-error"]!;
}

/** A sort for anything with a kind: by group, then by how much of it there is (`n`), then as they came. Pure. */
export function byImpact<T>(list: readonly T[], kindOf: (x: T) => string, n: (x: T) => number): T[] {
  return list
    .map((x, i) => ({ x, i }))
    .sort((a, b) => impactRank(impactOf(kindOf(a.x))) - impactRank(impactOf(kindOf(b.x))) || n(b.x) - n(a.x) || a.i - b.i)
    .map((e) => e.x);
}
