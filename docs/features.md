# What Rimaye does

- **Sun dial** (Sun, in the Relief tool on the map): pick an hour, or press play, and the 3D terrain is lit from where
  the sun really is, with dawn and dusk colours. It shows which faces are in sun or shade at that time.
  Faces are shaded by their angle to the sun, and ridges cast their shadows across the valleys.
  Following the clock past sunset, the map stays lit as by day; an hour of the night picked on the dial is dark.
- **Tools on the map**: Relief, Neige & météo, Photos, Lines, Huts and Parapente sit in a dock at the top right, the base maps
  under the Layers button beside it. Relief opens one card with three parts: Sun, Slope (with the avalanche danger in
  winter) and Terrain. Lines chooses what the map draws: a chip per activity whatever the season, and
  trails (pistes in winter); with every activity off, the bare mountain. The altitude, slope (° and
  %) and aspect under the pointer show at the top of the map. Hovering an itinerary
  line shows a card (activity, title, grade, ascent, top altitude, aspect).

- **Explore** the area on screen: the latest outings (with how conditions were), and the itineraries in
  view, of the season and the activities ticked in Lines (ski touring, snowshoe, hiking, MTB, mountaineering, climbing…),
  and by ascent, top altitude, aspect, max difficulty (ski touring and hiking scales), source (Camptocamp,
  Skitour) and with or without a line to follow (GPX), on the map too. The same Filters sheet shows or
  hides itineraries and outings, and sets how far back outings go on the map (30 days, season, all time).
- **Huts** (in the dock): every place to spend the night, coloured by the night it offers: guarded huts,
  huts open without a warden (unguarded, a winter room, or a key to fetch), gîtes, and bivouac spots and camps.
  Camptocamp's huts and Skitour's refuges in one layer, a refuge both list shown once (`match_refuges` in
  `store.rs`). A hut's page adds its beds with and without the warden, phone, website, what its winter room holds
  (places, mattresses, blankets, stove, wood or gas), how to get there, and the itineraries from it. The page
  opens on **Can I sleep here?**: open or closed tonight (or on another night picked there), with or without
  its warden, the season the warden is in and the words it was read from, whether to book and how (phone,
  website, the FFCAM booking site), the beds, the winter room and what it holds, and what to bring. What the
  pages do not say is said as not known: call the hut (`openOn`, `bookingSaid` in `nights.ts`). The seasons
  are read from each hut's Camptocamp page once a month (`season.rs`, `sync seasons`), else from its Skitour
  notes. Then the ways that end at the hut, the activities there are ways for (a tap ticks that one in Lines)
  and three ideas for a day from the hut (`dayIdeas`), and beside the page the weather, the car parks and the
  nearest other places to sleep. A hut with fewer than three photos borrows those taken around it: Commons
  photos within 1 km whose title names it, then Camptocamp's within 200 m, each credited.
  **Nearest** in its card flies to the place to sleep nearest the middle of the map that is not closed today,
  however far (`/api/stays/near`, `pickHut`); the arrows then hop to the nearest one not seen yet and back the
  way they came. **Surprise me** picks one of the dozen nearest open ones at random, never one of the last six.
  When none around has its warden in, the card says so: what it gives is a winter room or a hut nobody keeps.
- **Ski resorts**: in winter, from the whole Alps down to a valley, the map names the resorts (4,900 worldwide, from
  OpenSkiMap's export, read weekly by `sync openskimap`), the largest first where they crowd; the search finds
  them by name. A resort's page gives its kilometres of runs by colour (green to black, freeride, ungraded; North
  America and Japan colour theirs their own way, `runLevels` in `runs.ts`), its lifts, its lowest and highest
  points and its website, the catalogue's ski tours and freeride lines whose line comes within 2 km of its runs,
  and today's avalanche level of its warning region with whose bulletin it is.
- **Climbing**: with only climbing or alpine activities ticked in Lines, their routes show as dots with their
  names from further out (most have no line drawn), with the GPS tracks recorded on them, and
  every crag Camptocamp knows (5,300, 271 in Haute-Savoie) as one badge with its number of routes and their
  grades ("39 routes · 4c–8a"), coloured by its median grade. A crag's page adds the height of its routes and
  the way it faces, and in Haute-Savoie a link to its topo on escalade-74.com.
- **Select on the map**: click a line to open it (the others fade, the camera stays if the line is on
  screen); where several lines overlap, a list lets you choose; click another line to switch; click the
  bare map, press Esc or Back to unselect. On a phone the list of choices opens in the bottom sheet and
  the open line is framed in the strip of map above the sheet and the profile.
- **Search**: type a mountain and the map flies to it. The mountain index (48,800 summits, passes, huts,
  lakes and trailheads, each with its name in every language: "Matterhorn" finds the Cervin, so does
  "matterhron") comes first, then itineraries and outings; arrows and Enter work, pasted coordinates too.
  A place has its own page. It opens in plain words: what the place is and how high, how many ways up it for
  which activities, where most of them start, then the easiest way up. Then the ways up, the latest trip reports
  around and what Camptocamp says of it, each long list folded after three. Beside them (in full screen, in sight
  while the rest scrolls): altitude and prominence, a three-day forecast at its own altitude (Open-Meteo), where
  to leave the car (the trailheads the lines of its itineraries start from, busiest first, else the nearest ones,
  each pinned "P" on the map and in Google or Apple Maps) and how to get there; "Plan a route" and a link to
  share (`?place=c2c/37558`). The ways up are the itineraries
  linked to it, grouped by activity (the one chosen in Explore first), those within your filters before the
  others and the easiest first; the map keeps them bright while the other lines step back, and a card under
  the mouse lights its own line. A summit's name on the map opens its page too, and the empty search box
  offers the places opened lately. Towns and streets: the last row asks OpenStreetMap.
- **Ask in words**: type what you are after instead of a name, "a small ski tour, no more than 1000 m+",
  "easy hike near me", "rando à ski facile moins de 1000 m autour d'Annecy". The first result says what it
  understood (activity, ascent, easy or moderate, aspect, a line to follow, where); Enter sets the season,
  the activity and the filters, flies there, and lists the itineraries that match before the outings. The
  reading is `web/src/wish.ts`, tested; anything it cannot read leaves the text to the name search.
- **Neige & météo** (in the dock): one card with six parts. *Neige fraîche*: the snow a weather model gives for
  the last 72 hours, or the next 72, on a grid of up to 10 × 10 points over the view, each at its own height,
  smoothed between them and coloured from 1 to 80 cm and more. *Couverture*: where VIIRS saw snow yesterday (NASA
  GIBS), clear under clouds. *Stations*: the snow depth measured in Switzerland (SLF), Tyrol, South Tyrol and
  Trentino, with what it gained or lost in 24 hours; a tap gives the station, its height and when it measured.
  *0 °C*: the freezing level at the map's centre drawn on the relief, with its range over the next day.
  *Carte météo* (`web/src/weather-map.ts`): temperature, rain and snow, gusts, clouds, visibility or snow on the
  ground coloured over the view on the same grid of points, with an hour slider over the next 48; it and the fresh
  snow take each other's place.
  *Météo ici*: a card for the highest and the lowest ground within 3 km of the centre (Sommet, Vallée): now,
  the next 24 hours in 3-hour steps and 5 days, with the temperature at that height, wind and gusts, snow and
  rain, the freezing level and the sunshine. The rules are `web/src/snow.ts` and `web/src/meteo.ts`, tested.
- **Avalanche** (Slope in the Relief tool, in winter): today's danger level of every warning region in Europe, tinted on the map,
  and the bulletin of the region in the middle of the map on a card: levels by altitude and time of day,
  the avalanche problems, until when it holds, who wrote it and a link to the full text.
  **Past avalanches**, a switch on that card (`web/src/past-avalanches.ts`): the avalanches the warning services
  recorded, a dot where each started, black when someone died, red when people were caught, grey when nobody was
  or it is not known. A tap gives the date, the place, the altitude and aspect of the start, the people caught and
  killed, and who recorded it, linked. The card sums up the area in view: how many, the years, a rose of the aspects
  they started from, and the faces and the 400 m of altitude where most started. Switzerland since 1970/71 (the
  SLF's accidents, `sync avalanches`, read monthly) and Tyrol and Carinthia since October 2026 (avalanche.report,
  daily). A snow route's page says when avalanches started within 150 m of its line, with their years. History is
  not a forecast, and every place that shows it says so.
  The avalanche card's other switch, **the danger on each slope**, paints every slope of 20° and more in the level the bulletin of
  its region gives its aspect and height (the bulletin's level where its problems, or the aspects and heights of its
  ratings, place the danger; one less elsewhere, never below 1; morning or afternoon by the clock), hatches those
  steeper than Munter's simplified reduction method allows for that level (45/40/35/30/25° at levels 1 to 5), and
  a tap on a slope reads it: the rose of the eight aspects at that height, the problems there, the steepness check
  and the region's bulletin a button away. The rule is `web/src/slope-danger.ts`, tested; the terrain worker draws
  `danger://` tiles, each pixel in the region its EAWS outline puts it in.
- **Open an itinerary**: photos, grade, ascent, top altitude, aspect, the full route description, the
  latest outings on that route with their conditions, the line on the 3D map and its elevation profile
  coloured by the slope of the terrain under it. **Drive** takes your position, finds the road to the
  car park nearest the start of the line (else the start itself), draws it on the map with the line, says how
  long it takes without traffic, and opens the turn-by-turn in Google Maps or Apple Maps: open an itinerary,
  Drive, Google Maps, three clicks from home to the trailhead. Then **Fly over** it in 3D (its bar has **Vidéo
  story**, the flight filmed again from the start as a 15-second vertical video, and **Photo story**, the whole line
  in 3D: both 1080 × 1920 with the name, climb, length, grade and the map's credits drawn in, offered to the phone's
  share sheet, saved on a computer, `web/src/story.ts`), **Plan** (edit it), export
  **GPX**, **Share** a link (`?doc=c2c/route/123`, with the camera in the `#hash`) or open the source.
  A route with no drawn line (four Camptocamp routes in five, most Skitour topos) gets the GPS track of
  the best outing reported on it (on that route alone, ascent close to the route's, best written, latest),
  on the map too; an outing without a track gets the line of its route or of a sister outing. The page
  names whose line it is. When there is none anywhere it says how many outings were checked and lists
  other itineraries whose line passes around the same spot. Cards say it before anyone opens them ("No GPX
  line"), and show what else a document holds: its photos, its line, a written report, the conditions met.
  The page reads in order: what it is, how hard and how long, where it starts, the text, the latest trip
  reports; where to park and the safety section come after, or beside it in full screen, where the page takes
  the whole window in two columns. Long parts fold, and stay as they were left. **Save** keeps an itinerary,
  an outing or a summit in the Saved tab, on this device.
- **Safety** (`web/src/safety.ts`): every itinerary, and every line drawn in Plan, carries a safety section:
  who it is for (beginner terrain, some experience, experienced parties, from the grades and exposure ratings),
  what to watch out for (how much of the line crosses slopes of 30° and more, on which aspects and altitudes;
  glacier; exposure; daylight against the time it takes; fresh snow, wind, thaw, cold and thunderstorms from
  the forecast at the top; today's avalanche danger for its own warning region, with whether the aspects and
  altitudes the bulletin names meet the steep parts of the line; a route nobody reported on for three weeks),
  the weather there for three days, a "Tell someone your plan" message to share, and what to bring, with the items nobody leaves
  without first (transceiver/DVA, shovel and probe on snow). The shield beside the season switch opens
  **Safety basics** for beginners: checks before leaving, the avalanche danger scale, reading a slope, kit per
  activity, emergency numbers and what to say. Thresholds and wording live in `brief()`; it is a reading aid
  computed from community grades, a terrain model and a forecast, never a go.
- **For you** (`web/src/me.ts`): a route's page asks your level on its kind of ground once (beginner to very
  hard, five steps), then says whether the route is within reach, one step above, or well above, and why. A long
  day against the biggest one in your logbook counts too. "Je l'ai fait" writes the route in **your logbook**
  (Saved tab): the days, the metres climbed, a list to export as CSV, and after three routes at a step, the word
  that the next step is open. All of it stays on the device.
- **Coach** (on a route's page, with an access code; `web/src/assistant.ts`, `server/src/assistant.rs`): "Prépare-moi"
  writes a briefing from the page's own figures, the forecast and the bulletin: what the route asks, what today
  says, three things to check on the spot, when to turn back. "Interroge-moi" asks you a guide's questions before
  you leave, one at a time, without giving the answer first. "Débrief" shows once the route is in your logbook.
  It is told your level and never says you are ready.
- **Time plan** (second page of a line's printed sheet, `web/src/print.ts`): the start, each high and low point
  100 m or more apart and the end, with each leg's climb, drop and time, the time gone and the clock hour, from
  a departure time and a pace you set (fast, standard, slow group). Under it, the lines a leader fills by hand:
  turn-around time, who is told, the party, plan B.
- **Wildlife on the line** (`web/src/wildlife.ts`): when a line crosses a reserve, a wildlife rest zone or an area
  where a species is sensitive (black grouse in winter, bearded vulture nests), its page names the zone, when it
  counts, whether it is the law or a request, and what is asked: from Biodiv'sports in France, the FOEN in
  Switzerland, Land Tirol, Land Vorarlberg and Miljødirektoratet in Norway. Nothing shows when the line crosses none.
- **Wildlife zones on the map** (`web/src/wildlife-zones.ts`, Layers › Espaces protégés et zones de faune): the
  zones where the law or the people who look after the animals ask you to keep away, in Switzerland, France, Tyrol,
  Vorarlberg, Sweden and Norway. Switzerland and Sweden draw their own; the others are drawn from zoom 9 in the same
  colours, salmon for the law, yellow for a request. A tap on a zone says who asks, when it counts and what is
  asked. Its card says what the colours mean, with France's parks and reserves (INPN) beside them.
- **Winter**: the sharp aerial photos with snow laid where a real satellite pass saw it (Copernicus
  Sentinel-2). Its short-wave infrared tells snow from cloud and bare ground, so valleys without snow stay
  green and a cloud is never drawn as snow; the laser terrain keeps cliffs bare, and where cloud hid the
  ground, snow lies above the snowline read from the same pass (shown on the date chip). It opens on **Late
  winter**: mid-February to March of the last winter, each place from its least cloudy pass of those six weeks,
  so a cloud never leaves a hole, and under a sun higher than January's fewer north faces are lost in deep shade.
  **Latest** shows the snow as it is now: the app ranks the passes of the last 50 days over the area in view,
  opens on the newest clear one, and steps through the others. Rules in `web/src/geo.ts` (`snowCover`,
  `winterRGBA`, `lateWinter`) and `web/src/winter.ts` (`snowline`), tested.
- **Plan**: choose the activity (hike, trail run, MTB, ski tour, snowshoe), then say where the day starts,
  where it goes, or both, by typing a place or clicking the map. The server answers with the lines Camptocamp
  and Skitour hold for it (`/api/plan`, the rules in `server/src/plan.rs`):
  - **both ends**: the lines that join them, then the lines to the same place from another start and the
    other lines leaving the same start;
  - **a mountain alone**: every line up it, by the car park it starts from, with what each car park offers
    (how many lines, how much they climb, how many trip reports) and a "P" on the map to take as the start;
  - **a car park alone**: where its lines go;
  - **where you are and a mountain** ("Where I am" in the start row, the browser's position): when no line
    starts near you, the mountain's car parks with their lines. The position is used for this trip only, never
    kept as the drive's home.

  From a start a drive away (a home, a town, where you are), a way opens on **Your day**, step by step: the
  drive to its car park by OSRM (distance and time without traffic, Google Maps and Waze for the turns, **See
  the road** to frame it from above), the car park, up the line to its highest point, the top, the rest of the
  line, each leg's time from the profile read from the car park up (`dayLegs`, `fromStart` in `ways.ts`), and
  door to door. The drive is drawn as a road on the map, here as in Explore and in a planned trip.

  A line begins at the start when one of its ends is within 700 m of it, and reaches the goal when it is
  named after the place there and comes within 400 m (a ski line often stops under the summit), or passes
  within 150 m whatever its name. A line both sites tell is one way: on skis a line is its way down (Camptocamp
  draws the loop where Skitour often draws the face alone), so two lines are the same when the 1,500 m next to
  the goal run within 150 m of each other, and what the sites say of them does not differ (ski grade within a
  step, ascent within 15 %). The order is said under the list: lines people reported on lately first, then the
  most written about, those both sites tell, those that fit the two points best. Difficulty is not weighed.
  Each way has its own colour, the same on its card and on the map, and the car park it starts from is a
  named "P" on the map (OpenStreetMap's other car parks show, quieter, from zoom 13). Pointing at a card or a
  line lights the other, with its car park and arrival. A way without a line says so on its card ("No GPX for
  this one"). A way opens with its car park and its arrival pinned, its distance, ascent and time, and its
  latest trip reports from both sites, each unfolding to the author's own words; its whole page is one click
  further.

  **Plan this trip** turns a way into a trip in the line editor, leg by leg like directions: the drive from
  where you say (a place you type, kept for next time, or where you are) to the car park, by OSRM, with Google
  and Apple Maps one click away; the documented line, named and credited, cut where the trip reaches the
  goal; and, where the line starts or stops more than 150 m from an end, a leg **Rimaye draws** (in orange,
  said to be a guess). Each leg has its distance, ascent and time, and the trip a door-to-door total. Any
  documented leg can be handed to Rimaye ("Let Rimaye draw it", and back again); click the line to leave it
  at that point and let Rimaye draw on from there. A stop typed in goes on the leg passing nearest it, stops
  drag (or move with the arrow keys) to another place, and a leg whose ends still meet keeps its line. The
  profile, GPX, Save and Share take the whole trip, the drive left out.

  Where nobody wrote the line, **The Rimaye line** draws one, and says what it is: a computer's guess from
  the paths on the map and the angle of the slopes. It opens the line editor, which also takes a line from a
  file, a shared link, the catalogue or the saved ones. A guess is asked of the catalogue again each time its
  start or end moves, or the activity changes: once every line to its end starts more than 2 km from its
  start (the start dragged to a home, say), the editor says how many there are and from how many car parks,
  with a button to those car parks and the drive. The guess stays: walking from the door is a day too. There
  each leg is drawn
  as that activity moves: along **Trails** (BRouter on OpenStreetMap; where a point is off the paths the gap
  is crossed over the terrain, dashed), across the **Terrain** (a least-cost line over the elevation model:
  a ski track at a gentle angle that zigzags when it steepens, kept off slopes over 30, 35 or 40° as you
  choose, drawn towards known itineraries), or **Straight**. A few seconds after a leg is drawn, the other
  ways BRouter finds between its ends (up to three, along paths) are listed with their distance, ascent and
  time and drawn in their colours on the map: a click on either takes that way. Click the map to go further, type
  a place to add it, drag a point, click the line to bend it, undo and redo, reverse, out and back. Distance, ascent and time up front (DIN 33466 on foot,
  Munter on skis: 4 up, 10 down), descent, highest point and steepest slope folded under More details, how
  much of the line is over your slope limit; save on the device, GPX in and out.
  On foot, "Paths up to T2 … T6" sets the hardest path the line may take (the stock routing stops at T3,
  so alpine paths did not exist for it). On snow, the steepest passages of the line are listed: slope,
  length, altitude, aspect, a click flies to each. **Share link** puts the line in the link itself
  (`?plan=…`): it opens in any browser, no account.
  A drawn line is a suggestion from maps and terrain data, never a checked route.
- **Project** (the head of the Saved tab, `web/src/project.ts`, a first version): several lines seen together,
  for whoever plans more than a day: a week of summits, a link-up from valley to valley. A line joins the
  project from its itinerary's page (**Project**, beside Save) or from the + beside one of the person's own saved
  lines. Lines are numbered in the order they are done and move up or down; between two of them the person says
  how they go on, by **bike** (BRouter's touring profile), **on foot** (BRouter's mountain hiking profile) or by
  **car** (OSRM), and the way found is drawn dashed in its own colour with its distance, ascent and time. A way
  leaves from where the line starts, where a climb comes back to, or from where it ends when the line is ticked
  as a traverse. While the Saved tab is open the project is on the map, the catalogue's lines stepping out, each
  line carrying its number where it gets farthest from its start; **Zoom to the whole project** frames all of
  it from above. The total adds the ascent each page or the planner gives and the ways by bike and on foot, and
  says how many lines gave none. One project, kept on this device. A link is found once and kept; it is looked
  for again when the order or the way of going changes. Rules (`pruned`, `unlinked`, `totals`, `leaves`) tested
  in `test/project.test.ts`. Not there yet: days and nights, a profile of the whole, GPX of the whole, sharing.
- **Ideas** (its own tab, the sparkle beside Explore, `web/src/ideas.ts`; Plan's "Not sure where to go?" leads
  there): the tab opens on five places to go around the middle of the map, for the season's activity. Pick
  another (rock climbing, mountaineering, ski touring, hiking, paragliding...) and the ideas follow; the settings
  fold into one line until opened: up to a grade on that activity's own scale (French free grades, F to ED, the
  ski ratings, T1 to T6, the four steps for the others), a month, the most ascent, and where: a circle dragged on
  the map (its radius on its handle), an avalanche warning region tapped on it, or around you. Each pick is a
  card that opens its page wherever it is tapped: its photo, its grade and figures, what its trip reports say of
  that month, the latest and its conditions, how far it is, and a word when too little is known. Plan the day
  (it becomes where Plan goes) or Another sit on the card; a card under the pointer lights its pin on the map,
  and a pin its card. The routes come from `/api/ideas` and are ranked by a tested rule (`rankIdeas`) that weighs only
  what the data holds, said under the list. For paragliding the picks are FFVL's take-offs in the area with the
  wind Open-Meteo forecasts for today or tomorrow, judged on wind alone as Fly does. For ski touring, hiking,
  mountaineering and snowshoeing, **How long** asks for 2 to 5 days: the picks are then trips with nights in huts.
  The server sends the area's huts and the routes whose line passes within 250 m of one, with where along each
  (`/api/trips`, `server/src/trips.rs`); a tested rule strings them into days (`planTrips` in `web/src/trips.ts`):
  up to a hut, on to the next or out to the summit above it and back, down to the valley. Hut to hut comes first,
  then trip reports and well-written pages; a hut closed in the month asked with no room open is left out, and
  each night says what is known of it then. Each day opens its route, each night its hut, and the trip is drawn
  on the map a colour a day.
- **Fly** (Parapente in the map's dock, or in Ideas; it takes Explore's place until it is turned off or an activity
  of Lines is picked): for when the way down is a wing, built like a wind map. The forecast wind lies on the 3D relief: its strength (or its gusts) as colour, where it goes as streaks
  that drift with it, at ground level or at 2 000, 3 000 and 4 000 m (left out where the mountain stands above
  the level), in the Parapente card the dock's button opens (the hour from yesterday to three days ahead, play to
  watch it turn; chips for what the map shows: wind, stations, take-offs and landings, launch slopes, thermals; a
  way back to where to fly around you; it folds to one line that still says the hour and the wind) and, under the
  pointer, the wind at that spot. The model is yours to pick (Auto, AROME, ICON-D2, ICON-CH, IFS, UKMO, GFS; the launch card
  follows it). Its mesh is 1 km at best, so the ground wind is steered by the relief it smooths away
  (`web/src/flow.ts`, tested): a valley's walls hold back the wind that crosses them and what is left runs along
  it, a crest speeds it up, a hollow slows it. An estimate, said so on screen. Live
  wind stations (balises: FFVL, OpenWindMap/Pioupiou, Holfuy, MeteoSwiss, SLF…) are discs with their speed;
  the official FFVL take-offs are wind roses, ringed green, amber or red for the hour shown. A gold ring marks
  ground that could be launched from in the wind drawn there: a slope of 15 to 35°, the wind coming
  up it at 5 to 15 km/h without strong gusts, in daylight. Tap a take-off,
  or any slope: the launch card says which wind that spot needs (its facing and angle are read from the
  terrain) and checks the chosen hour line by line: direction, strength, gusts, the wind higher up and
  whether the slope sits in its lee, slope angle, sun or shade on the slope, cloud base, rain or storm, cold.
  Below, four days hour by hour (tap an hour to read it), what the nearest station measured, and FFVL's own
  notes on the site. The list in the panel ranks the 40 take-offs nearest you (the map's centre when the browser
  gives no position) for a day and hours you pick: the hours the wind, the clouds and the rain suit each one, halved
  every 40 km of distance. Verdicts are an indication (rules in `web/src/wind.ts`, tested), never a go.
- **Hike & fly** (Paragliding ticked in Lines): the walks up to a take-off, drawn in the walking colour and ending
  at a take-off dot, and listed in Explore. They are the Camptocamp routes people walked before a flight (their
  outings say paragliding) or that lead to a take-off waypoint, and the FFVL take-offs whose sheet tells the walk
  up. A walk's page gives its ascent and time on foot, where it starts, the take-off (the winds it takes, its
  FFVL sheet, its launch card), the landing with the glide it takes, and the trip reports around it. The flight
  is drawn as a dashed stroke down to the landing (`server/src/hikefly.rs`, `web/src/hikefly.ts`).
- Map layers: satellite, winter (satellite snow over the photos), topo; slope angle (30–35–40–45°); a terrain filter (slope,
  aspect and elevation ranges in one colour, like FATMAP's custom layer) or one reading of all the ground: aspect,
  altitude, flat ground, hollows and humps, ridges and valleys, roughness (`web/src/readings.ts`, tested); trails or
  ski pistes; car parks, water, toilets, viewpoints and places to eat from zoom 14; relief.
- **Route pages** (`/itineraire/<source>-<id>/<name>`, `server/src/page.rs`): the app opened on a route, with what the
  server knows of it written in the HTML, since search engines are kept out of `/api/`. `/?doc=<source>/route/<id>` is
  redirected there for good. A route is in the sitemap when it has two of grade, climb and summit altitude, and a
  line, a text or an outing (`store::worth`); the others carry `noindex`. `/itineraires/<activity>/<massif>` lists them.
- **Embeds** (`/embed/?doc=c2c/route/123`, `web/src/embed-page.ts`): one route's line on the 3D map, its figures and
  credits, for another site's page. The code is at the foot of a route's page, for routes with a line of their own
  (an outing's track is its author's). `&base=topo` for the topo map. It is the only page the server lets other sites
  frame, and it reads the database alone (`/api/embed/{source}/{id}`).
- **Beta sheet** (the Beta badge beside the name, `?roadmap`, `?whats-new`): the public **roadmap**, four lanes
  like a Trello board (Suggested, Planned, In progress, Shipped), each card saying how many people asked for
  it; **What's new**, read from `CHANGELOG.md`, with a dot on the badge while a new version is unread; and the
  versions running (web, server, and the iPhone app when the page is inside it).
- **Feedback** (the Feedback button on the map while Rimaye is in beta, the Beta sheet, the line under Explore):
  a message, and an email if they want an answer.
  It is kept on our server with the address of what was on screen (`POST /api/feedback`, the `feedback`
  table, at most 100 an hour) and never shown to anyone else. The owner signs in at `?roadmap=owner` with
  `VERSANT_OWNER_TOKEN` (kept as an HttpOnly cookie for 30 days; scripts send it as `Authorization: Bearer`): an Inbox lane appears, where each message becomes a card (in the owner's words),
  joins one, or is set aside; cards are written, moved and dragged there.
- **Propose a line** for a route that has none ("Proposer sa ligne" on its page, and in its Ligne row): Plan's
  editor opens empty with a form beside it. The line is drawn on the map or imported from a GPX, then sent with a
  name to credit, an optional link to where it was shown (a post, a blog), an email and a note, and a yes to CC
  BY-SA 4.0 (`POST /api/lines`, the `proposed_lines` table, at most 50 an hour, within 3 km of the route and 80 km
  long). The owner reads them in the Inbox lane under "Lignes proposées", opens each in Plan from its link, and
  accepts or refuses it. An accepted line becomes the route's line (`docs.line_by`), credited on its page, until
  the route's source draws one of its own.

## Not built yet

Accounts and sync between devices, dark mode, a native 3D map on iOS (MapLibre Native still has no
3D terrain), sharper national LiDAR terrain, OpenStreetMap's small summits and
ski-tour pistes in the index and the routing. `deploy/README.md` lists what is left before a public launch.
