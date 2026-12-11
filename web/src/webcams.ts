// Webcams beside the photos: what the mountain looks like now. The server gathers foto-webcam.eu's cameras,
// Windy's and the webcam pages OpenStreetMap links (server/src/webcams.rs); each source's terms decide whether
// the app shows the image or only links the page, and every image opens its camera's page.
import { api } from './sites/versant.ts';
import { aspectLabel, bearing, haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import { compass } from './wind.ts';
import { escapeHtml, fmtDate, fmtKm, fmtM, ICON } from './ui.ts';
import type { HeroImage } from './ui.ts';
import type { Photo } from './photos.ts';

/** A webcam as /api/webcams describes it (`Webcam` in webcams.rs). */
export interface Webcam {
  source: 'foto-webcam' | 'windy' | 'osm';
  id: string;
  name: string;
  lon: number;
  lat: number;
  ele: number | null;
  /** Which way it looks, degrees from north, and how wide it sees, in degrees. */
  dir: number | null;
  fov: number | null;
  /** Its latest image; null when its source lets the app link the page only. */
  image: string | null;
  /** When that image was taken (ISO). */
  time: string | null;
  /** Its own page: every image of it links there, as the sources ask. */
  url: string;
}

const SOURCE: Record<Webcam['source'], string> = {
  'foto-webcam': 'foto-webcam.eu',
  windy: 'Windy',
  osm: 'OpenStreetMap',
};

/** How old a picture is: "il y a 8 min", "il y a 3 h", "il y a 2 jours". */
export function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (min < 1) return 'à l’instant';
  if (min < 60) return `il y a ${min} min`;
  if (min < 48 * 60) return `il y a ${Math.round(min / 60)} h`;
  return `il y a ${Math.round(min / 1440)} jours`;
}

/** Whether a camera's picture still tells the weather: taken in the last three hours. */
export const fresh = (c: Pick<Webcam, 'time'>, now: number): boolean =>
  !!c.time && now - Date.parse(c.time) < 3 * 3600_000;

/** Whether a camera looks toward a point: within its field of view (60° when unknown), with 10° to spare. Null
 *  when nobody recorded which way it looks. */
export function looksAt(c: Pick<Webcam, 'lon' | 'lat' | 'dir' | 'fov'>, at: LngLat): boolean | null {
  if (c.dir === null) return null;
  const off = Math.abs(((bearing([c.lon, c.lat], at) - c.dir + 540) % 360) - 180);
  return off <= (c.fov ?? 60) / 2 + 10;
}

/** The cameras worth a look for a place: within `km`, the nearest first, one looking away counting as three times
 *  as far and one more than 1,200 m below it as 5 km further, since from the valley the top is often in cloud or
 *  out of frame. One whose page alone is linked counts as 5 km further too: a picture in the row tells more. */
export function nearest(
  cams: readonly Webcam[],
  at: LngLat,
  ele: number | null,
  { km = 10, max = 4 }: { km?: number; max?: number } = {},
): Webcam[] {
  return cams
    .map((c): [number, Webcam] => {
      const d = haversine([c.lon, c.lat], at) / 1000;
      const away = d > 1 && looksAt(c, at) === false;
      const below = ele !== null && c.ele !== null && ele - c.ele > 1200;
      return [d > km ? Infinity : d * (away ? 3 : 1) + (below ? 5 : 0) + (c.image ? 0 : 5), c];
    })
    .filter(([score]) => score < Infinity)
    .sort(([a], [b]) => a - b)
    .slice(0, max)
    .map(([, c]) => c);
}

const host = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** What a camera's card says under its name: how old the picture is (or the site its page is on), its altitude,
 *  which way it looks. */
export function camFacts(c: Webcam, now: number): string {
  return [
    c.image ? (c.time ? ago(c.time, now) : null) : `page sur ${host(c.url)}`,
    c.ele ? fmtM(c.ele) : null,
    // The map hands back a feature's properties without its nulls.
    typeof c.dir === 'number' ? `vue vers ${aspectLabel(compass(c.dir))}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The credit each source asks for, beside its pictures: foto-webcam.eu named and linked, Windy's own sentence
 *  with its two links, OpenStreetMap's contributors. */
export function camCredits(cams: readonly Webcam[]): string {
  const has = new Set(cams.map((c) => c.source));
  return [
    has.has('foto-webcam') &&
      'Webcam <a href="https://www.foto-webcam.eu/" target="_blank" rel="noopener">www.foto-webcam.eu</a>',
    has.has('windy') &&
      'Webcams provided by <a href="https://www.windy.com/" target="_blank" rel="noopener">windy.com</a> (<a href="https://www.windy.com/webcams/add" target="_blank" rel="noopener">add a webcam</a>)',
    has.has('osm') &&
      'Liens de webcams © contributeurs <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A camera full size: its image linked to its page, or, for a source that lets the app link only, the way to it. */
export function camFigure(c: Webcam, now: number): string {
  const facts = camFacts(c, now);
  const picture = c.image
    ? `<a href="${escapeHtml(c.url)}" target="_blank" rel="noopener"><img src="${escapeHtml(c.image)}" alt="${escapeHtml(c.name)}"></a>`
    : `<a class="cam-link" href="${escapeHtml(c.url)}" target="_blank" rel="noopener">${ICON.camera}<span>Voir l’image sur le site de la webcam</span>${ICON.external}</a>`;
  return `<figure>${picture}
    <figcaption><b>${escapeHtml(c.name)}</b>${facts ? `<span>${escapeHtml(facts)}</span>` : ''}<span>${camCredits([c])}</span></figcaption>
  </figure>`;
}

/** The nearest webcams and the latest Camptocamp photos around a place, for its "En ce moment" strip. */
export interface Now {
  cams: Webcam[];
  photos: HeroImage[];
}

const box = ([lon, lat]: LngLat, km: number): string => {
  const dLat = km / 111;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(5)).join(',');
};

/** What the strip shows around a point: webcams within 10 km, Camptocamp's latest photos within 2 km. */
export async function nowAround(at: LngLat, ele: number | null): Promise<Now> {
  const [cams, photos] = await Promise.all([
    api<{ features: { properties: Webcam }[] }>('/api/webcams', { bbox: box(at, 10) })
      .then((r) =>
        nearest(
          r.features.map((f) => f.properties),
          at,
          ele,
        ),
      )
      .catch(() => []),
    api<{ features: { properties: Photo }[] }>('/api/photos', { bbox: box(at, 2) })
      .then((r) =>
        r.features
          .map((f) => f.properties)
          .filter((p) => p.date)
          .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
          .slice(0, 4)
          .map((p): HeroImage => ({ ...p, credit: 'Camptocamp' })),
      )
      .catch(() => []),
  ]);
  return { cams, photos };
}

/** One light row: the webcams first (each opens its own page), then the latest photos ([data-now] = index in
 *  `photos`, for the page to open full screen). Empty when there is neither. */
export function nowStrip(now: Now | null | undefined, at: LngLat, nowMs = Date.now()): string {
  if (!now || (!now.cams.length && !now.photos.length)) return '';
  const cams = now.cams.map((c) => {
    const km = fmtKm(haversine([c.lon, c.lat], at));
    const sub = c.image ? (c.time ? ago(c.time, nowMs) : SOURCE[c.source]) : host(c.url);
    return c.image
      ? `<a class="now-item" href="${escapeHtml(c.url)}" target="_blank" rel="noopener" title="${escapeHtml(c.name)}"><img src="${escapeHtml(c.image)}" alt="" loading="lazy"><span>${ICON.camera}${escapeHtml(sub)} · ${km}</span></a>`
      : `<a class="now-item link" href="${escapeHtml(c.url)}" target="_blank" rel="noopener" title="${escapeHtml(c.name)}">${ICON.camera}<b>${escapeHtml(c.name)}</b><span>${escapeHtml(sub)} · ${km}</span></a>`;
  });
  const photos = now.photos.map(
    (p, i) =>
      `<button type="button" class="now-item" data-now="${i}" title="${escapeHtml(p.title ?? 'Photo')}"><img src="${escapeHtml(p.thumb)}" alt="" loading="lazy"><span>${escapeHtml(p.date ? fmtDate(p.date.slice(0, 10), { year: 'always' }) : 'Photo')}</span></button>`,
  );
  const credits = [camCredits(now.cams), now.photos.length ? 'Photos © contributeurs Camptocamp' : '']
    .filter(Boolean)
    .join(' · ');
  return `<section class="now"><h3>En ce moment <small>webcams et dernières photos</small></h3>
    <div class="now-row">${[...cams, ...photos].join('')}</div>
    <p class="credit">${credits}</p></section>`;
}
