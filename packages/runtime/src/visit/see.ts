// What a visitor can see and press.

const boxOf = (el: Element | null | undefined): DOMRect | undefined => el?.getBoundingClientRect?.();
const passes = (el: Element, o: object): boolean => (el as Element & { checkVisibility?(o: object): boolean }).checkVisibility?.(o) ?? true;

/** The page draws it, seen or not (opacity 0 and one pixel count as drawn): the browser can put the focus there. */
export const drawn = (el: Element | null | undefined): boolean => !!el?.isConnected && !el.closest("[hidden],dialog:not([open])") && passes(el, { checkVisibilityCSS: true, visibilityProperty: true });

/** It takes up room on the page and nothing hides it (opacity 0 included). A page without a layout (tests) has no sizes to go by. */
export function showing(el: Element | null | undefined): boolean {
  if (!el || !drawn(el) || !passes(el, { checkOpacity: true, opacityProperty: true })) return false;
  const all = boxOf(el.ownerDocument.documentElement);
  const b = boxOf(el);
  return !b || !all?.width || (b.width > 1 && b.height > 1);
}
