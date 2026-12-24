# Changelog

What changed in Versant, newest first. The web app shows this file under "What's new" and takes its version
from the newest entry; `server/Cargo.toml` carries the same version (a server test checks it). The iPhone app
keeps its own App Store version. Format: [Keep a Changelog](https://keepachangelog.com), versions:
[semver](https://semver.org).

## [0.14.0] - 2026-12-24

### Added

- **Your outings, cut and told**: Enregistrés › Tes sorties takes the GPX of a watch or a phone, finds where the day
  starts, reaches the top, starts down and ends, and leaves out the drive home and the evening the recording ran
  through. Drag a mark on the profile to change it; each part says its time, its distance and its climb.
- **Send an outing or a route to Rimaye's map**: written from the recording, read by Rimaye's owner first, then on the
  map, in the lists and in the search for everyone, under your name and CC BY-SA 4.0. The line goes without its hours,
  and starts and stops where you marked it.
- **The same on Camptocamp or Skitour without typing it twice**: Camptocamp's form opens filled, with the trace of an
  outing; Skitour's takes no filling, so each box has its text to copy. The cut GPX downloads for both.
- **iPhone, "Cut the recording"**: the same four marks on an activity, with a word when it ran on after the day.
  Nothing is lost, a cut can be widened again. "Make an outing or a route" opens it on the map page, ready to tell.
- **Every route has a page of its own**: `/itineraire/c2c-45679/pointe-de-l-etendard-couloir-ne` opens the app on the
  route, with its grade, climb, months, latest outings and the routes beside it already written in the page, so a
  search engine can read it and someone who types its name can find it. The old links lead there.
- **Lists of the routes**, by activity and massif, at `/itineraires`: every route is a link away.
- **A page for an address that leads nowhere**, with the way back to the map.
- **A browser that cannot draw the 3D map says so**, and what to do about it, in place of an empty page.
- **Mentions légales**, one click away at the foot of Explorer.
- **A nightly copy** of what people write (messages, proposed lines, outings and routes sent, the roadmap, access codes), kept
  14 days, and a check from outside every quarter of an hour that the site answers.

### Changed

- **One light on the mountains**: slopes, shade and shadows come from one sun, with the blue of the sky in the shade,
  brighter ribs and darker hollows. Snow keeps its relief at every hour instead of turning into one white or one grey.
- **One photo from near to far**: France, Switzerland, Austria and the rest of the world are brought to the same
  colours, and the line where the near photo met the far one is gone.
- **A lighter map**: a first winter view asks for a fifth less, and turning the map takes half the graphics memory. On a
  sharp screen the photo close to you is twice as fine.
- **Calmer from afar**: crags are dots until you come close, the haze is even, the map's credits fold after a few
  seconds.
- **The Official map keeps to its country**: IGN's in France, swisstopo's in Switzerland, with smaller
  lettering in the distance.
- **Each map button shows its own map**, in a picture that comes with the page.
- **The sitemap lists only the routes worth a visit**, at their new addresses, with the day of their latest outing.
  A route we know nothing of but its name still opens, and search engines are told to leave it out.
- **The site holds under a crowd**: people on the same view share one answer, a slow search no longer holds the map
  back, a visitor who asks for everything at once waits for their turn, and what Camptocamp answered is kept half an hour.
- **Searching a common word** ("france", "mont") takes under a second, where it took up to seven.
- **The about pages and the shared image** are at rimaye.quentinvedrenne.com, the address search engines are to keep.

### Fixed

- **Snow sooner**: the satellite passes are asked for in a third of the weight, so a winter view spends about a second
  less on the summer photo while it opens.
- **No patch of day left on the mountains at night** when the hour changes.
- **On a phone, a route's page**: the winter card no longer cuts its text, no piece of the avalanche pill sticks out over
  the profile, and the profile's altitudes are whole.
- **No blue frame round a route's title** when its page opens.

## [0.13.0] - 2026-12-22

### Added

- **Six more ways to read the ground**: Relief › Terrain has, beside its filter, the side every slope faces, the
  altitude every 500 m, the flat ground for a break or a tent, the hollows and humps, the ridges and valleys, and how
  rough the ground is, each with its colours explained on the card.
- **The weather on the map**: Neige & météo › Carte météo colours the view with the temperature, rain and snow, gusts,
  clouds, visibility or the snow on the ground a weather model gives, hour by hour for the next two days.
- **A route's 3D map on another site**: "Intégrer sa carte 3D à un site", at the foot of a route's page, gives a code
  to paste into a club's, a hut's or a blog's page, on the satellite or the topo map, with the route's credits and a
  link back. For routes with a line of their own.
- **Car parks, drinking water, toilets, viewpoints, restaurants and cafés** from OpenStreetMap, a switch under Layers,
  shown close in.
- **The fly-over's speed**: Lent, Normal or Rapide while it flies, kept for the next one.

### Changed

- **Clouds, rain and storms count for paragliding too**: the take-offs around you and the ones Idées picks are judged
  on them as well as on the wind, as a take-off's own page already was.
- **The map draws faster**: the relief, the snow and the shadows are drawn by several workers instead of one, and the
  winter snow is no longer drawn twice on arriving somewhere new.
- **Lighter shadows**: the shaded side of a mountain keeps its detail, in December above all.

### Fixed

- **The map no longer goes dark at night**: following the clock past sunset, it stays lit as by day. An hour of the
  night picked on the dial still shows the night.
- **Fewer holes in the relief and the snow**: what fails to load is asked for a second time.

## [0.12.0] - 2026-12-21

### Added

- **Today's avalanche level where the map looks**: in winter, a line at the top of the map's cards gives the level
  the bulletin of the region in the middle of the map gives today, and the region's name. A tap opens its bulletin
  on Pente's card. Until today's bulletin is out, yesterday's level is said as yesterday's.
- **Ski resorts and their lifts down to the slopes**: the resorts' names stay on the winter map close in, and the
  lifts are drawn with their names on every base. Many tours start from a resort, and its lifts are how you place
  yourself on the mountain.

### Changed

- **A lighter map**: the sun's shadows read the ground around each tile from the zoom above, as the snow does. A
  first view loads half the terrain it did, for the same shadows: on an iPad, 19 MB instead of 30.

## [0.11.0] - 2026-12-19

### Changed

- **The activities under the search read as filters do elsewhere**: "Toutes" is lit while every activity shows,
  a tap on one adds it (it fills in its colour, with a tick) and a second tap takes it away; with none left,
  "Toutes" is lit again. The first tap no longer keeps an activity alone with the others dimmed, which read as
  either removing or adding. The Lines menu has "Toutes" too.
- **The About page says what came since 0.5.0**: 91,000 routes from the new sources, the danger on each slope and
  past avalanches in two new pictures, snow and weather, wildlife zones, ski resorts, your level and logbook,
  Tracer, the time plan, the fly-over as a story, Y aller and Parapente; the credits name every new source. A new
  "Side by side" part compares Rimaye with Strava, PeakVisor, Whympr, Soulane and ChuteMap as each describes itself
  on its own pages, dated, with where they are ahead.

## [0.10.0] - 2026-12-18

### Added

- **Past avalanches**: a switch on the avalanche card draws the avalanches the warning services recorded, a dot
  where each started, black when someone died, red when people were caught. A tap says when, where, how high,
  facing where, who was caught and who recorded it. The card sums up the area in view: how many, the years, and
  the faces and the altitudes where most started, on a small rose. A ski route's page says how many started near
  its line, and when. Switzerland since 1970 (the SLF's accidents), Tyrol and Carinthia since October 2026
  (avalanche.report). History is not a forecast: the card says so, the bulletin and the ground decide.
- **The avalanche danger on each slope**: in winter, Relief › Pente's avalanche card has a switch that paints every
  slope of 20° and more in the level its massif's bulletin gives its aspect and its height: the bulletin's level
  where it places the danger, one less elsewhere, the morning's then the afternoon's when it splits the day. Each
  slope takes the bulletin of the region it lies in, right up to the border. Slopes steeper than Werner Munter's
  rule of thumb allows for that level (45° at level 1 down to 25° at level 5) are hatched. A tap on a slope shows
  its face, the danger by aspect at that height on a rose, the problems that sit there, whether the bulletin names
  that aspect and height, the steepness check, and a button that puts the region's bulletin on the card. A reading
  aid, said so on its card: the bulletin and the ground decide.
- **Neige & météo**: a tool in the map's dock for the snow and the weather wherever the map is. The snow a weather
  model gives for the last three days, or the next three, coloured over the view from 1 to 80 cm and more; where
  a satellite saw snow yesterday; the depth measured at some 300 stations in Switzerland, Tyrol, South Tyrol and
  Trentino, with what each gained or lost in a day; the 0 °C line drawn on the relief at the height the model
  gives; and a weather card for the highest and the lowest ground around the centre: now, the next 24 hours and
  five days, at that height.
- **Ski resorts worldwide**: 4,900 resorts from OpenSkiMap, their names on the winter map from afar, where the
  pistes are not drawn yet, and found by name in search. A resort's page says how many kilometres of green, blue,
  red and black runs it has (in the colours of its own country), its lifts, its lowest and highest points and its
  website, then the ski tours and freeride lines of the catalogue that start from its runs, and today's avalanche
  level of its region.
- **Wildlife zones on the map**: Layers › Espaces protégés et zones de faune now draws the places where the law, or
  the people who look after the animals, ask you to keep away, in Switzerland, France, Tyrol, Vorarlberg, Sweden and
  Norway, each read from its authority's own service: salmon where it is the law, yellow where it is asked. A tap on
  a zone says who asks, when it counts and what is asked: no entry, or stay on the marked way. Its card says what
  the colours mean. A line's page lists the zones its line passes through in Switzerland, Tyrol, Vorarlberg and
  Norway too, not only in France.
- **The end of winter, without a cloud**: the Winter map now opens on the end of last winter, mid-February to March,
  each place painted from its clearest satellite pass of those six weeks. A cloud no longer leaves a hole filled by
  guesswork, and under a sun higher than January's fewer north faces are lost in deep shade. Le plus récent still
  shows the snow as it is now, pass by pass.
- **A fly-over as a story**: the fly-over's video is now vertical, 1080 × 1920 as an Instagram story, 15 seconds
  whatever the line, with its name, its climb, its length and its grade written in and the credits of what it
  shows under them. The map takes the story's shape on screen while it films, and shows only that line, so you see
  what you will get. **Photo story** frames the whole line in 3D in the same shape, a much lighter file, lit at the
  hour the sun stands highest on the way and seen with the sun behind. On a phone, Partager opens the share sheet,
  Instagram among its apps; a computer saves the file; in the iPhone app, the app's own share sheet takes it.
- **Tracer**, a tool on the map beside Lignes: it opens Préparer on a line of your own, ready for your first click
  on the map. Each click adds the next point, the line follows the paths between them, and the itinerary comes
  with its distance, its gain, its time, its profile and the figures of each leg, to save, share or export as
  GPX. It was only at the foot of Préparer before, out of sight once a list of lines was there.
- **The map alone**: on a computer, the tab on the side panel's edge slides the panel away and gives the whole
  window to the map; the same tab, at the window's edge, brings it back. A page opened from the map brings it back
  too, and so does the / key, to search.

### Changed

- **The activities are always in sight**, on a row under the search: in every tab on a computer, on the map in
  Explore and while searching on a phone. They filter the map, the lists and the search, so an activity picked
  weeks ago (ice falls alone, say) no longer hides the ski tours without a word: the one kept is lit, the others
  greyed, and "Tout afficher" stands at the start of the row. The Lines card keeps the colours of the difficulty.

### Fixed

- France's national parks, reserves and biotope orders show again under Layers › Espaces protégés et zones de
  faune: the Géoplateforme had renamed its national parks layer, and the whole French overlay stayed empty.

## [0.9.0] - 2026-12-18

### Added

- **Switzerland's signed routes**: 1,600 days out on SwitzerlandMobility's official routes, 976 on foot, 403 by
  mountain bike and 221 on snowshoes, from the Federal Roads Office's open data. Each has its line, its name, its
  figures, SwitzerlandMobility's own grade for technique and a link to its page on schweizmobil.ch. A long route
  such as the Via Alpina comes stage by stage, a day out each.
- **OpenStreetMap's signed routes**: the via ferrata, the long and regional walks with their stages (Tour du
  Mont Blanc, GR, Alta Via…), the signed mountain-bike routes, the marked ski tours and the snowshoe trails that
  mappers have drawn in the Alps, the Jura, the Vosges, the Pyrenees, Corsica and the Massif central. Each has its
  line, its length, a via ferrata its K grade when it is given, and a link to OpenStreetMap, where anyone can
  correct it. A new source in the filters, read again every week.

## [0.8.0] - 2026-12-18

### Added

- **Y aller**: in the iPhone app, a line's page and Plan have a button that puts the line on the Record tab, ready
  to start. Start then brings the map down to you, tilted and turned the way the line goes, as a navigation app
  does, under a banner that says which way to go, what is left and when you would be there, or on the way to the
  line where it is.

### Changed

- **The map is lit by the sun of the hour it is**: from the first look, each face is in sun or shade and the ridges
  cast their shadows as they do now, and the light moves on with the clock. The Soleil card stays at the top of the
  map, folded to one line that says the hour on a phone: its slider picks another hour, Maintenant comes back to the
  clock. Relief › Soleil turns it off. A fly-over still lights the line from its own hour of passage.
- **The confidence reading picks the best day**: a route's reading now scores today and the four days after, one
  bar per day, stars the best one and says why in one sentence ("Meilleur jour : dimanche. La neige de jeudi aura
  une journée calme pour se tasser…"), or says that no day is favorable. It reads more of the forecast at the top:
  the wind near 3000 m, the felt cold, the hours of precipitation, the daytime's lowest visibility and the storm
  energy. The card lists everything it read, and keeps the detail of why behind a tap.

## [0.7.0] - 2026-12-18

### Added

- **For you**: a route's page asks your level on its kind of ground once, then says whether the route is within
  your reach, one step above, or well above. Nothing leaves the device.
- **Your logbook**: "Je l'ai fait" on a route keeps it in the Saved tab with its day, the metres climbed in total,
  a CSV export, and after three routes at a step, the word that the next one is open.
- **Coach**: on a route's page, the assistant writes a briefing for the day (what the route asks, what today says,
  three things to check on the spot, when to turn back), asks you a guide's questions before you leave, and
  debriefs the day once the route is in your logbook. With an access code, like the rest of the assistant.
- **Time plan**: a line's printed sheet has a second page with each high and low point, the time of each leg and
  the hour you would be there, from a departure time and a pace you set, and the lines to fill by hand
  (turn-around time, who is told, plan B).
- **Wildlife on the line**: when a line in France crosses a reserve or an area where a species is sensitive, its
  page names it, the months it counts and what is asked there (Biodiv'sports).
- **The parks' own hikes**: 1,158 routes, most of them easy official walks, from the Écrins and Cévennes national
  parks, the regional parks of Provence-Alpes-Côte d'Azur and the Alpes-de-Haute-Provence. Each has its line, its
  figures and the park's own difficulty word; the description and photos stay on the park's page, one button away.
  Only the routes each park lists in its open file (Licence Ouverte 2.0) are taken.
- **When you would arrive**, in the iPhone app: while you follow a line, Record says how long is left and the hour
  you would be there, from your own pace once it has seen fifteen minutes of it. "Prévenir quelqu'un" shares a
  ready message: where you go, when you leave, when you should be back and when to call 112.

## [0.6.0] - 2026-12-17

### Added

- **Ski the line**: "Descendre la ligne" on a ski touring route skis it down from its top, a scroll, a drag or
  the arrow keys at a time, with the altitude, the slope, the way the ground faces and the height left to ski under
  each point, over the profile coloured by slope. Escape, or Quitter, brings the route back.
- **When to go**: a route's page shows its outings month by month and says when it is usually done ("le plus
  souvent d'avril à juin, d'après 92 sorties sur Camptocamp").
- **Steep sections**: the slope row names each steep stretch and how long it lasts ("48° sur 900 m (max 56°)")
  instead of one steepest figure.
- **Where a line comes from**: a route's facts say whether its line is a recorded GPS track, the topo's own line
  or a rough sketch to read with the description; a sketch is dashed on the map.
- **A route's link reads well in search results and link previews**: it carries the route's own title and a line
  of its facts, and a sitemap lists every route. The tab's title follows the route that is open.
- **The assistant offers three questions to start from**, and may answer about the mountains in general (history,
  gear, technique), saying that this part is not from Rimaye's catalogue.
- **8,500 more lines on the map**: the SAC's 3,060 ski and 392 snowshoe routes in and around Switzerland, from
  swisstopo's open data (summit, grade, height gain, a link to the SAC portal), and 5,030 ski routes across the
  French Alps and Pyrenees drawn by the Petzl Foundation with Skitourenguru, each credited as its source asks. Both
  are read again by the hourly job, monthly and weekly, and filter like the other sources.
- **Propose the line of a route that has none**: "Proposer sa ligne" on its page opens Plan's editor with a form.
  Draw it on the map or import the GPX of your day, give a name to be credited and, if you like, the post where you
  showed it, and share it under CC BY-SA 4.0. Each line is read before it shows on the route with its credit, and
  gives way to the source's own line if one comes.

### Changed

- **The planning assistant knows more of what Rimaye knows**: which itineraries were done lately around a point
  and how, huts and their seasons, crags and their grades, the avalanche bulletin of the region the map shows,
  and an itinerary's confidence reading of the day. It runs on Claude Opus 5.5 now. Every use of a model stops
  for the month past $50, as it does for the day past $6.
- **The AI features open only to a code the owner gives**: the confidence reading, the sentence search and the
  assistant. The admin page makes a code for someone, shown once as a link to send, and takes it back; the
  server keeps only the code's hash and what was spent under each this month. The link's code is traded for a
  cookie the page's scripts cannot read.
- An open route folds the map's cards (Lines, Huts, Line colours, Parapente) out of its way, and opens them again when it
  closes.
- **Parapente, a tool of its own on the map**: a Parapente button in the dock, beside Huts, turns paragliding on
  and off; its switch in the Lines menu is gone. It opens a card like the others, half as wide as the old wind bar:
  the hour first, the altitude, a chip for each thing the map draws (wind, stations, take-offs and landings, launch
  slopes, thermals) that turns it on or off, and "Où voler autour de toi". Colour, streaks and model are under
  Settings, and the card folds to one line that still says the hour and the wind.
- **Where to fly, around you**: the list takes the take-offs nearest you, wherever the map is, for the day and the
  hours you pick, and puts first the longest window the wind gives, a little less the further it is. Each says how
  far, and from when to when.

### Fixed

- Escape during a fly-over stops the flight and no longer closes the route page behind it.

## [0.5.0] - 2026-12-17

### Changed

- **The About page tells a mountain day**: a whole July day passes over the Mont Blanc massif on the first screen,
  and as you scroll the same mountain turns into each layer of the map, the slopes, the snow, the wind, every route,
  edge to edge on the same view. Then the page follows a trip from the evening before: find where to go, plan it,
  read the slope and the snow, fly over the line, take it in your pocket. The fly-over is shot in 4K on the map
  itself and keeps the whole Vallée Blanche in sight; it stays on screen while three short lines go by. The French
  is plain French, the iPhone app takes emails for its waiting list instead of pointing to TestFlight, and the
  credits and the legal notice fold at the end. The page is about 18 screens long on a laptop, down from 27.

## [0.4.0] - 2026-12-11

### Added

- **Keep the area the 3D map shows, or the whole itinerary open on it, from the map itself** in the iPhone app:
  Tools, then Offline. The download
  keeps the screen on so a locked phone does not cut it, and can be stopped; an area kept opens on the 3D map, or
  is updated with the latest itineraries, from its row.
- **Miles and feet**: heights, distances, wind and temperatures in metres, km, km/h and °C, or in feet, miles,
  mph and °F. A browser set to American English starts in feet and miles; switch in the guide (the ? button) or
  with a click on the map's scale, and the page remembers.
- **This weekend in Ideas**: say when, today, tomorrow or this weekend, and the places are ranked for that day:
  the forecast at each one's top (sky, rain and snow, thunderstorms, gusts, the cold on rock, snow just fallen),
  today's avalanche danger of its region for snow activities, and the latest outing on it or nearby within two
  weeks with its conditions. Each card says in one line what it was judged on ("Samedi : dégagé, 6 °C, rafales
  20 km/h · danger 2 aujourd’hui · sortie il y a 3 jours, conditions bonnes"); the month still counts, less.
  Flying takes the weekend too, and a trip of several days starts on the day chosen. "Un autre mois" plans ahead
  as before.
- **Saved lines compared**: in the Saved tab each saved itinerary and place has one line for today, tomorrow or
  this weekend (the weather at its top, today's avalanche danger, the latest outing), and a sort by the best
  conditions.
- **Webcams in the Photos tool**: the cameras in view stand beside the photos, each a camera with how old its
  picture is. Its card shows the latest image, when it was taken, its altitude and which way it looks, and opens
  the webcam's own page. foto-webcam.eu's cameras in the Eastern Alps and Windy's (once a key is set) show their
  image; the webcams OpenStreetMap lists are linked only.
- **"En ce moment" on a place's and an itinerary's page**: one row with the nearest webcams (within 10 km, those
  looking toward it and not far below it first) and the latest Camptocamp photos around it.
- **Offline areas in the browser**: Hors ligne, in the Saved tab, keeps the area the map
  shows on this device, with its size told before the download, a Stop that keeps what arrived and a Resume.
  With no network the page still opens there, with its relief, IGN's and swisstopo's photos, the names and paths,
  its itineraries and huts, and the pages saved. Esri's photos and the other maps cannot be kept and stay blank, as
  in the iPhone app. Safari on an iPhone wipes a site's data after a few weeks unused unless it is on the Home
  Screen.

### Changed

- **Fewer doors to start from**: four tabs (Explore, Ideas, Plan, Saved) and four map tools (Relief, Photos,
  Lines, Huts). Relief holds what Sun, Slope and Terrain did, as three parts of one card. Plan gathers the ways
  to draw your own line: on the map, on a photo of the face (what the Topo tab opened), or from a GPX file.
  Paragliding is an activity in the Lines menu: picked, it shows the take-offs, the wind and the stations in
  Explore's place, as the Fly tab and the Wind button did.
- **Grades in plain words**: wherever a card shows a grade (Explore, Ideas, a place's ways up, the map's hover
  card), its difficulty follows in a word with the dot of its colour on the map (Facile, Moyen, Difficile, Très
  difficile). Hover or tap the grade for its scale and what it asks: "T3: a demanding path, exposed passages".

### Fixed

- **An outing posted in the last hour opens.** A route's page lists its latest outings straight from
  Camptocamp, but opening one read only what the last sync had kept, so the newest said "introuvable". It is
  now fetched from Camptocamp when it is not held yet.
- **The season follows the calendar.** A season you picked held for good: someone who chose summer in July still
  saw summer routes and photos in December. A choice now lasts until the next season begins (1 October for
  winter, 1 April for summer); then the map turns to the calendar's season and says so, with Annuler to go back.

## [0.3.0] - 2026-12-10

### Added

- **A project** in the Saved tab, a first version: several lines seen together on the map, numbered in the order
  you do them, each joined to the next by bike, on foot or by car, with the ascent and the kilometres of the
  whole. Press Project on an itinerary's page, or the + beside one of your own lines.
- **Trips of several days in Ideas**: ask for 2 to 5 days of ski touring, hiking, mountaineering or snowshoeing
  and Ideas answers with trips that sleep in huts: up to a hut, on to the next one or up the summit above it and
  back, and down to the valley, each day on a route from Camptocamp or Skitour that passes by the hut. Each night
  says whether the hut is kept in the month you chose, each day opens its route, and the trip is drawn on the map
  a colour a day.
- **A confidence reading on an itinerary's page**: a score out of 100 for today and the next two days, written by
  an AI from the avalanche bulletin, the forecast at the top and the latest outings, with the reasons for and
  against, what it could not know, and what it read. A reading aid, never a go; one reading serves everyone for
  six hours.
- **The search reads a whole sentence** its own patterns miss ("un truc tranquille au soleil pas loin de Cham"),
  with an AI, and the result says so.
- **An assistant in Plan**: describe the outing you want, it looks in Rimaye's itineraries and proposes a few, as
  cards to open.
- **A new Topo map**, our own: clean vector lines on paper in summer and on snow in winter, with contour lines
  traced from the laser terrain, sharp at every zoom and labelled, and the cliffs drawn as rock. It replaces
  OpenTopoMap's blurry tiles.
- **Official**, a base with each country's own free national map where it publishes one (IGN, swisstopo,
  Austria, Bavaria, South Tyrol, Spain, Norway, the USA, Japan and more), our Topo elsewhere; and overlays for
  avalanche paths (Bavaria, Catalonia), protected areas and drone zones (France, Switzerland).
- **Ridges cast their shadows** under the Sun dial: a summit shades the valley under it as the sun goes round.
- **The fly-over in the day's light**: pick the hour you leave and it lights the mountain as you would see it
  at each step of the walk, at a hike's or a ski tour's pace. The camera flies lower and lifts only where a
  ridge would hide the line. **Record video** saves the flight as an MP4 with the line's name and the hour.
- **On a phone**, the panel is a sheet you drag between three heights, the map's tools fold into one button,
  and the map's cards stay in one column clear of each other.
- **A place's tools**: its coordinates in degrees, UTM or the Swiss grid; its hours of sun behind the real
  skyline on a day you pick; the distance and bearing to another point; and when the sun or the full moon sits
  on a summit, with where to stand. Coordinates typed in the search go to that point, and a right click or a
  long press opens a page for any spot.
- **Print at scale**: a line on an A4 sheet at 1:25 000 or 1:50 000 with the UTM grid, the profile and its
  numbers.

- **Can I sleep here?** at the top of a hut's page: open or closed tonight, or on another night you pick, with or
  without its warden; the season the warden is in, quoting the hut's own words; whether to book and how; the
  beds, the winter room and what it holds; and what to bring. Where the hut's pages do not say, the page says
  so and asks you to call. The seasons are read from every hut's Camptocamp page, again each month.
- **The Huts card skips huts closed today**, and says when no hut around has its warden in. **Surprise me**
  flies to a hut picked at random around the middle of the map, a different one each time. The cross beside
  the hut it picked lets go of it: off the card, off the map and out of the panel.
- **A summit's page in plain words**: what it is and how high, how many ways up for which activities, the
  easiest way up and where to park, then the ways up and the latest trip reports, with long lists folded. In
  full screen the weather, the car parks and the key numbers stay beside the text.

- **A hut's page answers first**: whether it is open, the beds, the phone and website, then **What do you want to
  do here?** with the activities its itineraries are for. Pick one (it sets Lines) for three ideas of a day from
  the hut: the highest top, the one with less climbing, the easiest grade, each saying why. Then the ways that end
  at the hut, the car parks with how far below they are, and the **next places to sleep** for a trip from one to
  the next. A hut with few photos of its own shows others taken around it, from Wikimedia Commons and
  Camptocamp, each credited.
- **Huts** on the map: guarded and unguarded huts, gîtes, shelters and bivouac spots from Camptocamp and Skitour,
  with beds, the winter room and the itineraries from each. **Nearest hut** flies to the closest one wherever
  the map is, and the arrows beside it hop on from hut to hut.
- **Parking** on a summit's or a hut's page: the trailheads its itineraries start from, the busiest first, with
  a "P" on the map and a link to Google Maps or Apple Maps.
- A short guide on a first visit, and a **?** button at the top of the panel to open it again.
- A **Feedback** button on the map while Versant is in beta, on every view and on phones.
- **Mountains near me** in that guide: the map flies to where you are, and opens there on your next visits once
  your browser lets Versant see your position.
- **A wind map** under Wind and Fly: the wind's strength as colour on the 3D relief and its flow as streaks that
  drift with it, turned along the valleys and sped up over the crests. Colour by gusts, hover for the wind at a
  spot, and a plain summary of the wind in view. The streaks stay still when the system asks for reduced motion;
  **Animate** sets them moving.
- **Ideas, in Plan**: not sure where to go? Say it as a sentence, "I want to go rock climbing up to 6a in July
  around here", with a circle on the map, a region or where you are, and get five places to go, each saying why
  it fits, what its trip reports say of that month and when it was last done. For paragliding, the take-offs
  around with tomorrow's wind.
- **A page that shows what Rimaye does**, at /about/ and in French at /about/fr/: it opens on the live 3D map
  of the Mont Blanc massif, and its films of the fly-over and of the sun crossing the massif play as you scroll.
- **Plan from where you are**: "Where I am" starts the day at your position. Say the mountain and Plan lists
  its car parks and the Camptocamp and Skitour lines up it from each, with their trip reports. Your position is
  never kept as your home.
- **Your day, step by step**: a line opened from a start a drive away says the whole day: the drive to its car
  park (distance and time, Google Maps or Waze one tap away), up the line to the top, the rest of the line,
  each with its time, and door to door. **See the road** shows the drive on the map.

### Changed

- **The colours on the map's cards are filters**: every colour of Line colours and every kind of night on the
  Huts card is lit while the map shows it. Press one and the map keeps it alone, the others dimmed; press more to
  add them, and the last one lit to bring everything back. Explore's lists follow the difficulty kept, and Nearest
  and Surprise me fly only to the kinds of night kept. Both cards say less and take less of the map, and on a
  narrow screen the Huts card's buttons no longer run into each other.
- **The drive is drawn as a road**, white edges, dark asphalt and a dashed centre line, where it was a blue
  dashed line easy to take for a line on the mountain.
- **A phone gets a layout of its own**: the search floats on the map, the sections are a bar along the foot of
  the screen, and the lists are a sheet you pull up over the map, folded to one line while you look at the map.
  The map's buttons stand in one column on the right (Tools counts the tools that are on), the Lines and base
  map menus open from the foot of the screen, and a tool switched on folds the sheet to make room for its card.
- **Draw is now Topo**, so it no longer reads like drawing a line on the map (that is Plan). Under a topo's photo,
  a **Climbers** field puts the names under the title, a click on the band goes to its title, and a **Photo
  credit** switch takes the credit off the picture; when the photo's licence asks for it, the editor says so.
- **The wind flows like on a weather map**: thin white streaks with fading tails drift across the map from the
  moment the wind is on, even with the system's reduced motion (Animate stops them). A breeze still visibly
  flows and a gale stays on screen; the colour says how hard it blows.
- **Rimaye's icon is its letter**: the R with the glacier crack through it, in the browser tab, on a phone's home
  screen and on the card a shared link shows in a message or a post.
- **Ideas has its own tab**, beside Explore, and opens on five places to go around the map rather than on a
  form. The activities are chips, the grade and the circle sliders, and the rest folds into one line. Each idea
  is a card with its photo that opens its page wherever it is tapped, and lights its pin on the map.
- **Latest outings is never empty for no reason**: with none in the last 30 days within 20 km, Explore lists the
  newest ones reported there, else within 60 km, else within 150 km, and says how far it looked.
- **Made for fingers** on phones and tablets: the zoom, compass, location and base map buttons, the tools and the
  snow date's arrows are a fingertip wide (44 px), the smaller buttons catch a tap just beside them, and a tap
  on the map reaches twice as far for an itinerary, a hut, a photo or a summit.
- **The iPhone app feels like one**: the panel follows the finger and a flick carries it on, a drag on the list
  or the search moves the panel before the list scrolls, the page never zooms as a whole, a long press selects
  nothing, switches tick under the finger, and the location button uses the app's own permission instead of
  asking again on every launch.
- **Easier to read and to tap**: no text under 12 px, grey text that stays readable over a snowfield, and a
  ring on the field you type in. On a phone or a tablet every button, chip, tab and map control takes a 44 px
  tap, slider thumbs are bigger, and a point of the line you drag on the map has a wider grip.
- **Cliffs read as rock** in 3D: an aerial photo has only a few pixels for a wall and the map stretched them into
  streaks; the steepest faces now get plain rock, shaped by the relief shading.
- **Plan** starts from what people have done. Say where you start, where you are going, or both: it lists the
  lines Camptocamp and Skitour hold for that day, a line both sites tell shown once, the ones people reported on
  lately first. A mountain alone shows the car parks it is climbed from; a car park alone, where its lines go.
  A line opens with its car park and its arrival on the map and its latest trip reports to read in place. Where
  nobody wrote the line, **The Versant line** draws a guess, and says it is one.
- A Skitour itinerary's page lists the latest outings on it.
- An itinerary or a place opens over the whole window with its **Full screen** button, the F key, or by pulling
  the panel's edge all the way across; Esc brings the map back.
- Each card on the map carries the name of its button and folds away with one click. Line colours read as four
  steps, with the grades of each sport one click further.
- One place for each thing: **Lines** chooses what the map draws (each activity, and trails or pistes), the
  tools sit in one dock above the map, and the terrain settings open in their own card. The Photo tab is now
  Draw. On a phone, the map buttons show their names.
- A clearer map. Winter shows real satellite passes three times sharper (Sentinel-2, 10 m), glaciers and snowfields
  have their shape, France's aerial photos match their neighbours' colours, and fewer names cover the valleys. The
  topographic map uses swisstopo's own maps in and around Switzerland, a winter one in winter, and **Pistes** adds
  its ski touring routes.
- Opening an itinerary, from the map or a list, flies the camera to it: tilted, facing the slope it climbs (or
  across a line that faces every way), with the whole line in view, the top of a face included. The flight runs
  with reduced motion on too.
- **Peaks** on the iPhone: the names stay on their mountains when you touch the screen. A ring marks the middle
  of the screen and the place it points at is named at the bottom, even when its label has no room. A compass a
  few degrees off is set right by aiming at a summit you know and tapping **Align the compass on it**.
- Search answers in a few hundredths of a second for most names, instead of over a second.
- A place's forecast is the one its routes' safety sections read, so the two always agree.

### Fixed

- **A line Rimaye drew from your home now points to the car parks.** Drag the start of a guessed line down to
  your door, or keep it for another activity, and it went on drawing the whole day on foot or on skis from
  there, as if no line existed. The editor now says how many documented lines go to that place and from how
  many car parks, a drive away, with one button to them: pick one and the trip is the drive, then the line.
- **A line that reads as the way, not as the GPS wrote it.** Most lines are tracks someone recorded: at a belay
  or under a wall the receiver scatters its fixes over tens of metres, and the walk back falls a few metres
  beside the walk in. An open itinerary drew all of it, a scribble at the foot of the cliff and a path three
  lines wide. It now draws the mean of what the receiver scattered, and the way back on the way out. The
  distance, the profile, the fly-over, Plan and a GPX you import read the same line; a clean track and a line
  drawn by hand are left as they are.
- **Winter snow with a sharp edge.** The satellite sees snow 10 to 20 m at a time, so its snow ended in a white
  haze over the trees and veiled the rock faces, on a photo that shows half a metre. The pass still says how much
  of the ground is under snow; the photo under it now says which: the snow stops at the crowns and the rock, and
  is drawn down to under a metre.
- **The map opens on a phone's connection.** A first view took 26 MB, close to a minute on an ordinary 4G link;
  it now takes about half of both. Each piece of terrain was downloaded with the eight around it, to read a
  border a few pixels wide; the winter's satellite passes were compared on pictures four times too large, and
  loaded ahead of the map itself.
- **A sharper map.** A phone drew half its screen's pixels each way, a laptop three quarters; both now draw the
  screen's own, up to five million.
- **The locate button says why** when the browser blocks your position (often a link opened inside a messaging
  app) or finds none. Before, it stayed grey or pulsed without a word.
- **The search finds the take-offs and landings Fly shows.** It only knew Camptocamp's, mostly summits to fly
  from; FFVL's official sites now come up too, by name, town, or "décollage" and "atterrissage", and open their
  launch card. A search begun in Fly also keeps the wind and its sites on the map.
- **Lines show their card again after you move the map** with the "itineraries here, choose one" list open: the
  list now closes when the map moves. Before, it could slide out of sight, under the panel, and keep every
  line's card from showing until a click on the map.
- **Rimaye's icon in every browser**: browsers that still showed the Versant icon fetch the new one, and
  `/favicon.ico` answers.
- In your line on a photo, a line drawn on from a belay or a night now starts at its middle, with no gap: click
  the belay or the night, then the pencil. Belay in those tools renumbers the belay.
- **Belays join the line in a topo**: a line drawn by hand that starts or ends beside a belay or a night goes to
  its middle, and moving the belay takes its lines along. A belay is grabbed only on its disc, so a second one or
  a line can go right beside it.
- Skitour outings show the day they were done, not the day before.
- Skitour topos have a top altitude, taken from the summit their outings name, so the top altitude filter finds
  them.
- The safety section compares the avalanche bulletin with every steep part of the line, even a short one, and
  says nothing about slope angles when the terrain could not be loaded. A forecast left open overnight is
  asked again.
- Slope angles no longer fade along the edges of each map tile, and the rock shading is lit from the north-west.
- Sunrise and sunset are right on the days the clocks change, and Fly's hours keep their own clock time across
  the change. The daylight check holds when the mountain is in another time zone than you.
- On a phone, the winter imagery bar keeps its arrows on screen.
- Mountains along France's borders (Valais, Aosta, Geneva) no longer turn white from zoom 13 to 15: the French
  photos stop where France does, and the Swiss or world photos show beyond.
- A take-off no longer shows green when the wind blows from behind it. Its verdict now takes the worse of the
  forecast and the live station, and only a station close by and at a similar height counts: a calm reading in
  the valley no longer hides a tailwind at the launch. A site whose launch direction is not known is never green.
- The wind map's streaks have a dark edge, so they show over snow and glaciers.
- **With a line** in Filters keeps the itineraries drawn with the GPS track of their best outing, as the map
  draws them, instead of hiding them.
- Camptocamp and Skitour both show as on under Filters › Source until you turn one off.

## [0.2.0] - 2026-11-27

### Added

- **Beta**: send feedback from the Beta badge, follow the public roadmap, and see what changed here.
- **iPhone app** in TestFlight: record a day out with the line to follow, name the peaks around you through the
  camera, keep your activities and export them as GPX.
- A new logo, and a preview picture when a link to Versant is shared.

### Changed

- The server is ready for a public address: a health check that reads the database, request timeouts, and
  fewer calls to Camptocamp at once.

## [0.1.0] - 2026-11-26

### Added

- The 3D map: every Camptocamp and Skitour itinerary and outing, searchable, with photos and conditions.
- Slope angles, a terrain filter, the sun at any hour, and real winter satellite imagery.
- A planner that draws along trails or across the terrain, with an elevation profile, a fly-over and GPX.
- Safety sections, avalanche danger for all of Europe, and Fly: the wind over the mountain and launch cards.
