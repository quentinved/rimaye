# Rimaye for iPhone

A native SwiftUI app with four tabs, portrait only (hand-made `Versant.xcodeproj`, bundle id
`com.quentinvedrenne.versant`, iOS 17+, English and French). It shows itself as Rimaye (home screen name, icon,
text); the project, the bundle id, the `versant://` scheme and the code keep the old name, so TestFlight and the
installed app carry on. Every build, test and simulator run goes through
`ios/Tools/dev.sh`. Debug builds talk to `http://127.0.0.1:8787` for everything, Release builds to
`https://versant.quentinvedrenne.com`: the map page comes from the server with its API, so a web deploy reaches the
app without a new build. Every change to `ios/` merged on main goes to TestFlight (`.github/workflows/testflight.yml`).

- **Map**: the web map ([docs/features.md](../docs/features.md)), in a web view. The app serves it at `versant://map/` (`Offline/PageServer.swift`):
  the page from its host, with a copy kept for the days without network; `/api/` from our server, or with no
  network from the areas kept on the phone; and the tiles the app can keep (`web/src/sites/phone.ts`) from those
  areas first. Links shared from the page keep the public address. Inside the app the page's bottom panel is reshaped by a script
  the app injects (`ios/Versant/Resources/MapPhone.js`): folded to a slim handle at launch so the map has the
  screen, it follows a finger between three heights like an iOS sheet (slid with a transform, a flick carries it
  on, the list hands it a drag when pushed up or pulled down from its top), its section bar (Explore, Plan,
  Draw...) moved to the top of the panel so it never stacks on the app's tab bar. It leans on the page's
  `#sidebar`, `#grabber`, `.tabbar`, `.views` and `body.sheet-collapsed`: keep them, or move the behaviour into
  the page and delete the script. The script also makes the page behave as an app screen: the whole page never
  zooms, a long press selects nothing, a switch thrown is felt (the `haptic` message). The page's
  `navigator.geolocation` is answered by the app's own location (`PageLocation.swift`), so WebKit never asks
  again for a permission the app already has.
  The same script folds the page's tool dock (bare icons on a phone) to a "Tools" button with the active tools
  beside it; opened, it is two rows of named tools, and it folds again after a pick (`.dock`, `[data-tool]`).
- **Record**: a GPS recording like Strava's. The trace grows on a 3D satellite map (MapKit) with time, distance,
  ascent, altitude, speed, climb rate (m/h) and a small live elevation profile; the panel folds to one line.
  Pause, then resume, finish (name and save) or discard. It keeps recording with the phone locked, and is
  written to disk point by point: a crash or a dead battery loses nothing, the next launch saves it as
  "Recovered recording".
- **Following a line**: on the Map tab, open an itinerary or draw a line with Plan; on the Record tab, "Use the
  line from the map" asks the page to export it (the page's own GPX export, caught as a download) and draws it
  on the record map. No API needed, so it works on the published page. The page's own GPX buttons offer "Follow
  this line while recording" or the share sheet. "Other lines" on the Record tab holds the rest: the itinerary
  search (needs the API), the lines followed before (kept on the phone), a GPX file from Files, and a link
  pasted from a computer: the web planner's "Share link" carries the whole line and its sport (`?plan=`, read by
  `SharedLink` in VersantKit), a `?doc=` link names an itinerary. Copied on a Mac, the link pastes on the
  iPhone. A GPX file sent to the phone (AirDrop from "Export GPX", Files, Mail, another app) opens in Versant:
  a drawn line is followed at once, a recorded track (with times) asks "Follow" or "Save it in Activities".
  The record map marks the line's start and end (the 3D satellite style leaves them out at the whole-line
  overview in the simulator), and a button walks it the other way. While recording, a banner says what is left
  (distance, climb) or how far off the line you are, with an arrow to it that turns with the phone's compass
  and its compass point; the small profile becomes the line's, with you on it; the map can turn with the
  direction of travel. Leaving the line (past 60 m, once you have been on it) shakes the phone, or rings a
  notification when it is locked; it rings again only after you are back within 30 m (`OffRouteAlarm`).
  No universal links yet: a Versant link tapped on the phone opens Safari, not the app.
- **Peaks**: hold the phone up and the summits, passes and huts in view are named over the camera picture, each
  where it stands, from the phone's attitude (CoreMotion) and position. A ridge in front hides them: line of
  sight on the same terrain tiles as the web map (Mapterhorn, zoom 10), with the Earth's curve and refraction.
  The names stay on their mountains; a ring marks the middle of the screen, and the place it points at is
  named at the bottom, label or not. A phone's compass is often 10° off: aim at a summit you know, tap its
  name and "Align the compass on it". Tap a name for altitude, distance, direction, a jump to the 3D map and
  the Camptocamp page. The 29,000 places are bundled (`ios/Versant/Resources/Peaks.json`, Camptocamp waypoints
  from the `places` table, CC BY-SA, credited on screen), so names work with no network; only the terrain
  needs it. Without a camera or motion sensors (the simulator) the view is turned with a finger.
- **Offline**: an area is kept in one tap from the Record tab's Offline sheet (around the position, along the line
  followed, or what the Record map shows), and the Map tab then works there with no network: the 3D map with
  its terrain, IGN's photos in France and swisstopo's in Switzerland (down to zoom 16, coarser for a larger area,
  8,000 tiles a country at most), OpenFreeMap's names and paths (zoom 14, 1,500 tiles at most), and every
  itinerary of the area with its card, grades, summary and line (`/api/area`, from the database alone: a download
  sends Camptocamp nothing) and its huts. With no network the app answers the page's `/api/map`, `/api/search`,
  `/api/doc/...` and `/api/stays` from those areas, with the server's own filters (`OfflineCatalog` in VersantKit),
  and the search box from the bundled places. An itinerary page opened with network is kept whole (description,
  photos, latest outings; the last 300). About 85 MB for a 16 km square, 200 MB for 30 km. Each site's terms
  allow it (checked November 2026): OpenFreeMap asks for at most 3,000 tiles and 50 MB a download and 4 requests
  at a time, swisstopo for at most 1,200 requests a minute, which `Offline/Tiles.swift` keeps to. Esri's
  satellite pictures (outside France and Switzerland) and OpenTopoMap forbid it, so they stay blank with no
  network; forecasts, avalanche bulletins, outings and live Camptocamp text need it too.
  The Record map has a third style, Relief, drawn on the phone from the same terrain tiles: tinted by
  altitude, lit from the north-west, contour lines, slopes coloured from 30° (yellow, orange, red, purple at
  45°), and the bundled summits, passes and huts named on it. It takes over by itself when the phone has no
  network. The peak finder reads the wide terrain (zoom 10) 40 km around an area. Any terrain the app loads is
  kept too, and the lines followed stay on the phone to be picked again. Apple's map styles and the Record tab's
  itinerary search still need the network.
- **Activities**: the recordings kept on the phone (Application Support/Activities, no account), this year's
  totals and the climbing of the last twelve weeks, and for each activity its map, numbers, elevation profile,
  **Export GPX** (share sheet), **See on the 3D map** (hands the trace to the web planner through its `#import`
  file input), rename, change sport, delete. GPX files from a watch or another app can be imported.
  **Send to Strava** puts a recording on the athlete's own Strava account: the first time Strava's page asks
  them to let Rimaye add activities (that right alone), then the phone hands Strava the GPX, gzipped, and the
  page shows **View on Strava**. The tokens stay in the phone's Keychain and the file goes straight to Strava:
  our server only trades Strava's sign-in code, or a refresh token, for tokens, with the application's secret
  (`server/src/strava.rs`), and keeps nothing. A file sent twice is the activity Strava already has. **More,
  Disconnect Strava** takes Rimaye off the account and forgets the tokens and the activities' Strava ids. It
  needs a Strava application set on the server (`deploy/README.md`); without one the button says so.
- **Apple Watch**, a prototype (`ios/Watch`, target `VersantWatch`): the line chosen on the iPhone arrives on the
  wrist, and Start records there with the watch's own GPS, through the same recorder, fix filter and crash-safe
  journal as the phone. Three pages while recording: the numbers (time, distance, ascent, altitude, climb rate);
  the line, with you in the middle and the way you go at the top, what is left or how far off the line you are
  and which way (a tap or the crown looks further out, the wrist is tapped when you leave the line); and pause,
  finish, discard. A finished recording goes to the iPhone's Activities as a GPX file, and waits on the watch
  until the phone has it (`Shared/WatchLink.swift` on the phone, `Watch/PhoneLink.swift` on the watch, files both
  ways over WatchConnectivity). What it is not yet: embedded in the iPhone app, so TestFlight does not carry it
  (the watch bundle id needs signing first); run on a real watch (the transfers, the GPS with the wrist down and
  the taps are untested); a workout session, without which watchOS may suspend it on a long day.

```
ios/Packages/VersantKit   the logic, Foundation only, with tests: stats (distance, ascent with a 4 m
                          threshold, moving time, climb rate), GPS fix filter, GPX in and out, recording log,
                          RouteGuide (place on a line, what is left, which way
                          it is, the off-line alarm), SharedLink (a shared plan or itinerary link), Sight (bearings, line of sight, projection),
                          Relief (shading, slope classes, contours, the tiles an area needs), OfflineCatalog
                          (the API's answers from kept areas, with the server's filters), Strava (its sport
                          types, tokens, the answer to its sign-in page and to an upload, the upload's form, gzip)
ios/Versant/Record        Recorder, LocationFeed (CoreLocation), Journal (crash-safe log), RecordScreen
ios/Versant/Peaks         PeakFinder (bundled places, TerrainStore: memory, disk, network), Sensors, PeaksScreen
ios/Versant/Offline       Offline (areas, network status, offline answers), PageServer (versant://map/), Tiles
                          (the tiles kept, and their sites' terms), OfflineSheet, SavedLines
ios/Versant/Activities    ActivityStore (two files per activity), list and activity pages, StravaLink (connect,
                          send, disconnect; the tokens in the Keychain)
ios/Versant/Shared        Theme, Format (metric), VersantAPI (search, itinerary line, Strava's connection),
                          Strava (uploads, asked of Strava itself, and its terms), WatchLink (the Apple
                          Watch: the line out, its recordings in), Demo (Debug only)
ios/Watch                 the watch app: WatchApp (its model, and the frame that shows it on an iPhone),
                          Screens, LineMap, PhoneLink. It compiles the phone's Recorder, LocationFeed, Journal,
                          ActivityStore, SavedLines, Theme and Format as its own (target membership)
```

```sh
cd server && ./target/release/versant serve      # the map and API
cd ios
./Tools/dev.sh test                              # VersantKit unit tests, on the Mac
./Tools/dev.sh run -open c2c/route/45139
./Tools/dev.sh shot out.png 14 -demoRecord       # a simulated recording under way
./Tools/dev.sh shot out.png 14 -demo -tab peaks -bearing 150     # the peak finder from the Emosson dam
./Tools/dev.sh shot out.png 10 -demo -activity 0 # sample activities, the first one open
./Tools/dev.sh grant && ./Tools/dev.sh walk 3    # real CoreLocation: location access, then a simulated walk
./Tools/dev.sh run -autostart                    # ...recorded from launch; `walk stop` when done
./Tools/dev.sh watch                             # the watch app, compiled for watchOS
VS_APP=watch ./Tools/dev.sh shot out.png 6 -demoRecord -page 1   # its screens in the iPhone simulator, in a
                                                 # watch-sized frame: this Mac has no watch simulator
./Tools/check-strings.sh                         # after a build: every string has its French
./Tools/dev.sh testflight                        # Release archive, uploaded to App Store Connect
```

`dev.sh testflight` runs `ios/Tools/package-app.sh`: it archives, signs with an App Store Connect API key
named in `ios/.asc.env` (not committed), numbers the build with the date and time, and uploads it to
TestFlight; nothing is ever submitted for review. `dev.sh package` stops at the `.ipa` in `ios/dist/`.

Launch flags are listed in `ios/Versant/LaunchOptions.swift`. Add `-AppleLanguages "(fr)" -AppleLocale fr_FR`
for French.

`ios/Tools/make-peaks.sh` rebuilds `Peaks.json` from the local database (run it after a waypoint sync).

Not there yet: a Live Activity on the Lock Screen, Apple Health, the Apple Watch app in TestFlight, offline topo
maps and satellite pictures outside France and Switzerland (their terms forbid keeping them), offline outings,
accounts and sync, miles and feet, Android. Not checked on a real phone yet: Send to Strava against the real
Strava (only against a fake one, in the simulator: `-server <ours> -strava <fake> -sendToStrava`), background
recording over hours, battery use, and altitude (the simulator reports none; the profile was checked with sample data).
