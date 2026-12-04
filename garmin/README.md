# Rimaye on a Garmin watch

A prototype, and the smallest one that puts a Rimaye line on a Garmin: the watch asks for the itineraries around
where it stands, you pick one, and it arrives in the watch's own courses. From there the watch does what it
already does well: its map, its off-course alert, its recording, and the day ends up in Garmin Connect.

This app draws no map and records nothing itself. A Connect IQ app that did would have a few hundred kilobytes
of memory to redraw what the watch already ships.

**It has never been compiled.** The Connect IQ SDK is downloaded with a Garmin account, and none was at hand
when this was written. The code follows Garmin's API pages and the open-source
[gimporter](https://github.com/gimportexportdevs/gimporter), which gets a GPX file onto a watch the same way.
Expect to fix a type annotation or two at the first build.

## What it does

1. Finds the watch's position (one fix).
2. Asks the server for the routes with a line within about 10 km: `GET /api/watch/lines?bbox=...&kind=route&line=true`.
   The answer is a dozen titles at most, each with its climb and its document (`c2c/route/45139`): a watch has
   no room for the cards the web app reads.
3. Lists them. START on one asks for `GET /api/doc/<document>/line.gpx`; the watch saves the file with its
   courses and offers to open it.

Every request goes through the phone and Garmin Connect, over Bluetooth: no phone, no list.

Both routes are in `server/src/api.rs` and are tested (`server/tests/features/watch.feature`). They read what
the search and the itinerary page already read; the GPX names the itinerary and carries its author, licence and
link.

## Trying it

1. Install the Connect IQ SDK Manager (developer.garmin.com/connect-iq/sdk), sign in with a Garmin account,
   download the current SDK and one of the watches in `manifest.xml`.
2. In Visual Studio Code, install Garmin's "Monkey C" extension, open this folder, and let it create a
   developer key ("Monkey C: Generate a Developer Key"). The key stays out of the repository.
3. "Run Without Debugging" starts the simulator. Give it a position (Simulation, Set Position) near itineraries:
   45.92, 6.87 is Chamonix.
4. The published server answers these two routes only once this branch is deployed. Before that, run the server
   here (`scripts/local.sh`) and set `SERVER` in `source/RimayeApp.mc` to `http://127.0.0.1:8787`. If the
   simulator refuses plain http, look for "Use Device HTTPS Requirements" in its Settings menu.
5. On a real watch: "Monkey C: Build for Device", then copy the `.prg` to `GARMIN/APPS` on the watch over USB.
   A real watch only reaches an `https` address.

## What it is not yet

- **The line you chose or drew in Rimaye.** The watch lists the catalogue around it; it cannot be told "this
  one". The way there is a code: the watch shows six characters, you type them where the line is, the server
  hands the line over. That needs a place to keep the code and a screen to type it on, so it waits.
- A line Camptocamp has and Rimaye has not fetched yet: the file is only made from lines the server holds.
- Elevation. The stored lines are flat; the watch adds its own where it has a map.
- In the Connect IQ Store. A sideloaded build is for one's own watch.
