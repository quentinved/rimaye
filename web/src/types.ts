// What the server sends (server/src/api.rs builds these in SQL): the shapes every view reads.
import type { Aspect, LngLat } from './geo.ts';
import type { Periods } from './nights.ts';
import type { Resort } from './runs.ts';

/** The panel on screen: a tab (explore, plan, saved, fly) or a page opened from one. */
export type View =
  'explore' | 'search' | 'detail' | 'place' | 'ideas' | 'plan' | 'saved' | 'fly' | 'hikefly' | 'outing';
/** Moves the app to a view. `keepSelection`: leaving an itinerary's page without unselecting it. */
export type Navigate = (view: View, options?: { keepSelection?: boolean }) => void;
export type Season = 'summer' | 'winter';

/** Where a document comes from: 'c2c' (Camptocamp) or 'skitour'. */
export type Source = string;
export type DocKind = 'route' | 'outing';

/** What names one document: enough to ask for it again. */
export interface DocRef {
  source: Source;
  kind: DocKind;
  id: number;
}

/** An itinerary or an outing as lists show it (CARD in api.rs). */
export interface DocCard extends DocRef {
  title: string;
  activities: string[];
  areas: string[] | null;
  elevation_max: number | null;
  height_diff_up: number | null;
  grade: string | null;
  orientations: Aspect[];
  /** ISO day (YYYY-MM-DD) of an outing. */
  date: string | null;
  condition: string | null;
  author: string | null;
  lon: number;
  lat: number;
  has_line: boolean;
  url: string;
  license: string;
  summary: string | null;
  /** A thumbnail URL; null when the document has none or was not read in full yet (/api/covers asks). */
  photo: string | null;
  /** How complete Camptocamp's page is, as its authors mark it: empty, draft, medium, fine, great. */
  quality?: string | null;
}

/** A place of the mountain index: a summit, a pass, a hut, a lake, a trailhead (PLACE in api.rs). */
export interface Place {
  source: Source;
  id: number;
  kind: string;
  name: string;
  names: string[];
  elevation: number | null;
  lon: number;
  lat: number;
  areas: string[] | null;
  /** How many itineraries are named after it. */
  routes: number;
  url: string | null;
}

/** A line or a point as the API draws documents on the map. */
export type DocGeometry =
  | { type: 'Point'; coordinates: LngLat }
  | { type: 'LineString'; coordinates: LngLat[] }
  | { type: 'MultiLineString'; coordinates: LngLat[][] };

/** What /api/map says about each document it draws. */
export interface MapDocProperties extends DocRef {
  title: string;
  activity: string | null;
  grade: string | null;
  date: string | null;
  condition: string | null;
  rank: number;
  /** True when the geometry is the document's own line, not just its position. */
  line: boolean;
  /** The line is the document's own, not a route borrowing its best outing's track (no derivatives allowed). */
  own: boolean;
  up: number | null;
  top: number | null;
  /** Aspects separated by spaces, as in "N NE". */
  asp: string | null;
  author: string | null;
  /** Difficulty, 0 (not graded) to 4: not from the server, the catalogue stamps it before the map draws the feature. */
  diff?: number;
  /** A climbing spot (crags.ts): how many routes the marker stands for, and their grades ("5a–7b · AD–TD"). */
  n?: number;
  grades?: string;
}

export interface MapDocFeature {
  type: 'Feature';
  id: number;
  geometry: DocGeometry;
  properties: MapDocProperties;
}

export interface MapDocCollection {
  type: 'FeatureCollection';
  features: MapDocFeature[];
}

/** A crag of the mountain index (/api/crags), drawn like a crag of routes: its own page counts and grades them.
 *  `n` is 0 and `grades` '' when the page does not say. */
export interface MapCragProperties {
  source: Source;
  kind: 'crag';
  id: number;
  title: string;
  activity: 'rock_climbing';
  /** The median grade, else the hardest: the marker's colour. */
  grade: string | null;
  rank: number;
  n: number;
  grades: string;
  diff?: number;
}

export interface MapCragFeature {
  type: 'Feature';
  id: number;
  geometry: { type: 'Point'; coordinates: LngLat };
  properties: MapCragProperties;
}

export interface MapCragCollection {
  type: 'FeatureCollection';
  features: MapCragFeature[];
}

/** A photo of a document or a place, in two sizes (live_fields in api.rs). */
export interface LiveImage {
  thumb: string;
  large: string;
  title: string | null;
  /** Its page, which names the author and the licence. */
  url: string;
}

/** What only the source has right now, asked from Camptocamp as the page opens (live_fields in api.rs):
 *  its texts, its photos, and for an outing the conditions found. */
export interface DocLive {
  lang: string | null;
  summary: string | null;
  description: string | null;
  route_description: string | null;
  conditions: string | null;
  weather: string | null;
  avalanches: string | null;
  timing: string | null;
  access: string | null;
  remarks: string | null;
  gear: string | null;
  images: LiveImage[];
  snow_quality: string | null;
  snow_quantity: string | null;
  elevation_up_snow: number | null;
  elevation_down_snow: number | null;
  avalanche_signs: string[] | null;
  durations: string[] | null;
  height_diff_down: number | null;
  /** Metres. */
  route_length: number | null;
  glacier_gear: string | null;
}

/** Who sent the line a route shows when its source has none (POST /api/lines), and under what licence. */
export interface LineBy {
  author: string | null;
  /** Where they showed it: a post, a blog. */
  link: string | null;
  license: string;
  at: string;
}

/** Whose line is drawn for a document that has none of its own: its route's, or the GPS track of an outing. */
export interface LineFrom {
  kind: DocKind;
  id: number;
  title: string;
  author: string | null;
  date: string | null;
  license: string;
  url: string;
}

/** One of the latest outings on a route, as /api/doc lists them under it: Camptocamp's own list, else the
 *  outings we hold (those say their `source` and start with their `summary`). */
export interface RecentOuting {
  id: number;
  title: string;
  date: string | null;
  condition: string | null;
  author: string | null;
  has_line?: boolean | null;
  /** Camptocamp's list only: how many photos it has, and how complete it is (as DocCard's `quality`). */
  photos?: number | null;
  quality?: string | null;
  url: string;
  source?: Source;
  summary?: string | null;
}

/** One document in full (/api/doc): its card, its line, its grades, and what its source says of it right now. */
export interface DocDetail extends DocCard {
  /** Its own line, or the one borrowed for it (then `line_from` says whose). */
  line: DocGeometry | null;
  /** Each grade by the source's name for it, as "ski_rating": "2.3" (Skitour leaves null what it does not grade). */
  ratings: Record<string, string>;
  /** Camptocamp documents only; null when Camptocamp did not answer. */
  live?: DocLive | null;
  /** Camptocamp documents only; null for an outing. */
  recent_outings?: RecentOuting[] | null;
  /** An outing on Camptocamp: the one route it was on, null for a link-up of several. */
  route_id?: number | null;
  line_from?: LineFrom;
  /** A line someone proposed and the owner accepted, drawn while the source has none: who to credit. */
  line_by?: LineBy | null;
  /** How many outings were looked at for a GPS track, when none has one. */
  outings_checked?: number;
  /** A route's outings counted by the month they were done, January first, and how many it has in all (the counts
   *  may cover only the latest of them). */
  months?: { counts: number[]; total: number } | null;
  /** Without any line: other itineraries whose line passes here. */
  around?: DocCard[] | null;
  /** Where to leave the car (`parking` in api.rs): the trailheads Camptocamp links to the route, else those
   *  beside the line's start. Empty when the index has none there. */
  parking?: Place[] | null;
}

/** One way to go, as /api/plan answers (`plan.rs`). */
export interface Way {
  /** Its page on one site, or on both when they tell the same line; the one whose line is drawn first. */
  docs: DocCard[];
  line: DocGeometry | null;
  /** Whose GPS track is drawn, when the route has no line of its own. */
  line_from: LineFrom | null;
  /** Named after another place than the one the trip goes to: it passes there on its way. */
  passing: boolean;
  /** Metres between the line and the start, and the goal; null for an end the way was not asked to reach. */
  from_gap: number | null;
  to_gap: number | null;
  /** Where the line begins; null when it has no line. */
  starts_at: LngLat | null;
  ends_at: LngLat;
  /** The outings we hold on it, and the day of the latest. */
  reports: number;
  last_report: string | null;
  /** The trailhead beside its start; null when the index has none there. */
  parking: Place | null;
}

/** What /api/plan answers to a trip, the first of each list first. With both ends: the ways from one to the
 *  other, then what else reaches the goal or leaves the start. With one end, its list is the whole answer. */
export interface Ways {
  joins: Way[];
  to_goal: Way[];
  from_start: Way[];
  /** The place of the mountain index each end is called after. */
  start: Place | null;
  goal: Place | null;
}

/** What Camptocamp says of a place right now (/api/place): its texts and photos, and a hut's own facts. */
export interface PlaceLive extends DocLive {
  access_period: string | null;
  /** Metres above its highest pass. */
  prominence: number | null;
  capacity: number | null;
  capacity_staffed: number | null;
  phone: string | null;
  phone_custodian: string | null;
  url: string | null;
  custodianship: string | null;
  lift_access: boolean | null;
  parking_fee: string | null;
  snow_clearance_rating: string | null;
  public_transportation_rating: string | null;
  /** A crag's own facts: grades on Camptocamp's free climbing scale, heights in metres. */
  routes_quantity: number | null;
  climbing_rating_min: string | null;
  climbing_rating_max: string | null;
  climbing_rating_median: string | null;
  height_min: number | null;
  height_max: number | null;
  orientations: Aspect[] | null;
  /** When the hut is kept, read from `access_period` now (`c2c::parse_season`): empty when its words give no date. */
  season: Periods;
  /** What the room open without a warden has. */
  matress_unstaffed: boolean | null;
  blanket_unstaffed: boolean | null;
  gas_unstaffed: boolean | null;
  heating_unstaffed: boolean | null;
}

/** What Skitour says of a refuge (`parse_refuge` in skitour.rs): all its list holds, as contributors wrote it. */
export interface Stay {
  name: string;
  /** Its page on Skitour, to credit and link. */
  url: string;
  /** "Refuge gardé", "Refuge non gardé", "Cabane/Bivouac", "Gite/Auberge". */
  type: string;
  beds: number | null;
  winter_room: boolean;
  /** What the winter room holds: [item, answer], "Mattresses", "yes". */
  winter: [item: string, answer: string][];
  winter_note: string | null;
  access: string | null;
  notes: string | null;
}

/** One place in full (/api/place): `live` only when Camptocamp answered. */
export interface PlaceDetail extends Place {
  live?: PlaceLive;
  /** The itineraries Camptocamp links to it, among those the catalogue holds, then Skitour's topos up it. */
  linked?: DocCard[];
  /** Who keeps a hut, in Camptocamp's words: wardened, always_accessible, no_warden, key_needed. */
  warden?: string | null;
  /** A Skitour refuge's own facts, or those of the refuge Skitour lists for this Camptocamp hut. */
  stay?: Stay | null;
  /** When a place to sleep is kept, as the sync last read it, and whether a room stays open without its warden. */
  season?: Periods | null;
  winter_room?: boolean | null;
  /** Where to leave the car for it (`parking_for` in store.rs). Absent for a trailhead. */
  parking?: Parking[] | null;
  /** A crag's routes as the sync last read its page: what a ClimbingAway crag has in place of `live`, and what
   *  fills a Camptocamp crag's gaps from its ClimbingAway twin, whose page is then `from`. */
  crag?: { routes: number | null; grade_min: string | null; grade_max: string | null; from: string | null } | null;
  /** What the crag's own page says of it, and the ClimbingAway crag a Camptocamp one is, with its facts. */
  facts?: CragFacts | null;
  twin?: { name: string; url: string; facts: CragFacts } | null;
  /** A crag's: the crags within 15 km, the nearest first (`crags_near` in store.rs). */
  crags_near?: NearCrag[] | null;
  /** A ski resort's runs, lifts and heights (`resort` in openskimap.rs). */
  resort?: Resort | null;
}

/** A crag near another: how far, how many routes and how hard, and its styles. */
export interface NearCrag extends Place {
  metres: number;
  n: number | null;
  grade_min: string | null;
  grade_max: string | null;
  styles: string[] | null;
}

/** What a crag's page says of it beyond its routes (`store::Facts`). Rock and style are in Camptocamp's words
 *  (`calcaire`, `granit`; `single`, `multi`, `bloc`), whichever site said them. */
export interface CragFacts {
  faces?: Aspect[];
  rock?: string[];
  styles?: string[];
  /** Minutes on foot from the car, shortest and longest. */
  approach?: [number, number];
  /** The walk and the ground at the foot of the routes, in ClimbingAway's words ("sur du plat", "accidenté"). */
  walk?: string;
  base?: string;
  parking?: LngLat;
  path?: { type: 'LineString'; coordinates: LngLat[] };
  topos?: { title: string; by?: string; url: string }[];
  /** How many photos its ClimbingAway page shows. */
  photos?: number;
  /** In Camptocamp's words: `very_safe` … `very_dangerous`, `exposed` … `inside`, `jan` … `dec`. */
  kids?: string;
  rain?: string;
  months?: string[];
}

/** A trailhead, with how many of the place's itineraries start there; 0 when it is only the nearest ones. */
export interface Parking extends Place {
  starts: number;
}

/** How much the catalogue holds (/api/stats). */
export interface CatalogStats {
  routes: number;
  outings: number;
  lines: number;
  lines_pending: number;
  /** Documents per source; null while the catalogue is empty. */
  sources: Record<string, number> | null;
  synced_at: string | null;
  /** Whether the server has a language model: the assistant and the confidence reading need one. */
  model?: boolean;
}
