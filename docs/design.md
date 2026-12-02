# How Versant looks and talks

The apps people actually take to the mountains (AllTrails, Komoot, Strava, Gaia GPS, Google Maps, PeakVisor, and
Camptocamp and Skitour on the web) put light panels on the map, keep colour for the map and the photos, letter
everything in one plain sans, and say things the way a friend at the trailhead would. Windy and FATMAP chose dark
panels, which suit layers that glow; Versant's colour is in its lines and its slopes, and they read better beside
paper. What these apps share is their map engine, Mapbox GL or its open fork MapLibre (Komoot sponsors it), which
Versant already uses; no design system is common to them, so none is added here: the look is plain CSS on the
tokens below.

## Principles

1. **The map first.** Panels are paper laid on the map: opaque, quiet, out of the way. The colour belongs to the
   map (activities, slope angles, avalanche danger, the photos). The interface is ink and one accent.
2. **Readable by everyone.** Text is ink on paper at WCAG AA or better, `--ink-3` included; nothing under 12.5 px
   is meant to be read; numbers line up; links are underlined; nothing is said by colour alone.
3. **Made, not generated.** A guidebook more than a dashboard: real headings in sentence case, buttons with an
   edge, square corners on anything that is not round, photos where there are photos. No glass, no gradients, no
   glow, no emoji standing in for icons, no tracked capitals over every block.
4. **Warm, not cute.** Paper and rust, plain words, no exclamation marks.
5. **One block to change it.** Every colour, face, radius and shadow of the interface is a token in the `:root`
   block at the top of `web/style.css`. Another palette, or a renamed app, is that block.

## Colour

| Token | Value | Role |
|---|---|---|
| `--surface` | `#f8f5ef` | the paper: panels, sheets, dialogs, map cards |
| `--card` | `#ffffff` | what sits on the paper: cards, inputs, buttons, the pressed segment |
| `--ink` | `#1f1d1a` | text and icons (15.5:1 on paper) |
| `--ink-2` | `#4b4740` | secondary text, unpressed controls (8.5:1) |
| `--ink-3` | `#6e685e` | footnotes, credits, placeholders (5.1:1, still AA) |
| `--fill`, `--fill-2` | ink at 6 %, 3.5 % | a control's ground, a quieter one |
| `--hover` | ink at 8 % | under the pointer |
| `--hairline` | ink at 12 % | dividers, a card's edge |
| `--border` | ink at 22 % | a control's edge: buttons, inputs, chips, switches off |
| `--accent` | `#ae3f1b` | alpenglow on rock: links, the main button, a tool that is on, focus (5.5:1; white on it 6:1) |
| `--accent-soft` | accent at 10 % | its tint (the accent stays AA on it) |
| `--on-accent` | `#ffffff` | text on an accent fill |
| `--good`, `--warn`, `--danger` | `#1e7a3e`, `#8f5a00`, `#b3261e` | verdicts as text: who a line suits, what to watch (all AA) |
| `--warn-soft`, `--danger-soft` | their tints | the ground of a warning |
| `--scrim` | ink at 45 % | behind a dialog |

Map and data colours stay where they are and are not tokens: activities (`ACTIVITIES` in `ui.ts`), difficulty
(`difficulty.ts`), slope classes, avalanche levels, huts. Over a photo (the viewer, the drawing tool) the same
tokens take light-ink values (`.lightbox, .topo` in `style.css`): that block is also where a dark mode would start.

## Type

- **Text: Fira Sans** (Bunny Fonts, 400 to 700): a humanist sans in the line of FF Meta, open, with a large
  x-height that keeps 13 px readable and every accent the Alps' names need. It replaces the system face, so the app
  reads the same on every device; without the network it falls back to the system's.
- **Display: Source Serif 4** (600/700), for names and headings only: a summit, a route, a section. Names on a
  printed map and in a guidebook are set in a serif; here it tells a place apart from the words about it.
  Numbers are not display: they use the text face with `font-variant-numeric: tabular-nums`.

| Use | Size / weight |
|---|---|
| Page title (a summit, a route) | display 27 / 700 |
| Dialog title | display 24–28 / 700 |
| Section heading (`.section-title`, `.text h3`) | display 17–18 / 600 |
| Card title, place in search | display 16 / 600 |
| Body, inputs | 15 / 400, line height 1.5 |
| Controls, secondary text | 14 / 500–600 |
| Facts on a card, footnotes, credits | 13 / 400 |
| Key numbers (stat tiles, the sun bar) | 16–20 / 700, tabular |

## Space, shape, depth

- **Spacing** on a 2 px step: 4, 6, 8, 12 inside a block, 14 px the panel's gutter, 20 px above a section heading,
  `--gap` (12 px) between a floating panel and the edge of the screen.
- **Radii**: `--radius` (12 px) for what floats on the map (the panel, the dock, tray cards, dialogs, tips);
  `--radius-s` (6 px) for what sits on the paper (buttons, inputs, chips, cards, notes, thumbnails); 4 px for small
  marks (a grade, the Beta badge, a photo in a card). Fully round only for what is round: switches, map markers,
  dots, the action circles.
- **Depth**, three steps: flat (a card on the paper: a hairline, no shadow); raised (`--shadow-s`: under the
  pointer, the pressed segment, a slider's thumb); floating (`--shadow`: a panel over the map). A dialog floats
  over `--scrim`.

## Icons

Line icons on a 24 px grid, 1.8 px round-capped strokes in `currentColor` (`ICON` in `ui.ts`), one weight
everywhere. An icon stands beside a word, not instead of it, except where the convention is universal (close,
back, zoom). No emoji in the interface: the arrows and triangles of a guidebook (↑ ascent, ▲ top) are type, and stay.

The logo is a peak in two flat faces, a versant in the sun and one in the shade: the lit face takes `--accent`, the
other `--ink` (`.logo .lit`, `.logo .shade`). `favicon.svg` and `apple-touch-icon.png` hold the same two colours on
the paper; the drawing tool stamps it on a dark band, lit in the light-ink accent (`logo` in `topo.ts`).

## Voice

Versant talks to one person, in the second person, like someone who knows the valley and has nothing to sell.
Short sentences, the words climbers and walkers use, honest about what it cannot know. A verdict says what it was
computed from; nothing it says is a go.

| Do | Don't |
|---|---|
| "Versant helps you read the mountain, it does not tell you it is safe." | "Stay safe with smart insights" |
| "Nobody reported on this line on Camptocamp or Skitour yet." | "No data available." |
| "Zoom in on a valley or a massif to see its itineraries." | "Zoom in to load results" |
| "Itineraries you save appear here. They stay on this device." | "Your saved items will appear here!" |
| "Search a summit, a hut, a route" | "Search summits, routes, places" (a list, not a question) |
| "Summit", "Where to park" | "SUMMIT", "PARKING" in tracked capitals |
| "The Versant line" | "The Versant line 🤷" (an emoji doing the tone) |
| "Something wrong, missing, or just great? Send feedback" | "We'd love your feedback! 🚀" |

Sentence case everywhere, buttons included ("Plan a route", "Send feedback"). A button says what it does; a link
says where it goes. Numbers carry their unit and a thin space ("2 525 m", "4 h 30").
