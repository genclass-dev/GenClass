// GenClass's mark, the owner's wireframe G (2026-11-29): drawn inline in currentColor so it takes the page's ink in
// either theme. The same path as MARK_PATH in genclass-site's site/build.py, which writes the logo files on
// genclass.dev (brand/icon.svg, the PNGs) that the links below and the report email point at.

/** The mark's outline in a 100 unit box (even-odd). */
export const MARK_PATH = "M4.60 70.39L30.31 97L95.40 97L67.83 41.85L59.09 46.22L77.18 82.41L34.53 56.46L34.53 23.58L72.09 12.36L69.29 3L20.45 17.59ZM34.53 87.23L34.53 63.32L73.82 87.23ZM15.60 67.71L28.29 25.45L28.67 25.33L28.67 81.24Z";

/** The mark as an inline SVG of `size` pixels, in currentColor. */
export function markSvg(size: number): string {
  return `<svg viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${MARK_PATH}"/></svg>`;
}
