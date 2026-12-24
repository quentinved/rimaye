// Small DOM, formatting and text helpers shared by the views.
import { routeOfPath } from './address.ts';
import { mapLinks } from './geo.ts';
import type { LiveImage } from './types.ts';
import { distance, height, unitsFor, useUnits } from './units.ts';
import type { Units } from './units.ts';

// The page's own markup is the contract: a selector that matches nothing is a bug in the page, so `$`
// promises an element. Say which kind when you need more than an HTMLElement: $<HTMLInputElement>('#q').
export const $ = <E extends Element = HTMLElement>(sel: string, root: ParentNode = document): E =>
  root.querySelector<E>(sel)!;
export const $$ = <E extends Element = HTMLElement>(sel: string, root: ParentNode = document): E[] => [
  ...root.querySelectorAll<E>(sel),
];

/** The nearest element matching `sel` from where an event happened (itself or an ancestor), if any:
 *  what a listener on a container uses to find which of its buttons was pressed. */
export const closest = <E extends Element = HTMLElement>(event: Event, sel: string): E | null =>
  event.target instanceof Element ? event.target.closest<E>(sel) : null;

const HTML_ENTITIES: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' };
/** Text safe to put in HTML; null and undefined give ''. */
export const escapeHtml = (s: unknown): string => String(s ?? '').replace(/[<>&"']/g, (c) => HTML_ENTITIES[c]!);

/** What localStorage holds under `key`; `fallback` when there is nothing, nothing that reads as JSON, or the
 *  browser blocks site data. Where text is expected (a string fallback), text kept as it is reads as itself. */
export function readStored<T>(key: string, fallback: T): T {
  let text: string | null = null;
  try {
    text = localStorage.getItem(key);
    return (JSON.parse(text ?? 'null') as T | null) ?? fallback;
  } catch {
    return typeof fallback === 'string' && text !== null ? (text as T) : fallback;
  }
}

/** Keeps `value` under `key` in localStorage (null: nothing); false when the browser refuses (storage full or
 *  blocked). */
export function writeStored(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const UNITS = 'versant.units';
/** Writes the page in the units the visitor chose here, otherwise in those of their browser's language. */
export function loadUnits(): void {
  const kept = readStored<string>(UNITS, '');
  useUnits(kept === 'metric' || kept === 'imperial' ? kept : unitsFor(navigator.language));
}
/** Keeps the visitor's units and draws the page again in them. */
// shortcut: a reload redraws every number at once but reloads the 3D map too, a 'units' event each view redraws on
// if people switch often.
export function chooseUnits(u: Units): void {
  writeStored(UNITS, u);
  location.reload();
}

/** Where the panel is a bottom sheet (style.css): a narrow window held upright. A phone turned sideways is too
 *  short for one and keeps the side panel. */
export const SHEET = '(max-width: 760px) and (min-height: 501px), (max-width: 760px) and (orientation: portrait)';
/** True while the sidebar is a bottom sheet. */
export const onPhone = (): boolean => matchMedia(SHEET).matches;

/** How much of the screen the bottom sheet takes from its foot, in pixels: folded, half open, at its tallest, and
 *  where it is or is going to. style.css sets them as typed lengths, so the browser hands them over worked out. */
export function sheetHeights(): { peek: number; half: number; full: number; now: number } {
  const css = getComputedStyle(document.body);
  const px = (name: string, otherwise: number): number => {
    const v = css.getPropertyValue(name).trim();
    return v.endsWith('px') ? parseFloat(v) : otherwise;
  };
  const half = px('--sheet-half', window.innerHeight / 2);
  return {
    peek: px('--sheet-peek', 104),
    half,
    full: px('--sheet-full', window.innerHeight - 60),
    now: px('--sheet-h', half),
  };
}

/** The box around a click on the map that counts as on a feature: an exact point finds nothing on 3D terrain, and
 *  a fingertip covers about twice what a mouse pointer does. */
export function tapBox({ x, y }: { x: number; y: number }, r: number): [[number, number], [number, number]] {
  const reach = matchMedia('(pointer: coarse)').matches ? r * 2 : r;
  return [
    [x - reach, y - reach],
    [x + reach, y + reach],
  ];
}

/** Pixels of the map the panels cover on each side: what a line is fitted clear of. */
export interface FitPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
export function fitPadding(): FitPadding {
  if (onPhone()) {
    // Under the search and Explore's filters, over the sheet and the profile above it, clear of the buttons on
    // the right.
    const top = Math.round($('.overlays').getBoundingClientRect().top) + 16;
    const cover = sheetHeights().now + (document.body.classList.contains('has-profile') ? 148 : 0) + 16;
    return { top, bottom: Math.round(Math.min(cover, window.innerHeight - top - 120)), left: 30, right: 64 };
  }
  // Its width, not where it is on screen: a panel brought back is still sliding in when a page frames its line.
  const side = document.body.classList.contains('side-closed') ? 0 : $('#sidebar').offsetWidth;
  return {
    top: 80,
    bottom: document.body.classList.contains('has-profile') ? 230 : 80,
    // The panel can be dragged wider, or fill the window to read: past half of it, the line is framed for when it shrinks.
    left: Math.round(Math.min(side, window.innerWidth / 2)) + 44,
    right: 90,
  };
}

/** Changes parameters of the page's address in place (null removes one): a link to what is on screen. A route's own
 *  page becomes the app's, at the site's root. */
export function setUrlParams(change: Record<string, string | null>): void {
  const params = new URLSearchParams(location.search);
  for (const [name, value] of Object.entries(change)) {
    if (value === null) params.delete(name);
    else params.set(name, value);
  }
  const query = params.toString();
  const at = routeOfPath(location.pathname) ? '/' : location.pathname;
  history.replaceState(null, '', `${at}${query ? `?${query}` : ''}${location.hash}`);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
// The toast is a live region that stays in the page, empty when it has nothing to say: a region shown and filled
// at once is often not read out. An `action` (Annuler...) adds a button and leaves more time to reach it.
export function toast(message: string, action?: { label: string; run: () => void }): void {
  const el = $('#toast');
  el.textContent = message;
  if (action) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: action.label });
    b.addEventListener('click', () => {
      el.textContent = '';
      action.run();
    });
    el.append(' ', b);
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.textContent = ''), action ? 8000 : 3800);
}

/** Shows the `data-tip` of what is tapped (a word of Fly, a grade on a card) under it, until the next tap anywhere.
 *  The tap is the tip's only: a grade's tip opens no card. Once per page. */
export function tapTips(): void {
  const bubble = Object.assign(document.createElement('div'), { className: 'term-tip', hidden: true });
  bubble.setAttribute('role', 'tooltip');
  document.body.append(bubble);
  let tipFor: Element | null = null;
  document.addEventListener(
    'click',
    (e) => {
      const word = closest(e, '[data-tip]');
      bubble.hidden = !word || word === tipFor;
      tipFor = bubble.hidden ? null : word;
      if (!word) return;
      e.stopPropagation();
      e.preventDefault();
      if (bubble.hidden) return;
      bubble.textContent = word.dataset.tip ?? '';
      const r = word.getBoundingClientRect();
      bubble.style.left = `${Math.max(8, Math.min(r.left, innerWidth - bubble.offsetWidth - 8))}px`;
      bubble.style.top = `${r.bottom + 6}px`;
    },
    { capture: true },
  );
}

/** Closes a modal dialog on a click on its backdrop: pressed and released outside its box. A click in its own
 *  padding, or a text selection let go past its edge, is not one. */
export function closeOnBackdrop(dialog: HTMLDialogElement): void {
  const outside = (e: MouseEvent): boolean => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => (pressedOutside = e.target === dialog && outside(e)));
  dialog.addEventListener('click', (e) => {
    if (pressedOutside && e.target === dialog && outside(e)) dialog.close();
    pressedOutside = false;
  });
}

/** Puts the focus on a page's heading when it was on something just hidden or replaced (the card that opened it). */
export function focusHeading(page: HTMLElement): void {
  const at = document.activeElement;
  if (!at || at === document.body || at.closest('[hidden]'))
    page.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
}

/** Rewrites `el` with `html`, leaving each `<details data-keep>` the reader opened or shut as they left it: a block
 *  drawn again when a forecast or the terrain comes in must not fold what was just opened. One the reader left alone
 *  takes its new default, as a caution that became a danger opens. */
export function redraw(el: HTMLElement, html: string): void {
  const folds = (): HTMLDetailsElement[] => [...el.querySelectorAll<HTMLDetailsElement>('details[data-keep]')];
  const kept = new Map(
    folds().flatMap((d) => (d.open === (d.dataset.drawn === 'open') ? [] : [[d.dataset.keep, d.open]])),
  );
  el.innerHTML = html;
  for (const d of folds()) {
    d.dataset.drawn = d.open ? 'open' : '';
    const open = kept.get(d.dataset.keep);
    if (open !== undefined) d.open = open;
  }
}

/** Makes the buttons of a result list its options, each with an id the search box can point at. */
export function asOptions(list: HTMLElement): void {
  list.querySelectorAll('button').forEach((b, i) => {
    b.id = `${list.id}-${i}`;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', 'false');
  });
}

/** Hands a link to the phone's share sheet, or copies it where there is none. */
export function share(title: string, url: string, copied = 'Lien copié'): void {
  if (navigator.share) navigator.share({ title, url }).catch(() => {});
  // No clipboard either on a page served without https: the link is shown, to copy by hand.
  else if (navigator.clipboard)
    navigator.clipboard.writeText(url).then(
      () => toast(copied),
      () => toast(url),
    );
  else toast(url);
}

/** The lists' items taken in turn, the first of each, then the second of each: one list's best never hides
 * another's. */
export function inTurn<T>(...lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++)
    for (const l of lists) {
      const item = l[i];
      if (item !== undefined) out.push(item);
    }
  return out;
}

/** A photo at the top of a page, or full screen. `credit` names the author and the source of one that is not
 *  the page's own, `url` being that source's page: its licence asks for them beside the picture. */
export interface HeroImage extends LiveImage {
  credit?: string;
  /** When it was taken (ISO date and time), when known. */
  date?: string | null;
}

const caption = (im: HeroImage): string =>
  im.credit ? `<a href="${escapeHtml(im.url)}" target="_blank" rel="noopener">${escapeHtml(im.credit)}</a>` : '';

/** The photos of a page: the first one large, as a button that shows it full screen ([data-zoom]), and every
 *  one as a thumbnail that swaps it in ([data-large]), with its credit ([data-caption]) when some are borrowed. */
export function heroPhotos(images: readonly HeroImage[] | null | undefined): string {
  const [first] = images ?? [];
  if (!images || !first) return '';
  const credited = images.some((im) => im.credit);
  return `<figure class="hero"><button type="button" data-zoom aria-label="Voir la photo en plein écran"><img src="${escapeHtml(first.large)}" alt="${escapeHtml(first.title ?? '')}" loading="lazy"></button>${credited ? `<figcaption>${caption(first)}</figcaption>` : ''}</figure>
      ${images.length > 1 ? `<div class="thumbs">${images.map((im, i) => `<button type="button" data-large="${escapeHtml(im.large)}"${credited ? ` data-caption="${escapeHtml(caption(im))}"` : ''} aria-label="Photo ${i + 1}"><img src="${escapeHtml(im.thumb)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}`;
}

/** Which of these photos a page's hero shows now: a thumbnail may have swapped another in. */
export function heroIndex(page: HTMLElement, images: readonly HeroImage[]): number {
  const src = page.querySelector('.hero img')?.getAttribute('src');
  return Math.max(
    0,
    images.findIndex((im) => im.large === src),
  );
}

/** A row naming somewhere to leave the car, with the links that pin it in Google Maps and Apple Maps. */
export function parkingRow(
  label: string,
  sub: string,
  [lon, lat]: readonly [lon: number, lat: number],
  name = label,
): string {
  const { google, apple } = mapLinks(lon, lat, name);
  return `<div class="park"><span><b>${escapeHtml(label)}</b>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</span>
    <a href="${escapeHtml(google)}" target="_blank" rel="noopener">Google Maps</a><a href="${escapeHtml(apple)}" target="_blank" rel="noopener">Plans</a></div>`;
}

/** A distance given in metres, in the visitor's units. */
export const fmtKm = (m: number): string => distance(m);
/** A height, a climb or a descent given in metres, in the visitor's units. */
export const fmtM = (m: number): string => height(m);

export function fmtDate(iso: string | null | undefined, { year = 'auto' }: { year?: 'auto' | 'always' } = {}): string {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'short',
    ...(year === 'always' || !sameYear ? { year: 'numeric' } : {}),
  });
}

export function relDays(iso: string | null | undefined): string {
  if (!iso) return '';
  const days = Math.round((Date.now() - new Date(`${iso}T12:00:00`).getTime()) / 86400000);
  if (days <= 0) return 'Aujourd’hui';
  if (days === 1) return 'Hier';
  if (days < 7) return `Il y a ${days} jours`;
  return fmtDate(iso);
}

/** A name for people and the colour that stands for it. */
export interface Labelled {
  label: string;
  color: string;
}

// Activities as Camptocamp names them, with the colour each one has on the map. Indexed by what a source
// reports: an activity the app has no colour for has no entry.
const ACTIVITIES: Record<string, Labelled | undefined> = {
  skitouring: { label: 'Ski de rando', color: '#2f6fec' },
  snowshoeing: { label: 'Raquettes', color: '#8b5cf6' },
  hiking: { label: 'Randonnée', color: '#f0772a' },
  mountain_biking: { label: 'VTT', color: '#1f9d55' },
  snow_ice_mixed: { label: 'Neige, glace et mixte', color: '#e0344c' },
  mountain_climbing: { label: 'Alpinisme', color: '#e0344c' },
  rock_climbing: { label: 'Escalade', color: '#c58a14' },
  ice_climbing: { label: 'Cascade de glace', color: '#18a3c9' },
  via_ferrata: { label: 'Via ferrata', color: '#a35d2e' },
  paragliding: { label: 'Parapente', color: '#d946ef' },
  slacklining: { label: 'Slackline', color: '#64748b' },
};
export const activityColor = (a: string | null | undefined): string => ACTIVITIES[a ?? '']?.color ?? '#64748b';
export const activityLabel = (a: string): string => ACTIVITIES[a]?.label ?? a;

// Indexed by what a source reports: a condition the app does not know has no entry.
export const CONDITIONS: Record<string, Labelled | undefined> = {
  excellent: { label: 'Excellentes', color: '#16a34a' },
  good: { label: 'Bonnes', color: '#65a30d' },
  average: { label: 'Moyennes', color: '#d97706' },
  poor: { label: 'Médiocres', color: '#dc2626' },
  awful: { label: 'Exécrables', color: '#7f1d1d' },
};

// What a place is, in a word: Camptocamp's waypoint types, and a position someone typed (places.ts).
const PLACE_KINDS: Record<string, string | undefined> = {
  coordinates: 'Coordonnées',
  summit: 'Sommet',
  pass: 'Col',
  hut: 'Refuge',
  gite: 'Gîte',
  shelter: 'Abri',
  bivouac: 'Bivouac',
  lake: 'Lac',
  access: 'Départ',
  locality: 'Lieu',
  climbing_outdoor: 'Site d’escalade',
  waterfall: 'Cascade',
  canyon: 'Canyon',
  camp_site: 'Camping',
  base_camp: 'Camp de base',
  cave: 'Grotte',
  bisse: 'Bisse',
  waterpoint: 'Point d’eau',
  paragliding_takeoff: 'Décollage',
  paragliding_landing: 'Atterrissage',
  resort: 'Station de ski',
};
export const placeKind = (kind: string): string => PLACE_KINDS[kind] ?? 'Lieu';

// Line icons (24px, stroke = currentColor), drawn for this app.
const path = (d: string): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const ICON = {
  play: path('<path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor"/>'),
  pause: path('<path d="M8 5.5v13M16 5.5v13" stroke-width="2.6"/>'),
  slope: path('<path d="M3 20 21 6v14H3Z"/><path d="M9 20a6 6 0 0 0-1.3-3.7"/>'),
  terrain: path('<path d="m3 19 6-10 4 6 2-3 6 7H3Z"/><path d="M9 9l2 3.2" />'),
  trail: path(
    '<path d="M12 3v1.5M12 10v2.5M12 18v3"/><path d="M6 4.5h10l3 2.75-3 2.75H6v-5.5Z"/><path d="M18 12.5H8l-3 2.75 3 2.75h10v-5.5Z"/>',
  ),
  wind: path(
    '<path d="M3 9h10.5a2.75 2.75 0 1 0-2.6-3.6M3 13h15a2.75 2.75 0 1 1-2.6 3.6M3 17h6.5a2.25 2.25 0 1 1-2.1 3"/>',
  ),
  search: path('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  // The disciplines, as the Lines card names them.
  hike: path(
    '<circle cx="13" cy="4.5" r="1.8"/><path d="M12.5 8 10 14l3 2.5 1 4.5M10 14l-2.5 7M12.5 8l2.5 3.5 3 1M11 9.5 7.5 12M18.5 11v10"/>',
  ),
  mtb: path(
    '<circle cx="6" cy="16.5" r="3.5"/><circle cx="18" cy="16.5" r="3.5"/><path d="m6 16.5 4-7h6l2 7M10 9.5l3 7H6M15 6h2.5L16 9.5"/>',
  ),
  alpine: path('<path d="m2.5 20.5 6.5-11 3 4.5 3.5-6.5 6 13h-19Z"/><path d="M15.5 7.5V3l3.5 1.25-3.5 1.25"/>'),
  rock: path(
    '<rect x="6.5" y="3" width="10" height="18" rx="5" transform="rotate(12 11.5 12)"/><path d="m10.5 7.5-1.5 7"/>',
  ),
  ferrata: path(
    '<path d="M7 3v18M17 3v18M7 7.5h10M7 12h10M7 16.5h10"/><path d="M3 5.5c3 1 5 1 8 0s5-1 10 .5" stroke-dasharray="0.1 2.6"/>',
  ),
  ski: path('<path d="M5.5 3.5 19 20.5M18.5 3.5 5 20.5"/><path d="M4 5l1.5-1.5L7 4.5M20 5l-1.5-1.5L17 4.5M9 14.5h6"/>'),
  snowshoe: path('<ellipse cx="12" cy="12" rx="5.5" ry="9"/><path d="M8.5 8.5h7M7 12.5h10M8.5 16.5h7M12 3v18"/>'),
  ice: path('<path d="M3 4h18"/><path d="m5.5 4 1.5 9 1.5-9M10.5 4l1.5 14 1.5-14M15.5 4l1.5 7 1.5-7"/>'),
  clock: path('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  ascent: path('<path d="M4 18h5l4-6 3 2 4-8"/><path d="M16.5 6H20v3.5"/>'),
  ruler: path('<path d="M3.5 15.5 15.5 3.5l5 5-12 12-5-5Z"/><path d="m7.5 11.5 2 2M10.5 8.5l2 2M13.5 5.5l2 2"/>'),
  compass: path('<circle cx="12" cy="12" r="8.5"/><path d="m14.8 9.2-1.6 4-4 1.6 1.6-4 4-1.6Z"/>'),
  calendar: path('<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>'),
  close: path('<path d="M6 6l12 12M18 6 6 18"/>'),
  back: path('<path d="M15 5l-7 7 7 7"/>'),
  swap: path('<path d="M8 20V4M4 8l4-4 4 4M16 4v16M12 16l4 4 4-4"/>'),
  expand: path('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>'),
  shrink: path('<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>'),
  layers: path('<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>'),
  explore: path('<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>'),
  sparkle: path(
    '<path d="M10 3c.55 3.9 2.6 5.95 6.5 6.5-3.9.55-5.95 2.6-6.5 6.5-.55-3.9-2.6-5.95-6.5-6.5C7.4 8.95 9.45 6.9 10 3Z"/><path d="M18 14c.3 2 1 2.7 3 3-2 .3-2.7 1-3 3-.3-2-1-2.7-3-3 2-.3 2.7-1 3-3Z"/>',
  ),
  plan: path(
    '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h5a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h5"/>',
  ),
  saved: path('<path d="M7 3.5h10a1 1 0 0 1 1 1V21l-6-4-6 4V4.5a1 1 0 0 1 1-1Z"/>'),
  fly: path('<path d="M3 17c4-1 6-6 9-10 1.5 3 4 6 9 7"/><path d="M12 7v13"/>'),
  route: path(
    '<path d="M4 19c3 0 4-3 6-7s3-7 6-7h4"/><circle cx="4" cy="19" r="1.5"/><circle cx="20" cy="5" r="1.5"/>',
  ),
  download: path('<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>'),
  car: path(
    '<path d="M4 16v-4l2-5h12l2 5v4H4Z"/><path d="M4 12h16"/><circle cx="7.5" cy="16" r="1.8"/><circle cx="16.5" cy="16" r="1.8"/>',
  ),
  external: path('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  share: path('<path d="M12 15V4m-4 4 4-4 4 4M6 12v7a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-7"/>'),
  peak: path('<path d="m3 19 7-12 4 6 2-3 5 9H3Z"/>'),
  pass: path('<path d="M2 8c4 0 5 8 10 8s6-8 10-8"/><path d="M12 16v4"/>'),
  lake: path('<path d="M3 10c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>'),
  hut: path('<path d="m3 12 9-7 9 7"/><path d="M6 10.5V19h12v-8.5M10.5 19v-4.5h3V19"/>'),
  pin: path('<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>'),
  sun: path(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6m12 12 1.4 1.4M2.5 12h2m15 0h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  ),
  snow: path('<path d="M12 2.5v19M4 7l16 10M20 7 4 17"/><path d="m9.5 4 2.5 2 2.5-2M9.5 20l2.5-2 2.5 2"/>'),
  thermo: path('<path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0Z"/><path d="M12 9v8"/>'),
  go: path('<path d="M20 4 4 11l7 2 2 7 7-16Z" fill="currentColor"/>'),
  locate: path('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3m0 13v3M2.5 12h3m13 0h3"/>'),
  chevronL: path('<path d="m14.5 6-6 6 6 6"/>'),
  chevronR: path('<path d="m9.5 6 6 6-6 6"/>'),
  shuffle: path(
    '<path d="M3 7h3.5c4.5 0 6.5 10 11 10H21M3 17h3.5c1.6 0 2.8-1.3 3.9-3M13.6 10c1.1-1.7 2.3-3 3.9-3H21"/><path d="m18 4 3 3-3 3M18 14l3 3-3 3"/>',
  ),
  photo: path(
    '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-8 8"/>',
  ),
  camera: path('<path d="M3 8h4l2-3h6l2 3h4v11H3Z"/><circle cx="12" cy="13" r="3.2"/>'),
  pen: path('<path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5 4 20Z"/><path d="m14.5 6 3 3"/>'),
  report: path('<path d="M6 3.5h8.5L18 7v13.5H6v-17Z"/><path d="M9 11h6M9 14.5h6M9 18h3.5"/>'),
  message: path(
    '<path d="M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-5 4v-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z"/><path d="M8.5 9h7M8.5 12h4.5"/>',
  ),
  trash: path('<path d="M4 7h16M9 7V4.5h6V7m-8 0 1 13h8l1-13"/>'),
  check: path('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  filter: path('<path d="M4 7h9m4 0h3M4 17h3m4 0h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  help: path(
    '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.6"/><path d="M12 16.8v.1" stroke-width="2.4"/>',
  ),
  shield: path(
    '<path d="M12 3 5 6v5.5c0 4.3 2.9 7.6 7 9.5 4.1-1.9 7-5.2 7-9.5V6l-7-3Z"/><path d="m9 12 2.2 2.2L15 10.5"/>',
  ),
};

export type IconName = keyof typeof ICON;

/** A min–max pair; null at an end means no limit there. */
export type Range = [min: number | null, max: number | null];

export interface DualRange {
  get(): Range;
  set(min: number | null | undefined, max: number | null | undefined): void;
}

// Two range inputs over one track (.range): a min–max pair. A thumb at its end of the track means no limit (null).
export function dualRange(el: HTMLElement, onInput: (range: Range) => void): DualRange {
  const [lo, hi] = el.querySelectorAll('input');
  if (!lo || !hi) throw new Error('dualRange: no two inputs to pair');
  const paint = (): void => {
    const at = (i: HTMLInputElement): string => `${((+i.value - +i.min) / (+i.max - +i.min)) * 100}%`;
    el.style.setProperty('--lo', at(lo));
    el.style.setProperty('--hi', at(hi));
  };
  const get = (): Range => [+lo.value === +lo.min ? null : +lo.value, +hi.value === +hi.max ? null : +hi.value];
  lo.addEventListener('input', () => {
    lo.value = String(Math.min(+lo.value, +hi.value));
    paint();
    onInput(get());
  });
  hi.addEventListener('input', () => {
    hi.value = String(Math.max(+lo.value, +hi.value));
    paint();
    onInput(get());
  });
  paint();
  return {
    get,
    set(a, b) {
      lo.value = String(a ?? lo.min);
      hi.value = String(b ?? hi.max);
      paint();
    },
  };
}

// HTML from a source (Camptocamp "cooked" text, Skitour reports), rebuilt from an allowlist: only these tags,
// only http(s) links, no attributes otherwise. DOMParser never runs scripts.
const ALLOWED = new Set([
  'P',
  'BR',
  'STRONG',
  'B',
  'EM',
  'I',
  'UL',
  'OL',
  'LI',
  'A',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'TABLE',
  'TBODY',
  'TR',
  'TD',
  'TH',
]);
function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const clean = (node: Node): string => {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += escapeHtml(child.textContent);
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const n = child as Element; // what ELEMENT_NODE means
      if (!ALLOWED.has(n.tagName)) out += /^(SCRIPT|STYLE|IMG|IFRAME|SVG|FIGURE)$/.test(n.tagName) ? '' : clean(n);
      else {
        const tag = /^H\d$/.test(n.tagName) ? 'h4' : n.tagName.toLowerCase();
        if (tag === 'br') {
          out += '<br>';
          continue;
        }
        if (tag === 'a') {
          const raw = n.getAttribute('href') || '';
          const href = raw.startsWith('/') ? `https://www.camptocamp.org${raw}` : raw;
          out += /^https?:\/\//.test(href)
            ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${clean(n)}</a>`
            : clean(n);
          continue;
        }
        if (tag === 'table') {
          out += `<table${isPitches(n) ? ' class="pitches"' : ''}>${clean(n)}</table>`;
          continue;
        }
        // A pitch table spans a row across its columns ("traverse the ledges..."): without colspan the text
        // lands in the first column and widens it. Written back as a number, never as the source's text.
        const span = tag === 'td' || tag === 'th' ? Number(n.getAttribute('colspan')) : 0;
        out += `<${tag}${Number.isInteger(span) && span > 1 ? ` colspan="${span}"` : ''}>${clean(n)}</${tag}>`;
      }
    }
    return out;
  };
  return clean(doc.body);
}

// A climb's pitches: every row opens on its number ("L3"), or is one cell across them all ("traverse the
// ledges..."). Drawn as a topo (style.css .pitches), not as a grid of columns.
function isPitches(table: Element): boolean {
  const rows = [...table.querySelectorAll('tr')];
  const numbered = rows.filter((r) => /^L\d+$/.test(r.cells[0]?.textContent.trim() ?? ''));
  return numbered.length >= 2 && rows.every((r) => numbered.includes(r) || r.cells.length === 1);
}

export const renderText = (src: string | null | undefined): string =>
  !src ? '' : /<[a-z][\s\S]*>/i.test(src) ? sanitizeHtml(src) : renderMarkdown(src);

// Camptocamp/skitour text is a markdown dialect. Escape everything first, then add back a few safe tags.
export function renderMarkdown(src: string | null | undefined): string {
  if (!src) return '';
  const s = escapeHtml(src)
    .replace(/\[img=[^\]]*\](?:[^[]*\[\/img\])?/g, '')
    .replace(/\{#\w+\}/g, '')
    .replace(
      /\[\[(routes|outings|waypoints|articles|books)\/(\d+)(?:\/[\w-]+)?\|([^\]]+)\]\]/g,
      (_, t, id, label) =>
        `<a href="https://www.camptocamp.org/${t}/${id}" target="_blank" rel="noopener">${label}</a>`,
    )
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1<em>$2</em>');
  const out: (string | string[] | { pitches: string[] })[] = [];
  let list: string[] | null = null;
  let pitches: { pitches: string[] } | null = null; // the L# lines in a row, as one topo
  for (const raw of s.split(/\n/)) {
    const line = raw.trimEnd();
    const item = /^\s*[-*]\s+(.*)/.exec(line)?.[1];
    const pitch = /^\s*L#\s*\|?\s*(.*)/.exec(line)?.[1]; // a pitch of a climb: "L# | 5c | 30 m"
    const head = /^#{1,6}\s*(.*)/.exec(line)?.[1];
    if (pitch !== undefined) {
      if (!pitches) out.push((pitches = { pitches: [] }));
      const cells = pitch.split(/\s*\|\s*/).map((c) => `<td>${c}</td>`);
      pitches.pitches.push(`<tr><td>L${pitches.pitches.length + 1}</td>${cells.join('')}</tr>`);
      list = null;
      continue;
    }
    pitches = null;
    if (item !== undefined) {
      if (!list) out.push((list = []));
      list.push(item);
      continue;
    }
    list = null;
    if (head !== undefined) out.push(`<h4>${head}</h4>`);
    else if (line.trim()) out.push(`<p>${line}</p>`);
  }
  return out
    .map((b) =>
      typeof b === 'string'
        ? b
        : Array.isArray(b)
          ? `<ul>${b.map((li) => `<li>${li}</li>`).join('')}</ul>`
          : `<table class="pitches"><tbody>${b.pitches.join('')}</tbody></table>`,
    )
    .join('');
}

// Where an itinerary comes from, as the source's own icon (their licences ask for visible credit).
const SOURCES: Record<string, string | undefined> = {
  c2c: 'Camptocamp',
  skitour: 'Skitour',
  swisstopo: 'swisstopo',
  skitourenguru: 'Skitourenguru',
  geotrek: 'Parcs',
  schweizmobil: 'SuisseMobile',
  osm: 'OpenStreetMap',
  rimaye: 'Rimaye',
};
export const siteName = (source: string): string => SOURCES[source] ?? source;

// Each source counts its ids from 1: on the map they are offset as store.rs map_features does.
const FEATURE_BASE: Record<string, number> = {
  c2c: 0,
  swisstopo: 7_000_000_000,
  skitourenguru: 8_000_000_000,
  geotrek: 9_000_000_000,
  schweizmobil: 10_000_000_000,
  osm: 11_000_000_000,
  rimaye: 12_000_000_000,
};
export const featureId = (d: { source: string; kind: string; id: number }): number =>
  d.id + (FEATURE_BASE[d.source] ?? (d.kind === 'outing' ? 3_000_000_000 : 2_000_000_000));
export function sourceBadge(source: string, label = false): string {
  const name = SOURCES[source];
  if (!name) return '';
  // The parks are several publishers under one source and OpenStreetMap is its mappers: no one logo is theirs,
  // so the badge is the word. SuisseMobile's too: its open data comes without its mark.
  // Ours is a word as well: the badge says where a page comes from, and this one was sent here.
  const word = ['geotrek', 'schweizmobil', 'osm', 'rimaye'].includes(source);
  const icon = word ? '' : `<img src="img/${source}.png" alt="${name}">`;
  return `<span class="src" title="Source\u00a0: ${name}">${icon}${label || !icon ? name : ''}</span>`;
}
