// Draw your line on a photo of the face: a topo, the way climbers show a route to each other, with the
// belays (R1, R2...), the nights out and text on it. A tap on the photo opens a wheel of tools at that spot,
// so each thing lands where the climber pointed. The photo is a free one from Wikimedia Commons, the 3D view,
// or the climber's own (a file, or copied from anywhere). Lines stay on this device (localStorage); sharing
// is the picture itself, with the line, the title and the photo's credit burned in.
import type { Map as MapLibre } from 'maplibre-gl';
import { escapeHtml, readStored, toast, writeStored, ICON } from './ui.ts';
import { searchPhotos, photo } from './sites/commons.ts';
import type { CommonsAnswer } from './sites/commons.ts';

/** A place on the photo: x then y, each from 0 (left, top) to 1 (right, bottom). */
type Point = [number, number];
interface Line {
  color: string;
  dashed: boolean;
  pts: Point[];
}
interface Label {
  color: string;
  text: string;
  at: Point;
}
/** The end of a pitch: `belay` is its number, R1, R2... A tap on it lets the climber correct the number. */
interface Belay {
  color: string;
  belay: number;
  at: Point;
}
/** Where they slept on a route of several days, drawn Night 1, 2... in the order placed. */
interface Night {
  color: string;
  night: number;
  at: Point;
}
export type Mark = Line | Label | Belay | Night;
/** What a drag on the photo does. Text, belays and nights are placed from the wheel, at the tap. */
type Tool = 'pencil' | 'eraser';

export interface Topo {
  id: string;
  /** The title in the band under the photo: route name, grade. */
  name: string;
  /** Who climbed it, under the title. */
  people?: string;
  /** A Commons link, or a JPEG data URL for the climber's own photo. */
  photo: { src: string; credit: string };
  /** false once the climber took the photo's credit off the picture. */
  credited?: boolean;
  /** Everything drawn, in the order drawn (so undo takes the last). */
  strokes: Mark[];
  /** false once the climber took Rimaye's logo off the picture. */
  logo?: boolean;
  savedAt?: number;
}

export interface CommonsPhoto {
  title: string;
  name: string;
  src: string;
  credit: string;
}

const STORE = 'versant.topos';
// Longest side of a photo, in pixels: sharp in a chat, and small enough to keep a dozen in localStorage.
const MAX_SIDE = 1280;
const COLORS: [string, ...string[]] = ['#ff6a3d', '#ffd166', '#ffffff', '#4cc9f0', '#34c759'];
const FONT = '"Space Grotesk", system-ui, sans-serif';

export const fit = (w: number, h: number, max: number): [number, number] => {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.round(w * k), Math.round(h * k)];
};

/** True for a photo whose credit comes from its source (Commons, the 3D view) rather than from the climber. */
export const sourced = (photo: Topo['photo']): boolean =>
  photo.src.startsWith('http') || /^(Vue 3D Rimaye|(Rimaye|Versant) 3D view)/.test(photo.credit);

/** True when the photo's licence asks for its credit wherever it is shown: all but public-domain Commons photos,
 *  and the 3D view, whose imagery and terrain sources ask for theirs. The climber's own photo is theirs to say. */
export const creditAsked = (photo: Topo['photo']): boolean =>
  sourced(photo) && !/\b(CC0|public domain)\b/i.test(photo.credit);

// Commons gives the author as HTML. The result is only ever drawn as text, so dropping the tags is enough.
const plain = (html: string | undefined): string =>
  (html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

// The photos of a Commons imageinfo answer, in the order of the search, each with the credit its licence asks for.
export function commonsPhotos(json: CommonsAnswer): CommonsPhoto[] {
  return Object.values(json.query?.pages ?? {})
    .sort((a, b) => a.index - b.index)
    .flatMap((p) => {
      const info = p.imageinfo?.[0];
      if (!info?.thumburl) return [];
      const credit = [
        plain(info.extmetadata?.Artist?.value).slice(0, 60),
        plain(info.extmetadata?.LicenseShortName?.value),
        'Wikimedia Commons',
      ]
        .filter(Boolean)
        .join(' · ');
      return [{ title: p.title, name: p.title.replace(/^File:|\.\w+$/g, ''), src: info.thumburl, credit }];
    });
}

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((ok, no) => {
    const img = new Image();
    if (src.startsWith('http')) img.crossOrigin = 'anonymous'; // without it the canvas could not be exported
    img.onload = () => ok(img);
    img.onerror = () => no(new Error('Impossible de charger cette photo.'));
    img.src = src;
  });

// The width of a line on a picture of w by h pixels; everything drawn is sized from it.
const lineUnit = (w: number, h: number): number => Math.max(2, Math.max(w, h) / 230);

// Is p on this mark, within `reach` pixels of it? w and h: the photo in pixels, as painted. The eraser keeps a
// finger's margin; grabbing a mark takes less, or a belay would be grabbed well outside its disc.
export function hit(m: Mark, p: Point, w: number, h: number, reach = lineUnit(w, h) * 4.5): boolean {
  const unit = lineUnit(w, h);
  const [x, y] = [p[0] * w, p[1] * h];
  if ('pts' in m) {
    return m.pts.some((a, i) => {
      const b = m.pts[i + 1] ?? a;
      const [ax, ay, dx, dy] = [a[0] * w, a[1] * h, (b[0] - a[0]) * w, (b[1] - a[1]) * h];
      const t = dx || dy ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
      return Math.hypot(x - ax - t * dx, y - ay - t * dy) < reach;
    });
  }
  const [dx, dy] = [Math.abs(x - m.at[0] * w), Math.abs(y - m.at[1] * h)];
  // A text is about 3 units wide a letter, centred on its point.
  if ('text' in m) return dx < m.text.length * unit * 1.6 + reach && dy < unit * 3.5 + reach;
  return Math.hypot(dx, dy) < unit * 3.6 + reach;
}

// Text that reads on snow as well as on rock: a dark casing under the colour.
function casedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  ctx.font = `600 ${size}px ${FONT}`;
  ctx.lineWidth = size / 4;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

// Rimaye's mark in a square of `size` pixels: the ice of the logo in index.html and the crack through it.
function logo(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 64, size / 64);
  ctx.fillStyle = '#fff';
  ctx.fill(new Path2D('M14 12H50Q58 12 58 20V48Q58 56 50 56H14Q6 56 6 48V20Q6 12 14 12Z'));
  ctx.fillStyle = '#b9d3ee';
  ctx.fill(new Path2D('M6 28V20Q6 12 14 12H50Q58 12 58 20V27L52 30 46 26 39 32 33 27 26 33 19 26.5 13 32Z'));
  ctx.fillStyle = '#12306b';
  ctx.fill(
    new Path2D(
      'M6 28 13 32 19 26.5 26 33 33 27 39 32 46 26 52 30 58 27 52 32.5 46 30 39 37 33 32.5 26 38 19 30.5 13 34.5Z',
    ),
  );
  ctx.restore();
}

// The photo and everything drawn on it, into a canvas. With `caption`, a band under the photo: title, climbers,
// photo credit and Rimaye's logo (each unless the climber left it out). Returns the photo's share of the canvas height.
function paint(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  topo: Topo,
  { max = MAX_SIDE, caption = false }: { max?: number; caption?: boolean } = {},
): number {
  const [w, h] = fit(img.naturalWidth, img.naturalHeight, max);
  // The band's lines, top to bottom; size is a share of `base`.
  const lines = [
    { text: topo.name, size: 0.32, weight: 600, color: '#f4f4f5' },
    { text: topo.people ?? '', size: 0.22, weight: 500, color: '#d4d4d8' },
    { text: topo.credited === false ? '' : topo.photo.credit, size: 0.2, weight: 400, color: '#b4b4bd' },
  ].filter((l) => l.text);
  const branded = topo.logo !== false;
  const base = Math.round(Math.max(44, w * 0.075)); // the band for two lines; a third makes it taller
  const tall = lines.reduce((sum, l) => sum + l.size * 1.4, 0);
  const band = caption && (lines.length || branded) ? Math.round(base * Math.max(1, tall + 0.28)) : 0;
  // A canvas given a size, even its own, drops its pixels and its memory: only a new size is set.
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h + band) canvas.height = h + band;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 1;
  ctx.clearRect(0, 0, w, h + band);
  ctx.drawImage(img, 0, 0, w, h);
  const unit = lineUnit(w, h);
  let nights = 0;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.textBaseline = 'middle';
  // Lines first: a belay or a text put down before the line was drawn must not end up under it.
  for (const s of [...topo.strokes.filter((m) => 'pts' in m), ...topo.strokes.filter((m) => !('pts' in m))]) {
    ctx.setLineDash([]);
    if ('pts' in s) {
      const [start, ...rest] = s.pts.map(([x, y]): Point => [x * w, y * h]);
      if (!start) continue;
      ctx.beginPath();
      ctx.moveTo(...start);
      // Every point between the two ends rounds its corner: a curve as far as halfway to the next one.
      let end = start;
      for (const next of rest) {
        if (end !== start) ctx.quadraticCurveTo(...end, (end[0] + next[0]) / 2, (end[1] + next[1]) / 2);
        end = next;
      }
      ctx.lineTo(...end);
      ctx.setLineDash(s.dashed ? [unit * 2.5, unit * 2.5] : []);
      // A dark casing first: the line has to read on snow as well as on rock.
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.lineWidth = unit * 1.7;
      ctx.stroke();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = unit;
      ctx.stroke();
      continue;
    }
    const [x, y] = [s.at[0] * w, s.at[1] * h];
    if ('text' in s) {
      ctx.textAlign = 'center';
      casedText(ctx, s.text, x, y, unit * 5.5, s.color);
      continue;
    }
    if ('belay' in s) {
      // The end of a pitch: R1, R2... in a disc of the colour.
      ctx.beginPath();
      ctx.arc(x, y, unit * 3.3, 0, 7);
      ctx.fillStyle = s.color;
      ctx.fill();
      ctx.lineWidth = unit * 0.6;
      ctx.strokeStyle = '#12141a';
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#12141a';
      ctx.font = `700 ${unit * 3.1}px ${FONT}`;
      ctx.fillText(`R${s.belay}`, x, y + unit * 0.2);
      continue;
    }
    // Where they slept: a tent in a dark disc, and which night it was.
    const r = unit * 3.6;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = '#12141a';
    ctx.fill();
    ctx.lineWidth = unit * 0.7;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = s.color;
    ctx.fill(new Path2D(`M${x - r * 0.58} ${y + r * 0.42} ${x} ${y - r * 0.52} ${x + r * 0.58} ${y + r * 0.42}Z`));
    ctx.fillStyle = '#12141a';
    ctx.fill(new Path2D(`M${x - r * 0.16} ${y + r * 0.42} ${x} ${y} ${x + r * 0.16} ${y + r * 0.42}Z`));
    ctx.textAlign = 'left';
    casedText(ctx, `Nuit ${++nights}`, x + r * 1.35, y, unit * 4.2, '#fff');
  }
  if (band) {
    const pad = base * 0.3;
    ctx.fillStyle = '#12141a';
    ctx.fillRect(0, h, w, band);
    let room = w - pad * 2;
    if (branded) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#e8f3fb';
      ctx.font = `700 ${base * 0.28}px Unbounded, ${FONT}`;
      ctx.fillText('RIMAYE', w - pad, h + band / 2);
      const mark = ctx.measureText('RIMAYE').width + base * 0.62;
      logo(ctx, w - pad - mark, h + band / 2 - base * 0.26, base * 0.5);
      room -= mark + pad;
    }
    ctx.textAlign = 'left';
    let y = h + (band - tall * base) / 2;
    for (const l of lines) {
      const line = l.size * 1.4 * base;
      ctx.fillStyle = l.color;
      ctx.font = `${l.weight} ${l.size * base}px ${FONT}`;
      ctx.fillText(l.text, pad, y + line / 2, room);
      y += line;
    }
  }
  return h / canvas.height;
}

// An element this module wrote itself (or index.html always has): it is there.
const need = <T extends HTMLElement>(sel: string, root: ParentNode = document): T => {
  const found = root.querySelector<T>(sel);
  if (!found) throw new Error(`topo: no ${sel}`);
  return found;
};
const say = (err: unknown): void => toast(err instanceof Error ? err.message : String(err));

const svg = (d: string): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
// The wheel a tap on the photo opens, clockwise from the top.
const WHEEL: { id: string; label: string; icon: string }[] = [
  { id: 'pencil', label: 'Crayon', icon: ICON.pen },
  { id: 'text', label: 'Texte', icon: '<b>T</b>' },
  { id: 'belay', label: 'Relais', icon: '<b>R1</b>' },
  { id: 'night', label: 'Nuit', icon: svg('<path d="M3 19 12 5l9 14H3Z"/><path d="m12 12-3 7h6l-3-7Z"/>') },
  {
    id: 'eraser',
    label: 'Gomme',
    icon: svg(
      '<path d="M9 19h10M5.6 15.4l8-8a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L12 19H8.5l-2.9-2.9a.5.5 0 0 1 0-.7Z"/><path d="m10 11 4.5 4.5"/>',
    ),
  },
];
const WHEEL_RADIUS = 66; // from the tap to the middle of a tool, in pixels
const TIPS: Record<Tool, string> = {
  pencil:
    'Un clic sur la photo ouvre les outils. Avec le crayon, clique le long de ta voie (ou fais glisser). Clique sur un relais ou une nuit, puis sur le crayon, pour repartir de là. Fais glisser un texte, un relais ou une nuit pour le déplacer\u202f; clique sur un texte pour le modifier, ou sur un relais puis Relais pour changer son numéro.',
  eraser:
    'Gomme\u00a0: touche ou fais glisser sur ce que tu veux enlever. Touche un endroit vide pour les autres outils.',
};
const TIP_PATH = 'Chaque clic ajoute un point à ta ligne. Un double-clic, Entrée ou Terminer la finit.';
// The pointer is the tool in hand; x and y: where its tip is in the 28-pixel picture.
const cursor = (shape: string, x: number, y: number): string =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="white" stroke="#12141a" stroke-width="1.5" stroke-linejoin="round">${shape}</svg>`)}") ${x} ${y}, crosshair`;
const CURSORS: Record<Tool, string> = {
  pencil: cursor('<path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5 4 20Z"/>', 5, 23),
  eraser: cursor(
    '<path d="M5.6 15.4l8-8a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L12 19H8.5l-2.9-2.9a.5.5 0 0 1 0-.7Z"/>',
    9,
    21,
  ),
};
const MAX_ZOOM = 5;

export function createTopo(map: MapLibre): void {
  const el = need('#topo');
  let opener: HTMLElement | null = null; // the button that opened the editor: the focus goes back to it
  el.innerHTML = `
    <header class="topo-bar">
      <button type="button" class="back" data-topo="home" hidden>${ICON.back}Photos</button>
      <h2>Topo\u00a0: ta ligne sur une photo</h2>
      <button type="button" class="icon-btn" data-topo="close" aria-label="Fermer">${ICON.close}</button>
    </header>
    <div class="topo-home">
      <p class="hint">Montre la voie à tes compagnons de cordée\u00a0: choisis une photo de la face, dessine ta voie dessus, marque les relais et les bivouacs, puis partage l’image. Pour préparer une ligne sur la carte, passe par Préparer.</p>
      <form class="topo-search">
        <input type="search" placeholder="Aiguille Verte face nord" aria-label="Rechercher des photos de montagne libres" autocomplete="off" spellcheck="false">
        <button type="submit" class="pill primary">Rechercher</button>
      </form>
      <div class="button-row">
        <a class="pill" data-topo="google" target="_blank" rel="noopener">Google Images${ICON.external}</a>
        <button type="button" class="pill" data-topo="paste">Coller une photo</button>
        <button type="button" class="pill" data-topo="file">Choisir un fichier</button>
        <button type="button" class="pill" data-topo="view">Utiliser la vue 3D</button>
        <input type="file" accept="image/*" hidden>
      </div>
      <p class="footnote">La recherche trouve des photos libres de réutilisation, sur Wikimedia Commons. Tu en as trouvé une meilleure sur Google Images\u202f? Copie l’image, puis <b>Coller une photo</b>. La vue 3D vient avec l’itinéraire que tu as dessiné ou importé. Ne partage que des photos que tu as le droit de réutiliser.</p>
      <div class="topo-grid" data-list="results"></div>
      <h3 class="section-title">Mes lignes <small>gardées sur cet appareil</small></h3>
      <div class="topo-grid" data-list="saved"></div>
    </div>
    <div class="topo-edit" hidden>
      <div class="topo-stage">
        <canvas aria-label="La photo\u00a0: touche-la pour choisir un outil, fais glisser pour dessiner"></canvas>
        <p class="topo-hint"></p>
        <div class="topo-wheel" role="menu" aria-label="Les outils, là où tu as touché" hidden>
          <i></i>
          ${WHEEL.map((t, i) => {
            const a = ((i * 72 - 90) * Math.PI) / 180;
            return `<button type="button" role="menuitem" data-wheel="${t.id}" style="left:${Math.round(Math.cos(a) * WHEEL_RADIUS)}px;top:${Math.round(Math.sin(a) * WHEEL_RADIUS)}px">${t.icon}<span>${t.label}</span></button>`;
          }).join('')}
        </div>
        <input class="topo-type" type="text" maxlength="60" placeholder="Écris ici, puis Entrée" aria-label="Texte à poser sur la photo, là où tu as touché" hidden>
        <div class="topo-zoom" role="group" aria-label="Zoom"><button type="button" data-topo="zoom-in" aria-label="Zoomer">+</button><button type="button" data-topo="zoom-out" aria-label="Dézoomer">−</button></div>
      </div>
      <div class="topo-tools">
        <div class="topo-colors" role="group" aria-label="Couleur">${COLORS.map((c, i) => `<button type="button" data-color="${c}" style="background:${c}" aria-pressed="${!i}" aria-label="Couleur ${i + 1}"></button>`).join('')}</div>
        <div class="seg small" role="group" aria-label="Style du trait"><button type="button" data-dash="" aria-pressed="true">Continu</button><button type="button" data-dash="1" aria-pressed="false">Pointillé</button></div>
        <span class="topo-tip" aria-live="polite">${TIPS.pencil}</span>
        <button type="button" class="pill primary" data-topo="done" hidden>Terminer</button>
        <button type="button" class="pill" data-topo="undo">Annuler</button>
        <button type="button" class="pill" data-topo="clear">Effacer</button>
      </div>
      <div class="topo-tools">
        <input class="topo-name" type="text" maxlength="80" placeholder="Titre\u00a0: nom de la voie, cotation" aria-label="Titre sous la photo\u00a0: nom de la voie et cotation">
        <input class="topo-people" type="text" maxlength="80" placeholder="Grimpeurs\u00a0: qui était dans la cordée" aria-label="Grimpeurs\u00a0: les noms sous le titre">
        <input class="topo-by" type="text" maxlength="90" placeholder="Crédit photo\u00a0: qui l’a prise" aria-label="Crédit photo\u00a0: qui a pris la photo, d’où elle vient" hidden>
        <label class="topo-logo"><input type="checkbox" class="switch" checked aria-describedby="topo-why"><span>Logo Rimaye</span><span class="topo-why" id="topo-why" role="tooltip">Rimaye est gratuite. Ce petit logo sur ton image, c’est ce qui permet au prochain grimpeur de la trouver. C’est tout ce qu’on demande.</span></label>
        <label class="topo-logo"><input type="checkbox" class="switch topo-credited" checked><span>Crédit photo</span></label>
        <button type="button" class="pill primary" data-topo="share">Partager</button>
      </div>
      <p class="footnote topo-credit"></p>
    </div>`;
  const home = need('.topo-home', el);
  const edit = need('.topo-edit', el);
  const back = need('[data-topo="home"]', el);
  const canvas = need<HTMLCanvasElement>('canvas', el);
  const search = need<HTMLInputElement>('.topo-search input', el);
  const file = need<HTMLInputElement>('input[type="file"]', el);
  const name = need<HTMLInputElement>('.topo-name', el);
  const stage = need('.topo-stage', el);
  const hint = need('.topo-hint', el);
  const wheel = need('.topo-wheel', el);
  const typer = need<HTMLInputElement>('.topo-type', el);
  const why = need('.topo-why', el);
  const tip = need('.topo-tip', el);
  const doneButton = need('[data-topo="done"]', el);
  const by = need<HTMLInputElement>('.topo-by', el);
  // Always on the photo: the tool in hand and how to change it. Said for a mouse or for a finger.
  const mouse = matchMedia('(hover: hover)').matches;
  const HINTS: Record<Tool, string> = {
    pencil: `Crayon · ${mouse ? 'clic gauche sur' : 'touche'} la photo pour changer d’outil`,
    eraser: `Gomme · ${mouse ? 'clic gauche sur' : 'touche'} un endroit vide pour changer d’outil`,
  };
  const HINT_PATH = mouse
    ? 'Clique pour ajouter des points · double-clic pour terminer'
    : 'Touche pour ajouter des points · Terminer pour finir';
  const logoBox = need<HTMLInputElement>('.topo-logo input', el);
  const people = need<HTMLInputElement>('.topo-people', el);
  const creditBox = need<HTMLInputElement>('.topo-credited', el);
  const creditNote = need('.topo-credit', el);

  let topo: Topo | null = null; // the one being drawn; null on the photo screen
  let img: HTMLImageElement | null = null;
  let tool: Tool = 'pencil'; // what a drag on the photo does
  let photoShare = 1; // the photo's share of the canvas height: the rest is the band under it
  let color = COLORS[0];
  let dashed = false;
  let stroke: Line | null = null; // the one under the finger
  let path: Line | null = null; // a line being drawn click by click, until Done
  // The photo enlarged: scale, and where its corner went, in pixels of the screen.
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  const fingers = new Map<number, { x: number; y: number }>(); // the pointers down on the photo
  let pinch: { dist: number; zoom: number } | null = null; // two fingers: their gap and the zoom when they met
  let down: { x: number; y: number; tap: boolean } | null = null; // the finger on the photo; tap: it has not moved
  // Where the wheel opened: on the photo, the middle of the belay or night beside it (where a line starts), in
  // the stage, and the belay it opened on.
  let spot: { at: Point; pin: Point; x: number; y: number; on: Belay | undefined } | null = null;
  let editing: Label | Belay | null = null; // the text or the belay being retyped, when the field is not for a new text
  let moving: { mark: Label | Belay | Night; dx: number; dy: number } | null = null; // the one being dragged, held where it was grabbed
  let results: CommonsPhoto[] = [];

  // ---- Kept on this device ----
  const read = (): Topo[] => readStored<Topo[]>(STORE, []);
  // shortcut: localStorage holds about 5 MB for the whole app, so roughly a dozen own photos (a Commons photo
  // is kept as its link); move the photos to IndexedDB when people hit the limit.
  function keep(): void {
    if (!topo) return;
    const id = topo.id;
    const saved = read();
    const others = saved.filter((t) => t.id !== id);
    if (!topo.strokes.length && others.length === saved.length) return; // a photo only looked at
    if (!writeStored(STORE, [{ ...topo, savedAt: Date.now() }, ...others]))
      toast(
        'Impossible de garder cette ligne\u00a0: le stockage du navigateur est plein. Partage-la, ou supprime d’anciennes lignes.',
      );
  }

  function renderSaved(): void {
    const list = read();
    need('[data-list="saved"]', el).innerHTML = list.length
      ? list
          .map(
            (t) => `<div class="topo-card">
          <button type="button" data-open="${escapeHtml(t.id)}"><canvas></canvas><b>${escapeHtml(t.name || 'Ligne sans titre')}</b></button>
          <button type="button" class="icon-btn" data-delete="${escapeHtml(t.id)}" aria-label="Supprimer ${escapeHtml(t.name || 'cette ligne')}">${ICON.trash}</button>
        </div>`,
          )
          .join('')
      : '<p class="empty">Les lignes que tu dessines apparaissent ici.</p>';
    list.forEach((t) =>
      loadImage(t.photo.src).then(
        (im) => {
          const c = el.querySelector<HTMLCanvasElement>(`[data-open="${CSS.escape(t.id)}"] canvas`);
          if (c) paint(c, im, t, { max: 420 });
        },
        () => {},
      ),
    );
  }

  // ---- Screens ----
  // One paint per frame, however many pointer events come in it.
  let frame = 0;
  let reach: Point | null = null; // the mouse, which the line being clicked reaches for
  function paintNow(): void {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!topo || !img) return;
    if (path && reach) path.pts.push(reach);
    photoShare = paint(canvas, img, topo, { caption: true });
    if (path && reach) path.pts.pop();
  }
  function draw(): void {
    frame ||= requestAnimationFrame(paintNow);
  }

  function showHome(): void {
    finish();
    topo = img = null;
    wheel.hidden = true;
    home.hidden = false;
    edit.hidden = true;
    back.hidden = true;
    renderSaved();
  }

  // Under the tools: where the photo comes from, and, once its credit is off the picture, that its licence
  // still asks for it. Taking it off is the climber's call.
  function sayCredit(): void {
    if (!topo) return;
    creditNote.textContent = [
      topo.credited === false && creditAsked(topo.photo)
        ? 'Crédit retiré\u00a0: sa licence demande de le donner là où tu partages l’image'
        : '',
      sourced(topo.photo) ? `Photo\u00a0: ${topo.photo.credit}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  async function open(t: Topo): Promise<void> {
    try {
      img = await loadImage(t.photo.src);
    } catch (err) {
      return say(err);
    }
    topo = t;
    name.value = t.name;
    people.value = t.people ?? '';
    logoBox.checked = t.logo !== false;
    creditBox.checked = t.credited !== false;
    // A photo the climber brought has the credit they write; a Commons photo and the 3D view keep the one
    // their sources ask for.
    const fixed = sourced(t.photo);
    by.hidden = fixed;
    by.value = fixed ? '' : t.photo.credit;
    sayCredit();
    home.hidden = true;
    edit.hidden = false;
    back.hidden = false;
    zoom = 1;
    panX = panY = 0;
    canvas.style.transform = '';
    // Belays all numbered 1 are numbered in the order they were put down.
    const kept = t.strokes.filter((m): m is Belay => 'belay' in m);
    if (kept.length > 1 && kept.every((m) => m.belay === 1)) kept.forEach((m, i) => (m.belay = i + 1));
    draw();
  }
  const start = (src: string, credit = '', title = ''): Promise<void> =>
    open({
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: title,
      photo: { src, credit },
      strokes: [],
    });

  // A photo of the climber's own (a file, the clipboard, the 3D view): shrunk and kept as a JPEG data URL.
  async function own(source: string | Blob, credit = ''): Promise<void> {
    const url = typeof source === 'string' ? source : URL.createObjectURL(source);
    try {
      const im = await loadImage(url);
      const c = document.createElement('canvas');
      [c.width, c.height] = fit(im.naturalWidth, im.naturalHeight, MAX_SIDE);
      c.getContext('2d')?.drawImage(im, 0, 0, c.width, c.height);
      await start(c.toDataURL('image/jpeg', 0.8), credit);
    } catch (err) {
      say(err);
    } finally {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    }
  }

  // ---- Photos ----
  const google = need<HTMLAnchorElement>('[data-topo="google"]', el);
  const googleLink = (): void => {
    google.href = `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(search.value.trim() || 'montagne face nord')}`;
  };
  search.addEventListener('input', googleLink);
  googleLink();

  let searches = 0; // a slower answer to an earlier search is dropped
  need<HTMLFormElement>('.topo-search', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = search.value.trim();
    if (!q) return;
    const box = need('[data-list="results"]', el);
    box.innerHTML = '<p class="empty">Recherche…</p>';
    const mine = ++searches;
    try {
      const found = commonsPhotos(await searchPhotos(q));
      if (mine !== searches) return;
      results = found;
      box.innerHTML = results.length
        ? results
            .map(
              (p, i) =>
                `<div class="topo-card"><button type="button" data-photo="${i}"><img src="${escapeHtml(p.src)}" alt="" loading="lazy"><b>${escapeHtml(p.name)}</b></button></div>`,
            )
            .join('')
        : '<p class="empty">Aucune photo libre sous ce nom. Essaie le sommet seul, ou apporte ta propre photo.</p>';
    } catch {
      if (mine === searches)
        box.innerHTML =
          '<p class="empty">La recherche de photos n’a pas répondu. Apporte ta propre photo, ou réessaie.</p>';
    }
  });

  // Commons only serves thumbnails at its own widths and never larger than the original: ask it for the big one.
  async function pick(p: CommonsPhoto): Promise<void> {
    try {
      const [big] = commonsPhotos(await photo(p.title, MAX_SIDE));
      if (!big) throw new Error('Impossible de charger cette photo.');
      await start(big.src, big.credit, search.value.trim());
    } catch (err) {
      say(err);
    }
  }

  async function paste(): Promise<void> {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return own(await item.getType(type));
      }
      toast('Pas d’image dans le presse-papiers\u00a0: copie d’abord la photo.');
    } catch {
      toast('Le collage a été bloqué. Enregistre la photo, puis passe par Choisir un fichier.');
    }
  }
  document.addEventListener('paste', (e) => {
    if (el.hidden || topo) return;
    const picture = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!picture) return;
    e.preventDefault();
    void own(picture);
  });
  file.addEventListener('change', () => {
    const picture = file.files?.[0];
    if (picture) void own(picture);
    file.value = '';
  });

  // The 3D view as the photo: it carries the itinerary drawn or imported (GPX) in Plan. A WebGL canvas is
  // only readable during its own frame, hence the render event.
  function view(): void {
    const sources = document.querySelector('.maplibregl-ctrl-attrib-inner')?.textContent?.trim() ?? '';
    map.once(
      'render',
      () => void own(map.getCanvas().toDataURL('image/jpeg', 0.9), `Vue 3D Rimaye · ${sources}`.slice(0, 110)),
    );
    map.triggerRepaint();
  }

  // ---- Drawing ----
  const clamp = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;
  const at = (e: { clientX: number; clientY: number }): Point => {
    const r = canvas.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / (r.height * photoShare))];
  };
  // The words, the pointer and the Done button, for the tool in hand and the line in progress.
  function sync(): void {
    tip.textContent = path ? TIP_PATH : TIPS[tool];
    canvas.style.cursor = CURSORS[tool];
    doneButton.hidden = !path;
    hint.textContent = path ? HINT_PATH : HINTS[tool];
  }
  function setTool(next: Tool): void {
    tool = next;
    sync();
  }
  sync();

  // Takes this very mark off the photo. Never the last of the list: another may have been added since.
  function drop(mark: Mark): void {
    if (topo) topo.strokes = topo.strokes.filter((m) => m !== mark);
  }

  // The line drawn click by click is done; a single click is not a line.
  function finish(): void {
    if (!path) return;
    if (path.pts.length < 2) drop(path);
    path = null;
    reach = null;
    sync();
    draw();
    keep();
  }

  // Enlarges the photo to `next` times, keeping what is under (cx, cy) on the screen there, then moving it
  // by (dx, dy). The photo always covers the place it has unzoomed.
  function zoomAt(cx: number, cy: number, next: number, dx = 0, dy = 0): void {
    const r = canvas.getBoundingClientRect();
    const z = Math.min(MAX_ZOOM, Math.max(1, next));
    const [w, h] = [r.width / zoom, r.height / zoom];
    const [left, top] = [r.left - panX, r.top - panY];
    panX = Math.min(0, Math.max(w * (1 - z), cx - left - ((cx - r.left) / r.width) * w * z + dx));
    panY = Math.min(0, Math.max(h * (1 - z), cy - top - ((cy - r.top) / r.height) * h * z + dy));
    zoom = z;
    canvas.style.transform = z === 1 ? '' : `translate(${panX}px, ${panY}px) scale(${z})`;
  }
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      wheel.hidden = true;
      // A pinch on a trackpad comes as a wheel with ctrl, in much smaller steps.
      zoomAt(e.clientX, e.clientY, zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)));
    },
    { passive: false },
  );

  // The eraser: whatever is under the finger goes. True when something did.
  function erase(e: PointerEvent): boolean {
    if (!topo) return false;
    const p = at(e);
    const [w, h] = [canvas.width, canvas.height * photoShare];
    const left = topo.strokes.filter((m) => !hit(m, p, w, h));
    if (left.length === topo.strokes.length) return false;
    topo.strokes = left;
    draw();
    return true;
  }

  // The wheel, centred on the tap but kept whole inside the stage; its dot stays on the tap itself.
  function openWheel(e: PointerEvent): void {
    const s = stage.getBoundingClientRect();
    const [x, y] = [e.clientX - s.left, e.clientY - s.top];
    const reach = WHEEL_RADIUS + 34;
    const [cx, cy] = [Math.max(reach, Math.min(x, s.width - reach)), Math.max(reach, Math.min(y, s.height - reach))];
    wheel.style.left = `${cx}px`;
    wheel.style.top = `${cy}px`;
    need('i', wheel).style.transform = `translate(${x - cx}px, ${y - cy}px)`;
    wheel.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.wheel === tool));
    const on = markAt(e);
    spot = { at: at(e), pin: pinned(e), x, y, on: on && 'belay' in on ? on : undefined };
    wheel.hidden = false;
  }

  function choose(what: string): void {
    wheel.hidden = true;
    if (!topo || !spot) return;
    if (what === 'eraser') return setTool(what);
    if (what === 'pencil') {
      // The line starts where the tap was (a belay's or night's middle); every click after that is its next point.
      path = { color, dashed, pts: [spot.pin] };
      topo.strokes.push(path);
      setTool(what);
      return draw();
    }
    if (what === 'text') {
      // Typed on the photo, where the tap was (kept off the edges so the field stays whole).
      typer.style.left = `${Math.max(120, Math.min(spot.x, stage.clientWidth - 120))}px`;
      typer.style.top = `${spot.y}px`;
      typer.value = '';
      typer.hidden = false;
      return typer.focus();
    }
    // Belay on a belay corrects its number rather than piling a second one on it.
    if (what === 'belay' && spot.on) return retype(spot.on);
    // The next belay follows the highest one there.
    const next = Math.max(0, ...topo.strokes.map((m) => ('belay' in m ? m.belay : 0))) + 1;
    topo.strokes.push(what === 'belay' ? { belay: next, color, at: spot.at } : { night: 1, color, at: spot.at });
    draw();
    keep();
  }
  // Enter (see the key handler) or a touch elsewhere ends the typing; nothing typed adds nothing.
  typer.addEventListener('blur', () => {
    const text = typer.value.trim();
    const mark = editing;
    typer.hidden = true;
    editing = null;
    sync();
    if (!text || !topo) return;
    if (!mark) {
      if (!spot) return;
      topo.strokes.push({ text, color, at: spot.at });
    } else if ('text' in mark) mark.text = text;
    else {
      const n = Number(text.replace(/\D/g, '').slice(0, 2));
      if (!n) return toast('Un relais porte un numéro\u00a0: R1, R2, R3…');
      mark.belay = n;
    }
    draw();
    keep();
  });

  // A tap on a belay or a text: the same field, on it, to retype its number or its words.
  function retype(mark: Label | Belay): void {
    const [s, r] = [stage.getBoundingClientRect(), canvas.getBoundingClientRect()];
    editing = mark;
    typer.style.left = `${Math.max(120, Math.min(r.left - s.left + mark.at[0] * r.width, s.width - 120))}px`;
    typer.style.top = `${r.top - s.top + mark.at[1] * r.height * photoShare}px`;
    typer.value = 'text' in mark ? mark.text : `R${mark.belay}`;
    typer.hidden = false;
    typer.focus();
    typer.select();
    hint.textContent = 'Écris pour le modifier · fais-le glisser pour le déplacer';
  }
  // The field sits on the very text or belay it retypes, so a drag meant for that one starts on the field:
  // past a few pixels the typing ends (what was typed is kept) and the drag carries the mark.
  let grip: { x: number; y: number } | null = null;
  typer.addEventListener('pointerdown', (e) => {
    grip = { x: e.clientX, y: e.clientY };
    // The field is small: without this a quick drag is over the photo before the field has seen it move.
    if (editing) typer.setPointerCapture(e.pointerId);
  });
  // Its words are selected, and a browser would drag selected words away as text, with no pointer moves.
  typer.addEventListener('dragstart', (e) => e.preventDefault());
  typer.addEventListener('pointermove', (e) => {
    const mark = editing;
    if (!grip || !mark || !(e.buttons & 1) || Math.hypot(e.clientX - grip.x, e.clientY - grip.y) < 8) return;
    // Held where the press began, so it follows from this first move on.
    const from = at({ clientX: grip.x, clientY: grip.y });
    const p = at(e);
    grip = null;
    typer.blur();
    canvas.setPointerCapture(e.pointerId); // from here the photo's own handlers follow the pointer
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    down = { x: e.clientX, y: e.clientY, tap: false };
    moving = { mark, dx: mark.at[0] - from[0], dy: mark.at[1] - from[1] };
    place(mark, [clamp(p[0] + moving.dx), clamp(p[1] + moving.dy)]);
    draw();
  });

  // The texts, belays and nights under the pointer, the last drawn first as on the picture. mouse and finger:
  // how many pixels of the screen around a mark still count as on it.
  const under = (e: PointerEvent, mouse: number, finger: number): (Label | Belay | Night)[] => {
    const p = at(e);
    const reach = ((e.pointerType === 'touch' ? finger : mouse) * canvas.width) / canvas.getBoundingClientRect().width;
    return (topo?.strokes ?? [])
      .filter(
        (m): m is Label | Belay | Night => 'at' in m && hit(m, p, canvas.width, canvas.height * photoShare, reach),
      )
      .reverse();
  };
  // What a press grabs to move: the mark as drawn, so a line or a second belay can go right beside it.
  const markAt = (e: PointerEvent): Label | Belay | Night | undefined => under(e, 3, 8)[0];
  // A line started, clicked or ended near a belay or a night goes to its middle, so it never stops short of it.
  const pinAt = (e: PointerEvent): Belay | Night | undefined =>
    under(e, 16, 24).find((m): m is Belay | Night => !('text' in m));
  const pinned = (e: PointerEvent): Point => {
    const mark = pinAt(e);
    return mark ? [...mark.at] : at(e);
  };
  // A belay or a night moved takes along the lines pinned to its middle: they stay joined to it.
  function place(mark: Label | Belay | Night, to: Point): void {
    const [x, y] = mark.at;
    if (!('text' in mark))
      for (const s of topo?.strokes ?? [])
        if ('pts' in s) s.pts = s.pts.map((q) => (q[0] === x && q[1] === y ? to : q));
    mark.at = to;
  }
  const onBand = (e: PointerEvent): boolean => {
    const r = canvas.getBoundingClientRect();
    return e.clientY > r.top + r.height * photoShare;
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (!topo || e.button > 0) return;
    if (onBand(e)) {
      // The band is not the photo: a press on it goes to its title, typed in the field under it.
      e.preventDefault(); // or the press would take the focus back off the field
      return name.focus();
    }
    // A click beside the text being typed only ends the typing (the field's blur keeps the text).
    if (!typer.hidden) return;
    reach = null;
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      // A second finger: a pinch, not a line. What the first finger began is dropped.
      if (stroke && stroke !== path) drop(stroke);
      down = stroke = moving = null;
      draw();
      const [a, b] = [...fingers.values()];
      if (a && b) pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom };
      return;
    }
    if (!e.isPrimary) return;
    if (!wheel.hidden) return void (wheel.hidden = true); // a touch beside the wheel closes it
    down = { x: e.clientX, y: e.clientY, tap: true };
    if (tool === 'eraser') return void (down.tap = !erase(e));
    if (path) return void (stroke = path); // a drag goes on with the line being clicked
    const mark = markAt(e);
    if (mark) {
      // On a text, a belay or a night: a drag moves it, held where it was grabbed.
      const p = at(e);
      moving = { mark, dx: mark.at[0] - p[0], dy: mark.at[1] - p[1] };
    } else {
      stroke = { color, dashed, pts: [pinned(e)] };
      topo.strokes.push(stroke);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const finger = fingers.get(e.pointerId);
    if (pinch && finger && fingers.size === 2) {
      const [a, b] = [...fingers.values()];
      if (!a || !b) return;
      const [mx, my] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      finger.x = e.clientX;
      finger.y = e.clientY;
      // The photo grows with the gap between the fingers and follows their middle.
      return zoomAt(
        mx,
        my,
        (pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.dist,
        (a.x + b.x) / 2 - mx,
        (a.y + b.y) / 2 - my,
      );
    }
    if (!e.isPrimary) return;
    // The hint steps down when the pointer works at the top of the photo.
    hint.classList.toggle('low', e.clientY - stage.getBoundingClientRect().top < 110);
    if (!down) {
      // The line being clicked reaches for the mouse: where the next click would take it.
      if (path && e.pointerType === 'mouse') {
        reach = pinned(e);
        draw();
      }
      canvas.style.cursor = onBand(e) ? 'text' : !path && tool === 'pencil' && markAt(e) ? 'move' : CURSORS[tool];
      return;
    }
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) down.tap = false; // a finger that only trembled is still a tap
    if (tool === 'eraser') return void erase(e);
    if (moving) {
      if (down.tap) return; // not a drag yet
      const p = at(e);
      place(moving.mark, [clamp(p[0] + moving.dx), clamp(p[1] + moving.dy)]);
      return draw();
    }
    if (!stroke) return;
    const p = at(e);
    const last = stroke.pts.at(-1);
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.004) return; // a finger at rest would add hundreds of points
    stroke.pts.push(p);
    draw();
  });
  const end = (e: PointerEvent): void => {
    fingers.delete(e.pointerId);
    if (fingers.size < 2) pinch = null;
    if (!down || !e.isPrimary) return;
    const tap = down.tap && e.type === 'pointerup';
    down = null;
    if (path) {
      // The line drawn click by click: a tap is its next point.
      if (tap) path.pts.push(pinned(e));
      stroke = null;
      draw();
      return keep();
    }
    if (moving) {
      // A drag moved it. A tap on a text retypes it; on a belay or a night it opens the tools there, so the
      // next line can start from it.
      const { mark } = moving;
      moving = null;
      if (!tap) return keep();
      return 'text' in mark ? retype(mark) : openWheel(e);
    }
    // A tap is not a line. A line let go near a belay or a night goes on to its middle.
    if (stroke && (tap || stroke.pts.length < 2)) drop(stroke);
    else if (stroke) {
      const tip = pinAt(e);
      if (tip) stroke.pts.push([...tip.at]);
    }
    stroke = null;
    draw();
    // A tap on the photo opens the tools there.
    if (tap) openWheel(e);
    else keep();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => {
    reach = null;
    if (path && !down) draw(); // the reach for the mouse goes with it
  });
  // The two clicks of a double-click each added their point: one of them goes, and the line is done.
  canvas.addEventListener('dblclick', () => {
    if (!path) return;
    path.pts.pop();
    finish();
  });

  function undo(): void {
    if (path) {
      // While a line is being clicked, undo takes back its last point.
      path.pts.pop();
      if (!path.pts.length) return finish();
      draw();
      return keep();
    }
    if (!topo?.strokes.pop()) return;
    draw();
    keep();
  }
  name.addEventListener('input', () => {
    if (topo) topo.name = name.value.trim();
    draw();
  });
  name.addEventListener('change', keep);
  by.addEventListener('input', () => {
    if (topo) topo.photo.credit = by.value.trim();
    draw();
  });
  by.addEventListener('change', keep);
  people.addEventListener('input', () => {
    if (topo) topo.people = people.value.trim();
    draw();
  });
  people.addEventListener('change', keep);
  creditBox.addEventListener('change', () => {
    if (topo) topo.credited = creditBox.checked;
    sayCredit();
    draw();
    keep();
  });
  logoBox.addEventListener('change', () => {
    if (topo) topo.logo = logoBox.checked;
    draw();
    keep();
    // Why the logo is there, said at the moment it is taken off (a touch screen has no hover to say it).
    why.classList.toggle('show', !logoBox.checked);
    if (!logoBox.checked) setTimeout(() => why.classList.remove('show'), 6000);
  });

  // The canvas on screen is the picture: photo, lines, band.
  function share(): void {
    paintNow(); // the picture is what the canvas holds, the last strokes included
    const title = topo?.name ?? '';
    canvas.toBlob(
      (blob) => {
        if (!blob) return toast('Impossible de créer l’image.');
        const picture = new File([blob], `${(title || 'ligne-rimaye').replace(/[^\p{L}\p{N}-]+/gu, '_')}.jpg`, {
          type: 'image/jpeg',
        });
        if (navigator.canShare?.({ files: [picture] }))
          return void navigator.share({ files: [picture], title: title || 'Ma ligne' }).catch(() => {});
        // No share sheet (most desktop browsers): the picture is downloaded. The iPhone app turns a download into its share sheet.
        const url = URL.createObjectURL(picture);
        Object.assign(document.createElement('a'), { href: url, download: picture.name }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('Image téléchargée\u00a0: envoie-la à tes compagnons de cordée.');
      },
      'image/jpeg',
      0.9,
    );
  }

  // ---- Buttons ----
  const pressed = (button: HTMLElement): void =>
    [...(button.parentElement?.children ?? [])].forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
  el.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>('button, a') : null;
    if (!b) return;
    const d = b.dataset;
    if (d.wheel) return choose(d.wheel);
    if (d.color || d.dash !== undefined) {
      if (d.color) color = d.color;
      else dashed = !!d.dash;
      // The line being clicked takes the new look at once.
      if (path) Object.assign(path, { color, dashed });
      draw();
      return pressed(b);
    }
    if (d.photo) {
      const photo = results[Number(d.photo)];
      return photo ? void pick(photo) : undefined;
    }
    if (d.open) {
      const saved = read().find((t) => t.id === d.open);
      return saved ? void open(saved) : undefined;
    }
    if (d.delete) {
      writeStored(
        STORE,
        read().filter((t) => t.id !== d.delete),
      );
      return renderSaved();
    }
    const act = d.topo;
    if (act === 'close') close();
    else if (act === 'home') showHome();
    else if (act === 'paste') void paste();
    else if (act === 'file') file.click();
    else if (act === 'view') view();
    else if (act === 'undo') undo();
    else if (act === 'done') finish();
    else if (act === 'zoom-in' || act === 'zoom-out') {
      const s = stage.getBoundingClientRect();
      zoomAt(s.left + s.width / 2, s.top + s.height / 2, zoom * (act === 'zoom-in' ? 1.6 : 1 / 1.6));
    } else if (act === 'share') {
      finish();
      share();
    } else if (act === 'clear' && topo) {
      finish();
      topo.strokes = [];
      draw();
      keep();
    }
  });

  // Modal without being a <dialog>: the rest of the page is out of reach while it is open, all but the toast.
  const outside = (on: boolean): void =>
    document.querySelectorAll<HTMLElement>('body > :not(#topo, #toast)').forEach((other) => (other.inert = on));
  function close(): void {
    finish();
    wheel.hidden = true;
    el.hidden = true;
    outside(false);
    opener?.focus();
  }
  // Before the app's own shortcuts (esc, /, ⌘Z in the planner), which must not fire under the editor.
  document.addEventListener(
    'keydown',
    (e) => {
      if (el.hidden) return;
      e.stopPropagation();
      if (e.key === 'Escape') {
        // One thing at a time: the text being typed, then the wheel, then the line being clicked, then the editor.
        if (!typer.hidden) {
          typer.value = '';
          typer.blur();
        } else if (!wheel.hidden) wheel.hidden = true;
        else if (path) finish();
        else close();
      } else if (e.key === 'Enter' && document.activeElement === typer) typer.blur();
      else if (e.key === 'Enter' && path) finish();
      else if (
        e.key === 'z' &&
        (e.metaKey || e.ctrlKey) &&
        !(document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'text') &&
        topo
      ) {
        e.preventDefault();
        undo();
      }
    },
    true,
  );

  // The way in: the Topo tab of the bar under the panel (any element marked data-topo-open opens it).
  document.querySelectorAll<HTMLElement>('[data-topo-open]').forEach((b) =>
    b.addEventListener('click', () => {
      opener = b;
      el.hidden = false;
      outside(true);
      showHome();
      search.focus();
    }),
  );
}
