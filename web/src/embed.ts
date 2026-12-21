// "Intégrer": an itinerary's 3D map to paste into another site, a club's, a hut's or a blog's, as a frame of
// /embed/ (embed-page.ts).
import { $, $$, ICON, closeOnBackdrop, closest, escapeHtml, toast } from './ui.ts';
import { shareable } from './sites/phone.ts';

const BASES = { satellite: 'Satellite', topo: 'Topo' } as const;
export type EmbedBase = keyof typeof BASES;

/** The base map an address asks for; the photo unless it names another. */
export const embedBase = (param: string | null): EmbedBase => (param === 'topo' ? 'topo' : 'satellite');

/** The route an address names ("c2c/route/42"); null for anything else. */
export function embedded(param: string | null): { source: string; id: number } | null {
  const [, source, id] = /^([a-z0-9]+)\/route\/(\d{1,15})$/.exec(param ?? '') ?? [];
  return source && id ? { source, id: Number(id) } : null;
}

const embedSrc = (origin: string, ref: { source: string; id: number }, base: EmbedBase): string =>
  `${origin}/embed/?doc=${ref.source}/route/${ref.id}${base === 'satellite' ? '' : `&base=${base}`}`;

/** The code to paste: the frame, then a link to the page, which stays where a site takes the frame off. */
export function embedCode(origin: string, ref: { source: string; id: number }, title: string, base: EmbedBase): string {
  const doc = `${ref.source}/route/${ref.id}`;
  const name = escapeHtml(title);
  return `<iframe src="${escapeHtml(embedSrc(origin, ref, base))}" title="${name}" width="100%" height="450" style="border:0;border-radius:16px" loading="lazy" allowfullscreen></iframe>
<p><a href="${origin}/?doc=${doc}">${name} · Rimaye</a></p>`;
}

let dialog: HTMLDialogElement | null = null;
/** Opens the sheet that gives a route's code, with its map as it will show. */
export function openEmbed(ref: { source: string; id: number }, title: string): void {
  dialog?.remove();
  const sheet = document.createElement('dialog');
  dialog = sheet;
  sheet.className = 'feedback embed-sheet glass';
  sheet.setAttribute('aria-labelledby', 'embed-title');
  sheet.innerHTML = `<header><h2 id="embed-title">Intégrer la carte</h2><button type="button" class="icon-btn" data-close aria-label="Fermer">${ICON.close}</button></header>
    <p class="lead">Pour le site d’un club, d’un refuge ou un blog\u00a0: colle ce code dans la page, la carte 3D s’y affiche. C’est gratuit.</p>
    <div class="embed-preview"></div>
    <div class="seg" role="group" aria-label="Fond de carte">${Object.entries(BASES)
      .map(([id, name]) => `<button type="button" data-embed-base="${id}">${name}</button>`)
      .join('')}</div>
    <label class="field"><span>Le code</span><textarea readonly rows="5" spellcheck="false"></textarea></label>
    <div class="button-row"><button type="button" class="pill primary" data-copy>Copier le code</button></div>`;
  document.body.append(sheet);
  const code = $<HTMLTextAreaElement>('textarea', sheet);
  const { origin } = new URL(shareable(`${location.origin}/`));
  const show = (base: EmbedBase): void => {
    code.value = embedCode(origin, ref, title, base);
    const frame = document.createElement('iframe');
    frame.src = embedSrc(origin, ref, base);
    frame.title = title;
    $('.embed-preview', sheet).replaceChildren(frame);
    for (const b of $$('[data-embed-base]', sheet))
      b.setAttribute('aria-pressed', String(b.dataset.embedBase === base));
  };
  show('satellite');
  sheet.addEventListener('keydown', (e) => e.stopPropagation()); // the map's shortcuts stay out of it
  closeOnBackdrop(sheet);
  sheet.addEventListener('close', () => sheet.remove()); // its map stops drawing with it
  sheet.addEventListener('click', (e) => {
    const base = closest(e, '[data-embed-base]')?.dataset.embedBase;
    if (base) show(embedBase(base));
    else if (closest(e, '[data-close]')) sheet.close();
    else if (closest(e, '[data-copy]')) {
      code.select();
      navigator.clipboard?.writeText(code.value).then(
        () => toast('Code copié'),
        () => toast('Le code est sélectionné\u00a0: copie-le'),
      );
    }
  });
  sheet.showModal();
}
