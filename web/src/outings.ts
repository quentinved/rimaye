// A recording made into an outing, or into a route others can follow: cut to the day itself, told, then sent to
// Rimaye's map (the owner reads it first, POST /api/contributions) or copied to Camptocamp or Skitour. It comes from a
// GPS file, or from the iPhone app's Activities (ios/Versant/MapScreen.swift). Everything stays on this device until
// it is sent.
import type { Map as MapLibreMap, Marker } from 'maplibre-gl';
import { camptocamp, clock, durations, figures, skitour } from './elsewhere.ts';
import type { Outing } from './elsewhere.ts';
import { scaleOf } from './filters.ts';
import { formatDuration, haversine, parseTrace, toGPX } from './geo.ts';
import type { TracePoint } from './geo.ts';
import { geojsonSource } from './map.ts';
import { cutTrace, moveMark, suggestMarks, thinTrace } from './marks.ts';
import type { MarkName, Marks, Phase } from './marks.ts';
import { contribute, contributionState } from './sites/versant.ts';
import { terrainAt } from './terrain.ts';
import type { DocRef, View } from './types.ts';
import {
  $,
  $$,
  CONDITIONS,
  ICON,
  activityColor,
  activityLabel,
  closest,
  escapeHtml,
  fitPadding,
  fmtDate,
  fmtKm,
  fmtM,
  readStored,
  toast,
  writeStored,
} from './ui.ts';

const STORE = 'versant.outings';
const AUTHOR = 'versant.author';
// shortcut: about 110 KB each in localStorage, so some forty recordings fit; IndexedDB when someone fills it.
const MOST_POINTS = 3000;

const MARKS: { name: MarkName; label: string; color: string }[] = [
  { name: 'start', label: 'Départ', color: '#16a34a' },
  { name: 'top', label: 'Sommet', color: '#e0344c' },
  { name: 'down', label: 'Début de la descente', color: '#8b5cf6' },
  { name: 'end', label: 'Arrivée', color: '#f59e0b' },
];
const upTo = (letter: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${letter}${i + 1}`);
/** The activities one can send, each with the grades of its scale (`rating_of` in api.rs). */
const GRADES: Record<string, readonly string[]> = {
  skitouring: scaleOf('ski')?.values ?? [],
  hiking: scaleOf('hiking')?.values ?? [],
  snowshoeing: upTo('R', 5),
  mountain_climbing: scaleOf('alpine')?.values ?? [],
  snow_ice_mixed: scaleOf('alpine')?.values ?? [],
  rock_climbing: scaleOf('rock')?.values ?? [],
  ice_climbing: upTo('', 7),
  via_ferrata: upTo('K', 6),
  mountain_biking: upTo('V', 5),
};
/** The iPhone app's sports that Camptocamp names otherwise. */
const SPORTS: Record<string, string> = { mountaineering: 'mountain_climbing', trail_running: 'hiking' };
const STATES = { new: 'En relecture', accepted: 'En ligne', refused: 'Pas retenue' } as const;

/** What the app hands over (`WebMapModel.publish`): the whole recording, with the cut made there. */
interface Handed {
  id: string;
  name: string;
  sport: string;
  segments: TracePoint[][];
  marks: Marks | null;
  followed: string | null;
}

const localDay = (seconds: number | null | undefined): string => {
  if (seconds == null) return '';
  const d = new Date(seconds * 1000);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};
const phaseText = (p: Phase): string =>
  [
    p.time === null ? '' : formatDuration(p.time / 3600),
    fmtKm(p.distance),
    p.gain ? `↑ ${fmtM(p.gain)}` : '',
    p.loss ? `↓ ${fmtM(p.loss)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

export interface OutingsOptions {
  navigate: (view: View) => void;
  /** Opens an itinerary's page. */
  open: (doc: DocRef) => void;
}
export interface Outings {
  /** The list in the Saved tab, and what became of the ones sent. */
  render(): void;
  /** The editor is the view open, or not: its trace is on the map while it is. */
  setActive(on: boolean): void;
  /** Opens the editor on a recording. False when it has nothing to cut. */
  edit(name: string, segments: TracePoint[][]): Promise<boolean>;
}

export function createOutings(map: MapLibreMap, { navigate, open }: OutingsOptions): Outings {
  let active = false;
  let now: Outing | null = null;
  /** The points of `now`, in one list: what its marks count. */
  let points: TracePoint[] = [];
  /** Where each point stands on the profile, 0 to 1: by the hour, or by the distance when nothing was timed. */
  let across: number[] = [];
  let pins: Marker[] = [];
  const page = $('#outing');

  // ---- On this device ----

  const read = (): Outing[] => {
    const kept = readStored<Outing[]>(STORE, []);
    return Array.isArray(kept) ? kept.filter((o) => typeof o?.id === 'string' && Array.isArray(o.trace)) : [];
  };
  function write(list: Outing[]): boolean {
    if (writeStored(STORE, list)) return true;
    toast('Impossible d’enregistrer\u00a0: le stockage du navigateur est plein ou bloqué.');
    return false;
  }
  function keep(o: Outing): void {
    const list = read();
    write(list.some((x) => x.id === o.id) ? list.map((x) => (x.id === o.id ? o : x)) : [o, ...list]);
  }

  function render(): void {
    const list = read();
    $('#outings-list').innerHTML = list.length
      ? list.map(row).join('')
      : '<li class="empty">Importe le GPX de ta montre ou de ton téléphone\u00a0: coupe-le, raconte la sortie, puis propose-la sur Rimaye ou copie-la sur Camptocamp ou Skitour.</li>';
  }
  function row(o: Outing): string {
    const id = escapeHtml(o.id);
    const { whole } = figures(o);
    const what = [
      o.kind === 'route' ? 'Topo' : activityLabel(o.activity),
      o.day && fmtDate(o.day),
      fmtKm(whole.distance),
      whole.gain && `↑ ${fmtM(whole.gain)}`,
      o.state ? STATES[o.state] : 'Brouillon',
    ];
    return `<li class="card-row">
      <button type="button" class="card" data-outing="${id}">
        <span class="card-bar" style="background:${activityColor(o.activity)}"></span>
        <span class="card-body"><b>${escapeHtml(o.title)}</b><small>${escapeHtml(what.filter(Boolean).join(' · '))}</small></span>
      </button>
      <button type="button" class="icon-btn" data-outing-delete="${id}" aria-label="Supprimer ${escapeHtml(o.title)}">${ICON.trash}</button>
    </li>`;
  }

  /** Asks what the owner made of the ones sent, and says so when it changed. */
  async function askStates(): Promise<void> {
    for (const { id, sent, state } of read()) {
      if (sent === undefined) continue;
      const said = await contributionState(sent).catch(() => null);
      if (!said || said === state) continue;
      const fresh = read().find((o) => o.id === id);
      if (!fresh || fresh.sent !== sent) continue;
      keep({ ...fresh, state: said });
      if (now?.id === id) {
        now.state = said;
        drawForm();
      }
      render();
    }
  }

  $('#outings-list').addEventListener('click', (e) => {
    const gone = closest(e, '[data-outing-delete]')?.dataset.outingDelete;
    if (gone) {
      const list = read();
      write(list.filter((o) => o.id !== gone));
      render();
      return toast('Sortie supprimée.', {
        label: 'Annuler',
        run: () => {
          write(list);
          render();
        },
      });
    }
    const o = read().find((x) => x.id === closest(e, '[data-outing]')?.dataset.outing);
    if (o) show(o);
  });

  // ---- Coming in ----

  /** A recording as the editor keeps it: light enough to store, with the terrain's altitudes when it has none. */
  async function ready(segments: TracePoint[][]): Promise<TracePoint[][]> {
    const trace = thinTrace(segments, MOST_POINTS).filter((s) => s.length > 1);
    if (trace.some((s) => s.some((p) => p[2] !== null))) return trace;
    return Promise.all(
      trace.map(async (s) => {
        const ground = await terrainAt(s.map(([lon, lat]) => [lon, lat] as const));
        return s.map(([lon, lat, , time], i): TracePoint => {
          const e = ground[i]?.e;
          return [lon, lat, e !== undefined && Number.isFinite(e) ? Math.round(e) : null, time];
        });
      }),
    );
  }

  async function edit(name: string, segments: TracePoint[][]): Promise<boolean> {
    const trace = await ready(segments);
    const all = trace.flat();
    // shortcut: a file says no sport, so it is a ski tour in winter and a hike in summer until its owner says.
    const activity = document.body.dataset.season === 'winter' ? 'skitouring' : 'hiking';
    const marks = suggestMarks(all, activity);
    if (!marks) return false;
    const day = localDay(all[marks.start]?.[3]);
    const o: Outing = {
      id: crypto.randomUUID(),
      kind: 'outing',
      title: name,
      activity,
      day,
      text: '',
      condition: '',
      grade: '',
      trace,
      marks,
    };
    keep(o);
    show(o);
    return true;
  }

  async function fromApp(h: Handed): Promise<void> {
    const kept = read().find((o) => o.id === h.id);
    // Sent already: what was sent is what is shown.
    if (kept?.sent !== undefined && kept.state !== 'refused') return show(kept);
    const trace = await ready(h.segments);
    const all = trace.flat();
    const activity = SPORTS[h.sport] ?? h.sport;
    // The app's marks count every point it recorded; here some were left out.
    const whole = h.segments.flat();
    const near = (rank: number): number => {
      const at = whole[rank];
      if (!at) return 0;
      let best = 0;
      const far = (p: TracePoint): number =>
        at[3] !== null && p[3] !== null ? Math.abs(p[3] - at[3]) : haversine([p[0], p[1]], [at[0], at[1]]);
      all.forEach((p, i) => {
        if (far(p) < far(all[best]!)) best = i;
      });
      return best;
    };
    const marks = h.marks
      ? { start: near(h.marks.start), top: near(h.marks.top), down: near(h.marks.down), end: near(h.marks.end) }
      : suggestMarks(all, activity);
    if (!marks || marks.start >= marks.end) return toast('Cette activité est trop courte pour en faire une sortie.');
    const o: Outing = {
      // What was already written here stays: the app brings the trace and its cut.
      ...(kept ?? {
        kind: 'outing',
        title: h.name,
        activity: activity in GRADES ? activity : 'hiking',
        day: localDay(all[marks.start]?.[3]),
        text: '',
        condition: '',
        grade: '',
      }),
      id: h.id,
      trace,
      marks,
      ...(h.followed && { followed: h.followed }),
    };
    keep(o);
    show(o);
  }
  window.addEventListener('versant:activity', (e) => {
    e.preventDefault(); // the app knows by this that the page can take it
    void fromApp((e as CustomEvent<Handed>).detail);
  });

  const file = $<HTMLInputElement>('#outing-import');
  $('#outing-import-button').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const gpx = file.files?.[0];
    file.value = '';
    if (!gpx) return;
    const { name, segments } = parseTrace(await gpx.text());
    if (!(await edit(name, segments))) toast('Ce fichier n’a pas de trace utilisable.');
  });

  // ---- The editor ----

  function show(o: Outing): void {
    now = o;
    points = o.trace.flat();
    const [first, last] = [points[0]!, points.at(-1)!];
    if (points.every((p) => p[3] !== null) && last[3]! > first[3]!)
      across = points.map((p) => (p[3]! - first[3]!) / (last[3]! - first[3]!));
    else {
      let along = 0;
      const metres = points.map((p, i) => {
        const before = points[i - 1];
        return (along += before ? haversine([before[0], before[1]], [p[0], p[1]]) : 0);
      });
      across = metres.map((m) => m / (along || 1));
    }
    page.innerHTML = `
      <header class="detail-head"><h2 tabindex="-1"></h2></header>
      <p class="hint">Fais glisser les repères sur le profil\u00a0: ce qui est avant le départ et après l’arrivée est coupé.</p>
      <div class="cut" id="cut">${profileSvg()}<i class="cut-off"></i><i class="cut-off"></i>${MARKS.map(
        (m) =>
          `<button type="button" class="cut-handle" role="slider" data-mark="${m.name}" style="--c:${m.color}" aria-label="${m.label}" aria-valuemin="0" aria-valuemax="${points.length - 1}"></button>`,
      ).join('')}</div>
      <ul class="cut-marks">${MARKS.map(
        (m) => `<li><i class="dot" style="background:${m.color}"></i><span>${m.label}</span><b data-at="${m.name}"></b>
          <button type="button" class="icon-btn" data-step="-1" data-of="${m.name}" aria-label="${m.label}\u00a0: plus tôt">−</button>
          <button type="button" class="icon-btn" data-step="1" data-of="${m.name}" aria-label="${m.label}\u00a0: plus tard">+</button></li>`,
      ).join('')}</ul>
      <div class="button-row">
        <button type="button" class="pill" data-cut="suggest" title="Retire la voiture et les longs arrêts aux deux bouts, trouve le point le plus haut">Repérer tout seul</button>
        <button type="button" class="pill" data-cut="whole">Tout garder</button>
      </div>
      <dl class="cut-phases"></dl>
      <form id="outing-form" class="outing-form"></form>`;
    drawForm();
    draw();
    navigate('outing');
    if (active) fit();
    void askStates();
  }

  function profileSvg(): string {
    const known = points.flatMap((p) => (p[2] === null ? [] : [p[2]]));
    if (!known.length) return '<svg viewBox="0 0 1000 100" aria-hidden="true"></svg>';
    const low = known.reduce((a, b) => Math.min(a, b));
    const tall = Math.max(50, known.reduce((a, b) => Math.max(a, b)) - low);
    let last = low;
    const line = points
      .map((p, i) => {
        last = p[2] ?? last;
        return `${(across[i]! * 1000).toFixed(1)},${(95 - ((last - low) / tall) * 85).toFixed(1)}`;
      })
      .join(' ');
    return `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,100 ${line} 1000,100"/></svg>`;
  }

  const said = (i: number): string => {
    const p = points[i];
    return [p?.[3] == null ? '' : clock(p[3]), p?.[2] == null ? '' : fmtM(p[2])].filter(Boolean).join(' · ');
  };

  /** Everything the marks change: the profile, the figures, the map. */
  function draw(): void {
    const o = now;
    if (!o) return;
    const { marks } = o;
    const percent = (i: number): string => `${(across[i]! * 100).toFixed(2)}%`;
    for (const { name } of MARKS) {
      const handle = $(`[data-mark="${name}"]`, page);
      handle.style.left = percent(marks[name]);
      handle.setAttribute('aria-valuenow', String(marks[name]));
      handle.setAttribute('aria-valuetext', said(marks[name]));
      $(`[data-at="${name}"]`, page).textContent = said(marks[name]);
    }
    const [before, after] = $$('.cut-off', page);
    before!.style.width = percent(marks.start);
    after!.style.left = percent(marks.end);
    const f = figures(o);
    $('.cut-phases', page).innerHTML = (
      [
        ['Montée', f.up],
        ['Au sommet', f.rest],
        ['Descente', f.down],
        ['En tout', f.whole],
      ] as const
    )
      .map(([label, p]) => `<div><dt>${label}</dt><dd>${phaseText(p)}</dd></div>`)
      .join('');
    drawMap();
  }

  function drawMap(): void {
    for (const p of pins) p.remove();
    const o = active ? now : null;
    const line = (segments: TracePoint[][], off: boolean) =>
      segments
        .filter((s) => s.length > 1)
        .map((s) => ({
          type: 'Feature' as const,
          geometry: { type: 'LineString' as const, coordinates: s.map(([lon, lat]) => [lon, lat]) },
          properties: { off, color: activityColor(o?.activity) },
        }));
    const last = points.length - 1;
    geojsonSource(map, 'outing').setData({
      type: 'FeatureCollection',
      features: o
        ? [
            ...line(cutTrace(o.trace, { ...o.marks, start: 0, end: o.marks.start }), true),
            ...line(cutTrace(o.trace, { ...o.marks, start: o.marks.end, end: last }), true),
            ...line(cutTrace(o.trace, o.marks), false),
          ]
        : [],
    });
    pins = o
      ? MARKS.map(({ name, label, color }) => {
          const el = document.createElement('div');
          el.className = 'cut-pin';
          el.style.background = color;
          el.title = label;
          const [lon, lat] = points[o.marks[name]]!;
          return new maplibregl.Marker({ element: el, opacityWhenCovered: '1' }).setLngLat([lon, lat]).addTo(map);
        })
      : [];
  }

  function fit(): void {
    if (!now) return;
    const [one, ...rest] = cutTrace(now.trace, now.marks).flat();
    if (!one) return;
    const at = new maplibregl.LngLatBounds([one[0], one[1]], [one[0], one[1]]);
    for (const [lon, lat] of rest) at.extend([lon, lat]);
    // A summit stands nearer the camera than the valley the zoom is worked out for: a fifth more all around.
    const [w, s, e, n] = [at.getWest(), at.getSouth(), at.getEast(), at.getNorth()];
    const [dx, dy] = [(e - w) / 5, (n - s) / 5];
    const camera = { padding: fitPadding(), maxZoom: 14.5, pitch: 0, bearing: 0 };
    map.fitBounds([w - dx, s - dy, e + dx, n + dy], { ...camera, duration: 1200, essential: true });
  }

  function set(marks: Marks, done = true): void {
    if (!now) return;
    const { start } = now.marks;
    now.marks = marks;
    // Cut past midnight: the day follows, unless it was written by hand.
    if (now.day === localDay(points[start]?.[3])) {
      now.day = localDay(points[marks.start]?.[3]);
      const day = page.querySelector<HTMLInputElement>('[name="day"]');
      if (day) day.value = now.day;
    }
    if (done) keep(now);
    draw();
  }
  /** The rank nearest to a place across the profile. */
  function rankAt(x: number): number {
    let [low, high] = [0, across.length - 1];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (across[mid]! < x) low = mid + 1;
      else high = mid;
    }
    return low > 0 && x - across[low - 1]! < across[low]! - x ? low - 1 : low;
  }
  /** One step earlier or later: a minute, or a two-hundredth of a trace without hours. */
  function step(name: MarkName, way: number): void {
    if (!now) return;
    const from = now.marks[name];
    const time = points[from]?.[3];
    let to = from + way * (time == null ? Math.ceil(points.length / 200) : 1);
    while (time != null && points[to]?.[3] != null && Math.abs(points[to]![3]! - time) < 60) to += way;
    set(moveMark(now.marks, name, to, points));
  }

  page.addEventListener('pointerdown', (e) => {
    const handle = closest(e, '[data-mark]');
    const name = handle?.dataset.mark as MarkName | undefined;
    if (!handle || !name) return;
    const { left, width } = $('#cut').getBoundingClientRect();
    handle.setPointerCapture(e.pointerId);
    const move = (at: PointerEvent): void => {
      if (now) set(moveMark(now.marks, name, rankAt((at.clientX - left) / width), points), false);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener(
      'lostpointercapture',
      () => {
        handle.removeEventListener('pointermove', move);
        if (now) keep(now);
      },
      { once: true },
    );
  });
  page.addEventListener('keydown', (e) => {
    const name = closest(e, '[data-mark]')?.dataset.mark as MarkName | undefined;
    const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (!name || !way) return;
    e.preventDefault();
    step(name, way);
  });

  // ---- What it was, and where it goes ----

  function drawForm(): void {
    const o = now;
    if (!o) return;
    $('.detail-head h2', page).textContent = o.title;
    const outing = o.kind === 'outing';
    const options = (list: [string, string][], picked: string): string =>
      list
        .map(([v, l]) => `<option value="${escapeHtml(v)}"${v === picked ? ' selected' : ''}>${escapeHtml(l)}</option>`)
        .join('');
    const kind = (k: Outing['kind'], label: string): string =>
      `<button type="button" data-kind="${k}" aria-pressed="${o.kind === k}">${label}</button>`;
    const conditions = Object.entries(CONDITIONS).map(([k, c]): [string, string] => [k, c?.label ?? k]);
    $('#outing-form').innerHTML = `
      <div class="seg" role="group" aria-label="Ce que tu écris">${kind('outing', 'Une sortie')}${kind('route', 'Un topo')}</div>
      <p class="hint">${outing ? 'Ce que tu as fait ce jour-là, et les conditions trouvées.' : 'L’itinéraire décrit pour ceux qui voudront le faire.'}</p>
      <label class="field"><span>Titre</span><input name="title" required minlength="3" maxlength="120" value="${escapeHtml(o.title)}"></label>
      <label class="field"><span>Activité</span><select name="activity">${options(
        Object.keys(GRADES).map((a) => [a, activityLabel(a)]),
        o.activity,
      )}</select></label>
      ${
        outing
          ? `<label class="field"><span>Jour</span><input name="day" type="date" required max="${localDay(Date.now() / 1000)}" value="${escapeHtml(o.day)}"></label>
      <label class="field"><span>Conditions</span><select name="condition">${options([['', 'Pas dites'], ...conditions], o.condition)}</select></label>`
          : ''
      }
      <label class="field"><span>Cotation</span><select name="grade">${options([['', 'Pas cotée'], ...(GRADES[o.activity] ?? []).map((g): [string, string] => [g, g])], o.grade)}</select></label>
      <label class="field"><span>${outing ? 'Récit et conditions' : 'Itinéraire'}</span><textarea name="text" rows="5" maxlength="9500" placeholder="${outing ? 'La neige, le terrain, ce qu’il faut savoir' : 'L’accès, la montée, les passages clés, la descente'}">${escapeHtml(o.text)}</textarea></label>
      <h3 class="section-title">Sur la carte de Rimaye</h3>
      ${publishing(o)}
      <h3 class="section-title">Copier ailleurs</h3>
      <div class="button-row">
        <button type="button" class="pill" data-copy="c2c">Camptocamp</button>
        <button type="button" class="pill" data-copy="skitour">Skitour</button>
        <button type="button" class="pill" data-copy="gpx">GPX coupé</button>
      </div>
      <div id="outing-boxes"></div>`;
  }

  function publishing(o: Outing): string {
    if (o.state === 'accepted')
      return `<p class="hint">En ligne, sur la carte pour tout le monde.</p><div class="button-row"><button type="button" class="pill primary" data-published>Voir sa page</button></div>`;
    if (o.state === 'new')
      return '<p class="hint">Envoyée\u00a0: elle est relue avant d’apparaître sur la carte. Tu verras ici quand elle est en ligne.</p>';
    return `${o.state === 'refused' ? '<p class="hint">Pas retenue cette fois. Tu peux la corriger et la renvoyer.</p>' : ''}
      <p class="hint">Elle est relue, puis tout le monde la voit. La trace part du départ et s’arrête à l’arrivée que tu as marqués, sans les heures\u00a0: si l’un des deux est chez toi, coupe plus loin.</p>
      <label class="field"><span>Ton nom ou ton pseudo, pour te citer</span><input name="author" maxlength="80" autocomplete="nickname" value="${escapeHtml(readStored(AUTHOR, ''))}"></label>
      <label class="field"><span>Ton email, pour te répondre (facultatif)</span><input name="email" type="email" autocomplete="email"></label>
      <label class="propose-agree"><input type="checkbox" name="agreed" required><span>Je l’ai parcourue moi-même, et je la partage sous <a href="https://creativecommons.org/licenses/by-sa/4.0/deed.fr" target="_blank" rel="noopener">CC BY-SA 4.0</a>\u00a0: chacun pourra la voir et la réutiliser en me citant.</span></label>
      <div class="button-row"><button type="submit" class="pill primary">Proposer sur Rimaye</button></div>`;
  }

  function download(o: Outing): void {
    const url = URL.createObjectURL(
      new Blob([toGPX(o.title, cutTrace(o.trace, o.marks))], { type: 'application/gpx+xml' }),
    );
    const name = `${o.title.replace(/[^\p{L}\p{N}-]+/gu, '_')}.gpx`;
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function copyTo(o: Outing, where: string | undefined): void {
    if (where === 'gpx') return download(o);
    if (where === 'c2c') {
      const { href, text } = camptocamp(o);
      window.open(href, '_blank', 'noopener');
      if (o.kind === 'route') download(o);
      if (!text) void navigator.clipboard?.writeText(o.text);
      return toast(
        [
          'Camptocamp s’ouvre, prérempli.',
          o.kind === 'route' && 'Ajoute-y le GPX que tu viens de télécharger.',
          !text && 'Ton texte est trop long pour le lien\u00a0: il est copié, colle-le dans la description.',
        ]
          .filter(Boolean)
          .join(' '),
      );
    }
    const { href, boxes } = skitour(o);
    $('#outing-boxes').innerHTML = `
      <p class="hint">Skitour ne se préremplit pas\u00a0: ouvre son formulaire, puis copie chaque case. Le GPX coupé se joint à la fin.</p>
      <ul class="copy-boxes">${boxes
        .map(
          ([label, text]) =>
            `<li><small>${escapeHtml(label)}</small><p>${escapeHtml(text)}</p><button type="button" class="pill" data-copy-text="${escapeHtml(text)}" aria-label="Copier\u00a0: ${escapeHtml(label)}">Copier</button></li>`,
        )
        .join('')}</ul>
      <div class="button-row"><a class="pill" href="${href}" target="_blank" rel="noopener">Ouvrir Skitour</a></div>`;
  }

  page.addEventListener('click', (e) => {
    const o = now;
    const b = closest<HTMLButtonElement>(e, 'button');
    if (!o || !b) return;
    const d = b.dataset;
    if (d.of) return step(d.of as MarkName, Number(d.step));
    if (d.cut) {
      const whole = suggestMarks(points, o.activity) ?? o.marks;
      set(d.cut === 'suggest' ? whole : { ...whole, start: 0, end: points.length - 1 });
      return fit();
    }
    if (d.kind) {
      o.kind = d.kind === 'route' ? 'route' : 'outing';
      keep(o);
      return drawForm();
    }
    if (d.published !== undefined && o.sent !== undefined) return open({ source: 'rimaye', kind: o.kind, id: o.sent });
    if (d.copy) return copyTo(o, d.copy);
    if (d.copyText !== undefined)
      navigator.clipboard.writeText(d.copyText).then(
        () => (b.textContent = 'Copié'),
        () => toast('Impossible de copier\u00a0: sélectionne le texte à la main.'),
      );
  });

  page.addEventListener('change', (e) => {
    const box = e.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const o = now;
    const value = box.value.trim();
    if (!o) return;
    if (box.name === 'author') writeStored(AUTHOR, value);
    if (box.name === 'title' || box.name === 'text' || box.name === 'day' || box.name === 'grade') o[box.name] = value;
    else if (box.name === 'condition') o.condition = value;
    else if (box.name === 'activity') {
      o.activity = value;
      if (!GRADES[value]?.includes(o.grade)) o.grade = '';
      drawForm();
      drawMap();
    } else return;
    $('.detail-head h2', page).textContent = o.title;
    keep(o);
  });

  page.addEventListener('submit', (e) => {
    e.preventDefault();
    const o = now;
    if (!o) return;
    const form = new FormData($<HTMLFormElement>('#outing-form'));
    const word = (k: string): string => String(form.get(k) ?? '').trim();
    const { whole, high } = figures(o);
    const top = points[o.marks.top]!;
    const send = $<HTMLButtonElement>('[type="submit"]', page);
    send.disabled = true;
    contribute({
      kind: o.kind,
      title: o.title,
      activity: o.activity,
      day: o.kind === 'outing' ? o.day : null,
      // How long it took, never at what hour: the page is everyone's.
      text: [o.text, durations(o)].filter(Boolean).join('\n\n'),
      condition: o.kind === 'outing' ? o.condition : '',
      grade: o.grade,
      line: {
        type: 'MultiLineString',
        coordinates: cutTrace(o.trace, o.marks)
          .filter((s) => s.length > 1)
          .map((s) => s.map(([lon, lat]) => [lon, lat])),
      },
      top: [top[0], top[1]],
      elevation_max: high === null ? null : Math.round(high),
      height_diff_up: high === null ? null : Math.round(whole.gain),
      author: word('author'),
      email: word('email'),
      agreed: form.get('agreed') === 'on',
    })
      .then(
        (id) => {
          Object.assign(o, { sent: id, state: 'new' });
          keep(o);
          if (now === o) drawForm();
          toast('Merci\u00a0! Elle part en relecture, puis sur la carte.');
        },
        (err: unknown) => toast(`Pas envoyée\u00a0: ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => (send.disabled = false));
  });

  return {
    render() {
      render();
      void askStates();
    },
    setActive(on) {
      if (on === active) return;
      active = on;
      drawMap();
      if (on) fit();
    },
    edit,
  };
}
