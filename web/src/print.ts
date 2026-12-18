// A line on paper at a true scale: an A4 sheet at 1:25 000 or 1:50 000, flat and north up, with the UTM grid, the
// line, its profile and its numbers, then its time plan on a second sheet, printed through the browser's own dialog. The map is drawn once, off screen,
// by a second MapLibre map at the zoom that gives the scale (sheet.ts), and kept as a picture.
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import { analyse } from './profile.ts';
import { formatDuration } from './geo.ts';
import type { Coord, Discipline, LngLat } from './geo.ts';
import { clock, onSheet, PX_PER_MM, timePlan, utmGrid, zoomForScale } from './sheet.ts';
import type { PlanRow, Sheet } from './sheet.ts';
import { toUtm } from './coords.ts';
import { TOPO_LAYERS } from './map.ts';
import { DISCIPLINES } from './routing.ts';
import { closest, escapeHtml, fmtKm, fmtM, toast } from './ui.ts';

/** The print sheet, as the planner and an itinerary's page open it. */
export interface Printer {
  open(parts: readonly (readonly Coord[])[], title: string, activity?: Discipline): void;
}

type Base = 'topo' | 'screen';

// A4 upright with 8 mm margins: 194 × 281 mm to draw in. The map takes most of it, the profile and the facts the rest.
const MAP_W = Math.round(194 * PX_PER_MM);
const MAP_H = Math.round(192 * PX_PER_MM);
const PROFILE_H = Math.round(38 * PX_PER_MM);
// The maps of the Official base (dock.ts): IGN's and swisstopo's, over our own topo everywhere else.
const TOPO = [...TOPO_LAYERS, 'swiss-map', 'ign-plan'];

const ROW: Record<PlanRow['kind'], string> = { start: 'Départ', high: 'Point haut', low: 'Point bas', end: 'Arrivée' };
// How fast the party goes against the standard pace: what a leader sets for the people of the day.
const PACES: [string, string][] = [
  ['0.8', 'Rapide'],
  ['1', 'Standard'],
  ['1.3', 'Groupe lent'],
];

export function createPrint(map: MapLibreMap): Printer {
  let wrap: HTMLElement | null = null;
  let job = 0;
  // The time plan's own settings and the rows it was last read from: changing them redraws the table alone.
  let start = '07:00';
  let pace = 1;
  let rows: PlanRow[] = [];
  let paceOf = '';
  let named = '';

  // The time plan, as a party leader fills one in before the day: a row per turning point of the line, and the
  // lines to write by hand.
  function plan(): string {
    if (rows.length < 2) return '';
    const body = rows
      .map((r, i) => {
        const before = rows[i - 1];
        const leg = before ? (r.hours - before.hours) * pace : 0;
        return `<tr><th>${ROW[r.kind]}</th><td>${fmtM(r.e)}</td><td>${fmtKm(r.d)}</td><td>${before && r.gain >= 1 ? `↑ ${fmtM(r.gain)}` : ''}</td><td>${before && r.loss >= 1 ? `↓ ${fmtM(r.loss)}` : ''}</td><td>${before ? formatDuration(leg) : ''}</td><td>${before ? formatDuration(r.hours * pace) : ''}</td><td><b>${clock(start, r.hours * pace)}</b></td><td class="write"></td></tr>`;
      })
      .join('');
    const speed = PACES.find(([v]) => Number(v) === pace)?.[1].toLowerCase() ?? '';
    return `<h2>Horaire de marche${named ? ` <small>${escapeHtml(named)}</small>` : ''}</h2>
      <p>Départ à ${escapeHtml(start)}, rythme ${escapeHtml(speed)} (${escapeHtml(paceOf)}), pauses non comptées. Un point haut ou bas est noté dès 100 m de dénivelé.</p>
      <table><thead><tr><th>Point</th><th>Altitude</th><th>Distance</th><th colspan="2">Tronçon</th><th>Temps</th><th>Cumul</th><th>Heure</th><th>Notes, décisions</th></tr></thead><tbody>${body}</tbody></table>
      <dl class="print-blanks"><div><dt>Demi-tour au plus tard à</dt><dd></dd></div><div><dt>Retour prévu à</dt><dd></dd></div><div><dt>Qui est prévenu</dt><dd></dd></div><div><dt>Groupe</dt><dd></dd></div><div><dt>Plan B</dt><dd></dd></div><div><dt>Secours</dt><dd>112</dd></div></dl>
      <p>Un horaire calculé sur la ligne et le relief : il ne connaît ni la neige, ni la forme du groupe. À toi de l’ajuster et de fixer l’heure de demi-tour.</p>`;
  }
  const drawPlan = (): void => {
    const el = wrap?.querySelector<HTMLElement>('.print-plan');
    if (!el) return;
    el.innerHTML = plan();
    el.hidden = rows.length < 2;
  };

  // The map's own style, flat: the national topographic maps, or the layers on screen without the 3D terrain, the
  // sky and the lines the app draws itself (the sheet draws its own).
  function style(base: Base): StyleSpecification {
    const live = map.getStyle();
    const layers = live.layers
      .filter((l) => {
        const src = 'source' in l && typeof l.source === 'string' ? live.sources[l.source] : undefined;
        if (!src || src.type === 'geojson') return false;
        if (base === 'topo') return TOPO.includes(l.id);
        return l.layout?.visibility !== 'none' && !['night', 'sun-shade'].includes(l.id);
      })
      .map((l) => (base === 'topo' ? { ...l, layout: { ...l.layout, visibility: 'visible' as const } } : l));
    const used = new Set(layers.map((l) => ('source' in l ? l.source : '')));
    return {
      version: 8,
      glyphs: live.glyphs,
      sprite: live.sprite,
      sources: Object.fromEntries(Object.entries(live.sources).filter(([id]) => used.has(id))),
      layers,
    };
  }

  // The map drawn off screen, as a picture with twice the pixels for paper. The printed maps are drawn one zoom
  // finer on a canvas twice as wide, so that their tiles are not blown up; the layers on screen keep the sheet's
  // zoom on a sharper canvas, or their labels would come out half as big.
  async function picture(sheet: Sheet, base: Base): Promise<{ src: string; credits: string[] }> {
    const fine = base === 'topo' ? 2 : 1;
    const box = document.createElement('div');
    box.className = 'print-render';
    box.style.width = `${sheet.width * fine}px`;
    box.style.height = `${sheet.height * fine}px`;
    document.body.append(box);
    const spec = style(base);
    const m = new maplibregl.Map({
      container: box,
      style: spec,
      center: sheet.center,
      zoom: sheet.zoom + fine - 1,
      bearing: 0,
      pitch: 0,
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      pixelRatio: 2 / fine,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });
    try {
      await new Promise<void>((resolve) => {
        const late = setTimeout(resolve, 30000); // a tile that never answers: print what came
        m.once('idle', () => {
          clearTimeout(late);
          resolve();
        });
      });
      const credits = Object.values(spec.sources)
        .map((s) => ('attribution' in s ? (s.attribution ?? '') : ''))
        .map((a) => a.replace(/<[^>]+>/g, '').trim())
        .filter(Boolean);
      return { src: m.getCanvas().toDataURL('image/jpeg', 0.9), credits: [...new Set(credits)] };
    } finally {
      m.remove();
      box.remove();
    }
  }

  // The elevation along the line, the length of the sheet's width.
  function profile(samples: { d: number; e: number }[]): string {
    const end = samples[samples.length - 1];
    if (!end || samples.length < 2) return '';
    const es = samples.map((s) => s.e);
    const [lo, hi] = [Math.min(...es), Math.max(...es)];
    const span = Math.max(100, hi - lo);
    const [left, bottom, top] = [44, 16, 6];
    const X = (d: number): number => left + (d / end.d) * (MAP_W - left - 4);
    const Y = (e: number): number => top + ((hi + span * 0.05 - e) / (span * 1.1)) * (PROFILE_H - top - bottom);
    const pts = samples.map((s) => `${X(s.d).toFixed(1)},${Y(s.e).toFixed(1)}`).join(' ');
    const km = end.d > 12000 ? 2000 : end.d > 5000 ? 1000 : 500;
    const ticks: string[] = [];
    for (let d = 0; d <= end.d; d += km)
      ticks.push(
        `<line x1="${X(d)}" x2="${X(d)}" y1="${PROFILE_H - bottom}" y2="${PROFILE_H - bottom + 3}"/><text x="${X(d)}" y="${PROFILE_H - 3}">${fmtKm(d)}</text>`,
      );
    return `<svg class="print-profile" viewBox="0 0 ${MAP_W} ${PROFILE_H}" width="${MAP_W}" height="${PROFILE_H}">
      <polygon class="fill" points="${X(0)},${PROFILE_H - bottom} ${pts} ${X(end.d)},${PROFILE_H - bottom}"/>
      <polyline class="edge" points="${pts}"/>
      <text class="ele" x="${left - 5}" y="${Y(hi) + 3}">${fmtM(hi)}</text><text class="ele" x="${left - 5}" y="${Y(lo) + 3}">${fmtM(lo)}</text>
      <g class="ticks">${ticks.join('')}</g></svg>`;
  }

  // The grid, the line, its ends, a scale bar to check the print with, and north, over the map's picture.
  function overlay(sheet: Sheet, parts: readonly (readonly Coord[])[], scale: number): string {
    const { lines } = utmGrid(sheet, 1000);
    const grid = lines
      .map((l) => {
        const pts = l.points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
        // Its value where it leaves the sheet by the top or the left edge.
        const edge =
          l.axis === 'e'
            ? l.points.reduce((a, b) => (Math.abs(b[1]) < Math.abs(a[1]) ? b : a))
            : l.points.reduce((a, b) => (Math.abs(b[0]) < Math.abs(a[0]) ? b : a));
        const [x, y] = l.axis === 'e' ? [edge[0], 11] : [3, edge[1] - 3];
        const cut = l.axis === 'e' ? x < 14 || x > sheet.width - 34 : y < 24 || y > sheet.height - 4;
        const label = cut
          ? ''
          : `<text class="${l.axis}" x="${x.toFixed(1)}" y="${y.toFixed(1)}">${Math.round(l.value / 1000)}</text>`;
        return `<polyline points="${pts}"/>${label}`;
      })
      .join('');
    const route = parts
      .map((p) =>
        p
          .map((c) =>
            onSheet(sheet, [c[0], c[1]] as LngLat)
              .map((v) => v.toFixed(1))
              .join(','),
          )
          .join(' '),
      )
      .map((pts) => `<polyline class="casing" points="${pts}"/><polyline class="line" points="${pts}"/>`)
      .join('');
    const first = parts[0]?.[0];
    const last = parts[parts.length - 1]?.at(-1);
    const end = (c: Coord | undefined, cls: string): string => {
      if (!c) return '';
      const [x, y] = onSheet(sheet, [c[0], c[1]]);
      return `<circle class="${cls}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5"/>`;
    };
    // 4 cm of paper: 1 km at 1:25 000, 2 km at 1:50 000.
    const bar = 40 * PX_PER_MM;
    const metres = (scale * 40) / 1000;
    const [bx, by] = [14, sheet.height - 22];
    return `<svg class="print-over" viewBox="0 0 ${sheet.width} ${sheet.height}" width="${sheet.width}" height="${sheet.height}">
      <g class="grid">${grid}</g>${route}${end(first, 'start')}${end(last, 'end')}
      <g class="bar"><rect class="back" x="${bx - 8}" y="${by - 14}" width="${bar + 30}" height="30" rx="3"/>
        <rect x="${bx}" y="${by}" width="${bar / 2}" height="5" class="black"/><rect x="${bx + bar / 2}" y="${by}" width="${bar / 2}" height="5" class="white"/>
        <text x="${bx}" y="${by - 4}">0</text><text x="${bx + bar / 2}" y="${by - 4}">${fmtKm(metres / 2)}</text><text x="${bx + bar}" y="${by - 4}">${fmtKm(metres)}</text></g>
      <g class="north"><path d="M${sheet.width - 22} 30 l7 -18 l7 18 l-7 -5z"/><text x="${sheet.width - 15}" y="42">N</text></g>
    </svg>`;
  }

  async function render(
    parts: readonly (readonly Coord[])[],
    title: string,
    activity: Discipline,
    scale: number,
    base: Base,
  ): Promise<void> {
    const mine = ++job;
    const sheetEl = wrap?.querySelector<HTMLElement>('.print-sheet');
    if (!sheetEl) return;
    const all = parts.flat();
    const [first] = all;
    if (!first) return;
    // The middle of the line's box, in Web Mercator, so that the line sits in the middle of the sheet.
    const lats = all.map((c) => c[1]);
    const lngs = all.map((c) => c[0]);
    const mid: LngLat = [(Math.min(...lngs) + Math.max(...lngs)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
    const sheet: Sheet = { center: mid, zoom: zoomForScale(scale, mid[1]), width: MAP_W, height: MAP_H };
    const off = all.some((c) => {
      const [x, y] = onSheet(sheet, [c[0], c[1]]);
      return x < 0 || y < 0 || x > MAP_W || y > MAP_H;
    });
    sheetEl.classList.add('loading');
    wrap?.querySelector('.print-off')?.toggleAttribute('hidden', !off);
    const [pic, analysis] = await Promise.all([picture(sheet, base), analyse(parts, activity)]);
    if (mine !== job || !wrap) return;
    const u = toUtm(mid[1], mid[0]);
    const s = analysis?.stats;
    const facts = s
      ? [
          `${fmtKm(s.distance)}`,
          `↑ ${fmtM(s.gain)}`,
          `↓ ${fmtM(s.loss)}`,
          `point haut ${fmtM(s.max)}`,
          `horaire ≈ ${formatDuration(s.hours)} (${DISCIPLINES[activity].label})`,
        ].join(' · ')
      : '';
    rows = analysis
      ? timePlan(
          analysis.samples.map((p) => p.d),
          analysis.samples.map((p) => p.e),
          activity,
        )
      : [];
    named = title;
    paceOf = activity === 'skitour' ? 'Munter, à ski' : `DIN 33466, ${DISCIPLINES[activity].label.toLowerCase()}`;
    sheetEl.classList.remove('loading');
    sheetEl.innerHTML = `
      <header><h1>${escapeHtml(title || 'Itinéraire')}</h1>
        <p>1:${String(scale).replace(/\B(?=(\d{3})+$)/g, ' ')} · quadrillage UTM zone ${u.zone}${u.band}, tous les kilomètres · nord en haut · ${escapeHtml(new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }))}</p></header>
      <div class="print-map" style="width:${MAP_W}px;height:${MAP_H}px"><img src="${pic.src}" alt="">${overlay(sheet, parts, scale)}</div>
      ${analysis ? profile(analysis.samples) : ''}
      <p class="print-facts">${escapeHtml(facts)}</p>
      <footer>${escapeHtml([...pic.credits, 'Terrain © Mapterhorn'].join(' · '))}. Imprimée à 100 %, la barre d’échelle mesure 4 cm\u00a0: vérifie-le. Une aide à la lecture tirée de cartes et de données de terrain, jamais un feu vert\u00a0: lis toi-même le terrain, la météo et le bulletin d’avalanche. Fait avec Rimaye.</footer>`;
    drawPlan();
  }

  function fit(): void {
    const width = 194 * PX_PER_MM + 2 * 8 * PX_PER_MM;
    for (const sheetEl of wrap?.querySelectorAll<HTMLElement>('.print-sheet') ?? [])
      sheetEl.style.zoom = String(Math.min(1, (window.innerWidth - 24) / width));
  }

  function close(): void {
    job++;
    wrap?.remove();
    wrap = null;
    document.body.classList.remove('printing');
    window.removeEventListener('resize', fit);
  }

  return {
    open(parts, title, activity = 'hike') {
      if (!parts.some((p) => p.length > 1)) return toast('Trace d’abord un itinéraire.');
      close();
      let scale = 25000;
      let base: Base = 'topo';
      wrap = document.createElement('div');
      wrap.className = 'print-wrap';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-label', 'Imprimer une carte à l’échelle');
      const seg = (name: string, aria: string, list: [string, string][], on: string): string =>
        `<div class="seg small" role="group" aria-label="${aria}">${list.map(([v, label]) => `<button type="button" data-print-${name.toLowerCase()}="${v}" aria-pressed="${v === on}">${label}</button>`).join('')}</div>`;
      wrap.innerHTML = `<div class="print-bar">
          <b>Imprimer à l’échelle</b>
          ${seg(
            'Scale',
            'Échelle',
            [
              ['25000', '1:25 000'],
              ['50000', '1:50 000'],
            ],
            '25000',
          )}
          ${seg(
            'Map',
            'Carte',
            [
              ['topo', 'Topographique'],
              ['screen', 'Comme à l’écran'],
            ],
            'topo',
          )}
          <label class="print-start">Départ <input type="time" value="${start}" data-print-start></label>
          ${seg('Pace', 'Rythme du groupe', PACES, String(pace))}
          <button type="button" class="pill primary" data-print-go>Imprimer</button>
          <button type="button" class="pill" data-print-close>Fermer</button>
        </div>
        <p class="print-note">Imprime en A4 à 100 % («\u00a0Taille réelle\u00a0», pas «\u00a0Ajuster à la page\u00a0»)\u00a0: 4 cm sur la feuille font alors 1 km au 1:25 000, 2 km au 1:50 000. <span class="print-off" hidden>La ligne sort de cette feuille\u00a0: essaie le 1:50 000.</span></p>
        <article class="print-sheet loading"><p class="print-wait">Dessin de la carte…</p></article>
        <article class="print-sheet print-plan" hidden></article>`;
      document.body.append(wrap);
      // While the sheet is open, the browser's own Print menu prints it alone too.
      document.body.classList.add('printing');
      wrap.querySelector<HTMLElement>('[data-print-go]')?.focus();
      fit();
      window.addEventListener('resize', fit);
      wrap.addEventListener('click', (e) => {
        if (closest(e, '[data-print-close]')) return close();
        if (closest(e, '[data-print-go]')) {
          if (wrap?.querySelector('.print-sheet.loading')) return toast('La carte est encore en cours de dessin.');
          return window.print();
        }
        const p = closest(e, '[data-print-pace]');
        if (p) {
          pace = Number(p.dataset.printPace);
          for (const btn of wrap?.querySelectorAll<HTMLElement>('[data-print-pace]') ?? [])
            btn.setAttribute('aria-pressed', String(btn === p));
          return drawPlan();
        }
        const s = closest(e, '[data-print-scale]')?.dataset.printScale;
        const b = closest(e, '[data-print-map]')?.dataset.printMap as Base | undefined;
        if (!s && !b) return;
        if (s) scale = Number(s);
        if (b) base = b;
        for (const btn of wrap?.querySelectorAll<HTMLElement>('[data-print-scale], [data-print-map]') ?? [])
          btn.setAttribute(
            'aria-pressed',
            String(btn.dataset.printScale === String(scale) || btn.dataset.printMap === base),
          );
        void render(parts, title, activity, scale, base);
      });
      wrap.addEventListener('input', (e) => {
        if (!(e.target instanceof HTMLInputElement) || !('printStart' in e.target.dataset) || !e.target.value) return;
        start = e.target.value;
        drawPlan();
      });
      wrap.addEventListener('keydown', (e) => e.key === 'Escape' && close());
      void render(parts, title, activity, scale, base);
    },
  };
}
