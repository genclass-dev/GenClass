// What each kind of problem is, in words anyone knows: Vibe Coder's titles and sentences (src/vibe-ui.ts), and which
// small drawing shows it.
//
// Invariants:
// - Pure: one table. No storage, no clock, no model. It renames nothing: the kinds, their counts, their order
//   (src/impact.ts) and the prompts (src/pages.ts) are the same in both modes.
// - A title is eight words or fewer and a sentence is one sentence, with no word a person who does not write code would
//   have to look up (test/plain.test.ts holds the list of words that never appear).
// - Every kind in KINDS and CHECK_KINDS (src/report.ts), and the kinds the recordings add, has a line here. A kind the
//   table does not know (a newer runtime) says OTHER.

/** The drawings (src/vibe-ui.ts ART): each a small window with the one thing that is wrong in it. */
export type Art =
  | "twice" | "old" | "broken" | "slow" | "conflict" | "blank" | "stuck" | "covered" | "unread" | "image" | "plain"
  | "jump" | "sideways" | "dead" | "spin" | "code" | "crash" | "letters" | "change";

/** [title, one sentence, drawing] */
export type Plain = readonly [string, string, Art];

export const OTHER: Plain = ["Something did not work as expected.", "It is worth a look.", "change"];

export const PLAIN: Readonly<Record<string, Plain>> = {
  // ---------- what the runtime finds (KINDS)
  duplicate: ["The same thing was sent twice.", "It can mean two orders from one click.", "twice"],
  stale: ["An old answer replaced a new one.", "Like searching for Paris and getting results for Panama.", "old"],
  failing: ["Part of your app kept failing.", "Your app asked for something again and again, and got an error each time.", "broken"],
  slow: ["Something took far too long.", "People waited much longer than they usually do.", "slow"],
  conflict: ["Two saves fought, and one was lost.", "Whichever came last won, even if it was the wrong one.", "conflict"],
  transient: ["Something failed once.", "It usually works on a second try.", "broken"],
  inconsistent: ["The numbers stopped adding up.", "Like a cart total that does not match what is in the cart.", "code"],
  overload: ["Your app asked for too much at once.", "It can slow the page down and run up your bill.", "conflict"],
  unusual: ["Something behaved differently than usual.", "It may be fine, and it is worth a look.", "change"],

  // ---------- measured checks (CHECK_KINDS)
  "page-blank": ["The page was empty.", "People opened it and saw nothing.", "blank"],
  "pointer-events-leak": ["The page stopped taking clicks.", "Everything was there, and nothing could be pressed.", "dead"],
  "scroll-lock-stuck": ["The page got stuck.", "People could not scroll any more.", "stuck"],
  "click-blocked": ["Something invisible blocked the clicks.", "People pressed a button and hit something in front of it.", "covered"],
  "request-stalled": ["A spinner never stopped.", "Your app waited for an answer that never came.", "spin"],
  "control-unreachable": ["A button could not be reached.", "Something else sits on top of it.", "covered"],
  "dialog-covered": ["A pop-up was covered.", "Something else sits on top of it.", "covered"],
  "stylesheet-failed": ["The page lost its design.", "Its styling did not load, so people saw bare text.", "plain"],
  "text-invisible": ["Some text could not be read.", "It has almost the same colour as what is behind it.", "unread"],
  "text-template-leak": ["Code showed up on the page.", "People saw something like {{name}} instead of a name.", "code"],
  "image-broken": ["Some pictures did not load.", "People saw an empty box instead.", "image"],
  "media-failed": ["A video or sound did not play.", "People pressed play and nothing happened.", "image"],
  "icon-font-failed": ["Some icons are missing.", "People saw an empty box instead.", "image"],
  "focus-obscured": ["The selected item was hidden.", "People who use a keyboard could not see where they were.", "covered"],
  "csp-blocked": ["The browser blocked part of your page.", "Your site's own safety rules did not allow it.", "broken"],
  "layout-shift": ["The page jumped around.", "Things moved while people were reading or about to press.", "jump"],
  "image-distorted": ["Some pictures look stretched.", "They are wider or taller than they should be.", "image"],
  "image-css-broken": ["A background picture is missing.", "The page works, and looks emptier than you meant.", "image"],
  "font-failed": ["Your font did not load.", "People saw a plain one instead.", "plain"],
  "css-var-undefined": ["Part of your design is missing a value.", "A colour or a size was never set, so the browser picked one.", "plain"],
  "text-warped": ["Some text looks wrong.", "It is squeezed, stretched or cut off.", "unread"],
  "text-placeholder": ["Filler text is still there.", "People saw something like \u201clorem ipsum\u201d.", "code"],
  "text-encoding": ["Some letters came out wrong.", "People saw strange symbols where a letter should be.", "letters"],
  "viewport-meta-missing": ["Your site is tiny on phones.", "Phones show it as if it were on a big screen.", "sideways"],
  "page-overflow-x": ["The page slides sideways.", "Something is wider than the screen, mostly on phones.", "sideways"],
  "ad-heavy": ["Ads cover too much of the page.", "They get in the way of what people came for.", "covered"],

  // ---------- what the recordings add
  "js-error": ["Part of the page crashed.", "Something broke while people were using it.", "crash"],
  "rage-click": ["People kept clicking, and nothing happened.", "They pressed the same thing again and again.", "dead"],
  "dead-click": ["People clicked, and nothing happened.", "It looks like something you can press, and it is not.", "dead"],
};

export const plainOf = (kind: string): Plain => (Object.prototype.hasOwnProperty.call(PLAIN, kind) ? PLAIN[kind]! : OTHER);
