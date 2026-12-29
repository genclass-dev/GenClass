// What the page says, and the numbers in it. The first load reads it only at a write that a press sends while the Reflex
// chunk is on its way (runtime.ts); all other looks are the chunk's (src/reflex/). In memory only, never sent.

/** One look at the page reads no more characters: a bigger page is not read. */
export const MAX_TEXT = 200_000;
/** Everything but the usual elements: what is inert, and what can have a shadow root here. The browser finds them ten times faster than asking each element for its name. */
export const ODD = "td tr div span li a p button input label option img svg path g use i b strong em small ul ol br h1 h2 h3 h4 h5 h6 th table tbody thead section article header footer nav main aside form select textarea hr time code pre rect circle line dl dt dd".replace(/\w+ ?/g, (t) => `:not(${t.trim()})`); // (a list in one :not() is newer than some browsers)

/**
 * All the page says as the browser puts it together, scripts and open shadow roots included; null without a document, or
 * when it is too much. Several times faster than `pageText`: enough to see whether something changed between two moments.
 */
export function allText(g: Record<string, unknown>): string | null {
  const body = (g.document as Document | undefined)?.body;
  if (!body) return null;
  const roots: Node[] = [body];
  let out = "";
  for (const r of roots) {
    out += `${r.textContent ?? ""} `;
    if (out.length > MAX_TEXT) return null;
    for (const el of (r as Element).querySelectorAll?.(ODD) ?? []) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  return out;
}

/** The numbers a text shows, in order; the time on a clock is none. */
export const numbersIn = (text: string): string[] => (text.replace(/\d+(:\d\d)+/g, " ").match(/\d+/g) ?? []).sort();
