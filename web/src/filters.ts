// The Filters sheet over the Explore lists: ascent, top altitude, aspect, source, line to follow, max difficulty,
// which lists, and how far back. Kept in prefs, sent to /api under the names they have here.
import { $, $$, closest, dualRange, escapeHtml, sourceBadge } from './ui.ts';
import { heightOf, heightUnit } from './units.ts';
import { ASPECTS, aspectLabel, formatRange } from './geo.ts';
import type { Chip } from './activities.ts';
import { checked, input, popover, toggleChips, valueOf } from './controls.ts';

/** The /api parameter of each grade scale. */
type GradeParam = 'ski_max' | 'hike_max' | 'rock_max' | 'alp_max';

/** A grade scale: its /api param and its grades, easiest first. */
export interface Scale<P extends GradeParam = GradeParam> {
  param: P;
  values: string[];
}

/** Itinerary filters, named as /api params; null is no limit. */
export interface DocFilters {
  dmin: number | null;
  dmax: number | null;
  emin: number | null;
  emax: number | null;
  /** Aspects to keep; none is all of them. */
  asp: string[];
  ski_max: string | null;
  hike_max: string | null;
  rock_max: string | null;
  alp_max: string | null;
  /** Sources to keep; none is all of them. */
  src: string[];
  /** true: with a line to follow (GPX); false: without. */
  line: boolean | null;
  /** Crags only: styles to keep (none is all), the longest walk from the car in minutes, a best month, and
   *  whether a topo book, safety for children at the foot or shelter from rain is asked for. */
  styles: string[];
  walk: number | null;
  month: string | null;
  topo: boolean;
  kids: boolean;
  rain: boolean;
}

/** The filters as they go to the API: lists joined, and only the grade of the scale in use. */
export type DocQuery = Pick<DocFilters, 'dmin' | 'dmax' | 'emin' | 'emax' | 'line'> & {
  asp: string;
  src: string;
} & Partial<Record<GradeParam, string | null>>;

/** How far back outings are shown: 30 days, this season, or all time. */
export type Period = '30' | 'season' | 'all';

// Max difficulty for the activities that have a scale, as Camptocamp rates them, easiest first.
const SCALES = {
  ski: {
    param: 'ski_max',
    values: [
      '1.1',
      '1.2',
      '1.3',
      '2.1',
      '2.2',
      '2.3',
      '3.1',
      '3.2',
      '3.3',
      '4.1',
      '4.2',
      '4.3',
      '5.1',
      '5.2',
      '5.3',
      '5.4',
      '5.5',
      '5.6',
    ],
  },
  hiking: { param: 'hike_max', values: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'] },
  // Free climbing grade and alpine grade, the lists of ROCK and ALPINE in server/src/api.rs.
  rock: {
    param: 'rock_max',
    values: [
      '2',
      '3a',
      '3b',
      '3c',
      '4a',
      '4b',
      '4c',
      '5a',
      '5a+',
      '5b',
      '5b+',
      '5c',
      '5c+',
      '6a',
      '6a+',
      '6b',
      '6b+',
      '6c',
      '6c+',
      '7a',
      '7a+',
      '7b',
      '7b+',
      '7c',
      '7c+',
      '8a',
      '8a+',
      '8b',
      '8b+',
      '8c',
      '8c+',
      '9a',
      '9a+',
      '9b',
      '9b+',
      '9c',
    ],
  },
  alpine: {
    param: 'alp_max',
    values: [
      'F',
      'F+',
      'PD-',
      'PD',
      'PD+',
      'AD-',
      'AD',
      'AD+',
      'D-',
      'D',
      'D+',
      'TD-',
      'TD',
      'TD+',
      'ED-',
      'ED',
      'ED+',
      'ED4',
      'ED5',
      'ED6',
      'ED7',
    ],
  },
} satisfies Record<string, Scale>;
const SOURCES = ['c2c', 'skitour', 'swisstopo', 'skitourenguru', 'geotrek', 'schweizmobil', 'osm', 'rimaye'];
export const NO_FILTERS: DocFilters = {
  dmin: null,
  dmax: null,
  emin: null,
  emax: null,
  asp: [],
  ski_max: null,
  hike_max: null,
  rock_max: null,
  alp_max: null,
  src: [],
  line: null,
  styles: [],
  walk: null,
  month: null,
  topo: false,
  kids: false,
  rain: false,
};

/** Crag styles, in Camptocamp's words, and ours. */
export const STYLES: [value: string, label: string][] = [
  ['single', 'Couenne'],
  ['multi', 'Grande voie'],
  ['bloc', 'Bloc'],
  ['psicobloc', 'Psicobloc'],
];
export const MONTHS: [value: string, label: string][] = [
  ['jan', 'janvier'],
  ['feb', 'février'],
  ['mar', 'mars'],
  ['apr', 'avril'],
  ['may', 'mai'],
  ['jun', 'juin'],
  ['jul', 'juillet'],
  ['aug', 'août'],
  ['sep', 'septembre'],
  ['oct', 'octobre'],
  ['nov', 'novembre'],
  ['dec', 'décembre'],
];

/** True when the activities ticked are climbing ones: the crag filters apply. */
const forCrags = (s: Scale | undefined): boolean => s?.param === 'rock_max';

/** The filters as /api/crags takes them: the itineraries' aspect, altitude and grade, and the crags' own. */
export function cragQuery(f: DocFilters, s: Scale | undefined): Record<string, string | number | boolean | null> {
  return {
    asp: f.asp.join(','),
    emin: f.emin,
    emax: f.emax,
    rock_max: forCrags(s) ? f.rock_max : null,
    styles: f.styles.join(','),
    walk: f.walk,
    month: f.month,
    // Only what is asked: false is no filter.
    topo: f.topo || null,
    kids: f.kids || null,
    rain: f.rain || null,
  };
}

/** The crag filters set, in words: "Couenne · ≤ 20 min de marche · bon en juillet". */
function cragWords(f: DocFilters): string[] {
  const label = (list: [string, string][], v: string): string => list.find(([k]) => k === v)?.[1] ?? v;
  return [
    f.styles.map((v) => label(STYLES, v)).join(' ou '),
    f.walk != null ? `≤ ${f.walk} min de marche` : '',
    f.month ? `bon en ${label(MONTHS, f.month)}` : '',
    f.topo ? 'avec un topo papier' : '',
    f.kids ? 'sûr pour les enfants' : '',
    f.rain ? 'abrité de la pluie' : '',
  ].filter(Boolean);
}

/** The grade scale of an activity chip; only some chips have one. */
export const scaleOf = (chipId: string): Scale | undefined => (SCALES as Record<string, Scale | undefined>)[chipId];

/** The filters as they go to the API, `s` being the grade scale of the activities ticked. */
export function docQuery(f: DocFilters, s: Scale | undefined): DocQuery {
  const { dmin, dmax, emin, emax, asp, src, line } = f;
  return {
    dmin,
    dmax,
    emin,
    emax,
    asp: asp.join(','),
    src: src.length < SOURCES.length ? src.join(',') : '', // every source is no filter
    line,
    ...(s && { [s.param]: f[s.param] }),
  };
}

// shortcut: the sliders move in 100 m steps, written in feet for imperial readers (328 ft, 656 ft), steps of
// round feet if those readers find them odd.
const heights = (a: number | null | undefined, b: number | null | undefined): string =>
  formatRange(a, b, ` ${heightUnit()}`, (v) => Math.round(heightOf(v)).toLocaleString('fr-FR'));

/** What an activity and its filters keep, in words: "Ski de rando · ↑ jusqu’à 1 000 m · jusqu’à 2.3". */
export function describe(c: Chip, f: DocFilters, s: Scale | undefined): string {
  const grade = s && f[s.param];
  return [
    c.id !== 'all' && c.label,
    (f.dmin ?? f.dmax) != null && `↑ ${heights(f.dmin, f.dmax)}`,
    (f.emin ?? f.emax) != null && `▲ ${heights(f.emin, f.emax)}`,
    grade && `jusqu’à ${grade}`,
    f.asp.length > 0 && `orientation ${f.asp.map(aspectLabel).join(', ')}`,
    f.line != null && (f.line ? 'avec une ligne à suivre' : 'sans ligne'),
    ...(forCrags(s) ? cragWords(f) : []),
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface FiltersOptions {
  /** The app's prefs: the sheet reads and writes these. */
  prefs: { filters: DocFilters; routes: boolean; outings: boolean; period: Period };
  save: () => void;
  /** The activities ticked in Lines, as one chip: its grade scale and its name. */
  chip: () => Chip;
  /** The lists and the map follow the filters. */
  onChange: () => void;
}

export interface Filters {
  /** Changes some filters: kept, shown, and the lists follow a moment later. */
  set(change: Partial<DocFilters>): void;
  /** The sheet and its badge again, after the activities ticked changed. */
  render(): void;
  /** Closes the sheet; false when it was not open. */
  close(): boolean;
}

export function createFilters({ prefs, save, chip, onChange }: FiltersOptions): Filters {
  const scale = (): Scale | undefined => scaleOf(chip().id);

  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  function setFilters(change: Partial<DocFilters>): void {
    Object.assign(prefs.filters, change);
    save();
    renderFilters();
    clearTimeout(filterTimer);
    filterTimer = setTimeout(onChange, 300);
  }
  const ascentRange = dualRange($('#f-ascent'), ([dmin, dmax]) => setFilters({ dmin, dmax }));
  const topRange = dualRange($('#f-top'), ([emin, emax]) => setFilters({ emin, emax }));
  // Every way a slope can face is no filter. Kept as one, it would also drop whatever gives no aspect, as no
  // Camptocamp outing does.
  const anyWay = (asp: string[]): string[] => (asp.length < ASPECTS.length ? asp : []);
  prefs.filters.asp = anyWay(prefs.filters.asp);
  const setAspects = toggleChips($('#f-asp'), (asp) => setFilters({ asp: anyWay(asp) }));
  // Both sources show pressed when none is chosen, and the last one pressed stays: none would show nothing.
  const setSources = toggleChips(
    $('#f-src'),
    (src) => (src.length ? setFilters({ src }) : renderFilters()),
    SOURCES.map((s): [string, string] => [s, sourceBadge(s, true)]),
  );
  $('#f-line').addEventListener('click', (e) => {
    const v = closest(e, '[data-line]')?.dataset.line;
    if (v !== undefined) setFilters({ line: v === '' ? null : v === 'true' });
  });
  const setStyles = toggleChips($('#f-style'), (styles) => setFilters({ styles }), STYLES);
  $('#f-walk').addEventListener('click', (e) => {
    const v = closest(e, '[data-walk]')?.dataset.walk;
    if (v !== undefined) setFilters({ walk: v === '' ? null : Number(v) });
  });
  const month = $<HTMLSelectElement>('#f-month');
  month.innerHTML = `<option value="">n’importe quel mois</option>${MONTHS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}`;
  month.addEventListener('change', () => setFilters({ month: month.value || null }));
  for (const key of ['topo', 'kids', 'rain'] as const)
    $(`#f-${key}`).addEventListener('change', (e) => setFilters({ [key]: checked(e) }));
  $('#f-grade').addEventListener('input', (e) => {
    const s = scale();
    if (!s) return;
    const change: Partial<DocFilters> = {};
    change[s.param] = s.values[Number(valueOf(e))] ?? null;
    setFilters(change);
  });
  $('#filters-reset').addEventListener('click', () => {
    prefs.routes = prefs.outings = true;
    setFilters({ ...NO_FILTERS });
  });

  $('#show-routes').addEventListener('change', (e) => {
    prefs.routes = checked(e);
    save();
    renderFilters();
    onChange();
  });
  $('#show-outings').addEventListener('change', (e) => {
    prefs.outings = checked(e);
    save();
    renderFilters();
    onChange();
  });
  $$('[data-period]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.period === prefs.period));
    b.addEventListener('click', () => {
      prefs.period = b.dataset.period as Period;
      save();
      $$('[data-period]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      onChange();
    });
  });

  // The sheet and the badge, from prefs: the max difficulty only for an activity with a scale.
  function renderFilters(): void {
    const f = prefs.filters;
    ascentRange.set(f.dmin, f.dmax);
    topRange.set(f.emin, f.emax);
    setAspects(f.asp);
    setSources(f.src.length ? f.src : SOURCES);
    input('#show-routes').checked = prefs.routes;
    input('#show-outings').checked = prefs.outings;
    $$('[data-line]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.line === String(f.line ?? ''))));
    $('#f-ascent-value').textContent = heights(f.dmin, f.dmax);
    $('#f-top-value').textContent = heights(f.emin, f.emax);
    const s = scale();
    $('#f-crag').hidden = !forCrags(s);
    setStyles(f.styles);
    $$('[data-walk]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.walk === String(f.walk ?? ''))));
    month.value = f.month ?? '';
    input('#f-topo').checked = f.topo;
    input('#f-kids').checked = f.kids;
    input('#f-rain').checked = f.rain;
    $('#f-grade-row').hidden = !s;
    if (s) {
      const i = s.values.indexOf(f[s.param] ?? '');
      input('#f-grade').max = String(s.values.length);
      input('#f-grade').value = String(i < 0 ? s.values.length : i);
      $('#f-grade-value').textContent = f[s.param] ?? 'Indifférent';
    }
    const p = docQuery(f, s);
    const n = [
      p.dmin ?? p.dmax,
      p.emin ?? p.emax,
      p.asp || null,
      p.ski_max ?? p.hike_max ?? p.rock_max ?? p.alp_max,
      p.src || null,
      p.line,
      prefs.routes && prefs.outings ? null : true,
      ...(forCrags(s) ? cragWords(f) : []),
    ].filter((v) => v != null).length;
    $('#filters-badge').hidden = !n;
    $('#filters-badge').textContent = String(n);
    // Explore says what its lists keep, and with a filter set the itineraries come before the outings.
    $('#explore-filters').hidden = !n;
    $('#explore-filters').innerHTML = n
      ? `${escapeHtml(describe(chip(), f, s) || 'Filtré')} <button type="button" class="link" data-filters-clear>Effacer les filtres</button>`
      : '';
    $('.view[data-view="explore"]').classList.toggle('routes-first', n > 0);
  }

  const toggleFilters = popover($('#filters'), $('#filters-button'));
  $('#filters-button').addEventListener('click', () => toggleFilters());
  $('#filters-done').addEventListener('click', () => toggleFilters(false));

  return {
    set: setFilters,
    render: renderFilters,
    close() {
      if ($('#filters').hidden) return false;
      toggleFilters(false);
      return true;
    },
  };
}
