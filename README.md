# Rimaye: free 3D mountain maps

A free, FATMAP-style mountain map. Every Camptocamp itinerary and outing, searchable and drawn on a 3D map,
real winter satellite imagery, slope angles, an itinerary planner with elevation profile, and fly-overs.
Rimaye was first called Versant, and the code still is: the server binary, the database, the `VERSANT_*`
variables, the iPhone project and the first address keep that name.

```
web/      the app: HTML, CSS and strict TypeScript (web/src), MapLibre GL JS from npm; built by build.ts
server/   Rust (axum, sqlx, reqwest): API + static files + sync jobs
ios/      the iPhone app (SwiftUI): the web map in a web view, GPS recording, a peak finder, offline areas
garmin/   a prototype for Garmin watches (Connect IQ): the lines around the watch, into its own courses
deploy/   systemd service and hourly timer, build for the Oracle VM, install guide
test/     unit tests of the web app's rules
scripts/  setup.sh (a new machine, once) and local.sh (run it here)
```

It runs at https://rimaye.quentinvedrenne.com (https://versant.quentinvedrenne.com serves the same).

- **A 3D map** with every Camptocamp and Skitour itinerary and outing on it, the SAC's routes from swisstopo,
  France's ski routes from Skitourenguru and the Petzl Foundation, the French parks' own hikes, Switzerland's
  signed routes from SwitzerlandMobility and the signed routes of OpenStreetMap (via ferrata, long walks,
  mountain bike), searchable by name, in any language, or in plain
  words ("easy hike near me", "rando à ski facile moins de 1000 m").
- **The terrain read for you**: slope angles, a filter by slope, aspect and altitude, the sun at any hour, and real
  winter satellite snow.
- **Plan** a day from where it starts to where it goes: the lines Camptocamp and Skitour hold for it, the same
  line told by both shown once, with the car park, the arrival and the latest trip reports. A mountain alone
  gives the car parks it is climbed from, a car park alone where its lines go. Where nobody wrote the line,
  Rimaye draws its own along trails or across the terrain, with its elevation profile, walking or skinning
  time, GPX in and out, and a link to share.
- **Safety** on every itinerary and planned line: who it suits, its steep ground against today's avalanche
  bulletin, the weather, daylight, what to bring. A reading aid, never a go.
- **Places** with their own pages: summits, huts with their beds and winter rooms, crags, where to park.
- **Paragliding**, a tool on the map: the forecast wind over the relief, live stations and take-off cards for paragliding.
- **An iPhone app**: GPS recording with a line to follow, a camera peak finder, offline areas.

Everything in detail: [docs/features.md](docs/features.md). Sources and their terms: [docs/data.md](docs/data.md).
The server: [server/README.md](server/README.md). The iPhone app: [ios/README.md](ios/README.md). Deploying:
[deploy/README.md](deploy/README.md).

## Run it locally

```sh
scripts/setup.sh            # once: Node, Rust, PostgreSQL 17 (Homebrew on a Mac), the database, a first build
scripts/local.sh            # http://127.0.0.1:8787: the web app rebuilt on every save, and the server with its API
```

The server serves the page and the API on one address, so the local page always talks to the local server.
The database starts empty: `scripts/setup.sh --sync` imports Camptocamp (~1 h 30), or `scripts/setup.sh --dump
versant.dump` loads a copy someone on the project made without people's messages:
`pg_dump -Fc --exclude-table-data=feedback -d versant -f versant.dump`.
http://127.0.0.1:8787/admin/ shows the owner what the database holds (`VERSANT_OWNER_TOKEN` in `server/.env`,
32 characters or more, then sign in at `/?roadmap=owner`)
and whether the sync keeps it fresh ([server/README.md](server/README.md#the-admin-page)).

By hand, step by step:

```sh
# Postgres 16+ with contrib (pg_trgm, unaccent). Homebrew: brew install postgresql@17
createdb versant
cd server
cargo run --release -- sync c2c-list        # first import, ~1 h (all routes and outings, no lines yet)
cargo run --release -- sync c2c-waypoints   # the mountain index search flies to, ~10 min
cargo run --release -- sync c2c-lines --minutes 480   # drawn lines and GPS tracks, best first
npm install && npm run dev &                # builds web/ into deploy/dist/web, again on every save
cargo run --release -- serve                # http://127.0.0.1:8787, serves deploy/dist/web
```

Tests, all run by CI:

| What | Command | Needs |
|---|---|---|
| The server's rules, with [rstest](https://docs.rs/rstest) cases | `cd server && cargo test` | nothing |
| The API as people meet it: [cucumber](https://cucumber-rs.github.io/cucumber/main/) features in `server/tests/features`, the server on a throwaway database in front of a fake Camptocamp | `cd server && cargo test --test features` | `VERSANT_TEST_DATABASE_URL` |
| The web app's rules | `npm test` | nothing |
| End to end: the built page in Chromium ([Playwright](https://playwright.dev), `e2e/`), outside sites blocked | `npm run e2e` | `VERSANT_TEST_DATABASE_URL`, `npx playwright install chromium` once |
| The iPhone app | `ios/Tools/dev.sh test` | Xcode |

`VERSANT_TEST_DATABASE_URL` names a Postgres where the tests may create (and drop) their own database:
`postgres://localhost/postgres` with Homebrew's. Without it `cargo test` skips the features and says so.
`npm run test:all` runs every one but the iPhone app's.

CI also refuses unformatted code and lint warnings: `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings`
in `server/` (Rust 2024, clippy's pedantic lints, see `[lints]` in `Cargo.toml`), `npm run format:check` (Prettier)
for the TypeScript.

The web app is TypeScript (`web/src/*.ts`, strict, no `any`), so a browser never loads `web/` itself: the
server serves `deploy/dist/web`, which `build.ts` writes with the app as one minified script and one
stylesheet named by their content. The tests (`test/*.test.ts`) and the two scripts (`build.ts`, `no-any.ts`)
are TypeScript too, run by Node as they are (22.18 or later). The one JavaScript file is the script the iPhone
app injects into the page (`ios/Versant/Resources/MapPhone.js`).

- `npm run dev`: rebuilds on every save under `web/`. It only strips the types (fast), it does not check them.
  Esri's satellite photo needs an ArcGIS key: `ARCGIS_KEY=...` in a `.env` at the top of the repository.
- `npm run typecheck`: `tsc` on `web/src`, `tsc -p tsconfig.node.json` on the tests and scripts, then
  `no-any.ts`, which refuses a written `any`, any JavaScript file, and a `fetch` outside `web/src/sites`
  (one file per outside site).
- `npm test`: the unit tests.
- `npm run format`: Prettier over the TypeScript (`.prettierrc`).
- `npm run build`: the type check, the tests, then one build from an empty folder. This is the one to run
  before publishing.

The server and Cloudflare Pages tell browsers to keep `/assets/*` for a year, so a file in `web/assets` must
change name when its content changes.

## Releasing a version

Add the entry at the top of `CHANGELOG.md` and give `server/Cargo.toml` the same version (`cargo test`
fails until they agree): the web app takes its version from the changelog, the server from Cargo. The
iPhone app keeps its App Store version (`MARKETING_VERSION`), with the build number `dev.sh testflight` sets.
Move what shipped to the Shipped lane.

## Licence

The code is MIT (`LICENSE`). The data is not ours: each source keeps its own licence, listed in
[docs/data.md](docs/data.md). In this repository that means `ios/Versant/Resources/Peaks.json` (Camptocamp
waypoints, CC BY-SA 3.0) and the Skitour topos and refuge in `server/fixtures/skitour/` (skitour.fr, CC BY-SA
4.0, the refuge's phone number taken out), kept as test fixtures; the outing beside them is made up. The two
routes in `server/fixtures/geotrek/` are the Parc national des Écrins' (Licence Ouverte 2.0, read 2026-12-17,
their lines cut to six points), and the rows in `server/fixtures/schweizmobil/` are the Federal Roads Office's
(SwitzerlandMobility's routes, opendata.swiss "Open use. Must provide the source", read 2026-12-18, their lines
cut to a few points). The routes in `server/fixtures/osm/` are © OpenStreetMap contributors (ODbL 1.0, read
2026-12-18), and the ski areas in `server/fixtures/openskimap/` are OpenSkiMap's (© OpenStreetMap contributors, ODbL
1.0, Skimap.org, read 2026-12-18, their outlines cut to a few points). The three avalanche accidents in
`server/src/slf.rs`'s tests are the WSL Institute for Snow and Avalanche Research SLF's (CC BY 4.0, read 2026-12-18),
and the avalanche in `server/src/avalanche.rs`'s tests is trimmed from one the Lawinenwarndienst Tirol recorded on
avalanche.report (CC BY 4.0). The Camptocamp, Skitour and Skitourenguru logos in `web/img/` are theirs, and the
maps and photos in the pictures under `web/about/media/` belong to the sources credited on the map.

Rimaye is an independent project, not affiliated with Camptocamp, Skitour, ClimbingAway, swisstopo, the SAC,
Skitourenguru, the Petzl Foundation, the French parks, SwitzerlandMobility, the Federal Roads Office,
OpenStreetMap, OpenSkiMap, Strava (FATMAP) or any other source it shows.
