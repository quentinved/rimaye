# How Rimaye looks and talks

Rimaye is a dark panel beside a full-bleed 3D map, with a few pieces of dark glass on the map itself: the colour
belongs to the map, and the interface is light ink with one warm accent, the orange of alpenglow. The look is plain
CSS on the tokens below; no design system is added.

## Principles

1. **The map first.** The panel is part of the window; what floats on the map is dark glass (`.glass`: `--surface`
   with a 24 px backdrop blur and a half-pixel light edge), few pieces, each in its own place (Layout, below). The
   colour belongs to the map (activities, slope angles, avalanche danger, the photos). The interface is ink and one
   accent.
2. **Readable by everyone.** Text is light ink at WCAG AA or better on the panel, `--ink-3` included; nothing under
   12 px is meant to be read; numbers line up; nothing is said by colour alone.
3. **Names stand out.** Summits, routes, headings and key numbers are set in the display face; everything else in
   the system's own, so the app feels native on a Mac or a phone.
4. **Warm, not cute.** Alpenglow on dark rock, plain words, no exclamation marks.
5. **One block to change it.** Every colour, face, radius and shadow of the interface is a token in the `:root`
   block at the top of `web/style.css`. Another palette, or a renamed app, is that block.

## Layout

Each part of the screen has one place, taken from the map apps that do it best:

- **The panel is part of the window** (Apple Maps, Gaia): flush with the left edge, full height, `--panel`, not a
  card floating on the map. From the top: the name with help and safety, the sections (Explore, Ideas, Plan,
  Saved) named in a row so nobody misses them (Mapy, Apple Maps), the search, then Filters and the season on
  one row, since both change what the lists and the map show.
- **The map's tools stand in one labelled column at the right edge** (Windy): Relief (Sun, Slope, Terrain), Photos,
  Lines, Huts, Parapente. The card a tool opens sits beside the column, at its top; the Lines menu opens there too.
- **Moving the map** (base map, zoom, north, where I am) is a column at the foot of the same edge (Komoot, Gaia).
- **Time and the snow imagery** sit along the bottom of the map; the elevation profile above them.
- On a phone the panel is a sheet, the sections a bar at its foot (at its top in the iPhone app), the tools a row
  along the top of the map.

The accent is spent on what is chosen or on: the open section, a tool that is on (a tint and an orange icon, not
an orange block, so it still means something with three tools on), the main button of a view, links, focus.

## Colour

| Token | Value | Role |
|---|---|---|
| `--panel` | `rgba(14, 16, 21, 0.95)` | the panel, nearly opaque so its text never fights the imagery |
| `--surface` | `rgba(16, 18, 24, 0.8)` | the glass: what floats on the map, sheets, dialogs |
| `--card` | white at 5.5 % | what sits on the glass: cards, stat tiles |
| `--ink` | `#f4f4f5` | text and icons |
| `--ink-2` | `#b4b4bd` | secondary text, unpressed controls |
| `--ink-3` | `#85858f` | footnotes, credits, placeholders (still AA on the panel) |
| `--fill`, `--fill-2` | white at 9 %, 6 % | a control's ground, a quieter one |
| `--hover` | white at 12 % | under the pointer |
| `--hairline` | white at 10 % | dividers, a card's edge |
| `--border` | white at 20 % | a control's edge: inputs, dashed slots, ticks |
| `--accent` | `#ff6a3d` | alpenglow: links, the main button, a tool that is on, focus |
| `--accent-soft` | accent at 16 % | its tint |
| `--on-accent` | `#ffffff` | text on an accent fill (2.8:1, so bold labels only) |
| `--good`, `--warn`, `--danger` | `#4ade80`, `#ffb37a`, `#f87171` | verdicts as text: who a line suits, what to watch |
| `--danger-soft` | red at 16 % | the ground of a warning |

Map and data colours stay where they are and are not tokens: activities (`ACTIVITIES` in `ui.ts`), difficulty
(`difficulty.ts`), slope classes, avalanche levels, huts, wind speeds. A canvas the panel draws (the elevation
profile) reads its colours from these tokens.

## Type

- **Text: the system face** (`--text`: SF Pro on Apple devices, Segoe UI on Windows), 15 px. Nothing to download,
  every accent the Alps' names need, and the app reads like the device it runs on.
- **Display: Space Grotesk** (Bunny Fonts, 500 to 700) for names, headings and key numbers: a summit, a route, a
  dialog's title, the stat tiles. Without the network it falls back to the system face.
- Headings are display in sentence case: 17 px for a list's (`.section-title`) and a page's sections (`.text h3`),
  and the filter sheet's groups. The small label above a page's title (`.eyebrow`: the activity, the kind of
  place) is tracked capitals in the accent. Numbers take `font-variant-numeric: tabular-nums`.

## Space, shape, depth

- **Spacing**: 4, 6, 8, 12 inside a block, 14 px the panel's gutter, `--gap` (12 px) between a floating panel and
  the edge of the screen.
- **Radii**: `--radius` (16 px) for what floats on the map (the tool column, tray cards, dialogs);
  `--radius-s` (10 px) for what sits on the glass (cards, tiles, inputs, notes); pills and switches are round.
- **Depth**: floating panels take `--shadow`; a lifted thing on the glass (a row being dragged) takes
  `--shadow-s`. Cards on the glass are flat: a hairline, no shadow.

## Icons

Line icons on a 24 px grid, 1.8 px round-capped strokes in `currentColor` (`ICON` in `ui.ts`), one weight
everywhere. An icon stands beside a word, not instead of it, except where the convention is universal (close,
back, zoom). No emoji in the interface: the arrows and triangles of a guidebook (↑ ascent, ▲ top) are type, and stay.

The app is called Rimaye on screen, the crack where a glacier pulls away from the rock. The logo is a block of ice
with that crack through it (`index.html`), beside RIMAYE in Unbounded 700, the only place that face is used; the
drawing tool stamps the block on its dark band (`logo` in `topo.ts`). The icon is the letter: Unbounded's R in
ultramarine on ice, the crack cut through it (`favicon.svg`, its R drawn as a path so it needs no font, and
`favicon.ico`, `apple-touch-icon.png`, `og.png`, the card a shared link shows, drawn from it). The code, the server, the domain and the iPhone app still say Versant.

## Voice

Rimaye talks to one person, in the second person, like someone who knows the valley and has nothing to sell.
Short sentences, the words climbers and walkers use, honest about what it cannot know. A verdict says what it was
computed from; nothing it says is a go.

| Do | Don't |
|---|---|
| "Rimaye helps you read the mountain, it does not tell you it is safe." | "Stay safe with smart insights" |
| "Nobody reported on this line on Camptocamp or Skitour yet." | "No data available." |
| "Zoom in on a valley or a massif to see its itineraries." | "Zoom in to load results" |
| "Itineraries you save appear here. They stay on this device." | "Your saved items will appear here!" |
| "Search a summit, a hut, a route" | "Search summits, routes, places" (a list, not a question) |
| "Summit", "Where to park" | "SUMMIT", "PARKING" in tracked capitals |
| "The Rimaye line" | "The Rimaye line 🤷" (an emoji doing the tone) |
| "Something wrong, missing, or just great? Send feedback" | "We'd love your feedback! 🚀" |

Sentence case everywhere, buttons included ("Plan a route", "Send feedback"). A button says what it does; a link
says where it goes. Numbers carry their unit and a thin space ("2 525 m", "4 h 30").
