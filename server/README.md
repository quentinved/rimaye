# Versant server

Rust (edition 2024): axum for HTTP, sqlx on Postgres 16+ (with `pg_trgm` and `unaccent`, no PostGIS), reqwest for
the sites it syncs. One binary serves the web app and its API and runs the sync jobs:

```sh
versant serve                 # web app + API on VERSANT_ADDR (default 127.0.0.1:8787)
versant sync c2c-list         # full import of routes and outings (first run, ~1 h)
versant sync c2c-waypoints    # the mountain index: summits, passes, huts, lakes (~10 min)
versant sync c2c-lines        # missing lines, for --minutes N
versant sync c2c-crags        # each crag's route count and grades, from its own page
versant sync climbingaway     # ClimbingAway's crags and their pages, for --minutes N
versant sync seasons          # when each hut is kept, from its page, for --minutes N
versant sync hikefly          # hike & fly: walks up to a take-off, from Camptocamp and FFVL
versant sync cron             # what the hourly timer runs
```

`src/store.rs` is the only file that writes SQL; `api.rs` is HTTP; each outside site has its own file (`c2c.rs`,
`skitour.rs`, `climbingaway.rs`, `ffvl.rs`, `avalanche.rs`, `brouter.rs`) that turns what it fetches into the store's own types. Migrations in
`migrations/` run when the server starts.

## How the sync works

- `sync c2c-list`: every route and outing that has a location. The API stops at 10,000 results per query,
  so the world is split into boxes (a quadtree) until each box has fewer.
- `sync c2c-waypoints`: the mountain index (the `places` table): every Camptocamp waypoint that is a place
  on a mountain, with all its names, then how many itineraries are named after each (what ranks the Cervin
  above a crag called Petit Cervin). The hourly job runs it again once a week.
- `sync c2c-crags`: list pages leave out a crag's routes, so each crag's own page is read for their count and
  grades (`places.crag_routes`, `grade_min/max/median`, migration 0006), and for its faces, rock, style,
  approach time, safety for children, shelter from rain and best months (`places.crag_facts`, migration 0014):
  ~40 minutes for the 5,300 crags the first time, then each again after a month. The hourly job gives it 5
  minutes.
- `sync seasons`: when each Camptocamp hut and gîte is kept, read from the opening dates its page gives in words
  (`access_period`: "Mi-juin à mi-septembre", "Dal 15/6 al 15/9") by `season.rs`, and whether a room stays open
  while the warden is away (`custodianship`), into `places.season` and `winter_room` (migration 0016). Two in five of
  the huts give dates it can read. Skitour's refuges get theirs from the notes stored with them. Each again after
  a month; the hourly job gives it 3 minutes, which reads the 2,700 huts in about seven runs.
- `sync c2c-lines`: the drawn line or GPS track of each document that has one, routes first, then the
  activities in the app, best documents first. Lines are stored twice: ~5 m detail and ~30 m for
  zoomed-out maps. Opening a document whose line is not fetched yet fetches and stores it on the spot.
  An outing's page also says which routes it was on (`docs.routes`).
- After every sync job, `store::link_tracks` gives each route without a line the track of its best outing
  (`docs.line_from`, migration 0003). Opening such a route also asks Camptocamp and keeps what it finds.
- `sync c2c-changes`: new and edited documents since the last run.
- `sync skitour`: Skitour topos and outings, then GPX lines while the daily quota lasts (`SKITOUR_KEY`).
  An outing comes with its topos and with its track as Skitour simplifies it (a few hundred points), so
  outing tracks need no GPX request.
- `sync climbingaway`: once a week, ClimbingAway's map page, which lists its ~7,500 crags in one request. An
  entry without a name or place, or within 20 m of an earlier one, is left out; a crag gone from the list is
  deleted. Each is then paired with the Camptocamp crag it is (`places.twin`, migration 0013): within 300 m,
  within 1 km under a name 30% alike, or within 5 km under one 70% alike. A twin stays off the map and out of
  search (~2,300); the others join the map (~5,200). Then every crag's own page, one a second (the site takes
  ~3 s a page, ~7 hours the first time), for its count and grades, altitude, faces, rock and style, the walk
  from the car (time, profile, ground at the foot), its parking and the path from it, the topo books it names
  and how many photos it has (`places.crag_facts`). Its description, climbers' reports and photos stay there:
  the place page links to them. A twin whose name is 50% alike fills its Camptocamp crag's missing count and
  grades (`store::fill`), and any twin lends what Camptocamp's page does not say (`store::TWIN`), credited on the
  place page. `?review=climbingaway` in the app shows what became of every crag. The hourly job gives it 5
  minutes.
- `sync hikefly`: hike & fly, walking up to a take-off and flying down (the `hikefly` table, migration 0015).
  First the pages of Camptocamp outings that say paragliding and were never read, for `--minutes` (their list
  record does not say which route they were on: ~1,400 pages the first time). Then every walk is rebuilt from
  three things: FFVL's file of flying sites (one request), each Camptocamp take-off waypoint's page (the way it
  faces, the routes it links; ~300 pages) and the routes those outings were on. A route ends at the take-off
  Camptocamp links it to, else the highest one its line passes within 300 m of, else at the top of its line; its own
  line is cut there (an outing's track standing in for it is shown whole: its licence forbids changing it). A
  Camptocamp take-off within 150 m of an FFVL one is that one. An FFVL take-off whose sheet tells the walk up
  and that no route reaches is a walk of its own, without a line. The landing is the nearest of the take-off's
  FFVL flying area, else the nearest lower one within 8 km. The hourly job reads 5 minutes of outings and
  rebuilds once a week.
- Documents deleted at the source go from here too. Each hour Camptocamp is asked again, for 5 minutes, about the
  documents heard of longest ago (every one within about a month); a 404 or 410 takes the document off, a 400 or
  403 does not, and the step stops if most answers say "gone". Once a month, on a day with 400 calls of its quota
  left, every Skitour list is read again, and what no list holds any more is taken off, unless that is more than
  one in twenty.
- `sync cron`: what the hourly timer runs. Only one sync runs at a time (Postgres advisory lock).
- Every job, when it ends, records its run in `sync_state` under `run.<job>`: when it started, each step of the
  hourly job with its seconds and error, and why it failed. The admin page reads it.

## The admin page

`/admin/` (`GET /api/board/admin`, the owner's: sign in at `/?roadmap=owner` first) says whether the sync keeps each source fresh, from those runs and the newest
documents stored, then what each source brought: documents by kind, lines and photos, what was stored in the
last day and week, outings per day, the latest outings and newest itineraries, places by kind, the sync state,
and the database's tables and sizes. It only reads; feedback is counted, never shown. It has no sign-in yet, so
`robots.txt` and the page keep it out of search engines. Its one read of the whole `docs` table runs once a
minute at most: the answer is kept that long.

No PostGIS needed: extents are core Postgres `box` values with a GiST index; search is trigram matching on
accent-folded text (`pg_trgm`, `unaccent`).
