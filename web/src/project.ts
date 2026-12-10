// A project: several lines seen together, in the order they are done, each joined to the next by bike, on foot
// or by car. A line comes from an itinerary's page or from the person's own saved ones. One project, kept on
// this device (localStorage), listed in the Saved tab and drawn on the map while that tab is open.
import { decodeLine, formatDuration, haversine } from './geo.ts';
import type { LngLat } from './geo.ts';
import { linkText } from './route.ts';
import { DISCIPLINES } from './routing.ts';
import { linkBetween } from './sites/brouter.ts';
import { driveBetween } from './sites/osrm.ts';
import {
  $,
  activityColor,
  activityLabel,
  closest,
  escapeHtml,
  fitPadding,
  fmtKm,
  fmtM,
  ICON,
  readStored,
  sourceBadge,
  toast,
  writeStored,
} from './ui.ts';
import type { GeoJSONSource, Map as MapLibreMap, Marker } from 'maplibre-gl';
import type { DocRef } from './types.ts';

/** How one goes from a line to the next. */
export type LinkMode = 'bike' | 'foot' | 'drive';

/** The way from a stage to the next, as a routing site found it. */
export interface Link {
  mode: LinkMode;
  /** The stage it leads to and the end it left from: found for other ends, it is no longer the way. */
  to: string;
  through: boolean;
  /** Its line as text (`encodeLine` in geo.ts). */
  line: string;
  /** Metres. */
  distance: number;
  /** Metres climbed; null by car. */
  gain: number | null;
  /** Seconds, without a stop. */
  duration: number;
}

/** One line of a project. */
export interface Stage {
  id: string;
  name: string;
  /** What colours it: the activity as Camptocamp names it, or the planner's discipline. */
  activity?: string;
  /** Its line as text (`encodeLine` in geo.ts). */
  line: string;
  /** Metres climbed, as its page or the planner said; null when neither did. */
  gain: number | null;
  /** The itinerary's page, for a line of the catalogue. */
  doc?: DocRef;
  /** How the next stage is reached, once said. */
  next?: LinkMode;
  /** A traverse: the next stage is reached from where its line ends, not from where it started. */
  through?: boolean;
  link?: Link;
}

/** What a project adds up to. */
export interface Totals {
  /** Metres climbed on the lines that say theirs, and on the ways between them by bike and on foot. */
  gain: number;
  /** How many lines do not say what they climb. */
  silent: number;
  /** Metres and seconds between the lines, by the way they are travelled. */
  links: Partial<Record<LinkMode, { distance: number; duration: number }>>;
}

/** A line to put in the project. */
export interface ProjectLine {
  name: string;
  activity?: string;
  parts: readonly (readonly LngLat[])[];
  gain: number | null;
  doc?: DocRef;
}

const points = (line: string): LngLat[] => (decodeLine(line) ?? []).flat();

/** Where a line starts and where it stops; null for one without two points. */
export function ends(line: string): { start: LngLat; far: LngLat } | null {
  const all = points(line);
  const start = all[0];
  const far = all.at(-1);
  return start && far && all.length > 1 ? { start, far } : null;
}

/** Where the next stage is reached from: the start, where a climb comes back to, or the far end of a traverse. */
export function leaves(stage: Pick<Stage, 'line' | 'through'>): LngLat | null {
  const e = ends(stage.line);
  return e && (stage.through ? e.far : e.start);
}

/** Where a line's number sits on the map: its point farthest from its start. */
// shortcut: stands for the summit, which it is on a climb drawn up or up and back; on a traverse it is the far
// end. Read the highest point off the terrain when the number has to sit on the top.
export function farthest(line: string): LngLat | null {
  const all = points(line);
  const start = all[0];
  if (!start) return null;
  let best = start;
  let reach = 0;
  for (const p of all) {
    const d = haversine(start, p);
    if (d > reach) [best, reach] = [p, d];
  }
  return best;
}

/** The list with the item at `from` moved to `to`; the same list when either is not a place in it. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [item] = out.splice(from, 1);
  if (item === undefined || to < 0 || to > out.length) return [...list];
  out.splice(to, 0, item);
  return out;
}

/** The stages without the links that no longer join what they were found for: another stage comes next, another
 *  way of going was picked, or the stage is left from its other end. */
export const pruned = (stages: readonly Stage[]): Stage[] =>
  stages.map((s, i) => {
    const { link, ...bare } = s;
    const fits = link && link.to === stages[i + 1]?.id && link.mode === s.next && link.through === !!s.through;
    return fits ? s : bare;
  });

/** The places in the list of the stages whose way to the next one is still to find. */
export const unlinked = (stages: readonly Stage[]): number[] =>
  stages.flatMap((s, i) => (s.next && !s.link && stages[i + 1] ? [i] : []));

export function totals(stages: readonly Stage[]): Totals {
  const out: Totals = { gain: 0, silent: 0, links: {} };
  for (const s of stages) {
    if (s.gain === null) out.silent++;
    out.gain += (s.gain ?? 0) + (s.link?.gain ?? 0);
    if (!s.link) continue;
    const sum = (out.links[s.link.mode] ??= { distance: 0, duration: 0 });
    sum.distance += s.link.distance;
    sum.duration += s.link.duration;
  }
  return out;
}

const STORE = 'versant.project';
// Characters a line may take on the device: 3 m of detail for nearly every line, less for a very long one.
const LINE_MAX = 20000;
// Further apart than this, the two ends of a line are two places to leave from.
const TRAVERSE_M = 300;

// `none`: what is said when the routing site gives no way, which is not a word on the ground itself.
const LINKS: Record<LinkMode, { label: string; color: string; none: string }> = {
  bike: { label: 'Vélo', color: '#1f9d55', none: 'BRouter n’a trouvé aucun chemin à vélo' },
  foot: { label: 'À pied', color: '#f0772a', none: 'BRouter n’a trouvé aucun chemin par les sentiers' },
  drive: { label: 'Voiture', color: '#2f6fdf', none: 'OSRM n’a trouvé aucune route' },
};
const isMode = (v: string | undefined): v is LinkMode => v !== undefined && v in LINKS;

interface Stored {
  name: string;
  stages: Stage[];
}

// Whatever another version of the app, or a hand, left there: only stages that can still be drawn.
function read(): Stored {
  const kept = readStored<Partial<Stored> | null>(STORE, null);
  const stages = Array.isArray(kept?.stages) ? kept.stages : [];
  return {
    name: typeof kept?.name === 'string' ? kept.name : '',
    stages: stages.filter(
      (s) => typeof s?.id === 'string' && typeof s.name === 'string' && typeof s.line === 'string' && ends(s.line),
    ),
  };
}

const look = (activity: string | undefined): { label: string; color: string } =>
  (DISCIPLINES as Record<string, { label: string; color: string } | undefined>)[activity ?? ''] ?? {
    label: activity ? activityLabel(activity) : '',
    color: activityColor(activity),
  };

const linkFacts = (l: Link): string =>
  [fmtKm(l.distance), l.gain === null ? '' : `↑ ${fmtM(l.gain)}`, formatDuration(l.duration / 3600)]
    .filter(Boolean)
    .join(' · ');

export interface ProjectOptions {
  /** Opens an itinerary's page. */
  open: (doc: DocRef) => void;
  /** Its lines came on the map, or left it. */
  onShown: () => void;
}

export interface Project {
  /** Puts a line at the end of the project. */
  add(line: ProjectLine): void;
  /** The Saved tab is open, or not: the project is on the map while it is. */
  setActive(on: boolean): void;
  /** True while its lines are on the map. */
  readonly shown: boolean;
}

export function createProject(map: MapLibreMap, { open, onShown }: ProjectOptions): Project {
  let active = false;
  let shown = false;
  let pins: Marker[] = [];
  /** The stage whose way to the next one is being asked for. */
  let finding: string | null = null;

  const nameBox = $<HTMLInputElement>('#project-name');
  nameBox.value = read().name;
  nameBox.addEventListener('change', () => save({ ...read(), name: nameBox.value.trim() }));

  function save(next: Stored): boolean {
    if (!writeStored(STORE, { ...next, stages: pruned(next.stages) })) {
      toast('Impossible d’enregistrer\u00a0: le stockage du navigateur est plein ou bloqué.');
      return false;
    }
    render();
    void findLinks();
    return true;
  }

  // One at a time: the routing sites are shared community servers.
  async function findLinks(): Promise<void> {
    if (finding) return;
    let found = false;
    for (;;) {
      const { stages } = read();
      const i = unlinked(stages)[0];
      const from = i === undefined ? undefined : stages[i];
      const to = i === undefined ? undefined : stages[i + 1];
      if (!from || !to) break;
      finding = from.id;
      render();
      const link = await find(from, to);
      // FOSSGIS asks for one request a second at most on its OSRM server.
      if (from.next === 'drive') await new Promise<void>((done) => setTimeout(done, 1000));
      finding = null;
      // The project may have changed while the site answered: the stage is looked up again, and a link that no
      // longer fits is pruned on the way to the device. Without a way, the choice is given back.
      const now = read();
      const settled = now.stages.map((s): Stage => {
        if (s.id !== from.id) return s;
        if (link) return { ...s, link };
        const { next: _, ...unsaid } = s;
        return s.next === from.next ? unsaid : s;
      });
      writeStored(STORE, { ...now, stages: pruned(settled) });
      found ||= !!link;
      if (!link && from.next)
        toast(`${LINKS[from.next].none} de «\u00a0${from.name}\u00a0» à «\u00a0${to.name}\u00a0».`);
    }
    render();
    // A way just found often runs far outside what was in view: the whole project is framed again.
    if (found && active) fitAll(read().stages);
  }

  async function find(from: Stage, to: Stage): Promise<Link | null> {
    const a = leaves(from);
    const b = ends(to.line)?.start;
    const mode = from.next;
    if (!a || !b || !mode) return null;
    try {
      const found =
        mode === 'drive'
          ? await driveBetween(a, b).then((r) => ({ ...r, coords: r.geometry.coordinates, gain: null }))
          : await linkBetween(a, b, mode);
      const line = linkText([found.coords], LINE_MAX);
      if (!line) return null;
      return {
        mode,
        to: to.id,
        through: !!from.through,
        line,
        distance: found.distance,
        gain: found.gain,
        duration: found.duration,
      };
    } catch {
      return null;
    }
  }

  function linkRow(s: Stage, next: Stage): string {
    const e = ends(s.line);
    const from = leaves(s);
    const to = ends(next.line)?.start;
    const apart = from && to ? haversine(from, to) : 0;
    // Two lines from the same car park or hut: nothing to travel between them.
    const together = apart < TRAVERSE_M && !s.link;
    const said =
      finding === s.id
        ? 'Recherche du trajet…'
        : s.link
          ? linkFacts(s.link)
          : together
            ? 'La ligne suivante part du même endroit.'
            : `${fmtKm(apart)} à vol d’oiseau jusqu’au départ suivant. Comment y vas-tu\u202f?`;
    const choices = together
      ? ''
      : Object.entries(LINKS)
          .map(
            ([mode, { label }]) =>
              `<button type="button" data-do="${mode}" data-stage="${escapeHtml(s.id)}" aria-pressed="${s.next === mode}">${label}</button>`,
          )
          .join('');
    const traverse =
      e && haversine(e.start, e.far) > TRAVERSE_M
        ? `<label><input type="checkbox" data-through="${escapeHtml(s.id)}"${s.through ? ' checked' : ''}> Une traversée\u00a0: repartir de là où cette ligne finit</label>`
        : '';
    return `<li class="project-link"${s.next ? ` style="border-color:${LINKS[s.next].color}"` : ''}>
      ${choices && `<div class="seg small" role="group" aria-label="Comment tu vas de ${escapeHtml(s.name)} à ${escapeHtml(next.name)}">${choices}</div>`}
      <small>${escapeHtml(said)}</small>${traverse}
    </li>`;
  }

  function render(): void {
    const { stages } = read();
    $('#project').hidden = !stages.length;
    $('#project-empty').hidden = stages.length > 0;
    const sum = totals(stages);
    const between = Object.entries(sum.links).map(
      ([mode, l]) =>
        `${LINKS[mode as LinkMode].label.toLowerCase()} ${fmtKm(l.distance)}, ${formatDuration(l.duration / 3600)}`,
    );
    $('#project-totals').textContent = [
      `${stages.length} ligne${stages.length > 1 ? 's' : ''}`,
      `↑ ${fmtM(sum.gain)}${sum.silent ? ` (${sum.silent} non comptée${sum.silent > 1 ? 's' : ''}\u00a0: pas de dénivelé sur la fiche)` : ''}`,
      ...between,
    ].join(' · ');
    $('#project-stages').innerHTML = stages
      .map((s, i) => {
        const { label, color } = look(s.activity);
        const what = [label, s.gain === null ? '' : `↑ ${fmtM(s.gain)}`, s.doc ? '' : 'Ta ligne']
          .filter(Boolean)
          .join(' · ');
        const id = escapeHtml(s.id);
        const name = escapeHtml(s.name);
        const next = stages[i + 1];
        return `<li class="card-row">
          <button type="button" class="card" data-do="open" data-stage="${id}">
            <span class="card-bar" style="background:${color}"></span>
            <span class="card-body"><b>${i + 1} · ${name}</b><small>${escapeHtml(what)}</small></span>
            ${s.doc ? sourceBadge(s.doc.source) : ''}
          </button>
          <button type="button" class="icon-btn" data-do="up" data-stage="${id}" aria-label="Avancer ${name}"${i ? '' : ' disabled'}>▲</button>
          <button type="button" class="icon-btn" data-do="down" data-stage="${id}" aria-label="Reculer ${name}"${next ? '' : ' disabled'}>▼</button>
          <button type="button" class="icon-btn" data-do="remove" data-stage="${id}" aria-label="Retirer ${name} du projet">${ICON.trash}</button>
        </li>${next ? linkRow(s, next) : ''}`;
      })
      .join('');
    draw(stages);
  }

  function fit(lines: readonly string[], camera: { pitch?: number; bearing?: number } = {}): void {
    const all = lines.flatMap(points);
    const [one] = all;
    if (!one) return;
    const bounds = all.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(one, one));
    map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 14.5, duration: 1200, essential: true, ...camera });
  }
  // The whole project from straight above, north up: tilted, a view this wide leaves a line off the screen.
  const fitAll = (stages: readonly Stage[]): void =>
    fit(
      stages.flatMap((s) => [s.line, ...(s.link ? [s.link.line] : [])]),
      { pitch: 0, bearing: 0 },
    );

  function draw(stages: readonly Stage[]): void {
    for (const p of pins) p.remove();
    const on = active ? stages : [];
    map.getSource<GeoJSONSource>('project')?.setData({
      type: 'FeatureCollection',
      features: on.flatMap((s) =>
        [
          { line: s.line, color: look(s.activity).color, link: false },
          ...(s.link ? [{ line: s.link.line, color: LINKS[s.link.mode].color, link: true }] : []),
        ].flatMap(({ line, color, link }) =>
          (decodeLine(line) ?? []).map((coordinates) => ({
            type: 'Feature' as const,
            geometry: { type: 'LineString' as const, coordinates },
            properties: { color, link },
          })),
        ),
      ),
    });
    pins = on.flatMap((s, i) => {
      const at = farthest(s.line);
      if (!at) return [];
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'project-pin';
      el.textContent = String(i + 1);
      el.style.background = look(s.activity).color;
      el.title = `${i + 1} · ${s.name}. Clique pour la voir de plus près`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        fit([s.line]);
      });
      return [new maplibregl.Marker({ element: el, opacityWhenCovered: '1' }).setLngLat(at).addTo(map)];
    });
    if (shown !== on.length > 0) {
      shown = on.length > 0;
      onShown();
    }
  }

  $('#project').addEventListener('click', (e) => {
    const { do: what, stage: id } = closest(e, '[data-do]')?.dataset ?? {};
    const now = read();
    if (what === 'fit') return fitAll(now.stages);
    const i = now.stages.findIndex((s) => s.id === id);
    const stage = now.stages[i];
    if (!stage) return;
    if (what === 'open') return stage.doc ? open(stage.doc) : fit([stage.line]);
    if (what === 'remove') return void save({ ...now, stages: now.stages.filter((s) => s !== stage) });
    if (what === 'up' || what === 'down')
      return void save({ ...now, stages: moved(now.stages, i, i + (what === 'up' ? -1 : 1)) });
    if (isMode(what)) {
      // The choice pressed again takes the link away.
      const { next: _, ...unsaid } = stage;
      const picked: Stage = stage.next === what ? unsaid : { ...stage, next: what };
      save({ ...now, stages: now.stages.map((s) => (s === stage ? picked : s)) });
    }
  });
  $('#project').addEventListener('change', (e) => {
    const box = closest<HTMLInputElement>(e, '[data-through]');
    if (!box) return;
    const now = read();
    save({
      ...now,
      stages: now.stages.map((s) => (s.id === box.dataset.through ? { ...s, through: box.checked } : s)),
    });
  });

  render();

  return {
    add({ name, activity, parts, gain, doc }) {
      const now = read();
      if (doc && now.stages.some((s) => s.doc?.source === doc.source && s.doc.id === doc.id))
        return toast(`«\u00a0${name}\u00a0» est déjà dans ton projet.`);
      const line = linkText(parts, LINE_MAX);
      if (!line || !ends(line)) return toast('Cet itinéraire n’a pas de ligne à mettre dans un projet.');
      const stage: Stage = {
        id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name,
        line,
        gain,
        ...(activity && { activity }),
        ...(doc && { doc: { source: doc.source, kind: doc.kind, id: doc.id } }),
      };
      if (save({ ...now, stages: [...now.stages, stage] }))
        toast(
          `Ajouté\u00a0: «\u00a0${name}\u00a0» est la ligne ${now.stages.length + 1} de ton projet, dans l’onglet Enregistrés.`,
        );
    },
    setActive(on) {
      if (on === active) return;
      active = on;
      const { stages } = read();
      draw(stages);
      if (on) fitAll(stages);
    },
    get shown() {
      return shown;
    },
  };
}
