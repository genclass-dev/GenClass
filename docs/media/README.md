# docs/media

The pictures in the repository's [README](../../README.md), and how each one was made. None has sound.

| file | what it shows | size |
|---|---|---|
| `charged-twice.gif` | the playground's "Charged twice", with GenClass off, then on | 1232 px wide, 14.3 s, 0.3 MB |
| `claude-code.gif` | Claude Code finding, fixing and proving a stale response with `@genclass/mcp` | 1200 px wide, 20.7 s, 2.4 MB |
| `live-watch.gif` | the Live Watch wall (beta) on a real store | 1000 px wide, 4.2 s, 0.5 MB |
| `icon.png` | the GenClass icon, readable on light and dark pages | |

**`charged-twice.gif`** was recorded on 2026-12-29 from [genclass.dev/playground](https://genclass.dev/playground)'s own files in headless
Chromium, with `@genclass/runtime@1.0.0`. The ticket shop and its server are pretend; the runtime is the released one and decides live.
For this recording the playground's setting was changed to `mode: "guard"`, `aggressiveness: "balanced"`, which is what `init --mode guard`
gives you; on the website it runs in `heal` and `eager`. Visual fixes stay on as there, and have no part in this bug. The default, `observe`, reports and changes nothing. The page plays the clicks itself. The only thing added is the blue pointer
that presses "Same clicks, GenClass on". Cut out: the wait before the first click and the page's reload between the two runs. It is one
recording and not a rate; the rates are in [RESULTS.md](../runtime/RESULTS.md).

**`claude-code.gif`** is cut from a 59 s screen recording of a real Claude Code session (2026-12-03) on a demo paint store written with
one stale-response bug. A script typed in the store's search box. Waiting is cut out and the picture is cropped to the window that
matters; nothing was added.

**`live-watch.gif`** is 4.2 s of the wall clip on [genclass.dev/live-watch](https://genclass.dev/live-watch): a real online
store with 30 scripted visitors, in dark mode. The blue pointer is the person using GenClass, the green dots are the visitors. The labels show only the device.
