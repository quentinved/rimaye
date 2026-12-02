# Data and its terms

Every outside source the web app, the server and the iPhone app use, what it gives, and what its terms ask.
A new site gets its row here, a file of its own in `web/src/sites/` (or the server's `src/`), and its credit on screen.

| What | Source | Licence / terms |
|---|---|---|
| Itineraries (routes) | Camptocamp API, synced into Postgres | CC BY-SA 3.0, credit + link back (done in the detail view) |
| Outings | Camptocamp API | CC BY-NC-ND 3.0: show as is, credit the author, no commercial use |
| Mountain index (summits, passes, huts, lakes, trailheads) | Camptocamp waypoints | CC BY-SA 3.0 (coordinates also ODbL), credit + link back (done on the place page) |
| Crags: number of routes, grades, height, faces, rock, style, approach time, safety for children, shelter from rain, best months | Each crag's own Camptocamp page (`sync c2c-crags`) | CC BY-SA 3.0, credit + link back (on the place page) |
| Crags Camptocamp lacks (place, number of routes, grades), and what a Camptocamp crag's page leaves out: altitude, faces, rock, style, the walk from the car, parking and the path from it, the topo books it names | ClimbingAway (climbingaway.fr): its map page's list once a week, then the crags' own pages (`sync climbingaway`, one page a second). What became of each: `?review=climbingaway` | No licence or terms published, only "© ClimbingAway"; robots.txt allows everything. Credit and link back on the place page, beside every figure it gave, and on the map while the path is drawn. Descriptions, climbers' reports and photos (each its photographer's, published on ClimbingAway with their consent) are not copied: the page links to them. Copied at the owner's request without the operator's consent: ask them, or take it out if they object |
| Haute-Savoie crag topos | escalade-74.com (Gilles Brunot), **linked only** | All rights reserved: its legal notice forbids reproducing any part without the author's written consent, so nothing is copied |
| Avalanche danger levels and bulletins | Each warning service (Météo-France, SLF, AINEVA, the Austrian services…), gathered by avalanche.report (`static.avalanche.report/eaws_bulletins`), through our server's 30-minute cache | Each service's own terms (SLF and ALBINA: CC BY 4.0; Météo-France: Licence Ouverte): the card names the service and links to it. Not every service's terms were found in writing |
| Avalanche warning regions | EAWS regions, vector tiles from avalanche.report | CC0 |
| Forecast on a place page | Open-Meteo, asked from the browser | CC BY 4.0, free for non-commercial use, credit (on the page) |
| Skitour topos and outings | skitour.fr API (needs a key, 1,000 requests/day) | CC BY-SA 4.0 / CC BY-NC-ND 4.0, link back and credit |
| Skitour refuges: type, beds, winter room, access, notes | skitour.fr API `/refuges`, once a week (one request) | CC BY-SA 4.0, link back (on the place page) |
| When a hut or gîte is kept, and whether a room stays open without its warden | Each Camptocamp hut's and gîte's own page (`access_period`, `custodianship`), read again every month (`sync seasons`, three minutes an hour); else what a Skitour refuge's notes say of it | CC BY-SA 3.0 / 4.0, as the place page credits them; the page quotes the words the dates were read from |
| Hut bookings | FFCAM huts' own sites (`*.ffcam.fr`), SAC, Alpenverein and hut-reservation.org pages, **linked only** | FFCAM's legal notice forbids reproducing its pages without written consent; the others publish no open licence. The hut page links the site Camptocamp names for the hut |
| Winter snow | Copernicus Sentinel-2 (green 10 m and short-wave infrared 20 m, last 14 months) through Esri's "Sentinel-2 Views" image service, no key | Copernicus data: free, credit. Esri states no terms for keyless use: if it closes, tile the same scenes from AWS open data |
| France: aerial photos (20–50 cm), Plan IGN, official slope map, winter trails | IGN Géoplateforme, no key | Licence Ouverte Etalab 2.0: free, commercial use allowed, credit "© IGN" |
| Switzerland and its border area: aerial photos (10 cm), national maps (summer and winter), ski touring routes | swisstopo WMTS (wmts.geo.admin.ch), no key | swisstopo open data since 2021: free, commercial use allowed, credit "© swisstopo"; fair use of the service |
| Austria: aerial photos (30 cm) | basemap.at, no key | CC BY 4.0, credit "basemap.at" |
| Terrain: the 3D map, slope angles, line of sight, the planner's terrain legs | Mapterhorn (Terrarium tiles, 512 px): the best open LiDAR per country (IGN, swisstopo, Austria, Italy...), Copernicus 30 m elsewhere | Open data, each country's source listed at mapterhorn.com/attribution; credit "© Mapterhorn" (on the map) |
| Satellite outside France, Switzerland and Austria | Esri World Imagery | **Not licensed for a public launch**: to be replaced by a licensed key or national photos before Versant leaves beta |
| Photos of a place when Camptocamp has none | Wikimedia Commons, asked from the browser, no key | Each photo's own licence and author, credited with the picture |
| Towns and streets in search | Nominatim (OpenStreetMap), asked from the browser | ODbL; a community server with a fair-use policy: self-host before real traffic |
| Trail routing in Plan | BRouter (brouter.de), asked from the browser and, for its hiking profile, through our server | OpenStreetMap ODbL; a community server: self-host before real traffic |
| The Winter button's thumbnail | NASA GIBS (HLS Sentinel-2), one fixed image | NASA open data, no restriction |
| Drive to the car park (Drive on an itinerary, the first leg of a trip in Plan) | FOSSGIS's OSRM server (routing.openstreetmap.de), car profile, asked from the browser, one request per click on an itinerary and, in Plan, one per start and place left from | OpenStreetMap ODbL; FOSSGIS usage policy: credit and a "fix the map" link (on the map), one request a second at most, no heavy use. Self-host OSRM before real traffic |
| Trails, pistes, labels, and every path and track (Trails on, and while planning) | Waymarked Trails, OpenSnowMap, OpenFreeMap (OpenStreetMap data) | Community servers: fair use; OpenStreetMap is ODbL, credited on the map |
| Flying sites (take-offs, landings, the wind they take) | FFVL open data on data.gouv.fr, republished daily, no key. France only | Licence Ouverte Etalab 2.0, credit FFVL |
| Hike & fly walks: the way up to a take-off | Camptocamp routes that outings saying paragliding were on, and the routes Camptocamp links to its take-off waypoints (`sync hikefly`, weekly), each cut where it reaches its take-off | Routes CC BY-SA 3.0, outings CC BY-NC-ND 3.0 (an outing's track is shown whole, never cut): credit + link back on the walk's page and on the map |
| Hike & fly take-offs and landings, and the walk up as their sheets tell it | FFVL's file on data.gouv.fr, read by the server once a week (`sync hikefly`), with Camptocamp's take-off and landing waypoints | Licence Ouverte 2.0, credit FFVL; Camptocamp CC BY-SA 3.0. Both credited on the walk's page |
| Live wind stations and their history (7 days) | winds.mobi API, no key | Free, but **no monetisation of any kind** (no paid app, subscription, in-app purchase or ads) and no overloading: revisit before Versant earns anything |
| Wind forecast, and yesterday's model wind | Open-Meteo, no key, a choice of models: Auto, AROME (Météo-France), ICON-D2 (DWD), ICON-CH (MeteoSwiss), IFS (ECMWF), UKMO (Met Office), GFS (NOAA) | CC BY 4.0, free for non-commercial use (under 10,000 calls a day); credit the model's maker too |

The sync is polite: one request at a time, at most 2.5 per second, backing off on errors, and the hourly
job only fetches what changed (Camptocamp's change feed) plus missing lines for 30 minutes.
