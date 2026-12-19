// Today's avalanche danger, region by region: the warning regions of the European services (EAWS) tinted
// by their danger level, and the bulletin of the region in the middle of the map on a card. The regions are
// EAWS's own (CC0, vector tiles from avalanche.report); levels and bulletins come through our server
// (/api/avalanche, see server/src/avalanche.rs), each written by the service named on the card.
// A bulletin is where reading the day starts, not a verdict on one slope.
import type {
  Map as MapLibreMap,
  FilterSpecification,
  ExpressionSpecification,
  VectorSourceSpecification,
} from 'maplibre-gl';
import { $, escapeHtml, onPhone } from './ui.ts';
import { height, units } from './units.ts';
import { aspectLabel } from './geo.ts';
import { api } from './sites/versant.ts';
import { REGIONS, fetchRegionNames } from './sites/eaws.ts';

const SOURCE = 'avalanche';
export const LAYER = 'micro-regions';

/** Danger levels 1 to 5, in avalanche.report's map colours and EAWS's words. */
const LEVELS = [
  { color: '#ccff66', word: 'Faible' },
  { color: '#ffff00', word: 'Limité' },
  { color: '#ff9900', word: 'Marqué' },
  { color: '#ff0000', word: 'Fort' },
  { color: '#000000', word: 'Très fort' },
] as const;
const BY_WORD: Record<string, number> = { low: 1, moderate: 2, considerable: 3, high: 4, very_high: 5 };
const PROBLEMS: Record<string, string> = {
  new_snow: 'Neige fraîche',
  wind_slab: 'Plaque à vent',
  persistent_weak_layers: 'Sous-couche fragile persistante',
  wet_snow: 'Neige humide',
  gliding_snow: 'Avalanches de glissement',
  cornices: 'Corniches',
  no_distinct_avalanche_problem: 'Pas de problème particulier',
  favourable_situation: 'Situation favorable',
};

export interface Elevation {
  lowerBound?: string;
  upperBound?: string;
}
interface DangerRating {
  mainValue: string;
  elevation?: Elevation;
  /** Météo-France's BERA puts its rose of dangerous aspects here, and lists no problem. */
  aspects?: string[];
  validTimePeriod?: 'all_day' | 'earlier' | 'later';
}
export interface Problem {
  problemType: string;
  elevation?: Elevation;
  aspects?: string[];
  /** The level this problem gives where it sits, when the service writes one (SLF, ALBINA). */
  dangerRatingValue?: string;
  validTimePeriod?: 'all_day' | 'earlier' | 'later';
}
/** A bulletin as its service wrote it (CAAML v6), the parts shown here. */
export interface Bulletin {
  dangerRatings?: DangerRating[];
  avalancheProblems?: Problem[];
  avalancheActivity?: { highlights?: string; comment?: string };
  publicationTime?: string;
  validTime?: { startTime?: string; endTime?: string };
  source?: { provider?: { name?: string; website?: string } };
}
export interface Ratings {
  date: string;
  /** Per region id, and per "id:am", "id:pm", "id:high", "id:low": 1 to 5, 0 no snow, -1 not rated. */
  ratings: Record<string, number>;
}

export interface Avalanche {
  readonly on: boolean;
  toggle(): void;
  /** The card's switch: the danger drawn on each slope (avalanche-slopes.ts) in place of the slope's angle. */
  readonly bySlope: boolean;
  /** The day of the bulletins read, YYYY-MM-DD, once they are in. */
  readonly date: string | null;
  /** Puts a region's bulletin on the card, until the map moves. */
  show(id: string): void;
  /** The season changed: in Hiver, today's level where the map looks is on the map, the tool on or off. */
  followSeason(): void;
}

/** "au-dessus de 1 800 m", "en dessous de 2 200 m", "au-dessus de la limite de la forêt"; '' for every altitude. */
function where(e?: Elevation): string {
  const fmt = (v: string): string =>
    /^\d+$/.test(v)
      ? `${Number(v).toLocaleString('fr-FR')} m${units() === 'imperial' ? ` (${height(Number(v))})` : ''}`
      : 'la limite de la forêt';
  if (e?.lowerBound && e.upperBound) return `entre ${fmt(e.lowerBound)} et ${fmt(e.upperBound)}`;
  if (e?.lowerBound) return `au-dessus de ${fmt(e.lowerBound)}`;
  if (e?.upperBound) return `en dessous de ${fmt(e.upperBound)}`;
  return '';
}

export const problemName = (p: Problem): string => PROBLEMS[p.problemType] ?? p.problemType.replace(/_/g, ' ');
/** Where a problem sits: its altitudes, then its aspects unless it names all eight. */
export function problemWhere(p: Problem): string[] {
  const facing = p.aspects?.length && p.aspects.length < 8 ? `en ${p.aspects.map(aspectLabel).join(' ')}` : '';
  return [where(p.elevation), facing].filter(Boolean);
}

/** A part of the mountain a bulletin warns about: what it says there, the aspects it names (empty: all of them)
 *  and its altitudes in metres (null: no limit). */
export interface Zone {
  label: string;
  aspects: string[];
  ele: [number | null, number | null];
}

const metres = (v?: string): number | null => (v && /^\d+$/.test(v) ? Number(v) : null);
const aspectsOf = (a?: string[]): string[] => (a && a.length < 8 ? a : []);

/** Where a bulletin puts the danger: each of its avalanche problems, or, when it lists none (the BERA as
 *  avalanche.report gives it), its highest danger rating with the aspects attached to it. */
export function dangerZones(b: Bulletin): Zone[] {
  // shortcut: "treeline" has no number and is read as no limit, which colours more ground, never less; give it a
  // height per region if a bulletin we show starts using it.
  const zones: Zone[] = (b.avalancheProblems ?? [])
    .filter((p) => p.problemType !== 'favourable_situation')
    .map((p) => ({
      label: [problemName(p), ...problemWhere(p)].join(' '),
      aspects: aspectsOf(p.aspects),
      ele: [metres(p.elevation?.lowerBound), metres(p.elevation?.upperBound)],
    }));
  if (zones.length) return zones;
  const ratings = b.dangerRatings ?? [];
  const top = Math.max(...ratings.map((r) => BY_WORD[r.mainValue] ?? -1));
  return ratings
    .filter((r) => BY_WORD[r.mainValue] === top)
    .map((r) => ({
      label: [
        `${word(top)} ${where(r.elevation)}`.trim(),
        aspectsOf(r.aspects).length ? `en ${aspectsOf(r.aspects).map(aspectLabel).join(' ')}` : '',
        r.validTimePeriod === 'earlier' ? 'le matin' : r.validTimePeriod === 'later' ? 'l’après-midi' : '',
      ]
        .filter(Boolean)
        .join(' '),
      aspects: aspectsOf(r.aspects),
      ele: [metres(r.elevation?.lowerBound), metres(r.elevation?.upperBound)],
    }));
}

/** The middle of the map left free by the panel, in pixels: the massif whose bulletin is read. On a phone, the
 *  middle of what the sheet leaves above it, folded or open. */
export function middle(map: MapLibreMap): [number, number] {
  const c = map.getCanvas();
  if (!onPhone()) return [(c.clientWidth + 400) / 2, c.clientHeight / 2];
  const sheet = document.querySelector('.sheet')?.getBoundingClientRect().top ?? c.clientHeight / 2;
  return [c.clientWidth / 2, sheet / 2];
}

/** EAWS's warning regions as a map source: a region's id is its feature's id. */
export const regionSource = (): VectorSourceSpecification => ({
  type: 'vector',
  tiles: [REGIONS],
  maxzoom: 10,
  promoteId: { [LAYER]: 'id' },
  attribution:
    'Régions d’avalanche <a href="https://www.avalanches.org">EAWS</a>, bulletins via <a href="https://avalanche.report">avalanche.report</a>',
});

const bulletins = new Map<string, Promise<Bulletin | null>>();
/** A region's bulletin for a day, asked once. Null when it has none, or when the server did not answer:
 *  the next call then asks again. */
export function bulletinFor(date: string, id: string): Promise<Bulletin | null> {
  const key = `${date}/${id}`;
  let asked = bulletins.get(key);
  if (!asked) {
    asked = api<Bulletin | null>('/api/avalanche/bulletin', { date, id }, AbortSignal.timeout(15000)).catch(() => {
      bulletins.delete(key);
      return null;
    });
    bulletins.set(key, asked);
  }
  return asked;
}

export const badge = (level: number): string => {
  const l = LEVELS[level - 1];
  return l
    ? `<b class="av-level" style="background:${l.color};color:${level === 5 ? '#fff' : '#101218'}">${level}</b>`
    : '<b class="av-level">–</b>';
};
export const word = (level: number): string => LEVELS[level - 1]?.word ?? (level === 0 ? 'Pas de neige' : 'Non évalué');

/** The bulletins' day as one says it on `now`'s day: "aujourd’hui", "hier", or the day's name ("samedi"). */
export function dayWord(date: string, now: Date): string {
  const local = (d: Date): string =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (date === local(now)) return 'aujourd’hui';
  if (date === local(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'hier';
  return new Date(`${date}T12:00`).toLocaleDateString('fr-FR', { weekday: 'long' });
}

export function createAvalanche(map: MapLibreMap, { onToggle }: { onToggle: () => void }): Avalanche {
  const card = $<HTMLDetailsElement>('#avalanche-card');
  const body = $('#avalanche-body', card);
  let on = false;
  let day: Ratings | null = null;
  let names: Record<string, string> = {};
  let shown: string | null = null; // the region whose bulletin is on the card
  let pinned = false; // a region tapped on the map keeps the card until the map moves
  const pill = $<HTMLButtonElement>('#av-now');
  let askedAt = 0;
  let asking: Promise<void> | null = null;
  let ready = false; // the map's style is in: layers can be added
  const bySlope = $<HTMLInputElement>('#av-slopes', card);
  bySlope.addEventListener('change', onToggle);

  // Regions change every autumn and the tiles keep the old ones: only those in force today. Added in Hiver with the
  // tool off too: an invisible fill tells which region the middle of the map is in.
  function addLayers(today: string): void {
    if (map.getSource(SOURCE)) return;
    map.addSource(SOURCE, regionSource());
    const inForce: FilterSpecification = [
      'all',
      ['any', ['!', ['has', 'start_date']], ['<=', ['get', 'start_date'], today]],
      ['any', ['!', ['has', 'end_date']], ['>', ['get', 'end_date'], today]],
    ];
    const tint: ExpressionSpecification = [
      'match',
      ['coalesce', ['feature-state', 'level'], 0],
      1,
      LEVELS[0].color,
      2,
      LEVELS[1].color,
      3,
      LEVELS[2].color,
      4,
      LEVELS[3].color,
      5,
      LEVELS[4].color,
      'rgba(0,0,0,0)',
    ];
    // Under the itineraries: the tint is the background they are read against.
    const below = map.getLayer('overview-clusters') ? 'overview-clusters' : undefined;
    map.addLayer(
      {
        id: 'avalanche-fill',
        type: 'fill',
        source: SOURCE,
        'source-layer': LAYER,
        filter: inForce,
        layout: { visibility: on ? 'visible' : 'none' },
        // The tint is the zoomed-out reading: it fades where slope shading takes over (its layer starts at zoom 10).
        paint: { 'fill-color': tint, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9.5, 0.38, 10.5, 0] },
      },
      below,
    );
    map.addLayer(
      {
        id: 'avalanche-where',
        type: 'fill',
        source: SOURCE,
        'source-layer': LAYER,
        filter: inForce,
        paint: { 'fill-opacity': 0 },
      },
      below,
    );
    map.addLayer(
      {
        id: 'avalanche-line',
        type: 'line',
        source: SOURCE,
        'source-layer': LAYER,
        filter: inForce,
        layout: { visibility: on ? 'visible' : 'none' },
        paint: { 'line-color': '#fff', 'line-opacity': 0.55, 'line-width': 1 },
      },
      below,
    );
  }

  function paint(): void {
    if (!day) return;
    for (const [id, level] of Object.entries(day.ratings)) {
      if (!id.includes(':')) map.setFeatureState({ source: SOURCE, sourceLayer: LAYER, id }, { level });
    }
  }

  const legend = `<div class="legend">${LEVELS.map((l, i) => `<span><i style="background:${l.color}"></i>${i + 1} ${l.word}</span>`).join('')}</div>`;

  function render(id: string | null, b?: Bulletin | null): void {
    if (!day) return void (body.innerHTML = '<p class="av-note">Chargement des bulletins du jour…</p>');
    const date = new Date(`${day.date}T12:00`).toLocaleDateString('fr-FR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
    if (!id) {
      body.innerHTML = `<p class="av-title">${escapeHtml(date)}</p>${legend}
        <p class="av-note">Amène un massif au milieu de la carte pour lire son bulletin, et zoome pour voir l’angle des pentes. Pas de contour\u00a0: pas de bulletin là aujourd’hui.</p>`;
      return;
    }
    const level = day.ratings[id] ?? -1;
    // What the bulletin splits: by altitude, by time of day. Without one, the day's levels above and below.
    const split = b?.dangerRatings?.length
      ? b.dangerRatings
          .map((r) => {
            const n = BY_WORD[r.mainValue] ?? -1;
            const when =
              r.validTimePeriod === 'earlier' ? ' le matin' : r.validTimePeriod === 'later' ? ' l’après-midi' : '';
            return `<li>${badge(n)}<span>${word(n)} ${escapeHtml(where(r.elevation))}${when}</span></li>`;
          })
          .join('')
      : `<li>${badge(level)}<span>${word(level)}</span></li>`;
    const problems = (b?.avalancheProblems ?? [])
      .map((p) => {
        const detail = problemWhere(p).join(', ');
        return `<li><b>${escapeHtml(problemName(p))}</b>${detail ? ` <span>${escapeHtml(detail)}</span>` : ''}</li>`;
      })
      .join('');
    const text = (b?.avalancheActivity?.highlights ?? b?.avalancheActivity?.comment ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const end = b?.validTime?.endTime ? new Date(b.validTime.endTime) : null;
    const past = !!end && end.getTime() < Date.now();
    const provider = b?.source?.provider;
    const site = provider?.website && /^https?:\/\//.test(provider.website) ? provider.website : null;
    body.innerHTML = `<p class="av-title">${escapeHtml(date)}</p>
      <h4>${escapeHtml(names[id] ?? id)}</h4>
      <ul class="av-split">${split}</ul>
      ${problems ? `<ul class="av-problems">${problems}</ul>` : ''}
      ${text ? `<p class="av-text">${escapeHtml(text.length > 260 ? `${text.slice(0, 260).replace(/\s\S*$/, '')}…` : text)}</p>` : ''}
      ${b === undefined ? '<p class="av-note">Chargement du bulletin…</p>' : ''}
      ${end ? `<p class="av-note${past ? ' past' : ''}">${past ? 'Ce bulletin a pris fin' : 'Valable jusqu’à'} ${escapeHtml(end.toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}</p>` : ''}
      <p class="av-note">${provider?.name ? `Par ${escapeHtml(provider.name)}. ` : ''}${site ? `<a href="${escapeHtml(site)}" target="_blank" rel="noopener">Lire le bulletin complet</a>` : ''}</p>`;
  }

  // The region under the middle of the map left free by the panel.
  function regionAtCentre(): string | null {
    if (!map.getLayer('avalanche-where')) return null;
    const ids = map
      .queryRenderedFeatures(middle(map), { layers: ['avalanche-where'] })
      .map((f) => f.id)
      .filter((id): id is string => typeof id === 'string');
    // Two services can cover the same ground (Italy's MeteoMont and the Aosta valley's): the one that rated it.
    return ids.find((id) => (day?.ratings[id] ?? -1) > 0) ?? ids[0] ?? null;
  }

  const winter = (): boolean => document.body.dataset.season === 'winter';

  // In Hiver with the tool off, one line: the day's level of the region where the map looks, as its bulletin gives
  // it. Hidden where no bulletin rates the ground today.
  function tell(id: string | null): void {
    const level = id && day ? (day.ratings[id] ?? -1) : -1;
    pill.hidden = on || !winter() || level < 1;
    if (pill.hidden || !id || !day) return;
    pill.innerHTML = `${badge(level)}<span><b>Avalanches ${escapeHtml(dayWord(day.date, new Date()))}\u00a0: ${escapeHtml(word(level))}</b><small>${escapeHtml(names[id] ?? id)}, selon son bulletin</small></span>`;
  }
  // The card then reads the same region: the one in the middle of the map.
  pill.addEventListener('click', () => on || toggle());

  function update(): void {
    if (!day) return;
    // A page left open overnight asks again: yesterday's level is no reading for today.
    if (!on && winter() && Date.now() - askedAt > 30 * 60e3) void load();
    const id = regionAtCentre();
    tell(id);
    if (!on || pinned) return; // no bulletins (yet): the card keeps its loading or failure note
    if (id === shown && id !== null) return;
    shown = id;
    render(id);
    if (id) void bulletinFor(day.date, id).then((b) => shown === id && on && render(id, b));
  }
  map.on('movestart', () => (pinned = false));
  map.on('moveend', update);
  map.on('idle', update); // the tiles of a new place arrive after the move ends

  // One asking at a time, whoever asks.
  const load = (): Promise<void> => (asking ??= ask().finally(() => (asking = null)));
  async function ask(): Promise<void> {
    askedAt = Date.now();
    try {
      const [r, n] = await Promise.all([
        api<Ratings>('/api/avalanche/ratings', {}, AbortSignal.timeout(15000)),
        fetchRegionNames().catch(() => ({})),
      ]);
      day = r;
      names = n;
      draw();
    } catch {
      // Stay on: the slope shading this tool also turns on needs no bulletin.
      if (on)
        body.innerHTML =
          '<p class="av-note">Les bulletins d’avalanche n’ont pas répondu\u00a0: désactive puis réactive Pente pour redemander. L’angle des pentes s’affiche toujours quand tu zoomes.</p>';
    }
  }

  function toggle(): void {
    on = !on;
    card.hidden = !on;
    pill.hidden = true;
    for (const id of ['avalanche-fill', 'avalanche-line'])
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (on) {
      shown = null;
      pinned = false;
      render(null);
      // Bulletins are rewritten through the day: ask again each time the layer is turned on (the server keeps 30 min).
      void load();
      update(); // the region in the middle is known already in Hiver: its card need not wait for the new levels
    } else tell(regionAtCentre());
    onToggle();
  }

  // The day's levels on the map, once both they and the map's style are in.
  function draw(): void {
    if (!day || !ready) return;
    addLayers(day.date);
    paint();
    if (!pinned) shown = null;
    update();
    if (on) onToggle(); // the slopes can be drawn for the day now
  }

  function followSeason(): void {
    if (!ready) return;
    if (map.getLayer('avalanche-where'))
      map.setLayoutProperty('avalanche-where', 'visibility', winter() ? 'visible' : 'none');
    if (winter() && (!day || Date.now() - askedAt > 30 * 60e3)) void load();
    else tell(regionAtCentre());
  }
  map.once('load', () => {
    ready = true;
    draw();
    followSeason();
  });

  return {
    get on() {
      return on;
    },
    toggle,
    get bySlope() {
      return bySlope.checked;
    },
    get date() {
      return day?.date ?? null;
    },
    show(id) {
      if (!day) return;
      pinned = true;
      shown = id;
      render(id);
      void bulletinFor(day.date, id).then((b) => shown === id && on && render(id, b));
      card.open = true;
    },
    followSeason,
  };
}
