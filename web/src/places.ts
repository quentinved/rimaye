// The mountain index in the app: type a name, the map flies to the mountain. Places (summits, passes, huts,
// lakes, trailheads: Camptocamp waypoints, in every language they have a name in) come first in search
// results, and each has a page: where it is, how high, the itineraries on it, a way to plan a route to it.
import {
  $,
  closest,
  escapeHtml,
  toast,
  fitPadding,
  fmtKm,
  fmtM,
  heroIndex,
  heroPhotos,
  ICON,
  inTurn,
  onPhone,
  parkingRow,
  placeKind,
  renderText,
  activityLabel,
  setUrlParams,
  share,
  readStored,
  writeStored,
  focusHeading,
  asOptions,
  activityColor,
  tapBox,
} from './ui.ts';
import type { HeroImage } from './ui.ts';
import { api, findPlaces } from './sites/versant.ts';
import { photosNear } from './sites/commons.ts';
import { forecast } from './safety.ts';
import type { Day } from './safety.ts';
import { card } from './catalog.ts';
import { haversine, rad } from './geo.ts';
import { formatCoords, parseCoordinates } from './coords.ts';
import { createSpotTools } from './spot.ts';
import { waysUp } from './wish.ts';
import { bookingSaid, dayIdeas, dayOf, endsHere, namesPlace, openOn, seasonWords } from './nights.ts';
import type { DayIdea, Keeping, Open } from './nights.ts';
import { commonsPhotos } from './topo.ts';
import { EMPTY, geojsonSource, onCrag } from './map.ts';
import { factRows, lend } from './crags.ts';
import type { Lent } from './crags.ts';
import type { Map as MapLibreMap, Marker } from 'maplibre-gl';
import type { LngLat } from './geo.ts';
import type { Chip } from './activities.ts';
import type { CragFacts, DocCard, NearCrag, Navigate, Parking, Place, PlaceDetail, PlaceLive, Stay } from './types.ts';
import type { Photo } from './photos.ts';
import { shareable } from './sites/phone.ts';

/** What names a place: enough to ask the index for it again. */
export interface PlaceRef {
  source: string;
  id: number | string;
}

/** A place known by its reference only, as a shared link names it: the index has the rest. */
export interface PlaceLink extends PlaceRef {
  name?: undefined;
}

/** A place the page can show: one of the mountain index, or coordinates someone typed (source 'at', id
 *  "lat,lon"), of which nothing is known but where they are. */
export interface Spot extends Omit<Place, 'id' | 'elevation' | 'url'> {
  id: number | string;
  elevation?: number | null;
  url?: string | null;
}

/** What a place's page shows beyond the index's own line, each part once it has loaded. */
interface PlaceMore {
  live?: PlaceLive;
  stay?: Stay | null;
  crag?: PlaceDetail['crag'];
  /** A crag's facts, and those its ClimbingAway twin lent it, said by `twin`. */
  facts: Lent;
  twin: { name: string; url: string } | null;
  cragsNear: NearCrag[];
  /** The itineraries Camptocamp links to the place. */
  named: DocCard[];
  around: DocCard[];
  outings: DocCard[];
  days: Day[] | null;
  /** Camptocamp's topo pictures taken within 2 km: a face with its lines drawn. */
  topos: Photo[];
  parking: Parking[];
  /** Photos others took around a place to sleep with few of its own, asked once the page is drawn. */
  photos: HeroImage[];
  /** The places to sleep nearest a place to sleep, itself among them. */
  next: Place[];
  /** Who keeps a place to sleep and when, from its page now when Camptocamp answered, else as last read. */
  keeping: Keeping;
}

/** What the mountain index needs from the rest of the app. */
export interface PlacesOptions {
  navigate: Navigate;
  /** Plans a day that goes to this place. */
  planTo: (place: Pick<Place, 'name' | 'lon' | 'lat'>) => void;
  /** Opens these pictures full screen, at the one tapped. */
  showPhotos: (list: readonly HeroImage[], index: number) => void;
  /** What Lines and the Explore filters ask for: the activities, and whether an itinerary passes the filters. */
  wanted: () => { acts: readonly string[]; fits: (d: DocCard) => boolean };
  /** Every activity the Lines menu has in either season, and the one ticked alone there (null for none or several). */
  activities: () => { chips: readonly Chip[]; picked: string | null };
  /** Keeps these itineraries bright on the map while the others step back; null brings every line back. */
  spotlight: (docs: readonly DocCard[] | null) => void;
}

/** The mountain index, as the app drives it. */
export interface Places {
  /** Null when the index cannot be reached. */
  search(q: string, signal?: AbortSignal): Promise<Spot[] | null>;
  /** One line of a result list, as HTML. */
  row(p: Spot): string;
  open(p: Spot | PlaceLink, options?: { fly?: boolean }): Promise<void>;
  close(): void;
  showRecent(): boolean;
  /** Draws the open page again, after the activity or the filters changed. */
  refresh(): void;
}

const KIND_ICON: Record<string, string | undefined> = {
  summit: ICON.peak,
  pass: ICON.pass,
  lake: ICON.lake,
  hut: ICON.hut,
  gite: ICON.hut,
  shelter: ICON.hut,
  bivouac: ICON.hut,
  camp_site: ICON.hut,
  base_camp: ICON.hut,
};
// Places to sleep: their itineraries are the ways from there.
const STAY = /^(hut|gite|shelter|bivouac|camp_site|base_camp)$/;
// How close the camera lands: a summit wants its whole face, a hut its surroundings.
const ZOOM: Record<string, number | undefined> = { summit: 13.2, pass: 13.8, lake: 13.8, locality: 13 };

const ref = (p: PlaceRef): string => `${p.source}/${p.id}`;
// Whose page a place links to.
const SOURCE_NAME: Record<string, string | undefined> = { skitour: 'Skitour', climbingaway: 'ClimbingAway' };
// What a crag's twin lent it, said on its page.
const LENT: Record<keyof CragFacts, string> = {
  faces: 'faces',
  rock: 'rock',
  styles: 'style',
  approach: 'approach',
  walk: 'approach',
  base: 'approach',
  parking: 'parking',
  path: 'path',
  topos: 'topo books',
  photos: 'photos',
  kids: 'children',
  rain: 'rain',
  months: 'months',
};

/** A box `km` each way around a place, as the API's bbox. */
function boxAround(p: Pick<Spot, 'lon' | 'lat'>, km: number): string {
  const dLat = km / 111;
  const dLon = dLat / Math.cos(rad(p.lat));
  return [p.lon - dLon, p.lat - dLat, p.lon + dLon, p.lat + dLat].map((v) => v.toFixed(5)).join(',');
}

// Each idea for a day says what picked it. `at`: "the hut", "the gîte"...
// shortcut: the catalogue keeps no duration, so a tour of several days that climbs little can still come up
// (dayIdeas drops those that climb a lot); store Camptocamp's `durations` with the docs to tell them apart.
const WHY: Record<DayIdea<DocCard>['why'], (i: DayIdea<DocCard>, at: string) => string> = {
  highest: (i, at) => `top ${fmtM(i.doc.elevation_max ?? 0)}, ${fmtM(i.above)} above ${at}`,
  least: (i, at) => `${fmtM(i.above)} above ${at}, the least of the ways from here`,
  easiest: (i) => `${i.doc.grade ?? ''}, the easiest grade of the ways from here`,
};
const IDEA: Record<DayIdea<DocCard>['why'], string> = {
  highest: 'The highest',
  least: 'Less climbing',
  easiest: 'The easiest',
};

/** The host of a web address, without its "www."; null for text a contributor typed that is not one. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

// A spot known by its coordinates alone: typed or pasted in the search box in any usual form, or pressed on the map.
function pointAt(lat: number, lon: number): Spot {
  return {
    source: 'at',
    id: `${lat.toFixed(6)},${lon.toFixed(6)}`,
    kind: 'coordinates',
    name: formatCoords(lat, lon, 'deg') ?? '',
    names: [],
    lat,
    lon,
    areas: [],
    routes: 0,
  };
}

function coordinates(q: string): Spot | null {
  const at = parseCoordinates(q);
  return at && pointAt(at.lat, at.lon);
}

export function createPlaces(
  map: MapLibreMap,
  { navigate, planTo, showPhotos, wanted, activities, spotlight }: PlacesOptions,
): Places {
  let topos: Photo[] = []; // those on the page open
  const known = new Map<string, Spot>(); // places seen in a result list, by reference
  let selected: Spot | null = null;
  let shown: PlaceMore | null = null; // what the page open has loaded
  let gallery: readonly HeroImage[] = []; // its photos
  let pin: Marker | null = null;
  let parkPins: Marker[] = [];
  let asked: Date | null = null; // the night a place to sleep's page is read for; null for tonight
  // Before the clicks below: picking a second point on the map is the tools' click.
  const tools = createSpotTools(map, ([lon, lat]) => void open(pointAt(lat, lon)));

  // Places for what is typed, nearer the middle of the map first when names tie. Never throws.
  async function search(q: string, signal?: AbortSignal): Promise<Spot[] | null> {
    const at = coordinates(q);
    const { lng, lat } = map.getCenter();
    const found: Spot[] | null = at
      ? [at]
      : await findPlaces({ q, lon: lng.toFixed(4), lat: lat.toFixed(4), limit: 6 }, signal).catch(() => null);
    for (const p of found ?? []) known.set(ref(p), p);
    return found;
  }

  // One line of a result list: what it is, how high, where, and the other names it goes by.
  function row(p: Spot): string {
    const other = p.names.filter((n) => n !== p.name && /^[\p{Script=Latin}\p{N}\p{P}\s]+$/u.test(n));
    const where = [
      placeKind(p.kind),
      ...(p.areas ?? []).slice(0, 1),
      other.length && `also ${other.join(', ')}`,
    ].filter(Boolean);
    return placeRow(p, where.join(' · '));
  }

  function placeRow(p: Spot, sub: string): string {
    return `<button type="button" class="place-hit" data-place-id="${escapeHtml(ref(p))}">
      ${KIND_ICON[p.kind] ?? ICON.pin}
      <span><b>${escapeHtml(p.name)}</b><small>${escapeHtml(sub)}</small></span>
      ${p.elevation ? `<em>${fmtM(p.elevation)}</em>` : ''}
    </button>`;
  }

  function flyTo(p: Spot): void {
    // The middle of the map left free by the panel, not of the window.
    const pad = fitPadding();
    // Phones: camera padding, as an offset this tall under a pitched camera overshoots several times over and
    // puts the summit above the screen. The padding stays on the map and follows the sheet (app.ts).
    const phone = onPhone();
    const center: LngLat = [p.lon, p.lat];
    const offset: [number, number] = phone ? [0, 0] : [(pad.left - pad.right) / 2, 30];
    map.flyTo({
      center,
      offset,
      ...(phone && { padding: pad }),
      zoom: ZOOM[p.kind] ?? 14.3,
      pitch: 62,
      duration: 2600,
      essential: true,
    });
    // The camera lands before the terrain there is loaded, aimed at the height it left from: a summit
    // then sits too high in the view. Once the ground is known, settle on it, in the padding the sheet left.
    map.once('moveend', () =>
      map.once('idle', () => selected === p && !map.isMoving() && map.easeTo({ center, offset, duration: 700 })),
    );
  }

  function showPin(p: Spot): void {
    pin?.remove();
    const el = document.createElement('div');
    el.className = 'place-pin';
    el.innerHTML = `<b>${escapeHtml(p.name)}</b><i></i>`;
    pin = new maplibregl.Marker({ element: el, anchor: 'bottom', opacityWhenCovered: '1' })
      .setLngLat([p.lon, p.lat])
      .addTo(map);
  }

  // The trailheads, and first the crag's own parking when its ClimbingAway page gives one.
  function showParking(list: readonly Parking[], own?: LngLat): void {
    for (const m of parkPins) m.remove();
    const spots: [string, LngLat][] = [
      ...(own ? [['the crag’s', own] as [string, LngLat]] : []),
      ...list.map((t): [string, LngLat] => [t.name, [t.lon, t.lat]]),
    ];
    parkPins = spots.map(([name, at]) => {
      const el = document.createElement('div');
      el.className = 'park-pin';
      el.textContent = 'P';
      el.title = `Parking: ${name}`;
      return new maplibregl.Marker({ element: el, opacityWhenCovered: '1' }).setLngLat(at).addTo(map);
    });
  }

  // The path from the car its ClimbingAway page draws, on the map while the page is open.
  function showApproach(path: CragFacts['path']): void {
    geojsonSource(map, 'approach').setData(path ? { type: 'Feature', geometry: path, properties: {} } : EMPTY);
  }

  // Where to leave the car: the crag's own parking, then the trailheads its itineraries start from, else the
  // nearest ones, said as such.
  function parkingBlock(p: Spot, list: readonly Parking[] | undefined, own: LngLat | undefined): string {
    if (!list?.length && !own) return '';
    const rows = (list ?? []).map((t) => {
      const sub = [
        t.starts
          ? `${t.starts} itinerar${t.starts > 1 ? 'ies start' : 'y starts'} here`
          : `${fmtKm(haversine([p.lon, p.lat], [t.lon, t.lat]))} away`,
        t.elevation && fmtM(t.elevation),
        t.elevation && p.elevation && p.elevation - t.elevation >= 50 && `${fmtM(p.elevation - t.elevation)} lower`,
      ];
      return parkingRow(t.name, sub.filter(Boolean).join(' · '), [t.lon, t.lat]);
    });
    if (own)
      rows.unshift(
        parkingRow('The crag’s parking', `${fmtKm(haversine([p.lon, p.lat], own))} away · ClimbingAway`, own, p.name),
      );
    const from = own
      ? 'its own, then trailheads nearby'
      : list?.[0]?.starts
        ? 'where its itineraries start'
        : 'the nearest trailheads, as the crow flies';
    return `<section><h3>Where to park <small>${from}</small></h3>${rows.join('')}
      <button type="button" class="park-show" data-place-action="parking">${ICON.pin}Show them on the map</button></section>`;
  }

  // A hut's own facts, as Camptocamp holds them.
  const WARDEN: Record<string, string | undefined> = {
    always_accessible: 'A room stays open when the warden is away',
    accessible_when_wardened: 'Open only when the warden is in',
    key_needed: 'A key is needed',
    no_warden: 'No warden',
  };
  function hut(live: PlaceLive | undefined): string {
    if (!live) return '';
    const web = /^https?:\/\//.test(live.url ?? '') ? live.url : null;
    const host = web && hostOf(web);
    const rows = [
      live.capacity_staffed && ['Beds, warden in', escapeHtml(live.capacity_staffed)],
      live.capacity && ['Beds, warden away', escapeHtml(live.capacity)],
      live.phone && [
        'Phone',
        `<a href="tel:${escapeHtml(live.phone.replace(/[^+\d]/g, ''))}">${escapeHtml(live.phone.trim())}</a>`,
      ],
      host && ['Website', `<a href="${escapeHtml(web)}" target="_blank" rel="noopener">${escapeHtml(host)}</a>`],
      WARDEN[live.custodianship ?? ''] && ['Access', WARDEN[live.custodianship ?? '']],
    ].filter((row): row is string[] => Boolean(row));
    return keyValues(rows);
  }

  // Can I sleep there, and what must I do: open or not on the night asked (tonight unless another is picked),
  // when it is kept, booking and how, the beds, what to bring, the winter room. What its pages do not say is
  // said as not known, never guessed.
  function stayBox(more: PlaceMore): string {
    const { live, stay, keeping } = more;
    const date = asked ?? new Date();
    const open = openOn(keeping, dayOf(date));
    const on = asked
      ? `on the night of ${date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}`
      : 'tonight';
    const wardened = open !== 'free' && keeping.kind !== 'shelter';
    const verdict: Record<Open, [title: string, text: string]> = {
      kept: [`Open ${on}, with its warden`, 'The warden is in: you get a bed, and most often dinner and breakfast.'],
      room: [
        `Warden away ${on}`,
        'A room stays open while the warden is away: you sleep there on your own, with what you carry.',
      ],
      open: [`Open ${on}`, 'A room stays open all year; whether the warden is in then is not known: call to be sure.'],
      free: [`Open ${on}, no warden`, 'Nobody keeps it: it is open to anyone, first come, first served.'],
      key: [`Locked ${on}`, 'The warden is away, and the key is asked for in the valley: call before you go.'],
      closed: [`Closed ${on}`, 'The warden is away, and no room stays open meanwhile: you cannot sleep there.'],
      unknown: [
        `Not known for ${on}`,
        keeping.season?.length
          ? 'The warden is away then, and its pages do not say whether a room stays open: call the hut.'
          : 'Its pages do not say when it is open: call the hut before you go.',
      ],
    };
    const [title, text] = verdict[open];
    const said = renderText(live?.access_period);
    const season = keeping.season?.length
      ? `<p>Season with a warden: ${escapeHtml(seasonWords(keeping.season))}.</p>${
          said
            ? `<blockquote class="said">${said}</blockquote>`
            : stay
              ? '<p><small>As Skitour’s contributors note it.</small></p>'
              : ''
        }`
      : wardened
        ? `<p>When the warden is in is not known: call the hut.</p>${said ? `<blockquote class="said">${said}</blockquote>` : ''}`
        : '';
    const phone = live?.phone ?? live?.phone_custodian;
    const web = /^https?:\/\//.test(live?.url ?? '') ? (live?.url ?? null) : null;
    const host = web && hostOf(web);
    const platform = host && /(^|\.)ffcam\.fr$|hut-reservation\.org$/.test(host);
    const how = [
      phone && `<a href="tel:${escapeHtml(phone.replace(/[^+\d]/g, ''))}">Call ${escapeHtml(phone.trim())}</a>`,
      host &&
        `<a href="${escapeHtml(web)}" target="_blank" rel="noopener">${platform ? `Book on ${escapeHtml(host)}` : `Website: ${escapeHtml(host)}`}</a>`,
    ].filter(Boolean);
    const book = bookingSaid([live?.access_period, live?.summary, live?.description, stay?.notes, stay?.winter_note]);
    const booking =
      book === 'needed'
        ? 'You must book: its pages say so.'
        : book === 'advised'
          ? 'Booking is advised: its pages say so.'
          : wardened
            ? 'Its pages do not say whether to book: call the hut.'
            : 'Nothing says to book.';
    const staffed = live?.capacity_staffed ?? (wardened ? stay?.beds : null);
    const counted = stay?.winter.find(([item]) => item === 'Places')?.[1];
    const roomBeds = live?.capacity ?? (counted && /^\d+$/.test(counted) ? counted : null);
    const beds = [
      staffed && `${staffed} with the warden in`,
      roomBeds && (wardened ? `${roomBeds} in the room left open` : `${roomBeds}`),
    ].filter(Boolean);
    const gear: [boolean | null | undefined, string][] = [
      [live?.matress_unstaffed, 'mattresses'],
      [live?.blanket_unstaffed, 'blankets'],
      [live?.gas_unstaffed, 'gas'],
      [live?.heating_unstaffed, 'heating'],
    ];
    const has = gear.filter(([v]) => v === true).map(([, w]) => w);
    const lacks = gear.filter(([v]) => v === false).map(([, w]) => w);
    const and = new Intl.ListFormat('en-GB');
    const or = new Intl.ListFormat('en-GB', { type: 'disjunction' });
    const kit = [
      has.length ? `It has ${and.format(has)}.` : '',
      lacks.length ? `It has no ${or.format(lacks)}.` : '',
    ].join(' ');
    const room = keeping.winter_room ?? stay?.winter_room ?? null;
    const winter =
      keeping.kind !== 'hut' || !wardened
        ? null
        : room
          ? `Yes. ${kit}`
          : room === false
            ? 'No: nowhere to sleep while the warden is away.'
            : 'Not known: call the hut.';
    const bring =
      open === 'kept'
        ? 'A sleeping-bag liner, and cash: many huts take no card.'
        : open === 'room' || open === 'free' || open === 'key'
          ? 'A sleeping bag, food, a stove and gas, and a bag to take your rubbish down.'
          : open === 'unknown' || open === 'open'
            ? 'With the warden in, a sleeping-bag liner and cash; without, a sleeping bag, food, a stove and gas.'
            : null;
    const rows = [
      ['Booking', `${booking}${how.length ? `<span class="how">${how.join('')}</span>` : ''}`],
      ['Beds', beds.length ? escapeHtml(beds.join(', ')) : 'Not known.'],
      winter !== null && ['Winter room', escapeHtml(winter)],
      bring && ['What to bring', escapeHtml(bring)],
    ].filter((row): row is string[] => Boolean(row));
    // Swedish writes dates as the date input reads them: 2026-12-02.
    const value = date.toLocaleDateString('sv');
    return `<section class="stay-box" data-open="${open}">
      <h3>Can I sleep here?</h3>
      <p class="stay-verdict"><b>${escapeHtml(title)}</b> ${escapeHtml(text)}</p>
      ${season}
      <label class="night">Another night <input type="date" data-night value="${value}"></label>
      <dl class="stay-rows">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    </section>`;
  }

  // A crag's routes as its Camptocamp page counts and grades them, or where it does not, as the stored crag does
  // (a ClimbingAway crag, or Camptocamp's filled from its ClimbingAway twin). In Haute-Savoie, escalade-74.com
  // has the topo of most crags: linked, never copied, as its terms ask.
  function crag(p: Spot, live: PlaceLive | undefined, own: PlaceDetail['crag'], more: PlaceMore | null): string {
    if (p.kind !== 'climbing_outdoor') return '';
    const { facts, lent } = more?.facts ?? { facts: {}, lent: [] };
    const link = (href: string, text: string): string =>
      `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`;
    const span = (a: string | number | null | undefined, b: string | number | null | undefined): string =>
      a != null && b != null && a !== b ? `${a}–${b}` : String(a ?? b ?? '');
    // Both grades from the same page.
    const liveGrades = live?.climbing_rating_min != null || live?.climbing_rating_max != null;
    const grades = liveGrades
      ? span(live?.climbing_rating_min, live?.climbing_rating_max)
      : span(own?.grade_min, own?.grade_max);
    const routes = live?.routes_quantity ?? own?.routes;
    const filled = (!liveGrades && grades !== '') || (live?.routes_quantity == null && own?.routes != null);
    const height = span(live?.height_min, live?.height_max);
    const median = live?.climbing_rating_median;
    const topo = p.areas?.includes('Haute-Savoie') && `https://www.escalade-74.com/?s=${encodeURIComponent(p.name)}`;
    const books = [
      ...(facts.topos ?? []).map((t) => `${link(t.url, t.title)}${t.by ? ` <small>${escapeHtml(t.by)}</small>` : ''}`),
      ...(topo ? [link(topo, 'escalade-74.com')] : []),
    ];
    // ClimbingAway's page of the crag: its own, or the twin's of a Camptocamp crag. Its photos stay there.
    const page = p.source === 'climbingaway' ? p.url : more?.twin?.url;
    const given = [...(filled && own?.from ? ['routes and grades'] : []), ...[...new Set(lent.map((k) => LENT[k]))]];
    const from = p.source !== 'climbingaway' && given.length && (more?.twin?.url ?? own?.from);
    const rows = [
      routes && ['Routes', escapeHtml(routes)],
      grades && ['Grades', `${escapeHtml(grades)}${median ? ` <small>median ${escapeHtml(median)}</small>` : ''}`],
      height && ['Height', `${escapeHtml(height)} m`],
      live?.orientations?.length && ['Faces', escapeHtml(live.orientations.join(' '))],
      ...factRows(facts)
        .filter(([label]) => !(label === 'Faces' && live?.orientations?.length))
        .map(([label, text]) => [label, escapeHtml(text)]),
      books.length && ['Topo', books.join('<br>')],
      facts.photos && page && ['Photos', link(`${page}#photos`, `${facts.photos} on ClimbingAway`)],
      from && ['From', `${link(from, 'ClimbingAway')} <small>${escapeHtml(given.join(', '))}</small>`],
    ].filter((row): row is string[] => Boolean(row));
    return keyValues(rows);
  }

  // The crags around a crag, as ClimbingAway lists them: how far, how many routes, how hard, which style.
  function nearCrags(list: readonly NearCrag[] | undefined): string {
    if (!list?.length) return '';
    for (const c of list) known.set(ref(c), c);
    const rows = list.map((c) => {
      const grades =
        c.grade_min && c.grade_max && c.grade_min !== c.grade_max
          ? `${c.grade_min}–${c.grade_max}`
          : (c.grade_min ?? c.grade_max);
      const sub = [
        fmtKm(c.metres),
        c.n && `${c.n} routes`,
        grades,
        factRows({ styles: c.styles ?? [] })[0]?.[1],
      ].filter(Boolean);
      return `<button type="button" class="place-hit" data-place-id="${escapeHtml(ref(c))}">${KIND_ICON[c.kind] ?? ICON.pin}
        <span><b>${escapeHtml(c.name)}</b><small>${escapeHtml(sub.join(' · '))}</small></span></button>`;
    });
    return `<section><h3>Crags nearby <small>within 15 km</small></h3><div class="list">${rows.join('')}</div></section>`;
  }

  // What Skitour says of a refuge: on its own page, or beside the Camptocamp hut it is, under its own name so
  // that a pairing gone wrong shows.
  function skitour(stay: Stay | null | undefined, p: Spot): string {
    if (!stay) return '';
    const own = p.source === 'skitour';
    const rows = [
      own && ['Type', escapeHtml(stay.type)],
      stay.beds && ['Beds', String(stay.beds)],
      stay.winter_room && !stay.winter.length && ['Winter room', 'Yes'],
    ].filter((row): row is string[] => Boolean(row));
    const said = (title: string, src: string | null): string => {
      const html = renderText(src);
      return html ? `<h4>${title}</h4>${html}` : '';
    };
    const body = `${keyValues(rows)}
      ${stay.winter.length ? `<h4>Winter room</h4>${keyValues(stay.winter.map(([item, answer]) => [escapeHtml(item), escapeHtml(answer)]))}` : ''}
      ${stay.winter_note ? `<p>${escapeHtml(stay.winter_note)}</p>` : ''}
      ${said('Getting there', stay.access)}
      ${said('Notes', stay.notes)}
      <p class="credit">© <a href="${escapeHtml(stay.url)}" target="_blank" rel="noopener">Skitour</a> contributors · CC BY-SA 4.0</p>`;
    // Beside a Camptocamp hut's page it repeats much: folded under a line saying what it holds.
    return own
      ? `<section class="text"><h3>From Skitour</h3>${body}</section>`
      : `<details class="fold"><summary>What Skitour’s contributors say <small>${escapeHtml(stay.name)}</small></summary><div class="text">${body}</div></details>`;
  }

  function keyValues(rows: string[][]): string {
    return rows.length
      ? `<dl class="kv place-kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`
      : '';
  }

  const doing =
    (c: Chip): ((d: DocCard) => boolean) =>
    (d) =>
      d.activities.some((a) => c.acts.includes(a));

  // One button per activity there are ways for. A tap ticks it alone in the Lines menu (app.ts reads
  // [data-pick]), so the map and this page keep one choice; a second tap ticks them all again.
  function picker(docs: readonly DocCard[]): string {
    const { chips, picked } = activities();
    const counted = chips.map((c): [Chip, number] => [c, docs.filter(doing(c)).length]).filter(([, n]) => n > 0);
    if (!counted.length) return '';
    const buttons = counted.map(([c, n]) => {
      const on = c.id === picked;
      return `<button type="button" class="pill" data-pick="${on ? 'all' : escapeHtml(c.id)}" aria-pressed="${on}"><i class="dot" style="background:${activityColor(c.acts[0])}"></i>${escapeHtml(c.label)} <small>${n}</small></button>`;
    });
    return `<section><h3>What do you want to do here?</h3><div class="place-acts">${buttons.join('')}</div></section>`;
  }

  // Ideas for a day, from the place's own ways only: the others around may start in another valley.
  function ideas(p: Spot, named: readonly DocCard[]): string {
    if (!named.length) return '';
    const { chips, picked } = activities();
    const chip = chips.find((c) => c.id === picked);
    if (!chip) return '<p class="hint">Pick one for ideas of a day from here.</p>';
    const at = `the ${placeKind(p.kind).toLowerCase()}`;
    const label = escapeHtml(chip.label.toLowerCase());
    const mine = named.filter(doing(chip));
    const list = dayIdeas(p.elevation ?? null, mine, wanted().fits);
    const body = list.length
      ? list
          .map(
            (i) =>
              `<div class="idea"><p><b>${IDEA[i.why]}</b> · ${escapeHtml(WHY[i.why](i, at))}</p>${card(i.doc)}</div>`,
          )
          .join('')
      : `<p class="empty">${mine.length ? `No ${label} way from here climbs above ${at}.` : `No ${label} way from here in the catalogue.`}</p>`;
    return `<section class="ideas"><h3>Ideas for a day <small>${label}</small></h3>${body}</section>`;
  }

  // The ways whose top is the place: how people get up to it, the easiest first.
  function waysUpHere(p: Spot, named: readonly DocCard[]): string {
    const up = waysUp(endsHere(p.elevation ?? null, named), wanted().fits).slice(0, 4);
    return up.length
      ? `<section><h3>How to get up here <small>ways that end at ${escapeHtml(`the ${placeKind(p.kind).toLowerCase()}`)}</small></h3><div class="list">${up.map(card).join('')}</div></section>`
      : '';
  }

  // The nearest other places to sleep, for a trip from one to the next.
  function nextStays(p: Spot, list: readonly Place[]): string {
    const rows = list
      .map((n): [Place, number] => [n, haversine([p.lon, p.lat], [n.lon, n.lat])])
      // Within 50 m it is the same house, listed twice (a winter room, a second source).
      .filter(([n, m]) => ref(n) !== ref(p) && m > 50)
      .slice(0, 3)
      .map(([n, m]) => {
        known.set(ref(n), n);
        const climb = p.elevation && n.elevation ? n.elevation - p.elevation : 0;
        const sub = [
          `${fmtKm(m)} away`,
          Math.abs(climb) >= 50 && `${fmtM(Math.abs(climb))} ${climb > 0 ? 'higher' : 'lower'}`,
        ];
        return placeRow(n, sub.filter(Boolean).join(' · '));
      });
    return rows.length
      ? `<section><h3>Other places to sleep nearby <small>as the crow flies</small></h3>${rows.join('')}</section>`
      : '';
  }

  // Photos others took around a place to sleep with few of its own. Commons' first, those within 1 km whose
  // title names the place: the others nearby are as often a beetle or a flower. Then Camptocamp's, kept within
  // 200 m, since further out they show the climbs above it.
  async function aroundPhotos(p: Spot, own: readonly HeroImage[]): Promise<HeroImage[]> {
    const [commons, c2c] = await Promise.all([
      photosNear(p.lat, p.lon, 1000)
        .then(commonsPhotos)
        .catch(() => []),
      api<{ features: { geometry: { coordinates: LngLat }; properties: Photo }[] }>('/api/photos', {
        bbox: boxAround(p, 0.2),
      })
        .then((r) => r.features)
        .catch(() => []),
    ]);
    const fromCommons = commons
      .filter((c) => /\.jpe?g$/i.test(c.title) && namesPlace(c.title, p.name)) // drawings and maps are PNG or SVG
      .map((c): HeroImage => ({
        title: c.name,
        large: c.src,
        thumb: c.src.replace('/960px-', '/120px-'),
        credit: `Around here · ${c.credit}`,
        url: `https://commons.wikimedia.org/wiki/${encodeURIComponent(c.title)}`,
      }));
    const fromC2c = c2c
      .map((f): [number, Photo] => [haversine([p.lon, p.lat], f.geometry.coordinates), f.properties])
      .filter(([m]) => m <= 200)
      .sort(([a], [b]) => a - b)
      .map(([, ph]): HeroImage => ({
        title: ph.title,
        large: ph.large,
        thumb: ph.thumb,
        credit: 'Around here · Camptocamp',
        url: ph.url,
        date: ph.date,
      }));
    const seen = new Set(own.map((im) => im.large));
    return [...fromCommons, ...fromC2c].filter((im) => !seen.has(im.large)).slice(0, 8 - own.length);
  }

  // Three days of forecast at the place's own altitude, the one the safety brief reads (Open-Meteo: a weather
  // model, not a forecaster).
  function weather(days: Day[] | null | undefined, p: Spot): string {
    if (!days?.length) return '';
    const n = (v: number | null): number | string => (v !== null && Number.isFinite(v) ? Math.round(v) : '–');
    const upper = (s: string): string => s.replace(/^on /, '').replace(/^./, (c) => c.toUpperCase());
    return `<section><h3>Weather${p.elevation ? ` at ${fmtM(p.elevation)}` : ''}</h3><div class="place-days">${days
      .map(
        (d) => `<div>
        <b>${escapeHtml(upper(d.name))}</b><span>${escapeHtml(upper(d.sky))}</span>
        <span>${n(d.tmin)}° to ${n(d.tmax)}°</span>
        <span>${d.snow >= 0.5 ? `${n(d.snow)} cm of snow` : 'No snow'}</span>
        <span>Gusts ${n(d.gust)} km/h</span>
        <span>0° up to ${d.zero !== null && Number.isFinite(d.zero) ? fmtM(Math.round(d.zero / 50) * 50) : '–'}</span>
      </div>`,
      )
      .join('')}</div>
      <p class="credit">Weather model by <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0). Mountain weather turns faster than a model: read the local bulletin.</p></section>`;
  }

  // The itineraries of a place as the ways up it: the activities chosen in Explore first, each with those within
  // the filters before the others, the easiest first. Gives the HTML, and the ways the map should light.
  function ways(title: string, docs: DocCard[]): [html: string, lit: DocCard[]] {
    if (!docs.length) return ['', []];
    const { acts, fits } = wanted();
    const groups = (list: DocCard[]): [string, DocCard[]][] => {
      const by = new Map<string, DocCard[]>();
      for (const d of list) {
        const a = d.activities[0] ?? '';
        by.set(a, [...(by.get(a) ?? []), d]);
      }
      return [...by].sort(([a, x], [b, y]) => rank(a) - rank(b) || y.length - x.length);
    };
    const rank = (a: string): number => (acts.includes(a) ? acts.indexOf(a) : acts.length);
    const block = (list: DocCard[]): string => {
      const sorted = waysUp(list, fits);
      const within = sorted.filter(fits);
      const beyond = sorted.filter((d) => !fits(d));
      return `${folded(within)}${
        beyond.length
          ? `<details class="beyond"><summary>${within.length ? 'Beyond your filters' : 'None within your filters, see the others'} <small>${beyond.length}</small></summary>${beyond.map(card).join('')}</details>`
          : ''
      }`;
    };
    const list = (gs: [string, DocCard[]][]): string =>
      gs.map(([a, ds]) => `<h4>${escapeHtml(activityLabel(a))} <small>${ds.length}</small></h4>${block(ds)}`).join('');
    const mine = docs.filter((d) => d.activities.some((a) => acts.includes(a)));
    const other = docs.filter((d) => !mine.includes(d));
    const html = `<section class="ways"><h3>${title}</h3>
      ${mine.length ? list(groups(mine)) : '<p class="empty">None for the activity chosen.</p>'}
      ${other.length ? `<details class="other-ways"${mine.length ? '' : ' open'}><summary>Other activities <small>${other.length}</small></summary>${list(groups(other))}</details>` : ''}
    </section>`;
    return [html, mine.filter(fits)];
  }

  // The place in plain words: what it is and how high, how many ways up it and for which activities, where to
  // leave the car; then the easiest way up.
  function lead(p: Spot, more: PlaceMore): string {
    const kind = placeKind(p.kind).toLowerCase();
    const name = escapeHtml(p.name);
    const where = p.areas?.[0];
    const what =
      p.elevation && where
        ? `${name} is a ${kind} at ${fmtM(p.elevation)}, in ${escapeHtml(where)}.`
        : p.elevation
          ? `${name} is a ${kind} at ${fmtM(p.elevation)}.`
          : where
            ? `${name} is a ${kind} in ${escapeHtml(where)}.`
            : '';
    const counts = new Map<string, number>();
    for (const d of more.named) counts.set(d.activities[0] ?? '', (counts.get(d.activities[0] ?? '') ?? 0) + 1);
    const each = [...counts]
      .sort(([, a], [, b]) => b - a)
      .map(([a, n]) => `${n} for ${escapeHtml(activityLabel(a).toLowerCase())}`);
    const n = more.named.length;
    const up = p.kind === 'summit' ? 'up it' : p.kind === 'access' ? 'from here' : 'to it';
    const many =
      n === 0
        ? `No way ${up} is in the catalogue yet: the itineraries nearby are below.`
        : counts.size === 1
          ? `The catalogue has ${n === 1 ? `one way ${up}` : `${n} ways ${up}`}, ${each[0]}.`
          : `The catalogue has ${n} ways ${up}: ${new Intl.ListFormat('en-GB').format(each)}.`;
    const park = more.parking[0];
    const lower = park?.elevation && p.elevation ? p.elevation - park.elevation : 0;
    const parking = !park
      ? ''
      : park.starts
        ? lower >= 50
          ? `Most of them start from ${escapeHtml(park.name)}, ${fmtM(lower)} lower, where you can park.`
          : `Most of them start from ${escapeHtml(park.name)}, where you can park.`
        : `The nearest car park is ${escapeHtml(park.name)}, ${fmtKm(haversine([p.lon, p.lat], [park.lon, park.lat]))} away as the crow flies.`;
    const [easy] = waysUp(more.named, wanted().fits);
    return `<p class="place-lead">${[what, many, parking].filter(Boolean).join(' ')}</p>
      ${easy && n > 1 ? `<section><h3>The easiest way ${up}</h3>${card(easy)}</section>` : ''}`;
  }

  // The short facts to keep in sight beside the page: its height, and for a place to sleep its beds.
  function glance(p: Spot, more: PlaceMore | null): string {
    const live = more?.live;
    const beds = live?.capacity_staffed ?? more?.stay?.beds;
    const rows = [
      p.elevation && ['Altitude', fmtM(p.elevation)],
      live?.prominence && ['Above its highest pass', fmtM(live.prominence)],
      more?.named.length && [STAY.test(p.kind) ? 'Ways from here' : 'Ways up', String(more.named.length)],
      STAY.test(p.kind) && beds && ['Beds', String(beds)],
    ].filter((row): row is string[] => Boolean(row));
    return keyValues(rows);
  }

  // Cards past the first few wait behind a "Show more", so a long list does not bury what comes after it.
  function folded(docs: readonly DocCard[], first = 3): string {
    const rest = docs.slice(first);
    return `${docs.slice(0, first).map(card).join('')}${
      rest.length
        ? `<details class="rest"><summary>${rest.length === 1 ? 'Show one more' : `Show ${rest.length} more`}</summary>${rest.map(card).join('')}</details>`
        : ''
    }`;
  }

  /** `more`: null while it loads. */
  function render(p: Spot, more: PlaceMore | null): void {
    const other = p.names.filter((n) => n !== p.name);
    const live = more?.live;
    const section = (title: string, docs: DocCard[]): string =>
      docs.length ? `<section><h3>${title}</h3><div class="list">${folded(docs)}</div></section>` : '';
    const text = (title: string, src: string | null | undefined): string => {
      const html = renderText(src);
      return html ? `<section class="text"><h3>${title}</h3>${html}</section>` : '';
    };
    // A long text folds after its heading, which stays in sight.
    const about = (title: string, src: string | null | undefined): string => {
      const html = renderText(src);
      if (!html) return '';
      return (src ?? '').length < 700
        ? `<section class="text"><h3>${title}</h3>${html}</section>`
        : `<section class="text"><h3>${title}</h3><details class="read-more"><summary>Read it all</summary>${html}</details></section>`;
    };
    topos = more?.topos ?? [];
    const stay = STAY.test(p.kind);
    const from = p.kind === 'access' || stay;
    const named = more?.named ?? [];
    const [wayHtml, lit] = more
      ? ways(
          named.length
            ? `Ways ${from ? 'from' : p.kind === 'summit' ? 'up' : 'to'} ${escapeHtml(p.name)}`
            : 'Itineraries nearby',
          named.length ? named : more.around,
        )
      : ['', []];
    // A place to sleep answers first what people ask of one: can I sleep there and what must I do, then how to get
    // up to it and what to do from there.
    const night =
      stay && more
        ? `${stayBox(more)}${waysUpHere(p, named)}
      ${picker(named.length ? named : more.around)}${ideas(p, named)}`
        : '';
    gallery = [...(live?.images ?? []), ...(more?.photos ?? [])];
    const main = `
      ${heroPhotos(gallery)}
      <header class="detail-head">
        <p class="eyebrow" style="color:var(--accent)">${escapeHtml(placeKind(p.kind))}</p>
        <h2 tabindex="-1">${escapeHtml(p.name)}</h2>
        ${other.length ? `<p class="place-names">${escapeHtml(other.join(' · '))}</p>` : ''}
        <p class="sub">${escapeHtml((p.areas ?? []).join(' · '))}</p>
        <div class="facts big">${p.elevation ? `<span>▲ ${fmtM(p.elevation)}</span>` : ''}${named.length ? `<span>${named.length} itinerar${named.length > 1 ? 'ies' : 'y'}</span>` : ''}</div>
      </header>
      <div class="actions">
        <button type="button" class="action" data-place-action="fly">${ICON.locate}<span>Go there</span></button>
        <button type="button" class="action" data-place-action="plan">${ICON.plan}<span>Plan a route</span></button>
        <button type="button" class="action" data-place-action="share">${ICON.share}<span>Share</span></button>
        ${p.url ? `<a class="action" href="${escapeHtml(p.url)}" target="_blank" rel="noopener">${ICON.external}<span>${SOURCE_NAME[p.source] ?? 'Camptocamp'}</span></a>` : ''}
      </div>
      ${more ? '' : '<div class="skeleton"></div><div class="skeleton short"></div>'}
      ${stay ? night : more && p.kind !== 'climbing_outdoor' && p.source !== 'at' ? lead(p, more) : ''}
      ${crag(p, live, more?.crag, more)}
      ${topos.length ? `<section><h3>Photos with the lines drawn</h3><div class="thumbs topos">${topos.map((t, i) => `<button type="button" data-topo="${i}" aria-label="${escapeHtml(t.title || `Topo ${i + 1}`)}"><img src="${escapeHtml(t.thumb)}" alt="" loading="lazy"></button>`).join('')}</div></section>` : ''}
      ${wayHtml}
      ${more ? section('Latest trip reports nearby', more.outings) : ''}
      ${about('About it', live?.summary ?? live?.description)}
      ${live?.summary ? about('More', live.description) : ''}
      ${more?.stay ? skitour(more.stay, p) : ''}
      ${named.length && more?.around.length ? `<section><h3>Other itineraries nearby</h3><details class="rest"><summary>Show ${more.around.length}</summary><div class="list">${more.around.map(card).join('')}</div></details></section>` : ''}
      ${more && !named.length && !more.around.length ? '<p class="empty">No itinerary in the catalogue around here yet.</p>' : ''}
      ${p.source === 'c2c' && p.url ? `<p class="credit">© Camptocamp contributors · <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">CC BY SA 3.0</a></p>` : ''}
      ${p.source === 'climbingaway' && p.url ? `<p class="credit">Crag from <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">ClimbingAway</a></p>` : ''}`;
    const side = `
      ${glance(p, more)}
      ${weather(more?.days, p)}
      ${tools.html(p)}
      ${p.kind === 'access' ? parkingRow('Open in', '', [p.lon, p.lat], p.name) : ''}
      ${parkingBlock(p, more?.parking, more?.facts.facts.parking)}
      ${text('Getting there', live?.access)}
      ${stay ? '' : `${hut(live)}${text('Open', live?.access_period)}`}
      ${nearCrags(more?.cragsNear)}
      ${stay && more ? nextStays(p, more.next) : ''}`;
    $('#place').innerHTML = `<div class="page-main">${main}</div><aside class="page-side">${side}</aside>`;
    focusHeading($('#place'));
    if (more) spotlight(lit);
  }

  // Everything the page shows beyond the index's own line: what Camptocamp says of the place and the
  // itineraries it links to it, the best itineraries and the latest outings around, the forecast.
  async function lists(p: Spot): Promise<PlaceMore> {
    const box = (km: number): string => boxAround(p, km);
    const quiet = <T>(promise: T | Promise<T>, fallback: T): Promise<T | Awaited<T>> =>
      Promise.resolve(promise).catch(() => fallback);
    // From a hut the day often ends on a summit further out than from a summit's foot.
    const near = (src: string): Promise<DocCard[]> =>
      quiet(api<DocCard[]>('/api/search', { bbox: box(STAY.test(p.kind) ? 4 : 2), kind: 'route', src, limit: 12 }), []);
    const [full, c2cAround, skitourAround, outings, days, pictures, next] = await Promise.all([
      quiet<
        Pick<
          PlaceDetail,
          | 'live'
          | 'linked'
          | 'stay'
          | 'parking'
          | 'crag'
          | 'facts'
          | 'twin'
          | 'crags_near'
          | 'warden'
          | 'season'
          | 'winter_room'
        >
      >(p.source === 'at' ? {} : api<PlaceDetail>(`/api/place/${ref(p)}`), {}),
      near('c2c'),
      near('skitour'),
      quiet(api<DocCard[]>('/api/search', { bbox: box(3), kind: 'outing', sort: 'date', limit: 6 }), []),
      quiet<Day[] | null>(
        forecast(p.lat, p.lon, p.elevation ?? null).then((w) => w.days),
        null,
      ),
      quiet(api<{ features: { properties: Photo }[] }>('/api/photos', { bbox: box(2), cat: 'topo' }), { features: [] }),
      STAY.test(p.kind)
        ? quiet(api<Place[]>('/api/stays/near', { lon: p.lon.toFixed(5), lat: p.lat.toFixed(5), limit: 4 }), [])
        : [],
    ]);
    const named = full.linked ?? [];
    // By source too: a Skitour itinerary may carry the number of a Camptocamp one.
    const key = (d: DocCard): string => `${d.source}/${d.id}`;
    const linked = new Set(named.map(key));
    const unlinked = (docs: DocCard[]): DocCard[] => docs.filter((d) => !linked.has(key(d)));
    const custody = full.live?.custodianship;
    return {
      live: full.live,
      stay: full.stay,
      crag: full.crag,
      facts: lend(full.facts, full.twin?.facts),
      twin: full.twin ? { name: full.twin.name, url: full.twin.url } : null,
      cragsNear: full.crags_near ?? [],
      named,
      // Each source's best in turn: Skitour's topos rank below Camptocamp's best-written routes and would never
      // make a list of the best of both.
      around: inTurn(unlinked(c2cAround), unlinked(skitourAround)).slice(0, 12),
      outings,
      days,
      topos: pictures.features.map((f) => f.properties),
      parking: full.parking ?? [],
      photos: [],
      next,
      keeping: {
        kind: p.kind,
        warden: full.warden ?? null,
        season: full.live?.season.length ? full.live.season : (full.season ?? null),
        winter_room:
          custody === 'always_accessible' ? true : custody === 'accessible_when_wardened' ? false : full.winter_room,
      },
    };
  }

  // The last places opened, newest first, kept on this device: what the search box offers before a letter is typed.
  const RECENT = 'versant.places';
  const recent = (): Place[] => readStored<Place[]>(RECENT, []).filter((p) => p?.name && Number.isFinite(p.lon));
  function remember(p: Spot): void {
    if (p.source !== 'at') writeStored(RECENT, [p, ...recent().filter((r) => ref(r) !== ref(p))].slice(0, 6));
  }
  /** Fills the result list with the recent places; false when there are none. */
  function showRecent(): boolean {
    const list = recent();
    if (!list.length) return false;
    for (const p of list) known.set(ref(p), p);
    const box = $('#search-results');
    delete box.dataset.q;
    box.innerHTML = `<h3>Recent</h3>${list.map(row).join('')}`;
    asOptions(box);
    return true;
  }

  // A summit's name on the map is a way in too: its page when the index has it, a plain one otherwise.
  map.on('click', (e) => {
    if (
      e.defaultPrevented ||
      !['explore', 'search', 'detail', 'place'].includes(document.body.dataset.view ?? '') ||
      !map.getLayer('peak-labels') ||
      onCrag(map, e.point)
    )
      return;
    const f = map.queryRenderedFeatures(tapBox(e.point, 7), { layers: ['peak-labels', 'peak-dots'] })[0];
    if (!f || f.geometry.type !== 'Point') return;
    const [lon, lat] = f.geometry.coordinates;
    if (lon === undefined || lat === undefined) return;
    e.preventDefault();
    const name = String(f.properties['name:latin'] ?? f.properties.name ?? 'Summit');
    const ele = Number(f.properties.ele);
    const plain: Place = {
      source: 'at',
      id: 0,
      kind: 'summit',
      name,
      names: [],
      elevation: Number.isFinite(ele) ? ele : null,
      lon,
      lat,
      areas: [],
      routes: 0,
      url: null,
    };
    void findPlaces({ lon, lat, limit: 4 })
      .catch((): Place[] => [])
      .then((near) => {
        // The index's own summit when one stands there (within 250 m), whatever language the map wrote it in.
        const hit = near.find((p) => p.kind === 'summit' && haversine([p.lon, p.lat], [lon, lat]) < 250);
        void open(hit ?? plain);
      });
  });

  // A right click on the map, or a long press on a phone, opens a page for that very spot: its sun, its
  // coordinates, the bearing from it. MapLibre gives both as `contextmenu`, and not for a right drag that turns.
  map.on('contextmenu', ({ lngLat }) => {
    if (['explore', 'search', 'detail', 'place'].includes(document.body.dataset.view ?? ''))
      void open(pointAt(lngLat.lat, lngLat.lng), { fly: false });
  });

  async function open(link: Spot | PlaceLink, { fly = true }: { fly?: boolean } = {}): Promise<void> {
    // From a shared link only the reference is known: the index has the rest.
    const p: Spot | undefined = link.name ? link : (await findPlaces({ id: ref(link) }).catch(() => []))[0];
    if (!p) return toast('This place is no longer in the index.');
    remember(p);
    selected = p;
    shown = null;
    tools.open(p);
    navigate('place');
    setUrlParams({ doc: null, place: p.source === 'at' ? null : ref(p) });
    render(p, null);
    showPin(p);
    showParking([]);
    showApproach(undefined);
    if (fly) flyTo(p);
    const l = await lists(p);
    if (selected !== p) return;
    shown = l;
    render(p, l);
    showParking(l.parking, l.facts.facts.parking);
    showApproach(l.facts.facts.path);
    const own = l.live?.images ?? [];
    if (!STAY.test(p.kind) || own.length >= 3) return;
    l.photos = await aroundPhotos(p, own);
    if (selected === p && l.photos.length) render(p, l);
  }

  function close(): void {
    if (!selected) return;
    selected = null;
    shown = null;
    tools.close();
    spotlight(null);
    pin?.remove();
    pin = null;
    showParking([]);
    showApproach(undefined);
    setUrlParams({ place: null });
  }

  document.addEventListener('change', (e) => {
    const input = (e.target as Element).closest<HTMLInputElement>('#place [data-night]');
    if (!input || !shown) return;
    // At noon: the date alone is midnight UTC, the evening before west of Greenwich.
    const at = input.value ? new Date(`${input.value}T12:00`) : null;
    asked = at && at.toDateString() !== new Date().toDateString() ? at : null;
    $('#place .stay-box').outerHTML = stayBox(shown);
    $<HTMLInputElement>('#place [data-night]').focus();
  });

  document.addEventListener('click', (e) => {
    const hit = known.get(closest(e, '[data-place-id]')?.dataset.placeId ?? '');
    if (hit) return open(hit);
    const topo = closest(e, '#place [data-topo]')?.dataset.topo;
    if (topo) return showPhotos(topos, Number(topo));
    if (closest(e, '#place [data-zoom]')) return showPhotos(gallery, heroIndex($('#place'), gallery));
    const thumb = closest(e, '#place [data-large]');
    if (thumb?.dataset.large) {
      $<HTMLImageElement>('#place .hero img').src = thumb.dataset.large;
      const credit = $('#place .hero').querySelector('figcaption');
      if (credit) credit.innerHTML = thumb.dataset.caption ?? '';
      return;
    }
    const action = closest(e, '[data-place-action]')?.dataset.placeAction;
    if (!action || !selected) return;
    if (action === 'fly') flyTo(selected);
    else if (action === 'parking') {
      // The summit and where to leave the car in one view, with the path between, the camera kept as it is turned.
      const at: LngLat = [selected.lon, selected.lat];
      const spots: LngLat[] = [
        ...(shown?.parking ?? []).map((t): LngLat => [t.lon, t.lat]),
        ...(shown?.facts.facts.parking ? [shown.facts.facts.parking] : []),
        ...(shown?.facts.facts.path?.coordinates ?? []),
      ];
      const b = spots.reduce((acc, s) => acc.extend(s), new maplibregl.LngLatBounds(at, at));
      map.fitBounds(b, {
        padding: fitPadding(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
        maxZoom: 14,
        essential: true,
      });
    } else if (action === 'plan') {
      const p = selected;
      navigate('plan');
      planTo(p);
    } else if (action === 'share') share(selected.name, shareable());
  });

  return { search, row, open, close, showRecent, refresh: () => selected && shown && render(selected, shown) };
}
