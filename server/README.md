# Versant server

Rust (edition 2024): axum for HTTP, sqlx on Postgres 16+ (with `pg_trgm` and `unaccent`, no PostGIS), reqwest for
the sites it syncs. One binary serves the web app and its API and runs the sync jobs:

```sh
versant serve                 # web app + API on VERSANT_ADDR (default 127.0.0.1:8787)
versant sync c2c-list         # full import of routes and outings (first run, ~1 h)
versant sync c2c-waypoints    # the mountain index: summits, passes, huts, lakes (~10 min)
versant sync c2c-lines        # missing lines, for --minutes N
versant sync c2c-crags        # each crag's route count and grades, from its own page
versant sync cron             # what the hourly timer runs
```

`src/store.rs` is the only file that writes SQL; `api.rs` is HTTP; each outside site has its own file (`c2c.rs`,
`skitour.rs`, `avalanche.rs`, `brouter.rs`) that turns what it fetches into the store's own types. Migrations in
`migrations/` run when the server starts.

## How the sync works

- `sync c2c-list`: every route and outing that has a location. The API stops at 10,000 results per query,
  so the world is split into boxes (a quadtree) until each box has fewer.
- `sync c2c-waypoints`: the mountain index (the `places` table): every Camptocamp waypoint that is a place
  on a mountain, with all its names, then how many itineraries are named after each (what ranks the Cervin
  above a crag called Petit Cervin). The hourly job runs it again once a week.
- `sync c2c-crags`: list pages leave out a crag's routes, so each crag's own page is read for their count and
  grades (`places.crag_routes`, `grade_min/max/median`, migration 0006): ~40 minutes for the 5,300 crags the
  first time, then each again after a month. The hourly job gives it 5 minutes.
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
- `sync cron`: what the hourly timer runs. Only one sync runs at a time (Postgres advisory lock).

No PostGIS needed: extents are core Postgres `box` values with a GiST index; search is trigram matching on
accent-folded text (`pg_trgm`, `unaccent`).
