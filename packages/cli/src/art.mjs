// The mark on the `genclass` command's welcome card and at the top of its home: GenClass's logo, the wireframe G, in block characters. Also the
// green the command draws its borders, bars and prompt with.
//
// Invariants:
// - The pixels are the logo itself (MARK_PATH, the same path the dashboard draws in telemetry-worker/src/mark.ts),
//   sampled to forty by twenty.
// - Four pixels to a character (two across, two down) with quarter-block characters, so the mark is twenty columns by
//   ten lines and keeps its proportions in a terminal's two-to-one character box.
// - One ink, as on genclass.dev: the terminal's own text colour, so it reads on a dark and on a light window and is
//   the same with NO_COLOR.
// - The card, the home's top and the mark are drawn only on a terminal that can (canDraw). Piped output, a dumb terminal and a plain
//   Windows console get the name as text, so nothing an agent or a log reads ever holds the art.

import { c, useColor } from "../../runtime/bin/lib/ui.mjs";

/** The mark, one character a pixel: # ink, . nothing. */
export const MARK = [
  ".........................####...........",
  "..................###########...........",
  "...........###############..............",
  ".......############.....................",
  "......#######...........................",
  ".....#####.##...........................",
  ".....####..##...........................",
  "....#####..##...........................",
  "....####...##...........................",
  "...####....##...........#####...........",
  "..#####....##............#####..........",
  "..####.....###............#####.........",
  ".#####.....######..........#####........",
  ".####......##..#####........#####.......",
  "######.....##......#####.....#####......",
  "..######...##.........#####....####.....",
  "....#########.............##########....",
  "......#######................########...",
  "........##############################..",
  "..........#############################.",
];

/** The quarter blocks by which corners are inked: 1 top left, 2 top right, 4 bottom left, 8 bottom right. */
const BLOCKS = [..." ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█"];

/** The mark as lines to print, two rows of pixels to a line and two pixels to a character. */
export function markRows() {
  const ink = (y, x) => (MARK[y][x] === "#" ? 1 : 0);
  const lines = [];
  for (let y = 0; y < MARK.length; y += 2) {
    let line = "";
    for (let x = 0; x < MARK[y].length; x += 2) line += BLOCKS[ink(y, x) + 2 * ink(y, x + 1) + 4 * ink(y + 1, x) + 8 * ink(y + 1, x + 1)];
    lines.push(line);
  }
  return lines;
}

const truecolor = () => useColor && /truecolor|24bit/i.test(process.env.COLORTERM ?? "");
const ESC = String.fromCharCode(27);

/** `text` in GenClass's green: the exact one on a terminal with 24-bit colour, the terminal's own green otherwise. */
export const brand = (text) => (truecolor() ? `${ESC}[38;2;0;200;91m${text}${ESC}[39m` : c.green(text));

/** Whether this terminal can draw the card: a terminal, with box-drawing characters, wide enough for it. */
export function canDraw(columns = process.stdout.columns, env = process.env, platform = process.platform) {
  const unicode = platform !== "win32" || !!env.WT_SESSION || !!env.TERM_PROGRAM;
  return !!process.stdout.isTTY && unicode && env.TERM !== "dumb" && Number(columns) >= 44;
}
