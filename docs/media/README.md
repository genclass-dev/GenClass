# docs/media

## genclass-live-fixes.gif

The animation at the top of the repository README: 23 seconds, 800x450, 10 frames a second, no sound, 1.3 MB.

It is cut from the 28.5 s live-fixes reel (1920x1080, takes recorded 2026-11-29): five invented apps, each written
with one bug, recorded in headless Chrome with the published `@genclass/runtime@0.3.0-beta.7` in `guard` mode with
`visual: { on: true, fix: true }` and telemetry off. Both are opt-in: `observe`, the default, reports and changes
nothing. Every fix in it is the runtime acting on the page. The captions, the red and green labels and the
"Slowed down 6x" stretch were added in the edit; each caption repeats what the runtime's own report for that take
said.

| app | the bug | what GenClass did | by |
|---|---|---|---|
| Tidewell Dental | a closed popup left `pointer-events: none` on `<body>`, so the page ignores clicks | removed the inline declaration | measured check |
| Quillbill | a slower client lookup lands last and puts the wrong client on the invoice | reverted the stale write 0.13 s later (stale 0.99) | model |
| Rice Lantern (phone) | the spice sheet left `overflow: hidden` on `<body>`, so the menu cannot scroll | removed it after two scroll attempts moved nothing | measured check |
| Tern | the answer for "P" arrives after the one for "Porto", and Enter picks Paris | dropped the stale results (stale 0.97); the first take, without GenClass, shows the bug | model |
| Indigo & Thread | dark mode leaves the Pay label white on a light button (contrast 1.18:1) | one CSS rule with a readable colour | measured check |

These are five recordings, not a rate. How often `guard` acts, next to how often it acts when it should not, is in
[RESULTS.md](../runtime/RESULTS.md) section 1; the measured checks' numbers are in sections 13 and 14.

What the GIF leaves out or changes against the reel:

- The 2.3 s title card, the 3.2 s end card and the music are left out.
- In the invoice clip, seven frames (0.23 s) in which the edit's label changes a moment before the page does are held
  on the frame before them, so no frame shows "Wrong client" or "Right client" over the other client's details.
- Nothing else: same order, same speed, scaled from 1920x1080 to 800x450 and reduced to 128 colours.

How it was made (ffmpeg 8):

```bash
SEL="select='not(between(n,196,199)+between(n,221,223))'"
ffmpeg -ss 2.3 -t 23 -i genclass-live-fixes.mp4 \
  -vf "$SEL,fps=10,scale=800:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff" palette.png
ffmpeg -ss 2.3 -t 23 -i genclass-live-fixes.mp4 -i palette.png \
  -lavfi "$SEL,fps=10,scale=800:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle" \
  genclass-live-fixes.gif
```

The reel itself (3.9 MB), the five apps and the recording scripts are not in the repository yet.
